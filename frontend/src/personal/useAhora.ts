import { useEffect, useState } from 'react';

/** La hora del teléfono, refrescada cada 30 s sólo con la página a la vista (los minutos se calculan aquí). */
export function useAhora(cadaMs = 30_000): number {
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
  return ahora;
}
