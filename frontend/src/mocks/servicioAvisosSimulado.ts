// Los avisos del dueño en memoria, con las formas del contrato (lo comprueba `admin-avisos.test.tsx` con Ajv).
import { vi } from 'vitest';

import type { MisTelefonos, ServicioAvisos, Telefono } from '../avisos/servicio';
import { ErrorApi } from '../compartido/http';

export const telefono = (cambios: Partial<Telefono> = {}): Telefono => ({
  id: '7f1f5b0a-1111-4222-8333-944455556666',
  clase: 'android',
  estado: 'conectado',
  conectado_en: '2026-12-26T20:30:00Z',
  confirmado_en: '2026-12-26T20:30:00Z',
  ...cambios,
});

export const iphoneEsperando = telefono({
  id: '8f1f5b0a-1111-4222-8333-944455556666',
  clase: 'iphone',
  estado: 'espera_numero',
  conectado_en: null,
  confirmado_en: null,
});

export const sinRed = () => new ErrorApi(0, 'SIN_CONEXION', 'Sin conexión');

export function servicioAvisosSimulado(inicial: Partial<MisTelefonos> = {}) {
  const datos: MisTelefonos = { llave_publica: 'BAAA', maximo: 5, telefonos: [], ...inicial };
  const copia = () => structuredClone(datos);
  const buscar = (id: string) => {
    const t = datos.telefonos.find((x) => x.id === id);
    if (!t) throw new ErrorApi(404, 'RECURSO_NO_ENCONTRADO', 'No existe');
    return t;
  };
  const servicio = {
    misTelefonos: vi.fn<ServicioAvisos['misTelefonos']>(async () => copia()),
    // El teléfono confirma al instante: entra a la lista ya conectado.
    activar: vi.fn<ServicioAvisos['activar']>(async () => {
      const nuevo = telefono();
      datos.telefonos.push(nuevo);
      return { salio: 'si', telefono: { ...nuevo } };
    }),
    conCodigo: vi.fn<ServicioAvisos['conCodigo']>(async () => {
      datos.telefonos.push({ ...iphoneEsperando });
      return { salio: 'si', telefono: { ...iphoneEsperando } };
    }),
    numero: vi.fn<ServicioAvisos['numero']>(async (_r, id, numero) => {
      const t = buscar(id);
      if (numero !== '47') throw new ErrorApi(409, 'NUMERO_INCORRECTO', 'Ese no es', { quedan: 2 });
      Object.assign(t, { estado: 'conectado', conectado_en: '2026-12-26T20:31:00Z' });
      return { ...t };
    }),
    probar: vi.fn<ServicioAvisos['probar']>(async (_r, id) => ({ salio: 'si', telefono: { ...buscar(id) } })),
    quitar: vi.fn<ServicioAvisos['quitar']>(async (id) => {
      buscar(id);
      datos.telefonos = datos.telefonos.filter((t) => t.id !== id);
    }),
    este: vi.fn<ServicioAvisos['este']>(async () => {
      const mio = datos.telefonos.find((t) => t.clase === 'android' && t.estado === 'conectado');
      return { conectado: !!mio, telefono_id: mio?.id ?? null };
    }),
    salir: vi.fn<ServicioAvisos['salir']>(async () => undefined),
  };
  return { servicio, datos };
}
