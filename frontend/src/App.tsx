import { lazy, Suspense } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';

import AreaComensal from './comensal/Area';
import { Arranque } from './compartido/pantalla/Arranque';
import { Inicio } from './compartido/pantalla/Inicio';
import { LimiteError } from './compartido/pantalla/LimiteError';
import { NoEncontrada } from './compartido/pantalla/NoEncontrada';
import { SinControlesEnLaRuta } from './compartido/pantalla/SinControlesEnLaRuta';

// El comensal va en la entrada, no en un trozo: con React.lazy su código (y sus 8 dependencias) se pedía hasta que
// `index.js` terminaba de ejecutarse, un salto de red más en la carga en frío del tráfico principal (T-2.5, AC-01.1:
// medido contra la alternativa de `modulepreload`, ≈ 0.1–0.15 s menos). El personal sigue siendo un trozo propio, que
// se descarga sólo al entrar en su ruta. El panel no está aquí: vive en otra dirección y tiene su propia entrada
// (`panel.tsx`, ADR-023). Lo vigilan src/App.test.tsx (estado de carga antes del contenido) y scripts/presupuesto.mjs
// (trozo Area-personal fuera de index.html y nada del panel en la carta).
const AreaPersonal = lazy(() => import('./personal/Area'));

export function App() {
  return (
    <BrowserRouter>
      <LimiteError>
        <SinControlesEnLaRuta>
          <Suspense fallback={<Arranque />}>
            <Routes>
              <Route path="/" element={<Inicio />} />
              <Route path="/m/:codigo/*" element={<AreaComensal />} />
              <Route path="/staff/:slug/*" element={<AreaPersonal />} />
              <Route path="*" element={<NoEncontrada />} />
            </Routes>
          </Suspense>
        </SinControlesEnLaRuta>
      </LimiteError>
    </BrowserRouter>
  );
}
