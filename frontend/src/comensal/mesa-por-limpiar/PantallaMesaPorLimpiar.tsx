import { Boton } from '../../compartido/componentes';
import { Pantalla, estilosPantalla as e } from '../../compartido/pantalla/Pantalla';
import type { DetallesRechazo } from '../entrada/errores';
import estilos from '../entrada/Entrada.module.css';
import { useFocoEnTitulo } from '../entrada/useFocoEnTitulo';

export interface PropsPantallaMesaPorLimpiar {
  detalles: DetallesRechazo;
  /** La última pregunta al servidor falló: se avisa sin tapar la espera. */
  aviso?: 'red' | 'servidor' | null;
  /** Sin `slug` no hay menú que mostrar. */
  onVerMenu?: () => void;
}

/**
 * La espera de quien escaneó una mesa pagada que nadie marcó limpia (AC-29.13): el personal ya sabe y este teléfono
 * entra solo cuando la mesa queda lista (AC-29.14). No es un error: sin sesión, solicitud ni lugar todavía.
 */
export function PantallaMesaPorLimpiar({ detalles, aviso = null, onVerMenu }: PropsPantallaMesaPorLimpiar) {
  const titulo = useFocoEnTitulo();
  const donde = detalles.mesaNumero != null ? `la mesa ${detalles.mesaNumero}` : 'tu mesa';
  const aviso_ =
    aviso === 'red' ? 'Sin conexión. Seguimos intentando.' : aviso === 'servidor' ? 'No pudimos revisar la mesa. Seguimos intentando.' : null;
  return (
    <Pantalla>
      <div className={e.centrado}>
        <div className={e.ilustracion} aria-hidden="true">
          …
        </div>
        <h1 ref={titulo} tabIndex={-1} className={`${e.titulo} ${estilos.titulo}`}>
          Ya le avisamos a tu mesero
        </h1>
        <p className={e.texto} role="status">
          {`${donde.charAt(0).toUpperCase()}${donde.slice(1)}${detalles.restauranteNombre ? ` de ${detalles.restauranteNombre}` : ''} todavía se está preparando. En cuanto esté lista, entras solo; mientras tanto puedes ver el menú.`}
        </p>
        {aviso_ && (
          <p className={estilos.error} role="status">
            {aviso_}
          </p>
        )}
        {onVerMenu && detalles.restauranteSlug && <Boton onClick={onVerMenu}>Ver el menú</Boton>}
      </div>
    </Pantalla>
  );
}
