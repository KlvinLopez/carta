import { useEffect, useId, useRef, useState } from 'react';

import { Boton } from '../../compartido/componentes';
import c from '../gestion/Gestion.module.css';
import { errorDeCampo, mensajeDe } from '../gestion/mensajes';
import { Interruptor } from '../menu/Interruptor';
import h from './Horario.module.css';
import {
  AVISO_SIN_DIAS,
  borradorDe,
  cambiosDeHorario,
  cierraDeMadrugada,
  DIAS,
  erroresDeHorario,
  sinDiaAbierto,
  ZONAS,
  type BorradorHorario,
  type DiaSemana,
} from './horarioDatos';
import type { ServicioAjustes } from './servicio';
import type { Restaurante } from '../armazon/RestauranteActivo';

/**
 * Horario del restaurante (US-38, T-3.19): un tramo por día con interruptor y horas, y la zona horaria. Guarda con un
 * `PATCH` parcial que sólo manda lo que cambió; si el servidor no aplica nada, el borrador se queda como estaba para
 * reintentar. El cambio aplica en el siguiente escaneo (AC-38.7): no hay nada que «publicar». Fuera de horario
 * escanear no mete a nadie y la llave del personal sí vale (AC-42.26): ya no hay un ajuste que elegir (T-4.26).
 */
