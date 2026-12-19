import { useCallback, useEffect, useRef, useState } from 'react';

import { Boton, HojaInferior } from '../../compartido/componentes';
import { ErrorApi } from '../../compartido/http';
import { claseDeError } from '../entrada/errores';
import type { LlaveDada, ServicioEntrada } from '../entrada/servicio';
import { CodigoQr } from './CodigoQr';
import { agrupar } from './cifras';
import estilos from './Llave.module.css';

/** AC-42.5: la llave de un comensal dura 2 min [supuesto]. */
export const VIGENCIA_LLAVE_COMENSAL_S = 120;

export interface PropsHojaAgregar {
  abierta: boolean;
  onCerrar: () => void;
  servicio: Pick<ServicioEntrada, 'agregar'>;
  /** El servidor dijo 403 `FUERA_DE_LA_MESA` o 410: la mesa ya no es de esta persona. */
  alSalirDeLaMesa?: () => void;
  alCerrarse?: () => void;
}

type Estado =
  | { fase: 'pidiendo' }
  | { fase: 'llave'; llave: LlaveDada; hasta: number }
  | { fase: 'error'; texto: string; espera: number | null };

/**
 * «Agregar a alguien» (AC-42.5): una llave para una persona, 2 min, con su cuenta. Las cifras y el QR **sólo viven en esta
 * pantalla** mientras la hoja está abierta: al cerrarla se tiran del estado y no se escriben en ningún almacén (AC-42.11).
 */
export function HojaAgregar({ abierta, onCerrar, servicio, alSalirDeLaMesa, alCerrarse }: PropsHojaAgregar) {
  const [estado, setEstado] = useState<Estado>({ fase: 'pidiendo' });
  const [ahora, setAhora] = useState(() => Date.now());
  const pidiendo = useRef(false);
  const vivo = useRef(true);
  useEffect(() => {
    vivo.current = true;
    return () => {
      vivo.current = false;
    };
  }, []);

  const pedir = useCallback(async () => {
    if (pidiendo.current) return;
    pidiendo.current = true;
    setEstado({ fase: 'pidiendo' });
    try {
      const llave = await servicio.agregar();
      if (!vivo.current) return;
      const recibida = Date.now();
      // El reloj del teléfono puede ir adelantado o atrasado: si `vence_en` no cabe en la vigencia de la llave, manda la vigencia.
      const segundos = (Date.parse(llave.vence_en) - recibida) / 1000;
      const dura = segundos > 0 && segundos <= VIGENCIA_LLAVE_COMENSAL_S + 5 ? segundos : VIGENCIA_LLAVE_COMENSAL_S;
      setAhora(recibida);
      setEstado({ fase: 'llave', llave, hasta: recibida + dura * 1000 });
    } catch (error) {
      if (!vivo.current) return;
      const clase = claseDeError(error);
      const codigo = error instanceof ErrorApi ? error.codigo : '';
      if (clase === 'cerrada') return alCerrarse?.();
      if (clase === 'fuera_de_la_mesa') return alSalirDeLaMesa?.();
      const espera = error instanceof ErrorApi ? error.reintentarEn : null;
      const texto =
        codigo === 'CUENTA_CERRADA'
          ? 'La cuenta de la mesa ya se cerró: no se puede agregar a nadie.'
          : clase === 'entrada_cerrada'
            ? 'La entrada a esta mesa está cerrada; tu mesero puede dar la entrada.'
            : clase === 'sin_conexion'
              ? 'Sin conexión. Revisa tu señal e inténtalo de nuevo.'
              : clase === 'limite'
                ? `Vamos un poco rápido. Espera${espera ? ` ${espera} s` : ' unos segundos'} e inténtalo de nuevo.`
                : 'No pudimos darte una entrada. Inténtalo de nuevo.';
      setEstado({ fase: 'error', texto, espera: clase === 'limite' ? espera : null });
    } finally {
      pidiendo.current = false;
    }
  }, [servicio, alSalirDeLaMesa, alCerrarse]);

  // Al abrir la hoja se pide la llave; al cerrarla se tira todo.
  useEffect(() => {
    if (abierta) void pedir();
    else setEstado({ fase: 'pidiendo' });
  }, [abierta, pedir]);

  // La cuenta atrás de la llave.
  const hasta = estado.fase === 'llave' ? estado.hasta : null;
  useEffect(() => {
    if (hasta === null) return;
    const t = setInterval(() => setAhora(Date.now()), 1000);
    return () => clearInterval(t);
  }, [hasta]);

  const falta = hasta === null ? 0 : Math.max(0, Math.ceil((hasta - ahora) / 1000));
  const vencida = estado.fase === 'llave' && falta === 0;
  return (
    <HojaInferior abierta={abierta} onCerrar={onCerrar} titulo="Agregar a alguien" etiquetaCerrar="Cerrar">
      <div className={estilos.hoja}>
        {estado.fase === 'pidiendo' && (
          <p className={estilos.texto} role="status">
            Preparando la entrada…
          </p>
        )}
        {estado.fase === 'llave' && !vencida && (
          <div className={estilos.llave}>
            <p className={estilos.texto}>Que apunte la cámara de su teléfono a este QR o escriba estas cifras. Sirve para una persona.</p>
            <CodigoQr enlace={estado.llave.enlace} />
            <p className={estilos.cifras} aria-label={`Cifras: ${estado.llave.cifras.split('').join(' ')}`}>
              {agrupar(estado.llave.cifras)}
            </p>
            <p className={estilos.cuenta} role="timer" aria-live="off">
              {`Vence en ${Math.floor(falta / 60)}:${String(falta % 60).padStart(2, '0')}`}
            </p>
          </div>
        )}
        {vencida && (
          <>
            <p className={estilos.aviso} role="status">
              Esta entrada ya venció.
            </p>
            <Boton ancho onClick={() => void pedir()}>
              Dar otra entrada
            </Boton>
          </>
        )}
        {estado.fase === 'error' && (
          <>
            <p className={estilos.error} role="alert">
              {estado.texto}
            </p>
            <Boton ancho variante="secundario" onClick={() => void pedir()}>
              Intentar de nuevo
            </Boton>
          </>
        )}
      </div>
    </HojaInferior>
  );
}
