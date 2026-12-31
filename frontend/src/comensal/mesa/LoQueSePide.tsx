import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';

import type { SesionEstado } from '../entrada/servicio';
import type { DelMenu } from '../menu/delMenu';
import { MisPlatillos } from '../orden/MisPlatillos';
import { PieDeLaOrden, type PropsPieDeLaOrden } from '../orden/PieDeLaOrden';
import type { ControladorOrden } from '../orden/useOrden';
import { perdioElFoco } from './foco';
import { Gente, type PropsGente } from './Gente';
import { useIrArriba } from './Pagina';

export interface PropsLoQueSePide extends Pick<PropsPieDeLaOrden, 'previa'>, Omit<PropsGente, 'estado'> {
  controlador: ControladorOrden;
  estado: SesionEstado | null;
  /** Lo usarán los platillos con su foto (T-4.148), los míos y los de otra persona. */
  delMenu: DelMenu;
  /** Entre la gente y mi orden: lo que es de toda la mesa. */
  children?: ReactNode;
  /** Ya no se pide: ni mi orden ni su botón. */
  cuentaCerrada?: boolean;
  /** Lleva al menú. */
  onPedir: () => void;
  /** Lleva el foco a la nota de ese ítem al abrir (desde «Unirme» o desde la cuenta); `n` cambia en cada petición. */
  enfocarNota?: { itemId: string; n: number } | null;
}

/** Pedir: la gente de la mesa, mi orden y, en el pie, su botón. Lo que ya salió va en `ComoVa`. */
export function LoQueSePide({ controlador, estado, previa, children, cuentaCerrada = false, onPedir, enfocarNota, ...gente }: PropsLoQueSePide) {
  const { orden } = controlador;
  const armando = orden?.estado === 'armando';
  const armandose = armando || orden?.estado === 'confirmada';
  const yaPidio = (estado?.comandas ?? []).length > 0;
  // AC-11.5: «No voy a pedir» sólo en la ronda 1 (la mesa aún no mandó ninguna comanda) y con la orden vacía. Con el estado de la
  // mesa aún sin llegar no se sabe si ya hay comanda: no se ofrece (una recarga en la ronda 2).
  const puedeNoPedir = !previa && estado !== null && !yaPidio && !controlador.rondaYaEnviada && (!orden || (armando && orden.items.length === 0));

  // Al confirmar o deshacer desaparece el botón que tenía el foco, o sigue ahí con otro rótulo: el foco pasa a la sección de mi
  // orden, que anuncia el cambio.
  const refOrden = useRef<HTMLElement>(null);
  const estadoPrevio = useRef(orden?.estado);
  useEffect(() => {
    const cambio = estadoPrevio.current !== orden?.estado;
    estadoPrevio.current = orden?.estado;
    const foco = document.activeElement;
    if (cambio && (perdioElFoco() || (foco instanceof HTMLElement && foco.dataset.alterna === 'confirmar'))) refOrden.current?.focus();
  }, [orden?.estado]);

  // Al salir la ronda desaparecen la lista y la nota, pero la página seguía desplazada: quien bajó hasta el final se quedaba con
  // «Pedir otra vez» fuera de la vista (T-4.124). Vuelve arriba una sola vez, antes de pintar.
  const irArriba = useIrArriba();
  const conPlatillos = armandose && Boolean(orden?.items.length);
  const tenia = useRef(false);
  useLayoutEffect(() => {
    if (tenia.current && !armandose) irArriba();
    tenia.current = conPlatillos;
  }, [armandose, conPlatillos, irArriba]);

  const enfocar = (itemId: string) => {
    const campo = refOrden.current?.querySelector<HTMLInputElement>(`input[data-nota="${itemId}"]`);
    campo?.focus();
    campo?.scrollIntoView?.({ block: 'nearest' });
  };
  useEffect(() => {
    if (enfocarNota) enfocar(enfocarNota.itemId);
  }, [enfocarNota?.n]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      {estado && <Gente estado={estado} {...gente} />}
      {children}
      {!cuentaCerrada && (armandose || !yaPidio) && <MisPlatillos controlador={controlador} refSeccion={refOrden} puedeNoPedir={puedeNoPedir} onPedir={onPedir} />}
      {!cuentaCerrada && <PieDeLaOrden controlador={controlador} previa={previa} onNotaLarga={enfocar} />}
    </>
  );
}
