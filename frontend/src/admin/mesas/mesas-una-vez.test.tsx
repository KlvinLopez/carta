// Pedir mesas en el panel cuando se pierde la respuesta (T-4.134).
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { crearServicioMesasSimulado, mesaDe, type MesasSimulado } from '../../mocks/servicioMesasSimulado';
import { SIN_RESPUESTA } from '../../mocks/unaVez';
import { guardarIntento, leerIntento, VIGENCIA_INTENTO_MS } from '../gestion/intentos';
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
const escribir = async (u: ReturnType<typeof userEvent.setup>, hoja: HTMLElement, cuantas: string) => {
  await u.clear(within(hoja).getByLabelText('Cuántas mesas'));
  await u.type(within(hoja).getByLabelText('Cuántas mesas'), cuantas);
};
const LUGAR = lugarDeMesas(RESTAURANTE.id);
/** Lo que oye esta pestaña cuando otra escribe en el almacenamiento, que ya lo trae. */
const desdeOtraPestana = (cambio: Record<string, unknown>) =>
  act(async () => {
    const clave = `carta.panel.intento.${LUGAR}`;
    const crudo = JSON.stringify({ ...JSON.parse(window.localStorage.getItem(clave)!), ...cambio });
    window.localStorage.setItem(clave, crudo);
    window.dispatchEvent(new StorageEvent('storage', { key: clave, newValue: crudo, storageArea: window.localStorage }));
  });
/** Retiene la respuesta del próximo `crear`; las mesas ya quedaron. */
function retener(sim: MesasSimulado) {
  const deVerdad = sim.servicio.crear;
  let soltar!: () => void;
  vi.spyOn(sim.servicio, 'crear').mockImplementationOnce(async (...a) => {
    const creadas = await deVerdad(...a);
    await new Promise<void>((r) => (soltar = r));
    return creadas;
  });
  return () => act(async () => soltar());
}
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

