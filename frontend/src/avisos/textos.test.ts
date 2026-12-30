import { describe, expect, it } from 'vitest';

import { UA } from '../mocks/navegadorDeAvisos';
import { nombreDelNavegador } from './navegador';
import { renglonesDeBateria } from './textos';

const CHROME = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36';
const SAMSUNG = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36';
const FIREFOX = 'Mozilla/5.0 (Android 14; Mobile; rv:131.0) Gecko/131.0 Firefox/131.0';
const EDGE = `${CHROME} EdgA/141.0.0.0`;
const OPERA = `${CHROME} OPR/90.0.0.0`;
const XIAOMI = 'Mozilla/5.0 (Linux; U; Android 12; es-mx; M2101K6G) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/100.0.4896.127 Mobile Safari/537.36 XiaoMi/MiuiBrowser/13.6';
const HUAWEI = 'Mozilla/5.0 (Linux; Android 10; ELS-NX9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/99.0.4844.88 HuaweiBrowser/12.1 Mobile Safari/537.36';
const DENTRO_DE_OTRA_APP = 'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/141.0.0.0 Mobile Safari/537.36';

describe('cómo se llama el navegador en los ajustes del teléfono', () => {
  // @ac AC-45.38
  it.each([
    ['Chrome', CHROME, 'Chrome'],
    ['el Chrome de las pruebas', UA.android, 'Chrome'],
    ['Samsung Internet', SAMSUNG, 'Samsung Internet'],
    ['Firefox', FIREFOX, 'Firefox'],
    ['Edge', EDGE, 'tu navegador'],
    ['Opera', OPERA, 'tu navegador'],
    ['el de Xiaomi', XIAOMI, 'tu navegador'],
    ['el de Huawei', HUAWEI, 'tu navegador'],
    ['el de dentro de otra app', DENTRO_DE_OTRA_APP, 'tu navegador'],
  ])('%s', (_cual, agente, nombre) => expect(nombreDelNavegador(agente)).toBe(nombre));
});

describe('los dos renglones de la batería', () => {
  // @ac AC-45.38
  it('en un Android dicen dónde, con el nombre de su navegador, qué pasa si no y lo del cargador', () => {
    expect(renglonesDeBateria(SAMSUNG)).toEqual([
      'Para que te avise antes con la pantalla apagada: Ajustes → Aplicaciones → Samsung Internet → Batería → Sin restricciones. Cada marca lo llama a su manera.',
      'Si no lo cambias, un aviso puede tardar un cuarto de hora. Conectado al cargador no pasa.',
    ]);
    expect(renglonesDeBateria(CHROME)[0]).toContain('Ajustes → Aplicaciones → Chrome → Batería → Sin restricciones');
    expect(renglonesDeBateria(HUAWEI)[0]).toContain('Ajustes → Aplicaciones → tu navegador → Batería');
  });

  // @ac AC-45.38
  it('en una tableta Android también, aunque no diga «Mobile»', () => {
    expect(renglonesDeBateria(UA.tablet)[0]).toContain('Ajustes → Aplicaciones → Chrome → Batería → Sin restricciones');
  });

  // @ac AC-45.38
  it.each([
    ['un iPhone', UA.iphone],
    ['una computadora', UA.computadora],
    ['un iPad', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'],
  ])('en %s no dice nada', (_cual, agente) => expect(renglonesDeBateria(agente)).toEqual([]));
});
