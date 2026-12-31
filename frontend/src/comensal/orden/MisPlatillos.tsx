import { useEffect, useId, useRef, useState, type RefObject } from "react";

import { Boton } from "../../compartido/componentes";
import { fraseDeSobran } from "../../compartido/letras";
import { Trozos } from "../../compartido/textos/TextoLegal";
import type { DelMenu } from "../menu/delMenu";
import { useTextosDelComensal } from "../textos/textosDelComensal";
import { MAX_NOTA, notaALaVista, sobranEnLaNota, notaParaEnviar } from "./nota";
import estilos from "./Orden.module.css";
import { Renglon } from "./Renglon";
import { pesos } from "./textos";
import { useFocoQueVuelve } from "./useFocoQueVuelve";
import type { ControladorOrden } from "./useOrden";

type Item = NonNullable<ControladorOrden["orden"]>["items"][number];

export interface PropsMisPlatillos {
  controlador: ControladorOrden;
  /** Recibe el foco al confirmar o deshacer: anuncia el cambio (`mesa/LoQueSePide.tsx`). */
  refSeccion: RefObject<HTMLElement>;
  /** AC-11.5: «No voy a pedir», sólo en la ronda 1 y con la orden vacía. */
  puedeNoPedir: boolean;
  /** Lleva al menú. */
  onPedir: () => void;
  delMenu: DelMenu;
  onAbrirPlatillo?: (platilloId: string) => void;
  /** El platillo con «Cantidad y nota» abierta, de a uno. */
  abierto: string | null;
  onAbierto: (itemId: string | null) => void;
  /** Sin mesa (AC-42.1) la página ya se llama «Mi orden»: aquí sólo va el subtotal. */
  sinMesa: boolean;
}

/** Lo escrito en la nota se guarda al salir del campo y al plegarlo (el iPhone no siempre le quita el foco). Lo que no cabe no se manda (AC-10.1). */
function guardarNota(controlador: ControladorOrden, item: Item) {
  const nota = notaALaVista(item, controlador.notas);
  if (sobranEnLaNota(nota) === 0 && notaParaEnviar(nota) !== (item.notas ?? "")) void controlador.cambiar(item.id, { notas: nota });
}

