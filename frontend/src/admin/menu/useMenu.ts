import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { nombreDeClave } from '../../comensal/menu/filtros';
import { ErrorApi } from '../../compartido/http';
import { dijoQueNo, mensajeDe as conSuEspera, sinSaber } from '../gestion/mensajes';
import { conPlazo } from '../gestion/plazo';
import { nombreGuardado } from './comoLoGuarda';
import { cambiosPorRespuesta, loQueCambio, loTieneMarcado, preguntasDe, sobreElDeHoy, yaDiceQueNo, type Completo, type Cosas, type Pregunta } from './loEscrito';
import { conLoEnDuda, hayQueLeer, loQueSeManda, quedoEntero, yaConsta, type RespuestaEnDuda, SIN_SABER, YA_ESTA, type Envio } from './loQueSeManda';
import { conLoVisto, mandarConRespuestas } from './marchaAtras';
import { cargarPlatillos, type ServicioMenu } from './servicio';
import type { Categoria, Platillo, PlatilloNuevo } from './tipos';
import { useInterruptores } from './useInterruptores';

export type EstadoMenu = { tipo: 'cargando' } | { tipo: 'error'; mensaje: string } | { tipo: 'listo' };

/** Pausa de las flechas antes de mandar el orden final (varias pulsaciones = un solo POST). */
export const ESPERA_FLECHAS_MS = 400;
const CLAVE_SIN_CATEGORIA_COLA = '__sin_categoria__';

interface ColaReordenado {
  pendiente: string[] | null;
  activa: boolean;
  fallo: string | null;
  temporizador: ReturnType<typeof setTimeout> | null;
  categoriaId: string | null;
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

/** Dónde se quita: en la hoja del platillo, que se abre al tocarlo. Si al marcarlo se fue una etiqueta, también se dice. */
const yaQuedoMarcado = ({ alergeno, choque }: Pregunta) => {
  const etiquetas = (choque?.etiquetas ?? []).map((x) => `«${nombreDeClave(x)}»`).join(' y ');
  const seFue = etiquetas && ` y se quitó ${etiquetas}`;
  return `${nombreDeClave(alergeno)} ya quedó marcado${seFue}. Si no lo lleva, toca el platillo y ${seFue ? 'corrígelo' : 'quítalo'}.`;
};

interface NuevoEnDuda {
  nombre: string;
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
  const [intento, setIntento] = useState(0);
  const [truncado, setTruncado] = useState(false);

  // Siempre lo último, para leer el valor previo sin volver inestables los callbacks.
  const refPlatillos = useRef<Platillo[]>([]);
  refPlatillos.current = platillos;
  /** Los platillos con algo de su hoja guardándose. No detiene sus interruptores (AC-47.21). */
  const enVuelo = useRef(new Set<string>());
  const colas = useRef(new Map<string, ColaReordenado>());
  /** Los platillos con una respuesta de alérgenos en camino. Aparte de `enVuelo`: no detiene marcar agotado (AC-47.21). */
  const contestando = useRef(new Set<string>());
  /** Cuántas respuestas de alérgenos se han guardado de cada platillo. */
  const contestaciones = useRef(new Map<string, number>());
  /** De cada platillo, las respuestas de alérgenos que se mandaron y no se sabe si quedaron. */
  const respuestasEnDuda = useRef(new Map<string, RespuestaEnDuda[]>());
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

  const aplicar = useCallback((id: string, parche: Partial<Platillo>) => {
    setPlatillos((ps) => ps.map((p) => (p.id === id ? { ...p, ...parche } : p)));
  }, []);

  const comprobado = useCallback((id: string | null) => {
    setSinComprobar((antes) => (antes.has(id) ? new Map([...antes].filter(([otro]) => otro !== id)) : antes));
  }, []);

  /** Se queda con las respuestas en duda que cumplen algo. */
  const quedanEnDuda = useCallback((id: string, que: (x: RespuestaEnDuda) => boolean) => {
    const quedan = (respuestasEnDuda.current.get(id) ?? []).filter(que);
    if (quedan.length > 0) respuestasEnDuda.current.set(id, quedan);
    else respuestasEnDuda.current.delete(id);
  }, []);

