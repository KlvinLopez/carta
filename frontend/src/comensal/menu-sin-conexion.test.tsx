// T-4.36: sin conexión, el teléfono que sólo escaneó (o que ya se unió) vuelve a ver el menú de **su** mesa. La copia del menú
// la sirve el service worker; aquí se prueba quién puede pedirla (la huella guardada) y qué no se guarda nunca.
import { act, cleanup, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../compartido/http';
import { CODIGO_SEMILLA, errorSimulado, type OpcionesEntradaSimulado } from '../mocks/servicioEntradaSimulado';
import { PLATILLO_A } from '../mocks/servicioOrdenSimulado';
import { crearAlmacenArmado, type AlmacenArmado } from './armado/almacenArmado';
import { marcaDeMesa } from './entrada/espejo';
import { almacenArmadoDePrueba, armarDosGuacamoles, botonUnirme, CIFRAS, SECRETO, unirseConCifras } from './llave/utilesPrueba';
import { montarMesa } from './orden/utilesPrueba';
import { MI_MESA, paginaAbierta } from './mesa/utilesPrueba';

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
const menuSigue = () => expect(screen.getByRole('heading', { name: 'La Ceiba', level: 1 })).toBeInTheDocument();
const avisos = () => screen.queryAllByRole('status', { hidden: true }).map((e) => e.textContent);
const avanzar = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
/** Ocultar o mostrar la pestaña como lo ve la app: `visibilityState`, `hidden` y su evento. */
const ocultar = (oculta: boolean) =>
  act(async () => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => oculta });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (oculta ? 'hidden' : 'visible') });
    document.dispatchEvent(new Event('visibilitychange'));
  });
const lecturas = (m: Awaited<ReturnType<typeof visitar>>) => m.entrada.llamadas.filter((l) => l.metodo === 'ver').length;
/** Todo lo que el teléfono guarda, claves y valores. */
const todoLoGuardado = () =>
  [window.localStorage, window.sessionStorage]
    .flatMap((s) => Array.from({ length: s.length }, (_, i) => `${s.key(i)}=${s.getItem(s.key(i)!)}`))
    .join('\n');

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  // El reintento lleva ±20 % de azar: en el centro, los plazos de las pruebas son exactos.
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'onLine');
  Reflect.deleteProperty(document, 'hidden');
  Reflect.deleteProperty(document, 'visibilityState');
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
    await m.u.click(await screen.findByRole('button', { name: /^Agregar · / }));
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
    const soltar = m.entrada.retener('ver');
    await vuelveLaRed();
    // Con la respuesta de la mesa todavía en camino, el menú no se quita ni sale un esqueleto.
    expect(lecturas(m)).toBe(2);
    menuSigue();
    await act(async () => soltar());
    await botonUnirme();
    // Con la mesa vista, agregar vuelve a funcionar.
    await m.u.click(screen.getAllByRole('button', { name: 'Ver Guacamole de la casa' })[0]!);
    await m.u.click(await screen.findByRole('button', { name: /^Agregar · / }));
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

  it('un fallo suelto con el navegador en línea (no habrá evento `online`): vuelve a preguntar solo, aparece «Unirme» y deja de preguntar', async () => {
    const { almacen } = almacenArmadoDePrueba();
    await escanear(almacen);
    const m = await visitar({ almacen, preparar: unFalloSuelto });
    await tituloDelMenu();
    expect(screen.queryByRole('button', { name: /^Unirme/ })).not.toBeInTheDocument();
    await avanzar(8_100);
    await botonUnirme();
    expect(lecturas(m)).toBe(2);
    await avanzar(40_000);
    expect(lecturas(m)).toBe(2);
  });

  it('con la red caída o la pestaña oculta no pide nada', async () => {
    const { almacen } = almacenArmadoDePrueba();
    await escanear(almacen);
    conRed(false);
    const m = await visitar({ almacen, entrada: sinRed() });
    await tituloDelMenu();
    await avanzar(60_000);
    expect(lecturas(m)).toBe(1);
    await ocultar(true);
    conRed(true);
    await avanzar(60_000);
    expect(lecturas(m)).toBe(1);
    await ocultar(false);
    await avanzar(8_100);
    expect(lecturas(m)).toBe(2);
    await tituloDelMenu(); // sigue la copia mientras siga sin responder
  });
});

