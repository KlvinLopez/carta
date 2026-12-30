// El ícono que se pone desde `/staff/<slug>` abre esa entrada y no la carta (AC-45.36): mientras la pestaña está en la
// app del personal, la página enlaza su manifiesto, que arma la API. Fuera de ahí, el de la carta. El `index.html` no
// trae ninguno: el iPhone se queda con el primero que lee, así que el enlace nace aquí ya con el que toca (T-4.159).
const DE_LA_CARTA = { manifiesto: '/manifest.webmanifest', nombre: 'Carta' };
/** La misma forma de `slug` que acepta el servidor; con otra, la entrada no existe y se queda el de la carta. */
const DEL_PERSONAL = /^\/staff\/([a-z0-9]+(?:-[a-z0-9]+)*)(?:\/|$)/;

/** Lo que `SinControlesEnLaRuta` quita de la ruta después de pintar: aquí se quita antes, o el enlace nacería de la carta. */
const CONTROL_CODIFICADO = /%(?:[01][0-9a-f]|7f)/gi;

export function enlazarManifiesto(ruta: string, documento: Document = document): void {
  const slug = DEL_PERSONAL.exec(ruta.replace(CONTROL_CODIFICADO, ''))?.[1];
  const enlace = slug ? { manifiesto: `/staff/${slug}/app.webmanifest`, nombre: 'Personal' } : DE_LA_CARTA;
  // El iPhone propone este nombre para el ícono antes que el del manifiesto.
  documento.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute('content', enlace.nombre);
  try {
    // Uno solo: un HTML guardado de una versión anterior ya trae el suyo, y se cambia ése.
    const link = documento.querySelector('link[rel="manifest"]') ?? documento.createElement('link');
    link.setAttribute('rel', 'manifest');
    link.setAttribute('href', enlace.manifiesto);
    if (!link.isConnected) documento.head.append(link);
  } catch {
    // Sin el enlace el ícono abre la dirección en la que se esté; la app tiene que arrancar igual.
  }
}
