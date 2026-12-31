/**
 * T-4.145: de qué restaurante es la mesa lo dice el servidor. Mientras conteste, ninguna pestaña vieja enseña la carta de un
 * restaurante (con sus alérgenos) bajo la mesa de otro. Se entra por donde entra la persona, como en
 * `recargar-en-la-mesa.test.tsx`: el área real, el historial del navegador y el espejo de verdad. Allá el servidor es el de
 * antes, que no manda el restaurante; aquí es el de ahora.
 */
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { validador } from '../../admin/gestion/utilesContrato';
import { CODIGO_SEMILLA, crearServicioEntradaSimulado, errorSimulado, type OpcionesEntradaSimulado } from '../../mocks/servicioEntradaSimulado';
import { crearMenuSemilla } from '../../mocks/servicioMenuComensalSimulado';
import { crearServicioOrdenSimulado } from '../../mocks/servicioOrdenSimulado';
import { ErrorApi } from '../../compartido/http';
import AreaComensal from '../Area';
import { soltarLlaveDelEnlace } from '../llave/enlace';
import type { PantallaLlave } from '../llave/PantallaLlave';
import { CIFRAS, SECRETO } from '../llave/utilesPrueba';
import type { MenuPublico } from '../menu/servicioMenu';
import { useControladorMenu } from '../menu/useControladorMenu';
import { AZAR_DEL_REINTENTO_SOLO, REINTENTO_SOLO_MS } from '../menu/useReintentoSolo';
import { almacenEnMemoria, analiticaFalsa } from '../menu/utilesPrueba';
import type { MiOrden } from '../orden/servicioOrden';
import { abrirCantidadYNota, avanzar, CONFIRMAR } from '../orden/utilesPrueba';
import type { SesionMesa } from '../SesionMesa';
import { ESPERA_TRAS_CAMBIAR_MS } from './CambioDeMesa';
import { marcaDeMesa } from './espejo';
import { VERSION_DE_NINGUNA, type EntrarRespuesta, type ServicioEntrada, type SesionEstado } from './servicio';
import { hayPagina, MI_MESA, paginaAbierta } from '../mesa/utilesPrueba';

const simulados = vi.hoisted(() => ({ mesa: {} as Record<string, unknown>, llave: {} as Record<string, unknown> }));
vi.mock('../SesionMesa', async (original) => {
  const real = await original<{ SesionMesa: typeof SesionMesa }>();
  return { SesionMesa: (props: ComponentProps<typeof SesionMesa>) => <real.SesionMesa {...props} {...simulados.mesa} /> };
});
vi.mock('../llave/PantallaLlave', async (original) => {
  const real = await original<{ PantallaLlave: typeof PantallaLlave }>();
  return { PantallaLlave: (props: ComponentProps<typeof PantallaLlave>) => <real.PantallaLlave {...props} {...simulados.llave} /> };
});

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  soltarLlaveDelEnlace();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.restoreAllMocks();
  soltarLlaveDelEnlace();
  vi.useRealTimers();
  window.history.replaceState(null, '', '/');
});

// ---------------------------------------------------------------------------------------------------------------------
// El otro restaurante (A), donde este teléfono estuvo antes, y la mesa de ahora (B: «La Ceiba», mesa 7)
// ---------------------------------------------------------------------------------------------------------------------

const PLATILLO_DE_A = '00000000-0000-4000-8000-0000000aaaa1';
const SESION_DE_A = '00000000-0000-4000-8000-00000000beef';
const ESPEJO = 'carta:invitado:v1';

function menuDeA(): MenuPublico {
  const menu = crearMenuSemilla();
  const [categoria] = menu.categorias;
  const [platillo] = categoria!.platillos;
  return {
    restaurante: { nombre: 'Otra casa', slug: 'otra-casa', logo_url: null, tema: 'vino' },
    categorias: [{ ...categoria!, nombre: 'De Otra casa', platillos: [{ ...platillo!, id: PLATILLO_DE_A, nombre: 'Pozole de Otra casa', alergenos: ['cacahuate'], destacado: false }] }],
    destacados: [],
    actualizado_en: menu.actualizado_en,
  };
}

/** Lo que dejó en el historial la entrada de aquel día. */
const entradaDeA: EntrarRespuesta = {
  sesion: {
    id: SESION_DE_A,
    estado: 'activa',
    mesa: { numero: 3, capacidad: 4 },
    restaurante: { id: '00000000-0000-4000-8000-0000000a0099', nombre: 'Otra casa', slug: 'otra-casa', logo_url: null, tema: 'vino' },
  },
  miembro: { id: '00000000-0000-4000-8000-00000000cafe', alias: 'Antes', color_avatar: '#4F1728', rol: 'miembro' },
};

function servidores(opciones: OpcionesEntradaSimulado = {}) {
  const entrada = crearServicioEntradaSimulado({ modo: 'llave', linea: { modo: 'normal' }, ...opciones });
  entrada.darLlave({ cifras: CIFRAS, secreto: SECRETO, cupo: 4 });
  const cartas: Record<string, MenuPublico> = { 'la-ceiba': crearMenuSemilla(), 'otra-casa': menuDeA() };
  const pedidas: string[] = [];
  let retenida: { slug: string; promesa: Promise<void> } | null = null;
  const menu = {
    async menu(slug: string, signal?: AbortSignal) {
      pedidas.push(slug);
      if (retenida?.slug === slug) await retenida.promesa;
      if (signal?.aborted) throw new DOMException('cancelado', 'AbortError');
      if (!cartas[slug]) throw errorSimulado(404, 'RESTAURANTE_NO_ENCONTRADO');
      return structuredClone(cartas[slug]);
    },
  };
  return {
    entrada,
    menu,
    cartas,
    pedidas,
    /** La carta de ese restaurante no llega hasta llamar a lo que devuelve. */
    retenerCarta(slug: string) {
      let soltar!: () => void;
      retenida = { slug, promesa: new Promise<void>((r) => (soltar = r)) };
      return () => {
        retenida = null;
        soltar();
      };
    },
  };
}
type Servidores = ReturnType<typeof servidores>;

function conectar({ entrada, menu }: Servidores, servicio: ServicioEntrada = entrada.servicio) {
  simulados.llave = { servicio };
  simulados.mesa = { servicio, servicioMenu: menu, servicioOrden: crearServicioOrdenSimulado().servicio, analitica: analiticaFalsa().analitica };
}

/** La mesa con ese servicio y un platillo ya en la orden. */
async function conUnPlatillo(s: Servidores, servicio: ServicioEntrada) {
  const orden = crearServicioOrdenSimulado({ alCambiar: (o) => s.entrada.fijarMiOrden(o) });
  conectar(s, servicio);
  simulados.mesa.servicioOrden = orden.servicio;
  await act(async () => void (await orden.servicio.agregar('00000000-0000-4000-8000-000000001001', 1, null)));
  return orden;
}

/** La cookie de este teléfono, que es de la mesa de ahora o de aquélla (`deA`): lo que contesta el servidor sale de ella. */
function conCookie(s: Servidores, deA: boolean) {
  let enA = deA;
  const servicio: ServicioEntrada = {
    ...s.entrada.servicio,
    async estado(...argumentos) {
      const suya = enA; // la que viaja con la petición
      const r = await s.entrada.servicio.estado(suya ? null : argumentos[0], argumentos[1], argumentos[2]);
      if (!suya || r.sinCambios) return r;
      return { sinCambios: false, etag: '"a"', estado: { ...r.estado, id: SESION_DE_A, mesa: entradaDeA.sesion.mesa, restaurante: entradaDeA.sesion.restaurante } };
    },
    // El simulador es uno solo y su sesión es la de ahora: con la cookie de aquélla, la mesa que se ve sí es la del pase (AC-34.7).
    salir: (como) => s.entrada.servicio.salir(enA && como?.sesion === SESION_DE_A ? undefined : como),
  };
  return {
    servicio,
    /** La persona se cambia de mesa en otra pestaña. */
    cambiar: () => void (enA = !enA),
    avisar: () => act(async () => s.entrada.cambiarRestaurante({})),
  };
}

const ESPEJO_DE_A = { miembro: entradaDeA.miembro.id, sesion: SESION_DE_A, slug: 'otra-casa' };

