/**
 * T-4.154 (Spec 012, B66 a B71): la app del mesero con «Pedidos» junto a «Mesas», cuántas mesas están ocupadas y cuánto
 * lleva la gente sentada en cada una (AC-50.30 a AC-50.34).
 */
import { act, fireEvent, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi, ESTADO_SIN_RED } from '../compartido/http';
import { idMesa, SLUG_SIMULADO, type OpSimulado, type SemillaMiembro } from '../mocks/servicioOpSimulado';
import { ESPERA_TRAS_MOVERSE_MS } from './Mesas';
import { RESALTADO_MS } from './usePiso';
import { avanzar, entrarConPin, montar, ocultar, screen } from './utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date('2026-12-30T20:00:00Z'));
  ocultar(false);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const BASE = `/staff/${SLUG_SIMULADO}`;
const PEDIDOS = `${BASE}/pedidos`;

const UNA: SemillaMiembro[] = [{ alias: 'Ana', consumo: 0 }];
/** Las mesas 2, 3 y 4 con alguien sentado. */
const tres = (o: OpSimulado) => {
  o.abrirMesa(2, UNA);
  o.abrirMesa(3, [{ alias: 'Beto' }]);
  o.abrirMesa(4, [{ alias: 'Carla' }]);
};
const hace = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

/** El título de la lista, como en la maqueta. La pestaña y el nombre de la región siguen siendo «Pedidos». */
const TITULO = 'Pedidos, el que más espera primero';
const sinDuros = (t: string | null | undefined) => t?.replace(/\u00a0/g, ' ');
const chip = (nombre: RegExp | string) => screen.getByRole('button', { name: nombre });
const pestanas = () => within(screen.getByRole('group', { name: 'Secciones' })).getAllByRole('button').map((b) => b.textContent?.replace(/\u00a0/g, ' '));
const lista = () => screen.getByRole('region', { name: 'Pedidos' });
/** Los pedidos en el orden en que se ven, por su nombre. */
const orden = () => within(lista()).queryAllByRole('region').map((r) => r.getAttribute('aria-label'));
const pedido = (mesa: number, comanda = 1) => within(lista()).getByRole('region', { name: `Mesa ${mesa}, comanda ${comanda}` });
const boton = (mesa: number, nombre: 'Atender' | 'Servida') => within(pedido(mesa)).getByRole('button', { name: nombre });
const enPedidos = (opciones: Parameters<typeof montar>[0] = {}) => montar({ ruta: PEDIDOS, esperarMesas: false, preparar: tres, ...opciones }).then(async (r) => {
  await screen.findByRole('heading', { name: TITULO });
  return r;
});
/** Un toque de dedo, sin los retrasos de `userEvent`: la guarda se mide en milisegundos. */
const tocar = (el: Element) => fireEvent.click(el, { detail: 1 });

