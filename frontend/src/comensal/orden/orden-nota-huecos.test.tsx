/**
 * Los casos de la nota para la cocina que la revisión de pruebas de T-4.97 encontró sin vigilar: la copia del teléfono al
 * recargar, borrar una nota guardada, pasarse del tope mientras se guarda, reintentar desde la cuenta, lo armado antes de
 * unirse y lo guardado con otra forma.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA, errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { PLATILLO_A, PLATILLO_B } from '../../mocks/servicioOrdenSimulado';
import { crearAlmacenArmado } from '../armado/almacenArmado';
import { almacenArmadoDePrueba, armarDosGuacamoles, montarVisita } from '../llave/utilesPrueba';
import { abrirMiOrden, almacenamientoEnMemoria, avanzar, montarMesa, CONFIRMAR, abrirCantidadYNota } from './utilesPrueba';
import { MI_MESA, paginaAbierta } from '../mesa/utilesPrueba';

const RUTA = `/m/${CODIGO_SEMILLA}/menu`;

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

async function conPlatillo(nota: string | null = null, opciones: Parameters<typeof montarMesa>[1] = {}) {
  const m = await montarMesa(RUTA, opciones);
  await m.orden.servicio.agregar(PLATILLO_A, 1, nota);
  const hoja = await abrirMiOrden(m.u);
  await abrirCantidadYNota(m.u, hoja, 'Guacamole de la casa');
  return { ...m, hoja };
}

const campos = (hoja: HTMLElement) => within(hoja).getAllByRole<HTMLInputElement>('textbox', { name: 'Nota para la cocina' });
const campo = (hoja: HTMLElement) => campos(hoja)[0]!;
const escribir = (el: HTMLElement, texto: string) => fireEvent.change(el, { target: { value: texto } });
const tocarConfirmar = (hoja: HTMLElement) => fireEvent.click(within(hoja).getByRole('button', { name: CONFIRMAR }));
const confirmada = (hoja: HTMLElement) => within(hoja).findByRole('button', { name: 'Cambiar orden' });
type Mesa = Awaited<ReturnType<typeof montarMesa>>;
const de = (m: Pick<Mesa, 'orden'>, metodo: string) => m.orden.llamadas.filter((l) => l.metodo === metodo);
const notas = (m: Pick<Mesa, 'orden'>) => m.orden.orden()?.items.map((i) => i.notas);

/** La cuenta con platillos sin confirmar, hasta antes de «Confirmarlos y cerrar mi cuenta». */
async function hastaConfirmarLoPendiente(m: Awaited<ReturnType<typeof conPlatillo>>) {
  fireEvent.click(within(m.hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
  const cuenta = await paginaAbierta('Cerrar mi cuenta');
  await m.u.click(await within(cuenta).findByRole('button', { name: 'Cerrar mi cuenta' }));
  const confirmarlos = await within(cuenta).findByRole('button', { name: 'Confirmarlos y cerrar mi cuenta' });
  return { cuenta, confirmarlos };
}
const cierres = (m: Mesa) => m.cuenta.llamadas.filter((l) => l.metodo === 'cerrar');

describe('lo escrito, en el teléfono y al reintentar', () => {
  // @ac AC-10.3
  it('a medias, llega un cambio de la mesa y se recarga: sigue escrito', async () => {
    const m = await conPlatillo();
    escribir(campo(m.hoja), 'sin ceb');
    await m.orden.servicio.agregar(PLATILLO_B, 1, null);
    await within(m.hoja).findByRole('button', { name: 'Cantidad y nota de Tostadas de atún' });
    cleanup();
    const otra = await montarMesa(RUTA, { sims: { entrada: m.entrada, orden: m.orden } });
    const hoja = await abrirMiOrden(otra.u);
    await within(hoja).findByText('«sin ceb»'); // plegada también se lee, y dice que no se ha guardado
    expect(within(hoja).getByText('Sin guardar').closest('li')).toHaveTextContent('Guacamole de la casa');
    await abrirCantidadYNota(otra.u, hoja, 'Guacamole de la casa');
    expect(campo(hoja)).toHaveValue('sin ceb');
  });

  // @ac AC-10.3
  it.each<[string]>([[''], ['con nuez']])('una nota ya guardada cambiada a «%s», sin salir del campo, no vuelve sola a la de antes', async (nueva) => {
    const m = await conPlatillo('sin nuez');
    expect(campo(m.hoja)).toHaveValue('sin nuez');
    escribir(campo(m.hoja), nueva);
    await avanzar(100);
    expect(campo(m.hoja)).toHaveValue(nueva);
    tocarConfirmar(m.hoja);
    await confirmada(m.hoja);
    expect(notas(m)).toEqual([nueva || null]);
  });

  // @ac AC-10.6
  it('pasarse de 140 mientras se guarda: ni se manda ni se confirma', async () => {
    const m = await conPlatillo();
    const soltar = m.orden.retener('cambiar');
    escribir(campo(m.hoja), 'sin sal');
    tocarConfirmar(m.hoja);
    await waitFor(() => expect(de(m, 'cambiar')).toHaveLength(1));
    escribir(campo(m.hoja), 'y'.repeat(141));
    await act(async () => soltar());
    await avanzar(500);
    expect(de(m, 'cambiar')).toHaveLength(1);
    expect(de(m, 'confirmar')).toHaveLength(0);
    expect(within(m.hoja).queryByRole('alert')).toBeNull();
    expect(campo(m.hoja)).toHaveValue('y'.repeat(141));
    expect(within(m.hoja).getByText('Máximo 140 letras: sobra 1.')).toBeInTheDocument();
  });

  // @ac AC-10.6
  it('en la cuenta, falla el guardado y otro toque sí guarda y cierra', async () => {
    const m = await conPlatillo(null, { cuenta: { pendientesSinConfirmar: 1 } });
    escribir(campo(m.hoja), 'sin cebolla');
    const { cuenta, confirmarlos } = await hastaConfirmarLoPendiente(m);
    m.orden.fallarUnaVez('cambiar', errorSimulado(503, 'SERVICIO_OCUPADO', 'x'));
    await m.u.click(confirmarlos);
    await within(cuenta).findByText('No pudimos completar la acción. Inténtalo de nuevo.');
    expect(cierres(m)).toHaveLength(1);
    await m.u.click(within(cuenta).getByRole('button', { name: 'Confirmarlos y cerrar mi cuenta' }));
    await waitFor(() => expect(cierres(m)).toHaveLength(2));
    expect(de(m, 'cambiar').map((l) => l.argumentos[1])).toEqual([{ notas: 'sin cebolla' }, { notas: 'sin cebolla' }]);
  });

  // @ac AC-10.6
  it('en la cuenta, dos toques seguidos mientras se guarda: un solo cierre', async () => {
    const m = await conPlatillo(null, { cuenta: { pendientesSinConfirmar: 1 } });
    escribir(campo(m.hoja), 'sin cebolla');
    const { confirmarlos } = await hastaConfirmarLoPendiente(m);
    const soltar = m.orden.retener('cambiar');
    fireEvent.click(confirmarlos);
    fireEvent.click(confirmarlos);
    await waitFor(() => expect(de(m, 'cambiar')).toHaveLength(1));
    await act(async () => soltar());
    await avanzar(500);
    expect(de(m, 'cambiar')).toHaveLength(1);
    expect(cierres(m)).toHaveLength(2); // el de preguntar qué hacer con lo pendiente y uno solo con la respuesta
  });
});

describe('lo armado antes de unirse', () => {
  // @ac AC-10.1
  it('140 emojis y salir del campo: siguen siendo 140', async () => {
    const { almacen } = almacenArmadoDePrueba();
    armarDosGuacamoles(almacen);
    const m = await montarVisita({ almacenArmado: almacen });
    await m.u.click(await screen.findByRole('button', { name: /^Mi orden/ }));
    const hoja = await paginaAbierta(MI_MESA);
    await abrirCantidadYNota(m.u, hoja);
    const texto = '🌶'.repeat(140);
    escribir(campo(hoja), texto);
    fireEvent.blur(campo(hoja));
    await waitFor(() => expect(almacen.leer('la-ceiba')!.items[0]!.notas).toBe(texto));
    expect(campo(hoja)).toHaveValue(texto);
  });
});

describe('algo que no es texto en las notas guardadas se descarta', () => {
  const conSiete = (s: Storage, clave: string) => {
    const v = JSON.parse(s.getItem(clave)!) as { orden: { items: { id: string }[] }; notas?: unknown };
    v.notas = { [v.orden.items[0]!.id]: 7 };
    s.setItem(clave, JSON.stringify(v));
  };

  // @ac AC-10.3
  it('en la mesa: «Mi orden» se abre con lo del servidor', async () => {
    const m = await conPlatillo('sin nuez');
    cleanup();
    const claves = Object.keys(window.localStorage).filter((k) => k.startsWith('carta:orden:v1'));
    expect(claves).toHaveLength(1);
    conSiete(window.localStorage, claves[0]!);
    const otra = await montarMesa(RUTA, { sims: { entrada: m.entrada, orden: m.orden } });
    const suMesa = await abrirMiOrden(otra.u);
    await abrirCantidadYNota(otra.u, suMesa);
    expect(campo(suMesa)).toHaveValue('sin nuez');
  });

  // @ac AC-10.3
  it('en lo armado: «Mi orden» se abre', async () => {
    const memoria = almacenamientoEnMemoria();
    const almacen = crearAlmacenArmado(() => memoria);
    armarDosGuacamoles(almacen);
    conSiete(memoria, 'carta:armado:v1');
    const m = await montarVisita({ almacenArmado: almacen });
    await m.u.click(await screen.findByRole('button', { name: /^Mi orden/ }));
    const hoja = await paginaAbierta(MI_MESA);
    await abrirCantidadYNota(m.u, hoja);
    expect(campo(hoja)).toHaveValue('');
  });
});

describe('lo armado, mirando el almacén crudo', () => {
  const ORDEN = { id: 'armado', estado: 'armando' as const, subtotal: 145, items: [{ id: 'armado-1', platillo_id: PLATILLO_A, nombre: 'Guacamole de la casa', cantidad: 1, notas: 'alérgica al cacahuate', precio_unitario: 145, subtotal: 145 }] };
  function armado(mesa?: string) {
    const memoria = almacenamientoEnMemoria();
    const almacen = crearAlmacenArmado(() => memoria);
    if (mesa) almacen.marcarVisto('la-ceiba', mesa);
    else almacen.marcarVisto('la-ceiba');
    almacen.guardar('la-ceiba', ORDEN, { 'armado-1': 'y también a la nuez' });
    const crudo = () => memoria.getItem('carta:armado:v1') ?? '';
    expect(crudo()).toContain('cacahuate');
    expect(crudo()).toContain('nuez');
    return { almacen, crudo };
  }

  // @ac AC-10.3
  it('al vaciar la orden no queda el texto de ninguna nota', () => {
    const { almacen, crudo } = armado();
    almacen.borrar('la-ceiba');
    expect(crudo()).not.toMatch(/cacahuate|nuez/);
  });

  // @ac AC-10.3
  it.each<[string | undefined]>([['abc123'], [undefined]])('al unirse tampoco (huella de mesa: %s)', (mesa) => {
    const { almacen, crudo } = armado(mesa);
    almacen.limpiar();
    expect(crudo()).not.toMatch(/cacahuate|nuez/);
  });
});
