// T-4.82: qué se manda al guardar, sobre todo cuando un guardado de antes no contestó. Con la pantalla entera, en
// `admin-menu-respuesta-perdida.test.tsx`; con miles de secuencias, en `alergenos-al-azar.test.ts`.
import { describe, expect, it } from 'vitest';

import { platilloDe } from '../../mocks/servicioMenuSimulado';
import type { Completo } from './loEscrito';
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
const duda = (abierto: Platillo, cambios: CambiosPlatillo, decidido: string[] = []): Envio => ({ abierto, cambios, decidido: new Set(decidido) });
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
    const decidido = new Set(['no_lo_lleva huevo|mayonesa']);
    expect(cambiosDe(completoDe(anterior, { precio: 110, no_lo_lleva: [respuesta] }), anterior, decidido, [], anterior)).toEqual({ precio: 110 });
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
  it('de una hoja que ya se cerró, lo que no cambió no vuelve si otra persona lo quitó después', () => {
    // Quitó y volvió a poner `ajonjoli`, y puso `lacteos`; en la hoja de ahora no tocó ninguno.
    const dudas = [duda({ ...MOLE }, { alergenos: ['ajonjoli', 'lacteos'] }, ['alergenos ajonjoli', 'alergenos lacteos'])];
    expect(cambiosDe(completoDe(MOLE), MOLE, NADA, dudas, { ...MOLE, alergenos: ['lacteos'] })).toEqual({ alergenos: [] });
  });

  // @ac AC-47.5
  it('sin dudas, lo que se quitó y se volvió a poner no se manda si nadie más lo tocó', () => {
    const decidido = new Set(['alergenos ajonjoli']);
    expect(cambiosDe(completoDe(MOLE), MOLE, decidido, [], MOLE)).toEqual({});
    expect(cambiosDe(completoDe(MOLE), MOLE, decidido, [], { ...MOLE, alergenos: [] })).toEqual({ alergenos: ['ajonjoli'] });
  });
});