describe('«Pedidos» junto a «Mesas»', () => {
  // @ac AC-50.30
  it('un mesero lo ve con cuántas faltan por servir: las nuevas y las de cocina, no las servidas', async () => {
    const { op } = await montar({ preparar: tres });
    expect(pestanas()).toEqual(['Mesas', 'Pedidos · 0']);
    const una = op.crearComanda(2);
    op.crearComanda(3);
    const tresa = op.crearComanda(4);
    await avanzar(1000);
    expect(pestanas()).toEqual(['Mesas', 'Pedidos · 3']);
    await act(async () => void (await op.servicio.atenderComanda(una.id)));
    await avanzar(1000);
    expect(pestanas()).toEqual(['Mesas', 'Pedidos · 3']); // en cocina sigue faltando
    await act(async () => void (await op.servicio.atenderComanda(tresa.id)));
    await act(async () => void (await op.servicio.servirComanda(tresa.id)));
    await avanzar(1000);
    expect(pestanas()).toEqual(['Mesas', 'Pedidos · 2']);
  });

  // @ac AC-50.30
  it('el capitán ve las tres secciones', async () => {
    await montar({ preparar: tres, rol: 'capitan' });
    expect(pestanas()).toEqual(['Mesas', 'Pedidos · 0', 'Turno']);
  });

  // @ac AC-50.30
  it('tiene su dirección: recargar ahí se queda, y la marcada es «Pedidos»', async () => {
    await enPedidos();
    expect(chip(/^Pedidos/)).toHaveAttribute('aria-pressed', 'true');
    expect(chip('Mesas')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('heading', { name: 'Mesas' })).not.toBeInTheDocument();
  });

  // @ac AC-50.30
  it('ir y volver entre «Mesas», «Pedidos» y «Turno» no amontona historial', async () => {
    const { u, atras } = await montar({ preparar: tres, rol: 'capitan' });
    await u.click(screen.getByRole('button', { name: /^Mesa 2,/ }));
    await screen.findByRole('heading', { name: 'Mesa 2' });
    await u.click(screen.getByRole('button', { name: '← Mesas' }));
    await screen.findByRole('heading', { name: 'Mesas' });
    for (let i = 0; i < 2; i++) {
      await u.click(chip(/^Pedidos/));
      await screen.findByRole('heading', { name: TITULO });
      await u.click(chip('Turno'));
      await screen.findByRole('heading', { name: 'Turno de hoy' });
      await u.click(chip(/^Pedidos/));
      await screen.findByRole('heading', { name: TITULO });
      await u.click(chip('Mesas'));
      await screen.findByRole('heading', { name: 'Mesas' });
    }
    atras();
    await screen.findByRole('heading', { name: 'Mesa 2' });
  });

  // @ac AC-50.30
  it('entrar con PIN empieza en «Mesas», aunque la dirección fuera la de «Pedidos»', async () => {
    const { u } = await enPedidos();
    await u.click(screen.getByRole('button', { name: 'Cambiar de persona' }));
    await entrarConPin(u, 'Luis Ortega');
    await screen.findByRole('heading', { name: 'Mesas' });
    expect(screen.queryByRole('heading', { name: TITULO })).not.toBeInTheDocument();
  });
});

