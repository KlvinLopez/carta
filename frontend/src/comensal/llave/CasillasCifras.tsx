import { useId, useRef } from 'react';

import estilos from './Llave.module.css';
import { CIFRAS_DE_LA_LLAVE, soloCifras } from './cifras';

export interface PropsCasillasCifras {
  valor: string;
  onCambio: (cifras: string) => void;
  /** Con las seis cifras escritas (o pegadas), Enter confirma. */
  onEnviar?: () => void;
  disabled?: boolean;
  autoFoco?: boolean;
}

/**
 * Las seis casillas de la llave (AC-42.6). Un solo `<input>` detrás (`inputmode=numeric`, `autocomplete=one-time-code`): el
 * teléfono ofrece el código, el pegado con espacios o guiones queda en seis cifras y el lector de pantalla oye un campo, no
 * seis. Las cifras sólo viven en este estado: nunca se guardan en el teléfono (AC-42.11).
 */
export function CasillasCifras({ valor, onCambio, onEnviar, disabled = false, autoFoco = true }: PropsCasillasCifras) {
  const id = useId();
  const campo = useRef<HTMLInputElement>(null);
  return (
    <div className={estilos.casillas} onClick={() => campo.current?.focus()}>
      {Array.from({ length: CIFRAS_DE_LA_LLAVE }, (_, i) => (
        <span key={i} className={`${estilos.casilla} ${i === Math.min(valor.length, CIFRAS_DE_LA_LLAVE - 1) ? estilos.casillaActiva : ''}`} aria-hidden="true">
          {valor[i] ?? ''}
        </span>
      ))}
      <input
        ref={campo}
        id={id}
        className={estilos.campoCifras}
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]*"
        maxLength={40}
        aria-label="Las seis cifras de la entrada"
        value={valor}
        disabled={disabled}
        autoFocus={autoFoco}
        onChange={(e) => onCambio(soloCifras(e.target.value))}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && valor.length === CIFRAS_DE_LA_LLAVE) onEnviar?.();
        }}
      />
    </div>
  );
}
