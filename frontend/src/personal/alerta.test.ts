import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { crearAlerta, PLAZO_PENDIENTE_MS, type Alerta } from './alerta';

/** Todo lo que oiría alguien: a qué hora empezó cada nota que llegó a su final, en qué contexto. */
type Nota = { hz: number; desde: number; hasta: number; conectada: boolean };

/**
 * Un `AudioContext` como los de un teléfono: su reloj sólo avanza mientras corre, `resume()` contesta cuando de verdad corre
 * (o nunca) y `congelado` es el de WebKit 276016, que dice `running` con el reloj parado.
 */
class ContextoFalso {
  static vivos: ContextoFalso[] = [];
  static todos: ContextoFalso[] = [];
  /** Cuántos llegaron a estar abiertos a la vez. */
  static maximo = 0;
  state = 'suspended';
  destination = {};
  onstatechange: (() => void) | null = null;
  private congelado = false;
  /** `resume()` se queda sin contestar hasta que alguien llame a `arrancar`. */
  sordo = false;
  notas: Nota[] = [];
  private acumulado = 0;
  private corre: number | null = null;
  private esperan: (() => void)[] = [];

  constructor() {
    ContextoFalso.vivos.push(this);
    ContextoFalso.todos.push(this);
    ContextoFalso.maximo = Math.max(ContextoFalso.maximo, ContextoFalso.vivos.length);
  }
  congelar() {
    this.acumulado = this.currentTime;
    this.congelado = true;
  }
  descongelar() {
    this.congelado = false;
    this.corre = this.state === 'running' ? Date.now() : null;
  }
  get currentTime() {
    return this.acumulado + (this.corre === null || this.congelado ? 0 : (Date.now() - this.corre) / 1000);
  }
  private poner(estado: string) {
    if (this.state === estado) return;
    this.acumulado = this.currentTime;
    this.corre = estado === 'running' ? Date.now() : null;
    this.state = estado;
    this.onstatechange?.();
  }
  resume = vi.fn(() => {
    if (this.sordo) return new Promise<void>((listo) => this.esperan.push(listo));
    this.poner('running');
    return Promise.resolve();
  });
  suspend = vi.fn(() => {
    this.poner('suspended');
    return Promise.resolve();
  });
  close = vi.fn(() => {
    this.poner('closed');
    ContextoFalso.vivos = ContextoFalso.vivos.filter((c) => c !== this);
    return Promise.resolve();
  });
  /** Con el sitio ya desbloqueado, Chrome lo entrega corriendo. */
  naceCorriendo() {
    this.poner('running');
    return this;
  }
  /** Lo que hace el sistema: una llamada, el bloqueo. Al que ya dormía no le toca (`m_wasSuspendedByScript`, en WebKit). */
  interrumpir() {
    if (this.state === 'running') this.poner('interrupted');
  }
  /** Contesta lo que esperaba, o acaba la llamada; al que durmió la página no lo despierta nadie más. */
  arrancar() {
    this.sordo = false;
    if (this.esperan.length || this.state === 'interrupted') this.poner('running');
    for (const listo of this.esperan.splice(0)) listo();
  }
  createOscillator = vi.fn(() => {
    const nota: Nota = { hz: 0, desde: Infinity, hasta: Infinity, conectada: false };
    this.notas.push(nota);
    const frequency = { value: 0 };
    return {
      type: '',
      frequency,
      connect: () => void (nota.conectada = true),
      disconnect: () => void (nota.conectada = this.currentTime >= nota.hasta),
      start: (t: number) => Object.assign(nota, { hz: frequency.value, desde: t }),
      stop: (t: number) => void (nota.hasta = t),
    };
  });
  susurros: { volumen: number; desde: number; hasta: number; conectado: boolean }[] = [];
  createConstantSource = vi.fn(() => {
    const susurro = { volumen: 1, desde: Infinity, hasta: Infinity, conectado: false };
    this.susurros.push(susurro);
    const offset = { value: 1 };
    return {
      offset,
      connect: (a: unknown) => void (susurro.conectado = a === this.destination),
      start: () => Object.assign(susurro, { volumen: offset.value, desde: this.currentTime }),
      stop: (t: number) => void (susurro.hasta = t),
    };
  });
  createGain = vi.fn(() => ({ gain: { value: 0, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: vi.fn() }));
}

/** Cuántas veces sonó entero el aviso, sumando todos los contextos. */
const sonaron = () => ContextoFalso.todos.flatMap((c) => c.notas.filter((n) => n.hz === 1175 && n.conectada && c.currentTime >= n.hasta)).length;
const elVivo = () => ContextoFalso.vivos.at(-1)!;
const pasan = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const visible = (como: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: como });
  document.dispatchEvent(new Event('visibilitychange'));
};
/** Un toque de verdad son varios sucesos seguidos. */
const tocar = async () => {
  for (const e of ['pointerup', 'touchend', 'click']) document.dispatchEvent(new Event(e));
  await pasan(0);
};
const activacion = (isActive: boolean | undefined) => Object.defineProperty(navigator, 'userActivation', { configurable: true, value: isActive === undefined ? undefined : { isActive } });

