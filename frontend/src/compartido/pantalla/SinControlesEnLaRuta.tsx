import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';

// Un salto de línea u otro carácter de control codificado (`/m/<codigo>/menu%0A`) no lo casa ni el comodín
// del enrutador: la pantalla quedaba en blanco. Se quitan y la ruta cae donde caería sin ellos. El código de
// una mesa (`/m/<codigo>`) no se toca: con un carácter de control no tiene la forma de un código y el área
// ya lo explica como «mesa inválida» (no se le arregla para que parezca válido).
const CONTROL_CODIFICADO = /%(?:[01][0-9a-f]|7f)/gi;

function sinControles(pathname: string): string {
  const partes = pathname.split('/');
  const desde = partes[1] === 'm' ? 3 : 0;
  return partes.map((parte, i) => (i < desde ? parte : parte.replace(CONTROL_CODIFICADO, ''))).join('/');
}

/** Envuelve las rutas de las dos aplicaciones (la carta y el panel). */
export function SinControlesEnLaRuta({ children }: { children: ReactNode }) {
  const { pathname, search, hash } = useLocation();
  const limpia = sinControles(pathname);
  if (limpia !== pathname) return <Navigate to={{ pathname: limpia || '/', search, hash }} replace />;
  return children;
}
