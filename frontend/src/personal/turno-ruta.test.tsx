/**
 * T-4.129 (B60): «Turno» tiene su dirección (`/staff/<slug>/turno`), «Mesas» es la raíz y con una mesa abierta la marcada
 * es «Mesas»; y con la comanda en cocina, junto a «Servida», se dice cuándo se toca (AC-13.8).
 */
import { act, fireEvent } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi, ESTADO_SIN_RED } from '../compartido/http';
import { idMesa, SLUG_SIMULADO, type OpSimulado } from '../mocks/servicioOpSimulado';
import { ESPERA_TRAS_MOVERSE_MS } from './Mesas';
import { avanzar, entrarConPin, montar, montarMesa, ocultar, screen } from './utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  ocultar(false);
});
afterEach(() => vi.useRealTimers());

const BASE = `/staff/${SLUG_SIMULADO}`;
const TURNO = `${BASE}/turno`;
const chip = (nombre: 'Mesas' | 'Turno') => screen.getByRole('button', { name: nombre });
/** La sección que marcan los botones de arriba. */
const marcada = () => ['Mesas', 'Turno'].filter((n) => chip(n as 'Mesas' | 'Turno').getAttribute('aria-pressed') === 'true');
type Vista = 'lista' | 'turno' | 'mesa 2';
/** Qué pantalla está puesta. */
function seVe(): Vista[] {
  const vistas: Vista[] = [];
  if (screen.queryByRole('heading', { name: 'Mesas' })) vistas.push('lista');
  if (screen.queryByRole('heading', { name: 'Turno de hoy' })) vistas.push('turno');
  if (screen.queryByRole('heading', { name: 'Mesa 2' })) vistas.push('mesa 2');
  return vistas;
}
const esperarVer = (v: Vista) => vi.waitFor(() => expect(seVe()).toEqual([v]));
const DOS = [{ alias: 'Ana', consumo: 0 }];
const sembrar = (o: OpSimulado) => o.abrirMesa(2, DOS);
const capitanEnLaMesa2 = () => montarMesa(2, sembrar, { rol: 'capitan' });
const aLaLista = async (u: Awaited<ReturnType<typeof montar>>['u']) => u.click(screen.getByRole('button', { name: '← Mesas' }));

