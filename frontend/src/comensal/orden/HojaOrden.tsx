import { useEffect, useId, useRef, useState } from "react";

import {
  Avatar,
  Boton,
  HojaInferior,
  Ilustracion,
} from "../../compartido/componentes";
import type { SesionEstado } from "../entrada/servicio";
import estilos from "./Orden.module.css";
import type { AvisoOrden, ControladorOrden } from "./useOrden";
import { etiquetaDeComanda, pesos } from "./textos";

export const MAX_NOTA = 140;
/** Un estado que el teléfono no conoce (retirado, flotante, otro nuevo) no se pinta como comensal. */
const ESTADOS_EN_LA_MESA: string[] = ["armando", "listo", "cuenta_cerrada", "pagada", "flotante"];

export interface PropsHojaOrden {
  abierta: boolean;
  onCerrar: () => void;
  controlador: ControladorOrden;
  estado: SesionEstado | null;
  /** Lleva al menú para pedir otra ronda. */
  onPedir: () => void;
  /** Abre el detalle de un platillo de la orden de otro (modo consulta, AC-09.1). */
  onAbrirPlatillo?: (platilloId: string) => void;
}

function textoDeAviso(a: AvisoOrden): string {
  switch (a.tipo) {
    case "sin_conexion":
      return "Sin conexión. Tu orden está guardada en este teléfono; inténtalo de nuevo cuando vuelva la red.";
    case "limite":
      return "Vamos un poco rápido. Espera unos segundos e inténtalo de nuevo.";
    case "bloqueada":
      return "Tu orden ya no se puede cambiar.";
    case "cuenta_cerrada":
      return "La cuenta de la mesa ya se cerró: no se pueden pedir más platillos.";
    case "no_disponible":
      return "Ese platillo ya no está disponible hoy.";
    case "credencial":
      return "Tu lugar en la mesa venció. Vuelve a escanear el código de la mesa.";
    case "vacia":
      return "Agrega al menos un platillo antes de confirmar tu orden.";
    case "precio":
      return (
        a.cambios
          .map(
            (c) =>
              `${c.nombre} cambió de ${pesos(c.antes)} a ${pesos(c.ahora)}.`,
          )
          .join(" ") + " Revisa tu orden antes de confirmar."
      );
    default:
      return "No pudimos completar la acción. Inténtalo de nuevo.";
  }
}

