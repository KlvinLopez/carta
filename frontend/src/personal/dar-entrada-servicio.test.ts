/**
 * T-4.25 · «Dar entrada» y «No había nadie» en el servicio del personal y en su simulado: método, URL y cuerpo exactos
 * (`/op` y la gemela del dueño), la respuesta validada y el mock contra el contrato (Ajv sobre `mocks/openapi.json`).
 */
import { describe, expect, it, vi } from 'vitest';

import { validador } from '../admin/gestion/utilesContrato';
import { ErrorApi } from '../compartido/http';
import { crearServicioOpSimulado, idMesa } from '../mocks/servicioOpSimulado';
import { clasificarFallo } from './textos';
import { crearServicioOp, esLlaveDada, esMesasOp } from './servicio';

const json = (cuerpo: unknown, estado = 200) => new Response(JSON.stringify(cuerpo), { status: estado, headers: { 'Content-Type': 'application/json' } });
const S = '00000000-0000-4000-8000-0000000f0002';
const M = idMesa(2);
const LLAVE = { cifras: '482913', enlace: 'https://carta.cooking/m/llave#abc', vence_en: '2026-12-18T20:03:00Z', cupo: 4, entradas: 0, mesa_numero: 2 };

describe('«Dar entrada»: método, URL y cuerpo exactos', () => {
  const casos: [string, (s: ReturnType<typeof crearServicioOp>) => Promise<unknown>, unknown][] = [
    ['con la sesión que se vio', (s) => s.darEntrada(M, S), { sesion_id: S }],
    ['con la mesa libre (sesión nula)', (s) => s.darEntrada(M, null), { sesion_id: null }],
    ['con otro número de lugares', (s) => s.darEntrada(M, S, 3), { sesion_id: S, cupo: 3 }],
  ];
  // @ac AC-42.4
  it.each(casos)('POST /op/mesas/{id}/dar-entrada %s', async (_nombre, llamar, cuerpo) => {
    const buscar = vi.fn(async () => json(LLAVE, 201));
    const llave = await llamar(crearServicioOp(buscar as unknown as typeof fetch));
    expect(llave).toEqual(LLAVE);
    expect(buscar).toHaveBeenCalledTimes(1);
    const [url, init] = buscar.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`/api/v1/op/mesas/${M}/dar-entrada`);
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('same-origin');
    expect(JSON.parse(String(init.body))).toEqual(cuerpo);
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it.each([
    ['cifras de cinco dígitos', { ...LLAVE, cifras: '48291' }],
    ['cifras con letras', { ...LLAVE, cifras: '48291a' }],
    ['un enlace que no es https', { ...LLAVE, enlace: 'http://carta.cooking/m/llave#abc' }],
    ['sin vencimiento', { ...LLAVE, vence_en: undefined }],
    ['sin cupo', { ...LLAVE, cupo: undefined }],
  ])('una respuesta con %s no se acepta', async (_nombre, cuerpo) => {
    expect(esLlaveDada(cuerpo)).toBe(false);
    const buscar = vi.fn(async () => json(cuerpo, 201));
    await expect(crearServicioOp(buscar as unknown as typeof fetch).darEntrada(M, S)).rejects.toMatchObject({ codigo: 'RESPUESTA_INVALIDA' });
  });

  it('el 409 CERRAR_PRIMERO trae el mensaje del servidor tal cual', () => {
    const f = clasificarFallo(new ErrorApi(409, 'CERRAR_PRIMERO', 'Cierra primero la mesa.', { estado: 'pagada' }));
    expect(f).toEqual({ tipo: 'error', texto: 'Cierra primero la mesa.' });
  });
});

describe('«liberar» con el motivo «No había nadie»', () => {
  // @ac AC-42.20
  it.each([
    ['sin motivo el cuerpo es el de siempre', (s: ReturnType<typeof crearServicioOp>) => s.liberar(M, S, false), { sesion_id: S, con_cargos: false }],
    ['con el motivo', (s: ReturnType<typeof crearServicioOp>) => s.liberar(M, S, false, 'no_habia_nadie'), { sesion_id: S, con_cargos: false, motivo: 'no_habia_nadie' }],
  ])('%s', async (_nombre, llamar, cuerpo) => {
    const op = crearServicioOpSimulado();
    const detalle = await op.servicio.mesa(M);
    const buscar = vi.fn(async () => json(detalle));
    await llamar(crearServicioOp(buscar as unknown as typeof fetch));
    const [url, init] = buscar.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`/api/v1/op/mesas/${M}/liberar`);
    expect(JSON.parse(String(init.body))).toEqual(cuerpo);
  });
});

