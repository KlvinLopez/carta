import { Boton } from '../../compartido/componentes';
import estilos from './Salidas.module.css';

export interface PropsSalidas {
  /** Abre «Mi cuenta», también sin haber mandado nada. */
  onCerrarCuenta: () => void;
  /** Los ajustes del comensal: propina por defecto y salir de la mesa. */
  onAjustes: () => void;
}

/** Al final de «Mi mesa»: cerrar la cuenta y mis ajustes, que llevan a salir. */
export function Salidas({ onCerrarCuenta, onAjustes }: PropsSalidas) {
  return (
    <section aria-label="Mi cuenta" className={estilos.salidas}>
      <Boton ancho variante="secundario" onClick={onCerrarCuenta}>
        Cerrar mi cuenta
      </Boton>
      <Boton ancho variante="fantasma" onClick={onAjustes}>
        Mis ajustes
      </Boton>
    </section>
  );
}
