import c from './Menu.module.css';

/**
 * Interruptor de un toque (`role="switch"`). La pista mide 52 × 32 y el botón entero ≥ 44 px de alto;
 * el texto acompaña al color (no se comunica sólo con él). Con `ocupado`, una escritura en vuelo lo deja sin
 * aceptar otro toque; con `enCamino` se ve igual pero sí lo acepta (los del menú, AC-47.21).
 */
export function Interruptor({
  etiqueta,
  platillo,
  activo,
  ocupado = false,
  enCamino = false,
  alCambiar,
  className,
}: {
  etiqueta: string;
  /** A qué se refiere, si la etiqueta sola no lo dice («Disponible: Tacos al pastor»). */
  platillo?: string;
  activo: boolean;
  ocupado?: boolean;
  enCamino?: boolean;
  /** `conDedo`: un toque o un clic. El teclado y el lector de pantalla ya saben en cuál están. */
  alCambiar: (valor: boolean, conDedo: boolean) => void;
  /** Para que quien lo pone sobre otro fondo ajuste la pista (T-3.19: la tarjeta del día). */
  className?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={activo}
      aria-label={platillo ? `${etiqueta}: ${platillo}` : etiqueta}
      aria-busy={ocupado || enCamino || undefined}
      disabled={ocupado}
      className={className ? `${c.interruptor} ${className}` : c.interruptor}
      onClick={(ev) => alCambiar(!activo, ev.detail > 0)}
    >
      <span className={c.pista} aria-hidden="true" data-encendido={activo}>
        <span className={c.perilla} />
      </span>
      <span className={c.textoInterruptor} aria-hidden="true">
        {etiqueta}
      </span>
    </button>
  );
}
