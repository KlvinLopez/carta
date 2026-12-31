import { memo, useId, useLayoutEffect, useRef } from 'react';

import { Chip, Tarjeta } from '../../compartido/componentes';
import { nombreDeClave } from './filtros';
import { ImagenPlatillo } from './ImagenPlatillo';
import estilos from './Menu.module.css';
import { PorPreguntar } from './PorPreguntar';
import { formatearPrecio } from './precio';
import type { PlatilloPublico } from './servicioMenu';

export interface PropsTarjetaPlatillo {
  platillo: PlatilloPublico;
  /** `fila` en la lista; `destacado` en el «Top 3 del chef». */
  variante?: 'fila' | 'destacado';
  /**
   * Abre el platillo (`/m/<codigo>/platillo/<id>`). Sin esta función la tarjeta es sólo lectura. Un
   * platillo agotado nunca se abre, aunque se pase.
   */
  onAbrir?: (id: string) => void;
  /** Cae en la primera pantalla: su foto va `eager` y con `fetchpriority="high"`. */
  prioridad?: boolean;
  /** Con un filtro de alérgeno puesto, con qué palabras habla el texto de él sin que esté marcado (AC-47.3). */
  porPreguntar?: string[];
  /** Cuántos llevo, con lo que va en camino (AC-50.1); sólo importa con `onMas`. */
  enOrden?: number;
  /** «+» y «−» de la fila. Sin ellas (no se puede pedir, o es el «Top 3») no hay control. */
  onMas?: (id: string, precio: number) => void;
  onMenos?: (id: string, precio: number) => void;
}

/** El «+» o el «−» dentro de su círculo, con el trazo de la maqueta. */
function Signo({ trazo }: { trazo: string }) {
  return (
    <i aria-hidden="true">
      <svg viewBox="0 0 24 24" width="20" height="20" focusable="false">
        <path d={trazo} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
      </svg>
    </i>
  );
}

/** Un platillo: foto o ilustración, nombre, descripción, precio (DM Sans SemiBold) y etiquetas. */
export const TarjetaPlatillo = memo(function TarjetaPlatillo({ platillo, variante = 'fila', onAbrir, prioridad = false, porPreguntar = [], enOrden = 0, onMas, onMenos }: PropsTarjetaPlatillo) {
  const agotado = !platillo.disponible;
  const abrir = !agotado && onAbrir ? () => onAbrir(platillo.id) : undefined;
  const id = useId();
  const refMas = useRef<HTMLButtonElement>(null);
  const refMenos = useRef<HTMLButtonElement>(null);
  // Con el último se va el «−»: si tenía el foco, pasa al «+». Se mira al pintar, cuando el botón todavía está.
  const perderaElFoco = enOrden === 0 && refMenos.current !== null && document.activeElement === refMenos.current;
  useLayoutEffect(() => {
    if (perderaElFoco) refMas.current?.focus({ preventScroll: true });
  });
  const sePide = !agotado && variante === 'fila';
  const conControl = sePide && onMas !== undefined;
  const conAlergenos = platillo.alergenos.length > 0 && variante === 'fila';
  // Lo que se oye al llegar al botón «Ver <platillo>»: la descripción, el precio con sus etiquetas, los alérgenos y por
  // qué palabra hay que preguntar.
  const etiquetas = platillo.etiquetas.slice(0, 3).map((e) => (
    <Chip key={e} tono="exito">
      {nombreDeClave(e)}
    </Chip>
  ));
  // En una fila van debajo del precio: a su derecha va el «+» (como en la maqueta), y así la tarjeta mide lo mismo con él o sin él.
  const etiquetasAbajo = variante === 'fila' && etiquetas.length > 0;
  const descripcion = [platillo.descripcion && `${id}d`, `${id}p`, etiquetasAbajo && `${id}e`, conAlergenos && `${id}a`, porPreguntar.length > 0 && `${id}q`].filter(Boolean).join(' ');
  const cuerpo = (
    <div className={`${estilos.platillo} ${variante === 'destacado' ? estilos.platilloDestacado : ''}`} data-agotado={agotado ? 'si' : 'no'}>
      <ImagenPlatillo platillo={platillo} proporcion={variante === 'destacado' ? 'ancha' : 'cuadrada'} prioridad={prioridad} />
      <div className={estilos.platilloTexto}>
        <h3 className={estilos.platilloNombre}>{platillo.nombre}</h3>
        {platillo.descripcion && (
          <p id={`${id}d`} className={estilos.platilloDescripcion}>
            {platillo.descripcion}
          </p>
        )}
        <div className={`${estilos.platilloPie} ${variante === 'fila' ? estilos.pieDeFila : ''}`}>
          <span id={`${id}p`} className={estilos.platilloDatos}>
            <span className={estilos.precio}>{formatearPrecio(platillo.precio)}</span>
            {agotado && <Chip>Agotado hoy</Chip>}
            {!etiquetasAbajo && etiquetas}
          </span>
          {/* Va encima del botón que abre el platillo, no dentro: son hermanos (T-2.5, T-4.88). */}
          {conControl &&
            (porPreguntar.length > 0 ? (
              // AC-50.2: con algo que preguntar por un alérgeno que se evita, no se agrega de un toque.
              <div className={estilos.contador}>
                <button type="button" className={estilos.ver} aria-label={`Ver ${platillo.nombre}: hay algo que preguntar`} onClick={() => onAbrir?.(platillo.id)}>
                  Ver
                </button>
              </div>
            ) : (
              <div className={estilos.contador} role="group" aria-label={platillo.nombre}>
                {enOrden > 0 ? (
                  <button
                    ref={refMenos}
                    type="button"
                    className={estilos.contadorBoton}
                    aria-label={`Quitar uno de ${platillo.nombre}`}
                    onClick={() => onMenos?.(platillo.id, Number(platillo.precio))}
                  >
                    <Signo trazo="M5 12h14" />
                  </button>
                ) : (
                  // El hueco del «−»: la tarjeta mide lo mismo con «+» que con «− 1 +».
                  <span className={estilos.contadorHueco} aria-hidden="true" />
                )}
                <span className={estilos.contadorNumero} aria-live="polite">
                  {enOrden > 0 ? enOrden : ''}
                </span>
                <button ref={refMas} type="button" className={`${estilos.contadorBoton} ${enOrden > 0 ? estilos.lleva : ''}`} aria-label={`Agregar ${platillo.nombre}`} onClick={() => onMas(platillo.id, Number(platillo.precio))}>
                  <Signo trazo="M12 5v14M5 12h14" />
                </button>
              </div>
            ))}
          {/* Sin «+» (orden confirmada, cuenta cerrada) su sitio se queda: la lista no se mueve bajo el dedo. */}
          {sePide && !conControl && <span className={estilos.contadorSinUso} aria-hidden="true" />}
          {etiquetasAbajo && (
            <span id={`${id}e`} className={estilos.platilloEtiquetas}>
              {etiquetas}
            </span>
          )}
        </div>
        {conAlergenos && (
          <p id={`${id}a`} className={estilos.alergenosDelPlatillo}>
            {`Contiene: ${platillo.alergenos.map(nombreDeClave).join(', ')}`}
            <span>. De los demás, pregunta.</span>
          </p>
        )}
      </div>
      <PorPreguntar id={`${id}q`} frases={porPreguntar} />
    </div>
  );
  return (
    <Tarjeta ajustada accion={abrir && { nombre: `Ver ${platillo.nombre}`, alTocar: abrir, descripcion }} className={estilos.tarjetaPlatillo} data-platillo={platillo.id}>
      {cuerpo}
    </Tarjeta>
  );
});
