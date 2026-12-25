// T-4.81: 403 textos de platillo como los escribe un restaurante mexicano, con lo que se espera que se avise, escrito a
// mano (`textos-de-carta.txt`). Lo que calla de más o avisa de más va aquí con su nombre: si cambia, que sea a propósito.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

import { alergenosDelTexto } from './texto';

const LETRAS: Record<string, string> = {
  L: 'lacteos', H: 'huevo', G: 'gluten', C: 'cacahuate', N: 'frutos_secos', S: 'soya', A: 'ajonjoli', P: 'pescado', M: 'mariscos',
  T: 'mostaza', K: 'coco', I: 'apio', X: 'sulfitos',
};

const textos = readFileSync(resolve(process.cwd(), 'src/compartido/alergenos/textos-de-carta.txt'), 'utf8')
  .split(/\r?\n/)
  .filter((l) => l && !l.startsWith('#'))
  .map((renglon) => {
    const [nombre, descripcion, letras] = renglon.split('|') as [string, string, string];
    const esperados = [...letras].map((l) => LETRAS[l]!);
    const avisados = alergenosDelTexto([nombre, descripcion]).nombra.map((a) => a.alergeno);
    return { texto: `${nombre} | ${descripcion}`, esperados, avisados };
  });

const diferencias = (de: 'esperados' | 'avisados', contra: 'esperados' | 'avisados') =>
  textos.flatMap((t) => {
    const faltan = t[de].filter((a) => !t[contra].includes(a));
    return faltan.length > 0 ? [`${t.texto} → ${faltan.join(', ')}`] : [];
  });

it('son 403, y cada letra es un alérgeno', () => {
  expect(textos).toHaveLength(403);
  expect(textos.flatMap((t) => t.esperados)).not.toContain(undefined);
});

// @ac AC-47.3
it('ninguno calla de más, salvo los conocidos', () => {
  expect(diferencias('esperados', 'avisados')).toEqual([
    // «Masa» no está en la lista: nada dice que la tradicional lleve harina.
    'Pizza margarita | Mozzarella. Masa: tradicional, delgada, sin gluten → gluten',
  ]);
});

// @ac AC-47.3
it('las falsas alarmas, contadas', () => {
  expect(diferencias('avisados', 'esperados')).toEqual([
    // «Sin capear» se lee como «sin olvidar»: un verbo no niega lo que sigue.
    'Chile relleno | Sin capear ni queso → lacteos',
  ]);
});