/** Una pestaña abierta en la otra casa, con todo en orden: su cookie, su espejo y su línea son de aquella mesa. */
async function pestanaVivaEnA(s: Servidores, usr: object = { entrada: entradaDeA }, ruta = '/m/mesa/menu') {
  const cookie = conCookie(s, true);
  simulados.mesa.servicio = cookie.servicio;
  window.localStorage.setItem(ESPEJO, JSON.stringify(ESPEJO_DE_A));
  abrirPestana(usr, ruta);
  await screen.findByRole('heading', { name: 'Pozole de Otra casa' });
  await avanzar(100);
  return cookie;
}

/** De segundo en segundo: de un salto, lo que React hace entre dos temporizadores no llega a correr. */
async function pasan(segundos: number) {
  for (let i = 0; i < segundos; i += 1) await avanzar(1_000);
}

/** Sin respuesta del servidor no se enseña ninguna carta: ni un platillo, ni un precio, ni un alérgeno. */
function sinNingunaCarta() {
  expect(document.body.textContent).not.toMatch(/Pozole|Guacamole|cacahuate|Contiene|\$\d/i);
  expect(algoDeA()).toEqual([]);
}

/** Si algo de la otra casa llega a la pantalla, aunque sea un instante. */
function vigilarA() {
  const visto: string[] = [];
  const mirar = () => {
    const texto = document.body.textContent ?? '';
    if (/Otra casa|Mesa 3/.test(texto)) visto.push(texto.slice(0, 80));
  };
  const observador = new MutationObserver(mirar);
  observador.observe(document.body, { childList: true, subtree: true, characterData: true });
  return () => {
    mirar();
    observador.disconnect();
    return visto;
  };
}

function abrirLaPagina() {
  return render(
    <BrowserRouter>
      <Routes>
        <Route path="/m/:codigo/*" element={<AreaComensal />} />
      </Routes>
    </BrowserRouter>,
  );
}

/** Recargar una pestaña de `/m/mesa…` cuyo historial trae `usr`. */
function abrirPestana(usr: unknown, ruta = '/m/mesa') {
  cleanup();
  window.history.replaceState(usr === null ? null : { usr, key: 'vieja', idx: 0 }, '', ruta);
  return abrirLaPagina();
}

async function entrarConElQrDelMesero(s: Servidores) {
  conectar(s);
  const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  window.history.replaceState(null, '', `/m/llave#${SECRETO}`);
  abrirLaPagina();
  await u.click(await screen.findByRole('button', { name: 'Unirme a la mesa' }));
  await bienvenida();
  return u;
}

type Persona = Awaited<ReturnType<typeof entrarConElQrDelMesero>>;

async function salirDeLaMesa(u: Persona) {
  await u.click(await enLaMesa());
  await u.click(within(await paginaAbierta(MI_MESA)).getByRole('button', { name: 'Mis ajustes' }));
  await u.click(await screen.findByRole('button', { name: 'Salir de la mesa' }));
  await u.click(screen.getByRole('button', { name: 'Sí, salir de la mesa' }));
  await screen.findByRole('heading', { name: 'Saliste de la mesa' });
}

/** Recién cambiada de mesa la pantalla no responde a un toque, que iba a la de antes (AC-34.7). */
const pasoElFreno = () => avanzar(ESPERA_TRAS_CAMBIAR_MS);
const enLaMesa = () => screen.findByRole('button', { name: /^Mi orden/ });
const bienvenida = () => screen.findByRole('heading', { name: 'Estás en la mesa 7' });
const cartaDeLaCeiba = () => screen.findByRole('heading', { name: 'La Ceiba', level: 1 });
const marca = () => document.querySelector('.marca')!;
const lugarVencido = () => screen.queryByRole('heading', { name: 'Tu lugar en la mesa venció' });
const algoDeA = () => screen.queryAllByText(/Otra casa/);
const espejo = () => JSON.parse(window.localStorage.getItem(ESPEJO) ?? 'null') as Record<string, unknown> | null;

/** La mesa de ahora, entera: su número, su carta y lo guardado; de la otra casa no queda nada. */
async function enLaCeiba() {
  await enLaMesa();
  await cartaDeLaCeiba();
  expect(screen.getByText('Mesa 7')).toBeInTheDocument();
  expect(screen.getAllByText('Guacamole de la casa').length).toBeGreaterThan(0);
  expect(algoDeA()).toEqual([]);
  expect(lugarVencido()).toBeNull();
}

describe('ninguna pestaña vieja enseña la carta de otro restaurante bajo esta mesa (AC-01.4)', () => {
  // @ac AC-01.4
  it('las dos pestañas viejas, en ese orden, y después la buena', async () => {
    const s = servidores();
    await entrarConElQrDelMesero(s);
    const deEstaMesa = espejo();
    /** Lo que queda en pantalla: qué carta, bajo qué mesa, y lo guardado. */
    const loQueSeVe = async () => {
      await avanzar(100);
      const carta = screen.getByRole('heading', { level: 1 }).textContent;
      return [carta, screen.queryByText(/^Mesa \d+$/)?.textContent, espejo()?.slug, algoDeA().length > 0 ? 'con algo de la otra' : 'sin nada de la otra'].join(' · ');
    };
    const visto: string[] = [];
    // La que lleva en el historial la entrada de aquel día; la que llegó por «Seguir en la mesa N»; y la de su mesa.
    for (const usr of [{ entrada: entradaDeA }, { restaurante: { nombre: 'Otra casa', slug: 'otra-casa' } }, null]) {
      abrirPestana(usr, '/m/mesa/menu');
      visto.push(await loQueSeVe());
    }
    const buena = 'La Ceiba · Mesa 7 · la-ceiba · sin nada de la otra';
    expect(visto).toEqual([buena, buena, buena]);
    expect(espejo()).toEqual(deEstaMesa);
    // Es su lugar de antes, no uno nuevo.
    expect(s.entrada.llamadas.filter((l) => l.metodo === 'unirse')).toHaveLength(1);
  });

  // @ac AC-01.4
  it('la carta que ya se veía en una pestaña abierta se quita en cuanto el servidor contesta, sin esperar a la de esta mesa', async () => {
    const s = servidores();
    await entrarConElQrDelMesero(s);
    const cookie = await pestanaVivaEnA(s, { entrada: entradaDeA, noSubieron: ['Flan de Otra casa'], notaLarga: ['Atole de Otra casa'] });
    const contestar = s.entrada.retener('estado');
    const llegaLaCarta = s.retenerCarta('la-ceiba');
    cookie.cambiar();
    await cookie.avisar();
    // De verdad se veía: su platillo, su número de mesa y lo que se dijo de aquella orden.
    expect(screen.getByText('Pozole de Otra casa')).toBeInTheDocument();
    expect(screen.getByText('Mesa 3')).toBeInTheDocument();
    expect(screen.getByText(/Flan de Otra casa/)).toBeInTheDocument();
    expect(espejo()).toMatchObject({ slug: 'otra-casa' });

    const subir = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    await act(async () => contestar());
    expect(subir).toHaveBeenCalledWith(0, 0); // otra carta empieza por arriba
    subir.mockRestore();
    expect(algoDeA()).toEqual([]);
    expect(screen.queryByText('Mesa 3')).toBeNull();
    expect(screen.queryByText('Guacamole de la casa')).toBeNull(); // la de esta mesa sigue en camino
    expect(lugarVencido()).toBeNull();
    expect(espejo()).toMatchObject({ slug: 'la-ceiba', miembro: s.entrada.yo() });

    await act(async () => llegaLaCarta());
    await enLaCeiba();
    // Y no vuelve: ni al recargar ni en el historial queda nada de aquel día.
    expect(window.history.state?.usr ?? null).toBeNull();
    cleanup();
    abrirLaPagina();
    await enLaCeiba();
  });

  // @ac AC-01.4
  it('sustituye la página del historial: «atrás» no regresa a la de la otra casa', async () => {
    const s = servidores();
    await entrarConElQrDelMesero(s);
    const cookie = await pestanaVivaEnA(s, { entrada: entradaDeA }, `/m/mesa/platillo/${PLATILLO_DE_A}`);
    const paginas = window.history.length;
    const apila = vi.spyOn(window.history, 'pushState');
    cookie.cambiar();
    await cookie.avisar();
    await enLaCeiba();
    expect(window.location.pathname).toBe('/m/mesa/menu');
    expect(apila).not.toHaveBeenCalled();
    expect(window.history.length).toBe(paginas);
  });

  // @ac AC-01.4
  it('con un platillo de la otra casa abierto, se cierra y queda la carta de esta mesa', async () => {
    const s = servidores();
    await entrarConElQrDelMesero(s);
    const cookie = await pestanaVivaEnA(s, { entrada: entradaDeA }, `/m/mesa/platillo/${PLATILLO_DE_A}`);
    cookie.cambiar();
    await cookie.avisar();
    await avanzar(100);
    expect(algoDeA()).toEqual([]);
    await enLaCeiba();
    expect(window.location.pathname).toBe('/m/mesa/menu');
  });

  // @ac AC-01.4
  it('ni la orden que se armaba ni la página abierta pasan a esta mesa', async () => {
    const s = servidores();
    const u = await entrarConElQrDelMesero(s);
    const deA: MiOrden = {
      id: '00000000-0000-4000-8000-0000000d00aa',
      estado: 'armando',
      items: [{ id: '00000000-0000-4000-8000-0000000e00aa', platillo_id: PLATILLO_DE_A, nombre: 'Pozole de Otra casa', cantidad: 3, notas: null, precio_unitario: 100, subtotal: 300 }],
      subtotal: 300,
    };
    s.entrada.fijarMiOrden(deA);
    const cookie = await pestanaVivaEnA(s);
    expect(await enLaMesa()).toHaveTextContent('3');
    await u.click(await enLaMesa());
    expect(within(await paginaAbierta(MI_MESA)).getByText('3 × Pozole de Otra casa')).toBeInTheDocument();
    s.entrada.fijarMiOrden(null);
    cookie.cambiar();
    await cookie.avisar();
    await avanzar(100);
    expect(hayPagina()).toBeNull();
    await enLaCeiba();
    expect(await enLaMesa()).not.toHaveTextContent('3');
    expect(document.documentElement.style.overflow).toBe(''); // el menú se mueve otra vez
  });
});

