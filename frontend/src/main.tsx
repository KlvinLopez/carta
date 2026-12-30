// Los estilos globales van antes que la app para que los módulos CSS de los componentes
// queden después en el bundle y ganen ante reglas globales del mismo peso.
import './compartido/tokens.css';
import './compartido/base.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App';
import { vigilarSesionDelPanel } from './compartido/sesionVieja';
import { iniciarObservabilidad } from './observabilidad';
import { enlazarManifiesto } from './personal/avisos/manifiesto';
import { leerEnlaceDeEsteTelefono } from './personal/enlace';
import { liberarServiceWorker, registrarServiceWorker } from './pwa/registro';
import { instalarGuardiaDeRecarga } from './recarga';

// Lo primero: el secreto de «Usar este teléfono» sale de la barra antes de pintar y de que cargue Sentry (AC-41.16). El área del
// personal llega después, en su trozo, y lo lee de la memoria.
leerEnlaceDeEsteTelefono();
// El panel vivía en este origen: lo que dejó se vacía antes de pintar, sin esperarlo (AC-43.12, ADR-023 §6.3).
vigilarSesionDelPanel();
// Un trozo que ya no existe en el servidor (despliegue nuevo mientras una pestaña vieja navega):
// Vite avisa con `vite:preloadError` y la salida limpia es recargar, una sola vez por URL
// (ver recarga.ts: un 404 cacheado en el borde no debe convertirse en una tormenta de recargas).
instalarGuardiaDeRecarga(window, () => liberarServiceWorker());
// Antes de que cargue el área: el manifiesto de la app del personal tiene que estar puesto cuando alguien ponga el ícono.
enlazarManifiesto(window.location.pathname);
registrarServiceWorker();
iniciarObservabilidad();

const raiz = document.getElementById('app');
if (!raiz) {
  document.body.textContent = 'Carta no pudo iniciar. Recarga la página.';
  throw new Error('No existe el contenedor #app en index.html');
}

createRoot(raiz).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
