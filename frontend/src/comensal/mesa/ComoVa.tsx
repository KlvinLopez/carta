import { useEffect, useRef } from "react";

import { Boton, Ilustracion, Rebota } from "../../compartido/componentes";
import type { Partida } from "../cuenta/servicioCuenta";
import type { SesionEstado } from "../entrada/servicio";
import type { DelMenu } from "../menu/delMenu";
import { etiquetaDeComanda, pesos } from "../orden/textos";
import type { ControladorOrden } from "../orden/useOrden";
import estilos from "./ComoVa.module.css";
import { perdioElFoco } from "./foco";
import { useSeMueveSola } from "./Pagina";

export interface PropsComoVa {
  controlador: ControladorOrden;
  estado: SesionEstado | null;
  /** Las partidas de mi cuenta, para decir debajo de cada ronda qué pedí en ella (AC-12.7); sin leer aún, no hay renglones. */
  partidas?: Partida[];
  /** Lleva al menú para pedir otra ronda. */
  onPedir: () => void;
  /** Los usarán lo pedido con su foto y «Comida entregada», que ofrece cerrar la cuenta (T-4.152). */
  delMenu: DelMenu;
  /** Abre «Mi cuenta»: para cerrarla o, ya cerrada, para verla. */
  onCerrarCuenta: () => void;
  /** Puede cerrarse con la página a la vista: la respuesta que tardó. Ya no se pide: en lugar de «Pedir otra vez», lo dice. */
  cuentaCerrada?: boolean;
}

/**
 * En qué va lo que ya salió: las rondas de la mesa y, sin nada mío por confirmar, «Pedir otra vez». Se monta siempre, también
 * sin rondas: así la primera que llega cuenta como algo que se movió solo.
 */
export function ComoVa({ controlador, estado, partidas, onPedir, onCerrarCuenta, cuentaCerrada = false }: PropsComoVa) {
  const comandas = estado?.comandas ?? [];
  const mias = partidas?.filter((p) => p.pidio === estado?.yo) ?? [];
  const conOrden = controlador.orden?.estado === "armando" || controlador.orden?.estado === "confirmada";
  useSeMueveSola(estado ? JSON.stringify([comandas.map((c) => [c.id, c.estado]), mias.filter((p) => p.ronda != null).map((p) => [p.item_id, p.estado])]) : undefined);
  useSeMueveSola(cuentaCerrada);
  const yaSalio = cuentaCerrada || (comandas.length > 0 && !conOrden);
  // Al salir la ronda o cerrarse la cuenta se van la orden y el botón que tenía el foco: pasa aquí, que lo anuncia.
  const refSalio = useRef<HTMLElement>(null);
  const teniaOrden = useRef(conOrden);
  useEffect(() => {
    if (conOrden) teniaOrden.current = true;
    if (!yaSalio) return; // la orden ya se mandó y la comanda aún no llega: se espera a que haya dónde ponerlo
    if (teniaOrden.current && perdioElFoco()) refSalio.current?.focus();
    teniaOrden.current = false;
  }, [conOrden, yaSalio]);
  return (
    <>
      {yaSalio && (
        <section aria-label={cuentaCerrada ? "Mi cuenta" : "Mi orden"} className={estilos.seccion} ref={refSalio} tabIndex={-1}>
          <p className={estilos.salio}>{cuentaCerrada ? "Tu cuenta está cerrada." : "Tu ronda ya salió. ¿Quieres algo más?"}</p>
          <Boton ancho onClick={cuentaCerrada ? onCerrarCuenta : onPedir}>
            {cuentaCerrada ? "Mi cuenta" : "Pedir otra vez"}
          </Boton>
        </section>
      )}
      {comandas.length > 0 && <EstadoRonda comandas={comandas} mias={mias} />}
    </>
  );
}

function EstadoRonda({
  comandas,
  mias,
}: {
  comandas: NonNullable<SesionEstado["comandas"]>;
  /** Las partidas que pidió esta persona, de todas las rondas. */
  mias: Partida[];
}) {
  return (
    // `aria-atomic` sólo en el renglón de cada ronda: al cambiar se lee «Ronda 1: Servida», no todo lo pedido.
    <section aria-label="Las rondas de la mesa" className={estilos.seccion} role="status" aria-atomic="false">
      <ul className={estilos.rondas}>
        {comandas.map((c) => (
          <li key={c.id} className={estilos.ronda} data-estado={c.estado}>
            <span className={estilos.rondaIlustracion} aria-hidden="true">
              <Ilustracion
                clave={
                  c.estado === "servida"
                    ? "postres"
                    : c.estado === "atendida"
                      ? "sopas"
                      : "entradas"
                }
              />
            </span>
            <span aria-atomic="true">
              Ronda {c.secuencia}:{" "}
              <Rebota como="strong" valor={c.estado}>
                {etiquetaDeComanda(c.estado)}
              </Rebota>
            </span>
            {/* «En preparación»: brillo indeterminado. Sin porcentaje: no hay dato de avance real. */}
            {c.estado === "atendida" && <span className={estilos.preparando} aria-hidden="true" />}
            <LoPedido ronda={c.secuencia} partidas={mias.filter((p) => p.ronda === c.secuencia)} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * Lo que pedí en una ronda (AC-12.7): cantidad, nombre, precio y lo que suma. Lo cancelado se dice y no suma; sin partidas
 * (no pedí, o aún no se leen) no se pinta nada, tampoco un $0. Los importes son los del servidor, en centavos.
 */
function LoPedido({ ronda, partidas }: { ronda: number; partidas: Partida[] }) {
  if (partidas.length === 0) return null;
  const vigentes = partidas.filter((p) => p.estado === "vigente");
  const suma = vigentes.reduce((t, p) => t + p.subtotal_centavos, 0);
  return (
    <ul className={estilos.pedido} aria-label={`Lo que pediste en la ronda ${ronda}`}>
      {partidas.map((p) => (
        // Lo cancelado, tachado y en gris como en «Mi cuenta».
        <li key={p.item_id} className={p.estado === "vigente" ? estilos.fila : `${estilos.fila} ${estilos.cancelada}`}>
          <span className={estilos.pedidoNombre}>
            {p.cantidad} × {p.nombre}
            {p.estado !== "vigente" && (
              <>
                {" "}
                <span className={estilos.nota}>(cancelado por el personal)</span>
              </>
            )}
          </span>
          <span className={estilos.pedidoImporte}>{p.estado === "vigente" ? pesos(p.subtotal_centavos / 100) : "no se cobra"}</span>
        </li>
      ))}
      {vigentes.length > 0 && (
        <li className={estilos.fila}>
          <span className={estilos.pedidoNombre}>Lo tuyo</span>
          <strong className={estilos.pedidoImporte}>{pesos(suma / 100)}</strong>
        </li>
      )}
    </ul>
  );
}
