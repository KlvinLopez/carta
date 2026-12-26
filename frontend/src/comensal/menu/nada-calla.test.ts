// T-4.91: un error nuestro al leer la carta sólo deja de ser peligroso si no queda un camino que calle. En los 406 textos
// de `textos-de-carta.txt` y con cada alérgeno de la lista: si el texto trae una palabra suya, a quien lo filtra se le
// enseña algo, o el caso está abajo con la excepción que lo explica.
//
// **La palabra se busca aquí, sin el lector de Carta** (`texto.ts`, `palabras.ts`, `negacion.ts`): con él, los dos se
// equivocarían a la vez. De Carta sólo se usa la lista de palabras del anexo.
import { renderHook } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

import { EXCEPCIONES, NO_VALEN_EN_UN_TEXTO, PALABRAS } from '../../compartido/alergenos/lista';
import { alergenosDelTexto } from '../../compartido/alergenos/texto';
import { palabrasPorPreguntar } from './filtros';
import { usePorPreguntar } from './usePorPreguntar';

const TEXTOS = readFileSync(resolve(process.cwd(), 'src/compartido/alergenos/textos-de-carta.txt'), 'utf8')
  .split(/\r?\n/)
  .filter((l) => l && !l.startsWith('#'))
  .map((l) => l.split('|').slice(0, 2) as [string, string]);

// ── El buscador de esta prueba: la palabra completa, sin acentos, en singular o plural ────────────────

const llano = (texto: string) => texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const enPlural = (palabra: string) => (palabra.endsWith('z') ? `${palabra.slice(0, -1)}(?:z|ces)` : `${palabra}(?:e?s)?`);
const buscador = (frase: string) => new RegExp(`(?<![a-z])${llano(frase).split(' ').map(enPlural).join('[\\s_-]+')}(?![a-z])`, 'g');
const BUSCADORES = Object.entries(PALABRAS).map(([alergeno, lista]) => ({ alergeno, palabras: lista.split(', ').map(buscador) }));

const enseña = ([nombre, descripcion]: [string, string], alergeno: string) => palabrasPorPreguntar(alergenosDelTexto([nombre, descripcion]), [], [alergeno]);

/** Cada texto con una palabra de un alérgeno y sin nada que enseñar. */
const callados = TEXTOS.flatMap((texto) =>
  BUSCADORES.filter(({ alergeno, palabras }) => {
    const escrito = llano(texto.join('\n'));
    return palabras.some((p) => escrito.search(p) >= 0) && enseña(texto, alergeno).length === 0;
  }).map(({ alergeno }) => ({ texto, alergeno })),
);

/** Lo que calla a propósito: el texto, el alérgeno y la excepción del anexo que lo explica. */
const A_PROPOSITO: [string, string, string][] = [
  ['Torta de queso de puerco | Aguacate, jitomate, mayonesa', 'lacteos', 'queso de puerco'],
  ['Risotto de hongos | Vino blanco, parmesano, mantequilla', 'sulfitos', 'vino'],
  ['Té helado | Limón o durazno', 'lacteos', 'té helado'],
  ['Limonada mineral | Suero de limón y sal', 'lacteos', 'suero'],
  ['Michelada | Cerveza clara u oscura, limón, sal', 'huevo', 'cerveza clara'],
  ['Piña colada | Ron, crema de coco, piña', 'lacteos', 'crema de coco'],
  ['Vino tinto de la casa | Copa $95 · Botella $420', 'sulfitos', 'vino'],
  ['Sangría | Vino, fruta, sin azúcar', 'sulfitos', 'vino'],
  ['Almejas gratinadas | Queso, vino blanco', 'sulfitos', 'vino'],
  ['Mejillones al vino | Mantequilla, ajo, pan', 'sulfitos', 'vino'],
  ['Bolitas de energía | Avena, crema de cacahuate, coco', 'lacteos', 'crema de cacahuate'],
];

it('son 406, y el buscador de esta prueba encuentra lo que tiene que encontrar', () => {
  expect(TEXTOS).toHaveLength(406);
  const halla = (texto: string, alergeno: string) => BUSCADORES.find((b) => b.alergeno === alergeno)!.palabras.some((p) => llano(texto).search(p) >= 0);
  expect(halla('Sin QUESOS', 'lacteos')).toBe(true);
  expect(halla('Nueces de castilla', 'frutos_secos')).toBe(true);
  expect(halla('Camarón', 'mariscos')).toBe(true);
  expect(halla('Panes', 'gluten')).toBe(true);
  expect(halla('Frutos secos', 'frutos_secos')).toBe(true);
  expect(halla('Empanada', 'gluten')).toBe(false);
  expect(halla('Cocoa', 'coco')).toBe(false);
});

// @ac AC-47.3
it('ningún texto calla sin una excepción del anexo que lo explique', () => {
  expect(callados.map(({ texto, alergeno }) => `${texto.join(' | ')} → ${alergeno}`)).toEqual(A_PROPOSITO.map(([texto, alergeno]) => `${texto} → ${alergeno}`));
});

