import estilos from './Rotulo.module.css';
import { useCambios } from './movimiento';

/**
 * «Cambio de rótulo»: cuando el texto de un botón cambia («Confirmar mi orden» ↔ «Deshacer confirmación»,
 * «Atender» → «Servida») el nuevo entra con un fundido y 4 px de desplazamiento vertical, 200 ms. La primera vez no anima.
 * Pásale siempre el mismo botón con otro texto: si dos botones distintos se alternan, cada uno es un montaje nuevo.
 */
export function Rotulo({ children }: { children: string }) {
  const cambios = useCambios(children);
  return (
    <span key={cambios} className={cambios > 0 ? `${estilos.rotulo} ${estilos.entra}` : estilos.rotulo}>
      {children}
    </span>
  );
}
