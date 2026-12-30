/**
 * Cola de analítica del comensal (US-24). Sólo lo que el esquema `EventoEntrada` acepta: `tipo`,
 * `platillo_id` (con `dish_view`) y `ocurrido_en`. **Nunca** el término buscado ni los alérgenos
 * elegidos: eso no sale del teléfono (regla dura 10).
 *
 * Es un envío de mejor esfuerzo: cualquier fallo (red, 401, 429, 5xx) se descarta en silencio, no se
 * reintenta (el servidor descarta lo que pase de 120 por minuto) y nunca toca la pantalla.
 *
 * Fuera de la mesa no hay pase y el servidor contestaría 401: lo de quien sólo mira se guarda (con el mismo tope) y
 * sale al unirse; si nunca se une, no sale nada (T-4.69). Lo de un restaurante nunca se manda con el pase de otro.
 *
 * Cada lote lleva su `lote_id` (T-4.28, ADR-022 punto 5): si el mismo lote le llega dos veces al
 * servidor en 24 h (lo repite la red o el navegador), cuenta una vez. Es un id al azar, nuevo en
 * cada lote: no dice nada del comensal ni del teléfono.
 *
 * **Aquí, y sólo aquí, se decide si se cuenta** (AC-48.8, AC-48.9): con «Contar cómo uso el menú» apagado no se guarda ni se
 * manda nada, y lo pendiente se tira. Se vuelve a mirar al anotar y al mandar: lo pudo apagar otra pestaña.
 *
 * Con los textos legales publicados, además, **no se cuenta a nadie antes de que se le enseñe el aviso** (AC-49.11, T-4.114).
 * Lo decide el servidor: los lotes y `entrar` llevan en `X-Carta-Conteo` qué aviso se le enseñó y, publicados, sin ella no
 * guarda nada. Por eso, mientras no se sepa si están publicados, sale todo como siempre y sin decir que vio nada (AC-49.5: con
 * los textos apagados nada se retrasa ni se pierde). Cuando ya se sabe que sí y no lo ha visto, aquí se queda. A quien ya
 * estaba en la mesa cuando lo aceptó se le tira lo de antes; a quien se le enseñó junto al botón de unirse, no: al tocarlo
 * aceptó el conteo de lo que miró (ADR-027 §4).
 * Con el interruptor apagado la cabecera tampoco va: así no se le cuenta al llegar desde la red del local (AC-49.32).
 *
 * Cada lote dice en qué mesa se vio (`X-Carta-Sesion`, AC-34.7): el pase es de la pestaña que se unió al último, y lo que se mira
 * en la de antes no se cuenta en la de ahora.
 */
import { textosDelComensal } from '../textos/textosDelComensal';
import { crearAlmacenConteo, type AlmacenConteo } from './preferencia';

export type TipoEvento = 'menu_view' | 'dish_view' | 'search' | 'filter';

export interface EventoAnalitica {
  tipo: TipoEvento;
  platillo_id?: string;
  ocurrido_en: string;
}

export interface Analitica {
  registrar(tipo: TipoEvento, platilloId?: string): void;
  /**
   * Qué menú se ve (`slug`, o `null` si ninguno) y si ya se es comensal de la mesa: sólo entonces sale algo. `sesion`, la de la
   * mesa que se ve: con el pase de otra, el servidor no lo cuenta (AC-34.7).
   */
  situar(restaurante: string | null, enLaMesa: boolean, sesion?: string): void;
  /** Envía ya lo que haya (al ocultarse la página). */
  vaciar(): void;
  detener(): void;
  /** Lo que dice «Contar cómo uso el menú» en este teléfono. */
  seCuenta(): boolean;
  /** Lo cambia la persona en «Mis ajustes»; al apagarlo se tira lo pendiente. */
  contar(si: boolean): void;
  /** De los minutos que miró el menú (AC-42.24), los que pueden salir al unirse; `undefined`, ninguno. */
  minutos(vistos: number): number | undefined;
  /**
   * `X-Carta-Conteo`: qué versión del aviso se le enseñó; `undefined`, ninguna o con el conteo apagado (y el servidor,
   * publicados, no la cuenta).
   */
  conteo(): string | undefined;
}

/**
 * En qué va el aviso de privacidad en este teléfono. `no_hace_falta`: los textos no están publicados. `por_ensenar`: lo están
 * y esta persona no lo ha visto.
 */
export type Aviso = { estado: 'no_se_sabe' | 'no_hace_falta' | 'por_ensenar' } | { estado: 'ensenado'; version: number };

/** Quién lo sabe: `textos/textosDelComensal.ts`. */
export interface FuenteDelAviso {
  aviso(): Aviso;
  suscribir(alCambiar: () => void): () => void;
}

