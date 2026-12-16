import type { MutableRefObject, ReactNode } from 'react';

import estilos from './Rebota.module.css';
import { useCambios } from './movimiento';

export interface PropsRebota {
  /** Lo que, al cambiar, hace rebotar el contenido (el texto o el número que se muestra); `undefined` = aún sin datos. */
  valor: unknown;
  como?: 'span' | 'p' | 'strong';
  className?: string;
  role?: 'status';
  /** Lo último que mostró, si el componente se desmonta y vuelve (ver `useCambios`). */
  memoria?: MutableRefObject<unknown>;
  children: ReactNode;
}

/**
 * «Número que rebota» (T-4.11, catálogo de /diseno-visual §Movimiento): el contenido sube de escala 300 ms cuando
 * `valor` cambia. El nodo exterior (y su `role="status"`, si lo lleva) es siempre el mismo: una región viva que se
 * recrea no se anuncia. Lo que se recrea con cada cambio es un `span` interior, para reiniciar la animación.
 */
export function Rebota({ valor, como: Etiqueta = 'span', className, role, memoria, children }: PropsRebota) {
  const cambios = useCambios(valor, memoria);
  return (
    <Etiqueta className={[estilos.base, className ?? ''].filter(Boolean).join(' ')} role={role}>
      <span key={cambios} className={cambios > 0 ? estilos.rebota : undefined}>
        {children}
      </span>
    </Etiqueta>
  );
}
