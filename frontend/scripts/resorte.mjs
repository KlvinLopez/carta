// Los resortes de Carta (T-4.11): `--resorte` y `--resorte-suave` de `src/compartido/tokens.css` son una función
// `linear()` calculada de un resorte amortiguado (masa 1, rigidez 300, amortiguación 20), no una curva de Bézier.
// Node puro, sin dependencias y sin azar: la misma entrada da la misma salida, y `resorte.test.ts` exige que los
// puntos escritos en el CSS sean los de este guion. Uso: `node frontend/scripts/resorte.mjs` imprime las líneas del CSS.
import { pathToFileURL } from 'node:url';

export const RESORTE = { masa: 1, rigidez: 300, amortiguacion: 20 };
/** Puntos de la curva (sin contar el 0 inicial). Con 28 la curva se ve lisa a 120 ms y a 320 ms. */
export const PUNTOS = 28;
/** El resorte «se asienta» cuando queda a menos de este margen del reposo. */
const MARGEN = 0.002;

/** Posición normalizada (0 → 1) del resorte subamortiguado soltado desde 0 hacia 1, en el instante t (s). */
export function posicion(t, { masa, rigidez, amortiguacion } = RESORTE) {
  const w0 = Math.sqrt(rigidez / masa);
  const zeta = amortiguacion / (2 * Math.sqrt(rigidez * masa));
  if (zeta >= 1) throw new Error('El resorte de Carta es subamortiguado (rebota un poco): amortiguación < 2·√(rigidez·masa).');
  const wd = w0 * Math.sqrt(1 - zeta * zeta);
  const a = zeta * w0;
  return 1 - Math.exp(-a * t) * (Math.cos(wd * t) + (a / wd) * Math.sin(wd * t));
}

/** Instante (s) a partir del cual la curva ya no se aleja del reposo más que MARGEN. */
export function tiempoDeAsiento(resorte = RESORTE) {
  let ultimo = 0;
  for (let t = 0; t < 5; t += 0.001) if (Math.abs(posicion(t, resorte) - 1) > MARGEN) ultimo = t;
  return ultimo + 0.001;
}

/** El valor CSS `linear(0, …, 1)` del resorte, con `PUNTOS` muestras repartidas hasta el asiento. */
export function funcionLinear(resorte = RESORTE, puntos = PUNTOS) {
  const fin = tiempoDeAsiento(resorte);
  const valores = [0];
  for (let i = 1; i < puntos; i += 1) valores.push(Number(posicion((fin * i) / puntos, resorte).toFixed(3)));
  valores.push(1);
  return `linear(${valores.join(', ')})`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const f = funcionLinear();
  console.log(`/* resorte: masa ${RESORTE.masa}, rigidez ${RESORTE.rigidez}, amortiguación ${RESORTE.amortiguacion}; asienta en ${Math.round(tiempoDeAsiento() * 1000)} ms */`);
  console.log(`--resorte: ${f};`);
  console.log(`--resorte-suave: ${f};`);
}
