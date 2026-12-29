import { Boton } from '../../compartido/componentes';
import { estilosPantalla as e } from '../../compartido/pantalla/Pantalla';
import { EnlacesLegales } from '../textos/EnlacesLegales';
import estilos from './Menu.module.css';
import { QuienVende } from './QuienVende';
import type { MenuPublico } from './servicioMenu';

/** El pie del menú: lo que vale aunque no se esté en una mesa. Quién vende (AC-48.10) después «Mis ajustes» (AC-48.9) y, publicados, los textos legales (AC-49.4). */
export function PieDelMenu({ restaurante, onAjustes }: { restaurante: MenuPublico['restaurante']; onAjustes?: () => void }) {
  return (
    <footer className={`${e.pie} ${estilos.pieDelMenu}`}>
      <QuienVende restaurante={restaurante} />
      {onAjustes && (
        <Boton
          variante="fantasma"
          compacto
          onClick={(ev) => {
            // Safari no le da el foco a un botón al tocarlo: sin esto, al cerrar la hoja el foco volvería al título y el
            // menú saltaría arriba.
            ev.currentTarget.focus({ preventScroll: true });
            onAjustes();
          }}
        >
          Mis ajustes
        </Boton>
      )}
      <EnlacesLegales />
    </footer>
  );
}
