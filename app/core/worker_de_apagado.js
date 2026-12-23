// El panel no lleva service worker: éste sólo quita el que dejó una versión anterior.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (evento) => {
  evento.waitUntil((async () => {
    await self.registration.unregister();
    const copias = await caches.keys().catch(() => []);
    await Promise.allSettled(copias.map((nombre) => caches.delete(nombre)));
    const paginas = await self.clients.matchAll({ type: 'window' });
    for (const pagina of paginas) {
      // `url` es la dirección con la que nació la página, no la de la barra: si era un enlace de
      // acceso, recargarla mandaría otra vez un código que sólo sirve una.
      if (new URL(pagina.url).searchParams.has('oobCode')) continue;
      pagina.navigate(pagina.url).catch(() => undefined);
    }
  })());
});
