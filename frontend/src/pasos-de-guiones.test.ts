import { describe, expect, it } from 'vitest';

import { faltaDePasos, lineaDePasos, resumenDePasos } from '../scripts/pasos.mjs';

// T-4.51: un guion de navegador que no comprueba nada salía en verde. Se prueba la función que lee su registro.
const registro = (corridos: number, saltados: number, esperados: number, motor = 'webkit', extra = '') =>
  `  ✓ algo\n${extra}${lineaDePasos({ corridos, saltados, esperados, motor })}\n\nTodo en verde.\n`;

const falta = (texto: string) => faltaDePasos(resumenDePasos(texto));

describe('la cuenta de pasos de los guiones', () => {
  it('cuadra cuando corridos más saltados son los esperados, en los dos motores', () => {
    expect(falta(registro(25, 0, 25, 'chromium'))).toBeNull();
    expect(falta(registro(75, 1, 76, 'webkit', '⊘ saltado en webkit — g: sólo CDP\n'))).toBeNull();
  });

  it('un guion que sale antes de comprobar nada está en rojo', () => {
    expect(falta(registro(0, 0, 25))).toBe('se esperaban 25 pasos y hubo 0 (0 corridos, 0 saltados)');
  });

  it('más pasos de los esperados también: quien añade uno cambia el número', () => {
    expect(falta(registro(999, 0, 25))).toMatch(/se esperaban 25 pasos y hubo 999/);
  });

  it('sin la línea, o con la de antes, que no decía cuántos esperaba, está en rojo', () => {
    expect(falta('Todo en verde.\n')).toBe('no dijo cuántos pasos corrió');
    expect(falta('25 pasos, 0 saltados en webkit.\n')).toBe('no dijo cuántos pasos corrió');
  });

  it('un paso contado como saltado sin su línea de motivo está en rojo', () => {
    expect(falta(registro(75, 1, 76))).toBe('contó 1 saltados y explicó 0');
  });

  it('da las líneas de lo saltado, para que el resumen las repita', () => {
    const salto = '⊘ saltado en webkit — g: sólo CDP';
    expect(resumenDePasos(registro(75, 1, 76, 'webkit', `${salto}\n`))).toMatchObject({ corridos: 75, saltados: 1, esperados: 76, saltos: [salto] });
  });
});
