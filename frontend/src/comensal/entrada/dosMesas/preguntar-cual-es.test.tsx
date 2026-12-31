/**
 * AC-34.7: qué ve la persona cuando esta pestaña enseña una mesa que ya no es la del pase, y cómo se entera sin que toque nada.
 */
import { act, fireEvent, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { errorSimulado } from '../../../mocks/servicioEntradaSimulado';
import { PLATILLO_A } from '../../../mocks/servicioOrdenSimulado';
import { crearTextosSimulados, TEXTOS_PUBLICADOS } from '../../../mocks/textosSimulados';
import { avanzar } from '../../orden/utilesPrueba';
import type { SesionMesa } from '../../SesionMesa';
import { ESPERA_TRAS_CAMBIAR_MS } from '../CambioDeMesa';
import { marcaDeMesa } from '../espejo';
import { PASOS_MAXIMOS } from '../useEntrada';
import { abrirCuenta, abrirLaCampana, abrirOrden, AHORA_EN_LA_5, avisarDelEspejo, aviso, boton, CODIGO_DE_LA_3, CODIGO_DE_LA_5, conCuentaCerrada, conPlatillo, dejarLaDeAna, dosMesas, enLaMesa, ESPEJO, loDe, NO_SE_HIZO, pestanaEnLa3, ponerVisible, props, tocar, type DosMesas, type Persona } from './utilesPrueba';
import { BARRA, alMenu, hayPagina, MI_MESA, paginaAbierta } from '../../mesa/utilesPrueba';

vi.mock('../../SesionMesa', async (original) => {
  const real = await original<{ SesionMesa: typeof SesionMesa }>();
  return { SesionMesa: (p: ComponentProps<typeof SesionMesa>) => <real.SesionMesa {...p} {...props.actuales} /> };
});

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  window.history.replaceState(null, '', '/');
});

const SIN_RED = () => errorSimulado(0, 'SIN_CONEXION');
const MAS = 'Agregar uno de Guacamole de la casa';
const CAIDO = () => errorSimulado(503, 'SERVICIO_OCUPADO');
const EN_LA_3 = `/m/${CODIGO_DE_LA_3}/menu`;
const YA_ESTAS_EN_LA_5 = 'Ya estás en la mesa 5 de La Ceiba';
const pasoElFreno = () => avanzar(ESPERA_TRAS_CAMBIAR_MS);
const laCarta = () => screen.queryByText('Guacamole de la casa');
/** Lo que se le ha preguntado al servidor sobre en qué mesa está. */
const preguntas = (d: DosMesas) => [d.la3, d.la5].flatMap((m) => m.entrada.llamadas.filter((l) => l.metodo === 'estado')).length;

const delHistorial = () => act(async () => void window.dispatchEvent(new Event('pageshow')));

const alDetalle = async (u: Persona) => {
  await u.click(await boton('Ver Guacamole de la casa'));
  await boton(/^Agregar · /);
};
const agregar = (u: Persona) => tocar(u, /^Agregar · /)();
/** Se toca «Agregar» en la 3 cuando el pase ya es de la 5. */
async function agregarSinSaberlo(d: DosMesas, ruta?: string) {
  const u = await pestanaEnLa3(d, ruta);
  await alDetalle(u);
  d.pasarA(d.la5);
  await agregar(u);
  return u;
}

