// T-4.84: qué marca, qué pregunta y qué recuerda el panel (Spec 009, reglas 5 a 9). Qué palabras nombran un alérgeno se prueba
// en `compartido/alergenos/texto.test.ts`; aquí sólo se usan las que no admiten duda.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { EXCEPCIONES, PALABRAS } from '../../compartido/alergenos/lista';
import openapi from '../../mocks/openapi.json';
import { platilloDe } from '../../mocks/servicioMenuSimulado';
import { nombreGuardado, textoGuardado } from './comoLoGuarda';
import {
  cambiarAlergenos,
  cambiosPorRespuesta,
  contestar,
  contradicciones,
  loQueCambio,
  loQuePasa,
  MAXIMO_DE_RESPUESTAS,
  mismasRespuestas,
  noLoLleva,
  porQue,
  porQueChoca,
  preguntasDe,
  quedaElAlergeno,
  quedaIgual,
  quedaLaEtiqueta,
  respuestasPorGuardar,
  revisar,
  seMezcla,
  siDiceLoMismo,
  siLoLleva,
  sinLugar,
  sinResolver,
  sobreLoDeHoy,
  type Marcas,
  type Respuesta,
} from './loEscrito';
import TEXTOS from './textosDePrueba.json';

const marcas = (parche: Partial<Marcas> = {}): Marcas => ({ alergenos: [], puestas: [], noLoLleva: [], ...parche });
/** Lo que se preguntaría en un platillo publicado con ese texto. */
const pregunta = (texto: string, noLoLleva: Respuesta[] = [], alergenos: string[] = []) =>
  sinResolver([texto], alergenos, noLoLleva).map((x) => x.alergeno);
const no = (alergeno: string, texto: string) => contestar([], [alergeno], [texto]);

describe('T-4.84 · revisar: marcar lo que el texto nombra y quitar lo que ya no', () => {
  // @ac AC-47.5
  it('marca lo que falta y dice por qué palabras, una marca por alérgeno', () => {
    const m = revisar(marcas({ alergenos: ['picor'] }), ['Sopa de tortilla', 'Con queso panela, crema y QUESO; huevo']);
    expect(m.alergenos).toEqual(['picor', 'lacteos', 'huevo']);
    expect(m.puestas).toEqual([
      { alergeno: 'lacteos', palabras: ['QUESO', 'panela', 'crema'] },
      { alergeno: 'huevo', palabras: ['huevo'] },
    ]);
  });

  // @ac AC-47.5
  it('no marca lo que ya está marcado con otra palabra, y sin nada que cambiar devuelve el mismo objeto', () => {
    const m = marcas({ alergenos: ['queso_fresco'] });
    expect(revisar(m, ['Tacos', 'con crema'])).toBe(m);
    const puesta = revisar(marcas(), ['Tacos', 'con crema']);
    expect(revisar(puesta, ['Tacos', 'con crema'])).toBe(puesta);
  });

  // @ac AC-47.5
  it('una marca del panel sin guardar se va con su última palabra, no antes', () => {
    const dos = revisar(marcas(), ['Tacos', 'con queso, crema']);
    const una = revisar(dos, ['Tacos', 'con crema']);
    expect(una.alergenos).toEqual(['lacteos']);
    expect(una.puestas).toEqual([{ alergeno: 'lacteos', palabras: ['crema'] }]);
    expect(revisar(una, ['Tacos', 'con salsa'])).toEqual(marcas());
  });

  // @ac AC-47.5
  it('una que puso el dueño, o que ya estaba guardada, no la quita el panel', () => {
    const m = marcas({ alergenos: ['lacteos'] });
    expect(revisar(m, ['Tacos', 'con salsa'])).toBe(m);
    // La quita y la vuelve a poner a mano: ya es suya.
    const puesta = revisar(marcas(), ['Tacos', 'con queso']);
    const suya = cambiarAlergenos(cambiarAlergenos(puesta, [], ['con queso']), ['lacteos'], ['con queso']);
    expect(revisar(suya, ['Tacos', 'con salsa']).alergenos).toEqual(['lacteos']);
  });

  // @ac AC-47.5
  it('una marca del panel no se va porque el dueño añada otra de la misma opción', () => {
    const puesta = revisar(marcas(), ['con queso']);
    const con = cambiarAlergenos(puesta, ['lacteos', 'queso_fresco'], ['con queso']);
    expect(revisar(con, ['con queso']).alergenos).toEqual(['lacteos', 'queso_fresco']);
  });

  // @ac AC-47.5
  it('no pasa de los 30 que caben, y lo que no cupo sigue sin resolver', () => {
    const llenas = Array.from({ length: 29 }, (_, i) => `cosa${i}`);
    const m = revisar(marcas({ alergenos: llenas }), ['queso, huevo']);
    expect(m.alergenos).toEqual([...llenas, 'lacteos']);
    expect(sinResolver(['queso, huevo'], m.alergenos, []).map((x) => x.alergeno)).toEqual(['huevo']);
    expect(sinLugar(m, ['queso, huevo'])).toBe('Ya hay 30 alérgenos y falta marcar Huevo: quita uno que no lleve.');
    // Con lugar no falta nada: se marca al salir del campo.
    expect(sinLugar(marcas({ alergenos: llenas }), ['queso, huevo'])).toBeNull();
  });

  // @ac AC-47.5
  it('una marca del panel que el dueño vuelve a escribir ya es suya, y las demás del panel no', () => {
    const puesta = revisar(marcas(), ['con queso, mayonesa']);
    const con = cambiarAlergenos(puesta, puesta.alergenos, ['con queso, mayonesa'], ['huevo']);
    expect(con.puestas.map((p) => p.alergeno)).toEqual(['lacteos']);
    expect(revisar(con, ['con salsa']).alergenos).toEqual(['huevo']);
  });
});

