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
const nadaVa = () => document.querySelector('[role="switch"][aria-busy]') === null;
const nadaEnCamino = () => waitFor(() => expect(nadaVa()).toBe(true));
/** Deja correr lo que ya contestó, sin mover el reloj de los toques. */
const respira = () =>
  act(async () => {
    for (let i = 0; i < 40; i += 1) await Promise.resolve();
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

  // @ac AC-47.21 AC-47.9
  it('buscar esconde la lista de alérgenos y sube las filas: eso lo hizo la persona, y se toca de inmediato', async () => {
    const m = await montar({ nombre: 'Esquites', descripcion: 'Con mayonesa' }, 'Agua', 'Mole');
    const buscar = (que: string) => fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar platillo' }), { target: { value: que } });
    buscar('Mole');
    expect(screen.queryByRole('button', { name: 'Marcar Huevo: Esquites' })).not.toBeInTheDocument();
    conElDedo(sw('Mole'));
    await waitFor(() => expect(base(m, 'Mole').disponible).toBe(false));
    buscar('');
    conElDedo(sw('Agua'));
    await waitFor(() => expect(base(m, 'Agua').disponible).toBe(false));
  });

  // @ac AC-47.21 AC-47.9
  it('y lo que cambia en esa lista mientras está escondida no detiene a nadie', async () => {
    const m = await montar({ nombre: 'Esquites', descripcion: 'Con mayonesa' }, { nombre: 'Esquites solos' });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar platillo' }), { target: { value: 'Esquites' } });
    m.sim.platillos[0]!.alergenos = ['huevo']; // otra pantalla
    conElDedo(sw('Esquites'));
    await respira();
    conElDedo(sw('Esquites solos'));
    await respira();
    expect(m.sim.platillos.map((p) => p.disponible)).toEqual([false, false]);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar platillo' }), { target: { value: '' } });
    expect(screen.getByText(/^Ya no quedan palabras por revisar/)).toBeInTheDocument();
  });

  // @ac AC-47.21 AC-16.1
  it('mover uno con las flechas tampoco detiene a los que nadie movió', async () => {
    const m = await montar('Agua', 'Mole', 'Pozole');
    fireEvent.keyDown(screen.getByRole('button', { name: 'Reordenar Agua' }), { key: 'ArrowDown' });
    expect(filas()).toEqual(['Mole', 'Agua', 'Pozole']);
    conElDedo(sw('Pozole'));
    await waitFor(() => expect(base(m, 'Pozole').disponible).toBe(false));
  });

  // @ac AC-47.21 AC-47.9
  it.each(['Marcar Huevo: Esquites', 'No lo lleva: Huevo, Esquites'])('«%s» no quedó: lo que se dice abajo empuja las filas, y esperan', async (que) => {
    const m = await montar({ nombre: 'Esquites', descripcion: 'Con mayonesa' }, 'Agua');
    const respuesta = enCamino(nuncaLlego);
    laRed(m, 'cambiarPlatillo', respuesta.como);
    conElDedo(screen.getByRole('button', { name: que }));
    await respira();
    avanzar(600);
    await respuesta.soltar();
    expect(screen.getByRole('alert')).toBeInTheDocument();
    avanzar(599);
    conElDedo(sw('Agua'));
    await respira();
    expect(base(m, 'Agua').disponible).toBe(true);
    avanzar(1);
    conElDedo(sw('Agua'));
    await waitFor(() => expect(base(m, 'Agua').disponible).toBe(false));
  });
});

/** Contesta de inmediato, y avisa de que ya salió con lo que había. */
function conSalida() {
  let salio = () => {};
  const promesa = new Promise<void>((r) => (salio = r));
  const como = async (real: () => Promise<unknown>) => {
    const x = structuredClone(await real());
    salio();
    return x;
  };
  return { como, salio: promesa };
}

/** Guarda en la hoja abierta, y se sale sin esperar. */
async function guardarYSalir() {
  const hoja = within(screen.getByRole('dialog'));
  avanzar(600);
  fireEvent.click(hoja.getByRole('button', { name: 'Guardar cambios' }));
  await respira();
  await salir();
}
async function salir() {
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  const descartar = screen.queryByRole('button', { name: 'Descartar' });
  if (descartar) fireEvent.click(descartar);
  await respira();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
}

