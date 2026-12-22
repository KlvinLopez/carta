import { validador } from '../admin/gestion/utilesContrato';
import type { Resumen, ServicioResumen } from '../admin/resumen/servicio';

export const resumenSemilla: Resumen = {
  zona_horaria: 'America/Mexico_City',
  hoy: { desde: '2026-11-18', hasta: '2026-11-18', mesas: 12, comensales: 31, comandas: 19 },
  semana: { desde: '2026-11-16', hasta: '2026-11-18', mesas: 48, comensales: 1204, comandas: 77 },
  metricas: null,
};

/** El resumen en memoria: `poner` cambia lo que responde la siguiente lectura; un `Error` la hace fallar. */
export function crearServicioResumenSimulado(inicial: Resumen | Error = resumenSemilla) {
  let siguiente = inicial;
  const pedidos: string[] = [];
  const servicio: ServicioResumen = {
    async leer(rid) {
      pedidos.push(rid);
      if (siguiente instanceof Error) throw siguiente;
      const { valido, errores } = validador('ResumenRestaurante')(siguiente);
      if (!valido) throw new Error(`el simulador no cumple el contrato: ${errores}`);
      return structuredClone(siguiente);
    },
  };
  return { servicio, pedidos, poner: (r: Resumen | Error) => void (siguiente = r) };
}