describe('sólo una respuesta definitiva del servidor quita la copia (T-4.36)', () => {
  /** El primer `ver` se queda sin red y los que siguen, hasta que la prueba los quite, dan `error`. */
  async function conCopiaYFallo(error: ReturnType<typeof errorSimulado>) {
    const { almacen } = almacenArmadoDePrueba();
    await escanear(almacen);
    const errores: NonNullable<OpcionesEntradaSimulado['errores']> = { ver: error };
    const m = await visitar({ almacen, entrada: { errores }, preparar: ({ entrada }) => entrada.fallarUnaVez('ver', errorSimulado(0, 'SIN_RED')) });
    await tituloDelMenu();
    return { m, errores, almacen };
  }

  it.each([
    ['503', errorSimulado(503, 'SERVICIO_OCUPADO')],
    ['502 sin envoltura', errorSimulado(502, 'ERROR_DESCONOCIDO')],
    ['429', errorSimulado(429, 'DEMASIADAS_PETICIONES')],
    ['200 ilegible (el portal del wifi)', errorSimulado(200, 'RESPUESTA_INVALIDA')],
  ])('un reintento con %s deja el menú y se recupera solo cuando el servidor responde', async (_caso, error) => {
    const { m, errores, almacen } = await conCopiaYFallo(error);
    await avanzar(8_100);
    expect(lecturas(m)).toBe(2);
    menuSigue();
    expect(almacen.slugVisto(MARCA)).toBe('la-ceiba');
    delete errores.ver;
    await avanzar(60_000);
    await botonUnirme();
    menuSigue();
  });

  it.each([
    ['503', errorSimulado(503, 'SERVICIO_OCUPADO')],
    ['429', errorSimulado(429, 'DEMASIADAS_PETICIONES')],
    ['200 ilegible', errorSimulado(200, 'RESPUESTA_INVALIDA')],
  ])('al recargar, un %s también enseña la copia', async (_caso, error) => {
    const { almacen } = almacenArmadoDePrueba();
    await escanear(almacen);
    for (const [, ruta] of RUTAS) {
      await visitar({ almacen, ruta, entrada: { errores: { ver: error } } });
      await seVe(ruta);
    }
  });

  it('el reintento se espacia al fallar: a los 8 s, 16 s después, 32 s después y de ahí cada 60 s', async () => {
    // Como lo manda el servidor: con `Retry-After: 2`, que no puede volverse «cada 2 s».
    const { m } = await conCopiaYFallo(errorSimulado(503, 'SERVICIO_OCUPADO', 'Ocupado.', 2));
    // Se mira 1 s antes y 1 s después de cada una, siempre lo mismo: el reloj también corre con el de verdad, y un
    // margen que se fuera gastando daría rojo en una máquina cargada.
    await avanzar(1_000);
    for (const [espera, van] of [[8_000, 2], [16_000, 3], [32_000, 4], [60_000, 5], [60_000, 6]] as const) {
      await avanzar(espera - 2_000);
      expect(lecturas(m)).toBe(van - 1);
      await avanzar(2_000);
      expect(lecturas(m)).toBe(van);
    }
  });

  it('los teléfonos de un local no preguntan a la vez: la espera se mueve ±20 % (con la suerte en 0, a los 6.4 s)', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const { m } = await conCopiaYFallo(errorSimulado(503, 'SERVICIO_OCUPADO'));
    await avanzar(6_500);
    expect(lecturas(m)).toBe(2);
  });

  it('respeta `Retry-After`: no vuelve a preguntar antes de lo que pide el servidor', async () => {
    const { m } = await conCopiaYFallo(errorSimulado(429, 'DEMASIADAS_PETICIONES', 'Espera.', 120));
    await avanzar(8_100);
    expect(lecturas(m)).toBe(2);
    await avanzar(119_000);
    expect(lecturas(m)).toBe(2);
    await avanzar(14_000); // el azar sólo lo alarga (aquí, 10 %)
    expect(lecturas(m)).toBe(3);
  });

  it('al recargar, tampoco se adelanta al `Retry-After` del fallo que abrió la copia', async () => {
    const { almacen } = almacenArmadoDePrueba();
    await escanear(almacen);
    const m = await visitar({ almacen, preparar: ({ entrada }) => entrada.fallarUnaVez('ver', errorSimulado(429, 'DEMASIADAS_PETICIONES', 'Espera.', 30)) });
    await tituloDelMenu();
    await avanzar(29_000);
    expect(lecturas(m)).toBe(1);
    await avanzar(5_000);
    await botonUnirme();
    expect(lecturas(m)).toBe(2);
  });

  it.each([
    ['sin red', errorSimulado(0, 'SIN_RED'), 'Perdimos la conexión un momento. Seguimos intentando.'],
    ['el servidor con problemas', errorSimulado(503, 'SERVICIO_OCUPADO'), 'Estamos teniendo un problema de nuestro lado. Seguimos intentando.'],
  ])('si sólo falla la mesa (%s) y el menú llega fresco, se avisa, también mientras se reintenta', async (_caso, error, texto) => {
    const { almacen } = almacenArmadoDePrueba();
    await escanear(almacen);
    const m = await visitar({ almacen, entrada: { errores: { ver: error } } });
    await tituloDelMenu();
    expect(avisos()).toContain(texto);
    const soltar = m.entrada.retener('ver');
    await avanzar(8_100);
    expect(lecturas(m)).toBe(2);
    expect(avisos()).toContain(texto);
    await act(async () => soltar());
  });

  it.each([
    ['503', errorSimulado(503, 'SERVICIO_OCUPADO')],
    ['sin red', errorSimulado(0, 'SIN_RED')],
  ])('si fallan a la vez la mesa y el menú (%s), al recuperarse salen «Unirme» y el menú: se pide una vez más, no dos', async (_caso, delMenu) => {
    const { almacen } = almacenArmadoDePrueba();
    await escanear(almacen);
    let soltar = () => {};
    const m = await visitar({
      almacen,
      preparar: ({ entrada }) => {
        soltar = entrada.retener('ver');
        entrada.fallarUnaVez('ver', errorSimulado(0, 'SIN_RED'));
      },
    });
    m.menu.fallarUnaVez(delMenu);
    await act(async () => soltar());
    await screen.findByRole('button', { name: /intentar/i });
    menuNoSeVe();
    await avanzar(20_000);
    await botonUnirme();
    menuSigue();
    expect(m.menu.llamadas).toHaveLength(2);
  });

  /** El primer `ver` se retiene para que el menú pueda fallar `veces` antes (se pide en cuanto la entrada falla). */
  async function conMenuQueFalla(veces: number, errorDeVer: ReturnType<typeof errorSimulado> | null, ruta?: string) {
    const { almacen } = almacenArmadoDePrueba();
    await escanear(almacen);
    let soltar = () => {};
    const m = await visitar({
      almacen,
      ruta,
      preparar: ({ entrada }) => {
        soltar = entrada.retener('ver');
        if (errorDeVer) entrada.fallarUnaVez('ver', errorDeVer);
      },
    });
    const fallarMenu = () => {
      for (let i = 0; i < veces; i += 1) m.menu.fallarUnaVez(errorSimulado(503, 'SERVICIO_OCUPADO'));
    };
    return { m, soltar: () => act(async () => soltar()), fallarMenu };
  }

  it('si el menú sigue fallando al recuperarse la mesa, no se pide en bucle: lo demás es el reintento espaciado', async () => {
    const { m, soltar, fallarMenu } = await conMenuQueFalla(20, errorSimulado(0, 'SIN_RED'));
    fallarMenu();
    await soltar();
    await screen.findByRole('button', { name: /intentar/i });
    // A los 8 s coinciden el reintento del menú (T-4.105) y el que pide la mesa al recuperarse.
    await avanzar(15_000);
    await botonUnirme();
    expect(m.menu.llamadas).toHaveLength(3);
    // Y de ahí, a los 16 y a los 32 s.
    await avanzar(25_000);
    expect(m.menu.llamadas).toHaveLength(5);
  });

  // @ac AC-47.3
  it('con un platillo ya a la vista, pedir otra vez el menú al recuperarse la mesa no lo desmonta: olvidaría los alérgenos que ya dijo (T-4.91)', async () => {
    const { m, soltar, fallarMenu } = await conMenuQueFalla(1, errorSimulado(0, 'SIN_RED'), RUTAS[2][1]);
    fallarMenu();
    await soltar();
    const platillo = await seVe(RUTAS[2][1]);
    const soltarMenu = m.menu.retener();
    await avanzar(15_000);
    expect(lecturas(m)).toBe(2); // la mesa ya contestó
    expect(m.menu.llamadas.length).toBeGreaterThan(1); // y el menú viene en camino
    expect(platillo).toBeInTheDocument();
    await act(async () => soltarMenu());
    await avanzar(0);
    expect(platillo).toBeInTheDocument();
  });

  it('con red y sin haber pasado por la copia, el menú que falló por el servidor se vuelve a pedir solo (T-4.105)', async () => {
    const { almacen } = almacenArmadoDePrueba();
    let soltar = () => {};
    const m = await visitar({ almacen, preparar: ({ entrada }) => (soltar = entrada.retener('ver')) });
    m.menu.fallarUnaVez(errorSimulado(503, 'SERVICIO_OCUPADO'));
    await act(async () => soltar());
    await screen.findByRole('button', { name: /intentar/i });
    await avanzar(6_000);
    expect(m.menu.llamadas).toHaveLength(1);
    await avanzar(3_000);
    await tituloDelMenu();
    await avanzar(10_000);
    expect(m.menu.llamadas).toHaveLength(2);
  });

  it('unido, sin red y vuelve la red: agregar sí agrega, aparece «Mi orden» y ya no se vuelve a preguntar', async () => {
    const { almacen } = almacenArmadoDePrueba();
    const primera = await visitar({ almacen });
    await unirseConCifras(primera);
    conRed(false);
    const m = await visitar({
      almacen,
      ruta: RUTAS[2][1],
      sims: { entrada: primera.entrada, orden: primera.orden },
      preparar: ({ entrada }) => entrada.fallarUnaVez('ver', errorSimulado(0, 'SIN_RED')),
    });
    await seVe(RUTAS[2][1]);
    await vuelveLaRed();
    await avanzar(100);
    await m.u.click(screen.getByRole('button', { name: /^Agregar · / }));
    await screen.findByText('Agregado a tu orden');
    await m.u.click(screen.getByRole('button', { name: /^Volver/ }));
    await screen.findByRole('button', { name: /^Mi orden/ });
    const antes = lecturas(m);
    await avanzar(120_000);
    expect(lecturas(m)).toBe(antes);
  });
});

