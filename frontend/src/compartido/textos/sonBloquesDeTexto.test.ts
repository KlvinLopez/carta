// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { BIEN, BLOQUES_ROTOS } from './bloquesDePrueba';
import { sonBloquesDeTexto } from './sonBloquesDeTexto';

describe('sonBloquesDeTexto', () => {
  it('admite los cinco tipos de bloque', () => {
    expect(sonBloquesDeTexto(BIEN)).toBe(true);
    expect(sonBloquesDeTexto([])).toBe(true);
  });

  it.each(BLOQUES_ROTOS)('no admite %s', (_nombre, valor) => {
    expect(sonBloquesDeTexto(valor)).toBe(false);
  });
});
