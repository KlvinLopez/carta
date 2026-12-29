/**
 * Los textos legales encendidos en un teléfono, sin encenderlos en el servidor del guion (T-4.114, ADR-027): lo que
 * contesta `GET /p/textos` con los tres datos inventados se le pide una vez a otra API de este código y cada teléfono lo
 * recibe por `route`. Los demás teléfonos del mismo servidor siguen viendo la Carta de siempre.
 */
import { pedir } from './comun.mjs';
import { DATOS_LEGALES_DE_PRUEBA } from './verificar-todo.mjs';

export async function leerTextosPublicados(servidor) {
  const otra = await servidor.arrancarOtra({ dist: servidor.dist, nombre: 'textos', workers: 1, entorno: { LEGAL_PUBLICAR: 'si', ...DATOS_LEGALES_DE_PRUEBA } });
  try {
    const r = await pedir(`${servidor.origen}/api/v1/p/textos`, { puerto: otra.puerto });
    if (r.estado !== 200 || r.datos?.publicados !== true) throw new Error(`Los textos no salieron publicados (HTTP ${r.estado}).`);
    return r.datos;
  } finally {
    await otra.detener();
  }
}

/** Este teléfono (página o contexto, sin *service worker*) recibe `textos`; con `cuando`, no antes de que se cumpla. */
export const conTextos = (donde, textos, cuando = Promise.resolve()) =>
  donde.route('**/api/v1/p/textos', async (r) => {
    await cuando;
    await r.fulfill({ json: textos }).catch(() => {}); // se cerró el teléfono
  });
