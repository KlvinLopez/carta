import { afterEach, describe, expect, it, vi } from 'vitest';

import { crearAlerta, FUERZA, VIBRACION_MS } from './alerta';

function contextoFalso() {
  const osciladores: { start: ReturnType<typeof vi.fn> }[] = [];
  const ctx = {
    state: 'suspended',
    currentTime: 0,
    destination: {},
    resume: vi.fn(async () => {
      ctx.state = 'running';
    }),
    createOscillator: vi.fn(() => {
      const o = { type: '', frequency: { value: 0 }, connect: vi.fn(), start: vi.fn(), stop: vi.fn() };
      osciladores.push(o);
      return o;
    }),
    createGain: vi.fn(() => ({ gain: { value: 0, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: vi.fn() })),
  };
  return { ctx, osciladores };
}

describe('alerta sonora', () => {
  // @ac AC-13.2
  it('no crea el AudioContext hasta el primer toque y entonces suena dos notas', async () => {
    const { ctx, osciladores } = contextoFalso();
    const crearContexto = vi.fn(() => ctx);
    const alerta = crearAlerta({ crearContexto });
    alerta.sonar();
    expect(crearContexto).not.toHaveBeenCalled();
    expect(osciladores).toHaveLength(0);
    document.dispatchEvent(new Event('pointerup'));
    expect(crearContexto).toHaveBeenCalledTimes(1);
    expect(ctx.resume).toHaveBeenCalled();
    await Promise.resolve();
    alerta.sonar();
    expect(osciladores).toHaveLength(2);
    expect(osciladores[0]!.start).toHaveBeenCalled();
    // Un segundo toque no crea otro contexto.
    document.dispatchEvent(new Event('pointerup'));
    expect(crearContexto).toHaveBeenCalledTimes(1);
    alerta.soltar();
  });

  // @ac AC-13.2
  it('cada nota llega a la fuerza que eligió Calvin, sin recortarse, y vuelve a callarse', async () => {
    const { ctx } = contextoFalso();
    const alerta = crearAlerta({ crearContexto: () => ctx });
    document.dispatchEvent(new Event('pointerup'));
    await Promise.resolve();
    alerta.sonar();
    const rampas = ctx.createGain.mock.results.map((r) => (r.value as { gain: { exponentialRampToValueAtTime: ReturnType<typeof vi.fn> } }).gain.exponentialRampToValueAtTime.mock.calls);
    expect(rampas).toEqual([
      [[0.95, 0.02], [0.0001, 0.16]],
      [[0.95, 0.18 + 0.02], [0.0001, 0.18 + 0.16]],
    ]);
    expect(FUERZA).toBeLessThan(1);
    alerta.soltar();
  });

  // @ac AC-13.2
  it('si iOS dejó el contexto suspendido o interrumpido, lo reanuda antes de sonar', async () => {
    const { ctx, osciladores } = contextoFalso();
    const alerta = crearAlerta({ crearContexto: () => ctx });
    document.dispatchEvent(new Event('pointerup'));
    await Promise.resolve();
    for (const estado of ['suspended', 'interrupted']) {
      ctx.state = estado;
      ctx.resume.mockClear();
      const antes = osciladores.length;
      alerta.sonar();
      expect(ctx.resume).toHaveBeenCalledTimes(1);
      // Suena cuando el contexto vuelve, no antes.
      expect(osciladores).toHaveLength(antes);
      await Promise.resolve();
      await Promise.resolve();
      expect(osciladores).toHaveLength(antes + 2);
    }
    alerta.soltar();
  });

  // @ac AC-13.2
  it('un pointerdown solo no crea el contexto; pointerup, touchend, click o keydown sí', () => {
    for (const gesto of ['pointerup', 'touchend', 'click', 'keydown']) {
      const { ctx } = contextoFalso();
      const crearContexto = vi.fn(() => ctx);
      const alerta = crearAlerta({ crearContexto });
      document.dispatchEvent(new Event('pointerdown'));
      expect(crearContexto).not.toHaveBeenCalled();
      document.dispatchEvent(new Event(gesto));
      expect(crearContexto, gesto).toHaveBeenCalledTimes(1);
      alerta.soltar();
    }
  });

  // @ac AC-13.2
  it('con el contexto suspendido o interrumpido, el siguiente toque llama a resume dentro del gesto', () => {
    const { ctx } = contextoFalso();
    const alerta = crearAlerta({ crearContexto: () => ctx });
    document.dispatchEvent(new Event('touchend'));
    for (const estado of ['suspended', 'interrupted']) {
      ctx.state = estado;
      ctx.resume.mockClear();
      document.dispatchEvent(new Event('click'));
      expect(ctx.resume, estado).toHaveBeenCalledTimes(1);
    }
    // Con el contexto sonando, un toque no lo reanuda otra vez.
    ctx.state = 'running';
    ctx.resume.mockClear();
    document.dispatchEvent(new Event('click'));
    expect(ctx.resume).not.toHaveBeenCalled();
    alerta.soltar();
  });

  // @ac AC-13.2
  it('tras soltar, ningún toque hace nada', () => {
    const { ctx } = contextoFalso();
    const crearContexto = vi.fn(() => ctx);
    const alerta = crearAlerta({ crearContexto });
    alerta.soltar();
    for (const gesto of ['pointerup', 'touchend', 'click', 'keydown']) document.dispatchEvent(new Event(gesto));
    expect(crearContexto).not.toHaveBeenCalled();
  });

  it('un navegador sin AudioContext no rompe nada', () => {
    const alerta = crearAlerta({
      crearContexto: () => {
        throw new Error('sin audio');
      },
    });
    document.dispatchEvent(new Event('keydown'));
    expect(() => alerta.sonar()).not.toThrow();
    alerta.soltar();
  });
});

describe('vibración', () => {
  const conVibracion = (vibrate: unknown) => Object.defineProperty(navigator, 'vibrate', { configurable: true, value: vibrate });
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'vibrate');
    Reflect.deleteProperty(document, 'visibilityState');
  });

  // @ac AC-13.2
  it('vibra una vez con cada aviso, junto con el sonido, y no antes del primer toque', async () => {
    const vibrar = vi.fn(() => true);
    conVibracion(vibrar);
    const { ctx, osciladores } = contextoFalso();
    const alerta = crearAlerta({ crearContexto: () => ctx });
    alerta.sonar();
    expect(vibrar).not.toHaveBeenCalled();
    document.dispatchEvent(new Event('pointerup'));
    expect(vibrar).not.toHaveBeenCalled(); // el toque prepara; no avisa de nada
    await Promise.resolve();
    alerta.sonar();
    expect(vibrar).toHaveBeenCalledTimes(1);
    expect(vibrar).toHaveBeenCalledWith(VIBRACION_MS);
    expect(osciladores).toHaveLength(2);
    alerta.sonar();
    expect(vibrar).toHaveBeenCalledTimes(2);
    alerta.soltar();
  });

  // @ac AC-13.2
  it('con la página oculta no vibra', () => {
    const vibrar = vi.fn(() => true);
    conVibracion(vibrar);
    const alerta = crearAlerta({ crearContexto: () => contextoFalso().ctx });
    document.dispatchEvent(new Event('pointerup'));
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    alerta.sonar();
    expect(vibrar).not.toHaveBeenCalled();
    alerta.soltar();
  });

  // @ac AC-13.2
  it('donde no existe, como en un iPhone, o si falla, suena igual', async () => {
    const fallar = () => {
      throw new Error('no se puede');
    };
    for (const vibrate of [undefined, fallar]) {
      conVibracion(vibrate);
      const { ctx, osciladores } = contextoFalso();
      const alerta = crearAlerta({ crearContexto: () => ctx });
      document.dispatchEvent(new Event('pointerup'));
      await Promise.resolve();
      expect(() => alerta.sonar()).not.toThrow();
      expect(osciladores).toHaveLength(2);
      alerta.soltar();
    }
  });

  // @ac AC-13.2
  it('aunque el teléfono no tenga con qué sonar, vibra', () => {
    const vibrar = vi.fn(() => true);
    conVibracion(vibrar);
    const alerta = crearAlerta({
      crearContexto: () => {
        throw new Error('sin audio');
      },
    });
    document.dispatchEvent(new Event('pointerup'));
    alerta.sonar();
    expect(vibrar).toHaveBeenCalledTimes(1);
    alerta.soltar();
  });

  // Medio segundo: que se note en el bolsillo y no parezca una llamada.
  it('dura medio segundo', () => {
    expect(VIBRACION_MS).toEqual([70, 60, 70, 60, 250]);
    expect(VIBRACION_MS.reduce((a, b) => a + b)).toBe(510);
  });
});
