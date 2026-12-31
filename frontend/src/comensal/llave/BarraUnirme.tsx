import type { Ref } from 'react';

import estilos from '../menu/Barra.module.css';
import { pesos } from '../orden/textos';

export interface PropsBarraUnirme {
  numeroMesa: number;
  /** Platillos y subtotal de lo armado (sólo en este teléfono): sin nada armado, sólo «Unirme». */
  cantidad: number;
  subtotal: number | null;
  /** El botón de «Mi orden»: recibe el foco al cerrar su página. */
  refOrden?: Ref<HTMLButtonElement>;
  onVerOrden: () => void;
  onUnirme: () => void;
}

/** La barra de abajo mientras sólo se mira el menú (AC-42.1): lo armado y «Unirme a la mesa N». */
export function BarraUnirme({ numeroMesa, cantidad, subtotal, refOrden, onVerOrden, onUnirme }: PropsBarraUnirme) {
  return (
    <>
      <div className={estilos.espaciadorConDos} aria-hidden="true" />
      <div className={`${estilos.barra} ${estilos.conDos}`}>
        {cantidad > 0 && (
          <button ref={refOrden} type="button" className={estilos.botonClaro} onClick={onVerOrden}>
            {`Mi orden · ${cantidad}${subtotal !== null ? ` · ${pesos(subtotal)}` : ''}`}
          </button>
        )}
        <button type="button" className={estilos.boton} onClick={onUnirme}>
          {`Unirme a la mesa ${numeroMesa}`}
        </button>
      </div>
    </>
  );
}
