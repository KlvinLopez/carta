// T-4.81: qué alérgenos nombra el texto de un platillo (Spec 009, reglas 1 a 5 y el anexo).
import { describe, expect, it } from 'vitest';

import { EXCEPCIONES, NO_VALEN_EN_UN_TEXTO, PALABRAS } from './lista';
import { alergenosDelTexto, lectorDe, sinMarcar } from './texto';

/** `{ lacteos: ['queso', 'crema'] }`: las palabras de cada alérgeno, en el orden del texto. */
const palabras = (lista: ReturnType<typeof alergenosDelTexto>['nombra']) =>
  Object.fromEntries(lista.map(({ alergeno, palabras: p }) => [alergeno, p.map((x) => x.palabra)]));
const nombra = (...textos: (string | null | undefined)[]) => palabras(alergenosDelTexto(textos).nombra);
const niega = (...textos: string[]) => palabras(alergenosDelTexto(textos).niega);

const validas = Object.entries(PALABRAS).flatMap(([alergeno, lista]) =>
  lista.split(', ').filter((p) => !NO_VALEN_EN_UN_TEXTO.includes(p)).map((p) => [p, alergeno] as const),
);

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
    ['que\u200dso', { lacteos: ['que\u200dso'] }],
    // Un renglón en medio de una frase del anexo no la parte
    ['Cóctel de frutos\ndel mar', { mariscos: ['frutos del mar'] }],
    ['Cóctel de frutos, del mar', {}],
    ['que\u00adso y cre\u200cma', { lacteos: ['que\u00adso', 'cre\u200cma'] }],
    ['cre\u0301me, cafe\u0301 con pin\u0303o\u0301n', { frutos_secos: ['pin\u0303o\u0301n'] }],
    ['Sopa de \ufb01deo', { gluten: ['\ufb01deo'] }],
    ['mazapán', { frutos_secos: ['mazapán'], cacahuate: ['mazapán'] }],
  ])('«%s»', (texto, esperado) => expect(nombra(texto)).toEqual(esperado));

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
  // La respuesta de cada plantilla está escrita a mano. `{X}` es cada palabra del anexo que vale en un texto.
  const AVISAN = [
    'Tacos (3 pzas) sin cebolla de {X}',
    'Tacos 100% sin cebolla de {X}',
    'Tacos - sin cebolla de {X}',
    'Tacos • sin cebolla de {X}',
    'Tacos, sin cebolla de {X}',
    'Tacos, sin límite de {X}',
    'Tacos, sin exceso de {X}',
    'Barra libre de {X}',
    'Tacos sin cebolla con {X}',
    'Tacos sin cebolla, {X}',
    'Tacos con o sin {X}',
    'Tacos con/sin {X}',
    'Tacos: sin {X} $80, con {X} $95',
    'Tacos (solicítalo sin {X})',
    'Tacos (si lo prefieres sin {X}, avísanos)',
    'Tacos (también sin {X})',
    'Tacos: mitad con, mitad sin {X}',
    'Tacos. ¿Sin {X}? Avísanos',
    'Tacos. Nunca sin {X}',
    'Tacos sin {X} a solicitud',
    'Tacos sin {X} si gustas',
    'Tacos sin {X} encima',
  ];
  const CALLAN = [
    'Tacos sin {X}',
    'Tacos SIN {X}',
    'Tacos sin cebolla ni {X}',
    'Tacos sin cebolla, chile ni {X}',
    'Tacos (sin {X})',
    'Tacos, sin {X}',
    'Tacos sin {X}, con cebolla',
    'Tacos sin nada de {X}',
    'Tacos - sin {X}',
    'Tacos (sin {X}) con salsa',
  ];
  /** Una parte del huevo: sin ella queda la otra. Un «sin» no las calla. */
  const PARTES = ['yema', 'claras'];
  /** «Libre de» sin abrir su trozo niega sólo éstas. */
  const LIBRE_DE = ['gluten', 'lácteo', 'lactosa'];

  // @ac AC-47.3
  it.each(AVISAN)('«%s» avisa con cada palabra del anexo', (plantilla) => {
    const calladas = validas
      .filter(([x]) => !(plantilla.startsWith('Barra libre') && LIBRE_DE.includes(x)))
      .filter(([x, alergeno]) => !(alergeno in nombra(plantilla.replaceAll('{X}', x))))
      .map(([x]) => x);
    expect(calladas).toEqual([]);
  });

  // @ac AC-47.3
  it.each(CALLAN)('«%s» no avisa con ninguna palabra del anexo, y la niega', (plantilla) => {
    const mal = validas.filter(([x, alergeno]) => {
      const texto = plantilla.replaceAll('{X}', x);
      return Object.keys(nombra(texto)).length > 0 || !(alergeno in niega(texto));
    });
    expect(mal.map(([x]) => x)).toEqual(PARTES);
  });

  // @ac AC-47.3
  it.each([
    // De la tabla de la spec
    'Sin queso ni crema',
    'pan sin gluten',
    'Mole sin cacahuate',
    // «Libre de», y lo que sigue con «ni»
    'Libre de gluten',
    'Libre de nueces',
    'Mole de la casa, libre de cacahuate',
    'Tortillas libres de gluten',
    'Postre libre de lácteos',
    'Café libre de lactosa',
    'libre de gluten ni lácteos',
    'Sin gluten, ni lácteos, ni huevo',
    'Sin cebolla, jitomate ni queso',
    'Sin azúcar ni lactosa',
    'Sin cebolla y sin queso',
    'Tostada con salsa, sin queso',
    'Tostada con 3 salsas, sin queso',
    'Tostada con ½ limón, sin queso',
    'Pollo 1/2 sin queso',
    'Combo uno, sin queso',
    'Agua $20, sin lactosa',
    // El alimento con su artículo o su apellido
    'sin el queso',
    'Sin la crema',
    'Sin los camarones',
    'Sin las nueces',
    'Sin un huevo',
    'Sin una nuez',
    'Tacos sin queso (3 pzas)',
    'Sin ningún huevo',
    'Sin ninguna crema',
    'Sin quesos',
    'sin nada de queso',
    'Sin ningún tipo de lácteos',
    'Tacos sin ningún tipo de lácteos',
    'sin trazas de nuez',
    'sin frutos secos',
    'Sin crema de cacahuate',
    // Algo que dice «sin gluten» justo después
    'Pan de maíz sin gluten',
    'Pan del día sin gluten',
    'Pan de la casa sin gluten',
    'Pan de masa madre sin gluten',
    'Pan de caja de la casa sin gluten',
    'Pan (sin gluten)',
    'Pan libre de gluten',
    'Pan sin gluten y sin lactosa',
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
    ['sin cebolla y queso', { lacteos: ['queso'] }],
    ['Sin queso o crema', { lacteos: ['crema'] }],
    ['Sin queso. Con crema', { lacteos: ['crema'] }],
    ['Sin queso\nCrema de la casa', { lacteos: ['Crema'] }],
    ['Café sin\rQueso', { lacteos: ['Queso'] }],
    ['Sin cebolla queso fresco', { lacteos: ['queso'] }],
    ['Sin gluten queso fresco', { gluten: ['gluten'], lacteos: ['queso'] }],
    ['Sin queso camarón', { lacteos: ['queso'], mariscos: ['camarón'] }],
    // Lo que sigue al alimento lo recorta: «sin leche condensada» no dice que no lleve leche
    ['Sin azúcar ni leche condensada', { lacteos: ['leche'] }],
    ['Latte sin leche entera, con deslactosada', { lacteos: ['leche'] }],
    ['Enchiladas sin queso encima', { lacteos: ['queso'] }],
    ['Avena sin gluten añadido', { gluten: ['Avena', 'gluten'] }],
    ['Sin queso por el momento', { lacteos: ['queso'] }],
    ['Sin queso los lunes', { lacteos: ['queso'] }],
    ['Sin queso los días de feria', { lacteos: ['queso'] }],
    ['Se sirve sin queso a veganos', { lacteos: ['queso'] }],
    ['Sin queso rallado con crema', { lacteos: ['queso', 'crema'] }],
    ['Sin leche de vaca', { lacteos: ['leche'] }],
    ['Sin queso-crema', { lacteos: ['queso', 'crema'] }],
    ['Sin queso 3 días', { lacteos: ['queso'] }],
    ['Sin queso ½ semana', { lacteos: ['queso'] }],
    ['Sin queso*', { lacteos: ['queso'] }],
    ['Sin queso *según el día', { lacteos: ['queso'] }],
    ['Libre de lácteos añadidos', { lacteos: ['lácteos'] }],
    // …y el «ni» de después sigue negando lo suyo
    ['Sin queso Oaxaca ni crema ácida ni mantequilla', { lacteos: ['queso', 'crema'] }],
    ['Sin crema batida ni huevo', { lacteos: ['crema'] }],
    // Una parte no es el alimento
    ['Omelette sin yema', { huevo: ['yema'] }],
    ['Omelette sin yemas ni queso', { huevo: ['yemas'] }],
    ['Sin una yema', { huevo: ['yema'] }],
    ['Omelette sin claras', { huevo: ['claras'] }],
    ['Pasta sin queso ni yema', { gluten: ['Pasta'], huevo: ['yema'] }],
    ['No lleva queso', { lacteos: ['queso'] }],
    ['nada de cacahuate, cocina certificada', { cacahuate: ['cacahuate'] }],
    ['Sinaloa: queso', { lacteos: ['queso'] }],
    ['Sin, queso', { lacteos: ['queso'] }],
    ['Sin: queso', { lacteos: ['queso'] }],
    ['Sin el, queso', { lacteos: ['queso'] }],
    ['Sin, el queso', { lacteos: ['queso'] }],
    ['Sin nada más queso', { lacteos: ['queso'] }],
    ['Sin tanto queso', { lacteos: ['queso'] }],
    ['Hot cakes sin queso mantequilla y miel', { lacteos: ['queso', 'mantequilla'] }],
    ['Tacos sin queso panela', { lacteos: ['queso', 'panela'] }],
    ['Bagel sin queso crema', { lacteos: ['queso', 'crema'] }],
    ['Sin queso, panela', { lacteos: ['panela'] }],
    // «De …» puede ser del platillo, no de lo negado
    ['Tacos (3 pzas) sin gluten de camarón', { gluten: ['gluten'], mariscos: ['camarón'] }],
    ['Tacos sin gluten de camarón', { gluten: ['gluten'], mariscos: ['camarón'] }],
    ['Pay, sin azúcar de queso', { lacteos: ['queso'] }],
    ['Pay sin azúcar de queso', { lacteos: ['queso'] }],
    ['Sin azúcar (de queso)', { lacteos: ['queso'] }],
    ['Pastel sin crema de almendras y queso', { lacteos: ['queso'] }],
    ['Domingos, sin límite de camarones', { mariscos: ['camarones'] }],
    ['Con todo, sin olvidarnos del queso', { lacteos: ['queso'] }],
    ['Sin una gota de leche', { lacteos: ['leche'] }],
    ['Sin salsa del queso', { lacteos: ['queso'] }],
    ['Sin salsa de soya', { soya: ['soya'] }],
    ['Sin harina de trigo', { gluten: ['harina', 'trigo'] }],
    // «Ni» sigue lo negado, no lo que ya avisó, ni otra frase, ni un verbo
    ['Sin queso, crema ni mantequilla', { lacteos: ['crema', 'mantequilla'] }],
    ['Sin chile. Ni queso le falta', { lacteos: ['queso'] }],
    ['Sin chile. Ni queso', { lacteos: ['queso'] }],
    ['Sin chile con crema ni queso', { lacteos: ['crema', 'queso'] }],
    ['Sin chile con limón ni queso', { lacteos: ['queso'] }],
    ['Sin chile ni, crema aparte', { lacteos: ['crema'] }],
    ['Sin límite de camarones ni pulpo', { mariscos: ['camarones', 'pulpo'] }],
    ['Con todo, sin olvidar el chile ni el queso', { lacteos: ['queso'] }],
    ['Con todo, sin olvidarnos del chile ni del queso', { lacteos: ['queso'] }],
    ['Con todo, sin olvidarnos del chile ni el queso', { lacteos: ['queso'] }],
    ['Ni queso ni crema', { lacteos: ['queso', 'crema'] }],
    // «Libre de» niega si abre su trozo o si es gluten, lácteos o lactosa
    ['Barra libre de mariscos', { mariscos: ['mariscos'] }],
    ['Consumo libre de camarones', { mariscos: ['camarones'] }],
    ['Consumo libre de camarones ni pulpo', { mariscos: ['camarones', 'pulpo'] }],
    ['Miércoles, $199 libre de camarones', { mariscos: ['camarones'] }],
    ['Domingos, 199 libre de camarones', { mariscos: ['camarones'] }],
    ['Pollo libre en crema', { lacteos: ['crema'] }],
    ['Libre con lácteos', { lacteos: ['lácteos'] }],
    ['Libre, de gluten', { gluten: ['gluten'] }],
    ['Al aire libre (de queso)', { lacteos: ['queso'] }],
    // Lo que va antes dice que es sólo una parte, o una de dos
    ['Natural o sin lactosa', { lacteos: ['lactosa'] }],
    ['Verdes u sin queso', { lacteos: ['queso'] }],
    ['Pan blanco o sin gluten', { gluten: ['Pan', 'gluten'] }],
    ['Pan normal / sin gluten', { gluten: ['Pan', 'gluten'] }],
    ['Pizza mitad sin queso', { lacteos: ['queso'] }],
    ['Dos tacos, uno sin queso', { lacteos: ['queso'] }],
    ['Tacos, unos sin queso', { lacteos: ['queso'] }],
    ['Tacos, otros sin queso', { lacteos: ['queso'] }],
    ['Tacos, algunos sin queso', { lacteos: ['queso'] }],
    ['Casi sin lactosa', { lacteos: ['lactosa'] }],
    // Con su precio es una variante: hay otra que sí lo lleva
    ['Normal $89 · Sin gluten $109', { gluten: ['gluten'] }],
    ['Sin queso $80, completos $95', { lacteos: ['queso'] }],
    ['Sin nada, de queso', { lacteos: ['queso'] }],
    // En la misma frase, «con» sin su alimento
    ['con y sin queso', { lacteos: ['queso'] }],
    ['con e sin queso', { lacteos: ['queso'] }],
    ['con u sin queso', { lacteos: ['queso'] }],
    ['Con, bien sin queso', { lacteos: ['queso'] }],
    ['con bien sin queso', { lacteos: ['queso'] }],
    ['Con o bien sin queso', { lacteos: ['queso'] }],
    ['Con u, además, sin queso', { lacteos: ['queso'] }],
    ['La grande con, la chica sin queso', { lacteos: ['queso'] }],
    ['con/sin queso', { lacteos: ['queso'] }],
    ['sin o con queso', { lacteos: ['queso'] }],
    ['con (o sin) queso', { lacteos: ['queso'] }],
    ['Hamburguesa con (sin) queso', { lacteos: ['queso'] }],
    ['Uno con y otro sin queso', { lacteos: ['queso'] }],
    ['Sin queso $80 / con $95', { lacteos: ['queso'] }],
    ['Sin queso o con', { lacteos: ['queso'] }],
    // «Sin gluten» vale para lo que va pegado, no para lo demás
    ['Pan con pasta sin gluten', { gluten: ['Pan'] }],
    ['Pan y galletas sin gluten', { gluten: ['Pan'] }],
    ['Pan de ajo con jamón sin gluten', { gluten: ['Pan'] }],
    ['Pan de ajo y jamón sin gluten', { gluten: ['Pan'] }],
    ['Pan + sin gluten', { gluten: ['Pan'] }],
    ['Pan + jamón sin gluten', { gluten: ['Pan'] }],
    ['Pan de la casa recién horneado sin gluten', { gluten: ['Pan'] }],
    ['Pan de ajo, sin gluten', { gluten: ['Pan'] }],
    ['Pan, de ajo sin gluten', { gluten: ['Pan'] }],
    ['Pan artesanal sin gluten', { gluten: ['Pan'] }],
    ['Camarones empanizados salsa sin gluten', { mariscos: ['Camarones'], gluten: ['empanizados'] }],
    ['Pan de ajo salsa sin gluten', { gluten: ['Pan'] }],
    ['Galletas de avena sin gluten', { gluten: ['Galletas'] }],
    ['Galletas, de avena sin gluten', { gluten: ['Galletas'] }],
    ['Pan de almendra sin gluten', { gluten: ['Pan'], frutos_secos: ['almendra'] }],
    ['Pasta rellena de pan sin gluten', { gluten: ['Pasta'] }],
    ['Pan queso sin gluten', { gluten: ['Pan'], lacteos: ['queso'] }],
    ['Pan, sin gluten', { gluten: ['Pan'] }],
    ['Sin gluten, pan de la casa', { gluten: ['pan'] }],
    ['Pan sin gluten, cerveza', { gluten: ['cerveza'] }],
    ['Pan sin gluten o blanco', { gluten: ['Pan'] }],
    ['Pan sin gluten, o blanco', { gluten: ['Pan'] }],
    ['Pan de salsa madre sin gluten', { gluten: ['Pan'] }],
    ['Pan sin gluten u horneado', { gluten: ['Pan'] }],
    ['Pan sin gluten / blanco', { gluten: ['Pan'] }],
    ['Pan sin queso', { gluten: ['Pan'] }],
    ['Leche sin lactosa', { lacteos: ['Leche'] }],
    ['Mayonesa sin huevo', { huevo: ['Mayonesa'] }],
    ['Hamburguesa clásica. Opción vegana, sin queso ni mayonesa', { lacteos: ['queso'], huevo: ['mayonesa'] }],
    ['Hamburguesa clásica. Cámbiala a pan sin gluten +$20', { gluten: ['pan', 'gluten'] }],
  ])('«%s» sí avisa', (texto, esperado) => expect(nombra(texto)).toEqual(esperado));

  // Lo que puede ir detrás del alimento sin recortarlo.
  // @ac AC-47.3
  it.each(['y', 'e', 'o', 'u', 'ni', 'con', 'sin', 'pero'])('«Tacos sin queso %s chile» no avisa', (sigue) => {
    expect(nombra(`Tacos sin queso ${sigue} chile`)).toEqual({});
  });
  // @ac AC-47.3
  it.each(['(', ' (', ': ', ' - ', ' – ', '; ', ', ', '. ', ' · ', '\n', '!'])('«Tacos sin queso%schile» tampoco', (corte) => {
    expect(nombra(`Tacos sin queso${corte}chile`)).toEqual({});
  });

  // Cuándo o para quién: en su frase no se niega nada.
  // @ac AC-47.3
  it.each(['Hoy', 'Para veganos', 'Los lunes', 'El martes', 'Miércoles', 'Los jueves', 'Viernes', 'El sábado', 'Los sábados', 'Domingo', 'Los domingos'])(
    '«%s sin queso» avisa; en otra frase, no',
    (cuando) => {
      expect(nombra(`${cuando} sin queso`)).toEqual({ lacteos: ['queso'] });
      expect(nombra(`Sin queso. ${cuando}`)).toEqual({});
    },
  );

  // Aquí la carta es clara y aun así avisa: es el precio de negar sólo con una lista cerrada. Que cambie a propósito.
  // @ac AC-47.3
  it.each<[string, Record<string, string[]>]>([
    ['Galletas (libres de nueces)', { gluten: ['Galletas'], frutos_secos: ['nueces'] }],
    ['Tacos 100% libres de lácteo y de nueces', { frutos_secos: ['nueces'] }],
    ['100% libre de nueces', { frutos_secos: ['nueces'] }],
    ['No picante, sin queso', { lacteos: ['queso'] }],
    ['Aceite de oliva extra virgen, sin queso', { lacteos: ['queso'] }],
    ['Huevos al gusto, sin queso', { huevo: ['Huevos'], lacteos: ['queso'] }],
    ['Agua de $20 sin lactosa', { lacteos: ['lactosa'] }],
    ['Cerveza clara u oscura', { gluten: ['Cerveza'] }],
    ['Sin gluten, apto para celíacos', { gluten: ['gluten'] }],
    ['Papas para compartir, sin queso', { lacteos: ['queso'] }],
    ['Fresas sin crema chantilly', { lacteos: ['crema', 'chantilly'] }],
    ['Leche de almendra con nuez entera', { lacteos: ['Leche'], frutos_secos: ['almendra', 'nuez'] }],
  ])('por el lado de avisar: «%s»', (texto, esperado) => expect(nombra(texto)).toEqual(esperado));

  // Se puede pedir así, no es así: una de estas palabras, en cualquier parte del texto, y nada se niega.
  // @ac AC-47.3
  it.each([
    'Opción vegana, sin queso',
    'Opción vegana. Sin queso',
    'Opciones sin queso',
    'Opcional sin queso',
    'Versión sin queso',
    'Versiones sin queso',
    'Disponible sin queso',
    'Disponibles sin queso',
    'Sin queso, según disponibilidad',
    'Puede ser sin queso',
    'Puedes pedirlo sin queso',
    'Sin queso, puedes agregar jamón',
    'Lo podemos hacer sin queso',
    'Podrás comerlo sin queso',
    'Pídelo sin queso',
    'Pídela sin queso',
    'Pide sin queso',
    'Al pedir, sin queso',
    'Sin queso bajo pedido',
    'Solicítalo sin queso',
    'Sin queso a petición',
    'A petición, sin queso',
    'Pregunta por la de sin queso',
    'Consulta la de sin queso',
    'Sin queso con previo aviso',
    'Avísanos: sin queso',
    'Como prefieras: sin queso',
    'Sin queso, de preferencia',
    'Si prefieres, sin queso',
    'Lo que prefirió: sin queso',
    'Sin queso al gusto',
    'La que gustes, sin queso',
    'Como quieras, sin queso',
    'La que quiera, sin queso',
    'Querer es poder. Sin queso',
    'Queremos. Sin queso',
    'Quisieras. Sin queso',
    'Cámbialo: sin queso',
    'Cambio a sin queso',
    'Sustituye: sin queso',
    'A elegir, sin queso',
    'Elige sin queso',
    'Elija sin queso',
    'A tu elección, sin queso',
    'Escoge sin queso',
    'Escoja sin queso',
    'También sin queso',
    'Sin queso, extra jamón',
    'Sin queso, jamón adicional',
    'Sin queso por un costo',
    'Tiene un costo. Sin queso',
    'Sin queso, cuesta $10',
    'Hazla sin queso',
    'Sin queso +$20',
    'Sin queso + $20',
    'Sin queso +20',
    'Sin queso. Tocino +$20',
    'Sin queso. Tocino + 20',
    // Sólo en su frase
    'Hamburguesa sin queso, no hay de otra',
    '¡No hay pizza sin queso!',
    'Nunca sin queso',
    'Jamás sin queso',
    'Tampoco sin queso',
    'Si es sin queso, dilo',
    '¿Sin queso',
    'Tacos. ¿Sin queso',
    'Tacos. Sin queso? Dinos',
    'Tacos sin queso?',
    'Ninguna pizza sale sin queso',
    'Ningún taco sin queso',
    'Nadie se va sin queso',
  ])('«%s» avisa', (texto) => expect(nombra(texto)).toEqual({ lacteos: ['queso'] }));

  // @ac AC-47.3
  it.each(['¿Picante? Dinos. Sin queso', 'Tacos. Picante? Dinos. Sin queso', 'Ninguno pica. Sin queso', 'Sin cebolla ni ningún queso', 'No picante. Sin queso', 'Sin queso. No picante', 'Con. Sin queso', 'Estilo Querétaro, sin queso', 'Pedazos de elote sin queso', 'Costilla sin queso'])(
    'pero «%s» no: es otra frase, u otra palabra',
    (texto) => expect(nombra(texto)).toEqual({}),
  );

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
    expect(niega('Omelette sin yema')).toEqual({});
    expect(niega('Sin leche condensada')).toEqual({});
    expect(alergenosDelTexto(['Mole, sin nada de cacahuate']).niega).toEqual([
      { alergeno: 'cacahuate', palabras: [{ palabra: 'cacahuate', trozo: 'sin nada de cacahuate' }] },
    ]);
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
    ['leche_de_coco', { coco: ['coco'] }],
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
    ['Leche de coco, crema', { lacteos: ['crema'], coco: ['coco'] }],
    // Seguida de «o» o de «/» es una de dos
    ['Latte con leche de almendra o entera', { lacteos: ['leche'], frutos_secos: ['almendra'] }],
    ['Leche de almendra, o entera', { lacteos: ['Leche'], frutos_secos: ['almendra'] }],
    // En su frase se habla de la otra leche
    ['Café con leche de coco, almendra o entera', { lacteos: ['leche'], coco: ['coco'], frutos_secos: ['almendra'] }],
    ['Latte con leche de coco, avena, entera', { lacteos: ['leche'], coco: ['coco'], gluten: ['avena'] }],
    ['Leche de almendra y entera', { lacteos: ['Leche'], frutos_secos: ['almendra'] }],
    ['Leches de coco y enteras', { lacteos: ['Leches'], coco: ['coco'] }],
    ['Entera, leche de coco', { lacteos: ['leche'], coco: ['coco'] }],
    ['Leche de coco, deslactosada', { lacteos: ['Leche'], coco: ['coco'] }],
    ['Leche de coco, descremada', { lacteos: ['Leche'], coco: ['coco'] }],
    ['Leche de coco, semidescremada', { lacteos: ['Leche'], coco: ['coco'] }],
    ['Leche de coco, light', { lacteos: ['Leche'], coco: ['coco'] }],
    ['Leche de coco, normal', { lacteos: ['Leche'], coco: ['coco'] }],
    ['Leche de coco, regular', { lacteos: ['Leche'], coco: ['coco'] }],
    ['Leche de coco, de vaca', { lacteos: ['Leche'], coco: ['coco'] }],
    ['Latte sin leche de coco, con entera', { lacteos: ['leche'], coco: ['coco'] }],
    ['Arroz con leche de coco, mango o piña', { coco: ['coco'] }],
    ['Leche de coco. Fruta entera', { coco: ['coco'] }],
    ['Vaca en leche de coco', { coco: ['coco'] }],
    ['Crema de coco, normal', { coco: ['coco'] }],
    ['Leche de almendra u otra', { lacteos: ['Leche'], frutos_secos: ['almendra'] }],
    ['Leche de almendra (o entera)', { lacteos: ['Leche'], frutos_secos: ['almendra'] }],
    ['Leche de almendra / entera', { lacteos: ['Leche'], frutos_secos: ['almendra'] }],
    ['Leche\nde coco', { lacteos: ['Leche'], coco: ['coco'] }],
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

