// T-4.102: del mensaje de un error no sale lo que alguien escribió (05 §5), con la misma regla que la API.
//
// De dónde sale cada mensaje:
// - «este motor»: lo lanza aquí mismo el V8 de Node, el de Chrome.
// - «Chromium»: medido en el Chromium 159 de Playwright el 26 de diciembre de 2026; jsdom no redacta los del DOM.
// - «Safari» y «Firefox»: no corren aquí. Salen de su código fuente (`LiteralParser.cpp` de JavaScriptCore;
//   `JSONParser.cpp` y `ErrorNumbers.msg` de SpiderMonkey), leídos ese día. No están probados en el motor.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { ErrorApi } from '../compartido/http';
import { LARGO_MAXIMO_MENSAJE, limpiarEvento, TACHADO, textoSeguro, VALOR, type EventoSentry } from './limpieza';

// Armados de mitades: ninguna cadena completa con forma de llave entra al repositorio.
const CODIGO = 'Ab3dEf6hIj9lMn' + '0pQr2tUv';
const SECRETO = 'Zx8cVb5nMq1wEr' + '4tYu7iOp0aSd3fGh6jKl9zXc2vB' + 'q1';

const AQUI = dirname(fileURLToPath(import.meta.url));
const APODO = 'Doña Lupita';
const NOTA = 'sin "cacahuate", soy alérgica';
/** Ni el apodo ni la nota, ni un pedazo de ellos. */
const DE_LA_PERSONA = /Doña|Lupit|cacahuat|alérgic|Ñandú/;

