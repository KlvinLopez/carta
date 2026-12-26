/**
 * Cliente del canal de avisos (ADR-018, T-3.21). Toda pantalla que se entera de cambios lo usa: abre la
 * línea de su audiencia (`GET /p/sesion/eventos` el comensal, `GET /op/eventos` el personal) y, con cada
 * aviso cuya versión no es la suya, llama a la lectura de la pantalla con su ETag. El sondeo vive **sólo
 * aquí**, como respaldo y como modo degradado; ninguna pantalla programa el suyo.
 *
 * Reglas (ADR-018, puntos 4, 6, 7 y 8; AC-40.2 y AC-40.4 a AC-40.7):
 * - `hola` guarda la ventana de reconexión; `hola`, `cambio` y el latido con versión piden la lectura sólo
 *   si la versión anunciada no es la propia, y **la lectura dice cuál espera** (`X-Carta-Version`, T-4.87): si cae
 *   en otro worker que aún no procesó el aviso, ése lee la base en vez de contestar con su copia de antes. Si aun así
 *   la respuesta no la trae, se repite **una vez por versión**, entre 300 y 450 ms después; un aviso más nuevo sustituye
 *   a esa repetición. Los 300 ms son más que los 250 en que el servidor da por buena una copia que no es la esperada
 *   (`PUERTA_VERSION_S`): por eso la repetición siempre ve lo anunciado, por atrasado que vaya el aviso.
 * - **Toda lectura que termina se compara con lo último que dijo la línea viva**, no con lo que se anunció al pedirla:
 *   también la de volver a la app o a la red, y la que volaba cuando llegó un aviso que no pidió nada porque la pantalla
 *   ya tenía esa versión. Lo que dijo una línea que ya se cerró no cuenta: el `hola` de la siguiente lo vuelve a decir.
 * - La lectura de volver dice qué versión se ve: no la contesta un worker con algo más viejo. Las demás que no nacen de
 *   un aviso (respaldo, antes de recrear la línea, modo degradado) no esperan ninguna.
 * - Latido sin versión (`etag: null`): una lectura de respaldo como mucho cada 60 s sin aviso. Con versión:
 *   ninguna (compara y basta). El cliente atiende las dos formas.
 * - **Antes de recrear una línea cerrada lee el estado** (`EventSource` no deja ver el código HTTP): la
 *   lectura que dice «detenida» (410, 401: la pantalla muestra «la mesa se cerró» o reentra) apaga el canal;
 *   un 200 o un 304 la recrean con retroceso; un 429, un 5xx o la falta de red pasan al modo degradado.
 * - Tres intentos sin `hola` pasan al **modo degradado**: sondeo con el intervalo que da la pantalla (por fase
 *   de la mesa, o 5 s el personal; `null` = no preguntar) y un intento de línea cada 60 s. Una línea que
 *   siempre falla (404 de una ruta que aún no existe, 403 del borde) no puede volverse un bucle.
 * - Corte masivo (error de una línea sana, más de 30 s abierta, con la página visible): espera al azar dentro
 *   de la ventana del `hola` antes de leer y reconectar. El cierre programado del servidor (10 min ± 20 %,
 *   `retry: 3000`) lo reconecta el propio navegador una vez; el `hola` nuevo dice si hay algo que leer.
 * - **Una línea callada no es una línea viva** (AC-40.13, T-4.89). El servidor late tras 25 s sin mandar otra cosa: 40 s sin
 *   oír nada, contados desde el último mensaje, desde que se abrió o desde que el navegador la reconectó, son una línea
 *   caída que nadie cerró. Se cierra, se espera al azar en la ventana del `hola` (si se calló el servidor, son todos los
 *   teléfonos), se lee y se abre otra. No cuenta como línea sana: tres seguidas pasan al modo degradado, y una línea
 *   que viene de un silencio no se da por buena, ni apaga el sondeo, hasta que dice algo más que `hola`.
 * - **Una lectura que falló se reintenta siempre, y siempre a su hora** (T-4.95): con retroceso (3 s, 6 s… hasta 60 s) y
 *   nunca antes del `Retry-After`, con un tope: si pide más de 60 s, se reintenta cada 60 (`RETROCESO_LECTURA_MAX_MS`).
 *   También la que hizo la pantalla por su cuenta tras una acción, que lo dice con `fallida`, y en el modo degradado,
 *   donde la reintenta el sondeo aunque la fase no pregunte. Un latido con la versión que ya se ve no lo adelanta. Con
 *   otra lee en el acto, salvo que el servidor pidiera esperar: con el retroceso propio, una comanda que llegó con el
 *   servidor caído tardaba hasta 60 s en sonar. Lo que trae algo nuevo (un `cambio`, un `hola`, volver a la app o a la
 *   red, recrear una línea que cayó) también lee en el acto.
 * - Con la página oculta (`visibilitychange`, `pagehide`, `freeze`) no queda línea, lectura ni temporizador.
 *   Al volver a primer plano o a la red: lectura y línea inmediatas, sin azar.
 * - `fin` detiene la línea y avisa a la pantalla con el motivo, sin recrearla ni leer; `fin` con `reemplazada`
 *   (otra pestaña del mismo miembro) lee una vez y sigue en el modo degradado, con el reintento de cada 60 s.
 * - Un 429 de la línea (`DEMASIADAS_LINEAS`) no se ve desde `EventSource`: cuenta como un intento fallido más.
 */
