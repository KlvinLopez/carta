import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';

import { nombreDeClave } from '../comensal/menu/filtros';
import { enUnaFrase } from '../comensal/platillo/queLleva';
import { HojaInferior, useEnfriamientoTrasCambio } from '../compartido/componentes';
import { ErrorApi } from '../compartido/http';
import { apunta } from './conservarVista';
import { ESPERA_TRAS_MOVERSE_MS } from './Mesas';
import estilos from './Personal.module.css';
import type { PlatilloOp, ServicioOp } from './servicio';
import { textoDeFallo } from './textos';
import { useRepetirLectura } from './useRepetirLectura';

export const ESPERA_BUSQUEDA_MS = 250;

interface Props {
  servicio: ServicioOp;
  abierta: boolean;
  onCerrar: () => void;
  alNoAutorizado: (error?: unknown) => void;
}

/** Lo que cambia el interruptor. Lo demás de la fila es de la carta: un interruptor que falla no lo regresa a como estaba. */
const soloDisponible = ({ disponible, no_disponible_desde, no_disponible_por }: PlatilloOp): Partial<PlatilloOp> => ({ disponible, no_disponible_desde, no_disponible_por });

/**
 * «Agotado»: búsqueda rápida con un interruptor por platillo (US-27). Optimista, con reversión si falla. Tocar el nombre abre
 * ahí mismo sus alérgenos y qué lleva (AC-47.19), con lo que trajo la búsqueda: lo que el dueño corrija con la hoja abierta
 * sale al buscar otra cosa, al mover ese interruptor o al volver a abrirla.
 */
