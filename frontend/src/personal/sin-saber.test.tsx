/**
 * La lista de mesas y «Agotado» cuando la respuesta se pierde (T-4.142): el servidor pudo haberlo hecho, así que la pantalla
 * no dice que no. Lee otra vez y, si se ve que quedó, no hay nada que decir; si no se puede leer, dice que no se sabe.
 */
import { act, fireEvent, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi, ESTADO_SIN_RED } from '../compartido/http';
import { idMesa, type OpSimulado } from '../mocks/servicioOpSimulado';
import { ESPERA_TRAS_MOVERSE_MS } from './Mesas';
import { avanzar, montar, ocultar, screen } from './utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  ocultar(false);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const sinRed = () => new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'x');
const con500 = () => new ErrorApi(500, 'ERROR_INTERNO', 'x');
const PERDIDAS = [
  ['sin red', sinRed, true],
  ['con un 500', con500, false],
  ['con un 200 cortado', () => new ErrorApi(200, 'RESPUESTA_INVALIDA', 'x'), false],
] as const;

const alerta = () => screen.queryByRole('alert');
const pasarLaGuarda = () => avanzar(ESPERA_TRAS_MOVERSE_MS + 1);

function esUnaDuda(texto: string, sinConexion: boolean) {
  expect(texto).toMatch(/no sabemos/i);
  expect(texto).not.toMatch(/no pudimos|error/i);
  expect(texto.includes('Sin conexión')).toBe(sinConexion);
}

