// Pedir mesas en el panel cuando se pierde la respuesta (T-4.134).
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { crearServicioMesasSimulado, mesaDe, type MesasSimulado } from '../../mocks/servicioMesasSimulado';
import { SIN_RESPUESTA } from '../../mocks/unaVez';
import { leerIntento } from '../gestion/intentos';
import { PantallaMesasConServicio } from './PantallaMesas';
import { lugarDeMesas } from './pedido';
import { RESTAURANTE } from './utilesPrueba';

async function avanzar(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function montar(sim: MesasSimulado = crearServicioMesasSimulado()) {
  const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const vista = render(<PantallaMesasConServicio servicio={sim.servicio} restaurante={RESTAURANTE} />);
  await screen.findByRole('button', { name: 'Agregar mesas' });
  return { sim, u, vista };
}

const abrir = async (u: ReturnType<typeof userEvent.setup>) => {
  await u.click(screen.getByRole('button', { name: 'Agregar mesas' }));
  return screen.findByRole('dialog', { name: 'Agregar mesas' });
};
const crear = (hoja: HTMLElement) => within(hoja).getByRole('button', { name: 'Crear mesas' });
/** El de abajo, que sin duda dice «Cancelar». */
const cerrar = (u: ReturnType<typeof userEvent.setup>, hoja: HTMLElement) => u.click(within(hoja).getAllByRole('button', { name: 'Cerrar' }).at(-1)!);
const titulos = () => screen.getAllByRole('heading', { name: /^Mesa \d+$/ }).map((h) => h.textContent);

let habia: number;
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.localStorage.clear();
  habia = crearServicioMesasSimulado().mesas().length;
});
afterEach(() => void vi.useRealTimers());

