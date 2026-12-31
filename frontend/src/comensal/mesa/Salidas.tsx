import { Boton } from '../../compartido/componentes';
import type { Partida } from '../cuenta/servicioCuenta';
import { yaSalioAlgoMio } from '../llamar/yaSalio';
import { useSeMueveSola } from './Pagina';
import estilos from './Salidas.module.css';

export interface PropsSalidas {
  /** Abre «Mi cuenta», también sin haber mandado nada. */
  onCerrarCuenta: () => void;
  /** Los ajustes del comensal: propina por defecto y salir de la mesa. */
  onAjustes: () => void;
}

/**
 * Al final de «Mi mesa»: mis ajustes, que llevan a salir, y «Cerrar mi cuenta» para quien se quiere ir sin que haya salido nada
 * suyo; con algo ya enviado está en la campana (B67) y, entregada la comida, también en el pie de la página (T-4.152). Ya
 * cerrada, lo dice `ComoVa`.
 */
export function Salidas({ onCerrarCuenta, onAjustes, cuentaCerrada, partidas }: PropsSalidas & { cuentaCerrada: boolean; partidas?: Partida[] }) {
  const cerrarAqui = !cuentaCerrada && !yaSalioAlgoMio(partidas);
  useSeMueveSola(cerrarAqui); // la cuenta se lee sola: el botón puede irse o volver bajo el dedo
  return (
    <section aria-label={cerrarAqui ? 'Mi cuenta' : 'Mis ajustes'} className={estilos.salidas}>
      {cerrarAqui && (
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
