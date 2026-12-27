import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { ErrorApi } from '../../compartido/http';
import { dijoQueNo, mensajeDe as conSuEspera, sinSaber } from '../gestion/mensajes';
import { conPlazo } from '../gestion/plazo';
import { cambiosPorRespuesta, loQueCambio, preguntasDe, type Completo, type Decidido, type Pregunta } from './loEscrito';
import { hayQueLeer, loQueSeManda, SIN_SABER, type Envio } from './loQueSeManda';
import { conLoVisto, mandarConRespuestas } from './marchaAtras';
import { cargarPlatillos, type ServicioMenu } from './servicio';
import type { Categoria, Platillo, PlatilloNuevo } from './tipos';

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

function noSabemos(error: unknown): ErrorApi {
  const texto = [error instanceof ErrorApi && error.message, sinSaber('Guardar cambios')].filter(Boolean).join(' ');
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

function ordenar(lista: Platillo[]): Platillo[] {
  return [...lista].sort((a, b) => a.orden - b.orden || a.nombre.localeCompare(b.nombre, 'es'));
}

/**
 * Estado de la pantalla de menú: categorías y platillos (activos y dados de baja) del restaurante, y
 * las escrituras. Los interruptores y el reordenado son **optimistas**: la pantalla cambia al tocar y
 * vuelve atrás, con un aviso, si el servidor rechaza el cambio. Un platillo con una escritura en vuelo
 * no acepta otra hasta terminar (`pendientes`), así la reversión nunca pisa un cambio posterior.
 */
export function useMenu(servicio: ServicioMenu, rid: string) {
  const [estado, setEstado] = useState<EstadoMenu>({ tipo: 'cargando' });
  const [categorias, setCategorias] = useState<Categoria[]>([]);
  const [platillos, setPlatillos] = useState<Platillo[]>([]);
  const [pendientes, setPendientes] = useState<ReadonlySet<string>>(new Set());
  const [aviso, setAviso] = useState<string | null>(null);
  /** De qué platillos no se sabe si quedó lo último ni se pudo ver (`null`: el nuevo). Aparte de `aviso`, que cada acción borra. */
  const [sinComprobar, setSinComprobar] = useState<ReadonlyMap<string | null, string>>(new Map());
  const [intento, setIntento] = useState(0);
  const [truncado, setTruncado] = useState(false);

  // Siempre lo último, para leer el valor previo sin volver inestables los callbacks.
  const refPlatillos = useRef<Platillo[]>([]);
  refPlatillos.current = platillos;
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
  /** El nombre del último platillo nuevo que quizá se creó. */
  const nuevoEnDuda = useRef<string | null>(null);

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

  const reemplazar = useCallback(
    (nuevo: Platillo) => {
      setPlatillos((ps) => ps.map((p) => (p.id === nuevo.id ? conLoVisto(normalizar(nuevo), p) : p)));
      comprobado(nuevo.id);
    },
    [comprobado],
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
    setPendientes(new Set(enVuelo.current));
  }, []);

  /** Un cambio de un solo campo con respuesta optimista y reversión si el servidor lo rechaza. */
  const cambiarCampo = useCallback(
    async (id: string, parche: Partial<Pick<Platillo, 'disponible' | 'activo'>>, escribir: () => Promise<Platillo | void>) => {
      if (enVuelo.current.has(id)) return;
      const previo = refPlatillos.current.find((p) => p.id === id);
      if (!previo) return;
      const antes: Partial<Platillo> = Object.fromEntries(
        Object.keys(parche).map((clave) => [clave, previo[clave as keyof Platillo]]),
      );
      marcar(id, true);
      setAviso(null);
      aplicar(id, parche);
      const contestadas = contestaciones.current.get(id);
      try {
        const respuesta = await escribir();
        if (respuesta) {
          // Si entretanto se contestó un alérgeno de este platillo, esta respuesta puede traer las marcas de antes.
          if (contestaciones.current.get(id) === contestadas) reemplazar(respuesta);
          else setPlatillos((ps) => ps.map((p) => (p.id === id ? { ...respuesta, ...lasMarcas(p) } : p)));
        }
      } catch (error) {
        aplicar(id, antes);
        setAviso(mensajeDe(error));
      } finally {
        marcar(id, false);
      }
    },
    [aplicar, marcar, reemplazar],
  );

  const poner = useCallback(
    (id: string, campo: 'disponible' | 'activo', valor: boolean) =>
      campo === 'activo' && !valor
        ? cambiarCampo(id, { activo: false }, () => servicio.darDeBaja(id))
        : cambiarCampo(id, { [campo]: valor }, () => servicio.cambiarPlatillo(id, { [campo]: valor })),
    [cambiarCampo, servicio],
  );

  const crear = useCallback(
    async ({ no_lo_lleva: respuestas, que_lleva: queLleva, ...loDemas }: Completo): Promise<void> => {
      // Vacío no viaja: la versión anterior rechaza lo que no conoce.
      const resto: PlatilloNuevo = queLleva ? { ...loDemas, que_lleva: queLleva } : loDemas;
      // Si la carta que cargó no las trae, el servidor no las conoce (la versión anterior, tras una marcha atrás).
      const viajan = respuestas.length > 0 && refPlatillos.current.every((p) => p.no_lo_lleva !== undefined);
      const nuevo: PlatilloNuevo = viajan ? { ...resto, no_lo_lleva: respuestas } : resto;
      try {
        const creado = normalizar(await mandarConRespuestas(nuevo, (d) => servicio.crearPlatillo(rid, d)));
        setPlatillos((ps) => [...ps, creado]);
      } catch (error) {
        if (!dijoQueNo(error)) nuevoEnDuda.current = nuevo.nombre;
        throw error;
      }
    },
    [rid, servicio],
  );

  const editar = useCallback(
    async (id: string, completo: Completo, abierto: Platillo, decidido: Decidido): Promise<void> => {
      const dudas = enDuda.current.get(id) ?? [];
      let envio: Envio = { abierto, cambios: loQueCambio(completo, abierto), decidido };
      if (hayQueLeer(envio.cambios, decidido, dudas)) {
        const hoy = await conPlazo(() => releer(id)).catch((error: unknown) => {
          throw dudas.length === 0 || dijoQueNo(error) ? error : noSabemos(error);
        });
        const loQueVa = hoy && loQueSeManda(completo, abierto, decidido, dudas, hoy);
        if (!loQueVa) throw new ErrorApi(0, 'CAMBIO_EN_OTRA_PANTALLA', CAMBIO_EN_OTRA_PANTALLA);
        envio = { abierto, ...loQueVa };
        if (Object.keys(envio.cambios).length === 0) return reemplazar(hoy);
      }
      try {
        reemplazar(await conPlazo((signal) => mandarConRespuestas(envio.cambios, (d) => servicio.cambiarPlatillo(id, d, signal))));
        enDuda.current.delete(id);
      } catch (error) {
        if (dijoQueNo(error)) throw error; // no se aplicó nada, y lo que ya estaba en duda sigue en duda
        enDuda.current.set(id, [...dudas, envio]);
        throw noSabemos(error);
      }
    },
    [reemplazar, releer, servicio],
  );

  /**
   * Crea (`id = null`) o edita; los errores (409, 422) suben al editor, que los pone junto al campo. `abierto` es el platillo como
   * estaba al empezar a editarlo, y `decidido`, lo que la persona quitó o puso aunque se vea igual (`loQueSeManda.ts`).
   */
  const guardar = useCallback(
    async (id: string | null, completo: Completo, abierto: Platillo | null, decidido: Decidido): Promise<void> => {
      if (id === null || !abierto) {
        const enCamino = crear(completo);
        guardando.current.set(null, enCamino);
        return enCamino.finally(() => guardando.current.delete(null));
      }
      const cambios = loQueCambio(completo, abierto);
      if (Object.keys(cambios).length === 0 && !hayQueLeer(cambios, decidido, enDuda.current.get(id) ?? [])) return;
      if (enVuelo.current.has(id) || contestando.current.has(id)) {
        throw new ErrorApi(0, 'OCUPADO', 'Espera un momento: se está guardando otro cambio.');
      }
      marcar(id, true);
      const enCamino = editar(id, completo, abierto, decidido);
      guardando.current.set(id, enCamino);
      try {
        await enCamino;
      } finally {
        guardando.current.delete(id);
        marcar(id, false);
      }
    },
    [crear, editar, marcar],
  );

  /** Se cerró la hoja de un platillo nuevo que quizá se creó: si está, aparece. Lo demás de la lista no se toca. */
  const buscarElNuevo = useCallback(async (): Promise<void> => {
    const nombre = nuevoEnDuda.current;
    if (nombre === null) return;
    try {
      const { lista } = await cargarPlatillos(servicio, rid, true);
      nuevoEnDuda.current = null;
      comprobado(null);
      setPlatillos((ps) => [...ps, ...lista.filter((x) => ps.every((p) => p.id !== x.id)).map(normalizar)]);
    } catch {
      setSinComprobar((antes) => new Map(antes).set(null, `No sabemos si se agregó «${nombre}».`));
    }
  }, [comprobado, rid, servicio]);

  /**
   * La hoja se cerró. Si no se sabe si quedó lo que mandó, Menú enseña lo que haya; sin tocar «Disponible», que puede estar
   * guardándose.
   */
  const alCerrarLaHoja = useCallback(
    async (id: string | null): Promise<void> => {
      await guardando.current.get(id)?.catch(() => undefined);
      if (id === null) return buscarElNuevo();
      const dudas = enDuda.current.get(id);
      if (!dudas) return;
      const contestadas = contestaciones.current.get(id);
      const visto = refPlatillos.current.find((p) => p.id === id);
      const leido = await conPlazo(() => releer(id)).catch(() => undefined);
      if (enDuda.current.get(id) !== dudas) return; // otra hoja ya guardó, o tampoco supo
      if (!leido) {
        setSinComprobar((antes) => new Map(antes).set(id, `No sabemos si se guardó lo último que cambiaste en «${visto?.nombre ?? ''}».`));
        return;
      }
      comprobado(id);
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
    },
    [aplicar, buscarElNuevo, comprobado, releer],
  );

  /**
   * Lo que el dueño contestó en la lista de lo ya publicado (AC-47.9). Relee antes de escribir: la respuesta vale por lo que se
   * le enseñó, y la lista puede llevar abierta todo el día. Devuelve por qué no quedó, o `null` si quedó.
   */
  const contestarAlergeno = useCallback(
    async (id: string, pregunta: Pregunta, siLoLleva: boolean): Promise<string | null> => {
      if (contestando.current.has(id) || enVuelo.current.has(id)) return 'Espera un momento: se está guardando otro cambio.';
      contestando.current.add(id);
      try {
        const leido = await releer(id);
        if (!leido) return 'Este platillo cambió en otra pantalla. Vuelve a cargar esta página para verlo.';
        const hoy = conLoVisto(leido, refPlatillos.current.find((p) => p.id === id));
        const igual = preguntasDe(hoy).find((x) => x.huella === pregunta.huella);
        if (!igual) {
          // Sin tocar lo demás: «Disponible» puede estar guardándose.
          aplicar(id, { nombre: hoy.nombre, descripcion: hoy.descripcion, ...lasMarcas(hoy) });
          return 'Este platillo cambió en otra pantalla: míralo otra vez.';
        }
        const { no_lo_lleva: respuestas, ...cambios } = cambiosPorRespuesta(hoy, igual, siLoLleva);
        const lasConoce = leido.no_lo_lleva !== undefined;
        // «Marcar» sí lo guarda la versión anterior; quitar algo sin poder guardar por qué lo dejaría publicado sin decirlo.
        if (!lasConoce && !siLoLleva) return SIN_DONDE_GUARDARLA;
        const mandado = lasConoce && respuestas ? { ...cambios, no_lo_lleva: respuestas } : cambios;
        const editado = conLoVisto(normalizar(await servicio.cambiarPlatillo(id, mandado)), hoy);
        contestaciones.current.set(id, (contestaciones.current.get(id) ?? 0) + 1);
        aplicar(id, { ...lasMarcas(editado), actualizado_en: editado.actualizado_en });
        return null;
      } catch (error) {
        return mensajeDe(error);
      } finally {
        contestando.current.delete(id);
      }
    },
    [aplicar, releer, servicio],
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
      try {
        const actualizado = await servicio.subirFoto(id, archivo, nombre);
        reemplazar(actualizado);
        return actualizado;
      } finally {
        marcar(id, false);
      }
    },
    [marcar, reemplazar, servicio],
  );

  const quitarFoto = useCallback(
    async (id: string) => {
      marcar(id, true);
      try {
        const actualizado = await servicio.quitarFoto(id);
        reemplazar(actualizado);
        return actualizado;
      } finally {
        marcar(id, false);
      }
    },
    [marcar, reemplazar, servicio],
  );

  const ordenados = useMemo(() => ordenar(platillos), [platillos]);

  return {
    estado,
    categorias,
    platillos: ordenados,
    pendientes,
    aviso,
    sinComprobar,
    truncado,
    descartarAviso: useCallback(() => setAviso(null), []),
    reintentar: useCallback(() => setIntento((n) => n + 1), []),
    poner,
    guardar,
    alCerrarLaHoja,
    contestarAlergeno,
    reordenar,
    subirFoto,
    quitarFoto,
  };
}

export type Menu = ReturnType<typeof useMenu>;
