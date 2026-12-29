import { act, fireEvent } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi, ESTADO_SIN_RED } from '../compartido/http';
import { idMesa, type OpSimulado, type SemillaMiembro } from '../mocks/servicioOpSimulado';
import { ESPERA_TRAS_MOVERSE_MS } from './Mesas';
import { ESPERA_DEL_DETALLE_MS } from './QueMesaLlama';
import { avanzar, montar, montarMesa, ocultar, screen } from './utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  ocultar(false);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** El botón de la franja; `null` sin franja. */
const franja = () => document.querySelector<HTMLButtonElement>('[data-franja] button');
const dice = () => franja()?.textContent?.replace(/\u00a0/g, ' ') ?? null;
const anuncio = () => screen.getByTestId('anuncio-franja').textContent;
const titulo = (n: number) => screen.queryByRole('heading', { name: `Mesa ${n}` });
/** Lo que se ve y lo que se toca: la franja no atiende un toque pegado a su aparición. */
async function tocarFranja() {
  await avanzar(ESPERA_TRAS_MOVERSE_MS);
  fireEvent.click(franja()!);
  await avanzar(50);
}
async function pasar(op: OpSimulado, minutos: number) {
  for (let i = 0; i < minutos * 2; i++) {
    op.linea.latir(op.etagMesas());
    await avanzar(30_000);
  }
}

const UNA: SemillaMiembro[] = [{ alias: 'Ana', consumo: 0 }];
const dos = (o: OpSimulado) => {
  o.abrirMesa(2, UNA);
  o.abrirMesa(3, [{ alias: 'Beto' }]);
  o.abrirMesa(4, [{ alias: 'Carla' }]);
};

/** `IntersectionObserver` de mentira: la prueba dice qué se ve. Sin decir nada, todo lo observado se ve. */
function pantallaQueSeVe() {
  const observados = new Map<Element, (ve: boolean) => void>();
  const fuera = new Set<string>();
  class Falso {
    constructor(private readonly avisar: (e: { target: Element; isIntersecting: boolean }[]) => void) {}
    observe(nodo: Element) {
      const decir = (ve: boolean) => this.avisar([{ target: nodo, isIntersecting: ve }]);
      observados.set(nodo, decir);
      queueMicrotask(() => decir(!fuera.has(nodo.getAttribute('data-aviso')!)));
    }
    disconnect() {
      observados.clear();
    }
  }
  vi.stubGlobal('IntersectionObserver', Falso);
  return {
    async ver(aviso: string, ve: boolean) {
      if (ve) fuera.delete(aviso);
      else fuera.add(aviso);
      await act(async () => {
        for (const [nodo, decir] of observados) if (nodo.getAttribute('data-aviso') === aviso) decir(ve);
      });
    },
    taparDeEntrada: (aviso: string) => fuera.add(aviso),
  };
}

