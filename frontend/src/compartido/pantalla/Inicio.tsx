import { EnlacesLegales } from '../../comensal/textos/EnlacesLegales';
import { usePedirTextos } from '../../comensal/textos/servicioTextos';
import { Pantalla, estilosPantalla as e } from './Pantalla';

/** Raíz del dominio. Con los textos legales publicados lleva sus enlaces (AC-49.4). */
export function Inicio() {
  usePedirTextos();
  return (
    <Pantalla>
      <div className={e.centrado}>
        <div className={e.ilustracion} aria-hidden="true">
          C
        </div>
        <h1 className={e.titulo}>Carta</h1>
        <p className={e.texto}>
          Escanea el QR de tu mesa para ver el menú y pedir con quienes te acompañan.
        </p>
      </div>
      <p className={e.pie}>Sin cuentas, sin instalar nada.</p>
      <EnlacesLegales />
    </Pantalla>
  );
}