describe('lo que pudo hacerse en la mesa de antes no se da por no hecho (AC-34.7)', () => {
  // @ac AC-34.7
  it('«Agregar» que se quedó sin respuesta y se vuelve a tocar: ni se agrega en la de ahora ni se dice que no se hizo', async () => {
    const d = await dosMesas();
    const u = await pestanaEnLa3(d);
    await alDetalle(u);
    d.la3.orden.fallarUnaVez('agregar', SIN_RED());
    await agregar(u);
    await avanzar(1_000);
    d.pasarA(d.la5);
    const de5 = loDe(d.la5);
    await agregar(u);
    await enLaMesa(5);
    expect(aviso()).toContain(AHORA_EN_LA_5);
    expect(aviso()).not.toContain(NO_SE_HIZO);
    expect(loDe(d.la5)).toBe(de5);
  });

  // @ac AC-34.7
  it('pero otra cosa que se toca después sí se sabe que no', async () => {
    const d = await dosMesas();
    await conPlatillo(d);
    const u = await pestanaEnLa3(d);
    await abrirOrden(u);
    d.la3.orden.fallarUnaVez('cambiar', SIN_RED());
    await tocar(u, MAS)();
    await avanzar(1_000);
    await abrirLaCampana(u);
    d.pasarA(d.la5);
    await tocar(u, 'Llamar al mesero')();
    await enLaMesa(5);
    expect(aviso()).toContain(`${AHORA_EN_LA_5} ${NO_SE_HIZO}`);
  });

  // @ac AC-34.7
  it('«Yo pago la de Ana», que se repite solo, sale con la mesa del toque y deja de repetirse', async () => {
    const d = await dosMesas();
    dejarLaDeAna(d);
    const u = await pestanaEnLa3(d);
    await abrirOrden(u);
    await tocar(u, 'Yo pago la de Ana')();
    await paginaAbierta('Pagar otra cuenta');
    await avanzar(700);
    d.la3.cuenta.fallarUnaVez('tomarCuenta', SIN_RED());
    await tocar(u, /^Yo pago la de Ana/)();
    d.pasarA(d.la5);
    const de5 = loDe(d.la5);
    await avanzar(30_000);
    await enLaMesa(5);
    expect(d.la5.cuenta.salidas).toEqual([{ metodo: 'tomarCuenta', sesion: d.la3.entrada.sesion() }]);
    expect(aviso()).toContain(AHORA_EN_LA_5);
    expect(aviso()).not.toContain(NO_SE_HIZO);
    await avanzar(180_000);
    expect(d.la5.cuenta.salidas).toHaveLength(1);
    expect(loDe(d.la5)).toBe(de5);
  });

  // @ac AC-34.7
  it('la propina que sale sola detrás de cerrar la cuenta tampoco dice que no se cerró', async () => {
    const d = await dosMesas({ cuentaDeLa3: { pendientesSinConfirmar: 1, pendientesCentavos: 10_000 } });
    const u = await pestanaEnLa3(d);
    await abrirOrden(u);
    await tocar(u, 'Cerrar mi cuenta')();
    await paginaAbierta(/cuenta/i);
    await u.click(await boton('15 %'));
    await avanzar(700);
    await tocar(u, 'Cerrar mi cuenta')();
    await boton(/Confirmarlos y cerrar mi cuenta/);
    await avanzar(700);
    const contestar = d.retenerRespuesta('cerrar');
    await tocar(u, /Confirmarlos y cerrar mi cuenta/)();
    d.pasarA(d.la5);
    await act(async () => contestar());
    await enLaMesa(5);
    expect(d.la3.cuenta.cuenta().estado).not.toBe('pidiendo');
    expect(d.la5.cuenta.salidas).toEqual([{ metodo: 'cambiarPropina', sesion: d.la3.entrada.sesion() }]);
    expect(aviso()).toContain(AHORA_EN_LA_5);
    expect(aviso()).not.toContain(NO_SE_HIZO);
  });
});

describe('lo que se tocó y todavía no salía (AC-34.7)', () => {
  // @ac AC-34.7
  it('lo que esperaba turno no sale con el pase de la otra, y se dice', async () => {
    const d = await dosMesas();
    await conPlatillo(d);
    const u = await pestanaEnLa3(d);
    await abrirOrden(u);
    const contestar = d.la3.orden.retener('cambiar');
    await tocar(u, MAS)();
    await tocar(u, MAS)();
    d.pasarA(d.la5);
    await avisarDelEspejo();
    await enLaMesa(5);
    await act(async () => contestar());
    await avanzar(100);
    expect(d.la5.orden.salidas).toEqual([]);
    expect(d.la3.orden.salidas.filter((s) => s.metodo === 'cambiar')).toHaveLength(1);
    expect(aviso()).toContain(NO_SE_HIZO);
  });

  // @ac AC-34.7
  it('un «no» que llega cuando la pestaña ya pasó de mesa también se dice', async () => {
    const d = await dosMesas();
    const u = await pestanaEnLa3(d);
    await alDetalle(u);
    d.pasarA(d.la5);
    const contestar = d.retenerRespuesta('agregar');
    await agregar(u);
    await avisarDelEspejo();
    await enLaMesa(5);
    expect(aviso()).toBe('');
    await act(async () => contestar());
    await avanzar(100);
    expect(aviso()).toContain(`${AHORA_EN_LA_5} ${NO_SE_HIZO}`);
  });
});

// @ac AC-34.7
it('ese «no» tardío no vuelve a preguntar: ya se sabe cuál es', async () => {
  const d = await dosMesas();
  const u = await pestanaEnLa3(d, EN_LA_3);
  await alDetalle(u);
  d.pasarA(d.la5);
  const contestar = d.retenerRespuesta('agregar');
  await agregar(u);
  await avisarDelEspejo();
  await screen.findByRole('heading', { name: YA_ESTAS_EN_LA_5 });
  const hasta = preguntas(d);
  await act(async () => contestar());
  await avanzar(1_000);
  expect(preguntas(d)).toBe(hasta);
  expect(screen.getByText(NO_SE_HIZO)).toBeInTheDocument();
});

