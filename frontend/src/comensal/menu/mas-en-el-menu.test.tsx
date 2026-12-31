/** El «+» de cada tarjeta y la barra de abajo que dice lo que toca (T-4.149, Spec 012). */
import { act, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { crearMenuSemilla } from '../../mocks/servicioMenuComensalSimulado';
import { CODIGO_SEMILLA, errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { PLATILLO_A, PLATILLO_B } from '../../mocks/servicioOrdenSimulado';
import { almacenArmadoDePrueba, botonUnirme, montarVisita } from '../llave/utilesPrueba';
import { alMenu, paginaAbierta, pasaElFreno } from '../mesa/utilesPrueba';
import type { MiOrden } from '../orden/servicioOrden';
import type { Adelanto, ControladorOrden } from '../orden/useOrden';
import { abrirCantidadYNota, avanzar, CONFIRMAR, montarMesa } from '../orden/utilesPrueba';
import { Menu, type PropsMenuVista } from './Menu';
import { montarMenu } from './utilesPrueba';

/** Cuántas veces se pintó cada tarjeta: la foto está dentro de ella. */
const pintados = vi.hoisted(() => new Map<string, number>());
vi.mock('./ImagenPlatillo', async (original) => ({
  ...(await original<object>()),
  ImagenPlatillo: ({ platillo }: { platillo: { id: string } }) => {
    pintados.set(platillo.id, (pintados.get(platillo.id) ?? 0) + 1);
    return null;
  },
}));

const G = 'Guacamole de la casa';
const T = 'Tostadas de atún';

const item = (platillo_id: string, cantidad: number, notas: string | null = null, id = `${platillo_id}-${notas ?? ''}`) => ({
  id,
  platillo_id,
  nombre: platillo_id === PLATILLO_A ? G : T,
  cantidad,
  notas,
  precio_unitario: 145,
  subtotal: 145 * cantidad,
});
const orden = (items: ReturnType<typeof item>[], estado: MiOrden['estado'] = 'armando'): MiOrden => ({
  id: '00000000-0000-4000-8000-0000000d0009',
  estado,
  items,
  subtotal: items.reduce((t, i) => t + i.subtotal, 0),
});
const SIN_ADELANTO: Adelanto = { porPlatillo: new Map(), piezas: 0, centavos: 0 };

const pedirCon = (o: MiOrden | null, extra: Partial<NonNullable<PropsMenuVista['pedir']>> = {}, adelanto = SIN_ADELANTO) => {
  const agregarUno = vi.fn(async () => true);
  const quitarUno = vi.fn(async () => true);
  const controlador = { orden: o, adelanto, agregarUno, quitarUno } as unknown as ControladorOrden;
  return { pedir: { controlador, noSeAgrega: null, cuentaCerrada: false, ...extra }, agregarUno, quitarUno };
};

const tarjeta = (nombre: string) => screen.getByRole('group', { name: nombre });
const mas = (nombre: string) => screen.getByRole('button', { name: `Agregar ${nombre}` });
const menos = (nombre: string) => screen.queryByRole('button', { name: `Quitar uno de ${nombre}` });
const numero = (nombre: string) => within(tarjeta(nombre)).queryByText(/^\d+$/)?.textContent ?? '';
const conMas = () => screen.queryAllByRole('button', { name: /^Agregar / });

beforeEach(() => {
  pintados.clear();
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

describe('la tarjeta', () => {
  // @ac AC-50.1
  it('cada platillo disponible de la lista lleva su «+»; el «Top 3» y el agotado, no', async () => {
    montarMenu({ props: pedirCon(null) });
    await screen.findByRole('heading', { name: 'Top 3 del chef' });
    const disponibles = crearMenuSemilla().categorias.flatMap((c) => c.platillos.filter((p) => p.disponible));
    expect(conMas()).toHaveLength(disponibles.length);
    expect(screen.queryByRole('group', { name: 'Pescado a la veracruzana' })).toBeNull();
    expect(menos(G)).toBeNull();
    expect(numero(G)).toBe('');
  });

  // @ac AC-50.1
  it('con algo en la orden enseña «−», el número que suma todos sus renglones y «+»', async () => {
    const p = pedirCon(orden([item(PLATILLO_A, 2), item(PLATILLO_A, 1, 'Sin sal')]));
    const { u } = montarMenu({ props: p });
    await screen.findByRole('heading', { name: 'Para empezar' });
    expect(numero(G)).toBe('3');
    await u.click(mas(G));
    await u.click(menos(G)!);
    expect(p.agregarUno).toHaveBeenCalledWith(PLATILLO_A, 145);
    expect(p.quitarUno).toHaveBeenCalledWith(PLATILLO_A, 145);
  });

  // @ac AC-50.1
  it('lo que va en camino ya se cuenta', async () => {
    montarMenu({ props: pedirCon(orden([item(PLATILLO_A, 1)]), {}, { porPlatillo: new Map([[PLATILLO_A, 2]]), piezas: 2, centavos: 29000 }) });
    await screen.findByRole('heading', { name: 'Para empezar' });
    expect(numero(G)).toBe('3');
  });

  // @ac AC-50.3
  it.each([
    ['con la orden confirmada', () => pedirCon(orden([item(PLATILLO_A, 1)], 'confirmada'))],
    ['con mi cuenta cerrada', () => pedirCon(null, { cuentaCerrada: true })],
    ['sin red y sin mesa', () => pedirCon(null, { noSeAgrega: 'Sin conexión. Podrás agregarlo cuando vuelva la red.' })],
  ])('%s no hay «+», ni número, ni «Ver»', async (_caso, props) => {
    montarMenu({ props: props() });
    await screen.findByRole('heading', { name: 'Para empezar' });
    expect(conMas()).toHaveLength(0);
    expect(menos(G)).toBeNull();
  });

  // @ac AC-50.2
  it('con algo que preguntar por un alérgeno que se evita, dice «Ver» y lleva al platillo sin agregar', async () => {
    const menu = crearMenuSemilla();
    menu.categorias[0]!.platillos[0]!.descripcion = 'Aguacate, queso fresco, totopos';
    const p = pedirCon(null);
    const onAbrir = vi.fn();
    const { u } = montarMenu({ menu, filtros: { alergenos: ['lacteos'], etiquetas: [] }, props: { ...p, onAbrir } });
    await screen.findByRole('heading', { name: 'Para empezar' });
    expect(screen.queryByRole('button', { name: `Agregar ${G}` })).toBeNull();
    await u.click(screen.getByRole('button', { name: `Ver ${G}: hay algo que preguntar` }));
    expect(onAbrir).toHaveBeenCalledWith(PLATILLO_A);
    expect(p.agregarUno).not.toHaveBeenCalled();
    expect(mas(T)).toBeInTheDocument();
  });

  // @ac AC-50.1
  it('un toque vuelve a pintar sólo su tarjeta', async () => {
    const p = pedirCon(null);
    const { vista, sim, mem, cola } = (() => {
      const m = montarMenu({ props: { ...p, onAbrir: () => {} } });
      return { vista: m, sim: m.sim, mem: m.mem, cola: m.cola };
    })();
    await screen.findByRole('heading', { name: 'Para empezar' });
    pintados.clear();
    const despues = pedirCon(null, {}, { porPlatillo: new Map([[PLATILLO_A, 1]]), piezas: 1, centavos: 14500 });
    // Como en la app: `pedir`, el controlador y `onAbrir` son otros en cada pintado.
    vista.rerender(<Menu slug="la-ceiba" mesa={7} servicio={sim.servicio} analitica={cola.analitica} almacen={mem.almacen} onAbrir={() => {}} {...despues} />);
    expect(numero(G)).toBe('1');
    expect([...pintados.keys()]).toEqual([PLATILLO_A]);
  });
});

/** La mesa en su menú, con dos personas más ya sentadas. */
const enElMenu = (opciones: Parameters<typeof montarMesa>[1] = {}) =>
  montarMesa(`/m/${CODIGO_SEMILLA}/menu`, { esperarMesa: false, entrada: { ocupados: 2 }, ...opciones });
const barra = (nombre: RegExp) => screen.findByRole('button', { name: nombre });

describe('la mesa', () => {
  // @ac AC-50.1
  // @ac AC-50.7
  it('«+» agrega sin salir del menú, en un renglón, y la barra dice cuántos y cuánto', async () => {
    const m = await enElMenu();
    await barra(/^Mi mesa · 3 personas$/);
    await m.u.click(await screen.findByRole('button', { name: `Agregar ${G}` }));
    await barra(/^1 platillo · \$145\.00 · revisar$/);
    await m.u.click(mas(G));
    await m.u.click(mas(T));
    await barra(/^3 platillos · \$475\.00 · revisar$/);
    expect(numero(G)).toBe('2');
    expect(m.orden.orden()!.items.map((i) => i.cantidad)).toEqual([2, 1]);
    expect(screen.queryByRole('main', { name: /Mi mesa/ })).toBeNull();
    await m.u.click(await barra(/^3 platillos/));
    expect(await screen.findByRole('main', { name: 'Mi mesa' })).toBeInTheDocument();
  });

  // @ac AC-50.5
  it('lo que no se pudo guardar se dice sobre la barra y el número vuelve; al leer la mesa, ya se dice que no se hizo', async () => {
    const m = await enElMenu();
    await barra(/^Mi mesa/);
    const soltar = m.entrada.retener('estado');
    m.orden.fallarUnaVez('agregar', errorSimulado(0, 'SIN_RED', 'Sin conexión.'));
    await m.u.click(await screen.findByRole('button', { name: `Agregar ${G}` }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Sin conexión.');
    expect(numero(G)).toBe('');
    await barra(/^Mi mesa/);
    await act(async () => soltar());
    await avanzar(1000);
    expect(screen.getByRole('alert')).toHaveTextContent('No pudimos completar la acción. Inténtalo de nuevo.');
    expect(numero(G)).toBe('');
  });

  // @ac AC-50.1
  it('«−» sobre lo que lleva nota dice que se quita desde «Mi mesa»', async () => {
    const m = await enElMenu({ preparar: (s) => s.orden.fijar(orden([item(PLATILLO_A, 1, 'Sin sal', 'a')])) });
    await barra(/^1 platillo /);
    await pasaElFreno();
    await m.u.click(menos(G)!);
    expect(await screen.findByRole('alert')).toHaveTextContent('Ese platillo lleva una nota. Quítalo desde «Mi mesa».');
    expect(numero(G)).toBe('1');
  });

  // @ac AC-50.1
  it('al quitar el último, el foco pasa al «+» de ese platillo', async () => {
    const m = await enElMenu({ preparar: (s) => s.orden.fijar(orden([item(PLATILLO_A, 1)])) });
    await barra(/^1 platillo /);
    await pasaElFreno();
    await m.u.click(menos(G)!);
    await avanzar(100);
    expect(menos(G)).toBeNull();
    expect(mas(G)).toHaveFocus();
  });

  // @ac AC-50.1
  it('«−» que no quita nada, porque el renglón lleva nota, se queda con el foco', async () => {
    const m = await enElMenu({ preparar: (s) => s.orden.fijar(orden([item(PLATILLO_A, 1, 'Sin sal', 'a')])) });
    await barra(/^1 platillo /);
    await pasaElFreno();
    await m.u.click(menos(G)!);
    await avanzar(100);
    expect(menos(G)).toHaveFocus();
  });

  // @ac AC-50.3
  it('mientras «Confirmar» va en camino no hay «+»; si no sale, regresa', async () => {
    const m = await enElMenu({ preparar: (s) => s.orden.fijar(orden([item(PLATILLO_A, 1)])) });
    await m.u.click(await barra(/^1 platillo /));
    await paginaAbierta('Mi mesa');
    const soltar = m.orden.retener('confirmar');
    m.orden.fallarUnaVez('confirmar', errorSimulado(429, 'DEMASIADAS_PETICIONES', 'Espera un momento.'));
    await m.u.click(screen.getByRole('button', { name: CONFIRMAR }));
    await alMenu(m.u);
    expect(screen.getByRole('searchbox')).toBeInTheDocument();
    expect(conMas()).toHaveLength(0);
    await act(async () => soltar());
    await avanzar(1000);
    expect(mas(G)).toBeInTheDocument();
  });

  // @ac AC-50.5
  it('el aviso de la nota no sale dentro de «Mi mesa», y abrirla lo quita de la barra', async () => {
    const m = await enElMenu({ preparar: (s) => s.orden.fijar(orden([item(PLATILLO_A, 1, 'Sin sal', 'a')])) });
    await barra(/^1 platillo /);
    await pasaElFreno();
    await m.u.click(menos(G)!);
    await screen.findByRole('alert');
    await m.u.click(await barra(/^1 platillo /));
    const pagina = await paginaAbierta('Mi mesa');
    expect(within(pagina).queryByRole('alert')).toBeNull();
    await alMenu(m.u);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  // @ac AC-50.4
  it('sin mesa: el «+» guarda sólo en el teléfono y la barra lleva la cuenta junto a «Unirme»', async () => {
    const m = await montarVisita();
    await botonUnirme();
    await m.u.click(await screen.findByRole('button', { name: `Agregar ${G}` }));
    await m.u.click(mas(G));
    await barra(/^2 platillos · \$290\.00 · revisar$/);
    expect(numero(G)).toBe('2');
    expect(screen.getByRole('button', { name: 'Unirme a la mesa 7' })).toBeInTheDocument();
    expect(m.orden.llamadas).toEqual([]);
  });

  // @ac AC-50.4
  it('sin mesa, la nota se quita desde «Mi orden», que es como se llama su página', async () => {
    const m = await montarVisita();
    await botonUnirme();
    await m.u.click(await screen.findByRole('button', { name: `Agregar ${G}` }));
    await m.u.click(await barra(/^1 platillo /));
    await abrirCantidadYNota(m.u, await paginaAbierta('Mi orden'));
    await m.u.type(await screen.findByRole('textbox'), 'Sin sal');
    await m.u.tab();
    await pasaElFreno();
    await m.u.click(screen.getByRole('button', { name: /^Volver/ }));
    await pasaElFreno();
    await m.u.click(menos(G)!);
    expect(await screen.findByRole('alert')).toHaveTextContent('Ese platillo lleva una nota. Quítalo desde «Mi orden».');
  });
});

describe('con un «+» en camino, nadie confirma una cantidad que no vio', () => {
  const confirmar = () => screen.getByRole('button', { name: CONFIRMAR });
  /** Lo que dice el renglón, sin abrir «Cantidad y nota». */
  const cantidad = () => screen.getByRole('button', { name: new RegExp(`× ${G}: ver el platillo$`) }).getAttribute('aria-label');

  // @ac AC-50.5
  it('«Confirmar mi orden» espera a que conteste, sin mover el foco, y entonces ya enseña la cantidad', async () => {
    const m = await enElMenu({ preparar: (s) => s.orden.fijar(orden([item(PLATILLO_A, 1)])) });
    await barra(/^1 platillo/);
    const soltar = m.orden.retener('cambiar');
    await m.u.click(mas(G));
    await m.u.click(mas(G));
    await m.u.click(await barra(/^3 platillos/));
    await paginaAbierta('Mi mesa');
    expect(cantidad()).toMatch(/^1 × /);
    expect(confirmar()).toBeDisabled();
    const foco = document.activeElement;
    expect(foco).not.toBe(document.body);
    await act(async () => soltar());
    await avanzar(1000);
    expect(cantidad()).toMatch(/^3 × /);
    expect(confirmar()).toBeEnabled();
    expect(document.activeElement).toBe(foco);
    expect(m.orden.llamadas.filter((l) => l.metodo === 'confirmar')).toHaveLength(0);
  });

  // @ac AC-50.5
  it('con el primer «+» en camino, «No voy a pedir» tampoco se puede tocar', async () => {
    const m = await enElMenu();
    await barra(/^Mi mesa/);
    const soltar = m.orden.retener('agregar');
    await m.u.click(await screen.findByRole('button', { name: `Agregar ${G}` }));
    await m.u.click(await barra(/^1 platillo/));
    await paginaAbierta('Mi mesa');
    const noVoy = screen.getByRole('button', { name: 'No voy a pedir' });
    expect(noVoy).toBeDisabled();
    await act(async () => soltar());
    await avanzar(1000);
    expect(cantidad()).toMatch(/^1 × /);
    expect(screen.queryByRole('button', { name: 'No voy a pedir' })).toBeNull();
    expect(confirmar()).toBeEnabled();
  });
});

describe('mientras «Unirme» va en camino no se agrega', () => {
  /** La variante cómoda, sin hoja: el «+» de antes de unirse sigue a la vista mientras viaja la petición. */
  async function uniendose(almacen?: ReturnType<typeof almacenArmadoDePrueba>) {
    const m = await montarVisita({ entrada: { variante: 'comoda' }, almacenArmado: almacen?.almacen });
    await botonUnirme();
    await m.u.click(await screen.findByRole('button', { name: `Agregar ${G}` }));
    await barra(/^1 platillo /);
    const soltar = m.entrada.retener('unirse');
    await m.u.click(await botonUnirme());
    return { m, soltar };
  }
  /** Como `uniendose`, con la mesa dejando entrar sin código: la persona entra al soltar. */
  async function entrando(almacen?: ReturnType<typeof almacenArmadoDePrueba>) {
    const r = await uniendose(almacen);
    r.m.entrada.abrirVentanaComoda(true);
    return r;
  }

  // @ac AC-50.4
  it('no hay «+» que se pierda; al entrar regresa, con lo armado ya en la mesa', async () => {
    const { m, soltar } = await entrando();
    expect(conMas()).toHaveLength(0);
    await act(async () => soltar());
    await avanzar(1000);
    expect(conMas().length).toBeGreaterThan(0);
    expect(m.entrada.subidos()).toHaveLength(1); // lo armado subió con la persona
    expect(m.entrada.llamadas.filter((l) => l.metodo === 'unirse')).toHaveLength(1);
  });

  /** El platillo de las tostadas abierto, con «Unirme» en camino, y «Agregar» ya tocado. */
  async function agregandoDesdeElPlatillo(almacenArmado?: ReturnType<typeof almacenArmadoDePrueba>, unir = uniendose) {
    const { m, soltar } = await unir(almacenArmado);
    await m.u.click(screen.getAllByRole('button', { name: new RegExp(`^(?!Agregar |Quitar ).*${T}`) })[0]!);
    await m.u.click(await screen.findByRole('button', { name: /^Agregar · / }));
    expect(screen.queryByText('Agregado a tu orden')).toBeNull();
    const terminar = async () => {
      await act(async () => soltar());
      await avanzar(1000);
    };
    return { m, terminar };
  }
  const alVolver = async (m: Awaited<ReturnType<typeof montarVisita>>) => {
    await m.u.click(screen.getByRole('button', { name: /^Volver/ }));
    await avanzar(1000);
  };

  // @ac AC-50.4
  it('un segundo toque en «Unirme» no hace nada: ni hoja ni «+» antes de tiempo', async () => {
    const { m, soltar } = await entrando();
    await m.u.click(await botonUnirme());
    await avanzar(500);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(conMas()).toHaveLength(0);
    expect(m.entrada.llamadas.filter((l) => l.metodo === 'unirse')).toHaveLength(1);
    await act(async () => soltar());
    await avanzar(1000);
    expect(m.entrada.subidos()).toHaveLength(1);
  });

  // @ac AC-50.4
  it('«Agregar» del platillo abierto espera, y lo agrega ya en la mesa', async () => {
    const { m, terminar } = await agregandoDesdeElPlatillo(undefined, entrando);
    await terminar();
    expect(screen.getByText('Agregado a tu orden')).toBeTruthy();
    await alVolver(m);
    expect(m.entrada.subidos()).toHaveLength(1);
    expect(m.orden.llamadas.filter((l) => l.metodo === 'agregar')).toHaveLength(1);
    expect(numero(T)).toBe('1');
  });

  // @ac AC-50.4
  it('si unirse no sale, «Agregar» lo deja en el teléfono, con lo demás armado', async () => {
    const armado = almacenArmadoDePrueba();
    const { m, terminar } = await agregandoDesdeElPlatillo(armado);
    m.entrada.fallarUnaVez('unirse', errorSimulado(0, 'SIN_RED', 'Sin conexión.'));
    await terminar();
    expect(armado.almacen.leerCualquiera()?.items.map((i) => i.nombre)).toEqual([G, T]);
  });

  // @ac AC-50.4
  it('si la mesa resultó cerrada, «Agregar» no agrega ni dice que agregó', async () => {
    const armado = almacenArmadoDePrueba();
    const { m, terminar } = await agregandoDesdeElPlatillo(armado);
    m.entrada.fallarUnaVez('unirse', errorSimulado(410, 'SESION_CERRADA', 'La mesa se cerró.'));
    await terminar();
    expect(screen.queryByText('Agregado a tu orden')).toBeNull();
    expect(armado.almacen.leerCualquiera()?.items.map((i) => i.nombre) ?? []).not.toContain(T);
    expect(m.entrada.llamadas.filter((l) => l.metodo === 'agregar')).toHaveLength(0);
  });

  // @ac AC-50.4
  it('si unirse no sale, el «+» regresa y lo armado sigue', async () => {
    const { m, soltar } = await uniendose();
    m.entrada.fallarUnaVez('unirse', errorSimulado(0, 'SIN_RED', 'Sin conexión.'));
    await act(async () => soltar());
    await avanzar(1000);
    expect(conMas().length).toBeGreaterThan(0);
    expect(numero(G)).toBe('1');
  });
});

describe('la barra dice lo que toca', () => {
  const comanda = (estado: 'abierta' | 'atendida' | 'servida' | 'cancelada', secuencia = 1) => ({ id: `c${secuencia}`, secuencia, estado, creada_en: '2026-12-31T20:00:00Z' });

  // @ac AC-50.7
  it.each([
    ['abierta', 'Enviada'],
    ['atendida', 'En la cocina'],
    ['servida', 'Servida'],
  ] as const)('con la última ronda %s: «Mi mesa · %s»', async (estado, dicho) => {
    const m = await enElMenu();
    await barra(/^Mi mesa/);
    act(() => m.entrada.fijarComandas([comanda('servida'), comanda(estado, 2), comanda('cancelada', 3)]));
    await barra(new RegExp(`^Mi mesa · ${dicho}$`));
  });

  // @ac AC-50.7
  it('quien confirmó ve a quién se espera: en la primera ronda, a toda la mesa', async () => {
    const m = await enElMenu({ preparar: (s) => s.orden.fijar(orden([item(PLATILLO_A, 1)], 'confirmada')) });
    await barra(/^Orden confirmada · Faltan Comensal 1 y Comensal 2$/);
    expect(conMas()).toHaveLength(0);
    const [primero] = m.entrada.miembros();
    act(() => m.entrada.fijarMiembro(primero!.id, { estado: 'listo' }));
    await barra(/^Orden confirmada · Falta Comensal 2$/);
  });

  // @ac AC-50.7
  it('desde la segunda ronda, sólo a quien tiene platillos sin confirmar', async () => {
    const m = await enElMenu({ preparar: (s) => s.orden.fijar(orden([item(PLATILLO_A, 1)], 'confirmada')) });
    await barra(/^Orden confirmada/);
    const [, segundo] = m.entrada.miembros();
    act(() => {
      m.entrada.fijarComandas([comanda('servida')]);
      m.entrada.fijarMiembro(segundo!.id, { items: [{ platillo_id: PLATILLO_B, nombre: T, cantidad: 1, notas: null }] });
    });
    await barra(/^Orden confirmada · Falta Comensal 2$/);
  });

  // @ac AC-50.7
  it('con la cuenta cerrada dice su total y, validado el pago, «Pagada» en vez del importe', async () => {
    const m = await montarMesa(`/m/${CODIGO_SEMILLA}/menu`, {
      esperarMesa: false,
      preparar: ({ cuenta }) => cuenta.cerrarPorPersonal('Marisol'),
    });
    await paginaAbierta('Mi cuenta'); // la cerró el personal: se abre sola
    await alMenu(m.u);
    expect(screen.getByRole('button', { name: /^Mi cuenta · \$[\d,.]+$/ })).toHaveClass('botonLleno');
    act(() => m.cuenta.validarPago('Marisol'));
    await avanzar(1000);
    expect(screen.getByRole('button', { name: /^Mi cuenta · Pagada$/ })).toHaveClass('botonQuieto');
  });

  // @ac AC-50.7
  it('quien tocó «No voy a pedir» no ve «Orden confirmada»', async () => {
    await enElMenu({ preparar: (s) => s.orden.fijar(orden([], 'confirmada')) });
    await barra(/^Sin pedir en esta orden · Faltan Comensal 1 y Comensal 2$/);
  });

  // @ac AC-50.7
  it('con una ronda enviada y platillos nuevos sin confirmar, la barra vuelve a contarlos', async () => {
    const m = await enElMenu({ preparar: (s) => s.orden.fijar(orden([item(PLATILLO_A, 1)])) });
    await barra(/^1 platillo /);
    act(() => m.entrada.fijarComandas([comanda('atendida')]));
    await avanzar(100);
    await barra(/^1 platillo · \$145\.00 · revisar$/);
  });
});