describe('T-4.84 · «No lo lleva» vale por el trozo', () => {
  const vegana = no('huevo', 'Esquites\nElote, mayonesa de chile pasilla $85');

  // @ac AC-47.6
  it.each([
    ['otro precio', 'Elote, mayonesa de chile pasilla $90'],
    ['sin precio', 'Elote, mayonesa de chile pasilla'],
    ['otra cosa del platillo', 'Elote tatemado, limón, mayonesa de chile pasilla $85'],
    ['mayúsculas y acentos', 'Elote, MAYONÉSA de Chile pasilla'],
    ['un espacio de más o uno que no se separa', 'Elote,  mayonesa\u00a0de  chile\tpasilla'],
    ['un signo', 'Elote, (mayonesa de chile pasilla)'],
    ['viñetas en lugar de comas', 'Elote • mayonesa de chile pasilla • ajo'],
    ['un guion de corte que no se ve', 'Elote, mayo\u00adnesa de chile pasilla'],
  ])('no vuelve a preguntar con %s', (_, texto) => expect(pregunta(texto, vegana)).toEqual([]));

  // @ac AC-47.6
  it.each([
    ['el trozo cambia', 'Elote, mayonesa de la casa'],
    ['el trozo crece', 'Elote, mayonesa de chile pasilla con ajo'],
    ['aparece otro en una lista con viñetas', 'Elote • mayonesa de chile pasilla • mayonesa'],
    ['aparece otro', 'Elote, mayonesa de chile pasilla, mayonesa'],
  ])('vuelve a preguntar si %s', (_, texto) => expect(pregunta(texto, vegana)).toEqual(['huevo']));

  // @ac AC-47.6
  it('a propósito: el mismo trozo repetido en otro sitio no se vuelve a preguntar; es la misma palabra y ya la contestó', () => {
    const contestada = no('huevo', 'Con mayonesa, papas');
    expect(pregunta('Con mayonesa, papas, con mayonesa', contestada)).toEqual([]);
    expect(sinResolver(['Con mayonesa', 'Papas. Con mayonesa'], [], contestada)).toEqual([]);
  });

  // @ac AC-47.6
  it('sólo enseña las palabras del trozo nuevo, y vale para ese alérgeno', () => {
    const faltan = sinResolver(['mayonesa de chile pasilla, crema, mayonesa casera'], [], vegana);
    expect(faltan.map((x) => [x.alergeno, x.palabras.map((p) => p.trozo)])).toEqual([
      ['huevo', ['mayonesa casera']],
      ['lacteos', ['crema']],
    ]);
  });

  // @ac AC-47.6
  it('si el trozo se va, la respuesta se olvida: al volver, se pregunta', () => {
    const contestado = marcas({ noLoLleva: vegana });
    expect(revisar(contestado, ['mayonesa de chile pasilla'])).toBe(contestado);
    const sinElla = revisar(contestado, ['con queso fresco']);
    expect(sinElla.noLoLleva).toEqual([]);
    expect(revisar(sinElla, ['mayonesa de chile pasilla']).alergenos).toEqual(['huevo']);
  });

  // @ac AC-47.6
  it('se olvida aunque no haya nada más que cambiar', () => {
    expect(revisar(marcas({ noLoLleva: no('huevo', 'Con mayonesa') }), ['Con sal'])).toEqual(marcas());
  });

  // @ac AC-47.6
  it('contestar un alérgeno no calla otro del mismo trozo', () => {
    expect(pregunta('Camarones con crema', no('mariscos', 'Camarones con crema'))).toEqual(['lacteos']);
  });

  // @ac AC-47.6
  it('la marca que puso un trozo nuevo se va con él: el otro ya se contestó', () => {
    const con = revisar(marcas({ noLoLleva: vegana }), ['mayonesa de chile pasilla, mayonesa']);
    expect(con.puestas).toEqual([{ alergeno: 'huevo', palabras: ['mayonesa'] }]);
    const sin = revisar(con, ['mayonesa de chile pasilla']);
    expect(sin.alergenos).toEqual([]);
    expect(mismasRespuestas(sin.noLoLleva, vegana)).toBe(true);
  });

  // @ac AC-47.6, AC-47.8
  it('lo contestado por una variante sigue contestado al publicarse con su precio', () => {
    const enLaRevision = contestar([], ['mariscos'], ['Torta de la casa', '', 'Pierna', 'Camarón']);
    expect(enLaRevision).toEqual([{ alergeno: 'mariscos', trozo: 'Camarón' }]);
    // Como lo escribe `importaciones.descripcion_con_variantes` («Camarón $65» en `test_importaciones.py`).
    expect(pregunta('Torta de la casa\nPierna $60 · Camarón $65', enLaRevision)).toEqual([]);
    expect(pregunta('Torta de la casa\nPierna $60 · Camarón $1,065.50', enLaRevision)).toEqual([]);
  });

  // @ac AC-47.6
  it('lo que el servidor limpia al guardar no hace preguntar otra vez', () => {
    // El trozo escrito y cómo lo devuelve la API: `test_el_trozo_se_limpia_como_el_texto_del_que_salio`.
    const [escrita] = no('huevo', '  mayo\u00adnesa\u00a0de\u202e chile\t');
    const guardada = { alergeno: 'huevo', trozo: 'mayonesa\u00a0de chile' };
    expect(mismasRespuestas([escrita!], [guardada])).toBe(true);
    expect(pregunta('mayonesa\u00a0de chile', [guardada])).toEqual([]);
  });

  // @ac AC-47.6
  it('quitar con la × lo que el texto nombra vale como «No lo lleva»; lo que no nombra, no deja nada', () => {
    const m = marcas({ alergenos: ['nueces', 'soya'] });
    const textos = ['Mole con nuez, ajonjolí', 'y nuez de la India'];
    const sin = cambiarAlergenos(m, [], textos);
    expect(sin.noLoLleva).toEqual([
      { alergeno: 'frutos_secos', trozo: 'Mole con nuez' },
      { alergeno: 'frutos_secos', trozo: 'y nuez de la India' },
    ]);
    expect(revisar(sin, textos).alergenos).toEqual(['ajonjoli']);
  });

  // @ac AC-47.6
  it('quitar una de dos marcas de la misma opción no contesta nada: sigue marcado', () => {
    const m = cambiarAlergenos(marcas({ alergenos: ['lacteos', 'queso_fresco'] }), ['queso_fresco'], ['con crema']);
    expect(m).toEqual(marcas({ alergenos: ['queso_fresco'] }));
  });

  // @ac AC-47.6
  it.each([
    ['crema_de_cacahuate', ['cacahuate']],
    ['leche_de_almendra', ['frutos_secos']],
    ['harina_de_maiz', []],
    ['huevo_y_kiwi', ['huevo']],
    ['queso_fresco', ['lacteos']],
    ['kiwi', []],
  ])('quitar «%s» contesta sólo por lo que dice', (marca, contesta) => {
    const textos = ['Con mantequilla, crema de cacahuate, pan, nuez, mayonesa'];
    const { noLoLleva } = cambiarAlergenos(marcas({ alergenos: [marca] }), [], textos);
    expect([...new Set(noLoLleva.map((r) => r.alergeno))]).toEqual(contesta);
  });

  // @ac AC-47.6
  it('quitar la marca de cualquier opción de la lista sí contesta por ella', () => {
    for (const [opcion, lista] of Object.entries(PALABRAS)) {
      const palabra = lista.split(', ').find((x) => !x.includes(' '))!;
      expect(cambiarAlergenos(marcas({ alergenos: [opcion] }), [], [palabra]).noLoLleva, opcion).toEqual(
        expect.arrayContaining([{ alergeno: opcion, trozo: palabra }]),
      );
    }
    expect(Object.keys(EXCEPCIONES).every((opcion) => opcion in PALABRAS)).toBe(true);
  });

  // @ac AC-47.6
  it('no se guarda la respuesta de algo que quedó marcado, ni más de las que caben', () => {
    expect(respuestasPorGuardar({ alergenos: ['mayonesa_casera'], noLoLleva: vegana })).toEqual([]);
    expect(respuestasPorGuardar({ alergenos: ['soya'], noLoLleva: vegana })).toEqual(vegana);
    const muchas = Array.from({ length: 400 }, (_, i) => ({ alergeno: 'gluten', trozo: `pan ${'a'.repeat(i + 1)}` }));
    expect(respuestasPorGuardar({ alergenos: [], noLoLleva: muchas })).toHaveLength(MAXIMO_DE_RESPUESTAS);
    const { PlatilloCambios, PlatilloCrear } = openapi.components.schemas;
    expect(PlatilloCrear.properties.no_lo_lleva.maxItems).toBe(MAXIMO_DE_RESPUESTAS);
    expect(PlatilloCambios.properties.no_lo_lleva.anyOf[0]!.maxItems).toBe(MAXIMO_DE_RESPUESTAS);
  });
});

