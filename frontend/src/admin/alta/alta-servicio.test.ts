import { afterEach, describe, expect, it, vi } from 'vitest';

import { crearCliente } from '../../compartido/http';
import { validador } from '../gestion/utilesContrato';
import { crearServicioAlta } from './servicio';

function json(cuerpo: unknown, estado = 200) {
  return new Response(JSON.stringify(cuerpo), { status: estado, headers: { 'Content-Type': 'application/json' } });
}

afterEach(() => vi.unstubAllGlobals());

function montar(respuestas: Response[]) {
  const pedir = vi.fn(async (_url: URL | string, _init?: RequestInit) => respuestas.shift()!);
  const servicio = crearServicioAlta(crearCliente({ token: () => 'tok-ana', fetch: pedir as typeof fetch }));
  return { pedir, servicio };
}

const RID = '00000000-0000-4000-8000-0000000000a1';

describe('servicio de alta contra el contrato', () => {
  it('sube la carta como multipart con el token y sin fijar Content-Type', async () => {
    const { pedir, servicio } = montar([json({ id: 'i1', estado: 'pendiente' }, 202)]);
    await servicio.subirCarta(RID, new File(['%PDF-1.4'], 'carta.pdf', { type: 'application/pdf' }));
    const [url, init] = pedir.mock.calls[0]!;
    expect(String(url)).toContain(`/api/v1/admin/restaurantes/${RID}/importaciones`);
    expect(init?.method).toBe('POST');
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer tok-ana');
    // El navegador pone el `boundary`: fijar Content-Type a mano rompería el multipart.
    expect((init?.headers as Record<string, string>)['Content-Type']).toBeUndefined();
    const cuerpo = init?.body as FormData;
    expect(cuerpo).toBeInstanceOf(FormData);
    expect((cuerpo.get('archivo') as File).name).toBe('carta.pdf');
  });

  it('descarga el PDF de QR con fetch y el token (no con un enlace)', async () => {
    const { pedir, servicio } = montar([
      new Response('%PDF-1.4', { status: 200, headers: { 'Content-Type': 'application/pdf' } }),
    ]);
    const pdf = await servicio.descargarQr(RID);
    expect(pdf.type).toBe('application/pdf');
    const [url, init] = pedir.mock.calls[0]!;
    expect(String(url)).toContain(`/restaurantes/${RID}/mesas/qr.pdf`);
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer tok-ana');
  });

  it('un 200 que no es PDF (el HTML del borde) no se entrega como QR', async () => {
    const { servicio } = montar([new Response('<html>', { status: 200, headers: { 'Content-Type': 'text/html' } })]);
    await expect(servicio.descargarQr(RID)).rejects.toMatchObject({ codigo: 'RESPUESTA_INVALIDA' });
  });

  it('envía mesas, personal (con PIN) y la confirmación con la forma del contrato', async () => {
    const { pedir, servicio } = montar([json([], 201), json({ id: 'p1', nombre: 'Luis', rol: 'mesero', activo: true, creado_en: 'x' }, 201), json({ id: 'i1' })]);
    await servicio.crearMesas(RID, { cantidad: 6, capacidad: 4 });
    await servicio.crearPersonal(RID, { nombre: 'Luis', rol: 'mesero', pin: '4821' });
    await servicio.confirmarImportacion(RID, 'i1', { moneda: 'MXN', categorias: [], avisos: [] });
    expect(JSON.parse(pedir.mock.calls[0]![1]!.body as string)).toEqual({ cantidad: 6, capacidad: 4 });
    expect(JSON.parse(pedir.mock.calls[1]![1]!.body as string)).toEqual({ nombre: 'Luis', rol: 'mesero', pin: '4821' });
    expect(String(pedir.mock.calls[2]![0])).toContain('/importaciones/i1/confirmar');
  });

  it('el correo de los avisos va en el mismo POST que crea el restaurante (T-4.29)', async () => {
    const { pedir, servicio } = montar([json({ id: RID, nombre: 'La Cocina', email: 'hola@lacocina.mx' }, 201)]);
    await servicio.crearRestaurante({ nombre: 'La Cocina', email: 'hola@lacocina.mx' });
    expect(pedir).toHaveBeenCalledTimes(1);
    const cuerpo = JSON.parse(pedir.mock.calls[0]![1]!.body as string);
    expect(cuerpo).toStrictEqual({ nombre: 'La Cocina', email: 'hola@lacocina.mx' });
    expect(validador('RestauranteCrear')(cuerpo)).toMatchObject({ valido: true });
  });

  // @ac AC-49.17 AC-49.18
  it('la versión de los términos viaja en la cabecera del mismo POST, y sin aceptar no va ninguna (T-4.117)', async () => {
    const { pedir, servicio } = montar([json({ id: RID }, 201), json({ id: RID }, 201)]);
    await servicio.crearRestaurante({ nombre: 'La Cocina' }, undefined, 4);
    await servicio.crearRestaurante({ nombre: 'La Cocina' });
    const cabeceras = pedir.mock.calls.map(([, init]) => new Headers(init!.headers));
    expect(cabeceras.map((c) => c.get('X-Carta-Acepto'))).toEqual(['terminos/4', null]);
    // Ni las de siempre se pierden por mandar otra.
    expect(cabeceras[0]!.get('Authorization')).toBe(cabeceras[1]!.get('Authorization'));
    expect(cabeceras[0]!.get('Content-Type')).toBe('application/json');
    expect(pedir.mock.calls[0]![1]!.body).toBe(pedir.mock.calls[1]![1]!.body);
  });

  // @ac AC-21.1 AC-49.17
  it('la clave del intento viaja en las dos altas, y si el servidor ya lo había creado se entera (T-4.134)', async () => {
    const repetida = (cuerpo: unknown) =>
      new Response(JSON.stringify(cuerpo), { status: 201, headers: { 'Content-Type': 'application/json', 'Idempotent-Replay': 'true' } });
    const { pedir, servicio } = montar([json({ id: RID }, 201), repetida({ id: RID }), json([], 201), repetida([]), json({ id: RID }, 201)]);
    const alRepetir = vi.fn();
    const unaVez = { clave: 'k-1', alRepetir };
    await servicio.crearRestaurante({ nombre: 'La Cocina' }, undefined, 4, unaVez);
    expect(alRepetir).not.toHaveBeenCalled();
    await servicio.crearRestaurante({ nombre: 'La Cocina' }, undefined, 4, unaVez);
    expect(alRepetir).toHaveBeenCalledTimes(1);
    await servicio.crearMesas(RID, { cantidad: 6, capacidad: 4 }, undefined, unaVez);
    expect(alRepetir).toHaveBeenCalledTimes(1);
    await servicio.crearMesas(RID, { cantidad: 6, capacidad: 4 }, undefined, unaVez);
    expect(alRepetir).toHaveBeenCalledTimes(2);
    await servicio.crearRestaurante({ nombre: 'La Cocina' });
    const cabeceras = pedir.mock.calls.map(([, init]) => new Headers(init!.headers));
    expect(cabeceras.map((c) => c.get('Idempotency-Key'))).toEqual(['k-1', 'k-1', 'k-1', 'k-1', null]);
    expect(cabeceras[0]!.get('X-Carta-Acepto')).toBe('terminos/4');
  });

  // @ac AC-25.1
  it('la carta sube con la clave del intento; sin el archivo, la misma petición sólo pregunta (T-4.141)', async () => {
    const importacion = { id: 'c1', estado: 'pendiente' };
    const { pedir, servicio } = montar([
      json(importacion, 202),
      new Response(JSON.stringify(importacion), { status: 202, headers: { 'Content-Type': 'application/json', 'Idempotent-Replay': 'true' } }),
    ]);
    const alRepetir = vi.fn();
    const unaVez = { clave: 'k-1', alRepetir };
    await servicio.subirCarta(RID, new File(['%PDF-1.4'], 'carta.pdf', { type: 'application/pdf' }), undefined, unaVez);
    expect(alRepetir).not.toHaveBeenCalled();
    await servicio.subirCarta(RID, null, undefined, unaVez);
    expect(alRepetir).toHaveBeenCalledTimes(1);
    const cuerpos = pedir.mock.calls.map(([, init]) => [...(init!.body as FormData).keys()]);
    expect(cuerpos).toEqual([['archivo'], []]);
    expect(pedir.mock.calls.map(([, init]) => new Headers(init!.headers).get('Idempotency-Key'))).toEqual(['k-1', 'k-1']);
  });

  // @ac AC-48.11
  it('el domicilio y el teléfono van en el mismo POST que crea el restaurante, y sin escribir no viajan (T-4.110)', async () => {
    const creado = json({ id: RID, nombre: 'La Cocina' }, 201);
    const { pedir, servicio } = montar([creado, json({ id: RID, nombre: 'La Cocina' }, 201)]);
    await servicio.crearRestaurante({ nombre: 'La Cocina', direccion: 'Calle 1', telefono: '55 1234 5678' });
    await servicio.crearRestaurante({ nombre: 'La Cocina', direccion: undefined, telefono: undefined, email: undefined });
    const [con, sin] = pedir.mock.calls.map((c) => JSON.parse(c[1]!.body as string));
    expect(con).toStrictEqual({ nombre: 'La Cocina', direccion: 'Calle 1', telefono: '55 1234 5678' });
    expect(sin).toStrictEqual({ nombre: 'La Cocina' });
    expect(validador('RestauranteCrear')(con)).toMatchObject({ valido: true });
  });

  it('crea el restaurante y pone el logo con un PATCH; si el PATCH falla, conserva el restaurante', async () => {
    const creado = { id: RID, nombre: 'La Cocina', slug: 'la-cocina', tema: 'vino', activo: true, creado_en: 'x' };
    const ok = montar([json(creado, 201), json({ ...creado, logo_url: 'https://x.mx/l.png' })]);
    const conLogo = await ok.servicio.crearRestaurante({ nombre: 'La Cocina', logo_url: 'https://x.mx/l.png' });
    expect(conLogo.logo_url).toBe('https://x.mx/l.png');
    expect(ok.pedir.mock.calls[1]![1]!.method).toBe('PATCH');
    // Sin correo, el campo no viaja (T-4.29).
    expect(JSON.parse(ok.pedir.mock.calls[0]![1]!.body as string)).toStrictEqual({ nombre: 'La Cocina' });

    const falla = montar([json(creado, 201), json({ error: { codigo: 'PAYLOAD_INVALIDO', mensaje: 'x', detalles: {} } }, 422)]);
    await expect(falla.servicio.crearRestaurante({ nombre: 'La Cocina', logo_url: 'https://x.mx/l.png' })).resolves.toMatchObject({ id: RID });
  });
});