const SIN_AVISO: FuenteDelAviso = { aviso: () => ({ estado: 'no_hace_falta' }), suscribir: () => () => undefined };

export interface OpcionesEnvio {
  keepalive: boolean;
  /** Uno por lote (`EventosLote.lote_id`). */
  loteId: string;
  /** `X-Carta-Conteo`, como en `entrar`. */
  conteo?: string;
  /** `X-Carta-Sesion`: la mesa en la que se vio. */
  sesion?: string;
}

export type EnviarLote = (eventos: EventoAnalitica[], opciones: OpcionesEnvio) => Promise<unknown>;

/** El tope del servidor por lote (`EventosLote`). */
export const MAXIMO_POR_LOTE = 50;
export const INTERVALO_ENVIO_MS = 5000;
/** Lo que se guarda en el teléfono sin enviar: el servidor sólo acepta 120 por minuto. */
const MAXIMO_EN_COLA = 100;
/** Un platillo se cuenta una vez por pestaña y minuto: ir y venir por el historial no infla `dish_view`. */
export const VENTANA_DISH_VIEW_MS = 60_000;

/** Lo que `idDeLote` usa de `crypto` (las pruebas lo sustituyen). */
export interface FuenteAzar {
  getRandomValues(bytes: Uint8Array): Uint8Array;
  randomUUID?: () => string;
}

/**
 * Un UUID v4 al azar. `crypto.randomUUID` existe sólo en un contexto seguro (HTTPS o `localhost`)
 * y en Safari desde 15.4; si falta, se arma con `getRandomValues` (RFC 9562 §5.4).
 */
