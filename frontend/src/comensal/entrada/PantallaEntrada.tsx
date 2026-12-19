import type { ReactNode } from 'react';

import { Boton } from '../../compartido/componentes';
import { PantallaMesaPorLimpiar } from '../mesa-por-limpiar/PantallaMesaPorLimpiar';
import { PantallaNombre } from '../solicitud/PantallaNombre';
import { PantallaSolicitud } from '../solicitud/PantallaSolicitud';
import type { AvisoSondeo } from './AvisoConexion';
import { Bienvenida } from './Bienvenida';
import { Esqueleto } from './Esqueleto';
import { PantallaError } from './PantallaError';
import { PantallaOtraMesa } from './PantallaOtraMesa';
import type { ServicioOrden } from '../orden/servicioOrden';
import { crearServicioEntrada, type ServicioEntrada } from './servicio';
import { useEntrada } from './useEntrada';

export const servicioEntradaReal = crearServicioEntrada();

export type EntradaEnCurso = ReturnType<typeof useEntrada>;

/** Rechazos de entrada que dejan ver el menú del restaurante (F3-4, AC-38.2): cerrado, mesa cerrando cuenta, ocupada o llena. */
const CLASES_CON_MENU = ['restaurante_cerrado', 'mesa_cerrando', 'espera_vencida', 'mesa_ocupada', 'llena'];

/** El `slug` del menú que se puede ver sin estar en la mesa (consulta): de la solicitud, del nombre que se pide o del rechazo. */
export function slugDeConsulta({ vista }: EntradaEnCurso): string | null {
  if (vista.fase === 'viendo') return vista.mesa.restaurante.slug;
  if (vista.fase === 'pide_nombre') return vista.detalles.restauranteSlug;
  if (vista.fase === 'espera_mesa') return vista.detalles.restauranteSlug;
  if (vista.fase === 'espera') return vista.solicitud.restaurante_slug;
  if (vista.fase === 'error' && CLASES_CON_MENU.includes(vista.clase)) return vista.detalles?.restauranteSlug ?? null;
  return null;
}

/** Lo que se ve mientras la mesa no está lista (cargando, pidiendo entrada, esperando) o falló; `null` cuando ya hay mesa. */
export interface AccionesOtraMesa {
  /** Pruebas y capturas inyectan los servicios; por omisión, los reales. */
  servicioOrden?: ServicioOrden;
  /** «Seguir en la mesa N» (A5): vuelve a su mesa con el pase; recibe el restaurante para pintar su menú. */
  irAMesa?: (restaurante: { nombre: string; slug: string } | null) => void;
}

export function pantallaSinMesa(entrada: EntradaEnCurso, onVerMenu?: () => void, otraMesa: AccionesOtraMesa = {}): ReactNode | null {
  const { vista, reintentar } = entrada;
  if (vista.fase === 'cargando') return <Esqueleto />;
  if (vista.fase === 'pide_nombre') {
    return <PantallaNombre detalles={vista.detalles} onEnviar={entrada.pedirNombre} onVerMenu={vista.detalles.restauranteSlug ? onVerMenu : undefined} />;
  }
  if (vista.fase === 'espera_mesa') {
    return <PantallaMesaPorLimpiar detalles={vista.detalles} aviso={vista.aviso} onVerMenu={onVerMenu} />;
  }
  if (vista.fase === 'espera') {
    return <PantallaSolicitud solicitud={vista.solicitud} aviso={vista.aviso} onVerMenu={onVerMenu ?? (() => undefined)} onPedirDeNuevo={() => void reintentar()} onEntrar={() => void reintentar()} />;
  }
  if (vista.fase === 'error' && vista.clase === 'ya_en_otra_mesa') {
    return <PantallaOtraMesa restaurante={vista.restaurante} detalles={vista.detalles} onCambiarse={entrada.cambiarse} onSeguir={otraMesa.irAMesa ? () => otraMesa.irAMesa!(vista.detalles?.restauranteSlug ? { nombre: vista.detalles.restauranteNombre ?? '', slug: vista.detalles.restauranteSlug } : null) : undefined} onVolverAEntrar={() => void entrada.reintentar()} servicioOrden={otraMesa.servicioOrden} />;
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
}

/** La bienvenida (o el fallo) de una entrada que ya corre en otro sitio: el área la sube y la comparte. */
export function VistaEntrada({ entrada, aviso, onVerMenu, onAgregar, otraMesa }: PropsVistaEntrada) {
  const sinMesa = pantallaSinMesa(entrada, onVerMenu, otraMesa);
  if (sinMesa) return <>{sinMesa}</>;
  if (entrada.vista.fase !== 'lista') return null;
  return <Bienvenida datos={entrada.vista} aviso={aviso} onCambiarAlias={entrada.cambiarAlias} onVerMenu={onVerMenu} onAgregar={onAgregar} />;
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
