// T-4.125, segunda vuelta: lo que se mueve solo no recibe el toque de otro platillo, y lo que llega tarde (una lectura, el orden) no
// pisa lo último que se tocó.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { categoriasSemilla, platilloDe, uuid } from '../../mocks/servicioMenuSimulado';
import type { Platillo } from './tipos';
import { enCamino, laRed, montarMenu, nuncaLlego, pararElReloj, quedoSinRespuesta, SIN_RED, type M } from './utilesPrueba';

let avanzar: (ms: number) => void;
beforeEach(() => {
  avanzar = pararElReloj();
});
afterEach(() => vi.restoreAllMocks());

const sw = (nombre: string, campo: 'Disponible' | 'Activo' = 'Disponible') => screen.queryByRole('switch', { name: `${campo}: ${nombre}` });
/** El dedo: `detail` 1. Con 0 sería el teclado o un lector de pantalla. */
const conElDedo = (que: HTMLElement | null) => fireEvent.click(que!, { detail: 1 });
const seVeDisponible = (nombre: string) => sw(nombre)?.getAttribute('aria-checked') === 'true';
const base = (m: M, nombre: string) => m.sim.platillos.find((p) => p.nombre === nombre)!;
const filas = () => screen.queryAllByRole('button', { name: /^Editar / }).map((b) => b.getAttribute('aria-label')!.replace('Editar ', ''));
const enLaBase = (m: M) =>
  m.sim.platillos
    .filter((p) => p.activo)
    .sort((a, b) => a.orden - b.orden)
    .map((p) => p.nombre);
const nadaEnCamino = () => waitFor(() => expect(document.querySelectorAll('[role="switch"][aria-busy]')).toHaveLength(0));
/** Deja correr lo que ya contestó, sin mover el reloj de los toques. */
const respira = () =>
  act(async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  });

async function montar(...parches: (string | Partial<Platillo>)[]) {
  const m = montarMenu({ platillos: parches.map((p, i) => platilloDe(i + 1, typeof p === 'string' ? { nombre: p } : p)) });
  await screen.findByRole('heading', { name: /^Tacos/ });
  avanzar(600);
  return m;
}
const verBajas = () => fireEvent.click(screen.getByRole('button', { name: /^Dados de baja/ }));

