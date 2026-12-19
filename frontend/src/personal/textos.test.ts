import { describe, expect, it } from 'vitest';

import { ErrorApi, ESTADO_SIN_RED } from '../compartido/http';
import { clasificarFallo } from './textos';

describe('qué hacer con el fallo de una acción', () => {
  it.each(['PAGO_YA_VALIDADO', 'CUENTA_CERRADA', 'SIN_CARGOS', 'CARGOS_POR_CANCELAR', 'CARGOS_VALIDADOS', 'COCINA_YA_EMPEZO', 'ITEM_SIN_COMANDA', 'DESTINO_NO_DISPONIBLE', 'MESA_CON_PENDIENTES', 'CARGOS_SIN_PAGAR', 'PENDIENTES_SIN_CONFIRMAR', 'CERRAR_PRIMERO'])(
    '409 %s muestra el mensaje del servidor tal cual',
    (codigo) => {
      const f = clasificarFallo(new ErrorApi(409, codigo, `Mensaje del servidor para ${codigo}.`));
      expect(f).toEqual({ tipo: 'error', texto: `Mensaje del servidor para ${codigo}.` });
    },
  );

  it.each(['SIN_ORDENES_CONFIRMADAS', 'SOLICITUD_RESUELTA', 'COMENSAL_FUERA_DE_LA_MESA'])('409 %s es «ya estaba hecho»', (codigo) => {
    expect(clasificarFallo(new ErrorApi(409, codigo, 'x')).tipo).toBe('ya_hecho');
  });

  it('SESION_NO_VIGENTE y 404 recargan; lo demás dice un texto propio, sin el técnico', () => {
    expect(clasificarFallo(new ErrorApi(409, 'SESION_NO_VIGENTE', 'x')).tipo).toBe('recargar');
    expect(clasificarFallo(new ErrorApi(404, 'MESA_NO_ENCONTRADA', 'x')).tipo).toBe('recargar');
    expect(clasificarFallo(new ErrorApi(409, 'OTRA_COSA', 'técnico')).texto).not.toContain('técnico');
    expect(clasificarFallo(new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'x')).texto).toMatch(/Sin conexión/);
  });
});
