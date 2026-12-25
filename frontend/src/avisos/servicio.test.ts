import { describe, expect, it, vi } from 'vitest';

import { crearCliente } from '../compartido/http';
import contrato from '../mocks/openapi.json';
import { crearServicioAvisos, crearServicioSinSesion } from './servicio';

const RID = '6f1f5b0a-1111-4222-8333-944455556666';
const TID = '7f1f5b0a-1111-4222-8333-944455556666';
const SUSCRIPCION = { destino: 'https://push.ejemplo.test/abc', p256dh: 'p', auth: 'a' };

function peticiones() {
  const vistas: { metodo: string; ruta: string; cuerpo: unknown; autorizacion: string | null }[] = [];
  const fetch = vi.fn(async (url: string | URL | Request, o?: RequestInit) => {
    vistas.push({
      metodo: o?.method ?? 'GET',
      ruta: new URL(String(url), 'http://x').pathname,
      cuerpo: typeof o?.body === 'string' ? (JSON.parse(o.body) as unknown) : undefined,
      autorizacion: new Headers(o?.headers).get('authorization'),
    });
    return new Response('{}', { headers: { 'Content-Type': 'application/json' } });
  });
  return { vistas, fetch: fetch as unknown as typeof globalThis.fetch };
}

/** Las rutas y métodos que el contrato publica, con sus `{ids}` como comodín. */
function existe(metodo: string, ruta: string): boolean {
  return Object.entries(contrato.paths).some(
    ([plantilla, metodos]) => metodo.toLowerCase() in metodos && new RegExp(`^${plantilla.replace(/\{\w+\}/g, '[^/]+')}$`).test(ruta),
  );
}

describe('el servicio de avisos', () => {
  it('cada llamada va a una ruta del contrato, con su método y su cuerpo', async () => {
    const { vistas, fetch } = peticiones();
    const s = crearServicioAvisos(crearCliente({ token: () => 'ficha', fetch }));

    await s.misTelefonos();
    await s.activar(RID, SUSCRIPCION);
    await s.conCodigo(RID, 'K7QM-4TXR');
    await s.numero(RID, TID, '47');
    await s.probar(RID, TID);
    await s.quitar(TID);
    await s.este(SUSCRIPCION.destino);
    await s.salir(SUSCRIPCION.destino);

    const base = '/api/v1/admin/avisos';
    expect(vistas.map((v) => [v.metodo, v.ruta, v.cuerpo])).toEqual([
      ['GET', base, undefined],
      ['POST', `${base}/${RID}/telefonos`, SUSCRIPCION],
      ['POST', `${base}/${RID}/telefonos/codigo`, { codigo: 'K7QM-4TXR' }],
      ['POST', `${base}/${RID}/telefonos/${TID}/numero`, { numero: '47' }],
      ['POST', `${base}/${RID}/telefonos/${TID}/prueba`, undefined],
      ['DELETE', `${base}/telefonos/${TID}`, undefined],
      ['POST', `${base}/este`, { destino: SUSCRIPCION.destino }],
      ['POST', `${base}/salir`, { destino: SUSCRIPCION.destino }],
    ]);
    for (const v of vistas) expect(existe(v.metodo, v.ruta), v.ruta).toBe(true);
  });

  // @ac AC-45.28
  it('las de la página de avisos van sin credencial', async () => {
    const { vistas, fetch } = peticiones();
    const s = crearServicioSinSesion(crearCliente({ token: () => null, fetch }));

    await s.llave();
    await s.pedirCodigo(SUSCRIPCION);
    await s.sigo(SUSCRIPCION.destino);

    expect(vistas.map((v) => [v.metodo, v.ruta])).toEqual([
      ['GET', '/api/v1/admin/avisos/llave'],
      ['POST', '/api/v1/admin/avisos/codigo'],
      ['POST', '/api/v1/admin/avisos/sigo'],
    ]);
    for (const v of vistas) {
      expect(v.autorizacion).toBeNull();
      expect(existe(v.metodo, v.ruta), v.ruta).toBe(true);
    }
  });
});
