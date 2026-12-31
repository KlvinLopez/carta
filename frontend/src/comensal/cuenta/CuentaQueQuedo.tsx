import { useEffect, useRef } from 'react';

import { LlamarMesero } from '../llamar/LlamarMesero';
import { useSeMueveSola } from '../mesa/Pagina';
import type { ControladorOrden } from '../orden/useOrden';
import estilos from './Cuenta.module.css';
import { AvisoYaPaso, CuentasEnLaMesa, loQueQuedo, textoDeResultado } from './CuentasEnLaMesa';
import type { ControladorTomar } from './useTomarCuenta';

export interface PropsCuentaQueQuedo {
  tomar: ControladorTomar;
  /** Mi pago ya se validó: no puedo tomar otra. */
  pagado: boolean;
  miCuentaCerrada: boolean;
  /** Para «Llamar al mesero», que es la otra salida de esa cuenta. */
  controlador: ControladorOrden;
  /** Lleva a confirmarla en «Mi cuenta». */
  onElegir: (miembroId: string) => void;
}

/** En «Mi mesa», la mesa de todos: la cuenta de quien ya no está (AC-31.13) y lo que pasó con ella. */
export function CuentaQueQuedo({ tomar, pagado, miCuentaCerrada, controlador, onElegir }: PropsCuentaQueQuedo) {
  const { cuentas, intento, resultado, pasadas } = tomar;
  useSeMueveSola(loQueQuedo(tomar));
  // Lo que se dejó de pagar y sí pasó: el foco va a ello.
  const refPaso = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (pasadas.length > 0) refPaso.current?.focus();
  }, [pasadas.length]);
  return (
    <>
      <AvisoYaPaso tomar={tomar} refAviso={refPaso} />
      {resultado && (
        <p className={resultado.r.tipo === 'tomada' ? estilos.exito : estilos.estado} role="status">
          {textoDeResultado(resultado.r, miCuentaCerrada, cuentas.length > 0)}
        </p>
      )}
      {(cuentas.length > 0 || intento !== null) && (
        <CuentasEnLaMesa tomar={tomar} pagado={pagado} onElegir={(id) => !tomar.enviando && onElegir(id)} llamarMesero={<LlamarMesero controlador={controlador} />} />
      )}
    </>
  );
}
