// T-4.36: sin conexión, el teléfono que sólo escaneó (o que ya se unió) vuelve a ver el menú de **su** mesa. La copia del menú
// la sirve el service worker; aquí se prueba quién puede pedirla (la huella guardada) y qué no se guarda nunca.
import { act, cleanup, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA, errorSimulado, type OpcionesEntradaSimulado } from '../mocks/servicioEntradaSimulado';
import { PLATILLO_A } from '../mocks/servicioOrdenSimulado';
import { crearAlmacenArmado, type AlmacenArmado } from './armado/almacenArmado';
import { marcaDeMesa } from './entrada/espejo';
import { almacenArmadoDePrueba, armarDosGuacamoles, botonUnirme, CIFRAS, SECRETO, unirseConCifras } from './llave/utilesPrueba';
import { montarMesa } from './orden/utilesPrueba';

const MARCA = marcaDeMesa(CODIGO_SEMILLA);
const OTRA_MARCA = marcaDeMesa('OtraMesaQueNoEsEstaXX');
const RUTAS = [
  ['/m/<c>', `/m/${CODIGO_SEMILLA}`],
  ['/m/<c>/menu', `/m/${CODIGO_SEMILLA}/menu`],
  ['/m/<c>/platillo/<id>', `/m/${CODIGO_SEMILLA}/platillo/${PLATILLO_A}`],
] as const;

type Simuladores = NonNullable<NonNullable<Parameters<typeof montarMesa>[1]>['sims']>;
interface Visita {
  ruta?: string;
  almacen: AlmacenArmado;
  entrada?: OpcionesEntradaSimulado;
  /** La mesa de una visita anterior (con sus comensales). */
  sims?: Simuladores;
  preparar?: NonNullable<Parameters<typeof montarMesa>[1]>['preparar'];
}

/** Abrir (o recargar) la app: cada visita es una página nueva; sólo quedan los almacenes del teléfono. */
async function visitar({ ruta = `/m/${CODIGO_SEMILLA}`, almacen, entrada, sims, preparar }: Visita) {
  cleanup();
  return montarMesa(ruta, { esperarMesa: false, almacenArmado: almacen, entrada: { modo: 'llave', ...entrada }, sims, preparar });
}

const sinRed = (): OpcionesEntradaSimulado => ({ errores: { ver: errorSimulado(0, 'SIN_RED'), entrar: errorSimulado(0, 'SIN_RED') } });
const mesaQueNoExiste = (): OpcionesEntradaSimulado => ({ errores: { ver: errorSimulado(404, 'MESA_NO_ENCONTRADA') } });
/** La red como la ve el navegador: el aviso de «sin conexión» sale de `navigator.onLine`. */
const conRed = (hay: boolean) => Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => hay });
const vuelveLaRed = () =>
  act(async () => {
    conRed(true);
    window.dispatchEvent(new Event('online'));
  });

const tituloDelMenu = () => screen.findByRole('heading', { name: 'La Ceiba', level: 1 }, { timeout: 1500 });
/** Lo que se espera ver en cada dirección: el menú o, con el detalle abierto (que tapa el menú), el platillo. */
const seVe = (ruta: string) => (ruta.includes('/platillo/') ? screen.findByRole('heading', { name: 'Guacamole de la casa' }, { timeout: 1500 }) : tituloDelMenu());
const pantallaSinConexion = () => screen.findByRole('heading', { name: 'Sin conexión' });
const menuNoSeVe = () => expect(screen.queryByRole('heading', { name: 'La Ceiba', level: 1 })).not.toBeInTheDocument();
/** Todo lo que el teléfono guarda, claves y valores. */
const todoLoGuardado = () =>
  [window.localStorage, window.sessionStorage]
    .flatMap((s) => Array.from({ length: s.length }, (_, i) => `${s.key(i)}=${s.getItem(s.key(i)!)}`))
    .join('\n');

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, 'onLine');
});

/** La primera visita, con red: escanea y ve el menú sin unirse. */
async function escanear(almacen: AlmacenArmado) {
  const m = await visitar({ almacen });
  await tituloDelMenu();
  await botonUnirme();
  return m;
}

