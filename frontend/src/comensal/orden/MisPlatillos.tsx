import { useEffect, useId, useRef, useState, type RefObject } from "react";

import { Boton, Palomita } from "../../compartido/componentes";
import { fraseDeSobran } from "../../compartido/letras";
import { Trozos } from "../../compartido/textos/TextoLegal";
import { useTextosDelComensal } from "../textos/textosDelComensal";
import { MAX_NOTA, notaALaVista, sobranEnLaNota, notaParaEnviar } from "./nota";
import estilos from "./Orden.module.css";
import { pesos } from "./textos";
import type { ControladorOrden } from "./useOrden";

export interface PropsMisPlatillos {
  controlador: ControladorOrden;
  /** Recibe el foco al confirmar o deshacer: anuncia el cambio (`mesa/LoQueSePide.tsx`). */
  refSeccion: RefObject<HTMLElement>;
  /** AC-11.5: «No voy a pedir», sólo en la ronda 1 y con la orden vacía. */
  puedeNoPedir: boolean;
  /** Lleva al menú. */
  onPedir: () => void;
}

/** Mi orden: los platillos con su cantidad y su nota, el subtotal y qué pasa con ella. El botón de confirmar va en el pie. */
export function MisPlatillos({ controlador, refSeccion, puedeNoPedir, onPedir }: PropsMisPlatillos) {
  const { orden } = controlador;
  const armando = orden?.estado === "armando";
  const confirmada = orden?.estado === "confirmada";
  const noPedir = puedeNoPedir && (
    <Boton ancho variante="secundario" onClick={() => void controlador.noVoyAPedir()} disabled={controlador.enCierre}>
      No voy a pedir
    </Boton>
  );
  return (
    <section aria-label="Mi orden" className={estilos.seccion} ref={refSeccion} tabIndex={-1}>
      {confirmada && orden.items.length === 0 ? (
        // Una orden confirmada y vacía es «No voy a pedir»: se pinta «listo», no «orden vacía».
        <>
          <p className={estilos.estado} role="status">
            Listo: no vas a pedir en esta ronda. Esperamos a los demás para enviarla al mesero.
          </p>
          {/* AC-11.3: como una confirmación, se puede deshacer mientras no salga la comanda. */}
          <Boton ancho variante="secundario" onClick={() => void controlador.deshacer()} disabled={controlador.enCierre}>
            Deshacer
          </Boton>
        </>
      ) : armando || confirmada ? (
        <>
          <ul className={estilos.items}>
            {orden.items.map((i) => (
              <FilaItem key={i.id} item={i} editable={armando} controlador={controlador} />
            ))}
          </ul>
          {orden.items.length === 0 && <p className={estilos.vacio}>Todavía no has agregado nada. Elige un platillo del menú.</p>}
          <p className={estilos.subtotal}>
            <span>Subtotal</span>
            <strong data-testid="subtotal">{pesos(orden.subtotal)}</strong>
          </p>
          {confirmada && (
            <p className={estilos.estado} role="status">
              <Palomita />
              Tu orden está confirmada. Esperamos a los demás para enviarla al mesero.
            </p>
          )}
          {armando && noPedir}
        </>
      ) : (
        <>
          <p className={estilos.vacio}>Todavía no has agregado nada. Elige un platillo del menú.</p>
          <Boton ancho onClick={onPedir}>
            Ver el menú
          </Boton>
          {noPedir}
        </>
      )}
    </section>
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
  const idQuienLee = useId();
  // AC-49.12. Lo que haya al abrir la hoja: si llegara con ella abierta, movería lo de abajo bajo un dedo.
  const textos = useTextosDelComensal();
  const [bajoLaNota] = useState(() => textos.leer().publicados?.bajoLaNota ?? null);
  const idSobran = useId();
  const nota = notaALaVista(item, controlador.notas);
  const sobran = sobranEnLaNota(nota);
  const refSobran = useRef<HTMLParagraphElement>(null);
  // El aviso nace debajo del campo mientras se escribe: con el teclado del teléfono quedaba detrás de él (T-4.107).
  useEffect(() => {
    if (sobran > 0 && document.activeElement?.id === idNota) refSobran.current?.scrollIntoView?.({ block: "nearest" });
  }, [sobran, idNota]);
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
                disabled={controlador.confirmando || item.cantidad <= 1}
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
                disabled={controlador.confirmando || item.cantidad >= 99}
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
              disabled={controlador.confirmando}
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
            data-nota={item.id}
            className={estilos.campo}
            value={nota}
            placeholder="Sin cebolla, término medio…"
            // De sólo lectura, no deshabilitado: el campo conserva el foco mientras viaja la confirmación o el cierre.
            readOnly={controlador.confirmando}
            onChange={(e) => controlador.escribirNota(item.id, e.target.value)}
            onBlur={() => {
              // Lo que no cabe no se manda: se queda escrito (AC-10.1).
              if (sobran === 0 && notaParaEnviar(nota) !== (item.notas ?? "")) void controlador.cambiar(item.id, { notas: nota });
            }}
            aria-invalid={sobran > 0 || undefined}
            aria-describedby={sobran > 0 ? `${idQuienLee} ${idSobran}` : idQuienLee}
          />
          {/* AC-10.5: la mesa ve la nota mientras se arma la orden; se dice donde se escribe. */}
          <p id={idQuienLee} className={estilos.quienLee}>
            La leen tu mesa y el personal.
            {bajoLaNota && (
              <>
                {" "}
                <Trozos trozos={bajoLaNota} />
              </>
            )}
          </p>
          {sobran > 0 && (
            <p ref={refSobran} id={idSobran} className={estilos.aviso}>
              {fraseDeSobran(MAX_NOTA, sobran)}
            </p>
          )}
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