describe('la pestaña vieja no borra lo de la mesa buena (AC-10.3)', () => {
  // @ac AC-10.3
  it('la nota sin mandar sigue ahí al pasar a esta mesa, y lo de la otra se va', async () => {
    const s = servidores();
    const u = await entrarConElQrDelMesero(s);
    await conUnPlatillo(s, s.entrada.servicio);
    const r = await s.entrada.servicio.estado(null);
    const mia = r.sinCambios ? null : r.estado.mi_orden!;
    const clave = `carta:orden:v1:${String(espejo()!.sesion)}`;
    const notas = { [mia!.items[0]!.id]: 'Soy alérgica al cacahuate' };
    window.localStorage.setItem(clave, JSON.stringify({ guardado_en: Date.now(), orden: mia, notas }));
    const deLaOtra = `carta:orden:v1:${SESION_DE_A}`;
    window.localStorage.setItem(deLaOtra, JSON.stringify({ guardado_en: Date.now(), orden: { ...mia, id: '00000000-0000-4000-8000-0000000d00aa' } }));
    const guardadas = () => (JSON.parse(window.localStorage.getItem(clave) ?? '{}') as { notas?: unknown }).notas;

    // Lo guardado y el historial dicen los dos que es la otra mesa: se pinta, y la cookie ya es de ésta.
    window.localStorage.setItem(ESPEJO, JSON.stringify(ESPEJO_DE_A));
    const contestar = s.entrada.retener('estado');
    abrirPestana({ entrada: entradaDeA }, '/m/mesa/menu');
    expect(await screen.findByText('Pozole de Otra casa')).toBeInTheDocument();
    expect(guardadas()).toEqual(notas);
    await act(async () => contestar());
    await enLaCeiba();
    expect(guardadas()).toEqual(notas);
    await pasoElFreno();
    await u.click(await enLaMesa());
    const suMesa = within(await paginaAbierta(MI_MESA));
    expect(suMesa.getByText('«Soy alérgica al cacahuate»')).toBeInTheDocument(); // plegada también se lee
    // Ya contestó: ahora sí se borra lo que quedó de aquella mesa.
    expect(window.localStorage.getItem(deLaOtra)).toBeNull();
  });
});

describe('mientras la carta de esta mesa no llega (AC-01.4)', () => {
  // @ac AC-01.4
  it('con otro restaurante, la de antes no se pinta ni una vez', async () => {
    const s = servidores();
    const pintado: string[] = [];
    const { rerender } = renderHook(
      ({ slug }: { slug: string }) => {
        const { estado } = useControladorMenu({ slug, servicio: s.menu, analitica: analiticaFalsa().analitica, almacen });
        pintado.push(`${slug}: ${estado.fase === 'listo' ? estado.menu.restaurante.slug : estado.fase}`);
      },
      { initialProps: { slug: 'otra-casa' } },
    );
    await avanzar(0);
    expect(pintado.at(-1)).toBe('otra-casa: otra-casa');
    pintado.length = 0;
    rerender({ slug: 'la-ceiba' });
    await avanzar(0);
    expect(new Set(pintado)).toEqual(new Set(['la-ceiba: cargando', 'la-ceiba: la-ceiba']));
  });
  const almacen = almacenEnMemoria().almacen;

  // @ac AC-01.4
  it('si falla, recargar en un platillo de la otra casa no lo enseña: su dirección no dice de quién es', async () => {
    const s = servidores();
    const u = await entrarConElQrDelMesero(s);
    const carta = s.cartas['la-ceiba']!;
    delete s.cartas['la-ceiba'];
    const pedidos: string[] = [];
    const deA = menuDeA().categorias[0]!;
    simulados.mesa.servicioPlatillo = {
      async platillo(id: string) {
        pedidos.push(id);
        return { ...deA.platillos[0]!, categoria_nombre: deA.nombre };
      },
    };
    abrirPestana({ desdeMenu: true }, `/m/mesa/platillo/${PLATILLO_DE_A}`);
    await avanzar(1_000);
    expect(algoDeA()).toEqual([]);
    expect(within(document.querySelector<HTMLElement>('.capa')!).getByRole('heading', { name: 'Este menú ya no está disponible' })).toBeInTheDocument();
    expect(pedidos).toEqual([]);
    // Con la carta de esta mesa ya se sabe: no está en ella, y uno que sí está se abre.
    s.cartas['la-ceiba'] = carta;
    abrirPestana({ desdeMenu: true }, `/m/mesa/platillo/${PLATILLO_DE_A}`);
    expect(await screen.findByRole('heading', { name: 'Este platillo ya no está en el menú' })).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Volver al menú' }));
    expect(pedidos).toEqual([]);
  });
});

/** La capa del platillo ya con el fallo del menú: el esqueleto de antes también tiene su «Volver al menú». */
async function capaConError() {
  return vi.waitFor(() => {
    const capa = within(document.querySelector<HTMLElement>('.capa')!);
    expect(capa.getByRole('heading').textContent).toMatch(/^(Este menú ya no está disponible|Algo salió mal|Sin conexión|Vamos un poco rápido)$/);
    return capa;
  });
}

describe('un platillo con el menú en error tiene por dónde salir (AC-01.4)', () => {
  // @ac AC-01.4
  it.each(
    ([['un 404', () => errorSimulado(404, 'RESTAURANTE_NO_ENCONTRADO')], ['un 500', () => errorSimulado(500, 'ERROR_INTERNO')], ['sin red', () => errorSimulado(0, 'SIN_CONEXION')]] as const).flatMap(([nombre, error]) => [
      [nombre, 'la API de ahora', error, true] as const,
      [nombre, 'la API de antes', error, false] as const,
    ]),
  )('con %s y %s: «Volver al menú» está en la capa, y en el menú está la orden', async (_, __, error, conRestaurante) => {
    const s = servidores({ conRestaurante });
    const u = await entrarConElQrDelMesero(s);
    simulados.mesa.servicioMenu = { menu: () => Promise.reject(error()) };
    abrirPestana(null, `/m/mesa/platillo/${PLATILLO_DE_A}`);
    const capa = await capaConError();
    await u.click(capa.getByRole('button', { name: 'Volver al menú' }));
    expect(window.location.pathname).toBe('/m/mesa/menu');
    expect(document.querySelector('.capa')).toBeNull();
    expect(await enLaMesa()).toBeVisible();
  });
});

