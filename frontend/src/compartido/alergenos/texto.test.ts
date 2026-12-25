// T-4.81: qué alérgenos nombra el texto de un platillo (Spec 009, reglas 1 a 5 y el anexo).
import { describe, expect, it } from 'vitest';

import { EXCEPCIONES, NO_VALEN_EN_UN_TEXTO, PALABRAS } from './lista';
import { alergenosDelTexto, sinMarcar } from './texto';

/** `{ lacteos: ['queso', 'crema'] }`: las palabras de cada alérgeno, en el orden del texto. */
const palabras = (lista: ReturnType<typeof alergenosDelTexto>['nombra']) =>
  Object.fromEntries(lista.map(({ alergeno, palabras: p }) => [alergeno, p.map((x) => x.palabra)]));
const nombra = (...textos: (string | null | undefined)[]) => palabras(alergenosDelTexto(textos).nombra);
const niega = (...textos: string[]) => palabras(alergenosDelTexto(textos).niega);

describe('T-4.81 · regla 1: palabras completas, en singular o plural, sin acentos ni mayúsculas', () => {
  // @ac AC-47.3
  it.each<[string, Record<string, string[]>]>([
    ['Queso', { lacteos: ['Queso'] }],
    ['QUESO', { lacteos: ['QUESO'] }],
    ['tres quesos', { lacteos: ['quesos'] }],
    ['Pizza 4quesos', { lacteos: ['quesos'] }],
    ['pancita', {}],
    ['panqué, panucho, pambazo', {}],
    ['atún y atunes', { pescado: ['atún', 'atunes'] }],
    ['Sesamo, SÉSAMO', { ajonjoli: ['Sesamo', 'SÉSAMO'] }],
    ['nueces', { frutos_secos: ['nueces'] }],
    ['Mahi-mahi a la plancha', { pescado: ['Mahi-mahi'] }],
    ['Coctel de frutos del mar', { mariscos: ['frutos del mar'] }],
    ['Callo de hacha en aguachile', { mariscos: ['Callo de hacha'] }],
    ['que\u00adso y cre\u200cma', { lacteos: ['que\u00adso', 'cre\u200cma'] }],
    ['cre\u0301me, cafe\u0301 con pin\u0303o\u0301n', { frutos_secos: ['pin\u0303o\u0301n'] }],
    ['Sopa de \ufb01deo', { gluten: ['\ufb01deo'] }],
    ['mazapán', { frutos_secos: ['mazapán'], cacahuate: ['mazapán'] }],
  ])('«%s»', (texto, esperado) => expect(nombra(texto)).toEqual(esperado));

  const validas = Object.entries(PALABRAS).flatMap(([alergeno, lista]) =>
    lista.split(', ').filter((p) => !NO_VALEN_EN_UN_TEXTO.includes(p)).map((p) => [p, alergeno] as const),
  );

  // @ac AC-47.3
  it.each(validas)('del anexo: «%s» nombra %s', (palabra, alergeno) => {
    expect(nombra(`Tostada, ${palabra} asado`)[alergeno]).toEqual([palabra]);
  });

  // Copia a mano de una palabra por alérgeno: la lista de arriba sale del propio código.
  // @ac AC-47.3
  it.each([
    ['crema', 'lacteos'], ['mayonesa', 'huevo'], ['harina', 'gluten'], ['cacahuate', 'cacahuate'], ['almendra', 'frutos_secos'],
    ['tofu', 'soya'], ['ajonjolí', 'ajonjoli'], ['robalo', 'pescado'], ['camarón', 'mariscos'], ['mostaza', 'mostaza'], ['apio', 'apio'],
    ['coco', 'coco'], ['altramuz', 'lupino'], ['sulfito', 'sulfitos'], ['helado', 'lacteos'], ['cajeta', 'lacteos'],
  ])('«%s» es %s', (palabra, alergeno) => expect(Object.keys(nombra(palabra))).toEqual([alergeno]));

  // @ac AC-47.3
  it.each(['clara', 'suero', 'vino', 'Suero de limón', 'reducción de vino tinto', 'vinos de la casa'])(
    'en un texto «%s» no avisa de nada',
    (texto) => expect(nombra(texto)).toEqual({}),
  );

  // @ac AC-47.3
  it('«claras» sí avisa, por el omelette de claras', () => {
    expect(nombra('Omelette de claras')).toEqual({ huevo: ['claras'] });
  });
});

