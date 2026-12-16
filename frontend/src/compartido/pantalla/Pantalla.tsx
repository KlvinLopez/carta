import type { ReactNode } from 'react';

import estilos from './Pantalla.module.css';

export interface PropsPantalla {
  children: ReactNode;
  /** El panel del operador puede ensancharse en escritorio; las demás áreas son de teléfono. */
  escritorio?: boolean;
  className?: string;
  /** Contenido que llega tras un esqueleto: entra con un fundido de 200 ms, sin la escala de la pantalla nueva (T-4.11). */
  llega?: boolean;
}

/** Contenedor de página: fondo Crema (del body), ancho de teléfono y espacios seguros. */
export function Pantalla({ children, escritorio = false, className, llega = false }: PropsPantalla) {
  return (
    <main
      className={['pantalla', estilos.pantalla, escritorio ? estilos.escritorio : '', llega ? estilos.llega : '', className ?? '']
        .filter(Boolean)
        .join(' ')}
    >
      {children}
    </main>
  );
}

export { estilos as estilosPantalla };
