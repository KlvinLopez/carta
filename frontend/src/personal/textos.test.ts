import { describe, expect, it } from 'vitest';

import { ErrorApi, ESTADO_SIN_RED } from '../compartido/http';
import { clasificarFallo, textoDeFallo, textoDeLectura } from './textos';

describe('qué hacer con el fallo de una acción', () => {
  it.each(['PAGO_YA_VALIDADO', 'TOTAL_CAMBIADO', 'CUENTA_CERRADA', 'SIN_CARGOS', 'CARGOS_POR_CANCELAR', 'CARGOS_VALIDADOS', 'COCINA_YA_EMPEZO', 'ITEM_SIN_COMANDA', 'DESTINO_NO_DISPONIBLE', 'CUENTA_YA_TOMADA', 'MESA_CON_PENDIENTES', 'CARGOS_SIN_PAGAR', 'PENDIENTES_SIN_CONFIRMAR', 'CERRAR_PRIMERO'])(
    '409 %s muestra el mensaje del servidor tal cual',
    (codigo) => {
      const f = clasificarFallo(new ErrorApi(409, codigo, `Mensaje del servidor para ${codigo}.`));
      expect(f).toEqual({ tipo: 'error', texto: `Mensaje del servidor para ${codigo}.` });
    },
  );

  it.each(['SIN_ORDENES_CONFIRMADAS', 'COMENSAL_FUERA_DE_LA_MESA'])('409 %s es «ya estaba hecho»', (codigo) => {
    expect(clasificarFallo(new ErrorApi(409, codigo, 'x')).tipo).toBe('ya_hecho');
  });

  // T-4.26 (Spec 004, A14): sin solicitudes de entrada, ninguna acción del personal produce ya estos códigos. Si uno
  // llegara (un servidor viejo durante un despliegue), es un 409 cualquiera: el texto propio, nunca el del servidor.
  it.each(['SOLICITUD_VENCIDA', 'SOLICITUD_RESUELTA', 'SOLICITUD_NO_ENCONTRADA', 'MESA_CERRANDO_CUENTA', 'SESION_LLENA'])(
    '409 %s ya no tiene trato propio',
    (codigo) => {
      const f = clasificarFallo(new ErrorApi(409, codigo, 'Mensaje del servidor.'));
      expect(f.tipo).toBe('error');
      expect(f.texto).toBe('Esto cambió mientras lo veías. Ya lo actualizamos: revísalo e inténtalo otra vez.');
    },
  );

  it('SESION_NO_VIGENTE y 404 recargan; lo demás dice un texto propio, sin el técnico', () => {
    expect(clasificarFallo(new ErrorApi(409, 'SESION_NO_VIGENTE', 'x')).tipo).toBe('recargar');
    expect(clasificarFallo(new ErrorApi(404, 'MESA_NO_ENCONTRADA', 'x')).tipo).toBe('recargar');
    expect(clasificarFallo(new ErrorApi(409, 'OTRA_COSA', 'técnico')).texto).not.toContain('técnico');
  });

  it('sin respuesta no promete que la acción no se aplicó; una lectura no manda a revisar nada', () => {
    const sinRed = new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'x');
    expect(clasificarFallo(sinRed)).toEqual({ tipo: 'error', texto: 'Sin conexión: no sabemos si se aplicó. Revisa la mesa antes de repetirlo.' });
    expect(textoDeFallo(sinRed)).toBe('Sin conexión. Inténtalo de nuevo al volver la red.');
    expect(textoDeLectura(sinRed)).toBe('Sin conexión. Inténtalo de nuevo al volver la red.');
    expect(textoDeLectura(new ErrorApi(403, 'APARATO_NO_AUTORIZADO', 'x'))).toBe('Este aparato ya no está autorizado.');
  });
});
