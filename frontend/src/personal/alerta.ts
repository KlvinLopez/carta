/** Alerta sonora de una comanda o llamada nueva (AC-13.2). Un `AudioContext` sólo suena si lo desbloquea un toque. */
export interface Alerta {
  /** Suena una vez; sin desbloquear (nadie ha tocado la pantalla) no hace nada. */
  sonar(): void;
  /** Detiene el escucha del primer toque. */
  soltar(): void;
}

type Contexto = {
  state: string;
  currentTime: number;
  destination: unknown;
  resume(): Promise<void>;
  createOscillator(): { type: string; frequency: { value: number }; connect(d: unknown): void; start(t: number): void; stop(t: number): void };
  createGain(): { gain: { value: number; setValueAtTime(v: number, t: number): void; exponentialRampToValueAtTime(v: number, t: number): void }; connect(d: unknown): void };
};

export interface OpcionesAlerta {
  crearContexto?: () => Contexto;
  documento?: Document;
}

export function crearAlerta({ crearContexto, documento = document }: OpcionesAlerta = {}): Alerta {
  let ctx: Contexto | null = null;
  // Un gesto de verdad (activación de usuario de HTML): `pointerdown` no cuenta en pantallas táctiles, así que se
  // escuchan `pointerup`, `touchend`, `click` y `keydown`, siempre (sin `once`): iOS interrumpe el contexto al bloquear
  // la pantalla y hay que reanudarlo dentro de un gesto posterior.
  const desbloquear = () => {
    try {
      if (!ctx) {
        ctx =
          crearContexto?.() ??
          new ((window as unknown as { AudioContext?: new () => Contexto; webkitAudioContext?: new () => Contexto }).AudioContext ??
            (window as unknown as { webkitAudioContext: new () => Contexto }).webkitAudioContext)();
      }
      if (ctx.state !== 'running') void ctx.resume().catch(() => undefined);
    } catch {
      ctx = null;
    }
  };
  const eventos = ['pointerup', 'touchend', 'click', 'keydown'] as const;
  for (const e of eventos) documento.addEventListener(e, desbloquear, { passive: true });
  return {
    sonar() {
      if (!ctx) return;
      const c = ctx;
      const tocar = () => {
        try {
          const t = c.currentTime;
          for (const [i, hz] of [880, 1175].entries()) {
            const osc = c.createOscillator();
            const ganancia = c.createGain();
            osc.type = 'sine';
            osc.frequency.value = hz;
            ganancia.gain.setValueAtTime(0.0001, t + i * 0.18);
            ganancia.gain.exponentialRampToValueAtTime(0.25, t + i * 0.18 + 0.02);
            ganancia.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.18 + 0.16);
            osc.connect(ganancia);
            ganancia.connect(c.destination);
            osc.start(t + i * 0.18);
            osc.stop(t + i * 0.18 + 0.18);
          }
        } catch {
          // Sin sonido no se pierde nada: la tarjeta sigue resaltada.
        }
      };
      // iOS deja el contexto `suspended` o `interrupted` al bloquear la pantalla: se reanuda antes de sonar.
      if (c.state === 'running') tocar();
      else void c.resume().then(tocar, () => undefined);
    },
    soltar() {
      for (const e of eventos) documento.removeEventListener(e, desbloquear);
    },
  };
}
