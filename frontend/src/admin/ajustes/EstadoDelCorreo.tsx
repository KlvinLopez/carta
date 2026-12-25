import { useEffect, useRef } from 'react';

import { Boton } from '../../compartido/componentes';
import g from '../gestion/Gestion.module.css';
import c from './EstadoDelCorreo.module.css';
import { desdeCuando, SIN_CORREO, SIN_SABER_Y_SIN_BOTON, TEXTOS_CORREO, VACIO_SIN_CORREO, YA_NO_CABEN } from './correoTextos';
import type { ControlCorreo } from './useCorreo';

const TONO: Partial<Record<string, string>> = { de_la_cuenta: c.bien, comprobado: c.bien, rechazado: c.mal };

/**
 * Debajo del campo Correo: si por ahí llegan avisos y qué falta (AC-45.1, AC-45.2, AC-45.7). Habla de lo guardado, así que
 * con otro texto en el campo no dice nada (`callado`). La región que se anuncia está siempre; el texto cambia dentro.
 */
export function EstadoDelCorreo({ control, callado }: { control: ControlCorreo; callado: boolean }) {
  const { visto, soloVer, desde, recien, enviando, sinLeer, error, resultados, mandar, releer } = control;
  const texto = useRef<HTMLDivElement>(null);
  // Al terminar «Mandar», el botón puede haberse ido: el foco pasa a lo que se dice.
  useEffect(() => {
    if (resultados > 0) texto.current?.focus();
  }, [resultados]);

  const estado = callado ? null : (visto?.estado ?? null);
  const pide = !soloVer && (estado === 'falta' || estado === 'esperando' || estado === 'sin_saber');
  const conBoton = pide && visto?.puede_mandar && !desde;
  const parrafos: string[] = [];
  // Al dueño, un correo guardado que no es una dirección se lo dice el propio campo, con cómo arreglarlo.
  if (estado === 'vacio' && visto?.puede_mandar === false) parrafos.push(VACIO_SIN_CORREO);
  else if (estado && (estado !== 'no_sirve' || soloVer)) parrafos.push(estado === 'sin_saber' && !conBoton ? SIN_SABER_Y_SIN_BOTON : TEXTOS_CORREO[estado]);
  if (pide && !visto?.puede_mandar) parrafos.push(SIN_CORREO);
  else if (pide && desde) parrafos.push(YA_NO_CABEN, desdeCuando(desde, new Date()));
  const falloAlLeer = sinLeer && !visto && !callado;
  const nada = parrafos.length === 0 && !(error && !callado) && !falloAlLeer;

  return (
    <div className={nada ? c.vacio : c.estado}>
      <div aria-live="polite" ref={texto} tabIndex={-1} className={c.textos}>
        {parrafos.map((p, i) => (
          <p key={`${resultados}-${p}`} className={[c.texto, i === 0 && estado ? (TONO[estado] ?? '') : ''].join(' ')}>
            {p}
          </p>
        ))}
      </div>
      {error && !callado && (
        <p className={g.error} role="alert">
          {error}
        </p>
      )}
      {conBoton && (
        <Boton variante="secundario" ancho conservarFoco cargando={enviando} disabled={recien && !enviando} onClick={() => void mandar()}>
          {estado === 'falta' ? 'Mandar el correo' : 'Mandar otra vez'}
        </Boton>
      )}
      {falloAlLeer && (
        <>
          <p className={g.error} role="alert">
            No pudimos ver si tu correo está comprobado.
          </p>
          <Boton variante="secundario" ancho onClick={() => void releer()}>
            Volver a intentar
          </Boton>
        </>
      )}
    </div>
  );
}
