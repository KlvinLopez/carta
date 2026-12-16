import type { MutableRefObject, ReactNode } from 'react';

import estilos from './Rebota.module.css';
import { useCambios } from './movimiento';

export interface PropsRebota {
  /** Lo que, al cambiar, hace rebotar el contenido (el texto o el número que se muestra). */
  valor: unknown;
  como?: 'span' | 'p' | 'strong';
  className?: string;
  role?: 'status';
  /** Lo último que mostró, si el componente se desmonta y vuelve (ver `useCambios`). */
  memoria?: MutableRefObject<unknown>;
  children: ReactNode;
}

/** «Número que rebota» (T-4.11, catálogo de /diseno-visual §Movimiento): el contenido sube de escala 300 ms cuando `valor` cambia. */
export function Rebota({ valor, como: Etiqueta = 'span', className, role, memoria, children }: PropsRebota) {
  const cambios = useCambios(valor, memoria);
  const clases = [estilos.base, cambios > 0 ? estilos.rebota : '', className ?? ''].filter(Boolean).join(' ');
  // `key` reinicia la animación en cada cambio; el texto es el mismo nodo de siempre para quien lo lee.
  return (
    <Etiqueta key={cambios} className={clases} role={role}>
      {children}
    </Etiqueta>
  );
}