describe('T-4.81 · un alérgeno que no está en el anexo: su palabra es su nombre', () => {
  const leer = lectorDe(['Kiwi', 'chile_guajillo', 'hongos', 'nopales', 'raíces', 'res', 'amarillo 5', '起司', '40']);
  const lee = (texto: string) => palabras(leer([texto]).nombra);

  // @ac AC-47.3
  it.each<[string, Record<string, string[]>]>([
    ['Agua de kiwi con limón', { Kiwi: ['kiwi'] }],
    ['KIWIS', { Kiwi: ['KIWIS'] }],
    ['Salsa de chile guajillo', { chile_guajillo: ['chile guajillo'] }],
    ['Salsa de chiles guajillos', { chile_guajillo: ['chiles guajillos'] }],
    ['Un hongo, un nopal y una raíz', { hongos: ['hongo'], nopales: ['nopal'], 'raíces': ['raíz'] }],
    ['Chile, guajillo', {}],
    ['Reses y res, a re menor', { res: ['Reses', 'res'] }],
    ['Refresco (amarillo 5)', { 'amarillo 5': ['amarillo'] }],
    ['Sin kiwi ni hongos', {}],
    ['Con o sin kiwi', { Kiwi: ['kiwi'] }],
    ['Kiwi con queso', { Kiwi: ['Kiwi'], lacteos: ['queso'] }],
  ])('«%s»', (texto, esperado) => expect(lee(texto)).toEqual(esperado));

  // @ac AC-47.3
  it('marcado con otra grafía, ya no se pregunta', () => {
    expect(sinMarcar(leer(['Kiwi y res']).nombra, ['kiwi']).map((a) => a.alergeno)).toEqual(['res']);
  });

  it('sin decirle cuál, no lo busca', () => expect(nombra('Agua de kiwi')).toEqual({}));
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
    expect(trozos('Cóctel de frutos\ndel mar')).toEqual(['Cóctel de frutos']);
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