describe('y se recupera solo (AC-01.4)', () => {
  // @ac AC-01.4
  it.each([
    ['un 500', () => errorSimulado(500, 'ERROR_INTERNO')],
    ['sin red', () => errorSimulado(0, 'SIN_CONEXION')],
  ])('con %s: la carta vuelve y el platillo de esta mesa sale sin que nadie toque nada', async (_, error) => {
    const s = servidores();
    await entrarConElQrDelMesero(s);
    let falla = true;
    simulados.mesa.servicioMenu = { menu: (slug: string, senal?: AbortSignal) => (falla ? Promise.reject(error()) : s.menu.menu(slug, senal)) };
    simulados.mesa.servicioPlatillo = { platillo: () => Promise.reject(error()) };
    abrirPestana(null, `/m/mesa/platillo/${crearMenuSemilla().categorias[0]!.platillos[0]!.id}`);
    await capaConError();
    falla = false;
    await avanzar(REINTENTO_SOLO_MS * (1 + AZAR_DEL_REINTENTO_SOLO));
    expect(within(document.querySelector<HTMLElement>('.capa')!).getByRole('heading', { name: 'Guacamole de la casa' })).toBeInTheDocument();
  });
});

describe('o con «Reintentar» (AC-01.4)', () => {
  /** El platillo de `/m/mesa` sin carta con qué saber de quién es: cuántas veces se pidió el menú. */
  async function sinCarta(error: () => ReturnType<typeof errorSimulado>) {
    const s = servidores();
    const u = await entrarConElQrDelMesero(s);
    const falla = { ahora: true };
    const menu = vi.fn((slug: string, senal?: AbortSignal) => (falla.ahora ? Promise.reject(error()) : s.menu.menu(slug, senal)));
    simulados.mesa.servicioMenu = { menu };
    abrirPestana(null, `/m/mesa/platillo/${crearMenuSemilla().categorias[0]!.platillos[0]!.id}`);
    return { u, menu, falla, capa: await capaConError() };
  }

  // @ac AC-01.4
  it('el toque pide la carta otra vez y sale el platillo', async () => {
    const { u, menu, falla, capa } = await sinCarta(() => errorSimulado(500, 'ERROR_INTERNO'));
    falla.ahora = false;
    const antes = menu.mock.calls.length;
    await u.click(capa.getByRole('button', { name: 'Reintentar' }));
    await avanzar(0);
    expect(menu.mock.calls.length).toBe(antes + 1);
    expect(within(document.querySelector<HTMLElement>('.capa')!).getByRole('heading', { name: 'Guacamole de la casa' })).toBeInTheDocument();
  });

  // @ac AC-01.4
  it('si el servidor dijo cuánto esperar, el botón cuenta y no deja pedir antes', async () => {
    const { u, menu, capa } = await sinCarta(() => new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'Espera.', {}, 'req-simulado', 40));
    const contando = () => capa.getByRole('button', { name: /^Reintentar \(\d+ s\)$/ });
    const antes = menu.mock.calls.length;
    await u.click(contando());
    for (let s = 0; s < 30; s += 1) await avanzar(1_000); // de uno en uno, como cuenta el botón
    expect(contando()).toBeDisabled();
    expect(menu.mock.calls.length).toBe(antes);
  });
});

describe('el lugar vivo no «venció» por lo que el teléfono guarde (AC-01.4)', () => {
  // @ac AC-01.4
  it.each([
    ['borrado', null],
    ['de otra sesión', { miembro: entradaDeA.miembro.id, sesion: SESION_DE_A, slug: 'otra-casa' }],
    ['de esta sesión, con la dirección de otro restaurante', 'esta'],
  ])('con el espejo %s', async (_, guardado) => {
    const s = servidores();
    await entrarConElQrDelMesero(s);
    const bueno = espejo()!;
    if (guardado === null) window.localStorage.removeItem(ESPEJO);
    else window.localStorage.setItem(ESPEJO, JSON.stringify(guardado === 'esta' ? { ...bueno, slug: 'otra-casa' } : guardado));
    s.pedidas.length = 0;
    abrirPestana(null, '/m/mesa/menu');
    await enLaCeiba();
    expect(s.pedidas).not.toContain('otra-casa');
    expect(espejo()).toEqual(bueno);
  });

  // @ac AC-01.4
  it('y el nombre y el logo no esperan al menú', async () => {
    const s = servidores({ restaurante: { nombre: 'La Ceiba', logo_url: 'https://fotos.carta.example/la-ceiba/logo.png' } });
    await entrarConElQrDelMesero(s);
    s.retenerCarta('la-ceiba');
    abrirPestana(null);
    await bienvenida();
    expect(marca()).toHaveTextContent('La Ceiba');
    expect(marca().querySelector('img')).toHaveAttribute('src', 'https://fotos.carta.example/la-ceiba/logo.png');
  });
});

describe('sin lugar no hay a dónde pasar', () => {
  // @ac AC-01.4
  it.each([
    ['el pase vencido', (s: Servidores) => s.entrada.expirarToken(), 'Tu lugar en la mesa venció'],
    ['la mesa cerrada', (s: Servidores) => s.entrada.cerrar(), 'La mesa se cerró'],
    ['fuera de la mesa', (s: Servidores) => s.entrada.retirar(), 'Ya no estás en la mesa'],
  ])('%s se dice igual en la pestaña vieja', async (_, pasa, titulo) => {
    const s = servidores();
    await entrarConElQrDelMesero(s);
    pasa(s);
    abrirPestana({ entrada: entradaDeA }, '/m/mesa/menu');
    await screen.findByRole('heading', { name: titulo });
    expect(screen.queryByText('Pozole de Otra casa')).toBeNull();
  });
});