describe('T-4.81 · regla 2: todo el texto del platillo', () => {
  // @ac AC-47.3
  it('el nombre, la descripción y sus variantes', () => {
    expect(nombra('Torta de la casa', 'Con aguacate y frijol\nPierna $95 · Camarón $120')).toEqual({ mariscos: ['Camarón'] });
    expect(nombra('Queso fundido', null)).toEqual({ lacteos: ['Queso'] });
    expect(nombra('Mole', undefined, 'almendra, cacahuate, chocolate')).toEqual({ frutos_secos: ['almendra'], cacahuate: ['cacahuate'] });
    expect(nombra()).toEqual({});
    expect(nombra('', null)).toEqual({});
  });

  // @ac AC-47.3
  it('lo que termina el nombre no se junta con lo que empieza la descripción', () => {
    expect(nombra('Café', 'Helado de vainilla')).toEqual({ lacteos: ['Helado'] });
    expect(nombra('Pan', 'Sin gluten')).toEqual({ gluten: ['Pan'] });
    expect(nombra('Pan dulce sin', 'Queso')).toEqual({ gluten: ['Pan'], lacteos: ['Queso'] });
  });
});

describe('T-4.81 · regla 3: lo que el texto niega', () => {
  // @ac AC-47.3
  it.each([
    // De la tabla de la spec
    'Sin queso ni crema',
    'pan sin gluten',
    'Mole sin cacahuate',
    // «Libre de», y lo que sigue con «ni»
    'Libre de gluten',
    'Tortillas libres de gluten',
    'libre de gluten ni lácteos',
    'Sin gluten, ni lácteos, ni huevo',
    'Sin queso Oaxaca ni crema ácida ni mantequilla',
    'Sin cebolla, jitomate ni queso',
    // El alimento con su artículo o su apellido
    'sin el queso',
    'sin nada de queso',
    'Sin ningún tipo de lácteos',
    'sin trazas de nuez',
    'Tacos sin nada de queso',
    'Arroz sin trazas de nuez',
    'Tacos sin queso panela',
    'Bagel sin queso crema',
    'Fresas sin crema chantilly',
    'sin frutos secos',
    'Sin crema de cacahuate',
    'Sin salsa de soya',
    'Sin harina de trigo',
    'Hot cakes (sin harina de trigo)',
    // Algo que dice «sin gluten» justo después
    'Pan artesanal sin gluten',
    'Pan de maíz sin gluten',
    'Pan de masa madre sin gluten',
    'Pan (sin gluten)',
    'Pan libre de gluten',
    'Galletas de avena sin gluten',
    'Pasta de camote (sin gluten)',
    'Pan sin huevo ni gluten',
  ])('«%s» no avisa', (texto) => expect(nombra(texto)).toEqual({}));

  // @ac AC-47.3
  it.each<[string, Record<string, string[]>]>([
    // De la tabla de la spec
    ['sin picante, con queso Oaxaca', { lacteos: ['queso'] }],
    ['con o sin huevo', { huevo: ['huevo'] }],
    // Sólo quita lo que le sigue
    ['Sin queso, crema y mantequilla', { lacteos: ['crema', 'mantequilla'] }],
    ['Sin queso, crema ni mantequilla', { lacteos: ['crema'] }],
    ['Sin chile. Ni queso le falta', { lacteos: ['queso'] }],
    ['sin cebolla y queso', { lacteos: ['queso'] }],
    ['Sin queso o crema', { lacteos: ['crema'] }],
    ['Sin queso. Con crema', { lacteos: ['crema'] }],
    ['Sin queso\nCrema de la casa', { lacteos: ['Crema'] }],
    ['Sin cebolla queso fresco', { lacteos: ['queso'] }],
    ['Sin gluten queso fresco', { lacteos: ['queso'] }],
    ['Sin crema queso fresco', { lacteos: ['queso'] }],
    ['Sin chile con crema ni queso', { lacteos: ['crema', 'queso'] }],
    ['Ni queso ni crema', { lacteos: ['queso', 'crema'] }],
    ['No lleva queso', { lacteos: ['queso'] }],
    ['nada de cacahuate, cocina certificada', { cacahuate: ['cacahuate'] }],
    ['Sinaloa: queso', { lacteos: ['queso'] }],
    ['Sin, queso', { lacteos: ['queso'] }],
    // «De …» puede ser del platillo, no de lo negado
    ['Tacos sin gluten de camarón', { mariscos: ['camarón'] }],
    ['Pay sin azúcar de queso', { lacteos: ['queso'] }],
    ['Pastel sin harina de almendra', { frutos_secos: ['almendra'] }],
    // Es una opción, no una promesa
    ['con y sin queso', { lacteos: ['queso'] }],
    ['con/sin queso', { lacteos: ['queso'] }],
    ['sin o con queso', { lacteos: ['queso'] }],
    ['con (o sin) queso', { lacteos: ['queso'] }],
    ['Natural o sin lactosa', { lacteos: ['lactosa'] }],
    ['Pan blanco o sin gluten', { gluten: ['Pan', 'gluten'] }],
    ['Pan normal / sin gluten', { gluten: ['Pan', 'gluten'] }],
    ['Pan con o sin gluten', { gluten: ['Pan', 'gluten'] }],
    ['Pan (opción sin gluten)', { gluten: ['Pan', 'gluten'] }],
    ['Disponible sin lácteos', { lacteos: ['lácteos'] }],
    ['Pídelo sin queso', { lacteos: ['queso'] }],
    ['Pan sin gluten disponible +$20', { gluten: ['Pan', 'gluten'] }],
    ['Versión sin lácteos', { lacteos: ['lácteos'] }],
    // «Sin gluten» vale para lo que va pegado, no para lo demás
    ['Pan con pasta sin gluten', { gluten: ['Pan'] }],
    ['Pan y galletas sin gluten', { gluten: ['Pan'] }],
    ['Pan de ajo con jamón sin gluten', { gluten: ['Pan'] }],
    ['Pasta rellena de pan sin gluten', { gluten: ['Pasta'] }],
    ['Pan queso sin gluten', { gluten: ['Pan'], lacteos: ['queso'] }],
    ['Pan tostado pollo jitomate sin gluten', { gluten: ['Pan'] }],
    ['Pan, sin gluten', { gluten: ['Pan'] }],
    ['Sin gluten, pan de la casa', { gluten: ['pan'] }],
    ['Pan sin gluten, cerveza', { gluten: ['cerveza'] }],
    ['Pan sin queso', { gluten: ['Pan'] }],
    ['Leche sin lactosa', { lacteos: ['Leche'] }],
    ['Mayonesa sin huevo', { huevo: ['Mayonesa'] }],
  ])('«%s» sí avisa', (texto, esperado) => expect(nombra(texto)).toEqual(esperado));

  // @ac AC-47.3
  it('dice qué niega, aparte de lo que nombra', () => {
    expect(niega('Sin queso ni crema')).toEqual({ lacteos: ['queso', 'crema'] });
    expect(niega('Mole sin cacahuate')).toEqual({ cacahuate: ['cacahuate'] });
    expect(niega('Pan de maíz sin gluten')).toEqual({ gluten: ['gluten'] });
    expect(niega('con o sin huevo')).toEqual({});
    expect(niega('nada de cacahuate, cocina certificada')).toEqual({});
    // No llevar «leche de almendra» no dice nada de la leche.
    expect(niega('Sin leche de almendra')).toEqual({ frutos_secos: ['almendra'] });
    expect(niega('Sin vino')).toEqual({});
  });

  // @ac AC-47.3
  it('un alérgeno puede salir negado en un sitio y nombrado en otro', () => {
    const texto = 'Sin queso, con crema';
    expect(nombra(texto)).toEqual({ lacteos: ['crema'] });
    expect(niega(texto)).toEqual({ lacteos: ['queso'] });
  });
});

