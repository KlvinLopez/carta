import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLayoutEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { crearCliente, ErrorApi } from '../../compartido/http';
import { crearServicioResumenSimulado, resumenSemilla, sinLiberadas } from '../../mocks/servicioResumenSimulado';
import { metodosDe, validador } from '../gestion/utilesContrato';
import { RESTAURANTE } from '../menu/utilesPrueba';
import { crearServicioResumen, type Liberadas, type ServicioResumen } from './servicio';
import { TarjetaResumen } from './TarjetaResumen';

const RID = RESTAURANTE.id;
const TITULO = 'Se liberaron sin cobrar';

type Fila = Liberadas['mesas'][number];

/** `sinLiberadas.hoy` es miércoles 18 de noviembre de 2026. */
const mesa = (numero: number, mas: Partial<Fila> = {}): Fila => ({
  mesa: numero,
  dia: '2026-11-14',
  hora: '22:10',
  quien: 'Ernesto',
  fuiste_tu: false,
  sin_pagar_centavos: 48_000,
  ...mas,
});
const con = (mesas: Fila[], mas: Partial<Liberadas> = {}): Liberadas => ({ ...sinLiberadas, mesas, ...mas });

function montar(liberadas: Liberadas | Error, resumen: Parameters<typeof crearServicioResumenSimulado>[0] = resumenSemilla) {
  const sim = crearServicioResumenSimulado(resumen, liberadas);
  const vista = render(<TarjetaResumen servicio={sim.servicio} rid={RID} />);
  return { sim, u: userEvent.setup(), ...vista };
}
const tabla = () => screen.getByRole('table');
const cargada = () => waitFor(() => expect(tabla()).toHaveAttribute('aria-busy', 'false'));
const lista = () => screen.findByRole('list', { name: TITULO });
const renglones = () => within(screen.getByRole('list', { name: TITULO })).getAllByRole('listitem').map((li) => li.textContent);

