import type { ReactNode } from 'react';

import { Ilustracion } from '../../compartido/componentes';
import type { DelMenu } from '../menu/delMenu';
import { ImagenPlatillo } from '../menu/ImagenPlatillo';
import estilos from './Orden.module.css';
import { pesos } from './textos';

export interface PropsRenglon {
  nombre: string;
  cantidad: number;
  platilloId: string;
  /** La foto o el dibujo que el teléfono ya tiene; de un platillo que ya no está en el menú, el dibujo de siempre. */
  delMenu: DelMenu;
  /** Sin él (la orden de otra persona no lo trae) el renglón no lo enseña. */
  precio?: number;
  nota?: string | null;
  /** Debajo de la nota: que no cabe o que no se guardó. */
  aviso?: ReactNode;
  /** Tocar el renglón abre el platillo (AC-09.1). */
  onAbrir?: (platilloId: string) => void;
  children?: ReactNode;
}

/** Un platillo de una orden: su foto, su nombre, lo que cuesta y la nota escrita, que se lee siempre. */
export function Renglon({ nombre, cantidad, platilloId, delMenu, precio, nota, aviso, onAbrir, children }: PropsRenglon) {
  const platillo = delMenu(platilloId);
  const visible = cantidad > 1 ? `${cantidad} × ${nombre}` : nombre;
  return (
    <li className={estilos.item}>
      <div className={estilos.arriba}>
        <span className={estilos.mini} aria-hidden="true">
          {platillo ? <ImagenPlatillo platillo={platillo} proporcion="cuadrada" /> : <Ilustracion clave="general" />}
        </span>
        <div className={estilos.texto}>
          {onAbrir ? (
            <button type="button" data-cubre className={estilos.nombre} aria-label={`${cantidad} × ${nombre}: ver el platillo`} onClick={() => onAbrir(platilloId)}>
              {visible}
            </button>
          ) : (
            <span className={estilos.nombre}>{visible}</span>
          )}
          {nota ? <p className={estilos.nota}>«{nota}»</p> : null}
          {aviso}
        </div>
        {precio !== undefined && <span className={estilos.precio}>{pesos(precio)}</span>}
      </div>
      {children}
    </li>
  );
}
