import { useEffect, useState, type RefObject } from 'react';

import { Boton, Palomita } from '../../compartido/componentes';
import { perdioElFoco } from '../mesa/foco';
import { Consumo } from './Consumo';
import estilos from './Cuenta.module.css';
import { MENSAJES } from './mensajes';
import { calcularPropina, PORCENTAJES_RAPIDOS, type EleccionPropina } from './propina';
import { laCerroElPersonal, quienCerro } from './quienCerro';
import { SelectorPropina } from './SelectorPropina';
import type { CuentaComensal } from './servicioCuenta';
import { Totales } from './Totales';
import type { ControladorCuenta } from './useCuenta';

/** La propina declarada de una cuenta cerrada, vista como lo que el comensal pudo haber elegido. */
function eleccionDeCuenta(cuenta: CuentaComensal): EleccionPropina | null {
  const propina = cuenta.propina_centavos;
  if (propina === null || propina === undefined) return null;
  if (propina === 0) return { tipo: 'ninguna' };
  const p = PORCENTAJES_RAPIDOS.find((x) => calcularPropina(cuenta.consumo_centavos, { tipo: 'porcentaje', porcentaje: x }) === propina);
  return p !== undefined ? { tipo: 'porcentaje', porcentaje: p } : { tipo: 'monto', centavos: propina };
}

export interface PropsCuentaCerrada {
  cuenta: CuentaComensal;
  controlador: ControladorCuenta;
  /** Se armaba algo que no llegó a pedirse cuando el personal la cerró (AC-29.19). */
  sinPedir: boolean;
  /** Quién la cerró: recibe el foco. */
  refTitulo: RefObject<HTMLHeadingElement>;
}

/** Con la cuenta cerrada: lo que se le enseña al mesero (AC-37.10), la propina cambiable y «Ya pagué». */
export function CuentaCerrada({ cuenta, controlador, sinPedir, refTitulo }: PropsCuentaCerrada) {
  const [problema, setProblema] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  // Al cerrarse la cuenta el foco pasa al encabezado: el botón que lo tenía desaparece.
  useEffect(() => {
    if (perdioElFoco()) refTitulo.current?.focus();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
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
        <h2 ref={refTitulo} tabIndex={-1} className={estilos.subtitulo}>
          {quienCerro(cuenta)}
        </h2>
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
      <Consumo cuenta={cuenta} />
      {problema && (
        <p className={estilos.aviso} role="alert">
          {problema}
        </p>
      )}
      {!validado && (
        <>
          <section aria-label="Cambiar propina" className={estilos.seccion}>
            <h2 className={estilos.subtitulo}>Cambiar mi propina</h2>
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
