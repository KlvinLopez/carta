import { numeroParaMarcar } from '../../compartido/telefono';
import type { MenuPublico } from './servicioMenu';
import estilos from './QuienVende.module.css';

/**
 * Dentro del pie del menú (`PieDelMenu`), quién vende (T-4.110, AC-48.10): nombre, domicilio y teléfono, como los escribió el dueño. Sin
 * ninguno de los dos no se enseña nada; un menú guardado de antes no los trae. `tel:` sólo lleva cifras y un «+»
 * (`numeroParaMarcar`): un teléfono guardado antes que no se pueda marcar se lee, pero no es enlace.
 */
export function QuienVende({ restaurante }: { restaurante: MenuPublico['restaurante'] }) {
  const domicilio = restaurante.direccion?.trim();
  const telefono = restaurante.telefono?.trim();
  if (!domicilio && !telefono) return null;
  const marca = telefono ? numeroParaMarcar(telefono) : null;
  return (
    <div className={estilos.quienVende} data-quien-vende>
      <p className={estilos.nombre}>{restaurante.nombre}</p>
      {domicilio && <address className={estilos.domicilio}>{domicilio}</address>}
      {telefono &&
        (marca ? (
          <a href={`tel:${marca}`} className={estilos.llamar}>
            {telefono}
          </a>
        ) : (
          <p className={estilos.telefono}>{telefono}</p>
        ))}
    </div>
  );
}
