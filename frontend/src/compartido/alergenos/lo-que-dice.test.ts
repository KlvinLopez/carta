// T-4.91: con qué palabras se lo dice la carta a quien filtra un alérgeno (Spec 009, regla 10). Las respuestas van escritas
// a mano. Que ningún texto calle sin motivo lo prueba `comensal/menu/nada-calla.test.ts`.
import { describe, expect, it } from 'vitest';

import { EXCEPCIONES, NO_VALEN_EN_UN_TEXTO, PALABRAS } from './lista';
import { alergenosDelTexto, lectorDe, sinMarcar } from './texto';

/** Lo que se le enseña a quien filtra ese alérgeno; `null`, nada. */
const dice = (texto: string | string[], alergeno: string, marcados: string[] = []): string | null =>
  sinMarcar(alergenosDelTexto([texto].flat()).dice, marcados).find((a) => a.alergeno === alergeno)?.frase ?? null;

describe('T-4.91 · regla 10: lo que el texto niega sale con su «sin»', () => {
  // @ac AC-47.3
  it.each([
    ['Risotto de hongos, sin mantequilla', 'lacteos', 'sin mantequilla'],
    ['Pastel sin huevo ni queso', 'lacteos', 'sin huevo ni queso'],
    ['Pastel sin huevo ni queso', 'huevo', 'sin huevo'],
    ['Pan sin gluten', 'gluten', 'sin gluten'],
    ['Pan libre de gluten', 'gluten', 'libre de gluten'],
    ['Malteada, libre de lácteos', 'lacteos', 'libre de lácteos'],
    ['PIZZA SIN QUESO', 'lacteos', 'SIN QUESO'],
    ['Mole, sin nada de cacahuate', 'cacahuate', 'sin nada de cacahuate'],
    ['Mole sin trazas de cacahuate', 'cacahuate', 'sin trazas de cacahuate'],
    ['Taco sin ningún queso', 'lacteos', 'sin ningún queso'],
    // Entera, hasta la última palabra de ese alimento
    ['Ensalada sin frutos secos', 'frutos_secos', 'sin frutos secos'],
    ['Coctel sin callo de hacha', 'mariscos', 'sin callo de hacha'],
    // Lo de en medio también: es lo que dice la carta
    ['Avena sin azúcar añadida ni leche', 'lacteos', 'sin azúcar añadida ni leche'],
    ['Taco sin cebolla, cilantro ni queso', 'lacteos', 'sin cebolla, cilantro ni queso'],
    // La primera, si hay varias
    ['Taco sin queso, sin crema', 'lacteos', 'sin queso'],
    ['Taco sin queso ni crema', 'lacteos', 'sin queso'],
    // Y sólo la suya: la cadena de antes habla de otra cosa
    ['Taco sin huevo, sin queso', 'lacteos', 'sin queso'],
    ['Taco sin cebolla. Sin queso', 'lacteos', 'Sin queso'],
    // Un espacio de más no se ve
    ['Taco sin   queso', 'lacteos', 'sin queso'],
  ])('«%s» con %s: «%s»', (texto, alergeno, frase) => expect(dice(texto, alergeno)).toBe(frase));

  // @ac AC-47.3
  it('vale lo que niega el nombre, y un alérgeno que puso el restaurante', () => {
    expect(dice(['Quesadilla sin queso', 'Champiñón y epazote'], 'lacteos')).toBe('sin queso');
    expect(lectorDe(['Kiwi'])(['Churros', 'Con azúcar, sin kiwi']).dice).toEqual([{ alergeno: 'Kiwi', frase: 'sin kiwi' }]);
  });

  // Con cada palabra de la lista: la frase nunca se corta antes de ella.
  // @ac AC-47.3
  it('con cada palabra de la lista, «sin…» y «sin cebolla ni…» la enseñan completa', () => {
    // Una parte no es el alimento («sin yema» lleva claras): el texto lo nombra y sale sola.
    const PARTE = /^(?:yema|claras|(?:ovo)?albúmina|lactosa|lactosuero|caseína|caseinato)$/;
    const mal: string[] = [];
    for (const [alergeno, lista] of Object.entries(PALABRAS)) {
      for (const palabra of lista.split(', ').filter((p) => !NO_VALEN_EN_UN_TEXTO.includes(p))) {
        for (const antes of ['sin', 'sin cebolla ni']) {
          const salio = dice(`Taco ${antes} ${palabra}`, alergeno);
          if (salio !== (PARTE.test(palabra) ? palabra : `${antes} ${palabra}`)) mal.push(`${antes} ${palabra} → ${salio}`);
        }
      }
    }
    expect(mal).toEqual([]);
  });
});

