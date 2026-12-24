import { Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';

import { Cargando } from '../compartido/pantalla/Cargando';
import { LimiteError } from '../compartido/pantalla/LimiteError';
import { NoEncontrada } from '../compartido/pantalla/NoEncontrada';
import { SinControlesEnLaRuta } from '../compartido/pantalla/SinControlesEnLaRuta';
import AreaOperador from './Area';

/**
 * La aplicación del panel (`panel.<dominio>`, ADR-023 §4), que monta `panel.tsx`. Conserva el prefijo `/admin/…`: la
 * dirección nueva es la vieja con otro nombre delante. El área va con la entrada, sin `React.lazy`: aquí todo es panel
 * y así se ahorra un viaje. Sus pantallas siguen en trozos propios, y el SDK de Firebase detrás de su `import()`.
 */
export function PanelApp() {
  return (
    <BrowserRouter>
      <LimiteError>
        <SinControlesEnLaRuta>
          <Suspense fallback={<Cargando texto="Preparando tu panel…" />}>
            <Routes>
              <Route path="/" element={<Navigate to="/admin" replace />} />
              <Route path="/admin/*" element={<AreaOperador />} />
              <Route
                path="*"
                element={<NoEncontrada texto="Revisa la dirección o vuelve a tu panel." destino="/admin" enlace="Ir a mi panel" />}
              />
            </Routes>
          </Suspense>
        </SinControlesEnLaRuta>
      </LimiteError>
    </BrowserRouter>
  );
}
