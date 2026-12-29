import { useEffect, useRef } from 'react';

/** La franja no ve el detalle por dentro: le pide por aquí que vuelva a leer su mesa (T-4.128). */
const EVENTO = 'carta:releer-mesa';

export const pedirLaMesa = (mesaId: string) => document.dispatchEvent(new CustomEvent(EVENTO, { detail: mesaId }));

export function useAlPedirLaMesa(mesaId: string, releer: () => void): void {
  const ultima = useRef(releer);
  ultima.current = releer;
  useEffect(() => {
    const oir = (e: Event) => {
      if ((e as CustomEvent<string>).detail === mesaId) ultima.current();
    };
    document.addEventListener(EVENTO, oir);
    return () => document.removeEventListener(EVENTO, oir);
  }, [mesaId]);
}
