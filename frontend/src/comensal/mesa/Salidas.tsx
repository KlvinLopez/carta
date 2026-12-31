import { Boton } from '../../compartido/componentes';
import estilos from './Salidas.module.css';

export interface PropsSalidas {
  /** Abre «Mi cuenta», también sin haber mandado nada. */
  onCerrarCuenta: () => void;
  /** Los ajustes del comensal: propina por defecto y salir de la mesa. */
  onAjustes: () => void;
}

/** Al final de «Mi mesa»: cerrar la cuenta y mis ajustes, que llevan a salir. Ya cerrada, lo dice `ComoVa`. */
export function Salidas({ onCerrarCuenta, onAjustes, cuentaCerrada }: PropsSalidas & { cuentaCerrada: boolean }) {
  return (
    <section aria-label={cuentaCerrada ? 'Mis ajustes' : 'Mi cuenta'} className={estilos.salidas}>
      {!cuentaCerrada && (
        <Boton ancho variante="secundario" onClick={onCerrarCuenta}>
          Cerrar mi cuenta
        </Boton>
      )}
      <Boton ancho variante="fantasma" onClick={onAjustes}>
        Mis ajustes
      </Boton>
    </section>
  );
}
