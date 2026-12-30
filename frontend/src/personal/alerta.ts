/**
 * Alerta sonora de una comanda o llamada nueva (AC-13.2), con Web Audio y la sesión de sonido `auto`.
 *
 * Un `AudioContext` sólo suena si lo desbloquea un toque, y la comanda llega minutos después, sin nadie tocando. En un iPhone
 * eso no se oyó aunque el contexto diga `running`, y por fuera no se nota (T-4.135; WebKit 276016, 276687 y 291892). Por eso:
 * - nace en un suceso que cuenta como toque, y ahí mismo hace sonar algo que no se alcanza a oír;
 * - no se queda corriendo: duerme y se despierta justo para sonar, que es cuando iOS le vuelve a dar la salida de sonido;
 * - el que pasó por un bloqueo, por otra app o por una llamada no se conserva: el siguiente toque lo cierra y crea otro.
 */
export interface Alerta {
  /**
   * Suena una vez. Si todavía no se puede (el teléfono estaba bloqueado, nadie ha tocado la pantalla), en cuanto se pueda, y
   * una sola vez aunque se haya pedido varias; pasado `PLAZO_PENDIENTE_MS` desde la última, ya no.
   */
  sonar(): void;
  /** Deja de escuchar los toques y cierra el sonido. */
  soltar(): void;
}

/** Cuánto espera un aviso que no se pudo tocar [supuesto]: pasado esto, quien toca la pantalla ya vio la tarjeta. */
export const PLAZO_PENDIENTE_MS = 30_000;
/** Un toque son varios sucesos (`pointerup`, `touchend`, `click`): los que llegan antes de esto son del mismo. */
const MISMO_TOQUE_MS = 1000;
/** Cuánto sigue despierto sin nada que tocar: lo que dura lo inaudible, de sobra. */
const DESCANSO_MS = 1000;
/** Cuándo se revisa que despertó y que su reloj pasó por las dos notas, que duran 0.36 s. */
const REVISAR_MS = 2000;
const NOTA_S = 0.18;

type Salida = { connect(d: unknown): void; start(t?: number): void; stop(t: number): void };
type Nota = Salida & { type: string; frequency: { value: number }; disconnect(): void };
type Contexto = {
  state: string;
  currentTime: number;
  destination: unknown;
  onstatechange: (() => void) | null;
  resume(): Promise<void>;
  suspend(): Promise<void>;
  close(): Promise<void>;
  createOscillator(): Nota;
  createConstantSource(): Salida & { offset: { value: number } };
  createGain(): { gain: { value: number; setValueAtTime(v: number, t: number): void; exponentialRampToValueAtTime(v: number, t: number): void }; connect(d: unknown): void };
};

export interface OpcionesAlerta {
  crearContexto?: () => Contexto;
  documento?: Document;
}

const crearDelNavegador = (): Contexto => {
  const w = window as unknown as { AudioContext?: new () => Contexto; webkitAudioContext: new () => Contexto };
  return new (w.AudioContext ?? w.webkitAudioContext)();
};
/** Lo que falle con el sonido no se dice: la tarjeta sigue resaltada. */
const enSilencio = (hacer: () => Promise<void> | void) => {
  try {
    void hacer()?.catch(() => undefined);
  } catch {
    // Igual que arriba.
  }
};
/** Quinientas veces más bajo que el aviso: no se oye, y el contexto ya sonó una vez dentro del toque. */
const susurrar = (c: Contexto) => {
  const nada = c.createConstantSource();
  nada.offset.value = 0.0005;
  nada.connect(c.destination);
  nada.start();
  nada.stop(c.currentTime + 0.1);
};

