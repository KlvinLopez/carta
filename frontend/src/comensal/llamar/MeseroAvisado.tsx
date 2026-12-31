import { useSeMueveSola } from '../mesa/Pagina';
import type { ControladorOrden } from '../orden/useOrden';
import estilos from './Llamar.module.css';
import { OtraLlamadaEn } from './LlamarMesero';

/** «Mesero avisado · otra llamada en 2:56», arriba de «Mi mesa» y de «Mi cuenta» mientras dura la espera. */
export function MeseroAvisado({ controlador }: { controlador: ControladorOrden }) {
  const espera = controlador.segundosDeLlamada;
  useSeMueveSola(espera > 0); // al llegar y al irse mueve lo de abajo
  if (espera <= 0) return null;
  return (
    <p className={estilos.avisado}>
      <OtraLlamadaEn segundos={espera} />
    </p>
  );
}
