import { useCallback, useEffect, useRef, useState } from 'react';

import { nuevaClave } from '../../comensal/entrada/claveDeIntento';
import { iniciarRepeticion } from '../../comensal/entrada/repetirCambio';
import { ErrorApi, loDijoCarta, type UnaVez } from '../../compartido/http';
import { escucharIntento, guardarIntento, leerIntento, negarIntento, olvidarIntento, VIGENCIA_INTENTO_MS, type Intento } from './intentos';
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
  /** La persona siguió escribiendo después de tocar: lo creado puede no ser lo que dice la pantalla. */
  cambio: boolean;
}

/** Qué dice un rechazo de lo que se mandó antes con la misma clave: nada, que lo que fuera **igual** no creó ni creará nada, o
 * que nada de lo mandado. */
export type Aclara = 'nada' | 'lo_mismo' | 'todo';

interface Opciones<P, R> {
  /** Dónde se recuerda: uno por cada cosa que sólo debe crearse una vez (`restaurante`, `mesas/<rid>`). */
  lugar: string;
  /** `repite`: sale solo, o por «Comprobar». Lo pesado no se manda otra vez sin un toque: basta preguntar con la clave. */
  mandar(pedido: P, unaVez: UnaVez, signal: AbortSignal, repite: boolean): Promise<R>;
  /** Lo que se espera la respuesta a un toque, si `PLAZO_MS` no alcanza (subir un archivo). Las repeticiones, siempre `PLAZO_MS`. */
  plazo?: number;
  /** Un 408, un 429 o un 5xx que esta operación contesta **después** de buscar la clave: es un no, y trae qué decir. */
  tambienEsNo?(error: ErrorApi): boolean;
  /**
   * Al preguntar: un 4xx que sólo dice «hasta ahora no». Lo que un toque mandó en `enviado` puede seguir su camino en el servidor, así que
   * es lo mismo que no saber, y se sigue preguntando.
   */
  todaviaNo?(error: ErrorApi, enviado: number): boolean;
  /** Lo que se guarda en el navegador: nada de una persona ni un código. */
  recordar(pedido: P): unknown;
  /** Al revés: el pedido entero, si lo guardado alcanza. */
  recuperar(datos: unknown): P | null;
  /** Lo que da la operación **después** de buscar la clave; lo de antes de buscarla (un 401, un campo malo) no aclara nada. */
  aclara(error: ErrorApi): Aclara;
  /** Si es lo mismo que se mandó antes, cuando no basta comparar los dos pedidos enteros. */
  esElMismo?(antes: P, ahora: P): boolean;
  ids(creado: R): string[];
  /** Lo creado, leído como está ahora; `null` si no se puede. Sin mandar nada: lo creó otra pestaña o una pantalla que se cerró. */
  releer(ids: string[], signal: AbortSignal): Promise<R | null>;
  alCrear(creado: R, como: ComoQuedo): void;
  /** El servidor dijo que no. Mientras termina, el botón sigue ocupado. */
  alNegar(error: ErrorApi): void | Promise<void>;
  /**
   * La duda se quita sin una respuesta a esta pantalla: hay que decirlo. `no_quedo`: el servidor se lo negó a otra. `caduco`:
   * el servidor ya no recuerda la clave y preguntarle crearía otro. `false` la deja como está.
   */
  alQuitarLaDuda(porque: 'no_quedo' | 'caduco', datos: unknown): boolean | Promise<boolean>;
}

type Contestada<R> = { ok: true; creado: R; repetida: boolean } | { ok: false; motivo: 'no'; error: ErrorApi };
type Respuesta<R> = Contestada<R> | { ok: false; motivo: 'sin_respuesta'; reintentarEn: number | null };

/** Un intento sin resolver: lo último que se mandó con su clave. */
interface SinResolver<P> {
  clave: string;
  desde: number;
  /** Cuándo lo mandó el último toque. */
  enviado: number;
  pedido: P | null;
  datos: unknown;
  varios: boolean;
}

