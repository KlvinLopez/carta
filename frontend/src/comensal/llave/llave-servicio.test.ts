import { describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA } from '../../mocks/servicioEntradaSimulado';
import { crearServicioEntrada } from '../entrada/servicio';
import { CIFRAS, SECRETO } from './utilesPrueba';

const json = (cuerpo: unknown, estado = 200) => new Response(JSON.stringify(cuerpo), { status: estado, headers: { 'Content-Type': 'application/json' } });
const ID = '00000000-0000-4000-8000-000000001001';

describe('el cliente real de la llave (T-4.22)', () => {
  // @ac AC-42.1
  it('ver manda sólo el código de la mesa a POST /p/mesa/ver', async () => {
    const buscar = vi.fn(async () => json({ mesa_numero: 7, restaurante: { nombre: 'La Ceiba', slug: 'la-ceiba' }, abierto: true, variante: 'segura', soy_comensal: false }));
    const r = await crearServicioEntrada(buscar as unknown as typeof fetch).ver(CODIGO_SEMILLA);
    expect(r.soy_comensal).toBe(false);
    const [url, init] = buscar.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/v1/p/mesa/ver');
    expect(JSON.parse(String(init.body))).toEqual({ codigo_mesa: CODIGO_SEMILLA });
  });

  // @ac AC-42.6
  it('con cifras manda el código de la mesa que escaneó; con la llave del QR, sólo la llave', async () => {
    const entrada = { sesion: { id: 's', mesa: { numero: 7 }, restaurante: { nombre: 'La Ceiba', slug: 'la-ceiba' } }, miembro: { id: 'm', alias: 'Comensal 1' } };
    const buscar = vi.fn(async () => json(entrada));
    const servicio = crearServicioEntrada(buscar as unknown as typeof fetch);
    await servicio.unirse({ codigo: CODIGO_SEMILLA, cifras: CIFRAS, minutosMenu: 6, orden: [{ platillo_id: ID, cantidad: 2 }] }, 'clave-1');
    await servicio.unirse({ codigo: CODIGO_SEMILLA, llave: SECRETO, minutosMenu: 0, orden: [] }, 'clave-2');
    const [[, a], [, b]] = buscar.mock.calls as unknown as [string, RequestInit][];
    expect(JSON.parse(String(a!.body))).toEqual({ codigo_mesa: CODIGO_SEMILLA, cifras: CIFRAS, minutos_menu: 6, orden: [{ platillo_id: ID, cantidad: 2 }] });
    expect(JSON.parse(String(b!.body))).toEqual({ llave: SECRETO, minutos_menu: 0, orden: [] });
    expect((a!.headers as Record<string, string>)['Idempotency-Key']).toBe('clave-1');
    expect((b!.headers as Record<string, string>)['Idempotency-Key']).toBe('clave-2');
    // Nunca alias: el contrato ya no lo acepta.
    expect(String(a!.body)).not.toContain('alias');
  });

  // @ac AC-42.5
  it('agregar es POST /p/mesa/agregar sin cuerpo; «No lo conozco» es POST /p/miembros/{id}/no-lo-conozco', async () => {
    const buscar = vi.fn(async (url: string) =>
      url.endsWith('/mesa/agregar')
        ? json({ cifras: '482913', enlace: `https://carta.example/m/llave#${SECRETO}`, vence_en: '2026-12-18T21:02:00Z', cupo: 1, entradas: 0, mesa_numero: 7 }, 201)
        : json({ resultado: 'avisado' }),
    );
    const servicio = crearServicioEntrada(buscar as unknown as typeof fetch);
    expect((await servicio.agregar()).cifras).toBe('482913');
    expect((await servicio.noLoConozco(ID)).resultado).toBe('avisado');
    const [[u1, i1], [u2, i2]] = buscar.mock.calls as unknown as [string, RequestInit][];
    expect([u1, i1!.method, i1!.body]).toEqual(['/api/v1/p/mesa/agregar', 'POST', undefined]);
    expect([u2, i2!.method]).toEqual([`/api/v1/p/miembros/${ID}/no-lo-conozco`, 'POST']);
  });

  // @ac AC-42.6
  it('una respuesta que no tiene la forma del contrato no se pinta', async () => {
    const buscar = vi.fn(async () => json({ cifras: 'abc', enlace: 'x' }));
    await expect(crearServicioEntrada(buscar as unknown as typeof fetch).agregar()).rejects.toMatchObject({ codigo: 'RESPUESTA_INVALIDA' });
  });
});
