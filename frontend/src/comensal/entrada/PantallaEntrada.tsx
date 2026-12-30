import type { ReactNode } from 'react';

import { Boton } from '../../compartido/componentes';
import type { AvisoSondeo } from './AvisoConexion';
import { Bienvenida } from './Bienvenida';
import type { Cambio } from './cambio';
import type { ClaseError } from './errores';
import { Esqueleto } from './Esqueleto';
import { PantallaError } from './PantallaError';
import { PantallaOtraMesa } from './PantallaOtraMesa';
import type { DondeEstoy } from './dondeEstoy';
import type { Analitica } from '../analitica/cola';
import { servicioOrdenReal, type ServicioOrden } from '../orden/servicioOrden';
import { conLaMesaQueSeVe, DE_LA_ORDEN } from './mesaQueSeVe';
import { crearServicioEntrada, type ServicioEntrada } from './servicio';
import { useEntrada } from './useEntrada';

export const servicioEntradaReal = crearServicioEntrada();

export type EntradaEnCurso = ReturnType<typeof useEntrada>;

/** Rechazos de entrada que dejan ver el menú del restaurante: la mesa cerrando su cuenta (AC-29.5) o llena. */
export const CLASES_CON_MENU: readonly ClaseError[] = ['mesa_cerrando', 'llena'];

/** El `slug` del menú que se puede ver sin estar en la mesa (consulta): de la mesa que se escaneó (AC-42.1) o del rechazo. */
export function slugDeConsulta({ vista }: EntradaEnCurso): string | null {
  if (vista.fase === 'viendo') return vista.mesa.restaurante.slug;
  if (vista.fase === 'error' && CLASES_CON_MENU.includes(vista.clase)) return vista.detalles?.restauranteSlug ?? null;
  return null;
}

export interface AccionesOtraMesa {
  /** Pruebas y capturas inyectan los servicios; por omisión, los reales. */
  servicioOrden?: ServicioOrden;
  /** «Seguir en la mesa N» (A5): vuelve a su mesa con el pase; recibe el restaurante para pintar su menú. */
  irAMesa?: (restaurante: { nombre: string; slug: string } | null) => void;
  /** «Cambiarme a esta mesa»: quien tiene lo armado lo envuelve para limpiarlo y decir lo que no subió; por omisión, el de la entrada. */
  cambio?: Cambio;
  /** «Ver mi mesa» sin saber si se cambió: igual que `cambio`, para limpiar lo armado si ya está en ésta; por omisión, el de la entrada. */
  verMiMesa?: () => Promise<DondeEstoy>;
  /** Volver a escribir las cifras de la mesa que se escaneó. */
  onOtroCodigo?: () => void;
  analitica?: Analitica;
  /** Se llegó aquí por tocar algo en una mesa que ya no era la suya, y no se hizo (AC-34.7). */
  noSeHizo?: boolean;
  callarNoSeHizo?: () => void;
}

/** Lo que se ve mientras la mesa no está lista (cargando) o falló; `null` cuando ya hay mesa o se está viendo el menú. */
export function pantallaSinMesa(entrada: EntradaEnCurso, onVerMenu?: () => void, otraMesa: AccionesOtraMesa = {}): ReactNode | null {
  const { vista, reintentar } = entrada;
  if (vista.fase === 'cargando') return <Esqueleto />;
  if (vista.fase === 'error' && vista.clase === 'ya_en_otra_mesa') {
    const suya = vista.detalles?.restauranteSlug ? { nombre: vista.detalles.restauranteNombre ?? '', slug: vista.detalles.restauranteSlug } : null;
    const verMiMesa = async () => {
      const { donde } = await (otraMesa.verMiMesa ?? entrada.verMiMesa)();
      return donde === 'otra' || donde === 'sin_respuesta' ? donde : 'listo';
    };
    return (
      <PantallaOtraMesa
        // Otra mesa es otra pantalla: «Avisamos al personal de la mesa 3» no se lee en la que dice la 5.
        key={vista.detalles?.sesion}
        restaurante={vista.restaurante}
        detalles={vista.detalles}
        {...(otraMesa.cambio ?? entrada.cambio)}
        onOtroCodigo={otraMesa.onOtroCodigo}
        onSeguir={otraMesa.irAMesa ? () => otraMesa.irAMesa!(suya) : undefined}
        onVerMiMesa={verMiMesa}
        onVolverAEntrar={() => void entrada.reintentar()}
        servicioOrden={conLaMesaQueSeVe(otraMesa.servicioOrden ?? servicioOrdenReal, DE_LA_ORDEN, entrada.seVe, entrada.enDuda, entrada.mesaCambio)}
        noSeHizo={otraMesa.noSeHizo}
        callarNoSeHizo={otraMesa.callarNoSeHizo}
        analitica={otraMesa.analitica}
      />
    );
  }
  if (vista.fase === 'error') {
    const conMenu = onVerMenu && CLASES_CON_MENU.includes(vista.clase) && vista.detalles?.restauranteSlug;
    return (
      <PantallaError clase={vista.clase} restaurante={vista.restaurante} detalles={vista.detalles} reintentarEn={vista.reintentarEn} onReintentar={() => void reintentar()}>
        {conMenu && <Boton onClick={onVerMenu}>Ver el menú</Boton>}
      </PantallaError>
    );
  }
  return null;
}

export interface PropsVistaEntrada {
  entrada: EntradaEnCurso;
  /** El aviso único elegido por `SesionMesa`; sin él, el del sondeo de la mesa. */
  aviso?: AvisoSondeo;
  onVerMenu: () => void;
  otraMesa?: AccionesOtraMesa;
  onAgregar?: () => void;
  /** Ver `Bienvenida.cierres`. */
  cierres?: number;
}

/** La bienvenida (o el fallo) de una entrada que ya corre en otro sitio: el área la sube y la comparte. */
export function VistaEntrada({ entrada, aviso, onVerMenu, onAgregar, otraMesa, cierres }: PropsVistaEntrada) {
  const sinMesa = pantallaSinMesa(entrada, onVerMenu, otraMesa);
  if (sinMesa) return <>{sinMesa}</>;
  if (entrada.vista.fase !== 'lista') return null;
  return <Bienvenida datos={entrada.vista} aviso={aviso} onCambiarAlias={entrada.cambiarAlias} onVerMenu={onVerMenu} onAgregar={onAgregar} cierres={cierres} />;
}

export interface PropsPantallaEntrada {
  codigo: string;
  /** Pruebas y capturas inyectan el servicio simulado. */
  servicio?: ServicioEntrada;
  onVerMenu?: () => void;
}

/** `/m/:codigo`: entra a la mesa y muestra la bienvenida, o el fallo que corresponda. */
export function PantallaEntrada({ codigo, servicio = servicioEntradaReal, onVerMenu = () => undefined }: PropsPantallaEntrada) {
  const entrada = useEntrada(codigo, servicio);
  return <VistaEntrada entrada={entrada} onVerMenu={onVerMenu} />;
}
