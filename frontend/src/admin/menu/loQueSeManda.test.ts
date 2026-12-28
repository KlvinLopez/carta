// T-4.82: qué se manda al guardar, sobre todo cuando un guardado de antes no contestó. Con la pantalla entera, en
// `admin-menu-respuesta-perdida.test.tsx`; con miles de secuencias, en `alergenos-al-azar.test.ts`.
import { describe, expect, it } from 'vitest';

import { platilloDe } from '../../mocks/servicioMenuSimulado';
import { cosasDeLista, type Completo } from './loEscrito';
import { loQueSeManda, type Envio } from './loQueSeManda';
import type { CambiosPlatillo, Platillo } from './tipos';

const MOLE = platilloDe(1, { nombre: 'Mole', descripcion: 'Con pato', precio: 100, alergenos: ['ajonjoli'] });
const completoDe = (p: Platillo, parche: Partial<Completo> = {}): Completo => ({
  nombre: p.nombre,
  descripcion: p.descripcion ?? null,
  que_lleva: p.que_lleva ?? null,
  precio: Number(p.precio),
  categoria_id: p.categoria_id ?? null,
  alergenos: p.alergenos,
  etiquetas: p.etiquetas,
  no_lo_lleva: p.no_lo_lleva ?? [],
  ...parche,
});
const NADA = new Set<string>();
const duda = (abierto: Platillo, cambios: CambiosPlatillo, suyo: string[] = []): Envio => ({ abierto, cambios, suyo: new Set(suyo) });
const cambiosDe = (...a: Parameters<typeof loQueSeManda>) => loQueSeManda(...a)?.cambios;

describe('T-4.82 · un campo entero en duda', () => {
  // @ac AC-47.5
  it('de esta misma hoja sale otra vez, aunque se haya regresado y aunque otra persona lo haya cambiado', () => {
    const dudas = [duda(MOLE, { precio: 120 })];
    for (const precio of [100, 120, 130]) {
      expect(cambiosDe(completoDe(MOLE), MOLE, NADA, dudas, { ...MOLE, precio })).toEqual({ precio: 100 });
    }
  });

  // @ac AC-47.5
  it('de una hoja que ya se cerró, sólo si nadie más lo ha cambiado desde entonces', () => {
    const dudas = [duda({ ...MOLE }, { precio: 120 })];
    const manda = (precio: number) => cambiosDe(completoDe(MOLE), MOLE, NADA, dudas, { ...MOLE, precio });
    expect(manda(120)).toEqual({ precio: 100 }); // se aplicó
    expect(manda(100)).toEqual({ precio: 100 }); // no se ha aplicado: puede entrar después
    expect(manda(130)).toEqual({}); // lo puso otra persona
  });

  // @ac AC-47.9
  it('«¿Qué lleva?» no viaja a un servidor que ya no lo conoce: rechazaría también lo demás', () => {
    const anterior = { ...MOLE, precio: 100 };
    delete anterior.que_lleva;
    const dudas = [duda(MOLE, { que_lleva: 'chile ancho' })];
    expect(cambiosDe(completoDe(MOLE, { precio: 110 }), MOLE, NADA, dudas, anterior)).toEqual({ precio: 110 });
    // Si el dueño lo dejó escrito, sí: el servidor dice que ésas no quedaron.
    expect(cambiosDe(completoDe(MOLE, { que_lleva: 'chile ancho' }), MOLE, NADA, dudas, anterior)).toEqual({ que_lleva: 'chile ancho' });
  });
});

