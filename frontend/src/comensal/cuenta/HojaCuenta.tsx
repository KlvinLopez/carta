import { useEffect, useRef, useState, type MutableRefObject, type ReactNode, type RefObject } from 'react';

import { Boton, HojaInferior, Palomita, frenarToques, useEnfriamientoTrasCambio } from '../../compartido/componentes';
import { ESPERA_TRAS_CRECER_MS } from '../orden/HojaOrden';
import { textoFueraDelMenu } from '../orden/textos';
import estilos from './Cuenta.module.css';
import { AvisoYaPaso, ConfirmarCuentaEnLaMesa, CuentasEnLaMesa, textoDeResultado } from './CuentasEnLaMesa';
import { pesosDeCentavos } from './formato';
import { calcularPropina, eleccionInicial, PORCENTAJES_RAPIDOS, type AlmacenPropina, type EleccionPropina } from './propina';
import type { CuentaComensal, Partida } from './servicioCuenta';
import { SelectorPropina } from './SelectorPropina';
import type { ControladorCuenta, ResultadoCuenta } from './useCuenta';
import type { ControladorTomar } from './useTomarCuenta';

export interface PropsHojaCuenta {
  abierta: boolean;
  onCerrar: () => void;
  controlador: ControladorCuenta;
  almacenPropina: AlmacenPropina;
  /** Abre los ajustes del comensal (propina por defecto, salir de la mesa). */
  onAjustes?: () => void;
  /** Se armaba algo que no llegó a pedirse cuando el personal la cerró (AC-29.19). */
  sinPedir?: boolean;
  /** «Llamar al mesero», con la cuenta cerrada o pagada: desde aquí ya no se llega a la hoja de la orden (AC-12.3). */
  llamarMesero?: ReactNode;
  /** Las veces que se fue sola una duda de la orden (el fallo de «Llamar al mesero» se va a los 3 minutos): sube lo de abajo. */
  dudasResueltas?: number;
  /** «Yo pago la de Ana»: las cuentas que quedaron en la mesa y la que se está confirmando (AC-31.13 a AC-31.16). */
  tomar: ControladorTomar;
  /** Cómo se llaman esos renglones de la orden que tiene el teléfono. */
  nombresDeLaOrden?: (itemIds: string[]) => string[];
  /**
   * Antes de «Confirmarlos y cerrar»: guarda las notas escritas (AC-10.6). `false` si no se puede cerrar todavía.
   */
  antesDeConfirmar?: () => Promise<boolean>;
  /** Mientras viaja ese cierre, la orden no se cambia: congela y devuelve con qué soltar. */
  congelarLaOrden?: () => () => void;
  /** Lo que dice la orden cuando guardar falla: se lee aquí, que es donde está la persona. */
  avisoDeLaOrden?: string | null;
}

const MENSAJES: Record<string, string> = {
  rango: 'El total de tu cuenta pasa del máximo permitido. Baja la propina e inténtalo de nuevo.',
  pago_validado: 'El personal ya validó tu pago: la propina quedó como estaba.',
  cuenta_abierta: 'Tu cuenta todavía no está cerrada.',
  cuenta_en_la_mesa: 'Antes de cerrar la tuya, alguien tiene que pagar la cuenta que quedó en la mesa.',
  sin_conexion: 'Sin conexión. Tu cuenta sigue como estaba; inténtalo de nuevo cuando vuelva la red.',
  limite: 'Vamos un poco rápido. Espera unos segundos e inténtalo de nuevo.',
  credencial: 'Tu lugar en la mesa venció. Vuelve a escanear el código de la mesa.',
  generico: 'No pudimos completar la acción. Inténtalo de nuevo.',
};

/** Con un pago sin saber, o cerrada y sin leer, no se puede decir que «tu cuenta sigue como estaba». */
const SIN_CONEXION_EN_DUDA = 'Sin conexión. Revisa tu red e inténtalo otra vez.';

