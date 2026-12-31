import { useEffect, useState } from 'react';

/** AC-12.3: los mismos 3 minutos que cuenta el servidor (`llamadas.ENFRIAMIENTO`), atados por prueba al contrato. */
export const ESPERA_LLAMADA_MS = 180_000;
/** Lo que una cuenta puede pasarse de la espera (un reloj que se ajusta) antes de tenerla por imposible [supuesto]. */
const MARGEN_DE_RELOJ_MS = 5_000;

/** Lo que le queda por lo menos a «no sabemos si le llegó» cuando sale (T-4.142) [supuesto]. **Dato por conseguir:** el piloto (T-4.7). */
const PARA_LEERLO_MS = 10_000;

/** La `Idempotency-Key` de una llamada y cuándo nació. */
export interface ClaveDeLlamada {
  clave: string;
  desde: number;
}

/**
 * La clave de este toque: dentro de la espera es un reintento del mismo intento (misma clave, 02 §11). Pasada, o si el reloj del
 * teléfono se atrasó, es otra llamada: reusarla haría que el servidor repitiera la vieja. En los últimos segundos ya es otra,
 * para que su «no sabemos» se alcance a leer; al mesero no le llega dos veces, porque el servidor cuenta la espera completa.
 */
export function claveDeLlamada(anterior: ClaveDeLlamada | null, nueva: () => string): ClaveDeLlamada {
  const ahora = Date.now();
  if (anterior && ahora >= anterior.desde && ahora - anterior.desde <= ESPERA_LLAMADA_MS - PARA_LEERLO_MS) return anterior;
  return { clave: nueva(), desde: ahora };
}

/**
 * Lo que le queda, en milisegundos, a la espera de una llamada de la mesa (`llamada_en`, AC-50.15). Sale de la hora del
 * servidor (`desfaseMs`: su reloj menos el del teléfono), nunca de la del teléfono, y nunca pasa de la espera. 0 si ya pasó
 * o no se sabe qué hora es allá.
 */
export function faltaDeLaLlamada(llamadaEn: string | null | undefined, desfaseMs: number | null | undefined): number {
  if (!llamadaEn || desfaseMs == null) return 0;
  const falta = Date.parse(llamadaEn) + ESPERA_LLAMADA_MS - (Date.now() + desfaseMs);
  return Number.isFinite(falta) ? Math.min(Math.max(falta, 0), ESPERA_LLAMADA_MS) : 0;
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
