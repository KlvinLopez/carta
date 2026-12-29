// T-4.82: quitar cosas de «¿Qué lleva?» sin dejar restos (Spec 009, regla 7). Qué cosas se quitan lo prueba `loEscrito.test.ts`.
import { describe, expect, it } from 'vitest';

import { cosasDe, sinLasCosas } from './renglon';

/** Quita las cosas que se llaman así. */
const quitadas = (renglon: string, seVan: string[]) => sinLasCosas(renglon, (cosa) => seVan.includes(cosa.texto));
const sin = (renglon: string, ...seVan: string[]) => quitadas(renglon, seVan).queda;
const cosas = (renglon: string) => cosasDe(renglon).map((x) => x.texto);

describe('qué separa dos cosas', () => {
  // @ac AC-47.6
  it.each<[string, string[]]>([
    ['almendra; soya;chocolate', ['almendra', 'soya', 'chocolate']],
    ['almendra/soya / chocolate', ['almendra', 'soya', 'chocolate']],
    ['almendra · soya\nchocolate', ['almendra', 'soya', 'chocolate']],
    ['cacahuate y/o nuez', ['cacahuate', 'nuez']],
    ['kiwi e higo, chía u hoja santa', ['kiwi', 'higo', 'chía', 'hoja santa']],
    ['pan (trigo y huevo), sal', ['pan', 'trigo', 'huevo', 'sal']],
    ['chocolate,3 leches', ['chocolate', '3 leches']],
    ['con soya', ['soya']],
    // Una cifra no se parte, y una letra dentro de una palabra no separa nada
    ['2,5 g de sal', ['2,5 g de sal']],
    ['1.5 kg de papa', ['1.5 kg de papa']],
    ['1/2 taza de crema', ['1/2 taza de crema']],
    ['yogur, ejote, huevo', ['yogur', 'ejote', 'huevo']],
    ['chile habanero', ['chile habanero']],
    ['kiwi • nuez •fresa', ['kiwi', 'nuez', 'fresa']],
    ['mole [almendra, cacahuate], ajo', ['mole', 'almendra', 'cacahuate', 'ajo']],
    // El número de una lista es de su cosa, no otra; uno entre paréntesis sí es una cosa
    ['1) queso, 2) nuez', ['queso', 'nuez']],
    ['1. queso\n2. nuez\n10.- sal', ['queso', 'nuez', 'sal']],
    ['a) queso b) nuez', ['queso', 'nuez']],
    ['1) «queso», 2) "nuez" 3) “sal”', ['«queso»', '"nuez"', '“sal”']],
    ["1. 'queso'\n2.- ¿nuez?\n3. 🥜", ["'queso'", '¿nuez?', '🥜']],
    ['pan (2), sal', ['pan', '2', 'sal']],
    ['salsa 2. Nuez', ['salsa 2', 'Nuez']],
  ])('«%s»: %j', (renglon, esperadas) => expect(cosas(renglon)).toEqual(esperadas));
});

// La regla es del lector: lo que encontró cubre la cosa entera (regla 7; Calvin, 26 de diciembre de 2026, B43).
describe('cuándo una cosa es exactamente la palabra', () => {
  const exactas = (renglon: string) => cosasDe(renglon).filter((x) => x.esLaPalabra).map((x) => x.texto);

  // @ac AC-47.6
  it.each(['crema', 'CREMAS', 'quesito', 'camarón', 'camaron', 'queso panela', 'que\u00adso', '«queso»', 'queso*', 'frutos del mar', 'mahi-mahi', 'mazapán'])(
    '«%s», sí',
    (renglon) => expect(exactas(renglon)).toEqual([renglon]),
  );

  // @ac AC-47.6
  it.each([
    'crema de kiwi', 'queso vegano', 'nuez de la India', 'salsa de soya', 'pan de la casa', '2 quesos', '200 g de queso', 'queso $45', 'queso 🥜',
    'kiwi & soya', 'queso + kiwi', 'el queso', 'queso kiwi', 'kiwi queso', 'leche de coco', 'sin queso', 'chocolate', '3',
  ])('«%s», no', (renglon) => expect(exactas(renglon)).toEqual([]));
});

