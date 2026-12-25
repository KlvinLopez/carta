// T-4.42 (AC-43.17): lo que sale de una violación de la política, y lo que nunca sale.
import { describe, expect, it } from 'vitest';

import { limpiarEvento, PoliticaDeSeguridad, type EventoSentry } from './limpieza';
import { avisoDePolitica, type EventoDePolitica } from './politica';

const ORIGEN = 'https://carta.cooking';
// Armados de mitades: ninguna cadena completa con forma de llave entra al repositorio.
const CODIGO = 'Ab3dEf6hIj9lMn' + '0pQr2tUv';
const MESA = `${ORIGEN}/m/${CODIGO}/menu`;

/** Un evento completo, como el del navegador: con todo lo que no debe salir. */
function violacion(sobre: Partial<SecurityPolicyViolationEvent> = {}): EventoDePolitica {
  return {
    effectiveDirective: 'require-trusted-types-for',
    disposition: 'enforce',
    sourceFile: `${ORIGEN}/assets/index-Ab12Cd34.js`,
    lineNumber: 12,
    isTrusted: true,
    documentURI: MESA,
    referrer: MESA,
    blockedURI: 'trusted-types-sink',
    sample: 'Element innerHTML|<img src=x onerror=alert("sin cebolla, soy Ana")>',
    ...sobre,
  } as unknown as EventoDePolitica;
}

describe('avisoDePolitica', () => {
  // @ac AC-43.17
  it('dice la regla, si lo detuvo y el archivo con su línea, y nada más', () => {
    expect(avisoDePolitica(violacion(), ORIGEN)).toEqual({ regla: 'require-trusted-types-for', detuvo: true, archivo: '/assets/index-Ab12Cd34.js', linea: 12 });
    expect(avisoDePolitica(violacion({ disposition: 'report' }), ORIGEN)!.detuvo).toBe(false);
  });

  it.each([
    [`${ORIGEN}/panel-assets/PantallaMesas-Ab12Cd34.js`, '/panel-assets/PantallaMesas-Ab12Cd34.js'],
    [`${ORIGEN}/sw.js`, '/sw.js'],
    [`${ORIGEN}/assets/index-Ab12.js?x=1#y`, '/assets/index-Ab12.js'],
    // En un script en línea, el navegador pone la dirección del documento.
    [MESA, 'otro'],
    [`${ORIGEN}/m/llave#secreto`, 'otro'],
    [`${ORIGEN}/admin/restaurantes/x`, 'otro'],
    [`${ORIGEN}/assets/${CODIGO}/x.js`, 'otro'],
    [`${ORIGEN}/assets/../m/${CODIGO}`, 'otro'],
    [`${ORIGEN}/sw.js/${CODIGO}`, 'otro'],
    [`${ORIGEN}/m/${CODIGO}/sw.js`, 'otro'],
    [`${ORIGEN}/m/${CODIGO}/assets/x.js`, 'otro'],
    ['https://apis.google.com/assets/x.js', 'otro'],
    ['/assets/x.js', 'otro'],
    ['data', 'otro'],
    ['', 'otro'],
    [undefined, 'otro'],
  ])('de %s sale %s', (sourceFile, archivo) => {
    const aviso = avisoDePolitica(violacion({ sourceFile: sourceFile as string }), ORIGEN)!;
    expect(aviso.archivo).toBe(archivo);
    expect(aviso.linea).toBe(archivo === 'otro' ? 0 : 12);
  });

  it('una regla que no tiene forma de regla no se copia', () => {
    expect(avisoDePolitica(violacion({ effectiveDirective: `img-src ${MESA}` }), ORIGEN)!.regla).toBe('otra');
  });

  it('una imagen que la política no deja cargar no es un aviso: pasa en cada visita si el logo vive en otra página', () => {
    expect(avisoDePolitica(violacion({ effectiveDirective: 'img-src' }), ORIGEN)).toBeNull();
  });
});

describe('lo que llega a Sentry', () => {
  const delSdk = (error: Error, tipo = error.name): EventoSentry => ({
    event_id: 'e1',
    timestamp: 1,
    platform: 'javascript',
    environment: 'produccion',
    level: 'error',
    sdk: { name: 'sentry.javascript.browser' },
    exception: { values: [{ type: tipo, value: error.message, stacktrace: { frames: [{ filename: MESA, function: 'anotar' }] } }] },
    request: { url: MESA, headers: { Referer: MESA } },
    tags: { mesa: CODIGO },
    transaction: `/m/${CODIGO}/menu`,
    contexts: { request: { url: MESA } },
    user: { ip_address: '203.0.113.9' },
    otroCampo: MESA,
  });

  // @ac AC-43.17
  it('el aviso lleva la regla, si detuvo y el archivo, sin la ruta de la página ni la traza', () => {
    const error = new PoliticaDeSeguridad(avisoDePolitica(violacion(), ORIGEN)!);
    expect(limpiarEvento(delSdk(error), { originalException: error })).toEqual({
      event_id: 'e1',
      timestamp: 1,
      platform: 'javascript',
      environment: 'produccion',
      level: 'error',
      sdk: { name: 'sentry.javascript.browser' },
      exception: {
        values: [
          {
            type: 'PoliticaDeSeguridad',
            value: 'require-trusted-types-for: lo detuvo',
            stacktrace: { frames: [{ filename: '/assets/index-Ab12Cd34.js', lineno: 12 }] },
          },
        ],
      },
    });
  });

  it('un nombre de archivo de 22 letras, el largo de un código de mesa, no se tacha', () => {
    const archivo = '/assets/Area-personal-zusfF9Mo.js';
    const error = new PoliticaDeSeguridad(avisoDePolitica(violacion({ sourceFile: ORIGEN + archivo }), ORIGEN)!);
    expect(limpiarEvento(delSdk(error), { originalException: error })!.exception!.values![0]!.stacktrace!.frames![0]!.filename).toBe(archivo);
  });

  // @ac AC-43.17
  it('de un script en línea en la mesa sale «otro», sin código, nota ni línea', () => {
    const error = new PoliticaDeSeguridad(avisoDePolitica(violacion({ sourceFile: MESA, disposition: 'report' }), ORIGEN)!);
    const limpio = limpiarEvento(delSdk(error), { originalException: error })!;
    expect(limpio.exception!.values![0]).toEqual({
      type: 'PoliticaDeSeguridad',
      value: 'require-trusted-types-for: sólo informó',
      stacktrace: { frames: [{ filename: 'otro' }] },
    });
    expect(JSON.stringify(limpio)).not.toMatch(new RegExp(`${CODIGO}|Ana|cebolla|/m/`));
  });

  it('otro error con el mismo nombre no pasa por un aviso ni se salta la limpieza', () => {
    const impostor = new Error(`mesa ${CODIGO}`);
    impostor.name = 'PoliticaDeSeguridad';
    const limpio = limpiarEvento(delSdk(impostor), { originalException: impostor })!;
    expect(limpio.exception!.values![0]!.type).toBe('Error');
    expect(limpio.request).toEqual({ url: '/m/<codigo>' });
    expect(limpio.exception!.values![0]!.value).toBe('mesa <tachado>');
    // Ni con la excepción de otro como pista.
    expect(limpiarEvento(delSdk(impostor), {})!.exception!.values![0]!.type).toBe('Error');
  });
});
