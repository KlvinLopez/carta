import { useEffect, useRef, type ReactNode } from 'react';

import { CuentaQueQuedo, type PropsCuentaQueQuedo } from '../cuenta/CuentaQueQuedo';
import type { Partida } from '../cuenta/servicioCuenta';
import type { SesionEstado } from '../entrada/servicio';
import { MeseroAvisado } from '../llamar/MeseroAvisado';
import { AvisosDeLaOrden } from '../orden/AvisosDeLaOrden';
import type { ControladorOrden } from '../orden/useOrden';
import { ComoVaAbajo, ComoVaArriba, ComoVaMedio, EncabezadoDeLaGente } from './ComoVa';
import { LoQueSePide, type PropsLoQueSePide } from './LoQueSePide';
import { useComoVa } from './modeloDeComoVa';
import { Pagina, useSeMueveSola } from './Pagina';
import { Salidas, type PropsSalidas } from './Salidas';

interface PropsComunes extends Pick<PropsLoQueSePide, 'onPedir' | 'enfocarNota' | 'delMenu'> {
  controlador: ControladorOrden;
  /** Al menú. */
  onVolver: () => void;
}

export interface PropsMiMesa extends PropsComunes, PropsSalidas, Required<Pick<PropsLoQueSePide, 'onAbrirPlatillo' | 'onAgregar' | 'onCambiarAlias'>> {
  estado: SesionEstado | null;
  numeroMesa: number;
  restaurante: string;
  campana: ReactNode;
  /** Las partidas de mi cuenta (AC-12.7); sin leer aún, no están. */
  partidas?: Partida[];
  enLaMesa: Omit<PropsCuentaQueQuedo, 'controlador'>;
  /** Abre la hoja de la campana (el botón «Llamar al mesero» de abajo, con lo mío en la cocina). */
  onCampana: () => void;
}

/** «Mi mesa»: la gente, lo que se pide y cómo va lo que ya salió. */
export function MiMesa({ controlador, estado, numeroMesa, restaurante, campana, partidas, delMenu, enLaMesa, onVolver, onPedir, onCerrarCuenta, onCampana, onAjustes, ...deLoQueSePide }: PropsMiMesa) {
  const cuentaCerrada = enLaMesa.miCuentaCerrada;
  const comoVa = useComoVa({ controlador, estado, partidas, cuentaCerrada });
  const cuentaQuedo = enLaMesa.tomar.cuentas.length > 0 || enLaMesa.tomar.intento !== null;
  return (
    <Pagina titulo="Mi mesa" tituloOculto={comoVa.vista === 'va'} bajoElTitulo={restaurante ? `Mesa ${numeroMesa} · ${restaurante}` : `Mesa ${numeroMesa}`} volverA="Volver al menú" onVolver={onVolver} campana={campana}>
      <ComoVaArriba modelo={comoVa} hayMesa={estado !== null} />
      {/* Junto a la cuenta que quedó va «Llamar al mesero», que ya lo dice. */}
      {!cuentaQuedo && <MeseroAvisado controlador={controlador} />}
      <Avisos controlador={controlador} />
      <ComoVaMedio modelo={comoVa} delMenu={delMenu} onAbrirPlatillo={deLoQueSePide.onAbrirPlatillo} />
      {comoVa.vista === 'va' && <EncabezadoDeLaGente numeroMesa={numeroMesa} />}
      <LoQueSePide controlador={controlador} estado={estado} delMenu={delMenu} cuentaCerrada={cuentaCerrada} onPedir={onPedir} {...deLoQueSePide}>
        <CuentaQueQuedo controlador={controlador} {...enLaMesa} />
      </LoQueSePide>
      <ComoVaAbajo modelo={comoVa} delMenu={delMenu} onAbrirPlatillo={deLoQueSePide.onAbrirPlatillo} onPedir={onPedir} onCerrarCuenta={onCerrarCuenta} onCampana={onCampana} cuentaQuedo={cuentaQuedo} />
      <Salidas onCerrarCuenta={onCerrarCuenta} onAjustes={onAjustes} cuentaCerrada={cuentaCerrada} partidas={partidas} />
    </Pagina>
  );
}

export interface PropsMiOrdenSinMesa extends PropsComunes {
  previa: NonNullable<PropsLoQueSePide['previa']>;
}

/** La misma página para quien sólo escaneó (AC-42.1): sin gente, sin campana y con «Unirme a la mesa» abajo. */
export function MiOrdenSinMesa({ controlador, onVolver, ...deLoQueSePide }: PropsMiOrdenSinMesa) {
  return (
    <Pagina titulo="Mi orden" bajoElTitulo="Está en este teléfono. Cuando entres a la mesa, sube contigo." volverA="Volver al menú" onVolver={onVolver}>
      <Avisos controlador={controlador} />
      <LoQueSePide controlador={controlador} estado={null} {...deLoQueSePide} />
    </Pagina>
  );
}

/** Van arriba y los botones quedan abajo: al aparecer uno se trae a la vista (T-4.69). */
function Avisos({ controlador }: { controlador: ControladorOrden }) {
  const { aviso, enCierre, dudasResueltas } = controlador;
  // Una duda que se quita sola sube lo de abajo, y «Deshacer» ocupa el lugar de «No voy a pedir».
  useSeMueveSola(dudasResueltas);
  const refAviso = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    refAviso.current?.scrollIntoView?.({ block: 'nearest' });
  }, [aviso?.tipo, enCierre]);
  return <AvisosDeLaOrden controlador={controlador} refAviso={refAviso} />;
}
