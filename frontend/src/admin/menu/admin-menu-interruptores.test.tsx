// T-4.125: «Disponible» y «Activo» no dicen «no se pudo» de algo que quizá quedó, ni se quedan sin responder (la regla de
// `gestion/useGuardadoConDuda.ts`), y dos toques seguidos terminan como el último.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { platilloDe } from '../../mocks/servicioMenuSimulado';
import type { Platillo } from './tipos';
import { montarMenu, pararElReloj, SIN_RED, type M } from './utilesPrueba';

let avanzar: (ms: number) => void;
beforeEach(() => {
  avanzar = pararElReloj();
});
afterEach(() => vi.restoreAllMocks());

// Los textos escritos: con la constante importada, cambiarlos no se notaría.
const SIGUE_LO_DE_ANTES = 'No pudimos confirmar el cambio: por ahora sigue lo de antes. Inténtalo de nuevo.';
const NO_SE_SABE = 'No sabemos si se guardó. Por ahora se ve lo de antes.';

type Campo = 'disponible' | 'activo';
type Metodo = 'cambiarPlatillo' | 'darDeBaja';
interface Toque {
  que: string;
  campo: Campo;
  a: boolean;
  /** «Activo» se apaga con `DELETE`, que no trae cuerpo. */
  metodo: Metodo;
}
const AGOTAR: Toque = { que: 'agotar', campo: 'disponible', a: false, metodo: 'cambiarPlatillo' };
const DAR_DE_BAJA: Toque = { que: 'dar de baja', campo: 'activo', a: false, metodo: 'darDeBaja' };
const TOQUES: Toque[] = [
  AGOTAR,
  { que: 'marcar disponible', campo: 'disponible', a: true, metodo: 'cambiarPlatillo' },
  DAR_DE_BAJA,
  { que: 'reactivar', campo: 'activo', a: true, metodo: 'cambiarPlatillo' },
];
const cadaToque = TOQUES.map((x) => [x.que, x] as const);

const ETIQUETA = { disponible: 'Disponible', activo: 'Activo' };
const interruptor = (campo: Campo) => screen.queryByRole('switch', { name: `${ETIQUETA[campo]}: Mole` });
const mole = (m: M) => m.sim.platillos.find((p) => p.nombre === 'Mole')!;
const fila = () => screen.getByRole('button', { name: 'Editar Mole' }).closest('li')!;
const lecturas = (m: M) => m.sim.llamadasDe('listarPlatillos').length;
/** Lo que se mandó de un campo, en orden. */
const mandado = (m: M, campo: Campo) =>
  m.sim.llamadas.flatMap(({ metodo, argumentos }) => {
    if (metodo === 'darDeBaja') return campo === 'activo' ? [false] : [];
    const valor = metodo === 'cambiarPlatillo' ? (argumentos[1] as Partial<Platillo>)[campo] : undefined;
    return valor === undefined ? [] : [valor];
  });

async function montar(t: Pick<Toque, 'campo' | 'a'>, parche: Partial<Platillo> = {}) {
  const m = montarMenu({ platillos: [platilloDe(1, { nombre: 'Mole', ...parche, [t.campo]: !t.a }), platilloDe(2, { nombre: 'Agua' })] });
  await screen.findByRole('heading', { name: /^Tacos/ });
  if (t.campo === 'activo' && t.a) ver('bajas');
  avanzar(600);
  return m;
}
const ver = (cual: 'activos' | 'bajas') =>
  fireEvent.click(screen.getByRole('button', { name: cual === 'activos' ? /^Activos/ : /^Dados de baja/ }));

/** Sin `userEvent`: también con los relojes de mentira. */
function tocar({ campo, a }: Pick<Toque, 'campo' | 'a'>) {
  fireEvent.click(interruptor(campo)!);
  if (campo === 'activo' && !a) fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Dar de baja' }));
}
/** El interruptor, donde haya quedado su fila: al cambiar «Activo» pasa a la otra lista. */
async function loQueSeVe(campo: Campo, valor: boolean) {
  if (campo === 'activo') ver(valor ? 'activos' : 'bajas');
  await waitFor(() => expect(interruptor(campo)).toHaveAttribute('aria-checked', String(valor)));
}
const termina = (campo: Campo) => waitFor(() => expect(interruptor(campo)).not.toHaveAttribute('aria-busy'));

