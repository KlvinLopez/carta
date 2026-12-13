import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/** jsdom no mide: aquí se vigila lo escrito en el CSS; la medida real la hace `scripts/capturas-personal.mjs` en 375×667 y 820×1180. */
const css = readFileSync(join(__dirname, 'Personal.module.css'), 'utf8');
const regla = (selector: string) => new RegExp(`(^|\\n)${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`).exec(css)?.[2] ?? '';

describe('teléfono y tablet', () => {
  // @ac AC-39.1
  it('los controles tocables del personal miden al menos 44 px, sin bordes de 1 px ni estilos en línea', () => {
    expect(regla('.tecla')).toMatch(/min-height:\s*64px/);
    expect(regla('.buscar')).toMatch(/min-height:\s*var\(--tactil\)/);
    expect(regla('.platillo')).toMatch(/min-height:\s*var\(--tactil\)/);
    expect(regla('.interruptor')).toMatch(/height:\s*44px/);
    expect(css).not.toMatch(/border:\s*1px/);
    for (const archivo of ['DetalleMesa.tsx', 'TarjetaComensal.tsx', 'Mesas.tsx', 'Confirmar.tsx']) {
      expect(readFileSync(join(__dirname, archivo), 'utf8'), archivo).not.toMatch(/style=\{/);
    }
  });
});