describe('T-4.84 · una carta larga no congela el panel', () => {
  afterEach(() => vi.restoreAllMocks());

  it('un trozo de mil letras se compara una vez, no una por palabra', () => {
    const largo = `${'queso y mayonesa y '.repeat(50)} de la casa`;
    const normalizados: number[] = [];
    const real = String.prototype.normalize;
    vi.spyOn(String.prototype, 'normalize').mockImplementation(function (this: string, forma?: string) {
      if (this.length > 500) normalizados.push(this.length);
      return real.call(this, forma);
    });
    const p = publicado({ descripcion: largo, no_lo_lleva: [{ alergeno: 'huevo', trozo: 'otro' }] });
    expect(preguntasDe(p)).toHaveLength(2);
    expect(revisar(marcas(), [largo]).alergenos).toEqual(['lacteos', 'huevo']);
    expect(normalizados).toHaveLength(1);
  });
});

describe('T-4.84 · lo que se contradice (regla 9)', () => {
  // @ac AC-47.11
  it.each<[string[], string[], [string, string[]][]]>([
    [['huevo'], ['vegano'], [['huevo', ['vegano']]]],
    [['queso_fresco', 'huevo'], ['picante', 'vegana'], [['lacteos', ['vegana']], ['huevo', ['vegana']]]],
    [['camaron'], ['vegano', 'vegetariano'], [['mariscos', ['vegano', 'vegetariano']]]],
    [['pescado'], ['vegetariana'], [['pescado', ['vegetariana']]]],
    [['trigo'], ['sin gluten'], [['gluten', ['sin gluten']]]],
    [['harina_de_trigo'], ['libre_de_gluten'], [['gluten', ['libre_de_gluten']]]],
    [['huevo', 'lacteos'], ['vegetariano'], []],
    [['lacteos', 'nueces', 'soya'], ['sin_gluten', 'picante'], []],
    [['gluten'], ['vegano'], []],
    // Lo que no es ese alérgeno aunque lleve la palabra, y lo que sólo se puede pedir así.
    [['leche_de_coco', 'crema_de_cacahuate', 'harina_de_maiz'], ['vegano', 'sin_gluten'], []],
    [['huevo'], ['opcion_vegana'], []],
  ])('%j con %j', (alergenos, etiquetas, esperado) => {
    expect(contradicciones(alergenos, etiquetas)).toEqual(esperado.map(([alergeno, e]) => ({ alergeno, etiquetas: e })));
  });

  // @ac AC-47.11
  it('«Lleva huevo» quita sólo las etiquetas que decían lo contrario', () => {
    const [x] = contradicciones(['pescado'], ['vegano', 'picante', 'vegetariano']);
    expect(quedaElAlergeno(['vegano', 'picante', 'vegetariano'], x!)).toEqual(['picante']);
  });

  // @ac AC-47.11
  it('«Es vegano» quita la marca y vale como «No lo lleva»; de una que dice dos cosas queda la otra', () => {
    const m = quedaLaEtiqueta(marcas({ alergenos: ['huevo_y_kiwi', 'soya'] }), 'huevo', ['Con mayonesa']);
    expect(m.alergenos).toEqual(['kiwi', 'soya']);
    expect(m.noLoLleva).toEqual([{ alergeno: 'huevo', trozo: 'Con mayonesa' }]);
    expect(revisar(m, ['Con mayonesa'])).toBe(m);
  });

  // @ac AC-47.11
  it('se dice con sus nombres', () => {
    const [pescado] = contradicciones(['pescado'], ['vegano', 'vegetariano']);
    expect([siLoLleva(pescado!), noLoLleva(pescado!)]).toEqual(['Lleva pescado', 'Es vegano y vegetariano']);
    expect(porQueChoca(pescado!)).toBe('Está marcado Pescado, pero tiene las etiquetas «Vegano» y «Vegetariano».');
    const [gluten] = contradicciones(['gluten'], ['sin_gluten']);
    expect([siLoLleva(gluten!), noLoLleva(gluten!)]).toEqual(['Lleva gluten', 'No lleva gluten']);
    expect(porQue({ alergeno: 'lacteos', palabras: ['queso', 'panela', 'crema'] })).toBe('Marcamos Lácteos porque escribiste "queso", "panela" y "crema"');
  });
});

const publicado = (parche: Partial<Parameters<typeof preguntasDe>[0]> = {}): Parameters<typeof preguntasDe>[0] => ({
  nombre: 'Esquites',
  descripcion: 'Con mayonesa',
  alergenos: [],
  etiquetas: [],
  no_lo_lleva: [],
  ...parche,
});