export function EditorHorario({
  servicio,
  restaurante,
  alGuardar,
}: {
  servicio: ServicioAjustes;
  restaurante: Restaurante;
  alGuardar: (nuevo: Restaurante) => void;
}) {
  const idZona = useId();
  // `null` mientras nadie toque nada: el horario que se ve es el guardado, aunque otra persona lo cambie.
  const [borrador, setBorrador] = useState<BorradorHorario | null>(null);
  const deLoGuardado = borradorDe(restaurante.horario);
  const b = borrador ?? deLoGuardado;
  const [errorEnvio, setErrorEnvio] = useState<string | null>(null);
  const [guardado, setGuardado] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [intentado, setIntentado] = useState(false);

  const cambios = cambiosDeHorario(restaurante.horario, b);
  const hayCambios = Object.keys(cambios).length > 0;
  const errores = intentado ? erroresDeHorario(b) : {};
  const avisoSinDias = intentado && sinDiaAbierto(b);
  const refAviso = useRef<HTMLParagraphElement>(null);
  // El foco va al aviso sólo cuando lo provoca «Guardar» (las demás apariciones las anuncia `role="alert"`).
  const [enfocarAviso, setEnfocarAviso] = useState(0);
  useEffect(() => {
    if (enfocarAviso > 0) refAviso.current?.focus();
  }, [enfocarAviso]);
  const zonas = ZONAS.some((z) => z.id === b.zona) ? ZONAS : [...ZONAS, { id: b.zona, nombre: b.zona }];

  const editar = (cambio: (previo: BorradorHorario) => BorradorHorario) => {
    setBorrador((previo) => {
      const nuevo = cambio(previo ?? deLoGuardado);
      return JSON.stringify(nuevo) === JSON.stringify(deLoGuardado) ? null : nuevo;
    });
    setGuardado(false);
  };
  const poner = (dia: DiaSemana, parte: Partial<BorradorHorario['dias'][DiaSemana]>) =>
    editar((p) => ({ ...p, dias: { ...p.dias, [dia]: { ...p.dias[dia], ...parte } } }));

  async function guardar() {
    setIntentado(true);
    setErrorEnvio(null);
    if (sinDiaAbierto(b)) {
      setEnfocarAviso((n) => n + 1);
      return;
    }
    if (Object.keys(erroresDeHorario(b)).length > 0 || !hayCambios) return;
    setEnviando(true);
    try {
      const nuevo = await servicio.cambiar(restaurante.id, { horario: cambios });
      alGuardar(nuevo);
      setBorrador(null);
      setIntentado(false);
      setGuardado(true);
    } catch (error) {
      // Nada se aplicó (el servidor cambia todo o nada): el borrador queda para reintentar.
      setErrorEnvio(
        errorDeCampo(error, 'zona_horaria') ??
          errorDeCampo(error, 'horario') ??
          mensajeDe(error, 'No pudimos guardar el horario. Inténtalo de nuevo.'),
      );
    } finally {
      setEnviando(false);
    }
  }

  return (
    <section className={c.seccion} aria-labelledby="titulo-horario">
      <h2 id="titulo-horario" className={c.subtitulo}>
        Horario
      </h2>
      <p className={c.ayuda}>
        Fuera de horario, quien escanee ve «estamos cerrados» y el menú; tu personal sigue dando la entrada con la llave.
        Las mesas que ya están abiertas no se tocan. El cambio aplica en el siguiente escaneo.
      </p>

      <Interruptor
        etiqueta={b.conHorario ? 'Con horario' : 'Sin horario: abierto siempre'}
        platillo="Horario de atención"
        activo={b.conHorario}
        ocupado={enviando}
        alCambiar={(valor) => editar((p) => ({ ...p, conHorario: valor }))}
      />

      {b.conHorario && (
        <>
          {avisoSinDias && (
            <p ref={refAviso} tabIndex={-1} className={c.error} role="alert">
              {AVISO_SIN_DIAS}
            </p>
          )}
          <ul className={h.dias}>
            {DIAS.map(({ clave, nombre }) => {
              const d = b.dias[clave];
              const error = errores[clave];
              return (
                <li key={clave} className={h.dia}>
                  <div className={h.cabeza}>
                    <span className={h.nombreDia}>{nombre}</span>
                    <Interruptor
                      etiqueta={d.abierto ? 'Abierto' : 'Cerrado'}
                      platillo={nombre}
                      className={h.interruptorDia}
                      activo={d.abierto}
                      ocupado={enviando}
                      alCambiar={(valor) => poner(clave, { abierto: valor })}
                    />
                  </div>
                  {d.abierto && (
                    <div className={h.horas}>
                      <label className={h.hora}>
                        <span className={h.etiquetaHora}>Abre</span>
                        <input
                          type="time"
                          className={h.entradaHora}
                          value={d.abre}
                          aria-label={`${nombre}: abre`}
                          aria-invalid={error ? true : undefined}
                          disabled={enviando}
                          onChange={(ev) => poner(clave, { abre: ev.target.value })}
                        />
                      </label>
                      <label className={h.hora}>
                        <span className={h.etiquetaHora}>Cierra</span>
                        <input
                          type="time"
                          className={h.entradaHora}
                          value={d.cierra}
                          aria-label={`${nombre}: cierra`}
                          aria-invalid={error ? true : undefined}
                          disabled={enviando}
                          onChange={(ev) => poner(clave, { cierra: ev.target.value })}
                        />
                      </label>
                    </div>
                  )}
                  {cierraDeMadrugada(d) && (
                    <p className={c.ayuda}>Cierra de madrugada, ya el día siguiente.</p>
                  )}
                  {d.abierto && d.extra.length > 0 && (
                    <p className={c.ayuda}>
                      Este día tiene {d.extra.length} tramo{d.extra.length === 1 ? '' : 's'} más que se conserva
                      {d.extra.length === 1 ? '' : 'n'} tal cual.
                    </p>
                  )}
                  {!d.abierto && d.extra.length > 0 && (
                    <p className={c.ayuda}>
                      Este día tenía {d.extra.length + 1} tramos: al guardar se quitarán todos. Vuelve a abrirlo antes de
                      guardar si quieres conservarlos.
                    </p>
                  )}
                  {error && (
                    <p className={c.error} role="alert">
                      {error}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>

          <div className={h.campo}>
            <label htmlFor={idZona} className={h.etiquetaCampo}>
              Zona horaria
            </label>
            <select
              id={idZona}
              className={h.selector}
              value={b.zona}
              disabled={enviando}
              onChange={(ev) => editar((p) => ({ ...p, zona: ev.target.value }))}
            >
              {zonas.map((z) => (
                <option key={z.id} value={z.id}>
                  {z.nombre}
                </option>
              ))}
            </select>
          </div>
        </>
      )}

      {errorEnvio && (
        <p className={c.error} role="alert">
          {errorEnvio}
        </p>
      )}
      {guardado && (
        <p className={c.exito} role="status">
          Horario guardado. Aplica desde el siguiente escaneo.
        </p>
      )}
      <Boton type="button" ancho cargando={enviando} disabled={!hayCambios} onClick={() => void guardar()}>
        Guardar horario
      </Boton>
    </section>
  );
}
