import type { ReactNode } from 'react';

import estilos from './Pagina.module.css';

const TRAZOS = {
  atras: 'M15 5l-7 7 7 7',
  campana: 'M6 16V11a6 6 0 0112 0v5l2 2H4zM10 21h4',
  /** Una persona con un «+». */
  persona: 'M10 12a4 4 0 100-8 4 4 0 000 8zM3 20c0-4 3-6 7-6 1.6 0 3 .3 4.200 1M18 14v6M15 17h6',
} as const;

export function Trazo({ de, tamano = 24 }: { de: keyof typeof TRAZOS; tamano?: number }) {
  return (
    <svg width={tamano} height={tamano} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={TRAZOS[de]} />
    </svg>
  );
}

/** Los dos botones del encabezado: la flecha y la campana. `data-salida`: los avisos de la mesa se ponen debajo (T-4.156). */
export function BotonRedondo({ dibujo, nombre, onClick, children }: { dibujo: keyof typeof TRAZOS; nombre: string; onClick: () => void; children?: ReactNode }) {
  return (
    <button type="button" className={estilos.redondo} aria-label={nombre} onClick={onClick} data-salida="">
      <Trazo de={dibujo} />
      {children}
    </button>
  );
}