describe('la lista de mesas', () => {
  /** La mesa 2 llama y la 3 lleva 85 min sin moverse. */
  const preparar = (o: OpSimulado) => {
    o.abrirMesa(2, [{ alias: 'Ana', consumo: 48000 }]);
    o.abrirMesa(3, [{ alias: 'Beto', consumo: 12000 }]);
    o.crearLlamada(2, false);
    o.ultimaAccion(3, 85);
  };
  const ACCIONES = [
    ['atender la llamada', 'atenderLlamada', 'Atender la llamada de la mesa 2', 'Mesa 2: ', 2, 'No sabemos si quedó atendida la llamada. Si la sigues viendo, toca «Atender» otra vez.'],
    ['«Todo bien»', 'todoBien', 'Todo bien en la mesa 3', 'Mesa 3: ', 3, 'No sabemos si quedó «Todo bien». Si la mesa sigue sin movimiento, tócalo otra vez.'],
  ] as const;
  /** El piso no se entera de nada: ni por la línea ni leyendo. */
  const aCiegas = (op: OpSimulado) => {
    op.silenciarAvisos();
    for (let i = 0; i < 20; i++) op.fallarSiguiente('mesas', con500());
  };

  describe.each(ACCIONES)('%s', (_que, metodo, boton, mesa, numero, duda) => {
    const elBoton = () => screen.queryByRole('button', { name: boton });

    // @ac AC-13.5
    // @ac AC-14.1
    it.each(PERDIDAS)('quedó y la respuesta se pierde %s, sin poder leer: dice que no se sabe, de qué mesa y qué hacer', async (_como, error, sinConexion) => {
      const { op, u } = await montar({ preparar });
      aCiegas(op);
      op.perderRespuesta(metodo, error());
      await u.click(elBoton()!);
      const texto = (await screen.findByText(new RegExp(`^${mesa}`, 'm'), { selector: '[role="alert"]' })).textContent!;
      esUnaDuda(texto, sinConexion);
      expect(texto).toBe(`${mesa}${sinConexion ? 'Sin conexión. ' : ''}${duda}`);
    });

    // @ac AC-13.5
    it('con su mesa abierta antes de poder decirlo, lo dice ella; y se va cuando se ve que quedó', async () => {
      const { op, u } = await montar({ preparar });
      op.silenciarAvisos();
      const soltar = op.retener('mesas');
      op.perderRespuesta(metodo, con500());
      const contesta = op.retener(metodo);
      await u.click(elBoton()!);
      await u.click(screen.getByRole('button', { name: new RegExp(`^Mesa ${numero},`) }));
      await screen.findByRole('heading', { name: `Mesa ${numero}` });
      await act(async () => contesta());
      await avanzar(2_000);
      esUnaDuda(alerta()!.textContent!, false);
      await act(async () => soltar());
      await waitFor(() => expect(alerta()).toBeNull());
    });

    // @ac AC-13.5
    // @ac AC-14.1
    it.each(PERDIDAS)('quedó, la respuesta se pierde %s y la lista lo enseña: no hay nada que decir', async (_como, error) => {
      const { op, u } = await montar({ preparar });
      op.silenciarAvisos();
      op.perderRespuesta(metodo, error());
      const dichos: (string | null)[] = [];
      const mira = new MutationObserver(() => void dichos.push(alerta()?.textContent ?? null));
      mira.observe(document.body, { childList: true, subtree: true, characterData: true });
      await u.click(elBoton()!);
      await waitFor(() => expect(elBoton()).toBeNull());
      await avanzar(3_000);
      mira.disconnect();
      expect(dichos.filter(Boolean)).toEqual([]); // ni un momento
    });

    // @ac AC-13.5
    it('no quedó: se dice con la fila a la vista, y otro toque la quita', async () => {
      const { op, u } = await montar({ preparar });
      op.fallarSiguiente(metodo, con500());
      await u.click(elBoton()!);
      esUnaDuda((await screen.findByRole('alert')).textContent!, false);
      if (metodo === 'todoBien') {
        await u.click(elBoton()!); // el mensaje corrió las filas: ese toque pudo ir a la de al lado
        expect(op.cuantas(metodo)).toBe(1);
      }
      await pasarLaGuarda();
      await u.click(elBoton()!);
      await waitFor(() => expect(elBoton()).toBeNull());
      expect(alerta()).toBeNull();
    });

    // @ac AC-13.5
    it('se dijo, y después la lista enseña que sí: el mensaje se va solo', async () => {
      const { op, u } = await montar({ preparar });
      op.silenciarAvisos();
      op.fallarSiguiente('mesas', con500());
      op.perderRespuesta(metodo, con500());
      await u.click(elBoton()!);
      await screen.findByText(new RegExp(`^${mesa}`), { selector: '[role="alert"]' });
      op.silenciarAvisos(false);
      op.linea.latir(op.etagMesas());
      await waitFor(() => expect(elBoton()).toBeNull());
      expect(screen.queryByText(new RegExp(`^${mesa}`))).toBeNull();
    });

    // @ac AC-13.5
    it('si leer tarda, no se calla mientras tanto', async () => {
      const { op, u } = await montar({ preparar });
      op.silenciarAvisos();
      const soltar = op.retener('mesas');
      op.perderRespuesta(metodo, con500());
      await u.click(elBoton()!);
      await avanzar(1_000);
      expect(alerta()).toBeNull();
      await avanzar(1_000);
      esUnaDuda(alerta()!.textContent!, false);
      await act(async () => soltar());
      await waitFor(() => expect(alerta()).toBeNull());
    });

    // @ac AC-13.5
    it('con otra mesa ya abierta, lo que se dijo de ésta también se va cuando se ve que quedó', async () => {
      const otra = numero === 2 ? 3 : 2;
      const { op, u } = await montar({ preparar });
      op.silenciarAvisos();
      op.fallarSiguiente('mesas', con500());
      op.perderRespuesta(metodo, con500());
      const contesta = op.retener(metodo);
      await u.click(elBoton()!);
      await u.click(screen.getByRole('button', { name: new RegExp(`^Mesa ${otra},`) }));
      await screen.findByRole('heading', { name: `Mesa ${otra}` });
      await act(async () => contesta());
      esUnaDuda((await screen.findByText(new RegExp(`^${mesa}`))).textContent!, false);
      op.silenciarAvisos(false);
      op.linea.latir(op.etagMesas());
      await waitFor(() => expect(screen.queryByText(new RegExp(`^${mesa}`))).toBeNull());
    });
  });

  // @ac AC-13.7
  it('al quitarse solo dentro de la mesa sube lo de abajo: un toque pegado no cuenta', async () => {
    // jsdom no coloca nada: el mensaje mide 60 px y, mientras está, baja todos los bloques. La página cabe entera.
    vi.stubGlobal('scrollBy', vi.fn());
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const suyo = this.getAttribute('role') === 'alert' ? 60 : 0;
      const i = [...document.querySelectorAll('[data-ancla], [data-miembro]')].indexOf(this);
      const top = i < 0 ? 0 : 200 + i * 100 + (alerta() ? 60 : 0);
      const height = i < 0 ? suyo : 100;
      return { top, bottom: top + height, height, left: 0, right: 390, width: 390, x: 0, y: top, toJSON: () => null } as DOMRect;
    });
    const { op, u } = await montar({ preparar });
    op.silenciarAvisos();
    const soltar = op.retener('mesas');
    op.perderRespuesta('todoBien', con500());
    await u.click(screen.getByRole('button', { name: 'Todo bien en la mesa 3' }));
    await u.click(screen.getByRole('button', { name: /^Mesa 3,/ }));
    await screen.findByRole('heading', { name: 'Mesa 3' });
    await avanzar(3_000);
    const duda = alerta();
    expect(duda).not.toBeNull();
    const cerrar = screen.getByRole('button', { name: 'Cerrar todas las cuentas' });
    await act(async () => soltar());
    await avanzar(1);
    // Sin buscar nada en medio: con la máquina cargada, buscar tarda más que la guarda.
    fireEvent.click(cerrar, { detail: 1 });
    expect(duda).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    await pasarLaGuarda();
    fireEvent.click(cerrar, { detail: 1 });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  // @ac AC-13.5
  it('un «no» del servidor sigue siendo un no: dice de qué mesa', async () => {
    const { op, u } = await montar({ preparar });
    op.fallarSiguiente('todoBien', new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'x'));
    await u.click(screen.getByRole('button', { name: 'Todo bien en la mesa 3' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Mesa 3: Demasiadas acciones seguidas. Espera un momento.');
    await u.click(screen.getByRole('button', { name: 'Atender la llamada de la mesa 2' }));
    await waitFor(() => expect(alerta()).toBeNull()); // otra acción: lo de antes ya se leyó
  });

  // @ac AC-13.5
  it('un «no» se dice sin esperar a la relectura', async () => {
    const { op, u } = await montar({ preparar });
    const soltar = op.retener('mesas');
    op.fallarSiguiente('todoBien', new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'x'));
    await u.click(screen.getByRole('button', { name: 'Todo bien en la mesa 3' }));
    await avanzar(1);
    expect(alerta()).toHaveTextContent('Demasiadas acciones');
    await act(async () => soltar());
  });

  // @ac AC-14.1
  it('con dos llamadas de la misma mesa, atendida una no hay nada que decir', async () => {
    const { op, u } = await montar({
      preparar: (o) => {
        preparar(o);
        o.crearLlamada(2, false);
      },
    });
    op.silenciarAvisos();
    op.perderRespuesta('atenderLlamada', con500());
    const botones = () => screen.queryAllByRole('button', { name: 'Atender la llamada de la mesa 2' });
    expect(botones()).toHaveLength(2);
    await u.click(botones()[0]!);
    await waitFor(() => expect(botones()).toHaveLength(1));
    await avanzar(3_000);
    expect(alerta()).toBeNull();
  });

  // @ac AC-14.1
  it('no quedó, y la misma mesa llama otra vez: la primera sigue ahí y el mensaje también', async () => {
    const { op, u } = await montar({ preparar });
    op.fallarSiguiente('atenderLlamada', con500());
    await u.click(screen.getByRole('button', { name: 'Atender la llamada de la mesa 2' }));
    await screen.findByRole('alert');
    op.crearLlamada(2);
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Atender la llamada de la mesa 2' })).toHaveLength(2));
    esUnaDuda(alerta()!.textContent!, false);
  });

  // @ac AC-14.1
  it('quitado con otra mesa abierta, no vuelve con la siguiente llamada', async () => {
    const { op, u } = await montar({ preparar });
    op.silenciarAvisos();
    op.fallarSiguiente('mesas', con500());
    op.perderRespuesta('atenderLlamada', con500());
    const contesta = op.retener('atenderLlamada');
    await u.click(screen.getByRole('button', { name: 'Atender la llamada de la mesa 2' }));
    await u.click(screen.getByRole('button', { name: /^Mesa 3,/ }));
    await screen.findByRole('heading', { name: 'Mesa 3' });
    await act(async () => contesta());
    await screen.findByText(/^Mesa 2: No sabemos/);
    op.silenciarAvisos(false);
    op.linea.latir(op.etagMesas());
    await waitFor(() => expect(screen.queryByText(/^Mesa 2: No sabemos/)).toBeNull());
    op.crearLlamada(2);
    await screen.findByRole('button', { name: /^La mesa 2 llama/ });
    expect(screen.queryByText(/^Mesa 2: No sabemos/)).toBeNull();
  });

  // @ac AC-13.5
  it('que la mesa haya cambiado es un aviso, no un error', async () => {
    const { op, u } = await montar({ preparar });
    op.silenciarAvisos();
    await op.servicio.todoBien(idMesa(3), op.mesas.find((m) => m.numero === 3)!.sesion_id!); // otro teléfono: al releer se ve
    op.fallarSiguiente('todoBien', new ErrorApi(409, 'SESION_NO_VIGENTE', 'x'));
    await u.click(screen.getByRole('button', { name: 'Todo bien en la mesa 3' }));
    const dicho = await screen.findByText('Mesa 3: Esta mesa cambió mientras la veías. Ya la actualizamos.');
    expect(dicho).toHaveAttribute('role', 'status');
    await avanzar(1_000);
    expect(dicho).toBeInTheDocument();
  });
});

describe('«Agotado»', () => {
  const COCHINITA = 'Cochinita pibil';
  const POZOLE = 'Pozole rojo';
  const interruptor = (nombre: string) => screen.queryByRole('switch', { name: `${nombre}: agotado` });
  const marcado = (nombre: string) => interruptor(nombre)?.getAttribute('aria-checked') ?? 'no se sabe';
  async function abierto() {
    const r = await montar();
    await r.u.click(screen.getByRole('button', { name: 'Agotado' }));
    await avanzar(400);
    await screen.findByRole('switch', { name: `${COCHINITA}: agotado` });
    return r;
  }
  const sinLeer = (op: OpSimulado, veces = 20) => {
    for (let i = 0; i < veces; i++) op.fallarSiguiente('platillos', sinRed());
  };

  // @ac AC-27.1
  it.each(PERDIDAS)('quedó agotado y la respuesta se pierde %s: no se enseña disponible ni un momento, y se lee cómo quedó', async (_como, error) => {
    const { op, u } = await abierto();
    op.perderRespuesta('marcarDisponible', error());
    const vistos = new Set<string>();
    const mira = new MutationObserver(() => void vistos.add(marcado(COCHINITA)));
    mira.observe(document.body, { childList: true, subtree: true, attributes: true });
    await u.click(interruptor(COCHINITA)!);
    await avanzar(50);
    expect(marcado(COCHINITA)).toBe('no se sabe');
    await avanzar(400);
    mira.disconnect();
    expect(marcado(COCHINITA)).toBe('true');
    expect([...vistos]).not.toContain('false');
    expect(alerta()).toBeNull();
  });

  // @ac AC-27.1
  it('no quedó: se pinta como está y el mensaje dice cuál platillo; otro toque lo marca', async () => {
    const { op, u } = await abierto();
    op.fallarSiguiente('marcarDisponible', con500());
    await u.click(interruptor(COCHINITA)!);
    await avanzar(500);
    expect(marcado(COCHINITA)).toBe('false');
    expect(alerta()!.textContent).toBe(`«${COCHINITA}» sigue disponible. Si lo querías agotado, tócalo otra vez.`);
    await pasarLaGuarda();
    await u.click(interruptor(COCHINITA)!);
    await avanzar(50);
    expect(op.platillos[0]!.disponible).toBe(false);
    expect(alerta()).toBeNull();
  });

  // @ac AC-27.1
  it('al revés, uno agotado que se quiso regresar', async () => {
    const { op, u } = await abierto();
    await u.click(interruptor(COCHINITA)!);
    await avanzar(50);
    op.fallarSiguiente('marcarDisponible', con500());
    await u.click(interruptor(COCHINITA)!);
    await avanzar(500);
    expect(marcado(COCHINITA)).toBe('true');
    expect(alerta()!.textContent).toBe(`«${COCHINITA}» sigue agotado. Si ya hay, tócalo otra vez.`);
  });

  // @ac AC-27.1
  it('sin poder leer: no afirma ninguno de los dos, lo dice con el nombre, y al volver la red se ve cómo quedó', async () => {
    const { op, u } = await abierto();
    op.perderRespuesta('marcarDisponible', sinRed());
    sinLeer(op, 1);
    await u.click(interruptor(COCHINITA)!);
    await avanzar(500);
    expect(marcado(COCHINITA)).toBe('no se sabe');
    expect(alerta()!.textContent).toBe(`Sin conexión: no sabemos si «${COCHINITA}» quedó agotado. Revísalo cuando vuelva la red.`);
    // Ni sí ni no, tampoco en lo que se pinta: con `aria-checked` se vería agotado y sin `data-sin-saber`, disponible.
    const enDuda = screen.getByRole('button', { name: `${COCHINITA}: comprobando` });
    expect(enDuda).not.toHaveAttribute('aria-checked');
    expect(enDuda).toHaveAttribute('data-sin-saber', 'true');
    expect(enDuda).toHaveAttribute('aria-disabled', 'true');
    // Un toque en él no manda nada.
    await pasarLaGuarda();
    await u.click(enDuda);
    expect(op.cuantas('marcarDisponible')).toBe(1);
    await avanzar(3_500); // la lectura se repite sola
    expect(marcado(COCHINITA)).toBe('true');
    expect(alerta()).toBeNull();
  });

  // @ac AC-27.1
  it('dos que no quedaron se nombran juntos', async () => {
    const { op, u } = await abierto();
    for (const nombre of [COCHINITA, POZOLE]) {
      op.fallarSiguiente('marcarDisponible', con500());
      await u.click(interruptor(nombre)!);
      await avanzar(500);
      await pasarLaGuarda();
    }
    expect(alerta()!.textContent).toBe(`«${COCHINITA}» y «${POZOLE}» siguen como estaban. Si los querías cambiar, tócalos otra vez.`);
  });

  // @ac AC-27.1
  it('quien quiso regresarlo lee que no se sabe si quedó disponible', async () => {
    const { op, u } = await abierto();
    await u.click(interruptor(COCHINITA)!);
    await avanzar(50);
    op.perderRespuesta('marcarDisponible', sinRed());
    sinLeer(op, 1);
    await u.click(interruptor(COCHINITA)!);
    await avanzar(500);
    expect(alerta()!.textContent).toBe(`Sin conexión: no sabemos si «${COCHINITA}» quedó disponible. Revísalo cuando vuelva la red.`);
  });

  // @ac AC-27.1
  it('la duda de uno y el «no» de otro se dicen los dos', async () => {
    const { op, u } = await abierto();
    op.perderRespuesta('marcarDisponible', con500());
    sinLeer(op);
    await u.click(interruptor(COCHINITA)!);
    await avanzar(500);
    await pasarLaGuarda();
    op.fallarSiguiente('marcarDisponible', new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'x'));
    await u.click(interruptor(POZOLE)!);
    await avanzar(50);
    expect(alerta()!.textContent).toBe(`Demasiadas acciones seguidas. Espera un momento. No sabemos si «${COCHINITA}» quedó agotado. Búscalo otra vez para ver cómo está.`);
  });

  // @ac AC-27.1
  it('si leer tarda, no se calla mientras tanto', async () => {
    const { op, u } = await abierto();
    op.perderRespuesta('marcarDisponible', con500());
    const soltar = op.retener('platillos');
    await u.click(interruptor(COCHINITA)!);
    await avanzar(1_000);
    expect(alerta()).toBeNull();
    await avanzar(1_000);
    expect(alerta()!.textContent).toBe(`No sabemos si «${COCHINITA}» quedó agotado. Búscalo otra vez para ver cómo está.`);
    soltar();
    await avanzar(50);
    expect(marcado(COCHINITA)).toBe('true');
    expect(alerta()).toBeNull();
  });

  // @ac AC-27.1
  it('dos platillos sin red: los nombra a los dos, y cada uno queda como lo diga el servidor', async () => {
    const { op, u } = await abierto();
    op.perderRespuesta('marcarDisponible', sinRed());
    sinLeer(op, 2);
    await u.click(interruptor(COCHINITA)!);
    await avanzar(1);
    op.fallarSiguiente('marcarDisponible', sinRed());
    await u.click(interruptor(POZOLE)!);
    await avanzar(600);
    expect(alerta()!.textContent).toBe(`Sin conexión: no sabemos cómo quedaron «${COCHINITA}» y «${POZOLE}». Revísalos cuando vuelva la red.`);
    await avanzar(10_000);
    expect([marcado(COCHINITA), marcado(POZOLE)]).toEqual(['true', 'false']);
    expect(alerta()!.textContent).toBe(`«${POZOLE}» sigue disponible. Si lo querías agotado, tócalo otra vez.`);
  });

  // @ac AC-27.1
  it('si se busca otra cosa antes de verlo, no se calla: dice que no se sabe', async () => {
    const { op, u } = await abierto();
    op.perderRespuesta('marcarDisponible', con500());
    await u.click(interruptor(COCHINITA)!);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'pozole' } });
    await avanzar(500);
    expect(interruptor(COCHINITA)).toBeNull();
    expect(alerta()!.textContent).toBe(`No sabemos si «${COCHINITA}» quedó agotado. Búscalo otra vez para ver cómo está.`);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'cochi' } });
    await avanzar(500);
    expect(marcado(COCHINITA)).toBe('true');
    expect(alerta()).toBeNull();
  });

  // @ac AC-27.1
  it('leído que no quedó, buscar otra cosa no lo olvida; cerrar la hoja sí', async () => {
    const { op, u } = await abierto();
    op.fallarSiguiente('marcarDisponible', con500());
    await u.click(interruptor(COCHINITA)!);
    await avanzar(500);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'pozole' } });
    await avanzar(500);
    expect(alerta()!.textContent).toBe(`«${COCHINITA}» sigue disponible. Si lo querías agotado, tócalo otra vez.`);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
    await avanzar(500);
    await u.keyboard('{Escape}');
    await u.click(screen.getByRole('button', { name: 'Agotado' }));
    await avanzar(500);
    expect(marcado(COCHINITA)).toBe('false');
    expect(alerta()).toBeNull();
  });

  // @ac AC-27.1
  it('dos toques: el primero quedó y el segundo es un «no»: se queda en lo que sí quedó', async () => {
    const { op, u } = await abierto();
    const primera = op.retener('marcarDisponible');
    await u.click(interruptor(COCHINITA)!); // agotado: quedó
    await avanzar(1);
    await u.click(interruptor(COCHINITA)!); // y de vuelta: no
    op.fallarSiguiente('marcarDisponible', new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'x'));
    primera();
    await avanzar(50);
    expect(op.platillos[0]!.disponible).toBe(false);
    expect(marcado(COCHINITA)).toBe('true');
    expect(alerta()).toHaveTextContent('Demasiadas acciones');
  });

  // @ac AC-27.1
  it('si el servidor lo aplicó más tarde, «sigue disponible» se quita al verlo', async () => {
    const { op, u } = await abierto();
    op.fallarSiguiente('marcarDisponible', con500());
    await u.click(interruptor(COCHINITA)!);
    await avanzar(500);
    expect(alerta()).not.toBeNull();
    op.platillos[0]!.disponible = false;
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'co' } });
    await avanzar(400);
    expect(marcado(COCHINITA)).toBe('true');
    expect(alerta()).toBeNull();
  });

  // @ac AC-27.1
  it('una lectura que salió antes del toque no dice cómo quedó', async () => {
    const { op, u } = await abierto();
    const viejas = op.retener('platillos'); // la lista de antes de marcar, todavía en camino
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'co' } });
    await avanzar(300);
    op.perderRespuesta('marcarDisponible', con500());
    await u.click(interruptor(COCHINITA)!);
    viejas();
    await avanzar(1);
    expect(marcado(COCHINITA)).not.toBe('false');
    await avanzar(500);
    expect(marcado(COCHINITA)).toBe('true');
    expect(alerta()).toBeNull();
  });

  // @ac AC-27.1
  it('dos toques con la primera petición en camino: va una a la vez, y la primera respuesta no mueve lo que se pidió después', async () => {
    const { op, u } = await abierto();
    const primera = op.retener('marcarDisponible');
    await u.click(interruptor(COCHINITA)!); // agotado
    await avanzar(1);
    await u.click(interruptor(COCHINITA)!); // y de vuelta
    expect(op.cuantas('marcarDisponible')).toBe(1);
    const vistos = new Set<string>();
    const mira = new MutationObserver(() => void vistos.add(marcado(COCHINITA)));
    mira.observe(document.body, { childList: true, subtree: true, attributes: true });
    primera();
    await avanzar(50);
    mira.disconnect();
    expect(op.llamadas.filter((l) => l.metodo === 'marcarDisponible').map((l) => l.argumentos[1])).toEqual([false, true]);
    expect(op.platillos[0]!.disponible).toBe(true);
    expect(marcado(COCHINITA)).toBe('false');
    expect([...vistos]).not.toContain('true');
  });

  // @ac AC-27.1
  it('dos toques y la primera se pierde: lo que vale es lo último que se pidió', async () => {
    const { op, u } = await abierto();
    op.perderRespuesta('marcarDisponible', con500());
    const primera = op.retener('marcarDisponible');
    await u.click(interruptor(COCHINITA)!); // agotado: quedó
    await avanzar(1);
    await u.click(interruptor(COCHINITA)!); // y de vuelta: no salió
    primera();
    await avanzar(1); // que se pinte: la búsqueda se programa después
    await avanzar(500);
    expect(marcado(COCHINITA)).toBe('true');
    expect(alerta()!.textContent).toBe(`«${COCHINITA}» sigue agotado. Si ya hay, tócalo otra vez.`);
  });

  // @ac AC-27.1
  // @ac AC-40.6
  it('si la respuesta se pierde con la página oculta no se busca nada hasta volver', async () => {
    const { op, u } = await abierto();
    op.perderRespuesta('marcarDisponible', sinRed());
    const contesta = op.retener('marcarDisponible');
    await u.click(interruptor(COCHINITA)!);
    ocultar(true);
    const antes = op.cuantas('platillos');
    contesta();
    await avanzar(1); // que se pinte: una búsqueda se programaría después
    await avanzar(5_000);
    expect(op.cuantas('platillos')).toBe(antes);
    ocultar(false);
    await avanzar(400);
    expect(marcado(COCHINITA)).toBe('true');
    expect(alerta()).toBeNull();
  });

  // @ac AC-27.1
  // @ac AC-40.6
  it('oculta, la búsqueda que ya venía en camino salió antes del toque: al volver no dice que no quedó', async () => {
    const { op, u } = await abierto();
    const viejas = op.retener('platillos');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'co' } });
    await avanzar(300);
    op.perderRespuesta('marcarDisponible', con500());
    const contesta = op.retener('marcarDisponible');
    await u.click(interruptor(COCHINITA)!);
    ocultar(true);
    contesta();
    await avanzar(1);
    viejas();
    await avanzar(1);
    expect(screen.queryByText(/sigue disponible/)).toBeNull();
    ocultar(false);
    await avanzar(500);
    expect(marcado(COCHINITA)).toBe('true');
    expect(alerta()).toBeNull();
  });

  // @ac AC-27.1
  it('un «no» del servidor regresa el interruptor, como siempre', async () => {
    const { op, u } = await abierto();
    op.fallarSiguiente('marcarDisponible', new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'x'));
    await u.click(interruptor(COCHINITA)!);
    await avanzar(500);
    expect(marcado(COCHINITA)).toBe('false');
    expect(alerta()!.textContent).toBe('Demasiadas acciones seguidas. Espera un momento.');
  });

  // @ac AC-27.1
  it('con la hoja cerrada mientras tanto, al abrirla no queda nada de antes', async () => {
    const { op, u } = await abierto();
    op.perderRespuesta('marcarDisponible', con500());
    const contesta = op.retener('marcarDisponible');
    await u.click(interruptor(COCHINITA)!);
    await u.keyboard('{Escape}');
    const antes = op.cuantas('platillos');
    contesta();
    await avanzar(3_000);
    expect(op.cuantas('platillos')).toBe(antes);
    await u.click(screen.getByRole('button', { name: 'Agotado' }));
    await avanzar(400);
    expect(marcado(COCHINITA)).toBe('true');
    expect(alerta()).toBeNull();
    expect(within(screen.getByRole('dialog')).queryByText(/no sabemos/i)).toBeNull();
  });
});
