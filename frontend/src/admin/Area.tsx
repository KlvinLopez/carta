import { lazy, Suspense, useState } from 'react';
import { Route, Routes } from 'react-router-dom';

import { Cargando } from '../compartido/pantalla/Cargando';
import type { FabricaProveedor } from './acceso/Sesion';
import { leerPaseDelEnlace } from './correo/enlace';

// Dos trozos, y este archivo no importa nada más de ninguno: quien abre el enlace de un correo (T-4.58) puede no tener
// cuenta, y no descarga el panel ni el SDK de Firebase.
const AreaConSesion = lazy(() => import('./AreaConSesion'));
const PantallaCorreo = lazy(() => import('./correo/PantallaCorreo'));

/** El pase sale de la barra aquí, antes de que baje o se pinte la página. */
function EnlaceDelCorreo() {
  const [pase] = useState(leerPaseDelEnlace);
  return (
    <Suspense fallback={<Cargando texto="Abriendo tu enlace…" />}>
      <PantallaCorreo inicial={pase} />
    </Suspense>
  );
}

/** Todo lo que cuelga de `/admin`. `fabrica` permite a las pruebas entregar un proveedor de acceso simulado. */
export default function AreaOperador({ fabrica }: { fabrica?: FabricaProveedor }) {
  return (
    <Routes>
      <Route path="correo" element={<EnlaceDelCorreo />} />
      <Route
        path="*"
        element={
          <Suspense fallback={<Cargando texto="Preparando tu panel…" />}>
            <AreaConSesion fabrica={fabrica} />
          </Suspense>
        }
      />
    </Routes>
  );
}