describe('T-4.84 · lo ya publicado', () => {
  // @ac AC-47.9
  it('una pregunta por alérgeno, con todas sus palabras', () => {
    const p = publicado({ nombre: 'Sopa de tortilla', descripcion: 'Con queso panela y crema; huevo' });
    expect(preguntasDe(p).map((x) => [x.alergeno, x.palabras])).toEqual([
      ['lacteos', ['queso', 'panela', 'crema']],
      ['huevo', ['huevo']],
    ]);
    expect(loQuePasa(preguntasDe(p)[0]!, false)).toBe('Dice "queso", "panela" y "crema" y no tiene marcado Lácteos.');
  });

  // @ac AC-47.9
  it('el nombre del platillo también pregunta', () => {
    const p = publicado({ nombre: 'Camarones al ajillo', descripcion: 'Con ajo' });
    expect(preguntasDe(p).map((x) => x.alergeno)).toEqual(['mariscos']);
  });

  // @ac AC-47.9
  it('una sola pregunta aunque dos marcas digan lo mismo', () => {
    expect(preguntasDe(publicado({ descripcion: '', alergenos: ['queso_fresco', 'crema'], etiquetas: ['vegano'] }))).toHaveLength(1);
  });

  // La respuesta vale por lo que se enseñó: con otra huella, no se escribe (`useMenu.contestarAlergeno`).
  // @ac AC-47.9 AC-47.11
  it.each<[string, Partial<ReturnType<typeof publicado>>]>([
    ['otra palabra del mismo alérgeno', { descripcion: 'Con huevo cocido' }],
    ['un «Vegano» que puso otra pantalla', { etiquetas: ['vegano'] }],
    ['otro alérgeno por el mismo trozo', { descripcion: 'Con mayonesa y crema', alergenos: ['huevo'] }],
  ])('es otra pregunta: %s', (_, cambio) => {
    const base = cambio.alergenos ? { descripcion: 'Con mayonesa y crema', alergenos: ['lacteos'] } : {};
    const [antes] = preguntasDe(publicado(base));
    const [despues] = preguntasDe(publicado(cambio));
    expect(despues!.huella).not.toBe(antes!.huella);
  });

  // @ac AC-47.9
  it('de un servidor que no manda las respuestas no se pregunta nada: tampoco las guardaría', () => {
    expect(preguntasDe(publicado({ no_lo_lleva: undefined }))).toEqual([]);
  });

  // @ac AC-47.9
  it('«Marcar» sólo añade ese alérgeno; «No lo lleva» sólo guarda la respuesta', () => {
    const p = publicado({ alergenos: ['picor'], etiquetas: ['picante'] });
    const [x] = preguntasDe(p);
    expect(cambiosPorRespuesta(p, x!, true)).toEqual({ alergenos: ['picor', 'huevo'] });
    const no_ = cambiosPorRespuesta(p, x!, false);
    expect(Object.keys(no_)).toEqual(['no_lo_lleva']);
    expect(preguntasDe({ ...p, ...no_ } as typeof p)).toEqual([]);
  });

  // @ac AC-47.11
  it('lo que se contradice con una etiqueta: «Lleva huevo» la quita, «Es vegano» guarda la respuesta', () => {
    const p = publicado({ etiquetas: ['vegano', 'picante'] });
    const [x] = preguntasDe(p);
    expect(loQuePasa(x!, true)).toBe('Dice "mayonesa", pero tiene la etiqueta «Vegano».');
    expect(cambiosPorRespuesta(p, x!, true)).toEqual({ alergenos: ['huevo'], etiquetas: ['picante'] });
    expect(Object.keys(cambiosPorRespuesta(p, x!, false))).toEqual(['no_lo_lleva']);
  });

  // @ac AC-47.11
  it('lo que ya se publicó contradiciéndose también se pregunta, y ninguna salida deja la contradicción', () => {
    const p = publicado({ alergenos: ['huevo'], etiquetas: ['vegano'] });
    const [x, ...mas] = preguntasDe(p);
    expect(mas).toEqual([]);
    // Dice también la palabra: «Es vegano» contesta por ella y la saca de «¿Qué lleva?».
    expect(loQuePasa(x!, true)).toBe('Está marcado Huevo y dice "mayonesa", pero tiene la etiqueta «Vegano».');
    const conOtra = preguntasDe({ ...p, que_lleva: 'huevo' } as typeof p)[0]!;
    expect(conOtra.huella).not.toBe(x!.huella); // si el texto cambió, la respuesta de antes no vale
    expect(loQuePasa(preguntasDe({ ...p, descripcion: 'Con elote' } as typeof p)[0]!, true)).toBe('Está marcado Huevo, pero tiene la etiqueta «Vegano».');
    expect(cambiosPorRespuesta(p, x!, true)).toEqual({ etiquetas: [] });
    const vegano = cambiosPorRespuesta(p, x!, false);
    expect(vegano.alergenos).toEqual([]);
    expect(preguntasDe({ ...p, ...vegano } as typeof p)).toEqual([]);
  });

  // @ac AC-47.6
  it('al contestar se olvidan las respuestas de un trozo que ya no está', () => {
    const p = publicado({ no_lo_lleva: [{ alergeno: 'lacteos', trozo: 'crema' }] });
    expect(cambiosPorRespuesta(p, preguntasDe(p)[0]!, true)).toEqual({ alergenos: ['huevo'], no_lo_lleva: [] });
  });
});

describe('T-4.84 · lo que otra pantalla cambió mientras ésta estaba abierta', () => {
  const abierto = publicado({ alergenos: ['gluten', 'soya'], etiquetas: ['picante'], no_lo_lleva: no('huevo', 'Con mayonesa') });

  // @ac AC-47.5
  it('un alérgeno que marcó otra persona no se borra, y lo que quité y puse sí viaja', () => {
    const hoy = publicado({ ...abierto, alergenos: ['gluten', 'soya', 'cacahuate'] });
    expect(sobreLoDeHoy({ alergenos: ['gluten', 'lacteos'] }, abierto, hoy)).toEqual({
      alergenos: ['gluten', 'cacahuate', 'lacteos'],
    });
  });

  // @ac AC-47.5
  it('uno que otra persona quitó no vuelve; sin cambios de otra persona viaja lo mío tal cual', () => {
    const hoy = publicado({ ...abierto, alergenos: ['gluten'] });
    expect(sobreLoDeHoy({ alergenos: ['gluten', 'soya', 'lacteos'] }, abierto, hoy)).toEqual({ alergenos: ['gluten', 'lacteos'] });
    const mios = { alergenos: ['lacteos', 'gluten'], precio: 5 };
    expect(sobreLoDeHoy(mios, abierto, abierto)).toBe(mios);
  });

  // @ac AC-47.5
  it('una etiqueta que otra persona quitó tampoco vuelve', () => {
    const hoy = publicado({ ...abierto, etiquetas: [] });
    expect(sobreLoDeHoy({ etiquetas: ['picante', 'de_la_casa'] }, abierto, hoy)).toEqual({ etiquetas: ['de_la_casa'] });
  });

  // @ac AC-47.5
  it('la descripción que borro no cuenta como publicada, si la de hoy es la que mandé yo; la de otra persona no se pisa', () => {
    const hoy = publicado({ ...abierto, descripcion: 'Con mayonesa y crema' });
    expect(sobreLoDeHoy({ descripcion: null }, abierto, hoy, new Set(['descripcion']))).toEqual({ descripcion: null });
    expect(sobreLoDeHoy({ descripcion: null }, abierto, hoy)).toBeNull();
  });

  // @ac AC-47.6
  it('las respuestas se juntan igual, y no viaja un campo que no cambié', () => {
    const deOtra = { alergeno: 'lacteos', trozo: 'crema' };
    const hoy = publicado({ ...abierto, no_lo_lleva: [...abierto.no_lo_lleva!, deOtra] });
    const mia = { alergeno: 'pescado', trozo: 'atún' };
    expect(sobreLoDeHoy({ no_lo_lleva: [...abierto.no_lo_lleva!, mia] }, abierto, hoy)).toEqual({
      no_lo_lleva: [...abierto.no_lo_lleva!, deOtra, mia],
    });
    const loMarque = { alergenos: [...abierto.alergenos, 'huevo'], no_lo_lleva: [] };
    expect(sobreLoDeHoy(loMarque, abierto, hoy)).toEqual({ ...loMarque, no_lo_lleva: [deOtra] });
  });

  // @ac AC-47.5 AC-47.6
  it.each<[string, Parameters<typeof sobreLoDeHoy>[0], Partial<typeof abierto>]>([
    ['mi «No lo lleva» era por otro texto', { alergenos: ['gluten'] }, { descripcion: 'Con mayonesa y crema' }],
    ['mi texto nombra lo que la otra quitó', { descripcion: 'Con soya' }, { alergenos: ['gluten'] }],
    ['borro la descripción y el nombre de la otra nombra algo', { descripcion: null }, { nombre: 'Esquites con queso' }],
    ['mi etiqueta choca con lo que la otra marcó', { etiquetas: ['picante', 'vegano'] }, { alergenos: ['gluten', 'soya', 'camaron'] }],
  ])('no se escribe si quedaría publicado algo que nadie vio: %s', (_, mios, deLaOtra) => {
    expect(sobreLoDeHoy(mios, abierto, publicado({ ...abierto, ...deLaOtra }))).toBeNull();
  });

  // @ac AC-47.6
  it('un servidor que ya no manda las respuestas no hace dudar de las que se vieron', () => {
    const hoy = publicado({ ...abierto, no_lo_lleva: undefined, etiquetas: [] });
    expect(sobreLoDeHoy({ nombre: 'Esquites grandes' }, abierto, hoy)).toEqual({ nombre: 'Esquites grandes' });
  });

  // @ac AC-47.5
  it.each<[Parameters<typeof seMezcla>[0], boolean]>([
    [{ precio: 1, categoria_id: null, disponible: false }, false],
    [{ nombre: 'x' }, true],
    [{ descripcion: null }, true],
    [{ alergenos: [] }, true],
    [{ etiquetas: [] }, true],
    [{ no_lo_lleva: [] }, true],
  ])('%j: ¿espera a saber cómo está hoy? %s', (c, espera) => expect(seMezcla(c)).toBe(espera));
});

