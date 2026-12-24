import { validador } from '../admin/gestion/utilesContrato';
import type { Liberadas, Resumen, ServicioResumen } from '../admin/resumen/servicio';

export const resumenSemilla: Resumen = {
  zona_horaria: 'America/Mexico_City',
  hoy: { desde: '2026-11-18', hasta: '2026-11-18', mesas: 12, comensales: 31, comandas: 19 },
  semana: { desde: '2026-11-16', hasta: '2026-11-18', mesas: 48, comensales: 1204, comandas: 77 },
  metricas: null,
};

/** Lo normal: nadie liberó una mesa sin cobrar, y la tarjeta no lo menciona. */
export const sinLiberadas: Liberadas = { hoy: '2026-11-18', desde: '2026-10-20', mesas: [], hay_mas: false };

function segunContrato<T>(esquema: string, respuesta: T | Error): T {
  if (respuesta instanceof Error) throw respuesta;
  const { valido, errores } = validador(esquema)(respuesta);
  if (!valido) throw new Error(`el simulador no cumple el contrato: ${errores}`);
  return structuredClone(respuesta);
}

/**
 * El resumen en memoria: `poner` y `ponerLiberadas` cambian lo que responde la siguiente lectura de cada uno; un
 * `Error` la hace fallar. `pedidos` son las lecturas del resumen y `pedidosDeLiberadas`, las otras.
 */
export function crearServicioResumenSimulado(inicial: Resumen | Error = resumenSemilla, liberadas: Liberadas | Error = sinLiberadas) {
  let siguiente = inicial;
  let siguientes = liberadas;
  const pedidos: string[] = [];
  const pedidosDeLiberadas: string[] = [];
  const servicio: ServicioResumen = {
    async leer(rid) {
      pedidos.push(rid);
      return segunContrato('ResumenRestaurante', siguiente);
    },
    async leerLiberadas(rid) {
      pedidosDeLiberadas.push(rid);
      return segunContrato('LiberadasSinPago', siguientes);
    },
  };
  return {
    servicio,
    pedidos,
    pedidosDeLiberadas,
    poner: (r: Resumen | Error) => void (siguiente = r),
    ponerLiberadas: (l: Liberadas | Error) => void (siguientes = l),
  };
}