import type { components } from '../api';

export type Hola = components['schemas']['Hola'];
export type Cambio = components['schemas']['Cambio'];
export type Latido = components['schemas']['Latido'];
export type Fin = components['schemas']['Fin'];
export type MensajeLinea = Hola | Cambio | Latido | Fin;
export type MotivoFin = Fin['motivo'];

/** Lo que el canal usa de `EventSource` (en las pruebas, `mocks/lineaSimulada.ts`). */
export interface FuenteEventos {
  readonly readyState: number;
  addEventListener(tipo: string, oyente: (evento: Event) => void): void;
  close(): void;
}

export const FUENTE_CONECTANDO = 0;
export const FUENTE_ABIERTA = 1;
export const FUENTE_CERRADA = 2;

/** Resultado de la lectura de la pantalla (`GET /p/sesion`, `GET /op/mesas`). */
export type Lectura =
  /** 200 (con su ETag nuevo, o `null` si no trajo) o 304 (el mismo ETag que se mandó). */
  | { tipo: 'ok'; etag: string | null }
  /** La pantalla descartó la respuesta (p. ej., pedida antes de un cambio de alias): leer otra vez enseguida. */
  | { tipo: 'otra_vez' }
  /** 410, 401 u otra sesión: la pantalla ya se encarga (cierre o reentrada) y el canal se apaga. */
  | { tipo: 'detenida' }
  /** 429, 5xx o sin red. */
  | { tipo: 'fallo'; reintentarEnS: number | null };

export interface OpcionesCanal {
  /** Ruta de la línea de la audiencia; nunca lleva mesa, sesión ni restaurante (salen del token). */
  ruta: string;
  /** `esperada`: la versión que anunció la línea (va en `X-Carta-Version`); `null` si la lectura no nace de un aviso. */
  leer: (etag: string | null, signal: AbortSignal, esperada: string | null) => Promise<Lectura>;
  /** Intervalo del modo degradado en ms (por fase de la mesa, o 5 s el personal); `null`: no preguntar. */
  intervaloDegradado: () => number | null;
  /** Por omisión, `new EventSource(ruta)`: mismo origen, la cookie de la audiencia viaja sola. */
  abrir?: (ruta: string) => FuenteEventos;
  /** La línea mandó `fin`: el motivo, por si la pantalla quiere decir algo. */
  alFin?: (motivo: MotivoFin) => void;
  azar?: () => number;
  documento?: Document;
  ventana?: Window;
}

export type ModoCanal = 'linea' | 'conectando' | 'degradado' | 'oculto' | 'detenido';

export interface Canal {
  readonly modo: ModoCanal;
  /**
   * La pantalla leyó por su cuenta (tras una acción) y pintó esta versión (`null`: no es de una sola). Con ella se
   * compara lo que anuncie la línea y, si no es la última que anunció, se repite una vez como tras cualquier aviso: la
   * pudo contestar un worker atrasado. Sin decirlo, el latido traería «la misma» y nadie volvería a leer (T-4.87).
   */
  pintada(version: string | null): void;
  /**
   * La pantalla leyó por su cuenta y falló (429, 5xx o sin red): el canal la reintenta como si fuera suya, para que el
   * aviso de fallo se vaya con la primera que conteste (T-4.95). Con una lectura en curso, manda su resultado. Con un
   * reintento o un sondeo pendiente no se pone otro ni se adelanta: sólo se atrasa si `reintentarEnS` pide más de lo que
   * le falta, y justo hasta ahí.
   */
  fallida(reintentarEnS: number | null): void;
  detener(): void;
}

export const FALLOS_ANTES_DE_DEGRADAR = 3;
/** Entre intentos de línea antes del modo degradado: 1 s y 2 s. */
export const RETROCESO_LINEA_MS = 1000;
export const REINTENTO_LINEA_DEGRADADO_MS = 60_000;
export const RESPALDO_MS = 60_000;
/** Lo mínimo antes de repetir. **Tiene que ser más que `PUERTA_VERSION_S`** del servidor (`app/services/sesion.py`). */
export const REPETIR_LECTURA_MS = 300;
/** Y hasta esto más, al azar: los teléfonos de un mismo aviso no repiten todos a la vez. */
export const REPETIR_LECTURA_AZAR_MS = 150;
/** Una línea que llevaba más de esto abierta estaba sana: su corte cuenta como corte masivo. */
export const LINEA_SANA_MS = 30_000;
/** El servidor cierra cada línea entre 8 y 12 min (AC-40.4): ese corte lo reconecta el navegador. */
export const VIDA_MINIMA_LINEA_MS = 8 * 60_000 - 5_000;
/** Una línea que no manda `hola` en este plazo (borde con búfer, conexión colgada) cuenta como fallida. */
export const PLAZO_HOLA_MS = 15_000;
/**
 * Lo más que puede callar una línea antes de darla por caída (AC-40.13): los 25 s en que late el servidor, que publica el
 * contrato (`Latido`, `x-tras-silencio-s`), y 15 s para lo que tarde en llegar [supuesto]. Los ata `canal.test.ts`.
 */