// ── T-4.82 · «¿Qué lleva?» ────────────────────────────────────────────────────────────────────────────

/** Un platillo recién abierto con ese renglón, ya revisado: con las marcas que pone el panel. */
const conRenglon = (queLleva: string, parche: Partial<Marcas> = {}, textos = ['Mole']) => revisar(marcas({ queLleva, ...parche }), textos);
const quitar = (m: Marcas, alergeno: string, textos = ['Mole']) =>
  revisar(cambiarAlergenos(m, m.alergenos.filter((a) => a !== alergeno), textos), textos);

describe('T-4.82 · lo que se escribe en «¿Qué lleva?» entra en las reglas 1 a 9', () => {
  // @ac AC-47.15 AC-47.5
  it('«almendra» marca Nueces y frutos secos, y «cacahuate», Cacahuate; el chocolate no marca nada', () => {
    const m = conRenglon('almendra, cacahuate, ajonjolí, chocolate');
    expect(m.alergenos).toEqual(['frutos_secos', 'cacahuate', 'ajonjoli']);
    expect(porQue(m.puestas[0]!)).toBe('Marcamos Nueces y frutos secos porque escribiste "almendra"');
    expect(conRenglon('chocolate').alergenos).toEqual([]);
  });

  // @ac AC-47.5
  it('la marca del panel se va al borrar la palabra del renglón, y no si la dice también la descripción', () => {
    const m = conRenglon('almendra, soya');
    expect(revisar({ ...m, queLleva: 'almendra' }, ['Mole']).alergenos).toEqual(['frutos_secos']);
    const dos = conRenglon('soya', {}, ['Mole', 'con soya']);
    expect(revisar({ ...dos, queLleva: '' }, ['Mole', 'con soya']).alergenos).toEqual(['soya']);
  });

  // @ac AC-47.9
  it('lo publicado que lo dice ahí y no está marcado se pregunta', () => {
    const p = publicado({ descripcion: 'Con pato', que_lleva: 'almendra, chocolate' });
    expect(preguntasDe(p).map((x) => [x.alergeno, x.palabras])).toEqual([['frutos_secos', ['almendra']]]);
  });

  // @ac AC-47.5
  it('sin lugar para otra marca, también cuenta lo del renglón', () => {
    const treinta = Array.from({ length: 30 }, (_, i) => `cosa_${'abcdefghijklmnopqrstuvwxyzñáéíóú'[i]}`);
    expect(sinLugar(marcas({ alergenos: treinta, queLleva: 'soya' }), ['Mole'])).toMatch(/falta marcar Soya/);
  });
});