describe('la duda es de un intento, no de un botón (AC-34.7)', () => {
  /** Hace diez minutos se quedó sin respuesta «Llamar al mesero». */
  async function llamadaPerdidaHaceRato() {
    const d = await dosMesas();
    await conPlatillo(d);
    const u = await pestanaEnLa3(d);
    await abrirLaCampana(u);
    d.la3.orden.fallarUnaVez('llamarMesero', SIN_RED());
    await tocar(u, 'Llamar al mesero')();
    await avanzar(600_000);
    await avanzar(1_000);
    await avanzar(1_000);
    return { d, u };
  }

  // @ac AC-34.7
  it('otra llamada, ya con el pase de la otra, no se hizo en ninguna y se dice', async () => {
    const { d, u } = await llamadaPerdidaHaceRato();
    d.pasarA(d.la5);
    await tocar(u, 'Llamar al mesero')();
    await enLaMesa(5);
    expect([d.la3.orden.avisosAlMesero(), d.la5.orden.avisosAlMesero()]).toEqual([0, 0]);
    expect(aviso()).toContain(`${AHORA_EN_LA_5} ${NO_SE_HIZO}`);
  });

  // @ac AC-34.7
  it('y la de la llamada no calla un «+» que esperaba turno y nunca salió', async () => {
    const { d, u } = await llamadaPerdidaHaceRato();
    await abrirOrden(u);
    const contestar = d.la3.orden.retener('cambiar');
    await tocar(u, MAS)();
    await tocar(u, MAS)();
    d.pasarA(d.la5);
    await avisarDelEspejo();
    await enLaMesa(5);
    await act(async () => contestar());
    await avanzar(100);
    expect(d.la3.orden.salidas.filter((s) => s.metodo === 'cambiar')).toHaveLength(1);
    expect(aviso()).toContain(NO_SE_HIZO);
  });

  // @ac AC-34.7
  it('el que esperaba detrás de uno sin respuesta quizá lo repite: eso no se niega', async () => {
    const d = await dosMesas();
    await conPlatillo(d);
    const u = await pestanaEnLa3(d);
    await abrirOrden(u);
    d.la3.orden.fallarUnaVez('cambiar', SIN_RED());
    const contestar = d.la3.orden.retener('cambiar');
    await tocar(u, MAS)();
    await tocar(u, MAS)();
    d.pasarA(d.la5);
    await avisarDelEspejo();
    await enLaMesa(5);
    await act(async () => contestar());
    await avanzar(100);
    expect(d.la3.orden.salidas.filter((s) => s.metodo === 'cambiar')).toHaveLength(1);
    expect(aviso()).toContain(AHORA_EN_LA_5);
    expect(aviso()).not.toContain(NO_SE_HIZO);
  });

  /** Se toca «+», que tarda, y detrás otra cosa que lo espera; entonces se pasa a la 5. */
  async function detrasDeUnMas(d: DosMesas, u: Persona, tocarLoOtro: () => Promise<unknown>) {
    const contestar = d.la3.orden.retener('cambiar');
    await tocar(u, MAS)();
    await tocarLoOtro();
    d.pasarA(d.la5);
    await avisarDelEspejo();
    await enLaMesa(5);
    await act(async () => contestar());
    await avanzar(100);
  }

  // @ac AC-34.7
  it.each([
    ['ya se había quedado sin respuesta', true],
    ['es la primera vez', false],
  ])('«Confirmar» que esperaba a un «+»: si %s, «no se hizo» es lo contrario', async (_, repetido) => {
    const d = await dosMesas();
    await conPlatillo(d);
    const u = await pestanaEnLa3(d);
    await abrirOrden(u);
    if (repetido) {
      d.la3.orden.fallarUnaVez('confirmar', SIN_RED());
      await tocar(u, /^Confirmar mi orden/)();
      await avanzar(600);
    }
    await detrasDeUnMas(d, u, tocar(u, /^Confirmar mi orden/));
    expect(d.la3.orden.salidas.filter((s) => s.metodo === 'confirmar')).toHaveLength(repetido ? 1 : 0);
    expect(aviso()).toContain(AHORA_EN_LA_5);
    expect(aviso().includes(NO_SE_HIZO)).toBe(!repetido);
  });

  // @ac AC-34.7
  it('«Confirmarlos y cerrar mi cuenta»: al volver a pedirla el servidor ya dijo que sigue abierta, así que no se hizo', async () => {
    const d = await dosMesas({ cuentaDeLa3: { pendientesSinConfirmar: 1, pendientesCentavos: 10_000 } });
    await conPlatillo(d);
    const u = await pestanaEnLa3(d);
    const hastaConfirmarlos = async () => {
      await tocar(u, 'Cerrar mi cuenta')();
      await paginaAbierta(/cuenta/i);
      await avanzar(700);
      await tocar(u, 'Cerrar mi cuenta')();
      await boton(/Confirmarlos y cerrar mi cuenta/);
      await avanzar(700);
    };
    await abrirOrden(u);
    await hastaConfirmarlos();
    d.la3.cuenta.fallarUnaVez('cerrar', SIN_RED());
    await tocar(u, /Confirmarlos y cerrar mi cuenta/)();
    await avanzar(700);
    const contestar = d.la3.orden.retener('cambiar');
    await alMenu(u);
    await avanzar(700);
    await abrirOrden(u);
    await tocar(u, MAS)();
    await hastaConfirmarlos();
    await tocar(u, /Confirmarlos y cerrar mi cuenta/)();
    d.pasarA(d.la5);
    await avisarDelEspejo();
    await enLaMesa(5);
    await act(async () => contestar());
    await avanzar(100);
    expect(aviso()).toContain(AHORA_EN_LA_5);
    expect(aviso()).toContain(NO_SE_HIZO);
  });

  // @ac AC-34.7
  it('sin nada guardado (almacenamiento bloqueado), volver a la pestaña no pregunta', async () => {
    const d = await dosMesas();
    await pestanaEnLa3(d);
    const leer = window.localStorage.getItem.bind(window.localStorage);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation((k: string) => (k === ESPEJO ? null : leer(k)));
    const lecturas = () => d.la3.entrada.llamadas.filter((l) => l.metodo === 'entrar').length;
    const antes = lecturas();
    for (let vez = 0; vez < 7; vez++) {
      await ponerVisible(false);
      await ponerVisible(true);
      await avanzar(100);
      await enLaMesa(3);
    }
    expect(lecturas()).toBe(antes);
    expect(screen.queryByRole('heading', { name: 'No pudimos guardar tu lugar' })).toBeNull();
  });

  // @ac AC-34.7
  it('con el primer «ya es otra» basta: lo que venía detrás en la cola ni sale', async () => {
    const d = await dosMesas();
    await conPlatillo(d);
    const u = await pestanaEnLa3(d);
    await abrirOrden(u);
    const contestar = d.retenerRespuesta('cambiar');
    d.cookieDe(d.la5);
    await tocar(u, MAS)();
    await tocar(u, MAS)();
    await act(async () => contestar());
    await enLaMesa(5);
    await avanzar(100);
    expect(d.la5.orden.salidas.filter((s) => s.metodo === 'cambiar')).toHaveLength(1);
    expect(aviso()).toBe(`${AHORA_EN_LA_5} ${NO_SE_HIZO}Entendido`);
  });

  // @ac AC-34.7
  it('si al preguntar seguía en la 3, cuando de verdad pasa a la 5 vuelve a preguntar', async () => {
    const d = await dosMesas();
    await pestanaEnLa3(d);
    d.pasarA(d.la5);
    d.cookieDe(d.la3); // la cookie había regresado
    await avisarDelEspejo();
    await enLaMesa(3);
    d.pasarA(d.la5);
    await avisarDelEspejo();
    await enLaMesa(5);
  });

  // @ac AC-34.7
  it('si resultó ser la misma mesa y no había nada que decir, el siguiente cambio sí se dice entero', async () => {
    const d = await dosMesas();
    await conPlatillo(d);
    const u = await pestanaEnLa3(d);
    await abrirOrden(u);
    d.la3.orden.fallarUnaVez('cambiar', SIN_RED());
    await tocar(u, MAS)();
    await avanzar(1_000);
    d.cookieDe(d.la5);
    const contestar = d.retenerRespuesta('cambiar');
    const decirCual = d.retenerRespuesta('estado');
    await tocar(u, MAS)(); // repite el de antes: el «no» de la 5 no deja saber si aquél quedó
    d.cookieDe(d.la3); // y la cookie regresa a la suya (T-4.157)
    await act(async () => contestar());
    await act(async () => decirCual());
    await enLaMesa(3);
    expect(aviso()).toBe('');
    await avanzar(5_000);
    await abrirOrden(u);
    d.pasarA(d.la5);
    await tocar(u, /^Confirmar mi orden/)();
    await enLaMesa(5);
    expect(aviso()).toContain(`${AHORA_EN_LA_5} ${NO_SE_HIZO}`);
  });
});

