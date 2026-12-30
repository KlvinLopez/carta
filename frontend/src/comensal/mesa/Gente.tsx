import { useId, useState } from 'react';

import { Avatar, Rebota } from '../../compartido/componentes';
import { HojaAlias } from '../entrada/HojaAlias';
import type { SesionEstado } from '../entrada/servicio';
import type { ResultadoAlias } from '../entrada/useEntrada';
import { Trazo } from './BotonRedondo';
import estilos from './Gente.module.css';
import { useSeMueveSola } from './Pagina';

/** Un estado que el teléfono no conoce (retirado, flotante, otro nuevo) no se pinta como comensal. */
const ESTADOS_EN_LA_MESA: string[] = ['armando', 'listo', 'cuenta_cerrada', 'pagada', 'flotante'];

/** AC-11.6: «N de M listos» sólo dice algo antes de la primera comanda o con algo sin enviar; salida la ronda, vuelve a 0. */
const hayQueContar = (estado: SesionEstado): boolean => (estado.comandas ?? []).length === 0 || estado.miembros.some((m) => (m.items?.length ?? 0) > 0);

export interface PropsGente {
  estado: SesionEstado;
  /** Abre el detalle de un platillo de la orden de otro (modo consulta, AC-09.1). */
  onAbrirPlatillo?: (platilloId: string) => void;
  /** «Agregar a alguien» (AC-42.5): una llave de dos minutos para una persona. */
  onAgregar?: () => void;
  /** Tocar mi círculo: cambiar mi nombre, que antes sólo se podía desde la bienvenida. */
  onCambiarAlias?: (alias: string) => Promise<ResultadoAlias>;
}

/**
 * «N de M listos», un círculo por persona y, al final, el de agregar a alguien. Tocar a otra persona enseña su orden platillo por
 * platillo, sin nada que cambiar (AC-09.1, F3-1).
 */
export function Gente({ estado, onAbrirPlatillo, onAgregar, onCambiarAlias }: PropsGente) {
  const [elegido, setElegido] = useState<string | null>(null);
  const [conMiNombre, setConMiNombre] = useState(false);
  const idLista = useId();
  const contar = hayQueContar(estado);
  useSeMueveSola(contar);
  // El servidor ya no manda a los retirados en `miembros` (T-3.2); este filtro es sólo defensa ante un estado desconocido.
  const visibles = estado.miembros.filter((m) => ESTADOS_EN_LA_MESA.includes(m.estado));
  const yo = visibles.find((m) => m.id === estado.yo) ?? null;
  const enFila = yo ? [yo, ...visibles.filter((m) => m !== yo)] : visibles;
  const otro = visibles.find((m) => m.id === elegido) ?? null;
  return (
    <section aria-label="La mesa" className={estilos.seccion}>
      {contar && (
        <Rebota como="p" role="status" valor={estado.listos} className={estilos.listos}>
          {estado.listos} de {estado.total_miembros} listos
        </Rebota>
      )}
      <div className={estilos.fila} role="group" aria-label="Comensales en la mesa">
        {enFila.map((m) => {
          const cara = (
            <>
              <span className={estilos.circulo} aria-hidden="true">
                <Avatar nombre={m.alias} color={m.color_avatar} tamano="medio" anillo={m.estado === 'listo'} atenuado={m.estado !== 'listo'} />
              </span>
              <span className={estilos.nombre}>{m === yo ? 'Tú' : m.alias}</span>
            </>
          );
          return m === yo ? (
            <button key={m.id} type="button" className={estilos.persona} aria-label={`Tú, ${m.alias}. Cambiar mi nombre`} onClick={() => setConMiNombre(true)}>
              {cara}
            </button>
          ) : (
            <button
              key={m.id}
              type="button"
              className={estilos.persona}
              aria-pressed={elegido === m.id}
              aria-controls={idLista}
              aria-label={`Ver la orden de ${m.alias}`}
              onClick={() => setElegido((x) => (x === m.id ? null : m.id))}
            >
              {cara}
            </button>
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
      <div id={idLista} aria-live="polite">
        {otro && otro !== yo && (
          <div className={estilos.consulta}>
            <h2 className={estilos.consultaTitulo}>La orden de {otro.alias}</h2>
            {otro.items && otro.items.length > 0 ? (
              <ul className={estilos.consultaLista}>
                {otro.items.map((i, n) => (
                  <li key={`${i.platillo_id}-${n}`}>
                    {/* Abrir el detalle no edita nada: es sólo ver el platillo (AC-09.1, AC-09.2). */}
                    {onAbrirPlatillo ? (
                      <button type="button" className={estilos.consultaPlatillo} aria-label={`${i.cantidad} × ${i.nombre}: ver el platillo`} onClick={() => onAbrirPlatillo(i.platillo_id)}>
                        {i.cantidad} × {i.nombre}
                      </button>
                    ) : (
                      <span>
                        {i.cantidad} × {i.nombre}
                      </span>
                    )}
                    {i.notas ? <span className={estilos.detalle}> · {i.notas}</span> : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className={estilos.detalle}>
                {otro.estado === 'listo' ? (otro.items ? 'No va a pedir en esta ronda.' : 'Ya confirmó su orden.') : 'Todavía no agrega nada.'}
              </p>
            )}
          </div>
        )}
      </div>
      {onCambiarAlias && yo && <HojaAlias abierta={conMiNombre} aliasActual={yo.alias} onCerrar={() => setConMiNombre(false)} onGuardar={onCambiarAlias} />}
    </section>
  );
}
