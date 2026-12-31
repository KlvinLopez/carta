import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';

import { nombresDeLaMesa } from '../cuenta/nombres';
import type { SesionEstado } from '../entrada/servicio';
import type { DelMenu } from '../menu/delMenu';
import { MisPlatillos } from '../orden/MisPlatillos';
import estilos from '../orden/Orden.module.css';
import { OrdenDeOtro } from '../orden/OrdenDeOtro';
import { PieDeLaOrden, type PropsPieDeLaOrden } from '../orden/PieDeLaOrden';
import type { ControladorOrden } from '../orden/useOrden';
import { perdioElFoco } from './foco';
import { hayQueContar } from './aQuienSeEspera';
import { enLaMesa, Gente, type PropsGente } from './Gente';
import { useIrArriba, useSeMueveSola } from './Pagina';

export interface PropsLoQueSePide extends Pick<PropsPieDeLaOrden, 'previa'>, Pick<PropsGente, 'onAgregar' | 'onCambiarAlias'> {
  /** Abre el detalle de un platillo de mi orden o de la de otra persona (AC-09.1). */
  onAbrirPlatillo?: (platilloId: string) => void;
  controlador: ControladorOrden;
  estado: SesionEstado | null;
  /** La foto o el dibujo de cada platillo, los míos y los de otra persona. */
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

/** Pedir: la gente de la mesa, mi orden (o, al tocar a alguien, la suya) y, en el pie, su botón. Lo que ya salió va en `ComoVa`. */
export function LoQueSePide({ controlador, estado, previa, children, cuentaCerrada = false, onPedir, enfocarNota, delMenu, onAbrirPlatillo, ...gente }: PropsLoQueSePide) {
  const { orden } = controlador;
  const armando = orden?.estado === 'armando';
  const armandose = armando || orden?.estado === 'confirmada';
  const yaPidio = (estado?.comandas ?? []).length > 0;
  // AC-11.5: «No voy a pedir» sólo en la ronda 1 (la mesa aún no mandó ninguna comanda) y con la orden vacía. Con el estado de la
  // mesa aún sin llegar no se sabe si ya hay comanda: no se ofrece (una recarga en la ronda 2).
  const puedeNoPedir = !previa && estado !== null && !yaPidio && !controlador.rondaYaEnviada && (!orden || (armando && orden.items.length === 0));

  const idPanel = useId();
  const [elegido, setElegido] = useState<string | null>(null);
  const [abierto, setAbierto] = useState<string | null>(null);
  const otro = estado && elegido ? (enLaMesa(estado).find((m) => m.id === elegido && m.id !== estado.yo) ?? null) : null;
  // Quien se estaba viendo se fue: mi orden vuelve sola a su lugar.
  useSeMueveSola(elegido !== null && otro === null);
  // Sale la ronda y empieza otra cuenta: se vuelve a la mía, como en el menú.
  const rondas = estado?.comandas?.length ?? 0;
  const rondasPrevias = useRef(rondas);
  useEffect(() => {
    if (rondas > rondasPrevias.current) setElegido(null);
    rondasPrevias.current = rondas;
  }, [rondas]);
  // Confirmada o enviada ya no hay nada que cambiar.
  useEffect(() => {
    if (orden?.estado === 'confirmada' || orden?.estado === 'enviada') setAbierto(null);
  }, [orden?.estado]);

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

  const irALaNota = (itemId: string) => {
    const campo = refOrden.current?.querySelector<HTMLInputElement>(`input[data-nota="${itemId}"]`);
    campo?.focus();
    campo?.scrollIntoView?.({ block: 'nearest' });
  };
  /** La nota puede estar plegada o tapada por la orden de otra persona: se abre y el foco va a ella. */
  const abrirLaNota = (itemId: string) => {
    setElegido(null);
    setAbierto(itemId);
  };
  // Con el toque en el pie, dentro del mismo toque: el iPhone sólo abre el teclado así.
  const enfocar = (itemId: string) => {
    flushSync(() => abrirLaNota(itemId));
    irALaNota(itemId);
  };
  const [porEnfocar, setPorEnfocar] = useState<{ itemId: string } | null>(null);
  useEffect(() => {
    if (!enfocarNota) return;
    abrirLaNota(enfocarNota.itemId);
    setPorEnfocar({ itemId: enfocarNota.itemId });
  }, [enfocarNota?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (porEnfocar) irALaNota(porEnfocar.itemId);
  }, [porEnfocar]);

  return (
    <>
      {estado && <Gente estado={estado} elegido={elegido} onElegir={setElegido} idPanel={idPanel} {...gente} />}
      {children}
      {estado && (
        <div id={idPanel} className={estilos.panel} aria-live="polite">
          {otro && (
            <OrdenDeOtro
              key={otro.id}
              persona={otro}
              nombre={nombresDeLaMesa(estado.miembros).get(otro.id)!}
              contando={hayQueContar(estado)}
              delMenu={delMenu}
              onAbrirPlatillo={onAbrirPlatillo}
              onVerLaMia={() => setElegido(null)}
            />
          )}
        </div>
      )}
      {!cuentaCerrada && !otro && (armandose || !yaPidio) && (
        <MisPlatillos
          controlador={controlador}
          refSeccion={refOrden}
          puedeNoPedir={puedeNoPedir}
          onPedir={onPedir}
          delMenu={delMenu}
          onAbrirPlatillo={onAbrirPlatillo}
          abierto={abierto}
          onAbierto={setAbierto}
          sinMesa={Boolean(previa)}
        />
      )}
      {!cuentaCerrada && <PieDeLaOrden controlador={controlador} estado={estado} previa={previa} onNotaLarga={enfocar} />}
    </>
  );
}