describe('una duda que se aclara fuera de esta pantalla', () => {
  /** Pide 4 y se va de Mesas con la respuesta en camino; al volver, está en duda. */
  async function irseYVolver() {
    const primera = await montar();
    const { sim } = primera;
    const contestar = retener(sim);
    await primera.u.click(crear(await abrir(primera.u)));
    primera.vista.unmount();
    const { u } = await montar(sim);
    expect(screen.getByRole('alert')).toHaveTextContent('Pediste 4 mesas y no sabemos si quedaron creadas.');
    return { sim, u, contestar };
  }

  // @ac AC-21.1
  it('la respuesta llega con la pantalla otra vez abierta: lo dice y las enseña sin otro toque ni otra petición', async () => {
    const { sim, contestar } = await irseYVolver();
    await contestar();
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(screen.getByRole('status')).toHaveTextContent('Las 4 mesas que pediste antes ya estaban creadas, así que no creamos otras.');
    expect(titulos()).toHaveLength(habia + 4);
    expect(sim.veces('crear')).toBe(1);
  });

  // @ac AC-21.1
  it('si no se pudieron leer, el aviso sigue y cumple: pedir 6 encuentra las 4', async () => {
    const { sim, u, contestar } = await irseYVolver();
    for (const _ of [1, 2]) sim.fallarUnaVez('listar', SIN_RESPUESTA);
    await contestar();
    const hoja = await abrir(u);
    await escribir(u, hoja, '6');
    expect(within(hoja).getByRole('alert')).toHaveTextContent('si ya están, no se crean otras');
    await u.click(crear(hoja));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sim.mesas()).toHaveLength(habia + 4);
    expect(new Set(sim.claves).size).toBe(1);
    expect(screen.getByRole('status')).toHaveTextContent('Las 4 mesas que pediste antes ya estaban creadas');
  });

  // @ac AC-21.1
  it('llegó antes de que cargara la lista: espera a la de ahora y no la pisa la de antes', async () => {
    const primera = await montar();
    const { sim } = primera;
    const contestar = retener(sim);
    await primera.u.click(crear(await abrir(primera.u)));
    primera.vista.unmount();
    // Las dos lecturas con que se abre salieron antes de que quedaran.
    const viejas = sim.mesas().slice(0, habia);
    const soltar: (() => void)[] = [];
    const espia = vi.spyOn(sim.servicio, 'listar');
    for (const _ of [1, 2]) {
      espia.mockImplementationOnce(async (_rid, opciones) => {
        await new Promise<void>((r) => soltar.push(r));
        return viejas.filter((m) => m.activa === opciones?.activa);
      });
    }
    render(<PantallaMesasConServicio servicio={sim.servicio} restaurante={RESTAURANTE} />);
    await contestar();
    await act(async () => soltar.forEach((s) => s()));
    await waitFor(() => expect(titulos()).toHaveLength(habia + 4));
    expect(screen.getByRole('status')).toHaveTextContent('ya estaban creadas');
  });

  // @ac AC-21.1
  it('otra pestaña lo aclaró y pidió otras sin que ésta lo oyera: «Comprobar» sigue preguntando por las suyas', async () => {
    const primera = await montar();
    const { sim } = primera;
    sim.perderRespuesta();
    await primera.u.click(crear(await abrir(primera.u)));
    await screen.findByText(/no sabemos si tus 4 mesas/);
    primera.vista.unmount();
    const { u } = await montar(sim);
    guardarIntento(LUGAR, { clave: 'de-otras', desde: Date.now(), datos: { cantidad: 9, capacidad: 4 }, quedo: Date.now() });
    await u.click(screen.getByRole('button', { name: 'Comprobar' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Las 4 mesas que pediste antes ya estaban creadas');
    expect(sim.mesas()).toHaveLength(habia + 4);
    expect(new Set(sim.claves).size).toBe(1);
  });

  it('otra pestaña supo que quedaron, o que no: ésta lo dice', async () => {
    const primera = await montar();
    const { sim } = primera;
    sim.perderRespuesta();
    await primera.u.click(crear(await abrir(primera.u)));
    await screen.findByText(/no sabemos si tus 4 mesas/);
    primera.vista.unmount();

    const segunda = await montar(sim);
    await desdeOtraPestana({ quedo: Date.now(), ids: sim.mesas().slice(-4).map((m) => m.id) });
    expect(await screen.findByRole('status')).toHaveTextContent('ya estaban creadas');
    expect(sim.veces('crear')).toBe(1);
    segunda.vista.unmount();

    guardarIntento(LUGAR, { clave: 'k-2', desde: Date.now(), datos: { cantidad: 1, capacidad: 4 } });
    const { u } = await montar(sim);
    await desdeOtraPestana({ no: true });
    expect(await screen.findByRole('alert')).toHaveTextContent('La mesa que pediste antes no se creó. Puedes pedirla otra vez.');
    expect(screen.queryByRole('button', { name: 'Comprobar' })).toBeNull();
    await u.click(crear(await abrir(u)));
    await waitFor(() => expect(sim.mesas()).toHaveLength(habia + 8));
    expect(sim.claves.at(-1)).not.toBe('k-2');
  });

  it('el no llega a una pantalla que ya se cerró: la de ahora lo dice', async () => {
    const primera = await montar();
    const { sim } = primera;
    const mensaje = 'Cada restaurante puede tener hasta 500 mesas activas.';
    let negar!: () => void;
    vi.spyOn(sim.servicio, 'crear').mockImplementationOnce(
      () =>
        new Promise((_, r) => {
          negar = () => r(new ErrorApi(422, 'PAYLOAD_INVALIDO', mensaje, { errores: [{ campo: 'body.cantidad', mensaje, tipo: 'limite_de_mesas' }] }));
        }),
    );
    await primera.u.click(crear(await abrir(primera.u)));
    primera.vista.unmount();
    await montar(sim);
    expect(screen.getByRole('alert')).toHaveTextContent('Pediste 4 mesas y no sabemos');
    await act(async () => negar());
    expect(await screen.findByText('Las 4 mesas que pediste antes no se crearon. Puedes pedirlas otra vez.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Comprobar' })).toBeNull();
  });

  it('quedaron mientras ésta seguía esperando la suya, que se perdió: las lee sin pedirlas otra vez', async () => {
    const { sim, u } = await montar();
    let perder!: () => void;
    const deVerdad = sim.servicio.crear;
    vi.spyOn(sim.servicio, 'crear').mockImplementationOnce(async (...a) => {
      await deVerdad(...a);
      await new Promise<void>((r) => (perder = r));
      throw SIN_RESPUESTA;
    });
    await u.click(crear(await abrir(u)));
    await desdeOtraPestana({ quedo: Date.now(), ids: sim.mesas().slice(-4).map((m) => m.id) });
    await act(async () => perder());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('status')).toHaveTextContent('ya estaban creadas');
    expect(sim.veces('crear')).toBe(1);
  });

  it('si en la lista falta alguna de las que quedaron, no lo da por visto', async () => {
    guardarIntento(LUGAR, { clave: 'k-1', desde: Date.now(), datos: { cantidad: 2, capacidad: 4 } });
    const { sim } = await montar();
    await desdeOtraPestana({ quedo: Date.now(), ids: [sim.mesas()[0]!.id, 'una-que-no-viene'] });
    expect(screen.getByRole('alert')).toHaveTextContent('Pediste 2 mesas y no sabemos si quedaron creadas.');
  });

  // @ac AC-21.1
  it('otra pestaña mandó otra cantidad con la misma clave: el no a ésta no olvida lo de aquélla', async () => {
    const { sim, u } = await montar();
    const mensaje = 'Cada restaurante puede tener hasta 500 mesas activas.';
    let negar!: () => void;
    vi.spyOn(sim.servicio, 'crear').mockImplementationOnce(
      () =>
        new Promise((_, r) => {
          negar = () => r(new ErrorApi(422, 'PAYLOAD_INVALIDO', mensaje, { errores: [{ campo: 'body.cantidad', mensaje, tipo: 'limite_de_mesas' }] }));
        }),
    );
    const hoja = await abrir(u);
    await u.click(crear(hoja));
    const { clave } = leerIntento(LUGAR)!;
    await desdeOtraPestana({ datos: { cantidad: 3, capacidad: 4 } });
    await act(async () => negar());
    expect(await within(hoja).findByText(mensaje)).toBeInTheDocument();
    expect(leerIntento(LUGAR)).toMatchObject({ clave, datos: { cantidad: 3, capacidad: 4 } });
  });

  // @ac AC-21.1
  it('a otra pestaña le dijeron que no a otra cantidad: las de ésta siguen en duda', async () => {
    guardarIntento(LUGAR, { clave: 'k-1', desde: Date.now(), datos: { cantidad: 3, capacidad: 4 } });
    await montar();
    await desdeOtraPestana({ no: true, datos: { cantidad: 100, capacidad: 4 } });
    expect(screen.getByRole('alert')).toHaveTextContent('Pediste 3 mesas y no sabemos si quedaron creadas.');
    expect(screen.queryByText(/no se crearon/)).toBeNull();
  });
});

