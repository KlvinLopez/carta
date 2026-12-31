import { screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA } from '../../mocks/servicioEntradaSimulado';
import { PLATILLO_A } from '../../mocks/servicioOrdenSimulado';
import { montarVisita } from '../llave/utilesPrueba';
import { montarMesa } from '../orden/utilesPrueba';
import { espiarDesplazamiento, idDe, montarSesion, rutaPlatillo } from './utilesPrueba';
import { alMenu, MI_MESA, paginaAbierta } from '../mesa/utilesPrueba';

/** Al abrir un platillo (T-4.150): la cantidad y «Agregar» en un renglón, y la flecha y «Mi orden» en la fila de arriba. */
let desplazamiento: ReturnType<typeof espiarDesplazamiento>;
beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  desplazamiento = espiarDesplazamiento();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  desplazamiento.restaurar();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const capa = () => document.querySelector<HTMLElement>('.capa')!;
const enCapa = () => within(capa());
const agregar = () => enCapa().findByRole('button', { name: /^Agregar · / });
const miOrden = () => enCapa().queryByRole('button', { name: /^Ver mi orden/ });
const css = () => readFileSync(resolve(__dirname, 'Platillo.module.css'), 'utf8');

async function abrir(ruta = rutaPlatillo(PLATILLO_A), opciones: Parameters<typeof montarMesa>[1] = {}) {
  // Con el platillo abierto el menú queda `inert` debajo: su barra «Mi orden» no se puede esperar.
  const m = await montarMesa(ruta, { esperarMesa: ruta.endsWith('/menu'), ...opciones });
  await screen.findByRole('heading', { level: 1, name: /./ });
  return m;
}

describe('AC-50.6 · un renglón: la cantidad y «Agregar»', () => {
  // @ac AC-50.6
  it('«− 1 +» y «Agregar · $» van en el mismo renglón, y el precio sigue a la cantidad', async () => {
    const m = await abrir();
    const boton = await agregar();
    expect(boton).toHaveTextContent('Agregar · $145.00');
    const renglon = boton.parentElement!;
    const cantidad = within(renglon).getByRole('group', { name: 'Cantidad' });
    expect(cantidad.parentElement).toBe(renglon);
    // En el renglón no hay más que la cantidad y «Agregar»: «Ver mi orden» ya no va ahí.
    expect([...renglon.children]).toEqual([cantidad, boton]);
    await m.u.click(within(cantidad).getByRole('button', { name: 'Agregar uno' }));
    expect(boton).toHaveTextContent('Agregar · $290.00');
    // Envuelve a otro renglón sólo si no cabe entero (320 px con la letra al doble).
    expect(css()).toMatch(/\.botones\s*{[^}]*flex-wrap: wrap/);
    expect(css()).toMatch(/\.agregar\s*{[^}]*flex: 1 1 auto;[^}]*white-space: normal/);
  });

  // @ac AC-50.6
  it('lo que hay que preguntar se queda en el pie, con «Agregar»', async () => {
    const m = await abrir(`/m/${CODIGO_SEMILLA}/menu`);
    m.platillo.menu.categorias.flatMap((c) => c.platillos).find((p) => p.id === PLATILLO_A)!.descripcion = 'Con queso';
    await m.u.click(await screen.findByRole('button', { name: /^Filtros/ }));
    const hoja = screen.getByRole('dialog', { name: 'Filtrar el menú' });
    await m.u.click(within(hoja).getByRole('button', { name: 'Lácteos' }));
    await m.u.click(within(hoja).getByRole('button', { name: /^Ver \d+ platillos$/ }));
    await m.u.click((await screen.findAllByRole('button', { name: 'Ver Guacamole de la casa' }))[0]!);
    const boton = await agregar();
    const pregunta = await enCapa().findByText('Dice "queso": pregunta');
    expect(boton.closest('.pie')).toContainElement(pregunta);
  });
});

