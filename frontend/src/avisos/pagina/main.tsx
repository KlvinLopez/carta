// La entrada de «Carta Avisos» (`avisos.html`, ADR-025 §2). Sin Firebase, sin Sentry y sin sesión.
import '../../compartido/tokens.css';
import '../../compartido/base.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { crearCliente } from '../../compartido/http';
import { almacenDeAvisos } from '../almacen';
import { registrarWorkerDeAvisos, instalada, puedeAvisar } from '../navegador';
import { crearServicioSinSesion } from '../servicio';
import { PaginaAvisos } from './PaginaAvisos';

const servicio = crearServicioSinSesion(crearCliente({ token: () => null }));

// Desde el ícono, el worker se pone al día en cada apertura: así una corrección suya llega sola.
if (instalada() && puedeAvisar()) void registrarWorkerDeAvisos().catch(() => undefined);

const raiz = document.getElementById('app');
if (!raiz) {
  document.body.textContent = 'Carta no pudo iniciar. Recarga la página.';
  throw new Error('No existe el contenedor #app en avisos.html');
}

createRoot(raiz).render(
  <StrictMode>
    <PaginaAvisos servicio={servicio} almacen={almacenDeAvisos()} />
  </StrictMode>,
);
