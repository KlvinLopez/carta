import { useEffect, useState } from 'react';

/**
 * La hora del servidor según el teléfono: su reloj más el desfase que midió `usePiso` con la cabecera `Date` (0 sin ella),
 * refrescada cada 30 s sólo con la página a la vista. Los minutos se calculan aquí, sin peticiones.
 */
export function useAhora(desfaseMs = 0, cadaMs = 30_000): number {
  const [ahora, setAhora] = useState(() => Date.now());
  useEffect(() => {
    let id: ReturnType<typeof setInterval> | null = null;
    const parar = () => {
      if (id !== null) clearInterval(id);
      id = null;
    };
    const arrancar = () => {
      parar();
      setAhora(Date.now());
      id = setInterval(() => setAhora(Date.now()), cadaMs);
    };
    const alCambiar = () => (document.hidden ? parar() : arrancar());
    if (!document.hidden) arrancar();
    document.addEventListener('visibilitychange', alCambiar);
    return () => {
      parar();
      document.removeEventListener('visibilitychange', alCambiar);
    };
  }, [cadaMs]);
  return ahora + desfaseMs;
}