describe('quitar una no deja restos', () => {
  // @ac AC-47.6
  it.each<[renglon: string, seVan: string[], queda: string]>([
    ['cacahuate y/o nuez', ['nuez'], 'cacahuate'],
    ['cacahuate y/o nuez', ['cacahuate'], 'nuez'],
    ['mole (kiwi y nuez)', ['nuez'], 'mole (kiwi)'],
    ['mole (kiwi y nuez)', ['kiwi'], 'mole (nuez)'],
    ['mole (kiwi y nuez)', ['kiwi', 'nuez'], 'mole'],
    ['pan (trigo y huevo), sal', ['huevo'], 'pan (trigo), sal'],
    ['pan (trigo y huevo), sal', ['trigo'], 'pan (huevo), sal'],
    ['pan (trigo y huevo), sal', ['trigo', 'huevo'], 'pan, sal'],
    ['pan (trigo y huevo), leche, sal', ['huevo', 'leche'], 'pan (trigo), sal'],
    ['salsa (almendra, soya)', ['soya'], 'salsa (almendra)'],
    ['salsa (almendra, soya).', ['soya'], 'salsa (almendra).'],
    ['salsa (almendra, soya) y pan (trigo, huevo)', ['soya', 'trigo'], 'salsa (almendra) y pan (huevo)'],
    ['mole (almendra (tostada), soya)', ['soya'], 'mole (almendra (tostada))'],
    // Una cosa que trae algo dentro se queda; lo de dentro se mira por su cuenta, y si se va entero se va también ella
    ['pan (trigo y huevo), sal', ['pan'], 'pan (trigo y huevo), sal'],
    ['pan (trigo y huevo), sal', ['pan', 'trigo'], 'pan (huevo), sal'],
    ['pan (trigo y huevo), sal', ['pan', 'trigo', 'huevo'], 'sal'],
    ['arroz, pan (trigo)', ['pan', 'trigo'], 'arroz'],
    ['queso (opcional), chile', ['queso'], 'queso (opcional), chile'],
    ['queso (relleno (chile, nuez)), sal', ['queso', 'relleno', 'nuez'], 'queso (relleno (chile)), sal'],
    ['queso (relleno (chile, nuez)), sal', ['queso', 'relleno', 'nuez', 'chile'], 'sal'],
    ['mole [almendra, cacahuate], ajo', ['cacahuate'], 'mole [almendra], ajo'],
    ['queso [Oaxaca], ajo', ['queso', 'ajo'], 'queso [Oaxaca]'],
    ['kiwi • nuez • fresa', ['nuez'], 'kiwi • fresa'],
    ['1) queso, 2) nuez', ['queso'], '2) nuez'],
    ['1) queso, 2) nuez', ['nuez'], '1) queso'],
    ['1. sal\n2. queso\n3. nuez', ['queso'], '1. sal\n3. nuez'],
    ['1) «queso», 2) crema de kiwi', ['«queso»'], '2) crema de kiwi'],
    ['1. sal\n2. "queso"\n3. nuez', ['"queso"'], '1. sal\n3. nuez'],
    ['1) pan (huevo), 2) sal', ['pan', 'huevo'], '2) sal'],
    ['a) queso b) nuez, sal', ['sal'], 'a) queso, b) nuez'],
    ['1) con queso, 2) con nuez, sal', ['sal'], '1) con queso, 2) con nuez'],
    ['1) con queso, 2) con nuez, sal', ['queso'], '2) con nuez, sal'],
    // Dentro de un paréntesis, «2)» y «b)» lo cierran
    ['salsa (chile 2) nuez, sal', ['nuez'], 'salsa (chile 2), sal'],
    ['salsa (tipo b) nuez, sal', ['nuez'], 'salsa (tipo b), sal'],
    // Un paréntesis que nadie abrió, sin nada que numerar
    ['salsa tipo b), nuez', ['nuez'], 'salsa tipo b'],
    ['nuez, vitamina b)', ['nuez'], 'vitamina b'],
    // Lo que no tenía nada en medio no se junta: «leche de coco» diría otra cosa
    ['leche (soya) de coco', ['soya'], 'leche, de coco'],
    // Uno que no se cerró
    ['salsa (almendra, soya', ['soya'], 'salsa (almendra'],
    ['salsa (soya', ['soya'], 'salsa'],
    ['almendra), soya', ['soya'], 'almendra'],
    ['chocolate,3 leches', ['3 leches'], 'chocolate'],
    ['almendra; soya; sal', ['soya'], 'almendra; sal'],
    // Entre la coma y el «con» o el «y» se queda la coma: «con sin grasa» no dice nada
    ['crema de kiwi con queso, sin grasa', ['queso'], 'crema de kiwi, sin grasa'],
    ['almendra y soya\nsal', ['soya'], 'almendra\nsal'],
    ['almendra y soya, cacahuate y sal', ['soya', 'cacahuate'], 'almendra, sal'],
    ['almendra, soya y sal', ['soya'], 'almendra, sal'],
    ['almendra y soya.', ['soya'], 'almendra.'],
    ['almendra/soya/sal', ['almendra'], 'soya/sal'],
    ['con soya, almendra', ['soya'], 'almendra'],
    ['con almendra y soya,', ['soya'], 'con almendra'],
    ['2,5 g de sal, soya', ['soya'], '2,5 g de sal'],
    ['Almendra. Soya.', ['Soya'], 'Almendra.'],
    ['soya.', ['soya'], ''],
  ])('«%s» sin %j: «%s»', (renglon, seVan, queda) => expect(sin(renglon, ...seVan)).toBe(queda));

  // @ac AC-47.6
  it.each(['almendra, soya, ', ' almendra ,soya y', 'mole (almendra', '', ' ', '(', 'almendra..  soya;;'])(
    'si no se quita nada, «%s» queda como se escribió, con lo que le cuelgue',
    (renglon) => expect(sin(renglon, 'nuez')).toBe(renglon),
  );

  // Con cada forma de separar y cada grupo de cosas que se pueda quitar: quedan las demás, letra por letra y en su orden, y ningún
  // resto. Una que trae algo entre paréntesis se queda mientras quede algo dentro. De cada cuatro tríos se prueba uno, y salen
  // todas las parejas: con todos, en una máquina ocupada pasaba de los 5 s de una prueba.
  // @ac AC-47.6
  it('quite lo que quite, queda lo demás y nada colgando', () => {
    const NOMBRES = ['Leche de cabra', 'nuéz', 'a1', 'SOYA'];
    const ENTRE = [', ', ' y ', '; ', '/', ' (', '), ', ') y ', '\n', '. ', ' y/o ', ', con ', ') (', ' • ', ' [', '], '];
    const mal: string[] = [];
    for (let n = 0; n < ENTRE.length ** 3; n += 4) {
      const [x, y, z] = [n, Math.floor(n / ENTRE.length), Math.floor(n / ENTRE.length ** 2)].map((k) => ENTRE[k % ENTRE.length]!);
      const renglon = [NOMBRES[0], x, NOMBRES[1], y, NOMBRES[2], z, NOMBRES[3], n % 3 === 0 ? ')' : ''].join('');
      // De quién es el paréntesis en que está cada una.
      const abiertos: (string | null)[] = [];
      const dentroDe = new Map(
        NOMBRES.map((c, i) => {
          const antes = [x, y, z][i - 1] ?? '';
          if (/^[)\]]/.test(antes)) abiertos.pop();
          if (/[([]$/.test(antes)) abiertos.push(/^\s/.test(antes) ? NOMBRES[i - 1]! : null);
          return [c, abiertos.filter((d) => d !== null)];
        }),
      );
      for (let cuales = 1; cuales < 16; cuales += 1) {
        const seVan = NOMBRES.filter((_, i) => cuales & (1 << i));
        const { queda, seFueron, quedan } = quitadas(renglon, seVan);
        // De derecha a izquierda: lo de dentro va siempre después de su cosa.
        const esperadas = NOMBRES.reduceRight<string[]>(
          (ya, c) => (seVan.includes(c) && !ya.some((d) => dentroDe.get(d)!.includes(c)) ? ya : [c, ...ya]),
          [],
        );
        const bien =
          cosas(queda).join() === esperadas.join() &&
          quedan.map((x) => x.texto).join() === esperadas.join() &&
          [...quedan, ...seFueron].length === NOMBRES.length &&
          !/^[\s,;/.•)\]]|[\s,;/•([]$|[([]\s*[)\]]|[([]\s*[,;/.•]|[,;/•]\s*[,;/•)\]]|\s(?:y|con)$/.test(queda);
        if (!bien) mal.push(`${JSON.stringify(renglon)} sin ${seVan.join()} → ${JSON.stringify(queda)}`);
      }
    }
    expect(mal.slice(0, 20)).toEqual([]);
  });
});