describe('preguntar cuál es su mesa y no poder (AC-34.7)', () => {
  // @ac AC-34.7
  it.each([
    ['sin red', SIN_RED, '/m/mesa/menu', 'estado'],
    ['con el servidor ocupado', CAIDO, '/m/mesa/menu', 'estado'],
    ['sin red, con el código de la mesa', SIN_RED, EN_LA_3, 'ver'],
    ['con el código, si ve la mesa y no contesta cuál es la suya', CAIDO, EN_LA_3, 'estado'],
  ] as const)('%s: la carta de antes no vuelve, y en cuanto contestan se ve la de ahora', async (_, fallo, ruta, metodo) => {
    const d = await dosMesas();
    const u = await pestanaEnLa3(d, ruta);
    await alDetalle(u);
    // Lo guardado sigue diciendo que es la 3: sin cuidado, la copia del menú volvería a pintarse.
    d.cookieDe(d.la5);
    const conCodigo = ruta === EN_LA_3;
    const caer = () => (metodo === 'ver' ? d.la3 : d.la5).entrada.fallarUnaVez(metodo, fallo());
    caer();
    await agregar(u);
    await avanzar(1_000);
    expect(laCarta()).toBeNull();
    expect(screen.queryByText('Mesa 3')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Unirme/ })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(hayPagina()).toBeNull();
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
    caer();
    await tocar(u, 'Reintentar')();
    await avanzar(1_000);
    expect(laCarta()).toBeNull();
    await avanzar(60_000);
    if (conCodigo) {
      await screen.findByRole('heading', { name: YA_ESTAS_EN_LA_5 });
      expect(screen.getByText(NO_SE_HIZO)).toBeInTheDocument();
    } else {
      await enLaMesa(5);
      expect(aviso()).toContain(`${AHORA_EN_LA_5} ${NO_SE_HIZO}`);
    }
  });

  // @ac AC-34.7
  it('si el pase volvió a ser el de esta mesa, sólo se dice que no se hizo', async () => {
    const d = await dosMesas();
    const u = await pestanaEnLa3(d);
    await alDetalle(u);
    d.cookieDe(d.la5);
    const contestar = d.retenerRespuesta('agregar');
    const decirCual = d.retenerRespuesta('estado');
    await agregar(u);
    d.cookieDe(d.la3);
    await act(async () => contestar());
    expect(screen.queryByText('Mesa 3')).toBeNull();
    await act(async () => decirCual());
    await enLaMesa(3);
    expect(aviso()).toBe(`${NO_SE_HIZO}Entendido`);
    await pasoElFreno();
    await agregar(u);
    await avanzar(100);
    expect(d.la3.orden.orden()?.items).toHaveLength(1);
    expect(aviso()).toBe('');
  });

  // @ac AC-34.7
  it('y la cuenta de esa mesa vuelve cerrada y sin un «no pudimos» suyo', async () => {
    const d = await dosMesas();
    await conCuentaCerrada(d);
    const u = await pestanaEnLa3(d);
    await abrirCuenta(u);
    d.cookieDe(d.la5);
    const contestar = d.retenerRespuesta('yaPague');
    const decirCual = d.retenerRespuesta('estado');
    await tocar(u, 'Ya pagué')();
    d.cookieDe(d.la3);
    await act(async () => contestar());
    await act(async () => decirCual());
    await enLaMesa(3);
    expect(hayPagina()).toBeNull();
    await pasoElFreno();
    await abrirCuenta(u);
    expect(aviso()).toBe('');
  });

  // @ac AC-34.7
  it('si ya no está en ninguna, con el código de la mesa ve su menú y que no se hizo', async () => {
    const d = await dosMesas();
    const u = await pestanaEnLa3(d, EN_LA_3);
    await abrirOrden(u);
    d.pasarA(d.la5);
    d.la5.entrada.retirar();
    await tocar(u, 'No voy a pedir')();
    await avanzar(100);
    expect(await screen.findByRole('button', { name: /^Unirme/ })).toBeInTheDocument();
    expect(aviso()).toBe(`${NO_SE_HIZO}Entendido`);
    expect(window.localStorage.getItem(ESPEJO)).toBeNull();
  });
});