describe('la franja que dice qué mesa llama', () => {
  // @ac AC-14.2
  it('en el detalle de otra mesa dice cuál llama y lleva a ella con un toque', async () => {
    const { op } = await montarMesa(3, dos);
    expect(franja()).not.toBeInTheDocument();
    op.crearLlamada(2);
    await avanzar(1000);
    expect(dice()).toBe('La mesa 2 llama · Ver');
    await tocarFranja();
    expect(titulo(2)).toBeInTheDocument();
    expect(franja()).not.toBeInTheDocument(); // ya la está viendo
    expect(document.activeElement).toBe(screen.getByText('La mesa llama').closest('section'));
  });

  // @ac AC-14.2
  it('cuando otra mesa manda su pedido dice que lo mandó', async () => {
    const { op } = await montarMesa(3, dos);
    op.crearComanda(2);
    await avanzar(1000);
    expect(dice()).toBe('La mesa 2 mandó su pedido · Ver');
    await tocarFranja();
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Comanda 1' }));
  });

  // @ac AC-14.2
  it('si esperan varias nombra la que lleva más tiempo, sea llamada o pedido, y cuántas mesas más hay', async () => {
    const { op } = await montarMesa(3, dos);
    op.crearComanda(4, undefined, 9, false);
    op.crearComanda(2, undefined, 1, false);
    op.crearLlamada(2);
    await avanzar(1000);
    // La 2 cuenta una vez aunque llame y haya pedido.
    expect(dice()).toBe('La mesa 4 mandó su pedido y hay 1 más · Ver');
  });

  // @ac AC-14.2
  it('se va cuando se atiende desde otro teléfono y pasa a la que sigue', async () => {
    const { op } = await montarMesa(3, dos);
    op.crearComanda(4, undefined, 9, false);
    const llamada = op.crearLlamada(2);
    await avanzar(1000);
    expect(dice()).toBe('La mesa 4 mandó su pedido y hay 1 más · Ver');
    await act(() => op.servicio.atenderComanda(op.comandas[0]!.id).then(() => undefined));
    await avanzar(1000);
    expect(dice()).toBe('La mesa 2 llama · Ver');
    await act(() => op.servicio.atenderLlamada(llamada.id).then(() => undefined));
    await avanzar(1000);
    expect(franja()).not.toBeInTheDocument();
  });

  // @ac AC-14.2
  it('en la lista de mesas no sale: la lista ya lo dice', async () => {
    const { op } = await montar({ preparar: dos });
    op.crearLlamada(2);
    op.crearComanda(3);
    await avanzar(1000);
    expect(screen.getByText('Mesa 2 llama')).toBeInTheDocument();
    expect(franja()).not.toBeInTheDocument();
    expect(anuncio()).toBe('');
  });

  // @ac AC-14.2
  it('sale en «Turno», y de ahí lleva a la mesa; «← Mesas» regresa a las mesas', async () => {
    const { op, u } = await montar({ preparar: dos, rol: 'capitan' });
    await u.click(screen.getByRole('button', { name: 'Turno' }));
    op.crearLlamada(2);
    await avanzar(1000);
    expect(dice()).toBe('La mesa 2 llama · Ver');
    await tocarFranja();
    expect(titulo(2)).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: '← Mesas' }));
    expect(screen.getByRole('heading', { name: 'Mesas' })).toBeInTheDocument();
  });

  // @ac AC-14.2
  it('sin red se queda como la lista: no inventa que ya se atendió', async () => {
    const { op } = await montarMesa(3, dos);
    op.crearLlamada(2);
    await avanzar(1000);
    for (let i = 0; i < 50; i++) op.fallarSiguiente('mesas', new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'x'));
    op.crearComanda(4);
    await avanzar(60_000);
    expect(screen.getByText(/Sin conexión/)).toBeInTheDocument();
    expect(dice()).toBe('La mesa 2 llama · Ver');
  });

  // @ac AC-14.2
  it('de la mesa abierta sólo avisa lo que no se ve, y tocarla sube hasta eso', async () => {
    const pantalla = pantallaQueSeVe();
    const bajar = vi.fn();
    Element.prototype.scrollIntoView = bajar;
    const { op } = await montarMesa(2, dos);
    const { id } = op.crearLlamada(2);
    await avanzar(1000);
    expect(franja()).not.toBeInTheDocument(); // la tarjeta está a la vista
    await pantalla.ver(id, false);
    expect(dice()).toBe('La mesa 2 llama · Ver');
    await tocarFranja();
    expect(bajar).toHaveBeenCalledWith({ block: 'start' });
    expect(document.activeElement).toBe(screen.getByText('La mesa llama').closest('section'));
    await pantalla.ver(id, true);
    expect(franja()).not.toBeInTheDocument();
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  // @ac AC-14.2
  it('la llamada de la mesa abierta que el detalle todavía no trae también se dice', async () => {
    const { op } = await montarMesa(2, dos);
    op.fallarSiguiente('mesa', new ErrorApi(503, 'SERVICIO_OCUPADO', 'x'));
    op.crearLlamada(2);
    await avanzar(500);
    expect(franja()).not.toBeInTheDocument(); // el detalle puede venir en camino
    await avanzar(ESPERA_DEL_DETALLE_MS);
    expect(screen.queryByText('La mesa llama')).not.toBeInTheDocument();
    expect(dice()).toBe('La mesa 2 llama · Ver');
  });

  // @ac AC-14.2
  it('dos toques seguidos llevan a una sola mesa: el segundo no salta a la que sigue', async () => {
    const { op } = await montarMesa(3, dos);
    op.crearComanda(4, undefined, 9, false);
    op.crearLlamada(2);
    await avanzar(1000);
    await tocarFranja();
    expect(titulo(4)).toBeInTheDocument();
    expect(dice()).toBe('La mesa 2 llama · Ver');
    fireEvent.click(franja()!);
    await avanzar(50);
    expect(titulo(4)).toBeInTheDocument();
    await tocarFranja();
    expect(titulo(2)).toBeInTheDocument();
  });

  // @ac AC-14.2
  it('se anuncia una vez por aviso nuevo, no en cada lectura ni con los minutos', async () => {
    const { op } = await montarMesa(3, dos);
    op.crearLlamada(2);
    await avanzar(1000);
    expect(anuncio()).toBe('La mesa 2 llama');
    const nodo = screen.getByTestId('anuncio-franja').firstChild;
    op.crearComanda(3); // lectura nueva, de la mesa abierta
    await pasar(op, 3);
    expect(screen.getByTestId('anuncio-franja').firstChild).toBe(nodo);
    op.crearComanda(4);
    await avanzar(1000);
    expect(anuncio()).toBe('La mesa 4 mandó su pedido');
  });

  // @ac AC-14.2
  it('lo que ya se vio en la lista no se anuncia al entrar a otra mesa', async () => {
    const { op, u } = await montar({ preparar: dos });
    op.crearLlamada(2);
    await avanzar(1000);
    await u.click(screen.getByRole('button', { name: /^Mesa 3,/ }));
    await avanzar(1000);
    expect(dice()).toBe('La mesa 2 llama · Ver');
    expect(anuncio()).toBe('');
  });
});