/** La propina declarada de una cuenta cerrada, vista como lo que el comensal pudo haber elegido. */
function eleccionDeCuenta(cuenta: CuentaComensal): EleccionPropina | null {
  const propina = cuenta.propina_centavos;
  if (propina === null || propina === undefined) return null;
  if (propina === 0) return { tipo: 'ninguna' };
  const p = PORCENTAJES_RAPIDOS.find((x) => calcularPropina(cuenta.consumo_centavos, { tipo: 'porcentaje', porcentaje: x }) === propina);
  return p !== undefined ? { tipo: 'porcentaje', porcentaje: p } : { tipo: 'monto', centavos: propina };
}

/** La cerró alguien que no es esta persona (AC-29.19): se abre sola y dice que ya no se puede pedir. */
export const laCerroElPersonal = (cuenta: CuentaComensal): boolean => cuenta.cerrada?.por != null && cuenta.cerrada.por.tipo !== 'comensal';

const quienCerro = (cuenta: CuentaComensal): string => {
  const por = cuenta.cerrada?.por;
  if (por && (por.tipo === 'personal' || por.tipo === 'operador') && por.nombre) return `${por.nombre} cerró tu cuenta.`;
  if (por?.tipo === 'comensal') return 'Cerraste tu cuenta.';
  return 'Tu cuenta está cerrada.';
};