describe('el mock del personal cumple el contrato de la Spec 004 (Ajv contra mocks/openapi.json)', () => {
  const ok = (nombre: string, valor: unknown) => {
    const r = validador(nombre)(valor);
    expect(r.valido, `${nombre}: ${r.errores}`).toBe(true);
  };

  it('la llave, el piso con su llave en curso, la marca y las dudas, y la comanda con sus etiquetas', async () => {
    const op = crearServicioOpSimulado({ rol: 'capitan' });
    op.abrirMesa(2, [{ alias: 'Ana' }, { alias: 'Beto' }]);
    op.crearComanda(2, undefined, 0, false, { telefonos_en_la_mesa: 5, confirma_en_la_mesa: true });
    op.dudar(2, 'Beto', 2);
    const llave = await op.servicio.darEntrada(idMesa(1), null);
    ok('LlaveDada', llave);
    expect(esLlaveDada(llave)).toBe(true);
    op.entraron(1, 1, false);
    op.marcar(3);
    const piso = await op.servicio.mesas(null);
    expect(piso.sinCambios).toBe(false);
    if (piso.sinCambios) return;
    ok('MesasOp', piso.datos);
    expect(esMesasOp(piso.datos)).toBe(true);
    const mesa1 = piso.datos.mesas.find((m) => m.numero === 1)!;
    expect(mesa1.llave_en_curso).toMatchObject({ cupo: 4, entradas: 1, dada_por: 'personal' });
    expect(piso.datos.mesas.find((m) => m.numero === 2)!.dudas).toBe(1);
    expect(piso.datos.mesas.find((m) => m.numero === 3)!.marcada).toMatchObject({ por: 'personal', por_nombre: 'Marisol' });
    expect(piso.datos.ajustes).toMatchObject({ revisar_min: 80, cerrar_primero_min: 120, sonidos: { amarillo: false, rojo: false, revisar: true, cerrar_primero: false } });
    ok('MesaDetalleOp', await op.servicio.mesa(idMesa(2)));
    ok('ComandasOp', (await op.servicio.comandas(null)).sinCambios ? {} : { comandas: op.comandas, llamadas: [] });
  });

  it('el mock da 409 CERRAR_PRIMERO con la cuenta cerrada o pagada y no da llave; una llave nueva sustituye a la anterior', async () => {
    const op = crearServicioOpSimulado();
    op.abrirMesa(2, [{ alias: 'Ana', cuenta: 'cuenta_cerrada', consumo: 14500 }]);
    const sesion = op.mesas[1]!.sesion_id!;
    await expect(op.servicio.darEntrada(idMesa(2), sesion)).rejects.toMatchObject({ estado: 409, codigo: 'CERRAR_PRIMERO', detalles: { estado: 'cuenta_cerrada' } });
    expect(op.mesas[1]!.llave_en_curso).toBeNull();
    const a = await op.servicio.darEntrada(idMesa(1), null);
    const b = await op.servicio.darEntrada(idMesa(1), null, 2);
    expect(b.cifras).not.toBe(a.cifras);
    expect(op.mesas[0]!.llave_en_curso).toMatchObject({ cupo: 2, entradas: 0 });
    // Una sesión que ya no es la vigente no recibe llave (la que se vio no vale).
    await expect(op.servicio.darEntrada(idMesa(1), sesion)).rejects.toMatchObject({ estado: 409, codigo: 'SESION_NO_VIGENTE' });
  });
});
