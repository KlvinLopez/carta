import type { MutableRefObject, Ref } from 'react';

import { Rebota } from '../../compartido/componentes';
import type { SesionEstado } from '../entrada/servicio';
import estilos from '../menu/Barra.module.css';
import { MarcoDeBarra } from '../menu/MarcoDeBarra';
import { TextoDeBarra } from '../menu/TextoDeBarra';
import { aQuienSeEspera } from '../mesa/aQuienSeEspera';
import { pesos } from './textos';
import type { ControladorOrden } from './useOrden';

const PASO = { abierta: 'Enviada', atendida: 'En la cocina', servida: 'Servida' } as const;

/** Qué dice la barra estando en la mesa (AC-50.7). `quieta`: ya no hay nada que yo tenga que hacer. */
function queDice({ cantidad, orden, adelanto }: ControladorOrden, estado: SesionEstado | null): { que: string; cuanto: string; quieta?: boolean } {
  if (orden?.estado === 'confirmada') {
    // Sin nadie que falte (lo que tarda en salir la ronda) sólo dice qué pasó con lo mío.
    // Mi orden ya está confirmada aunque la mesa leída todavía me tenga armando: a mí no se me espera.
    const faltan = estado ? aQuienSeEspera({ ...estado, miembros: estado.miembros.map((m) => (m.id === estado.yo ? { ...m, estado: 'listo' } : m)) }).frase : null;
    return { que: orden.items.length === 0 ? 'Sin pedir en esta ronda' : 'Orden confirmada', cuanto: faltan ?? '', quieta: true };
  }
  const piezas = cantidad + adelanto.piezas;
  if (piezas > 0) {
    const suma = (cantidad > 0 && orden ? orden.subtotal : 0) + adelanto.centavos / 100;
    return { que: `${piezas} ${piezas === 1 ? 'platillo' : 'platillos'}`, cuanto: `${pesos(suma)} · revisar` };
  }
  const ultima = (estado?.comandas ?? []).filter((c) => c.estado !== 'cancelada').sort((a, b) => a.secuencia - b.secuencia).at(-1);
  if (ultima && ultima.estado !== 'cancelada') return { que: 'Mi mesa', cuanto: PASO[ultima.estado] };
  const personas = estado?.total_miembros ?? 0;
  return { que: 'Mi mesa', cuanto: personas > 0 ? `${personas} ${personas === 1 ? 'persona' : 'personas'}` : '' };
}

/** La barra del menú estando en la mesa: lo que toca, y abre «Mi mesa». */
export function BarraOrden({
  controlador,
  estado,
  aviso,
  onAbrir,
  memoria,
  refBoton,
}: {
  controlador: ControladorOrden;
  estado: SesionEstado | null;
  aviso: string | null;
  onAbrir: () => void;
  /** Lo último que dijo la barra: no existe mientras se ve un platillo, y al volver el número rebota si cambió. */
  memoria?: MutableRefObject<unknown>;
  refBoton?: Ref<HTMLButtonElement>;
}) {
  const { que, cuanto, quieta } = queDice(controlador, estado);
  return (
    <MarcoDeBarra aviso={aviso}>
      <button ref={refBoton} type="button" className={quieta ? estilos.botonQuieto : estilos.botonLleno} onClick={onAbrir}>
        <Rebota valor={controlador.orden || estado ? `${que} ${cuanto}` : undefined} memoria={memoria} className={estilos.renglon}>
          <TextoDeBarra que={que} cuanto={cuanto} />
        </Rebota>
      </button>
    </MarcoDeBarra>
  );
}