describe('lo que hubiera encima era de la mesa que se quita (AC-34.7)', () => {
  const desdeMiOrden = (nombre: string) => async (u: Persona) => {
    await abrirOrden(u);
    await tocar(u, nombre)();
  };
  const enHoja = (nombre: string) => () => screen.queryByRole('dialog', { name: nombre }) !== null;
  const buscador = () => screen.getByRole<HTMLInputElement>('searchbox', { name: 'Buscar en el menú' });

  // @ac AC-34.7
  it.each<[string, (u: Persona) => Promise<unknown>, () => boolean]>([
    ['«Mi mesa»', abrirOrden, () => hayPagina() !== null],
    ['la campana', abrirLaCampana, enHoja('¿Qué necesitas?')],
    ['«Agregar a alguien»', desdeMiOrden('Agregar a alguien'), enHoja('Agregar a alguien')],
    ['«Mis ajustes»', desdeMiOrden('Mis ajustes'), enHoja('Mis ajustes')],
    ['el aviso de datos', async (u) => u.click(await boton('Leer el aviso')), enHoja('Aviso de prueba')],
    ['lo que se buscaba', (u) => u.type(buscador(), 'guaca'), () => buscador().value !== ''],
  ])('%s no vuelve cuando la del código resulta ser la suya', async (_, abrir, aLaVista) => {
    const d = await dosMesas({ textos: crearTextosSimulados({ respuesta: TEXTOS_PUBLICADOS }).textos });
    const u = await pestanaEnLa3(d, EN_LA_3);
    await avanzar(700);
    await abrir(u);
    expect(aLaVista()).toBe(true);
    // La cookie se fue a la 5 y volvió: la línea avisa, se lee la de la 5 y, al preguntar, vuelve a ser la 3.
    d.cookieDe(d.la5);
    const leida = d.retenerRespuesta('estado');
    act(() => void d.la3.entrada.sentarOtro());
    await avanzar(100);
    d.cookieDe(d.la3);
    const decirCual = d.retenerRespuesta('ver');
    await act(async () => leida());
    expect(screen.queryByText('Mesa 3')).toBeNull();
    await act(async () => decirCual());
    await enLaMesa(3);
    expect(aLaVista()).toBe(false);
  });
});

// @ac AC-34.7
it('dos «no» de la mesa de antes que llegan juntos hacen una sola pregunta', async () => {
  const d = await dosMesas();
  const u = await pestanaEnLa3(d, EN_LA_3);
  await alDetalle(u);
  d.pasarA(d.la5);
  const deAgregar = d.retenerRespuesta('agregar');
  const deLlamar = d.retenerRespuesta('llamarMesero');
  await agregar(u);
  await tocar(u, 'Volver al menú')();
  await abrirLaCampana(u);
  await tocar(u, 'Llamar al mesero')();
  const antes = preguntas(d);
  await act(async () => {
    deAgregar();
    deLlamar();
  });
  await screen.findByRole('heading', { name: YA_ESTAS_EN_LA_5 });
  expect([d.la5.orden, d.la3.orden].flatMap((o) => o.salidas.map((s) => s.metodo))).toEqual(['agregar', 'llamarMesero']);
  expect(preguntas(d) - antes).toBe(1);
});

