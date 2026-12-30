import { useCallback, useMemo, useState } from 'react';

import type { ComandaOp, MesaOp } from './servicio';

/** Lo que contestó una acción cuando su mesa ya no estaba a la vista. De un pago sólo que hay que revisarlo: su texto es de `pagos`. */
export type Dicho = { mesaId: string; numero: number } & (DichoConTexto | { tipo: 'pago' });

export interface DichoConTexto {
  tipo: 'error' | 'aviso';
  texto: string;
  /** Con la mesa así, lo dicho sobra: ya no está lo que se quiso atender o revisar (T-4.142). */
  sobra?: (mesa: MesaOp, comandas: readonly ComandaOp[]) => boolean;
}

/** ¿La mesa ya enseña que lo dicho sobra? */
export const yaSobra = (dicho: Dicho, mesas: readonly MesaOp[], comandas: readonly ComandaOp[] = []): boolean =>
  dicho.tipo !== 'pago' && mesas.some((m) => m.id === dicho.mesaId && dicho.sobra?.(m, comandas));

/**
 * Lo que se dice de una mesa que ya no se ve (T-4.71). Vive por encima de las rutas y sólo en memoria: se olvida al abrir su
 * mesa, que lo dice como suyo, al tocar «Entendido» o al volver al PIN; un pago, además, en cuanto la lista lo enseña. De
 * cada mesa, el último de cada tipo, como en su propio detalle.
 */
export interface DeOtrasMesas {
  lista: readonly Dicho[];
  decir(dicho: Dicho): void;
  quitar(cumple: (dicho: Dicho) => boolean): void;
}

export function useDeOtrasMesas(): DeOtrasMesas {
  const [lista, setLista] = useState<readonly Dicho[]>([]);
  const decir = useCallback((d: Dicho) => setLista((l) => [d, ...l.filter((x) => x.mesaId !== d.mesaId || x.tipo !== d.tipo)]), []);
  const quitar = useCallback((cumple: (d: Dicho) => boolean) => setLista((l) => (l.some(cumple) ? l.filter((d) => !cumple(d)) : l)), []);
  return useMemo(() => ({ lista, decir, quitar }), [lista, decir, quitar]);
}
