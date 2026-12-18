import { useEffect, useState } from 'react';

import { HojaInferior } from '../compartido/componentes';
import { ErrorApi } from '../compartido/http';
import estilos from './Personal.module.css';
import type { PlatilloOp, ServicioOp } from './servicio';
import { textoDeFallo } from './textos';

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
  const [fallo, setFallo] = useState<string | null>(null);

  useEffect(() => {
    if (!abierta) return;
    const control = new AbortController();
    const t = setTimeout(() => {
      servicio
        .platillos(q, control.signal)
        .then((p) => {
          setPlatillos(p);
          setFallo(null);
        })
        .catch((error: unknown) => {
          if (control.signal.aborted) return;
          if (error instanceof ErrorApi && error.estado === 401) return alNoAutorizado(error);
          setFallo(textoDeFallo(error));
        });
    }, ESPERA_BUSQUEDA_MS);
    return () => {
      clearTimeout(t);
      control.abort();
    };
  }, [servicio, abierta, q, alNoAutorizado]);

  async function cambiar(p: PlatilloOp) {
    const disponible = !p.disponible;
    setFallo(null);
    setPlatillos((lista) => lista?.map((x) => (x.id === p.id ? { ...x, disponible } : x)) ?? null);
    try {
      const nuevo = await servicio.marcarDisponible(p.id, disponible);
      setPlatillos((lista) => lista?.map((x) => (x.id === p.id ? nuevo : x)) ?? null);
    } catch (error) {
      if (error instanceof ErrorApi && error.estado === 401) return alNoAutorizado(error);
      setPlatillos((lista) => lista?.map((x) => (x.id === p.id ? p : x)) ?? null);
      setFallo(textoDeFallo(error));
    }
  }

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
      {fallo && (
        <p className={estilos.error} role="alert">
          {fallo}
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
