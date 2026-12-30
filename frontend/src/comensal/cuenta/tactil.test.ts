import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/** jsdom no mide: aquí se vigila lo escrito en el CSS; la medida real la hace `scripts/capturas-comensal.mjs` en 375×667 y 820×1180. */
const css = readFileSync(join(__dirname, 'Cuenta.module.css'), 'utf8');
const regla = (selector: string) => new RegExp(`(^|\\n)${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`).exec(css)?.[2] ?? '';

describe('teléfono y tablet', () => {
  // @ac AC-39.1
  it('los controles tocables de la cuenta miden al menos 44 px y no hay estilos en línea ni bordes de 1 px', () => {
    for (const control of ['.chip', '.campo']) expect(regla(control)).toMatch(/min-height:\s*44px/);
    expect(css).not.toMatch(/border:\s*1px/);
    const piezas = readdirSync(__dirname).filter((f) => /^[A-Z].*\.tsx$/.test(f) && !f.includes('.test.'));
    expect(piezas).toContain('PaginaCuenta.tsx');
    for (const pieza of piezas) expect(readFileSync(join(__dirname, pieza), 'utf8'), pieza).not.toMatch(/style=\{/);
  });
});