describe('T-4.82 · las listas en duda', () => {
  // @ac AC-47.9
  it('las respuestas no viajan a un servidor que no las conocía al abrir', () => {
    const anterior = { ...MOLE };
    delete anterior.no_lo_lleva;
    const dudas = [duda(anterior, { alergenos: [] }, ['alergenos ajonjoli'])];
    expect(cambiosDe(completoDe(anterior), anterior, NADA, dudas, { ...anterior, alergenos: [] })).toEqual({ alergenos: ['ajonjoli'] });
    // Tampoco la que se acaba de dar.
    const respuesta = { alergeno: 'huevo', trozo: 'mayonesa' };
    const puesto = new Set(cosasDeLista({ no_lo_lleva: [respuesta] }, 'no_lo_lleva'));
    expect(cambiosDe(completoDe(anterior, { precio: 110, no_lo_lleva: [respuesta] }), anterior, puesto, [], anterior)).toEqual({ precio: 110 });
  });

  // @ac AC-47.9
  it('ni, si dejó de conocerlas con la hoja abierta, la que se quitó y se volvió a dar: vale lo que se vio', () => {
    const respuesta = { alergeno: 'huevo', trozo: 'Con pato' };
    const abierto = { ...MOLE, no_lo_lleva: [respuesta] };
    const puesto = new Set(cosasDeLista(abierto, 'no_lo_lleva'));
    expect(cambiosDe(completoDe(abierto), abierto, puesto, [], abierto)).toEqual({});
    const anterior: Platillo = { ...abierto };
    delete anterior.no_lo_lleva;
    expect(cambiosDe(completoDe(abierto), abierto, puesto, [], anterior)).toEqual({});
  });

  // @ac AC-47.5
  it('lo que un envío llevaba de otra pantalla no pasa a ser de ésta', () => {
    // Se mandó `lacteos` y con ella `huevo`, que había puesto la otra; después la otra quitó `huevo`.
    const dudas = [duda(MOLE, { alergenos: ['ajonjoli', 'huevo', 'lacteos'] }, ['alergenos lacteos'])];
    const hoy = { ...MOLE, alergenos: ['ajonjoli', 'lacteos'] };
    expect(cambiosDe(completoDe(MOLE, { alergenos: ['ajonjoli', 'lacteos'] }), MOLE, NADA, dudas, hoy)).toEqual({ alergenos: ['ajonjoli', 'lacteos'] });
    // Y si la vuelve a poner, se queda.
    const conHuevo = { ...hoy, alergenos: ['ajonjoli', 'lacteos', 'huevo'] };
    expect(cambiosDe(completoDe(MOLE), MOLE, NADA, dudas, conHuevo)).toEqual({ alergenos: ['ajonjoli', 'huevo'] });
  });

  // @ac AC-47.5
  it('de una hoja que ya se cerró, lo que puso se queda, y lo que no quitó no vuelve si otra persona lo quitó después', () => {
    const dudas = [duda({ ...MOLE }, { alergenos: ['ajonjoli', 'lacteos'] }, ['alergenos lacteos'])];
    expect(cambiosDe(completoDe(MOLE), MOLE, NADA, dudas, { ...MOLE, alergenos: ['lacteos'] })).toEqual({});
  });

  describe('el envío de una hoja cerrada puede entrar después de éste', () => {
    const respuesta = { alergeno: 'huevo', trozo: 'Con pato' };
    /** Se cambia sólo el precio, con un envío de una hoja cerrada en el aire. */
    const conEnElAire = (cambios: CambiosPlatillo, abierto: Platillo, deHoy = abierto) =>
      cambiosDe(completoDe(abierto, { precio: 110 }), abierto, NADA, [duda({ ...abierto }, cambios)], deHoy);

    // @ac AC-47.5 AC-47.11
    it('lo que tranquiliza sale otra vez como está, para que no reviva', () => {
      expect(conEnElAire({ etiquetas: ['vegano'] }, MOLE)).toEqual({ precio: 110, etiquetas: [] });
      expect(conEnElAire({ no_lo_lleva: [respuesta] }, MOLE)).toEqual({ precio: 110, no_lo_lleva: [] });
    });

    // @ac AC-47.5
    it('un alérgeno que se llevaría, también; que añada uno o se lleve una etiqueta es el lado seguro', () => {
      expect(conEnElAire({ alergenos: [] }, MOLE)).toEqual({ precio: 110, alergenos: ['ajonjoli'] });
      expect(conEnElAire({ alergenos: ['ajonjoli', 'huevo'] }, MOLE)).toEqual({ precio: 110 });
      expect(conEnElAire({ etiquetas: [] }, { ...MOLE, etiquetas: ['picante'] })).toEqual({ precio: 110 });
    });

    // @ac AC-47.5
    it('y un texto que otra persona cambió va como ella lo dejó: el de antes traería palabras sin marcar', () => {
      const hoy = { ...MOLE, que_lleva: 'chile pasilla' };
      expect(conEnElAire({ que_lleva: 'mayonesa' }, MOLE, hoy)).toEqual({ precio: 110, que_lleva: 'chile pasilla' });
      // Si es el que mandó esta persona, vale lo que enseña la hoja.
      expect(conEnElAire({ que_lleva: 'chile pasilla' }, MOLE, hoy)).toEqual({ precio: 110, que_lleva: null });
    });
  });

  describe('algo que hay hoy, no estaba al abrir y la hoja no enseña', () => {
    const hoy = (parche: Partial<Platillo> = {}): Platillo => ({ ...MOLE, alergenos: ['ajonjoli', 'huevo'], ...parche });
    const conHuevo = (abierto: Platillo, cambios: CambiosPlatillo = {}) =>
      duda(abierto, { ...cambios, alergenos: ['ajonjoli', 'huevo'] }, ['alergenos huevo']);
    /** La hoja tal como se abrió: huevo no está en ella. */
    const queda = (dudas: Envio[], deHoy = hoy(), puesto = NADA) => loQueSeManda(completoDe(MOLE), MOLE, puesto, dudas, deHoy);

    // @ac AC-47.5
    it('sale sólo si lo mandó esta hoja y todo ese envío está hoy en la base', () => {
      expect(queda([conHuevo(MOLE)])?.cambios).toEqual({ alergenos: ['ajonjoli'] });
      expect(queda([conHuevo(MOLE, { precio: 120, descripcion: 'Con pavo' })], hoy({ precio: 120, descripcion: 'Con pavo' }))?.cambios).toEqual({
        precio: 100,
        descripcion: 'Con pato',
        alergenos: ['ajonjoli'],
      });
      // Con uno entero basta, aunque otro no lo esté.
      expect(queda([conHuevo(MOLE, { precio: 120 }), conHuevo(MOLE)])?.cambios.alergenos).toEqual(['ajonjoli']);
    });

    // @ac AC-47.5
    it.each<[string, CambiosPlatillo, Partial<Platillo>]>([
      ['un campo', { precio: 120 }, {}],
      ['otra cosa de la misma lista', {}, { alergenos: ['ajonjoli', 'huevo', 'soya'] }],
      ['otra lista', { etiquetas: ['picante'] }, {}],
    ])('si el envío no está entero (%s), quizá lo puso otra persona: no se guarda', (_, cambios, deHoy) => {
      expect(queda([conHuevo(MOLE, cambios)], hoy(deHoy))).toBeNull();
    });

    // @ac AC-47.5
    it('ni aunque el de una hoja ya cerrada sí esté entero: no dice que éste lo esté', () => {
      expect(queda([conHuevo({ ...MOLE }), conHuevo(MOLE, { precio: 120 })])).toBeNull();
    });

    // @ac AC-47.5
    it('en cualquier otro caso se queda: de una hoja cerrada, puesto y quitado sin guardar, o de otra persona', () => {
      expect(queda([conHuevo({ ...MOLE })])?.cambios).toEqual({});
      expect(queda([], hoy(), new Set(['alergenos huevo']))?.cambios).toEqual({});
      // Lo que esta hoja mandó con lo suyo, pero había puesto otra persona.
      expect(queda([duda(MOLE, { alergenos: ['ajonjoli', 'huevo'], precio: 120 })])?.cambios).toEqual({ precio: 100, alergenos: ['ajonjoli', 'huevo'] });
    });

    // @ac AC-47.5
    it('lo que el servidor de hoy ya no conoce no hace dudar de un envío', () => {
      const anterior = hoy();
      delete anterior.no_lo_lleva;
      delete anterior.que_lleva;
      const dudas = [conHuevo(MOLE, { que_lleva: 'pasilla', no_lo_lleva: [{ alergeno: 'soya', trozo: 'pato' }] })];
      expect(queda(dudas, anterior)?.cambios.alergenos).toEqual(['ajonjoli']);
    });
  });

  // @ac AC-47.5
  it('lo que la hoja enseña desde que se abrió y quizá quitó un envío: el alérgeno vuelve; de una hoja cerrada, lo demás no', () => {
    const respuesta = { alergeno: 'huevo', trozo: 'Con pato' };
    const abierto = { ...MOLE, etiquetas: ['sin_gluten'], no_lo_lleva: [respuesta] };
    const vacio = { alergenos: [], etiquetas: [], no_lo_lleva: [] };
    const quito = (deCual: Platillo) => [duda(deCual, vacio, ['alergenos ajonjoli', 'etiquetas sin_gluten', ...cosasDeLista(abierto, 'no_lo_lleva')])];
    const hoy = { ...abierto, ...vacio };
    expect(cambiosDe(completoDe(abierto), abierto, NADA, quito(abierto), hoy)).toEqual({
      alergenos: ['ajonjoli'],
      etiquetas: ['sin_gluten'],
      no_lo_lleva: [respuesta],
    });
    expect(cambiosDe(completoDe(abierto), abierto, NADA, quito({ ...abierto }), hoy)).toEqual({ alergenos: ['ajonjoli'] });
    // Sin que un envío lo quitara, lo quitó otra persona.
    expect(cambiosDe(completoDe(abierto), abierto, NADA, [], hoy)).toEqual({});
  });

  // @ac AC-47.5
  it('de lo que manda, es suyo lo que puso o quitó; no lo que ya había puesto otra persona', () => {
    const completo = completoDe(MOLE, { alergenos: ['huevo', 'soya'] });
    const va = loQueSeManda(completo, MOLE, NADA, [], { ...MOLE, alergenos: ['ajonjoli', 'huevo'] });
    expect(va).toEqual({ cambios: { alergenos: ['huevo', 'soya'] }, suyo: new Set(['alergenos ajonjoli', 'alergenos soya']) });
  });

  // @ac AC-47.9
  it('un servidor que hoy no manda «¿Qué lleva?» no parece otra pantalla que lo borró', () => {
    const abierto = { ...MOLE, que_lleva: 'sal' };
    const hoy: Platillo = { ...abierto };
    delete hoy.que_lleva;
    expect(cambiosDe(completoDe(abierto, { que_lleva: 'chile ancho' }), abierto, NADA, [], hoy)).toEqual({ que_lleva: 'chile ancho' });
  });

  // @ac AC-47.5
  it('sin dudas, lo que se quitó y se volvió a poner no se manda si nadie más lo tocó', () => {
    const puesto = new Set(['alergenos ajonjoli']);
    expect(cambiosDe(completoDe(MOLE), MOLE, puesto, [], MOLE)).toEqual({});
    expect(cambiosDe(completoDe(MOLE), MOLE, puesto, [], { ...MOLE, alergenos: [] })).toEqual({ alergenos: ['ajonjoli'] });
  });
});
