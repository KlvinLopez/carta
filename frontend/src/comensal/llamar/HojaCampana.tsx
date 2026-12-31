import { frenarToques, HojaInferior, useEnfriamientoTrasCambio } from '../../compartido/componentes';
import type { Partida } from '../cuenta/servicioCuenta';
import type { SesionEstado } from '../entrada/servicio';
import { ESPERA_TRAS_CRECER_MS } from '../mesa/esperas';
import type { ControladorOrden } from '../orden/useOrden';
import { Fila } from './Fila';
import estilos from './Llamar.module.css';
import { LlamarMesero } from './LlamarMesero';
import { yaSalioAlgoMio } from './yaSalio';

export interface PropsHojaCampana {
  abierta: boolean;
  onCerrar: () => void;
  controlador: ControladorOrden;
  estado: SesionEstado | null;
  /** Lo de mi cuenta, si ya se leyó: dice si ya salió algo mío. */
  partidas?: Partida[];
  cuentaAbierta: boolean;
  enElMenu: boolean;
  enLaCuenta: boolean;
  /** Quien la abre ya la cierra antes de llamar a estas dos. */
  onPedir: () => void;
  onCerrarCuenta: () => void;
}

/** «¿Qué necesitas?» (AC-50.14): llamar al mesero, pedir algo más y, con algo mío ya enviado, cerrar mi cuenta (B67). */
export function HojaCampana({ abierta, onCerrar, controlador, partidas, cuentaAbierta, enElMenu, enLaCuenta, onPedir, onCerrarCuenta }: PropsHojaCampana) {
  const yaSalio = yaSalioAlgoMio(partidas);
  const pedir = !enElMenu && cuentaAbierta;
  // Lo que lleva a donde ya estás no sale: en «Mi cuenta» el botón es el de la página.
  const cerrar = yaSalio && cuentaAbierta && !enLaCuenta;
  // Lo que corre los renglones bajo el dedo: uno que sale o se va y, con la letra grande (la hoja ya no crece y se desplaza),
  // el aviso de una llamada que falló.
  const notaDeLoQueSalio = yaSalio && cuentaAbierta;
  const movida = useEnfriamientoTrasCambio(abierta ? `${pedir} ${cerrar} ${notaDeLoQueSalio} ${controlador.falloDeLlamada}` : undefined, ESPERA_TRAS_CRECER_MS);
  return (
    <HojaInferior abierta={abierta} onCerrar={onCerrar} titulo="¿Qué necesitas?">
      <div className={estilos.filas} onClickCapture={frenarToques(movida)}>
        <LlamarMesero controlador={controlador} fila />
        {pedir && (
          <Fila dibujo="mas" onClick={onPedir}>
            <span className={estilos.nombre}>Pedir algo más</span>
          </Fila>
        )}
        {cerrar && (
          <Fila dibujo="recibo" onClick={onCerrarCuenta}>
            <span className={estilos.nombre}>Cerrar mi cuenta</span>
          </Fila>
        )}
        {notaDeLoQueSalio && <p className={estilos.pieDeHoja}>¿Cambiar algo que ya salió? Díselo a tu mesero.</p>}
      </div>
    </HojaInferior>
  );
}
