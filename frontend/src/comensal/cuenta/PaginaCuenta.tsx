import { useEffect, useRef, type ReactNode } from 'react';

import { Boton } from '../../compartido/componentes';
import { LlamarMesero } from '../llamar/LlamarMesero';
import { MeseroAvisado } from '../llamar/MeseroAvisado';
import { perdioElFoco } from '../mesa/foco';
import { Pagina, useSeMueveSola } from '../mesa/Pagina';
import type { ControladorOrden } from '../orden/useOrden';
import estilos from './Cuenta.module.css';
import { CuentaCerrada } from './CuentaCerrada';
import { AvisoYaPaso, ConfirmarCuentaEnLaMesa, CuentasEnLaMesa, loQueQuedo, textoDeResultado } from './CuentasEnLaMesa';
import { MENSAJES, SIN_CONEXION_EN_DUDA } from './mensajes';
import { PorCerrar, type OrdenParaCerrar } from './PorCerrar';
import type { AlmacenPropina } from './propina';
import { laCerroElPersonal, quienCerro } from './quienCerro';
import type { ControladorCuenta } from './useCuenta';
import type { ControladorTomar } from './useTomarCuenta';

export interface PropsPaginaCuenta {
  controlador: ControladorCuenta;
  almacenPropina: AlmacenPropina;
  campana: ReactNode;
  /** La mesa: para llamar al mesero junto a una cuenta que quedó, y para saber si ya está avisado. */
  controladorOrden: ControladorOrden;
  /** «Yo pago la de Ana»: las cuentas que quedaron en la mesa y la que se está confirmando (AC-31.13 a AC-31.16). */
  tomar: ControladorTomar;
  /** Lo que la cuenta necesita de «Mi orden» para «Confirmarlos y cerrar mi cuenta». */
  orden: OrdenParaCerrar;
  /** Se armaba algo que no llegó a pedirse cuando el personal la cerró (AC-29.19). */
  sinPedir: boolean;
  /** La flecha con la cuenta cerrada: ya no hay nada que pedir en «Mi mesa». */
  onVolverAlMenu: () => void;
  /** La flecha con la cuenta abierta y «Seguir pidiendo». */
  onVolverAMiMesa: () => void;
  /** Abre los ajustes del comensal (propina por defecto, salir de la mesa). */
  onAjustes: () => void;
}

/** «Mi cuenta»: antes de cerrar, el desglose y la propina; con la cuenta cerrada, la vista para enseñar al mesero. */
export function PaginaCuenta({ campana, onVolverAlMenu, onVolverAMiMesa, ...props }: PropsPaginaCuenta) {
  const { cuenta, miCuenta } = props.controlador;
  const cerrada = cuenta !== null && cuenta.estado !== 'pidiendo';
  /** La mesa dice que está cerrada y su cuenta todavía no llega. */
  const cerradaSinLeer = !cuenta && miCuenta !== 'pidiendo';
  const yaCerrada = cerrada || cerradaSinLeer;
  const titulo = props.tomar.confirmando ? 'Pagar otra cuenta' : yaCerrada ? 'Mi cuenta' : 'Cerrar mi cuenta';
  return (
    <Pagina titulo={titulo} tituloArriba volverA={yaCerrada ? 'Volver al menú' : 'Volver a mi mesa'} onVolver={yaCerrada ? onVolverAlMenu : onVolverAMiMesa} campana={campana}>
      <Contenido {...props} onSeguirPidiendo={onVolverAMiMesa} cerradaSinLeer={cerradaSinLeer} />
    </Pagina>
  );
}

function Contenido({ controlador, almacenPropina, controladorOrden, tomar, orden, sinPedir, onAjustes, onSeguirPidiendo, cerradaSinLeer }: Omit<PropsPaginaCuenta, 'campana' | 'onVolverAlMenu' | 'onVolverAMiMesa'> & { onSeguirPidiendo: () => void; cerradaSinLeer: boolean }) {
  const { cuenta, cargando, aviso, avisoDeLectura, miCuenta } = controlador;
  const cerrada = cuenta !== null && cuenta.estado !== 'pidiendo';
  // Al llegar, cerrarse o pagarse la cuenta cambian los botones de lugar; una duda de la orden que se quita sola (el fallo de
  // «Llamar al mesero» se va a los 3 minutos) sube lo de abajo.
  useSeMueveSola(cuenta?.estado ?? 'sin leer');
  useSeMueveSola(controladorOrden.dudasResueltas);
  useSeMueveSola(loQueQuedo(tomar));
  const refQuien = useRef<HTMLHeadingElement>(null);
  // Cerrada por el personal, el foco va a quién la cerró y el lector de pantalla lo dice.
  const cierreDelPersonal = cerrada && laCerroElPersonal(cuenta) ? cuenta.cerrada!.en : null;
  useEffect(() => {
    if (cierreDelPersonal !== null) refQuien.current?.focus();
  }, [cierreDelPersonal]);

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
    if (confirmada !== null) refConfirmar.current?.focus();
    else if (antes !== null) refDejada.current?.focus(); // «Volver»; con un resultado, el efecto de abajo manda
  }, [confirmada]);
  // En la confirmación, «un momento» y el fallo se anuncian donde salen; al volver a la cuenta, el foco va a lo que pasó.
  useEffect(() => {
    if (confirmada === null && resultado !== null) refResultado.current?.focus();
  }, [confirmada, resultado?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    // El botón que lo tenía se esconde (`hidden`), no se desmonta.
    if (bloqueada && confirmada === null && perdioElFoco()) refDejada.current?.focus();
  }, [bloqueada, confirmada]);
  // En la confirmación, el botón de pagar se va si mi pago se valida: el foco no se queda en el aire.
  useEffect(() => {
    if (confirmada !== null && pagado && perdioElFoco()) refConfirmar.current?.focus();
  }, [pagado]); // eslint-disable-line react-hooks/exhaustive-deps
  // Lo que se dejó de pagar y sí pasó, esté donde esté. Va el último: gana a los demás focos.
  useEffect(() => {
    if (tomar.pasadas.length > 0) refPaso.current?.focus();
  }, [tomar.pasadas.length]);

  const miCierre = miCuenta === 'pidiendo' ? null : cerrada ? quienCerro(cuenta) : 'Tu cuenta está cerrada.';
  const llamarMesero = <LlamarMesero controlador={controladorOrden} />;
  return (
    <>
      {/* Junto a la cuenta que quedó va «Llamar al mesero», que ya lo dice. */}
      {!hayEnLaMesa && !confirmando && <MeseroAvisado controlador={controladorOrden} />}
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
        {hayEnLaMesa && !confirmando && <CuentasEnLaMesa tomar={tomar} pagado={pagado} onElegir={tomar.elegir} llamarMesero={llamarMesero} refTitulo={refDejada} />}
        {!cuenta ? (
          <p className={estilos.estado} role="status">
            {cargando ? 'Cargando tu cuenta…' : aviso ? '' : 'Tu cuenta aparecerá aquí.'}
          </p>
        ) : cerrada ? (
          <CuentaCerrada cuenta={cuenta} controlador={controlador} sinPedir={sinPedir} refTitulo={refQuien} />
        ) : (
          <PorCerrar cuenta={cuenta} controlador={controlador} almacenPropina={almacenPropina} bloqueada={bloqueada} releerMesa={tomar.releerMesa} orden={orden} onSeguirPidiendo={onSeguirPidiendo} />
        )}
        <Boton ancho variante="fantasma" onClick={onAjustes}>
          Mis ajustes
        </Boton>
      </div>
    </>
  );
}
