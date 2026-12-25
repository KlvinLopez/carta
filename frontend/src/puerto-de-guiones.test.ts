// @vitest-environment node
import { createServer } from 'node:net';

import { describe, expect, it } from 'vitest';

import { lanzarEn, PUERTOS_DE_GUION, reservarPuerto } from '../scripts/puerto.mjs';

// T-4.67: el puerto de los uvicorn de guion (`scripts/puerto.mjs`, lo usa `comun.mjs`).
const sePuedeAbrir = (puerto: number) =>
  new Promise<boolean>((listo) => {
    const s = createServer();
    s.once('error', () => listo(false));
    s.listen(puerto, '127.0.0.1', () => s.close(() => listo(true)));
  });

describe('el puerto de un servidor de guion', () => {
  it('sale fuera del rango efímero, en los dos extremos y al azar', async () => {
    // Linux reparte los efímeros desde 32768 y macOS y Windows desde 49152: el rango entero queda debajo.
    expect(PUERTOS_DE_GUION.desde).toBeGreaterThanOrEqual(10_000);
    expect(PUERTOS_DE_GUION.hasta).toBeLessThanOrEqual(32_768);
    const reservas = await Promise.all([() => 0, () => 0.999999, Math.random, Math.random, Math.random].map((azar) => reservarPuerto(azar)));
    for (const { puerto } of reservas) {
      expect(puerto).toBeGreaterThanOrEqual(PUERTOS_DE_GUION.desde);
      expect(puerto).toBeLessThan(PUERTOS_DE_GUION.hasta);
    }
    await Promise.all(reservas.map((r) => r.soltar()));
  });

  it('queda retenido hasta soltarlo, y otra reserva no puede tomar el mismo', async () => {
    const reserva = await reservarPuerto();
    expect(await sePuedeAbrir(reserva.puerto)).toBe(false);
    // El azar de la segunda insiste en el puerto de la primera antes de dar otro.
    const fraccion = (reserva.puerto - PUERTOS_DE_GUION.desde + 0.5) / (PUERTOS_DE_GUION.hasta - PUERTOS_DE_GUION.desde);
    const tiradas = [fraccion, fraccion];
    const otra = await reservarPuerto(() => tiradas.shift() ?? Math.random());
    expect(otra.puerto).not.toBe(reserva.puerto);
    await Promise.all([reserva.soltar(), otra.soltar()]);
    expect(await sePuedeAbrir(reserva.puerto)).toBe(true);
  });

  it('se suelta justo al lanzar: ni antes ni después', async () => {
    const reserva = await reservarPuerto();
    let retenidoAlLanzar: boolean | null = null;
    let libre: Promise<boolean> | null = null;
    await lanzarEn(reserva, () => {
      retenidoAlLanzar = reserva.retenido;
      libre = sePuedeAbrir(reserva.puerto);
    });
    expect(retenidoAlLanzar).toBe(false);
    expect(await libre).toBe(true);
  });

  it('con la reserva ya soltada no lanza nada', async () => {
    const reserva = await reservarPuerto();
    await reserva.soltar();
    let lanzado = false;
    await expect(lanzarEn(reserva, () => (lanzado = true))).rejects.toThrow('se soltó antes');
    expect(lanzado).toBe(false);
  });
});