describe('T-4.91 · regla 10: otra leche y otra harina salen enteras', () => {
  // Copia a mano de lo que dice la regla.
  const CON_FRASE = [
    ...['coco', 'almendra', 'soya', 'avena', 'arroz', 'tigre'].map((x) => ['lacteos', `leche de ${x}`] as const),
    ...['arroz', 'maíz', 'almendra', 'coco', 'garbanzo'].map((x) => ['gluten', `harina de ${x}`] as const),
  ];

  // @ac AC-47.3
  it('son las once del anexo que empiezan con «leche» o «harina»', () => {
    const delAnexo = Object.entries(EXCEPCIONES).flatMap(([a, lista]) => lista.split(', ').filter((f) => /^(?:leche|harina) /.test(f)).map((f) => [a, f]));
    expect(delAnexo).toEqual(CON_FRASE);
  });

  // @ac AC-47.3
  it.each(CON_FRASE)('con %s, «%s»: marque o no', (alergeno, frase) => {
    expect(dice(`Con ${frase}`, alergeno)).toBe(frase);
    expect(dice(`Con ${frase}, sal`, alergeno)).toBe(frase);
    expect(dice(`Con ${frase} +$10`, alergeno)).toBe(frase);
    expect(dice(`Disponible con ${frase}`, alergeno)).toBe(frase);
    expect(dice(`Con fruta y ${frase}`, alergeno)).toBe(frase);
  });

  // @ac AC-47.3
  it.each([
    ['Latte. Leche de almendra +$10', 'lacteos', 'Leche de almendra'],
    ['Latte. Leches de almendras', 'lacteos', 'Leches de almendras'],
    ['LECHE DE COCO', 'lacteos', 'LECHE DE COCO'],
    // Negada, también con su «sin»
    ['Latte sin leche de almendra', 'lacteos', 'sin leche de almendra'],
    ['Latte sin leche de almendra', 'frutos_secos', 'sin leche de almendra'],
    // La primera del texto
    ['Leche de coco, sin queso', 'lacteos', 'Leche de coco'],
    ['Sin queso, con leche de coco', 'lacteos', 'Sin queso'],
    ['Harina de almendra, sin gluten', 'gluten', 'Harina de almendra'],
    ['Pan sin gluten: harina de almendra', 'gluten', 'sin gluten'],
  ])('«%s» con %s: «%s»', (texto, alergeno, frase) => expect(dice(texto, alergeno)).toBe(frase));

  // «Dice "leche de coco"» tranquiliza a quien lee: si en esa frase también hay de vaca, avisa menos que «leche».
  // @ac AC-47.3
  it.each([
    ['Leche de coco o entera', 'lacteos', 'Leche'],
    ['Leche de almendra, de coco o de vaca', 'lacteos', 'Leche'],
    ['Con leche de coco (o de vaca si lo prefieres)', 'lacteos', 'leche'],
    ['Leche de avena, regular o deslactosada', 'lacteos', 'Leche'],
    ['Flan. Leche de coco, condensada', 'lacteos', 'Leche'],
    ['Con leche de coco o la de siempre', 'lacteos', 'leche'],
    ['Harina de arroz o la tradicional', 'gluten', 'Harina'],
    ['Leche de almendra +$10 o entera', 'lacteos', 'Leche'],
    // «La de siempre», también al final de una lista en la que nada marca
    ['Leche de coco, de almendra o la de siempre', 'lacteos', 'Leche'],
    ['Leche de coco / la de la casa', 'lacteos', 'Leche'],
    ['Leche de soya u otra', 'lacteos', 'Leche'],
    ['Harina de maíz o la de siempre', 'gluten', 'Harina'],
    ['Harina de coco, integral', 'gluten', 'Harina'],
    // De vaca, esté donde esté
    ['Leche de soya / vaca', 'lacteos', 'Leche'],
    ['Leche de almendra, coco, vaca', 'lacteos', 'Leche'],
    ['Leche de coco, vaca o soya', 'lacteos', 'Leche'],
    ['Leche de coco (vaca +$0)', 'lacteos', 'Leche'],
    ['Leche de almendra, de coco, de vacas de rancho', 'lacteos', 'Leche'],
    // «O» seguido de lo que sea, si no es otra del anexo
    ['Leche de coco o desnatada', 'lacteos', 'Leche'],
    ['Leche de coco o semi', 'lacteos', 'Leche'],
    ['Leche de almendra o fresca', 'lacteos', 'Leche'],
    ['Leche de almendra o Lala', 'lacteos', 'Leche'],
    ['Leche de soya o 2%', 'lacteos', 'Leche'],
    ['Leche de soya/2%', 'lacteos', 'Leche'],
    ['Leche de soya / 2%. Con canela', 'lacteos', 'Leche'],
    ['Leche de coco o 2%, almendra', 'lacteos', 'Leche'],
    ['Leche de coco / 2%, almendra', 'lacteos', 'Leche'],
    ['Leche de coco, de almendra o semi', 'lacteos', 'Leche'],
    ['Leche de coco o de tigre', 'lacteos', 'Leche'],
    ['Leche de tigre o de vaca', 'lacteos', 'Leche'],
    ['Harina de arroz o común', 'gluten', 'Harina'],
    ['Harina de maíz o de flor', 'gluten', 'Harina'],
    ['Harina de arroz/común', 'gluten', 'Harina'],
    ['Harina de arroz o leche de coco', 'gluten', 'Harina'],
    // De más, y se queda así: avisa igual
    ['Café con leche de almendra o té', 'lacteos', 'leche'],
    // El adjetivo pegado es suyo; tras una coma o una «y», de otra
    ['Leche de coco condensada o evaporada', 'lacteos', 'Leche'],
    ['Leche de coco y entera', 'lacteos', 'Leche'],
    ['Leche de coco entera deslactosada light', 'lacteos', 'Leche'],
    ['Harina de arroz (integral)', 'gluten', 'Harina'],
    // La primera palabra que avisa, si hay varias
    ['Crema, leche de coco o entera', 'lacteos', 'Crema'],
    ['Sin queso, leche de coco o entera', 'lacteos', 'leche'],
    ['Leche de coco o entera, queso', 'lacteos', 'queso'],
  ])('si además ofrece otra que sí puede llevarlo, la palabra sola: «%s» con %s, «%s»', (texto, alergeno, palabra) => expect(dice(texto, alergeno)).toBe(palabra));

  // @ac AC-47.3
  it.each([
    ['Latte. Leche de almendra +$10', 'lacteos', 'Leche de almendra'],
    ['Disponible con leche de almendra', 'lacteos', 'leche de almendra'],
    ['Leche de coco +$10', 'lacteos', 'Leche de coco'],
    ['Leche de tigre o aguachile', 'lacteos', 'Leche de tigre'],
    ['Leche de coco o de almendra', 'lacteos', 'Leche de coco'],
    ['Leche de coco o leche de almendra', 'lacteos', 'Leche de coco'],
    ['Leche de coco/almendra', 'lacteos', 'Leche de coco'],
    ['Leche de coco / de almendra / soya', 'lacteos', 'Leche de coco'],
    ['Leche de almendra +$10 o de coco +$15', 'lacteos', 'Leche de almendra'],
    ['Leche de soya, almendra u avena', 'lacteos', 'Leche de soya'],
    ['Harina de arroz o maíz', 'gluten', 'Harina de arroz'],
    ['Harina de arroz o harina de almendra', 'gluten', 'Harina de arroz'],
    // El adjetivo pegado es de esa misma
    ['Leche de coco condensada', 'lacteos', 'Leche de coco'],
    ['Leche de almendra light', 'lacteos', 'Leche de almendra'],
    ['Harina de maíz blanca', 'gluten', 'Harina de maíz'],
    ['Harina de arroz integral', 'gluten', 'Harina de arroz'],
    ['Harina de arroz integral, harina de maíz blanca', 'gluten', 'Harina de arroz'],
    // Carne de vaca no es otra harina
    ['Tortilla de harina de maíz con carne de vaca', 'gluten', 'harina de maíz'],
    // Lo ofrece otra frase
    ['Café regular. Leche de coco', 'lacteos', 'Leche de coco'],
    ['Pan integral. Harina de arroz', 'gluten', 'Pan'],
    ['Tarta integral. Harina de arroz', 'gluten', 'Harina de arroz'],
    // Lo negado no cambia
    ['Licuado sin leche de almendra, con mango o la fruta de temporada', 'lacteos', 'sin leche de almendra'],
  ])('si no ofrece otra, la frase entera: «%s» con %s, «%s»', (texto, alergeno, frase) => expect(dice(texto, alergeno)).toBe(frase));

  // Lo que la leche o la harina sí nombran de otro alérgeno sale como siempre: su palabra.
  // @ac AC-47.3
  it('de otro alérgeno sale su palabra, no la frase', () => {
    expect(dice('Leche de almendra', 'frutos_secos')).toBe('almendra');
    expect(dice('Leche de avena', 'gluten')).toBe('avena');
    expect(dice('Harina de coco', 'coco')).toBe('coco');
  });
});

