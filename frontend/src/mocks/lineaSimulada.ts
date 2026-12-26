import { FUENTE_ABIERTA, FUENTE_CERRADA, FUENTE_CONECTANDO, leerMensaje, type FuenteEventos, type MensajeLinea, type MotivoFin } from '../compartido/eventos/canal';

/**
 * `EventSource` simulado (T-3.21). Se comporta como el del navegador en lo que el canal usa: empieza
 * `CONNECTING`; con un 200 pasa a `OPEN` y entrega los mensajes como eventos con nombre (`event: hola`…);
 * una respuesta distinta de 200 lo deja `CLOSED` con un `error`; un corte de red lo deja `CONNECTING` con un
 * `error` (el navegador reconectaría solo). Los mensajes se mandan con la forma de `app/schemas/linea.py`
 * (`MensajeLinea`), y quedan en `enviados` para validarlos con Ajv.
 */
export class FuenteSimulada implements FuenteEventos {
  readyState: number = FUENTE_CONECTANDO;
  readonly enviados: MensajeLinea[] = [];
  /** Sigue abierta y no entrega nada más: la red pierde lo que manda el servidor sin cerrar la conexión (T-4.89). */
  muda = false;
  /** El latido pendiente de esta línea: se va con ella. */
  latido: ReturnType<typeof setTimeout> | undefined;
  private readonly oyentes = new Map<string, Set<(e: Event) => void>>();

  constructor(readonly ruta: string) {}

  addEventListener(tipo: string, oyente: (e: Event) => void) {
    let s = this.oyentes.get(tipo);
    if (!s) this.oyentes.set(tipo, (s = new Set()));
    s.add(oyente);
  }

  close() {
    clearTimeout(this.latido);
    this.readyState = FUENTE_CERRADA;
  }

  get cerrada() {
    return this.readyState === FUENTE_CERRADA;
  }

  private despachar(tipo: string, evento: Event) {
    for (const o of this.oyentes.get(tipo) ?? []) o(evento);
  }

  /** El servidor respondió 200 `text/event-stream`. */
  conectar() {
    if (this.cerrada) return;
    this.readyState = FUENTE_ABIERTA;
    this.despachar('open', new Event('open'));
  }

  /**
   * El canal descarta en silencio lo que no entiende, así que un simulador que mande algo así deja una prueba en verde con
   * la línea sorda (con cinco comandas pasaba: la versión no cabía). Por eso aquí es un error (T-4.95).
   */
  emitir(m: MensajeLinea) {
    if (this.readyState !== FUENTE_ABIERTA || this.muda) return;
    const datos = JSON.stringify(m);
    if (!leerMensaje(m.evento, datos)) throw new Error(`El simulador mandó un mensaje que el canal no entiende: ${datos.slice(0, 300)}`);
    this.enviados.push(m);
    this.emitirCrudo(m.evento, datos);
  }

  /** Tal cual, sin comprobar nada: para probar qué hace el canal con un mensaje que no entiende. */
  emitirCrudo(evento: string, datos: string) {
    if (this.readyState !== FUENTE_ABIERTA || this.muda) return;
    this.despachar(evento, new MessageEvent(evento, { data: datos }));
  }

  /** Un estado distinto de 200 (404, 403, 410, 502…): el navegador la cierra para siempre. */
  rechazar() {
    if (this.cerrada) return;
    this.close();
    this.despachar('error', new Event('error'));
  }

  /** Corte de red o cierre del servidor: el navegador la deja `CONNECTING` para reconectar solo. */
  cortar() {
    if (this.cerrada) return;
    clearTimeout(this.latido);
    this.readyState = FUENTE_CONECTANDO;
    this.despachar('error', new Event('error'));
  }
}

/**
 * Cómo responde `GET /p/sesion/eventos` en el simulador:
 * - `normal`: 200 y `hola` con la versión vigente (lo que hace la ruta real de T-3.20);
 * - `no_existe`: 404 (una versión desplegada sin la ruta, o un borde que no la conoce): el modo degradado;
 * - `prohibida`: 403 (el borde la bloquea, verificación 6 del ADR-018);
 * - `cerrada`: 410;
 * - `colgada`: nunca contesta (borde con búfer);
 * - `muda`: 200 y `hola`, y no dice nada más aunque siga abierta (T-4.89);
 * - `fin_al_abrir`: quien escucha ya no vale (p. ej. retirado): 200 con un solo `fin`, sin `hola`, y se cierra.
 */
export type ModoLinea = 'normal' | 'no_existe' | 'prohibida' | 'cerrada' | 'colgada' | 'muda' | 'fin_al_abrir';

