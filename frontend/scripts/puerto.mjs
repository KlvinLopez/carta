/**
 * El puerto de cada uvicorn de guion. Sin efectos al importarlo: lo usan `comun.mjs` y su prueba.
 *
 * Antes se pedía uno libre con `listen(0)`, se soltaba y corrían `alembic` y la semilla antes de que uvicorn lo tomara.
 * `listen(0)` reparte del rango **efímero**, el mismo del que salen las conexiones salientes, así que con seis guiones a
 * la vez alguien se lo quedaba («Address already in use», visto en la CI).
 */
import { createServer } from 'node:net';

/** Fuera del rango efímero: Linux reparte de 32768 a 60999; macOS y Windows, desde 49152. `hasta` no entra. */
export const PUERTOS_DE_GUION = { desde: 20_000, hasta: 32_000 };

const tomar = (puerto) =>
  new Promise((listo, falla) => {
    const guardian = createServer((conexion) => conexion.destroy());
    guardian.once('error', (error) => (error.code === 'EADDRINUSE' || error.code === 'EACCES' ? listo(null) : falla(error)));
    guardian.listen(puerto, '127.0.0.1', () => {
      guardian.unref(); // un guion que muere con el puerto retenido no se queda colgado por él
      listo(guardian);
    });
  });

/** Un puerto del rango, **retenido** (abierto) hasta que `lanzarEn` lo suelta para dárselo a quien lo va a usar. */
export async function reservarPuerto(azar = Math.random) {
  const { desde, hasta } = PUERTOS_DE_GUION;
  for (let intento = 0; intento < 100; intento += 1) {
    const puerto = desde + Math.floor(azar() * (hasta - desde));
    const guardian = await tomar(puerto);
    if (!guardian) continue;
    let retenido = true;
    return {
      puerto,
      get retenido() {
        return retenido;
      },
      soltar: () =>
        new Promise((listo) => {
          retenido = false;
          guardian.close(() => listo());
        }),
    };
  }
  throw new Error(`No hay un puerto libre entre ${desde} y ${hasta}.`);
}

/** Suelta la reserva **y** lanza, sin nada en medio. Una reserva ya soltada es un error: el puerto pudo cambiar de dueño. */
export async function lanzarEn(reserva, lanzar) {
  if (!reserva.retenido) throw new Error(`El puerto ${reserva.puerto} se soltó antes de lanzar el servidor: cualquier otro programa pudo tomarlo.`);
  await reserva.soltar();
  return lanzar();
}