describe('una pestaña que ya debería saberlo pregunta sin que nadie toque (AC-34.7)', () => {
  // @ac AC-34.7
  it.each<[string, (d: DosMesas) => Promise<unknown>]>([
    ['otra pestaña guarda la suya', avisarDelEspejo],
    ['la persona vuelve a ella', () => ponerVisible(true)],
    ['vuelve del historial del navegador', delHistorial],
  ])('cuando %s, pasa a la mesa de ahora sin decir que algo falló', async (caso, seEntera) => {
    const d = await dosMesas();
    await pestanaEnLa3(d);
    if (caso === 'la persona vuelve a ella') await ponerVisible(false);
    d.pasarA(d.la5);
    await seEntera(d);
    await enLaMesa(5);
    expect(aviso()).toBe('');
  });

  // @ac AC-34.7
  it.each([
    ['al volver a ella', () => ponerVisible(true)],
    ['al volver del historial del navegador', delHistorial],
  ])('mientras nadie contesta, ni una vez se ve la carta de la otra: %s', async (caso, volver) => {
    const d = await dosMesas();
    await pestanaEnLa3(d);
    if (caso === 'al volver a ella') await ponerVisible(false);
    d.pasarA(d.la5);
    for (let i = 0; i < 4; i += 1) d.la5.entrada.fallarUnaVez('estado', CAIDO());
    await volver();
    for (let s = 0; s < 6; s += 1) {
      expect(laCarta()).toBeNull();
      expect(screen.queryByText('Mesa 3')).toBeNull();
      await avanzar(1_000);
    }
    await avanzar(90_000);
    await enLaMesa(5);
  });

  // @ac AC-34.7
  it('con la página oculta no pide nada, y con lo guardado de su propia mesa tampoco', async () => {
    const d = await dosMesas();
    await pestanaEnLa3(d);
    const antes = preguntas(d);
    await avisarDelEspejo();
    expect(preguntas(d)).toBe(antes);
    await ponerVisible(false);
    d.pasarA(d.la5);
    await avisarDelEspejo();
    await avanzar(60_000);
    expect(preguntas(d)).toBe(antes);
    await ponerVisible(true);
    await enLaMesa(5);
  });

  // @ac AC-34.7
  it('con el código de la mesa queda «Ya estás en la mesa 5», sin que nada se dé por no hecho', async () => {
    const d = await dosMesas();
    await pestanaEnLa3(d, EN_LA_3);
    d.pasarA(d.la5);
    await avisarDelEspejo();
    await screen.findByRole('heading', { name: YA_ESTAS_EN_LA_5 });
    expect(screen.queryByText(NO_SE_HIZO)).toBeNull();
  });
});

// @ac AC-34.7
it('con el código de la mesa, si lo dice la línea, tampoco se sienta a nadie ni queda «Unirme»', async () => {
  const d = await dosMesas();
  await pestanaEnLa3(d, EN_LA_3);
  d.cookieDe(d.la5);
  await act(async () => d.la3.entrada.cambiarRestaurante({})); // un aviso cualquiera de la línea que tiene abierta
  await screen.findByRole('heading', { name: YA_ESTAS_EN_LA_5 });
  expect(screen.queryByRole('button', { name: /^Unirme/ })).toBeNull();
  expect(screen.queryByText(NO_SE_HIZO)).toBeNull();
});

// @ac AC-34.7
it('el conteo de uso dice de qué mesa es lo que cuenta', async () => {
  const d = await dosMesas();
  await pestanaEnLa3(d);
  expect(d.cola.analitica.situar).toHaveBeenLastCalledWith('la-ceiba', true, d.la3.entrada.sesion());
  d.pasarA(d.la5);
  await avisarDelEspejo();
  await enLaMesa(5);
  expect(d.cola.analitica.situar).toHaveBeenLastCalledWith('la-ceiba', true, d.la5.entrada.sesion());
});

