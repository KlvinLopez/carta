/**
 * La cuenta que cierra el personal se abre sola en el teléfono (T-4.57, AC-29.19). Aquí el servidor es simulado; el
 * recorrido con el personal de verdad está en `frontend/scripts/verificar-eventos.mjs`.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA, errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { PLATILLO_A } from '../../mocks/servicioOrdenSimulado';
import { abrirMiOrden, avanzar, montarMesa } from '../orden/utilesPrueba';

const RUTA = `/m/${CODIGO_SEMILLA}/menu`;

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

type Mesa = Awaited<ReturnType<typeof montarMesa>>;

const miCuenta = () => screen.queryByRole('dialog', { name: 'Mi cuenta' });
const abierta = () => screen.findByRole('dialog', { name: 'Mi cuenta' });
const quien = (nombre = 'Marisol') => screen.findByRole('heading', { name: `${nombre} cerró tu cuenta.` });
const laBarra = () => screen.findByRole('button', { name: /^Mi cuenta · / });
const cerrarLaHoja = (m: Mesa) => m.u.click(screen.getByRole('button', { name: 'Cerrar la hoja de mi cuenta' }));
const SIN_PEDIR = 'Lo que no habías confirmado no se pidió.';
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
    const hoja = await screen.findByRole('dialog', { name: 'Cerrar mi cuenta' });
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
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // @ac AC-29.19
  it('si ya estaba mirando «Cerrar mi cuenta», la hoja cambia y el foco va a quién la cerró', async () => {
    const m = await montarMesa(RUTA);
    const orden = await abrirMiOrden(m.u);
    await m.u.click(within(orden).getByRole('button', { name: 'Cerrar mi cuenta' }));
    await screen.findByRole('dialog', { name: 'Cerrar mi cuenta' });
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
    await screen.findByRole('button', { name: /^Mi orden/ });
    expect(screen.queryByRole('dialog')).toBeNull();
    m.cuenta.cerrarPorPersonal('Ernesto');
    await abierta();
    await quien('Ernesto');
  });

  // @ac AC-29.19
  it('cerrada la hoja antes de que llegara la cuenta, no vuelve a saltar', async () => {
    const m = await montarMesa(RUTA);
    const suelta = m.cuenta.retener('obtener');
    m.cuenta.cerrarPorPersonal('Marisol');
    const barra = await screen.findByRole('button', { name: 'Mi cuenta' });
    await m.u.click(barra);
    await m.u.click(screen.getByRole('button', { name: 'Cerrar la hoja de mi cuenta' }));
    suelta();
    await yaLeida();
    expect(screen.queryByRole('dialog')).toBeNull();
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

  it('la marca del teléfono no lleva nombres, alias ni el código de la mesa', async () => {
    const m = await montarMesa(RUTA);
    m.cuenta.cerrarPorPersonal('Marisol');
    await quien();
    await cerrarLaHoja(m);
    const claves = Object.keys(window.localStorage).filter((k) => k.startsWith('carta:cierre:'));
    expect(claves).toHaveLength(1);
    const todo = claves[0]! + window.localStorage.getItem(claves[0]!);
    expect(todo).not.toContain(CODIGO_SEMILLA);
    expect(todo).not.toMatch(/Marisol|Comensal/);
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
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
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
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });

  // @ac AC-29.19
  it('la hoja de la orden, con la nota de un platillo a medio escribir', async () => {
    const m = await montarMesa(RUTA);
    await m.orden.servicio.agregar(PLATILLO_A, 1, null);
    await screen.findByRole('button', { name: /^Mi orden · 1/ });
    const orden = await abrirMiOrden(m.u);
    await m.u.type(within(orden).getByLabelText('Nota para la cocina'), 'sin cebo');
    m.cuenta.cerrarPorPersonal('Marisol');
    await abierta();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    const titulo = await quien();
    await waitFor(() => expect(document.activeElement).toBe(titulo));
    expect(screen.getByText(SIN_PEDIR)).toBeInTheDocument();
    expect(screen.queryByText(/No pudimos completar/)).toBeNull();
  });

  // @ac AC-29.19
  it('el detalle de un platillo: queda el menú debajo', async () => {
    const m = await montarMesa(RUTA);
    await m.u.click((await screen.findAllByRole('button', { name: /Guacamole de la casa/ }))[0]!);
    await screen.findByRole('button', { name: /^Agregar a mi orden/ });
    m.cuenta.cerrarPorPersonal('Marisol');
    await abierta();
    // El historial del enrutador se mueve como transición: un instante después que la hoja.
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Agregar a mi orden/ })).toBeNull());
    expect(screen.queryByRole('button', { name: 'Volver al menú' })).toBeNull();
    const titulo = await quien();
    await waitFor(() => expect(document.activeElement).toBe(titulo));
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
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    // La página sigue bloqueada detrás de la única hoja.
    expect(document.body.style.overflow).toBe('hidden');
    await cerrarLaHoja(m);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.body.style.overflow).toBe('');
  });
});

describe('lo que iba en camino', () => {
  // @ac AC-29.19
  it('«Llamar al mesero» en vuelo: la llamada sale igual y el foco se queda en quién cerró la cuenta', async () => {
    const m = await montarMesa(RUTA);
    const suelta = m.orden.retener('llamarMesero');
    const orden = await abrirMiOrden(m.u);
    await m.u.click(within(orden).getByRole('button', { name: 'Llamar al mesero' }));
    m.cuenta.cerrarPorPersonal('Marisol');
    const titulo = await quien();
    suelta();
    await avanzar(200);
    expect(document.activeElement).toBe(titulo);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(m.orden.llamadas.filter((l) => l.metodo === 'llamarMesero')).toHaveLength(1);
  });

  // @ac AC-29.19
  it('un agregar que choca con el cierre no pinta un error, no vuelve a pintar la orden y dice que no se pidió', async () => {
    const m = await montarMesa(RUTA);
    const suelta = m.orden.retener('agregar');
    await m.u.click((await screen.findAllByRole('button', { name: /Guacamole de la casa/ }))[0]!);
    await m.u.click(await screen.findByRole('button', { name: /^Agregar a mi orden/ }));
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
    await screen.findByRole('button', { name: /^Mi orden · 1/ });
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
    await screen.findByRole('button', { name: /^Mi orden/ });
    await avanzar(200);
    m.cuenta.cerrarPorPersonal('Marisol');
    await quien();
    expect(screen.queryByText(SIN_PEDIR)).toBeNull();
  });

  // @ac AC-29.19
  it('«no se pidió» sigue ahí si la pestaña se descarta antes de cerrar la hoja', async () => {
    const m = await montarMesa(RUTA);
    await m.orden.servicio.agregar(PLATILLO_A, 1, null);
    await screen.findByRole('button', { name: /^Mi orden · 1/ });
    m.cuenta.cerrarPorPersonal('Marisol');
    await screen.findByText(SIN_PEDIR);
    await recargar(m);
    await screen.findByText(SIN_PEDIR);
  });

  // @ac AC-29.19
  it('cerrada con la app sin abrir, lo que quedaba en el teléfono se dice que no se pidió', async () => {
    const m = await montarMesa(RUTA);
    await m.orden.servicio.agregar(PLATILLO_A, 1, null);
    await screen.findByRole('button', { name: /^Mi orden · 1/ });
    m.vista.unmount();
    m.cuenta.cerrarPorPersonal('Marisol');
    await montarMesa(RUTA, { sims: { entrada: m.entrada, orden: m.orden, cuenta: m.cuenta }, esperarMesa: false });
    await screen.findByText(SIN_PEDIR);
  });
});
