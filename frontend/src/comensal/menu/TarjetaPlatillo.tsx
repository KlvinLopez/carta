import { memo, useId } from 'react';

import { Chip, Tarjeta } from '../../compartido/componentes';
import { nombreDeClave } from './filtros';
import { ImagenPlatillo } from './ImagenPlatillo';
import estilos from './Menu.module.css';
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
  /** Con un filtro de alérgeno puesto, las palabras del texto que lo nombran sin que esté marcado (AC-47.3). */
  porPreguntar?: string[];
}

/** Un platillo: foto o ilustración, nombre, descripción, precio (DM Sans SemiBold) y etiquetas. */
export const TarjetaPlatillo = memo(function TarjetaPlatillo({ platillo, variante = 'fila', onAbrir, prioridad = false, porPreguntar = [] }: PropsTarjetaPlatillo) {
  const agotado = !platillo.disponible;
  const abrir = !agotado && onAbrir ? () => onAbrir(platillo.id) : undefined;
  const id = useId();
  const conAlergenos = platillo.alergenos.length > 0 && variante === 'fila';
  // Lo que se oye al llegar al botón «Ver <platillo>»: la descripción, el precio con sus etiquetas, los alérgenos y por
  // qué palabra hay que preguntar.
  const descripcion = [platillo.descripcion && `${id}d`, `${id}p`, conAlergenos && `${id}a`, porPreguntar.length > 0 && `${id}q`].filter(Boolean).join(' ');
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
        <div id={`${id}p`} className={estilos.platilloPie}>
          <span className={estilos.precio}>{formatearPrecio(platillo.precio)}</span>
          {agotado && <Chip>Agotado hoy</Chip>}
          {platillo.etiquetas.slice(0, 3).map((e) => (
            <Chip key={e} tono="exito">
              {nombreDeClave(e)}
            </Chip>
          ))}
        </div>
        {conAlergenos && (
          <p id={`${id}a`} className={estilos.alergenosDelPlatillo}>
            {`Contiene: ${platillo.alergenos.map(nombreDeClave).join(', ')}`}
            <span>. De los demás, pregunta.</span>
          </p>
        )}
        {porPreguntar.length > 0 && (
          <div id={`${id}q`} className={estilos.porPreguntar}>
            {porPreguntar.map((palabra) => (
              <p key={palabra}>{`Dice "${palabra}": pregunta`}</p>
            ))}
          </div>
        )}
      </div>
    </div>
  );
  return (
    <Tarjeta ajustada accion={abrir && { nombre: `Ver ${platillo.nombre}`, alTocar: abrir, descripcion }} className={estilos.tarjetaPlatillo} data-platillo={platillo.id}>
      {cuerpo}
    </Tarjeta>
  );
});
