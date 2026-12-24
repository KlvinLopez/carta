// La entrada del panel del operador (`panel.html`, ADR-023 §4). Vive en su propia dirección: no trae las pantallas de
// la carta (sólo lo del personal que reutiliza «Pedidos»), no trae manifiesto y no registra service worker.
import './compartido/tokens.css';
import './compartido/base.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { PanelApp } from './admin/PanelApp';
import { iniciarObservabilidad } from './observabilidad';
import { liberarServiceWorker } from './pwa/registro';
import { instalarGuardiaDeRecarga } from './recarga';

instalarGuardiaDeRecarga(window, () => liberarServiceWorker());
// Una marcha atrás a una versión con el panel en la carta instala su worker también aquí: al avanzar otra vez se quita,
// con sus cachés (AC-43.14). No se recarga: esta página ya la sirvió la red o se irá a la red en la siguiente carga.
void liberarServiceWorker();
iniciarObservabilidad();

const raiz = document.getElementById('app');
if (!raiz) {
  document.body.textContent = 'Carta no pudo iniciar. Recarga la página.';
  throw new Error('No existe el contenedor #app en panel.html');
}

createRoot(raiz).render(
  <StrictMode>
    <PanelApp />
  </StrictMode>,
);