describe('el orden y los interruptores a la vez', () => {
  // Detenido del todo: con el reloj andando, una máquina lenta manda sola el orden de las flechas y la prueba no prueba nada.
  const parado = async (...p: Parameters<typeof montar>) => {
    const m = await montar(...p);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    return m;
  };
  afterEach(() => void vi.useRealTimers());
  /** Un paso hacia abajo, y la pausa de 400 ms de las flechas. */
  async function bajar(nombre: string) {
    fireEvent.keyDown(screen.getByRole('button', { name: `Reordenar ${nombre}` }), { key: 'ArrowDown' });
    avanzar(600);
    await act(() => vi.advanceTimersByTimeAsync(450));
  }

  // @ac AC-16.1
  it('un orden que no quedó: la lectura que lo repone no regresa el platillo que se agotó entretanto', async () => {
    const m = await parado('Agua', 'Mole', 'Pozole');
    const lectura = enCamino();
    laRed(m, 'reordenarPlatillos', nuncaLlego);
    laRed(m, 'listarPlatillos', lectura.como);
    await bajar('Agua');
    conElDedo(sw('Mole'));
    await respira();
    expect(nadaVa()).toBe(true);
    expect(base(m, 'Mole').disponible).toBe(false);
    await lectura.soltar();
    await respira();
    expect(filas()).toEqual(['Agua', 'Mole', 'Pozole']);
    expect(seVeDisponible('Mole')).toBe(false);
    expect(screen.getByRole('alert')).toHaveTextContent('No pudimos conectar.');
  });

  // @ac AC-16.1
  it('y si ese toque se niega después, el platillo está en el lugar que tiene', async () => {
    const m = await parado({ nombre: 'Agua', orden: 2 }, { nombre: 'Mole', orden: 1 }, 'Pozole');
    const [lectura, toque] = [enCamino(), enCamino(() => Promise.reject(new ErrorApi(409, 'CONFLICTO', 'Vuelve a intentarlo.')))];
    laRed(m, 'reordenarPlatillos', nuncaLlego);
    laRed(m, 'listarPlatillos', lectura.como);
    laRed(m, 'cambiarPlatillo', toque.como);
    await bajar('Mole');
    conElDedo(sw('Agua'));
    await lectura.soltar();
    await toque.soltar();
    await respira();
    expect(seVeDisponible('Agua')).toBe(true);
    expect(filas()).toEqual(['Mole', 'Agua', 'Pozole']);
  });

  // @ac AC-16.1
  it('dos toques con un orden en medio, y el segundo se niega: la respuesta del primero no regresa su lugar', async () => {
    const m = await parado('Agua', 'Mole');
    const primero = enCamino();
    laRed(m, 'cambiarPlatillo', primero.como, () => Promise.reject(new ErrorApi(409, 'CONFLICTO', 'Vuelve a intentarlo.')));
    conElDedo(sw('Agua'));
    await bajar('Agua');
    conElDedo(sw('Agua'));
    await primero.soltar();
    await respira();
    expect(seVeDisponible('Agua')).toBe(false);
    expect(filas()).toEqual(['Mole', 'Agua']);
  });

  // @ac AC-47.21
  it('se vuelve a tocar mientras se lee cómo quedó: lo que se leyó ya no cuenta', async () => {
    const m = await parado('Agua');
    const [lectura, segundo] = [enCamino(), enCamino(nuncaLlego)];
    laRed(m, 'cambiarPlatillo', quedoSinRespuesta, segundo.como);
    laRed(m, 'listarPlatillos', lectura.como);
    conElDedo(sw('Agua'));
    await respira();
    conElDedo(sw('Agua'));
    await lectura.soltar();
    expect(seVeDisponible('Agua')).toBe(true);
    expect(sw('Agua')).toHaveAttribute('aria-busy', 'true');
    await segundo.soltar();
    await respira();
    expect(seVeDisponible('Agua')).toBe(false);
  });

  // @ac AC-16.1
  it('la lectura que aclara un «Activo» no regresa el lugar que se le acaba de dar', async () => {
    const m = await parado('Agua', 'Mole', { nombre: 'Pozole', activo: false });
    const [lectura, orden] = [enCamino(), enCamino()];
    laRed(m, 'cambiarPlatillo', quedoSinRespuesta);
    laRed(m, 'listarPlatillos', lectura.como);
    laRed(m, 'reordenarPlatillos', orden.como);
    verBajas();
    fireEvent.click(sw('Pozole', 'Activo')!);
    await respira();
    fireEvent.click(screen.getByRole('button', { name: /^Activos/ }));
    await bajar('Mole');
    await lectura.soltar();
    expect(filas()).toEqual(['Agua', 'Pozole', 'Mole']);
    await orden.soltar();
    expect(filas()).toEqual(enLaBase(m));
  });

  // @ac AC-16.1
  it('ni pierde el que se reactivó, ni lo enseña dos veces', async () => {
    const m = await parado('Agua', { nombre: 'Mole', activo: false }, 'Pozole');
    const lectura = enCamino();
    laRed(m, 'reordenarPlatillos', nuncaLlego);
    laRed(m, 'listarPlatillos', lectura.como);
    await bajar('Agua');
    verBajas();
    conElDedo(sw('Mole', 'Activo'));
    await respira();
    expect(base(m, 'Mole').activo).toBe(true);
    await respira();
    await lectura.soltar();
    fireEvent.click(screen.getByRole('button', { name: /^Activos/ }));
    await respira();
    expect([...filas()].sort()).toEqual(['Agua', 'Mole', 'Pozole']);
    verBajas();
    expect(filas()).toEqual([]);
  });

  // @ac AC-16.1
  it('ni regresa a la lista el que se dio de baja', async () => {
    const m = await parado('Agua', 'Mole', 'Pozole');
    const lectura = enCamino();
    laRed(m, 'reordenarPlatillos', nuncaLlego);
    laRed(m, 'listarPlatillos', lectura.como);
    await bajar('Agua');
    conElDedo(sw('Mole', 'Activo'));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Dar de baja' }));
    await respira();
    expect(base(m, 'Mole').activo).toBe(false);
    await lectura.soltar();
    await respira();
    expect(filas()).toEqual(['Agua', 'Pozole']);
  });

  // @ac AC-16.1
  it('lo que sí cambió otra persona se ve: agotó uno y dio de baja otro', async () => {
    const m = await parado('Agua', 'Mole', 'Pozole');
    laRed(m, 'reordenarPlatillos', nuncaLlego);
    base(m, 'Mole').disponible = false;
    base(m, 'Pozole').activo = false;
    await bajar('Agua');
    await respira();
    expect(filas()).toEqual(['Agua', 'Mole']);
    expect(seVeDisponible('Mole')).toBe(false);
    verBajas();
    expect(filas()).toEqual(['Pozole']);
  });

  // @ac AC-16.1
  it('lo que se mueve mientras se relee también se guarda', async () => {
    const m = await parado('Agua', 'Mole', 'Pozole');
    const lectura = enCamino();
    laRed(m, 'reordenarPlatillos', nuncaLlego);
    laRed(m, 'listarPlatillos', lectura.como);
    await bajar('Agua');
    await bajar('Mole'); // Mole, Agua, Pozole → Agua, Mole, Pozole
    await bajar('Mole'); // → Agua, Pozole, Mole
    await lectura.soltar();
    await respira();
    expect(enLaBase(m)).toEqual(['Agua', 'Pozole', 'Mole']);
    expect(filas()).toEqual(['Agua', 'Pozole', 'Mole']);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument(); // lo último que se movió sí quedó
  });

  // @ac AC-16.1
  it.each<[que: string, campos: ('Disponible' | 'Activo')[], primero: 'la lectura' | 'los interruptores']>([
    ['un toque en «Activo»', ['Activo'], 'la lectura'],
    ['un toque en «Activo»', ['Activo'], 'los interruptores'],
    ['«Disponible» y «Activo» seguidos', ['Disponible', 'Activo'], 'la lectura'],
    ['«Disponible» y «Activo» seguidos', ['Disponible', 'Activo'], 'los interruptores'],
  ])('tras un orden que no quedó, el que se reactiva mientras se relee vuelve a su lugar de siempre: %s, %j, y contesta antes %s', async (_, campos, primero) => {
    const m = await parado('Agua', { nombre: 'Mole', activo: false }, 'Pozole', 'Sopa');
    const lectura = enCamino();
    const activar = enCamino();
    laRed(m, 'reordenarPlatillos', nuncaLlego);
    laRed(m, 'listarPlatillos', lectura.como, lectura.como);
    await bajar('Agua');
    verBajas();
    laRed(m, 'cambiarPlatillo', ...campos.map(() => activar.como));
    campos.forEach((campo) => conElDedo(sw('Mole', campo)));
    await respira();
    for (const x of primero === 'la lectura' ? [lectura, activar] : [activar, lectura]) await x.soltar();
    await respira();
    expect(nadaVa()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /^Activos/ }));
    expect(enLaBase(m)).toEqual(['Agua', 'Mole', 'Pozole', 'Sopa']);
    await respira();
    expect(filas()).toEqual(['Agua', 'Mole', 'Pozole', 'Sopa']);
  });

  // @ac AC-16.1
  it('en «Sin categoría», con uno de una categoría que esta pantalla no conoce: el orden rechazado se repone para los dos', async () => {
    const m = await parado('Agua', { nombre: 'Flan', categoria_id: null, orden: 1 }, { nombre: 'Arroz', categoria_id: uuid(77), orden: 2 });
    await bajar('Flan');
    expect(screen.getByRole('alert')).toHaveTextContent('Sólo se reordenan platillos de una misma categoría.');
    expect(filas()).toEqual(['Agua', 'Flan', 'Arroz']);
    expect(m.sim.platillos.map((p) => p.orden)).toEqual([1, 1, 2]);
  });

  // @ac AC-16.1
  it('y con todos de esa otra, se guarda, y la respuesta de «Disponible» que salió antes no lo regresa', async () => {
    const otra = { categoria_id: uuid(77) };
    const m = await parado('Agua', { nombre: 'Flan', ...otra, orden: 1 }, { nombre: 'Pan', ...otra, orden: 2 });
    const agotar = enCamino();
    laRed(m, 'cambiarPlatillo', agotar.como);
    conElDedo(sw('Flan'));
    await respira();
    await bajar('Flan');
    await agotar.soltar();
    await respira();
    expect(nadaVa()).toBe(true);
    expect(base(m, 'Pan').orden).toBe(1);
    expect(filas()).toEqual(['Agua', 'Pan', 'Flan']);
  });

  // @ac AC-16.1
  it('uno de otra categoría que se movió mientras se releía se queda en su orden nuevo', async () => {
    const otra = { categoria_id: categoriasSemilla[1]!.id };
    const m = await parado('Agua', 'Mole', { nombre: 'Café', ...otra, orden: 1 }, { nombre: 'Limonada', ...otra, orden: 2 });
    const lectura = enCamino();
    laRed(m, 'reordenarPlatillos', nuncaLlego);
    laRed(m, 'listarPlatillos', lectura.como, lectura.como);
    await bajar('Agua');
    await bajar('Café');
    expect(base(m, 'Limonada').orden).toBe(1);
    await lectura.soltar();
    await respira();
    expect(filas()).toEqual(['Agua', 'Mole', 'Limonada', 'Café']);
  });

  // @ac AC-16.1
  it('ni si su orden nuevo todavía va en camino', async () => {
    const otra = { categoria_id: categoriasSemilla[1]!.id };
    const m = await parado('Agua', 'Mole', { nombre: 'Café', ...otra, orden: 1 }, { nombre: 'Limonada', ...otra, orden: 2 });
    const [lectura, orden] = [enCamino(), enCamino()];
    laRed(m, 'reordenarPlatillos', nuncaLlego, orden.como);
    laRed(m, 'listarPlatillos', lectura.como, lectura.como);
    await bajar('Agua');
    await bajar('Café');
    await lectura.soltar();
    await respira();
    expect(filas()).toEqual(['Agua', 'Mole', 'Limonada', 'Café']);
    await orden.soltar();
    expect(filas()).toEqual(['Agua', 'Mole', 'Limonada', 'Café']);
  });

  // @ac AC-16.1
  it('los de baja se recorren como en el servidor: por su lugar y, si dos lo comparten, por id', async () => {
    const m = await parado(
      'Agua',
      { nombre: 'Mole', activo: false, orden: 2 },
      { nombre: 'Zarza', activo: false, orden: 5 },
      { nombre: 'Atole', activo: false, orden: 5 },
      { nombre: 'Sopa', orden: 6 },
      { nombre: 'Pozole', orden: 4 },
    );
    conElDedo(sw('Pozole', 'Activo')); // de baja, y sigue antes que ellos en la memoria de la página
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Dar de baja' }));
    await respira();
    expect(nadaVa()).toBe(true);
    avanzar(600);
    await bajar('Agua');
    verBajas();
    for (const nombre of filas()) {
      avanzar(600);
      laRed(m, 'cambiarPlatillo', enCamino().como); // sin respuesta todavía: se ve lo que esta página cree
      conElDedo(sw(nombre, 'Activo'));
    }
    await respira();
    fireEvent.click(screen.getByRole('button', { name: /^Activos/ }));
    expect(filas()).toEqual(['Sopa', 'Agua', 'Mole', 'Pozole', 'Zarza', 'Atole']);
    expect(enLaBase(m)).toEqual(filas());
  });

  // @ac AC-16.1
  it('la respuesta de «Disponible» que salió antes no regresa el orden que se acaba de cambiar', async () => {
    const m = await parado('Agua', 'Mole');
    const agotar = enCamino();
    laRed(m, 'cambiarPlatillo', agotar.como);
    conElDedo(sw('Agua'));
    await respira();
    await bajar('Agua');
    expect(filas()).toEqual(['Mole', 'Agua']);
    await agotar.soltar();
    await respira();
    expect(nadaVa()).toBe(true);
    expect(filas()).toEqual(['Mole', 'Agua']);
    expect(enLaBase(m)).toEqual(['Mole', 'Agua']);
    expect(seVeDisponible('Agua')).toBe(false);
  });

  // @ac AC-16.1
  it('ni la que contesta antes de que el orden salga (la pausa de las flechas)', async () => {
    const m = await parado('Agua', 'Mole');
    const agotar = enCamino();
    laRed(m, 'cambiarPlatillo', agotar.como);
    conElDedo(sw('Agua'));
    await respira();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Reordenar Agua' }), { key: 'ArrowDown' });
    await agotar.soltar();
    expect(filas()).toEqual(['Mole', 'Agua']);
    await act(() => vi.advanceTimersByTimeAsync(450));
    await respira();
    expect(enLaBase(m)).toEqual(['Mole', 'Agua']);
    expect(filas()).toEqual(['Mole', 'Agua']);
  });

  // @ac AC-16.1
  it('ni la que contesta a la vez que sale: cuenta lo que se sabía al contestar, no al pintar', async () => {
    const m = await parado('Agua', 'Mole');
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
    const m = await parado('Agua', 'Mole', { nombre: 'Pozole', activo: false });
    base(m, 'Pozole').orden = 0;
    laRed(m, 'cambiarPlatillo', quedoSinRespuesta);
    verBajas();
    conElDedo(sw('Pozole', 'Activo'));
    await respira();
    expect(nadaVa()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /^Activos/ }));
    await respira();
    expect(filas()).toEqual(['Pozole', 'Agua', 'Mole']);
  });

  // @ac AC-16.1
  it('ni la del que se reactiva: no iba en el orden, pero también cambió de lugar', async () => {
    const m = await parado({ nombre: 'Agua', activo: false }, 'Mole', 'Pozole');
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
    const m = await parado('Agua', 'Mole', 'Pozole');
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
    await respira();
    expect(filas()).toEqual(['Pozole', 'Mole', 'Agua']);
  });

  // @ac AC-16.1
  it('ni la de la hoja', async () => {
    const m = await parado('Agua', 'Mole');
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
    const m = await parado('Agua', { nombre: 'Limonada', ...otra, orden: 1 }, { nombre: 'Café', ...otra, orden: 2 });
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
    await respira();
    expect(nadaVa()).toBe(true);
    expect(filas()).toEqual(['Limonada', 'Café', 'Agua']);
    expect(seVeDisponible('Agua')).toBe(false);
  });

  // @ac AC-16.1
  it('un orden que llega cuando la hoja ya se llevó a sus dos platillos: se ve el que dejó el servidor', async () => {
    const m = await parado('Agua', { nombre: 'Café', categoria_id: BEBIDAS, orden: 1 }, { nombre: 'Limonada', categoria_id: BEBIDAS, orden: 2 });
    let entra = () => {};
    laRed(m, 'reordenarPlatillos', (real) => new Promise<void>((ok) => (entra = ok)).then(real));
    await bajar('Café');
    for (const nombre of ['Café', 'Limonada']) {
      editar(nombre);
      await mudar(TACOS);
    }
    expect(filas()).toEqual(['Agua', 'Café', 'Limonada']);
    entra();
    await respira();
    expect(enLaBase(m)).toEqual(['Limonada', 'Café', 'Agua']);
    expect(filas()).toEqual(['Limonada', 'Café', 'Agua']);
  });

  // @ac AC-16.1
  it.each<[string, Parameters<typeof enCamino>[0]]>([
    ['contesta', undefined],
    ['falla', nuncaLlego],
  ])('con otro orden por salir, el que %s no regresa lo que se acaba de mover', async (_, como) => {
    const m = await parado('Agua', 'Mole', 'Pozole');
    const [uno, dos] = [enCamino(como), enCamino()];
    laRed(m, 'reordenarPlatillos', uno.como, dos.como);
    await bajar('Agua');
    await bajar('Agua');
    const leidas = m.sim.llamadasDe('listarPlatillos').length;
    await uno.soltar();
    await respira();
    expect(filas()).toEqual(['Mole', 'Pozole', 'Agua']);
    expect(m.sim.llamadasDe('listarPlatillos')).toHaveLength(leidas); // ni lee: el que sigue lleva el orden entero
    await dos.soltar();
    await respira();
    expect(filas()).toEqual(enLaBase(m));
  });

  // @ac AC-16.1
  it('con otro orden por salir, el que contesta vale para los platillos que el otro no lleva', async () => {
    const deBebidas = (nombre: string, orden: number, activo = true) => ({ nombre, orden, activo, categoria_id: BEBIDAS });
    const m = await parado('Mole', deBebidas('Agua', 1), deBebidas('Atole', 1, false), deBebidas('Café', 2), deBebidas('Limonada', 3));
    const orden = enCamino();
    laRed(m, 'reordenarPlatillos', orden.como);
    await bajar('Agua');
    fireEvent.click(sw('Agua', 'Activo')!);
    fireEvent.click(screen.getByRole('button', { name: 'Dar de baja' }));
    await respira();
    await bajar('Café');
    for (const nombre of ['Atole', 'Agua']) {
      verBajas();
      fireEvent.click(sw(nombre, 'Activo')!);
      await respira();
      fireEvent.click(screen.getByRole('button', { name: /^Activos/ }));
    }
    for (const nombre of ['Café', 'Limonada']) {
      editar(nombre);
      await mudar(TACOS);
    }
    await orden.soltar();
    await respira();
    expect(filas()).toEqual(['Limonada', 'Café', 'Mole', 'Agua', 'Atole']);
    expect(filas().map((x) => base(m, x).orden)).toEqual([1, 2, 3, 2, 4]);
  });

  // @ac AC-47.21 AC-16.1
  it('uno que ya iba en camino cuando se pidió la relectura no regresa', async () => {
    const m = await parado('Agua', 'Mole', 'Pozole');
    const agotar = enCamino((real) => lectura.salio.then(real)); // entra después de leer
    const lectura = conSalida();
    laRed(m, 'cambiarPlatillo', agotar.como);
    laRed(m, 'reordenarPlatillos', nuncaLlego);
    laRed(m, 'listarPlatillos', null, lectura.como);
    conElDedo(sw('Mole'));
    await bajar('Agua');
    expect(filas()).toEqual(['Agua', 'Mole', 'Pozole']);
    expect(seVeDisponible('Mole')).toBe(false);
    await agotar.soltar();
    expect(nadaVa()).toBe(true);
    expect(seVeDisponible('Mole')).toBe(false);
    expect(base(m, 'Mole').disponible).toBe(false);
  });

  // @ac AC-16.1
  it.each<[que: string, metodo: 'reordenarPlatillos' | 'listarPlatillos']>([
    ['el orden', 'reordenarPlatillos'],
    ['la lectura que lo repone', 'listarPlatillos'],
  ])('%s no contesta: a los 15 s se deja de esperar y el siguiente movimiento sí sale', async (_, metodo) => {
    const m = await parado('Agua', 'Mole', 'Pozole');
    if (metodo === 'listarPlatillos') laRed(m, 'reordenarPlatillos', nuncaLlego);
    laRed(m, metodo, () => new Promise(() => {}));
    await bajar('Agua');
    await bajar('Agua');
    expect(enLaBase(m)).toEqual(['Agua', 'Mole', 'Pozole']);
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    await respira();
    expect(enLaBase(m)).toEqual(['Mole', 'Pozole', 'Agua']);
    expect(filas()).toEqual(['Mole', 'Pozole', 'Agua']);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // @ac AC-16.1 AC-47.21
  it('la lectura de un interruptor no contesta: a los 15 s la fila dice que no se sabe y ofrece «Reintentar»', async () => {
    const m = await parado('Agua', 'Mole');
    laRed(m, 'cambiarPlatillo', nuncaLlego);
    laRed(m, 'listarPlatillos', () => new Promise(() => {}));
    conElDedo(sw('Agua'));
    await respira();
    await act(() => vi.advanceTimersByTimeAsync(14_999));
    expect(screen.queryByRole('button', { name: 'Reintentar: Agua' })).not.toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(screen.getByRole('button', { name: 'Reintentar: Agua' })).toBeInTheDocument();
  });

  // @ac AC-16.1 AC-47.21
  it('la baja en camino y «Disponible», que contesta antes con el platillo todavía activo: no regresa a la lista', async () => {
    const m = await parado('Agua', 'Mole');
    const baja = enCamino((real) => agotar.salio.then(real));
    const agotar = conSalida();
    laRed(m, 'darDeBaja', baja.como);
    laRed(m, 'cambiarPlatillo', agotar.como);
    conElDedo(sw('Agua', 'Activo'));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Dar de baja' }));
    avanzar(600);
    verBajas();
    conElDedo(sw('Agua'));
    await respira();
    expect(filas()).toEqual(['Agua']);
    await baja.soltar();
    expect(filas()).toEqual(['Agua']);
    expect(base(m, 'Agua')).toMatchObject({ activo: false, disponible: false });
  });

  /** Cambia de categoría en la hoja abierta y guarda. */
  async function mudar(a: string) {
    const hoja = within(screen.getByRole('dialog'));
    fireEvent.change(hoja.getByLabelText(/^Categoría/), { target: { value: a } });
    avanzar(600);
    fireEvent.click(hoja.getByRole('button', { name: 'Guardar cambios' }));
    await respira();
  }
  const editar = (nombre: string) => fireEvent.click(screen.getByRole('button', { name: `Editar ${nombre}` }));
  const [TACOS, BEBIDAS] = [categoriasSemilla[0]!.id, categoriasSemilla[1]!.id];

  // @ac AC-16.1
  it('y si esa respuesta no llegó, al cerrar la hoja', async () => {
    const m = await parado('Agua', 'Mole', { nombre: 'Café', categoria_id: BEBIDAS, orden: 1 }, { nombre: 'Limonada', categoria_id: BEBIDAS, orden: 2 });
    laRed(m, 'cambiarPlatillo', quedoSinRespuesta);
    editar('Agua');
    await mudar(BEBIDAS);
    await salir();
    expect(base(m, 'Agua').orden).toBe(3);
    expect(filas()).toEqual(['Mole', 'Café', 'Limonada', 'Agua']);
  });

  // @ac AC-16.1
  it('uno que se va a otra categoría con su orden en camino: la respuesta no lo mueve ahí', async () => {
    const m = await parado('Agua', 'Mole', { nombre: 'Café', categoria_id: BEBIDAS, orden: 1 }, { nombre: 'Limonada', categoria_id: BEBIDAS, orden: 2 });
    const orden = enCamino();
    laRed(m, 'reordenarPlatillos', orden.como);
    await bajar('Café');
    editar('Café');
    await mudar(TACOS);
    await orden.soltar();
    expect(base(m, 'Café').orden).toBe(3);
    expect(filas()).toEqual(['Agua', 'Mole', 'Café', 'Limonada']);
  });

  // @ac AC-16.1
  it('uno que llega a una categoría mientras se relee su orden queda al final', async () => {
    const m = await parado('Agua', 'Mole', { nombre: 'Café', categoria_id: BEBIDAS, orden: 1 }, { nombre: 'Limonada', categoria_id: BEBIDAS, orden: 2 });
    const lectura = enCamino();
    laRed(m, 'reordenarPlatillos', nuncaLlego);
    laRed(m, 'listarPlatillos', lectura.como);
    await bajar('Café');
    editar('Agua');
    await mudar(BEBIDAS);
    await lectura.soltar();
    await respira();
    expect(base(m, 'Agua').orden).toBe(3);
    expect(filas()).toEqual(['Mole', 'Café', 'Limonada', 'Agua']);
  });

  // @ac AC-16.1
  it.each([
    ['contesta', false],
    ['tampoco contesta', true],
  ])('ir a otra categoría sin que se sepa y regresar en la misma hoja lo deja al final: el segundo guardado %s', async (_, sinRespuesta) => {
    const m = await parado('Agua', 'Mole', 'Pozole');
    laRed(m, 'cambiarPlatillo', quedoSinRespuesta, ...(sinRespuesta ? [quedoSinRespuesta] : []));
    editar('Agua');
    await mudar(BEBIDAS);
    await mudar(TACOS);
    if (sinRespuesta) await salir();
    expect(enLaBase(m)).toEqual(['Mole', 'Pozole', 'Agua']);
    expect(filas()).toEqual(['Mole', 'Pozole', 'Agua']);
  });

  // @ac AC-16.1
  it('uno que llega a una categoría cuyo orden va en camino queda al final, no en medio', async () => {
    const otra = { categoria_id: BEBIDAS };
    const m = await parado('Agua', { nombre: 'Café', ...otra, orden: 1 }, { nombre: 'Limonada', ...otra, orden: 2 }, { nombre: 'Té', ...otra, orden: 3 });
    const orden = enCamino();
    laRed(m, 'reordenarPlatillos', orden.como);
    await bajar('Café');
    editar('Agua');
    await mudar(BEBIDAS);
    expect(filas()).toEqual(['Limonada', 'Café', 'Té', 'Agua']);
    await orden.soltar();
    expect(filas()).toEqual(['Limonada', 'Café', 'Té', 'Agua']);
    expect(['Limonada', 'Café', 'Té', 'Agua'].map((x) => base(m, x).orden)).toEqual([1, 2, 3, 4]);
  });
});

