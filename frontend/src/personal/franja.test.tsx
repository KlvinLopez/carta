import { act, fireEvent, within } from '@testing-library/react';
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
    // Con `Retry-After`, la lectura no se repite sola antes del toque.
    op.fallarSiguiente('mesa', new ErrorApi(503, 'SERVICIO_OCUPADO', 'x', {}, null, 60));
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

/**
 * jsdom no coloca nada: la franja ocupa arriba `altoDeFranja()` px a todo lo ancho, cada bloque mide `alto` px y va uno tras
 * otro, y con `empuja()` todos bajan 65 px. El encabezado sólo lo mueve la franja. La página se desplaza como en Safari: corta
 * la fracción de lo que se le pide.
 */
function pantallaQueMide({
  desplaza,
  empuja = () => franja() !== null,
  altoDeFranja = () => 65,
  topDeFranja = () => 0,
  desde = 200,
  alto = 100,
}: {
  desplaza: boolean | (() => boolean);
  empuja?: () => boolean;
  altoDeFranja?: () => number;
  topDeFranja?: () => number;
  desde?: number;
  alto?: number;
}) {
  let corrido = 0;
  const scrollBy = vi.fn((_x: number, y: number) => {
    if (typeof desplaza === 'function' ? desplaza() : desplaza) corrido += Math.trunc(y);
  });
  vi.stubGlobal('scrollBy', scrollBy);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const caja = (top: number, alto: number) => ({ top, bottom: top + alto, height: alto, left: 0, right: 390, width: 390, x: 0, y: top, toJSON: () => null }) as DOMRect;
    if (this.matches('[data-franja]')) return caja(topDeFranja(), altoDeFranja());
    if (this.matches('[data-bajo-franja]')) return caja((franja() ? 65 : 0) - corrido, 100);
    const i = [...document.querySelectorAll('[data-ancla], [data-miembro]')].indexOf(this);
    return i < 0 ? caja(0, 0) : caja(desde + i * alto + (empuja() ? 65 : 0) - corrido, alto);
  });
  return scrollBy;
}

/** Un toque de dedo o ratón en un punto de la pantalla. */
const tocarEn = (u: Awaited<ReturnType<typeof montar>>['u'], nombre: string, y: number) =>
  u.pointer({ keys: '[MouseLeft]', target: screen.getByRole('button', { name: nombre }), coords: { clientX: 100, clientY: y } });
const tocar = (u: Awaited<ReturnType<typeof montar>>['u'], nombre: string) => u.click(screen.getByRole('button', { name: nombre }));
const comanda = (n: number) => within(screen.getByRole('region', { name: `Comanda ${n}` }));
const gente = (o: OpSimulado) => {
  o.abrirMesa(2, [{ alias: 'Ana' }, { alias: 'Beto' }]);
  o.abrirMesa(3, [{ alias: 'Carla' }]);
  o.abrirMesa(4, [{ alias: 'Dora' }]);
};
const sinRed = (op: OpSimulado, metodo: 'mesas' | 'mesa', veces = 40) => {
  for (let i = 0; i < veces; i++) op.fallarSiguiente(metodo, new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'x'));
};