export function crearAlerta({ crearContexto = crearDelNavegador, documento = document }: OpcionesAlerta = {}): Alerta {
  let ctx: Contexto | null = null;
  let nacio = 0;
  /** Ya corrió alguna vez: un toque lo desbloqueó. */
  let estrenado = false;
  /** Pudo quedar mudo: el siguiente toque estrena otro. */
  let dudoso = false;
  /** Cuándo se pidió el último aviso que no consta que haya sonado. */
  let pendiente: number | null = null;
  let aviso: { fin: number; notas: Nota[] } | null = null;
  let reloj: ReturnType<typeof setTimeout> | undefined;

  const oculta = () => documento.visibilityState === 'hidden';

  /** Cierra la cuenta del aviso en curso: si llegó a su final, ya sonó; si no, lo que falta no suena y sigue pendiente. */
  const terminarAviso = () => {
    if (!aviso || !ctx) return;
    if (ctx.currentTime >= aviso.fin) pendiente = null;
    else for (const nota of aviso.notas) nota.disconnect();
    aviso = null;
  };
  const revisar = () => {
    clearTimeout(reloj);
    terminarAviso();
    if (pendiente !== null) dudoso = true; // le tocaba sonar y no pudo
    // Dormir es sólo esta línea: sin ella se queda corriendo y lo demás no cambia. Al interrumpido no, porque lo que duerme la
    // página no lo reanuda iOS cuando acaba la llamada.
    if (ctx?.state === 'running') enSilencio(() => ctx?.suspend());
  };
  const revisarEn = (ms: number) => {
    clearTimeout(reloj);
    reloj = setTimeout(revisar, ms);
  };
  const alDespertar = (c: Contexto) => {
    if (c !== ctx || c.state !== 'running') return;
    estrenado = true;
    intentar();
    if (!aviso) revisarEn(DESCANSO_MS);
  };
  const despertar = (c: Contexto) => enSilencio(() => c.resume().then(() => alDespertar(c)));

  const tocar = (c: Contexto) => {
    const t = c.currentTime;
    const notas: Nota[] = [];
    for (const [i, hz] of [880, 1175].entries()) {
      const osc = c.createOscillator();
      const ganancia = c.createGain();
      osc.type = 'sine';
      osc.frequency.value = hz;
      ganancia.gain.setValueAtTime(0.0001, t + i * NOTA_S);
      ganancia.gain.exponentialRampToValueAtTime(0.25, t + i * NOTA_S + 0.02);
      ganancia.gain.exponentialRampToValueAtTime(0.0001, t + i * NOTA_S + 0.16);
      osc.connect(ganancia);
      ganancia.connect(c.destination);
      osc.start(t + i * NOTA_S);
      osc.stop(t + (i + 1) * NOTA_S);
      notas.push(osc);
    }
    aviso = { fin: t + 2 * NOTA_S, notas };
    revisarEn(REVISAR_MS);
  };
  const intentar = () => {
    if (!ctx || aviso || pendiente === null || oculta()) return;
    if (Date.now() - pendiente > PLAZO_PENDIENTE_MS) pendiente = null;
    else if (ctx.state === 'running') tocar(ctx);
    else {
      revisarEn(REVISAR_MS); // si para entonces no contestó, tampoco vale
      despertar(ctx);
    }
  };

  /** Cierra el contexto antes de crear otro: Safari deja abrir muy pocos. */
  const cerrar = () => {
    terminarAviso();
    const viejo = ctx;
    ctx = null;
    if (!viejo) return;
    viejo.onstatechange = null;
    enSilencio(() => viejo.close());
  };
  const estrenar = () => {
    cerrar();
    const c = crearContexto();
    [ctx, nacio, estrenado, dudoso] = [c, Date.now(), false, false];
    c.onstatechange = () => {
      if (c.state === 'interrupted') dudoso = true;
      else alDespertar(c);
    };
    enSilencio(() => susurrar(c));
  };

  const alTocar = () => {
    try {
      // Deslizar también termina en `touchend`, sin ser un toque: un contexto creado ahí no podría sonar.
      const cuenta = navigator.userActivation?.isActive ?? true;
      const sirve = ctx && !dudoso && (estrenado || Date.now() - nacio < MISMO_TOQUE_MS);
      if (cuenta && !sirve) estrenar();
      if (ctx && !estrenado) despertar(ctx);
      intentar();
    } catch {
      dudoso = true; // sin sonido no se pierde nada, la tarjeta sigue resaltada: se prueba con el siguiente toque
    }
  };
  const alCambiarDeVista = () => {
    if (!oculta()) return intentar();
    dudoso = true;
    revisar();
  };

  // `pointerdown` no cuenta como toque en pantallas táctiles, así que se escuchan éstos, siempre.
  const gestos = ['pointerup', 'touchend', 'click', 'keydown'] as const;
  for (const e of gestos) documento.addEventListener(e, alTocar, { passive: true });
  documento.addEventListener('visibilitychange', alCambiarDeVista);
  return {
    sonar() {
      if (aviso && ctx && ctx.currentTime >= aviso.fin) terminarAviso();
      pendiente = Date.now();
      enSilencio(intentar);
    },
    soltar() {
      for (const e of gestos) documento.removeEventListener(e, alTocar);
      documento.removeEventListener('visibilitychange', alCambiarDeVista);
      cerrar();
      pendiente = null;
    },
  };
}
