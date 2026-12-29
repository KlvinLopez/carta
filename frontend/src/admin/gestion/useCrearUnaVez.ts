import { useCallback, useEffect, useRef, useState } from 'react';

import { nuevaClave } from '../../comensal/entrada/claveDeIntento';
import { iniciarRepeticion } from '../../comensal/entrada/repetirCambio';
import { ErrorApi, loDijoCarta, type UnaVez } from '../../compartido/http';
import { guardarIntento, leerIntento, olvidarIntento, VIGENCIA_INTENTO_MS, type Intento } from './intentos';
import { dijoQueNo } from './mensajes';
import { conPlazo } from './plazo';

/** Se pidió crear y no se sabe si quedó. */
export interface Duda<P> {
  /** Lo último que se mandó, entero; `null` si de antes de recargar sólo quedó lo de `datos`. */
  pedido: P | null;
  datos: unknown;
  /** Se está repitiendo sola. Si no, espera un toque. */
  sola: boolean;
}

export interface ComoQuedo {
  /** El servidor ya lo había creado: esta respuesta no creó nada. Puede pasar con un solo toque (ver abajo). */
  repetida: boolean;
  /** Con este intento se mandaron cosas distintas, o no se sabe qué se mandó: lo creado puede no ser lo de ahora. */
  otro: boolean;
  /** Antes hubo otra que se quedó sin respuesta, aquí o en otra pestaña. */
  hubo: boolean;
}

interface Opciones<P, R> {
  /** Dónde se recuerda: uno por cada cosa que sólo debe crearse una vez (`restaurante`, `mesas/<rid>`). */
  lugar: string;
  mandar(pedido: P, unaVez: UnaVez, signal: AbortSignal): Promise<R>;
  /** Lo que se crea, sin lo que sólo acompaña a la petición (la versión de los términos). */
  contenido(pedido: P): unknown;
  /** Lo que se guarda en el navegador: nada de una persona ni un código. */
  recordar(pedido: P): unknown;
  /** Al revés: el pedido entero, si lo guardado alcanza. */
  recuperar(datos: unknown): P | null;
  /** ¿Ese rechazo lo da la operación después de buscar la clave? Entonces un intento anterior tampoco creó nada. */
  aclara(error: ErrorApi): boolean;
  alCrear(creado: R, como: ComoQuedo): void;
  /** El servidor dijo que no. Mientras termina, el botón sigue ocupado. */
  alNegar(error: ErrorApi): void | Promise<void>;
}

type Respuesta<R> = { ok: true; creado: R; repetida: boolean } | { ok: false; motivo: 'no'; error: ErrorApi } | { ok: false; motivo: 'sin_respuesta'; reintentarEn: number | null };

const igual = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Crear algo una sola vez aunque se pierda la respuesta (T-4.134). El servidor recuerda la clave del intento: con ella
 * devuelve lo que ya creó. Por eso **la clave se conserva hasta saber qué pasó**, también si la persona cambia lo que pide: con
 * una nueva, la petición que se creía perdida podría confirmar después y serían dos.
 *
 * - Sin respuesta (sin red, 408, 429, un 5xx, algo ilegible o que no escribió Carta) se repite sola lo mismo con el ritmo y el
 *   plazo de `iniciarRepeticion`; pasado, espera un toque en «Comprobar».
 * - El navegador también repite: Chromium reenvía solo un POST cuando la conexión que reusaba se cae sin contestar (medido el 29
 *   de diciembre de 2026, 04 §11, fila T-4.134). Sin la clave, un solo toque creaba dos.
 * - Un 4xx de Carta es un no. Si antes hubo una sin respuesta, sólo aclara ésa si lo dio la propia operación (`aclara`): un 401
 *   o un campo mal escrito no dicen nada de ella.
 * - Al recargar, o en otra pestaña, no se manda nada sin un toque.
 *
 * Límite conocido: con la pantalla abierta y en duda más de 23 h, el intento caduca y tocar otra vez crea otro.
 */