describe('la franja de una mesa sin movimiento', () => {
  const ZONAS = { amarillo_min: 2, rojo_min: 40, revisar_min: 40, cerrar_primero_min: 40, sonidos: { amarillo: true, rojo: false, revisar: false, cerrar_primero: false } };
  /** La 3 abierta y con movimiento reciente; la 2 cruza su zona en el minuto 2. */
  const conZonas = (o: OpSimulado) => {
    dos(o);
    o.cambiarSinMovimiento(ZONAS);
    o.ultimaAccion(2, 0);
    for (const n of [3, 4]) o.ultimaAccion(n, -60);
  };

  // @ac AC-14.3
  it('cuando suena dice de qué mesa y cuánto lleva; se va al abrirla', async () => {
    const { op, u } = await montarMesa(3, conZonas);
    expect(franja()).not.toBeInTheDocument();
    await pasar(op, 3);
    expect(dice()).toBe('La mesa 2 lleva 3 min sin moverse · Ver');
    await tocarFranja();
    expect(titulo(2)).toBeInTheDocument();
    expect(franja()).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: '← Mesas' }));
    await u.click(screen.getByRole('button', { name: /^Mesa 3,/ }));
    await avanzar(1000);
    expect(franja()).not.toBeInTheDocument(); // ya la vio
  });

  // @ac AC-14.3
  it('con los minutos cambia lo que dice y no se vuelve a anunciar', async () => {
    const { op } = await montarMesa(3, conZonas);
    await pasar(op, 3);
    const nodo = screen.getByTestId('anuncio-franja').firstChild;
    expect(anuncio()).toBe('La mesa 2 lleva 2 min sin moverse'); // los que llevaba al sonar
    await pasar(op, 2);
    expect(dice()).toBe('La mesa 2 lleva 5 min sin moverse · Ver');
    expect(screen.getByTestId('anuncio-franja').firstChild).toBe(nodo);
  });

  // @ac AC-14.3
  it('se va cuando la mesa se mueve', async () => {
    const { op } = await montarMesa(3, conZonas);
    await pasar(op, 3);
    expect(franja()).toBeInTheDocument();
    await act(() => op.servicio.todoBien(idMesa(2), op.mesas[1]!.sesion_id!).then(() => undefined));
    await avanzar(1000);
    expect(franja()).not.toBeInTheDocument();
  });

  // @ac AC-14.3
  it('va detrás de llamadas y pedidos', async () => {
    const { op } = await montarMesa(3, conZonas);
    await pasar(op, 3);
    op.crearLlamada(4);
    await avanzar(1000);
    expect(dice()).toBe('La mesa 4 llama y hay 1 más · Ver');
  });
});

