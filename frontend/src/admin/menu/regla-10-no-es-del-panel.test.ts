// T-4.91: lo que la regla 10 le enseña al comensal («sin queso», «leche de coco») no marca ni pregunta nada en el panel.
import { describe, expect, it } from 'vitest';

import { alergenosDelTexto } from '../../compartido/alergenos/texto';
import { preguntasDe, revisar, sinResolver } from './loEscrito';

const NADA = { alergenos: [], puestas: [], noLoLleva: [] };
const publicado = (descripcion: string) => ({ nombre: 'Platillo', descripcion, alergenos: [], etiquetas: [], no_lo_lleva: [] }) as unknown as Parameters<typeof preguntasDe>[0];

describe('T-4.91 · el panel contesta como antes', () => {
  // @ac AC-47.3
  it.each([
    'Risotto de hongos, sin mantequilla',
    'Pastel sin huevo ni queso',
    'Pan sin gluten',
    'Arroz con leche de coco',
    'Tortilla de harina de maíz',
    'Sope sin crema, libre de lácteos',
  ])('«%s» se le dice al comensal, y al dueño ni le marca ni le pregunta', (texto) => {
    const suyos = ['lacteos', 'huevo', 'gluten'];
    expect(alergenosDelTexto([texto]).dice.filter((d) => suyos.includes(d.alergeno)).length).toBeGreaterThan(0);
    const delPanel = [revisar(NADA, [texto]).alergenos, sinResolver([texto], [], []).map((a) => a.alergeno), preguntasDe(publicado(texto)).map((x) => x.alergeno)];
    expect(delPanel.flat().filter((a) => suyos.includes(a))).toEqual([]);
  });

  // @ac AC-47.3
  it('«Leche de almendra +$10» marca Lácteos por «Leche», no por la frase', () => {
    const { puestas } = revisar(NADA, ['Latte', 'Leche de almendra +$10']);
    expect(puestas.find((p) => p.alergeno === 'lacteos')?.palabras).toEqual(['Leche']);
    const [lacteos] = sinResolver(['Latte', 'Leche de almendra +$10'], [], []);
    expect(lacteos).toEqual({ alergeno: 'lacteos', palabras: [{ palabra: 'Leche', trozo: 'Leche de almendra +$10' }] });
  });
});