describe('una cookie que va y viene (AC-34.7)', () => {
  // @ac AC-34.7
  it('no lleva a la pestaña de una mesa a otra sin fin: lo dice y espera un toque', async () => {
    const d = await dosMesas();
    const u = await pestanaEnLa3(d);
    let ahora = d.la3;
    const otraVez = async () => {
      ahora = ahora === d.la3 ? d.la5 : d.la3;
      d.pasarA(ahora);
      await avisarDelEspejo();
      await avanzar(100);
    };
    for (let i = 0; i < PASOS_MAXIMOS; i += 1) {
      await otraVez();
      await enLaMesa(ahora.numero);
    }
    await otraVez();
    await screen.findByRole('heading', { name: 'No pudimos guardar tu lugar' });
    const hasta = preguntas(d);
    await avanzar(120_000);
    expect(preguntas(d)).toBe(hasta);
    await tocar(u, 'Intentar de nuevo')();
    await enLaMesa(ahora.numero);
  });

  // @ac AC-34.7
  it('tampoco si cada toque da con otra mesa', async () => {
    const d = await dosMesas();
    const u = await pestanaEnLa3(d);
    let ahora = d.la3;
    for (let i = 0; i <= PASOS_MAXIMOS; i += 1) {
      await enLaMesa(ahora.numero);
      await pasoElFreno();
      await alDetalle(u);
      ahora = ahora === d.la3 ? d.la5 : d.la3;
      d.cookieDe(ahora);
      await pasoElFreno(); // el aviso de la mesa cambió de sitio con la pantalla
      await agregar(u);
      await avanzar(100);
    }
    expect(screen.getByRole('heading', { name: 'No pudimos guardar tu lugar' })).toBeInTheDocument();
    expect([d.la3, d.la5].map((m) => m.orden.orden())).toEqual([null, null]);
  });
});

describe('el aviso (AC-34.7)', () => {
  // @ac AC-34.7
  it('se queda hasta «Entendido», y un segundo toque pegado no cae en lo que esperaba detrás', async () => {
    const d = await dosMesas();
    await avanzar(1_000); // sólo se duda de quien llegó después
    act(() => void d.la5.entrada.sentarOtro());
    const u = await agregarSinSaberlo(d);
    await enLaMesa(5);
    await avanzar(30_000);
    expect(aviso()).toContain(AHORA_EN_LA_5);
    // Los demás avisos de la mesa esperan su turno.
    expect(screen.queryByRole('button', { name: 'No lo conozco' })).toBeNull();
    await tocar(u, 'Entendido')();
    expect(aviso()).toBe('');
    await u.click(await screen.findByRole('button', { name: 'No lo conozco' }));
    expect(d.la5.entrada.salidas).toEqual([]);
    await pasoElFreno();
    await u.click(screen.getByRole('button', { name: 'No lo conozco' }));
    expect(d.la5.entrada.salidas).toEqual([{ metodo: 'noLoConozco', sesion: d.la5.entrada.sesion() }]);
  });

  // @ac AC-34.7
  it.each<[string, (u: Persona) => Promise<unknown>]>([
    ['tocar otra cosa', (u) => alDetalle(u)],
    ['volver atrás', () => act(async () => void window.dispatchEvent(new PopStateEvent('popstate')))],
  ])('se va al %s', async (_, sigue) => {
    const d = await dosMesas();
    const u = await agregarSinSaberlo(d);
    await enLaMesa(5);
    await pasoElFreno();
    await sigue(u);
    await avanzar(0);
    expect(aviso()).toBe('');
  });

  // @ac AC-34.7
  it('tocar su texto no lo quita', async () => {
    const d = await dosMesas();
    const u = await agregarSinSaberlo(d);
    await enLaMesa(5);
    await pasoElFreno();
    await u.click(screen.getByText(new RegExp(AHORA_EN_LA_5)));
    expect(aviso()).toContain(AHORA_EN_LA_5);
  });

  // @ac AC-34.7
  it('recién cambiada, la pantalla no recibe el toque que iba a la otra; con el teclado sí', async () => {
    const d = await dosMesas();
    await conPlatillo(d);
    d.pasarA(d.la5);
    await act(async () => void (await d.la5.orden.servicio.agregar(PLATILLO_A, 1, null, 'antes')));
    d.pasarA(d.la3);
    const u = await pestanaEnLa3(d);
    await abrirOrden(u);
    d.pasarA(d.la5);
    await tocar(u, 'Confirmar mi orden')();
    await enLaMesa(5);
    const miOrden = await screen.findByRole('button', { name: BARRA });
    fireEvent.click(miOrden, { detail: 1 });
    expect(hayPagina()).toBeNull();
    expect(aviso()).toContain(NO_SE_HIZO);
    fireEvent.click(miOrden, { detail: 0 });
    expect(await paginaAbierta(MI_MESA)).toBeInTheDocument();
  });

  // @ac AC-34.7
  it('«Ya estás en la mesa 5» tampoco lo recibe, y lo que no se hizo se deja de decir al tocar', async () => {
    const d = await dosMesas();
    const u = await agregarSinSaberlo(d, EN_LA_3);
    const seguir = await screen.findByRole('button', { name: 'Seguir en la mesa 5' });
    await u.click(seguir);
    expect(window.location.pathname).toContain(CODIGO_DE_LA_3);
    await pasoElFreno();
    await u.click(seguir);
    await enLaMesa(5);
    expect(window.location.pathname).toBe('/m/mesa');
    expect(screen.queryByText(NO_SE_HIZO)).toBeNull();
  });
});

