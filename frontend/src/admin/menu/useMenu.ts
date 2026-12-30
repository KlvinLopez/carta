import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { nuevaClave } from '../../comensal/entrada/claveDeIntento';
import { nombreDeClave } from '../../comensal/menu/filtros';
import { ErrorApi, type UnaVez } from '../../compartido/http';
import { dijoQueNo, mensajeDe as conSuEspera, sinSaber } from '../gestion/mensajes';
import { conPlazo } from '../gestion/plazo';
import { nombreGuardado } from './comoLoGuarda';
import {
  cambiosPorRespuesta,
  constaQueSi,
  loQueCambio,
  loTieneMarcado,
  preguntasConSies,
  quito,
  sobreElDeHoy,
  yaDiceQueNo,
  type Completo,
  type Cosas,
  type Pregunta,
} from './loEscrito';
import {
  conLoEnDuda,
  hayQueLeer,
  loQueSeManda,
  quedoEntero,
  yaConsta,
  SIN_SABER,
  YA_ESTA,
  type Envio,
  type SinConstar,
  type SinConstarDe,
} from './loQueSeManda';
import { conLoVisto, mandarConRespuestas } from './marchaAtras';
import { cargarPlatillos, type ServicioMenu } from './servicio';
import type { CambiosPlatillo, Categoria, Platillo, PlatilloNuevo } from './tipos';
import { conSuLugar, NADA, useInterruptores, type Queda } from './useInterruptores';

export type EstadoMenu = { tipo: 'cargando' } | { tipo: 'error'; mensaje: string } | { tipo: 'listo' };

/** Pausa de las flechas antes de mandar el orden final (varias pulsaciones = un solo POST). */
export const ESPERA_FLECHAS_MS = 400;
const CLAVE_SIN_CATEGORIA_COLA = '__sin_categoria__';

interface ColaReordenado {
  pendiente: string[] | null;
  /** Un orden va en camino. */
  mandando: boolean;
  /** Hay quien la vacíe: también mientras se relee. */
  activa: boolean;
  temporizador: ReturnType<typeof setTimeout> | null;
}

export const MENSAJE_GENERICO = 'No pudimos completar la acción. Inténtalo de nuevo.';

const CAMBIO_EN_OTRA_PANTALLA =
  'No se guardó: alguien cambió este platillo en otra pantalla. Vuelve a cargar esta página para verlo.';

/** Tras una marcha atrás, el servidor no tiene dónde guardarla. Vale también para «Es vegano», que quita una marca y contesta. */
const SIN_DONDE_GUARDARLA = 'Por ahora no podemos guardar esa respuesta: la pregunta se queda aquí. Inténtalo más tarde.';

const GUARDAR = 'Guardar cambios';
const AGREGAR = 'Agregar platillo';

/** `boton`: el que hay que tocar otra vez. `null`: una respuesta de la lista, que se da con cuatro botones distintos. */
function noSabemos(error: unknown, boton: string | null): ErrorApi {
  const queHacer = boton === null ? 'No sabemos si se guardó. Contesta otra vez para asegurarte.' : sinSaber(boton);
  const texto = [error instanceof ErrorApi && error.message, queHacer].filter(Boolean).join(' ');
  const deLimite = error instanceof ErrorApi && error.estado === 429; // éste dice cuánto esperar
  return new ErrorApi(0, SIN_SABER, deLimite ? conSuEspera(error, texto) : texto);
}

export function mensajeDe(error: unknown): string {
  return error instanceof ErrorApi ? error.message : MENSAJE_GENERICO;
}

/** Listas siempre presentes: una respuesta a medias no debe tumbar la pantalla. */
function normalizar(p: Platillo): Platillo {
  return { ...p, alergenos: p.alergenos ?? [], etiquetas: p.etiquetas ?? [] };
}

/** Lo que cambia una respuesta de alérgenos (Spec 009). */
const lasMarcas = (p: Platillo) => ({
  alergenos: p.alergenos,
  etiquetas: p.etiquetas,
  no_lo_lleva: p.no_lo_lleva,
  que_lleva: p.que_lleva,
});

const yaEstaEnLaCarta = (nombre: string) =>
  new ErrorApi(
    0,
    YA_ESTA,
    `«${nombre}» ya está en tu carta. Si es el mismo, toca «Cancelar» y edítalo en la lista. Si es otro, toca «${AGREGAR}» otra vez.`,
  );

/** Se creó, y alguien lo dio de baja antes de que esta hoja supiera que había quedado (T-4.141). */
const estaDadoDeBaja = (nombre: string) =>
  new ErrorApi(
    0,
    YA_ESTA,
    `«${nombre}» ya se había agregado y está dado de baja. Si lo quieres en tu carta, toca «Cancelar» y reactívalo desde «Dados de baja». Si es otro, toca «${AGREGAR}» otra vez.`,
  );

/** Si se acabó la pregunta, y qué decir. Si no, `enDuda` es lo que se mandó y no contestó. */
type Contestada = { quedo: true; mensaje: string | null } | { quedo: false; mensaje: string; enDuda?: CambiosPlatillo };

