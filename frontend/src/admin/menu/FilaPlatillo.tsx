import { memo, useRef, type KeyboardEvent, type PointerEvent } from 'react';

import { Chip } from '../../compartido/componentes';
import { nombreDeClave } from '../../comensal/menu/filtros';
import { Interruptor } from './Interruptor';
import c from './Menu.module.css';
import { Miniatura } from './Miniatura';
import { AvisoDelPlatillo } from './SinComprobar';
import { formatearPrecio, type Platillo } from './tipos';
import { useFocoAlIrse } from './useFocoAlIrse';
import type { Nota } from './useInterruptores';

export interface AccionesFila {
  alEditar: (id: string) => void;
  alDisponible: (id: string, valor: boolean, conDedo: boolean) => void;
  alActivo: (id: string, valor: boolean, conDedo: boolean) => void;
  /** Lee cómo quedó lo que dice su nota. */
  alReintentar: (id: string) => Promise<unknown>;
  alCerrarNota: (id: string, texto: string) => void;
  alIniciarArrastre: (evento: PointerEvent<HTMLButtonElement>, id: string) => void;
  alTeclearAsa: (evento: KeyboardEvent<HTMLButtonElement>, id: string) => void;
}

const MAX_ALERGENOS = 3;

/**
 * Una fila del menú. Está memoizada: con 400 platillos, tocar un interruptor sólo repinta su fila
 * (las acciones y la nota llegan estables, y lo demás son booleanos, no objetos nuevos).
 */
export const FilaPlatillo = memo(function FilaPlatillo({
  platillo,
  guardandoDisponible,
  guardandoActivo,
  nota,
  abriendo,
  noAbrio,
  reordenable,
  arrastrando,
  acciones,
}: {
  platillo: Platillo;
  /** Lo que se tocó sale o se está leyendo: todavía no consta. Aceptan otro toque (AC-47.21). */
  guardandoDisponible: boolean;
  guardandoActivo: boolean;
  /** Uno de sus interruptores no quedó como se tocó, o no se sabe. */
  nota: Nota | undefined;
  /** Se tocó «Editar» y antes hay que ver cómo quedó: lo último que se mandó no contestó. */
  abriendo: boolean;
  /** Y no se pudo ver: la hoja no se abrió. */
  noAbrio: boolean;
  reordenable: boolean;
  arrastrando: boolean;
  acciones: AccionesFila;
}) {
  const { id, nombre } = platillo;
  const refControles = useRef<HTMLDivElement>(null);
  const foco = useFocoAlIrse(() => refControles.current?.querySelector<HTMLElement>('[role="switch"]'));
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
      <div ref={refControles} className={c.controles}>
        <Interruptor
          etiqueta="Disponible"
          platillo={nombre}
          activo={platillo.disponible}
          enCamino={guardandoDisponible}
          alCambiar={(valor, conDedo) => acciones.alDisponible(id, valor, conDedo)}
        />
        <Interruptor
          etiqueta="Activo"
          platillo={nombre}
          activo={platillo.activo}
          enCamino={guardandoActivo}
          alCambiar={(valor, conDedo) => acciones.alActivo(id, valor, conDedo)}
        />
      </div>
      {nota && (
        <div className={c.nota} {...foco}>
          <AvisoDelPlatillo nombre={nombre} nota={nota} alReintentar={() => acciones.alReintentar(id)} alCerrar={() => acciones.alCerrarNota(id, nota.texto)} />
        </div>
      )}
    </li>
  );
});
