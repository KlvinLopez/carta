import type { ReactNode } from 'react';

import c from '../alta/Alta.module.css';
import { Boton } from '../../compartido/componentes';

/** Se pidió crear algo y no se sabe si quedó (`useCrearUnaVez`). Sin `alComprobar`, lo averigua el botón de la pantalla. */
export function AvisoEnDuda({ children, enCamino, alComprobar }: { children: ReactNode; enCamino: boolean; alComprobar?: () => void }) {
  return (
    <div className={c.aviso}>
      <p role="alert">{children}</p>
      {alComprobar && (
        <Boton compacto variante="secundario" cargando={enCamino} conservarFoco onClick={alComprobar}>
          Comprobar
        </Boton>
      )}
    </div>
  );
}
