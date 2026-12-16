import type { ReactNode } from 'react';

import estilos from './Sacudida.module.css';
import { prefiereMenosMovimiento } from './movimiento';

/**
 * «Sacudida de error»: cada vez que `intentos` sube, el contenido se sacude ±6 px, tres ciclos, 240 ms. Nunca es lo
 * único que dice el error (regla 21): el texto y el color van aparte. Con `prefers-reduced-motion: reduce` ni siquiera
 * recibe la clase: sólo queda el texto.
 */
export function Sacudida({ intentos, children, className }: { intentos: number; children: ReactNode; className?: string }) {
  const sacude = intentos > 0 && !prefiereMenosMovimiento();
  return (
    <div key={intentos} className={[sacude ? estilos.sacude : '', className ?? ''].filter(Boolean).join(' ')}>
      {children}
    </div>
  );
}