describe('una cookie que cambia sin parar (AC-01.4)', () => {
  /** El servidor contesta cada vez una sesión distinta (la de ahora, la de antes, la de ahora…) hasta `parar`. */
  function queSeTurna(s: Servidores) {
    let n = 0;
    let seguir = true;
    const servicio: ServicioEntrada = {
      ...s.entrada.servicio,
      async estado(...argumentos) {
        n += 1;
        const deA = seguir && n % 2 === 0;
        const r = await s.entrada.servicio.estado(deA ? null : argumentos[0], argumentos[1], argumentos[2]);
        if (!deA || r.sinCambios) return r;
        const estado: SesionEstado = { ...r.estado, id: SESION_DE_A, mesa: entradaDeA.sesion.mesa, restaurante: entradaDeA.sesion.restaurante };
        return { sinCambios: false, estado, etag: `"a-${n}"` };
      },
    };
    return { servicio, lecturas: () => n, parar: () => void (seguir = false) };
  }
  async function hastaElTope(s: Servidores) {
    const u = await entrarConElQrDelMesero(s);
    const turnos = queSeTurna(s);
    conectar(s, turnos.servicio);
    abrirPestana({ entrada: entradaDeA }, '/m/mesa/menu');
    await screen.findByRole('heading', { name: 'No pudimos guardar tu lugar' });
    await pasoElFreno();
    return { u, turnos };
  }

  // @ac AC-01.4
  it('no dejan a una saltando sin fin: lo dice y espera a que la persona toque', async () => {
    const s = servidores();
    const { u, turnos } = await hastaElTope(s);
    expect(algoDeA()).toEqual([]);
    expect(screen.queryByText('Guacamole de la casa')).toBeNull();
    expect(turnos.lecturas()).toBe(7); // al abrir, una por cada uno de los 5 pasos y la que ya no pasa
    await avanzar(120_000);
    expect(turnos.lecturas()).toBe(7);
    // Con un toque se pregunta otra vez cuál es la mesa, antes de pintar ninguna.
    turnos.parar();
    const contestar = s.entrada.retener('estado');
    await u.click(screen.getByRole('button', { name: 'Intentar de nuevo' }));
    await avanzar(0);
    expect(turnos.lecturas()).toBe(8);
    expect(screen.queryByText(/^Mesa \d+$/)).toBeNull();
    await act(async () => contestar());
    await enLaCeiba();
  });

  // @ac AC-01.4
  it.each([
    ['otro toque', (u: Persona) => u.click(screen.getByRole('button', { name: 'Reintentar' }))],
    ['la red que vuelve', async () => void act(() => window.dispatchEvent(new Event('online')))],
  ])('si ese toque falla por la red, %s tampoco pinta una mesa sin preguntar', async (_, reintenta) => {
    const s = servidores();
    const { u, turnos } = await hastaElTope(s);
    turnos.parar();
    s.entrada.fallarUnaVez('estado', errorSimulado(0, 'SIN_CONEXION'));
    await u.click(screen.getByRole('button', { name: 'Intentar de nuevo' }));
    await screen.findByRole('heading', { name: 'Sin conexión' });
    const contestar = s.entrada.retener('estado');
    s.pedidas.length = 0;
    await reintenta(u);
    await avanzar(0);
    expect(screen.queryByText(/^Mesa \d+$/)).toBeNull();
    expect(s.pedidas).toEqual([]);
    await act(async () => contestar());
    await enLaCeiba();
  });

  /** La persona se cambia de mesa en otra pestaña: ésta recibe un aviso y lee la de la cookie. */
  async function pestanaQueSigueALaPersona() {
    const s = servidores();
    await entrarConElQrDelMesero(s);
    const cookie = conCookie(s, false);
    conectar(s, cookie.servicio);
    abrirPestana(null, '/m/mesa/menu');
    await enLaCeiba();
    return async () => {
      cookie.cambiar();
      await cookie.avisar();
      await avanzar(500);
      return screen.queryByText(/^Mesa \d+$/)?.textContent ?? screen.getByRole('heading', { level: 1 }).textContent;
    };
  }

  // @ac AC-01.4
  it('cambiarse de mesa varias veces en un minuto no es eso: la pestaña la sigue', async () => {
    const seCambia = await pestanaQueSigueALaPersona();
    const visto = [];
    for (let i = 0; i < 4; i += 1) visto.push(await seCambia());
    expect(visto).toEqual(['Mesa 3', 'Mesa 7', 'Mesa 3', 'Mesa 7']);
  });

  // Los números van a mano, no con la constante: atados a ella, un tope de un segundo o de un día salía verde.
  // @ac AC-01.4
  it('el quinto paso de un minuto pasa, y el sexto, a los 50 s, ya no', async () => {
    const seCambia = await pestanaQueSigueALaPersona();
    const visto = [];
    for (let i = 0; i < 5; i += 1) visto.push(await seCambia());
    expect(visto).toEqual(['Mesa 3', 'Mesa 7', 'Mesa 3', 'Mesa 7', 'Mesa 3']);
    await pasan(50);
    expect(await seCambia()).toBe('No pudimos guardar tu lugar');
  });

  // @ac AC-01.4
  it.each([
    ['pasado el minuto', () => pasan(61)],
    ['con el reloj del teléfono una hora atrás', async () => void vi.setSystemTime(Date.now() - 3_600_000)],
  ])('%s, vuelve a empezar: otros cinco sí y el sexto no', async (_, pasa) => {
    const seCambia = await pestanaQueSigueALaPersona();
    for (let i = 0; i < 5; i += 1) await seCambia();
    await pasa();
    const visto = [];
    for (let i = 0; i < 6; i += 1) visto.push(await seCambia());
    expect(visto).toEqual(['Mesa 7', 'Mesa 3', 'Mesa 7', 'Mesa 3', 'Mesa 7', 'No pudimos guardar tu lugar']);
  });

  // @ac AC-01.4
  it('y con el toque de la persona también', async () => {
    const seCambia = await pestanaQueSigueALaPersona();
    for (let i = 0; i < 5; i += 1) await seCambia();
    expect(await seCambia()).toBe('No pudimos guardar tu lugar');
    fireEvent.click(screen.getByRole('button', { name: 'Intentar de nuevo' }));
    await enLaCeiba();
    // En el acto, sin que haya pasado el minuto: el toque puso la cuenta a cero, y los cinco están otra vez.
    const visto = [];
    for (let i = 0; i < 6; i += 1) visto.push(await seCambia());
    expect(visto).toEqual(['Mesa 3', 'Mesa 7', 'Mesa 3', 'Mesa 7', 'Mesa 3', 'No pudimos guardar tu lugar']);
  });
});

describe('tras un rechazo, el botón pregunta antes de pintar (AC-01.4)', () => {
  // @ac AC-01.4
  it.each([
    ['la mesa cerrada', (s: Servidores) => s.entrada.cerrar(), 'La mesa se cerró'],
    ['fuera de la mesa', (s: Servidores) => s.entrada.retirar(), 'Ya no estás en la mesa'],
  ])('con %s, «Abrir la mesa de nuevo» no vuelve a enseñar la carta que traía la pestaña', async (_, pasa, titulo) => {
    const s = servidores();
    const u = await entrarConElQrDelMesero(s);
    await pestanaVivaEnA(s);
    await act(async () => pasa(s));
    await screen.findByRole('heading', { name: titulo });
    const contestar = s.entrada.retener('estado');
    await u.click(screen.getByRole('button', { name: 'Abrir la mesa de nuevo' }));
    await avanzar(500);
    expect(algoDeA()).toEqual([]);
    expect(screen.queryByText('Mesa 3')).toBeNull();
    await act(async () => contestar());
    await screen.findByRole('heading', { name: titulo });
  });

  // @ac AC-01.4
  it('se cambió de mesa en otra pestaña y ésta dice que ya no está: el botón abre la de ahora, sin nada de la otra', async () => {
    const s = servidores();
    const u = await entrarConElQrDelMesero(s);
    const cookie = await pestanaVivaEnA(s, { entrada: entradaDeA, noSubieron: ['Flan de Otra casa'] });
    cookie.cambiar();
    await act(async () => s.entrada.lineas.terminar('retirado'));
    await screen.findByRole('heading', { name: 'Ya no estás en la mesa' });
    await avanzar(ESPERA_TRAS_CAMBIAR_MS); // el aviso de lo que no subió se fue con la mesa
    const contestar = s.entrada.retener('estado');
    await u.click(screen.getByRole('button', { name: 'Abrir la mesa de nuevo' }));
    await avanzar(500);
    expect(algoDeA()).toEqual([]);
    await act(async () => contestar());
    await enLaCeiba();
  });
});