describe('la mesa de ahora también se cerró (AC-34.7, AC-10.3)', () => {
  // @ac AC-34.7
  it.each<[string, (d: DosMesas) => void, string]>([
    ['se cerró', (d) => d.la5.entrada.cerrar(), 'La mesa se cerró'],
    ['ya no está en ella', (d) => d.la5.entrada.retirar(), 'Ya no estás en la mesa'],
  ])('si %s, se olvida lo guardado de las dos', async (_, pierde, titulo) => {
    const d = await dosMesas();
    const u = await pestanaEnLa3(d);
    await alDetalle(u);
    const copia = `carta:orden:v1:${d.la5.entrada.sesion()}`;
    window.localStorage.setItem(copia, JSON.stringify({ guardado_en: Date.now(), orden: { id: '00000000-0000-4000-8000-0000000d0001', estado: 'armando', items: [], subtotal_centavos: 0 }, notas: { x: 'Soy alérgica al cacahuate' } }));
    d.pasarA(d.la5);
    pierde(d);
    await agregar(u);
    await screen.findByRole('heading', { name: titulo });
    expect(window.localStorage.getItem(ESPEJO)).toBeNull();
    expect(window.localStorage.getItem(copia)).toBeNull();
    expect(JSON.stringify(window.localStorage)).not.toContain(marcaDeMesa(CODIGO_DE_LA_5));
    expect(aviso()).not.toContain(NO_SE_HIZO);
  });

  // @ac AC-34.7
  it.each<[string, (d: DosMesas) => void, string]>([
    ['se cerró', (d) => d.la5.entrada.cerrar(), 'La mesa se cerró'],
    ['ya no está en ella', (d) => d.la5.entrada.retirar(), 'Ya no estás en la mesa'],
  ])('si %s, lo que no se hizo no se dice más tarde, cuando vuelve a haber mesa', async (_, pierde, titulo) => {
    const d = await dosMesas();
    const u = await pestanaEnLa3(d);
    await alDetalle(u);
    d.pasarA(d.la5);
    pierde(d);
    await agregar(u);
    await screen.findByRole('heading', { name: titulo });
    await pasoElFreno();
    d.cookieDe(d.la3);
    await tocar(u, 'Abrir la mesa de nuevo')();
    await enLaMesa(3);
    expect(aviso()).toBe('');
  });

  // @ac AC-34.7
  it('ni lo que se supo ya fuera de la mesa, cuando vuelve a entrar', async () => {
    const d = await dosMesas();
    const u = await pestanaEnLa3(d, EN_LA_3);
    await alDetalle(u);
    d.cookieDe(d.la5);
    const contestar = d.retenerRespuesta('agregar');
    await agregar(u);
    d.cookieDe(d.la3);
    await tocar(u, 'Volver al menú')();
    await abrirOrden(u);
    await tocar(u, 'Mis ajustes')();
    await tocar(u, 'Salir de la mesa')();
    await tocar(u, 'Sí, salir de la mesa')();
    await screen.findByRole('heading', { name: 'Saliste de la mesa' });
    await act(async () => contestar());
    const ver = d.servicio.ver;
    d.servicio.ver = async (codigo, signal) => ({ ...(await ver(codigo, signal)), soy_comensal: false });
    await tocar(u, 'Volver a entrar')();
    await screen.findByRole('button', { name: /^Unirme/ });
    expect(aviso()).toBe('');
  });

  // @ac AC-34.7
  it('lo que otra pestaña guardó mientras se preguntaba no se borra', async () => {
    const d = await dosMesas();
    const u = await pestanaEnLa3(d);
    await alDetalle(u);
    d.pasarA(d.la5);
    d.la5.entrada.cerrar();
    const contestar = d.la5.entrada.retener('estado');
    await agregar(u);
    await avanzar(100);
    const nueva = JSON.stringify({ miembro: 'x', sesion: '00000000-0000-4000-8000-000000000999', slug: 'la-ceiba' });
    window.localStorage.setItem(ESPEJO, nueva);
    await act(async () => contestar());
    await screen.findByRole('heading', { name: 'La mesa se cerró' });
    expect(window.localStorage.getItem(ESPEJO)).toBe(nueva);
  });
});

describe('contra la API de antes, que no compara (AC-34.7)', () => {
  // @ac AC-34.7
  it('la app nueva hace lo mismo que la de siempre, y ningún aviso sale de más', async () => {
    const d = await dosMesas({ comparaLaMesa: false });
    await conPlatillo(d);
    const u = await pestanaEnLa3(d);
    await abrirOrden(u);
    await tocar(u, MAS)();
    await avanzar(100);
    expect(d.la3.orden.orden()?.items[0]?.cantidad).toBe(2);
    await tocar(u, 'Confirmar mi orden')();
    await avanzar(100);
    expect(d.la3.orden.salidas.at(-1)).toEqual({ metodo: 'confirmar', sesion: d.la3.entrada.sesion() });
    expect(d.la3.orden.orden()?.estado).not.toBe('armando');
    expect(aviso()).toBe('');
  });
});

// @ac AC-34.7
it('la cuenta que se veía no deja su página abierta sobre la mesa de ahora', async () => {
  const d = await dosMesas();
  await conCuentaCerrada(d);
  const u = await pestanaEnLa3(d, EN_LA_3);
  await abrirCuenta(u);
  d.pasarA(d.la5);
  await avisarDelEspejo();
  await screen.findByRole('heading', { name: YA_ESTAS_EN_LA_5 });
  expect(hayPagina()).toBeNull();
});
