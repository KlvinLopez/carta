import type { MutableRefObject, Ref } from "react";

import { Rebota } from "../../compartido/componentes";
import estilos from "../menu/Barra.module.css";
import { pesos } from "./textos";
import type { ControladorOrden } from "./useOrden";

/** Barra fija abajo: cuántos platillos van en mi orden y su subtotal; abre «Mi mesa». */
export function BarraOrden({
  controlador,
  onAbrir,
  memoria,
  refBoton,
}: {
  controlador: ControladorOrden;
  onAbrir: () => void;
  /** Lo último que dijo la barra: no existe mientras se ve un platillo, y al volver el número rebota si cambió. */
  memoria?: MutableRefObject<unknown>;
  refBoton?: Ref<HTMLButtonElement>;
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
        <button ref={refBoton} type="button" className={estilos.botonAncho} onClick={onAbrir}>
          <Rebota valor={orden ? texto : undefined} memoria={memoria}>{texto}</Rebota>
        </button>
      </div>
    </>
  );
}
