// T-4.84: qué marca, qué pregunta y qué recuerda el panel (Spec 009, reglas 5 a 9). Qué palabras nombran un alérgeno se prueba
// en `compartido/alergenos/texto.test.ts`; aquí sólo se usan las que no admiten duda.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { EXCEPCIONES, PALABRAS } from '../../compartido/alergenos/lista';
import openapi from '../../mocks/openapi.json';
import {
  cambiarAlergenos,
  cambiosPorRespuesta,
  contestar,
  contradicciones,
  loQuePasa,
  MAXIMO_DE_RESPUESTAS,
  mismasRespuestas,
  noLoLleva,
  porQue,
  porQueChoca,
  preguntasDe,
  quedaElAlergeno,
  quedaLaEtiqueta,
  respuestasPorGuardar,
  revisar,
  seMezcla,
  siLoLleva,
  sinLugar,
  sinResolver,
  sobreLoDeHoy,
  type Marcas,
  type Respuesta,
} from './loEscrito';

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
    ['un guion de corte que no se ve', 'Elote, mayo\u00adnesa de chile pasilla'],
  ])('no vuelve a preguntar con %s', (_, texto) => expect(pregunta(texto, vegana)).toEqual([]));

  // @ac AC-47.6
  it.each([
    ['el trozo cambia', 'Elote, mayonesa de la casa'],
    ['el trozo crece', 'Elote, mayonesa de chile pasilla con ajo'],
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
    expect(loQuePasa(x!, true)).toBe('Está marcado Huevo, pero tiene la etiqueta «Vegano».');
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
  it('la descripción que borro no cuenta como publicada, aunque la otra pantalla la haya cambiado', () => {
    const hoy = publicado({ ...abierto, descripcion: 'Con mayonesa y crema' });
    expect(sobreLoDeHoy({ descripcion: null }, abierto, hoy)).toEqual({ descripcion: null });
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