describe('la lista de lo que falta por servir', () => {
  // @ac AC-50.31
  it('la que lleva más tiempo primero, cada una con su mesa, cuánto lleva, en qué está y lo que pidió cada quien', async () => {
    const { op } = await enPedidos();
    const nueva = op.crearComanda(3, [{ nombre: 'Pozole rojo', cantidad: 1, notas: 'sin cebolla' }], 4.5, false, { confirma_en_la_mesa: true, telefonos_en_la_mesa: 1 });
    const enCocina = op.crearComanda(2, [{ nombre: 'Cochinita pibil', cantidad: 2 }], 12.5, false);
    await act(async () => void (await op.servicio.atenderComanda(enCocina.id)));
    await avanzar(1000);

    expect(orden()).toEqual(['Mesa 2, comanda 1', 'Mesa 3, comanda 1']);
    const dos = pedido(2);
    expect(sinDuros(dos.textContent)).toContain('Hace 12 min · Comanda 1 · atendió Luis Ortega');
    expect(dos).toHaveTextContent('En cocina');
    expect(dos).toHaveTextContent('2 × Cochinita pibil');
    expect(boton(2, 'Servida')).toHaveAccessibleDescription(/Tócalo cuando la lleves a la mesa\./);
    const tresa = pedido(3);
    expect(tresa).toHaveTextContent('Hace 4 min');
    expect(tresa).toHaveTextContent('Nueva');
    expect(tresa).toHaveTextContent('Beto');
    expect(tresa).toHaveTextContent('1 × Pozole rojo — sin cebolla');
    expect(tresa).toHaveTextContent('Confirma en la mesa');
    expect(tresa).toHaveTextContent('1 teléfono en la mesa');
    expect(boton(3, 'Atender')).toHaveAccessibleDescription('Mesa 3');
    // Cancelar un platillo se queda en la mesa.
    expect(within(lista()).queryByRole('button', { name: /Cancelar/ })).not.toBeInTheDocument();
    expect(op.cuantas('comandas')).toBeGreaterThan(0);
    expect(nueva.id).toBeTruthy();
  });

  // @ac AC-50.31
  it('para verlos juntos: la mesa y en qué está en un renglón, lo demás en una línea, sin «Total estimado»', async () => {
    const { op } = await enPedidos();
    op.crearComanda(3, [{ nombre: 'Pozole rojo', cantidad: 1 }], 4.5, true, { confirma_en_la_mesa: true, telefonos_en_la_mesa: 3 });
    await avanzar(1000);
    expect(within(lista()).getByRole('heading', { level: 2 })).toHaveTextContent(TITULO);
    const tarjeta = pedido(3);
    // La primera fila: «Mesa 3» y, en el mismo renglón, el chip con su estado (sin minutos).
    const mesa = within(tarjeta).getByRole('button', { name: 'Mesa 3' });
    expect(within(mesa.parentElement!).getByText('Nueva')).toBeInTheDocument();
    // Debajo, todo junto; no hay renglón aparte de la comanda ni de los teléfonos.
    expect(sinDuros(mesa.parentElement!.nextElementSibling?.textContent)).toBe('Hace 4 min · Comanda 1 · 3 teléfonos en la mesa');
    // Partida en dos renglones, «3» no se queda lejos de «teléfonos».
    expect(mesa.parentElement!.nextElementSibling?.textContent).toContain('3\u00a0teléfonos');
    expect(within(tarjeta).queryByText('Comanda 1')).not.toBeInTheDocument();
    expect(within(tarjeta).queryByText('3 teléfonos en la mesa')).not.toBeInTheDocument();
    expect(tarjeta).not.toHaveTextContent('Total');
    // El nombre de quien lo pidió se queda, sin su círculo: es a quien se le lleva.
    expect(within(tarjeta).getByRole('heading', { name: 'Beto' })).toBeInTheDocument();
    expect(within(tarjeta).queryByRole('img')).not.toBeInTheDocument();
    expect(within(tarjeta).getByText('Confirma en la mesa')).toBeInTheDocument();
  });

  // @ac AC-50.31
  it('dentro de la mesa la tarjeta sigue como estaba: su renglón «Comanda 1», sus teléfonos aparte y el total', async () => {
    const { op, u } = await enPedidos();
    op.crearComanda(3, [{ nombre: 'Pozole rojo', cantidad: 1 }], 4.5, true, { telefonos_en_la_mesa: 3 });
    await avanzar(1000);
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    await u.click(within(pedido(3)).getByRole('button', { name: 'Mesa 3' }));
    await screen.findByRole('heading', { name: 'Mesa 3' });
    const tarjeta = await screen.findByRole('region', { name: 'Comanda 1' });
    expect(within(tarjeta).getByText('Comanda 1').tagName).toBe('STRONG');
    expect(within(tarjeta).getByText('Hace 4 min')).toBeInTheDocument();
    expect(within(tarjeta).getByText('3 teléfonos en la mesa')).toBeInTheDocument();
    expect(within(tarjeta).getByText('Total estimado $145.00')).toBeInTheDocument();
    expect(within(tarjeta).getByRole('img', { name: 'Beto' })).toBeInTheDocument();
  });

  // @ac AC-50.31
  it('atender la deja en su sitio con «Servida», y servirla la saca; vacía dice «Todo servido.»', async () => {
    const { op, u } = await enPedidos();
    op.crearComanda(2, undefined, 9, false);
    op.crearComanda(3, undefined, 1);
    await avanzar(1000);
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    await u.click(boton(2, 'Atender'));
    expect(orden()).toEqual(['Mesa 2, comanda 1', 'Mesa 3, comanda 1']); // se ordena por cuándo llegó
    expect(pedido(2)).toHaveTextContent('En cocina');
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    await u.click(boton(2, 'Servida'));
    expect(orden()).toEqual(['Mesa 3, comanda 1']);
    await avanzar(1000);
    await u.click(boton(3, 'Atender'));
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    await u.click(boton(3, 'Servida'));
    await avanzar(1000);
    expect(orden()).toEqual([]);
    expect(within(lista()).getByText('Todo servido.')).toBeInTheDocument();
    expect(op.comandas.map((c) => c.estado)).toEqual(['servida', 'servida']);
  });

  // @ac AC-50.31
  it('lo que contesta «Atender» o «Servida» se pinta sin esperar a la siguiente lectura del piso', async () => {
    const { op, u } = await enPedidos();
    op.crearComanda(2, undefined, 1);
    await avanzar(1000);
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    op.retener('mesas'); // el piso no vuelve a contestar
    await u.click(boton(2, 'Atender'));
    expect(pedido(2)).toHaveTextContent('En cocina');
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    await u.click(boton(2, 'Servida'));
    expect(orden()).toEqual([]);
  });

  // @ac AC-50.31
  it('sólo la primera de la lista deja su «Atender» fijo: más abajo, al asomar, taparía su número de mesa', async () => {
    const { op, u } = await enPedidos();
    op.crearComanda(2, undefined, 9);
    op.crearComanda(3, undefined, 1, false);
    await avanzar(1000);
    const fijo = (mesa: number) => boton(mesa, 'Atender').closest('[data-fijo]') !== null;
    expect([fijo(2), fijo(3)]).toEqual([true, false]);
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    await u.click(boton(2, 'Atender'));
    // La primera ya está en cocina: la que sigue sin atender está más abajo y no se fija.
    expect(fijo(3)).toBe(false);
  });

  // @ac AC-50.31
  it('tocar el pedido lleva a su mesa', async () => {
    const { op, u } = await enPedidos();
    op.crearComanda(3);
    await avanzar(1000);
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    await u.click(within(pedido(3)).getByRole('button', { name: 'Mesa 3' }));
    await screen.findByRole('heading', { name: 'Mesa 3' });
  });

  // @ac AC-50.31
  it('la de una mesa que ya se liberó no se queda, ni la de otra sesión de la misma mesa', async () => {
    const { op } = await enPedidos();
    op.crearComanda(2, undefined, 5, false);
    op.crearComanda(3, undefined, 2, false);
    // Como la leería un worker atrasado: de la mesa 4, pero de la gente que ya se fue.
    op.crearComanda(4, undefined, 8, true, { sesion_id: '0f000000-0000-4000-8000-0000000000ff' });
    await avanzar(1000);
    expect(orden()).toEqual(['Mesa 2, comanda 1', 'Mesa 3, comanda 1']);
    expect(pestanas()).toEqual(['Mesas', 'Pedidos · 2']);
    await act(async () => void (await op.comoDueno(() => op.servicio.liberar(idMesa(2), op.mesas[1]!.sesion_id!, true))));
    await avanzar(1000);
    expect(orden()).toEqual(['Mesa 3, comanda 1']);
    expect(pestanas()).toEqual(['Mesas', 'Pedidos · 1']);
  });

  // @ac AC-13.2
  it('un pedido nuevo suena y se resalta 10 s ahí, como en la lista', async () => {
    const { op, alerta } = await enPedidos();
    op.crearComanda(2);
    await avanzar(1000);
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
    expect(pedido(2)).toHaveAttribute('data-resaltada');
    await avanzar(RESALTADO_MS);
    expect(pedido(2)).not.toHaveAttribute('data-resaltada');
  });
});

