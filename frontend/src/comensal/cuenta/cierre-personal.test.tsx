/**
 * La cuenta que cierra el personal se abre sola en el teléfono (T-4.57, AC-29.19). Aquí el servidor es simulado; el
 * recorrido con el personal de verdad está en `frontend/scripts/verificar-personal.mjs`.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA, errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { PLATILLO_A } from '../../mocks/servicioOrdenSimulado';
import { abrirCantidadYNota, abrirMiOrden, avanzar, hastaQueSeQuite, montarMesa } from '../orden/utilesPrueba';
import { crearAlmacenCierre } from './almacenCierre';
import { laCerroElPersonal } from './quienCerro';
import type { CuentaComensal } from './servicioCuenta';
import { dejarCuenta } from './utilesPrueba';
import { BARRA, abrirCampana, alMenu, flecha, hayPagina, llamarAlMesero, paginaAbierta, regresar, tocar, verMiOrden } from '../mesa/utilesPrueba';

const RUTA = `/m/${CODIGO_SEMILLA}/menu`;

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
});

type Mesa = Awaited<ReturnType<typeof montarMesa>>;
/** Una mesa que todavía no enseña la llamada (el aviso no llega, o una API de antes): la duda dura lo que dura la promesa. */
const SIN_ENSENAR_LA_LLAMADA = { orden: { alLlamar: () => undefined } };

const miCuenta = () => screen.queryByRole('main', { name: 'Mi cuenta' });
const abierta = () => paginaAbierta('Mi cuenta');
const quien = (nombre = 'Marisol') => screen.findByRole('heading', { name: `${nombre} cerró tu cuenta.` });
const laBarra = () => screen.findByRole('button', { name: /^Mi cuenta · / });
const cerrarLaHoja = (m: Mesa) => alMenu(m.u);
const SIN_PEDIR = 'Lo que no habías confirmado no se pidió.';
const marcas = () => Object.keys(window.localStorage).filter((k) => k.startsWith('carta:cierre:'));
const lecturasDeCuenta = (m: Mesa) => m.cuenta.llamadas.filter((l) => l.metodo === 'obtener').length;
/** De segundo en segundo: un salto largo dentro de `act` no deja instalar el sondeo del reintento. */
async function segundoASegundo(segundos: number) {
  for (let i = 0; i < segundos; i += 1) await avanzar(1_000);
}
function ocultar(oculto: boolean) {
  // Como el navegador: cambian los dos (el canal mira cualquiera; el sondeo, `visibilityState`).
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => oculto });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (oculto ? 'hidden' : 'visible') });
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}
const YA_NO = /Ya no puedes pedir desde tu teléfono/;

/** El teléfono descarta la pestaña y la persona vuelve: mismo servidor, mismo `localStorage`, pantalla nueva. */
async function recargar(m: Mesa) {
  m.vista.unmount();
  return montarMesa(RUTA, { sims: { entrada: m.entrada, orden: m.orden, cuenta: m.cuenta }, esperarMesa: false });
}
/** Que el teléfono ya sepa de la cuenta (la barra trae el total) y le haya dado tiempo de abrir lo que fuera a abrir. */
async function yaLeida() {
  await laBarra();
  await avanzar(200);
}

describe('la cuenta se abre sola cuando la cierra el personal', () => {
  // @ac AC-29.19
  it('mirando el menú: se abre «Mi cuenta», dice quién la cerró, que ya no se puede pedir y lleva el foco ahí', async () => {
    const m = await montarMesa(RUTA);
    m.cuenta.cerrarPorPersonal('Marisol', 4800);
    await abierta();
    const titulo = await quien();
    expect(screen.getByText(YA_NO)).toBeInTheDocument();
    expect(screen.queryByText(SIN_PEDIR)).toBeNull(); // no estaba armando nada
    await waitFor(() => expect(document.activeElement).toBe(titulo));
  });

  // @ac AC-29.19
  it('si la cerró el dueño desde su panel dice «El encargado»', async () => {
    const m = await montarMesa(RUTA);
    m.cuenta.cerrarPorPersonal('Guadalupe Prueba', null, 'operador');
    await abierta();
    expect(await quien('El encargado')).toBeInTheDocument();
  });

  // @ac AC-29.19
  it('cerrada mientras la app no estaba abierta: se abre la primera vez que la persona la mira', async () => {
    await montarMesa(RUTA, { esperarMesa: false, preparar: ({ cuenta }) => cuenta.cerrarPorPersonal('Marisol') });
    await abierta();
    await quien();
  });

  // @ac AC-29.19
  it('al cerrar la hoja el foco queda en «Mi cuenta», no perdido', async () => {
    const m = await montarMesa(RUTA);
    m.cuenta.cerrarPorPersonal('Marisol');
    await quien();
    await cerrarLaHoja(m);
    const barra = await laBarra();
    await waitFor(() => expect(document.activeElement).toBe(barra));
  });

  // @ac AC-29.19
  it('si la lectura de la cuenta falla al avisar, se vuelve a pedir sola y se abre', async () => {
    const m = await montarMesa(RUTA);
    m.cuenta.fallarUnaVez('obtener', errorSimulado(503, 'SERVICIO_OCUPADO', 'Ocupado.'));
    m.cuenta.cerrarPorPersonal('Marisol');
    await laBarra().catch(() => undefined);
    await avanzar(10_000);
    await abierta();
    await quien();
  });
});

