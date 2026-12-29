// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { entornoDelServidor } from '../scripts/comun.mjs';
import { DATOS_LEGALES_DE_PRUEBA, loQueNoDebeSalir } from '../scripts/verificar-todo.mjs';

// T-4.112: los guiones que levantan un servidor no heredan los textos legales, y sus registros no llevan un dato.
describe('los textos legales en los guiones', () => {
  // @ac AC-49.7
  it('da por malo un registro con un dato, sin repetirlo', () => {
    for (const dato of Object.values(DATOS_LEGALES_DE_PRUEBA)) {
      expect(loQueNoDebeSalir(`{"mensaje": "falló ${dato}"}`)).toEqual(['un dato legal']);
    }
    expect(loQueNoDebeSalir('{"mensaje": "textos legales: sin publicar; falta LEGAL_DOMICILIO"}')).toEqual([]);
  });

  // @ac AC-49.5
  it('deja en blanco las cuatro variables aunque vengan de fuera', () => {
    const antes = { ...process.env };
    Object.assign(process.env, DATOS_LEGALES_DE_PRUEBA, { LEGAL_PUBLICAR: 'si' });
    try {
      const env = entornoDelServidor(new URL('postgresql://u:p@localhost:5432/x'), '/tmp/x', 't', 1) as Record<string, string>;
      for (const clave of ['LEGAL_PUBLICAR', 'LEGAL_NOMBRE', 'LEGAL_DOMICILIO', 'LEGAL_LUGAR']) expect(env[clave]).toBe('');
    } finally {
      process.env = antes;
    }
  });
});