describe('lo que se toca en «Pedidos» cuando algo se mueve', () => {
  const dos = async () => {
    const r = await enPedidos();
    r.op.crearComanda(2, undefined, 9, false);
    r.op.crearComanda(3, undefined, 1);
    await avanzar(1000);
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    return r;
  };
  const atendidas = (op: OpSimulado) => op.cuantas('atenderComanda');

  // @ac AC-50.32
  it('justo cuando sale una, el toque que iba a ella no cae en la siguiente', async () => {
    const { op } = await dos();
    await act(async () => void (await op.servicio.atenderComanda(op.comandas[0]!.id)));
    await avanzar(1000);
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    const antes = atendidas(op);
    await act(async () => void (await op.servicio.servirComanda(op.comandas[0]!.id)));
    await avanzar(50);
    expect(orden()).toEqual(['Mesa 3, comanda 1']);
    tocar(boton(3, 'Atender'));
    await avanzar(50);
    expect(atendidas(op)).toBe(antes);
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    tocar(boton(3, 'Atender'));
    await avanzar(50);
    expect(atendidas(op)).toBe(antes + 1);
  });

  // @ac AC-50.32
  it('también al entrar una y al cambiar «Atender» por «Servida», y el toque en la mesa', async () => {
    const { op } = await dos();
    op.crearComanda(4);
    await avanzar(50);
    tocar(boton(2, 'Atender'));
    tocar(within(pedido(3)).getByRole('button', { name: 'Mesa 3' }));
    await avanzar(50);
    expect(atendidas(op)).toBe(0);
    expect(screen.queryByRole('heading', { name: 'Mesa 3' })).not.toBeInTheDocument();
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    // La de la mesa 2 cambia a «En cocina» desde otro teléfono: lo de abajo se corre.
    await act(async () => void (await op.servicio.atenderComanda(op.comandas[0]!.id)));
    await avanzar(50);
    tocar(boton(3, 'Atender'));
    await avanzar(50);
    expect(atendidas(op)).toBe(1);
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    tocar(boton(3, 'Atender'));
    await avanzar(50);
    expect(atendidas(op)).toBe(2);
  });
});

