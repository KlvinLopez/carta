import { useEffect, useId, useRef, useState } from 'react';

import { Boton } from '../../compartido/componentes';
import c from '../gestion/Gestion.module.css';
import { errorDeCampo, mensajeDe } from '../gestion/mensajes';
import { useFocoAlGuardar, useGuardadoConDuda } from '../gestion/useGuardadoConDuda';
import type { ErrorApi } from '../../compartido/http';
import { Interruptor } from '../menu/Interruptor';
import h from './Horario.module.css';
import {
  AVISO_SIN_DIAS,
  borradorDe,
  cambiosDeHorario,
  cierraDeMadrugada,
  conLoMandado,
  DIAS,
  erroresDeHorario,
  horarioLegible,
  sinDiaAbierto,
  yaQuedoHorario,
  ZONAS,
  type BorradorHorario,
  type DiaSemana,
  type HorarioCambios,
} from './horarioDatos';
import type { ServicioAjustes } from './servicio';
import type { Restaurante } from '../armazon/RestauranteActivo';

type Dias = Pick<BorradorHorario, 'conHorario' | 'dias'>;
const diasDe = ({ conHorario, dias }: BorradorHorario): Dias => ({ conHorario, dias });

/**
 * Horario del restaurante (US-38, T-3.19): un tramo por día con interruptor y horas, y la zona horaria. Guarda con un
 * `PATCH` parcial que sólo manda lo que cambió; si el servidor no aplica nada, el borrador se queda como estaba para
 * reintentar, y sin una respuesta clara lee antes de decir nada (`useGuardadoConDuda`, T-4.63). El cambio aplica en el
 * siguiente escaneo (AC-38.7): no hay nada que «publicar». Fuera de horario escanear no mete a nadie y la llave del
 * personal sí vale (AC-42.26): ya no hay un ajuste que elegir (T-4.26).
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
  const rid = restaurante.id;
  const g = useGuardadoConDuda<Restaurante, HorarioCambios>({
    rid,
    seccion: 'horario',
    boton: 'Guardar horario',
    restaurante,
    alGuardar,
    leer: (signal) => servicio.leer(rid, signal),
    mandar: (horario, signal) => servicio.cambiar(rid, { horario }, signal),
    deLaSeccion: (r) => {
      const horario = horarioLegible(r?.horario);
      return horario ? { horario } : null;
    },
    yaQuedo: (r, mandado) => yaQuedoHorario(r.horario, mandado),
    alQuedar: () => {
      setDias(null);
      setZona(null);
      setIntentado(false);
    },
  });
  const foco = useFocoAlGuardar<HTMLElement>(g.listo, g.ocupado);
  // Sólo lo que se tocó aquí, los días por un lado y la zona por otro (`null` = sin tocar): lo demás es lo guardado,
  // aunque lo cambie otra persona, y guardar no lo regresa.
  const [diasTocados, setDias] = useState<Dias | null>(() =>
    g.duda && 'horario' in g.duda ? diasDe(borradorDe(conLoMandado(restaurante.horario, g.duda))) : null,
  );
  const [zonaTocada, setZona] = useState<string | null>(() => g.duda?.zona_horaria ?? null);
  const deLoGuardado = borradorDe(restaurante.horario);
  const b: BorradorHorario = { ...deLoGuardado, ...diasTocados, zona: zonaTocada ?? deLoGuardado.zona };
  const [intentado, setIntentado] = useState(false);

  const cambios = cambiosDeHorario(restaurante.horario, b, g.duda);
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
    const nuevo = cambio(b);
    // Volver a lo de antes es soltarlo, salvo que esté en duda: entonces también es un cambio que hay que mandar.
    if (nuevo.zona !== b.zona) {
      setZona(!g.duda?.zona_horaria && nuevo.zona === deLoGuardado.zona ? null : nuevo.zona);
    } else {
      const igual = JSON.stringify(diasDe(nuevo)) === JSON.stringify(diasDe(deLoGuardado));
      setDias(igual && !(g.duda && 'horario' in g.duda) ? null : diasDe(nuevo));
    }
    g.quitarListo();
  };
  const poner = (dia: DiaSemana, parte: Partial<BorradorHorario['dias'][DiaSemana]>) =>
    editar((p) => ({ ...p, dias: { ...p.dias, [dia]: { ...p.dias[dia], ...parte } } }));

  const rechazado = (error: ErrorApi) =>
    errorDeCampo(error, 'zona_horaria') ?? errorDeCampo(error, 'horario') ?? mensajeDe(error, 'No pudimos guardar el horario. Inténtalo de nuevo.');

  function guardar() {
    if (g.enCamino()) return;
    setIntentado(true);
    g.soltarAviso();
    if (sinDiaAbierto(b)) return setEnfocarAviso((n) => n + 1);
    if (Object.keys(erroresDeHorario(b)).length > 0 || !hayCambios) return;
    foco.esperar();
    g.enviar(() => g.mandar(cambios, rechazado));
  }

  return (
    <section ref={foco.seccion} className={c.seccion} aria-labelledby="titulo-horario">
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
        ocupado={g.ocupado}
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
                      ocupado={g.ocupado}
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
                          disabled={g.ocupado}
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
                          disabled={g.ocupado}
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
              disabled={g.ocupado}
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

      {g.aviso && (
        <p className={c.error} role="alert">
          {g.aviso}
        </p>
      )}
      {g.listo && (
        <p ref={foco.mensaje} tabIndex={-1} className={c.exito} role="status">
          Horario guardado. Aplica desde el siguiente escaneo.
        </p>
      )}
      <Boton type="button" ancho conservarFoco cargando={g.ocupado} disabled={!hayCambios && !g.ocupado} onClick={guardar}>
        Guardar horario
      </Boton>
    </section>
  );
}