describe('el historial no prueba de qué mesa es (AC-01.4)', () => {
  // @ac AC-01.4
  it('volver atrás a una entrada de la otra casa y recargar no la enseña ni un instante', async () => {
    const s = servidores();
    await entrarConElQrDelMesero(s);
    cleanup();
    window.history.replaceState({ usr: { entrada: entradaDeA }, key: 'a0', idx: 0 }, '', '/m/mesa');
    window.history.pushState({ usr: null, key: 'a1', idx: 1 }, '', '/m/mesa/menu');
    window.history.pushState({ usr: { desdeMenu: true }, key: 'a2', idx: 2 }, '', `/m/mesa/platillo/${PLATILLO_DE_A}`);
    const seVio = vigilarA();
    abrirLaPagina();
    await screen.findByRole('heading', { name: 'Este platillo ya no está en el menú' });
    window.history.go(-2);
    await vi.waitFor(() => expect(window.location.pathname).toBe('/m/mesa'));
    expect(window.history.state).toMatchObject({ usr: { entrada: { sesion: { id: SESION_DE_A } } } });
    const contestar = s.entrada.retener('estado');
    cleanup();
    abrirLaPagina();
    await avanzar(500);
    sinNingunaCarta();
    await act(async () => contestar());
    await bienvenida();
    await avanzar(1_000);
    expect(marca()).toHaveTextContent('La Ceiba');
    expect(seVio()).toEqual([]);
  });

  // @ac AC-01.4
  it('con la línea abierta y muda, tampoco: la mesa se pregunta al abrir', async () => {
    const s = servidores({ linea: { modo: 'colgada' } });
    await entrarConElQrDelMesero(s);
    const contestar = s.entrada.retener('estado');
    const seVio = vigilarA();
    abrirPestana({ entrada: entradaDeA }, '/m/mesa/menu');
    await pasan(14);
    sinNingunaCarta();
    await act(async () => contestar());
    await enLaCeiba();
    await pasan(14);
    expect(seVio()).toEqual([]);
  });

  const SIN_RESPUESTA = [
    ['503', errorSimulado(503, 'SERVICIO_OCUPADO'), 'Algo salió mal'],
    ['429', errorSimulado(429, 'DEMASIADAS_PETICIONES'), 'Vamos un poco rápido'],
    ['sin red', errorSimulado(0, 'SIN_CONEXION'), 'Sin conexión'],
  ] as const;
  const conLaEntradaDeA = () => abrirPestana({ entrada: entradaDeA, noSubieron: ['Flan de Otra casa'], notaLarga: ['Atole de Otra casa'] }, '/m/mesa/menu');

  // T-4.156: la copia que sale es la del restaurante que dice el espejo, nunca la del historial, y sin mesa.
  // @ac AC-01.4 AC-42.1
  it.each(SIN_RESPUESTA)('si el servidor no dice cuál es (%s), sale la carta guardada, no la del historial, y lo guardado no cambia', async (_, error) => {
    const s = servidores();
    await entrarConElQrDelMesero(s);
    const bueno = espejo();
    conectar(s, { ...s.entrada.servicio, estado: () => Promise.reject(error) });
    s.pedidas.length = 0;
    const seVio = vigilarA();
    conLaEntradaDeA();
    await cartaDeLaCeiba();
    await pasan(120);
    expect(screen.queryByText(/^Mesa \d+$/)).toBeNull();
    expect(screen.queryByRole('button', { name: /^Mi orden/ })).toBeNull();
    expect(new Set(s.pedidas)).toEqual(new Set(['la-ceiba']));
    expect(seVio()).toEqual([]);
    expect(espejo()).toEqual(bueno);
  });

  // @ac AC-01.4
  it.each(SIN_RESPUESTA)('y sin espejo (%s), se dice, sin ninguna carta', async (_, error, titulo) => {
    const s = servidores();
    await entrarConElQrDelMesero(s);
    window.localStorage.removeItem(ESPEJO);
    conectar(s, { ...s.entrada.servicio, estado: () => Promise.reject(error) });
    const seVio = vigilarA();
    conLaEntradaDeA();
    expect(await screen.findByRole('heading', { name: titulo })).toBeInTheDocument();
    sinNingunaCarta();
    await pasan(120);
    sinNingunaCarta();
    expect(seVio()).toEqual([]);
  });

  // @ac AC-01.4
  it.each([
    ['vacío', () => window.localStorage.removeItem(ESPEJO)],
    ['bloqueado', () => void vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('bloqueado'); })],
  ])('con el espejo %s tampoco se le cree', async (_, dejar) => {
    const s = servidores();
    await entrarConElQrDelMesero(s);
    dejar();
    const seVio = vigilarA();
    abrirPestana({ entrada: entradaDeA }, '/m/mesa');
    await bienvenida();
    expect(seVio()).toEqual([]);
  });

  // @ac AC-01.4
  it('y lo que no subió a aquella orden no se dice en ésta', async () => {
    const s = servidores();
    await entrarConElQrDelMesero(s);
    const seVio = vigilarA();
    abrirPestana({ entrada: entradaDeA, noSubieron: ['Flan de Otra casa'], notaLarga: ['Atole de Otra casa'] }, '/m/mesa/menu');
    await enLaCeiba();
    expect(seVio()).toEqual([]);
  });

  // @ac AC-01.4
  it('la misma persona en otra sesión tampoco basta: valen las dos cosas juntas', async () => {
    const s = servidores();
    await entrarConElQrDelMesero(s);
    const seVio = vigilarA();
    abrirPestana({ entrada: { ...entradaDeA, miembro: { ...entradaDeA.miembro, id: String(espejo()!.miembro) } } }, '/m/mesa/menu');
    await enLaCeiba();
    expect(seVio()).toEqual([]);
  });

  // @ac AC-01.4
  it('quien salió y volvió a entrar a la misma mesa no ve su nombre de antes', async () => {
    const s = servidores();
    await entrarConElQrDelMesero(s);
    const entrada = { ...(window.history.state as { usr: { entrada: EntrarRespuesta } }).usr.entrada };
    const contestar = s.entrada.retener('estado');
    abrirPestana({ entrada: { ...entrada, miembro: { ...entrada.miembro, id: '00000000-0000-4000-8000-00000000cafe', alias: 'Mi nombre de antes' } } });
    await avanzar(500);
    expect(screen.queryByText('Mi nombre de antes')).toBeNull();
    await act(async () => contestar());
    await bienvenida();
  });

  // @ac AC-01.4
  it('la suya sí vale sin preguntar: recargar sin red la deja en su mesa', async () => {
    const s = servidores();
    const u = await entrarConElQrDelMesero(s);
    await u.click(screen.getByRole('button', { name: 'Ver el menú' }));
    await enLaCeiba();
    conectar(s, { ...s.entrada.servicio, estado: () => Promise.reject(errorSimulado(0, 'SIN_CONEXION')) });
    // La página que tiene la entrada es la bienvenida: el menú se abrió después.
    const usr = { entrada: { sesion: { ...entradaDeA.sesion, id: espejo()!.sesion, mesa: { numero: 7, capacidad: 4 }, restaurante: { ...entradaDeA.sesion.restaurante, nombre: 'La Ceiba', slug: 'la-ceiba' } }, miembro: { ...entradaDeA.miembro, id: espejo()!.miembro } } };
    abrirPestana(usr, '/m/mesa/menu');
    await enLaCeiba();
  });

  // @ac AC-01.4
  it('recién entrada tampoco pregunta: la bienvenida sale aunque el servidor tarde en dar el estado', async () => {
    const s = servidores();
    s.entrada.retener('estado');
    await entrarConElQrDelMesero(s);
    expect(marca()).toHaveTextContent('La Ceiba');
  });
});

describe('la pestaña de la mesa anterior no borra lo guardado de la de ahora (AC-01.4)', () => {
  /** Como «Cambiarme a esta mesa»: la pestaña de A sigue abierta mientras otra entra a ésta, y a la de A le llega que ya no está. */
  async function seCambioEnOtraPestana(s: Servidores) {
    await entrarConElQrDelMesero(s);
    const { entrada } = (window.history.state as { usr: { entrada: EntrarRespuesta } }).usr;
    const deEstaMesa = espejo()!;
    const cookie = await pestanaVivaEnA(s);
    cookie.cambiar();
    window.localStorage.setItem(ESPEJO, JSON.stringify(deEstaMesa));
    await act(async () => s.entrada.lineas.terminar('retirado'));
    await screen.findByRole('heading', { name: 'Ya no estás en la mesa' });
    return { entrada, deEstaMesa };
  }

  // @ac AC-01.4
  it('sin red, la de ahora se recarga en su mesa y con su carta', async () => {
    const s = servidores();
    const { entrada, deEstaMesa } = await seCambioEnOtraPestana(s);
    expect(espejo()).toEqual(deEstaMesa);
    conectar(s, { ...s.entrada.servicio, estado: () => Promise.reject(errorSimulado(0, 'SIN_CONEXION')) });
    abrirPestana({ entrada }, '/m/mesa/menu');
    await enLaCeiba();
  });

  // @ac AC-10.1
  it('y con red sigue diciendo lo que no subió a la orden', async () => {
    const s = servidores();
    const { entrada } = await seCambioEnOtraPestana(s);
    abrirPestana({ entrada, noSubieron: ['Flan napolitano'], notaLarga: ['Tostadas de atún'] }, '/m/mesa/menu');
    await enLaCeiba();
    expect(screen.getByText(/No pudimos subir a tu orden: Flan napolitano/)).toBeInTheDocument();
    expect(screen.getByText(/No subimos Tostadas de atún a tu orden/)).toBeInTheDocument();
  });

  // @ac AC-01.4
  it('«Salir» en la de antes tampoco lo borra', async () => {
    const s = servidores();
    const u = await entrarConElQrDelMesero(s);
    const deEstaMesa = espejo()!;
    await pestanaVivaEnA(s);
    window.localStorage.setItem(ESPEJO, JSON.stringify(deEstaMesa));
    await salirDeLaMesa(u);
    expect(espejo()).toEqual(deEstaMesa);
  });

  // @ac AC-01.4
  it.each<[string, (s: Servidores, u: Persona) => Promise<unknown>]>([
    ['ya no está en ella', (s) => act(async () => s.entrada.lineas.terminar('retirado'))],
    ['se cerró', (s) => act(async () => s.entrada.cerrar())],
    ['sale', (_, u) => salirDeLaMesa(u)],
  ])('quien sí pierde su mesa (%s) no la recuerda', async (caso, pierde) => {
    // Al salir, sin línea: su aviso de «retirado» también olvida y taparía que «Salir» no lo hiciera.
    const s = servidores(caso === 'sale' ? { linea: { modo: 'colgada' } } : {});
    const u = await entrarConElQrDelMesero(s);
    await u.click(screen.getByRole('button', { name: 'Ver el menú' }));
    await enLaCeiba();
    expect(espejo()).not.toBeNull();
    await pierde(s, u);
    await screen.findByRole('heading', { name: /^(Ya no estás en la mesa|La mesa se cerró|Saliste de la mesa)$/ });
    expect(espejo()).toBeNull();
  });

  // Sin haber enseñado ninguna, lo que se pregunta es por la cookie: si esa mesa ya no es suya, no hay a quién recordar.
  // @ac AC-01.4
  it('y si la pestaña no llegó a enseñar ninguna, también se olvida', async () => {
    const s = servidores();
    await entrarConElQrDelMesero(s);
    cleanup(); // si no, la olvida aquella pestaña
    s.entrada.retirar();
    expect(espejo()).not.toBeNull();
    abrirPestana(null);
    await screen.findByRole('heading', { name: 'Ya no estás en la mesa' });
    expect(espejo()).toBeNull();
  });
});