const igual = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const vencido = (a: { desde: number }) => Date.now() - a.desde >= VIGENCIA_INTENTO_MS;
const comoDuda = <P>({ pedido, datos }: SinResolver<P>, sola = false): Duda<P> => ({ pedido, datos, sola });

/**
 * Crear algo una sola vez aunque se pierda la respuesta (T-4.134). El servidor recuerda la clave del intento: con ella
 * devuelve lo que ya creó. Por eso **la clave se conserva hasta saber qué pasó**, también si la persona cambia lo que pide: con
 * una nueva, la petición que se creía perdida podría confirmar después y serían dos.
 *
 * - **Mientras la duda está en pantalla se usa su clave**, diga lo que diga el navegador: la pantalla promete que no se crea
 *   otro. Si otra pestaña, o la pantalla que se cerró, supo cómo terminó, ésta lo oye, lee lo creado y lo dice.
 * - Sin respuesta (sin red, 408, 429, un 5xx, algo ilegible o que no escribió Carta) se repite sola lo mismo con el ritmo y el
 *   plazo de `iniciarRepeticion`; pasado, espera un toque en «Comprobar».
 * - El navegador también repite: Chromium reenvía solo un POST cuando la conexión que reusaba se cae sin contestar (medido el 29
 *   de diciembre de 2026, 04 §11, fila T-4.134). Sin la clave, un solo toque creaba dos.
 * - Un 4xx de Carta es un no **a lo que se acaba de mandar**. Lo que se mandó antes sigue en duda, tal como estaba, salvo que el
 *   rechazo valga también para ello (`aclara`).
 * - Al recargar, o en otra pestaña, no se manda nada sin un toque.
 * - A las 23 h el servidor está por olvidar la clave: el toque siguiente no manda nada, quita la duda y lo dice.
 */
