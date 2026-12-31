/**
 * La hoja «¿Qué necesitas?» (T-4.151): llamar, pedir algo más y, con algo ya enviado, cerrar la cuenta. «Cerrar mi cuenta»
 * está en la hoja o al final de «Mi mesa»: nunca en los dos sitios y nunca en ninguno.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PartidaSimulada } from '../../mocks/servicioCuentaSimulado';
import { CODIGO_SEMILLA, errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { PLATILLO_A } from '../../mocks/servicioOrdenSimulado';
import { abrirCampana, paginaAbierta, pasaElFreno } from '../mesa/utilesPrueba';
import { abrirMiOrden, avanzar, CONFIRMAR, montarMesa } from '../orden/utilesPrueba';

const RUTA = `/m/${CODIGO_SEMILLA}/menu`;
const PIE = '¿Cambiar algo que ya salió? Díselo a tu mesero.';
type Mesa = Awaited<ReturnType<typeof montarMesa>>;
type Estado = 'abierta' | 'atendida' | 'servida';
const comanda = (secuencia: number, estado: Estado = 'abierta') => ({ id: `00000000-0000-4000-8000-0000000c000${secuencia}`, secuencia, estado, creada_en: '2026-12-30T20:15:00Z' });
const MOLE: PartidaSimulada = { nombre: 'Mole', cantidad: 1, subtotalCentavos: 14500, ronda: 1 };
const SIN_ENVIAR: PartidaSimulada = { ...MOLE, ronda: null };

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

/** La mesa con una comanda y lo que mi cuenta dice de ella. */
async function conRonda(partidas: PartidaSimulada[] = [MOLE], estado: Estado = 'abierta') {
  const m = await montarMesa(RUTA, { cuenta: { partidas } });
  await act(async () => m.entrada.fijarComandas([comanda(1, estado)]));
  await avanzar(400);
  return m;
}
const enLaHoja = (hoja: HTMLElement, nombre: string) => within(hoja).queryByRole('button', { name: nombre });
const FILAS = ['Llamar al mesero', 'Pedir algo más', 'Cerrar mi cuenta'];
/** Los renglones de la hoja, de arriba abajo, por el nombre que oye el lector. */
const renglones = (hoja: HTMLElement) =>
  within(hoja)
    .getAllByRole('button')
    .flatMap((boton) => FILAS.filter((nombre) => enLaHoja(hoja, nombre) === boton));
/** Cierra la hoja y lee «Mi mesa». */
async function miMesaTras(m: Mesa) {
  await m.u.keyboard('{Escape}');
  return abrirMiOrden(m.u);
}
/** ¿Hay «Cerrar mi cuenta» en la hoja y en «Mi mesa»? */
async function dondeSeCierra(m: Mesa) {
  const hoja = await abrirCampana(m.u);
  const enCampana = enLaHoja(hoja, 'Cerrar mi cuenta') !== null;
  const pagina = await miMesaTras(m);
  return { enCampana, enMiMesa: within(pagina).queryByRole('button', { name: 'Cerrar mi cuenta' }) !== null };
}

describe('la campana sube una hoja y no llama a nadie', () => {
  // @ac AC-50.14
  it('tocarla sólo sube la hoja; llama «Llamar al mesero», que dice dónde suena', async () => {
    const m = await montarMesa(RUTA);
    const hoja = await abrirCampana(m.u);
    expect(m.orden.avisosAlMesero()).toBe(0);
    const llamar = enLaHoja(hoja, 'Llamar al mesero')!;
    expect(llamar).toHaveAccessibleDescription('Suena en el teléfono del personal');
    expect(within(hoja).getByText('Suena en el teléfono del personal')).toBeInTheDocument();
    await m.u.click(llamar);
    expect(m.orden.avisosAlMesero()).toBe(1);
  });

  // @ac AC-50.14
  it('en el menú y sin nada enviado sólo ofrece llamar, sin pie', async () => {
    const m = await montarMesa(RUTA);
    const hoja = await abrirCampana(m.u);
    expect(renglones(hoja)).toEqual(['Llamar al mesero']);
    expect(within(hoja).queryByText(PIE)).toBeNull();
  });

  // @ac AC-50.14
  it('fuera del menú ofrece «Pedir algo más», que cierra la hoja y lleva al menú', async () => {
    const m = await montarMesa(RUTA);
    await abrirMiOrden(m.u);
    const hoja = await abrirCampana(m.u);
    await m.u.click(enLaHoja(hoja, 'Pedir algo más')!);
    await avanzar(50);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('main', { name: /Mi (mesa|orden)/ })).toBeNull();
    expect(m.orden.avisosAlMesero()).toBe(0);
  });
});