describe('un historial mal formado (AC-01.4)', () => {
  // @ac AC-01.4
  it.each<[string, unknown]>([
    ['null', null],
    ['un texto', 'x'],
    ['un objeto vacío', {}],
    ['sin restaurante, con los ids guardados', 'sin restaurante'],
  ])('entrada = %s cuenta como que no hay: se pregunta', async (_, rara) => {
    const s = servidores();
    await entrarConElQrDelMesero(s);
    const { miembro, sesion } = espejo() as { miembro: string; sesion: string };
    const entrada = rara === 'sin restaurante' ? { sesion: { id: sesion, mesa: { numero: 7 } }, miembro: { id: miembro, alias: 'Yo' } } : rara;
    abrirPestana({ entrada, noSubieron: 7 }, '/m/mesa/menu');
    await enLaCeiba();
  });
});

describe('lo que quedó en la cola de la otra mesa no sale (AC-11.3)', () => {
  // @ac AC-11.3
  it('«Quitar» y «Confirmar» seguidos, y la mesa cambia mientras se quita: no se confirma la orden de ésta', async () => {
    const s = servidores();
    const u = await entrarConElQrDelMesero(s);
    const orden = await conUnPlatillo(s, s.entrada.servicio);
    await act(async () => void (await orden.servicio.agregar('00000000-0000-4000-8000-000000001002', 1, null)));
    const cookie = await pestanaVivaEnA(s);
    await u.click(await enLaMesa());
    const hoja = within(await paginaAbierta(MI_MESA));
    const terminaDeQuitar = orden.retener('quitar');
    await u.click(hoja.getAllByRole('button', { name: /^Cantidad y nota de / })[0]!);
    await u.click(hoja.getByRole('button', { name: 'Quitar' }));
    await u.click(hoja.getByRole('button', { name: CONFIRMAR }));
    cookie.cambiar();
    await cookie.avisar();
    await enLaCeiba();
    await act(async () => terminaDeQuitar());
    await avanzar(5_000);
    expect(orden.llamadas.map((l) => l.metodo)).toEqual(['agregar', 'agregar', 'quitar']);
  });
});

describe('la cookie cambia con la pestaña abierta (AC-01.4)', () => {
  // @ac AC-01.4
  it('si lo descubre una acción y no un aviso, también pasa a la mesa de la cookie', async () => {
    const s = servidores();
    const u = await entrarConElQrDelMesero(s);
    const cookie = conCookie(s, false);
    const orden = await conUnPlatillo(s, cookie.servicio);
    abrirPestana(null, '/m/mesa/menu');
    await u.click(await enLaMesa());
    const hoja = await paginaAbierta(MI_MESA);
    cookie.cambiar(); // en otra pestaña: esta línea es de la de antes y no dice nada
    orden.fallarUnaVez('quitar', errorSimulado(404, 'ITEM_NO_ENCONTRADO'));
    await abrirCantidadYNota(u, hoja);
    await u.click(within(hoja).getByRole('button', { name: 'Quitar' }));
    await screen.findByText('Pozole de Otra casa');
    expect(screen.getByText('Mesa 3')).toBeInTheDocument();
    // La carta de la nueva se pinta un instante antes de que la dirección deje de ser la de la página.
    await waitFor(() => expect(hayPagina()).toBeNull());
    expect(screen.queryByText('Guacamole de la casa')).toBeNull();
  });
});

describe('lo que quedó en duda en la otra mesa no llega a ésta (T-4.142)', () => {
  /** En la mesa 7, con «Mi orden» abierta. La mesa no enseña lo que se confirme, y se anotan las lecturas que pide una acción. */
  async function enMiOrden() {
    const s = servidores();
    const u = await entrarConElQrDelMesero(s);
    const cookie = conCookie(s, false);
    const relecturas: string[] = [];
    let alReleer = () => {};
    let laMesaLoEnsena = true;
    const orden = crearServicioOrdenSimulado({ alCambiar: (o) => void (laMesaLoEnsena && s.entrada.fijarMiOrden(o)) });
    await act(async () => void (await orden.servicio.agregar('00000000-0000-4000-8000-000000001001', 1, null)));
    laMesaLoEnsena = false;
    conectar(s, {
      ...cookie.servicio,
      async estado(...argumentos) {
        const r = await cookie.servicio.estado(...argumentos);
        if (argumentos[2] === VERSION_DE_NINGUNA && !r.sinCambios) {
          relecturas.push(r.estado.id);
          alReleer();
        }
        return r;
      },
    });
    simulados.mesa.servicioOrden = orden.servicio;
    abrirPestana(null, '/m/mesa/menu');
    await u.click(await enLaMesa());
    const tocar = async (boton: string | RegExp) => u.click(within(await paginaAbierta(MI_MESA)).getByRole('button', { name: boton }));
    return { s, u, cookie, orden, relecturas, tocar, alReleer: (hacer: () => void) => void (alReleer = hacer) };
  }
  /** Ya en la mesa 3: sin página, sin avisos y, un rato después, sin otra relectura de la de antes. */
  async function enLaMesa3(relecturas: string[]) {
    await screen.findByText('Pozole de Otra casa');
    const hechas = relecturas.length;
    await avanzar(1_000);
    expect(screen.getByText('Mesa 3')).toBeInTheDocument();
    expect(hayPagina()).toBeNull();
    expect(document.body.textContent).not.toMatch(/No sabemos|se deshizo|ya no está|No pudimos/);
    expect(relecturas).toHaveLength(hechas);
  }

  // @ac AC-11.1
  it.each([
    ['la relectura ya es de la otra mesa', async (e: Awaited<ReturnType<typeof enMiOrden>>) => e.cookie.cambiar()],
    [
      'el aviso llega mientras se espera para leer otra vez',
      async (e: Awaited<ReturnType<typeof enMiOrden>>) =>
        e.alReleer(() => {
          e.cookie.cambiar();
          e.s.entrada.cambiarRestaurante({});
        }),
    ],
  ])('confirmar en duda, y %s: ni su aviso ni su clave pasan', async (_caso, cambiar) => {
    const e = await enMiOrden();
    e.orden.perderRespuesta('confirmar');
    await e.tocar(CONFIRMAR);
    await screen.findByText(/no sabemos si tu orden quedó confirmada/i);
    await avanzar(700);
    await cambiar(e);
    await e.tocar(CONFIRMAR);
    await enLaMesa3(e.relecturas);
    expect(e.relecturas).toHaveLength(1);
    // Lo que se confirme aquí es otro intento.
    await e.u.click(await enLaMesa());
    expect(within(await paginaAbierta(MI_MESA)).queryByRole('alert')).toBeNull();
    await e.tocar(CONFIRMAR);
    const claves = e.orden.llamadas.filter((l) => l.metodo === 'confirmar').map((l) => l.argumentos[0]);
    expect(claves).toHaveLength(3);
    expect(claves[1]).toBe(claves[0]);
    expect(claves[2]).not.toBe(claves[0]);
  });
});