export const PLAZO_SILENCIO_MS = 40_000;
export const VENTANA_RECONEXION_MINIMA_MS = 5_000;
/** Una lectura buena de hace menos de esto basta para decidir si se recrea una línea que acaba de fallar. */
export const LECTURA_RECIENTE_MS = 1000;
/** Retroceso del sondeo degradado tras lecturas fallidas: desde 3 s, sin pasar de 60 s. */
const RETROCESO_LECTURA_BASE_MS = 3000;
const RETROCESO_LECTURA_MAX_MS = 60_000;
/** Entre dos vueltas (primer plano, `pageshow`, `resume`, `online`) al menos esto: una ráfaga cuenta una vez. */
export const ESPERA_MINIMA_VUELTA_MS = 1000;

export const motivosDeFin: readonly MotivoFin[] = [
  'reemplazada',
  'retirado',
  'sesion_cerrada',
  'pase_vencido',
  'persona_inactiva',
  'sesion_revocada',
  'restaurante_inactivo',
  'acceso_revocado',
  'aparato_no_autorizado',
];

/**
 * Dos versiones son la misma aunque el borde haya debilitado una (`W/"v1"` y `"v1"`): Cloudflare debilita el ETag
 * al comprimir, y el servidor ya compara así (`coincide_etag`). Sin esto, cada aviso haría lectura y repetición.
 */
export function mismaVersion(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  const fuerte = (e: string) => (e.startsWith('W/') ? e.slice(2) : e);
  return fuerte(a) === fuerte(b);
}

const esEtag = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200;

/** Un mensaje de la línea, validado con la forma del contrato (`app/schemas/linea.py`); `null` si no lo es. */
export function leerMensaje(evento: string, datos: unknown): MensajeLinea | null {
  if (typeof datos !== 'string') return null;
  let v: unknown;
  try {
    v = JSON.parse(datos);
  } catch {
    return null;
  }
  if (typeof v !== 'object' || v === null) return null;
  const m = v as Record<string, unknown>;
  if (m.evento !== evento) return null;
  switch (evento) {
    case 'hola':
      return esEtag(m.etag) && Number.isInteger(m.ventana_reconexion_s) && (m.ventana_reconexion_s as number) >= 5 && (m.ventana_reconexion_s as number) <= 600
        ? { evento: 'hola', etag: m.etag, ventana_reconexion_s: m.ventana_reconexion_s as number }
        : null;
    case 'cambio':
      return esEtag(m.etag) ? { evento: 'cambio', etag: m.etag } : null;
    case 'latido':
      if (m.etag === undefined || m.etag === null) return { evento: 'latido', etag: null };
      return esEtag(m.etag) ? { evento: 'latido', etag: m.etag } : null;
    case 'fin':
      return motivosDeFin.includes(m.motivo as MotivoFin) ? { evento: 'fin', motivo: m.motivo as MotivoFin } : null;
    default:
      return null;
  }
}

type Temporizador = ReturnType<typeof setTimeout> | undefined;
type OrigenVuelta = 'visibilidad' | 'otra';

interface LecturaEnCurso {
  control: AbortController;
  despues: ((r: Lectura) => void)[];
}