describe('AC-50.6 · «Ver mi orden», arriba', () => {
  // @ac AC-50.6
  it('sin nada en la orden no lleva número', async () => {
    await abrir();
    await agregar();
    expect(miOrden()).toHaveAccessibleName('Ver mi orden');
    expect(miOrden()!.textContent).toBe('');
  });

  // @ac AC-50.6
  it('cuenta piezas, no renglones, y con una dice «1 platillo»', async () => {
    const m = await abrir();
    await m.u.click(await agregar());
    await waitFor(() => expect(miOrden()).toHaveAccessibleName('Ver mi orden, 1 platillo'));
    expect(miOrden()).toHaveTextContent('1');
    await m.u.click(enCapa().getByRole('button', { name: 'Agregar uno' }));
    await m.u.click(await agregar());
    // Dos renglones de la orden y tres piezas.
    await waitFor(() => expect(miOrden()).toHaveAccessibleName('Ver mi orden, 3 platillos'));
    expect(miOrden()).toHaveTextContent('3');
    expect(m.orden.orden()?.items).toHaveLength(2);
  });

  // @ac AC-50.6
  it('el número sube cuando el servidor confirma, no antes', async () => {
    const m = await abrir();
    const soltar = m.orden.retener('agregar');
    await m.u.click(await agregar());
    expect(miOrden()).toHaveAccessibleName('Ver mi orden');
    soltar();
    await waitFor(() => expect(miOrden()).toHaveAccessibleName('Ver mi orden, 1 platillo'));
  });

  // @ac AC-50.6
  it('abre «Mi mesa»', async () => {
    const m = await abrir();
    await agregar();
    await m.u.click(miOrden()!);
    expect(await paginaAbierta(MI_MESA)).toBeInTheDocument();
  });

  // @ac AC-50.6
  it('quien sólo escaneó ve el número de lo que va armando', async () => {
    const m = await montarVisita({ ruta: rutaPlatillo(PLATILLO_A) });
    await m.u.click(await screen.findByRole('button', { name: 'Agregar uno' }));
    await m.u.click(await agregar());
    await waitFor(() => expect(miOrden()).toHaveAccessibleName('Ver mi orden, 2 platillos'));
  });

  // @ac AC-50.6
  it('con la cuenta cerrada no sale (ni «Agregar»), y la flecha sigue', async () => {
    const m = await abrir(`/m/${CODIGO_SEMILLA}/menu`);
    m.cuenta.cerrarPorPersonal('Marisol');
    await paginaAbierta('Mi cuenta');
    await alMenu(m.u);
    await m.u.click((await screen.findAllByRole('button', { name: 'Ver Guacamole de la casa' }))[0]!);
    await enCapa().findByText('Tu cuenta está cerrada: ya no puedes agregar platillos.');
    expect(miOrden()).toBeNull();
    expect(enCapa().queryByRole('button', { name: /^Agregar/ })).toBeNull();
    expect(enCapa().getByRole('button', { name: 'Volver al menú' })).toBeInTheDocument();
  });

  // Agotado no se puede pedir, pero la orden que ya hay se sigue pudiendo ver.
  // @ac AC-50.6
  it('en un agotado sale también', async () => {
    await abrir(rutaPlatillo(idDe('Pescado a la veracruzana')));
    await enCapa().findByText('Hoy no se puede pedir este platillo.');
    expect(miOrden()).toBeInTheDocument();
    expect(enCapa().queryByRole('button', { name: /^Agregar/ })).toBeNull();
  });
});

describe('AC-50.6 · la fila de arriba no se va al bajar', () => {
  // Los avisos de la mesa («Entró Beto») se ponen debajo de la salida de la pantalla de encima (el último `<main>`): la fila va
  // a una sola altura, así que quedan bajo ella entera.
  // @ac AC-50.6
  it('toda la fila es salida de la pantalla: la flecha y «Ver mi orden»', async () => {
    await abrir();
    await agregar();
    const salidas = [...capa().querySelectorAll('[data-salida]')];
    expect(salidas).toEqual([enCapa().getByRole('button', { name: 'Volver al menú' }), miOrden()]);
  });

  // @ac AC-50.6
  it('también mientras el menú carga y cuando el platillo ya no está', async () => {
    const cargando = montarSesion(rutaPlatillo(PLATILLO_A), { retener: ['menu'] });
    await screen.findByText('Preparando el platillo…');
    expect(enCapa().getByRole('button', { name: 'Volver al menú' })).toHaveAttribute('data-salida');
    cargando.unmount();
    montarSesion(rutaPlatillo('00000000-0000-4000-8000-0000000fffff'));
    await screen.findByRole('heading', { name: 'Este platillo ya no está en el menú' });
    // Su salida está al centro: se marca el sitio de la fila, no el botón, o el aviso iría debajo del centro.
    expect(enCapa().getByRole('button', { name: 'Volver al menú' })).not.toHaveAttribute('data-salida');
    const salidas = capa().querySelectorAll('main [data-salida]');
    expect(salidas).toHaveLength(1);
    expect(salidas[0]).toHaveAttribute('aria-hidden', 'true');
    const lugar = css().match(/\.lugarDeLaFila \{[^}]*\}/)![0];
    expect(lugar).toContain('position: fixed');
    expect(lugar).toContain('top: calc(env(safe-area-inset-top, 0px) + var(--esp-3))');
    expect(lugar).toContain('height: 48px');
  });

  // @ac AC-50.6
  it('la flecha dice «Volver al menú», es la salida de la pantalla y va primero; «Ver mi orden», al final', async () => {
    await abrir();
    await agregar();
    const controles = [...capa().querySelectorAll('button')];
    const volver = enCapa().getByRole('button', { name: 'Volver al menú' });
    expect(controles[0]).toBe(volver);
    expect(volver.closest('main')).not.toBeNull();
    expect(controles.at(-1)).toBe(miOrden());
    // Ninguno de los dos va dentro de lo que se anima al abrir: una transformación los ataría a la caja y se irían con ella.
    expect(volver.closest('article')).toBeNull();
    expect(miOrden()!.closest('article')).toBeNull();
    expect(miOrden()!.closest('.pie')).toBeNull();
  });

  // @ac AC-50.6
  it('los dos son fijos, de 44 px o más y bajo el área segura', () => {
    const hoja = css();
    const redondo = /\.redondo\s*{([^}]*)}/.exec(hoja)?.[1] ?? '';
    expect(redondo).toMatch(/position: fixed/);
    expect(redondo).toMatch(/top: calc\(env\(safe-area-inset-top, 0px\) \+ var\(--esp-3\)\)/);
    expect(Number(/width: (\d+)px/.exec(redondo)?.[1])).toBeGreaterThanOrEqual(44);
    expect(Number(/height: (\d+)px/.exec(redondo)?.[1])).toBeGreaterThanOrEqual(44);
  });
});
