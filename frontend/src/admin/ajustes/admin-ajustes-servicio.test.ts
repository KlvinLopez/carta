import { describe, expect, it, vi } from 'vitest';

import { crearCliente } from '../../compartido/http';
import { crearServicioAjustesSimulado, restauranteSemilla } from '../../mocks/servicioAjustesSimulado';
import { metodosDe, validador, esquema } from '../gestion/utilesContrato';
import { crearServicioAjustes, esCorreo, esUrlHttps, problemaDelCorreo, TOPES_AJUSTES } from './servicio';

const RID = '11111111-1111-4111-8111-111111111111';

function json(cuerpo: unknown, estado = 200) {
  return new Response(JSON.stringify(cuerpo), { status: estado, headers: { 'Content-Type': 'application/json' } });
}
function montar(responder: (url: URL, init: RequestInit) => Response = () => json({})) {
  const fetchFalso = vi.fn(async (url: URL | string, init?: RequestInit) => responder(new URL(String(url)), init ?? {}));
  const cliente = crearCliente({ token: () => 'tok', fetch: fetchFalso as unknown as typeof fetch });
  return { servicio: crearServicioAjustes(cliente), fetchFalso };
}
const ultima = (f: ReturnType<typeof montar>['fetchFalso']) => {
  const [url, init] = f.mock.calls.at(-1)!;
  return { url: new URL(String(url)), init: init as RequestInit };
};

describe('contrato de ajustes (T-1.2)', () => {
  it('PATCH existe y los topes del cliente son los del esquema publicado', () => {
    expect(metodosDe('/admin/restaurantes/{rid}')).toEqual(expect.arrayContaining(['get', 'patch']));
    const props = esquema('RestauranteCambios').properties as Record<string, { anyOf: { maxLength?: number }[] }>;
    const tope = (campo: string) => props[campo]!.anyOf.find((x) => x.maxLength)!.maxLength;
    // Literales a propósito: si el contrato cambia un tope, esta prueba avisa antes que la pantalla.
    expect(TOPES_AJUSTES).toEqual({ nombre: 200, direccion: 500, telefono: 20, email: 200, logo: 500 });
    expect(tope('nombre')).toBe(TOPES_AJUSTES.nombre);
    expect(tope('direccion')).toBe(TOPES_AJUSTES.direccion);
    expect(tope('telefono')).toBe(TOPES_AJUSTES.telefono);
    expect(tope('email')).toBe(TOPES_AJUSTES.email);
    expect(tope('logo_url')).toBe(TOPES_AJUSTES.logo);
  });

  it('PATCH: sólo los campos enviados, restaurante en la ruta, forma de RestauranteCambios', async () => {
    const { servicio, fetchFalso } = montar(() => json(restauranteSemilla));
    await servicio.cambiar(RID, { telefono: '55 0000 1111', direccion: null });
    const { url, init } = ultima(fetchFalso);
    expect(url.pathname).toBe(`/api/v1/admin/restaurantes/${RID}`);
    expect(init.method).toBe('PATCH');
    const cuerpo = JSON.parse(String(init.body));
    expect(cuerpo).toStrictEqual({ telefono: '55 0000 1111', direccion: null });
    expect(validador('RestauranteCambios')(cuerpo).valido).toBe(true);
    expect(JSON.stringify(cuerpo)).not.toContain(RID);
  });

  it('GET: lee el restaurante de la ruta, sin cuerpo', async () => {
    const { servicio, fetchFalso } = montar(() => json(restauranteSemilla));
    expect(await servicio.leer(RID)).toEqual(restauranteSemilla);
    const { url, init } = ultima(fetchFalso);
    expect([init.method, url.pathname, init.body]).toEqual(['GET', `/api/v1/admin/restaurantes/${RID}`, undefined]);
  });
});