/** Hoja «Mi cuenta»: antes de cerrar, el desglose y la propina; con la cuenta cerrada, la vista para enseñar al mesero. */
export function HojaCuenta({ abierta, onCerrar, controlador, almacenPropina, onAjustes, sinPedir = false, llamarMesero, dudasResueltas = 0, tomar, nombresDeLaOrden, antesDeConfirmar, congelarLaOrden, avisoDeLaOrden }: PropsHojaCuenta) {
  const { cuenta, cargando, aviso, avisoDeLectura, miCuenta } = controlador;
  const cerrada = cuenta !== null && cuenta.estado !== 'pidiendo';
  const refQuien = useRef<HTMLHeadingElement>(null);
  // Cerrada por el personal, el foco va a quién la cerró y el lector de pantalla lo dice. El efecto va aquí, por encima de
  // la hoja: corre después de que ésta anotó a dónde devolver el foco.
  const cierreDelPersonal = cerrada && laCerroElPersonal(cuenta) ? cuenta.cerrada!.en : null;
  useEffect(() => {
    if (abierta && cierreDelPersonal !== null) refQuien.current?.focus();
  }, [abierta, cierreDelPersonal]);

  // La cuenta que quedó (T-4.53). El foco, también desde aquí: el botón que se tocó deja de estar.
  const { confirmando, resultado } = tomar;
  const hayEnLaMesa = tomar.cuentas.length > 0 || tomar.intento !== null;
  /** Con una cuenta en la mesa nadie cierra la suya (AC-31.13). */
  const bloqueada = tomar.cuentas.length > 0;
  const refConfirmar = useRef<HTMLHeadingElement>(null);
  const refDejada = useRef<HTMLHeadingElement>(null);
  const refResultado = useRef<HTMLParagraphElement>(null);
  const confirmada = confirmando?.cuenta.miembro_id ?? null;
  const pagado = miCuenta === 'pagada' || Boolean(cuenta?.pago_validado);
  // Con un pago sin saber, o ya dicho que pasó, una **lectura** fallida se calla (se leería como «no se hizo»), salvo la de la
  // credencial. Lo que la persona intenta contesta siempre.
  const { dudaViva } = tomar;
  const callado = avisoDeLectura && (dudaViva || resultado?.r.tipo === 'tomada' || tomar.pasadas.length > 0);
  const refPaso = useRef<HTMLDivElement>(null);
  const veniaDe = useRef<string | null>(null);
  useEffect(() => {
    const antes = veniaDe.current;
    veniaDe.current = confirmada;
    if (!abierta) return;
    if (confirmada !== null) refConfirmar.current?.focus();
    else if (antes !== null) refDejada.current?.focus(); // «Volver»; con un resultado, el efecto de abajo manda
  }, [abierta, confirmada]);
  // En la confirmación, «un momento» y el fallo se anuncian donde salen; al volver a la cuenta, el foco va a lo que pasó.
  useEffect(() => {
    if (abierta && confirmada === null && resultado !== null) refResultado.current?.focus();
  }, [abierta, confirmada, resultado?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!abierta || !bloqueada || confirmada !== null) return;
    const foco = document.activeElement;
    // El botón que lo tenía se esconde (`hidden`), no se desmonta.
    if (!foco || foco === document.body || !foco.isConnected || foco.closest('[hidden]')) refDejada.current?.focus();
  }, [abierta, bloqueada, confirmada]);
  // En la confirmación, el botón de pagar se va si mi pago se valida: el foco no se queda en el aire.
  useEffect(() => {
    if (!abierta || confirmada === null || !pagado) return;
    const foco = document.activeElement;
    if (!foco || foco === document.body || !foco.isConnected) refConfirmar.current?.focus();
  }, [pagado]); // eslint-disable-line react-hooks/exhaustive-deps

  // Lo que se dejó de pagar y sí pasó, esté donde esté. Va el último: gana a los demás focos.
  useEffect(() => {
    if (abierta && tomar.pasadas.length > 0) refPaso.current?.focus();
  }, [abierta, tomar.pasadas.length]);

  // Sube la propina, «Ya pagué» o el botón de pagar otra cuenta: un toque pegado a eso no cuenta, como en «Mi orden».
  const recienSubida = useEnfriamientoTrasCambio(dudasResueltas, ESPERA_TRAS_CRECER_MS);
  /** La mesa dice que está cerrada y su cuenta todavía no llega. */
  const cerradaSinLeer = !cuenta && miCuenta !== 'pidiendo';
  const miCierre = miCuenta === 'pidiendo' ? null : cerrada ? quienCerro(cuenta) : 'Tu cuenta está cerrada.';
  const titulo = confirmando ? 'Pagar otra cuenta' : cerrada || cerradaSinLeer ? 'Mi cuenta' : 'Cerrar mi cuenta';
  return (
    <HojaInferior abierta={abierta} onCerrar={onCerrar} titulo={titulo} etiquetaCerrar="Cerrar la hoja de mi cuenta">
      <div onClickCapture={frenarToques(recienSubida)}>
        <AvisoYaPaso tomar={tomar} refAviso={refPaso} />
        {confirmando && <ConfirmarCuentaEnLaMesa key={confirmando.cuenta.miembro_id} tomar={tomar} miCierre={miCierre} pagado={pagado} sinPedir={sinPedir} llamarMesero={llamarMesero} refTitulo={refConfirmar} />}
        {/* Se esconde, no se desmonta: la propina elegida sigue ahí al volver. */}
        <div className={estilos.hoja} hidden={confirmando !== null}>
          {aviso && !(callado && aviso !== 'credencial') && (
            <p className={estilos.aviso} role="alert">
              {aviso === 'sin_conexion' && (dudaViva || (avisoDeLectura && cerradaSinLeer)) ? SIN_CONEXION_EN_DUDA : MENSAJES[aviso]}
            </p>
          )}
          {resultado && !confirmando && (
            <p ref={refResultado} tabIndex={-1} className={resultado.r.tipo === 'tomada' ? estilos.exito : estilos.estado} role="status">
              {textoDeResultado(resultado.r, miCuenta !== 'pidiendo', tomar.cuentas.length > 0)}
            </p>
          )}
          {hayEnLaMesa && !confirmando && (
            <CuentasEnLaMesa
              tomar={tomar}
              pagado={pagado}
              onElegir={tomar.elegir}
              llamarMesero={llamarMesero}
              refTitulo={refDejada}
            />
          )}
          {!cuenta ? (
            <p className={estilos.estado} role="status">
              {cargando ? 'Cargando tu cuenta…' : aviso ? '' : 'Tu cuenta aparecerá aquí.'}
            </p>
          ) : cerrada ? (
            <CuentaCerrada cuenta={cuenta} controlador={controlador} sinPedir={sinPedir} refTitulo={refQuien} llamarMesero={hayEnLaMesa ? undefined : llamarMesero} />
          ) : (
            <Checkout cuenta={cuenta} controlador={controlador} almacenPropina={almacenPropina} abierta={abierta} onCerrar={onCerrar} bloqueada={bloqueada} releerMesa={tomar.releerMesa} nombresDeLaOrden={nombresDeLaOrden} antesDeConfirmar={antesDeConfirmar} congelarLaOrden={congelarLaOrden} avisoDeLaOrden={avisoDeLaOrden} />
          )}
          {onAjustes && (
            <Boton ancho variante="fantasma" onClick={onAjustes}>
              Mis ajustes
            </Boton>
          )}
        </div>
      </div>
    </HojaInferior>
  );
}

