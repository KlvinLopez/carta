/**
 * Lo que se guarda de una vuelta de `red.mjs` y cuándo no vale (T-4.111). Aparte, para que las reglas se puedan pasar
 * también por lo ya guardado en el `.json` del informe.
 */
const fin = (u) => (u ? { como: u.como, error: u.error ?? null, copia: Boolean(u.copia), ms: u.msDesdeLaRed ?? null, salio: u.salio ?? null, tardo: u.msDesdeQueSalio ?? null } : null);

export const resumida = (v) => ({
  caso: v.caso,
  forma: v.forma,
  controlada: v.controlada ?? null,
  msSinRed: v.msSinRed,
  red: v.red ? [v.red.antes, v.red.despues] : null,
  avisos: v.avisos?.map(([ms, tipo]) => [ms, tipo]) ?? null,
  menu: fin(v.menu),
  worker: fin(v.menuDelWorker),
  sonda: fin(v.sonda) ?? (v.sondaEnLaPagina ? { como: v.sondaEnLaPagina.como, error: v.sondaEnLaPagina.error ?? null, ms: v.sondaEnLaPagina.msDesdeLaRed ?? null } : null),
  // La misma petición vista por el depurador y por la página: cuánto se separan las dos horas de su final.
  testigos: v.sonda?.msDesdeElCambio === undefined || v.sondaEnLaPagina?.msDesdeElCambio === undefined ? null : v.sonda.msDesdeElCambio - v.sondaEnLaPagina.msDesdeElCambio,
  delMenu: v.delMenu?.map(fin) ?? null,
  msHastaElMenu: v.msHastaElMenu,
  msDesdeElCambio: v.msHastaElMenuDesdeElCambio,
  pedidasDespues: v.pedidasDespues,
  menuALaVista: v.menuALaVista ?? null,
  servidor: v.servidor.map((p) => ({ llego: p.llego, retenida: p.retenida, estado: p.estado, cerrada: p.cerrada, completa: p.completa })),
});

/** En estos casos el teléfono se queda sin red y la página tiene que enterarse. */
const CON_OFFLINE = new Set(['avion-1', 'avion-5', 'wifi-apagado']);
/** Salió antes del cambio y seguía sin acabar cuando se hizo (los tiempos cuentan desde el cambio). */
const enCamino = (u) => Boolean(u) && u.salio !== null && u.salio < 0 && (u.tardo === null || u.salio + u.tardo > 0);

const tiempos = (u) => (u ? `salió a ${u.salio} ms del cambio y duró ${u.tardo ?? '—'}` : 'el depurador no la vio');

/** `null` si la vuelta mide lo que dice; si no, por qué es imposible que lo haga. `v` es una vuelta `resumida`. */
export function porQueNoVale(v, parte) {
  if (!Array.isArray(v.avisos)) return 'No se leyeron los avisos de la página.';
  if (CON_OFFLINE.has(v.caso) && !v.avisos.some((a) => a[1] === 'offline')) return 'La página no recibió `offline`: la red no se quitó.';
  if (parte === 1) {
    if (!enCamino(v.menu)) return `La petición del menú no iba en camino al cambiar la red (${tiempos(v.menu)}).`;
    if (!enCamino(v.sonda)) return `La petición sin plazo no iba en camino al cambiar la red (${tiempos(v.sonda)}).`;
    if (v.forma === 'con-copia' && !enCamino(v.worker)) return `Con copia y sin una petición del worker en camino que mirar (${tiempos(v.worker)}).`;
    return null;
  }
  // El primer intento y el reintento llegaron antes del cambio; el último de ellos es el que tiene que seguir abierto.
  const antes = v.servidor.filter((p) => p.llego < 0);
  const reintento = antes.length >= 2 ? antes.at(-1) : null;
  if (!reintento || (reintento.cerrada !== null && reintento.cerrada <= 0)) return 'El reintento no seguía abierto en el servidor al cambiar la red.';
  if (v.caso.startsWith('callada') && v.msHastaElMenu !== null && v.msHastaElMenu < 0) return 'El menú se vio antes de que la red callada volviera.';
  return null;
}