describe('alerta sonora', () => {
  let alerta: Alerta;
  let crearContexto: ReturnType<typeof vi.fn<() => ContextoFalso>>;
  beforeEach(() => {
    vi.useFakeTimers();
    ContextoFalso.vivos = [];
    ContextoFalso.todos = [];
    ContextoFalso.maximo = 0;
    crearContexto = vi.fn(() => new ContextoFalso());
    alerta = crearAlerta({ crearContexto });
  });
  afterEach(() => {
    alerta.soltar();
    activacion(undefined);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    vi.useRealTimers();
  });

  // @ac AC-13.2
  it('no crea el AudioContext hasta el primer toque; después suena dos notas cada vez', async () => {
    await pasan(5000);
    expect(crearContexto).not.toHaveBeenCalled();
    await tocar();
    expect(crearContexto).toHaveBeenCalledTimes(1);
    expect(elVivo().resume).toHaveBeenCalled();
    for (const veces of [1, 2, 3]) {
      alerta.sonar();
      await pasan(5000);
      expect(elVivo().notas).toHaveLength(veces * 2);
      expect(sonaron()).toBe(veces);
    }
    // Otros toques, con todo sano, no crean otro contexto ni suenan.
    await tocar();
    await pasan(5000);
    await tocar();
    expect(crearContexto).toHaveBeenCalledTimes(1);
    expect(sonaron()).toBe(3);
  });

  // @ac AC-13.2
  it('nace dentro del toque y ahí mismo hace sonar algo que no se oye; después duerme', async () => {
    document.dispatchEvent(new Event('pointerup'));
    const c = elVivo();
    expect(c.susurros).toEqual([{ volumen: 0.0005, desde: 0, hasta: 0.1, conectado: true }]);
    expect(c.resume).toHaveBeenCalledTimes(1);
    document.dispatchEvent(new Event('touchend'));
    document.dispatchEvent(new Event('click'));
    await pasan(900);
    expect(c.state).toBe('running');
    await pasan(200);
    expect(c.state).toBe('suspended');
    expect(c.susurros).toHaveLength(1);
    expect(c.notas).toHaveLength(0);
  });

  // @ac AC-13.2
  it('tres minutos después, sin tocar ni ocultarse, el aviso lo despierta, suena entero y se vuelve a dormir', async () => {
    await tocar();
    const c = elVivo();
    await pasan(180_000);
    expect(c.state).toBe('suspended');
    alerta.sonar();
    await pasan(500);
    expect(sonaron()).toBe(1);
    await pasan(2000);
    expect(c.state).toBe('suspended');
    expect(crearContexto).toHaveBeenCalledTimes(1);
  });

  // @ac AC-13.2
  it('un aviso que llega justo cuando iba a dormirse suena entero', async () => {
    await tocar();
    await pasan(900);
    alerta.sonar();
    await pasan(1000);
    expect(sonaron()).toBe(1);
  });

  // @ac AC-13.2
  it('si al ir a sonar no contesta, tampoco vale: el siguiente toque estrena otro y suena una vez', async () => {
    await tocar();
    const c = elVivo();
    await pasan(180_000);
    c.sordo = true;
    alerta.sonar();
    await pasan(10_000);
    expect(sonaron()).toBe(0);
    await tocar();
    await pasan(2000);
    expect(crearContexto).toHaveBeenCalledTimes(2);
    expect(c.close).toHaveBeenCalledTimes(1);
    expect(sonaron()).toBe(1);
  });

  // @ac AC-13.2
  it('si contesta cuando el aviso ya caducó, no suena y se vuelve a dormir', async () => {
    await tocar();
    const c = elVivo();
    await pasan(5000);
    c.sordo = true;
    alerta.sonar();
    await pasan(PLAZO_PENDIENTE_MS + 1000);
    c.arrancar();
    await pasan(2000);
    expect(c.notas).toHaveLength(0);
    expect(c.state).toBe('suspended');
  });

  // @ac AC-13.2
  it('no nace en un suceso que el navegador no cuenta como toque: espera al que sí', async () => {
    activacion(false);
    document.dispatchEvent(new Event('pointerup'));
    expect(crearContexto).not.toHaveBeenCalled();
    activacion(true);
    document.dispatchEvent(new Event('touchend'));
    expect(crearContexto).toHaveBeenCalledTimes(1);
  });

  // @ac AC-13.2
  it('si no arranca en el primer suceso del toque, los demás lo intentan sin crear otro; el siguiente toque sí', async () => {
    crearContexto.mockImplementationOnce(() => Object.assign(new ContextoFalso(), { sordo: true }));
    await tocar();
    const c = elVivo();
    expect(crearContexto).toHaveBeenCalledTimes(1);
    expect(c.resume).toHaveBeenCalledTimes(3);
    await pasan(5000);
    await tocar();
    expect(crearContexto).toHaveBeenCalledTimes(2);
    expect(c.close).toHaveBeenCalledTimes(1);
    expect(elVivo().state).toBe('running');
  });

  // @ac AC-13.2
  it('un navegador que no puede hacer lo inaudible suena igual', async () => {
    crearContexto.mockImplementation(() => Object.assign(new ContextoFalso(), { createConstantSource: undefined }));
    await tocar();
    expect(crearContexto).toHaveBeenCalledTimes(1);
    alerta.sonar();
    await pasan(2000);
    expect(sonaron()).toBe(1);
  });

  // @ac AC-13.2
  it('si el sonido falla al tocar, el siguiente toque lo intenta con otro contexto', async () => {
    alerta.sonar();
    crearContexto.mockImplementationOnce(() => {
      const c = new ContextoFalso().naceCorriendo();
      c.createOscillator.mockImplementation(() => {
        throw new Error('sin audio');
      });
      return c;
    });
    await tocar();
    await tocar();
    await pasan(2000);
    expect(sonaron()).toBe(1);
    expect(ContextoFalso.vivos).toHaveLength(1);
  });

  // @ac AC-13.2
  it('un pointerdown solo no crea el contexto; pointerup, touchend, click o keydown sí', () => {
    for (const gesto of ['pointerup', 'touchend', 'click', 'keydown']) {
      const crear = vi.fn(() => new ContextoFalso());
      const otra = crearAlerta({ crearContexto: crear });
      document.dispatchEvent(new Event('pointerdown'));
      expect(crear).not.toHaveBeenCalled();
      document.dispatchEvent(new Event(gesto));
      expect(crear, gesto).toHaveBeenCalledTimes(1);
      otra.soltar();
    }
  });

  // @ac AC-13.2
  it('tras bloquear el teléfono, el primer toque estrena contexto y cierra el de antes, que pudo quedar mudo', async () => {
    await tocar();
    const viejo = elVivo();
    visible('hidden');
    await pasan(60_000);
    visible('visible');
    await pasan(3000);
    await tocar();
    expect(crearContexto).toHaveBeenCalledTimes(2);
    expect(viejo.close).toHaveBeenCalledTimes(1);
    expect(ContextoFalso.vivos).toHaveLength(1);
    const nuevo = elVivo();
    expect(nuevo).not.toBe(viejo);
    alerta.sonar();
    await pasan(2000);
    expect(nuevo.notas).toHaveLength(2);
    expect(viejo.notas).toHaveLength(0);
    // Y se estrena una vez, no con cada toque.
    await tocar();
    expect(crearContexto).toHaveBeenCalledTimes(2);
  });

  // @ac AC-13.2
  it('diez bloqueos seguidos no dejan contextos abiertos', async () => {
    await tocar();
    for (let vez = 0; vez < 10; vez += 1) {
      visible('hidden');
      await pasan(60_000);
      visible('visible');
      await tocar();
      expect(ContextoFalso.vivos).toHaveLength(1);
    }
    expect(crearContexto).toHaveBeenCalledTimes(11);
    expect(ContextoFalso.maximo).toBe(1);
    alerta.soltar();
    expect(ContextoFalso.vivos).toHaveLength(0);
  });

  // @ac AC-13.2
  it('al ocultarse duerme el contexto; al volver sólo lo despierta si hay algo que tocar', async () => {
    await tocar();
    const c = elVivo();
    c.resume.mockClear();
    visible('hidden');
    expect(c.state).toBe('suspended');
    await pasan(60_000);
    visible('visible');
    await pasan(5000);
    expect(c.resume).not.toHaveBeenCalled();
    alerta.sonar();
    await pasan(2000);
    expect(sonaron()).toBe(1);
  });

  // @ac AC-13.2
  it('si al volver el sonido no contesta, suena una sola vez con el primer toque, aunque se haya pedido tres', async () => {
    await tocar();
    const viejo = elVivo();
    visible('hidden');
    viejo.sordo = true;
    await pasan(60_000);
    visible('visible');
    for (let vez = 0; vez < 3; vez += 1) {
      alerta.sonar();
      await pasan(1000);
    }
    expect(sonaron()).toBe(0);
    await tocar();
    await pasan(5000);
    expect(sonaron()).toBe(1);
    // El de antes contesta tarde: ya no tiene nada que tocar.
    viejo.arrancar();
    await pasan(5000);
    expect(sonaron()).toBe(1);
  });

  // @ac AC-13.2
  it('si contesta tarde, suena una sola vez entonces', async () => {
    await tocar();
    const c = elVivo();
    c.interrumpir();
    c.sordo = true;
    for (let vez = 0; vez < 3; vez += 1) alerta.sonar();
    await pasan(4000);
    expect(sonaron()).toBe(0);
    c.arrancar();
    await pasan(5000);
    expect(sonaron()).toBe(1);
  });

  // @ac AC-13.2
  it('lo que ya no es reciente no suena, ni al contestar tarde ni con el primer toque', async () => {
    await tocar();
    const c = elVivo();
    c.interrumpir();
    c.sordo = true;
    alerta.sonar();
    await pasan(PLAZO_PENDIENTE_MS + 1000);
    c.arrancar();
    await pasan(2000);
    await tocar();
    await pasan(2000);
    expect(ContextoFalso.todos.flatMap((x) => x.notas)).toHaveLength(0);
    // Y lo siguiente suena como siempre.
    alerta.sonar();
    await pasan(2000);
    expect(sonaron()).toBe(1);
  });

  it('el plazo de lo pendiente es de 30 segundos', () => {
    expect(PLAZO_PENDIENTE_MS).toBe(30_000);
  });

  // @ac AC-13.2
  it('lo que se pide con la página oculta espera a que vuelva', async () => {
    await tocar();
    const c = elVivo();
    visible('hidden');
    c.resume.mockClear();
    alerta.sonar();
    await pasan(5000);
    expect(c.resume).not.toHaveBeenCalled();
    expect(sonaron()).toBe(0);
    visible('visible');
    await pasan(2000);
    expect(sonaron()).toBe(1);
  });

  // @ac AC-13.2
  it('un aviso cortado a la mitad por el bloqueo suena entero al volver, y una vez', async () => {
    await tocar();
    alerta.sonar();
    await pasan(100);
    visible('hidden');
    await pasan(500);
    visible('visible');
    await pasan(2000);
    expect(sonaron()).toBe(1);
    // Entero: las dos notas de antes no terminan de sonar por su cuenta.
    expect(elVivo().notas.map((n) => n.conectada)).toEqual([false, false, true, true]);
    await tocar();
    await pasan(2000);
    expect(sonaron()).toBe(1);
  });

  // @ac AC-13.2
  it('lo que ya sonó no se repite al estrenar contexto con el siguiente toque', async () => {
    await tocar();
    visible('hidden');
    await pasan(60_000);
    visible('visible');
    alerta.sonar();
    await pasan(500); // ya terminó, y todavía nadie lo ha revisado
    await tocar();
    await pasan(5000);
    expect(crearContexto).toHaveBeenCalledTimes(2);
    expect(sonaron()).toBe(1);
  });

  // @ac AC-13.2
  it('un toque recién terminado el aviso no lo repite', async () => {
    await tocar();
    await pasan(5000);
    alerta.sonar();
    await pasan(500);
    await tocar();
    await pasan(5000);
    expect(sonaron()).toBe(1);
    expect(elVivo().notas).toHaveLength(2);
  });

  // @ac AC-13.2
  it('dos avisos encimados suenan como uno; el que llega al terminar el otro, aparte', async () => {
    await tocar();
    alerta.sonar();
    await pasan(100);
    alerta.sonar();
    await pasan(300);
    expect(sonaron()).toBe(1);
    alerta.sonar();
    await pasan(5000);
    expect(sonaron()).toBe(2);
  });

  // @ac AC-13.2
  it('un toque sin nada pendiente no lo despierta; con algo pendiente llama a resume dentro del toque', async () => {
    await tocar();
    const c = elVivo();
    await pasan(5000);
    c.resume.mockClear();
    await tocar();
    expect(c.resume).not.toHaveBeenCalled();
    expect(c.state).toBe('suspended');
    c.sordo = true;
    alerta.sonar();
    c.resume.mockClear();
    document.dispatchEvent(new Event('click'));
    expect(c.resume).toHaveBeenCalledTimes(1);
    expect(crearContexto).toHaveBeenCalledTimes(1);
    c.arrancar();
    await pasan(2000);
    expect(sonaron()).toBe(1);
  });

  // @ac AC-13.2
  it('una llamada lo interrumpe con la página a la vista: el siguiente toque estrena contexto', async () => {
    await tocar();
    const c = elVivo();
    c.interrumpir();
    await pasan(10_000);
    c.arrancar(); // iOS lo reanuda solo al colgar
    expect(crearContexto).toHaveBeenCalledTimes(1);
    await tocar();
    expect(crearContexto).toHaveBeenCalledTimes(2);
    expect(c.close).toHaveBeenCalledTimes(1);
  });

  // @ac AC-13.2
  it('una llamada corta el aviso: al colgar suena entero, sin que nadie toque', async () => {
    await tocar();
    const c = elVivo();
    alerta.sonar();
    await pasan(100);
    c.interrumpir();
    await pasan(10_000);
    expect(sonaron()).toBe(0);
    c.arrancar();
    await pasan(5000);
    expect(sonaron()).toBe(1);
    expect(c.notas.map((n) => n.conectada)).toEqual([false, false, true, true]);
  });

  // @ac AC-13.2
  it('si contesta con la página otra vez oculta, no suena hasta que vuelva', async () => {
    await tocar();
    const c = elVivo();
    visible('hidden');
    visible('visible');
    c.interrumpir();
    c.sordo = true;
    alerta.sonar();
    visible('hidden');
    c.arrancar();
    await pasan(3000);
    expect(c.notas).toHaveLength(0);
    visible('visible');
    await pasan(3000);
    expect(sonaron()).toBe(1);
  });

  // @ac AC-13.2
  it('un aviso atrasado del contexto ya cerrado no toca al nuevo', async () => {
    await tocar();
    const viejo = elVivo();
    viejo.interrumpir();
    viejo.close.mockImplementationOnce(() => new Promise(() => undefined)); // cerrar tarda: aún dice `interrupted`
    await tocar();
    expect(crearContexto).toHaveBeenCalledTimes(2);
    viejo.onstatechange?.();
    await tocar();
    expect(crearContexto).toHaveBeenCalledTimes(2);
  });

  // @ac AC-13.2
  it('un `resume()` del contexto ya cerrado que contesta tarde no da por arrancado al nuevo', async () => {
    crearContexto.mockImplementation(() => Object.assign(new ContextoFalso(), { sordo: true }));
    await tocar();
    const viejo = elVivo();
    viejo.close.mockImplementationOnce(() => new Promise(() => undefined));
    await pasan(5000);
    document.dispatchEvent(new Event('pointerup'));
    const nuevo = elVivo();
    expect(nuevo).not.toBe(viejo);
    viejo.arrancar();
    await pasan(0);
    nuevo.resume.mockClear();
    document.dispatchEvent(new Event('click'));
    expect(nuevo.resume).toHaveBeenCalledTimes(1);
  });

  // @ac AC-13.2
  it('la revisión de un aviso que quedó en el contexto de antes no corta el del nuevo', async () => {
    await tocar();
    visible('hidden');
    await pasan(60_000);
    visible('visible');
    elVivo().congelar();
    alerta.sonar();
    await pasan(1900);
    await tocar();
    await pasan(200);
    expect(elVivo().suspend).not.toHaveBeenCalled();
    await pasan(5000);
    expect(sonaron()).toBe(1);
    expect(elVivo().notas).toHaveLength(2);
  });

  // @ac AC-13.2
  it('lo pendiente suena con el primer toque también si el contexto nuevo nace corriendo', async () => {
    crearContexto.mockImplementation(() => new ContextoFalso().naceCorriendo());
    alerta.sonar();
    await tocar();
    await pasan(2000);
    expect(sonaron()).toBe(1);
  });

  // @ac AC-13.2
  it('si dice «running» y su reloj no pasa por las dos notas, no vale: el siguiente toque estrena otro y suena', async () => {
    await tocar();
    const c = elVivo();
    await pasan(180_000);
    c.congelar();
    alerta.sonar();
    await pasan(10_000);
    expect(sonaron()).toBe(0);
    expect(c.state).toBe('suspended');
    await tocar();
    await pasan(2000);
    expect(crearContexto).toHaveBeenCalledTimes(2);
    expect(c.close).toHaveBeenCalledTimes(1);
    expect(sonaron()).toBe(1);
  });

  // @ac AC-13.2
  it('un dedo que desliza no cuenta como toque: no se cierra el de antes por uno que no podría sonar', async () => {
    activacion(true);
    await tocar();
    const viejo = elVivo();
    visible('hidden');
    await pasan(60_000);
    visible('visible');
    activacion(false);
    document.dispatchEvent(new Event('touchend'));
    expect(viejo.close).not.toHaveBeenCalled();
    expect(crearContexto).toHaveBeenCalledTimes(1);
    activacion(true);
    await tocar();
    expect(viejo.close).toHaveBeenCalledTimes(1);
    expect(crearContexto).toHaveBeenCalledTimes(2);
  });

  // @ac AC-13.2
  it('tras soltar, nada hace nada y no queda ningún contexto abierto', async () => {
    const pone = vi.spyOn(document, 'addEventListener');
    const quita = vi.spyOn(document, 'removeEventListener');
    crearAlerta({ crearContexto }).soltar();
    const cuales = (espia: typeof pone | typeof quita) => espia.mock.calls.map(([que, quien]) => [que, quien]);
    expect(cuales(quita)).toEqual(cuales(pone));
    pone.mockRestore();
    quita.mockRestore();
    await tocar();
    const c = elVivo();
    alerta.soltar();
    expect(c.close).toHaveBeenCalledTimes(1);
    c.resume.mockClear();
    await tocar();
    visible('hidden');
    visible('visible');
    alerta.sonar();
    await pasan(5000);
    expect(crearContexto).toHaveBeenCalledTimes(1);
    expect(c.resume).not.toHaveBeenCalled();
    expect(c.notas).toHaveLength(0);
  });

  it('un navegador sin AudioContext no rompe nada', async () => {
    const otra = crearAlerta({
      crearContexto: () => {
        throw new Error('sin audio');
      },
    });
    document.dispatchEvent(new Event('keydown'));
    expect(() => otra.sonar()).not.toThrow();
    visible('hidden');
    visible('visible');
    await tocar();
    otra.soltar();
  });
});