// «Dejarla escrita»: Calvin, 26 de diciembre de 2026 (B43).
describe('T-4.82 · «No lo lleva» quita del renglón sólo lo que es exactamente la palabra (regla 7)', () => {
  // @ac AC-47.6
  it.each<[escrito: string, alergeno: string, queda: string]>([
    ['almendra, soya', 'soya', 'almendra'],
    ['soya, almendra', 'soya', 'almendra'],
    ['almendra, soya, chocolate', 'soya', 'almendra, chocolate'],
    ['soya', 'soya', ''],
    ['soya, tofu, almendra', 'soya', 'almendra'],
    ['Almendra · soya · chocolate', 'soya', 'Almendra · chocolate'],
    ['Almendra • soya • chocolate', 'soya', 'Almendra • chocolate'],
    ['crema, almendra', 'lacteos', 'almendra'],
    ['CREMAS, Almendra', 'lacteos', 'Almendra'],
    ['quesito, almendra', 'lacteos', 'almendra'],
    ['queso panela, chile', 'lacteos', 'chile'],
    ['pan (trigo), sal', 'gluten', 'sal'],
    ['pan (trigo, centeno), sal', 'gluten', 'sal'],
    ['1) queso, 2) nuez', 'lacteos', '2) nuez'],
    ['mole [almendra, cacahuate], ajo', 'cacahuate', 'mole [almendra], ajo'],
    ['Almendra. Soya. Chocolate.', 'soya', 'Almendra. Chocolate.'],
    ['almendra\nsoya\nchocolate', 'soya', 'almendra\nchocolate'],
    ['almendra, cacahuate y ajonjolí', 'cacahuate', 'almendra, ajonjolí'],
    ['almendra, ajonjolí y cacahuate', 'cacahuate', 'almendra, ajonjolí'],
    ['almendra y cacahuate', 'frutos_secos', 'cacahuate'],
    ['cebolla, soya y miel', 'soya', 'cebolla, miel'],
    ['almendra, cacahuate, ajonjolí y chocolate', 'ajonjoli', 'almendra, cacahuate, chocolate'],
  ])('«%s» sin %s queda «%s»', (escrito, alergeno, queda) => {
    const m = quitar(conRenglon(escrito), alergeno);
    expect(m.queLleva).toBe(queda);
    expect(m.alergenos).not.toContain(alergeno);
    // Nada de lo que se fue se vuelve a marcar, ni queda su respuesta: si se escribe otra vez, se marca otra vez.
    expect(m.noLoLleva).toEqual([]);
    expect(revisar({ ...m, queLleva: escrito }, ['Mole']).alergenos).toContain(alergeno);
  });

  // @ac AC-47.6
  it.each<[escrito: string, alergeno: string, queda: string, trozo: string]>([
    ['crema de kiwi, almendra', 'lacteos', 'crema de kiwi, almendra', 'crema de kiwi'],
    ['queso vegano, nuez de la India', 'lacteos', 'queso vegano, nuez de la India', 'queso vegano'],
    ['nuez de la India, sal', 'frutos_secos', 'nuez de la India, sal', 'nuez de la India'],
    ['cebolla, salsa de soya y miel', 'soya', 'cebolla, salsa de soya y miel', 'salsa de soya y miel'],
    ['kiwi & soya, sal', 'soya', 'kiwi & soya, sal', 'kiwi & soya'],
    ['queso (opcional), chile', 'lacteos', 'queso (opcional), chile', 'queso (opcional)'],
    ['crema (de kiwi), almendra', 'lacteos', 'crema (de kiwi), almendra', 'crema (de kiwi)'],
    ['mantequilla (sin sal) y nuez', 'lacteos', 'mantequilla (sin sal) y nuez', 'mantequilla (sin sal) y nuez'],
    // Lo que se va cambia el trozo de lo que se queda, y la respuesta va con él
    ['pan (trigo y huevo), sal', 'gluten', 'pan (huevo), sal', 'pan (huevo)'],
    ['crema de kiwi y queso, sal', 'lacteos', 'crema de kiwi, sal', 'crema de kiwi'],
    ['queso y crema de kiwi, sal', 'lacteos', 'crema de kiwi, sal', 'crema de kiwi'],
    ['1) «queso», 2) crema de kiwi', 'lacteos', '2) crema de kiwi', '2) crema de kiwi'],
  ])('«%s» sin %s queda «%s», y por «%s» no se vuelve a preguntar', (escrito, alergeno, queda, trozo) => {
    const textos = ['Mole', 'Con pato'];
    const m = quitar(conRenglon(escrito, {}, textos), alergeno, textos);
    expect(m.queLleva).toBe(queda);
    expect(m.alergenos).not.toContain(alergeno);
    expect(m.noLoLleva).toEqual([{ alergeno, trozo }]);
    // Guardado y vuelto a abrir, igual; con «Es vegano» o «Es sin gluten» sobre una marca del dueño, también.
    const abierto = marcas({ alergenos: m.alergenos, noLoLleva: m.noLoLleva, queLleva: queda });
    expect(revisar(abierto, textos)).toBe(abierto);
    expect(quedaLaEtiqueta(marcas({ alergenos: [alergeno, ...m.alergenos], queLleva: escrito }), alergeno, textos)).toMatchObject({ queLleva: queda, noLoLleva: m.noLoLleva });
    // Si cambia lo que decía, se pregunta otra vez.
    expect(revisar({ ...m, queLleva: queda.replace(trozo, `${trozo} de mamey`) }, textos).alergenos).toContain(alergeno);
  });

  // @ac AC-47.6
  it('contestar por otro alérgeno no olvida la respuesta de lo que se queda', () => {
    const sinHuevo = quitar(conRenglon('mayonesa vegana y crema, sal'), 'huevo');
    expect(sinHuevo).toMatchObject({ queLleva: 'mayonesa vegana y crema, sal', alergenos: ['lacteos'] });
    expect(quitar(sinHuevo, 'lacteos')).toMatchObject({ queLleva: 'mayonesa vegana, sal', alergenos: [], noLoLleva: no('huevo', 'mayonesa vegana') });
    // Y lo que sólo se quedaba por lo que traía dentro se va cuando eso se va.
    const sinGluten = quitar(conRenglon('pan (trigo y huevo), sal'), 'gluten');
    expect(quitar(sinGluten, 'huevo')).toMatchObject({ queLleva: 'sal', alergenos: [], noLoLleva: [] });
  });

  // @ac AC-47.6
  it('la respuesta no pasa a algo que nadie contestó, aunque quede en el mismo trozo', () => {
    const m = marcas({ alergenos: ['ajonjoli'], noLoLleva: no('lacteos', 'crema de kiwi y ajonjolí'), queLleva: 'crema de kiwi y ajonjolí, queso vegano' });
    const sin = cambiarAlergenos(m, [], ['Mole']);
    expect(sin).toMatchObject({ queLleva: 'crema de kiwi, queso vegano', noLoLleva: no('lacteos', 'crema de kiwi') });
    expect(revisar(sin, ['Mole']).puestas).toEqual([{ alergeno: 'lacteos', palabras: ['queso'] }]);
    // «;» no corta un trozo: al irse el ajonjolí, la crema contestada y el queso que nadie contestó quedan en el mismo.
    const juntas = { ...m, noLoLleva: no('lacteos', 'crema de kiwi; ajonjolí'), queLleva: 'crema de kiwi; ajonjolí, queso vegano' };
    const mezcla = cambiarAlergenos(juntas, [], ['Mole']);
    expect(mezcla).toMatchObject({ queLleva: 'crema de kiwi; queso vegano', noLoLleva: [] });
    expect(revisar(mezcla, ['Mole']).puestas).toEqual([{ alergeno: 'lacteos', palabras: ['crema', 'queso'] }]);
    // Tampoco si la descripción ya decía ese trozo sin contestar.
    const solo = { ...m, queLleva: 'crema de kiwi y ajonjolí' };
    expect(cambiarAlergenos(solo, [], ['Mole']).noLoLleva).toEqual(no('lacteos', 'crema de kiwi'));
    const textos = ['Mole', 'crema de kiwi'];
    expect(revisar(cambiarAlergenos(solo, [], textos), textos).puestas).toEqual([{ alergeno: 'lacteos', palabras: ['crema'] }]);
  });

  // Al irse el pan, el 2 queda junto al punto y se lee como el número de una lista: ya no hay una cosa por cada una que se quedó.
  // @ac AC-47.6
  it('si lo que queda se lee de otra forma, ninguna respuesta cambia de lugar: se pregunta', () => {
    const m = conRenglon('2 y pan. crema de kiwi, queso vegano', { noLoLleva: no('lacteos', 'crema de kiwi') });
    expect(m.puestas).toEqual([{ alergeno: 'gluten', palabras: ['pan'] }, { alergeno: 'lacteos', palabras: ['queso'] }]);
    const sinPan = quitar(m, 'gluten');
    expect(sinPan).toMatchObject({ queLleva: '2. crema de kiwi, queso vegano', alergenos: ['lacteos'], noLoLleva: no('lacteos', 'crema de kiwi') });
    expect(sinPan.puestas).toEqual([{ alergeno: 'lacteos', palabras: ['queso'] }]);
  });

  // @ac AC-47.11
  it('«Es vegano» con «queso vegano» escrito: se quedan el texto y la etiqueta, y no vuelve a pedir que escoja', () => {
    const p = publicado({ que_lleva: 'queso vegano, nuez', descripcion: 'Con pato', alergenos: ['lacteos', 'frutos_secos'], etiquetas: ['vegano'] });
    const [x, ...mas] = preguntasDe(p);
    expect(mas).toEqual([]);
    const cambios = cambiosPorRespuesta(p, x!, false);
    expect(cambios).toEqual({ alergenos: ['frutos_secos'], no_lo_lleva: [{ alergeno: 'lacteos', trozo: 'queso vegano' }] });
    expect(preguntasDe({ ...p, ...cambios } as typeof p)).toEqual([]);
  });

  // @ac AC-47.6
  it('«mazapán» sin cacahuate se queda, con Nueces marcado y sin volver a preguntar; sin los dos, se va', () => {
    const sinCacahuate = quitar(conRenglon('mazapán, chocolate'), 'cacahuate');
    expect(sinCacahuate).toMatchObject({ queLleva: 'mazapán, chocolate', alergenos: ['frutos_secos'] });
    expect(sinCacahuate.noLoLleva).toEqual([{ alergeno: 'cacahuate', trozo: 'mazapán' }]);
    expect(quitar(sinCacahuate, 'frutos_secos')).toMatchObject({ queLleva: 'chocolate', alergenos: [], noLoLleva: [] });
  });

  // @ac AC-47.6
  it('en la descripción no se toca nada: ahí sólo queda la respuesta', () => {
    const textos = ['Mole', 'Con soya, arroz'];
    const m = quitar(conRenglon('soya, almendra', {}, textos), 'soya', textos);
    expect(m).toMatchObject({ queLleva: 'almendra', alergenos: ['frutos_secos'], noLoLleva: [{ alergeno: 'soya', trozo: 'Con soya' }] });
  });

  // @ac AC-47.6
  it('la misma palabra en la descripción y en el renglón: una respuesta, y escribirla otra vez en el renglón la marca', () => {
    const textos = ['Mole', 'crema, elote'];
    const m = quitar(conRenglon('crema, chocolate', {}, textos), 'lacteos', textos);
    expect(m).toMatchObject({ queLleva: 'chocolate', alergenos: [], noLoLleva: [{ alergeno: 'lacteos', trozo: 'crema' }] });
    // Lo escribió en «¿Qué lleva?» después de decir que no: ante la duda, se marca.
    expect(revisar({ ...m, queLleva: 'chocolate, crema' }, textos)).toMatchObject({ alergenos: ['lacteos'], noLoLleva: [] });
    // Un cambio en otra parte del renglón no vuelve a preguntar por la descripción.
    expect(revisar({ ...m, queLleva: 'chocolate, miel' }, textos)).toMatchObject({ alergenos: [], noLoLleva: m.noLoLleva });
  });

  // @ac AC-47.5 AC-47.6
  it('la respuesta de antes no vale por una marca que puso el panel y que ya se va', () => {
    const textos = ['Mole', 'mayonesa'];
    const abierto = marcas({ noLoLleva: no('huevo', 'mayonesa') });
    const porOtraPalabra = revisar({ ...abierto, queLleva: 'huevo' }, textos);
    expect(porOtraPalabra.alergenos).toEqual(['huevo']);
    // Escribió «mayonesa» en el renglón después de decir que no la lleva: se marca, aunque la palabra de antes ya no esté.
    expect(revisar({ ...porOtraPalabra, queLleva: 'mayonesa, sal' }, ['Mole'])).toMatchObject({ alergenos: ['huevo'], noLoLleva: [] });
  });

  // @ac AC-47.6
  it('quitar una de dos marcas de la misma opción no saca nada: sigue marcado', () => {
    const m = conRenglon('queso, almendra', { alergenos: ['queso_fresco', 'crema'] });
    expect(quitar(m, 'crema').queLleva).toBe('queso, almendra');
  });

  // @ac AC-47.6
  it('lo que el renglón niega o exceptúa no se saca: no lo nombraba', () => {
    expect(quitar(conRenglon('sin soya, tofu'), 'soya').queLleva).toBe('sin soya');
    expect(quitar(conRenglon('leche de coco, queso'), 'lacteos').queLleva).toBe('leche de coco');
  });

  // @ac AC-47.6
  it('lo que acaba de escribirse y nadie ha visto no se borra por guardar: se marca', () => {
    const m = marcas({ queLleva: 'crema', noLoLleva: no('lacteos', 'crema') });
    expect(cambiarAlergenos(m, [], ['Mole', 'crema'], []).queLleva).toBe('crema');
    // Ni al quitar otra cosa: esa crema todavía no la ha visto nadie.
    const conSoya = { ...m, queLleva: 'crema, soya', alergenos: ['soya'] };
    expect(cambiarAlergenos(conSoya, [], ['Mole', 'crema']).queLleva).toBe('crema');
  });

  // Se fue del renglón, y con él su respuesta (regla 8): si después aparece en la descripción, nadie lo ha contestado.
  // @ac AC-47.6
  it('una respuesta del renglón no vale después para la descripción', () => {
    const m = cambiarAlergenos(conRenglon('mayonesa', {}, ['Mole', '']), [], ['Mole', '']); // sin `revisar`: así queda al tocar
    expect(m).toMatchObject({ queLleva: '', alergenos: [], noLoLleva: [] });
    expect(revisar(m, ['Mole', 'mayonesa']).alergenos).toEqual(['huevo']);
    // Lo mismo con «Es vegano»; y si la descripción ya la traía, la respuesta sí vale.
    expect(quedaLaEtiqueta(conRenglon('mayonesa', {}, ['Mole', '']), 'huevo', ['Mole', '']).noLoLleva).toEqual([]);
    const enLosDos = quitar(conRenglon('mayonesa', {}, ['Mole', 'mayonesa']), 'huevo', ['Mole', 'mayonesa']);
    expect(revisar(enLosDos, ['Mole', 'mayonesa']).alergenos).toEqual([]);
  });

  // @ac AC-47.6
  it('un aviso contesta sólo por las palabras que enseñaba: si ya son otras, primero las enseña', () => {
    const visto = conRenglon('almendra, chocolate');
    const leido = ['Mole', visto.queLleva];
    const contesta = (m: Marcas, textos = ['Mole'], antes = leido) => siDiceLoMismo(m, 'frutos_secos', textos, antes, (x) => quitar(x, 'frutos_secos', textos));
    expect(contesta(visto)).toMatchObject({ queLleva: 'chocolate', alergenos: [] });
    // Escribió «, nuez» y tocó sin que el campo perdiera el foco.
    const conNuez = contesta({ ...visto, queLleva: 'almendra, chocolate, nuez' });
    expect(conNuez).toMatchObject({ queLleva: 'almendra, chocolate, nuez', alergenos: ['frutos_secos'], noLoLleva: [] });
    expect(conNuez.puestas).toEqual([{ alergeno: 'frutos_secos', palabras: ['almendra', 'nuez'] }]);
    expect(contesta(conNuez, ['Mole'], ['Mole', conNuez.queLleva])).toMatchObject({ queLleva: 'chocolate', alergenos: [] });
    // De una marca del dueño no hay palabras del panel con que comparar: valen las del texto que se leyó.
    const suya = { ...conNuez, puestas: [] };
    expect(contesta(suya)).toMatchObject({ queLleva: suya.queLleva, alergenos: ['frutos_secos'], puestas: [] });
    expect(contesta(suya, ['Mole'], ['Mole', suya.queLleva])).toMatchObject({ queLleva: 'chocolate', alergenos: [] });
    // También si la palabra nueva está en la descripción, y si ya no queda ninguna.
    expect(contesta(visto, ['Mole', 'Con nuez']).puestas[0]!.palabras).toEqual(['nuez', 'almendra']);
    expect(contesta({ ...visto, queLleva: 'chocolate' })).toMatchObject({ queLleva: 'chocolate', alergenos: [], puestas: [], noLoLleva: [] });
    // Las mismas palabras, pero una ya estaba contestada y su trozo cambió: el aviso sólo enseñaba la otra.
    const [antes, despues] = [['Mole', 'mayonesa de chile'], ['Mole', 'mayonesa de ajo']];
    const contestada = conRenglon('huevo', { noLoLleva: [{ alergeno: 'huevo', trozo: 'mayonesa de chile' }] }, antes);
    expect(contestada.puestas).toEqual([{ alergeno: 'huevo', palabras: ['huevo'] }]);
    const primero = siDiceLoMismo(contestada, 'huevo', despues, [...antes, 'huevo'], (x) => quitar(x, 'huevo', despues));
    expect(primero).toMatchObject({ queLleva: 'huevo', noLoLleva: [], puestas: [{ alergeno: 'huevo', palabras: ['mayonesa', 'huevo'] }] });
    // Otra cosa que se escribió no la detiene, y se marca a la vez.
    expect(contesta({ ...visto, queLleva: 'almendra, soya' })).toMatchObject({ queLleva: 'soya', alergenos: ['soya'] });
  });

  // @ac AC-47.11
  it('«Es vegano» también saca la palabra del renglón', () => {
    const m = quedaLaEtiqueta(conRenglon('crema, chocolate'), 'lacteos', ['Mole']);
    expect(m).toMatchObject({ queLleva: 'chocolate', alergenos: [] });
  });

  // @ac AC-47.9
  it('en lo ya publicado, «No lo lleva» manda el renglón sin esa cosa; «Marcar» no lo toca', () => {
    const p = publicado({ descripcion: 'Con pato', que_lleva: 'almendra, soya', alergenos: ['frutos_secos'] });
    const [x] = preguntasDe(p);
    expect(cambiosPorRespuesta(p, x!, false)).toEqual({ que_lleva: 'almendra' });
    expect(cambiosPorRespuesta(p, x!, true)).toEqual({ alergenos: ['frutos_secos', 'soya'] });
    const solo = publicado({ descripcion: 'Con pato', que_lleva: 'soya' });
    expect(cambiosPorRespuesta(solo, preguntasDe(solo)[0]!, false)).toEqual({ que_lleva: null });
  });
});