describe('«Agregar» no finge: sólo dice «Agregado» cuando de verdad se guardó', () => {
  it.each([
    ['la mesa está completa', errorSimulado(409, 'SESION_LLENA'), 'Esta mesa ya está completa. Pide al mesero que te ayude a sumarte.'],
    ['la mesa está cerrando su cuenta', errorSimulado(409, 'MESA_CERRANDO_CUENTA'), 'Esta mesa está cerrando su cuenta y no se puede agregar. Habla con tu mesero.'],
  ])('en el menú de consulta, cuando %s, dice por qué no', async (_caso, error, texto) => {
    const { almacen } = almacenArmadoDePrueba();
    const conLugar = new ErrorApi(error.estado, error.codigo, error.message, { restaurante: { nombre: 'La Ceiba', slug: 'la-ceiba' } }, 'req-simulado', null);
    const m = await visitar({ almacen, ruta: RUTAS[2][1], entrada: { errores: { ver: conLugar } } });
    await m.u.click(await screen.findByRole('button', { name: /^Agregar · / }));
    expect(await screen.findByRole('alert')).toHaveTextContent(texto);
    expect(screen.queryByText('Agregado a tu orden')).not.toBeInTheDocument();
    expect(almacen.leerCualquiera()).toBeNull();
  });

  it('en la copia con el servidor con problemas no dice «Sin conexión»', async () => {
    const { almacen } = almacenArmadoDePrueba();
    await escanear(almacen);
    const m = await visitar({ almacen, ruta: RUTAS[2][1], entrada: { errores: { ver: errorSimulado(503, 'SERVICIO_OCUPADO') } } });
    await m.u.click(await screen.findByRole('button', { name: /^Agregar · / }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Estamos teniendo un problema. Podrás agregarlo cuando respondamos.');
    expect(screen.queryByText('Agregado a tu orden')).not.toBeInTheDocument();
  });
});

describe('quien ya se unió y vuelve a escanear sin red (AC-42.1)', () => {
  async function unido(almacen: AlmacenArmado) {
    const m = await visitar({ almacen });
    await unirseConCifras(m);
    return m;
  }

  it.each(RUTAS)('%s enseña la copia del menú', async (_nombre, ruta) => {
    const { almacen } = almacenArmadoDePrueba();
    await unido(almacen);
    await visitar({ almacen, ruta, entrada: sinRed() });
    await seVe(ruta);
    expect(screen.queryByRole('heading', { name: 'Sin conexión' })).not.toBeInTheDocument();
  });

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

  // @ac AC-28.2
  it('si la mesa se cierra estando unido (lo dice la línea), después sin red sale «Sin conexión»', async () => {
    const { almacen } = almacenArmadoDePrueba();
    const m = await visitar({ almacen, entrada: { linea: { modo: 'normal' } } });
    await unirseConCifras(m);
    await act(async () => m.entrada.cerrar());
    await screen.findByRole('heading', { name: /La mesa se cerró/ });
    await visitar({ almacen, entrada: sinRed() });
    await pantallaSinConexion();
    menuNoSeVe();
  });

  it.each([
    [410, 'SESION_CERRADA'],
    [403, 'FUERA_DE_LA_MESA'],
  ])('un %i de una mesa no olvida la que se acaba de escanear en otra pestaña', async (estado, codigo) => {
    const { almacen } = almacenArmadoDePrueba();
    almacen.marcarVisto('la-ceiba', OTRA_MARCA);
    await visitar({ almacen, entrada: { errores: { ver: errorSimulado(estado, codigo) } } });
    await screen.findByRole('button', { name: /./ }).catch(() => null);
    await avanzar(0);
    expect(almacen.slugVisto(OTRA_MARCA)).toBe('la-ceiba');
  });

  it.each([
    ['un 503', errorSimulado(503, 'SERVICIO_OCUPADO')],
    ['un 500', errorSimulado(500, 'ERROR_INTERNO')],
    ['un 429', errorSimulado(429, 'DEMASIADAS_PETICIONES')],
    ['un 404 que no es el de la mesa', errorSimulado(404, 'RUTA_NO_ENCONTRADA')],
    ['la mesa completa', errorSimulado(409, 'SESION_LLENA')],
    ['la mesa cerrando su cuenta', errorSimulado(409, 'MESA_CERRANDO_CUENTA')],
    ['estar ya en otra mesa', errorSimulado(409, 'YA_EN_OTRA_MESA')],
  ])('%s no olvida la mesa', async (_caso, error) => {
    const { almacen } = almacenArmadoDePrueba();
    await escanear(almacen);
    const m = await visitar({ almacen, entrada: { errores: { ver: error } } });
    await avanzar(0);
    expect(lecturas(m)).toBe(1);
    expect(almacen.slugVisto(MARCA)).toBe('la-ceiba');
  });
});

describe('en `/m/mesa` sólo se olvida la mesa de la propia sesión (T-4.36)', () => {
  /** Se une por el QR de la mesa y vuelve por `/m/mesa`, con el pase; después la mesa se cierra. */
  async function cerradaEnElPase(alterar: () => void) {
    const almacen = crearAlmacenArmado(() => window.localStorage);
    const primera = await visitar({ almacen, entrada: { linea: { modo: 'normal' } } });
    await unirseConCifras(primera);
    alterar();
    cleanup();
    const m = await montarMesa('/m/mesa', { almacenArmado: almacen, pase: { restaurante: { nombre: 'La Ceiba', slug: 'la-ceiba' } }, sims: { entrada: primera.entrada, orden: primera.orden } });
    await act(async () => m.entrada.cerrar());
    await screen.findByRole('heading', { name: /La mesa se cerró/ });
    return almacen;
  }

  it('la de su sesión se olvida', async () => {
    const almacen = await cerradaEnElPase(() => undefined);
    expect(almacen.slugVisto(MARCA)).toBeNull();
  });

  it.each([
    ['el espejo es de otra sesión', () => window.localStorage.setItem('carta:invitado:v1', JSON.stringify({ miembro: 'm-9', sesion: 's-9', slug: 'la-ceiba', mesa: MARCA }))],
    ['el espejo no dice qué mesa es', () => window.localStorage.setItem('carta:invitado:v1', JSON.stringify({ miembro: 'm-9', sesion: 's-9' }))],
  ])('si %s, no se borra nada', async (_caso, alterar) => {
    const almacen = await cerradaEnElPase(alterar);
    expect(almacen.slugVisto(MARCA)).toBe('la-ceiba');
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
    await m.u.click(within(await paginaAbierta(MI_MESA)).getByRole('button', { name: 'Mis ajustes' }));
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
  it('ni al escanear, ni al armar, ni al unirse con las cifras queda el código de la mesa ni las cifras', async () => {
    const almacen = crearAlmacenArmado(); // el de verdad, en `localStorage`
    const limpio = () => {
      const guardado = todoLoGuardado();
      for (const prohibido of [CODIGO_SEMILLA, CIFRAS]) expect(guardado).not.toContain(prohibido);
      return guardado;
    };
    await escanear(almacen);
    expect(limpio()).toContain(MARCA);
    const m = await visitar({ almacen, ruta: RUTAS[2][1] });
    await m.u.click(await screen.findByRole('button', { name: /^Agregar · / }));
    await screen.findByText('Agregado a tu orden');
    expect(limpio()).toContain(PLATILLO_A);
    await unirseConCifras(await visitar({ almacen, ruta: RUTAS[1][1] }));
    expect(limpio()).toContain('carta:invitado:v1');
    await visitar({ almacen, entrada: sinRed() });
    await tituloDelMenu();
    limpio();
  });
});