const NADA_SIN_CONSTAR: SinConstarDe = new Map();

/** Dónde se quita: en la hoja del platillo, que se abre al tocarlo. Si al marcarlo se fue una etiqueta, también se dice. */
const yaQuedoMarcado = ({ alergeno, choque }: Pregunta, hoy: Platillo) => {
  const seFueron = (choque?.etiquetas ?? []).filter((x) => !hoy.etiquetas.includes(x));
  const etiquetas = seFueron.map((x) => `«${nombreDeClave(x)}»`).join(' y ');
  const seFue = etiquetas && ` y se quitó ${etiquetas}`;
  return `${nombreDeClave(alergeno)} ya quedó marcado${seFue}. Si no lo lleva, toca el platillo y ${seFue ? 'corrígelo' : 'quítalo'}.`;
};

interface NuevoEnDuda {
  nombre: string;
  /** Con la que se mandó: si llegó, aunque sea tarde, repetirla contesta ése y no crea otro (T-4.141). */
  clave: string;
  /** Los platillos que esta página ya conocía al mandarlo: ninguno puede ser él. */
  conocidos: ReadonlySet<string>;
  /** Su hoja ya se cerró. */
  cerrada?: boolean;
}

function ordenar(lista: Platillo[]): Platillo[] {
  return [...lista].sort((a, b) => a.orden - b.orden || a.nombre.localeCompare(b.nombre, 'es'));
}

/**
 * Estado de la pantalla de menú: categorías y platillos (activos y dados de baja) del restaurante, y
 * las escrituras. Los interruptores (`useInterruptores.ts`) y el reordenado son **optimistas**: la pantalla
 * cambia al tocar y vuelve atrás, con un aviso, si el servidor rechaza el cambio.
 */