/** Mi orden: el total junto al título y los platillos con su foto; la cantidad y la nota, al tocar. El botón de confirmar va en el pie. */
export function MisPlatillos({ controlador, refSeccion, puedeNoPedir, onPedir, delMenu, onAbrirPlatillo, abierto, onAbierto, sinMesa }: PropsMisPlatillos) {
  const { orden } = controlador;
  const foco = useFocoQueVuelve(controlador.enCierre);
  const armando = orden?.estado === "armando";
  const confirmada = orden?.estado === "confirmada";
  const items = orden && (armando || confirmada) ? orden.items : [];
  const titulo = (
    <div className={estilos.tituloOrden}>
      {sinMesa ? <span>Subtotal</span> : <h2 className={estilos.titulo}>Mi orden</h2>}
      {items.length > 0 && (
        <strong className={estilos.total} data-testid="subtotal">
          {pesos(orden!.subtotal)}
        </strong>
      )}
    </div>
  );
  const alternar = (item: Item) => {
    const previo = items.find((i) => i.id === abierto);
    if (previo) guardarNota(controlador, previo);
    onAbierto(abierto === item.id ? null : item.id);
  };
  return (
    <section aria-label="Mi orden" className={estilos.seccion} ref={refSeccion} tabIndex={-1}>
      {confirmada && orden.items.length === 0 ? (
        // Una orden confirmada y vacía es «No voy a pedir»: se pinta «listo», no «orden vacía».
        <div className={estilos.tarjetaBaja}>
          <p className={estilos.estado} role="status">
            Listo: no vas a pedir en esta orden.
          </p>
          {/* AC-11.3: como una confirmación, se puede deshacer mientras no salga la comanda. */}
          <button type="button" className={estilos.enlace} {...foco} onClick={() => void controlador.deshacer()} disabled={controlador.enCierre}>
            Deshacer
          </button>
        </div>
      ) : items.length > 0 ? (
        <>
          {titulo}
          <ul className={estilos.items}>
            {items.map((i) => (
              <MiPlatillo key={i.id} item={i} editable={armando} controlador={controlador} delMenu={delMenu} onAbrirPlatillo={onAbrirPlatillo} abierto={armando && abierto === i.id} onAlternar={() => alternar(i)} />
            ))}
          </ul>
        </>
      ) : (
        <>
          {!sinMesa && titulo}
          <div className={estilos.vacia}>
            <svg className={estilos.plato} viewBox="0 0 48 48" aria-hidden="true" focusable="false">
              <circle cx="24" cy="24" r="19" />
              <circle cx="24" cy="24" r="10" />
            </svg>
            <p className={estilos.vaciaTitulo}>Tu orden está vacía</p>
            <Boton ancho variante="secundario" onClick={onPedir}>
              Explorar el menú
            </Boton>
            {puedeNoPedir && (
              <button type="button" className={estilos.enlace} {...foco} onClick={() => void controlador.noVoyAPedir()} disabled={controlador.enCierre}>
                No voy a pedir
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function MiPlatillo({
  item,
  editable,
  controlador,
  delMenu,
  onAbrirPlatillo,
  abierto,
  onAlternar,
}: {
  item: Item;
  editable: boolean;
  controlador: ControladorOrden;
  delMenu: DelMenu;
  onAbrirPlatillo?: (platilloId: string) => void;
  abierto: boolean;
  onAlternar: () => void;
}) {
  const idEditor = useId();
  const nota = notaALaVista(item, controlador.notas);
  const sobran = sobranEnLaNota(nota);
  // Con el campo abierto la nota ya se ve en él.
  const sinGuardar = controlador.notas[item.id] !== undefined && notaParaEnviar(nota) !== (item.notas ?? "");
  const aviso = !editable || abierto ? null : sobran > 0 ? <p className={estilos.aviso}>{fraseDeSobran(MAX_NOTA, sobran)}</p> : sinGuardar ? <p className={estilos.sinGuardar}>Sin guardar</p> : null;
  return (
    <Renglon
      nombre={item.nombre}
      cantidad={item.cantidad}
      platilloId={item.platillo_id}
      delMenu={delMenu}
      precio={item.subtotal}
      nota={abierto ? null : editable ? notaParaEnviar(nota) : item.notas}
      aviso={aviso}
      onAbrir={onAbrirPlatillo && delMenu(item.platillo_id) ? onAbrirPlatillo : undefined}
    >
      {editable && (
        <button type="button" className={estilos.alternar} aria-expanded={abierto} aria-controls={abierto ? idEditor : undefined} aria-label={`Cantidad y nota de ${item.nombre}`} onClick={onAlternar}>
          Cantidad y nota
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
      )}
      {editable && abierto && <Editor id={idEditor} item={item} controlador={controlador} />}
    </Renglon>
  );
}

/** La cantidad, «Quitar» y la nota para la cocina de un platillo (AC-50.29). */
function Editor({ id, item, controlador }: { id: string; item: Item; controlador: ControladorOrden }) {
  const idNota = useId();
  const idQuienLee = useId();
  // AC-49.12. Lo que haya al abrir: si llegara con el campo abierto, movería lo de abajo bajo un dedo.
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
    <div id={id} className={estilos.editor}>
      <div className={estilos.editorFila}>
        <div className={estilos.paso} role="group" aria-label={`Cantidad de ${item.nombre}`}>
          <button
            type="button"
            className={estilos.pasoBoton}
            aria-label={`Quitar uno de ${item.nombre}`}
            disabled={controlador.confirmando || item.cantidad <= 1}
            onClick={() => void controlador.cambiar(item.id, { cantidad: item.cantidad - 1 })}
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
            onClick={() => void controlador.cambiar(item.id, { cantidad: item.cantidad + 1 })}
          >
            +
          </button>
        </div>
        <button type="button" className={estilos.enlace} disabled={controlador.confirmando} onClick={() => void controlador.quitar(item.id)}>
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
        onBlur={() => guardarNota(controlador, item)}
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
    </div>
  );
}