export function Agotado({ servicio, abierta, onCerrar, alNoAutorizado }: Props) {
  const [q, setQ] = useState('');
  const [platillos, setPlatillos] = useState<PlatilloOp[] | null>(null);
  /** Lo que se le respondió a la persona al tocar un interruptor: una búsqueda no lo quita ni lo sustituye. */
  const [rechazo, setRechazo] = useState<string | null>(null);
  const pedida = useRef(0);
  const enCamino = useRef(0);
  /** Ordena interruptores y búsquedas: lo marcado después de salir una búsqueda, o aún en camino, gana a lo que ella traiga. */
  const reloj = useRef(0);
  const marcados = useRef(new Map<string, { cambio: Partial<PlatilloOp>; hasta: number }>());
  /** Los platillos con su ficha abierta. Cada uno por su cuenta: cerrar otro al abrir éste lo movería bajo el dedo. */
  const [abiertos, setAbiertos] = useState<ReadonlySet<string>>(new Set());
  // Abrir o cerrar una ficha corre lo de abajo (y lo de arriba, si la hoja estaba hasta el final): el segundo toque de un
  // doble toque caería en el interruptor de otro platillo.
  const recienMovidos = useEnfriamientoTrasCambio(abiertos, ESPERA_TRAS_MOVERSE_MS);
  // La búsqueda que falla se repite sola (T-4.96) con lo que diga el campo en ese momento. Con otra en camino no.
  const [fallo, anotar] = useRepetirLectura((signal) => (enCamino.current === 0 ? buscar(signal) : undefined));
  const buscar = useCallback(
    async (signal: AbortSignal) => {
      const mia = ++pedida.current;
      const salio = ++reloj.current;
      enCamino.current++;
      try {
        const lista = await servicio.platillos(q, signal);
        if (mia !== pedida.current || signal.aborted) return;
        setPlatillos(
          lista.map((p) => {
            const marcado = marcados.current.get(p.id);
            return marcado && marcado.hasta > salio ? { ...p, ...marcado.cambio } : p;
          }),
        );
        anotar(null);
      } catch (error) {
        if (mia !== pedida.current || signal.aborted) return;
        if (error instanceof ErrorApi && error.estado === 401) return alNoAutorizado(error);
        anotar(error);
      } finally {
        enCamino.current--;
      }
    },
    [servicio, q, alNoAutorizado, anotar],
  );

  useEffect(() => {
    pedida.current++; // con otra cosa en el campo, o con la hoja cerrada, lo que venía en camino ya no se pinta
    if (!abierta) return;
    const control = new AbortController();
    const t = setTimeout(() => void buscar(control.signal), ESPERA_BUSQUEDA_MS);
    return () => {
      clearTimeout(t);
      control.abort();
    };
  }, [abierta, buscar]);

  // Al cerrar y al abrir la hoja se olvidan los dos avisos: ni se repite nada ni sale después lo que falló con ella cerrada.
  useEffect(() => {
    anotar(null);
    setRechazo(null);
    setAbiertos((a) => (a.size > 0 ? new Set() : a));
  }, [abierta, anotar]);

  const alternar = (id: string) =>
    setAbiertos((a) => {
      const otros = new Set(a);
      if (!otros.delete(id)) otros.add(id);
      return otros;
    });

  async function cambiar(p: PlatilloOp) {
    const disponible = !p.disponible;
    // Se pone encima de la fila, nunca en su lugar: lo que una respuesta no traiga (un servidor de antes) no se pierde.
    const pintar = (cambio: Partial<PlatilloOp>, hasta: number) => {
      marcados.current.set(p.id, { cambio, hasta });
      setPlatillos((lista) => lista?.map((x) => (x.id === p.id ? { ...x, ...cambio } : x)) ?? null);
    };
    setRechazo(null);
    pintar({ ...soloDisponible(p), disponible }, Infinity);
    try {
      const nuevo = await servicio.marcarDisponible(p.id, disponible);
      pintar(nuevo, ++reloj.current);
    } catch (error) {
      if (error instanceof ErrorApi && error.estado === 401) return alNoAutorizado(error);
      pintar(soloDisponible(p), ++reloj.current);
      setRechazo(textoDeFallo(error));
    }
  }
  const textoDelAviso = rechazo ?? (fallo === null ? null : textoDeFallo(fallo));

  /** Un toque pegado a una ficha que se abrió o se cerró no cuenta, ni en un nombre ni en un interruptor. */
  const siNoVienePegado = (hacer: () => void) => (ev: MouseEvent) => {
    if (!apunta(ev) || !recienMovidos()) hacer();
  };

  return (
    <HojaInferior abierta={abierta} onCerrar={onCerrar} titulo="Agotado" descripcion="Busca un platillo y márcalo como agotado.">
      <div className={estilos.agotado}>
        <input
          className={estilos.buscar}
          type="search"
          value={q}
          onChange={(ev) => setQ(ev.target.value)}
          placeholder="Buscar platillo"
          aria-label="Buscar platillo"
          maxLength={80}
        />
        {textoDelAviso && (
          <p className={estilos.error} role="alert">
            {textoDelAviso}
          </p>
        )}
        <div className={estilos.lista}>
          {platillos?.length === 0 && <p className={estilos.vacio}>No encontramos ese platillo.</p>}
          {platillos?.map((p) => (
            <div key={p.id} className={estilos.platillo}>
              <div className={`${estilos.nombrePlatillo} ${abiertos.has(p.id) ? estilos.abierto : ''}`}>
                {/* Vacío y encima del texto: su nombre es sólo el del platillo, y lo demás se lee como descripción. */}
                <button
                  type="button"
                  data-cubre=""
                  aria-expanded={abiertos.has(p.id)}
                  aria-label={p.nombre}
                  aria-describedby={`datos-${p.id}`}
                  onClick={siNoVienePegado(() => alternar(p.id))}
                />
                <div>
                  {p.nombre}
                  <div id={`datos-${p.id}`}>
                    {p.categoria && <small>{p.categoria}</small>}
                    {!p.disponible && p.no_disponible_por && <small>Lo marcó {p.no_disponible_por}</small>}
                  </div>
                </div>
              </div>
              {/* Va antes que el interruptor: con un lector de pantalla es lo que sigue al nombre. Está desde antes de abrirse para que se anuncie. */}
              <div className={estilos.fichaPlatillo} aria-live="polite">
                {abiertos.has(p.id) && <Ficha platillo={p} />}
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={!p.disponible}
                aria-label={`${p.nombre}: agotado`}
                className={estilos.interruptor}
                onClick={siNoVienePegado(() => void cambiar(p))}
              />
            </div>
          ))}
        </div>
      </div>
    </HojaInferior>
  );
}

/**
 * Lo que el personal contesta sobre un platillo (AC-47.19), con los nombres y el orden que lee el comensal. Sin el dato (un
 * servidor de antes) no se dice nada de alérgenos: «el restaurante no dijo» sería afirmar algo que no se sabe.
 */
function Ficha({ platillo: { alergenos, que_lleva } }: { platillo: PlatilloOp }) {
  const queLleva = enUnaFrase(que_lleva);
  return (
    <>
      {alergenos && <p>{alergenos.length > 0 ? `Contiene: ${alergenos.map(nombreDeClave).join(', ')}` : 'El restaurante no dijo qué alérgenos lleva.'}</p>}
      {queLleva && (
        <p>
          <strong>Algo de lo que lleva:</strong> {queLleva}. No es todo.
        </p>
      )}
      <p>Si es por una alergia, pregunta en la cocina antes de contestar.</p>
    </>
  );
}
