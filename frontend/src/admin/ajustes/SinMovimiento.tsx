import { useEffect, useId, useRef, type FormEvent } from 'react';

import { Boton } from '../../compartido/componentes';
import type { Restaurante } from '../armazon/RestauranteActivo';
import c from '../gestion/Gestion.module.css';
import { Interruptor } from '../menu/Interruptor';
import type { ServicioAjustes } from './servicio';
import s from './SinMovimiento.module.css';
import {
  AVISO_APP_CERRADA,
  AVISO_TODAVIA_NO,
  minutosDe,
  suenaDe,
  textoDe,
  ZONAS_SIN_MOVIMIENTO,
  type ClaveZona,
  type SinMovimiento,
} from './sinMovimientoDatos';
import { useSinMovimiento } from './useSinMovimiento';

interface Props {
  servicio: ServicioAjustes;
  restaurante: Restaurante;
  alGuardar: (nuevo: Restaurante) => void;
}

/**
 * «Mesas sin movimiento» (AC-30.15, T-4.55): los minutos de cada zona y si suena, como el dibujo de la tarjeta A4. El
 * verde se ve y no se toca. Un servidor de antes no trae estos ajustes: entonces la sección no sale.
 */
export function EditorSinMovimiento(props: Props) {
  const guardado = props.restaurante.mesas_sin_movimiento;
  return guardado ? <Editor {...props} guardado={guardado} /> : null;
}

function Editor(props: Props & { guardado: SinMovimiento }) {
  const { guardado } = props;
  const id = useId();
  const { e, hay, listo, ocupado, aviso, enfocar, errorDe, editar, revisar, guardar } = useSinMovimiento(props);
  const campos = useRef<Partial<Record<ClaveZona, HTMLInputElement | null>>>({});
  useEffect(() => {
    if (enfocar && !ocupado) campos.current[enfocar.clave]?.focus(); // con los campos ya habilitados
  }, [enfocar, ocupado]);
  const alEnviar = (evento: FormEvent) => {
    evento.preventDefault();
    guardar();
  };

  const hastaVerde = minutosDe(textoDe(guardado, e, 'amarillo')) ?? guardado.amarillo_min;
  return (
    <form className={c.seccion} aria-labelledby="titulo-sin-movimiento" noValidate onSubmit={alEnviar}>
      <h2 id="titulo-sin-movimiento" className={c.subtitulo}>
        Mesas sin movimiento
      </h2>
      <p className={c.ayuda}>
        Una mesa cambia de color cuando pasa un rato sin que nadie pida, sirva ni haga nada en ella. Elige a los cuántos
        minutos, contados desde lo último que pasó, y si suena al llegar. Los tiempos siempre van en este orden.
      </p>
      <p className={s.aviso}>
        {AVISO_APP_CERRADA} {AVISO_TODAVIA_NO}
      </p>

      <ul className={s.zonas}>
        <li className={s.zona}>
          <p className={s.verde}>
            <span className={s.nombre} data-zona="verde">
              Verde
            </span>
            <span className={c.ayuda}>hasta {hastaVerde} min · nunca suena</span>
          </p>
        </li>
        {ZONAS_SIN_MOVIMIENTO.map(({ clave, nombre, ayuda }) => {
          const error = errorDe(clave);
          const suena = suenaDe(guardado, e, clave);
          const idCampo = `${id}-${clave}`;
          const describe = [ayuda ? `${idCampo}-a` : '', error ? `${idCampo}-e` : ''].filter(Boolean).join(' ');
          return (
            <li key={clave} className={s.zona}>
              <div className={s.fila}>
                <label htmlFor={idCampo} className={s.nombre} data-zona={clave}>
                  {nombre} desde <span className={c.srSolo}>(minutos)</span>
                </label>
                <span className={s.minutos}>
                  <input
                    ref={(nodo) => {
                      campos.current[clave] = nodo;
                    }}
                    id={idCampo}
                    className={s.entrada}
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    enterKeyHint="done"
                    maxLength={6}
                    value={textoDe(guardado, e, clave)}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={describe || undefined}
                    disabled={ocupado}
                    onChange={(ev) => editar({ minutos: { [clave]: ev.target.value } })}
                    onBlur={revisar}
                  />
                  <span aria-hidden="true">min</span>
                </span>
              </div>
              {ayuda && (
                <p id={`${idCampo}-a`} className={c.ayuda}>
                  {ayuda}
                </p>
              )}
              {error && (
                <p id={`${idCampo}-e`} className={c.error} role="alert">
                  {error}
                </p>
              )}
              <Interruptor
                etiqueta={suena ? 'Sonido: encendido' : 'Sonido: apagado'}
                platillo={nombre}
                className={s.sonido}
                activo={suena}
                ocupado={ocupado}
                alCambiar={(valor) => editar({ sonidos: { [clave]: valor } })}
              />
            </li>
          );
        })}
      </ul>

      {aviso && (
        <p className={c.error} role="alert">
          {aviso}
        </p>
      )}
      {listo && (
        <p className={c.exito} role="status">
          Guardado. Los aparatos de tu personal lo reciben solos, sin recargar.
        </p>
      )}
      <Boton type="submit" ancho cargando={ocupado} disabled={!hay}>
        Guardar tiempos y sonidos
      </Boton>
    </form>
  );
}
