import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import {
  Avatar,
  Boton,
  HojaInferior,
  Ilustracion,
  Palomita,
  Rebota,
  Rotulo,
  useEnfriamientoTrasCambio,
} from "../../compartido/componentes";
import { fraseDeSobran } from "../../compartido/letras";
import { Trozos } from "../../compartido/textos/TextoLegal";
import type { Partida } from "../cuenta/servicioCuenta";
import type { SesionEstado } from "../entrada/servicio";
import { useTextosDelComensal } from "../textos/textosDelComensal";
import { enMinutos } from "./espera";
import { Reloj } from "./Reloj";
import { MAX_NOTA, notaALaVista, sobranEnLaNota, notaParaEnviar } from "./nota";
import estilos from "./Orden.module.css";
import type { ControladorOrden } from "./useOrden";
import { etiquetaDeComanda, pesos, textoDeAviso, textoDeFalloDeLlamada, textoDeNotasPerdidas } from "./textos";

/** Un estado que el teléfono no conoce (retirado, flotante, otro nuevo) no se pinta como comensal. */
const ESTADOS_EN_LA_MESA: string[] = ["armando", "listo", "cuenta_cerrada", "pagada", "flotante"];

/**
 * Cuánto se ignora un toque después de que la hoja creció sola (T-4.131): los renglones llegan con su lectura y empujan los
 * botones, y quien apuntaba a uno tocaba otro. Es la regla del repo para filas que se mueven solas.
 */
const ESPERA_TRAS_CRECER_MS = 600;

export interface PropsHojaOrden {
  abierta: boolean;
  onCerrar: () => void;
  controlador: ControladorOrden;
  estado: SesionEstado | null;
  /** Las partidas de mi cuenta, para decir debajo de cada ronda qué pedí en ella (AC-12.7); sin leer aún, no hay renglones. */
  partidas?: Partida[];
  /** Lleva al menú para pedir otra ronda. */
  onPedir: () => void;
  /** Abre el detalle de un platillo de la orden de otro (modo consulta, AC-09.1). */
  onAbrirPlatillo?: (platilloId: string) => void;
  /** Abre «Cerrar mi cuenta» (T-3.15); sin él no se ofrece. */
  onCerrarCuenta?: () => void;
  /** Abre los ajustes del comensal: propina por defecto y salir de la mesa (T-3.15). */
  onAjustes?: () => void;
  /** «Agregar a alguien» (AC-42.5): una llave de dos minutos para una persona. */
  onAgregar?: () => void;
  /**
   * Antes de unirse (AC-42.1): la orden sólo vive en este teléfono y no hay mesa. No hay confirmar, «no voy a pedir» ni llamar
   * al mesero: el botón principal es «Unirme a la mesa», y lo armado sube con la persona.
   */
  previa?: { onUnirme: () => void };
  /**
   * Las cuentas que quedaron en la mesa (AC-31.13), que se ven en la mesa de todos. `conMesero`: ya traen «Llamar al
   * mesero», así que el de abajo sobra.
   */
  enLaMesa?: { contenido: ReactNode; conMesero: boolean };
  /** Lleva el foco a la nota de ese ítem al abrir (desde «Unirme» o desde la cuenta); `n` cambia en cada petición. */
  enfocarNota?: { itemId: string; n: number } | null;
}

