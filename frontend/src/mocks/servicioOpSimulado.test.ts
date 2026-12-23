import { describe, expect, it } from 'vitest';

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
});