describe('cerrar la cuenta desde la campana (B67)', () => {
  // @ac AC-50.20
  it('con algo mío ya enviado, es el último renglón y abre «Mi cuenta»', async () => {
    const m = await conRonda();
    const hoja = await abrirCampana(m.u);
    expect(renglones(hoja)).toEqual(['Llamar al mesero', 'Cerrar mi cuenta']);
    expect(within(hoja).getByText(PIE)).toBeInTheDocument();
    await m.u.click(enLaHoja(hoja, 'Cerrar mi cuenta')!);
    expect(await paginaAbierta('Cerrar mi cuenta')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // @ac AC-50.20
  it('fuera del menú van las tres filas, en su orden', async () => {
    const m = await conRonda();
    await abrirMiOrden(m.u);
    const hoja = await abrirCampana(m.u);
    expect(renglones(hoja)).toEqual(['Llamar al mesero', 'Pedir algo más', 'Cerrar mi cuenta']);
  });

  // @ac AC-50.20
  it('en «Mi cuenta» no la ofrece: el botón es el de la página', async () => {
    const m = await conRonda();
    const hoja = await abrirCampana(m.u);
    await m.u.click(enLaHoja(hoja, 'Cerrar mi cuenta')!);
    const cuenta = await paginaAbierta('Cerrar mi cuenta');
    const otra = await abrirCampana(m.u);
    expect(renglones(otra)).toEqual(['Llamar al mesero', 'Pedir algo más']);
    expect(within(otra).getByText(PIE)).toBeInTheDocument();
    await m.u.keyboard('{Escape}');
    expect(within(cuenta).getByRole('button', { name: /Cerrar mi cuenta/ })).toBeInTheDocument();
  });

  // @ac AC-50.20
  // @ac AC-50.24
  it.each([
    ['nada enviado', async () => montarMesa(RUTA), { enCampana: false, enMiMesa: true }],
    ['algo mío sin enviar y la ronda de otros', async () => conRonda([SIN_ENVIAR]), { enCampana: false, enMiMesa: true }],
    ['lo mío en la cocina', async () => conRonda([MOLE], 'atendida'), { enCampana: true, enMiMesa: false }],
    ['lo enviado y algo por confirmar', async () => conRonda([MOLE, SIN_ENVIAR]), { enCampana: true, enMiMesa: false }],
  ])('con %s, «Cerrar mi cuenta» está en un solo sitio', async (_caso, preparar, esperado) => {
    expect(await dondeSeCierra(await preparar())).toEqual(esperado);
  });

  // @ac AC-50.19
  // @ac AC-50.20
  it('con todo servido está una sola vez en «Mi mesa», en su pie, y la campana sigue ofreciendo la suya', async () => {
    const m = await conRonda([MOLE], 'servida');
    const pagina = await abrirMiOrden(m.u);
    await within(pagina).findByText('Comida entregada');
    const botones = within(pagina).getAllByRole('button', { name: 'Cerrar mi cuenta' });
    expect(botones).toHaveLength(1);
    expect(botones[0]!.closest('[data-pie]')).not.toBeNull();
    expect(renglones(await abrirCampana(m.u))).toContain('Cerrar mi cuenta');
  });

  // @ac AC-50.14
  it('la campana del pie abre la misma hoja y, al cerrarla, el foco vuelve a ese botón y no a la campana de arriba', async () => {
    const m = await conRonda([MOLE], 'atendida');
    const pagina = await abrirMiOrden(m.u);
    await within(pagina).findByText('Tu comida se está preparando');
    await pasaElFreno();
    const delPie = within(document.querySelector<HTMLElement>('[data-pie]')!).getByRole('button', { name: 'Llamar al mesero' });
    // Como en Safari, donde un toque no le da el foco al botón.
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.click(delPie);
    const hoja = await screen.findByRole('dialog', { name: '¿Qué necesitas?' });
    expect(enLaHoja(hoja, 'Llamar al mesero')).toBeInTheDocument();
    await m.u.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(delPie).toHaveFocus();
  });

  // @ac AC-50.24
  it('sin poder leer mi cuenta, la conserva «Mi mesa»', async () => {
    const m = await montarMesa(RUTA, {
      cuenta: { partidas: [MOLE] },
      preparar: ({ cuenta }) => {
        for (let i = 0; i < 5; i += 1) cuenta.fallarUnaVez('obtener', errorSimulado(500, 'ERROR_INTERNO', 'x'));
      },
    });
    await act(async () => m.entrada.fijarComandas([comanda(1)]));
    await avanzar(400);
    expect(await dondeSeCierra(m)).toEqual({ enCampana: false, enMiMesa: true });
  });

  // @ac AC-50.20
  it('con la cuenta cerrada sólo queda llamar: ya no se pide ni se cierra', async () => {
    const m = await conRonda();
    await abrirMiOrden(m.u);
    await act(async () => m.cuenta.cerrarPorPersonal('Marisol'));
    await paginaAbierta(/^Mi cuenta$/);
    const hoja = await abrirCampana(m.u);
    expect(renglones(hoja)).toEqual(['Llamar al mesero']);
    expect(within(hoja).queryByText(PIE)).toBeNull();
  });
});

describe('la hoja se mueve sola con ella abierta', () => {
  // @ac AC-50.20
  it('al salir lo mío aparece una fila más, y un toque pegado no cuenta', async () => {
    const m = await montarMesa(RUTA, { cuenta: { partidas: [MOLE] } });
    await abrirMiOrden(m.u);
    const hoja = await abrirCampana(m.u);
    expect(enLaHoja(hoja, 'Cerrar mi cuenta')).toBeNull();
    await act(async () => m.entrada.fijarComandas([comanda(1)]));
    await avanzar(50);
    await within(hoja).findByRole('button', { name: 'Cerrar mi cuenta' });
    fireEvent.click(enLaHoja(hoja, 'Pedir algo más')!, { detail: 1 });
    await avanzar(50);
    expect(screen.getByRole('dialog', { name: '¿Qué necesitas?' })).toBeInTheDocument();
    await pasaElFreno();
    await m.u.click(enLaHoja(hoja, 'Pedir algo más')!);
    await avanzar(50);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('avisado, para quien pide (B69)', () => {
  // @ac AC-50.28
  it('llamar con la orden sin confirmar: arriba ya está avisado y abajo sigue «Confirmar»', async () => {
    const m = await montarMesa(RUTA);
    await m.orden.servicio.agregar(PLATILLO_A, 1, null);
    await act(async () => m.entrada.fijarMiOrden(m.orden.orden()));
    const pagina = await abrirMiOrden(m.u);
    await within(pagina).findByRole('button', { name: CONFIRMAR });
    const hoja = await abrirCampana(m.u);
    await m.u.click(enLaHoja(hoja, 'Llamar al mesero')!);
    await within(hoja).findByRole('button', { name: /^Mesero avisado/ });
    await m.u.keyboard('{Escape}');
    expect(within(pagina).getByText(/^Mesero avisado\. Otra llamada en/)).toBeInTheDocument();
    expect(within(pagina).getByRole('button', { name: CONFIRMAR })).toBeEnabled();
  });
});

describe('la campana lee la cuenta que le falta (AC-50.20)', () => {
  const lecturas = (m: Mesa) => m.cuenta.llamadas.filter((l) => l.metodo === 'obtener').length;
  const caida = () => errorSimulado(500, 'ERROR_INTERNO', 'x');

  // @ac AC-50.20
  it('falló la lectura al salir la orden, con la persona en el menú: al abrir se lee y se repite', async () => {
    const m = await montarMesa(RUTA, { cuenta: { partidas: [MOLE] } });
    m.cuenta.fallarUnaVez('obtener', caida());
    m.cuenta.fallarUnaVez('obtener', caida());
    await act(async () => m.entrada.fijarComandas([comanda(1)]));
    await avanzar(400);
    const hoja = await abrirCampana(m.u);
    await avanzar(30_000);
    expect(enLaHoja(hoja, 'Cerrar mi cuenta')).not.toBeNull();
  });

  // @ac AC-50.20
  it('la cerró el personal y la reabrió con la persona en el menú', async () => {
    const m = await conRonda();
    await act(async () => m.cuenta.cerrarPorPersonal('Marisol'));
    const pagina = await paginaAbierta(/^Mi cuenta$/);
    await m.u.click(within(pagina).getByRole('button', { name: /^Volver a/ }));
    await avanzar(400);
    await act(async () => m.cuenta.reabrir());
    await avanzar(400);
    if (screen.queryByRole('main', { name: /Mi (mesa|orden)/ })) await m.u.click(screen.getByRole('button', { name: /^Volver a/ }));
    await avanzar(1_000);
    const hoja = await abrirCampana(m.u);
    await avanzar(1_000);
    expect(enLaHoja(hoja, 'Cerrar mi cuenta')).not.toBeNull();
  });

  // @ac AC-50.20
  it('sin comandas, abrirla no lee nada', async () => {
    const m = await montarMesa(RUTA, { cuenta: { partidas: [] } });
    await avanzar(400);
    const antes = lecturas(m);
    await abrirCampana(m.u);
    await avanzar(30_000);
    expect(lecturas(m)).toBe(antes);
  });
});

describe('el aviso de una llamada que no salió también corre los renglones', () => {
  // @ac AC-50.20
  it('un toque pegado a él no cierra la cuenta; el siguiente sí', async () => {
    const m = await conRonda();
    const hoja = await abrirCampana(m.u);
    m.orden.fallarUnaVez('llamarMesero', errorSimulado(0, 'SIN_RED', 'x'));
    await m.u.click(enLaHoja(hoja, 'Llamar al mesero')!);
    await within(hoja).findByRole('alert');
    fireEvent.click(enLaHoja(hoja, 'Cerrar mi cuenta')!, { detail: 1 });
    await avanzar(50);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await pasaElFreno();
    await m.u.click(enLaHoja(hoja, 'Cerrar mi cuenta')!);
    expect(await paginaAbierta('Cerrar mi cuenta')).toBeInTheDocument();
  });
});
