// El panel no lleva service worker: éste sólo quita el que dejó una versión anterior.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (evento) => {
  evento.waitUntil((async () => {
    await self.registration.unregister();
    const copias = await caches.keys().catch(() => []);
    await Promise.allSettled(copias.map((nombre) => caches.delete(nombre)));
    const paginas = await self.clients.matchAll({ type: 'window' });
    for (const pagina of paginas) pagina.navigate(pagina.url).catch(() => undefined);
  })());
});
