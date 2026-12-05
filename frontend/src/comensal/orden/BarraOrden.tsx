import estilos from "./Orden.module.css";
import { pesos } from "./textos";
import type { ControladorOrden } from "./useOrden";

/** Barra fija abajo: cuántos platillos van en mi orden y su subtotal; abre la hoja «Mi orden». */
export function BarraOrden({
  controlador,
  onAbrir,
}: {
  controlador: ControladorOrden;
  onAbrir: () => void;
}) {
  const { cantidad, orden } = controlador;
  const texto =
    cantidad > 0 && orden
      ? `Mi orden · ${cantidad} · ${pesos(orden.subtotal)}`
      : "Mi orden";
  return (
    <>
      {/* Reserva el alto de la barra para que el último platillo no quede tapado. */}
      <div className={estilos.espaciador} aria-hidden="true" />
      <div className={estilos.barra}>
        <button type="button" className={estilos.barraBoton} onClick={onAbrir}>
          {texto}
        </button>
      </div>
    </>
  );
}