describe('la hoja que contesta tarde y «Disponible» no se pisan', () => {
  // @ac AC-47.21
  it('la lectura que hizo falta para guardar trae el platillo sin agotar: se queda agotado', async () => {
    const m = await montar({ nombre: 'Agua', alergenos: ['huevo'] });
    const lectura = enCamino();
    await m.u.click(screen.getByRole('button', { name: 'Editar Agua' }));
    await m.u.type(within(screen.getByRole('dialog')).getByRole('textbox', { name: 'Alérgenos' }), 'Huevo{Enter}');
    laRed(m, 'listarPlatillos', lectura.como);
    await guardarYSalir();
    conElDedo(sw('Agua'));
    await waitFor(() => expect(base(m, 'Agua').disponible).toBe(false));
    await nadaEnCamino();
    await lectura.soltar();
    expect(seVeDisponible('Agua')).toBe(false);
    expect(m.sim.llamadasDe('cambiarPlatillo')).toHaveLength(1); // la hoja no tuvo nada que mandar
  });

  // @ac AC-47.21
  it('y la lectura que se hace al cerrar una hoja que no contestó, lo mismo', async () => {
    const m = await montar('Agua');
    const lectura = enCamino();
    laRed(m, 'cambiarPlatillo', nuncaLlego);
    laRed(m, 'listarPlatillos', null, lectura.como); // antes de guardar lee; la que se detiene es la de después
    editarHoja('Agua', 'Agua de jamaica');
    await guardarYSalir();
    conElDedo(sw('Agua'));
    await waitFor(() => expect(base(m, 'Agua').disponible).toBe(false));
    await nadaEnCamino();
    await lectura.soltar();
    expect(seVeDisponible('Agua')).toBe(false);
  });

  // @ac AC-47.21
  it('y la respuesta de la foto, lo mismo', async () => {
    const m = await montar({ nombre: 'Agua', imagen_tipo: 'foto', foto_thumb_url: '/fotos/a.jpg', foto_detalle_url: '/fotos/b.jpg' });
    const foto = enCamino();
    laRed(m, 'quitarFoto', foto.como);
    for (const que of ['Editar Agua', 'Cambiar foto', 'Quitar la foto', 'Sí, quitar la foto']) await m.u.click(await screen.findByRole('button', { name: que }));
    expect(m.sim.llamadasDe('quitarFoto')).toHaveLength(1);
    await salir();
    conElDedo(sw('Agua'));
    await waitFor(() => expect(base(m, 'Agua').disponible).toBe(false));
    await nadaEnCamino();
    await foto.soltar();
    expect(seVeDisponible('Agua')).toBe(false);
  });

  // @ac AC-16.1 AC-47.21
  it.each(['Disponible', 'Activo'] as const)('la foto contesta antes que «%s», que salió primero: se sigue viendo lo que se tocó', async (campo) => {
    const m = await montar({ nombre: 'Agua', imagen_tipo: 'foto', foto_thumb_url: '/fotos/a.jpg', foto_detalle_url: '/fotos/b.jpg' });
    let entra = () => {};
    laRed(m, campo === 'Activo' ? 'darDeBaja' : 'cambiarPlatillo', (real) => new Promise<void>((ok) => (entra = ok)).then(real));
    conElDedo(sw('Agua', campo));
    if (campo === 'Activo') {
      fireEvent.click(screen.getByRole('button', { name: 'Dar de baja' }));
      verBajas();
    }
    for (const que of ['Editar Agua', 'Cambiar foto', 'Quitar la foto', 'Sí, quitar la foto']) await m.u.click(await screen.findByRole('button', { name: que }));
    await respira();
    expect(m.sim.llamadasDe('quitarFoto')).toHaveLength(1);
    expect(base(m, 'Agua')).toMatchObject({ activo: true, disponible: true });
    if (campo === 'Activo') expect(filas()).toEqual(['Agua']); // en «Dados de baja»
    else expect(seVeDisponible('Agua')).toBe(false);
    entra();
    await respira();
    expect(base(m, 'Agua')[campo === 'Activo' ? 'activo' : 'disponible']).toBe(false);
  });

  // @ac AC-47.21
  it('la hoja y el «no» a «Disponible» contestan en el mismo instante: se ve como quedó', async () => {
    const m = await montar('Agua');
    let abrir = () => {};
    const puerta = new Promise<void>((ok) => (abrir = ok));
    laRed(
      m,
      'cambiarPlatillo',
      async (real) => {
        const x = structuredClone(await real());
        await puerta;
        for (let i = 0; i < 10; i += 1) await null; // justo detrás, y antes de que React pinte
        return x;
      },
      async () => {
        await puerta;
        throw new ErrorApi(409, 'CONFLICTO', 'Vuelve a intentarlo.');
      },
    );
    editarHoja('Agua', 'Agua de jamaica');
    await guardarYSalir();
    conElDedo(sw('Agua'));
    expect(seVeDisponible('Agua')).toBe(false);
    await act(async () => {
      abrir();
      for (let i = 0; i < 40; i += 1) await null;
    });
    expect(base(m, 'Agua de jamaica').disponible).toBe(true);
    expect(seVeDisponible('Agua de jamaica')).toBe(true);
  });

  // @ac AC-47.21
  it.each([false, true])('la fila decía que no se sabe cómo quedó: guardar la hoja lo contesta, y se quita (leyendo otra vez: %s)', async (reintentando) => {
    const m = await montar('Agua', 'Mole');
    const lectura = enCamino();
    laRed(m, 'cambiarPlatillo', nuncaLlego);
    laRed(m, 'listarPlatillos', nuncaLlego, ...(reintentando ? [lectura.como] : []));
    conElDedo(sw('Agua'));
    const reintentar = await screen.findByRole('button', { name: 'Reintentar: Agua' });
    if (reintentando) fireEvent.click(reintentar);
    editarHoja('Agua', 'Agua de jamaica');
    avanzar(600);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(filas()).toEqual(['Agua de jamaica', 'Mole']));
    await lectura.soltar();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Reintentar/ })).not.toBeInTheDocument();
  });

  // @ac AC-47.6 AC-47.21
  it('al revés: la respuesta de «Disponible» que salió antes de guardarse la hoja no regresa el nombre', async () => {
    const m = await montar('Agua', 'Mole');
    let entra = () => {};
    const puerta = new Promise<void>((r) => (entra = r));
    const agotar = enCamino();
    laRed(m, 'cambiarPlatillo', (real) => puerta.then(() => quedoSinRespuesta(real)), agotar.como);
    editarHoja('Agua', 'Agua de jamaica');
    await guardarYSalir();
    conElDedo(sw('Agua'));
    await respira();
    entra(); // la hoja queda, y su respuesta se pierde
    await respira();
    expect(filas()).toEqual(['Agua de jamaica', 'Mole']);
    await agotar.soltar();
    await nadaEnCamino();
    expect(filas()).toEqual(['Agua de jamaica', 'Mole']);
    expect(seVeDisponible('Agua de jamaica')).toBe(false);
  });
  const editarHoja = (nombre: string, nuevo: string) => {
    fireEvent.click(screen.getByRole('button', { name: `Editar ${nombre}` }));
    fireEvent.change(within(screen.getByRole('dialog')).getByRole('textbox', { name: 'Nombre' }), { target: { value: nuevo } });
  };
});

