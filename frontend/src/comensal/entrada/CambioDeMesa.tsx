import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import estilos from '../llave/Llave.module.css';
import { PilaDeAvisos } from '../llave/PilaDeAvisos';
import type { MesaCambiada } from './mesaQueSeVe';
import type { VistaEntrada } from './useEntrada';

/** Cuánto no responde la pantalla a un toque después de cambiar de mesa sola: iba a un botón de la otra (como `ESPERA_TRAS_CRECER_MS`). */
export const ESPERA_TRAS_CAMBIAR_MS = 600;

export const NO_SE_HIZO = 'Lo que acabas de tocar no se hizo.';

/** Lo que falta decirle a quien tocó algo en una mesa que ya no era la suya. */
export interface PorDecir {
  /** La sesión que se veía al tocar. */
  desde: string;
  noSeHizo: boolean;
}

/** Vive por encima de la mesa montada: el aviso es de lo que pasó en la de antes y se lee en la de ahora. */
export function usePorDecir() {
  const [porDecir, setPorDecir] = useState<PorDecir | null>(null);
  const decir = useCallback(({ sesion, noSeHizo }: MesaCambiada) => {
    // Dos respuestas del mismo cambio (la orden y la cuenta): «no se hizo» sólo si vale para las dos.
    setPorDecir((antes) => ({ desde: sesion, noSeHizo: noSeHizo && (antes?.desde !== sesion || antes.noSeHizo) }));
  }, []);
  const callar = useCallback(() => setPorDecir(null), []);
  /** Al quitarlo con su botón, en su sitio pueden aparecer los avisos que esperaban, con los suyos. */
  const [leidos, setLeidos] = useState(0);
  const entendido = useCallback(() => {
    setLeidos((n) => n + 1);
    callar();
  }, [callar]);
  return { porDecir, decir, callar, entendido, leidos };
}

/** Las frases, según lo que se está viendo; `[]` si todavía no hay mesa o no hay nada que decir. */
export function frasesDelCambio(porDecir: PorDecir | null, vista: VistaEntrada): string[] {
  if (!porDecir || (vista.fase !== 'lista' && vista.fase !== 'viendo')) return [];
  const frases: string[] = [];
  // La cookie pudo volver a la misma mesa mientras se preguntaba: entonces no hay ninguna otra que decir.
  if (vista.fase === 'lista' && vista.sesion.id !== porDecir.desde) {
    const { mesa, restaurante } = vista.sesion;
    frases.push(`Ahora estás en la mesa ${mesa.numero}${restaurante.nombre ? ` de ${restaurante.nombre}` : ''}.`);
  }
  if (porDecir.noSeHizo) frases.push(NO_SE_HIZO);
  return frases;
}

/** Se va en cuanto la persona hace otra cosa: tocar fuera de él o moverse por el historial. No se registra hasta que se ve. */
export function useCallarAlSeguir(alaVista: boolean, callar: () => void, dentro: React.RefObject<HTMLElement>) {
  useEffect(() => {
    if (!alaVista) return;
    const alTocar = (e: MouseEvent) => {
      if (!(e.target instanceof Node && dentro.current?.contains(e.target))) callar();
    };
    document.addEventListener('click', alTocar, true);
    window.addEventListener('popstate', callar);
    return () => {
      document.removeEventListener('click', alTocar, true);
      window.removeEventListener('popstate', callar);
    };
  }, [alaVista, callar, dentro]);
}

/** Arriba del menú, en el sitio de los demás avisos de la mesa, que esperan su turno. */
export function AvisoCambioDeMesa({ frases, onEntendido, onSeguir }: { frases: string[]; onEntendido: () => void; onSeguir: () => void }) {
  const tarjeta = useRef<HTMLDivElement>(null);
  useCallarAlSeguir(true, onSeguir, tarjeta);
  return (
    <PilaDeAvisos>
      <div ref={tarjeta} className={estilos.tarjeta} role="alert">
        <p className={estilos.tarjetaTexto}>{frases.join(' ')}</p>
        <div className={estilos.acciones}>
          <button type="button" className={estilos.accion} onClick={onEntendido}>
            Entendido
          </button>
        </div>
      </div>
    </PilaDeAvisos>
  );
}

/**
 * La pantalla cambió sola bajo el dedo: durante un momento no responde a ningún toque, que iba a lo que había antes. `cambio` es
 * distinto cada vez; `null`, ninguna. Con el teclado o un lector (`detail` 0) nadie apunta a un sitio, y sí pasa.
 */
export function useSinToquesTrasCambiar(cambio: string | null) {
  useLayoutEffect(() => {
    if (cambio === null) return;
    const frenar = (e: MouseEvent) => {
      if (e.detail === 0) return;
      e.preventDefault();
      e.stopPropagation();
    };
    // En `window`: antes que cualquier otro que escuche, también el que quita el aviso.
    window.addEventListener('click', frenar, true);
    const soltar = () => window.removeEventListener('click', frenar, true);
    const plazo = setTimeout(soltar, ESPERA_TRAS_CAMBIAR_MS);
    return () => {
      clearTimeout(plazo);
      soltar();
    };
  }, [cambio]);
}
