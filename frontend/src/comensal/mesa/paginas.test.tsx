import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA } from '../../mocks/servicioEntradaSimulado';
import { PLATILLO_A } from '../../mocks/servicioOrdenSimulado';
import { armarDosGuacamoles, almacenArmadoDePrueba, montarVisita, unirseConCifras } from '../llave/utilesPrueba';
import { abrirMiOrden, avanzar, montarMesa } from '../orden/utilesPrueba';
import { espiarDesplazamiento } from '../platillo/utilesPrueba';
import { abrirCerrarMiCuenta, dejarCuenta } from '../cuenta/utilesPrueba';
import { ESPERA_TRAS_CRECER_MS } from './esperas';
import { hayPagina, paginaAbierta, pasaElFreno } from './utilesPrueba';

// T-4.147: «Mi mesa» y «Mi cuenta» son páginas encima del menú. Lo que guarda el historial, en `usePaginas.test.tsx`; el teclado,
// el dedo y quién recibe el toque se miden en un navegador (`posicion-comensal.mjs`, `verificar-pwa.mjs`, `pruebas/telefonos/`).
const MENU = `/m/${CODIGO_SEMILLA}/menu`;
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
});

type Mesa = Awaited<ReturnType<typeof montarMesa>>;
const barra = () => screen.findByRole('button', { name: /^Mi orden/ });
const flecha = (nombre = 'Volver al menú') => screen.getByRole('button', { name: nombre });
const campana = () => screen.getByRole('button', { name: /^Pedir algo al mesero/ });
const elMenu = () => screen.queryByRole('heading', { level: 1, name: 'La Ceiba' });
const cambiosDeMenu = (m: Mesa) => m.menu.llamadas.length;