export function useMenu(servicio: ServicioMenu, rid: string) {
  const [estado, setEstado] = useState<EstadoMenu>({ tipo: 'cargando' });
  const [categorias, setCategorias] = useState<Categoria[]>([]);
  const [platillos, setPlatillos] = useState<Platillo[]>([]);
  const [aviso, setAviso] = useState<string | null>(null);
  /** De qué platillos no se sabe si quedó lo último ni se pudo ver (`null`: el nuevo). Aparte de `aviso`, que cada acción borra. */
  const [sinComprobar, setSinComprobar] = useState<ReadonlyMap<string | null, string>>(new Map());
  /** Por platillo, lo que se contestó en la lista de alérgenos y no consta: hasta que conste o se conteste otra cosa (AC-47.9). */
  const [sinConstar, setSinConstar] = useState<ReadonlyMap<string, SinConstarDe>>(new Map());
  const [intento, setIntento] = useState(0);
  const [truncado, setTruncado] = useState(false);

  // Siempre lo último, para leer el valor previo sin volver inestables los callbacks.
  const refPlatillos = useRef<Platillo[]>([]);
  refPlatillos.current = platillos;
  const refSinConstar = useRef(sinConstar);
  refSinConstar.current = sinConstar;
  /** Los platillos con algo de su hoja guardándose. No detiene sus interruptores (AC-47.21). */
  const enVuelo = useRef(new Set<string>());
  const colas = useRef(new Map<string, ColaReordenado>());
  /** Los platillos con una respuesta de alérgenos en camino. Aparte de `enVuelo`: no detiene marcar agotado (AC-47.21). */
  const contestando = useRef(new Set<string>());
  /** Cuántas respuestas de alérgenos se han guardado de cada platillo. */
  const contestaciones = useRef(new Map<string, number>());
  /** Lo que se mandó de cada platillo y no se sabe si quedó. Se olvida cuando uno de sus guardados sí contesta. */
  const enDuda = useRef(new Map<string, Envio[]>());
  /** El guardado que va en camino, por platillo: la hoja puede cerrarse antes de que conteste. */
  const guardando = useRef(new Map<string | null, Promise<void>>());
  /** El último platillo nuevo que quizá se creó. */
  const nuevoEnDuda = useRef<NuevoEnDuda | null>(null);
  /** La lectura en curso para saber cómo quedó algo, por platillo: cerrar la hoja, «Reintentar» y «Editar» esperan la misma. */
  const comprobando = useRef(new Map<string, Promise<boolean>>());

  useEffect(() => {
    const control = new AbortController();
    setEstado({ tipo: 'cargando' });
    setAviso(null);
    Promise.all([
      servicio.listarCategorias(rid, control.signal),
      cargarPlatillos(servicio, rid, true, control.signal),
      cargarPlatillos(servicio, rid, false, control.signal),
    ])
      .then(([cats, activos, bajas]) => {
        if (control.signal.aborted) return;
        if (!Array.isArray(cats)) {
          throw new ErrorApi(200, 'RESPUESTA_INVALIDA', 'No pudimos leer tu carta. Inténtalo de nuevo.');
        }
        setCategorias([...cats].sort((a, b) => a.orden - b.orden));
        setPlatillos([...activos.lista, ...bajas.lista].map(normalizar));
        setTruncado(activos.truncado || bajas.truncado);
        setEstado({ tipo: 'listo' });
      })
      .catch((error: unknown) => {
        if (control.signal.aborted) return;
        setEstado({ tipo: 'error', mensaje: mensajeDe(error) });
      });
    return () => control.abort();
  }, [servicio, rid, intento]);

  /** Cambia lo que no consta de un platillo, alérgeno por alérgeno. `null`: se olvida. */
  const revisarSinConstar = useCallback((id: string, que: (x: SinConstar, alergeno: string) => SinConstar | null) => {
    setSinConstar((antes) => {
      const suyo = antes.get(id) ?? NADA_SIN_CONSTAR;
      const quedan = [...suyo].flatMap(([alergeno, x]) => {
        const y = que(x, alergeno);
        return y ? [[alergeno, y] as const] : [];
      });
      const igual = quedan.length === suyo.size && quedan.every(([alergeno, y]) => y === suyo.get(alergeno));
      return igual ? antes : new Map(antes).set(id, new Map(quedan));
    });
  }, []);
  // Llegue como llegue (la hoja, «Disponible», otra respuesta), en cuanto consta lo último que se contestó se olvida.
  useEffect(() => {
    for (const p of platillos.filter(({ id }) => sinConstar.has(id))) {
      const consta = ({ siLoLleva, enDuda: suyas }: SinConstar, alergeno: string) =>
        siLoLleva ? constaQueSi(p, alergeno) : suyas.some((x) => yaConsta(alergeno, x, p));
      revisarSinConstar(p.id, (x, alergeno) => (consta(x, alergeno) ? null : x));
    }
  }, [platillos, revisarSinConstar, sinConstar]);

  const aplicar = useCallback((id: string, parche: Partial<Platillo>) => {
    setPlatillos((ps) => ps.map((p) => (p.id === id ? { ...p, ...parche } : p)));
  }, []);

  const comprobado = useCallback((id: string | null) => {
    setSinComprobar((antes) => (antes.has(id) ? new Map([...antes].filter(([otro]) => otro !== id)) : antes));
  }, []);

  /** Si el orden de esa categoría está por guardarse: el lugar que conteste el servidor puede ser el de antes, y regresaría la fila movida. */
  const ordenPorGuardarse = useCallback((categoriaId: string | null) => {
    const cola = colas.current.get(categoriaId ?? CLAVE_SIN_CATEGORIA_COLA);
    return Boolean(cola?.pendiente || cola?.mandando);
  }, []);

  /** Pone el platillo entero, menos lo que `queda` deje como se ve. */
  const reemplazar = useCallback(
    (nuevo: Platillo, queda: Queda = NADA) => {
      const lugar = ordenPorGuardarse(nuevo.categoria_id ?? null) ? conSuLugar : NADA; // al contestar, no al pintar: pudo salir entretanto
      setPlatillos((ps) => ps.map((p) => (p.id === nuevo.id ? { ...conLoVisto(normalizar(nuevo), p), ...lugar(p, nuevo), ...queda(p, nuevo) } : p)));
      comprobado(nuevo.id);
    },
    [comprobado, ordenPorGuardarse],
  );

  /** Cómo está hoy en el servidor, aunque otra pantalla lo haya cambiado de categoría. `undefined` si no aparece: **no se escribe**. */
  const releer = useCallback(
    async (id: string): Promise<Platillo | undefined> => {
      const p = refPlatillos.current.find((x) => x.id === id);
      if (!p) return undefined;
      const buscar = async (activo: boolean, categoria?: string) =>
        (await cargarPlatillos(servicio, rid, activo, undefined, categoria)).lista.find((x) => x.id === id);
      const hoy =
        (p.categoria_id ? await buscar(p.activo, p.categoria_id) : undefined) ?? (await buscar(p.activo)) ?? (await buscar(!p.activo));
      return hoy && normalizar(hoy);
    },
    [rid, servicio],
  );

  const marcar = useCallback((id: string, en: boolean) => {
    if (en) enVuelo.current.add(id);
    else enVuelo.current.delete(id);
  }, []);

  const interruptores = useInterruptores({ servicio, platillos: refPlatillos, aplicar, reemplazar, ordenPorGuardarse, releer });
  const { alGuardarOtraCosa, cambio, desdeAqui, mandando } = interruptores;

  const editar = useCallback(
    async (id: string, completo: Completo, abierto: Platillo, puesto: Cosas): Promise<void> => {
      const dudas = enDuda.current.get(id) ?? [];
      const alContestar = alGuardarOtraCosa(id);
      const alSalir = refSinConstar.current.get(id);
      /** Si la hoja contestó por ese alérgeno. Lo que se dijo en la lista después de mandarla es más nuevo. */
      const contesto = (x: SinConstar, alergeno: string) => x === alSalir?.get(alergeno) && puesto.has(quito(alergeno));
      let envio: Envio = { abierto, cambios: loQueCambio(completo, abierto), suyo: new Set() };
      if (hayQueLeer(completo, abierto, puesto, dudas)) {
        const hoy = await conPlazo(() => releer(id)).catch((error: unknown) => {
          throw dudas.length === 0 || dijoQueNo(error) ? error : noSabemos(error, GUARDAR);
        });
        const loQueVa = hoy && loQueSeManda(completo, abierto, puesto, dudas, hoy);
        if (!loQueVa) throw new ErrorApi(0, 'CAMBIO_EN_OTRA_PANTALLA', CAMBIO_EN_OTRA_PANTALLA);
        envio = { abierto, ...loQueVa };
        if (Object.keys(envio.cambios).length === 0) return reemplazar(hoy, alContestar());
      }
      try {
        const guardado = await conPlazo((signal) => mandarConRespuestas(envio.cambios, (d) => servicio.cambiarPlatillo(id, d, signal)));
        reemplazar(guardado, alContestar());
      } catch (error) {
        if (dijoQueNo(error)) throw error; // no se aplicó nada, y lo que ya estaba en duda sigue en duda
        enDuda.current.set(id, [...dudas, envio]);
        // Un «no» de la hoja manda sobre el «sí» de la lista, aunque no se sepa si quedó.
        revisarSinConstar(id, (x, alergeno) =>
          x.siLoLleva && contesto(x, alergeno) && !loTieneMarcado(completo, alergeno) ? { ...x, siLoLleva: false } : x,
        );
        throw noSabemos(error, GUARDAR);
      }
      enDuda.current.delete(id);
      revisarSinConstar(id, (x, alergeno) => (contesto(x, alergeno) ? null : x));
    },
    [alGuardarOtraCosa, reemplazar, releer, revisarSinConstar, servicio],
  );

  /** Añade a la lista los que no estaban. Al instante también en `refPlatillos`: lo que sigue ya los busca ahí. */
  const anadir = useCallback((nuevos: Platillo[]) => {
    const faltan = (ps: Platillo[]) => nuevos.filter((x) => ps.every((p) => p.id !== x.id)).map(normalizar);
    refPlatillos.current = [...refPlatillos.current, ...faltan(refPlatillos.current)];
    setPlatillos((ps) => [...ps, ...faltan(ps)]);
  }, []);

  /** Guarda lo que cambió, si algo cambió. Un platillo a la vez: con otro cambio en camino, se niega. */
  const editarSiCambio = useCallback(
    async (id: string, completo: Completo, abierto: Platillo, puesto: Cosas): Promise<void> => {
      const sinCambios = Object.keys(loQueCambio(completo, abierto)).length === 0;
      if (sinCambios && !hayQueLeer(completo, abierto, puesto, enDuda.current.get(id) ?? [])) return;
      if (enVuelo.current.has(id) || contestando.current.has(id) || mandando(id)) {
        throw new ErrorApi(0, 'OCUPADO', 'Espera un momento: se está guardando otro cambio.');
      }
      marcar(id, true);
      const enCamino = editar(id, completo, abierto, puesto);
      guardando.current.set(id, enCamino);
      try {
        await enCamino;
      } finally {
        guardando.current.delete(id);
        marcar(id, false);
      }
    },
    [editar, mandando, marcar],
  );

  /** Ya se sabe qué fue de un platillo nuevo. Si entretanto quedó otro en duda, ése sigue. */
  const olvidar = useCallback(
    (duda: NuevoEnDuda) => {
      if (nuevoEnDuda.current !== duda) return;
      nuevoEnDuda.current = null;
      comprobado(null);
    },
    [comprobado],
  );

  /**
   * **«Agregar platillo» nunca edita uno que ya existe:** puede ser de otra persona (T-4.82). El servidor acepta dos con el mismo nombre,
   * así que antes de mandar otra vez uno que quizá ya se creó se mira si hay alguno que se llame así y esta página no conociera al
   * mandarlo. Si es tal cual lo que la hoja enseña ahora, ya está. Si no, se dice, y otro toque agrega el segundo.
   *
   * Mirar no basta: el navegador puede mandar dos veces el mismo toque, y lo que se creía perdido puede confirmar después de mirar. Por
   * eso cada intento lleva su clave, y mientras esté en duda se repite con la misma (T-4.141). No sobrevive a recargar: ahí la lista ya
   * enseña si quedó.
   */
  const crear = useCallback(
    async (completo: Completo): Promise<void> => {
      const { no_lo_lleva: respuestas, que_lleva: queLleva, ...loDemas } = completo;
      const anterior = nuevoEnDuda.current;
      // El de una hoja ya cerrada es otro platillo, salvo que se vuelva a agregar con el mismo nombre.
      const esOtro = anterior?.cerrada && nombreGuardado(anterior.nombre) !== nombreGuardado(completo.nombre);
      const duda = esOtro ? null : anterior;
      if (duda) {
        const { lista } = await conPlazo((signal) => cargarPlatillos(servicio, rid, true, signal)).catch((error: unknown) => {
          throw dijoQueNo(error) ? error : noSabemos(error, AGREGAR);
        });
        anadir(lista); // todos: puede haber otro que nadie ha podido ver
        const seLlamanAsi = lista.filter((x) => !duda.conocidos.has(x.id) && nombreGuardado(x.nombre) === nombreGuardado(duda.nombre));
        if (seLlamanAsi[0]) {
          olvidar(duda);
          if (seLlamanAsi.some((x) => quedoEntero(completo, normalizar(x)))) return;
          throw yaEstaEnLaCarta(seLlamanAsi[0].nombre);
        }
      }
      // Vacío no viaja: la versión anterior rechaza lo que no conoce.
      const resto: PlatilloNuevo = queLleva ? { ...loDemas, que_lleva: queLleva } : loDemas;
      // Si la carta que cargó no las trae, el servidor no las conoce (la versión anterior, tras una marcha atrás).
      const viajan = respuestas.length > 0 && refPlatillos.current.every((p) => p.no_lo_lleva !== undefined);
      const nuevo: PlatilloNuevo = viajan ? { ...resto, no_lo_lleva: respuestas } : resto;
      const conocidos = new Set(refPlatillos.current.map((p) => p.id));
      const clave = duda?.clave ?? nuevaClave();
      let yaEstaba = false;
      const unaVez: UnaVez = { clave, alRepetir: () => void (yaEstaba = true) };
      let creado: Platillo;
      try {
        creado = await conPlazo((signal) => mandarConRespuestas(nuevo, (d) => servicio.crearPlatillo(rid, d, signal, unaVez)));
        anadir([creado]);
      } catch (error) {
        if (dijoQueNo(error)) throw error;
        nuevoEnDuda.current = { nombre: nuevo.nombre, clave, conocidos };
        throw noSabemos(error, AGREGAR);
      }
      if (duda) olvidar(duda);
      if (yaEstaba && creado.activo === false) throw estaDadoDeBaja(creado.nombre);
      if (!duda) return;
      // El de antes llegó después de mirar la lista: puede no ser lo que la hoja dice ahora.
      if (yaEstaba && !quedoEntero(completo, normalizar(creado))) throw yaEstaEnLaCarta(creado.nombre);
    },
    [anadir, olvidar, rid, servicio],
  );

  /**
   * Crea (`id = null`) o edita; los errores (409, 422) suben al editor, que los pone junto al campo. `abierto` es el platillo como
   * estaba al empezar a editarlo, y `puesto`, lo que la persona puso a mano en las listas (`loQueSeManda.ts`).
   */
  const guardar = useCallback(
    async (id: string | null, completo: Completo, abierto: Platillo | null, puesto: Cosas): Promise<void> => {
      if (id === null || !abierto) {
        const enCamino = crear(completo);
        guardando.current.set(null, enCamino);
        return enCamino.finally(() => guardando.current.delete(null));
      }
      return editarSiCambio(id, completo, abierto, puesto);
    },
    [crear, editarSiCambio],
  );

  /**
   * Lo que quizá quedó de lo que mandó una hoja ya cerrada, puesto en la lista. Devuelve si se pudo ver; si no, deja su aviso.
   */
  const verComoQuedo = useCallback(
    async (id: string): Promise<boolean> => {
      if (!enDuda.current.has(id)) return true;
      const contestadas = contestaciones.current.get(id);
      const alLeer = alGuardarOtraCosa(id);
      const leido = await conPlazo(() => releer(id)).catch(() => undefined);
      const visto = refPlatillos.current.find((p) => p.id === id);
      if (!leido || !visto) {
        setSinComprobar((antes) => new Map(antes).set(id, `No sabemos si se guardó lo último que cambiaste en «${visto?.nombre ?? ''}».`));
        return false;
      }
      // Lo que se contestó en la lista después de esta lectura es más nuevo.
      const [queda, seContesto] = [alLeer(), contestaciones.current.get(id) !== contestadas];
      reemplazar(leido, (p, nuevo) => ({ ...queda(p, nuevo), ...(seContesto && lasMarcas(p)) }));
      return true;
    },
    [alGuardarOtraCosa, reemplazar, releer],
  );

  /** Lo mismo de un platillo que ya está en la lista, después del guardado que vaya en camino. */
  const comprobarUno = useCallback(
    (id: string): Promise<boolean> => {
      const enCurso = comprobando.current.get(id);
      if (enCurso) return enCurso;
      const enCamino = guardando.current.get(id) ?? Promise.resolve();
      const lectura = enCamino
        .catch(() => undefined)
        .then(() => verComoQuedo(id))
        .finally(() => comprobando.current.delete(id));
      comprobando.current.set(id, lectura);
      return lectura;
    },
    [verComoQuedo],
  );

  /**
   * Un platillo nuevo que quizá se creó: si está, aparece. Lo demás de la lista no se toca. Cada hoja que se cierra hace su lectura: la
   * que ya iba en camino pudo salir antes de que éste existiera, y tampoco puede olvidar una duda que nació después.
   */
  const comprobarElNuevo = useCallback(async (): Promise<boolean> => {
    await guardando.current.get(null)?.catch(() => undefined);
    const duda = nuevoEnDuda.current;
    if (!duda) return true;
    duda.cerrada = true;
    try {
      anadir((await conPlazo((signal) => cargarPlatillos(servicio, rid, true, signal))).lista);
      olvidar(duda);
      return true;
    } catch {
      if (nuevoEnDuda.current === duda) {
        setSinComprobar((antes) => new Map(antes).set(null, `No sabemos si se agregó «${duda.nombre}».`));
      }
      return false;
    }
  }, [anadir, olvidar, rid, servicio]);

  /** Mira cómo quedó lo que mandó una hoja que se cerró. `id = null`: el platillo nuevo. Devuelve si la lista está al día. */
  const comprobar = useCallback(
    (id: string | null): Promise<boolean> => (id === null ? comprobarElNuevo() : comprobarUno(id)),
    [comprobarElNuevo, comprobarUno],
  );
  /** Con algo en duda, la hoja no se abre sin leer antes: enseñaría datos viejos, y al guardarla los regresaría. */
  const hayQueComprobar = useCallback((id: string) => enDuda.current.has(id) || guardando.current.has(id), []);

  /**
   * Lo que el dueño contestó en la lista de lo ya publicado (AC-47.9). Relee antes de escribir: la respuesta vale por lo que se
   * le enseñó, y la lista puede llevar abierta todo el día. Sin respuesta al guardar no se sabe:
   * contestar otra vez vuelve a leer y, si ya quedó, no escribe. **«Sí lo lleva» lo deja marcado aunque antes se contestara que no** y
   * eso haya entrado o esté por entrar (`conLoEnDuda`). Al revés, ante la duda la marca se queda, y se dice cómo quitarla.
   */
  const contestar = useCallback(
    async (id: string, pregunta: Pregunta, siLoLleva: boolean): Promise<Contestada> => {
      if (contestando.current.has(id) || enVuelo.current.has(id) || mandando(id)) {
        return { quedo: false, mensaje: 'No se guardó: se estaba guardando otro cambio. Contesta otra vez.' };
      }
      contestando.current.add(id);
      const { alergeno } = pregunta;
      const suyo = refSinConstar.current.get(id) ?? NADA_SIN_CONSTAR;
      const sies = [...suyo].filter(([, x]) => x.siLoLleva).map(([otro]) => otro);
      const deEsta = suyo.get(alergeno)?.enDuda ?? [];
      /** Se contestó que no, y todavía hay una marca que quitar: se queda, y se dice. */
      const siQuedoMarcado = (p: Platillo) =>
        !siLoLleva && cambiosPorRespuesta(p, pregunta, false).alergenos ? yaQuedoMarcado(pregunta, p) : null;
      /** Qué falta escribir para que `p` quede como se contestó. Si nada, si ya está así. */
      const comparar = (p: Platillo): { porEscribir: CambiosPlatillo } | { porEscribir: null; ya: Contestada | null } => {
        const consta = deEsta.some((x) => yaConsta(alergeno, x, p));
        const igual = preguntasConSies(p, sies).find((x) => x.huella === pregunta.huella) ?? (siLoLleva ? sobreElDeHoy(p, pregunta, consta) : undefined);
        const porEscribir = igual ? conLoEnDuda(cambiosPorRespuesta(p, igual, siLoLleva), { alergeno, siLoLleva }, suyo, p) : {};
        if (Object.keys(porEscribir).length > 0) return { porEscribir };
        const mensaje = siQuedoMarcado(p);
        const yaEsta = siLoLleva ? constaQueSi(p, alergeno) : igual !== undefined || consta || yaDiceQueNo(p, pregunta);
        return { porEscribir: null, ya: yaEsta ? { quedo: true, mensaje } : null };
      };
      const noQuedo = (error: unknown, mandado?: CambiosPlatillo): Contestada => {
        // Mientras se esperaba, otra respuesta («Disponible») pudo traerlo ya contestado: la pregunta se fue, y no hay nada que repetir.
        const ahora = refPlatillos.current.find((p) => p.id === id);
        const como = ahora && comparar(ahora);
        return (como?.porEscribir === null && como.ya) || { quedo: false, mensaje: mensajeDe(error), enDuda: mandado };
      };
      try {
        const leido = await conPlazo(() => releer(id));
        if (!leido) return { quedo: false, mensaje: 'Este platillo cambió en otra pantalla. Vuelve a cargar esta página para verlo.' };
        const hoy = conLoVisto(leido, refPlatillos.current.find((p) => p.id === id));
        const como = comparar(hoy);
        if (!como.porEscribir) {
          // Nada que escribir. Sin tocar lo demás: «Disponible» puede estar guardándose.
          aplicar(id, { nombre: hoy.nombre, descripcion: hoy.descripcion, ...lasMarcas(hoy) });
          return como.ya ?? { quedo: false, mensaje: 'Este platillo cambió: míralo otra vez.' };
        }
        const { no_lo_lleva: respuestas, ...cambios } = como.porEscribir;
        const lasConoce = leido.no_lo_lleva !== undefined;
        // «Marcar» sí lo guarda la versión anterior; quitar algo sin poder guardar por qué lo dejaría publicado sin decirlo.
        if (!lasConoce && !siLoLleva) return { quedo: false, mensaje: SIN_DONDE_GUARDARLA };
        const mandado = lasConoce && respuestas ? { ...cambios, no_lo_lleva: respuestas } : cambios;
        const guardado = await conPlazo((signal) => servicio.cambiarPlatillo(id, mandado, signal)).catch((error: unknown) => {
          if (dijoQueNo(error)) throw error;
          return noQuedo(noSabemos(error, null), mandado);
        });
        if ('quedo' in guardado) return guardado;
        const editado = conLoVisto(normalizar(guardado), hoy);
        contestaciones.current.set(id, (contestaciones.current.get(id) ?? 0) + 1);
        cambio(id);
        aplicar(id, { ...lasMarcas(editado), actualizado_en: editado.actualizado_en });
        return { quedo: true, mensaje: siQuedoMarcado(editado) };
      } catch (error) {
        return noQuedo(error);
      } finally {
        contestando.current.delete(id);
      }
    },
    [aplicar, cambio, mandando, releer, servicio],
  );

  /**
   * Contesta una pregunta de la lista. Devuelve qué decir, o `null`. **Un «sí lo lleva» que no quedó, se haya mandado o no, no se pierde:**
   * su pregunta sigue a la vista con lo que pasó, y nada que llegue después la quita (`sinConstar`). Un «no» que no quedó no necesita
   * eso, porque la pregunta vuelve sola: se dice qué pasó, y el «sí» de antes ya no cuenta.
   */
  const contestarAlergeno = useCallback(
    async (id: string, pregunta: Pregunta, siLoLleva: boolean): Promise<string | null> => {
      const { alergeno } = pregunta;
      const como = await contestar(id, pregunta, siLoLleva);
      if (como.quedo) {
        revisarSinConstar(id, (x, otro) => (otro === alergeno ? null : x));
        return como.mensaje;
      }
      const { mensaje, enDuda: mandado } = como;
      setSinConstar((antes) => {
        const suyo = antes.get(id) ?? NADA_SIN_CONSTAR;
        const { veces = 0, enDuda: dudas = [] } = suyo.get(alergeno) ?? {};
        const x: SinConstar = { siLoLleva, mensaje, veces: veces + 1, enDuda: mandado ? [...dudas, { siLoLleva, mandado }] : dudas };
        return new Map(antes).set(id, new Map(suyo).set(alergeno, x));
      });
      return siLoLleva ? null : mensaje;
    },
    [contestar, revisarSinConstar],
  );

  /**
   * `ids` = los platillos activos de **una** categoría en el orden nuevo. La pantalla cambia al instante;
   * el POST sale por una cola **por categoría**: nunca hay dos en vuelo y, si llegan más cambios mientras
   * uno viaja, sólo se manda el último orden. Con `agrupar` (flechas del teclado) se espera ~400 ms sin
   * pulsar antes de mandar. El lugar de cada uno, también el de los de baja, es el que contesta el servidor al último. Si no
   * queda, se vuelve a leer la carta y se pinta lo que diga (nunca una instantánea vieja que pise un cambio posterior).
   */
  const reordenar = useCallback((ids: string[], agrupar = false) => {
    // La de los platillos, no la del grupo: en «Sin categoría» también salen los de una que esta página no conoce.
    const categoriaId = refPlatillos.current.find((p) => p.id === ids[0])?.categoria_id ?? null;
    const clave = categoriaId ?? CLAVE_SIN_CATEGORIA_COLA;
    setPlatillos((ps) => ps.map((p) => (ids.includes(p.id) ? { ...p, orden: ids.indexOf(p.id) + 1 } : p)));
    setAviso(null);
    const cola = colas.current.get(clave) ?? { pendiente: null, mandando: false, activa: false, temporizador: null };
    colas.current.set(clave, cola);
    cola.pendiente = ids;
    if (cola.temporizador) clearTimeout(cola.temporizador);
    cola.temporizador = agrupar ? setTimeout(() => void drenar.current(categoriaId), ESPERA_FLECHAS_MS) : null;
    if (!agrupar) void drenar.current(categoriaId);
  }, []);

  /**
   * El orden no quedó: los de la pantalla, como estén en el servidor. Mientras llega se puede seguir tocando, así que se mira
   * **platillo por platillo**: el que cambió después de pedirla se queda como está, y de los de esa categoría se toma además su lugar, que
   * es lo que no quedó.
   */
  const volverALeer = useCallback(
    async (categoriaId: string | null) => {
      const igualDesde = new Map(refPlatillos.current.map((p) => [p.id, desdeAqui(p.id)]));
      const leer = (activo: boolean) => conPlazo((signal) => cargarPlatillos(servicio, rid, activo, signal));
      const leidos = (await Promise.all([leer(false), leer(true)])).flatMap(({ lista }) => lista);
      // Al contestar, no al pintar.
      const nuevos = new Map(
        leidos.map((x) => {
          const lugar = ordenPorGuardarse(x.categoria_id ?? null) ? conSuLugar : NADA;
          return [x.id, { nuevo: normalizar(x), lugar, igual: igualDesde.get(x.id)?.() === true }];
        }),
      );
      setPlatillos((ps) =>
        ps.map((p) => {
          const leido = nuevos.get(p.id);
          if (!leido) return p;
          const { nuevo, lugar, igual } = leido;
          if (igual) return { ...conLoVisto(nuevo, p), ...lugar(p, nuevo) };
          return p.categoria_id === categoriaId && nuevo.categoria_id === categoriaId ? { ...p, orden: nuevo.orden, ...lugar(p, nuevo) } : p;
        }),
      );
    },
    [desdeAqui, ordenPorGuardarse, rid, servicio],
  );

  const drenar = useRef<(categoriaId: string | null) => Promise<void>>(async () => undefined);
  drenar.current = async (categoriaId: string | null) => {
    const cola = colas.current.get(categoriaId ?? CLAVE_SIN_CATEGORIA_COLA);
    if (!cola || cola.activa) return;
    cola.activa = true;
    /** Por qué no quedó el último: cada uno lleva el orden entero, así que uno que sí queda borra lo anterior. */
    let fallo: string | null = null;
    while (cola.pendiente) {
      const ids = cola.pendiente;
      cola.pendiente = null;
      cola.mandando = true;
      const puestos = await conPlazo(async (signal) => {
        const contestado = await servicio.reordenarPlatillos(rid, ids, signal);
        if (!Array.isArray(contestado)) throw new Error('respuesta ilegible');
        return contestado;
      }).catch((error: unknown) => mensajeDe(error));
      cola.mandando = false;
      fallo = typeof puestos === 'string' ? puestos : null;
      // La respuesta de otra cosa que salió antes trae el lugar anterior: también el de los de baja, que no van en `ids`.
      refPlatillos.current.filter((p) => p.categoria_id === categoriaId).forEach((p) => cambio(p.id));
      const sigue = cola.pendiente as string[] | null; // se movió algo más: manda ese orden, para los que lleva
      if (typeof puestos !== 'string') {
        const nuevos = new Map(puestos.map((p) => [p.id, p]));
        setPlatillos((ps) =>
          ps.map((p) => {
            const nuevo = sigue?.includes(p.id) ? undefined : nuevos.get(p.id);
            return nuevo && nuevo.categoria_id === p.categoria_id ? { ...p, orden: nuevo.orden } : p; // la hoja pudo llevárselo a otra
          }),
        );
      } else if (!sigue) {
        await volverALeer(categoriaId).catch(() => undefined); // sin red, la pantalla queda como estaba y el aviso lo dice
      }
    }
    cola.activa = false;
    if (fallo !== null) setAviso(fallo);
  };

  // Al salir de la pantalla no se pierde un orden que sólo esperaba su pausa.
  useEffect(() => {
    const todas = colas.current;
    return () => {
      for (const [clave, cola] of todas) {
        if (cola.temporizador) {
          clearTimeout(cola.temporizador);
          cola.temporizador = null;
          void drenar.current(clave === CLAVE_SIN_CATEGORIA_COLA ? null : clave);
        }
      }
    };
  }, []);

  const guardarFoto = useCallback(
    async (id: string, guardada: () => Promise<Platillo>) => {
      marcar(id, true);
      const alContestar = alGuardarOtraCosa(id);
      try {
        reemplazar(await guardada(), alContestar());
      } finally {
        marcar(id, false);
      }
    },
    [alGuardarOtraCosa, marcar, reemplazar],
  );
  const subirFoto = useCallback(
    (id: string, archivo: Blob, nombre: string) => guardarFoto(id, () => servicio.subirFoto(id, archivo, nombre)),
    [guardarFoto, servicio],
  );
  const quitarFoto = useCallback((id: string) => guardarFoto(id, () => servicio.quitarFoto(id)), [guardarFoto, servicio]);

  const ordenados = useMemo(() => ordenar(platillos), [platillos]);

  return {
    estado,
    categorias,
    platillos: ordenados,
    interruptores,
    aviso,
    sinComprobar,
    sinConstar,
    truncado,
    descartarAviso: useCallback(() => setAviso(null), []),
    reintentar: useCallback(() => setIntento((n) => n + 1), []),
    guardar,
    comprobar,
    hayQueComprobar,
    contestarAlergeno,
    reordenar,
    subirFoto,
    quitarFoto,
  };
}

export type Menu = ReturnType<typeof useMenu>;