/** Abre el canal: empieza en cuanto la página está visible. `detener()` lo apaga del todo. */
export function iniciarCanal(op: OpcionesCanal): Canal {
  const documento = op.documento ?? document;
  const ventana = op.ventana ?? window;
  const abrir = op.abrir ?? ((ruta: string) => new EventSource(ruta));
  const azar = op.azar ?? Math.random;

  let parado = false;
  let etag: string | null = null;
  /** La última versión que dijo la línea viva (`hola`, `cambio` o latido); se olvida al cerrarse: ya no dice nada. */
  let ultimaAnunciada: string | null = null;
  /** La versión por la que ya salió la repetición: no hay otra por ella hasta un aviso nuevo o hasta volver. */
  let yaRepetida: string | null = null;
  let fuente: FuenteEventos | null = null;
  /** Hora del último `hola` de la línea actual (`null`: aún no habló). */
  let holaEn: number | null = null;
  /** Ya se dejó que el navegador reconectara solo tras el cierre programado. */
  let nativa = false;
  /** Hora del último mensaje de la línea, o de cuando se abrió o la reconectó el navegador. */
  let ultimaVozEn = Number.NEGATIVE_INFINITY;
  /** Esta línea ya dijo algo más que `hola`. Es de la línea, no de su última conexión, y no depende del reloj. */
  let hablo = false;
  /** La última línea cayó por callada, y desde entonces ninguna ha dicho más que `hola`. */
  let desconfiada = false;
  let ventanaMs = VENTANA_RECONEXION_MINIMA_MS;
  let latidoConVersion = false;
  let fallosLinea = 0;
  let fallosLectura = 0;
  /** Antes de esta hora el servidor pidió no leer (`Retry-After`). El retroceso propio no cuenta aquí. */
  let noAntesDe = Number.NEGATIVE_INFINITY;
  let degradado = false;
  let lectura: LecturaEnCurso | null = null;
  /** Hora de la última lectura buena. */
  let ultimaOkEn = Number.NEGATIVE_INFINITY;
  /**
   * La línea la abrió la vuelta a primer plano o a la red, que ya leyó: si falla sin decir `hola`, esa lectura
   * (de hace menos de 1 s) vale para decidir, sin otra petición. Nunca para una línea que ya habló: su cierre
   * puede ser justo la mesa que se cerró.
   */
  let lecturaDeVuelta = false;
  let siguiente: {
    anunciado: string | null;
    deVuelta: boolean;
    /** Sólo la pidió un latido: si la que está en curso falla, no sale en el acto, la pide el reintento. */
    porLatido: boolean;
    despues: ((r: Lectura) => void)[];
  } | null = null;

  let tLinea: Temporizador;
  let tSondeo: Temporizador;
  let tRespaldo: Temporizador;
  let tRepetir: Temporizador;
  let tPlazo: Temporizador;
  let tSilencio: Temporizador;
  /** Fuera del modo degradado, una lectura fallida se reintenta con retroceso (nada más la volvería a pedir). */
  let tReleer: Temporizador;
  /** Lo que pedirá ese reintento; un latido puede cambiar la versión que se espera sin tocar la hora. */
  let alReleer: { anunciado: string | null; deVuelta: boolean } = { anunciado: null, deVuelta: false };
  /** A qué hora saldrá el reintento o el sondeo pendiente. */
  let reintentoEn = Number.NEGATIVE_INFINITY;
  /** La vuelta aplazada de una ráfaga (B2): como mucho una vuelta por segundo. */
  let tVuelta: Temporizador;
  let ultimaVuelta = Number.NEGATIVE_INFINITY;
  /** Origen de la vuelta aplazada: si alguna de la ráfaga fue de visibilidad, cuenta como de visibilidad. */
  let origenAplazado: OrigenVuelta = 'otra';
  /**
   * Una línea más nueva del mismo miembro reemplazó a ésta (otra pestaña visible): hasta que la línea vuelva por
   * el reintento de 60 s, sólo ponerse delante de esta pestaña (`visibilitychange`) la reabre en el acto. Un
   * `online`, que llega a todas las pestañas a la vez, haría que se quitaran la línea una a la otra.
   */
  let reemplazada = false;

  const oculto = () => documento.visibilityState === 'hidden' || documento.hidden === true;
  const ahora = () => Date.now();

  function limpiarTemporizadores() {
    for (const t of [tLinea, tSondeo, tRespaldo, tRepetir, tPlazo, tSilencio, tVuelta, tReleer]) clearTimeout(t);
    tLinea = tSondeo = tRespaldo = tRepetir = tPlazo = tSilencio = tVuelta = tReleer = undefined;
  }

  function cerrarLinea() {
    clearTimeout(tPlazo);
    clearTimeout(tSilencio);
    clearTimeout(tRespaldo);
    tPlazo = tSilencio = tRespaldo = undefined;
    if (fuente) {
      const f = fuente;
      fuente = null;
      f.close();
    }
    holaEn = null;
    nativa = false;
    ultimaAnunciada = null;
  }

  function apagar() {
    limpiarTemporizadores();
    cerrarLinea();
    lectura?.control.abort();
    lectura = null;
    siguiente = null;
  }

  // ---- Lecturas: una a la vez; lo pedido mientras tanto se junta en una sola lectura siguiente. ----

  function olvidarRepeticion() {
    clearTimeout(tRepetir);
    tRepetir = undefined;
  }

  /**
   * Lo pintado no es la versión anunciada (AC-40.2): otro worker aún no procesó el aviso. Una vez más por versión. Oculta
   * o detenida no hay nada anunciado: `cerrarLinea` lo olvidó.
   */
  function repetirSiFalta(anunciado: string | null) {
    if (anunciado === null || anunciado === yaRepetida || mismaVersion(etag, anunciado)) return;
    olvidarRepeticion();
    // Los ETag no se ordenan: si trajo una más nueva, la repetición sobra, pero es una y no se pierde nada.
    tRepetir = setTimeout(() => {
      tRepetir = undefined;
      if (mismaVersion(etag, anunciado)) return;
      yaRepetida = anunciado;
      pedirLectura(anunciado);
    }, REPETIR_LECTURA_MS + Math.floor(azar() * REPETIR_LECTURA_AZAR_MS));
  }

  /** `deVuelta`: la de volver a la app o a la red, que dice qué versión se ve para no pintar algo más viejo. */
  function pedirLectura(anunciado: string | null = null, despues?: (r: Lectura) => void, deVuelta = false, porLatido = false) {
    if (parado || oculto()) return;
    if (lectura) {
      if (anunciado === null && despues && siguiente === null) {
        // Sólo hace falta saber cómo está: la lectura en vuelo basta.
        lectura.despues.push(despues);
        return;
      }
      siguiente ??= { anunciado: null, deVuelta: false, porLatido: true, despues: [] };
      siguiente.deVuelta ||= deVuelta;
      siguiente.porLatido &&= porLatido;
      if (anunciado !== null) {
        olvidarRepeticion(); // la de una versión anterior saltaría con ésta en vuelo y ocuparía su sitio
        siguiente.anunciado = anunciado;
      }
      if (despues) siguiente.despues.push(despues);
      return;
    }
    void correr(anunciado, despues ? [despues] : [], deVuelta);
  }

  async function correr(anunciado: string | null, despues: ((r: Lectura) => void)[], deVuelta: boolean): Promise<void> {
    // Sólo una lectura por una versión anunciada sustituye la repetición pendiente: una de respaldo o de vuelta que
    // caiga en el worker atrasado no debe hacer perder la versión anunciada (la repetición mira lo que haya al saltar).
    if (anunciado !== null) olvidarRepeticion();
    clearTimeout(tReleer);
    tReleer = undefined;
    const mia: LecturaEnCurso = { control: new AbortController(), despues };
    lectura = mia;
    const enviado = etag;
    let r: Lectura;
    try {
      r = await op.leer(enviado, mia.control.signal, anunciado ?? (deVuelta ? enviado : null));
    } catch {
      r = { tipo: 'fallo', reintentarEnS: null };
    }
    if (lectura !== mia || parado) return; // se ocultó o se detuvo mientras tanto
    lectura = null;
    if (r.tipo === 'otra_vez') {
      void correr(anunciado, mia.despues, deVuelta);
      return;
    }
    if (r.tipo === 'detenida') {
      detener();
      for (const d of mia.despues) d(r);
      return;
    }
    if (r.tipo === 'ok') {
      etag = r.etag;
      ultimaOkEn = ahora();
      fallosLectura = 0;
      noAntesDe = Number.NEGATIVE_INFINITY;
      // Con lo último que dijo la línea, no con lo que se anunció al pedirla: un aviso que llegó mientras volaba no pidió
      // nada si la pantalla ya tenía esa versión (`pintada`), y ésta pudo acabar de quitársela (T-4.87).
      repetirSiFalta(ultimaAnunciada ?? anunciado);
    } else {
      fallosLectura += 1;
      anotarEspera(r.reintentarEnS);
      if (siguiente?.porLatido) {
        anunciado = siguiente.anunciado;
        siguiente = null;
      }
      // Con la línea viva y latidos con versión nadie volvería a leer: el aviso de fallo se quedaría en pantalla.
      if (degradado) reintentarSondeando();
      else releerLuego(anunciado, deVuelta);
    }
    armarRespaldo();
    for (const d of mia.despues) d(r);
    if (siguiente && !parado && !oculto()) {
      const s = siguiente;
      siguiente = null;
      void correr(s.anunciado, s.despues, s.deVuelta);
    }
  }

  /** El servidor pidió esperar. Un fallo posterior que no lo diga, o que pida menos, no lo acorta. */
  function anotarEspera(segundos: number | null) {
    if (!segundos) return;
    noAntesDe = Math.max(noAntesDe, ahora() + segundos * 1000);
    olvidarRepeticion(); // saldría antes de lo pedido; el reintento vuelve a comparar
  }

  /** Lo que falta para la hora que pidió el servidor; con tope, por si el reloj del teléfono retrocedió. */
  const faltaLoPedido = () => Math.min(Math.max(noAntesDe - ahora(), 0), RETROCESO_LECTURA_MAX_MS);

  /** El reintento de una lectura que falló, sin perder lo que esperaba. En modo degradado reintenta el sondeo. */
  function releerLuego(anunciado: string | null, deVuelta = false, ms = esperaTrasFallo()) {
    clearTimeout(tReleer);
    alReleer = { anunciado, deVuelta };
    reintentoEn = ahora() + ms;
    tReleer = setTimeout(() => {
      tReleer = undefined;
      if (!degradado) pedirLectura(alReleer.anunciado, undefined, alReleer.deVuelta);
    }, ms);
  }

  /**
   * Al dejar de preguntar se quitó el reintento de la lectura que falló. Con la misma versión nadie más leería, y el aviso
   * de fallo se quedaría con todo ya sano. Se lee en el acto, o a la hora que pidió el servidor.
   */
  function releerLoQueFallo() {
    if (fallosLectura === 0 || degradado || parado || lectura || tReleer) return;
    const falta = faltaLoPedido();
    if (falta > 0) releerLuego(ultimaAnunciada, false, falta);
    else pedirLectura(ultimaAnunciada);
  }

  // ---- Respaldo mientras la línea vive (AC-40.7). ----

  function armarRespaldo() {
    clearTimeout(tRespaldo);
    tRespaldo = undefined;
    if (!fuente || holaEn === null || parado) return;
    tRespaldo = setTimeout(() => {
      tRespaldo = undefined;
      if (latidoConVersion) armarRespaldo();
      else pedirLectura();
    }, RESPALDO_MS);
  }

  // ---- La línea. ----

  function abrirLinea() {
    // Nunca con la página oculta: quien llama ya lo comprobó (al ocultarse no queda ningún temporizador).
    if (parado || fuente) return;
    clearTimeout(tLinea);
    tLinea = undefined;
    let f: FuenteEventos;
    try {
      f = abrir(op.ruta);
    } catch {
      alFallarLinea(null);
      return;
    }
    fuente = f;
    holaEn = null;
    nativa = false;
    hablo = false;
    const deEsta = (fn: (m: MensajeLinea) => void, nombre: string) => (e: Event) => {
      if (fuente !== f || parado) return;
      escuchar(f); // aunque no se entienda: la línea vive
      if (nombre !== 'hola') hablo = true;
      const m = leerMensaje(nombre, (e as MessageEvent).data);
      if (!m) return;
      if (m.evento !== 'hola') darPorBuena();
      fn(m);
      releerLoQueFallo();
    };
    f.addEventListener('hola', deEsta((m) => alHola(m as Hola), 'hola'));
    f.addEventListener('cambio', deEsta((m) => alCambio(m as Cambio), 'cambio'));
    f.addEventListener('latido', deEsta((m) => alLatido(m as Latido), 'latido'));
    f.addEventListener('fin', deEsta((m) => alFin(m as Fin), 'fin'));
    f.addEventListener('error', () => {
      if (fuente === f && !parado) alErrorDeLinea(f);
    });
    escuchar(f);
    armarPlazoHola(f);
  }

  /** `alHola` y `cerrarLinea` lo quitan: si salta, el `hola` no llegó. */
  function armarPlazoHola(f: FuenteEventos) {
    clearTimeout(tPlazo);
    tPlazo = setTimeout(() => {
      tPlazo = undefined;
      // La que reconectó el navegador ya había saludado antes: ahora está callada.
      if (nativa) alCallarLinea();
      else alFallarLinea(f);
    }, PLAZO_HOLA_MS);
  }

  /** El plazo del silencio, desde ahora. */
  function escuchar(f: FuenteEventos) {
    ultimaVozEn = ahora();
    clearTimeout(tSilencio);
    tSilencio = setTimeout(() => {
      tSilencio = undefined;
      if (fuente === f) alCallarLinea();
    }, PLAZO_SILENCIO_MS);
  }

  /** Dijo algo más que `hola`: la que viene de un silencio vuelve a ser de fiar y la cuenta de tres empieza otra vez. */
  function darPorBuena() {
    if (!desconfiada) return;
    desconfiada = false;
    fallosLinea = 0;
    if (degradado) dejarDeSondear();
  }

  function anunciar(anunciado: string, aunqueSeaLaPropia = false, porLatido = false) {
    ultimaAnunciada = anunciado;
    if (aunqueSeaLaPropia || !mismaVersion(anunciado, etag)) pedirLectura(anunciado, undefined, false, porLatido);
  }

  function alCambio(m: Cambio) {
    // Lo último que dice la línea: la repetición de una versión anterior ya no hace falta, ni si es la que ya se tiene.
    // Un `hola` o un latido con la versión propia no la quitan: pueden ser de un worker atrasado.
    olvidarRepeticion();
    yaRepetida = null; // una versión puede volver (algo que se puso y se quitó): el aviso estrena su repetición
    anunciar(m.etag);
  }

  function alHola(m: Hola) {
    clearTimeout(tPlazo);
    tPlazo = undefined;
    holaEn = ahora();
    nativa = false;
    lecturaDeVuelta = false;
    reemplazada = false;
    yaRepetida = null;
    ventanaMs = Math.max(VENTANA_RECONEXION_MINIMA_MS, m.ventana_reconexion_s * 1000);
    if (degradado && !desconfiada) dejarDeSondear();
    // Con una lectura fallida pendiente se lee ya: con la misma versión nadie más volvería a pedirla, y la pantalla se
    // quedaría con su aviso de fallo y sus datos viejos aunque la línea esté sana (T-4.56). Con la versión del `hola`: si
    // la respuesta es de un worker atrasado, se repite como cualquier otra.
    anunciar(m.etag, fallosLectura > 0);
    armarRespaldo();
  }

  /**
   * Con la versión que ya se ve no lee: si la última lectura falló, el aviso se quita con el reintento, a su hora. Con otra
   * sí, aunque el retroceso propio pida más: hay algo que no se ha visto (quizá una comanda), el latido prueba que el
   * servidor vive y son como mucho una lectura cada 25 s. Sólo espera lo que pidió el servidor (T-4.95).
   */
  function alLatido(m: Latido) {
    latidoConVersion = m.etag !== null && m.etag !== undefined;
    if (!m.etag) return;
    if (ahora() >= noAntesDe) {
      anunciar(m.etag, false, true);
      return;
    }
    // El reintento pedirá esta versión, a la hora que dijo el servidor. Si no hay ninguno, `releerLoQueFallo` lo pone.
    ultimaAnunciada = m.etag;
    if (!mismaVersion(m.etag, etag)) alReleer.anunciado = m.etag;
  }

  function alFin(m: Fin) {
    cerrarLinea();
    if (m.motivo === 'reemplazada') {
      // Otra pestaña del mismo teléfono (o un abuso) abrió más líneas: se lee una vez y se sigue por sondeo, con el
      // reintento de la línea cada 60 s. Reabrir enseguida cortaría a la otra.
      op.alFin?.(m.motivo);
      if (parado) return;
      reemplazada = true;
      pedirLectura();
      entrarDegradado();
      return;
    }
    // Quien escucha ya no vale (retirado, mesa limpia, pase vencido…; también como única respuesta al abrir, sin
    // `hola`): la línea se detiene sin recrearse ni leer, y la pantalla decide qué mostrar con el motivo.
    detener();
    op.alFin?.(m.motivo);
  }

  function alErrorDeLinea(f: FuenteEventos) {
    // Cierre programado del servidor (8–12 min, `retry: 3000`): el navegador reconecta solo, una vez.
    if (f.readyState === FUENTE_CONECTANDO && holaEn !== null && !nativa && ahora() - holaEn >= VIDA_MINIMA_LINEA_MS) {
      nativa = true;
      ultimaAnunciada = null;
      escuchar(f);
      armarPlazoHola(f);
      return;
    }
    alFallarLinea(f);
  }

  function alFallarLinea(f: FuenteEventos | null) {
    const sana = f !== null && holaEn !== null && ahora() - holaEn > LINEA_SANA_MS;
    cerrarLinea();
    // Sólo una línea que vivió más de 30 s reinicia la cuenta: una que dice `hola` y muere enseguida, una y otra
    // vez, también acaba en el modo degradado.
    fallosLinea = sana ? 0 : fallosLinea + 1;
    if (parado || oculto()) return;
    if (degradado) {
      // El intento de cada 60 s no conectó: el sondeo sigue; nada de lecturas extra.
      programarReintentoLinea();
      return;
    }
    if (sana) recrearAlAzar(); // corte masivo: un despliegue, el borde
    else recrearTrasLeer();
  }

  /** La línea sigue abierta y no dice nada (AC-40.13): nadie la cerró, así que la cierra el teléfono. */
  function alCallarLinea() {
    // Si dijo algo después del `hola`, vivió sana y los fallos de antes ya no van seguidos: éste es el primero. La que sólo
    // saludó se suma, aunque llevara minutos abierta: una que saluda y calla, una y otra vez, no pasaría de la primera.
    cerrarLinea();
    fallosLinea = hablo && !desconfiada ? 1 : fallosLinea + 1;
    desconfiada = true;
    if (degradado) programarReintentoLinea();
    else recrearAlAzar();
  }

  /** Si pudieron ser muchos teléfonos a la vez: espera al azar dentro de la ventana del servidor (ADR-018 punto 8). */
  function recrearAlAzar() {
    clearTimeout(tLinea);
    tLinea = setTimeout(() => {
      tLinea = undefined;
      recrearTrasLeer(); // con la página oculta no lee ni abre (lo comprueba su prueba)
    }, Math.floor(azar() * ventanaMs));
  }

  /** Antes de recrear una línea cerrada se lee el estado (ADR-018 punto 6). */
  function recrearTrasLeer() {
    const decidir = (r: Lectura) => {
      if (parado || oculto() || fuente) return;
      if (r.tipo === 'ok') {
        if (fallosLinea >= FALLOS_ANTES_DE_DEGRADAR) {
          entrarDegradado();
          return;
        }
        clearTimeout(tLinea);
        const espera = fallosLinea === 0 ? 0 : RETROCESO_LINEA_MS * 2 ** (fallosLinea - 1);
        tLinea = setTimeout(() => {
          tLinea = undefined;
          if (!oculto()) abrirLinea();
        }, espera);
      } else if (r.tipo === 'fallo') {
        entrarDegradado();
      }
    };
    const reusar = lecturaDeVuelta && !lectura && ahora() - ultimaOkEn < LECTURA_RECIENTE_MS;
    lecturaDeVuelta = false;
    if (reusar) decidir({ tipo: 'ok', etag });
    else pedirLectura(null, decidir);
  }

  // ---- Modo degradado (AC-40.5). ----

  function entrarDegradado() {
    degradado = true;
    clearTimeout(tReleer);
    tReleer = undefined;
    cerrarLinea();
    programarSondeo();
    programarReintentoLinea();
  }

  /** Volvió la línea. */
  function dejarDeSondear() {
    degradado = false;
    clearTimeout(tSondeo);
    clearTimeout(tLinea);
    tSondeo = tLinea = undefined;
  }

  /** Retroceso tras lecturas fallidas: desde 3 s, sin pasar de 60 s, y nunca antes del `Retry-After` de un 429. */
  function esperaTrasFallo(): number {
    return Math.min(Math.max(faltaLoPedido(), RETROCESO_LECTURA_BASE_MS * 2 ** (fallosLectura - 1)), RETROCESO_LECTURA_MAX_MS);
  }

  /** `enMs`: a esa hora, sin volver a contar el intervalo ni el retroceso. */
  function programarSondeo(enMs?: number) {
    clearTimeout(tSondeo);
    tSondeo = undefined;
    if (parado || oculto() || !degradado) return;
    const base = op.intervaloDegradado();
    // Su cuenta pagada: sólo al volver a primer plano o a la red. Si la última lectura falló, se reintenta hasta que una
    // conteste: si no, el aviso de fallo se quedaría puesto.
    if (base === null && fallosLectura === 0) return;
    const ms =
      enMs ??
      (fallosLectura > 0
        ? Math.min(Math.max(base ?? 0, faltaLoPedido(), RETROCESO_LECTURA_BASE_MS * 2 ** fallosLectura), RETROCESO_LECTURA_MAX_MS)
        : (base ?? 0));
    reintentoEn = ahora() + ms;
    tSondeo = setTimeout(() => {
      tSondeo = undefined;
      if (op.intervaloDegradado() === null && fallosLectura === 0) return; // era un reintento, y otra ya contestó
      pedirLectura(null, () => {
        if (degradado) programarSondeo();
      });
    }, ms);
  }

  /** Falló una lectura: si no hay sondeo pendiente se pone uno; si lo hay, sólo se atrasa hasta lo que pidió el servidor. */
  function reintentarSondeando() {
    if (!tSondeo) programarSondeo();
    else if (reintentoEn < noAntesDe) programarSondeo(faltaLoPedido());
  }

  function programarReintentoLinea() {
    clearTimeout(tLinea);
    tLinea = undefined;
    if (parado || oculto() || op.intervaloDegradado() === null) return;
    tLinea = setTimeout(() => {
      tLinea = undefined;
      // Por si la página se ocultó sin que llegara `visibilitychange`: nunca una línea con la página oculta.
      if (oculto() || op.intervaloDegradado() === null) return;
      abrirLinea();
    }, REINTENTO_LINEA_DEGRADADO_MS);
  }

  // ---- Primer plano y red (AC-40.6). ----

  function ocultar() {
    if (parado) return;
    apagar();
  }

  /**
   * Vuelta a primer plano o a la red (`visibilitychange`, `pageshow`, `resume`, `online`). Como mucho una por
   * segundo: una ráfaga (un teléfono que se bloquea y desbloquea, una red que parpadea) no multiplica lecturas ni
   * líneas, ni reinicia los 3 intentos. Si dentro de la ventana el canal quedó sin nada vivo (se ocultó y volvió),
   * la vuelta se hace al cerrarse la ventana.
   */
  function volver(origen: OrigenVuelta) {
    if (parado || oculto()) return;
    const pasado = ahora() - ultimaVuelta;
    // Negativo: el reloj del teléfono retrocedió. Sin esto, volver esperaría lo que retrocedió.
    const falta = pasado < 0 ? 0 : ESPERA_MINIMA_VUELTA_MS - pasado;
    if (falta > 0) {
      if (origen === 'visibilidad') origenAplazado = 'visibilidad';
      const algoVivo = fuente || lectura || tSondeo || tLinea || tVuelta;
      if (!algoVivo) {
        tVuelta = setTimeout(() => {
          tVuelta = undefined;
          const o = origenAplazado;
          origenAplazado = 'otra';
          volver(o);
        }, falta);
      }
      return;
    }
    ultimaVuelta = ahora();
    mostrar(origen);
  }

  function mostrar(origen: OrigenVuelta) {
    yaRepetida = null;
    if (reemplazada && origen !== 'visibilidad') {
      // Tras `reemplazada`, ponerse al día sin pelear la línea: sigue el sondeo y el reintento de 60 s.
      pedirLectura(null, undefined, true);
      if (degradado) {
        if (!tSondeo) programarSondeo();
        if (!tLinea) programarReintentoLinea();
      }
      return;
    }
    reemplazada = false;
    // Al volver: lectura y línea inmediatas, sin azar. La línea tiene otra vez sus 3 intentos.
    dejarDeSondear();
    fallosLinea = 0;
    desconfiada = false;
    // Durmió con la página a la vista: los temporizadores no corrieron y el reloj sí. Esa línea ya no es de fiar.
    if (ahora() - ultimaVozEn >= PLAZO_SILENCIO_MS) cerrarLinea();
    pedirLectura(null, undefined, true);
    if (!fuente) {
      lecturaDeVuelta = true;
      abrirLinea();
    }
  }

  const alCambiarVisibilidad = () => (oculto() ? ocultar() : volver('visibilidad'));
  const alOcultar = () => ocultar();
  const alMostrar = () => volver('otra');
  const alVolverLaRed = () => volver('otra');

  documento.addEventListener('visibilitychange', alCambiarVisibilidad);
  documento.addEventListener('freeze', alOcultar);
  documento.addEventListener('resume', alMostrar);
  ventana.addEventListener('pagehide', alOcultar);
  ventana.addEventListener('pageshow', alMostrar);
  ventana.addEventListener('online', alVolverLaRed);

  function detener() {
    if (parado) return;
    parado = true;
    apagar();
    documento.removeEventListener('visibilitychange', alCambiarVisibilidad);
    documento.removeEventListener('freeze', alOcultar);
    documento.removeEventListener('resume', alMostrar);
    ventana.removeEventListener('pagehide', alOcultar);
    ventana.removeEventListener('pageshow', alMostrar);
    ventana.removeEventListener('online', alVolverLaRed);
  }

  if (!oculto()) abrirLinea();

  return {
    get modo(): ModoCanal {
      if (parado) return 'detenido';
      if (oculto()) return 'oculto';
      if (degradado) return 'degradado';
      return fuente && holaEn !== null ? 'linea' : 'conectando';
    },
    pintada(version) {
      etag = version;
      yaRepetida = null;
      repetirSiFalta(ultimaAnunciada);
    },
    fallida(reintentarEnS) {
      // Oculta, al volver se lee de todos modos. Con una lectura en curso, manda su resultado.
      if (parado || oculto() || lectura) return;
      // Aunque ya haya quien lea: si la línea vuelve y quita ese sondeo, es lo único que dice que falta una lectura.
      fallosLectura = Math.max(fallosLectura, 1);
      anotarEspera(reintentarEnS);
      if ((tReleer || tSondeo) && reintentoEn >= noAntesDe) return;
      armarRespaldo(); // el que estaba por salir contaba desde la lectura anterior
      if (tReleer) releerLuego(alReleer.anunciado, alReleer.deVuelta, faltaLoPedido());
      else if (degradado) reintentarSondeando();
      else releerLuego(null, true); // nunca algo más viejo que lo que se ve; al terminar se compara con lo anunciado
    },
    detener,
  };
}