describe('un cambio del dueño con la mesa abierta (AC-04.4)', () => {
  // @ac AC-04.4
  it('el nombre y el logo nuevos salen en la bienvenida con el aviso, sin esperar al menú', async () => {
    const s = servidores();
    await entrarConElQrDelMesero(s);
    await act(async () => s.entrada.cambiarRestaurante({ nombre: 'La Ceiba Nueva', logo_url: 'https://fotos.carta.example/nuevo.png' }));
    await vi.waitFor(() => expect(marca()).toHaveTextContent('La Ceiba Nueva'));
    expect(marca().querySelector('img')).toHaveAttribute('src', 'https://fotos.carta.example/nuevo.png');
    // Si el logo de antes no cargó, el nuevo se intenta igual.
    fireEvent.error(marca().querySelector('img')!);
    expect(marca().querySelector('img')).toBeNull();
    await act(async () => s.entrada.cambiarRestaurante({ logo_url: 'https://fotos.carta.example/otro.png' }));
    await vi.waitFor(() => expect(marca().querySelector('img')).toHaveAttribute('src', 'https://fotos.carta.example/otro.png'));
  });

  // @ac AC-04.4
  it('y si lo trae la relectura de una acción: su versión ya cuenta como leída y no habría otra', async () => {
    const s = servidores();
    const u = await entrarConElQrDelMesero(s);
    let nuevo: { nombre: string; slug: string } | null = null;
    const servicio: ServicioEntrada = {
      ...s.entrada.servicio,
      async estado(...argumentos) {
        const r = await s.entrada.servicio.estado(nuevo ? null : argumentos[0], argumentos[1], argumentos[2]);
        return !nuevo || r.sinCambios ? r : { ...r, estado: { ...r.estado, restaurante: { ...r.estado.restaurante!, ...nuevo } } };
      },
    };
    const orden = await conUnPlatillo(s, servicio);
    abrirPestana(null);
    await u.click(await enLaMesa());
    const antes = espejo()!;
    nuevo = { nombre: 'La Ceiba Nueva', slug: 'ceiba-centro' };
    orden.fallarUnaVez('quitar', errorSimulado(404, 'ITEM_NO_ENCONTRADO'));
    const suMesa = await paginaAbierta(MI_MESA);
    await abrirCantidadYNota(u, suMesa);
    await u.click(within(suMesa).getByRole('button', { name: 'Quitar' }));
    await vi.waitFor(() => expect(hayPagina()).toHaveTextContent('Mesa 7 · La Ceiba Nueva'));
    expect(espejo()).toEqual({ ...antes, slug: 'ceiba-centro' });
  });

  // @ac AC-04.4
  it('con otra dirección, el menú se pide por la nueva y lo guardado también cambia', async () => {
    const s = servidores();
    const u = await entrarConElQrDelMesero(s);
    await u.click(screen.getByRole('button', { name: 'Ver el menú' }));
    await enLaCeiba();
    s.cartas['ceiba-centro'] = { ...crearMenuSemilla(), restaurante: { nombre: 'La Ceiba', slug: 'ceiba-centro', logo_url: null, tema: 'vino' } };
    delete s.cartas['la-ceiba'];
    s.pedidas.length = 0;
    await act(async () => s.entrada.cambiarRestaurante({ slug: 'ceiba-centro' }));
    await enLaCeiba();
    expect(new Set(s.pedidas)).toEqual(new Set(['ceiba-centro']));
    expect(espejo()).toMatchObject({ slug: 'ceiba-centro' });
    // Recargada, también con la entrada de antes en su historial, que trae la dirección vieja.
    cleanup();
    abrirLaPagina();
    await enLaCeiba();
  });

  // @ac AC-04.4
  it('y con el código de la mesa en la dirección, igual', async () => {
    const s = servidores();
    await entrarConElQrDelMesero(s);
    abrirPestana(null, `/m/${CODIGO_SEMILLA}/menu`);
    await enLaCeiba();
    s.cartas['ceiba-centro'] = { ...crearMenuSemilla(), restaurante: { nombre: 'La Ceiba', slug: 'ceiba-centro', logo_url: null, tema: 'vino' } };
    delete s.cartas['la-ceiba'];
    s.pedidas.length = 0;
    await act(async () => s.entrada.cambiarRestaurante({ slug: 'ceiba-centro' }));
    await enLaCeiba();
    expect(new Set(s.pedidas)).toEqual(new Set(['ceiba-centro']));
    expect(espejo()).toMatchObject({ slug: 'ceiba-centro', mesa: marcaDeMesa(CODIGO_SEMILLA) });
  });

  // El platillo abierto ya se sabe que es de esta mesa: quitarlo olvidaría los alérgenos que ya dijo.
  // @ac AC-04.4
  it('si la carta de la dirección nueva no llega, el platillo que ya se leía se queda', async () => {
    const s = servidores();
    await entrarConElQrDelMesero(s);
    const { nombre: categoria, platillos } = s.cartas['la-ceiba']!.categorias[0]!;
    simulados.mesa.servicioPlatillo = { platillo: async () => ({ ...platillos[0]!, categoria_nombre: categoria }) };
    abrirPestana({ desdeMenu: true }, `/m/mesa/platillo/${platillos[0]!.id}`);
    const enLaCapa = () => within(document.querySelector<HTMLElement>('.capa')!).getByRole('heading', { name: platillos[0]!.nombre });
    await vi.waitFor(() => expect(enLaCapa()).toBeInTheDocument());
    s.pedidas.length = 0;
    await act(async () => s.entrada.cambiarRestaurante({ slug: 'ceiba-centro' })); // sin carta: 404
    await vi.waitFor(() => expect(s.pedidas).toContain('ceiba-centro'));
    await avanzar(1_000);
    expect(enLaCapa()).toBeInTheDocument();
  });

  // Con su `mesa` y la dirección de ésta, al abrir sin red el código de aquella mesa saldría la carta equivocada.
  // @ac AC-01.4
  it('la dirección nueva no se anota en lo guardado de otra mesa', async () => {
    const s = servidores();
    await entrarConElQrDelMesero(s);
    const deOtraMesa = { ...ESPEJO_DE_A, mesa: marcaDeMesa('codigo-de-la-mesa-de-la-otra-casa') };
    window.localStorage.setItem(ESPEJO, JSON.stringify(deOtraMesa));
    await act(async () => s.entrada.cambiarRestaurante({ nombre: 'La Ceiba Nueva', slug: 'ceiba-centro' }));
    await vi.waitFor(() => expect(marca()).toHaveTextContent('La Ceiba Nueva'));
    expect(espejo()).toEqual(deOtraMesa);
  });

  // @ac AC-04.4
  it('los avisos dicen el nombre nuevo', async () => {
    const s = servidores();
    await entrarConElQrDelMesero(s);
    await act(async () => s.entrada.cambiarRestaurante({ nombre: 'La Ceiba Nueva' }));
    await vi.waitFor(() => expect(marca()).toHaveTextContent('La Ceiba Nueva'));
    await act(async () => s.entrada.cerrar());
    await screen.findByRole('heading', { name: 'La mesa se cerró' });
    expect(screen.getByText(/Gracias por visitar La Ceiba Nueva\. /)).toBeInTheDocument();
  });
});

// @ac AC-02.3
it('el estado simulado con restaurante cumple el contrato', async () => {
  const s = servidores();
  await entrarConElQrDelMesero(s);
  const r = await s.entrada.servicio.estado(null);
  if (r.sinCambios) throw new Error('el simulador no dio estado');
  expect(r.estado.restaurante).toMatchObject({ nombre: 'La Ceiba', slug: 'la-ceiba' });
  expect(validador('SesionEstado')(r.estado)).toEqual(expect.objectContaining({ valido: true }));
});
