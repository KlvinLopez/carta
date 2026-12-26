import { useCallback, useEffect, useRef, useState } from 'react';

import { HojaInferior } from '../compartido/componentes';
import { ErrorApi } from '../compartido/http';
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

/** «Agotado»: búsqueda rápida con un interruptor por platillo (US-27). Optimista, con reversión si falla. */
export function Agotado({ servicio, abierta, onCerrar, alNoAutorizado }: Props) {
  const [q, setQ] = useState('');
  const [platillos, setPlatillos] = useState<PlatilloOp[] | null>(null);
  /** Lo que se le respondió a la persona al tocar un interruptor: una búsqueda no lo quita ni lo sustituye. */
  const [rechazo, setRechazo] = useState<string | null>(null);
  const pedida = useRef(0);
  const enCamino = useRef(0);
  /** Ordena interruptores y búsquedas: lo marcado después de salir una búsqueda, o aún en camino, gana a lo que ella traiga. */
  const reloj = useRef(0);
  const marcados = useRef(new Map<string, { platillo: PlatilloOp; hasta: number }>());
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
            return marcado && marcado.hasta > salio ? marcado.platillo : p;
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
  }, [abierta, anotar]);

  async function cambiar(p: PlatilloOp) {
    const disponible = !p.disponible;
    const pintar = (platillo: PlatilloOp, hasta: number) => {
      marcados.current.set(p.id, { platillo, hasta });
      setPlatillos((lista) => lista?.map((x) => (x.id === p.id ? platillo : x)) ?? null);
    };
    setRechazo(null);
    pintar({ ...p, disponible }, Infinity);
    try {
      const nuevo = await servicio.marcarDisponible(p.id, disponible);
      pintar(nuevo, ++reloj.current);
    } catch (error) {
      if (error instanceof ErrorApi && error.estado === 401) return alNoAutorizado(error);
      pintar(p, ++reloj.current);
      setRechazo(textoDeFallo(error));
    }
  }
  const textoDelAviso = rechazo ?? (fallo === null ? null : textoDeFallo(fallo));

  return (
    <HojaInferior abierta={abierta} onCerrar={onCerrar} titulo="Agotado" descripcion="Busca un platillo y márcalo como agotado.">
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
            <div>
              {p.nombre}
              {p.categoria && <small>{p.categoria}</small>}
              {!p.disponible && p.no_disponible_por && <small>Lo marcó {p.no_disponible_por}</small>}
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={!p.disponible}
              aria-label={`${p.nombre}: agotado`}
              className={estilos.interruptor}
              onClick={() => void cambiar(p)}
            />
          </div>
        ))}
      </div>
    </HojaInferior>
  );
}
