import { describe, expect, it, vi } from 'vitest';

import { crearCliente, ErrorApi } from '../../compartido/http';
import { aparatoDe, aparatosSemilla, crearServicioAparatosSimulado } from '../../mocks/servicioAparatosSimulado';
import { metodosDe, operacion, validador } from '../gestion/utilesContrato';
import { crearServicioAparatos } from './aparatos';
import { codigoDeQr } from './camara';

const RID = '11111111-1111-4111-8111-111111111111';
const AID = '00000000-0000-4000-8000-0000000a0001';

function json(cuerpo: unknown, estado = 200) {
  return new Response(JSON.stringify(cuerpo), { status: estado, headers: { 'Content-Type': 'application/json' } });
}
function montar(responder: (url: URL, init: RequestInit) => Response = () => json({ aparatos: [], maximo: 20, pendientes: 0 })) {
  const fetchFalso = vi.fn(async (url: URL | string, init?: RequestInit) => responder(new URL(String(url)), init ?? {}));
  const cliente = crearCliente({ token: () => 'tok', fetch: fetchFalso as unknown as typeof fetch });
  return { servicio: crearServicioAparatos(cliente), fetchFalso };
}
const ultima = (f: ReturnType<typeof montar>['fetchFalso']) => {
  const [url, init] = f.mock.calls.at(-1)!;
  return { url: new URL(String(url)), init: init as RequestInit };
};

describe('contrato de aparatos (T-3.28)', () => {
  it('las rutas y los métodos existen en el OpenAPI de la API', () => {
    expect(metodosDe('/admin/restaurantes/{rid}/aparatos')).toEqual(expect.arrayContaining(['get', 'post']));
    expect(metodosDe('/admin/restaurantes/{rid}/aparatos/{aparato_id}')).toEqual(['patch']);
    expect(metodosDe('/admin/restaurantes/{rid}/aparatos/{aparato_id}/baja')).toEqual(['post']);
    expect(metodosDe('/admin/restaurantes/{rid}/aparatos/codigos/descartar')).toEqual(['post']);
    expect(Object.keys(operacion('/admin/restaurantes/{rid}/aparatos/{aparato_id}/baja', 'post').responses)).toContain('204');
  });

  it('los datos del simulador cumplen AparatosRespuesta y AparatoRespuesta', async () => {
    const sim = crearServicioAparatosSimulado({ pendientes: 2, codigosValidos: ['K7QM-3XRA'] });
    expect(validador('AparatosRespuesta')(await sim.servicio.listar(RID)).valido).toBe(true);
    for (const a of aparatosSemilla) expect(validador('AparatoRespuesta')(a).errores).toContain('[]');
    const nuevo = await sim.servicio.aprobar(RID, { codigo: 'k7qm 3xra', nombre: 'Barra' });
    expect(validador('AparatoRespuesta')(nuevo).valido).toBe(true);
  });

  it('GET, POST, PATCH y baja: restaurante sólo en la ruta y cuerpos que cumplen el esquema', async () => {
    const { servicio, fetchFalso } = montar(() => json(aparatoDe(1), 201));
    await servicio.aprobar(RID, { codigo: 'K7QM-3XRA', nombre: 'Barra' });
    let { url, init } = ultima(fetchFalso);
    expect(url.pathname).toBe(`/api/v1/admin/restaurantes/${RID}/aparatos`);
    expect(init.method).toBe('POST');
    expect(validador('AprobarAparato')(JSON.parse(String(init.body))).valido).toBe(true);

    await servicio.renombrar(RID, AID, 'Nueva');
    ({ url, init } = ultima(fetchFalso));
    expect(url.pathname).toBe(`/api/v1/admin/restaurantes/${RID}/aparatos/${AID}`);
    expect(init.method).toBe('PATCH');
    expect(validador('RenombrarAparato')(JSON.parse(String(init.body))).valido).toBe(true);

    const baja = montar(() => new Response(null, { status: 204 }));
    await baja.servicio.darDeBaja(RID, AID);
    expect(ultima(baja.fetchFalso).url.pathname).toBe(`/api/v1/admin/restaurantes/${RID}/aparatos/${AID}/baja`);
    await baja.servicio.descartarPendientes(RID);
    expect(ultima(baja.fetchFalso).url.pathname).toBe(`/api/v1/admin/restaurantes/${RID}/aparatos/codigos/descartar`);
    expect(ultima(baja.fetchFalso).init.method).toBe('POST');
  });

  it('un gerente (404) recibe un ErrorApi 404 del servicio', async () => {
    const sim = crearServicioAparatosSimulado({ propietario: false });
    await expect(sim.servicio.listar(RID)).rejects.toMatchObject({ estado: 404 });
    expect(new ErrorApi(404, 'X', 'x').estado).toBe(404);
  });

  it('GET sin cuerpo a la ruta exacta y PATCH con exactamente { nombre }', async () => {
    const { servicio, fetchFalso } = montar();
    await servicio.listar(RID);
    let { url, init } = ultima(fetchFalso);
    expect(url.pathname).toBe(`/api/v1/admin/restaurantes/${RID}/aparatos`);
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
    const otro = montar(() => json(aparatoDe(1)));
    await otro.servicio.renombrar(RID, AID, 'Barra');
    ({ url, init } = ultima(otro.fetchFalso));
    expect(JSON.parse(String(init.body))).toEqual({ nombre: 'Barra' });
  });

  // @ac AC-41.2
  it('el QR del aparato lleva el código tal cual: sólo un texto que sea exactamente el código vale', () => {
    expect(codigoDeQr('K7QM-3XRA')).toBe('K7QM-3XRA');
    expect(codigoDeQr('k7qm3xra')).toBe('k7qm3xra');
    expect(codigoDeQr('  K7QM-3XRA \n')).toBe('K7QM-3XRA');
    expect(codigoDeQr('https://x.mx/staff/la-ceiba?c=k7qm3xra')).toBeNull();
    expect(codigoDeQr('código K7QM-3XRA aquí')).toBeNull();
    expect(codigoDeQr('K7QM-3XRAA')).toBeNull();
    expect(codigoDeQr('hola')).toBeNull();
  });

  it('la respuesta de renombrar del simulador también cumple el esquema', async () => {
    const sim = crearServicioAparatosSimulado();
    expect(validador('AparatoRespuesta')(await sim.servicio.renombrar(RID, aparatosSemilla[0]!.id, 'Otra')).valido).toBe(true);
  });
});
