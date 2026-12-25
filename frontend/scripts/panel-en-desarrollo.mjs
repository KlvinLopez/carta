// `npm run dev` con las dos direcciones (ADR-023): `localhost:5173` es la carta y `panel.localhost:5173`, el panel.
// Vite sirve `index.html` a toda ruta; en el panel esto hace lo que en producción hace el servidor: `/` lleva a
// `/admin` y `/admin…` entrega `panel.html`. Sólo en desarrollo.

export const DOMINIO_PANEL_LOCAL = 'panel.localhost';

const esElPanel = (host) => (host ?? '').split(':')[0].toLowerCase() === DOMINIO_PANEL_LOCAL;

/**
 * El `Host` con el que el proxy de `/api` llama a la API, que por él decide si le habla la carta o el panel. El del panel
 * se conserva; cualquier otro llega como `localhost`, porque con `vite --host` un teléfono manda la IP de la máquina y
 * el filtro por dirección contestaría 404 a todo.
 */
export function hostParaLaApi(host) {
  return esElPanel(host) ? host : 'localhost';
}

/** Qué hacer con una petición del servidor de desarrollo: `null` = nada. */
export function destinoEnElPanel(metodo, host, url) {
  if (metodo !== 'GET' && metodo !== 'HEAD') return null;
  if (!esElPanel(host)) return null;
  const ruta = (url ?? '/').split('?')[0];
  if (ruta === '/') return { redirigir: '/admin' };
  // «Carta Avisos» es otra página (ADR-025 §2). Su worker sólo existe construido: en desarrollo no hay avisos.
  if (ruta === '/admin/avisos') return { redirigir: '/admin/avisos/' };
  if (ruta === '/admin/avisos/') return { reescribir: '/avisos.html' };
  if (ruta.startsWith('/admin/avisos/')) return null;
  if (ruta === '/admin' || ruta.startsWith('/admin/')) return { reescribir: '/panel.html' };
  return null;
}

export function panelEnDesarrollo() {
  return {
    name: 'carta-panel-en-desarrollo',
    configureServer(servidor) {
      servidor.middlewares.use((peticion, respuesta, siguiente) => {
        const destino = destinoEnElPanel(peticion.method, peticion.headers.host, peticion.url);
        if (destino?.redirigir) {
          respuesta.statusCode = 302;
          respuesta.setHeader('Location', destino.redirigir);
          respuesta.end();
          return;
        }
        // La barra del navegador no cambia: la aplicación sigue leyendo su ruta y su consulta.
        if (destino?.reescribir) peticion.url = destino.reescribir;
        siguiente();
      });
    },
  };
}