export function useCrearUnaVez<P, R>(opciones: Opciones<P, R>) {
  const { lugar } = opciones;
  const vigente = useRef(opciones);
  vigente.current = opciones;

  const [enviando, setEnviando] = useState(false);
  const [duda, setDuda] = useState<Duda<P> | null>(() => {
    const guardado = leerIntento(lugar);
    if (!guardado || guardado.quedo !== undefined) return null;
    return { pedido: opciones.recuperar(guardado.datos), datos: guardado.datos, sola: false };
  });
  const [repeticion, setRepeticion] = useState<{ pedido: P; desde: number; alInstante: boolean; pedidaS: number | null } | null>(null);
  const [enCamino, setEnCamino] = useState(false);

  /** El intento de esta pantalla mientras no se sepa cómo terminó; `primero`, lo que mandó la primera vez, si se sabe. */
  const actual = useRef<{ intento: Intento; primero: unknown; otro: boolean } | null>(null);
  /** Lo que quedó antes de este momento la pantalla ya lo sabe, o lo pudo saber al leer. */
  const visto = useRef(Date.now());
  const enCurso = useRef(false);
  /** La persona cambió lo que pide después de tocar: lo de antes no se repite solo. */
  const cambio = useRef(false);
  const montada = useRef(true);
  useEffect(() => {
    montada.current = true;
    return () => void (montada.current = false);
  }, []);

  /** La clave con que sale este pedido: la del intento en duda, de aquí o de otra pestaña, o una nueva. */
  function tomarIntento(pedido: P): { clave: string; habia: boolean } {
    const { recordar, recuperar, contenido } = vigente.current;
    const datos = recordar(pedido);
    if (actual.current && Date.now() - actual.current.intento.desde >= VIGENCIA_INTENTO_MS) actual.current = null;
    if (!actual.current) {
      const g = leerIntento(lugar);
      // Otra pestaña lo tiene en duda, o creó lo mismo después de abrirse ésta: es el mismo intento.
      if (g && (g.quedo === undefined || (g.quedo > visto.current && igual(g.datos, datos)))) {
        const antes = recuperar(g.datos);
        actual.current = { intento: { clave: g.clave, desde: g.desde, datos }, primero: antes && contenido(antes), otro: antes === null };
      }
    }
    const habia = actual.current !== null;
    if (!actual.current) actual.current = { intento: { clave: nuevaClave(), desde: Date.now(), datos }, primero: contenido(pedido), otro: false };
    const a = actual.current;
    a.intento = { ...a.intento, datos };
    if (!igual(a.primero, contenido(pedido))) a.otro = true;
    guardarIntento(lugar, a.intento);
    return { clave: a.intento.clave, habia };
  }

  async function pedir(pedido: P, clave: string, signal?: AbortSignal): Promise<Respuesta<R>> {
    let repetida = false;
    try {
      const creado = await conPlazo((s) => vigente.current.mandar(pedido, { clave, alRepetir: () => void (repetida = true) }, s), signal);
      return { ok: true, creado, repetida };
    } catch (error) {
      if (dijoQueNo(error) && loDijoCarta(error)) return { ok: false, motivo: 'no', error };
      return { ok: false, motivo: 'sin_respuesta', reintentarEn: error instanceof ErrorApi ? error.reintentarEn : null };
    }
  }

  /** Lo que contestó el servidor. `habia`: antes de ésta hubo otra sin respuesta. */
  async function contestado(r: Exclude<Respuesta<R>, { motivo: 'sin_respuesta' }>, pedido: P, clave: string, habia: boolean) {
    if (r.ok) {
      const quedo = Date.now();
      const guardado = leerIntento(lugar);
      // Otra pestaña pudo mandar algo distinto con la misma clave.
      const enOtra = guardado?.clave === clave && !igual(guardado.datos, vigente.current.recordar(pedido));
      const como = { repetida: r.repetida, otro: enOtra || (actual.current?.otro ?? false), hubo: habia };
      // Si ya no está es que salió la cuenta: no se vuelve a escribir nada suyo.
      if (guardado?.clave === clave) guardarIntento(lugar, { ...guardado, quedo });
      actual.current = null;
      visto.current = quedo;
      if (!montada.current) return;
      setDuda(null);
      setRepeticion(null);
      vigente.current.alCrear(r.creado, como);
      return;
    }
    const sinDuda = !habia || vigente.current.aclara(r.error);
    if (sinDuda) {
      // Lo que lo rechazó rechaza igual a la que se creía perdida, si llega tarde: la siguiente clave puede ser otra.
      olvidarIntento(lugar, clave);
      actual.current = null;
    }
    if (!montada.current) return;
    setRepeticion(null);
    setDuda(sinDuda ? null : { pedido, datos: vigente.current.recordar(pedido), sola: false });
    await vigente.current.alNegar(r.error);
  }

  async function crear(pedido: P) {
    if (enCurso.current) return;
    enCurso.current = true;
    cambio.current = false;
    const desde = Date.now();
    setRepeticion(null);
    setEnviando(true);
    const { clave, habia } = tomarIntento(pedido);
    const r = await pedir(pedido, clave);
    if (r.ok || r.motivo === 'no') await contestado(r, pedido, clave, habia);
    else if (montada.current) {
      const sola = !cambio.current;
      setDuda({ pedido, datos: vigente.current.recordar(pedido), sola });
      if (sola) setRepeticion({ pedido, desde, alInstante: false, pedidaS: r.reintentarEn });
    }
    enCurso.current = false;
    if (montada.current) setEnviando(false);
  }

  /** El mismo intento otra vez, tal cual: si ya quedó, llega lo que quedó. */
  function comprobar() {
    if (!duda || duda.pedido === null || enCamino || enCurso.current) return;
    setDuda({ ...duda, sola: true });
    setRepeticion({ pedido: duda.pedido, desde: Date.now(), alInstante: true, pedidaS: null });
  }

  /** La persona está cambiando lo que pidió: lo de antes ya no sale solo. */
  const pausar = useCallback(() => {
    cambio.current = true;
    setRepeticion(null);
    setDuda((d) => (d?.sola ? { ...d, sola: false } : d));
  }, []);

  const deAhora = useRef({ tomarIntento, pedir, contestado });
  deAhora.current = { tomarIntento, pedir, contestado };
  useEffect(() => {
    if (!repeticion) return;
    const { pedido, ...ritmo } = repeticion;
    const { clave } = deAhora.current.tomarIntento(pedido);
    const r = iniciarRepeticion<Respuesta<R>>({
      ...ritmo,
      repetir: (signal) => deAhora.current.pedir(pedido, clave, signal),
      alEnviar: setEnCamino,
      alContestar: (respuesta) => {
        if (!respuesta.ok && respuesta.motivo === 'sin_respuesta') return; // `iniciarRepeticion` no la entrega
        setEnviando(true);
        void deAhora.current.contestado(respuesta, pedido, clave, true).finally(() => montada.current && setEnviando(false));
      },
      alVencer: () => {
        setRepeticion(null);
        setDuda((d) => d && { ...d, sola: false });
      },
    });
    return () => {
      r.detener();
      setEnCamino(false);
    };
  }, [repeticion]);

  return {
    /** Hay un toque sin contestar. */
    enviando,
    duda,
    /** Hay una repetición en camino. */
    enCamino,
    crear,
    comprobar,
    pausar,
  };
}