// @ac AC-47.3
it('y cada una explica todo lo que calla: sin ella, en ese texto no queda ninguna palabra de ese alérgeno', () => {
  for (const [texto, alergeno, porque] of A_PROPOSITO) {
    const delAnexo = (EXCEPCIONES[alergeno] ?? '').split(', ').filter((f) => !/^(?:leche|harina) /.test(f));
    expect([...delAnexo, ...NO_VALEN_EN_UN_TEXTO], texto).toContain(porque);
    const resto = llano(texto).replace(buscador(porque), '·');
    expect(resto, texto).not.toBe(llano(texto));
    expect(BUSCADORES.find((b) => b.alergeno === alergeno)!.palabras.filter((p) => resto.search(p) >= 0), texto).toEqual([]);
  }
});

// T-4.81 midió 86 antes de construirlo: contó también «queso de puerco», «té helado», «crema de coco» y «crema de
// cacahuate», que siguen callados a propósito (arriba). En la semilla, ninguno (`lo-escrito.test.tsx`).
// Quedaron 82, y los tres textos de T-4.82.
// @ac AC-47.3
it('de los 406, cuántos platillos ganan un aviso con la regla 10', () => {
  const ganan = TEXTOS.filter((texto) => {
    const nombrados = alergenosDelTexto(texto).nombra.map((a) => a.alergeno);
    return Object.keys(PALABRAS).some((alergeno) => !nombrados.includes(alergeno) && enseña(texto, alergeno).length > 0);
  });
  expect(ganan).toHaveLength(85);
});

// T-4.82: la tarjeta y el detalle preguntan con `usePorPreguntar`. Un sitio que no lea «¿Qué lleva?» calla lo que sólo dice ahí.
// @ac AC-47.3
it('lo mismo escrito en «¿Qué lleva?» y no en la descripción avisa igual, en los 406 y con cada alérgeno', () => {
  const cuenta = { avisan: 0 };
  for (const alergeno of Object.keys(PALABRAS)) {
    const filtros = { alergenos: [alergeno], etiquetas: [] };
    const { porPreguntar } = renderHook(() => usePorPreguntar(null, filtros)).result.current;
    for (const [nombre, escrito] of TEXTOS) {
      const enElRenglon = porPreguntar({ nombre, descripcion: null, que_lleva: escrito, alergenos: [] });
      expect(enElRenglon, `${nombre} | ${escrito}`).toEqual(porPreguntar({ nombre, descripcion: escrito, que_lleva: null, alergenos: [] }));
      cuenta.avisan += enElRenglon.length > 0 ? 1 : 0;
    }
  }
  expect(cuenta.avisan).toBeGreaterThan(400);
});

// Cada campo se lee aparte: pegados, «pan» y «sin gluten» serían un pan sin gluten.
// @ac AC-47.3
it.each<[string, string, string, string[]]>([
  ['Con pan', 'sin gluten', 'gluten', ['pan']],
  ['Taco sin', 'queso', 'lacteos', ['queso']],
  ['Con leche', 'de coco', 'lacteos', ['leche']],
])('la descripción «%s» y el renglón «%s», con %s, preguntan por %j', (descripcion, que_lleva, alergeno, esperado) => {
  const { porPreguntar } = renderHook(() => usePorPreguntar(null, { alergenos: [alergeno], etiquetas: [] })).result.current;
  expect(porPreguntar({ nombre: 'Plato', descripcion, que_lleva, alergenos: [] })).toEqual(esperado);
});

// Enseñar «leche» en vez de «leche de coco o entera» sólo escoge con qué palabras se avisa: nunca si se avisa.
// @ac AC-47.3
it.each(['', ' o entera', ' o la de siempre', ', la tradicional', ' +$10', '. Leche de almendra', ', leche de coco o de vaca', ', harina de arroz o la normal', ', sin leche de soya'])(
  'con «…%s», avisa en los mismos textos y alérgenos que nombra, que niega o en que hay otra leche u otra harina',
  (cola) => {
    const DE_OTRA = Object.entries(EXCEPCIONES).map(([alergeno, lista]) => ({ alergeno, frases: lista.split(', ').filter((f) => /^(?:leche|harina) /.test(f)).map(buscador) }));
    const mal = TEXTOS.flatMap(([nombre, descripcion]) => {
      const texto: [string, string] = [nombre, `${descripcion}${cola}`];
      const { nombra, niega, dice } = alergenosDelTexto(texto);
      const escrito = llano(texto.join('\n'));
      const conOtra = DE_OTRA.filter(({ frases }) => frases.some((f) => escrito.search(f) >= 0));
      const debe = [...new Set([...nombra, ...niega, ...conOtra].map((a) => a.alergeno))].sort();
      const avisa = dice.map((d) => d.alergeno).sort();
      return debe.join() === avisa.join() ? [] : [`${texto.join(' | ')}: ${avisa.join()} y no ${debe.join()}`];
    });
    expect(mal).toEqual([]);
  },
);
