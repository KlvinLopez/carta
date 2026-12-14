import { createContext, useContext, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';

/** Adónde llevan la lista de mesas y el detalle: `/staff/<slug>` para el personal, `/admin/pedidos` para el dueño (T-3.7). */
export interface RutasPiso {
  mesas: string;
  mesa: (mesaId: string) => string;
}

const Contexto = createContext<RutasPiso | null>(null);

export function RutasPisoProvider({ rutas, children }: { rutas: RutasPiso; children: ReactNode }) {
  return <Contexto.Provider value={rutas}>{children}</Contexto.Provider>;
}

/** Las del área que monta la vista; sin proveedor, las del personal con el `slug` de la URL. */
export function useRutasPiso(): RutasPiso {
  const dadas = useContext(Contexto);
  const { slug = '' } = useParams<{ slug: string }>();
  if (dadas) return dadas;
  const base = `/staff/${encodeURIComponent(slug)}`;
  return { mesas: base, mesa: (id) => `${base}/mesa/${id}` };
}
