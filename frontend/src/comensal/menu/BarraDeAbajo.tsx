import type { MutableRefObject, Ref } from 'react';

import { BarraCuenta } from '../cuenta/BarraCuenta';
import type { CuentaComensal } from '../cuenta/servicioCuenta';
import type { SesionEstado } from '../entrada/servicio';
import { BarraUnirme } from '../llave/BarraUnirme';
import { BarraOrden } from '../orden/BarraOrden';
import { textoDeAviso } from '../orden/textos';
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

/** La barra del menú: una sola a la vez, según lo que toca (AC-50.7). */
export function BarraDeAbajo({ controlador, estado, sinMesa, cuentaCerrada, cuenta, memoria, refBoton, onMiMesa, onMiCuenta }: PropsBarraDeAbajo) {
  // Sin mesa, la página de la orden se llama «Mi orden»: se manda a la que hay.
  const suyo = controlador.avisoDeLaOrden;
  const aviso = !suyo ? null : sinMesa && suyo.tipo === 'con_nota' ? 'Ese platillo lleva una nota. Quítalo desde «Mi orden».' : textoDeAviso(suyo);
  /** El de la nota se va al abrir la página, donde se quita. */
  const abrirMiMesa = () => {
    if (suyo?.tipo === 'con_nota') controlador.descartarAviso();
    onMiMesa();
  };
  if (sinMesa) {
    return (
      <BarraUnirme
        aviso={aviso}
        numeroMesa={sinMesa.numeroMesa}
        cantidad={controlador.cantidad + controlador.adelanto.piezas}
        subtotal={(controlador.orden?.subtotal ?? 0) + controlador.adelanto.centavos / 100}
        refOrden={refBoton}
        onVerOrden={abrirMiMesa}
        onUnirme={sinMesa.onUnirme}
      />
    );
  }
  if (cuentaCerrada) return <BarraCuenta aviso={aviso} cuenta={cuenta} refBoton={refBoton} onAbrir={onMiCuenta} />;
  return <BarraOrden aviso={aviso} controlador={controlador} estado={estado} memoria={memoria} refBoton={refBoton} onAbrir={abrirMiMesa} />;
}