export function idDeLote(cripto: FuenteAzar = crypto): string {
  if (typeof cripto.randomUUID === 'function') return cripto.randomUUID();
  const b = cripto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40; // versión 4
  b[8] = (b[8]! & 0x3f) | 0x80; // variante RFC
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export interface OpcionesCola {
  enviar: EnviarLote;
  /** Si nace pudiendo mandar. La de la pestaña nace sin poder, hasta que `situar` diga que ya se está en la mesa. */
  enLaMesa?: boolean;
  intervaloMs?: number;
  ahora?: () => Date;
  /** De dónde sale el `lote_id` de cada lote (las pruebas lo fijan). */
  nuevoLoteId?: () => string;
  /** Dónde guarda el teléfono «Contar cómo uso el menú». */
  conteo?: AlmacenConteo;
  /** Por omisión, sin textos publicados. */
  aviso?: FuenteDelAviso;
  /** Dónde escuchar «se ocultó la página». */
  documento?: Pick<Document, 'addEventListener' | 'removeEventListener' | 'visibilityState'>;
  ventana?: Pick<Window, 'addEventListener' | 'removeEventListener'>;
}

export function crearColaAnalitica({
  enviar,
  enLaMesa: deEntrada = true,
  intervaloMs = INTERVALO_ENVIO_MS,
  ahora = () => new Date(),
  nuevoLoteId = idDeLote,
  conteo = crearAlmacenConteo(),
  aviso = SIN_AVISO,
  documento = typeof document === 'undefined' ? undefined : document,
  ventana = typeof window === 'undefined' ? undefined : window,
}: OpcionesCola): Analitica {
  let cola: EventoAnalitica[] = [];
  let temporizador: ReturnType<typeof setTimeout> | undefined;
  let enLaMesa = deEntrada;
  let restaurante: string | null = null; // de quién es lo que hay en la cola
  let sesion: string | undefined; // y en qué mesa se vio, si ya se está en una
  const vistos = new Map<string, number>(); // platillo → cuándo se contó su último dish_view
  let apagados = conteo.leer().apagados; // cuántos «no» había cuando se anotó lo que hay en la cola

  let avisoVisto = aviso.aviso().estado;
  const queVio = () => {
    const visto = aviso.aviso();
    return visto.estado === 'ensenado' ? `aviso/${visto.version}` : undefined;
  };

  /** Si se cuenta. De paso tira lo pendiente que no puede salir: apagado, o anotado antes de un «no» (de otra pestaña). */
  function alDia(): boolean {
    const eleccion = conteo.leer();
    if (!eleccion.contar || eleccion.apagados !== apagados) {
      cola = [];
      vistos.clear();
      apagados = eleccion.apagados;
    }
    return eleccion.contar;
  }

  function mandar(keepalive: boolean) {
    clearTimeout(temporizador);
    temporizador = undefined;
    alDia();
    if (!enLaMesa || avisoVisto === 'por_ensenar') return;
    const visto = queVio();
    while (cola.length > 0) {
      const lote = cola.slice(0, MAXIMO_POR_LOTE);
      cola = cola.slice(MAXIMO_POR_LOTE);
      try {
        // Sin await y sin reintento: lo que falle se pierde, y eso está bien.
        void Promise.resolve(enviar(lote, { keepalive, loteId: nuevoLoteId(), conteo: visto, ...(sesion !== undefined && { sesion }) })).catch(() => undefined);
      } catch {
        // Un envío que lanza de forma síncrona tampoco debe llegar a la pantalla.
      }
    }
  }

  const programar = () => {
    if (enLaMesa) temporizador ??= setTimeout(() => mandar(false), intervaloMs);
  };

  const soltarAviso = aviso.suscribir(() => {
    const antes = avisoVisto;
    avisoVisto = aviso.aviso().estado;
    // Ya estaba en la mesa: lo de antes de aceptarlo no se cuenta (AC-49.11).
    if (antes === 'por_ensenar' && avisoVisto === 'ensenado' && enLaMesa) {
      cola = [];
      vistos.clear();
    }
    if (cola.length > 0) programar();
  });

  const alCambiarVisibilidad = () => {
    if (documento?.visibilityState === 'hidden') mandar(true);
  };
  const alOcultarPagina = () => mandar(true);
  documento?.addEventListener('visibilitychange', alCambiarVisibilidad);
  ventana?.addEventListener('pagehide', alOcultarPagina);

  return {
    registrar(tipo, platilloId) {
      if (!alDia()) return;
      if (tipo === 'dish_view' && platilloId) {
        const ahoraMs = ahora().getTime();
        const ultimo = vistos.get(platilloId);
        if (ultimo !== undefined && ahoraMs - ultimo < VENTANA_DISH_VIEW_MS) return;
        for (const [id, cuando] of vistos) if (ahoraMs - cuando >= VENTANA_DISH_VIEW_MS) vistos.delete(id);
        vistos.set(platilloId, ahoraMs);
      }
      if (cola.length >= MAXIMO_EN_COLA) cola.shift();
      const evento: EventoAnalitica = { tipo, ocurrido_en: ahora().toISOString() };
      if (tipo === 'dish_view' && platilloId) evento.platillo_id = platilloId;
      cola.push(evento);
      programar();
    },
    situar(slug, dentro, mesa) {
      if (slug !== null) {
        if (restaurante !== null && restaurante !== slug) {
          cola = [];
          vistos.clear();
        }
        restaurante = slug;
      }
      const antes = enLaMesa;
      enLaMesa = dentro;
      // De una mesa a otra sin pasar por ninguna: lo de la primera tampoco sale con el pase de la segunda.
      if (antes && dentro && sesion !== mesa) cola = [];
      sesion = dentro ? mesa : undefined;
      if (dentro && !antes) mandar(false);
      else if (!dentro) {
        clearTimeout(temporizador);
        temporizador = undefined;
        // Al salir de una mesa, lo de sus últimos segundos no sale después con el pase de la siguiente.
        if (antes) cola = [];
      }
    },
    vaciar: () => mandar(true),
    seCuenta: () => conteo.leer().contar,
    contar(si) {
      conteo.guardar(si, ahora().getTime());
      if (alDia()) return;
      clearTimeout(temporizador);
      temporizador = undefined;
    },
    minutos(vistosEnElMenu) {
      const { contar, desde } = conteo.leer();
      if (!contar || avisoVisto === 'por_ensenar') return undefined;
      // Vuelto a encender: cuenta desde ese momento, nunca lo de antes.
      return desde === null ? vistosEnElMenu : Math.min(vistosEnElMenu, Math.max(0, Math.round((ahora().getTime() - desde) / 60_000)));
    },
    conteo: () => (conteo.leer().contar ? queVio() : undefined),
    detener() {
      soltarAviso();
      clearTimeout(temporizador);
      temporizador = undefined;
      cola = [];
      vistos.clear();
      documento?.removeEventListener('visibilitychange', alCambiarVisibilidad);
      ventana?.removeEventListener('pagehide', alOcultarPagina);
    },
  };
}

/** `POST /api/v1/p/eventos` con la cookie del invitado; `keepalive` para que sobreviva al cierre de la página. */
export const enviarLoteReal: EnviarLote = (eventos, { keepalive, loteId, conteo, sesion }) =>
  fetch('/api/v1/p/eventos', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(conteo !== undefined && { 'X-Carta-Conteo': conteo }), ...(sesion !== undefined && { 'X-Carta-Sesion': sesion }) },
    body: JSON.stringify({ lote_id: loteId, eventos }),
    credentials: 'same-origin',
    keepalive,
  });

let compartida: Analitica | null = null;

/** Una sola cola por pestaña (T-2.6 le suma `dish_view`). Se crea al primer uso, no al importar. */
export function analiticaDelComensal(): Analitica {
  compartida ??= crearColaAnalitica({ enviar: enviarLoteReal, enLaMesa: false, aviso: textosDelComensal });
  return compartida;
}