async function volverALaPestana() {
  await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('las mesas liberadas sin cobrar, en la tarjeta del panel', () => {
  // @ac AC-29.18
  it('dice de cada una la mesa, el día, la hora, quién y cuánto', async () => {
    montar(con([mesa(5)]));
    await lista();
    expect(renglones()).toEqual(['Mesa 5 · sábado, 22:10 · Ernesto · $480.00']);
    expect(screen.getByRole('heading', { name: TITULO })).toBeInTheDocument();
    expect(screen.getByText('Últimos 30 días')).toBeInTheDocument();
  });

  // @ac AC-29.18
  it('el día se dice «hoy», por su nombre en la última semana y con fecha si es anterior', async () => {
    montar(
      con([
        mesa(1, { dia: '2026-11-18', hora: '00:05' }),
        mesa(2, { dia: '2026-11-12', hora: '09:00' }),
        mesa(3, { dia: '2026-11-11', hora: '23:59' }),
      ]),
    );
    await lista();
    expect(renglones().map((t) => t!.split(' · ')[1])).toEqual(['hoy, 00:05', 'jueves, 09:00', '11 nov, 23:59']);
  });

  // @ac AC-29.18
  it('una de ayer dice su día, no «hoy»', async () => {
    montar(con([mesa(1, { dia: '2026-11-17' })]));
    await lista();
    expect(renglones()[0]).toContain('· martes, 22:10 ·');
  });

  // @ac AC-29.18
  it('el día no se recorre con el teléfono en México', async () => {
    vi.stubEnv('TZ', 'America/Mexico_City');
    expect(new Date('2026-11-14T00:00:00Z').getDate()).toBe(13); // la zona de la prueba sí cambió
    montar(con([mesa(5)]));
    await lista();
    expect(renglones()[0]).toContain('sábado');
  });

  // @ac AC-29.18
  it('«Tú» sólo si fuiste tú; una cuenta sin nombre es «El encargado»', async () => {
    montar(con([mesa(1, { quien: 'Lupe', fuiste_tu: true }), mesa(2, { quien: 'Toño' }), mesa(3, { quien: null }), mesa(4, { quien: null, fuiste_tu: true })]));
    await lista();
    expect(renglones().map((t) => t!.split(' · ')[2])).toEqual(['Tú', 'Toño', 'El encargado']);
    await userEvent.click(screen.getByRole('button', { name: 'Ver las 4' }));
    expect(renglones().map((t) => t!.split(' · ')[2])).toEqual(['Tú', 'Toño', 'El encargado', 'Tú']);
  });

  // @ac AC-29.18
  it('con muchas enseña tres para no tapar el menú, y se ven todas al pedirlo', async () => {
    const veinte = Array.from({ length: 20 }, (_, i) => mesa(i + 1));
    const { u } = montar(con(veinte, { hay_mas: true }));
    await lista();
    expect(renglones()).toHaveLength(3);
    expect(screen.getByText('Hubo más de 20; aquí van las más recientes.')).toBeInTheDocument();
    const boton = screen.getByRole('button', { name: 'Ver las 20' });
    expect(boton).toHaveAttribute('aria-expanded', 'false');
    await u.click(boton);
    expect(renglones()).toHaveLength(20);
    await u.click(screen.getByRole('button', { name: 'Ver menos' }));
    expect(renglones()).toHaveLength(3);
  });

  // @ac AC-29.18
  it('con tres o menos no hay nada que desplegar, ni se habla de más', async () => {
    montar(con([mesa(1), mesa(2), mesa(3)]));
    await lista();
    expect(renglones()).toHaveLength(3);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText(/Hubo más/)).toBeNull();
  });

  // @ac AC-29.18
  it('si no hubo ninguna no aparece nada', async () => {
    const { sim, container } = montar(sinLiberadas);
    await cargada();
    await waitFor(() => expect(sim.pedidosDeLiberadas).toEqual([RID]));
    expect(screen.queryByText(TITULO)).toBeNull();
    expect(container.textContent).toBe('MesasComensales que entraronComandasHoy 18 nov123119Esta semana 481,20477');
  });

  // @ac AC-29.18
  it('a quien no es el dueño (404) no se le dice nada', async () => {
    const { sim } = montar(new ErrorApi(404, 'RECURSO_NO_ENCONTRADO', 'No encontramos lo que buscas.', {}));
    await cargada();
    await waitFor(() => expect(sim.pedidosDeLiberadas).toHaveLength(1));
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText(/liber/i)).toBeNull();
  });

  // @ac AC-29.18
  it('si su lectura falla lo dice junto al resumen, sin quitarlo, y se reintenta', async () => {
    const { sim, u } = montar(new ErrorApi(503, 'SERVICIO_OCUPADO', 'No pudimos calcular el resumen a tiempo.', {}));
    await cargada();
    expect(await screen.findByRole('status')).toHaveTextContent('No pudimos cargar las mesas que se liberaron sin cobrar.');
    expect(tabla()).toBeInTheDocument();
    sim.ponerLiberadas(con([mesa(5)]));
    await u.click(screen.getByRole('button', { name: 'Reintentar' }));
    await lista();
    expect(screen.queryByRole('status')).toBeNull();
    expect(sim.pedidos).toHaveLength(1); // reintentar lo suyo no vuelve a leer el resumen
  });

  it.each([
    ['vacía', undefined],
    ['sin lista', { ...sinLiberadas, mesas: undefined }],
    ['sin el día', { ...sinLiberadas, hoy: '' }],
    ['con una fila rota', { ...sinLiberadas, mesas: [{ ...mesa(1), sin_pagar_centavos: undefined }] }],
    ['con una fila sin día', { ...sinLiberadas, mesas: [{ ...mesa(1), dia: '' }] }],
  ])('una respuesta %s es un fallo de carga, no una pantalla rota', async (_, respuesta) => {
    const servicio: ServicioResumen = {
      leer: () => Promise.resolve(resumenSemilla),
      leerLiberadas: () => Promise.resolve(respuesta as unknown as Liberadas),
    };
    render(<TarjetaResumen servicio={servicio} rid={RID} />);
    expect(await screen.findByRole('status')).toHaveTextContent('No pudimos cargar las mesas');
    await cargada();
  });

  // @ac AC-29.18
  it('un resumen que falla no se lleva las mesas', async () => {
    montar(con([mesa(5)]), new TypeError('sin red'));
    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos cargar las cuentas de hoy.');
    await lista();
    expect(renglones()).toHaveLength(1);
  });

  // @ac AC-29.18
  it('sin resumen (404) las mesas se ven', async () => {
    montar(con([mesa(5)]), new ErrorApi(404, 'RECURSO_NO_ENCONTRADO', 'No.', {}));
    await lista();
    expect(screen.queryByRole('table')).toBeNull();
  });

  // @ac AC-29.18
  it('sin resumen (404) el fallo de las liberadas se dice', async () => {
    montar(new TypeError('sin red'), new ErrorApi(404, 'RECURSO_NO_ENCONTRADO', 'No.', {}));
    expect(await screen.findByRole('status')).toHaveTextContent('No pudimos cargar las mesas');
    expect(screen.queryByRole('table')).toBeNull();
  });

  // @ac AC-29.18
  it('no retrasa el resumen mientras no llega', async () => {
    const servicio: ServicioResumen = {
      leer: () => Promise.resolve(resumenSemilla),
      leerLiberadas: () => new Promise(() => undefined),
    };
    render(<TarjetaResumen servicio={servicio} rid={RID} />);
    await cargada();
    expect(screen.queryByText(TITULO)).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });

  // @ac AC-29.18
  it('se lee al entrar y al volver a la pestaña, sin sondeo', async () => {
    vi.useFakeTimers();
    const { sim } = montar(sinLiberadas);
    await act(async () => void (await vi.advanceTimersByTimeAsync(3_600_000)));
    expect(sim.pedidosDeLiberadas).toEqual([RID]);
    expect(vi.getTimerCount()).toBe(0);
    sim.ponerLiberadas(con([mesa(5)]));
    await volverALaPestana();
    expect(sim.pedidosDeLiberadas).toHaveLength(2);
    expect(renglones()).toHaveLength(1);
  });

  // @ac AC-29.18
  it('al cambiar de restaurante no queda a la vista nada del anterior, ni un cuadro', async () => {
    const lecturas: ((l: Liberadas) => void)[] = [];
    const servicio: ServicioResumen = {
      leer: () => new Promise(() => undefined),
      leerLiberadas: () => new Promise((llega) => void lecturas.push(llega)),
    };
    // Lee la pantalla recién pintada, antes de que corran los efectos de la tarjeta: lo que alcanza a verse.
    const cuadros: string[] = [];
    function Sonda({ rid }: { rid: string }) {
      useLayoutEffect(() => void cuadros.push(document.body.textContent ?? ''), [rid]);
      return null;
    }
    const pantalla = (rid: string) => (
      <>
        <TarjetaResumen servicio={servicio} rid={rid} />
        <Sonda rid={rid} />
      </>
    );
    const { rerender } = render(pantalla(RID));
    await act(async () => lecturas[0]!(con([mesa(5), mesa(6), mesa(7), mesa(8)])));
    await userEvent.click(screen.getByRole('button', { name: 'Ver las 4' }));

    rerender(pantalla('otro'));
    expect(cuadros).toHaveLength(2);
    expect(cuadros[1]).not.toContain('Mesa 5');
    await act(async () => lecturas[1]!(con([mesa(1), mesa(2), mesa(3), mesa(4)])));
    expect(renglones()).toHaveLength(3); // y vuelve plegada
  });
});

describe('el servicio contra el contrato', () => {
  // @ac AC-29.18
  it('pide las liberadas de su restaurante', async () => {
    const respuesta = con([mesa(5)]);
    const pedir = vi.fn(async (_url: URL | string, _init?: RequestInit) =>
      new Response(JSON.stringify(respuesta), { headers: { 'Content-Type': 'application/json' } }),
    );
    const cliente = crearCliente({ token: () => 'tok', fetch: pedir as unknown as typeof fetch });
    expect(await crearServicioResumen(cliente).leerLiberadas(RID)).toEqual(respuesta);
    const url = new URL(String(pedir.mock.calls[0]![0]));
    expect([url.pathname, url.search]).toEqual([`/api/v1/admin/restaurantes/${RID}/liberadas-sin-pago`, '']);
    expect(metodosDe('/admin/restaurantes/{rid}/liberadas-sin-pago')).toEqual(['get']);
    expect(validador('LiberadasSinPago')(respuesta)).toEqual({ valido: true, errores: '[]' });
  });
});
