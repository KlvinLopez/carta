import { useEffect, useRef } from 'react';

import { Boton, HojaInferior, Rotulo } from '../compartido/componentes';
import { CodigoQr } from '../compartido/qr/CodigoQr';
import estilos from './Personal.module.css';
import type { LlaveDada, LlaveEnCursoOp } from './servicio';
import { useAhora } from './useAhora';

/**
 * Lo que la pantalla guarda de una llave dada. **Sólo vive en el estado de la pantalla** mientras la hoja está abierta
 * (AC-42.11): nunca en `localStorage`, `sessionStorage`, la URL ni un registro. `datos` (las cifras y el enlace del QR)
 * se borra en cuanto la llave vence; `sesionId` es la sesión que se vio al darla (`null` con la mesa libre) y la que se
 * manda si se vuelve a dar, nunca la vigente (regla de T-4.14).
 */
export interface LlaveEnPantalla {
  sesionId: string | null;
  datos: LlaveDada | null;
  venceEn: string;
  cupo: number;
  mesaNumero: number;
}

export const CUPO_MIN = 1;
export const CUPO_MAX = 12;

/** `2:41` desde los milisegundos que faltan (nunca negativo). */
export function cuenta(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/**
 * ¿Es la misma llave? El `vence_en` de la respuesta de «Dar entrada» y el de `llave_en_curso` del piso pueden salir de
 * lecturas distintas y serializarse con otra precisión: se tolera un segundo (ronda 1 de T-4.25, B1).
 */
export const mismaLlave = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) <= 1000;

/** «482913» se lee «482 913». */
export const enSeisCifras = (cifras: string) => `${cifras.slice(0, 3)} ${cifras.slice(3)}`;

interface Props {
  llave: LlaveEnPantalla;
  /** La llave vigente de la mesa según el piso (sin cifras ni QR): de ahí sale «Entraron N de M». */
  enCurso: LlaveEnCursoOp | null;
  desfaseMs: number;
  /** Se está pidiendo una llave nueva. */
  cargando: boolean;
  fallo: string | null;
  /** Una llave nueva (sustituye a la anterior), con otro número de lugares si se pide. */
  alDarOtra: (cupo?: number) => void;
  alVencer: () => void;
  alCerrar: () => void;
}

/** «Dar entrada» (AC-42.4, AC-42.10): las cifras en grande, el QR, «Entraron N de M» y la cuenta de 3 min. */
export function HojaLlave({ llave, enCurso, desfaseMs, cargando, fallo, alDarOtra, alVencer, alCerrar }: Props) {
  // La cuenta se calcula con la hora del servidor (el teléfono corrige su reloj con la cabecera `Date` del piso).
  const ahora = useAhora(desfaseMs, 1000);
  const venceMs = Date.parse(llave.venceEn);
  const restante = Number.isFinite(venceMs) ? venceMs - ahora : 0;
  const vencida = llave.datos === null || restante <= 0;
  const aviso = useRef(alVencer);
  aviso.current = alVencer;
  useEffect(() => {
    if (vencida && llave.datos !== null) aviso.current();
  }, [vencida, llave.datos]);

  // La llave del piso es la nuestra si vence a la misma hora; si no, otro aparato dio una nueva y la nuestra ya no vale.
  const esLaMisma = enCurso !== null && mismaLlave(enCurso.vence_en, llave.venceEn);
  const sustituida = enCurso !== null && !esLaMisma;
  const ultimo = useRef<{ entradas: number; cupo: number } | null>(null);
  if (esLaMisma) ultimo.current = { entradas: enCurso.entradas, cupo: enCurso.cupo };
  const conteo = ultimo.current ?? { entradas: llave.datos?.entradas ?? 0, cupo: llave.cupo };
  const llena = conteo.entradas >= conteo.cupo;
  const viva = !vencida && !sustituida && !llena && llave.datos !== null;

  const menos = Math.max(CUPO_MIN, conteo.cupo - 1);
  const mas = Math.min(CUPO_MAX, conteo.cupo + 1);

  return (
    <HojaInferior abierta onCerrar={alCerrar} titulo={`Mesa ${llave.mesaNumero}: dar entrada`} descripcion="Que escaneen el QR con la cámara o tecleen las seis cifras al unirse.">
      <div className={estilos.hoja}>
        {fallo && (
          <p className={estilos.error} role="alert">
            {fallo}
          </p>
        )}
        {viva && llave.datos && (
          <>
            <div className={estilos.llaveCifras} aria-label={`Cifras de la llave: ${llave.datos.cifras.split('').join(' ')}`} role="group">
              {enSeisCifras(llave.datos.cifras)}
            </div>
            <CodigoQr texto={llave.datos.enlace} modo="Byte" etiqueta="Código QR de la llave de la mesa" className={estilos.qr} />
            <p className={estilos.llaveCuenta} role="timer" aria-label="Tiempo que le queda a la llave">
              Vence en {cuenta(restante)}
            </p>
          </>
        )}
        {vencida && <p className={estilos.estado} role="status">La llave venció. Da otra para que puedan entrar.</p>}
        {sustituida && !vencida && <p className={estilos.estado} role="status">Alguien más dio una llave nueva en esta mesa: la tuya ya no vale.</p>}
        {llena && !vencida && !sustituida && <p className={estilos.estado} role="status">Ya entraron todos los que cabían.</p>}
        <p className={estilos.llaveCuenta} role="status">
          Entraron {conteo.entradas} de {conteo.cupo}
        </p>
        <div className={estilos.llaveLugares} role="group" aria-label="Lugares de la llave">
          <Boton compacto variante="secundario" disabled={cargando || conteo.cupo <= CUPO_MIN} aria-label="Un lugar menos" onClick={() => alDarOtra(menos)}>
            −
          </Boton>
          <span>Para {conteo.cupo} {conteo.cupo === 1 ? 'persona' : 'personas'}</span>
          <Boton compacto variante="secundario" disabled={cargando || conteo.cupo >= CUPO_MAX} aria-label="Un lugar más" onClick={() => alDarOtra(mas)}>
            +
          </Boton>
        </div>
        <Boton ancho variante="secundario" cargando={cargando} onClick={() => alDarOtra(conteo.cupo)}>
          <Rotulo>Dar otra llave</Rotulo>
        </Boton>
        <Boton ancho onClick={alCerrar}>
          Listo
        </Boton>
      </div>
    </HojaInferior>
  );
}
