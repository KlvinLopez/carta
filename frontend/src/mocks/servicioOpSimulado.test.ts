import { describe, expect, it } from 'vitest';

import { FuenteSimulada } from './lineaSimulada';
import { crearServicioOpSimulado, idMesa } from './servicioOpSimulado';

/** El simulador responde como el servidor: lo que aquí se quiere rechazar, también lo rechaza `correcciones.pasar_cuenta`. */
describe('servidor simulado del personal', () => {
  it('pasar una cuenta ya pagada se rechaza con PAGO_YA_VALIDADO y no se mueve nada (T-4.53)', async () => {
    const op = crearServicioOpSimulado();
    op.abrirMesa(2, [{ alias: 'Dani', consumo: 14500, cuenta: 'pagada' }, { alias: 'Beto', consumo: 1000 }]);
    const [dani, beto] = op.miembros[idMesa(2)]!;
    const sesion = op.mesas[1]!.sesion_id!;
    await expect(op.servicio.pasarCuenta(dani!.id, sesion, beto!.id)).rejects.toMatchObject({ estado: 409, codigo: 'PAGO_YA_VALIDADO' });
    const despues = op.miembros[idMesa(2)]!;
    expect(despues.map((m) => [m.alias, m.cuenta.estado, m.cuenta.consumo_centavos])).toEqual([
      ['Dani', 'pagada', 14500],
      ['Beto', 'pidiendo', 1000],
    ]);
  });

  it('la versión cambia con cada comanda y cada llamada, y no crece con ellas (T-4.95)', () => {
    const op = crearServicioOpSimulado();
    const vistas = new Set([op.etagMesas()]);
    for (let i = 0; i < 40; i++) {
      if (i % 2) op.crearLlamada(2);
      else op.crearComanda(2);
      vistas.add(op.etagMesas());
    }
    expect(vistas.size).toBe(41);
    expect(Math.max(...[...vistas].map((v) => v.length))).toBeLessThan(30);
  });

  it('la línea simulada no manda nada que el canal vaya a descartar en silencio (T-4.95)', () => {
    const f = new FuenteSimulada('/x');
    const llegaron: string[] = [];
    f.addEventListener('cambio', (e) => llegaron.push((e as MessageEvent).data as string));
    f.conectar();
    expect(() => f.emitir({ evento: 'cambio', etag: `"${'x'.repeat(300)}"` })).toThrow('no entiende');
    expect([llegaron, f.enviados]).toEqual([[], []]);
    f.emitir({ evento: 'cambio', etag: '"v2"' });
    expect(llegaron).toEqual([JSON.stringify({ evento: 'cambio', etag: '"v2"' })]);
  });
});