/** La respuesta de la próxima escritura no llega. `queda`: el servidor sí la aplicó. */
function perderla(m: M, metodo: Metodo, queda: boolean, error: unknown = SIN_RED()) {
  const real = m.sim.servicio[metodo] as (...a: unknown[]) => Promise<unknown>;
  const perdida = async (...a: unknown[]) => {
    Object.assign(m.sim.servicio, { [metodo]: real });
    if (queda) await real(...a);
    throw error;
  };
  Object.assign(m.sim.servicio, { [metodo]: perdida });
}
/** Cada petición de ese método espera a que se suelte: aplica al soltar la ida y contesta al soltar la vuelta. */
function retener(m: M, metodo: Metodo | 'listarPlatillos', momento: 'ida' | 'vuelta' = 'vuelta') {
  const real = m.sim.servicio[metodo] as (...a: unknown[]) => Promise<unknown>;
  const sueltas: ((error?: unknown) => void)[] = [];
  const senales: (AbortSignal | undefined)[] = [];
  const esperar = () => new Promise<void>((ok, mal) => sueltas.push((error) => (error ? mal(error) : ok())));
  const lenta = async (...a: unknown[]) => {
    senales.push(a.find((x): x is AbortSignal => x instanceof AbortSignal));
    if (momento === 'ida') await esperar();
    const respuesta = structuredClone(await real(...a));
    if (momento === 'vuelta') await esperar();
    return respuesta;
  };
  Object.assign(m.sim.servicio, { [metodo]: lenta });
  return {
    senales,
    cuantas: () => sueltas.length,
    soltar: (i: number, error?: unknown) => act(async () => sueltas[i]!(error)),
    dejar: () => void Object.assign(m.sim.servicio, { [metodo]: real }),
  };
}

