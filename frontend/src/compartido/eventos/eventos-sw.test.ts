import { describe, expect, it } from 'vitest';

import { RUTA_EVENTOS_COMENSAL } from '../../comensal/entrada/servicio';
import { esPeticionDeMenu, RUTA_MENU, RUTAS_SPA } from '../../pwa/rutas';

/**
 * La línea de avisos no pasa por la caché del service worker (lección 35 de /orquestar: vitest no evalúa
 * `sw.ts`, así que se prueban sus reglas de `pwa/rutas.ts`). Las cuatro rutas del worker: la precarga (sólo
 * archivos de `dist/`), la navegación (`RUTAS_SPA`, y `EventSource` nunca es una navegación), `/assets` y `/fonts`
 * (inline en `sw.ts`) y el menú (`esPeticionDeMenu`). En un navegador real lo comprueba `verificar-eventos.mjs`.
 */
describe('el service worker no toca la línea de avisos', () => {
  const origen = 'https://carta.example';
  const url = new URL(RUTA_EVENTOS_COMENSAL, origen);

  it.each([[RUTA_EVENTOS_COMENSAL], ['/api/v1/op/eventos'], ['/api/v1/admin/eventos']])('%s no casa ninguna regla', (ruta) => {
    const u = new URL(ruta, origen);
    expect(RUTAS_SPA.test(u.pathname + u.search)).toBe(false);
    expect(RUTA_MENU.test(u.pathname)).toBe(false);
    expect(esPeticionDeMenu({ method: 'GET' }, u, origen)).toBe(false);
    expect(/^\/(?:assets|fonts)\//.test(u.pathname)).toBe(false);
  });

  it('la ruta del comensal no lleva mesa, sesión ni restaurante (salen de la cookie)', () => {
    expect(url.pathname).toBe('/api/v1/p/sesion/eventos');
    expect(url.search).toBe('');
  });
});