describe('agregar mesas, si se pierde la respuesta', () => {
  // @ac AC-21.1
  it('ya habían quedado: lo dice, lo repite solo, cierra la hoja y son las que pidió', async () => {
    const { sim, u } = await montar();
    sim.perderRespuesta();
    const hoja = await abrir(u);
    await u.click(crear(hoja));
    expect(await within(hoja).findByRole('alert')).toHaveTextContent(
      'No nos llegó la respuesta y no sabemos si tus 4 mesas quedaron creadas. Lo seguimos comprobando; no se crean de más.',
    );
    await avanzar(5_000);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sim.mesas()).toHaveLength(habia + 4);
    expect(new Set(titulos()).size).toBe(habia + 4);
    expect(new Set(sim.claves).size).toBe(1);
    expect(screen.getByText('Las 4 mesas que pediste antes ya estaban creadas, así que no creamos otras.')).toBeInTheDocument();
  });

  // @ac AC-21.1
  it('no había llegado: tocar otra vez las crea una sola vez y lo confirma', async () => {
    const { sim, u } = await montar();
    sim.fallarUnaVez('crear', SIN_RESPUESTA);
    const hoja = await abrir(u);
    await u.click(crear(hoja));
    await within(hoja).findByRole('alert');
    await u.click(crear(hoja));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sim.mesas()).toHaveLength(habia + 4);
    expect(screen.getByText('Listo: tus 4 mesas quedaron creadas.')).toBeInTheDocument();
  });

  // @ac AC-21.1
  it('cerrar la hoja en duda no la olvida: sigue en la lista, y ahí termina', async () => {
    const { sim, u } = await montar();
    sim.perderRespuesta();
    const hoja = await abrir(u);
    await u.click(crear(hoja));
    await within(hoja).findByRole('alert');
    await cerrar(u, hoja);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('no sabemos si tus 4 mesas quedaron creadas');
    await avanzar(5_000);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(sim.mesas()).toHaveLength(habia + 4);
    expect(screen.getByRole('status')).toHaveTextContent('Las 4 mesas que pediste antes ya estaban creadas');
  });

  // @ac AC-21.1
  it('recargar en duda no manda nada; «Comprobar» trae las que quedaron sin repetir filas', async () => {
    const primera = await montar();
    const { sim } = primera;
    sim.perderRespuesta();
    const hoja = await abrir(primera.u);
    await primera.u.click(crear(hoja));
    await within(hoja).findByRole('alert');
    primera.vista.unmount();

    const { u } = await montar(sim); // la lista ya las trae
    expect(titulos()).toHaveLength(habia + 4);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Pediste 4 mesas y no sabemos si quedaron creadas. Revisa tu conexión y toca «Comprobar»: si ya están, no se crean otras.',
    );
    await avanzar(60_000);
    expect(sim.veces('crear')).toBe(1);
    await u.click(screen.getByRole('button', { name: 'Comprobar' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(titulos()).toHaveLength(habia + 4);
    expect(sim.mesas()).toHaveLength(habia + 4);
  });

  // @ac AC-21.1
  it('si las pedidas llenaron el tope, tocar otra vez en la hoja también las encuentra', async () => {
    const primera = await montar(crearServicioMesasSimulado({ mesas: Array.from({ length: 497 }, (_, i) => mesaDe(i + 1)) }));
    const { sim } = primera;
    sim.perderRespuesta();
    const hoja = await abrir(primera.u);
    await primera.u.clear(within(hoja).getByLabelText('Cuántas mesas'));
    await primera.u.type(within(hoja).getByLabelText('Cuántas mesas'), '3');
    await primera.u.click(crear(hoja));
    await within(hoja).findByRole('alert');
    primera.vista.unmount();

    const { u } = await montar(sim); // ya hay 500
    await u.click(crear(await abrir(u)));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sim.mesas()).toHaveLength(500);
    expect(screen.getByRole('status')).toHaveTextContent('Las 3 mesas que pediste antes ya estaban creadas');
  }, 20_000);

  // @ac AC-21.1
  it('cambiar la cantidad en duda: si las de antes quedaron, no se crean más y lo dice', async () => {
    const { sim, u } = await montar();
    sim.perderRespuesta();
    const hoja = await abrir(u);
    await u.click(crear(hoja));
    await within(hoja).findByRole('alert');
    const cuantas = within(hoja).getByLabelText('Cuántas mesas');
    await u.clear(cuantas);
    await u.type(cuantas, '6');
    expect(within(hoja).getByRole('alert')).toHaveTextContent('Pediste 4 mesas y no sabemos si quedaron creadas. Al tocar «Crear mesas» lo comprobamos');
    await avanzar(60_000);
    expect(sim.veces('crear')).toBe(1);
    await u.click(crear(hoja));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sim.mesas()).toHaveLength(habia + 4);
    expect(screen.getByRole('status')).toHaveTextContent('Las 4 mesas que pediste antes ya estaban creadas, así que no creamos otras.');
  });

  it('si el navegador reenvió la petición por su cuenta, quien tocó una vez no lee que «ya estaban»', async () => {
    const { sim, u } = await montar();
    const crearDeVerdad = sim.servicio.crear;
    vi.spyOn(sim.servicio, 'crear').mockImplementationOnce(async (rid, datos, signal, unaVez) => {
      await crearDeVerdad(rid, datos, signal, unaVez);
      return crearDeVerdad(rid, datos, signal, unaVez);
    });
    await u.click(crear(await abrir(u)));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sim.mesas()).toHaveLength(habia + 4);
    expect(screen.queryByText(/ya estaban creadas|quedaron creadas/)).toBeNull();
  });

  it('pedir más después de que quedaron son otras', async () => {
    const { sim, u } = await montar();
    for (const van of [4, 8]) {
      await u.click(crear(await abrir(u)));
      await waitFor(() => expect(sim.mesas()).toHaveLength(habia + van));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    }
    expect(new Set(sim.claves).size).toBe(2);
    expect(screen.queryByText(/quedaron creadas|ya estaban creadas/)).toBeNull(); // sin duda no hay nada que contar
  });

  it('el tope aclara la duda: con la hoja cerrada lo dice la lista', async () => {
    const { sim, u } = await montar();
    const mensaje = 'Cada restaurante puede tener hasta 500 mesas activas.';
    sim.fallarUnaVez('crear', SIN_RESPUESTA);
    sim.fallarUnaVez('crear', new ErrorApi(422, 'PAYLOAD_INVALIDO', mensaje, { errores: [{ campo: 'body.cantidad', mensaje, tipo: 'limite_de_mesas' }] }));
    const hoja = await abrir(u);
    await u.click(crear(hoja));
    await within(hoja).findByRole('alert');
    await cerrar(u, hoja);
    await avanzar(5_000);
    expect(screen.getByRole('alert')).toHaveTextContent(mensaje);
    expect(screen.queryByRole('button', { name: 'Comprobar' })).toBeNull();
    expect(leerIntento(lugarDeMesas(RESTAURANTE.id))).toBeNull();
  });

  it('algo que no es una lista tampoco es un «no»', async () => {
    const { sim, u } = await montar();
    vi.spyOn(sim.servicio, 'crear').mockResolvedValueOnce({} as never);
    const hoja = await abrir(u);
    await u.click(crear(hoja));
    expect(await within(hoja).findByRole('alert')).toHaveTextContent('no sabemos si tus 4 mesas');
  });
});
