import { describe, expect, it, vi } from 'vitest';

import { crearAlerta } from './alerta';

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
    document.dispatchEvent(new Event('pointerdown'));
    expect(crearContexto).toHaveBeenCalledTimes(1);
    expect(ctx.resume).toHaveBeenCalled();
    await Promise.resolve();
    alerta.sonar();
    expect(osciladores).toHaveLength(2);
    expect(osciladores[0]!.start).toHaveBeenCalled();
    // Un segundo toque no crea otro contexto.
    document.dispatchEvent(new Event('pointerdown'));
    expect(crearContexto).toHaveBeenCalledTimes(1);
    alerta.soltar();
  });

  // @ac AC-13.2
  it('si iOS dejó el contexto suspendido o interrumpido, lo reanuda antes de sonar', async () => {
    const { ctx, osciladores } = contextoFalso();
    const alerta = crearAlerta({ crearContexto: () => ctx });
    document.dispatchEvent(new Event('pointerdown'));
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