/** Lo que le toca a este comensal de una partida: la suma de sus filas del reparto (`consumo_centavos` suma esas partes). */
export const miParteDe = (p: Partida, miembroId: string): number =>
  p.responde.filter((r) => r.miembro_id === miembroId).reduce((t, r) => t + r.importe_centavos, 0);

function Partidas({ partidas, miembroId }: { partidas: Partida[]; miembroId: string }) {
  const vigentes = partidas.filter((p) => p.estado === 'vigente');
  const canceladas = partidas.filter((p) => p.estado !== 'vigente');
  if (vigentes.length === 0 && canceladas.length === 0) return <p className={estilos.estado}>Todavía no hay platillos en tu cuenta.</p>;
  return (
    <ul className={estilos.partidas} aria-label="Lo que consumiste">
      {vigentes.map((p) => (
        <li key={p.item_id} className={estilos.fila}>
          <span>
            {p.cantidad} × {p.nombre}
            {p.notas ? <span className={estilos.nota}> · {p.notas}</span> : null}
          </span>
          <span className={estilos.importe}>
            {pesosDeCentavos(miParteDe(p, miembroId))}
            {miParteDe(p, miembroId) !== p.subtotal_centavos && <span className={estilos.nota}> · tu parte de {pesosDeCentavos(p.subtotal_centavos)}</span>}
          </span>
        </li>
      ))}
      {canceladas.map((p) => (
        <li key={p.item_id} className={`${estilos.fila} ${estilos.cancelada}`}>
          <span>
            {p.cantidad} × {p.nombre} <span className={estilos.nota}>(cancelado por el personal)</span>
          </span>
          <span className={estilos.importe}>no se cobra</span>
        </li>
      ))}
    </ul>
  );
}

function Totales({ consumo, propina }: { consumo: number; propina: number | null }) {
  const total = consumo + (propina ?? 0);
  return (
    <dl className={estilos.totales}>
      <div className={estilos.fila}>
        <dt>Consumo</dt>
        <dd data-testid="consumo">{pesosDeCentavos(consumo)}</dd>
      </div>
      <div className={estilos.fila}>
        <dt>Propina</dt>
        <dd data-testid="propina">{propina === null ? 'sin elegir' : pesosDeCentavos(propina)}</dd>
      </div>
      <div className={`${estilos.fila} ${estilos.granTotal}`}>
        <dt>Total</dt>
        <dd data-testid="total">{pesosDeCentavos(total)}</dd>
      </div>
    </dl>
  );
}