describe('T-4.91 · si otra palabra lo nombra, sale sólo esa palabra', () => {
  // @ac AC-47.3
  it.each([
    ['Sin queso, con crema', 'lacteos', 'crema'],
    ['Con crema, sin queso', 'lacteos', 'crema'],
    ['Flan. Leche de coco, leche condensada', 'lacteos', 'leche'],
    ['Latte. Leche de almendra +$10, crema batida', 'lacteos', 'crema'],
    ['Latte con leche. Leche de almendra +$10', 'lacteos', 'leche'],
    ['Harina de maíz y trigo', 'gluten', 'trigo'],
    ['Pan de caja. Harina de arroz $15', 'gluten', 'Pan'],
    ['Queso panela, crema', 'lacteos', 'Queso'],
    // Una parte de la frase, cortada por otra cosa: la palabra avisa sola
    ['Sin leche condensada', 'lacteos', 'leche'],
    ['Omelette sin yema', 'huevo', 'yema'],
  ])('«%s» con %s: «%s»', (texto, alergeno, palabra) => expect(dice(texto, alergeno)).toBe(palabra));
});

describe('T-4.91 · lo que sigue callado', () => {
  const calladas = Object.entries(EXCEPCIONES).flatMap(([a, lista]) => lista.split(', ').filter((f) => !/^(?:leche|harina) /.test(f)).map((f) => [f, a] as const));

  // @ac AC-47.3
  it.each(calladas)('«%s» no le dice nada a quien filtra %s, tampoco con su precio', (frase, alergeno) => {
    expect(dice(`Con ${frase}, sal`, alergeno)).toBeNull();
    expect(dice(`Con ${frase} +$10`, alergeno)).toBeNull();
    expect(dice(`Sin ${frase}`, alergeno)).toBeNull();
  });

  // @ac AC-47.3
  it('ni «cerveza clara» a quien no come huevo, ni lo que el anexo no busca en un texto', () => {
    expect(dice('Cerveza clara', 'huevo')).toBeNull();
    expect(dice('Cerveza clara', 'gluten')).toBe('Cerveza');
    expect(dice('Suero de limón', 'lacteos')).toBeNull();
    expect(dice('Reducción de vino', 'sulfitos')).toBeNull();
    expect(dice('Agua de limón', 'lacteos')).toBeNull();
  });

  // @ac AC-47.3
  it.each([
    ['Leche de coco', ['lacteos']],
    ['Leche de coco +$10', ['queso_fresco']],
    ['Risotto sin mantequilla', ['Lácteos']],
    ['Queso', ['leche']],
  ])('«%s» con %j ya marcado', (texto, marcados) => {
    expect(dice(texto, 'lacteos')).not.toBeNull();
    expect(dice(texto, 'lacteos', marcados)).toBeNull();
  });
});