describe('sin una respuesta clara: se lee cómo quedó', () => {
  // @ac AC-16.1
  it.each(cadaToque)('%s, y sí quedó: se ve lo que se tocó y no se dice nada', async (_, t) => {
    const m = await montar(t);
    const antes = lecturas(m);
    perderla(m, t.metodo, true);
    tocar(t);
    await waitFor(() => expect(lecturas(m)).toBeGreaterThan(antes));
    await loQueSeVe(t.campo, t.a);
    await termina(t.campo);
    expect(interruptor(t.campo)).toHaveAttribute('aria-checked', String(t.a));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(mandado(m, t.campo)).toEqual([t.a]);
  });

  // @ac AC-16.1
  it.each(cadaToque)('%s, y no quedó: regresa, y su fila dice que no se pudo confirmar', async (_, t) => {
    const m = await montar(t);
    perderla(m, t.metodo, false);
    tocar(t);
    expect(await within(await screen.findByRole('alert')).findByText(SIGUE_LO_DE_ANTES)).toBeInTheDocument();
    expect(fila()).toContainElement(screen.getByRole('alert'));
    expect(interruptor(t.campo)).toHaveAttribute('aria-checked', String(!t.a));
    expect(within(fila()).queryByRole('button', { name: 'Reintentar: Mole' })).not.toBeInTheDocument();
    fireEvent.click(within(fila()).getByRole('button', { name: 'Cerrar aviso: Mole' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(mole(m)[t.campo]).toBe(!t.a);
  });

  // @ac AC-16.1
  it.each(
    cadaToque.flatMap(([que, t]) => [[`${que}, y al reintentar sí había quedado`, t, true] as const, [`${que}, y al reintentar no`, t, false] as const]),
  )('sin poder leer: %s', async (_, t, quedo) => {
    const m = await montar(t);
    perderla(m, t.metodo, quedo);
    m.sim.errores.listarPlatillos = SIN_RED();
    tocar(t);
    const aviso = await screen.findByRole('alert');
    expect(aviso).toHaveTextContent(NO_SE_SABE);
    expect(fila()).toContainElement(aviso);
    // Lo último que confirmó el servidor, no lo que se tocó.
    expect(interruptor(t.campo)).toHaveAttribute('aria-checked', String(!t.a));
    const reintentar = () => fireEvent.click(within(fila()).getByRole('button', { name: 'Reintentar: Mole' }));
    reintentar();
    await waitFor(() => expect(within(fila()).getByRole('button', { name: 'Reintentar: Mole' })).toBeEnabled());
    expect(screen.getByRole('alert')).toHaveTextContent(NO_SE_SABE);
    delete m.sim.errores.listarPlatillos;
    reintentar();
    if (quedo) {
      await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
      await loQueSeVe(t.campo, t.a);
    } else {
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(SIGUE_LO_DE_ANTES));
      expect(interruptor(t.campo)).toHaveAttribute('aria-checked', String(!t.a));
    }
    expect(mandado(m, t.campo)).toEqual(quedo ? [t.a] : []); // «Reintentar» lee: no vuelve a mandar
  });

  // @ac AC-16.1
  it.each([
    ['un 500', new ErrorApi(500, 'ERROR_INTERNO', 'Algo salió mal de nuestro lado.')],
    ['un 408', new ErrorApi(408, 'TIEMPO_AGOTADO', 'Tardó demasiado.')],
    ['un 429', new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'Demasiadas peticiones.')],
    ['algo ilegible', new ErrorApi(200, 'RESPUESTA_INVALIDA', 'No entendimos la respuesta.')],
  ])('%s tampoco es un «no»', async (_, error) => {
    const m = await montar(AGOTAR);
    perderla(m, 'cambiarPlatillo', true, error);
    tocar(AGOTAR);
    await termina('disponible');
    expect(interruptor('disponible')).toHaveAttribute('aria-checked', 'false');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // @ac AC-16.1
  it('una respuesta que no es ese platillo no lo pinta: se lee', async () => {
    const m = await montar(AGOTAR);
    const real = m.sim.servicio.cambiarPlatillo;
    m.sim.servicio.cambiarPlatillo = async (...a) => {
      await real(...a);
      return {} as Platillo;
    };
    const antes = lecturas(m);
    tocar(AGOTAR);
    await termina('disponible');
    expect(lecturas(m)).toBeGreaterThan(antes);
    expect(screen.getByRole('button', { name: 'Editar Mole' })).toBeInTheDocument();
    expect(interruptor('disponible')).toHaveAttribute('aria-checked', 'false');
  });

  // @ac AC-16.1
  it.each([
    ['y se pudo leer', true, 'Demasiadas peticiones. Podrás volver a intentarlo en 40 segundos.'],
    ['ni se pudo leer', false, `Demasiadas peticiones. Podrás volver a intentarlo en 40 segundos. ${NO_SE_SABE}`],
  ])('un 429 que no quedó %s: dice cuánto esperar', async (_, seLee, dice) => {
    const m = await montar(AGOTAR);
    const deLimite = new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'Demasiadas peticiones.', {}, null, 40);
    perderla(m, 'cambiarPlatillo', false, deLimite);
    if (!seLee) m.sim.errores.listarPlatillos = deLimite;
    tocar(AGOTAR);
    const aviso = await screen.findByRole('alert');
    expect(aviso.querySelector('span')!.textContent).toBe(`Mole: ${dice}`); // el lector no ve en qué fila está
    expect(interruptor('disponible')).toHaveAttribute('aria-checked', 'true');
  });

  // @ac AC-16.1
  it.each(cadaToque)('%s, y nadie contesta: a los 15 s deja de esperar y lee', async (_, t) => {
    const m = await montar(t);
    const retenida = retener(m, t.metodo);
    const antes = lecturas(m);
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
    try {
      tocar(t);
      await act(() => vi.advanceTimersByTimeAsync(14_000));
      expect(lecturas(m)).toBe(antes);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(retenida.senales[0]?.aborted).toBe(false);
      await act(() => vi.advanceTimersByTimeAsync(1_100));
      expect(retenida.senales[0]?.aborted).toBe(true);
      expect(lecturas(m)).toBeGreaterThan(antes);
    } finally {
      vi.useRealTimers();
    }
    await loQueSeVe(t.campo, t.a); // sí se había aplicado
    await termina(t.campo);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('un «no» del servidor sí es un no', () => {
  // @ac AC-16.1
  it.each(cadaToque)('%s: regresa a lo de antes, dice por qué y no lee nada', async (_, t) => {
    const m = await montar(t);
    const antes = lecturas(m);
    m.sim.fallar(t.metodo, new ErrorApi(409, 'CONFLICTO', 'Ese platillo no se puede cambiar.'));
    tocar(t);
    expect(await screen.findByRole('alert')).toHaveTextContent('Ese platillo no se puede cambiar.');
    expect(fila()).toContainElement(screen.getByRole('alert'));
    expect(interruptor(t.campo)).toHaveAttribute('aria-checked', String(!t.a));
    expect(lecturas(m)).toBe(antes);
  });
});

describe('nada detiene otro toque, y gana el último', () => {
  const OTRA_VEZ = { campo: 'disponible', a: true } as const;

  // @ac AC-47.21
  it('con la primera en camino: la segunda sale en cuanto contesta, y la primera no pinta nada', async () => {
    const m = await montar(AGOTAR);
    const red = retener(m, 'cambiarPlatillo');
    tocar(AGOTAR);
    await waitFor(() => expect(red.cuantas()).toBe(1));
    expect(interruptor('disponible')).toBeEnabled();
    expect(interruptor('disponible')).toHaveAttribute('aria-busy', 'true');
    tocar(OTRA_VEZ);
    expect(interruptor('disponible')).toHaveAttribute('aria-checked', 'true');
    expect(red.cuantas()).toBe(1); // nunca dos a la vez: la que saliera después podría llegar antes
    await red.soltar(0);
    expect(interruptor('disponible')).toHaveAttribute('aria-checked', 'true');
    await waitFor(() => expect(red.cuantas()).toBe(2));
    await red.soltar(1);
    await termina('disponible');
    expect(mandado(m, 'disponible')).toEqual([false, true]);
    expect(mole(m).disponible).toBe(true);
    expect(interruptor('disponible')).toHaveAttribute('aria-checked', 'true');
  });

  // @ac AC-47.21
  it('tres toques: queda el último, sin mandar el de en medio', async () => {
    const m = await montar(AGOTAR);
    const red = retener(m, 'cambiarPlatillo');
    tocar(AGOTAR);
    tocar(OTRA_VEZ);
    tocar(AGOTAR);
    await waitFor(() => expect(red.cuantas()).toBe(1));
    await red.soltar(0);
    await termina('disponible');
    expect(mandado(m, 'disponible')).toEqual([false]);
    expect(mole(m).disponible).toBe(false);
    expect(interruptor('disponible')).toHaveAttribute('aria-checked', 'false');
  });

  // @ac AC-47.21
  it.each([
    ['se pierde', SIN_RED()],
    ['el servidor dice que no', new ErrorApi(409, 'CONFLICTO', 'No.')],
  ])('si la primera %s y ya se tocó otra vez, no se dice nada de ella', async (_, error) => {
    const m = await montar(AGOTAR);
    const red = retener(m, 'cambiarPlatillo');
    tocar(AGOTAR);
    tocar(OTRA_VEZ);
    red.dejar();
    await waitFor(() => expect(red.cuantas()).toBe(1));
    await red.soltar(0, error); // el simulado sí la aplicó: quedó agotado
    await termina('disponible');
    expect(interruptor('disponible')).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    // Se perdió: se manda aunque sea lo mismo que confirmó el servidor la última vez. Con un «no», no cambió nada.
    if (error.estado === 0) expect(mole(m).disponible).toBe(true);
    expect(mandado(m, 'disponible')).toEqual(error.estado === 0 ? [false, true] : [false]);
  });

  // @ac AC-47.21
  it('mientras se lee cómo quedó: el toque sale ya, y la lectura no pinta nada', async () => {
    const m = await montar(AGOTAR);
    perderla(m, 'cambiarPlatillo', true);
    const lectura = retener(m, 'listarPlatillos');
    tocar(AGOTAR);
    await waitFor(() => expect(lectura.cuantas()).toBe(1));
    expect(interruptor('disponible')).toBeEnabled();
    tocar(OTRA_VEZ);
    await waitFor(() => expect(mandado(m, 'disponible')).toEqual([false, true]));
    await lectura.soltar(0); // decía «agotado»
    await termina('disponible');
    expect(interruptor('disponible')).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // @ac AC-47.21
  it('con el aviso puesto: el toque se lo lleva y manda', async () => {
    const m = await montar(AGOTAR);
    perderla(m, 'cambiarPlatillo', false);
    m.sim.errores.listarPlatillos = SIN_RED();
    tocar(AGOTAR);
    await screen.findByRole('alert');
    tocar(AGOTAR);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await termina('disponible');
    expect(mole(m).disponible).toBe(false);
    expect(interruptor('disponible')).toHaveAttribute('aria-checked', 'false');
  });

  // @ac AC-16.1
  it('un «no» después de uno que quizá quedó: se lee, porque lo de antes ya no consta', async () => {
    const m = await montar(AGOTAR);
    const red = retener(m, 'cambiarPlatillo');
    tocar(AGOTAR);
    tocar(OTRA_VEZ);
    red.dejar();
    m.sim.fallar('cambiarPlatillo', new ErrorApi(409, 'CONFLICTO', 'No se puede.'));
    // La primera ya pasó por el simulado antes del fallo pendiente sólo si éste cae en la segunda.
    m.sim.platillos[0]!.disponible = false;
    await waitFor(() => expect(red.cuantas()).toBe(1));
    await red.soltar(0, SIN_RED());
    expect(await screen.findByRole('alert')).toHaveTextContent('No se puede.');
    await termina('disponible');
    expect(interruptor('disponible')).toHaveAttribute('aria-checked', 'false');
  });

  // @ac AC-47.21
  it('«Disponible» y «Activo» del mismo platillo salen a la vez, y ninguna respuesta pisa a la otra', async () => {
    const m = await montar(AGOTAR);
    const agotar = retener(m, 'cambiarPlatillo');
    const baja = retener(m, 'darDeBaja');
    tocar(AGOTAR);
    tocar(DAR_DE_BAJA);
    await waitFor(() => expect([agotar.cuantas(), baja.cuantas()]).toEqual([1, 1]));
    await agotar.soltar(0); // la contestó cuando el platillo seguía activo
    expect(interruptor('activo')).toBeNull();
    await baja.soltar(0);
    ver('bajas');
    expect(interruptor('activo')).toHaveAttribute('aria-checked', 'false');
    expect(interruptor('disponible')).toHaveAttribute('aria-checked', 'false');
  });
});

describe('con la hoja del mismo platillo guardando', () => {
  /** Guarda un precio nuevo con la respuesta retenida y cierra la hoja. */
  async function guardarYCerrar(m: M) {
    const red = retener(m, 'cambiarPlatillo');
    await m.u.click(screen.getByRole('button', { name: 'Editar Mole' }));
    const hoja = await screen.findByRole('dialog');
    const precio = within(hoja).getByRole('textbox', { name: /^Precio/ });
    await m.u.clear(precio);
    await m.u.type(precio, '99');
    avanzar(600);
    await m.u.click(within(hoja).getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(red.cuantas()).toBe(1));
    await m.u.keyboard('{Escape}'); // «Cancelar» no responde mientras guarda; Escape y el fondo, sí
    await m.u.click(await screen.findByRole('button', { name: 'Descartar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    return red;
  }

  // @ac AC-47.21
  it.each([
    ['contesta primero la hoja', [0, 1]],
    ['contesta primero el interruptor', [1, 0]],
  ])('«Disponible» sale sin esperar, y queda lo de los dos: %s', async (_, orden) => {
    const m = await montar(AGOTAR);
    const red = await guardarYCerrar(m);
    expect(interruptor('disponible')).toBeEnabled();
    tocar(AGOTAR);
    await waitFor(() => expect(red.cuantas()).toBe(2));
    for (const i of orden) await red.soltar(i);
    await termina('disponible');
    await waitFor(() => expect(within(fila()).getByText('$99.00')).toBeInTheDocument());
    expect(interruptor('disponible')).toHaveAttribute('aria-checked', 'false');
    expect(mole(m)).toMatchObject({ precio: 99, disponible: false });
  });
});

describe('si su fila no está a la vista, el aviso sale arriba con el nombre del platillo', () => {
  const buscar = (que: string) => fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar platillo' }), { target: { value: que } });
  // @ac AC-16.1
  it.each<[donde: string, irse: () => void, volver: () => void]>([
    ['buscando otra cosa', () => buscar('Agua'), () => buscar('')],
    ['con su categoría cerrada', () => fireEvent.click(screen.getByRole('button', { name: /^Tacos/ })), () => fireEvent.click(screen.getByRole('button', { name: /^Tacos/ }))],
    ['en «Dados de baja»', () => ver('bajas'), () => ver('activos')],
  ])('%s', async (_, irse, volver) => {
    const m = await montar(AGOTAR);
    perderla(m, 'cambiarPlatillo', false);
    m.sim.errores.listarPlatillos = SIN_RED();
    tocar(AGOTAR);
    irse();
    const aviso = await screen.findByRole('alert');
    expect(aviso).toHaveTextContent(`«Mole»: ${NO_SE_SABE}`);
    expect(aviso.closest('li')).toBeNull();
    volver();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(fila()).toContainElement(screen.getByRole('alert'));
    irse();
    delete m.sim.errores.listarPlatillos;
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar: Mole' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(`«Mole»: ${SIGUE_LO_DE_ANTES}`));
    avanzar(600); // lo que dice acaba de cambiar: antes, la × no lo cierra
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar aviso: Mole' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('un aviso que sale o se va solo mueve las filas: el toque que iba a otra no cae en ésta', () => {
  const de = (nombre: string, campo: Campo = 'disponible') => screen.getByRole('switch', { name: `${ETIQUETA[campo]}: ${nombre}` });
  const agotados = (m: M) => m.sim.platillos.filter((p) => !p.disponible).map((p) => p.nombre);
  async function tres() {
    const m = montarMenu({ platillos: ['Agua', 'Mole', 'Pozole'].map((nombre, i) => platilloDe(i + 1, { nombre })) });
    await screen.findByRole('heading', { name: /^Tacos/ });
    avanzar(600);
    return m;
  }

  // @ac AC-47.21
  it('al salir: los de abajo esperan 600 ms; el suyo y los de arriba, no', async () => {
    const m = await tres();
    perderla(m, 'cambiarPlatillo', false);
    await m.u.click(de('Mole'));
    await screen.findByRole('alert');
    await m.u.click(de('Pozole'));
    await m.u.click(de('Pozole', 'activo'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(de('Pozole')).toHaveAttribute('aria-checked', 'true');
    await m.u.click(de('Agua'));
    await waitFor(() => expect(agotados(m)).toEqual(['Agua']));
    avanzar(600);
    await m.u.click(de('Pozole'));
    await waitFor(() => expect(agotados(m)).toEqual(['Agua', 'Pozole']));
  });

  // @ac AC-47.21
  it('el suyo acepta otro toque de inmediato, y al irse el aviso también esperan los de abajo', async () => {
    const m = await tres();
    perderla(m, 'cambiarPlatillo', false);
    await m.u.click(de('Mole'));
    await screen.findByRole('alert');
    await m.u.click(de('Mole'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await waitFor(() => expect(agotados(m)).toEqual(['Mole']));
    await m.u.click(de('Pozole'));
    expect(de('Pozole')).toHaveAttribute('aria-checked', 'true');
  });

  // @ac AC-47.21
  it('la fila que vuelve porque «Activo» no quedó tampoco recibe el toque de la que estaba ahí', async () => {
    const m = await tres();
    perderla(m, 'darDeBaja', false);
    await m.u.click(de('Mole', 'activo'));
    await m.u.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Dar de baja' }));
    await screen.findByRole('alert');
    await m.u.click(de('Mole'));
    expect(de('Mole')).toHaveAttribute('aria-checked', 'true');
    avanzar(600);
    await m.u.click(de('Mole'));
    await waitFor(() => expect(agotados(m)).toEqual(['Mole']));
  });

  // @ac AC-47.21
  it('uno que sale arriba las mueve todas', async () => {
    const m = await tres();
    perderla(m, 'cambiarPlatillo', false);
    const lectura = retener(m, 'listarPlatillos', 'ida');
    await m.u.click(de('Mole'));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar platillo' }), { target: { value: 'Agua' } });
    await waitFor(() => expect(lectura.cuantas()).toBe(1));
    await lectura.soltar(0);
    await screen.findByRole('alert');
    await m.u.click(de('Agua'));
    expect(de('Agua')).toHaveAttribute('aria-checked', 'true');
  });

  // @ac AC-47.21
  it('con el teclado o el lector de pantalla no se espera: ya se sabe en cuál se está', async () => {
    const m = await tres();
    perderla(m, 'cambiarPlatillo', false);
    await m.u.click(de('Mole'));
    await screen.findByRole('alert');
    de('Pozole').focus();
    fireEvent.click(de('Pozole'), { detail: 0 });
    await waitFor(() => expect(agotados(m)).toEqual(['Pozole']));
  });
});