describe('el pedido sin atender va primero', () => {
  const bloques = () =>
    [...screen.getByRole('region', { name: /^Mesa \d$/ }).querySelectorAll('[aria-label^="Comanda "], [aria-label="Acciones de la mesa"], [aria-label="Comensales"]')].map((n) => n.getAttribute('aria-label'));
  const conGente = (o: OpSimulado) => {
    o.abrirMesa(2, [{ alias: 'Ana' }, { alias: 'Beto' }]);
  };

  // @ac AC-13.7
  it('antes que los botones de la mesa y que las personas; atendida, vuelve a su lugar', async () => {
    const { op, u } = await montarMesa(2, conGente);
    op.crearComanda(2);
    await avanzar(1000);
    expect(bloques()).toEqual(['Comanda 1', 'Acciones de la mesa', 'Comensales']);
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    const atender = screen.getByRole('button', { name: 'Atender' });
    atender.focus();
    await u.click(atender);
    await avanzar(1000);
    expect(bloques()).toEqual(['Acciones de la mesa', 'Comensales', 'Comanda 1']);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Servida' }));
  });

  // @ac AC-13.7
  it('con dos sin atender va primero la más vieja, y la que ya está en cocina se queda abajo', async () => {
    const { op } = await montarMesa(2, conGente);
    op.crearComanda(2, undefined, 20, false);
    op.crearComanda(2, undefined, 10, false);
    op.crearComanda(2, undefined, 0, false);
    await act(() => op.servicio.atenderComanda(op.comandas[0]!.id).then(() => undefined));
    await avanzar(1000);
    expect(bloques()).toEqual(['Comanda 2', 'Comanda 3', 'Acciones de la mesa', 'Comensales', 'Comanda 1']);
  });

  // @ac AC-13.7
  it('un pedido que entra con una hoja abierta no la cierra', async () => {
    const { op, u } = await montarMesa(2, conGente);
    await u.click(screen.getByRole('button', { name: 'Cerrar todas las cuentas' }));
    const hoja = screen.getByRole('dialog');
    op.crearComanda(2);
    await avanzar(1000);
    expect(screen.getByRole('dialog')).toBe(hoja);
  });

  // @ac AC-13.7
  it('recién llegado el pedido, lo que se movió no atiende el toque; pasado el rato, sí', async () => {
    const { op, u } = await montarMesa(2, conGente);
    op.crearComanda(2);
    await avanzar(100);
    await u.click(screen.getByRole('button', { name: 'Cerrar todas las cuentas' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    await u.click(screen.getByRole('button', { name: 'Cerrar todas las cuentas' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  // @ac AC-13.7
  it('recién atendido desde otro teléfono, lo que sube tampoco; «← Mesas» no se mueve y sí responde', async () => {
    const { op, u } = await montarMesa(2, conGente);
    op.crearComanda(2);
    await avanzar(1000);
    await act(() => op.servicio.atenderComanda(op.comandas[0]!.id).then(() => undefined));
    await avanzar(100);
    await u.click(screen.getByRole('button', { name: 'Cerrar todas las cuentas' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: '← Mesas' }));
    expect(screen.getByRole('heading', { name: 'Mesas' })).toBeInTheDocument();
  });

  // @ac AC-13.7
  it('lo que estaba a la vista se queda donde estaba cuando el pedido entra encima', async () => {
    const correr = vi.fn();
    vi.stubGlobal('scrollBy', correr);
    // jsdom no coloca nada: cada bloque mide 100 px y va uno tras otro, en el orden del documento.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const todos = [...document.querySelectorAll('[data-ancla], [data-miembro]')];
      const i = todos.indexOf(this);
      const top = i < 0 ? 0 : 200 + i * 100;
      return { top, bottom: top + (i < 0 ? 0 : 100), height: i < 0 ? 0 : 100, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => null } as DOMRect;
    });
    const { op } = await montarMesa(2, conGente);
    correr.mockClear();
    op.crearComanda(2);
    await avanzar(1000);
    // Lo de media pantalla bajó 100 px por el pedido nuevo: la página baja lo mismo.
    expect(correr.mock.calls).toEqual([[0, 100]]);
  });
});
