import type { Ref } from 'react';

import estilos from '../orden/Orden.module.css';
import { pesosDeCentavos } from './formato';
import type { CuentaComensal } from './servicioCuenta';

/** Con la cuenta cerrada, la barra fija de abajo ya no es «Mi orden» sino «Mi cuenta» con su total (AC-29.5). */
export function BarraCuenta({ cuenta, onAbrir, refBoton }: { cuenta: CuentaComensal | null; onAbrir: () => void; refBoton?: Ref<HTMLButtonElement> }) {
  // La barra sale con la cuenta ya cerrada: lo leído «pidiendo» es de antes, y su total puede haber crecido (T-4.131).
  const texto = cuenta && cuenta.estado !== 'pidiendo' ? `Mi cuenta · ${pesosDeCentavos(cuenta.total_a_cobrar_centavos)}` : 'Mi cuenta';
  return (
    <>
      <div className={estilos.espaciador} aria-hidden="true" />
      <div className={estilos.barra}>
        <button ref={refBoton} type="button" className={estilos.barraBoton} onClick={onAbrir}>
          {texto}
        </button>
      </div>
    </>
  );
}