describe('T-4.82 · guardar el renglón', () => {
  const abierto = publicado({ descripcion: 'Con pato', que_lleva: 'almendra', alergenos: ['frutos_secos'] });

  // @ac AC-47.15
  it('sólo viaja si cambió, y borrarlo manda un nulo', () => {
    const completo = { ...abierto, categoria_id: null, precio: 85, descripcion: 'Con pato', no_lo_lleva: [] };
    const platillo = { ...platilloDe(1, { precio: 85, categoria_id: null }), ...abierto };
    const manda = (que_lleva: string | null, de = platillo) => loQueCambio({ ...completo, que_lleva }, de);
    expect(manda('almendra')).toEqual({});
    expect(manda('almendra, chocolate')).toEqual({ que_lleva: 'almendra, chocolate' });
    expect(manda(null)).toEqual({ que_lleva: null });
    // La carta que cargó una versión anterior no lo trae: sin nada escrito, no viaja nada.
    expect(manda(null, { ...platillo, que_lleva: undefined })).toEqual({});
  });

  // @ac AC-47.15 AC-47.5
  it('cambiarlo espera a saber cómo está hoy el platillo', () => expect(seMezcla({ que_lleva: null })).toBe(true));

  // @ac AC-47.15 AC-47.5
  it('lo que escribió otra pantalla en el renglón no se borra: si las dos lo cambiaron, no se guarda', () => {
    const hoy = publicado({ ...abierto, que_lleva: 'almendra, cacahuate', alergenos: ['frutos_secos', 'cacahuate'] });
    expect(sobreLoDeHoy({ que_lleva: 'almendra, chocolate' }, abierto, hoy)).toBeNull();
    // Escribieron lo mismo, o aquí no se tocó: no hay nada que perder.
    expect(sobreLoDeHoy({ que_lleva: 'almendra, cacahuate' }, abierto, hoy)).toEqual({ que_lleva: 'almendra, cacahuate' });
    expect(sobreLoDeHoy({ etiquetas: ['de_la_casa'] }, abierto, hoy)).toEqual({ etiquetas: ['de_la_casa'] });
  });

  // @ac AC-47.15 AC-47.5
  it('mi renglón no se publica sin la marca que la otra quitó, ni mi «No lo lleva» sobre lo que ella escribió ahí', () => {
    const sinMarca = publicado({ ...abierto, que_lleva: 'almendra', alergenos: [] });
    expect(sobreLoDeHoy({ que_lleva: 'almendra, chocolate' }, abierto, sinMarca)).toBeNull();
    const base = publicado({ descripcion: 'crema', alergenos: ['lacteos'] });
    const loEscribio = publicado({ ...base, que_lleva: 'crema' });
    const digoQueNo = { alergenos: [], no_lo_lleva: no('lacteos', 'crema') };
    expect(sobreLoDeHoy(digoQueNo, base, loEscribio)).toBeNull();
  });
});

