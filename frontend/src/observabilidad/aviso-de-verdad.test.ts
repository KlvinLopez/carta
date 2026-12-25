// T-4.42 (AC-43.17): el aviso con el SDK de Sentry de verdad y `fetch` simulado. Las demás pruebas simulan el SDK o le dan
// a `limpiarEvento` un evento armado a mano; aquí se lee el cuerpo que saldría del teléfono.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { arrancar, avisar } from './cargado';
import { avisoDePolitica } from './politica';

// Armados de mitades: ninguna cadena completa con forma de llave entra al repositorio.
const CODIGO = 'Ab3dEf6hIj9lMn' + '0pQr2tUv';
const DSN = 'https://' + 'llavepublica@o4500000.ingest.us.sentry.io/4500001';

const enviado = vi.fn(async (_url: string, _opciones: { body: string | Uint8Array }) => new Response('{}', { status: 200 }));
beforeEach(() => {
  vi.stubGlobal('fetch', enviado);
  window.history.replaceState(null, '', `/m/${CODIGO}/menu?alias=Ana`);
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

// @ac AC-43.17
it('sale como `PoliticaDeSeguridad`, con la regla y el archivo, y sin la dirección de la página', async () => {
  arrancar(DSN, 'carta.cooking');
  avisar(
    avisoDePolitica(
      { effectiveDirective: 'require-trusted-types-for', disposition: 'enforce', sourceFile: window.location.href, lineNumber: 7, isTrusted: true },
      window.location.origin,
    )!,
  );
  await vi.waitFor(() => expect(enviado).toHaveBeenCalledOnce());
  const [url, { body }] = enviado.mock.calls[0]!;
  const cuerpo = typeof body === 'string' ? body : new TextDecoder().decode(body);
  const evento = JSON.parse(cuerpo.split('\n')[2]!);
  expect(evento.exception.values).toEqual([
    expect.objectContaining({ type: 'PoliticaDeSeguridad', value: 'require-trusted-types-for: lo detuvo', stacktrace: { frames: [{ filename: 'otro' }] } }),
  ]);
  expect(Object.keys(evento).sort()).toEqual(['environment', 'event_id', 'exception', 'level', 'platform', 'sdk', 'timestamp']);
  expect(url + cuerpo).not.toMatch(new RegExp(`${CODIGO}|/m/|alias|Ana|localhost`));
});
