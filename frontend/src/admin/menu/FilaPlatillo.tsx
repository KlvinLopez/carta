import { memo, type KeyboardEvent, type PointerEvent } from 'react';

import { Chip } from '../../compartido/componentes';
import { nombreDeClave } from '../../comensal/menu/filtros';
import { Interruptor } from './Interruptor';
import c from './Menu.module.css';
import { Miniatura } from './Miniatura';
import { formatearPrecio, type Platillo } from './tipos';

export interface AccionesFila {
  alEditar: (id: string) => void;
  alDisponible: (id: string, valor: boolean) => void;
  alActivo: (id: string, valor: boolean) => void;
  alIniciarArrastre: (evento: PointerEvent<HTMLButtonElement>, id: string) => void;
  alTeclearAsa: (evento: KeyboardEvent<HTMLButtonElement>, id: string) => void;
}

const MAX_ALERGENOS = 3;

/**
 * Una fila del menú. Está memoizada: con 400 platillos, tocar un interruptor sólo repinta su fila
 * (las acciones llegan estables y `ocupado`/`abriendo`/`noAbrio`/`arrastrando` son booleanos, no objetos nuevos).
 */
export const FilaPlatillo = memo(function FilaPlatillo({
  platillo,
  ocupado,
  abriendo,
  noAbrio,
  reordenable,
  arrastrando,
  acciones,
}: {
  platillo: Platillo;
  ocupado: boolean;
  /** Se tocó «Editar» y antes hay que ver cómo quedó: lo último que se mandó no contestó. */
  abriendo: boolean;
  /** Y no se pudo ver: la hoja no se abrió. */
  noAbrio: boolean;
  reordenable: boolean;
  arrastrando: boolean;
  acciones: AccionesFila;
}) {
  const { id, nombre } = platillo;
  // Tolerante: un campo de lista ausente en la respuesta no tumba la pantalla.
  const todos = platillo.alergenos ?? [];
  const alergenos = todos.slice(0, MAX_ALERGENOS);
  const restantes = todos.length - alergenos.length;
  const clases = [c.fila, arrastrando ? c.arrastrando : '', !platillo.disponible || !platillo.activo ? c.apagada : '']
    .filter(Boolean)
    .join(' ');
  return (
    <li className={clases} data-fila="" data-id={id}>
      <div className={c.principal}>
        {reordenable && (
          <button
            type="button"
            className={c.asa}
            data-asa={id}
            aria-label={`Reordenar ${nombre}`}
            aria-describedby="ayuda-reordenar"
            onPointerDown={(ev) => acciones.alIniciarArrastre(ev, id)}
            onKeyDown={(ev) => acciones.alTeclearAsa(ev, id)}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" className={c.iconoAsa}>
              <circle cx="9" cy="6" r="1.6" />
              <circle cx="15" cy="6" r="1.6" />
              <circle cx="9" cy="12" r="1.6" />
              <circle cx="15" cy="12" r="1.6" />
              <circle cx="9" cy="18" r="1.6" />
              <circle cx="15" cy="18" r="1.6" />
            </svg>
          </button>
        )}
        <Miniatura platillo={platillo} />
        <div className={c.cuerpo}>
          {/* Cubre el nombre, el precio y las etiquetas sin tenerlos dentro: su nombre es «Editar <platillo>» (T-4.69). */}
          <button
            type="button"
            className={c.editar}
            data-cubre=""
            aria-label={`Editar ${nombre}`}
            aria-describedby={`precio-${id} etiquetas-${id}`}
            aria-busy={abriendo || undefined}
            title={nombre}
            onClick={(ev) => {
              // En un iPhone tocar un botón no le da el foco: sin esto se quedaría en el buscador, y la hoja que espera no se abriría.
              ev.currentTarget.focus({ preventScroll: true });
              acciones.alEditar(id);
            }}
          />
          <span className={c.nombre}>{nombre}</span>
          <span id={`precio-${id}`} className={c.precio}>{formatearPrecio(platillo.precio)}</span>
          {(abriendo || noAbrio) && (
            <span className={c.abriendo} role="status">
              {abriendo ? 'Abriendo…' : 'No pudimos abrirlo. Revisa tu conexión y toca otra vez.'}
            </span>
          )}
          {(alergenos.length > 0 || !platillo.disponible) && (
            <span id={`etiquetas-${id}`} className={c.etiquetas}>
              {!platillo.disponible && <Chip tono="error">Agotado</Chip>}
              {alergenos.map((a) => (
                <Chip key={a}>{nombreDeClave(a)}</Chip>
              ))}
              {restantes > 0 && <Chip>+{restantes}</Chip>}
            </span>
          )}
        </div>
      </div>
      <div className={c.controles}>
        <Interruptor
          etiqueta="Disponible"
          platillo={nombre}
          activo={platillo.disponible}
          ocupado={ocupado}
          alCambiar={(valor) => acciones.alDisponible(id, valor)}
        />
        <Interruptor
          etiqueta="Activo"
          platillo={nombre}
          activo={platillo.activo}
          ocupado={ocupado}
          alCambiar={(valor) => acciones.alActivo(id, valor)}
        />
      </div>
    </li>
  );
});
