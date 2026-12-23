// `npm run dev` con las dos direcciones (ADR-023): `localhost:5173` es la carta y `panel.localhost:5173`, el panel.
// Vite sirve `index.html` a toda ruta; en el panel esto hace lo que en producción hace el servidor: `/` lleva a
// `/admin` y `/admin…` entrega `panel.html`. Sólo en desarrollo.

export const DOMINIO_PANEL_LOCAL = 'panel.localhost';

/** Qué hacer con una petición del servidor de desarrollo: `null` = nada. */
export function destinoEnElPanel(metodo, host, url) {
  if (metodo !== 'GET' && metodo !== 'HEAD') return null;
  if ((host ?? '').split(':')[0].toLowerCase() !== DOMINIO_PANEL_LOCAL) return null;
  const ruta = (url ?? '/').split('?')[0];
  if (ruta === '/') return { redirigir: '/admin' };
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
