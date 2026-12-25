// El ícono que se pone desde `/staff/<slug>` abre esa entrada y no la carta (AC-45.36): mientras la pestaña está en la
// app del personal, la página enlaza su manifiesto, que arma la API. Fuera de ahí vuelve el de la carta.
const DE_LA_CARTA = { manifiesto: '/manifest.webmanifest', nombre: 'Carta' };
/** La misma forma de `slug` que acepta el servidor; con otra, la entrada no existe y se queda el de la carta. */
const DEL_PERSONAL = /^\/staff\/([a-z0-9]+(?:-[a-z0-9]+)*)(?:\/|$)/;

export function enlazarManifiesto(ruta: string, documento: Document = document): void {
  const slug = DEL_PERSONAL.exec(ruta)?.[1];
  const enlace = slug ? { manifiesto: `/staff/${slug}/app.webmanifest`, nombre: 'Personal' } : DE_LA_CARTA;
  documento.querySelector('link[rel="manifest"]')?.setAttribute('href', enlace.manifiesto);
  // El iPhone propone este nombre para el ícono antes que el del manifiesto.
  documento.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute('content', enlace.nombre);
}