describe('un toque que iba a otra cosa no hace nada', () => {
  /** Dos pedidos sin atender en la mesa 2, ya quietos: el detalle tarda en pintarlos y lo recién llegado no responde. */
  async function dosPedidos() {
    const r = await montarMesa(2, gente);
    r.op.crearComanda(2, undefined, 10, false);
    r.op.crearComanda(2, undefined, 5);
    // En dos tiempos: React pinta al salir de cada espera, y lo recién llegado no responde.
    await avanzar(1000);
    await avanzar(1000);
    return r;
  }
  const estados = (op: OpSimulado) => op.comandas.map((c) => c.estado);

  // @ac AC-13.7
  it('un doble toque en «Atender» no atiende el pedido que sube', async () => {
    const { op, u } = await dosPedidos();
    await u.click(comanda(1).getByRole('button', { name: 'Atender' }));
    await avanzar(250);
    expect(estados(op)).toEqual(['atendida', 'abierta']); // el primer toque sí contó
    await u.click(comanda(2).getByRole('button', { name: 'Atender' }));
    await avanzar(1000);
    expect(estados(op)).toEqual(['atendida', 'abierta']);
    await u.click(comanda(2).getByRole('button', { name: 'Atender' }));
    await avanzar(100);
    expect(estados(op)).toEqual(['atendida', 'atendida']);
  });

  // @ac AC-13.7
  it('atendido el primero desde otro teléfono, un toque justo después no atiende el segundo', async () => {
    const { op, u } = await dosPedidos();
    await act(() => op.servicio.atenderComanda(op.comandas[0]!.id).then(() => undefined));
    // Justo cuando la pantalla lo pinta.
    for (let i = 0; i < 100 && !comanda(1).queryByRole('button', { name: 'Servida' }); i++) await avanzar(20);
    await avanzar(100);
    await u.click(comanda(2).getByRole('button', { name: 'Atender' }));
    await avanzar(1000);
    expect(estados(op)).toEqual(['atendida', 'abierta']);
  });

  // @ac AC-13.7
  it('un doble toque en el «Atender» de la llamada no atiende el pedido', async () => {
    const { op, u } = await montarMesa(2, gente);
    op.crearComanda(2, undefined, 5, false);
    op.crearLlamada(2);
    await avanzar(1000);
    await avanzar(1000);
    await u.click(within(screen.getByText('La mesa llama').closest('section')!).getByRole('button', { name: 'Atender' }));
    await avanzar(250);
    expect(screen.queryByText('La mesa llama')).not.toBeInTheDocument(); // el primer toque sí contó
    await u.click(comanda(1).getByRole('button', { name: 'Atender' }));
    await avanzar(1000);
    expect(estados(op)).toEqual(['abierta']);
  });

  // @ac AC-14.2
  it('la franja que aparece en una mesa que cabe entera no deja que el toque caiga en otro botón, tampoco arriba', async () => {
    pantallaQueMide({ desplaza: false });
    const { op, u } = await montarMesa(3, gente);
    op.crearLlamada(2);
    await avanzar(100);
    expect(franja()).toBeInTheDocument();
    await tocar(u, 'Liberar la mesa');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await tocar(u, 'Agotado');
    expect(titulo(3)).toBeInTheDocument();
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    await tocar(u, 'Liberar la mesa');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  // @ac AC-14.2
  it('al abrir una mesa, la franja que entra con la pantalla no apaga sus botones', async () => {
    pantallaQueMide({ desplaza: false });
    const { op, u } = await montar({ preparar: gente });
    op.crearLlamada(2);
    await avanzar(1000);
    await u.click(screen.getByRole('button', { name: /^Mesa 3,/ }));
    expect(franja()).toBeInTheDocument();
    await tocar(u, 'Cerrar todas las cuentas');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  // @ac AC-14.2
  it('lo que se mueve sin que cambie la franja no apaga el encabezado', async () => {
    pantallaQueMide({ desplaza: false, empuja: () => screen.queryByRole('region', { name: 'Dudas de la mesa' }) !== null });
    const { op, u } = await montarMesa(2, gente);
    await avanzar(1000);
    op.dudar(2, 'Beto');
    await act(async () => op.linea.latir(op.etagMesas()));
    await avanzar(100);
    expect(screen.getByRole('region', { name: 'Dudas de la mesa' })).toBeInTheDocument();
    await tocar(u, 'Agotado');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  // @ac AC-14.2
  it('la barra fija del panel no se mueve con la página: sigue respondiendo', async () => {
    pantallaQueMide({ desplaza: false });
    const { op, u } = await montarMesa(3, gente);
    const tocada = { barra: vi.fn(), fuera: vi.fn() };
    const barra = document.body.appendChild(document.createElement('nav'));
    barra.setAttribute('aria-label', 'Secciones del panel');
    const deLaBarra = barra.appendChild(Object.assign(document.createElement('button'), { onclick: tocada.barra, textContent: 'Menú' }));
    const otro = document.body.appendChild(Object.assign(document.createElement('button'), { onclick: tocada.fuera, textContent: 'Otro' }));
    op.crearLlamada(2);
    await avanzar(100);
    await u.click(deLaBarra);
    await u.click(otro);
    barra.remove();
    otro.remove();
    expect(tocada.barra).toHaveBeenCalledTimes(1);
    expect(tocada.fuera).not.toHaveBeenCalled();
  });

  // @ac AC-14.2
  it('cuando la franja se va y lo de abajo sube, tampoco', async () => {
    pantallaQueMide({ desplaza: false });
    const { op, u } = await montarMesa(3, gente);
    const { id } = op.crearLlamada(2);
    await avanzar(2000);
    await act(() => op.servicio.atenderLlamada(id).then(() => undefined));
    await avanzar(100);
    expect(franja()).not.toBeInTheDocument();
    await tocar(u, 'Liberar la mesa');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  // @ac AC-14.2
  it('en «Turno», sin ningún bloque marcado, basta con que baje el encabezado', async () => {
    pantallaQueMide({ desplaza: false });
    const { op, u } = await montar({ preparar: gente, rol: 'capitan' });
    await u.click(screen.getByRole('button', { name: 'Turno' }));
    await avanzar(1000);
    op.crearLlamada(2);
    await avanzar(100);
    expect(franja()).toBeInTheDocument();
    await tocar(u, 'Cambiar de persona');
    expect(screen.queryByRole('button', { name: /^Entrar como/ })).not.toBeInTheDocument();
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    await tocar(u, 'Cambiar de persona');
    expect((await screen.findAllByRole('button', { name: /^Entrar como / })).length).toBeGreaterThan(0);
  });

  // @ac AC-14.2
  it('si el desplazamiento repone lo que se movió, el toque cuenta', async () => {
    pantallaQueMide({ desplaza: true });
    const { op, u } = await montarMesa(3, gente);
    op.crearLlamada(2);
    await avanzar(100);
    await tocar(u, 'Liberar la mesa');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  // @ac AC-14.2
  it('lo que está en una hoja abierta no se movió: su botón responde', async () => {
    pantallaQueMide({ desplaza: false });
    const { op, u } = await montarMesa(3, gente);
    await tocar(u, 'Cerrar todas las cuentas');
    op.crearLlamada(2);
    await avanzar(100);
    expect(franja()).toBeInTheDocument();
    await u.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Sí, cerrar' }));
    await avanzar(100);
    expect(op.cuantas('cerrarCuentasMesa')).toBe(1);
  });

  // @ac AC-13.7
  it.each([
    ['Dudas', 'Todo bien', (o: OpSimulado) => o.dudar(2, 'Beto')],
    ['Recordatorio', 'Todo bien con la mesa', (o: OpSimulado) => o.ultimaAccion(2, 35)],
    ['Sin movimiento', 'Todo bien', (o: OpSimulado) => o.ultimaAccion(2, 100)],
  ])('%s: recién movida, su «%s» no atiende el toque', async (_tarjeta, boton, preparar) => {
    const { op, u } = await montarMesa(2, (o) => {
      gente(o);
      preparar(o);
    });
    await avanzar(1000);
    op.crearLlamada(2);
    await avanzar(100);
    await tocar(u, boton);
    expect(op.cuantas('todoBien')).toBe(0);
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    await tocar(u, boton);
    expect(op.cuantas('todoBien')).toBe(1);
  });

  // @ac AC-13.7
  it('una tarjeta que sale sola, por lo que hizo otra persona, tampoco deja que el toque caiga en lo que movió', async () => {
    const { op, u } = await montarMesa(2, gente);
    await avanzar(1000);
    op.dudar(2, 'Beto');
    await act(async () => op.linea.latir(op.etagMesas()));
    await avanzar(100);
    expect(screen.getByRole('region', { name: 'Dudas de la mesa' })).toBeInTheDocument();
    await tocar(u, 'Cerrar todas las cuentas');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    await tocar(u, 'Cerrar todas las cuentas');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  // @ac AC-14.2
  it('lo que se mueve por una acción propia no apaga la página: el encabezado sigue respondiendo', async () => {
    pantallaQueMide({ desplaza: false });
    const { op, u } = await montarMesa(3, gente);
    await tocar(u, 'Cerrar todas las cuentas');
    await u.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Sí, cerrar' }));
    await avanzar(100);
    expect(op.cuantas('cerrarCuentasMesa')).toBe(1);
    await tocar(u, 'Agotado');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  // @ac AC-13.7
  it('la tarjeta de la mesa marcada también es un bloque que se mueve', async () => {
    await montarMesa(2, (o) => {
      gente(o);
      o.marcar(2);
    });
    expect(screen.getByText('Marcada: no había nadie').closest('[data-ancla]')).not.toBeNull();
  });
});

describe('la franja no calla ni dice de más', () => {
  // @ac AC-14.2
  it('con el detalle sin pintar, dice también lo de la mesa abierta', async () => {
    const { op, u } = await montar({ preparar: gente });
    sinRed(op, 'mesa');
    await u.click(screen.getByRole('button', { name: /^Mesa 2,/ }));
    op.crearComanda(2, undefined, 9, false);
    op.crearLlamada(4);
    await avanzar(500);
    expect(dice()).toBe('La mesa 4 llama · Ver');
    await avanzar(ESPERA_DEL_DETALLE_MS);
    expect(dice()).toBe('La mesa 2 mandó su pedido y hay 1 más · Ver');
  });

  // @ac AC-14.2
  it('lo que se acaba de atender no se vuelve a decir aunque el piso no llegue', async () => {
    const { op, u } = await montarMesa(2, gente);
    op.crearComanda(2);
    op.crearLlamada(2);
    await avanzar(1000);
    await avanzar(1000);
    sinRed(op, 'mesas');
    await u.click(comanda(1).getByRole('button', { name: 'Atender' }));
    await avanzar(1000);
    await u.click(within(screen.getByText('La mesa llama').closest('section')!).getByRole('button', { name: 'Atender' }));
    await avanzar(ESPERA_DEL_DETALLE_MS + 500);
    expect(franja()).not.toBeInTheDocument();
    await tocar(u, '← Mesas');
    await u.click(screen.getByRole('button', { name: /^Mesa 3,/ }));
    await avanzar(ESPERA_DEL_DETALLE_MS);
    expect(franja()).not.toBeInTheDocument();
  });

  // @ac AC-14.2
  it('tocarla cuando el detalle no lo trae sube al principio y vuelve a pedir la mesa', async () => {
    const subir = vi.fn();
    vi.stubGlobal('scrollTo', subir);
    const { op } = await montarMesa(2, gente);
    // Con `Retry-After`, la lectura no se repite sola antes del toque.
    op.fallarSiguiente('mesa', new ErrorApi(503, 'SERVICIO_OCUPADO', 'x', {}, null, 60));
    op.crearLlamada(2);
    await avanzar(100);
    await avanzar(ESPERA_DEL_DETALLE_MS);
    expect(screen.queryByText('La mesa llama')).not.toBeInTheDocument();
    await avanzar(ESPERA_TRAS_MOVERSE_MS); // recién aparecida no atiende
    const antes = op.cuantas('mesa');
    fireEvent.click(franja()!);
    await avanzar(100);
    expect(op.cuantas('mesa')).toBe(antes + 1);
    expect(subir).toHaveBeenCalledWith(0, 0);
    expect(document.activeElement).toBe(screen.getByText('La mesa llama').closest('section'));
  });

  // @ac AC-14.3
  it('tras «Todo bien», no dice que la mesa sigue sin moverse aunque el piso no llegue', async () => {
    const pantalla = pantallaQueSeVe();
    pantalla.taparDeEntrada('estatus'); // se lee más abajo en la mesa: la franja lo dice estando en ella
    const { op, u } = await montarMesa(2, (o) => {
      dos(o);
      o.cambiarSinMovimiento({ amarillo_min: 2, rojo_min: 40, revisar_min: 3, cerrar_primero_min: 40, sonidos: { amarillo: true, rojo: false, revisar: false, cerrar_primero: false } });
      o.ultimaAccion(2, 0);
      for (const n of [3, 4]) o.ultimaAccion(n, -60);
    });
    await pasar(op, 3);
    expect(dice()).toMatch(/^La mesa 2 lleva/);
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    sinRed(op, 'mesas');
    await tocar(u, 'Todo bien');
    await avanzar(1000);
    expect(op.cuantas('todoBien')).toBe(1);
    expect(franja()).not.toBeInTheDocument();
  });

  // @ac AC-14.3
  it('la segunda zona que suena en la misma mesa se vuelve a decir', async () => {
    const { op, u } = await montarMesa(3, (o) => {
      dos(o);
      o.cambiarSinMovimiento({ amarillo_min: 2, rojo_min: 4, revisar_min: 40, cerrar_primero_min: 40, sonidos: { amarillo: true, rojo: true, revisar: false, cerrar_primero: false } });
      o.ultimaAccion(2, 0);
      for (const n of [3, 4]) o.ultimaAccion(n, -60);
    });
    await pasar(op, 3);
    await tocarFranja();
    await u.click(screen.getByRole('button', { name: '← Mesas' }));
    await u.click(screen.getByRole('button', { name: /^Mesa 3,/ }));
    await avanzar(1000);
    expect(franja()).not.toBeInTheDocument();
    await pasar(op, 2);
    expect(dice()).toMatch(/^La mesa 2 lleva \d+ min sin moverse · Ver$/);
  });
});

describe('quien no ve la pantalla', () => {
  // @ac AC-14.2
  it('de dos avisos que llegan juntos, el segundo se anuncia cuando pasa a ser el que se ve', async () => {
    const { op } = await montarMesa(3, gente);
    op.crearComanda(4, undefined, 5, false);
    op.crearLlamada(2);
    await avanzar(1000);
    expect(anuncio()).toBe('La mesa 4 mandó su pedido');
    await act(() => op.servicio.atenderComanda(op.comandas[0]!.id).then(() => undefined));
    await avanzar(1000);
    expect(anuncio()).toBe('La mesa 2 llama');
  });

  // @ac AC-14.2
  it('si el foco estaba en la franja y otra persona atiende, no queda en el aire', async () => {
    const { op } = await montarMesa(3, gente);
    const { id } = op.crearLlamada(2);
    await avanzar(1000);
    franja()!.focus();
    await act(() => op.servicio.atenderLlamada(id).then(() => undefined));
    await avanzar(1000);
    expect(franja()).not.toBeInTheDocument();
    expect(document.activeElement).toBe(titulo(3));
  });

  // @ac AC-14.2
  it('la región que anuncia queda fuera de lo que una hoja deja inerte', async () => {
    await montarMesa(3, gente);
    expect(screen.getByTestId('anuncio-franja').parentElement).toBe(document.body);
  });
});

describe('un solo «Atender» fijo al pie', () => {
  // @ac AC-13.7
  it('el del pedido más viejo; el de los demás, al final de su tarjeta', async () => {
    const { op } = await montarMesa(2, gente);
    op.crearComanda(2, undefined, 10, false);
    op.crearComanda(2, undefined, 5);
    await avanzar(1000);
    const fijo = (n: number) => comanda(n).getByRole('button', { name: 'Atender' }).closest('[data-fijo]');
    expect(fijo(1)).not.toBeNull();
    expect(fijo(2)).toBeNull();
  });
});

describe('donde estaba la franja no se toca (segunda ronda)', () => {
  const hoja = () => screen.queryByRole('dialog');

  // @ac AC-14.2
  it('el segundo toque de un doble toque en la franja no cae en lo que queda ahí; en el resto de la pantalla, sí', async () => {
    pantallaQueMide({ desplaza: true });
    const { op, u } = await montarMesa(3, gente);
    op.crearLlamada(2);
    await avanzar(1000);
    await avanzar(1000);
    await u.pointer({ keys: '[MouseLeft]', target: franja()!, coords: { clientX: 100, clientY: 30 } });
    expect(titulo(2)).toBeInTheDocument();
    await avanzar(200);
    await tocarEn(u, 'Agotado', 30);
    expect(hoja()).not.toBeInTheDocument();
    await tocarEn(u, 'Agotado', 300);
    expect(hoja()).toBeInTheDocument();
  });

  // @ac AC-14.2
  it('cuenta donde se tocó, aunque la pantalla suba antes de que la franja se vaya', async () => {
    // Pegada arriba con la página bajada; al abrir la otra mesa se sube y queda en su sitio, debajo de la cabecera.
    let arriba = 0;
    pantallaQueMide({ desplaza: true, topDeFranja: () => arriba });
    vi.stubGlobal('scrollTo', () => (arriba = 80));
    const { op, u } = await montarMesa(3, gente);
    op.crearLlamada(2);
    await avanzar(1000);
    await avanzar(1000);
    await u.pointer({ keys: '[MouseLeft]', target: franja()!, coords: { clientX: 100, clientY: 30 } });
    await avanzar(200);
    await tocarEn(u, 'Agotado', 30);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  // @ac AC-13.7
  it('en la mesa abierta, el segundo toque no atiende el pedido que quedó donde estaba la franja', async () => {
    pantallaQueMide({ desplaza: true });
    const pantalla = pantallaQueSeVe();
    const { op, u } = await montarMesa(2, gente);
    op.crearComanda(2, undefined, 10, false);
    op.crearComanda(2, undefined, 5);
    await avanzar(1000);
    await pantalla.ver(op.comandas[1]!.id, false);
    await avanzar(1000);
    await u.pointer({ keys: '[MouseLeft]', target: franja()!, coords: { clientX: 100, clientY: 30 } });
    await pantalla.ver(op.comandas[1]!.id, true);
    await avanzar(200);
    expect(franja()).not.toBeInTheDocument();
    await u.pointer({ keys: '[MouseLeft]', target: comanda(1).getByRole('button', { name: 'Atender' }), coords: { clientX: 100, clientY: 30 } });
    await avanzar(500);
    expect(op.cuantas('atenderComanda')).toBe(0);
  });

  // @ac AC-14.2
  it('si otra persona atiende y la franja se va, un toque donde estaba no hace nada aunque nada se haya corrido', async () => {
    pantallaQueMide({ desplaza: true });
    const { op, u } = await montarMesa(3, gente);
    const { id } = op.crearLlamada(2);
    await avanzar(2000);
    await act(() => op.servicio.atenderLlamada(id).then(() => undefined));
    await avanzar(300);
    expect(franja()).not.toBeInTheDocument();
    await tocarEn(u, 'Cerrar todas las cuentas', 30);
    expect(hoja()).not.toBeInTheDocument();
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    await tocarEn(u, 'Cerrar todas las cuentas', 30);
    expect(hoja()).toBeInTheDocument();
  });

  // @ac AC-14.2
  it('si la franja se encoge, lo que deja de tapar tampoco se toca', async () => {
    pantallaQueMide({ desplaza: true, altoDeFranja: () => (dice()?.includes('más') ? 100 : 65) });
    const { op, u } = await montarMesa(3, gente);
    op.crearLlamada(2);
    const otra = op.crearLlamada(4);
    await avanzar(2000);
    await act(() => op.servicio.atenderLlamada(otra.id).then(() => undefined));
    await avanzar(300);
    expect(dice()).toBe('La mesa 2 llama · Ver');
    await tocarEn(u, 'Cerrar todas las cuentas', 80);
    expect(hoja()).not.toBeInTheDocument();
  });
});

describe('a quién apaga el bloqueo (segunda ronda)', () => {
  // @ac AC-14.2
  it('el teclado y el lector de pantalla no apuntan a un lugar: pasan', async () => {
    pantallaQueMide({ desplaza: false });
    const { op, u } = await montarMesa(3, gente);
    op.crearLlamada(2);
    await avanzar(100);
    screen.getByRole('button', { name: 'Cerrar todas las cuentas' }).focus();
    await u.keyboard('{Enter}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  // @ac AC-13.7
  it('tampoco frena al teclado lo recién llegado a la mesa', async () => {
    const { op, u } = await montarMesa(3, gente);
    op.crearLlamada(3);
    await avanzar(100);
    screen.getByRole('button', { name: 'Cerrar todas las cuentas' }).focus();
    await u.keyboard('{Enter}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  // @ac AC-14.2
  it('lo que está arriba de la franja no se movió: sigue respondiendo', async () => {
    pantallaQueMide({ desplaza: false });
    const { op, u } = await montarMesa(3, gente);
    const arriba = vi.fn();
    const boton = document.body.insertBefore(Object.assign(document.createElement('button'), { onclick: arriba, textContent: 'Restaurante' }), document.body.firstChild);
    op.crearLlamada(2);
    await avanzar(100);
    await u.click(boton);
    boton.remove();
    expect(arriba).toHaveBeenCalledTimes(1);
  });

  // @ac AC-14.2
  it('el aviso de «Reintentando» que empuja los botones también frena el toque', async () => {
    pantallaQueMide({ desplaza: false, empuja: () => screen.queryByText(/Reintentando/) !== null });
    const { op, u } = await montarMesa(3, gente);
    await avanzar(1000);
    op.fallarSiguiente('mesas', new ErrorApi(503, 'SERVICIO_OCUPADO', 'x', {}, null, 60));
    op.dudar(4, 'Dora'); // cambia la versión: la línea hace leer, y esa lectura falla
    await act(async () => op.linea.latir(op.etagMesas()));
    await avanzar(100);
    expect(screen.getByText(/Reintentando/)).toBeInTheDocument();
    await tocar(u, 'Cerrar todas las cuentas');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  // @ac AC-14.2
  it('dos avisos que faltan en el detalle: cada uno se dice a su plazo, no al del último', async () => {
    const { op } = await montarMesa(2, gente);
    sinRed(op, 'mesa');
    op.crearComanda(2);
    await avanzar(100);
    await avanzar(1400);
    op.crearLlamada(2);
    await avanzar(100);
    await avanzar(ESPERA_DEL_DETALLE_MS - 1300);
    expect(dice()).toBe('La mesa 2 mandó su pedido · Ver');
  });
});

describe('lo que faltaba de probar', () => {
  // @ac AC-13.7
  it.each([100.4, 100.5, 100.89])('ocho pedidos seguidos, de %s px cada uno, dejan el botón donde estaba aunque Safari corte la fracción', async (alto) => {
    pantallaQueMide({ desplaza: true, empuja: () => false, desde: 330, alto });
    const { op } = await montarMesa(2, gente);
    const donde = () => screen.getByRole('button', { name: 'Cerrar todas las cuentas' }).closest('[data-ancla]')!.getBoundingClientRect().top;
    const antes = donde();
    for (let i = 0; i < 8; i++) {
      op.crearComanda(2);
      await avanzar(1000);
      expect(Math.abs(donde() - antes)).toBeLessThan(0.51);
    }
    expect(screen.getAllByRole('button', { name: 'Atender' })).toHaveLength(8);
  });

  // @ac AC-13.7
  it('lo que no se pudo desplazar no se repone de golpe cuando la página ya puede', async () => {
    let puede = false;
    const scrollBy = pantallaQueMide({ desplaza: () => puede, empuja: () => false, desde: 330 });
    const { op } = await montarMesa(2, gente);
    op.crearComanda(2);
    await avanzar(1000);
    expect(scrollBy).toHaveBeenCalledWith(0, 100);
    puede = true;
    scrollBy.mockClear();
    op.crearComanda(2);
    await avanzar(1000);
    expect(scrollBy.mock.calls).toEqual([[0, 100]]);
  });

  // @ac AC-13.7
  it('lo que se sigue al desplazar son los botones, no el pedido que espera', async () => {
    const scrollBy = pantallaQueMide({ desplaza: false, empuja: () => false, desde: 330 });
    const { op } = await montarMesa(2, gente);
    op.crearComanda(2, undefined, 10);
    await avanzar(1000);
    scrollBy.mockClear();
    op.crearComanda(2, undefined, 5);
    await avanzar(1000);
    expect(scrollBy).toHaveBeenCalledWith(0, 100);
  });

  // @ac AC-13.7
  it.each([
    ['Recordatorio', { region: 'Llevan', preparar: (o: OpSimulado) => o.ultimaAccion(2, 29) }],
    [
      'Sin movimiento',
      {
        region: 'Sin movimiento',
        preparar: (o: OpSimulado) => {
          o.cambiarSinMovimiento({ revisar_min: 5 });
          o.ultimaAccion(2, 4);
        },
      },
    ],
  ])('%s: sale por el reloj y el toque que iba a otra cosa no cae en lo que movió', async (tarjeta, { preparar }) => {
    const { u } = await montarMesa(2, (o) => {
      gente(o);
      preparar(o);
    });
    const salio = () => (tarjeta === 'Recordatorio' ? screen.queryByText(/¿Todo bien con la mesa\?/) : screen.queryByRole('region', { name: 'Sin movimiento' }));
    await avanzar(1000);
    expect(salio()).not.toBeInTheDocument();
    await avanzar(90_000);
    expect(salio()).toBeInTheDocument();
    await tocar(u, 'Cerrar todas las cuentas');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  // @ac AC-13.7
  it('atender con teclado deja el foco en «Servida», aunque la comanda baje a su lugar', async () => {
    const { op, u } = await montarMesa(2, gente);
    op.crearComanda(2, undefined, 10);
    op.crearComanda(2, undefined, 5);
    await avanzar(1000);
    await avanzar(1000);
    const nodos = () => screen.getAllByLabelText(/^Comanda \d+$/).map((n) => n.getAttribute('aria-label'));
    expect(nodos()).toEqual(['Comanda 1', 'Comanda 2']);
    comanda(1).getByRole('button', { name: 'Atender' }).focus();
    await u.keyboard('{Enter}');
    await avanzar(1000);
    expect(nodos()).toEqual(['Comanda 2', 'Comanda 1']);
    expect(document.activeElement).toBe(comanda(1).getByRole('button', { name: 'Servida' }));
  });
});
