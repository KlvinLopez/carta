import { Fragment, useId, useLayoutEffect, useRef, useState } from 'react';

import { Avatar, Palomita, Rebota, useCambios } from '../../compartido/componentes';
import { nombresDeLaMesa } from '../cuenta/nombres';
import { HojaAlias } from '../entrada/HojaAlias';
import type { SesionEstado } from '../entrada/servicio';
import type { ResultadoAlias } from '../entrada/useEntrada';
import { aQuienSeEspera, hayQueContar } from './aQuienSeEspera';
import { Trazo } from './BotonRedondo';
import estilos from './Gente.module.css';
import { useSeMueveSola } from './Pagina';

type Miembro = SesionEstado['miembros'][number];

/** Un estado que el teléfono no conoce (retirado, flotante, otro nuevo) no se pinta como comensal. */
const ESTADOS_EN_LA_MESA: string[] = ['armando', 'listo', 'cuenta_cerrada', 'pagada', 'flotante'];
// El servidor ya no manda a los retirados en `miembros` (T-3.2); este filtro es sólo defensa ante un estado desconocido.
export const enLaMesa = (estado: SesionEstado): Miembro[] => estado.miembros.filter((m) => ESTADOS_EN_LA_MESA.includes(m.estado));

export interface PropsGente {
  estado: SesionEstado;
  /** «Agregar a alguien» (AC-42.5): una llave de dos minutos para una persona. */
  onAgregar?: () => void;
  /** Tocar mi círculo: cambiar mi nombre, que antes sólo se podía desde la bienvenida. */
  onCambiarAlias?: (alias: string) => Promise<ResultadoAlias>;
  /** La persona cuya orden se ve en lugar de la mía, o `null`. */
  elegido: string | null;
  onElegir: (miembroId: string | null) => void;
  /** Dónde sale su orden (`mesa/LoQueSePide.tsx`). */
  idPanel: string;
}

/**
 * Un círculo con el nombre y, de quien ya confirmó, su palomita. Es lo que se ve: el nombre del botón lo pone quien la usa, en
 * un solo texto para lectores (partido en dos hijos, el navegador mete un espacio entre «Tú» y la coma).
 */
function Cara({ miembro, nombre }: { miembro: Miembro; nombre: string }) {
  const listo = miembro.estado === 'listo';
  const cambios = useCambios(listo);
  return (
    <>
      <span className={estilos.circulo} aria-hidden="true">
        <Avatar nombre={miembro.alias} color={miembro.color_avatar} tamano="medio" />
        {listo && (
          <span className={estilos.listo} data-testid="palomita-de-listo">
            <Palomita className={estilos.palomita} animada={cambios > 0} />
          </span>
        )}
      </span>
      <span className={estilos.nombre} aria-hidden="true">
        {nombre}
      </span>
    </>
  );
}

/**
 * La fila de la gente, con palomita en quien ya confirmó, y debajo la barra con «N de M listos» y quién falta. Tocar a otra
 * persona enseña su orden en el lugar de la mía (AC-50.10).
 */
export function Gente({ estado, onAgregar, onCambiarAlias, elegido, onElegir, idPanel }: PropsGente) {
  const [conMiNombre, setConMiNombre] = useState(false);
  const idListo = useId();
  const contar = hayQueContar(estado);
  useSeMueveSola(contar);
  // Lo que mide cambia solo (alguien entra, un nombre largo, quién falta en dos renglones): lo de abajo se mueve.
  const seccion = useRef<HTMLElement>(null);
  const [alto, setAlto] = useState<number>();
  useLayoutEffect(() => setAlto(seccion.current?.offsetHeight));
  // Al girar el teléfono o cambiar la letra no hay pintado: se mide cuando ocurre, no en el siguiente, que frenaría un toque
  // sin que nada se hubiera movido entonces.
  useLayoutEffect(() => {
    const caja = seccion.current;
    if (!caja || typeof ResizeObserver === 'undefined') return;
    const vigia = new ResizeObserver(() => setAlto(caja.offsetHeight));
    vigia.observe(caja);
    return () => vigia.disconnect();
  }, []);
  useSeMueveSola(alto);
  const visibles = enLaMesa(estado);
  const yo = visibles.find((m) => m.id === estado.yo) ?? null;
  const enFila = yo ? [yo, ...visibles.filter((m) => m !== yo)] : visibles;
  const viendoOtro = visibles.some((m) => m.id === elegido && m !== yo);
  const nombres = nombresDeLaMesa(estado.miembros);
  const { frase: faltan } = aQuienSeEspera(estado);
  const porcentaje = estado.total_miembros > 0 ? (estado.listos * 100) / estado.total_miembros : 0;
  return (
    <section ref={seccion} aria-label="La mesa" className={estilos.seccion}>
      <div className={estilos.fila} role="group" aria-label="Comensales en la mesa">
        {enFila.map((m) => {
          const descripcion = m.estado === 'listo' ? `${idListo}-${m.id}` : undefined;
          const cara = <Cara miembro={m} nombre={m === yo ? 'Tú' : nombres.get(m.id)!} />;
          return (
            <Fragment key={m.id}>
              {m === yo ? (
                <button
                  type="button"
                  className={estilos.persona}
                  data-elegida={viendoOtro ? undefined : ''}
                  aria-describedby={descripcion}
                  onClick={() => (viendoOtro ? onElegir(null) : setConMiNombre(true))}
                >
                  {cara}
                  <span className={estilos.soloLectores}>{`Tú, ${m.alias}. ${viendoOtro ? 'Ver mi orden' : 'Cambiar mi nombre'}`}</span>
                </button>
              ) : (
                <button
                  type="button"
                  className={estilos.persona}
                  data-elegida={elegido === m.id ? '' : undefined}
                  aria-pressed={elegido === m.id}
                  aria-controls={idPanel}
                  aria-describedby={descripcion}
                  onClick={() => onElegir(elegido === m.id ? null : m.id)}
                >
                  {cara}
                  <span className={estilos.soloLectores}>{`Ver la orden de ${nombres.get(m.id)}`}</span>
                </button>
              )}
              {/* Fuera del botón: dentro entraría en su nombre. */}
              {descripcion && (
                <span id={descripcion} className={estilos.soloLectores}>
                  Ya confirmó su orden.
                </span>
              )}
            </Fragment>
          );
        })}
        {onAgregar && (
          <button type="button" className={`${estilos.persona} ${estilos.agregar}`} aria-label="Agregar a alguien" onClick={onAgregar}>
            <span className={estilos.circulo}>
              <Trazo de="persona" tamano={26} />
            </span>
            <span className={estilos.nombre}>Agregar</span>
          </button>
        )}
      </div>
      {contar && (
        <div className={estilos.avance}>
          <svg className={estilos.barra} data-avance="" viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true" focusable="false">
            {/* Se estira con `transform`, que anima sin recalcular el trazado (regla 19 del movimiento). */}
            <rect x="0" y="0" height="10" width="100" transform={`scale(${porcentaje / 100} 1)`} />
          </svg>
          <div className={estilos.cuenta}>
            <Rebota como="p" role="status" valor={estado.listos} className={estilos.listos}>
              {estado.listos} de {estado.total_miembros} listos
            </Rebota>
            {faltan && <p className={estilos.faltan}>{faltan}</p>}
          </div>
        </div>
      )}
      {onCambiarAlias && yo && <HojaAlias abierta={conMiNombre} aliasActual={yo.alias} onCerrar={() => setConMiNombre(false)} onGuardar={onCambiarAlias} />}
    </section>
  );
}
