import type { Ref } from 'react';

import estilos from '../menu/Barra.module.css';
import { MarcoDeBarra } from '../menu/MarcoDeBarra';
import { TextoDeBarra } from '../menu/TextoDeBarra';
import { pesosDeCentavos } from './formato';
import type { CuentaComensal } from './servicioCuenta';

/** Con la cuenta cerrada, la barra fija de abajo ya no lleva a «Mi mesa» sino a «Mi cuenta», con su total (AC-29.5). */
export function BarraCuenta({ cuenta, aviso, onAbrir, refBoton }: { cuenta: CuentaComensal | null; aviso: string | null; onAbrir: () => void; refBoton?: Ref<HTMLButtonElement> }) {
  // Mientras va el «Cerrar» propio el controlador todavía da la de antes: su total no se dice (T-4.131).
  const total = cuenta && cuenta.estado !== 'pidiendo' ? pesosDeCentavos(cuenta.total_a_cobrar_centavos) : '';
  return (
    <MarcoDeBarra aviso={aviso}>
      <button ref={refBoton} type="button" className={estilos.botonLleno} onClick={onAbrir}>
        <span className={estilos.renglon}>
          <span>
            <TextoDeBarra que="Mi cuenta" cuanto={total} />
          </span>
        </span>
      </button>
    </MarcoDeBarra>
  );
}