describe('T-4.81 · regla 4: las excepciones no marcan, y ante cualquier otra duda se marca', () => {
  const excepciones = Object.entries(EXCEPCIONES).flatMap(([alergeno, lista]) => lista.split(', ').map((p) => [p, alergeno] as const));

  // @ac AC-47.3
  it.each(excepciones)('del anexo: «%s» no marca %s', (frase, alergeno) => {
    expect(nombra(`Con ${frase}, sal`)).not.toHaveProperty(alergeno);
  });

  // Copia a mano, con lo que sí avisa cada una.
  // @ac AC-47.3
  it.each<[string, Record<string, string[]>]>([
    ['Crema de cacahuate', { cacahuate: ['cacahuate'] }],
    ['Leche de almendra', { frutos_secos: ['almendra'] }],
    ['leche de coco', { coco: ['coco'] }],
    ['leche de soya', { soya: ['soya'] }],
    ['leche de avena', { gluten: ['avena'] }],
    ['leche de tigre', {}],
    ['queso de puerco', {}],
    ['Té helado', {}],
    ['café helado', {}],
    ['Cerveza clara', { gluten: ['Cerveza'] }],
    ['harina de maíz', {}],
    ['pasta de ajonjolí', { ajonjoli: ['ajonjolí'] }],
    ['nuez moscada', {}],
    // El plural sale solo, también en las frases
    ['cervezas claras', { gluten: ['cervezas'] }],
    ['leche de almendras', { frutos_secos: ['almendras'] }],
    ['Cafés helados', {}],
    ['pasta de chiles', {}],
  ])('«%s»', (texto, esperado) => expect(nombra(texto)).toEqual(esperado));

  // @ac AC-47.3
  it.each<[string, Record<string, string[]>]>([
    ['Leche de coco y leche', { lacteos: ['leche'], coco: ['coco'] }],
    ['Café, helado de vainilla', { lacteos: ['helado'] }],
    ['Café · Helado', { lacteos: ['Helado'] }],
    ['Café (helado aparte)', { lacteos: ['helado'] }],
    ['Té verde helado', { lacteos: ['helado'] }],
    ['Helado de leche de coco', { lacteos: ['Helado'], coco: ['coco'] }],
    ['Café helado con crema', { lacteos: ['crema'] }],
    ['Crema de elote', { lacteos: ['Crema'] }],
    ['harina de maíz y trigo', { gluten: ['trigo'] }],
    ['harina', { gluten: ['harina'] }],
    ['Leche de vaca', { lacteos: ['Leche'] }],
    ['crema de cocoa', { lacteos: ['crema'] }],
  ])('«%s» sí avisa: la excepción es sólo esa frase', (texto, esperado) => expect(nombra(texto)).toEqual(esperado));
});

