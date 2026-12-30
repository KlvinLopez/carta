import { HojaInferior } from '../../compartido/componentes';
import type { Partida } from '../cuenta/servicioCuenta';
import type { SesionEstado } from '../entrada/servicio';
import type { ControladorOrden } from '../orden/useOrden';
import { LlamarMesero } from './LlamarMesero';

export interface PropsHojaCampana {
  abierta: boolean;
  onCerrar: () => void;
  controlador: ControladorOrden;
  /**
   * Lo demás lo usará «¿Qué necesitas?» entera (T-4.151): la mesa y mis partidas (si ya salió algo mío), si mi cuenta sigue
   * abierta, si se abrió desde el menú, y a dónde llevan «Pedir algo más» y «Cerrar mi cuenta». Quien la abre ya la cierra antes
   * de llamar a estas dos.
   */
  estado: SesionEstado | null;
  partidas?: Partida[];
  cuentaAbierta: boolean;
  enElMenu: boolean;
  onPedir: () => void;
  onCerrarCuenta: () => void;
}

/** La hoja de la campana. Por ahora, «Llamar al mesero» como estaba en «Mi orden» y en la cuenta. */
export function HojaCampana({ abierta, onCerrar, controlador }: PropsHojaCampana) {
  return (
    <HojaInferior abierta={abierta} onCerrar={onCerrar} titulo="¿Qué necesitas?">
      <LlamarMesero controlador={controlador} />
    </HojaInferior>
  );
}
