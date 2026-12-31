import type { SesionEstado } from '../entrada/servicio';
import type { DelMenu } from '../menu/delMenu';
import { useSeMueveSola } from '../mesa/Pagina';
import estilos from './Orden.module.css';
import { Renglon } from './Renglon';

export interface PropsOrdenDeOtro {
  persona: SesionEstado['miembros'][number];
  /** Como se le nombra en la mesa (con su número si hay dos iguales). */
  nombre: string;
  /** Todavía se cuenta quién está listo; si no, lo que hubo ya salió. */
  contando: boolean;
  delMenu: DelMenu;
  onAbrirPlatillo?: (platilloId: string) => void;
  onVerLaMia: () => void;
}

/** La orden de otra persona, en el lugar de la mía y sin nada que cambiar (AC-50.10, AC-09.1, AC-09.2). */
export function OrdenDeOtro({ persona, nombre, contando, delMenu, onAbrirPlatillo, onVerLaMia }: PropsOrdenDeOtro) {
  const items = persona.items ?? [];
  const listo = persona.estado === 'listo';
  // Lo suyo cambia solo: lo que había abajo se mueve.
  useSeMueveSola(JSON.stringify([persona.estado, persona.items]));
  const vacia = !contando
    ? 'Lo que ya salió sólo lo ve cada quien.'
    : listo
      ? persona.items
        ? 'No va a pedir en esta ronda.'
        : 'Ya confirmó su orden.'
      : 'Todavía no agrega nada.';
  return (
    <div className={estilos.consulta}>
      <div className={estilos.seccion}>
        <h2 className={estilos.titulo}>La orden de {nombre}</h2>
        {items.length > 0 ? (
          <ul className={estilos.items}>
            {items.map((i, n) => (
              <Renglon key={`${i.platillo_id}-${n}`} nombre={i.nombre} cantidad={i.cantidad} platilloId={i.platillo_id} delMenu={delMenu} nota={i.notas} onAbrir={onAbrirPlatillo} />
            ))}
          </ul>
        ) : (
          <p className={estilos.tarjetaBaja}>{vacia}</p>
        )}
        {items.length > 0 && (listo || persona.estado === 'armando') && <p className={estilos.estado}>{listo ? 'Ya confirmó su orden.' : 'Todavía está pidiendo.'}</p>}
      </div>
      <button type="button" className={estilos.enlace} onClick={onVerLaMia}>
        Ver mi orden
      </button>
    </div>
  );
}
