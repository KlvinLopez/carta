import { Boton } from '../../compartido/componentes';
import { estilosPantalla as e } from '../../compartido/pantalla/Pantalla';
import estilos from './Menu.module.css';

/** El pie del menú: lo que vale aunque no se esté en una mesa. */
export function PieDelMenu({ onAjustes }: { onAjustes: () => void }) {
  return (
    <footer className={`${e.pie} ${estilos.pieDelMenu}`}>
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
    </footer>
  );
}