describe('las filas que se movieron solas no reciben el toque que iba a otra', () => {
  // @ac AC-47.21 AC-16.1
  it('dos avisos seguidos: el segundo no borra lo que movió el primero', async () => {
    const m = await montar('Agua', 'Mole', 'Pozole', 'Sopa');
    const [una, otra] = [enCamino(nuncaLlego), enCamino(nuncaLlego)];
    laRed(m, 'cambiarPlatillo', una.como, otra.como);
    conElDedo(sw('Agua'));
    conElDedo(sw('Sopa'));
    avanzar(600);
    await una.soltar();
    avanzar(100);
    await otra.soltar();
    expect(screen.getAllByRole('alert')).toHaveLength(2);
    conElDedo(sw('Mole'));
    await respira();
    expect(base(m, 'Mole').disponible).toBe(true);
    avanzar(499);
    conElDedo(sw('Mole'));
    await respira();
    expect(base(m, 'Mole').disponible).toBe(true);
    avanzar(1);
    conElDedo(sw('Mole'));
    await waitFor(() => expect(base(m, 'Mole').disponible).toBe(false));
  });

  // @ac AC-47.21 AC-47.9
  it('la lista de alérgenos se encoge al contestar: lo de abajo sube y espera', async () => {
    const m = await montar({ nombre: 'Esquites', descripcion: 'Con mayonesa' }, 'Agua', 'Mole');
    const respuesta = enCamino();
    laRed(m, 'cambiarPlatillo', respuesta.como);
    conElDedo(screen.getByRole('button', { name: 'Marcar Huevo: Esquites' }));
    await respira();
    avanzar(600);
    await respuesta.soltar();
    expect(await screen.findByText(/^Ya no quedan palabras por revisar/)).toBeInTheDocument();
    conElDedo(sw('Agua'));
    await respira();
    expect(base(m, 'Agua').disponible).toBe(true);
    avanzar(600);
    conElDedo(sw('Agua'));
    await waitFor(() => expect(base(m, 'Agua').disponible).toBe(false));
  });

  // @ac AC-47.21 AC-16.1
  it('un doble toque en «Activo» de un dado de baja no reactiva también al siguiente', async () => {
    const m = await montar('Agua', { nombre: 'Mole', activo: false }, { nombre: 'Pozole', activo: false });
    verBajas();
    conElDedo(sw('Mole', 'Activo'));
    expect(filas()).toEqual(['Pozole']);
    avanzar(200);
    conElDedo(sw('Pozole', 'Activo'));
    await waitFor(() => expect(base(m, 'Mole').activo).toBe(true));
    await respira();
    expect(base(m, 'Pozole').activo).toBe(false);
    avanzar(600);
    conElDedo(sw('Pozole', 'Activo'));
    await waitFor(() => expect(base(m, 'Pozole').activo).toBe(true));
  });

  // @ac AC-47.21 AC-16.1
  it('otra persona lo dio de baja: al contestar se va su fila, y el segundo toque no agota al siguiente', async () => {
    const m = await montar('Agua', 'Mole', 'Pozole');
    base(m, 'Mole').activo = false;
    conElDedo(sw('Mole'));
    await waitFor(() => expect(filas()).toEqual(['Agua', 'Pozole']));
    conElDedo(sw('Pozole'));
    await respira();
    expect(base(m, 'Pozole').disponible).toBe(true);
    conElDedo(sw('Agua')); // sigue en su sitio
    await waitFor(() => expect(base(m, 'Agua').disponible).toBe(false));
  });

  // @ac AC-47.21
  it('lo que hizo la persona no hace esperar: buscar, cambiar de lista y cerrar una categoría', async () => {
    const m = await montar('Agua', 'Mole', { nombre: 'Pozole', activo: false, categoria_id: uuid(3) }, { nombre: 'Flan', categoria_id: uuid(2) });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar platillo' }), { target: { value: 'Mole' } });
    conElDedo(sw('Mole'));
    await waitFor(() => expect(base(m, 'Mole').disponible).toBe(false));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar platillo' }), { target: { value: '' } });
    conElDedo(sw('Agua'));
    await waitFor(() => expect(base(m, 'Agua').disponible).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: /^Tacos/ }));
    conElDedo(sw('Flan'));
    await waitFor(() => expect(base(m, 'Flan').disponible).toBe(false));
    verBajas();
    conElDedo(sw('Pozole', 'Activo'));
    await waitFor(() => expect(base(m, 'Pozole').activo).toBe(true));
  });
});