describe('validaciones del cliente = las del servidor', () => {
  it.each([
    ['https://logo.example.com/a.png', true],
    ['https://x.mx', true],
    ['http://logo.example.com/a.png', false],
    ['javascript:alert(1)', false],
    ['data:image/png;base64,AAAA', false],
    ['//logo.example.com/a.png', false],
    ['https://user:pass@logo.example.com/a.png', false],
    ['https://logo.example.com@evil.com/a.png', false],
    ['https://', false],
    ['logo.png', false],
    ['', false],
  ])('esUrlHttps(%s) = %s', (texto, esperado) => {
    expect(esUrlHttps(texto)).toBe(esperado);
  });

  // Los mismos casos que `UNA` y `NINGUNA` en tests/integration/test_g1.py: lo que la pantalla acepta es
  // exactamente lo que el servidor usa para avisar.
  it.each(['hola@elpaso.mx', 'a@b.co', 'ana.lopez+mesas@mi-cocina.com.mx', "o'brien@x.example"])(
    'esCorreo(%j): es una dirección',
    (texto) => {
      expect(esCorreo(texto)).toBe(true);
      expect(problemaDelCorreo(`  ${texto} `)).toBeNull();
    },
  );

  it.each([
    'sin-arroba',
    'a@b',
    'a b@c.mx',
    'a@x.mx,b@y.mx',
    'a@x.mx, b@y.mx',
    'a@x.mx;b@y.mx',
    'a@x.mx b@y.mx',
    'a,b@x.mx',
    'Ana <a@x.mx>',
    '<a@x.mx>',
    '"a b"@x.mx',
    'a@x.mx\nBcc: b@y.mx',
    'a@x.mx\r\nBcc: b@y.mx',
    'a@x.mx\u2028b@y.mx',
    '=?utf-8?q?a?=@x.mx',
    'a..b@x.mx',
    '.a@x.mx',
    'a.@x.mx',
    'a@@x.mx',
    'a@x..mx',
    'a@-x.mx',
    'a@10.0.0.1',
    'a@[10.0.0.1]',
    'josé@x.mx',
    'a@peñón.mx',
    'a\u200b@x.mx',
    'mailto:a@x.mx',
    `${'a'.repeat(65)}@x.mx`,
  ])('esCorreo(%j): no es una sola dirección', (texto) => {
    expect(esCorreo(texto)).toBe(false);
    expect(problemaDelCorreo(texto)).toMatch(/Escribe un correo válido, uno solo/);
  });

  it('vacío está bien (es opcional) y pasado el tope del contrato lo dice', () => {
    expect(problemaDelCorreo('')).toBeNull();
    expect(problemaDelCorreo('   ')).toBeNull();
    expect(problemaDelCorreo(`a@${'x.'.repeat(130)}mx`)).toBe('Admite hasta 200 caracteres.');
  });
});

describe('el servicio simulado respeta el contrato', () => {
  it('devuelve un RestauranteRespuesta válido, cambia sólo lo enviado y rechaza un logo no https', async () => {
    const sim = crearServicioAjustesSimulado();
    const respuesta = validador('RestauranteRespuesta');
    const nuevo = await sim.servicio.cambiar(RID, { telefono: null, logo_url: 'https://logo.example.com/a.png' });
    expect(respuesta(nuevo), respuesta(nuevo).errores).toMatchObject({ valido: true });
    expect(nuevo.telefono).toBeNull();
    expect(nuevo.nombre).toBe(restauranteSemilla.nombre);
    expect(nuevo.email).toBe(restauranteSemilla.email);
    await expect(sim.servicio.cambiar(RID, { logo_url: 'http://x.mx/a.png' })).rejects.toMatchObject({
      estado: 422,
      detalles: { errores: [{ campo: 'body.logo_url' }] },
    });
    // El simulado rechaza lo que RestauranteCambios no admite y no devuelve campos que el esquema no declara.
    await expect(sim.servicio.cambiar(RID, { tema: 'rosa' } as never)).rejects.toMatchObject({ estado: 422 });
    await expect(sim.servicio.cambiar(RID, { activo: false } as never)).rejects.toMatchObject({ estado: 422 });
    // `terminos` sólo va con los textos legales publicados (T-4.116): el simulado contesta como con ellos apagados.
    const declarados = Object.keys(esquema('RestauranteRespuesta').properties);
    expect(declarados).toContain('terminos');
    expect(Object.keys(nuevo).sort()).toEqual(declarados.filter((campo) => campo !== 'terminos').sort());
  });
});
