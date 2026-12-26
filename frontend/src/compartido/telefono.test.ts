// T-4.110: qué teléfono se puede marcar. Los casos son los mismos que lee `tests/unit/test_telefono.py`: lo que el
// panel acepta es lo que acepta el servidor.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { numeroParaMarcar } from './telefono';

const casos = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../tests/fixtures/telefonos.json'), 'utf8')) as {
  se_marcan: [string, string][];
  no_se_marcan: string[];
  sin_telefono: string[];
};

describe('el teléfono que se puede marcar', () => {
  // @ac AC-48.11
  it.each(casos.se_marcan)('«%s» se marca como %s', (escrito, marca) => {
    expect(numeroParaMarcar(escrito)).toBe(marca);
  });

  // @ac AC-48.11
  it.each([...casos.no_se_marcan, ...casos.sin_telefono])('«%s» no se marca', (escrito) => {
    expect(numeroParaMarcar(escrito)).toBeNull();
  });
});