describe('el orden y los interruptores a la vez', () => {
  beforeEach(() => void vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(() => void vi.useRealTimers());
  /** Un paso hacia abajo, y la pausa de 400 ms de las flechas. */
  async function bajar(nombre: string) {
    fireEvent.keyDown(screen.getByRole('button', { name: `Reordenar ${nombre}` }), { key: 'ArrowDown' });
    avanzar(600);
    await act(() => vi.advanceTimersByTimeAsync(450));
  }

  // @ac AC-16.1
  it('un orden que no quedó: la lectura que lo repone no regresa el platillo que se agotó entretanto', async () => {
    const m = await montar('Agua', 'Mole', 'Pozole');
    const lectura = enCamino();
    laRed(m, 'reordenarPlatillos', nuncaLlego);
    laRed(m, 'listarPlatillos', lectura.como);
    await bajar('Agua');
    conElDedo(sw('Mole'));
    await nadaEnCamino();
    expect(base(m, 'Mole').disponible).toBe(false);
    await lectura.soltar();
    await waitFor(() => expect(filas()).toEqual(['Agua', 'Mole', 'Pozole']));
    expect(seVeDisponible('Mole')).toBe(false);
    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos conectar.');
  });

  // @ac AC-16.1
  it('ni pierde el que se reactivó, ni lo enseña dos veces', async () => {
    const m = await montar('Agua', { nombre: 'Mole', activo: false }, 'Pozole');
    const lectura = enCamino();
    laRed(m, 'reordenarPlatillos', nuncaLlego);
    laRed(m, 'listarPlatillos', lectura.como);
    await bajar('Agua');
    verBajas();
    conElDedo(sw('Mole', 'Activo'));
    await waitFor(() => expect(base(m, 'Mole').activo).toBe(true));
    await respira();
    await lectura.soltar();
    fireEvent.click(screen.getByRole('button', { name: /^Activos/ }));
    await waitFor(() => expect([...filas()].sort()).toEqual(['Agua', 'Mole', 'Pozole']));
    verBajas();
    expect(filas()).toEqual([]);
  });

  // @ac AC-16.1
  it('ni regresa a la lista el que se dio de baja', async () => {
    const m = await montar('Agua', 'Mole', 'Pozole');
    const lectura = enCamino();
    laRed(m, 'reordenarPlatillos', nuncaLlego);
    laRed(m, 'listarPlatillos', lectura.como);
    await bajar('Agua');
    conElDedo(sw('Mole', 'Activo'));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Dar de baja' }));
    await waitFor(() => expect(base(m, 'Mole').activo).toBe(false));
    await lectura.soltar();
    await waitFor(() => expect(filas()).toEqual(['Agua', 'Pozole']));
  });

  // @ac AC-16.1
  it('lo que sí cambió otra persona se ve: agotó uno y dio de baja otro', async () => {
    const m = await montar('Agua', 'Mole', 'Pozole');
    laRed(m, 'reordenarPlatillos', nuncaLlego);
    base(m, 'Mole').disponible = false;
    base(m, 'Pozole').activo = false;
    await bajar('Agua');
    await waitFor(() => expect(filas()).toEqual(['Agua', 'Mole']));
    expect(seVeDisponible('Mole')).toBe(false);
    verBajas();
    expect(filas()).toEqual(['Pozole']);
  });

  // @ac AC-16.1
  it('lo que se mueve mientras se relee también se guarda', async () => {
    const m = await montar('Agua', 'Mole', 'Pozole');
    const lectura = enCamino();
    laRed(m, 'reordenarPlatillos', nuncaLlego);
    laRed(m, 'listarPlatillos', lectura.como);
    await bajar('Agua');
    await bajar('Mole'); // Mole, Agua, Pozole → Agua, Mole, Pozole
    await bajar('Mole'); // → Agua, Pozole, Mole
    await lectura.soltar();
    await waitFor(() => expect(enLaBase(m)).toEqual(['Agua', 'Pozole', 'Mole']));
    expect(filas()).toEqual(['Agua', 'Pozole', 'Mole']);
  });

  // @ac AC-16.1
  it('la respuesta de «Disponible» que salió antes no regresa el orden que se acaba de cambiar', async () => {
    const m = await montar('Agua', 'Mole');
    const agotar = enCamino();
    laRed(m, 'cambiarPlatillo', agotar.como);
    conElDedo(sw('Agua'));
    await respira();
    await bajar('Agua');
    expect(filas()).toEqual(['Mole', 'Agua']);
    await agotar.soltar();
    await nadaEnCamino();
    expect(filas()).toEqual(['Mole', 'Agua']);
    expect(enLaBase(m)).toEqual(['Mole', 'Agua']);
    expect(seVeDisponible('Agua')).toBe(false);
  });

  // @ac AC-16.1
  it('ni la que contesta antes de que el orden salga (la pausa de las flechas)', async () => {
    const m = await montar('Agua', 'Mole');
    const agotar = enCamino();
    laRed(m, 'cambiarPlatillo', agotar.como);
    conElDedo(sw('Agua'));
    await respira();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Reordenar Agua' }), { key: 'ArrowDown' });
    await agotar.soltar();
    expect(filas()).toEqual(['Mole', 'Agua']);
    await act(() => vi.advanceTimersByTimeAsync(450));
    await waitFor(() => expect(enLaBase(m)).toEqual(['Mole', 'Agua']));
    expect(filas()).toEqual(['Mole', 'Agua']);
  });

  // @ac AC-16.1
  it('ni la que contesta a la vez que sale: cuenta lo que se sabía al contestar, no al pintar', async () => {
    const m = await montar('Agua', 'Mole');
    const agotar = enCamino();
    laRed(m, 'cambiarPlatillo', agotar.como);
    conElDedo(sw('Agua'));
    await respira();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Reordenar Agua' }), { key: 'ArrowDown' });
    // Un solo `act`: React pinta al final, con el orden ya guardado.
    await act(async () => {
      await agotar.soltar();
      await vi.advanceTimersByTimeAsync(450);
    });
    expect(enLaBase(m)).toEqual(['Mole', 'Agua']);
    expect(filas()).toEqual(['Mole', 'Agua']);
  });

  // @ac AC-16.1
  it('el que se reactiva sin que llegue la respuesta vuelve al lugar que tiene hoy, que otra persona pudo cambiar', async () => {
    const m = await montar('Agua', 'Mole', { nombre: 'Pozole', activo: false });
    base(m, 'Pozole').orden = 0;
    laRed(m, 'cambiarPlatillo', quedoSinRespuesta);
    verBajas();
    conElDedo(sw('Pozole', 'Activo'));
    await nadaEnCamino();
    fireEvent.click(screen.getByRole('button', { name: /^Activos/ }));
    await waitFor(() => expect(filas()).toEqual(['Pozole', 'Agua', 'Mole']));
  });

  // @ac AC-16.1
  it('ni la del que se reactiva: no iba en el orden, pero también cambió de lugar', async () => {
    const m = await montar({ nombre: 'Agua', activo: false }, 'Mole', 'Pozole');
    const activar = enCamino();
    let entra = () => {};
    const puerta = new Promise<void>((r) => (entra = r));
    laRed(m, 'reordenarPlatillos', (real) => puerta.then(real)); // el orden tarda en llegar al servidor
    laRed(m, 'cambiarPlatillo', activar.como);
    await bajar('Mole');
    verBajas();
    conElDedo(sw('Agua', 'Activo')); // el servidor contesta que va primero, y esa respuesta tarda
    await respira();
    entra();
    await respira();
    expect(enLaBase(m)).toEqual(['Pozole', 'Mole', 'Agua']);
    await activar.soltar();
    fireEvent.click(screen.getByRole('button', { name: /^Activos/ }));
    expect(filas()).toEqual(['Pozole', 'Mole', 'Agua']);
  });

  // @ac AC-16.1
  it('ni la lectura que salió antes de que el orden se guardara', async () => {
    const m = await montar('Agua', 'Mole', 'Pozole');
    const lectura = enCamino();
    const enseguida = (real: () => Promise<unknown>) => real();
    laRed(m, 'darDeBaja', nuncaLlego);
    laRed(m, 'listarPlatillos', enseguida, enseguida, lectura.como); // las dos primeras lo buscan entre los de baja
    conElDedo(sw('Agua', 'Activo'));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Dar de baja' }));
    await respira();
    await bajar('Mole');
    expect(enLaBase(m)).toEqual(['Pozole', 'Mole', 'Agua']);
    await lectura.soltar();
    await waitFor(() => expect(filas()).toEqual(['Pozole', 'Mole', 'Agua']));
  });

  // @ac AC-16.1
  it('ni la de la hoja', async () => {
    const m = await montar('Agua', 'Mole');
    const guardar = enCamino();
    laRed(m, 'cambiarPlatillo', guardar.como);
    fireEvent.click(screen.getByRole('button', { name: 'Editar Agua' }));
    const hoja = within(screen.getByRole('dialog'));
    fireEvent.change(hoja.getByLabelText(/^Precio/), { target: { value: '55' } });
    fireEvent.click(hoja.getByRole('button', { name: 'Guardar cambios' }));
    await respira();
    fireEvent.click(hoja.getByRole('button', { name: 'Cancelar' }));
    await bajar('Agua');
    expect(enLaBase(m)).toEqual(['Mole', 'Agua']);
    await guardar.soltar();
    await respira();
    expect(filas()).toEqual(['Mole', 'Agua']);
  });

  // @ac AC-16.1
  it('al cambiar de categoría desde la hoja, el lugar sí es el que contesta, aunque entretanto se haya agotado', async () => {
    const otra = { categoria_id: categoriasSemilla[1]!.id };
    const m = await montar('Agua', { nombre: 'Limonada', ...otra, orden: 1 }, { nombre: 'Café', ...otra, orden: 2 });
    const [guardar, agotar] = [enCamino(), enCamino()];
    laRed(m, 'cambiarPlatillo', guardar.como, agotar.como);
    fireEvent.click(screen.getByRole('button', { name: 'Editar Agua' }));
    const hoja = within(screen.getByRole('dialog'));
    fireEvent.change(hoja.getByLabelText(/^Categoría/), { target: { value: otra.categoria_id } });
    fireEvent.click(hoja.getByRole('button', { name: 'Guardar cambios' }));
    await respira();
    fireEvent.click(hoja.getByRole('button', { name: 'Cancelar' }));
    conElDedo(sw('Agua'));
    await respira();
    await guardar.soltar();
    await agotar.soltar();
    await nadaEnCamino();
    expect(filas()).toEqual(['Limonada', 'Café', 'Agua']);
    expect(seVeDisponible('Agua')).toBe(false);
  });
});

describe('lo que dice la fila', () => {
  const DICE_QUE_NO = 'Hoy no se puede.';
  /** Una nota de cada interruptor, y distintas. */
  async function conDosNotas() {
    const m = await montar('Agua', 'Mole');
    laRed(m, 'cambiarPlatillo', nuncaLlego);
    laRed(m, 'darDeBaja', async () => {
      throw new ErrorApi(409, 'CONFLICTO', DICE_QUE_NO);
    });
    conElDedo(sw('Mole'));
    await screen.findByRole('alert');
    avanzar(600);
    conElDedo(sw('Mole', 'Activo'));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Dar de baja' }));
    await respira();
    await nadaEnCamino();
    avanzar(600);
    return m;
  }
  const cerrar = () => fireEvent.click(screen.getByRole('button', { name: 'Cerrar aviso: Mole' }));

  // @ac AC-16.1
  it('con una nota de cada interruptor, la × cierra la que se lee y sale la otra; un doble toque no se la lleva', async () => {
    await conDosNotas();
    const una = screen.getByRole('alert').textContent;
    cerrar();
    const otra = screen.getByRole('alert').textContent;
    expect([una, otra].filter((x) => x?.includes(DICE_QUE_NO))).toHaveLength(1);
    expect(otra).not.toBe(una);
    cerrar();
    expect(screen.getByRole('alert')).toHaveTextContent(otra!);
    avanzar(600);
    cerrar();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // @ac AC-16.1
  it('al cerrarla, el foco va a su interruptor y no al principio de la página', async () => {
    const m = await montar('Agua', 'Mole');
    laRed(m, 'cambiarPlatillo', nuncaLlego);
    conElDedo(sw('Mole'));
    await screen.findByRole('alert');
    await m.u.click(screen.getByRole('button', { name: 'Cerrar aviso: Mole' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(sw('Mole')).toHaveFocus();
  });

  // @ac AC-16.1
  it('y también tras «Reintentar», si ya no hay nada que decir', async () => {
    const m = await montar('Agua', 'Mole');
    laRed(m, 'cambiarPlatillo', quedoSinRespuesta);
    m.sim.errores.listarPlatillos = SIN_RED();
    conElDedo(sw('Mole'));
    const reintentar = await screen.findByRole('button', { name: 'Reintentar: Mole' });
    delete m.sim.errores.listarPlatillos;
    await m.u.click(reintentar);
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(sw('Mole')).toHaveFocus();
    expect(seVeDisponible('Mole')).toBe(false);
  });

  // @ac AC-16.1
  it('el foco que está en otra parte no se mueve al irse un aviso', async () => {
    const m = await montar('Agua', 'Mole');
    laRed(m, 'cambiarPlatillo', nuncaLlego);
    conElDedo(sw('Mole'));
    await screen.findByRole('alert');
    const buscador = screen.getByRole('searchbox', { name: 'Buscar platillo' });
    buscador.focus();
    conElDedo(sw('Mole'));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(buscador).toHaveFocus();
  });
});