describe('cuando el servidor ya no recuerda la clave', () => {
  async function enDudaDesdeAyer() {
    const m = await montar();
    m.sim.perderRespuesta();
    const hoja = await abrir(m.u);
    await m.u.click(crear(hoja));
    await within(hoja).findByRole('alert');
    await avanzar(1);
    await cerrar(m.u, hoja);
    m.vista.unmount();
    const otra = await montar(m.sim);
    vi.setSystemTime(Date.now() + VIGENCIA_INTENTO_MS);
    return { sim: m.sim, u: otra.u };
  }
  const CADUCO =
    'Pasó demasiado tiempo y ya no podemos comprobar si las 4 mesas que pediste quedaron creadas. Búscalas en Mesas antes de pedirlas otra vez.';

  // @ac AC-21.1
  it.each(['Comprobar', 'Crear mesas'])('«%s» no manda nada: quita la duda, relee la lista y lo dice', async (boton) => {
    const { sim, u } = await enDudaDesdeAyer();
    const lecturas = sim.veces('listar');
    if (boton === 'Crear mesas') await u.click(crear(await abrir(u)));
    else await u.click(screen.getByRole('button', { name: boton }));
    expect(await screen.findByText(CADUCO)).toBeInTheDocument();
    expect(sim.veces('crear')).toBe(1);
    expect(sim.veces('listar')).toBe(lecturas + 2);
    expect(sim.mesas()).toHaveLength(habia + 4);
    expect(screen.queryByText(/no sabemos si/)).toBeNull();
  });

  it('sin poder releer la lista no la manda a buscar en una vieja: la duda se queda', async () => {
    const { sim, u } = await enDudaDesdeAyer();
    sim.fallarUnaVez('listar', SIN_RESPUESTA);
    await u.click(screen.getByRole('button', { name: 'Comprobar' }));
    expect(await screen.findByText('No pudimos cargar tus mesas. Inténtalo de nuevo.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Comprobar' })).toBeInTheDocument();
    expect(sim.veces('crear')).toBe(1);
  });
});