describe('«Turno» con una mesa abierta', () => {
  it('con una mesa abierta la marcada es «Mesas»; «Turno» lleva al turno y «Mesas» a la lista', async () => {
    const { u } = await capitanEnLaMesa2();
    expect(marcada()).toEqual(['Mesas']);
    await u.click(chip('Turno'));
    await esperarVer('turno');
    expect(marcada()).toEqual(['Turno']);
    await u.click(chip('Mesas'));
    await esperarVer('lista');
    expect(marcada()).toEqual(['Mesas']);
  });

  it('«Mesas», marcada en el detalle, también lleva a la lista', async () => {
    const { u } = await capitanEnLaMesa2();
    await u.click(chip('Mesas'));
    await esperarVer('lista');
  });

  it('«atrás» desde el turno vuelve a la mesa, y desde la mesa a la lista', async () => {
    const { u, atras } = await montar({ rol: 'capitan', preparar: sembrar });
    await u.click(screen.getByRole('button', { name: /^Mesa 2,/ }));
    await esperarVer('mesa 2');
    await u.click(chip('Turno'));
    await esperarVer('turno');
    atras();
    await esperarVer('mesa 2');
    atras();
    await esperarVer('lista');
  });

  it('después de pasar por el turno, «← Mesas» lleva a la lista', async () => {
    const { u, atras } = await capitanEnLaMesa2();
    await u.click(chip('Turno'));
    atras();
    await esperarVer('mesa 2');
    await aLaLista(u);
    await esperarVer('lista');
    expect(marcada()).toEqual(['Mesas']);
  });

  it('ir y volver entre «Mesas» y «Turno» no amontona historial', async () => {
    const { u, atras } = await capitanEnLaMesa2();
    await aLaLista(u);
    for (let i = 0; i < 3; i++) {
      await u.click(chip('Turno'));
      await esperarVer('turno');
      await u.click(chip('Mesas'));
      await esperarVer('lista');
    }
    atras();
    await esperarVer('mesa 2');
  });

  it('tocar la sección en la que ya se está no añade un paso de historial', async () => {
    const { u, atras } = await capitanEnLaMesa2();
    await aLaLista(u);
    await u.click(chip('Mesas'));
    await u.click(chip('Turno'));
    await u.click(chip('Turno'));
    atras();
    await esperarVer('lista');
    atras();
    await esperarVer('mesa 2');
  });

  it('del turno a la lista cuando se llegó desde una mesa: «atrás» vuelve al turno', async () => {
    const { u, atras } = await capitanEnLaMesa2();
    await u.click(chip('Turno'));
    await u.click(chip('Mesas'));
    await esperarVer('lista');
    atras();
    await esperarVer('turno');
  });

  it('recargar en el turno deja en el turno', async () => {
    await montar({ rol: 'capitan', ruta: TURNO, esperarMesas: false });
    await esperarVer('turno');
    expect(marcada()).toEqual(['Turno']);
  });

  it('un enlace al turno abierto directo, y de ahí «Mesas»: llega a la lista', async () => {
    const { u } = await montar({ rol: 'capitan', ruta: TURNO, esperarMesas: false });
    await esperarVer('turno');
    await u.click(chip('Mesas'));
    await esperarVer('lista');
  });

  it('un mesero que abre la dirección del turno ve «Mesas», y «atrás» no lo devuelve ahí', async () => {
    const { op, atras } = await montar({ preparar: sembrar, ruta: [`${BASE}/mesa/${idMesa(2)}`, TURNO], esperarMesas: false });
    await esperarVer('lista');
    expect(screen.queryByRole('button', { name: 'Turno' })).not.toBeInTheDocument();
    expect(op.cuantas('resumen')).toBe(0);
    atras();
    await esperarVer('mesa 2');
  });

  it('a la capitana le quitan el rol con el turno abierto: vuelve a escribir su PIN y empieza en «Mesas», sin «Turno»', async () => {
    const { op, u } = await montar({ ruta: TURNO, rol: 'capitan', esperarMesas: false });
    await esperarVer('turno');
    await act(async () => op.cambiarRol('mesero'));
    expect(await screen.findByText('Tu sesión terminó. Escribe tu PIN otra vez.')).toBeInTheDocument();
    await entrarConPin(u, 'Luis Ortega'); // la sesión simulada es la de Luis
    await esperarVer('lista');
    expect(screen.queryByRole('button', { name: 'Turno' })).not.toBeInTheDocument();
  });

  it('la entrada con PIN empieza en «Mesas», aunque quien entra sea capitán y la dirección fuera la del turno', async () => {
    const { u } = await montar({ rol: 'capitan', preparar: sembrar });
    await u.click(chip('Turno'));
    await esperarVer('turno');
    await u.click(screen.getByRole('button', { name: 'Cambiar de persona' }));
    await entrarConPin(u, 'Valeria Ruiz');
    await esperarVer('lista');
    expect(marcada()).toEqual(['Mesas']);
  });

  it('un enlace a una mesa sigue llevando a esa mesa después del PIN', async () => {
    const { u } = await montar({ preparar: sembrar, ruta: `${BASE}/mesa/${idMesa(2)}`, sinEntrada: true, esperarMesas: false });
    await entrarConPin(u, 'Luis Ortega');
    await esperarVer('mesa 2');
  });

  // @ac AC-14.2
  it('la franja sale en el turno, lleva a la mesa y «atrás» regresa al turno', async () => {
    const { op, u, atras } = await montar({ rol: 'capitan', preparar: sembrar });
    await u.click(chip('Turno'));
    await esperarVer('turno');
    op.crearLlamada(2);
    await avanzar(1000);
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    fireEvent.click(document.querySelector('[data-franja] button')!);
    await esperarVer('mesa 2');
    expect(marcada()).toEqual(['Mesas']);
    atras();
    await esperarVer('turno');
  });

  it('cambiar de sección no pierde el aviso de un pago que no consta', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Beto', cuenta: 'cuenta_cerrada', consumo: 48000 }, { alias: 'Ana', consumo: 10000 }]), { rol: 'capitan' });
    await u.click(screen.getByRole('button', { name: 'Validar el pago de Beto' }));
    op.fallarSiguiente('validarPago', new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'x'));
    const soltar = op.retener('validarPago');
    await u.click(await screen.findByRole('button', { name: 'Sí, cobré $480.00' }));
    await u.click(screen.getByRole('button', { name: 'Cerrar: el pago ya se envió' }));
    await u.click(chip('Turno'));
    await esperarVer('turno');
    await act(async () => soltar());
    await u.click(chip('Mesas'));
    await esperarVer('lista');
    expect(await screen.findByText('Mesa 2: revisa el pago de Beto.')).toBeInTheDocument();
  });

  it('cambiar de sección no vuelve a sonar por lo que ya sonó', async () => {
    const { op, u, alerta } = await montar({ rol: 'capitan', preparar: sembrar });
    op.crearComanda(2);
    op.crearLlamada(2);
    await avanzar(1000);
    const sonaron = alerta.sonar.mock.calls.length;
    expect(sonaron).toBeGreaterThan(0);
    await u.click(chip('Turno'));
    await esperarVer('turno');
    await u.click(chip('Mesas'));
    await esperarVer('lista');
    await avanzar(30_000);
    expect(alerta.sonar).toHaveBeenCalledTimes(sonaron);
  });
});