function mensajeDe(f: () => unknown): string {
  try {
    f();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('no lanzó');
}

describe('lo que el motor cita de un JSON mal formado (este motor)', () => {
  it.each([
    ['HTML', `<p>Ñandú ${APODO}</p>`],
    ['texto suelto', `${APODO} ${NOTA}`],
    ['con salto de línea', `Ñandú\n${NOTA}`],
    ['muy largo', `${'x'.repeat(30)}${APODO} ${NOTA}`],
    ['con comillas dentro', `Ñandú dijo "hola" ${NOTA}`],
    ['con comillas y muy corto', 'a"Ñandú"'],
  ])('%s', (_, cuerpo) => {
    const crudo = mensajeDe(() => JSON.parse(cuerpo));
    const limpio = textoSeguro(crudo)!;
    expect(limpio).not.toMatch(DE_LA_PERSONA);
    expect(limpio).toMatch(new RegExp(`^Unexpected token (?:'<', )?${VALOR}`));
  });

  it('si lo recibido era HTML, se sigue sabiendo', () => {
    const crudo = mensajeDe(() => JSON.parse(`<!doctype html><p>${APODO}</p>`));
    expect(textoSeguro(crudo)).toBe(`Unexpected token '<', ${VALOR} is not valid JSON`);
  });

  it('el motor de verdad sí cita lo recibido: el control de las de arriba', () => {
    expect(mensajeDe(() => JSON.parse(`<p>${APODO}</p>`))).toContain(APODO);
  });
});

describe.each([
  [
    'Chromium',
    [
      `Failed to execute 'setAttribute' on 'Element': '${APODO}' is not a valid attribute name.`,
      `Failed to execute 'querySelector' on 'Document': '${APODO} [' is not a valid selector.`,
      `Failed to execute 'createElement' on 'Document': The tag name provided ('${APODO}') is not a valid name.`,
      `Failed to construct 'Worker': '${APODO}' is not a valid URL.`,
      `Failed to construct 'Request': Failed to parse URL from http://[${APODO}`,
      `Failed to execute 'fetch' on 'Window': Failed to parse URL from http://[${APODO}`,
      `Cannot create property 'x' on string '${APODO}'`,
      `Cannot assign to read only property '${APODO}' of object '#<Object>'`,
      `Cannot use 'in' operator to search for 'x' in ${APODO}`,
      `Cannot convert ${APODO} to a BigInt`,
      `Cannot add property ${APODO}, object is not extensible`,
      `Cannot define property ${APODO}, object is not extensible`,
      `Cannot redefine property: ${APODO}`,
      `Object prototype may only be an Object or null: ${APODO}`,
      `Invalid time zone specified: ${APODO}`,
      `Invalid language tag: ${APODO}`,
      `Invalid currency code : ${APODO}`,
      `Invalid regular expression: /(${APODO}/: Unterminated group`,
    ],
  ],
  [
    'Safari',
    [
      'JSON Parse error: Unexpected identifier "Lupita"',
      'JSON Parse error: Unexpected identifier "Lupitalupitalupita"...',
      'JSON Parse error: "\\uÑandú" is not a valid unicode escape',
    ],
  ],
  [
    'Firefox',
    [
      `can't convert ${APODO} to BigInt`,
      `can't define property ${APODO}: Object is not extensible`,
      `invalid value ${APODO} for option style`,
      `invalid currency code in NumberFormat(): ${APODO}`,
    ],
  ],
  [
    'React',
    [`Minified React error #31; visit https://reactjs.org/docs/error-decoder.html?invariant=31&args[]=${APODO} for the full message`],
  ],
  [
    'el SDK de Sentry',
    [
      `Non-Error promise rejection captured with value: ${APODO}`,
      `Non-Error exception captured with value: ${APODO}`,
      `Object captured as promise rejection with keys: ${APODO}`,
      `Event \`ErrorEvent\` captured as exception with message \`${APODO}\``,
    ],
  ],
  [
    'cualquier tipo de comilla',
    ["'", '"', '`', '«»', '“”', '‘’', '„“', '‹›', '「」', '『』', '＂', '＇'].map((c) => `falló con ${c[0]}${APODO}${c[c.length - 1]}`),
  ],
  [
    'una comilla dentro del valor no lo parte',
    [
      `falló con "Ñandú dijo "hola" y pidió ${NOTA}" al guardar`,
      `falló con 'D'Ñandú, ${APODO}' al guardar`,
      `falló con «uno «dos» ${APODO}» al guardar`,
      `falló con ', ' ${APODO}' al guardar`,
      `falló con "${APODO} can't`,
      `falló con 'can't eat ${NOTA}'`,
      `can't access property "${APODO}", e is undefined`,
      // Un apodo de una sola palabra y sin acentos: sólo la mayúscula lo distingue de una propiedad nuestra.
      "Cannot read properties of undefined (reading 'Lupita')",
      "Cannot set properties of null (setting 'Lupito')",
      'can\'t access property "Lupita", e is undefined',
      `Cannot read properties of undefined (reading '${APODO}')`,
      `falló: Cannot read properties of undefined (reading 'x') y '${APODO}'`,
      `Cannot read properties of undefined (reading 'x') y '${APODO}'`,
      `Unexpected token '<', "Cannot access 'Ñandú' before initialization" is not valid JSON`,
    ],
  ],
])('%s', (_, mensajes) => {
  it.each(mensajes)('%s', (mensaje) => {
    const limpio = textoSeguro(mensaje)!;
    expect(limpio).not.toMatch(DE_LA_PERSONA);
    expect(limpio).toContain(VALOR);
  });
});

describe('lo que es de nuestro código o del motor sigue saliendo', () => {
  it.each([
    "Cannot read properties of undefined (reading 'nota')",
    "Cannot read properties of null (reading '0')",
    "Cannot set properties of undefined (setting 'alias')",
    "Cannot access 'usePiso' before initialization",
    'can\'t access property "platillos", e.menu is undefined',
    "undefined is not an object (evaluating 'a.menu.platillos')",
    "null is not an object (evaluating 'e?.ordenes[0].items')",
    "Can't find variable: usePiso",
    'e.menu.map is not a function',
    "Unexpected token '<'",
    "Expected ',' or '}' after property value in JSON at position 18 (line 1 column 19)",
    "Expected property name or '}' in JSON at position 1 (line 1 column 2)",
    'Unterminated string in JSON at position 9 (line 1 column 10)',
    'Unexpected end of JSON input',
    "JSON Parse error: Expected '}'",
    "JSON Parse error: Unexpected token ','",
    "JSON.parse: expected ':' after property name in object at line 1 column 6 of the JSON data",
    'JSON.parse: unexpected character at line 1 column 1 of the JSON data',
    "Failed to execute 'insertBefore' on 'Node': The node before which the new node is to be inserted is not a child of this node.",
    "Failed to execute 'atob' on 'Window': The string to be decoded is not correctly encoded.",
    "Failed to construct 'URL': Invalid URL",
    "Failed to read the 'localStorage' property from 'Window': Access is denied for this document.",
    'Cannot convert undefined or null to object',
    'Cannot convert a Symbol value to a string',
    "can't convert undefined to object",
    'Failed to fetch dynamically imported module: https://carta.cooking/assets/Menu-Ab12Cd34.js',
  ])('%s', (mensaje) => {
    expect(textoSeguro(mensaje)).toBe(mensaje);
  });

  // Los literales de `new Error('…')` y `new TypeError('…')` del código: ninguno cita a una persona, así que salen enteros.
  // Uno nuevo con comillas pone esto en rojo y entra en `FORMAS_SIN_DATOS`.
  it('los mensajes propios salen enteros', () => {
    const raiz = join(AQUI, '..');
    const archivos = (carpeta: string): string[] =>
      readdirSync(carpeta).flatMap((nombre) => {
        const ruta = join(carpeta, nombre);
        if (statSync(ruta).isDirectory()) return nombre === 'mocks' || nombre === 'pruebas' ? [] : archivos(ruta);
        return /(?<!\.test|utilesPrueba)\.tsx?$/.test(nombre) ? [ruta] : [];
      });
    const mensajes = archivos(raiz).flatMap((ruta) =>
      [...readFileSync(ruta, 'utf8').matchAll(/new (?:Type)?Error\(\s*'((?:[^'\\\n]|\\.)*)'/g)].map((m) => m[1]!),
    );
    expect(mensajes.length).toBeGreaterThanOrEqual(10);
    expect(mensajes).toContain('La política «carta» sólo admite el worker de la carta y el de avisos del personal.');
    for (const mensaje of mensajes) expect(textoSeguro(mensaje)).toBe(mensaje);
  });
});

describe('cuánto se quita', () => {
  it('sólo la primera línea, con cualquier fin de línea', () => {
    for (const fin of ['\n', '\r\n', '\r', '\u2028', '\u2029']) expect(textoSeguro(`falló${fin}${APODO}`)).toBe('falló');
  });

  it('desde la primera comilla hasta el final, y queda dicho que había algo', () => {
    expect(textoSeguro(`falló con "uno" y ${APODO}`)).toBe(`falló con ${VALOR}`);
    expect(textoSeguro(`Failed to execute 'add' on 'DOMTokenList': The token provided ('${APODO}') is bad`)).toBe(
      `Failed to execute 'add' on 'DOMTokenList': The token provided (${VALOR}`,
    );
  });

  it('se corta a 500 después de limpiar, no antes', () => {
    // Antes de limpiar: el código de mesa a caballo del corte saldría a medias.
    const partido = textoSeguro(`${'a '.repeat(245)}${CODIGO} fin`)!;
    expect(partido).not.toContain(CODIGO.slice(0, 6));
    expect(partido).toContain(TACHADO);
    // Y el final fijo de V8 sigue ahí aunque lo citado pase de 500.
    expect(textoSeguro(`Unexpected token 'x', "${'x'.repeat(600)}" is not valid JSON`)).toBe(
      `Unexpected token ${VALOR} is not valid JSON`,
    );
    expect(textoSeguro('a '.repeat(2000))!.length).toBe(LARGO_MAXIMO_MENSAJE);
  });

  it('un mensaje enorme no deja asomar nada de lo que no alcanza a mirar', () => {
    const enorme = `falló con "${'palabra '.repeat(200_000)}${APODO}"`;
    expect(textoSeguro(enorme)).toBe(`falló con ${VALOR}`);
    expect(textoSeguro(`Cannot convert ${APODO}${' x'.repeat(100_000)} to a BigInt`)).toBe(`Cannot convert ${VALOR}`);
  });
});

describe('limpiarEvento', () => {
  const evento = (value: string, sobre: Partial<EventoSentry> = {}, type = 'Error'): EventoSentry => ({
    exception: {
      values: [{ type, value, stacktrace: { frames: [{ filename: '/assets/index-Ab12.js', lineno: 7, function: 'usePiso' }] } }],
    },
    ...sobre,
  });

  it('deja el nombre de la propiedad, el archivo, la línea y la función', () => {
    const limpio = limpiarEvento(evento("Cannot read properties of undefined (reading 'menu')", {}, 'TypeError'))!;
    expect(limpio.exception!.values![0]).toEqual({
      type: 'TypeError',
      value: "Cannot read properties of undefined (reading 'menu')",
      stacktrace: { frames: [{ filename: '/assets/index-Ab12.js', lineno: 7, function: 'usePiso' }] },
    });
  });

  it.each([
    ['un texto', APODO],
    ['un texto con comillas', `${APODO} pidió "sin cacahuate"`],
    ['un número', 4512],
  ])('lo que se lanzó sin ser un error (%s) es el valor entero: no sale', (_, lanzado) => {
    const limpio = limpiarEvento(evento(String(lanzado), { message: String(lanzado) }), { originalException: lanzado })!;
    expect(limpio.exception!.values![0]!.value).toBe(VALOR);
    expect(JSON.stringify(limpio)).not.toContain(String(lanzado));
  });

  it('el `message` suelto del evento no sale: repite el de la excepción, sin limpiar de dónde vino', () => {
    const limpio = limpiarEvento(evento('falló', { message: APODO }))!;
    expect(limpio).not.toHaveProperty('message');
  });

  it('de un error de la API sale su estado y su código, nunca su mensaje: lleva nombres sin comillas', () => {
    const api = new ErrorApi(409, 'CARGOS_SIN_PAGAR', `Tienes consumo por pagar; habla con ${APODO}.`, {}, 'abc123');
    const limpio = limpiarEvento(evento(api.message, {}, 'ErrorApi'), { originalException: api })!;
    expect(limpio.exception!.values![0]!.value).toBe('409 CARGOS_SIN_PAGAR');
    expect(limpio.tags).toEqual({ area: 'otra', request_id: 'abc123' });
  });

  it.each([
    ['sin el error delante', undefined],
    ['con otro error delante', new Error('x')],
    ['con un código que no parece código', new ErrorApi(409, `de ${APODO}`, 'x')],
  ])('un `ErrorApi` %s sale sin nada', (_, originalException) => {
    const limpio = limpiarEvento(evento(`habla con ${APODO}`, {}, 'ErrorApi'), { originalException })!;
    expect(limpio.exception!.values![0]!.value).toBe(VALOR);
  });

  it('limpia también las causas encadenadas', () => {
    const limpio = limpiarEvento({ exception: { values: [{ type: 'Error', value: `causa "${APODO}"` }, { type: 'Error', value: 'falló' }] } })!;
    expect(limpio.exception!.values!.map((v) => v.value)).toEqual([`causa ${VALOR}`, 'falló']);
  });
});

// Lo que los dos lados prometen. La misma lista la corre `tests/unit/test_observabilidad.py`.
interface Lista {
  largo_maximo: number;
  tachado: string;
  patrones_de_la_api: string[];
  casos: Array<{ nombre: string; mensaje: string; no_salen: string[]; salen: string[] }>;
}
const lista = JSON.parse(
  readFileSync(join(AQUI, '../../../tests/fixtures/mensajes_de_error.json'), 'utf8'),
) as Lista;
const armar = (texto: string): string => texto.replaceAll('{codigo}', CODIGO).replaceAll('{secreto}', SECRETO);

describe('la lista común con la API', () => {
  it('el largo y la marca de lo tachado son los mismos', () => {
    expect(LARGO_MAXIMO_MENSAJE).toBe(lista.largo_maximo);
    expect(TACHADO).toBe(lista.tachado);
  });

  it.each(lista.casos.map((c) => [c.nombre, c] as const))('%s', (_, caso) => {
    const limpio = textoSeguro(armar(caso.mensaje))!;
    for (const fuera of caso.no_salen) expect(limpio).not.toContain(armar(fuera));
    // Lo que la API conserva detrás de una comilla, aquí se va: se pide sólo lo de antes de la primera.
    for (const dentro of caso.salen) expect(limpio).toContain(armar(dentro));
  });
});