  const reemplazar = useCallback(
    (nuevo: Platillo) => {
      quedanEnDuda(nuevo.id, (x) => !yaConsta(x, normalizar(nuevo)));
      setPlatillos((ps) => ps.map((p) => (p.id === nuevo.id ? conLoVisto(normalizar(nuevo), p) : p)));
      comprobado(nuevo.id);
    },
    [comprobado, quedanEnDuda],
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

  const interruptores = useInterruptores({ servicio, platillos: refPlatillos, aplicar, reemplazar, releer });
  const { alGuardarOtraCosa, cambio, mandando } = interruptores;

  const editar = useCallback(
    async (id: string, completo: Completo, abierto: Platillo, puesto: Cosas): Promise<void> => {
      const dudas = enDuda.current.get(id) ?? [];
      let envio: Envio = { abierto, cambios: loQueCambio(completo, abierto), suyo: new Set() };
      if (hayQueLeer(completo, abierto, puesto, dudas)) {
        const alLeer = alGuardarOtraCosa(id);
        const hoy = await conPlazo(() => releer(id)).catch((error: unknown) => {
          throw dudas.length === 0 || dijoQueNo(error) ? error : noSabemos(error, GUARDAR);
        });
        const loQueVa = hoy && loQueSeManda(completo, abierto, puesto, dudas, hoy);
        if (!loQueVa) throw new ErrorApi(0, 'CAMBIO_EN_OTRA_PANTALLA', CAMBIO_EN_OTRA_PANTALLA);
        envio = { abierto, ...loQueVa };
        if (Object.keys(envio.cambios).length === 0) return reemplazar(alLeer(hoy));
      }
      const alContestar = alGuardarOtraCosa(id);
      try {
        reemplazar(alContestar(await conPlazo((signal) => mandarConRespuestas(envio.cambios, (d) => servicio.cambiarPlatillo(id, d, signal)))));
        enDuda.current.delete(id);
      } catch (error) {
        if (dijoQueNo(error)) throw error; // no se aplicó nada, y lo que ya estaba en duda sigue en duda
        enDuda.current.set(id, [...dudas, envio]);
        throw noSabemos(error, GUARDAR);
      }
    },
    [alGuardarOtraCosa, reemplazar, releer, servicio],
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
      try {
        anadir([await conPlazo((signal) => mandarConRespuestas(nuevo, (d) => servicio.crearPlatillo(rid, d, signal)))]);
      } catch (error) {
        if (dijoQueNo(error)) throw error;
        nuevoEnDuda.current = { nombre: nuevo.nombre, conocidos };
        throw noSabemos(error, AGREGAR);
      }
      if (duda) olvidar(duda);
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
   * Lo que quizá quedó de lo que mandó una hoja ya cerrada, puesto en la lista. Devuelve si se pudo ver; si no, deja su aviso. Sin tocar
   * «Disponible», que puede estar guardándose.
   */
  const verComoQuedo = useCallback(
    async (id: string): Promise<boolean> => {
      if (!enDuda.current.has(id)) return true;
      const contestadas = contestaciones.current.get(id);
      const visto = refPlatillos.current.find((p) => p.id === id);
      const leido = await conPlazo(() => releer(id)).catch(() => undefined);
      if (!leido) {
        setSinComprobar((antes) => new Map(antes).set(id, `No sabemos si se guardó lo último que cambiaste en «${visto?.nombre ?? ''}».`));
        return false;
      }
      comprobado(id);
      cambio(id);
      const hoy = conLoVisto(leido, visto);
      const { nombre, descripcion, precio, categoria_id } = hoy;
      aplicar(id, {
        nombre,
        descripcion,
        precio,
        categoria_id,
        // Lo que se contestó en la lista después de esta lectura es más nuevo.
        ...(contestaciones.current.get(id) === contestadas ? lasMarcas(hoy) : {}),
      });
      return true;
    },
    [aplicar, cambio, comprobado, releer],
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
   * le enseñó, y la lista puede llevar abierta todo el día. Devuelve qué decir, o `null` si quedó. Sin respuesta al guardar no se sabe:
   * contestar otra vez vuelve a leer y, si ya quedó, no escribe. **«Sí lo lleva» lo deja marcado aunque antes se contestara que no** y
   * eso haya entrado o esté por entrar (`conLoEnDuda`). Al revés, ante la duda la marca se queda, y se dice cómo quitarla.
   */
  const contestarAlergeno = useCallback(
    async (id: string, pregunta: Pregunta, siLoLleva: boolean): Promise<string | null> => {
      if (contestando.current.has(id) || enVuelo.current.has(id) || mandando(id)) return 'Espera un momento: se está guardando otro cambio.';
      contestando.current.add(id);
      const { alergeno } = pregunta;
      const dudas = respuestasEnDuda.current.get(id) ?? [];
      const deEsta = dudas.filter((x) => x.alergeno === alergeno);
      /** Se contestó que no después de un «sí» sin respuesta, y ya está marcado. */
      const quedoMarcado = (p: Platillo) => !siLoLleva && loTieneMarcado(p, alergeno) && deEsta.some((x) => x.siLoLleva);
      /** Lo que falta escribir para que `p` quede como se contestó, y si ya está así. */
      const loQueFalta = (p: Platillo) => {
        const constan = deEsta.filter((x) => yaConsta(x, p));
        const igual =
          preguntasDe(p).find((x) => x.huella === pregunta.huella) ?? (siLoLleva ? sobreElDeHoy(p, pregunta, constan.length > 0) : undefined);
        const porEscribir = igual ? conLoEnDuda(cambiosPorRespuesta(p, igual, siLoLleva), { alergeno, siLoLleva }, dudas, p) : {};
        const nada = Object.keys(porEscribir).length === 0;
        return { porEscribir, nada, yaEsta: nada && (igual !== undefined || constan.some((x) => x.siLoLleva === siLoLleva) || (!siLoLleva && yaDiceQueNo(p, pregunta))) };
      };
      try {
        const leido = await conPlazo(() => releer(id));
        if (!leido) return 'Este platillo cambió en otra pantalla. Vuelve a cargar esta página para verlo.';
        const hoy = conLoVisto(leido, refPlatillos.current.find((p) => p.id === id));
        const { porEscribir, nada, yaEsta } = loQueFalta(hoy);
        if (nada) {
          // Nada que escribir. Sin tocar lo demás: «Disponible» puede estar guardándose.
          aplicar(id, { nombre: hoy.nombre, descripcion: hoy.descripcion, ...lasMarcas(hoy) });
          quedanEnDuda(id, (x) => (yaEsta ? x.alergeno !== alergeno : true) && !yaConsta(x, hoy));
          if (yaEsta) return null;
          return quedoMarcado(hoy) ? yaQuedoMarcado(pregunta) : 'Este platillo cambió en otra pantalla: míralo otra vez.';
        }
        const { no_lo_lleva: respuestas, ...cambios } = porEscribir;
        const lasConoce = leido.no_lo_lleva !== undefined;
        // «Marcar» sí lo guarda la versión anterior; quitar algo sin poder guardar por qué lo dejaría publicado sin decirlo.
        if (!lasConoce && !siLoLleva) return SIN_DONDE_GUARDARLA;
        const mandado = lasConoce && respuestas ? { ...cambios, no_lo_lleva: respuestas } : cambios;
        const guardado = await conPlazo((signal) => servicio.cambiarPlatillo(id, mandado, signal)).catch((error: unknown) => {
          if (dijoQueNo(error)) throw error;
          respuestasEnDuda.current.set(id, [...dudas, { alergeno, siLoLleva, mandado }]);
          throw noSabemos(error, null);
        });
        const editado = conLoVisto(normalizar(guardado), hoy);
        quedanEnDuda(id, (x) => x.alergeno !== alergeno && !yaConsta(x, editado));
        contestaciones.current.set(id, (contestaciones.current.get(id) ?? 0) + 1);
        cambio(id);
        aplicar(id, { ...lasMarcas(editado), actualizado_en: editado.actualizado_en });
        return quedoMarcado(editado) ? yaQuedoMarcado(pregunta) : null;
      } catch (error) {
        // Mientras se esperaba, otra respuesta («Disponible») pudo traerlo ya contestado: la pregunta se fue, y no hay nada que repetir.
        const ahora = refPlatillos.current.find((p) => p.id === id);
        return ahora && loQueFalta(ahora).yaEsta ? null : mensajeDe(error);
      } finally {
        contestando.current.delete(id);
      }
    },
    [aplicar, cambio, mandando, quedanEnDuda, releer, servicio],
  );

  /**
   * `ids` = los platillos activos de **una** categoría en el orden nuevo. La pantalla cambia al instante;
   * el POST sale por una cola **por categoría**: nunca hay dos en vuelo y, si llegan más cambios mientras
   * uno viaja, sólo se manda el último orden. Con `agrupar` (flechas del teclado) se espera ~400 ms sin
   * pulsar antes de mandar. Si alguno falla, al vaciarse la cola se vuelve a pedir esa categoría y se
   * pinta lo que diga el servidor (nunca una instantánea vieja que pise un cambio posterior).
   */
  const reordenar = useCallback(
    (categoriaId: string | null, ids: string[], agrupar = false) => {
      const clave = categoriaId ?? CLAVE_SIN_CATEGORIA_COLA;
      const posiciones = new Map(ids.map((id, i) => [id, i + 1]));
      setPlatillos((ps) => ps.map((p) => (posiciones.has(p.id) ? { ...p, orden: posiciones.get(p.id)! } : p)));
      setAviso(null);
      let estado = colas.current.get(clave);
      if (!estado) {
        estado = { pendiente: null, activa: false, fallo: null, temporizador: null, categoriaId };
        colas.current.set(clave, estado);
      }
      estado.pendiente = ids;
      if (estado.temporizador) clearTimeout(estado.temporizador);
      estado.temporizador = null;
      if (agrupar) {
        estado.temporizador = setTimeout(() => void drenar.current(clave), ESPERA_FLECHAS_MS);
      } else {
        void drenar.current(clave);
      }
    },
    [],
  );

  const recargarCategoria = useCallback(
    async (categoriaId: string | null) => {
      const { lista } = await cargarPlatillos(servicio, rid, true, undefined, categoriaId ?? undefined);
      setPlatillos((ps) => [
        ...ps.filter((p) => !(p.activo && (categoriaId === null || p.categoria_id === categoriaId))),
        ...lista.map((nuevo) => conLoVisto(normalizar(nuevo), ps.find((p) => p.id === nuevo.id))),
      ]);
    },
    [rid, servicio],
  );

  const drenar = useRef<(clave: string) => Promise<void>>(async () => undefined);
  drenar.current = async (clave: string) => {
    const estado = colas.current.get(clave);
    if (!estado || estado.activa) return;
    estado.activa = true;
    try {
      while (estado.pendiente) {
        const ids = estado.pendiente;
        estado.pendiente = null;
        try {
          await servicio.reordenarPlatillos(rid, ids);
        } catch (error) {
          estado.fallo = mensajeDe(error);
        }
      }
      if (estado.fallo !== null) {
        const mensaje = estado.fallo;
        estado.fallo = null;
        try {
          await recargarCategoria(estado.categoriaId);
        } catch {
          // Sin red para releer: la pantalla queda como estaba y el aviso lo dice.
        }
        setAviso(mensaje);
      }
    } finally {
      estado.activa = false;
    }
  };

  // Al salir de la pantalla no se pierde un orden que sólo esperaba su pausa.
  useEffect(() => {
    const todas = colas.current;
    return () => {
      for (const [clave, estado] of todas) {
        if (estado.temporizador) {
          clearTimeout(estado.temporizador);
          estado.temporizador = null;
          void drenar.current(clave);
        }
      }
    };
  }, []);

  const subirFoto = useCallback(
    async (id: string, archivo: Blob, nombre: string) => {
      marcar(id, true);
      const alContestar = alGuardarOtraCosa(id);
      try {
        const actualizado = await servicio.subirFoto(id, archivo, nombre);
        reemplazar(alContestar(actualizado));
        return actualizado;
      } finally {
        marcar(id, false);
      }
    },
    [alGuardarOtraCosa, marcar, reemplazar, servicio],
  );

  const quitarFoto = useCallback(
    async (id: string) => {
      marcar(id, true);
      const alContestar = alGuardarOtraCosa(id);
      try {
        const actualizado = await servicio.quitarFoto(id);
        reemplazar(alContestar(actualizado));
        return actualizado;
      } finally {
        marcar(id, false);
      }
    },
    [alGuardarOtraCosa, marcar, reemplazar, servicio],
  );

  const ordenados = useMemo(() => ordenar(platillos), [platillos]);

  return {
    estado,
    categorias,
    platillos: ordenados,
    interruptores,
    aviso,
    sinComprobar,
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
