import type { ButtonHTMLAttributes, ReactNode } from 'react';

import estilos from './Llamar.module.css';

const TRAZOS = {
  campana: 'M6 16V11a6 6 0 0112 0v5l2 2H4zM10 21h4',
  mas: 'M12 5v14M5 12h14',
  recibo: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6',
} as const;

interface PropsFila extends ButtonHTMLAttributes<HTMLButtonElement> {
  dibujo: keyof typeof TRAZOS;
  /** La que llama al mesero, con el círculo de color vino. */
  principal?: boolean;
  children: ReactNode;
}

/** Un renglón de «¿Qué necesitas?»: su dibujo en un círculo y lo que hace. */
export function Fila({ dibujo, principal = false, children, ...resto }: PropsFila) {
  return (
    <button type="button" className={principal ? `${estilos.fila} ${estilos.principal}` : estilos.fila} {...resto}>
      <span className={estilos.circulo} aria-hidden="true">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" focusable="false">
          <path d={TRAZOS[dibujo]} />
        </svg>
      </span>
      {children}
    </button>
  );
}
