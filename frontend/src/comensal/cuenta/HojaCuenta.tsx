import { useEffect, useRef, useState, type MutableRefObject, type ReactNode, type RefObject } from 'react';

import { Boton, HojaInferior, Palomita } from '../../compartido/componentes';
import estilos from './Cuenta.module.css';
import { pesosDeCentavos } from './formato';
import { calcularPropina, eleccionInicial, PORCENTAJES_RAPIDOS, type AlmacenPropina, type EleccionPropina } from './propina';
import type { CuentaComensal, Partida } from './servicioCuenta';
import { SelectorPropina } from './SelectorPropina';
import type { ControladorCuenta, ResultadoCuenta } from './useCuenta';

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
}

const MENSAJES: Record<string, string> = {
  rango: 'El total de tu cuenta pasa del máximo permitido. Baja la propina e inténtalo de nuevo.',
  pago_validado: 'El personal ya validó tu pago: la propina quedó como estaba.',
  cuenta_abierta: 'Tu cuenta todavía no está cerrada.',
  sin_conexion: 'Sin conexión. Tu cuenta sigue como estaba; inténtalo de nuevo cuando vuelva la red.',
  limite: 'Vamos un poco rápido. Espera unos segundos e inténtalo de nuevo.',
  credencial: 'Tu lugar en la mesa venció. Vuelve a escanear el código de la mesa.',
  generico: 'No pudimos completar la acción. Inténtalo de nuevo.',
};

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
export function HojaCuenta({ abierta, onCerrar, controlador, almacenPropina, onAjustes, sinPedir = false, llamarMesero }: PropsHojaCuenta) {
  const { cuenta, cargando, aviso } = controlador;
  const cerrada = cuenta !== null && cuenta.estado !== 'pidiendo';
  const refQuien = useRef<HTMLHeadingElement>(null);
  // Cerrada por el personal, el foco va a quién la cerró y el lector de pantalla lo dice. El efecto va aquí, por encima de
  // la hoja: corre después de que ésta anotó a dónde devolver el foco.
  const cierreDelPersonal = cerrada && laCerroElPersonal(cuenta) ? cuenta.cerrada!.en : null;
  useEffect(() => {
    if (abierta && cierreDelPersonal !== null) refQuien.current?.focus();
  }, [abierta, cierreDelPersonal]);
  return (
    <HojaInferior abierta={abierta} onCerrar={onCerrar} titulo={cerrada ? 'Mi cuenta' : 'Cerrar mi cuenta'} etiquetaCerrar="Cerrar la hoja de mi cuenta">
      <div className={estilos.hoja}>
        {aviso && (
          <p className={estilos.aviso} role="alert">
            {MENSAJES[aviso]}
          </p>
        )}
        {!cuenta ? (
          <p className={estilos.estado} role="status">
            {cargando ? 'Cargando tu cuenta…' : aviso ? '' : 'Tu cuenta aparecerá aquí.'}
          </p>
        ) : cerrada ? (
          <CuentaCerrada cuenta={cuenta} controlador={controlador} sinPedir={sinPedir} refTitulo={refQuien} llamarMesero={llamarMesero} />
        ) : (
          <Checkout cuenta={cuenta} controlador={controlador} almacenPropina={almacenPropina} abierta={abierta} onCerrar={onCerrar} />
        )}
        {onAjustes && (
          <Boton ancho variante="fantasma" onClick={onAjustes}>
            Mis ajustes
          </Boton>
        )}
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
function Checkout({ cuenta, controlador, almacenPropina, abierta, onCerrar }: { cuenta: CuentaComensal; controlador: ControladorCuenta; almacenPropina: AlmacenPropina; abierta: boolean; onCerrar: () => void }) {
  const [eleccion, setEleccion] = useState<EleccionPropina | null>(() => eleccionInicial(almacenPropina.leer()));
  const [problema, setProblema] = useState<string | null>(null);
  const [pendientes, setPendientes] = useState(false);
  const [cerrando, setCerrando] = useState(false);
  /** Lo escrito en «Otra» sin «Aplicar»: cuenta como aplicado al cerrar. */
  const pendienteRef: MutableRefObject<(() => EleccionPropina | 'invalida' | null) | null> = useRef(null);
  // Al abrir la hoja se arranca otra vez de su elección por defecto (la de otra mesa u otra visita).
  useEffect(() => {
    if (abierta) {
      setEleccion(eleccionInicial(almacenPropina.leer()));
      setProblema(null);
      setPendientes(false);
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
    const r: ResultadoCuenta = await controlador.cerrar(propinaAlCerrar, pend);
    // «Confirmarlos y cerrar» sube el consumo: una propina en porcentaje se recalcula sobre lo que quedó (el PUT vale con la cuenta cerrada).
    if (r.ok && pend === 'confirmar' && elegida?.tipo === 'porcentaje' && r.cuenta.consumo_centavos !== cuenta.consumo_centavos) {
      await controlador.cambiarPropina(calcularPropina(r.cuenta.consumo_centavos, elegida) ?? 0);
    }
    setCerrando(false);
    if (r.ok) return;
    if (r.motivo === 'pendientes') setPendientes(true);
    else if (r.motivo !== 'ocupado' && r.motivo !== 'sin_conexion' && r.motivo !== 'limite' && r.motivo !== 'credencial' && r.motivo !== 'generico') setProblema(MENSAJES[r.motivo] ?? null);
    else if (r.motivo === 'ocupado') return;
    // Los avisos de red y de límite ya los pinta el controlador.
  }

  return (
    <>
      <section aria-label="Desglose" className={estilos.seccion}>
        <Partidas partidas={cuenta.partidas} miembroId={cuenta.miembro_id} />
      </section>
      <section aria-label="Propina" className={estilos.seccion}>
        <h3 className={estilos.subtitulo}>¿Dejas propina?</h3>
        <p className={estilos.nota}>Es un dato que le mostramos a tu mesero: Carta no cobra ni reparte propinas.</p>
        <SelectorPropina consumoCentavos={cuenta.consumo_centavos} eleccion={eleccion} onElegir={setEleccion} deshabilitado={cerrando} pendienteRef={pendienteRef} />
      </section>
      <Totales consumo={cuenta.consumo_centavos} propina={propina} />
      <p className={estilos.nota}>Es un total estimado: tu mesero lo confirma al cobrar.</p>
      {problema && (
        <p className={estilos.aviso} role="alert">
          {problema}
        </p>
      )}
      {pendientes ? (
        <section aria-label="Platillos sin confirmar" className={estilos.seccion}>
          <p className={estilos.aviso} role="alert">
            Tienes platillos sin confirmar en tu orden. ¿Qué hacemos con ellos?
          </p>
          <Boton ancho disabled={cerrando} onClick={() => void cerrar('confirmar')}>
            Confirmarlos y cerrar mi cuenta
          </Boton>
          <Boton ancho variante="secundario" disabled={cerrando} onClick={() => void cerrar('descartar')}>
            Descartarlos y cerrar mi cuenta
          </Boton>
          <Boton ancho variante="fantasma" disabled={cerrando} onClick={() => setPendientes(false)}>
            Volver
          </Boton>
        </section>
      ) : (
        <>
          <Boton ancho cargando={cerrando} onClick={() => void cerrar(null)}>
            Cerrar mi cuenta
          </Boton>
          <Boton ancho variante="fantasma" disabled={cerrando} onClick={onCerrar}>
            Seguir pidiendo
          </Boton>
        </>
      )}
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
            <SelectorPropina consumoCentavos={cuenta.consumo_centavos} eleccion={eleccionDeCuenta(cuenta)} onElegir={(e) => void elegir(e)} deshabilitado={ocupado} />
          </section>
          <Boton ancho variante={avisado ? 'secundario' : 'primario'} disabled={ocupado || avisado} onClick={() => void pague()}>
            {avisado ? 'Ya avisaste que pagaste' : 'Ya pagué'}
          </Boton>
        </>
      )}
    </>
  );
}