describe('los avisos de arriba, uno por uno', () => {
  const OTRA = { categoria_id: categoriasSemilla[1]!.id };
  const cerrar = (de = '') => fireEvent.click(screen.getByRole('button', { name: `Cerrar aviso${de}` }));
  /** Dos platillos de una categoría cerrada que no se pudieron agotar, y si se pide, un orden que no quedó. */
  async function conAvisos(conElDelOrden: boolean) {
    const m = await montar('Agua', 'Mole', { nombre: 'Café', ...OTRA, orden: 1 }, { nombre: 'Té', ...OTRA, orden: 2 });
    laRed(m, 'cambiarPlatillo', nuncaLlego, nuncaLlego);
    conElDedo(sw('Café'));
    if (!conElDelOrden) conElDedo(sw('Té'));
    await respira();
    fireEvent.click(screen.getByRole('button', { name: /^Bebidas/ }));
    if (conElDelOrden) {
      laRed(m, 'reordenarPlatillos', nuncaLlego);
      fireEvent.keyDown(screen.getByRole('button', { name: 'Reordenar Agua' }), { key: 'ArrowDown' });
      await screen.findByText('No pudimos conectar.', {}, { timeout: 2000 });
    }
    avanzar(600);
    expect(screen.getAllByRole('alert')).toHaveLength(2);
  }

  // @ac AC-47.21
  it.each([
    ['de otro platillo', false, ': Té'],
    ['del orden', true, ''],
  ])('un doble toque en la × cierra el que se leyó, y no el siguiente: %s', async (_, conElDelOrden, elOtro) => {
    await conAvisos(conElDelOrden);
    cerrar(': Café');
    cerrar(elOtro);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    avanzar(600);
    cerrar(elOtro);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // @ac AC-47.21
  it('un repintado no se lleva el foco de la ×, ni lo vuelve a poner cuando la persona ya salió de ahí', async () => {
    await conAvisos(false);
    const repintar = async () => {
      avanzar(600);
      conElDedo(sw('Agua'));
      await respira();
    };
    const equis = screen.getByRole('button', { name: 'Cerrar aviso: Café' });
    act(() => equis.focus());
    await repintar();
    expect(equis).toHaveFocus();
    act(() => equis.blur());
    await repintar();
    expect(document.body).toHaveFocus();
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