/** Hoja «Mi orden»: la mesa (quién está listo, la orden de cada quien en consulta), mi orden y la ronda en curso. */
export function HojaOrden({
  abierta,
  onCerrar,
  controlador,
  estado,
  partidas,
  onPedir,
  onAbrirPlatillo,
  onCerrarCuenta,
  onAjustes,
  onAgregar,
  previa,
  enLaMesa,
  enfocarNota,
}: PropsHojaOrden) {
  const { orden, aviso } = controlador;
  const armando = orden?.estado === "armando";
  const confirmada = orden?.estado === "confirmada";
  const comandas = estado?.comandas ?? [];
  const ultima = comandas.length > 0 ? comandas[comandas.length - 1]! : null;
  const mias = partidas?.filter((p) => p.pidio === estado?.yo) ?? [];
  // Lo que cambia el alto de la hoja sin que la persona toque nada: las rondas, sus renglones, el contador y una duda que se
  // quita sola (sube lo de abajo, y «Deshacer» ocupa el lugar de «No voy a pedir»). `undefined` es
  // «cerrada» o «la mesa aún sin leer»: ni lo que ya traiga al abrirse ni lo primero que llega de la mesa cuenta.
  const alto =
    abierta && estado
      ? JSON.stringify([hayQueContar(estado), comandas.map((c) => [c.id, c.estado]), mias.filter((p) => p.ronda != null).map((p) => [p.item_id, p.estado]), controlador.dudasResueltas])
      : undefined;
  // Sin clave la espera es de 0: cerrar la hoja la quita, y al reabrirla no queda ninguna.
  const recienCrecida = useEnfriamientoTrasCambio(alto, alto === undefined ? 0 : ESPERA_TRAS_CRECER_MS);
  // AC-11.5: «No voy a pedir» sólo en la ronda 1 (la mesa aún no mandó ninguna comanda) y con la orden vacía.
  const ordenVacia = !orden || (armando && orden.items.length === 0);
  // Con el estado de la mesa aún sin llegar no se sabe si ya hay comanda: no se ofrece (una recarga en la ronda 2).
  const puedeNoPedir = !previa && estado !== null && !ultima && !controlador.rondaYaEnviada && ordenVacia;
  // Una orden confirmada y vacía es «No voy a pedir»: se pinta «listo», no «orden vacía».
  const noVoy = confirmada && orden.items.length === 0;
  // Al confirmar o deshacer desaparece el botón que tenía el foco: pasa a la sección de mi orden, que anuncia el cambio.
  // «Confirmar» y «Deshacer» comparten botón y lugar: un toque que llega justo después del cambio no ejecuta el contrario.
  const enfriando = useEnfriamientoTrasCambio(orden ? armando : undefined);
  const refOrden = useRef<HTMLElement>(null);
  const estadoPrevio = useRef(orden?.estado);
  useEffect(() => {
    const cambio = estadoPrevio.current !== orden?.estado;
    estadoPrevio.current = orden?.estado;
    const foco = document.activeElement;
    // El botón que alterna «Confirmar» y «Deshacer» sigue en pantalla con otro rótulo: el foco pasa igual a la sección, que anuncia el cambio.
    const eraElBoton = foco instanceof HTMLElement && foco.dataset.alterna === "confirmar";
    if (cambio && abierta && (!foco || foco === document.body || !foco.isConnected || eraElBoton)) refOrden.current?.focus();
  }, [orden?.estado, abierta]);
  // El aviso se pinta arriba y los botones quedan abajo: al aparecer se trae a la vista (T-4.69). Va después del efecto
  // del foco, que también desplaza la hoja.
  const refAviso = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (abierta) refAviso.current?.scrollIntoView?.({ block: "nearest" });
  }, [aviso?.tipo, controlador.enCierre, abierta]); // eslint-disable-line react-hooks/exhaustive-deps
  // Al salir la ronda desaparecen la lista y la nota, pero la hoja seguía desplazada: quien bajó hasta «Confirmar», que
  // queda bajo el teclado, se quedaba con «Pedir otra vez» arriba, fuera de la vista (T-4.124). Vuelve arriba una sola vez,
  // antes de pintar: lo que la persona deslice después ya no se toca. Con el dedo apretado no se mueve.
  const conDedo = useRef(false);
  useEffect(() => {
    if (!abierta) return;
    const anotar = (e: TouchEvent) => {
      conDedo.current = e.touches.length > 0;
    };
    const tipos = ["touchstart", "touchend", "touchcancel"] as const;
    const como = { capture: true, passive: true };
    for (const tipo of tipos) document.addEventListener(tipo, anotar, como);
    return () => {
      for (const tipo of tipos) document.removeEventListener(tipo, anotar, como);
      conDedo.current = false;
    };
  }, [abierta]);
  const armandose = armando || confirmada;
  const conPlatillos = armandose && Boolean(orden?.items.length);
  const tenia = useRef(false);
  useLayoutEffect(() => {
    const salio = tenia.current && !armandose;
    tenia.current = conPlatillos;
    if (!salio || conDedo.current) return;
    // Lo que se desliza es el contenido de la hoja o, con muy poco a la vista, la hoja entera (`teclado.ts`).
    for (let caja = refOrden.current?.parentElement; caja; caja = caja.parentElement) {
      caja.scrollTop = 0;
      if (caja.getAttribute("role") === "dialog") break;
    }
  }, [armandose, conPlatillos]);
  const enfocar = (itemId: string) => {
    const campo = refOrden.current?.querySelector<HTMLInputElement>(`input[data-nota="${itemId}"]`);
    campo?.focus();
    campo?.scrollIntoView?.({ block: "nearest" });
  };
  // El foco se pone desde aquí y no desde la fila: corre después de que la hoja anotó a dónde devolverlo.
  useEffect(() => {
    if (abierta && enfocarNota) enfocar(enfocarNota.itemId);
  }, [abierta, enfocarNota?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <HojaInferior
      abierta={abierta}
      onCerrar={onCerrar}
      titulo="Mi orden"
      etiquetaCerrar="Cerrar mi orden"
    >
      <div
        className={estilos.hoja}
        onClickCapture={(e) => {
          // Con el teclado `detail` es 0: quien navega así no apunta a un sitio de la pantalla.
          if (e.detail === 0 || !recienCrecida()) return;
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        {aviso && (
          <p ref={refAviso} className={estilos.aviso} role="alert" data-tipo={aviso.tipo}>
            {textoDeAviso(aviso)}
          </p>
        )}

        {controlador.notasPerdidas.length > 0 && (
          <div className={`${estilos.aviso} ${estilos.avisoPerdidas}`} role="alert">
            <p>{textoDeNotasPerdidas(controlador.notasPerdidas)}</p>
            <Boton variante="secundario" onClick={controlador.olvidarNotasPerdidas}>
              Entendido
            </Boton>
          </div>
        )}

        {estado && <SesionGrupal estado={estado} onAbrirPlatillo={onAbrirPlatillo} />}

        {enLaMesa?.contenido}

        {noVoy ? (
          <section aria-label="Mi orden" className={estilos.seccion} ref={refOrden} tabIndex={-1}>
            <p className={estilos.estado} role="status">
              Listo: no vas a pedir en esta ronda. Esperamos a los demás para enviarla al mesero.
            </p>
            {/* AC-11.3: como una confirmación, se puede deshacer mientras no salga la comanda. */}
            <Boton ancho variante="secundario" onClick={() => void controlador.deshacer()} disabled={controlador.enCierre}>
              Deshacer
            </Boton>
          </section>
        ) : (armando || confirmada) && orden ? (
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
            {confirmada && (
              <p className={estilos.estado} role="status">
                <Palomita />
                Tu orden está confirmada. Esperamos a los demás para enviarla
                al mesero.
              </p>
            )}
            {/* El mismo botón con otro rótulo: «Confirmar mi orden» ↔ «Deshacer confirmación» (AC-11.3, mientras no salga la comanda). */}
            {previa ? (
              <>
                <p className={estilos.estado}>Tu orden está en este teléfono. Cuando entres a la mesa, sube contigo.</p>
                <Boton ancho onClick={previa.onUnirme} disabled={orden.items.length === 0}>
                  Unirme a la mesa
                </Boton>
              </>
            ) : (
              <Boton
                ancho
                variante={armando ? "primario" : "secundario"}
                onClick={() => {
                  if (enfriando()) return;
                  if (!armando) return void controlador.deshacer();
                  // AC-10.1: con una nota que no cabe no se confirma; se va a ella.
                  const larga = controlador.notaQueNoCabe();
                  if (larga !== null) enfocar(larga);
                  else void controlador.confirmar();
                }}
                disabled={controlador.enCierre}
                data-alterna="confirmar"
              >
                <Rotulo>{armando ? "Confirmar mi orden" : "Deshacer confirmación"}</Rotulo>
              </Boton>
            )}
            {armando && puedeNoPedir && (
              <Boton ancho variante="secundario" onClick={() => void controlador.noVoyAPedir()} disabled={controlador.enCierre}>
                No voy a pedir
              </Boton>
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
            {puedeNoPedir && (
              <Boton ancho variante="secundario" onClick={() => void controlador.noVoyAPedir()} disabled={controlador.enCierre}>
                No voy a pedir
              </Boton>
            )}
          </section>
        )}

        {ultima && <EstadoRonda comandas={comandas} mias={mias} />}

        {!previa && !enLaMesa?.conMesero && <LlamarMesero controlador={controlador} />}

        {(onCerrarCuenta || onAjustes || onAgregar) && (
          <section aria-label="Mi cuenta" className={estilos.seccion}>
            {onAgregar && (
              <Boton ancho variante="secundario" onClick={onAgregar}>
                Agregar a alguien
              </Boton>
            )}
            {onCerrarCuenta && (
              <Boton ancho variante="secundario" onClick={onCerrarCuenta}>
                Cerrar mi cuenta
              </Boton>
            )}
            {onAjustes && (
              <Boton ancho variante="fantasma" onClick={onAjustes}>
                Mis ajustes
              </Boton>
            )}
          </section>
        )}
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

/** AC-11.6: «N de M listos» sólo dice algo antes de la primera comanda o con algo sin enviar; salida la ronda, vuelve a 0. */
const hayQueContar = (estado: SesionEstado): boolean =>
  (estado.comandas ?? []).length === 0 || estado.miembros.some((m) => (m.items?.length ?? 0) > 0);

/** Avatares apilados, «3 de 4 listos» y, al tocar uno, su orden platillo por platillo sin controles de edición (AC-09.1, F3-1). */
export function SesionGrupal({ estado, onAbrirPlatillo }: { estado: SesionEstado; onAbrirPlatillo?: (platilloId: string) => void }) {
  const [elegido, setElegido] = useState<string | null>(null);
  const idLista = useId();
  // El servidor ya no manda a los retirados en `miembros` (T-3.2); este filtro es sólo defensa ante un estado desconocido.
  const visibles = estado.miembros.filter((m) => ESTADOS_EN_LA_MESA.includes(m.estado));
  const otro = visibles.find((m) => m.id === elegido) ?? null;
  return (
    <section aria-label="La mesa" className={estilos.seccion}>
      {hayQueContar(estado) && (
        <Rebota como="p" role="status" valor={estado.listos} className={estilos.listos}>
          {estado.listos} de {estado.total_miembros} listos
        </Rebota>
      )}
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
                      <button type="button" className={estilos.consultaPlatillo} aria-label={`${i.cantidad} × ${i.nombre}: ver el platillo`} onClick={() => onAbrirPlatillo(i.platillo_id)}>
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
                  ? otro.items
                    ? "No va a pedir en esta ronda."
                    : "Ya confirmó su orden."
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
        <li key={p.item_id} className={p.estado === "vigente" ? estilos.itemFila : `${estilos.itemFila} ${estilos.cancelada}`}>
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
        <li className={estilos.itemFila}>
          <span className={estilos.pedidoNombre}>Lo tuyo</span>
          <strong className={estilos.pedidoImporte}>{pesos(suma / 100)}</strong>
        </li>
      )}
    </ul>
  );
}

/** «Llamar al mesero», con su enfriamiento. La usan esta hoja y la de la cuenta cerrada (AC-12.3: en cualquier momento). */
export function LlamarMesero({ controlador, conFallo = false }: { controlador: ControladorOrden; conFallo?: boolean }) {
  const espera = controlador.segundosDeLlamada;
  // Sólo el fallo de una llamada hecha desde aquí: la hoja se desmonta al cerrarse y no arrastra el de antes.
  const [pulsado, setPulsado] = useState(false);
  const fallo = conFallo && pulsado && espera === 0 ? controlador.falloDeLlamada : null;
  return (
    <section aria-label="Llamar al mesero" className={estilos.seccion}>
      {/* La hoja de la orden ya lo dice arriba; fuera de ella lo dice esta pieza. */}
      {fallo && (
        <p className={estilos.aviso} role="alert">
          {textoDeFalloDeLlamada(fallo)}
        </p>
      )}
      <Boton
        ancho
        variante="secundario"
        className={estilos.llamada}
        disabled={espera > 0}
        onClick={() => {
          setPulsado(true);
          void controlador.llamarMesero();
        }}
      >
        {espera > 0 ? (
          <>
            <span className={estilos.anillo} aria-hidden="true" />
            {/* La cifra cambia cada segundo y no se le lee a nadie así: el lector de pantalla oye los minutos. */}
            <span aria-hidden="true">
              Mesero avisado · otra llamada en <Reloj segundos={espera} />
            </span>
            <span className={estilos.soloLectores}>{`Mesero avisado. Otra llamada en ${enMinutos(espera)}.`}</span>
          </>
        ) : (
          "Llamar al mesero"
        )}
      </Boton>
    </section>
  );
}