describe('AC-50.8 · «Mi mesa» es una página', () => {
  // @ac AC-50.8
  it('la barra la abre a pantalla completa, con su título enfocado; la flecha deja el menú donde estaba, sin volver a pedirlo', async () => {
    const m = await montarMesa(MENU);
    const tarjeta = (await screen.findAllByRole('button', { name: /Guacamole de la casa/ }))[0]!;
    const pedidos = cambiosDeMenu(m);
    const pagina = await abrirMiOrden(m.u);
    expect(pagina).toHaveAccessibleName('Mi mesa');
    expect(within(pagina).getByText('Mesa 7 · La Ceiba')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Mi mesa' })).toHaveFocus();
    expect(screen.queryByRole('dialog')).toBeNull();
    // El menú sigue montado debajo, y no se lee ni se toca; la página de atrás no se desplaza.
    expect(tarjeta).toBeInTheDocument();
    expect(tarjeta.closest('[inert]')).toHaveAttribute('aria-hidden', 'true');
    expect(elMenu()).toBeNull();
    expect(document.documentElement.style.overflow).toBe('hidden');

    await m.u.click(flecha());
    await waitFor(() => expect(hayPagina()).toBeNull());
    expect(elMenu()).toBeInTheDocument();
    expect(tarjeta).toBeInTheDocument();
    expect(tarjeta.closest('[inert]')).toBeNull();
    expect(document.documentElement.style.overflow).toBe('');
    expect(cambiosDeMenu(m)).toBe(pedidos);
    expect(await barra()).toHaveFocus();
  });

  // @ac AC-50.8
  it('recargar con la página abierta la vuelve a enseñar, y la flecha lleva al menú', async () => {
    const m = await montarMesa(`/m/${CODIGO_SEMILLA}/orden`, { esperarMesa: false });
    await paginaAbierta('Mi mesa');
    await m.u.click(flecha());
    await waitFor(() => expect(elMenu()).toBeInTheDocument());
  });

  // @ac AC-50.8
  it('recién abierta no atiende toques: el segundo de un doble toque en la barra caería en «Confirmar mi orden»', async () => {
    const m = await montarMesa(MENU);
    await act(async () => void (await m.orden.servicio.agregar(PLATILLO_A, 1, null)));
    await m.u.click(await barra());
    const confirmar = await screen.findByRole('button', { name: 'Confirmar mi orden' });
    await m.u.click(confirmar);
    expect(m.orden.llamadas.filter((l) => l.metodo === 'confirmar')).toHaveLength(0);
    // Con el teclado o un lector (`detail` 0) nadie apunta a un sitio de la pantalla.
    expect(fireEvent.click(flecha(), { detail: 1 })).toBe(false);
    await pasaElFreno();
    await m.u.click(confirmar);
    await waitFor(() => expect(m.orden.llamadas.filter((l) => l.metodo === 'confirmar')).toHaveLength(1));
  });
});

describe('AC-50.13 · «Agregar a alguien»', () => {
  // @ac AC-50.13
  it('es el último círculo de la fila de la gente, después de todos, y enseña la llave de dos minutos sin dejar la página', async () => {
    const m = await montarMesa(MENU);
    act(() => {
      for (const alias of ['Beto', 'Carla', 'Diego']) m.entrada.fijarMiembro(m.entrada.sentarOtro().id, { alias });
    });
    const pagina = await abrirMiOrden(m.u);
    const fila = within(pagina).getByRole('group', { name: 'Comensales en la mesa' });
    await within(fila).findByRole('button', { name: 'Ver la orden de Diego' });
    const nombres = within(fila).getAllByRole('button').map((b) => b.getAttribute('aria-label')!);
    expect(nombres[0]).toMatch(/^Tú, /);
    expect(nombres.slice(1)).toEqual(['Ver la orden de Beto', 'Ver la orden de Carla', 'Ver la orden de Diego', 'Agregar a alguien']);
    const agregar = within(fila).getByRole('button', { name: 'Agregar a alguien' });
    await m.u.click(agregar);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await m.u.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(hayPagina()).toBe(pagina);
    expect(agregar).toHaveFocus();
  });

  // @ac AC-50.13
  it('se queda pegado a la orilla cuando la fila no cabe', () => {
    const css = readFileSync(resolve(__dirname, 'Gente.module.css'), 'utf8');
    expect(css).toMatch(/\.fila\s*{[^}]*overflow-x: auto/);
    expect(css).toMatch(/\.agregar\s*{[^}]*position: sticky;\s*right:/);
  });
});

describe('AC-50.24 · nada se pierde', () => {
  // @ac AC-50.24
  it('sin haber mandado nada también se puede cerrar la cuenta, y «Mis ajustes» llega a salir de la mesa', async () => {
    const m = await montarMesa(MENU);
    const pagina = await abrirMiOrden(m.u);
    await m.u.click(within(pagina).getByRole('button', { name: 'Mis ajustes' }));
    expect(await screen.findByRole('button', { name: /Salir de la mesa/ })).toBeInTheDocument();
    await m.u.keyboard('{Escape}');
    await m.u.click(within(pagina).getByRole('button', { name: 'Cerrar mi cuenta' }));
    expect(await paginaAbierta('Cerrar mi cuenta')).toBeInTheDocument();
    // De la cuenta abierta se regresa a «Mi mesa», con la flecha y con «Seguir pidiendo».
    await m.u.click(flecha('Volver a mi mesa'));
    await paginaAbierta('Mi mesa');
  });

  // @ac AC-50.24
  it.each(['el menú', '«Mi mesa»', '«Mi cuenta»'])('desde %s la campana llama al mesero, y dice que ya está avisado', async (donde) => {
    const m = await montarMesa(MENU);
    if (donde === '«Mi mesa»') await abrirMiOrden(m.u);
    if (donde === '«Mi cuenta»') await abrirCerrarMiCuenta(m);
    await m.u.click(campana());
    const hoja = await screen.findByRole('dialog', { name: '¿Qué necesitas?' });
    expect(m.orden.llamadas.filter((l) => l.metodo === 'llamarMesero')).toHaveLength(0); // tocarla sólo abre su hoja
    await m.u.click(within(hoja).getByRole('button', { name: 'Llamar al mesero' }));
    await waitFor(() => expect(m.orden.llamadas.filter((l) => l.metodo === 'llamarMesero')).toHaveLength(1));
    await m.u.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(campana()).toHaveAccessibleName('Pedir algo al mesero. Ya está avisado');
    if (donde !== 'el menú') expect(within(hayPagina()!).getByText(/^Mesero avisado\. Otra llamada en/)).toBeInTheDocument();
  });

  // @ac AC-50.24
  it('tocar mi círculo cambia mi nombre, que antes sólo se podía desde la bienvenida', async () => {
    const m = await montarMesa(MENU);
    const pagina = await abrirMiOrden(m.u);
    await m.u.click(within(pagina).getByRole('button', { name: /^Tú, / }));
    const campo = await screen.findByRole('textbox');
    await m.u.clear(campo);
    await m.u.type(campo, 'Ana');
    await m.u.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await within(pagina).findByRole('button', { name: 'Tú, Ana. Cambiar mi nombre' })).toBeInTheDocument();
  });

  // @ac AC-50.24
  it('quien sólo escaneó ve lo armado en la misma página: sin gente, sin campana y con «Unirme a la mesa 7» abajo', async () => {
    const { almacen } = almacenArmadoDePrueba();
    armarDosGuacamoles(almacen);
    const m = await montarVisita({ almacenArmado: almacen });
    const pagina = await abrirMiOrden(m.u);
    expect(pagina).toHaveAccessibleName('Mi orden');
    expect(within(pagina).getByText('Está en este teléfono. Cuando entres a la mesa, sube contigo.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Pedir algo al mesero/ })).toBeNull();
    expect(within(pagina).queryByRole('group', { name: 'Comensales en la mesa' })).toBeNull();
    expect(within(pagina).queryByRole('button', { name: /Cerrar mi cuenta|Mis ajustes|Confirmar/ })).toBeNull();
    await m.u.click(within(pagina).getByRole('button', { name: 'Unirme a la mesa 7' }));
    // Unirse se hace desde el menú: nada que confirme queda en el lugar de ese botón.
    expect(await screen.findByLabelText('Las seis cifras de la entrada')).toBeInTheDocument();
    await waitFor(() => expect(hayPagina()).toBeNull());
  });

  // @ac AC-50.24
  it('cerrada la cuenta, «Ya pagué» no aparece bajo el dedo que la cerró', async () => {
    const m = await montarMesa(MENU);
    const pagina = await abrirCerrarMiCuenta(m);
    await m.u.click(within(pagina).getByRole('button', { name: 'Cerrar mi cuenta' }));
    const yaPague = await within(pagina).findByRole('button', { name: 'Ya pagué' });
    await m.u.click(yaPague);
    expect(m.cuenta.llamadas.filter((l) => l.metodo === 'yaPague')).toHaveLength(0);
    await pasaElFreno();
    await m.u.click(yaPague);
    await waitFor(() => expect(m.cuenta.llamadas.filter((l) => l.metodo === 'yaPague')).toHaveLength(1));
    // Y la flecha ya no lleva a «Mi mesa», donde no hay nada que pedir.
    expect(flecha()).toBeInTheDocument();
  });

  // @ac AC-50.24
  it('algo que llega solo y mueve la página no deja un botón distinto bajo el dedo; el encabezado, que no se mueve, sí atiende', async () => {
    const m = await montarMesa(MENU);
    const pagina = await abrirMiOrden(m.u);
    dejarCuenta(m);
    const yoPago = await within(pagina).findByRole('button', { name: 'Yo pago la de Ana' });
    await m.u.click(yoPago);
    expect(hayPagina()).toHaveAccessibleName('Mi mesa');
    await m.u.click(campana());
    expect(await screen.findByRole('dialog', { name: '¿Qué necesitas?' })).toBeInTheDocument();
    await m.u.keyboard('{Escape}');
    await avanzar(ESPERA_TRAS_CRECER_MS);
    await m.u.click(yoPago);
    expect(await paginaAbierta('Pagar otra cuenta')).toBeInTheDocument();
  });

  // @ac AC-50.24
  it('si la mesa se cierra con la página abierta, la página se va con ella', async () => {
    const m = await montarMesa(MENU);
    await abrirMiOrden(m.u);
    act(() => m.entrada.cerrar());
    await waitFor(() => expect(hayPagina()).toBeNull());
    expect(await screen.findByRole('heading', { level: 1 })).not.toHaveTextContent(/Mi mesa|La Ceiba/);
  });

  // @ac AC-50.24
  it('sin mesa y sin poder unirse (la copia del menú), la dirección de una página lleva al menú', async () => {
    const { almacen } = almacenArmadoDePrueba();
    const m = await montarVisita({ almacenArmado: almacen, ruta: `/m/${CODIGO_SEMILLA}/cuenta` });
    expect(await screen.findByRole('button', { name: 'Unirme a la mesa 7' })).toBeInTheDocument();
    expect(hayPagina()).toBeNull();
    expect(m.cuenta.llamadas).toHaveLength(0);
  });
});

describe('AC-50.25 · con un aviso de la mesa a la vista', () => {
  // @ac AC-50.25
  it('la página marca su encabezado como salida: el aviso se pone debajo, y la flecha y la campana se pueden tocar', async () => {
    const m = await montarVisita({ entrada: { linea: { modo: 'normal' } } });
    await unirseConCifras(m);
    const pagina = await abrirMiOrden(m.u);
    act(() => void m.entrada.sentarOtro());
    await screen.findByText('Entró Comensal 2');
    // La pila mide la primera salida del último `<main>` (`PilaDeAvisos.tsx`): el encabezado entero de la página.
    const pantallas = document.querySelectorAll('main');
    expect(pantallas[pantallas.length - 1]).toBe(pagina);
    const salida = pagina.querySelector('[data-salida]')!;
    expect(salida.tagName).toBe('HEADER');
    expect(salida).toContainElement(flecha());
    expect(salida).toContainElement(campana());
    await m.u.click(campana());
    expect(await screen.findByRole('dialog', { name: '¿Qué necesitas?' })).toBeInTheDocument();
    await m.u.keyboard('{Escape}');
    await m.u.click(flecha());
    await waitFor(() => expect(hayPagina()).toBeNull());
  });
});
