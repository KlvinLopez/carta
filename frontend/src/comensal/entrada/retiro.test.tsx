import { screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { metodosDe, validador } from '../../admin/gestion/utilesContrato';
import { ErrorApi } from '../../compartido/http';
import { CODIGO_SEMILLA, type OpcionesEntradaSimulado } from '../../mocks/servicioEntradaSimulado';
import { botonUnirme, montarVisita } from '../llave/utilesPrueba';
import { avanzar, montarMesa } from '../orden/utilesPrueba';
import { claseDeError, detallesDeRechazo } from './errores';
import { crearServicioEntrada } from './servicio';

/**
 * T-4.26 (Spec 004, A14 y A15): lo que se encendía desde fuera de la mesa (la solicitud de entrada y la espera de la mesa por
 * limpiar) ya no existe en el teléfono. Escanear sólo enseña el menú; a la mesa se entra con la llave.
 */
const error = (estado: number, codigo: string, detalles: Record<string, unknown> = {}) => new ErrorApi(estado, codigo, 'm', detalles, 'req', null);
const RETIRADOS = [
  [409, 'MESA_POR_LIMPIAR'],
  [409, 'ESPERA_VENCIDA'],
  [409, 'MESA_OCUPADA'],
  [403, 'RESTAURANTE_CERRADO'],
  [409, 'SOLICITUD_NECESARIA'],
  [409, 'SOLICITUD_VENCIDA'],
  [409, 'SOLICITUD_RESUELTA'],
] as const;

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('los códigos retirados no tienen clase propia', () => {
  it.each(RETIRADOS)('%i %s cae en lo genérico', (estado, codigo) => {
    expect(claseDeError(error(estado, codigo))).toBe('generico');
  });

  it('un 404 SOLICITUD_NO_ENCONTRADA es un 404 como cualquier otro', () => {
    expect(claseDeError(error(404, 'SOLICITUD_NO_ENCONTRADA'))).toBe('no_disponible');
  });

  it('los detalles de un rechazo ya no leen la espera ni el motivo de una solicitud', () => {
    const d = detallesDeRechazo(error(409, 'MESA_POR_LIMPIAR', { restaurante: { nombre: 'La Ceiba', slug: 'la-ceiba' }, mesa_numero: 7, motivo: 'entrada_cerrada', espera_vence_en: '2026-12-13T23:40:00Z', preguntar_cada_s: 5 }));
    expect(Object.keys(d).sort()).toEqual(['mesaNumero', 'puedeCambiarse', 'puedeLlamar', 'restauranteNombre', 'restauranteSlug', 'sesion', 'sigueEnMesa']);
  });
});

describe('el servicio del comensal y el contrato', () => {
  it('no hay `GET /p/solicitud`, y `entrar` manda sólo el código de la mesa (el contrato rechaza un nombre)', async () => {
    const cuerpos: unknown[] = [];
    const buscar = vi.fn(async (_url: string, init?: RequestInit) => {
      cuerpos.push(JSON.parse(String(init?.body)));
      const respuesta = { sesion: { id: 's', estado: 'activa', mesa: { numero: 7, capacidad: 4 }, restaurante: { id: 'r', nombre: 'La Ceiba', slug: 'la-ceiba', logo_url: null, tema: 'vino' } }, miembro: { id: 'm', alias: 'Comensal 1', color_avatar: '#4F1728', rol: 'host' } };
      return new Response(JSON.stringify(respuesta), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    const servicio = crearServicioEntrada(buscar as unknown as typeof fetch);
    expect(Object.keys(servicio)).not.toContain('solicitud');
    expect(Object.keys(servicio)).not.toContain('pedirEntrada');
    await servicio.entrar(CODIGO_SEMILLA);
    expect(buscar.mock.calls.map((c) => c[0])).toEqual(['/api/v1/p/sesion/entrar']);
    expect(cuerpos).toEqual([{ codigo_mesa: CODIGO_SEMILLA }]);
    expect(validador('EntrarCuerpo')(cuerpos[0]).valido).toBe(true);
    expect(validador('EntrarCuerpo')({ codigo_mesa: CODIGO_SEMILLA, alias: 'Luis' }).valido).toBe(false);
    expect(metodosDe('/p/solicitud')).toEqual([]);
  });
});

describe('nada de fuera de la mesa le llega a nadie (AC-42.12)', () => {
  const llamadas = (m: Awaited<ReturnType<typeof montarMesa>>) => m.entrada.llamadas.map((l) => l.metodo);

  // @ac AC-42.12
  it.each([
    // Con la entrada cerrada, la mesa 2 h en rojo o pagada sin limpiar, `POST /p/mesa/ver` responde igual que con la mesa libre.
    ['dentro de horario', {}],
    ['fuera de horario', { abierto: false }],
  ] as [string, OpcionesEntradaSimulado][])('%s, escanear sólo enseña el menú: nadie pregunta solo, nadie pide un nombre y «Unirme» pide la llave', async (_n, entrada) => {
    const m = await montarVisita({ ruta: `/m/${CODIGO_SEMILLA}`, entrada });
    expect(await screen.findByRole('heading', { name: 'La Ceiba' })).toBeInTheDocument();
    await avanzar(10 * 60_000);
    // Sólo se leyó la mesa, una vez: ni `entrar`, ni una solicitud, ni una espera que pregunte cada pocos segundos.
    expect(llamadas(m)).toEqual(['ver']);
    expect(m.entrada.miembros()).toHaveLength(0);
    expect(screen.queryByLabelText('Tu nombre')).toBeNull();
    await m.u.click(await botonUnirme());
    const hoja = await screen.findByRole('dialog');
    expect(within(hoja).getByLabelText('Las seis cifras de la entrada')).toBeInTheDocument();
    expect(llamadas(m)).toEqual(['ver']);
  });

  it.each(RETIRADOS)('si `entrar` respondiera %i %s, el teléfono no se queda esperando ni pregunta solo', async (estado, codigo) => {
    const m = await montarMesa(`/m/${CODIGO_SEMILLA}`, {
      esperarMesa: false,
      preparar: ({ entrada }) => entrada.fallarUnaVez('entrar', error(estado, codigo, { restaurante: { nombre: 'La Ceiba', slug: 'la-ceiba' }, mesa_numero: 7, preguntar_cada_s: 5 })),
    });
    expect(await screen.findByRole('heading', { name: 'Algo salió mal' })).toBeInTheDocument();
    await avanzar(10 * 60_000);
    expect(llamadas(m).filter((x) => x === 'entrar')).toHaveLength(1);
    expect(llamadas(m).filter((x) => x !== 'ver' && x !== 'entrar')).toEqual([]);
    expect(screen.queryByLabelText('Tu nombre')).toBeNull();
  });
});
