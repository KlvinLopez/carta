import type { ReactNode } from 'react';

import estilos from './Sacudida.module.css';

/**
 * «Sacudida de error»: cada vez que `intentos` sube, el contenido se sacude ±6 px, tres ciclos, 240 ms. Nunca es lo
 * único que dice el error (regla 21): el texto y el color van aparte, y con movimiento reducido sólo queda eso.
 */
export function Sacudida({ intentos, children, className }: { intentos: number; children: ReactNode; className?: string }) {
  return (
    <div key={intentos} className={[intentos > 0 ? estilos.sacude : '', className ?? ''].filter(Boolean).join(' ')}>
      {children}
    </div>
  );
}