/** Antes de cerrar: el desglose con la propina que arranca de su elección por defecto, nunca preseleccionada (AC-37.1, AC-37.2). */
function Checkout({ cuenta, controlador, almacenPropina, abierta, onCerrar, bloqueada, releerMesa, nombresDeLaOrden, antesDeConfirmar, congelarLaOrden, avisoDeLaOrden }: { cuenta: CuentaComensal; controlador: ControladorCuenta; almacenPropina: AlmacenPropina; abierta: boolean; onCerrar: () => void; bloqueada: boolean; releerMesa: () => void; nombresDeLaOrden?: (itemIds: string[]) => string[]; antesDeConfirmar?: () => Promise<boolean>; congelarLaOrden?: () => () => void; avisoDeLaOrden?: string | null }) {
  const [eleccion, setEleccion] = useState<EleccionPropina | null>(() => eleccionInicial(almacenPropina.leer()));
  const [problema, setProblema] = useState<string | null>(null);
  const [pendientes, setPendientes] = useState(false);
  const [cerrando, setCerrando] = useState(false);
  /** Las notas no se pudieron guardar: no se cerró (AC-10.6). */
  const [sinGuardar, setSinGuardar] = useState(false);
  /** Lo escrito en «Otra» sin «Aplicar»: cuenta como aplicado al cerrar. */
  const pendienteRef: MutableRefObject<(() => EleccionPropina | 'invalida' | null) | null> = useRef(null);
  // Al abrir la hoja se arranca otra vez de su elección por defecto (la de otra mesa u otra visita).
  useEffect(() => {
    if (abierta) {
      setEleccion(eleccionInicial(almacenPropina.leer()));
      setProblema(null);
      setPendientes(false);
      setSinGuardar(false);
    }
  }, [abierta, almacenPropina]);
  const propina = calcularPropina(cuenta.consumo_centavos, eleccion);

  async function cerrar(pend: 'confirmar' | 'descartar' | null) {
    if (cerrando) return;
    // Un monto escrito en «Otra» y sin «Aplicar» vale como aplicado; uno inválido no cierra (el selector explica por qué).
    const escrito = pendienteRef.current?.() ?? null;
    if (escrito === 'invalida') return;
    const elegida = escrito ?? eleccion;
    if (escrito) setEleccion(escrito);
    const propinaAlCerrar = calcularPropina(cuenta.consumo_centavos, elegida);
    setCerrando(true);
    setProblema(null);
    setSinGuardar(false);
    if (pend === 'confirmar' && antesDeConfirmar && !(await antesDeConfirmar())) {
      setSinGuardar(true);
      setCerrando(false);
      return;
    }
    const soltar = pend === 'confirmar' ? congelarLaOrden?.() : undefined;
    const r: ResultadoCuenta = await controlador.cerrar(propinaAlCerrar, pend);
    soltar?.();
    // «Confirmarlos y cerrar» sube el consumo: una propina en porcentaje se recalcula sobre lo que quedó (el PUT vale con la cuenta cerrada).
    if (r.ok && pend === 'confirmar' && elegida?.tipo === 'porcentaje' && r.cuenta.consumo_centavos !== cuenta.consumo_centavos) {
      // Sola, detrás de un cierre que sí se hizo: si el pase cambió entre los dos, no se dice que no se hizo lo que tocó.
      await controlador.cambiarPropina(calcularPropina(r.cuenta.consumo_centavos, elegida) ?? 0, { sigueAOtra: true });
    }
    setCerrando(false);
    if (r.ok) return;
    if (r.motivo === 'pendientes') setPendientes(true);
    else if (r.motivo === 'fuera_del_menu') setProblema(textoFueraDelMenu(nombresDeLaOrden?.(r.itemIds) ?? []));
    // Los avisos de red y de límite ya los pinta el controlador.
    else if (r.motivo !== 'sin_conexion' && r.motivo !== 'limite' && r.motivo !== 'credencial' && r.motivo !== 'generico') setProblema(MENSAJES[r.motivo] ?? null);
    // El teléfono no sabía que quedaba una: se pide ya, sin esperar al aviso del canal.
    if (r.motivo === 'cuenta_en_la_mesa') releerMesa();
  }
  // Resuelta la cuenta de la mesa, lo que se le contestó de ella ya no viene al caso.
  const [estabaBloqueada, setEstabaBloqueada] = useState(bloqueada);
  if (estabaBloqueada !== bloqueada) {
    setEstabaBloqueada(bloqueada);
    if (!bloqueada) setProblema(null);
  }
  /** Otra acción de la cuenta va en camino (también un pago que se repite solo): tocar no haría nada, y se ve. */
  const enCamino = cerrando || controlador.ocupado;
  // La tarjeta ya lo dice, con sus dos salidas.
  const problemaALaVista = sinGuardar ? (avisoDeLaOrden ?? null) : bloqueada && problema === MENSAJES.cuenta_en_la_mesa ? null : problema;

  return (
    <>
      <section aria-label="Desglose" className={estilos.seccion}>
        {/* Debajo de la cuenta de otra persona, hay que decir de quién es ésta. */}
        {bloqueada && <h3 className={estilos.subtitulo}>Lo tuyo</h3>}
        <Partidas partidas={cuenta.partidas} miembroId={cuenta.miembro_id} />
      </section>
      {/* Ni propina ni «Cerrar»: hasta que alguien pague la que quedó, el servidor no deja cerrar (AC-31.13). */}
      {bloqueada && (
        <Boton ancho variante="fantasma" onClick={onCerrar}>
          Seguir pidiendo
        </Boton>
      )}
      {/* Se esconde, no se desmonta: lo escrito en «Otra» sin «Aplicar» sigue ahí cuando la cuenta de la mesa se resuelve. */}
      <div className={estilos.porCerrar} hidden={bloqueada}>
        <section aria-label="Propina" className={estilos.seccion}>
          <h3 className={estilos.subtitulo}>¿Dejas propina?</h3>
          <p className={estilos.nota}>Es un dato que le mostramos a tu mesero: Carta no cobra ni reparte propinas.</p>
          <SelectorPropina consumoCentavos={cuenta.consumo_centavos} eleccion={eleccion} onElegir={setEleccion} deshabilitado={enCamino} pendienteRef={pendienteRef} />
        </section>
        <Totales consumo={cuenta.consumo_centavos} propina={propina} />
        <p className={estilos.nota}>Es un total estimado: tu mesero lo confirma al cobrar.</p>
        {problemaALaVista && (
          <p className={estilos.aviso} role="alert">
            {problemaALaVista}
          </p>
        )}
        {pendientes ? (
          <section aria-label="Platillos sin confirmar" className={estilos.seccion}>
            <p className={estilos.aviso} role="alert">
              Tienes platillos sin confirmar en tu orden. ¿Qué hacemos con ellos?
            </p>
            <Boton ancho disabled={enCamino} onClick={() => void cerrar('confirmar')}>
              Confirmarlos y cerrar mi cuenta
            </Boton>
            <Boton ancho variante="secundario" disabled={enCamino} onClick={() => void cerrar('descartar')}>
              Descartarlos y cerrar mi cuenta
            </Boton>
            <Boton ancho variante="fantasma" disabled={cerrando} onClick={() => setPendientes(false)}>
              Volver
            </Boton>
          </section>
        ) : (
          <>
            <Boton ancho cargando={enCamino} conservarFoco onClick={() => void cerrar(null)}>
              Cerrar mi cuenta
            </Boton>
            <Boton ancho variante="fantasma" disabled={cerrando} onClick={onCerrar}>
              Seguir pidiendo
            </Boton>
          </>
        )}
      </div>
    </>
  );
}