describe('cuando una acción de «Pedidos» falla (las reglas de la lista, T-4.142)', () => {
  const sinRed = () => new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'x');
  const una = async () => {
    const r = await enPedidos();
    r.op.crearComanda(2, undefined, 3);
    await avanzar(1000);
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    return r;
  };

  // @ac AC-50.31
  it('un 409 se dice con su mesa delante', async () => {
    const { op, u } = await una();
    op.fallarSiguiente('atenderComanda', new ErrorApi(409, 'COMANDA_CANCELADA', 'Esta comanda se canceló.'));
    await u.click(boton(2, 'Atender'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Mesa 2: Esto cambió mientras lo veías. Ya lo actualizamos: revísalo e inténtalo otra vez.');
  });

  // @ac AC-50.31
  it('sin respuesta dice que no se sabe, y la siguiente vez que se ve atendida se quita solo', async () => {
    const { op, u } = await una();
    op.fallarSiguiente('atenderComanda', sinRed());
    await u.click(boton(2, 'Atender'));
    await avanzar(100);
    expect(screen.getByRole('alert')).toHaveTextContent('Mesa 2: Sin conexión. No sabemos si quedó atendida la comanda 1. Si todavía dice «Atender», tócalo otra vez.');
    await act(async () => void (await op.servicio.atenderComanda(op.comandas[0]!.id)));
    await avanzar(1000);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // @ac AC-50.31
  it('si la respuesta se perdió pero sí quedó, la relectura lo enseña y no se dice nada', async () => {
    const { op, u } = await una();
    op.perderRespuesta('atenderComanda', sinRed());
    await u.click(boton(2, 'Atender'));
    await avanzar(100);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(pedido(2)).toHaveTextContent('En cocina');
  });

  // @ac AC-50.31
  it('servir sin respuesta dice que mire si sigue ahí', async () => {
    const { op, u } = await una();
    await u.click(boton(2, 'Atender'));
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    op.fallarSiguiente('servirComanda', new ErrorApi(503, 'SERVICIO_OCUPADO', 'x'));
    await u.click(boton(2, 'Servida'));
    await avanzar(100);
    expect(screen.getByRole('alert')).toHaveTextContent('Mesa 2: No sabemos si quedó servida la comanda 1. Si la sigues viendo, toca «Servida» otra vez.');
  });

  // @ac AC-50.31
  it('un doble toque manda una sola petición por comanda, y otra comanda sí se puede atender mientras', async () => {
    const { op } = await una();
    op.crearComanda(3, undefined, 1);
    await avanzar(1000);
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    const soltar = op.retener('atenderComanda');
    tocar(boton(2, 'Atender'));
    tocar(boton(2, 'Atender'));
    tocar(boton(3, 'Atender'));
    await avanzar(50);
    expect(op.cuantas('atenderComanda')).toBe(2);
    await act(async () => soltar());
  });

  // @ac AC-50.31
  it('lo que contesta con otra pantalla puesta va a «De otras mesas»', async () => {
    const { op, u } = await una();
    op.fallarSiguiente('atenderComanda', new ErrorApi(409, 'COMANDA_CANCELADA', 'x'));
    const soltar = op.retener('atenderComanda');
    await u.click(boton(2, 'Atender'));
    await u.click(chip('Mesas'));
    await screen.findByRole('heading', { name: 'Mesas' });
    await act(async () => soltar());
    await avanzar(100);
    expect(within(screen.getByRole('group', { name: 'De otras mesas' })).getByRole('alert')).toHaveTextContent('Mesa 2: Esto cambió mientras lo veías.');
  });

  // @ac AC-50.31
  it('un 401 manda a la entrada con PIN', async () => {
    const { op, u } = await una();
    op.fallarSiguiente('atenderComanda', new ErrorApi(401, 'SESION_REVOCADA', 'x'));
    await u.click(boton(2, 'Atender'));
    expect(await screen.findByText('Tu sesión terminó. Escribe tu PIN otra vez.')).toBeInTheDocument();
  });
});

describe('la franja en «Pedidos» (AC-14.2)', () => {
  const franja = () => document.querySelector<HTMLButtonElement>('[data-franja] button');
  const dice = () => franja()?.textContent?.replace(/\u00a0/g, ' ') ?? null;

  // @ac AC-14.2
  // @ac AC-50.31
  it('no nombra el pedido que se ve; sí las llamadas', async () => {
    const { op } = await enPedidos();
    op.crearComanda(3);
    await avanzar(3000);
    expect(franja()).not.toBeInTheDocument();
    op.crearLlamada(2);
    await avanzar(1000);
    expect(dice()).toBe('La mesa 2 llama · Ver');
  });

  // @ac AC-14.2
  it('sí el que quedó fuera de la vista, y «Ver» lo trae sin salir de «Pedidos»', async () => {
    const fuera = new Set<string>();
    const avisos = new Map<Element, (ve: boolean) => void>();
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(private readonly avisar: (e: { target: Element; isIntersecting: boolean }[]) => void) {}
        observe(nodo: Element) {
          const decir = (ve: boolean) => this.avisar([{ target: nodo, isIntersecting: ve }]);
          avisos.set(nodo, decir);
          queueMicrotask(() => decir(!fuera.has(nodo.getAttribute('data-aviso')!)));
        }
        disconnect() {
          avisos.clear();
        }
      },
    );
    const { op } = await enPedidos();
    const c = op.crearComanda(3, undefined, 0, false);
    fuera.add(c.id);
    await act(async () => op.linea.latir(op.etagMesas()));
    await avanzar(1000);
    expect(dice()).toBe('La mesa 3 mandó su pedido · Ver');
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    tocar(franja()!);
    await avanzar(50);
    expect(document.activeElement).toBe(pedido(3));
    expect(screen.getByRole('heading', { name: TITULO })).toBeInTheDocument();
  });
});

describe('cuántas mesas están ocupadas y cuánto lleva la gente', () => {
  const tarjeta = (numero: number) => screen.getByRole('button', { name: new RegExp(`^Mesa ${numero},`) }).closest<HTMLElement>('[data-estado]')!;
  const texto = (numero: number) => tarjeta(numero).textContent!.replace(/\u00a0/g, ' ');

  // @ac AC-50.33
  it('junto a «Mesas»: ocupada es toda la que no está libre', async () => {
    const { op } = await montar({
      preparar: (o) => {
        o.abrirMesa(2, UNA);
        o.abrirMesa(3, [{ alias: 'Ana', cuenta: 'cuenta_cerrada', consumo: 14500 }]);
        o.abrirMesa(4, [{ alias: 'Ana', cuenta: 'pagada', consumo: 14500 }]);
      },
    });
    const titulo = screen.getByRole('heading', { name: 'Mesas' }).parentElement!;
    expect(within(titulo).getByText('3 de 4 ocupadas')).toBeInTheDocument();
    await act(async () => void (await op.servicio.mesaLimpia(idMesa(4), op.mesas[3]!.sesion_id!)));
    await avanzar(1000);
    expect(within(titulo).getByText('2 de 4 ocupadas')).toBeInTheDocument();
  });

  // @ac AC-50.34
  it('«2 personas · 41 min» desde que se sentó la primera, no desde la última acción; la libre no dice nada', async () => {
    await montar({
      preparar: (o) => {
        o.abrirMesa(2, [{ alias: 'Ana' }, { alias: 'Beto' }], { abierta_en: hace(41.5), ultima_accion_en: hace(3) });
        o.abrirMesa(3, UNA, { abierta_en: hace(65.5) });
        o.abrirMesa(4, UNA, { abierta_en: hace(0.5) });
      },
    });
    expect(texto(2)).toContain('2 personas · 41 min');
    expect(texto(3)).toContain('1 persona · 1 h 5 min');
    expect(texto(4)).toContain('1 persona · 0 min');
    expect(texto(1)).not.toMatch(/persona|min/);
    expect(screen.queryByText(/comensal/)).not.toBeInTheDocument();
  });

  // @ac AC-50.34
  it('corre con el reloj, sin pedir nada, y con la hora del servidor', async () => {
    const desfase = 45 * 60_000;
    const { op } = await montar({
      ahora: () => Date.now() - desfase,
      preparar: (o) => o.abrirMesa(2, UNA, { abierta_en: new Date(Date.now() - desfase - 10.5 * 60_000).toISOString() }),
    });
    expect(texto(2)).toContain('1 persona · 10 min');
    const antes = op.llamadas.length;
    for (let i = 0; i < 6; i++) {
      op.linea.latir(op.etagMesas());
      await avanzar(20_000);
    }
    expect(texto(2)).toContain('1 persona · 12 min');
    expect(op.llamadas.length).toBe(antes);
  });
});