export interface OpcionesLineas {
  modo?: ModoLinea;
  /** Forma del latido: con la versión (decisión 4.2 adoptada) o sin ella. */
  latidoConVersion?: boolean;
  ventanaReconexionS?: number;
  /** Motivo del `fin` del modo `fin_al_abrir` (por omisión `retirado`). */
  motivoAlAbrir?: MotivoFin;
}

/** El silencio tras el que el servidor late (`LATIDO_ADR_S`, `app/core/config.py`); `canal.test.ts` lo ata al del contrato. */
export const LATIDO_MS = 25_000;

/**
 * El lado del servidor de las líneas: abre fuentes simuladas y les manda `hola`, `cambio`, `latido` y `fin`. Como el de
 * verdad, late solo tras 25 s sin mandar otra cosa: una línea sana nunca pasa más que eso callada.
 */
export function crearServidorDeLineas(etagVigente: () => string, opciones: OpcionesLineas = {}) {
  let modo: ModoLinea = opciones.modo ?? 'normal';
  const fuentes: FuenteSimulada[] = [];
  const ventana = opciones.ventanaReconexionS ?? 5;
  const versionDelLatido = () => (opciones.latidoConVersion ? etagVigente() : null);

  function mandar(f: FuenteSimulada, m: MensajeLinea) {
    f.emitir(m);
    clearTimeout(f.latido);
    if (f.readyState === FUENTE_ABIERTA && !f.muda) f.latido = setTimeout(() => mandar(f, { evento: 'latido', etag: versionDelLatido() }), LATIDO_MS);
  }

  function saludar(f: FuenteSimulada) {
    f.conectar();
    mandar(f, { evento: 'hola', etag: etagVigente(), ventana_reconexion_s: ventana });
    if (modo === 'muda') callar(f);
  }

  function callar(f: FuenteSimulada) {
    f.muda = true;
    clearTimeout(f.latido);
  }

  function abrir(ruta: string): FuenteSimulada {
    const f = new FuenteSimulada(ruta);
    fuentes.push(f);
    const modoAlAbrir = modo;
    // Como el navegador: la respuesta llega después, nunca dentro del constructor.
    setTimeout(() => {
      if (f.cerrada) return;
      if (modoAlAbrir === 'normal' || modoAlAbrir === 'muda') {
        saludar(f);
      } else if (modoAlAbrir === 'fin_al_abrir') {
        f.conectar();
        f.emitir({ evento: 'fin', motivo: opciones.motivoAlAbrir ?? 'retirado' });
        f.close();
      } else if (modoAlAbrir !== 'colgada') {
        f.rechazar();
      }
    }, 0);
    return f;
  }

  const abiertas = () => fuentes.filter((f) => f.readyState === FUENTE_ABIERTA);

  return {
    abrir,
    fuentes,
    abiertas,
    /** Todo lo que se mandó por todas las líneas (para validarlo contra el contrato). */
    enviados: () => fuentes.flatMap((f) => f.enviados),
    cambiarModo(m: ModoLinea) {
      modo = m;
    },
    /** Un aviso de la base: `cambio` con la versión nueva a cada línea abierta. */
    avisar(etag = etagVigente()) {
      for (const f of abiertas()) mandar(f, { evento: 'cambio', etag });
    },
    latir(etag: string | null = versionDelLatido()) {
      for (const f of abiertas()) mandar(f, { evento: 'latido', etag });
    },
    /** Las líneas abiertas se quedan abiertas y no vuelven a decir nada: ni `cambio`, ni latido, ni error (T-4.89). */
    callar() {
      for (const f of abiertas()) callar(f);
    },
    terminar(motivo: MotivoFin) {
      for (const f of abiertas()) {
        f.emitir({ evento: 'fin', motivo });
        f.close();
      }
    },
    /** Corte de las líneas abiertas: `rechazar` (502 del borde) o `cortar` (red; el navegador reconecta). */
    cortar(forma: 'rechazar' | 'cortar' = 'rechazar') {
      for (const f of abiertas()) {
        f[forma]();
        if (forma === 'cortar') {
          // El navegador reconecta solo a los 3 s (`retry: 3000`) con lo que el servidor conteste entonces.
          setTimeout(() => {
            if (f.readyState !== FUENTE_CONECTANDO) return;
            if (modo === 'normal' || modo === 'muda') saludar(f);
            else if (modo !== 'colgada') f.rechazar();
          }, 3000);
        }
      }
    },
  };
}

export type ServidorDeLineas = ReturnType<typeof crearServidorDeLineas>;
