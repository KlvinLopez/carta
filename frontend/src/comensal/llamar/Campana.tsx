import { BotonRedondo } from '../mesa/BotonRedondo';
import type { ControladorOrden } from '../orden/useOrden';
import estilos from './Llamar.module.css';

/** La campana del encabezado, en el menú y en las dos páginas (AC-50.14). Tocarla sólo abre su hoja: nadie va a la mesa todavía. */
export function Campana({ controlador, onAbrir }: { controlador: ControladorOrden; onAbrir: () => void }) {
  const avisado = controlador.segundosDeLlamada > 0;
  return (
    <BotonRedondo dibujo="campana" nombre={avisado ? 'Pedir algo al mesero. Ya está avisado' : 'Pedir algo al mesero'} onClick={onAbrir}>
      {avisado && <span className={estilos.punto} aria-hidden="true" />}
    </BotonRedondo>
  );
}
