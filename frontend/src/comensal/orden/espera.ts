import { useEffect, useState } from 'react';

/** AC-12.3: los mismos 3 minutos que cuenta el servidor (`llamadas.ENFRIAMIENTO`), atados por prueba al contrato. */
export const ESPERA_LLAMADA_MS = 180_000;
/** Lo que una cuenta puede pasarse de la espera (un reloj que se ajusta) antes de tenerla por imposible [supuesto]. */
const MARGEN_DE_RELOJ_MS = 5_000;

/** La `Idempotency-Key` de una llamada y cuándo nació. */
export interface ClaveDeLlamada {
  clave: string;
  desde: number;
}

/**
 * La clave de este toque. Vale los 3 minutos de la espera: dentro de ellos es un reintento del mismo intento (misma clave,
 * 02 §11). Pasados, o si el reloj del teléfono se atrasó, es otra llamada: reusarla haría que el servidor repitiera la vieja.
 */
export function claveDeLlamada(anterior: ClaveDeLlamada | null, nueva: () => string): ClaveDeLlamada {
  const ahora = Date.now();
  if (anterior && ahora >= anterior.desde && ahora - anterior.desde < ESPERA_LLAMADA_MS) return anterior;
  return { clave: nueva(), desde: ahora };
}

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
 * `pageshow`) sale la cifra que toca sin esperar al siguiente tic. Una cuenta que no puede ser (el reloj se atrasó, un valor
 * guardado roto: no finita o más larga que la espera) es 0: no deja el botón bloqueado.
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
  if (hasta === null) return 0;
  const falta = hasta - Date.now();
  if (!Number.isFinite(falta) || falta > ESPERA_LLAMADA_MS + MARGEN_DE_RELOJ_MS) return 0;
  return Math.max(0, Math.ceil(falta / 1000));
}
