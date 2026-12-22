import { useEffect, useState } from 'react';

/** «2:35»: minutos y segundos, lo que se ve en la cuenta atrás. */
export function formatoEspera(segundos: number): string {
  return `${Math.floor(segundos / 60)}:${String(segundos % 60).padStart(2, '0')}`;
}

/** Lo que oye un lector de pantalla: por minutos (hacia arriba), para que no cambie cada segundo. */
export function enMinutos(segundos: number): string {
  const minutos = Math.ceil(segundos / 60);
  return minutos === 1 ? '1 minuto' : `${minutos} minutos`;
}

/**
 * Segundos que faltan para `hasta` (milisegundos de `Date.now()`; `null`: no hay cuenta). Se calculan contra esa hora y no
 * restando de uno en uno: con la pestaña oculta los temporizadores se frenan o se suspenden, y al volver (`visibilitychange`,
 * `pageshow`) sale la cifra que toca sin esperar al siguiente tic.
 */
export function useCuentaAtras(hasta: number | null): number {
  const [, setTic] = useState(0);
  useEffect(() => {
    if (hasta === null) return;
    const pintar = () => setTic((n) => n + 1);
    const t = setInterval(pintar, 1000);
    document.addEventListener('visibilitychange', pintar);
    window.addEventListener('pageshow', pintar);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', pintar);
      window.removeEventListener('pageshow', pintar);
    };
  }, [hasta]);
  return hasta === null ? 0 : Math.max(0, Math.ceil((hasta - Date.now()) / 1000));
}