/** Hoja «Mi orden»: la mesa (quién está listo, la orden de cada quien en consulta), mi orden y la ronda en curso. */
export function HojaOrden({
  abierta,
  onCerrar,
  controlador,
  estado,
  onPedir,
  onAbrirPlatillo,
}: PropsHojaOrden) {
  const { orden, aviso } = controlador;
  const armando = orden?.estado === "armando";
  const confirmada = orden?.estado === "confirmada";
  const comandas = estado?.comandas ?? [];
  const ultima = comandas.length > 0 ? comandas[comandas.length - 1]! : null;
  // Al confirmar o deshacer desaparece el botón que tenía el foco: pasa a la sección de mi orden, que anuncia el cambio.
  const refOrden = useRef<HTMLElement>(null);
  const estadoPrevio = useRef(orden?.estado);
  useEffect(() => {
    const cambio = estadoPrevio.current !== orden?.estado;
    estadoPrevio.current = orden?.estado;
    const foco = document.activeElement;
    if (cambio && abierta && (!foco || foco === document.body || !foco.isConnected)) refOrden.current?.focus();
  }, [orden?.estado, abierta]);
  return (
    <HojaInferior
      abierta={abierta}
      onCerrar={onCerrar}
      titulo="Mi orden"
      etiquetaCerrar="Cerrar mi orden"
    >
      <div className={estilos.hoja}>
        {aviso && (
          <p className={estilos.aviso} role="alert" data-tipo={aviso.tipo}>
            {textoDeAviso(aviso)}
          </p>
        )}

        {estado && <SesionGrupal estado={estado} onAbrirPlatillo={onAbrirPlatillo} />}

        {(armando || confirmada) && orden ? (
          <section aria-label="Mi orden" className={estilos.seccion} ref={refOrden} tabIndex={-1}>
            <ul className={estilos.items}>
              {orden.items.map((i) => (
                <FilaItem
                  key={i.id}
                  item={i}
                  editable={armando}
                  controlador={controlador}
                />
              ))}
            </ul>
            {orden.items.length === 0 && (
              <p className={estilos.vacio}>
                Todavía no has agregado nada. Elige un platillo del menú.
              </p>
            )}
            <p className={estilos.subtotal}>
              <span>Subtotal</span>
              <strong data-testid="subtotal">{pesos(orden.subtotal)}</strong>
            </p>
            {armando ? (
              <Boton
                ancho
                onClick={() => void controlador.confirmar()}
                disabled={controlador.ocupado}
              >
                Confirmar mi orden
              </Boton>
            ) : (
              <>
                <p className={estilos.estado} role="status">
                  Tu orden está confirmada. Esperamos a los demás para enviarla
                  al mesero.
                </p>
                {/* AC-11.3: mientras no salga la comanda, se puede deshacer. */}
                <Boton
                  ancho
                  variante="secundario"
                  onClick={() => void controlador.deshacer()}
                  disabled={controlador.ocupado}
                >
                  Deshacer confirmación
                </Boton>
              </>
            )}
          </section>
        ) : (
          <section aria-label="Mi orden" className={estilos.seccion} ref={refOrden} tabIndex={-1}>
            <p className={estilos.vacio}>
              {ultima
                ? "Tu ronda ya salió. ¿Quieres algo más?"
                : "Todavía no has agregado nada. Elige un platillo del menú."}
            </p>
            <Boton ancho onClick={onPedir}>
              {ultima ? "Pedir otra vez" : "Ver el menú"}
            </Boton>
          </section>
        )}

        {ultima && <EstadoRonda comandas={comandas} />}

        <LlamarMesero controlador={controlador} />
      </div>
    </HojaInferior>
  );
}

function FilaItem({
  item,
  editable,
  controlador,
}: {
  item: NonNullable<ControladorOrden["orden"]>["items"][number];
  editable: boolean;
  controlador: ControladorOrden;
}) {
  const idNota = useId();
  const [nota, setNota] = useState(item.notas ?? "");
  const sucia = nota.trim() !== (item.notas ?? "");
  return (
    <li className={estilos.item}>
      <div className={estilos.itemFila}>
        <span className={estilos.itemNombre}>{item.nombre}</span>
        <span className={estilos.itemPrecio}>{pesos(item.subtotal)}</span>
      </div>
      {editable ? (
        <>
          <div className={estilos.itemFila}>
            <div
              className={estilos.paso}
              role="group"
              aria-label={`Cantidad de ${item.nombre}`}
            >
              <button
                type="button"
                className={estilos.pasoBoton}
                aria-label={`Quitar uno de ${item.nombre}`}
                disabled={item.cantidad <= 1}
                onClick={() =>
                  void controlador.cambiar(item.id, {
                    cantidad: item.cantidad - 1,
                  })
                }
              >
                −
              </button>
              <span className={estilos.cantidad} aria-live="polite">
                {item.cantidad}
              </span>
              <button
                type="button"
                className={estilos.pasoBoton}
                aria-label={`Agregar uno de ${item.nombre}`}
                disabled={item.cantidad >= 99}
                onClick={() =>
                  void controlador.cambiar(item.id, {
                    cantidad: item.cantidad + 1,
                  })
                }
              >
                +
              </button>
            </div>
            <button
              type="button"
              className={estilos.quitar}
              onClick={() => void controlador.quitar(item.id)}
            >
              Quitar
            </button>
          </div>
          <label htmlFor={idNota} className={estilos.etiqueta}>
            Nota para la cocina
          </label>
          <input
            id={idNota}
            className={estilos.campo}
            value={nota}
            maxLength={MAX_NOTA}
            placeholder="Sin cebolla, término medio…"
            onChange={(e) => setNota(e.target.value)}
            onBlur={() =>
              sucia && void controlador.cambiar(item.id, { notas: nota.trim() })
            }
          />
        </>
      ) : (
        <p className={estilos.itemDetalle}>
          {item.cantidad} × {pesos(item.precio_unitario)}
          {item.notas ? ` · ${item.notas}` : ""}
        </p>
      )}
    </li>
  );
}

