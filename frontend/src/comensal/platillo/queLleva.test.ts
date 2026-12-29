// T-4.82: sumar lo que lleva un platillo según dos versiones suyas (Spec 009, AC-47.12). Cómo se ve lo prueba `que-lleva.test.tsx`.
import { describe, expect, it } from 'vitest';

import { separar } from '../../compartido/alergenos/palabras';
import { normalizar } from '../menu/busqueda';
import { enUnaFrase, sumarLoQueLleva } from './queLleva';

/** Un generador con semilla: el mismo fallo sale siempre. */
function azar(semilla: number) {
  let s = semilla;
  return (n: number) => {
    s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
    return Math.floor((s / 0x7fffffff) * n) % n;
  };
}

const COSAS = ['almendra', 'Almendra', 'chile', 'chile (varios)', 'chocolate', 'sal', '2,5 g de ajo', 'pan (trigo, huevo)', 'nuez', 'sin queso', '¿crema?', '7', ''];
const CUELGA = ['', '', '', '…', '...', ';', ':', '·', '•', ' …', '.;', '…:', ' ('];
const ENTRE = [', ', ',', '. ', ' · ', ' • ', '; ', ': ', '\n', '\r\n\r\n', ' y '];

describe('sumarLoQueLleva', () => {
  // @ac AC-47.12
  it.each([
    ['almendra, chocolate', 'chiles secos…, chocolate', 'almendra, chocolate, chiles secos'],
    ['almendra', 'especias de la casa…, chile', 'almendra, especias de la casa, chile'],
    ['almendra', 'chile (varios):, sal', 'almendra, chile (varios), sal'],
    ['almendra', 'chile;, sal', 'almendra, chile, sal'],
    ['almendra', 'chiles secos..., sal', 'almendra, chiles secos, sal'],
    ['chile…, almendra', 'chile, sal', 'chile…, almendra, sal'],
    ['almendra', '…', 'almendra'],
  ])('«%s» y «%s»: «%s»', (antes, ahora, suma) => {
    expect(sumarLoQueLleva(antes, ahora)).toBe(suma);
    expect(sumarLoQueLleva(suma, ahora)).toBe(suma);
  });

  // La pantalla suma en cada pintado: si sumar otra vez lo mismo cambiara algo, no acabaría nunca.
  // @ac AC-47.12
  it('sumar dos veces lo mismo es sumarlo una, y no se pierde ninguna cosa', () => {
    const n = azar(482);
    const de = <T,>(lista: T[]) => lista[n(lista.length)]!;
    const texto = () => Array.from({ length: 1 + n(5) }, () => de(CUELGA).trim() + de(COSAS) + de(CUELGA) + de(ENTRE)).join('') + de(CUELGA);
    const cosas = (t: string | null) => separar(enUnaFrase(t)).trozos.map((x) => normalizar(x).replace(/^[\s;:•…]+|[\s;:•…]+$/gu, '')).filter(Boolean);
    const mal: string[] = [];
    for (let i = 0; i < 20_000; i += 1) {
      const [a, b] = [texto(), texto()];
      const suma = sumarLoQueLleva(a, b);
      const faltan = [...cosas(a), ...cosas(b)].filter((x) => !cosas(suma).includes(x));
      if (sumarLoQueLleva(suma, b) !== suma || faltan.length > 0) mal.push(JSON.stringify([a, b, suma, sumarLoQueLleva(suma, b), faltan]));
    }
    expect([mal.length, mal.slice(0, 5)]).toEqual([0, []]);
    // Su propio plazo: tarda de 2 a 3 s, y en una máquina cargada de la CI pasó de los 5 de siempre.
  }, 20_000);
});
