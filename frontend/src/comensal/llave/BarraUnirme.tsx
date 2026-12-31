import type { Ref } from 'react';

import estilos from '../menu/Barra.module.css';
import { MarcoDeBarra } from '../menu/MarcoDeBarra';
import { TextoDeBarra } from '../menu/TextoDeBarra';
import { pesos } from '../orden/textos';

export interface PropsBarraUnirme {
  numeroMesa: number;
  /** Platillos y subtotal de lo armado (sólo en este teléfono): sin nada armado, sólo «Unirme». */
  cantidad: number;
  subtotal: number;
  aviso: string | null;
  /** El botón de lo armado: recibe el foco al cerrar su página. */
  refOrden?: Ref<HTMLButtonElement>;
  onVerOrden: () => void;
  onUnirme: () => void;
}

/** La barra de abajo mientras sólo se mira el menú (AC-42.1): lo armado y «Unirme a la mesa N». */
export function BarraUnirme({ numeroMesa, cantidad, subtotal, aviso, refOrden, onVerOrden, onUnirme }: PropsBarraUnirme) {
  return (
    <MarcoDeBarra aviso={aviso} conDos>
      {cantidad > 0 && (
        <button ref={refOrden} type="button" className={estilos.botonClaro} onClick={onVerOrden}>
          <span className={estilos.renglon}>
            <span>
              <TextoDeBarra que={`${cantidad} ${cantidad === 1 ? 'platillo' : 'platillos'}`} cuanto={`${pesos(subtotal)} · revisar`} />
            </span>
          </span>
        </button>
      )}
      <button type="button" className={estilos.boton} onClick={onUnirme}>
        {`Unirme a la mesa ${numeroMesa}`}
      </button>
    </MarcoDeBarra>
  );
}
