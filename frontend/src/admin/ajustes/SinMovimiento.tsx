import { useEffect, useId, useRef, useState, type FormEvent } from 'react';

import { Boton } from '../../compartido/componentes';
import type { Restaurante } from '../armazon/RestauranteActivo';
import c from '../gestion/Gestion.module.css';
import { errorDeCampo, mensajeDe } from '../gestion/mensajes';
import { Interruptor } from '../menu/Interruptor';
import type { ServicioAjustes } from './servicio';
import s from './SinMovimiento.module.css';
import {
  AVISO_APP_CERRADA,
  AVISO_TODAVIA_NO,
  cambiosSinMovimiento,
  campoDe,
  erroresSinMovimiento,
  minutosDe,
  SIN_EDICIONES,
  suenaDe,
  textoDe,
  ZONAS_SIN_MOVIMIENTO,
  type ClaveZona,
  type Ediciones,
  type SinMovimiento,
} from './sinMovimientoDatos';

type Errores = Partial<Record<ClaveZona, string>>;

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

function Editor({ servicio, restaurante, alGuardar, guardado }: Props & { guardado: SinMovimiento }) {
  const id = useId();
  const [e, setE] = useState<Ediciones>(SIN_EDICIONES);
  // Lo que había al salir de un campo o al tocar «Guardar»: a medio escribir («1» de «100») no se regaña a nadie.
  const [revisado, setRevisado] = useState<Ediciones>(SIN_EDICIONES);
  const [delServidor, setDelServidor] = useState<Errores>({});
  const [errorEnvio, setErrorEnvio] = useState<string | null>(null);
  const [listo, setListo] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const campos = useRef<Partial<Record<ClaveZona, HTMLInputElement | null>>>({});
  const [enfocar, setEnfocar] = useState<{ clave: ClaveZona } | null>(null);
  useEffect(() => {
    if (enfocar) campos.current[enfocar.clave]?.focus();
  }, [enfocar]);

  const { hay, cuerpo } = cambiosSinMovimiento(guardado, e);
  const deAhora = erroresSinMovimiento(guardado, e);
  const alRevisar = erroresSinMovimiento(guardado, revisado);
  const errorDe = (clave: ClaveZona) => delServidor[clave] ?? (alRevisar[clave] ? deAhora[clave] : undefined);
  const primeraCon = (errores: Errores) => ZONAS_SIN_MOVIMIENTO.find((z) => errores[z.clave])?.clave;

  const editar = (parte: Partial<Ediciones>) => {
    setE((previo) => ({ ...previo, ...parte }));
    setDelServidor({});
    setErrorEnvio(null);
    setListo(false);
  };

  async function guardar(evento: FormEvent) {
    evento.preventDefault();
    if (enviando || !hay) return;
    setRevisado(e);
    setErrorEnvio(null);
    const mala = primeraCon(deAhora);
    if (mala) {
      setEnfocar({ clave: mala });
      return;
    }
    setEnviando(true);
    try {
      const nuevo = await servicio.cambiar(restaurante.id, { mesas_sin_movimiento: cuerpo });
      alGuardar(nuevo);
      setE(SIN_EDICIONES);
      setRevisado(SIN_EDICIONES);
      setListo(true);
    } catch (error) {
      // Nada se aplicó (el servidor cambia todo o nada): lo escrito queda para corregir o reintentar.
      const suyos: Errores = {};
      for (const { clave } of ZONAS_SIN_MOVIMIENTO) {
        const mensaje = errorDeCampo(error, campoDe(clave));
        if (mensaje) suyos[clave] = mensaje;
      }
      const primera = primeraCon(suyos);
      if (primera) {
        // Aquí el orden estaba bien: el servidor lo comparó con tiempos que esta pantalla no tiene.
        setDelServidor(suyos);
        setErrorEnvio('Alguien más cambió estos tiempos mientras los editabas. Vuelve a cargar la página para verlos.');
      } else {
        setErrorEnvio(mensajeDe(error, 'No pudimos guardar los tiempos. Inténtalo de nuevo.'));
      }
    } finally {
      setEnviando(false);
    }
  }

  const hastaVerde = minutosDe(textoDe(guardado, e, 'amarillo')) ?? guardado.amarillo_min;
  return (
    <form className={c.seccion} aria-labelledby="titulo-sin-movimiento" noValidate onSubmit={(ev) => void guardar(ev)}>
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
                    disabled={enviando}
                    onChange={(ev) => editar({ minutos: { ...e.minutos, [clave]: ev.target.value } })}
                    onBlur={() => setRevisado(e)}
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
                ocupado={enviando}
                alCambiar={(valor) => editar({ sonidos: { ...e.sonidos, [clave]: valor } })}
              />
            </li>
          );
        })}
      </ul>

      {errorEnvio && (
        <p className={c.error} role="alert">
          {errorEnvio}
        </p>
      )}
      {listo && (
        <p className={c.exito} role="status">
          Guardado. Los aparatos de tu personal lo reciben solos, sin recargar.
        </p>
      )}
      <Boton type="submit" ancho cargando={enviando} disabled={!hay}>
        Guardar tiempos y sonidos
      </Boton>
    </form>
  );
}
