// T-4.82: quitar cosas de «¿Qué lleva?» sin dejar restos (Spec 009, regla 7). Qué cosas se quitan lo prueba `loEscrito.test.ts`.
import { describe, expect, it } from 'vitest';

import { alergenosDelTexto } from '../../compartido/alergenos/texto';
import { cosasDe, sinLasCosas } from './renglon';

/** Quita las cosas que se llaman así. */
const sin = (renglon: string, ...seVan: string[]) => sinLasCosas(renglon, (cosa) => seVan.includes(cosa.texto));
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
    ['pan (2), sal', ['pan', '2', 'sal']],
    ['salsa 2. Nuez', ['salsa 2', 'Nuez']],
  ])('«%s»: %j', (renglon, esperadas) => expect(cosas(renglon)).toEqual(esperadas));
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
    // Sin su cosa se va también lo de dentro, salvo lo que nombra un alérgeno
    ['pan (trigo y huevo), sal', ['pan'], 'trigo y huevo, sal'],
    ['pan (trigo y huevo); sal', ['pan'], 'trigo y huevo; sal'],
    ['arroz, pan (trigo y huevo)', ['pan', 'trigo'], 'arroz, huevo'],
    ['mole (almendra (tostada), soya)', ['mole'], 'almendra (tostada), soya'],
    ['queso (opcional), chile', ['queso'], 'chile'],
    ['chile, queso (Oaxaca)', ['queso'], 'chile'],
    ['queso (Oaxaca, con nuez, tostado), sal', ['queso'], 'nuez, sal'],
    ['queso (relleno (chile, nuez)), sal', ['queso'], 'nuez, sal'],
    ['mole [almendra, cacahuate], ajo', ['cacahuate'], 'mole [almendra], ajo'],
    ['queso [Oaxaca], ajo', ['queso'], 'ajo'],
    ['kiwi • nuez • fresa', ['nuez'], 'kiwi • fresa'],
    ['1) queso, 2) nuez', ['queso'], '2) nuez'],
    ['1) queso, 2) nuez', ['nuez'], '1) queso'],
    ['1. sal\n2. queso\n3. nuez', ['queso'], '1. sal\n3. nuez'],
    ['1) pan (huevo), 2) sal', ['pan'], 'huevo, 2) sal'],
    ['a) queso b) nuez, sal', ['sal'], 'a) queso, b) nuez'],
    ['1) con queso, 2) con nuez, sal', ['sal'], '1) con queso, 2) con nuez'],
    ['1) con queso, 2) con nuez, sal', ['queso'], '2) con nuez, sal'],
    // Dentro de un paréntesis, «2)» y «b)» lo cierran
    ['salsa (chile 2) nuez, sal', ['nuez'], 'salsa (chile 2) sal'],
    ['salsa (tipo b) nuez, sal', ['nuez'], 'salsa (tipo b) sal'],
    ['salsa (chile 2) nuez, sal', ['salsa'], 'nuez, sal'],
    // Lo que no tenía nada en medio no se junta: «leche de coco» diría otra cosa
    ['leche (soya) de coco', ['soya'], 'leche, de coco'],
    // Uno que no se cerró
    ['salsa (almendra, soya', ['soya'], 'salsa (almendra'],
    ['salsa (soya', ['soya'], 'salsa'],
    ['almendra), soya', ['soya'], 'almendra'],
    ['chocolate,3 leches', ['3 leches'], 'chocolate'],
    ['almendra; soya; sal', ['soya'], 'almendra; sal'],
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

  // Con cada forma de separar y cada grupo de cosas que se pueda quitar: quedan las demás, en su orden, y ningún resto. Lo que va
  // entre paréntesis se va con su cosa, salvo si nombra un alérgeno. De cada cuatro tríos se prueba uno, y salen todas las parejas:
  // con todos, en una máquina ocupada pasaba de los 5 s de una prueba.
  // @ac AC-47.6
  it.each([
    ['nombran alérgenos', ['leche', 'nuez', 'soya', 'huevo'], true],
    ['no nombran nada', ['a1', 'b2', 'c3', 'd4'], false],
  ])('quite lo que quite, queda lo demás y nada colgando: cosas que %s', (_, NOMBRES, nombran) => {
    expect(NOMBRES.map((x) => alergenosDelTexto([x]).nombra.length > 0)).toEqual(NOMBRES.map(() => nombran));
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
          return [c, [...abiertos]];
        }),
      );
      for (let cuales = 1; cuales < 16; cuales += 1) {
        const seVan = NOMBRES.filter((_, i) => cuales & (1 << i));
        const queda = sin(renglon, ...seVan);
        const bien =
          cosas(queda).join() === NOMBRES.filter((c) => !seVan.includes(c) && (nombran || !dentroDe.get(c)!.some((d) => d && seVan.includes(d)))).join() &&
          !/^[\s,;/.•)\]]|[\s,;/•([]$|[([]\s*[)\]]|[([]\s*[,;/.•]|[,;/•]\s*[,;/•)\]]|\s(?:y|con)$/.test(queda);
        if (!bien) mal.push(`${JSON.stringify(renglon)} sin ${seVan.join()} → ${JSON.stringify(queda)}`);
      }
    }
    expect(mal.slice(0, 20)).toEqual([]);
  });
});