/** Con la cuenta cerrada: lo que se le enseña al mesero (AC-37.10), la propina cambiable y «Ya pagué». */
function CuentaCerrada({ cuenta, controlador, sinPedir, refTitulo, llamarMesero }: { cuenta: CuentaComensal; controlador: ControladorCuenta; sinPedir: boolean; refTitulo: RefObject<HTMLHeadingElement>; llamarMesero?: ReactNode }) {
  const [problema, setProblema] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  // Al cerrarse la cuenta el foco pasa al encabezado: el botón que lo tenía desaparece.
  useEffect(() => {
    const foco = document.activeElement;
    if (!foco || foco === document.body || !foco.isConnected) refTitulo.current?.focus();
  }, []);
  const validado = cuenta.pago_validado !== null && cuenta.pago_validado !== undefined;
  const avisado = cuenta.aviso_pagado_en !== null && cuenta.aviso_pagado_en !== undefined;

  async function elegir(e: EleccionPropina) {
    const centavos = calcularPropina(cuenta.consumo_centavos, e);
    if (centavos === null || ocupado) return;
    setOcupado(true);
    setProblema(null);
    const r = await controlador.cambiarPropina(centavos);
    setOcupado(false);
    if (!r.ok && (r.motivo === 'rango' || r.motivo === 'pago_validado' || r.motivo === 'cuenta_abierta')) setProblema(MENSAJES[r.motivo] ?? null);
  }
  async function pague() {
    if (ocupado) return;
    setOcupado(true);
    await controlador.yaPague();
    setOcupado(false);
  }

  return (
    <>
      <section aria-label="Para enseñar al mesero" className={estilos.tarjetaMesero}>
        <h3 ref={refTitulo} tabIndex={-1} className={estilos.subtitulo}>
          {quienCerro(cuenta)}
        </h3>
        {!validado && laCerroElPersonal(cuenta) && (
          <>
            <p className={estilos.estado}>Ya no puedes pedir desde tu teléfono; si quieres algo más, pídeselo a tu mesero.</p>
            {sinPedir && <p className={estilos.aviso}>Lo que no habías confirmado no se pidió.</p>}
          </>
        )}
        {!validado && !avisado && cuenta.total_a_cobrar_centavos > 0 && <p className={estilos.paraPagar}>Enséñale esta pantalla a tu mesero para pagar.</p>}
        <Totales consumo={cuenta.consumo_centavos} propina={cuenta.propina_centavos ?? null} />
        {validado && (
          <p className={estilos.exito} role="status">
            <Palomita />
            {cuenta.pago_validado?.por.nombre ? `${cuenta.pago_validado.por.nombre} validó tu pago.` : 'Tu pago está validado.'} ¡Gracias!
          </p>
        )}
        {!validado && avisado && (
          <p className={estilos.estado} role="status">
            Avisamos a tu mesero que ya pagaste. Él lo confirma.
          </p>
        )}
      </section>
      {llamarMesero}
      <section aria-label="Desglose" className={estilos.seccion}>
        <Partidas partidas={cuenta.partidas} miembroId={cuenta.miembro_id} />
      </section>
      {problema && (
        <p className={estilos.aviso} role="alert">
          {problema}
        </p>
      )}
      {!validado && (
        <>
          <section aria-label="Cambiar propina" className={estilos.seccion}>
            <h3 className={estilos.subtitulo}>Cambiar mi propina</h3>
            <p className={estilos.nota}>Puedes cambiarla hasta que tu mesero valide el pago.</p>
            <SelectorPropina consumoCentavos={cuenta.consumo_centavos} eleccion={eleccionDeCuenta(cuenta)} onElegir={(e) => void elegir(e)} deshabilitado={ocupado || controlador.ocupado} />
          </section>
          <Boton ancho variante={avisado ? 'secundario' : 'primario'} disabled={ocupado || avisado} cargando={controlador.ocupado && !avisado} conservarFoco onClick={() => void pague()}>
            {avisado ? 'Ya avisaste que pagaste' : 'Ya pagué'}
          </Boton>
        </>
      )}
    </>
  );
}
