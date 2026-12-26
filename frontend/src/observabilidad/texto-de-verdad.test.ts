// T-4.102: con el SDK de Sentry de verdad y `fetch` simulado, lo que se lee es el cuerpo que saldría del teléfono.
// El SDK redacta mensajes propios con lo que se lanzó (un texto, un objeto, una promesa rechazada) y esos no se ven
// dándole a `limpiarEvento` un evento armado a mano.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ErrorApi } from '../compartido/http';
import { arrancar, capturar, MAX_EVENTOS_POR_CARGA } from './cargado';

const DSN = 'https://' + 'llavepublica@o4500000.ingest.us.sentry.io/4500001';
const APODO = 'Doña Lupita';

const enviado = vi.fn(async (_url: string, _opciones: { body: string | Uint8Array }) => new Response('{}', { status: 200 }));
beforeEach(() => {
  enviado.mockClear();
  vi.stubGlobal('fetch', enviado);
});
afterEach(() => vi.unstubAllGlobals());

async function loEnviado(cuantos: number): Promise<Array<{ value: string; type: string; evento: Record<string, unknown>; cuerpo: string }>> {
  await vi.waitFor(() => expect(enviado).toHaveBeenCalledTimes(cuantos));
  return enviado.mock.calls.map(([url, { body }]) => {
    const cuerpo = typeof body === 'string' ? body : new TextDecoder().decode(body);
    const evento = JSON.parse(cuerpo.split('\n')[2]!);
    const ultimo = evento.exception.values.at(-1);
    return { value: ultimo.value, type: ultimo.type, evento, cuerpo: url + cuerpo };
  });
}

/** Una promesa rechazada que nadie atrapó, como la avisa el navegador (jsdom no trae `PromiseRejectionEvent`). */
const rechazar = (reason: unknown) => window.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason }));

it('un texto lanzado, uno rechazado, un objeto, un JSON mal formado y un error de la API salen sin lo escrito', async () => {
  arrancar(DSN, 'carta.cooking');

  capturar(`${APODO} sin cacahuate`);
  rechazar(`${APODO}, otra vez`);
  rechazar({ [APODO]: 1 });
  try {
    JSON.parse(`<p>${APODO}</p>`);
  } catch (error) {
    capturar(error);
  }
  capturar(new ErrorApi(409, 'CARGOS_SIN_PAGAR', `Tienes consumo por pagar; habla con ${APODO}.`));

  const salidos = await loEnviado(MAX_EVENTOS_POR_CARGA);
  for (const { cuerpo, evento } of salidos) {
    expect(cuerpo).not.toMatch(/Doña|Lupit|cacahuat/);
    expect(evento).not.toHaveProperty('message');
  }
  expect(salidos.map((s) => s.value).sort()).toEqual(
    [
      '409 CARGOS_SIN_PAGAR',
      '<valor>',
      'Non-Error promise rejection captured with value: <valor>',
      'Object captured as promise rejection with keys: <valor>',
      "Unexpected token '<', <valor> is not valid JSON",
    ].sort(),
  );
});

// El camino del error global con un texto: el SDK deja el valor en la excepción **y** en `message`.
it('un texto que nadie atrapó tampoco sale por `message`', async () => {
  arrancar(DSN, 'carta.cooking');
  window.dispatchEvent(
    new ErrorEvent('error', { error: APODO, message: `Uncaught ${APODO}`, filename: 'https://carta.cooking/assets/index-Ab12.js', lineno: 7 }),
  );
  const [salido] = await loEnviado(1);
  expect(salido!.cuerpo).not.toMatch(/Doña|Lupit/);
  expect(salido!.value).toBe('<valor>');
});
