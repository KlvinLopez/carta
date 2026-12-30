import type { MutableRefObject, Ref } from 'react';

import { BarraCuenta } from '../cuenta/BarraCuenta';
import type { CuentaComensal } from '../cuenta/servicioCuenta';
import type { SesionEstado } from '../entrada/servicio';
import { BarraUnirme } from '../llave/BarraUnirme';
import { BarraOrden } from '../orden/BarraOrden';
import type { ControladorOrden } from '../orden/useOrden';

export interface PropsBarraDeAbajo {
  /** Mi orden o, sin mesa, lo armado en este teléfono. */
  controlador: ControladorOrden;
  /** La mesa (gente y rondas); `null` sin mesa o sin leer. */
  estado: SesionEstado | null;
  /** Sin mesa todavía: a cuál se uniría. */
  sinMesa?: { numeroMesa: number; onUnirme: () => void };
  /** Con mi cuenta cerrada o pagada ya no se pide: la barra es «Mi cuenta» (AC-29.5). `cuenta`, sin leer aún, es `null`. */
  cuentaCerrada: boolean;
  cuenta: CuentaComensal | null;
  /** Lo último que dijo la barra: no existe mientras hay algo encima del menú, y al volver el número rebota si cambió. */
  memoria: MutableRefObject<unknown>;
  /** El botón que lleva a la página: recibe el foco al cerrarla. */
  refBoton: Ref<HTMLButtonElement>;
  /** «Mi mesa» o, sin mesa, «Mi orden». */
  onMiMesa: () => void;
  onMiCuenta: () => void;
}

/** La barra del menú: una sola a la vez, según lo que toca. (`estado` la espera T-4.149, que la rehace.) */
export function BarraDeAbajo({ controlador, sinMesa, cuentaCerrada, cuenta, memoria, refBoton, onMiMesa, onMiCuenta }: PropsBarraDeAbajo) {
  if (sinMesa) {
    return <BarraUnirme numeroMesa={sinMesa.numeroMesa} cantidad={controlador.cantidad} subtotal={controlador.orden?.subtotal ?? null} refOrden={refBoton} onVerOrden={onMiMesa} onUnirme={sinMesa.onUnirme} />;
  }
  if (cuentaCerrada) return <BarraCuenta cuenta={cuenta} refBoton={refBoton} onAbrir={onMiCuenta} />;
  return <BarraOrden controlador={controlador} memoria={memoria} refBoton={refBoton} onAbrir={onMiMesa} />;
}
