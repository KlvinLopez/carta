import { useLayoutEffect, useRef, type ReactNode } from 'react';

import estilos from './Barra.module.css';

/** La barra fija de abajo, con lo que no se pudo guardar encima (AC-50.5). Reserva su alto real al final del menú. */
export function MarcoDeBarra({ aviso, conDos = false, children }: { aviso: string | null; conDos?: boolean; children: ReactNode }) {
  const barra = useRef<HTMLDivElement>(null);
  const hueco = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const [b, h] = [barra.current!, hueco.current!];
    // Con la letra grande o un aviso de tres renglones la barra crece: el último platillo no puede quedar debajo.
    const medir = () => (h.style.height = b.offsetHeight ? `${b.offsetHeight}px` : '');
    medir();
    const vigia = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(medir);
    vigia?.observe(b);
    return () => vigia?.disconnect();
  }, []);
  return (
    <>
      <div ref={hueco} className={conDos ? estilos.espaciadorConDos : estilos.espaciador} aria-hidden="true" />
      <div ref={barra} className={conDos ? `${estilos.barra} ${estilos.conDos}` : estilos.barra}>
        {aviso && (
          <p className={estilos.aviso} role="alert">
            {aviso}
          </p>
        )}
        {children}
      </div>
    </>
  );
}