describe('cuándo se toca «Servida»', () => {
  const FRASE = 'Tócalo cuando la lleves a la mesa.';
  const comanda = (n: number) => screen.getByRole('region', { name: `Comanda ${n}` });

  // @ac AC-13.8
  it('con la comanda en cocina se lee junto al botón, que la tiene como descripción y no cambia de nombre', async () => {
    const { op, u } = await montarMesa(2, sembrar);
    op.crearComanda(2);
    await avanzar(1000);
    expect(screen.queryByText(FRASE)).not.toBeInTheDocument(); // sin atender el botón dice «Atender»
    expect(screen.getByRole('button', { name: 'Atender' })).not.toHaveAccessibleDescription();
    await avanzar(ESPERA_TRAS_MOVERSE_MS); // lo recién llegado no atiende el toque (T-4.128)
    await u.click(screen.getByRole('button', { name: 'Atender' }));
    const boton = await screen.findByRole('button', { name: 'Servida' });
    expect(boton).toHaveAccessibleDescription(FRASE);
    expect(comanda(1)).toContainElement(screen.getByText(FRASE));
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    await u.click(boton);
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Servida' })).not.toBeInTheDocument());
    expect(screen.queryByText(FRASE)).not.toBeInTheDocument();
  });

  // @ac AC-13.8
  it('con dos comandas en cocina cada botón apunta a su propia frase', async () => {
    const { op } = await montarMesa(2, sembrar);
    for (let i = 0; i < 2; i++) {
      op.crearComanda(2);
      await act(() => op.servicio.atenderComanda(op.comandas.at(-1)!.id).then(() => undefined));
    }
    await avanzar(1000);
    const botones = await screen.findAllByRole('button', { name: 'Servida' });
    expect(botones).toHaveLength(2);
    const ids = botones.map((b) => b.getAttribute('aria-describedby'));
    expect(new Set(ids).size).toBe(2);
    for (const boton of botones) expect(boton.closest('[aria-label^="Comanda"]')!.querySelector(`[id="${boton.getAttribute('aria-describedby')}"]`)).toHaveTextContent(FRASE);
  });
});