describe('T-4.81 · la forma: todas las palabras en orden, con su trozo', () => {
  // @ac AC-47.3
  it('un renglón por alérgeno, con todas sus palabras en el orden del texto', () => {
    expect(alergenosDelTexto(['Sopa de tortilla', 'Caldo de jitomate asado, queso panela, crema, chicharrón']).nombra).toEqual([
      {
        alergeno: 'lacteos',
        palabras: [
          { palabra: 'queso', trozo: 'queso panela' },
          { palabra: 'panela', trozo: 'queso panela' },
          { palabra: 'crema', trozo: 'crema' },
        ],
      },
    ]);
  });

  // @ac AC-47.3
  it('un trozo va entre comas, puntos, «·» o renglones; el punto y la coma de una cifra no lo cortan', () => {
    const trozos = (texto: string) => alergenosDelTexto([texto]).nombra.flatMap((a) => a.palabras.map((p) => p.trozo));
    expect(trozos('Crema de elote, con un toque de crema ácida')).toEqual(['Crema de elote', 'con un toque de crema ácida']);
    expect(trozos('Papas. Queso extra $45.50 la pieza · Camarón $1,120.00 el kilo\nPulpo')).toEqual([
      'Queso extra $45.50 la pieza',
      'Camarón $1,120.00 el kilo',
      'Pulpo',
    ]);
    expect(trozos('Torta 1.Queso')).toEqual(['Queso']);
  });

  it('los alérgenos salen en el orden en que el texto los nombra, y es la misma respuesta cada vez', () => {
    const textos = ['Huevo con queso', 'pan, huevo'];
    const primera = alergenosDelTexto(textos);
    expect(primera.nombra.map((a) => a.alergeno)).toEqual(['huevo', 'lacteos', 'gluten']);
    expect(alergenosDelTexto(textos)).toEqual(primera);
    expect(textos).toEqual(['Huevo con queso', 'pan, huevo']);
  });

  it.each(['🌮🧀', '   ', '...,,,··', '123 $45.00', 'сыр 起司', '__proto__ constructor toString', 'sin', 'ni', 'libre de', 'con o sin'])(
    'un texto raro («%s») no rompe nada',
    (texto) => expect(alergenosDelTexto([texto])).toEqual({ nombra: [], niega: [] }),
  );

  it('una descripción larga se lee sin que se note', () => {
    const largo = 'sin queso de cabra ni crema de coco con pan de maíz sin gluten '.repeat(400);
    const antes = performance.now();
    alergenosDelTexto([largo]);
    expect(performance.now() - antes).toBeLessThan(1000);
  });
});

describe('T-4.81 · regla 5: marcado es que alguno de sus alérgenos caiga en esa opción', () => {
  const pendientes = (texto: string, marcados: string[]) => sinMarcar(alergenosDelTexto([texto]).nombra, marcados).map((a) => a.alergeno);

  // @ac AC-47.3
  it('una pregunta por alérgeno, aunque lo nombren varias palabras', () => {
    expect(pendientes('Queso panela, crema', [])).toEqual(['lacteos']);
  });

  // @ac AC-47.3
  it.each([
    ['Queso panela, crema', ['queso_fresco']],
    ['Queso panela, crema', ['lacteos']],
    ['Queso panela, crema', ['Lácteos']],
    ['Con nuez', ['nueces']],
    ['Con nuez', ['frutos_secos']],
    ['Con nuez', ['almendra']],
    ['Mazapán', ['cacahuate', 'nuez']],
  ])('«%s» con %j marcado: ninguna', (texto, marcados) => expect(pendientes(texto, marcados)).toEqual([]));

  // @ac AC-47.3
  it.each([
    ['Queso con nuez', ['nueces'], ['lacteos']],
    ['Mazapán', ['cacahuate'], ['frutos_secos']],
    ['Queso', ['kiwi', '__proto__'], ['lacteos']],
  ])('«%s» con %j marcado: %j', (texto, marcados, esperado) => expect(pendientes(texto, marcados)).toEqual(esperado));
});