describe('quien sólo escaneó, sin red, ve el menú de su mesa (AC-42.1)', () => {
  // @ac AC-42.1
  it.each(RUTAS)('%s enseña la copia del menú con el aviso de sin conexión', async (_nombre, ruta) => {
    const { almacen } = almacenArmadoDePrueba();
    await escanear(almacen);
    conRed(false);
    const m = await visitar({ almacen, ruta, entrada: sinRed() });
    await seVe(ruta);
    expect(screen.queryByRole('heading', { name: 'Sin conexión' })).not.toBeInTheDocument();
    // Con el detalle abierto el aviso del menú queda debajo de la capa, como le pasa hoy a un comensal.
    expect(screen.getAllByRole('status', { hidden: true }).map((e) => e.textContent)).toContainEqual(expect.stringMatching(/^Sin conexión\./));
    expect(m.menu.llamadas).toEqual([{ slug: 'la-ceiba' }]);
    // Sin mesa no hay con qué unirse ni número de mesa.
    expect(screen.queryByRole('button', { name: /^Unirme/ })).not.toBeInTheDocument();
  });

  // @ac AC-42.1
  it('en la copia no se puede agregar: se dice, y no se finge que quedó en la orden', async () => {
    const { almacen } = almacenArmadoDePrueba();
    armarDosGuacamoles(almacen);
    await escanear(almacen);
    const antes = almacen.leerCualquiera();
    const m = await visitar({ almacen, ruta: RUTAS[2][1], entrada: sinRed() });
    await m.u.click(await screen.findByRole('button', { name: /^Agregar a mi orden/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Sin conexión. Podrás agregarlo cuando vuelva la red.');
    expect(screen.queryByText('Agregado a tu orden')).not.toBeInTheDocument();
    expect(almacen.leerCualquiera()).toEqual(antes);
  });

  // @ac AC-42.1
  // @ac AC-42.24
  it('al volver la red, sin parpadeo, sigue lo armado y los minutos mirados se cuentan desde la primera vez', async () => {
    const { almacen, pasan } = almacenArmadoDePrueba();
    armarDosGuacamoles(almacen);
    await escanear(almacen);
    pasan(3);
    conRed(false);
    const m = await visitar({ almacen, preparar: ({ entrada }) => entrada.fallarUnaVez('ver', errorSimulado(0, 'SIN_RED')) });
    await tituloDelMenu();
    pasan(2);
    m.entrada.darLlave({ cifras: CIFRAS, secreto: SECRETO, cupo: 4 });
    await vuelveLaRed();
    // Mientras se vuelve a ver la mesa el menú no se quita.
    expect(screen.getByRole('heading', { name: 'La Ceiba', level: 1 })).toBeInTheDocument();
    await botonUnirme();
    // Con la mesa vista, agregar vuelve a funcionar.
    await m.u.click(screen.getAllByText('Guacamole de la casa')[0]!.closest('a,button,[role="button"],article,li')!);
    await m.u.click(await screen.findByRole('button', { name: /^Agregar a mi orden/ }));
    await screen.findByText('Agregado a tu orden');
    await m.u.click(screen.getByRole('button', { name: /^Volver/ }));
    await m.u.click(await botonUnirme());
    expect(screen.getByText('Mesa 7')).toBeInTheDocument();
    await m.u.type(screen.getByLabelText('Las seis cifras de la entrada'), CIFRAS);
    await m.u.click(screen.getByRole('button', { name: 'Entrar a la mesa' }));
    await screen.findByRole('button', { name: /^Mi orden/ });
    const [unirse] = m.entrada.llamadas.filter((l) => l.metodo === 'unirse');
    expect(unirse!.argumentos[0]).toMatchObject({ minutosMenu: 5, orden: [{ platillo_id: PLATILLO_A, cantidad: 3 }] });
  });
});

describe('la copia no se queda para siempre: con red manda el servidor (AC-42.1)', () => {
  const unFalloSuelto = ({ entrada }: { entrada: { fallarUnaVez: (m: 'ver', e: ReturnType<typeof errorSimulado>) => void } }) =>
    entrada.fallarUnaVez('ver', errorSimulado(0, 'SIN_RED'));
  const lecturas = (m: Awaited<ReturnType<typeof visitar>>) => m.entrada.llamadas.filter((l) => l.metodo === 'ver').length;
  const avanzar = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  function ocultar(oculta: boolean) {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => oculta });
  }
  afterEach(() => void Reflect.deleteProperty(document, 'hidden'));

  // @ac AC-42.1
  it('un fallo suelto con el navegador en línea (no habrá evento `online`): vuelve a preguntar solo y aparece «Unirme»', async () => {
    const { almacen } = almacenArmadoDePrueba();
    await escanear(almacen);
    const m = await visitar({ almacen, preparar: unFalloSuelto });
    await tituloDelMenu();
    expect(screen.queryByRole('button', { name: /^Unirme/ })).not.toBeInTheDocument();
    await avanzar(8_000);
    await botonUnirme();
    expect(lecturas(m)).toBe(2);
  });

  // @ac AC-42.1
  it('con la red caída o la pestaña oculta no pide nada', async () => {
    const { almacen } = almacenArmadoDePrueba();
    await escanear(almacen);
    conRed(false);
    const m = await visitar({ almacen, entrada: sinRed() });
    await tituloDelMenu();
    await avanzar(60_000);
    expect(lecturas(m)).toBe(1);
    conRed(true);
    ocultar(true);
    await avanzar(60_000);
    expect(lecturas(m)).toBe(1);
    ocultar(false);
    await avanzar(8_000);
    expect(lecturas(m)).toBe(2);
    await tituloDelMenu(); // sigue la copia mientras siga sin responder
  });
});

describe('quien ya se unió y vuelve a escanear sin red (AC-42.1)', () => {
  async function unido(almacen: AlmacenArmado) {
    const m = await visitar({ almacen });
    await unirseConCifras(m);
    return m;
  }

  // @ac AC-42.1
  it.each(RUTAS)('%s enseña la copia del menú', async (_nombre, ruta) => {
    const { almacen } = almacenArmadoDePrueba();
    await unido(almacen);
    await visitar({ almacen, ruta, entrada: sinRed() });
    await seVe(ruta);
    expect(screen.queryByRole('heading', { name: 'Sin conexión' })).not.toBeInTheDocument();
  });

  // @ac AC-42.1
  it('quien se unió con el QR de la llave (sin código de mesa) también ve la copia de la mesa que escaneó', async () => {
    const { almacen } = almacenArmadoDePrueba();
    await escanear(almacen);
    // Lo que deja `/m/llave` al unirse: lo armado se limpia y la identidad queda sin huella de mesa.
    almacen.limpiar();
    window.localStorage.setItem('carta:invitado:v1', JSON.stringify({ miembro: 'm-1', sesion: 's-1' }));
    expect(almacen.leerCualquiera()).toBeNull();
    expect(almacen.minutosVistos()).toBe(0);
    await visitar({ almacen, entrada: sinRed() });
    await tituloDelMenu();
  });

  // @ac AC-42.1
  it('con red no cambia nada: ve la bienvenida de la mesa, con las mismas peticiones y sin copia', async () => {
    const { almacen } = almacenArmadoDePrueba();
    const primera = await unido(almacen);
    const antes = primera.entrada.llamadas.length;
    const m = await visitar({ almacen, sims: { entrada: primera.entrada, orden: primera.orden } });
    await screen.findByRole('heading', { name: /Estás en la mesa/ });
    expect(screen.queryByRole('heading', { name: 'La Ceiba', level: 1 })).not.toBeInTheDocument();
    expect(m.entrada.llamadas.slice(antes).filter((l) => l.metodo !== 'estado').map((l) => l.metodo)).toEqual(['ver', 'entrar']);
  });
});

describe('sólo la mesa que este teléfono escaneó (AC-42.1)', () => {
  // @ac AC-42.1
  it.each([
    ['otra mesa del mismo restaurante', 'la-ceiba'],
    ['la mesa de otro restaurante', 'otro-lugar'],
  ])('si lo guardado es de %s, sale «Sin conexión»', async (_caso, slug) => {
    const { almacen } = almacenArmadoDePrueba();
    almacen.marcarVisto(slug, OTRA_MARCA);
    for (const [, ruta] of RUTAS) {
      const m = await visitar({ almacen, ruta, entrada: sinRed() });
      await pantallaSinConexion();
      menuNoSeVe();
      expect(m.menu.llamadas).toHaveLength(0);
    }
  });

  // @ac AC-42.1
  it('un registro de la versión de antes, sin huella, no enseña copia pero conserva lo armado y los minutos', async () => {
    const { almacen, pasan } = almacenArmadoDePrueba();
    armarDosGuacamoles(almacen); // `marcarVisto` sin huella, como guardaba la versión de antes
    pasan(4);
    await visitar({ almacen, entrada: sinRed() });
    await pantallaSinConexion();
    expect(almacen.leerCualquiera()?.items).toHaveLength(1);
    expect(almacen.minutosVistos()).toBe(4);
    await escanear(almacen);
    expect(almacen.leerCualquiera()?.items).toHaveLength(1);
    expect(almacen.minutosVistos()).toBe(4);
    // Desde que se vuelve a escanear con red, ya lleva la huella.
    await visitar({ almacen, entrada: sinRed() });
    await tituloDelMenu();
  });
});

describe('con red manda el servidor (AC-42.1)', () => {
  // @ac AC-42.1
  it('un código regenerado o una mesa de baja dan su pantalla, y desde entonces ya no hay copia por ese código', async () => {
    const { almacen } = almacenArmadoDePrueba();
    armarDosGuacamoles(almacen);
    await escanear(almacen);
    await visitar({ almacen, entrada: mesaQueNoExiste() });
    await screen.findByRole('heading', { name: 'No encontramos esta mesa' });
    menuNoSeVe();
    for (const [, ruta] of RUTAS) {
      await visitar({ almacen, ruta, entrada: sinRed() });
      await pantallaSinConexion();
      menuNoSeVe();
    }
    // Sólo se olvida la mesa: lo armado sigue.
    expect(almacen.leerCualquiera()?.items).toHaveLength(1);
  });

  // @ac AC-42.1
  it('quien ya se había unido tampoco la ve después', async () => {
    const { almacen } = almacenArmadoDePrueba();
    await unirseConCifras(await visitar({ almacen }));
    await visitar({ almacen, entrada: mesaQueNoExiste() });
    await screen.findByRole('heading', { name: 'No encontramos esta mesa' });
    for (const [, ruta] of RUTAS) {
      await visitar({ almacen, ruta, entrada: sinRed() });
      await pantallaSinConexion();
      menuNoSeVe();
    }
  });

  // @ac AC-42.1
  it('si la copia está a la vista y vuelve la red con el código ya regenerado, la pantalla de la mesa la sustituye', async () => {
    const { almacen } = almacenArmadoDePrueba();
    await escanear(almacen);
    await visitar({
      almacen,
      entrada: mesaQueNoExiste(),
      preparar: ({ entrada }) => entrada.fallarUnaVez('ver', errorSimulado(0, 'SIN_RED')),
    });
    await tituloDelMenu();
    await vuelveLaRed();
    await screen.findByRole('heading', { name: 'No encontramos esta mesa' });
    menuNoSeVe();
    expect(almacen.slugVisto(MARCA)).toBeNull();
  });

  // @ac AC-28.2
  it.each([
    [410, 'SESION_CERRADA', 'La mesa se cerró'],
    [403, 'FUERA_DE_LA_MESA', 'Ya no estás en la mesa'],
  ])('un %i deja el teléfono sin el recuerdo de la mesa', async (estado, codigo, titulo) => {
    const { almacen } = almacenArmadoDePrueba();
    await escanear(almacen);
    await visitar({ almacen, entrada: { errores: { ver: errorSimulado(estado, codigo) } } });
    await screen.findByRole('heading', { name: new RegExp(titulo) });
    expect(almacen.slugVisto(MARCA)).toBeNull();
  });
});

describe('salir de la mesa no deja el recuerdo (AC-34.4)', () => {
  // @ac AC-34.4
  it.each([
    ['con la línea de avisos (llega `fin: retirado`)', 'normal'],
    ['sin ella (nadie más avisa)', 'no_existe'],
  ] as const)('después de «Salir de la mesa» %s, sin red sale «Sin conexión»', async (_caso, modo) => {
    const { almacen } = almacenArmadoDePrueba();
    const m = await visitar({ almacen, entrada: { linea: { modo } } });
    await unirseConCifras(m);
    await m.u.click(screen.getByRole('button', { name: /^Mi orden/ }));
    await m.u.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Mis ajustes' }));
    const ajustes = await screen.findByRole('dialog', { name: 'Mis ajustes' });
    await m.u.click(within(ajustes).getByRole('button', { name: 'Salir de la mesa' }));
    await m.u.click(within(ajustes).getByRole('button', { name: 'Sí, salir de la mesa' }));
    await screen.findByRole('heading', { name: 'Saliste de la mesa' });
    await visitar({ almacen, entrada: sinRed() });
    await pantallaSinConexion();
    menuNoSeVe();
  });
});

describe('lo que el teléfono guarda (AC-42.11)', () => {
  // @ac AC-42.11
  it('ni al escanear, ni al armar, ni al unirse queda el código de la mesa, las cifras o el secreto de la llave', async () => {
    const almacen = crearAlmacenArmado(); // el de verdad, en `localStorage`
    const limpio = () => {
      const guardado = todoLoGuardado();
      for (const prohibido of [CODIGO_SEMILLA, CIFRAS, SECRETO]) expect(guardado).not.toContain(prohibido);
      return guardado;
    };
    await escanear(almacen);
    expect(limpio()).toContain(MARCA);
    const m = await visitar({ almacen, ruta: RUTAS[2][1] });
    await m.u.click(await screen.findByRole('button', { name: /^Agregar a mi orden/ }));
    await screen.findByText('Agregado a tu orden');
    expect(limpio()).toContain(PLATILLO_A);
    await unirseConCifras(await visitar({ almacen, ruta: RUTAS[1][1] }));
    expect(limpio()).toContain('carta:invitado:v1');
    await visitar({ almacen, entrada: sinRed() });
    await tituloDelMenu();
    limpio();
  });
});