describe('sólo cuando no la cerró esta persona', () => {
  // @ac AC-29.19
  it('la que cierra uno mismo no se vuelve a abrir al cerrar la hoja ni tras recargar', async () => {
    const m = await montarMesa(RUTA);
    const orden = await abrirMiOrden(m.u);
    await m.u.click(within(orden).getByRole('button', { name: 'Cerrar mi cuenta' }));
    const hoja = await paginaAbierta('Cerrar mi cuenta');
    await m.u.click(within(hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
    await screen.findByRole('heading', { name: 'Cerraste tu cuenta.' });
    await cerrarLaHoja(m);
    await yaLeida();
    expect(miCuenta()).toBeNull();
    await recargar(m);
    await yaLeida();
    expect(miCuenta()).toBeNull();
  });

  // @ac AC-29.19
  it('con la respuesta perdida (el servidor la cerró y el teléfono no lo supo) tampoco se abre', async () => {
    const m = await montarMesa(RUTA);
    await m.cuenta.servicio.cerrar(null, null); // lo que pidió esta persona y cuya respuesta nunca llegó
    await yaLeida();
    expect(miCuenta()).toBeNull();
    expect(hayPagina()).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // @ac AC-29.19
  it('con el pago ya validado no se abre', async () => {
    await montarMesa(RUTA, {
      esperarMesa: false,
      preparar: ({ cuenta }) => {
        cuenta.cerrarPorPersonal('Marisol');
        cuenta.validarPago('Marisol');
      },
    });
    await yaLeida();
    expect(hayPagina()).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // @ac AC-29.19
  it('tampoco si la cuenta ya dice «pago validado» y el estado de la mesa todavía no', async () => {
    await montarMesa(RUTA, {
      esperarMesa: false,
      preparar: ({ cuenta, entrada }) => {
        cuenta.cerrarPorPersonal('Marisol');
        cuenta.validarPago('Marisol');
        entrada.fijarFase('cuenta_cerrada'); // la lectura del estado va un paso atrás
      },
    });
    await yaLeida();
    expect(hayPagina()).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // @ac AC-29.19
  it('si ya estaba mirando «Cerrar mi cuenta», la hoja cambia y el foco va a quién la cerró', async () => {
    const m = await montarMesa(RUTA);
    const orden = await abrirMiOrden(m.u);
    await m.u.click(within(orden).getByRole('button', { name: 'Cerrar mi cuenta' }));
    await paginaAbierta('Cerrar mi cuenta');
    await avanzar(200);
    m.cuenta.cerrarPorPersonal('Marisol');
    const titulo = await quien();
    await avanzar(200);
    expect(document.activeElement).toBe(titulo);
  });
});

describe('una vez por cierre', () => {
  // @ac AC-29.19
  it('si la persona la cierra no vuelve: ni con otro aviso de la mesa ni tras recargar', async () => {
    const m = await montarMesa(RUTA);
    m.cuenta.cerrarPorPersonal('Marisol');
    await quien();
    await cerrarLaHoja(m);
    m.entrada.fijarFase('cuenta_cerrada'); // otro aviso de la mesa
    await avanzar(500);
    expect(miCuenta()).toBeNull();
    await recargar(m);
    await yaLeida();
    expect(miCuenta()).toBeNull();
  });

  // @ac AC-29.19
  it('si la pestaña se descarta antes de que la cierre, al volver se abre otra vez', async () => {
    const m = await montarMesa(RUTA);
    m.cuenta.cerrarPorPersonal('Marisol');
    await quien();
    await recargar(m);
    await abierta();
    await quien();
  });

  // @ac AC-29.19
  it('si el personal la reabre y la vuelve a cerrar, se abre otra vez', async () => {
    const m = await montarMesa(RUTA);
    m.cuenta.cerrarPorPersonal('Marisol');
    await quien();
    await cerrarLaHoja(m);
    m.cuenta.reabrir();
    await screen.findByRole('button', { name: BARRA });
    expect(hayPagina()).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    m.cuenta.cerrarPorPersonal('Ernesto');
    await abierta();
    await quien('Ernesto');
  });

  // @ac AC-29.19
  it('cerrada la hoja antes de que llegara la cuenta, se abre cuando llega: nunca se lo dijo', async () => {
    const m = await montarMesa(RUTA);
    const suelta = m.cuenta.retener('obtener');
    m.cuenta.cerrarPorPersonal('Marisol');
    await m.u.click(await screen.findByRole('button', { name: 'Mi cuenta' }));
    await cerrarLaHoja(m);
    suelta();
    await abierta();
    await quien();
  });

  // @ac AC-29.19
  it('con la hoja ya en «Cerrar mi cuenta» y la cuenta sin llegar, deja de ofrecerlo; cerrada la hoja, se abre cuando llega', async () => {
    const m = await montarMesa(RUTA);
    const orden = await abrirMiOrden(m.u);
    await m.u.click(within(orden).getByRole('button', { name: 'Cerrar mi cuenta' }));
    const hoja = await paginaAbierta('Cerrar mi cuenta');
    await within(hoja).findByRole('button', { name: 'Seguir pidiendo' });
    await avanzar(200);
    const suelta = m.cuenta.retener('obtener');
    m.cuenta.cerrarPorPersonal('Marisol');
    await avanzar(100);
    // T-4.131: lo leído «pidiendo» ya es de antes.
    expect(within(hoja).queryByRole('button', { name: 'Cerrar mi cuenta' })).toBeNull();
    expect(within(hoja).queryByRole('button', { name: 'Seguir pidiendo' })).toBeNull();
    await cerrarLaHoja(m);
    suelta();
    await abierta();
    await quien();
  });

  // @ac AC-29.19
  it('si la persona iba saliendo justo cuando llegó, nadie lo leyó: vuelve a salir; leída, ya no', async () => {
    const m = await montarMesa(RUTA);
    const orden = await abrirMiOrden(m.u);
    await m.u.click(within(orden).getByRole('button', { name: 'Cerrar mi cuenta' }));
    await paginaAbierta('Cerrar mi cuenta');
    m.cuenta.cerrarPorPersonal('Marisol');
    await quien();
    fireEvent.click(flecha(), { detail: 1 }); // el dedo ya iba a la flecha
    await avanzar(100);
    await quien();
    expect(miCuenta()).not.toBeNull();
    await regresar(m.u);
    await avanzar(500);
    expect(hayPagina()).toBeNull();
    await recargar(m);
    await yaLeida();
    expect(miCuenta()).toBeNull();
  });

  // @ac AC-29.19
  it('cerrada la hoja del error (la cuenta no se pudo leer), el reintento la abre', async () => {
    const m = await montarMesa(RUTA);
    m.cuenta.fallarUnaVez('obtener', errorSimulado(503, 'SERVICIO_OCUPADO'));
    m.cuenta.cerrarPorPersonal('Marisol');
    await m.u.click(await screen.findByRole('button', { name: 'Mi cuenta' }));
    await screen.findByRole('alert');
    await cerrarLaHoja(m);
    await avanzar(10_000);
    await abierta();
    await quien();
  });

  // @ac AC-29.19
  it('si antes cerró la hoja de la suya, una reapertura y un cierre del personal que no alcanzó a ver sí la abren', async () => {
    const m = await montarMesa(RUTA);
    await m.cuenta.servicio.cerrar(null, null);
    await m.u.click(await laBarra());
    await screen.findByRole('heading', { name: 'Cerraste tu cuenta.' });
    await cerrarLaHoja(m);
    // Con el teléfono dormido: se reabre y se vuelve a cerrar antes de que llegue a ver nada.
    m.cuenta.reabrir();
    m.cuenta.cerrarPorPersonal('Marisol');
    await abierta();
    await quien();
  });

  // @ac AC-29.19
  it('la marca del teléfono no lleva nombres, alias ni el código de la mesa', async () => {
    const m = await montarMesa(RUTA);
    m.cuenta.cerrarPorPersonal('Marisol');
    await quien();
    // Con la hoja abierta y ya vista: la misma forma, y nada de quién la cerró ni de quién es.
    for (const paso of [() => Promise.resolve(), () => cerrarLaHoja(m)]) {
      await paso();
      const claves = marcas();
      expect(claves).toHaveLength(1);
      expect(Object.keys(JSON.parse(window.localStorage.getItem(claves[0]!)!)).sort()).toEqual(['en', 'guardado_en', 'sinPedir', 'visto']);
      const todo = claves[0]! + window.localStorage.getItem(claves[0]!);
      expect(todo).not.toContain(CODIGO_SEMILLA);
      expect(todo).not.toMatch(/Marisol|Comensal/);
    }
  });
});

describe('lo que había encima se cierra', () => {
  // @ac AC-29.19
  it('con la pregunta de «No lo conozco» a la vista: la cuenta se abre encima y la pregunta sigue al cerrarla', async () => {
    const m = await montarMesa(RUTA, { entrada: { ocupados: 2 } });
    const r = await m.entrada.servicio.estado(null);
    if (r.sinCambios) throw new Error('sin estado');
    const otro = r.estado.miembros.find((x) => x.id !== r.estado.yo)!;
    m.entrada.fijarDudas([{ sobre_miembro_id: otro.id, por_miembro_id: r.estado.yo, creada_en: new Date().toISOString() }]);
    await screen.findByText(/Avisaste que no conoces a/);
    m.cuenta.cerrarPorPersonal('Marisol');
    const titulo = await quien();
    await waitFor(() => expect(document.activeElement).toBe(titulo));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelectorAll('[data-pagina]')).toHaveLength(1);
    await cerrarLaHoja(m);
    expect(screen.getByText(/Avisaste que no conoces a/)).toBeInTheDocument();
  });

  // @ac AC-29.19
  it('la hoja para cambiar el nombre, en la bienvenida', async () => {
    const m = await montarMesa(`/m/${CODIGO_SEMILLA}`);
    await m.u.click(await screen.findByRole('button', { name: /^Cambiar mi nombre/ }));
    await screen.findByRole('dialog', { name: '¿Cómo te llamamos?' });
    m.cuenta.cerrarPorPersonal('Marisol');
    await abierta();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelectorAll('[data-pagina]')).toHaveLength(1);
  });

  // @ac AC-29.19
  it('«Mi mesa», con la nota de un platillo a medio escribir', async () => {
    const m = await montarMesa(RUTA);
    await m.orden.servicio.agregar(PLATILLO_A, 1, null);
    await screen.findByRole('button', { name: /^1 platillo ·/ });
    const orden = await abrirMiOrden(m.u);
    await abrirCantidadYNota(m.u, orden);
    await m.u.type(within(orden).getByLabelText('Nota para la cocina'), 'sin cebo');
    m.cuenta.cerrarPorPersonal('Marisol');
    await abierta();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelectorAll('[data-pagina]')).toHaveLength(1);
    const titulo = await quien();
    await waitFor(() => expect(document.activeElement).toBe(titulo));
    expect(screen.getByText(SIN_PEDIR)).toBeInTheDocument();
    expect(screen.queryByText(/No pudimos completar/)).toBeNull();
  });

  // @ac AC-29.19
  it('el detalle de un platillo: queda el menú debajo', async () => {
    const m = await montarMesa(RUTA);
    await m.u.click((await screen.findAllByRole('button', { name: /Guacamole de la casa/ }))[0]!);
    await screen.findByRole('button', { name: /^Agregar · / });
    m.cuenta.cerrarPorPersonal('Marisol');
    await abierta();
    expect(screen.queryByRole('button', { name: /^Agregar · / })).toBeNull();
    const titulo = await quien();
    await waitFor(() => expect(document.activeElement).toBe(titulo));
    await cerrarLaHoja(m);
    expect(screen.queryByRole('button', { name: 'Volver al menú' })).toBeNull(); // ni el platillo, ni «Mi mesa»
    expect(screen.getByRole('searchbox', { name: 'Buscar en el menú' })).toBeInTheDocument();
  });

  // @ac AC-29.19
  it('la búsqueda se borra', async () => {
    const m = await montarMesa(RUTA);
    const campo = await screen.findByRole('searchbox', { name: 'Buscar en el menú' });
    await m.u.type(campo, 'guaca');
    m.cuenta.cerrarPorPersonal('Marisol');
    await abierta();
    expect(campo).toHaveValue('');
    expect(document.activeElement).not.toBe(campo);
    await cerrarLaHoja(m);
    expect(document.activeElement).not.toBe(campo); // no vuelve a sacar el teclado
  });

  // @ac AC-29.19
  it.each([
    ['la hoja de filtros', 'Filtrar el menú', async (m: Mesa) => void (await m.u.click(await screen.findByRole('button', { name: 'Filtros' })))],
    [
      '«Mis ajustes»',
      'Mis ajustes',
      async (m: Mesa) => {
        const orden = await abrirMiOrden(m.u);
        await m.u.click(within(orden).getByRole('button', { name: 'Mis ajustes' }));
      },
    ],
    [
      '«Agregar a alguien»',
      'Agregar a alguien',
      async (m: Mesa) => {
        const orden = await abrirMiOrden(m.u);
        await m.u.click(within(orden).getByRole('button', { name: 'Agregar a alguien' }));
      },
    ],
  ])('%s', async (_que, nombre, abrir) => {
    const m = await montarMesa(RUTA);
    await abrir(m);
    await screen.findByRole('dialog', { name: nombre });
    m.cuenta.cerrarPorPersonal('Marisol');
    await abierta();
    expect(screen.queryByRole('dialog', { name: nombre })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelectorAll('[data-pagina]')).toHaveLength(1);
    // El menú sigue detenido detrás de la única página.
    expect(document.documentElement.style.overflow).toBe('hidden');
    await cerrarLaHoja(m);
    expect(hayPagina()).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.documentElement.style.overflow).toBe('');
  });
});

describe('lo que iba en camino', () => {
  // @ac AC-29.19
  it('«Llamar al mesero» en vuelo: la llamada sale igual y el foco se queda en quién cerró la cuenta', async () => {
    const m = await montarMesa(RUTA);
    const suelta = m.orden.retener('llamarMesero');
    await llamarAlMesero(m.u);
    m.cuenta.cerrarPorPersonal('Marisol');
    const titulo = await quien();
    suelta();
    await avanzar(200);
    expect(document.activeElement).toBe(titulo);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelectorAll('[data-pagina]')).toHaveLength(1);
    expect(m.orden.llamadas.filter((l) => l.metodo === 'llamarMesero')).toHaveLength(1);
  });

  // @ac AC-29.19
  it('un agregar que choca con el cierre no pinta un error, no vuelve a pintar la orden y dice que no se pidió', async () => {
    const m = await montarMesa(RUTA);
    const suelta = m.orden.retener('agregar');
    await m.u.click((await screen.findAllByRole('button', { name: /Guacamole de la casa/ }))[0]!);
    await m.u.click(await screen.findByRole('button', { name: /^Agregar · / }));
    m.cuenta.cerrarPorPersonal('Marisol');
    await abierta();
    suelta();
    await screen.findByText(SIN_PEDIR);
    expect(screen.queryByText(/No pudimos|Sin conexión/)).toBeNull();
    expect(Object.keys(window.localStorage).filter((k) => k.startsWith('carta:orden:'))).toHaveLength(0);
  });

  // @ac AC-29.19
  it('un confirmar que choca con el cierre no vuelve a escribir la orden guardada y sigue diciendo que no se pidió', async () => {
    const m = await montarMesa(RUTA);
    await m.orden.servicio.agregar(PLATILLO_A, 1, null);
    await screen.findByRole('button', { name: /^1 platillo ·/ });
    const suelta = m.orden.retener('confirmar');
    const orden = await abrirMiOrden(m.u);
    await m.u.click(within(orden).getByRole('button', { name: /^Confirmar mi orden/ }));
    m.cuenta.cerrarPorPersonal('Marisol');
    await abierta();
    suelta();
    await avanzar(200);
    expect(screen.getByText(SIN_PEDIR)).toBeInTheDocument();
    expect(screen.queryByText(/No pudimos|Sin conexión/)).toBeNull();
    expect(Object.keys(window.localStorage).filter((k) => k.startsWith('carta:orden:'))).toHaveLength(0);
  });

  // @ac AC-29.19
  it('lo que ya se había confirmado no se dice que no se pidió', async () => {
    const m = await montarMesa(RUTA);
    await m.orden.servicio.agregar(PLATILLO_A, 1, null);
    await m.orden.servicio.confirmar('clave-1');
    await screen.findByRole('button', { name: BARRA });
    await avanzar(200);
    m.cuenta.cerrarPorPersonal('Marisol');
    await quien();
    expect(screen.queryByText(SIN_PEDIR)).toBeNull();
  });

  // @ac AC-29.19
  it('«no se pidió» sigue ahí si la pestaña se descarta antes de cerrar la hoja', async () => {
    const m = await montarMesa(RUTA);
    await m.orden.servicio.agregar(PLATILLO_A, 1, null);
    await screen.findByRole('button', { name: /^1 platillo ·/ });
    m.cuenta.cerrarPorPersonal('Marisol');
    await screen.findByText(SIN_PEDIR);
    await recargar(m);
    await screen.findByText(SIN_PEDIR);
  });

  // @ac AC-29.19
  it('cerrada con la app sin abrir, lo que quedaba en el teléfono se dice que no se pidió', async () => {
    const m = await montarMesa(RUTA);
    await m.orden.servicio.agregar(PLATILLO_A, 1, null);
    await screen.findByRole('button', { name: /^1 platillo ·/ });
    m.vista.unmount();
    m.cuenta.cerrarPorPersonal('Marisol');
    await montarMesa(RUTA, { sims: { entrada: m.entrada, orden: m.orden, cuenta: m.cuenta }, esperarMesa: false });
    await screen.findByText(SIN_PEDIR);
  });
});

describe('más casos de cuándo se abre', () => {
  // @ac AC-29.19
  it('con el teléfono bloqueado y la página viva: se abre al desbloquear', async () => {
    const m = await montarMesa(RUTA);
    ocultar(true);
    m.cuenta.cerrarPorPersonal('Marisol');
    await segundoASegundo(5);
    expect(hayPagina()).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    ocultar(false);
    await abierta();
    await quien();
  });

  // @ac AC-29.19
  it('cerrada por el sistema también se abre, sin nombre', async () => {
    const m = await montarMesa(RUTA);
    m.cuenta.cerrarPorSistema();
    await abierta();
    expect(await screen.findByRole('heading', { name: 'Tu cuenta está cerrada.' })).toBeInTheDocument();
    expect(screen.getByText(YA_NO)).toBeInTheDocument();
  });

  // @ac AC-29.19
  it('con la mesa ya «pagada» y la cuenta un paso atrás no se abre', async () => {
    await montarMesa(RUTA, {
      esperarMesa: false,
      preparar: ({ cuenta, entrada }) => {
        cuenta.cerrarPorPersonal('Marisol');
        entrada.fijarFase('pagada');
      },
    });
    await yaLeida();
    expect(hayPagina()).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // @ac AC-29.19
  it('en un platillo abierto por enlace directo: queda el menú', async () => {
    const m = await montarMesa(`/m/${CODIGO_SEMILLA}/platillo/${PLATILLO_A}`, { esperarMesa: false });
    await screen.findByRole('button', { name: /^Agregar · / });
    m.cuenta.cerrarPorPersonal('Marisol');
    await abierta();
    expect(screen.queryByRole('button', { name: /^Agregar · / })).toBeNull();
    await cerrarLaHoja(m);
    expect(screen.queryByRole('button', { name: 'Volver al menú' })).toBeNull();
    expect(screen.getByRole('searchbox', { name: 'Buscar en el menú' })).toBeInTheDocument();
  });

  // @ac AC-29.19
  it('con «Cerrar mi cuenta» abierta sobre un platillo, el platillo y la búsqueda se quitan', async () => {
    const m = await montarMesa(RUTA);
    const campo = await screen.findByRole('searchbox', { name: 'Buscar en el menú' });
    await m.u.type(campo, 'guaca');
    await m.u.click((await screen.findAllByRole('button', { name: /Guacamole de la casa/ }))[0]!);
    const miMesa = await verMiOrden(m.u);
    await m.u.click(within(miMesa).getByRole('button', { name: 'Cerrar mi cuenta' }));
    await paginaAbierta('Cerrar mi cuenta');
    await avanzar(200);
    m.cuenta.cerrarPorPersonal('Marisol');
    const titulo = await quien();
    await waitFor(() => expect(campo).toHaveValue(''));
    await waitFor(() => expect(document.activeElement).toBe(titulo));
    await cerrarLaHoja(m);
    expect(screen.queryByRole('button', { name: 'Volver al menú' })).toBeNull(); // de la cuenta, derecho al menú
    const barra = await laBarra();
    await waitFor(() => expect(document.activeElement).toBe(barra));
  });

  // @ac AC-29.19
  it('«ya no puedes pedir» no sale con el pago validado ni cuando la cerró uno mismo', async () => {
    const m = await montarMesa(RUTA);
    await m.cuenta.servicio.cerrar(null, null);
    await m.u.click(await laBarra());
    await screen.findByRole('heading', { name: 'Cerraste tu cuenta.' });
    expect(screen.queryByText(YA_NO)).toBeNull();
    m.cuenta.validarPago('Marisol');
    await screen.findByText('Marisol validó tu pago. ¡Gracias!');
    expect(screen.queryByText(YA_NO)).toBeNull();
  });

  // @ac AC-29.19
  it('cerrada por el personal y ya validada, tampoco lo dice al abrirla', async () => {
    const m = await montarMesa(RUTA, {
      esperarMesa: false,
      preparar: ({ cuenta }) => {
        cuenta.cerrarPorPersonal('Marisol');
        cuenta.validarPago('Marisol');
      },
    });
    await m.u.click(await laBarra());
    await screen.findByText('Marisol validó tu pago. ¡Gracias!');
    expect(screen.queryByText(YA_NO)).toBeNull();
  });

  it('una cuenta que dice cuándo se cerró pero no quién no cuenta como del personal ni tumba nada', () => {
    const sinAutor = { cerrada: { en: '2026-12-07T21:00:00Z' } } as unknown as CuentaComensal;
    expect(laCerroElPersonal(sinAutor)).toBe(false);
  });
});

describe('si la lectura de la cuenta falla', () => {
  async function cerradaConFallos(...fallos: ReturnType<typeof errorSimulado>[]) {
    const m = await montarMesa(RUTA);
    for (const f of fallos) m.cuenta.fallarUnaVez('obtener', f);
    m.cuenta.cerrarPorPersonal('Marisol');
    await avanzar(100);
    return m;
  }

  // @ac AC-29.19
  it('tres fallos seguidos y a la cuarta se abre; al acertar deja de preguntar', async () => {
    const ocupado = () => errorSimulado(503, 'SERVICIO_OCUPADO');
    const m = await cerradaConFallos(ocupado(), ocupado(), ocupado());
    await segundoASegundo(40);
    expect(miCuenta()).not.toBeNull();
    const van = lecturasDeCuenta(m);
    expect(van).toBe(4);
    await segundoASegundo(60);
    expect(lecturasDeCuenta(m)).toBe(van);
  });

  // @ac AC-29.19
  it('una respuesta que no se pudo leer (el portal del wifi) también se reintenta', async () => {
    await cerradaConFallos(errorSimulado(200, 'RESPUESTA_INVALIDA'));
    await segundoASegundo(10);
    await abierta();
    await quien();
  });

  // @ac AC-29.19
  it('respeta `Retry-After`: con 60 s no pregunta antes', async () => {
    const m = await cerradaConFallos(errorSimulado(429, 'DEMASIADAS_PETICIONES', 'Espera.', 60));
    const primeras = lecturasDeCuenta(m);
    await segundoASegundo(55);
    expect(lecturasDeCuenta(m)).toBe(primeras);
    await segundoASegundo(25);
    expect(lecturasDeCuenta(m)).toBe(primeras + 1);
  });

  // @ac AC-29.19
  it('con el servidor saturado (`Retry-After` de 2 s) va espaciando', async () => {
    const m = await cerradaConFallos(...Array.from({ length: 40 }, () => errorSimulado(503, 'SERVICIO_OCUPADO', 'Ocupado.', 2)));
    const primeras = lecturasDeCuenta(m);
    await segundoASegundo(60);
    expect(lecturasDeCuenta(m) - primeras).toBeGreaterThanOrEqual(2);
    expect(lecturasDeCuenta(m) - primeras).toBeLessThanOrEqual(5);
  });

  // @ac AC-29.19
  it('un 4xx definitivo no se repite', async () => {
    const m = await cerradaConFallos(errorSimulado(422, 'PAYLOAD_INVALIDO'), errorSimulado(422, 'PAYLOAD_INVALIDO'));
    const primeras = lecturasDeCuenta(m);
    await segundoASegundo(60);
    expect(lecturasDeCuenta(m)).toBe(primeras);
  });

  // @ac AC-29.19
  it('reabierta, si la lectura siguiente falla no se queda diciendo que está cerrada', async () => {
    const m = await montarMesa(RUTA);
    m.cuenta.cerrarPorPersonal('Marisol');
    await quien();
    m.cuenta.fallarUnaVez('obtener', errorSimulado(503, 'SERVICIO_OCUPADO'));
    m.cuenta.reabrir();
    await paginaAbierta('Cerrar mi cuenta');
    await avanzar(200);
    expect(screen.queryByRole('heading', { name: 'Marisol cerró tu cuenta.' })).toBeNull();
    expect(screen.queryByText(YA_NO)).toBeNull();
  });
});

describe('«no se pidió» sólo cuando es cierto', () => {
  const agregarDesdeElMenu = async (m: Mesa) => {
    await m.u.click((await screen.findAllByRole('button', { name: /Guacamole de la casa/ }))[0]!);
    await m.u.click(await screen.findByRole('button', { name: /^Agregar · / }));
  };

  // @ac AC-29.19
  it('lo que la cuenta sí trae en sus partidas no', async () => {
    const m = await montarMesa(RUTA);
    await m.orden.servicio.agregar(PLATILLO_A, 1, null);
    await screen.findByRole('button', { name: /^1 platillo ·/ });
    m.cuenta.anotarItems(m.orden.orden()!.items); // ya es un cargo, aunque el teléfono aún la vea «armándose»
    m.cuenta.cerrarPorPersonal('Marisol');
    await quien();
    await avanzar(200);
    expect(screen.queryByText(SIN_PEDIR)).toBeNull();
  });

  // @ac AC-29.19
  it('reabierta y vuelta a cerrar, no repite el aviso de lo que se armaba', async () => {
    const m = await montarMesa(RUTA);
    await m.orden.servicio.agregar(PLATILLO_A, 1, null);
    await screen.findByRole('button', { name: /^1 platillo ·/ });
    m.cuenta.cerrarPorPersonal('Marisol');
    await screen.findByText(SIN_PEDIR);
    await cerrarLaHoja(m);
    m.cuenta.reabrir();
    await screen.findByRole('button', { name: BARRA });
    m.cuenta.cerrarPorPersonal('Ernesto');
    await quien('Ernesto');
    await avanzar(200);
    expect(screen.queryByText(SIN_PEDIR)).toBeNull();
  });

  // @ac AC-29.19
  it('reabierta y vuelta a cerrar, tampoco el de un «agregar» que chocó', async () => {
    const m = await montarMesa(RUTA);
    const suelta = m.orden.retener('agregar');
    await agregarDesdeElMenu(m);
    m.cuenta.cerrarPorPersonal('Marisol');
    await abierta();
    suelta();
    await screen.findByText(SIN_PEDIR);
    await cerrarLaHoja(m);
    m.cuenta.reabrir();
    await screen.findByRole('button', { name: BARRA });
    m.cuenta.cerrarPorPersonal('Ernesto');
    await quien('Ernesto');
    await avanzar(200);
    expect(screen.queryByText(SIN_PEDIR)).toBeNull();
  });

  // @ac AC-29.19
  it('un choque de un cierre que el teléfono nunca vio se olvida al pedir y confirmar de nuevo', async () => {
    const m = await montarMesa(RUTA);
    m.orden.cerrarCuenta(); // el personal cierra y reabre antes de que el teléfono se entere
    await agregarDesdeElMenu(m);
    await screen.findByRole('alert');
    m.orden.reabrirCuenta();
    await m.u.click(screen.getByRole('button', { name: /^Agregar · / }));
    await screen.findByText('Agregado a tu orden');
    const orden = await verMiOrden(m.u);
    await m.u.click(within(orden).getByRole('button', { name: /^Confirmar mi orden/ }));
    await within(orden).findByRole('button', { name: 'Cambiar orden' });
    m.cuenta.cerrarPorPersonal('Ernesto');
    await quien('Ernesto');
    await avanzar(200);
    expect(screen.queryByText(SIN_PEDIR)).toBeNull();
  });
});

describe('la marca del teléfono no se queda', () => {
  const marcaAjena = JSON.stringify({ en: 'x', visto: true, sinPedir: false, guardado_en: Date.now() });

  // @ac AC-29.19
  it('al entrar en una mesa se quita la de otra', async () => {
    window.localStorage.setItem('carta:cierre:v1:otra-sesion', marcaAjena);
    await montarMesa(RUTA);
    await waitFor(() => expect(marcas()).toHaveLength(0));
  });

  // @ac AC-29.19
  it('se borra al cerrarse la mesa', async () => {
    const m = await montarMesa(RUTA);
    m.cuenta.cerrarPorPersonal('Marisol');
    await quien();
    expect(marcas()).toHaveLength(1);
    act(() => m.entrada.cerrar());
    await waitFor(() => expect(marcas()).toHaveLength(0));
  });

  // @ac AC-29.19
  it('con el almacén bloqueado nada se cae y no se abre dos veces', async () => {
    const roto = () => {
      throw new Error('bloqueado');
    };
    const almacenCierre = crearAlmacenCierre(() => ({ getItem: roto, setItem: roto, removeItem: roto }) as unknown as Storage);
    const m = await montarMesa(RUTA, { almacenCierre });
    const suelta = m.orden.retener('agregar');
    await m.u.click((await screen.findAllByRole('button', { name: /Guacamole de la casa/ }))[0]!);
    await m.u.click(await screen.findByRole('button', { name: /^Agregar · / }));
    m.cuenta.cerrarPorPersonal('Marisol');
    await quien();
    await cerrarLaHoja(m);
    suelta(); // llega el choque: cambia «no se pidió», y no por eso vuelve a saltar
    await avanzar(500);
    expect(miCuenta()).toBeNull();
  });
});

describe('con la cuenta cerrada', () => {
  const llamar = () => screen.findByRole('button', { name: 'Llamar al mesero' });
  const enfriando = () => screen.findAllByText('Mesero avisado. Otra llamada en 3 minutos.');

  // @ac AC-12.3
  it('se puede llamar al mesero desde la cuenta, con el mismo enfriamiento', async () => {
    const m = await montarMesa(RUTA);
    m.cuenta.cerrarPorPersonal('Marisol');
    await quien();
    await llamarAlMesero(m.u);
    await enfriando();
    expect(m.orden.llamadas.filter((l) => l.metodo === 'llamarMesero')).toHaveLength(1);
    await m.u.keyboard('{Escape}');
    await enfriando(); // y se lee en la página
    await cerrarLaHoja(m);
    await m.u.click(await laBarra());
    await enfriando();
  });

  // @ac AC-12.3
  it('la llamada hecha antes desde el menú también enfría la de la cuenta', async () => {
    const m = await montarMesa(RUTA);
    await llamarAlMesero(m.u);
    await enfriando();
    m.cuenta.cerrarPorPersonal('Marisol');
    await quien();
    await enfriando();
    await abrirCampana(m.u);
    expect(screen.queryByRole('button', { name: 'Llamar al mesero' })).toBeNull();
  });

  // @ac AC-12.3
  it('también con el pago ya validado', async () => {
    const m = await montarMesa(RUTA, {
      esperarMesa: false,
      preparar: ({ cuenta }) => {
        cuenta.cerrarPorPersonal('Marisol');
        cuenta.validarPago('Marisol');
      },
    });
    await m.u.click(await laBarra());
    await llamarAlMesero(m.u);
    await enfriando();
  });

  // @ac AC-12.3
  // @ac AC-37.10
  it('«Mesero avisado» se quita solo a los 3 minutos y sube lo de abajo: un toque pegado no cae en «Ya pagué»', async () => {
    const m = await montarMesa(RUTA);
    m.cuenta.cerrarPorPersonal('Marisol', 4800);
    await quien();
    await llamarAlMesero(m.u);
    await m.u.keyboard('{Escape}');
    const [avisado] = await screen.findAllByText(/^Mesero avisado\. Otra llamada/);
    await avanzar(170_000);
    expect(avisado).toBeInTheDocument();
    const yaPague = screen.getByRole('button', { name: 'Ya pagué' });
    const pagos = () => m.cuenta.llamadas.filter((l) => l.metodo === 'yaPague').length;
    await hastaQueSeQuite(avisado!, 15_000);
    // Sin buscar nada en medio: con la máquina cargada, buscar tarda más que la guarda.
    fireEvent.click(yaPague, { detail: 1 });
    expect(avisado).not.toBeInTheDocument();
    await avanzar(700);
    expect(pagos()).toBe(0);
    fireEvent.click(yaPague, { detail: 1 });
    await avanzar(50);
    expect(pagos()).toBe(1);
  });

  // @ac AC-12.3
  // @ac AC-37.10
  it('y la duda de una llamada sin respuesta, junto a la cuenta que quedó en la mesa, también se quita sola y sube lo de abajo', async () => {
    const m = await montarMesa(RUTA, SIN_ENSENAR_LA_LLAMADA);
    dejarCuenta(m);
    m.cuenta.cerrarPorPersonal('Marisol', 4800);
    await quien();
    m.orden.perderRespuesta('llamarMesero');
    await tocar(m.u, screen.getByRole('button', { name: 'Llamar al mesero' }));
    const duda = await screen.findByRole('alert');
    await avanzar(170_000);
    expect(duda).toBeInTheDocument();
    const yaPague = screen.getByRole('button', { name: 'Ya pagué' });
    const pagos = () => m.cuenta.llamadas.filter((l) => l.metodo === 'yaPague').length;
    await hastaQueSeQuite(duda, 15_000);
    fireEvent.click(yaPague, { detail: 1 });
    expect(duda).not.toBeInTheDocument();
    await avanzar(700);
    expect(pagos()).toBe(0);
    fireEvent.click(yaPague, { detail: 1 });
    await avanzar(50);
    expect(pagos()).toBe(1);
  });

  // @ac AC-12.3
  it('si la llamada no sale, la hoja de la campana lo dice; lo que falló antes en la orden no se le pega', async () => {
    const m = await montarMesa(RUTA);
    const suelta = m.orden.retener('agregar');
    await m.u.click((await screen.findAllByRole('button', { name: /Guacamole de la casa/ }))[0]!);
    await m.u.click(await screen.findByRole('button', { name: /^Agregar · / }));
    m.cuenta.cerrarPorPersonal('Marisol');
    await quien();
    suelta();
    await screen.findByText(SIN_PEDIR);
    expect(screen.queryByRole('alert')).toBeNull();
    m.orden.fallarUnaVez('llamarMesero', errorSimulado(0, 'SIN_RED'));
    await llamarAlMesero(m.u);
    expect(await screen.findByRole('alert')).toHaveTextContent('Sin conexión: no sabemos si tu mesero recibió el aviso.');
    await avanzar(600); // el aviso puede correr el botón: un toque pegado no cuenta
    await m.u.click(await llamar());
    await enfriando();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  // @ac AC-12.3
  it.each([
    ['sin red', () => errorSimulado(0, 'SIN_RED')],
    ['con un 500', () => errorSimulado(500, 'ERROR_INTERNO')],
    ['con un 200 cortado', () => errorSimulado(200, 'RESPUESTA_INVALIDA')],
  ])('la llamada le llegó y la respuesta se perdió (%s): no dice que no, y a los 3 minutos se calla (T-4.142)', async (_como, error) => {
    const m = await montarMesa(RUTA, SIN_ENSENAR_LA_LLAMADA);
    m.cuenta.cerrarPorPersonal('Marisol');
    await quien();
    m.orden.perderRespuesta('llamarMesero', error());
    await llamarAlMesero(m.u);
    expect(await screen.findByRole('alert')).toHaveTextContent(/no sabemos si tu mesero recibió el aviso.*no le llega dos veces/i);
    expect(screen.getByRole('alert')).not.toHaveTextContent(/no pudimos/i);
    await avanzar(182_000);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(m.orden.avisosAlMesero()).toBe(1);
  });

  // @ac AC-12.3
  it('si el lugar venció, dice eso y no «no sabemos» (T-4.142)', async () => {
    const m = await montarMesa(RUTA);
    m.cuenta.cerrarPorPersonal('Marisol');
    await quien();
    m.orden.fallarUnaVez('llamarMesero', errorSimulado(401, 'SIN_CREDENCIAL'));
    await llamarAlMesero(m.u);
    expect((await screen.findByRole('alert')).textContent).toBe('Tu lugar en la mesa venció. Vuelve a escanear el código de la mesa.');
  });

  // @ac AC-12.3
  it('un «no» que llega después de la duda no se va con el plazo de ella (T-4.142)', async () => {
    const m = await montarMesa(RUTA, SIN_ENSENAR_LA_LLAMADA);
    m.cuenta.cerrarPorPersonal('Marisol');
    await quien();
    m.orden.perderRespuesta('llamarMesero');
    await llamarAlMesero(m.u);
    await screen.findByRole('alert');
    await avanzar(100_000);
    m.orden.fallarUnaVez('llamarMesero', errorSimulado(422, 'VALIDACION'));
    await m.u.click(await llamar());
    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos avisar al mesero');
    await avanzar(82_000);
    expect(screen.getByRole('alert')).toHaveTextContent('No pudimos avisar al mesero');
  });

  // @ac AC-12.3
  it('el fallo de una llamada no sigue ahí al volver a abrir la hoja', async () => {
    const m = await montarMesa(RUTA);
    m.cuenta.cerrarPorPersonal('Marisol');
    await quien();
    m.orden.fallarUnaVez('llamarMesero', errorSimulado(0, 'SIN_RED'));
    await llamarAlMesero(m.u);
    await screen.findByRole('alert');
    await m.u.keyboard('{Escape}');
    await cerrarLaHoja(m);
    await m.u.click(await laBarra());
    await paginaAbierta('Mi cuenta');
    await abrirCampana(m.u);
    await llamar();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  // @ac AC-29.19
  it('el detalle de un platillo no ofrece agregar y dice por qué; reabierta, vuelve', async () => {
    const m = await montarMesa(RUTA);
    m.cuenta.cerrarPorPersonal('Marisol');
    await quien();
    await cerrarLaHoja(m);
    await m.u.click((await screen.findAllByRole('button', { name: /Guacamole de la casa/ }))[0]!);
    await screen.findByText('Tu cuenta está cerrada: ya no puedes agregar platillos.');
    expect(screen.queryByRole('button', { name: /^Agregar · / })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Ver mi orden/ })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Cantidad' })).toBeNull();
    m.cuenta.reabrir();
    await screen.findByRole('button', { name: /^Agregar · / });
  });
});

describe('reabierta mientras algo iba en camino', () => {
  const laAbierta = () => paginaAbierta('Cerrar mi cuenta');
  const noDiceCerrada = () => {
    expect(screen.queryByRole('heading', { name: /cerró tu cuenta\.|Cerraste tu cuenta\./ })).toBeNull();
    expect(screen.queryByText(YA_NO)).toBeNull();
  };
  const sigueAbierta = async () => {
    const hoja = await laAbierta();
    expect(await within(hoja).findByRole('button', { name: 'Cerrar mi cuenta' })).toBeInTheDocument();
    noDiceCerrada();
  };
  /** Con la red lenta: la relectura que dispara la reapertura llega después que la respuesta de la acción. */
  async function reabrirYSoltar(m: Mesa, soltar: () => void) {
    await avanzar(200);
    const soltarLaRelectura = m.cuenta.retener('obtener');
    m.cuenta.reabrir();
    await avanzar(500);
    await act(async () => soltar());
    await avanzar(500);
    noDiceCerrada(); // la respuesta vieja no se pinta ni un momento
    await act(async () => soltarLaRelectura());
    await avanzar(500);
  }

  // @ac AC-29.19
  it.each([
    ['«Ya pagué»', 'yaPague' as const, 'Ya pagué'],
    ['la propina', 'cambiarPropina' as const, '10 %'],
  ])('%s: la respuesta vieja no vuelve a pintar la cuenta cerrada', async (_, metodo, boton) => {
    const m = await montarMesa(RUTA);
    m.cuenta.cerrarPorPersonal('Marisol');
    await quien();
    const soltar = m.cuenta.retenerRespuesta(metodo);
    await m.u.click(screen.getByRole('button', { name: boton }));
    await reabrirYSoltar(m, soltar);
    await sigueAbierta();
  });

  // @ac AC-29.19
  it('«Cerrar mi cuenta» propio: tampoco', async () => {
    const m = await montarMesa(RUTA);
    const orden = await abrirMiOrden(m.u);
    await m.u.click(within(orden).getByRole('button', { name: 'Cerrar mi cuenta' }));
    const hoja = await laAbierta();
    const soltar = m.cuenta.retenerRespuesta('cerrar');
    await m.u.click(within(hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
    await screen.findByRole('heading', { name: 'Cerraste tu cuenta.' });
    await reabrirYSoltar(m, soltar);
    await sigueAbierta();
  });

  // @ac AC-29.19
  it('una lectura pedida antes de reabrir que llega después no se pinta', async () => {
    const m = await montarMesa(RUTA);
    const orden = await abrirMiOrden(m.u);
    await m.u.click(within(orden).getByRole('button', { name: 'Cerrar mi cuenta' }));
    await laAbierta();
    await avanzar(200);
    const soltarLaVieja = m.cuenta.retener('obtener');
    m.cuenta.cerrarPorPersonal('Marisol'); // su lectura queda en camino, con la foto de «cerrada»
    await avanzar(500);
    const soltarLaNueva = m.cuenta.retener('obtener');
    m.cuenta.reabrir();
    await avanzar(500);
    await act(async () => soltarLaVieja());
    await avanzar(200);
    expect(screen.queryByRole('heading', { name: 'Marisol cerró tu cuenta.' })).toBeNull();
    await act(async () => soltarLaNueva());
    await sigueAbierta();
  });
});

describe('la cuenta a la vista que no llegó a leerse', () => {
  const ocupado = () => errorSimulado(503, 'SERVICIO_OCUPADO', 'Ocupado.');
  const fallar = (m: Mesa, veces: number) => {
    for (let i = 0; i < veces; i += 1) m.cuenta.fallarUnaVez('obtener', ocupado());
  };
  async function reabiertaConFallos(veces: number) {
    const m = await montarMesa(RUTA);
    m.cuenta.cerrarPorPersonal('Marisol');
    await quien();
    fallar(m, veces);
    m.cuenta.reabrir();
    await avanzar(200);
    return m;
  }
  const seDejaDePreguntar = async (m: Mesa) => {
    const van = lecturasDeCuenta(m);
    await segundoASegundo(90);
    expect(lecturasDeCuenta(m)).toBe(van);
  };

  // @ac AC-29.19
  it('validado el pago, si esa lectura falla se repite y la hoja deja de ofrecer «Ya pagué»', async () => {
    const m = await montarMesa(RUTA);
    m.cuenta.cerrarPorPersonal('Marisol');
    await quien();
    fallar(m, 2);
    m.cuenta.validarPago('Marisol');
    await segundoASegundo(20);
    expect(screen.getByText(/validó tu pago/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ya pagué' })).toBeNull();
    await seDejaDePreguntar(m);
  });

  // @ac AC-29.19
  it('reabierta con la hoja abierta, si la lectura falla se repite hasta que llega y ahí para', async () => {
    const m = await reabiertaConFallos(3);
    await segundoASegundo(40);
    const hoja = screen.getByRole('main', { name: 'Cerrar mi cuenta' });
    expect(within(hoja).getByRole('button', { name: 'Cerrar mi cuenta' })).toBeInTheDocument();
    await seDejaDePreguntar(m);
  });

  // @ac AC-29.19
  it('y al cerrar la hoja deja de preguntar', async () => {
    const m = await reabiertaConFallos(200);
    await segundoASegundo(10);
    await alMenu(m.u);
    await avanzar(500);
    await seDejaDePreguntar(m);
  });

  // @ac AC-29.19
  it('y con la página oculta no pregunta; al volver, sí', async () => {
    const m = await reabiertaConFallos(200);
    ocultar(true);
    await avanzar(500);
    await seDejaDePreguntar(m);
    const van = lecturasDeCuenta(m);
    ocultar(false);
    await segundoASegundo(40);
    expect(lecturasDeCuenta(m)).toBeGreaterThan(van);
  });
});