describe('lo que dice un rechazo, y lo que se cambia con la petición en camino', () => {
  // @ac AC-21.1
  it('que no quepan 100 no dice nada de las 3 que venían en camino', async () => {
    const { sim, u } = await montar();
    const mensaje = 'Cada restaurante puede tener hasta 500 mesas activas.';
    sim.fallarUnaVez('crear', SIN_RESPUESTA);
    sim.fallarUnaVez('crear', new ErrorApi(422, 'PAYLOAD_INVALIDO', mensaje, { errores: [{ campo: 'body.cantidad', mensaje, tipo: 'limite_de_mesas' }] }));
    const hoja = await abrir(u);
    await escribir(u, hoja, '3');
    await u.click(crear(hoja));
    await within(hoja).findByRole('alert');
    await escribir(u, hoja, '100');
    await u.click(crear(hoja));
    expect(await within(hoja).findByText(mensaje)).toBeInTheDocument();
    // Lo que sigue en duda son las 3, también para quien recargue.
    expect(within(hoja).getByText(/Pediste 3 mesas y no sabemos si quedaron creadas/)).toBeInTheDocument();
    expect(leerIntento(LUGAR)).toMatchObject({ clave: sim.claves[0], datos: { cantidad: 3, capacidad: 4 } });
    await sim.servicio.crear(RESTAURANTE.id, { cantidad: 3, capacidad: 4 }, undefined, { clave: sim.claves[0]!, alRepetir: () => undefined });
    await escribir(u, hoja, '3');
    await u.click(crear(hoja));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sim.mesas()).toHaveLength(habia + 3);
  });

  it('dos envíos en el mismo instante son una petición', async () => {
    const { sim, u } = await montar();
    const hoja = await abrir(u);
    const formulario = crear(hoja).closest('form')!;
    act(() => {
      fireEvent.submit(formulario);
      fireEvent.submit(formulario);
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sim.veces('crear')).toBe(1);
  });

  // @ac AC-21.1
  it('si se cambia la cantidad antes de que conteste, dice cuántas quedaron', async () => {
    const { sim, u } = await montar();
    const contestar = retener(sim);
    const hoja = await abrir(u);
    await u.click(crear(hoja));
    await escribir(u, hoja, '6');
    await contestar();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sim.mesas()).toHaveLength(habia + 4);
    expect(screen.getByText('Listo: tus 4 mesas quedaron creadas.')).toBeInTheDocument();
  });
});