describe('T-4.82 · el panel compara los textos como los guarda el servidor', () => {
  // @ac AC-47.15
  it.each(TEXTOS)('$escrito', ({ escrito, nombre, texto }) => {
    expect(textoGuardado(escrito)).toBe(texto);
    expect(textoGuardado(texto)).toBe(texto);
    if (nombre !== null) expect(nombreGuardado(escrito)).toBe(nombre);
    expect(quedaIgual('que_lleva', escrito, texto)).toBe(true);
  });

  // @ac AC-47.15
  it.each([
    ['partida por un carácter que se quita', 'que\u0007so', 'queso', ['lacteos']],
    ['pegada de una tabla', 'queso\tpan', 'queso pan', ['lacteos', 'gluten']],
    ['negada con un tabulador', 'sin\tqueso', 'sin queso', []],
    ['dos palabras que juntas dirían otra cosa', 'que so', 'que so', []],
  ])('busca en el texto que se va a guardar, nunca en el que se tecleó: %s', (_caso, escrito, guardado, alergenos) => {
    const vacias = { alergenos: [], puestas: [], noLoLleva: [], queLleva: '' };
    for (const textos of [[escrito, ''], ['Mole', escrito]]) expect(revisar(vacias, textos).alergenos).toEqual(alergenos);
    expect(revisar({ ...vacias, queLleva: escrito }, ['Mole', ''])).toMatchObject({ alergenos, queLleva: guardado });
  });

  // @ac AC-47.15
  it('«No lo lleva» saca del renglón la palabra que se va a guardar, también si el cursor seguía ahí', () => {
    const escrito = { alergenos: ['lacteos'], puestas: [], noLoLleva: [], queLleva: 'pato, que\u0007so' };
    const m = cambiarAlergenos(escrito, [], ['Mole', '']);
    expect([m.queLleva, m.alergenos]).toEqual(['pato', []]);
  });

  // @ac AC-47.15
  it('vacío, nulo y ausente son lo mismo, y el precio se compara como número', () => {
    expect(quedaIgual('que_lleva', null, undefined)).toBe(true);
    expect(quedaIgual('descripcion', '\u200b', null)).toBe(true);
    expect(quedaIgual('nombre', 'Mole  negro', 'Mole negro')).toBe(true);
    // En la descripción, los espacios de en medio son de quien escribe.
    expect(quedaIgual('descripcion', 'Mole  negro', 'Mole negro')).toBe(false);
    expect(quedaIgual('precio', '120.00' as unknown as number, 120)).toBe(true);
    expect(quedaIgual('precio', 120, 120.5)).toBe(false);
  });
});