describe('T-4.91 · lo que usa el panel contesta lo mismo que antes', () => {
  // @ac AC-47.3
  it('la frase no entra en lo que el texto nombra ni en lo que niega', () => {
    const { nombra, niega } = alergenosDelTexto(['Latte', 'Leche de almendra +$10, sin queso ni crema']);
    expect({ nombra, niega }).toEqual({
      nombra: [
        { alergeno: 'lacteos', palabras: [
          { palabra: 'Leche', trozo: 'Leche de almendra +$10' },
          { palabra: 'queso', trozo: 'sin queso ni crema' },
          { palabra: 'crema', trozo: 'sin queso ni crema' },
        ] },
        { alergeno: 'frutos_secos', palabras: [{ palabra: 'almendra', trozo: 'Leche de almendra +$10' }] },
      ],
      niega: [],
    }); // prettier-ignore
    const callada = alergenosDelTexto(['Risotto', 'Leche de coco, sin mantequilla']);
    expect(callada.nombra).toEqual([{ alergeno: 'coco', palabras: [{ palabra: 'coco', trozo: 'Leche de coco' }] }]);
    expect(callada.niega).toEqual([{ alergeno: 'lacteos', palabras: [{ palabra: 'mantequilla', trozo: 'sin mantequilla' }] }]);
  });
});