/** Avatares apilados, «3 de 4 listos» y, al tocar uno, su orden platillo por platillo sin controles de edición (AC-09.1, F3-1). */
export function SesionGrupal({ estado, onAbrirPlatillo }: { estado: SesionEstado; onAbrirPlatillo?: (platilloId: string) => void }) {
  const [elegido, setElegido] = useState<string | null>(null);
  const idLista = useId();
  // Un retirado ya no está en la mesa: no se pinta (el servidor aún lo manda en `miembros`).
  const visibles = estado.miembros.filter((m) => ESTADOS_EN_LA_MESA.includes(m.estado));
  const otro = visibles.find((m) => m.id === elegido) ?? null;
  return (
    <section aria-label="La mesa" className={estilos.seccion}>
      <p className={estilos.listos} role="status">
        {estado.listos} de {estado.total_miembros} listos
      </p>
      <div className={estilos.avatares} role="group" aria-label="Comensales en la mesa">
        {visibles.map((m) => (
          <button
            key={m.id}
            type="button"
            className={estilos.avatarBoton}
            aria-pressed={elegido === m.id}
            aria-controls={idLista}
            aria-label={`Ver la orden de ${m.id === estado.yo ? "mí" : m.alias}`}
            onClick={() => setElegido((x) => (x === m.id ? null : m.id))}
          >
            <Avatar
              nombre={m.alias}
              color={m.color_avatar}
              tamano="chico"
              anillo={m.estado === "listo"}
              atenuado={m.estado !== "listo"}
            />
          </button>
        ))}
      </div>
      <div id={idLista} aria-live="polite">
        {otro && (
          <div className={estilos.consulta}>
            <h3 className={estilos.consultaTitulo}>
              {otro.id === estado.yo ? "Mi orden" : `La orden de ${otro.alias}`}
            </h3>
            {otro.items && otro.items.length > 0 ? (
              <ul className={estilos.consultaLista}>
                {otro.items.map((i, n) => (
                  <li key={`${i.platillo_id}-${n}`}>
                    {/* Abrir el detalle no edita nada: es sólo ver el platillo (AC-09.1, AC-09.2). */}
                    {onAbrirPlatillo ? (
                      <button type="button" className={estilos.consultaPlatillo} aria-label={`Ver el platillo ${i.nombre}`} onClick={() => onAbrirPlatillo(i.platillo_id)}>
                        {i.cantidad} × {i.nombre}
                      </button>
                    ) : (
                      <span>
                        {i.cantidad} × {i.nombre}
                      </span>
                    )}
                    {i.notas ? <span className={estilos.itemDetalle}> · {i.notas}</span> : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className={estilos.itemDetalle}>
                {otro.estado === "listo"
                  ? "Ya confirmó su orden."
                  : "Todavía no agrega nada."}
              </p>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

function EstadoRonda({
  comandas,
}: {
  comandas: NonNullable<SesionEstado["comandas"]>;
}) {
  return (
    <section aria-label="Las rondas de la mesa" className={estilos.seccion} role="status">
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
            <span>
              Ronda {c.secuencia}:{" "}
              <strong>{etiquetaDeComanda(c.estado)}</strong>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function LlamarMesero({ controlador }: { controlador: ControladorOrden }) {
  const espera = controlador.segundosDeLlamada;
  return (
    <section aria-label="Llamar al mesero" className={estilos.seccion}>
      <Boton
        ancho
        variante="secundario"
        disabled={espera > 0}
        onClick={() => void controlador.llamarMesero()}
      >
        {espera > 0
          ? `Mesero avisado · otra llamada en ${espera} s`
          : "Llamar al mesero"}
      </Boton>
    </section>
  );
}