export function useCrearUnaVez<P, R>(opciones: Opciones<P, R>) {
  const { lugar } = opciones;
  const vigente = useRef(opciones);
  vigente.current = opciones;

  const deGuardado = (g: Intento): SinResolver<P> => ({
    clave: g.clave,
    desde: g.desde,
    enviado: g.enviado ?? g.desde,
    pedido: vigente.current.recuperar(g.datos),
    datos: g.datos,
    varios: g.varios === true,
  });
  const [inicial] = useState(() => {
    const g = leerIntento(lugar);
    return g && g.quedo === undefined ? deGuardado(g) : null;
  });
  /** El intento de esta pantalla mientras no se sepa cómo terminó. Fuera de un envío, `duda` es lo que se ve de él. */
  const actual = useRef(inicial);
  const [duda, setDuda] = useState<Duda<P> | null>(inicial && comoDuda(inicial));
  const [enviando, setEnviando] = useState(false);
  const [repeticion, setRepeticion] = useState<{ desde: number; alInstante: boolean; pedidaS: number | null } | null>(null);
  const [enCamino, setEnCamino] = useState(false);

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

  /** Ocupa la pantalla mientras `hacer` termina: nada más sale entre tanto. */
  async function ocupada(hacer: () => Promise<void>) {
    enCurso.current = true;
    setEnviando(true);
    try {
      await hacer();
    } finally {
      enCurso.current = false;
      if (montada.current) setEnviando(false);
    }
  }

  /** Deja en `actual` el intento con que sale este pedido y devuelve lo que estaba en duda antes. */
  function tomarIntento(pedido: P): SinResolver<P> | null {
    const datos = vigente.current.recordar(pedido);
    const g = leerIntento(lugar);
    // Sin duda en pantalla: otra pestaña lo tiene en duda, o creó lo mismo después de abrirse ésta. Es el mismo intento.
    const deOtra = g && (g.quedo === undefined || (g.quedo > visto.current && igual(g.datos, datos)));
    const antes = actual.current ?? (deOtra ? deGuardado(g) : null);
    const enviado = Date.now();
    actual.current = {
      clave: antes?.clave ?? nuevaClave(),
      desde: antes?.desde ?? enviado,
      enviado,
      pedido,
      datos,
      varios: antes !== null && (antes.varios || !esElMismo(antes.pedido, pedido) || otraMando(g, antes)),
    };
    guardar(actual.current);
    return antes;
  }

  const guardar = ({ clave, desde, enviado, datos, varios }: SinResolver<P>) =>
    guardarIntento(lugar, { clave, desde, datos, ...(enviado !== desde && { enviado }), ...(varios && { varios }) });

  /** Sin el pedido entero de antes no se sabe: el restaurante no guarda su domicilio ni su teléfono. */
  const esElMismo = (antes: P | null, ahora: P) => antes !== null && (vigente.current.esElMismo ?? igual)(antes, ahora);

  /** Otra pestaña mandó algo distinto con la misma clave. */
  const otraMando = (g: Intento | null, a: SinResolver<P>) => g?.clave === a.clave && ((g.varios === true && !a.varios) || !igual(g.datos, a.datos));

  /** `signal`, el de la repetición. Sin él la pidió un toque. */
  async function pedir(pedido: P, { clave, enviado }: SinResolver<P>, signal?: AbortSignal): Promise<Respuesta<R>> {
    const repite = signal !== undefined;
    let repetida = false;
    try {
      const unaVez: UnaVez = { clave, alRepetir: () => void (repetida = true) };
      const { plazo } = vigente.current;
      const creado = await conPlazo((s) => vigente.current.mandar(pedido, unaVez, s, repite), signal, repite ? undefined : plazo);
      return { ok: true, creado, repetida };
    } catch (error) {
      const no = dijoQueNo(error) || (error instanceof ErrorApi && vigente.current.tambienEsNo?.(error));
      const puedeCambiar = repite && error instanceof ErrorApi && vigente.current.todaviaNo?.(error, enviado);
      if (no && !puedeCambiar && loDijoCarta(error)) return { ok: false, motivo: 'no', error: error as ErrorApi };
      return { ok: false, motivo: 'sin_respuesta', reintentarEn: error instanceof ErrorApi ? error.reintentarEn : null };
    }
  }

  function terminar(creado: R, como: ComoQuedo) {
    actual.current = null;
    visto.current = Date.now();
    if (!montada.current) return;
    setDuda(null);
    setRepeticion(null);
    vigente.current.alCrear(creado, como);
  }

  /** Lo que contestó el servidor a `mio`. `antes`: lo que ya estaba en duda con esa clave. */
  async function contestado(r: Contestada<R>, mio: SinResolver<P>, antes: SinResolver<P> | null) {
    const g = leerIntento(lugar);
    const varios = mio.varios || otraMando(g, mio);
    if (r.ok) {
      // Si ya no está es que salió la cuenta: no se vuelve a escribir nada suyo.
      if (g?.clave === mio.clave) guardarIntento(lugar, { ...g, quedo: Date.now(), ids: vigente.current.ids(r.creado) });
      return terminar(r.creado, { repetida: r.repetida, otro: varios, hubo: antes !== null, cambio: cambio.current });
    }
    const aclara = vigente.current.aclara(r.error);
    const sinDuda = aclara === 'todo' || (!varios && (antes === null || aclara === 'lo_mismo'));
    actual.current = sinDuda ? null : antes;
    if (sinDuda) (aclara === 'nada' ? olvidarIntento : negarIntento)(lugar, mio.clave);
    // Lo negado ya no está en duda: lo de antes sí, y es lo que tiene que verse al recargar.
    else if (antes && g?.clave === mio.clave && !otraMando(g, mio)) guardar(antes);
    if (!montada.current) return;
    setRepeticion(null);
    setDuda(actual.current && comoDuda(actual.current));
    await vigente.current.alNegar(r.error);
  }

  async function crear(pedido: P) {
    if (enCurso.current) return;
    const vieja = actual.current;
    if (vieja && vencido(vieja)) return caducar(vieja);
    cambio.current = false;
    const desde = Date.now();
    setRepeticion(null);
    await ocupada(async () => {
      const antes = tomarIntento(pedido);
      const mio = actual.current!;
      const r = await pedir(pedido, mio);
      if (r.ok || r.motivo === 'no') return contestado(r, mio, antes);
      if (!montada.current) return;
      const sola = !cambio.current;
      setDuda(comoDuda(mio, sola));
      if (sola) setRepeticion({ desde, alInstante: false, pedidaS: r.reintentarEn });
    });
    ponerseAlDia();
  }

  /** El mismo intento otra vez, tal cual: si ya quedó, llega lo que quedó. */
  function comprobar() {
    const a = actual.current;
    if (!a || a.pedido === null || enCamino || enCurso.current) return;
    if (vencido(a)) return void caducar(a);
    cambio.current = false;
    setDuda(comoDuda(a, true));
    setRepeticion({ desde: Date.now(), alInstante: true, pedidaS: null });
  }

  async function quitar(a: SinResolver<P>, porque: 'no_quedo' | 'caduco') {
    setRepeticion(null);
    await ocupada(async () => {
      if (!(await vigente.current.alQuitarLaDuda(porque, a.datos))) return;
      olvidarIntento(lugar, a.clave);
      actual.current = null;
      if (montada.current) setDuda(null);
    });
  }
  const caducar = (a: SinResolver<P>) => quitar(a, 'caduco');

  /** La persona está cambiando lo que pidió: lo de antes ya no sale solo. */
  const pausar = useCallback(() => {
    cambio.current = true;
    setRepeticion(null);
    setDuda((d) => (d?.sola ? { ...d, sola: false } : d));
  }, []);

  /** Se supo por otro lado cómo terminó un intento. */
  function seSupo(como: 'quedo' | 'no', intento: Intento) {
    const a = actual.current;
    // Con un envío en camino lo dirá su respuesta.
    if (!montada.current || !a || a.clave !== intento.clave || enCurso.current) return;
    if (como === 'no') {
      // Lo que esta pantalla mandó distinto no se lo negaron a nadie; y si se repite sola, su respuesta dirá por qué no.
      if (!repeticion && !a.varios && igual(a.datos, intento.datos)) void quitar(a, 'no_quedo');
      return;
    }
    const { ids } = intento;
    if (!ids) return;
    setRepeticion(null);
    void ocupada(async () => {
      const creado = await conPlazo((s) => vigente.current.releer(ids, s)).catch(() => null);
      if (creado !== null) terminar(creado, { repetida: true, otro: true, hubo: true, cambio: cambio.current });
      else if (montada.current) setDuda(comoDuda(a)); // su clave lo sigue encontrando con un toque
    });
  }

  /** Lo que se supo mientras esta pantalla no podía oírlo. */
  function ponerseAlDia() {
    const g = actual.current && leerIntento(lugar);
    if (g && g.quedo !== undefined) seSupo('quedo', g);
  }

  const deAhora = useRef({ pedir, contestado, ocupada, seSupo, ponerseAlDia });
  deAhora.current = { pedir, contestado, ocupada, seSupo, ponerseAlDia };
  useEffect(() => {
    const dejar = escucharIntento(lugar, (como, intento) => deAhora.current.seSupo(como, intento));
    deAhora.current.ponerseAlDia();
    return dejar;
  }, [lugar]);

  useEffect(() => {
    const a = actual.current;
    if (!repeticion || !a || a.pedido === null) return;
    const { pedido } = a;
    const r = iniciarRepeticion<Respuesta<R>>({
      ...repeticion,
      repetir: (signal) => deAhora.current.pedir(pedido, a, signal),
      alEnviar: setEnCamino,
      alContestar: (respuesta) => {
        if (!respuesta.ok && respuesta.motivo === 'sin_respuesta') return; // `iniciarRepeticion` no la entrega
        void deAhora.current.ocupada(() => deAhora.current.contestado(respuesta, a, a));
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
    /** Para quien no podía releer cuando se supo: ya puede. */
    ponerseAlDia: useCallback(() => deAhora.current.ponerseAlDia(), []),
  };
}
