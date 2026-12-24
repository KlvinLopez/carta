import { Boton } from '../../compartido/componentes';
import c from '../gestion/Gestion.module.css';
import { Interruptor } from '../menu/Interruptor';
import type { ServicioCapitanLibera } from './capitanLibera';
import { useCapitanLibera } from './useCapitanLibera';

export const TITULO_PERMISO = 'El capitán puede liberar mesas con consumo sin cobrar';

/**
 * El interruptor del dueño dentro de Personal (AC-36.8, T-4.46). Como los aparatos, se pinta sólo si el servidor
 * responde: a un gerente no le aparece.
 */
export function SeccionCapitan({ servicio, rid, hayCapitan }: { servicio: ServicioCapitanLibera; rid: string; hayCapitan: boolean }) {
  const { estado, guardando, aviso, guardar, reintentar } = useCapitanLibera(servicio, rid);
  if (estado.tipo === 'cargando' || estado.tipo === 'oculto') return null;
  return (
    <section aria-label="Permiso del capitán" className={c.seccionAparatos}>
      <h2 className={c.subtitulo}>Permiso del capitán</h2>
      {estado.tipo === 'error' ? (
        <div className={c.aviso} role="alert">
          <span>{estado.mensaje}</span>
          <Boton compacto variante="secundario" disabled={guardando} onClick={reintentar}>
            Comprobar
          </Boton>
        </div>
      ) : (
        <div className={c.tarjeta}>
          <Interruptor etiqueta={TITULO_PERMISO} activo={estado.activo} ocupado={guardando} alCambiar={(v) => void guardar(v)} className={c.permiso} />
          <p className={c.ayuda}>Encendido, un capitán puede dejar libre una mesa que todavía debe. Un mesero no puede.</p>
          <p className={c.ayuda}>Arriba de tu Menú ves las que se liberaron sin cobrar en los últimos 30 días, y quién lo hizo.</p>
          {!hayCapitan && <p className={c.ayuda}>Hoy no tienes ningún capitán activo: valdrá para quien sea capitán después.</p>}
        </div>
      )}
      {aviso && (
        <div className={c.aviso} role="alert">
          <span>{aviso}</span>
        </div>
      )}
    </section>
  );
}
