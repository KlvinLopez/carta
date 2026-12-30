/**
 * Confirmar, «No voy a pedir» y «Llamar al mesero» cuando la respuesta se pierde (T-4.142): el servidor **sí** lo hizo. El
 * teléfono no puede decir que no; dice que no sabe y que tocar otra vez no lo manda dos veces. Que eso sea cierto se
 * comprueba contra la base en `tests/integration/test_confirmar_una_vez_carreras.py` y `test_llamar_mesero.py`.
 */
import { fireEvent, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { CODIGO_SEMILLA, errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { PLATILLO_A, PLATILLO_B } from '../../mocks/servicioOrdenSimulado';
import type { MiOrden } from './servicioOrden';
import { abrirMiOrden, avanzar, hastaQueSeQuite, montarMesa } from './utilesPrueba';

const RUTA = `/m/${CODIGO_SEMILLA}/menu`;
type Mesa = Awaited<ReturnType<typeof montarMesa>> & { hoja: HTMLElement };

/** Las tres formas de quedarse sin saber: la primera es la única en que se puede hablar de la conexión. */
const PERDIDAS = [
  ['sin red', () => errorSimulado(0, 'SIN_RED', 'x'), true],
  ['con un 500', () => errorSimulado(500, 'ERROR_INTERNO', 'x'), false],
  ['con un 200 cortado', () => new ErrorApi(200, 'RESPUESTA_INVALIDA', 'x'), false],
] as const;

const COMANDA = { id: '00000000-0000-4000-8000-0000000c0001', secuencia: 1, estado: 'abierta' as const, creada_en: '2026-12-30T20:15:00Z' };

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

/** «Mi orden» abierta. La mesa no avisa de lo que hace la orden (leerla sí lo trae): lo enseña `elCanalLoEnsena`, cuando la prueba quiere. */
async function enMiOrden(platillos: string[] = []): Promise<Mesa> {
  let sinAviso: ((o: MiOrden | null) => void) | undefined;
  const m = await montarMesa(RUTA, {
    orden: { alCambiar: (o) => sinAviso?.(o) },
    preparar: ({ entrada }) => {
      sinAviso = (o) => entrada.fijarMiOrden(o, false);
    },
  });
  for (const p of platillos) await m.orden.servicio.agregar(p, 1, null);
  m.entrada.fijarMiOrden(m.orden.orden());
  const hoja = await abrirMiOrden(m.u);
  if (platillos.length > 0) await within(hoja).findByRole('button', { name: 'Confirmar mi orden' });
  return { ...m, hoja };
}
const elCanalLoEnsena = (m: Mesa) => m.entrada.fijarMiOrden(m.orden.orden());
const boton = (m: Mesa, name: string) => within(m.hoja).getByRole('button', { name });
const claves = (m: Mesa, metodo: string) => m.orden.llamadas.filter((l) => l.metodo === metodo).map((l) => l.argumentos[0]);
const aviso = (m: Mesa) => within(m.hoja).findByRole('alert');
const seCalla = (m: Mesa) => waitFor(() => expect(within(m.hoja).queryByRole('alert')).toBeNull());

/** Enteros: la segunda mitad es la que promete que tocar otra vez no lo manda dos veces. */
const DUDAS = {
  confirmar: {
    sinRed: 'Sin conexión: no sabemos si tu orden quedó confirmada. Confírmala otra vez cuando vuelva la red; no se manda dos veces.',
    conRed: 'No sabemos si tu orden quedó confirmada. Confírmala otra vez; no se manda dos veces.',
  },
  noVoy: {
    sinRed: 'Sin conexión: no sabemos si quedó tu «No voy a pedir». Tócalo otra vez cuando vuelva la red; cuenta una sola vez.',
    conRed: 'No sabemos si quedó tu «No voy a pedir». Tócalo otra vez; cuenta una sola vez.',
  },
  llamar: {
    sinRed: 'Sin conexión: no sabemos si tu mesero recibió el aviso. Llámalo otra vez cuando vuelva la red; no le llega dos veces.',
    conRed: 'No sabemos si tu mesero recibió el aviso. Llámalo otra vez; no le llega dos veces.',
  },
};

/** Lo que un mensaje de duda no puede decir nunca, y si habla de la red sólo cuando fue la red. */
function esUnaDuda(alerta: HTMLElement, sinRed: boolean) {
  expect(alerta).toHaveTextContent(/no sabemos si/i);
  expect(alerta).not.toHaveTextContent(/no pudimos/i);
  expect(alerta).not.toHaveTextContent(/error/i);
  expect(/^Sin conexión/.test(alerta.textContent!)).toBe(sinRed);
}

describe.each(PERDIDAS)('la respuesta se pierde %s', (_como, error, sinRed) => {
  // @ac AC-11.1
  it('confirmar: no dice que no se hizo, y tocar otra vez es el mismo intento', async () => {
    const m = await enMiOrden([PLATILLO_A]);
    m.orden.perderRespuesta('confirmar', error());
    await m.u.click(boton(m, 'Confirmar mi orden'));
    esUnaDuda(await aviso(m), sinRed);
    expect((await aviso(m)).textContent).toBe(DUDAS.confirmar[sinRed ? 'sinRed' : 'conRed']);
    expect(m.orden.orden()!.estado).toBe('confirmada');
    await m.u.click(boton(m, 'Confirmar mi orden'));
    expect(await within(m.hoja).findByText(/Tu orden está confirmada/)).toBeInTheDocument();
    expect(claves(m, 'confirmar')).toHaveLength(2);
    expect(claves(m, 'confirmar')[1]).toBe(claves(m, 'confirmar')[0]);
    expect(within(m.hoja).queryByRole('alert')).toBeNull();
  });

  // @ac AC-11.5
  it('«No voy a pedir»: no dice que no se hizo, y tocar otra vez es el mismo intento', async () => {
    const m = await enMiOrden();
    m.orden.perderRespuesta('noVoyAPedir', error());
    await m.u.click(boton(m, 'No voy a pedir'));
    esUnaDuda(await aviso(m), sinRed);
    expect((await aviso(m)).textContent).toBe(DUDAS.noVoy[sinRed ? 'sinRed' : 'conRed']);
    expect(m.orden.orden()).toMatchObject({ estado: 'confirmada', items: [] });
    await m.u.click(boton(m, 'No voy a pedir'));
    expect(await within(m.hoja).findByText(/Listo: no vas a pedir/)).toBeInTheDocument();
    expect(claves(m, 'noVoyAPedir')).toHaveLength(2);
    expect(claves(m, 'noVoyAPedir')[1]).toBe(claves(m, 'noVoyAPedir')[0]);
    expect(within(m.hoja).queryByRole('alert')).toBeNull();
  });

  // @ac AC-12.3
  it('«Llamar al mesero»: no dice que no se avisó, y tocar otra vez no le llega dos veces', async () => {
    const m = await enMiOrden();
    m.orden.perderRespuesta('llamarMesero', error());
    await m.u.click(boton(m, 'Llamar al mesero'));
    esUnaDuda(await aviso(m), sinRed);
    expect((await aviso(m)).textContent).toBe(DUDAS.llamar[sinRed ? 'sinRed' : 'conRed']);
    expect(m.orden.avisosAlMesero()).toBe(1);
    await m.u.click(boton(m, 'Llamar al mesero'));
    expect(await within(m.hoja).findByRole('button', { name: /Mesero avisado/ })).toBeDisabled();
    expect(m.orden.avisosAlMesero()).toBe(1);
    expect(within(m.hoja).queryByRole('alert')).toBeNull();
  });
});

describe('la duda se acaba sola cuando la mesa lo enseña', () => {
  // @ac AC-11.1
  it('confirmar: con la orden ya confirmada en la mesa, sin mandar nada más', async () => {
    const m = await enMiOrden([PLATILLO_A]);
    m.orden.perderRespuesta('confirmar');
    await m.u.click(boton(m, 'Confirmar mi orden'));
    await aviso(m);
    elCanalLoEnsena(m);
    expect(await within(m.hoja).findByText(/Tu orden está confirmada/)).toBeInTheDocument();
    await seCalla(m);
    expect(claves(m, 'confirmar')).toHaveLength(1);
  });

  // @ac AC-10.4
  // @ac AC-11.1
  it('confirmar: si el precio cambió, lo que enseña la mesa ya está confirmado con el nuevo', async () => {
    const m = await enMiOrden([PLATILLO_A]);
    m.orden.cambiarPrecio(PLATILLO_A, 160);
    m.orden.perderRespuesta('confirmar');
    await m.u.click(boton(m, 'Confirmar mi orden'));
    esUnaDuda(await aviso(m), true);
    elCanalLoEnsena(m);
    await within(m.hoja).findByText(/Tu orden está confirmada/);
    expect((await aviso(m)).textContent).toBe('Guacamole de la casa cambió de $145.00 a $160.00. Tu orden se confirmó con el precio nuevo.');
  });

  // @ac AC-11.1
  it('confirmar: con la ronda ya en la cocina', async () => {
    const m = await enMiOrden([PLATILLO_A]);
    m.orden.perderRespuesta('confirmar');
    await m.u.click(boton(m, 'Confirmar mi orden'));
    await aviso(m);
    m.entrada.fijarMiOrden(null);
    m.entrada.fijarComandas([COMANDA]);
    expect(await within(m.hoja).findByText('Tu ronda ya salió. ¿Quieres algo más?')).toBeInTheDocument();
    await seCalla(m);
  });

  // @ac AC-11.1
  it('confirmar: un cambio de la mesa que no es ése la deja', async () => {
    const m = await enMiOrden([PLATILLO_A]);
    m.orden.fallarUnaVez('confirmar', errorSimulado(0, 'SIN_RED', 'x')); // no llegó
    await m.u.click(boton(m, 'Confirmar mi orden'));
    await aviso(m);
    m.entrada.sentarOtro();
    await avanzar(200);
    esUnaDuda(await aviso(m), true);
  });

  // @ac AC-11.1
  it('confirmar con otra acción todavía en camino: también se va', async () => {
    const m = await enMiOrden([PLATILLO_A, PLATILLO_B]);
    const soltar = m.orden.retener('cambiar');
    await m.u.click(boton(m, 'Agregar uno de Tostadas de atún'));
    m.orden.perderRespuesta('confirmar');
    await m.u.click(boton(m, 'Confirmar mi orden'));
    soltar();
    esUnaDuda(await aviso(m), true);
    elCanalLoEnsena(m);
    await within(m.hoja).findByText(/Tu orden está confirmada/);
    await seCalla(m);
  });

  // @ac AC-11.5
  it('«No voy a pedir»: contado como listo, o con la primera ronda ya fuera (mi orden sigue sin existir)', async () => {
    const m = await enMiOrden();
    m.orden.perderRespuesta('noVoyAPedir');
    await m.u.click(boton(m, 'No voy a pedir'));
    await aviso(m);
    elCanalLoEnsena(m);
    await within(m.hoja).findByText(/Listo: no vas a pedir/);
    await seCalla(m);
  });

  // @ac AC-11.5
  it('«No voy a pedir»: con la primera ronda ya fuera, aunque mi orden siga sin existir', async () => {
    const m = await enMiOrden();
    m.orden.perderRespuesta('noVoyAPedir');
    await m.u.click(boton(m, 'No voy a pedir'));
    await aviso(m);
    m.entrada.fijarMiOrden(null, false);
    m.entrada.fijarComandas([COMANDA]);
    await waitFor(() => expect(within(m.hoja).queryByRole('button', { name: 'No voy a pedir' })).toBeNull());
    await seCalla(m);
  });

  // @ac AC-11.1
  it('lo que la mesa ya enseñó no se repite: deshecho en otra pestaña, confirmar es otro intento', async () => {
    const m = await enMiOrden([PLATILLO_A]);
    m.orden.perderRespuesta('confirmar');
    await m.u.click(boton(m, 'Confirmar mi orden'));
    await aviso(m);
    elCanalLoEnsena(m);
    await within(m.hoja).findByText(/Tu orden está confirmada/);
    await m.orden.servicio.deshacer();
    elCanalLoEnsena(m);
    await within(m.hoja).findByRole('button', { name: 'Confirmar mi orden' });
    await avanzar(700); // el botón que acaba de cambiar no atiende un toque pegado
    await m.u.click(boton(m, 'Confirmar mi orden'));
    await within(m.hoja).findByText(/Tu orden está confirmada/);
    expect(claves(m, 'confirmar')[1]).not.toBe(claves(m, 'confirmar')[0]);
    expect(m.orden.orden()!.estado).toBe('confirmada');
  });

  // @ac AC-11.5
  it('lo mismo con «No voy a pedir»: deshecho en otra pestaña, es otro intento', async () => {
    const m = await enMiOrden();
    m.orden.perderRespuesta('noVoyAPedir');
    await m.u.click(boton(m, 'No voy a pedir'));
    await aviso(m);
    elCanalLoEnsena(m);
    await within(m.hoja).findByText(/Listo: no vas a pedir/);
    await m.orden.servicio.deshacer();
    elCanalLoEnsena(m);
    await within(m.hoja).findByRole('button', { name: 'No voy a pedir' });
    await avanzar(700);
    await m.u.click(boton(m, 'No voy a pedir'));
    await within(m.hoja).findByText(/Listo: no vas a pedir/);
    expect(claves(m, 'noVoyAPedir')[1]).not.toBe(claves(m, 'noVoyAPedir')[0]);
    expect(m.orden.orden()!.estado).toBe('confirmada');
  });

  // @ac AC-11.1
  it('confirmar: si la ronda salió y en otra pestaña ya se arma otra orden, la duda no es de ésa', async () => {
    const m = await enMiOrden([PLATILLO_A]);
    m.orden.perderRespuesta('confirmar');
    await m.u.click(boton(m, 'Confirmar mi orden'));
    await aviso(m);
    m.orden.cerrarRonda();
    await m.orden.servicio.agregar(PLATILLO_B, 1, null);
    elCanalLoEnsena(m);
    await within(m.hoja).findByText('Tostadas de atún');
    await seCalla(m);
    await avanzar(700);
    await m.u.click(boton(m, 'Confirmar mi orden'));
    await within(m.hoja).findByText(/Tu orden está confirmada/);
    expect(m.orden.orden()!.estado).toBe('confirmada'); // con la clave de la otra, el servidor habría repetido aquella respuesta
  });

  // @ac AC-11.1
  it('confirmar: si en otra pestaña se quitó todo, no pide confirmar otra vez', async () => {
    const m = await enMiOrden([PLATILLO_A]);
    m.orden.perderRespuesta('confirmar');
    await m.u.click(boton(m, 'Confirmar mi orden'));
    await aviso(m);
    await m.orden.servicio.deshacer();
    await m.orden.servicio.quitar(m.orden.orden()!.items[0]!.id);
    elCanalLoEnsena(m);
    await waitFor(() => expect(within(m.hoja).queryByText('Guacamole de la casa')).toBeNull());
    await seCalla(m);
  });

  // @ac AC-11.5
  it('«No voy a pedir»: si en otra pestaña se deshizo y se agregó algo, ya no se duda', async () => {
    const m = await enMiOrden();
    m.orden.perderRespuesta('noVoyAPedir');
    await m.u.click(boton(m, 'No voy a pedir'));
    await aviso(m);
    await m.orden.servicio.deshacer();
    await m.orden.servicio.agregar(PLATILLO_A, 1, null);
    elCanalLoEnsena(m);
    await within(m.hoja).findByText('Guacamole de la casa');
    await seCalla(m);
  });

  // @ac AC-11.5
  it('un toque que iba a «No voy a pedir» no cae en el «Deshacer» que ocupó su lugar', async () => {
    const m = await enMiOrden();
    m.orden.perderRespuesta('noVoyAPedir');
    await m.u.click(boton(m, 'No voy a pedir'));
    await aviso(m);
    elCanalLoEnsena(m);
    // En un solo paso: con la máquina cargada, `userEvent` tarda más que la guarda.
    fireEvent.click(await within(m.hoja).findByRole('button', { name: 'Deshacer' }), { detail: 1 });
    expect(claves(m, 'deshacer')).toHaveLength(0);
    await avanzar(700);
    await m.u.click(boton(m, 'Deshacer'));
    await waitFor(() => expect(claves(m, 'deshacer')).toHaveLength(1));
  });
});

/**
 * La clave de un intento vale 24 h en el servidor: repetirla contesta «confirmada» aunque la orden ya se haya deshecho. Con
 * eso a la vista, la ronda esperaba para siempre a quien creía que ya había confirmado.
 */
describe.each([
  { que: 'confirmar', metodo: 'confirmar', rotulo: 'Confirmar mi orden', platillos: [PLATILLO_A], hecho: /Tu orden está confirmada/, deshecho: 'Tu confirmación se deshizo. Confirma tu orden otra vez.' },
  { que: '«No voy a pedir»', metodo: 'noVoyAPedir', rotulo: 'No voy a pedir', platillos: [], hecho: /Listo: no vas a pedir/, deshecho: 'Tu «No voy a pedir» se deshizo. Tócalo otra vez.' },
] as const)('$que: un 200 a una clave en duda no dice cómo está la orden ahora; lo dice la mesa', ({ metodo, rotulo, platillos, hecho, deshecho }) => {
  async function enDuda(): Promise<Mesa> {
    const m = await enMiOrden([...platillos]);
    m.orden.perderRespuesta(metodo);
    await m.u.click(boton(m, rotulo));
    esUnaDuda(await aviso(m), true);
    return m;
  }
  const seVe = (m: Mesa) => within(m.hoja).queryByText(hecho) !== null;
  /** Toca y espera, y dice si en algún momento se vio como hecho. */
  async function tocarOtraVez(m: Mesa) {
    let seVio = false;
    const mira = new MutationObserver(() => void (seVio ||= seVe(m)));
    mira.observe(m.hoja, { childList: true, subtree: true, characterData: true });
    await m.u.click(boton(m, rotulo));
    await avanzar(1_000);
    mira.disconnect();
    return seVio;
  }

  // @ac AC-11.1
  // @ac AC-11.5
  it.each([
    ['sin que esta pestaña llegara a verla hecha', true],
    ['antes de que esta pestaña lea la mesa', false],
  ])('deshecho en otra pestaña, %s: se dice, y el siguiente toque es otro intento', async (_cuando, leeLaMesa) => {
    const m = await enDuda();
    await m.orden.servicio.deshacer();
    if (leeLaMesa) {
      elCanalLoEnsena(m);
      await avanzar(500);
      esUnaDuda(await aviso(m), true); // la mesa enseña lo mismo que antes: todavía no se sabe
    }
    expect(await tocarOtraVez(m)).toBe(false);
    expect((await aviso(m)).textContent).toBe(deshecho);
    expect(m.orden.orden()!.estado).toBe('armando');

    await avanzar(700); // el mensaje cambió: un toque pegado no cuenta
    await m.u.click(boton(m, rotulo));
    await within(m.hoja).findByText(hecho);
    expect(m.orden.orden()!.estado).toBe('confirmada');
    expect(new Set(claves(m, metodo)).size).toBe(2);
    await seCalla(m);
  });

  // @ac AC-11.1
  // @ac AC-11.5
  it('si la primera lectura sale de una copia de antes del toque, no dice que se deshizo', async () => {
    const m = await enMiOrden([...platillos]);
    m.orden.fallarUnaVez(metodo, errorSimulado(0, 'SIN_RED', 'x')); // éste no llegó; el segundo sí
    await m.u.click(boton(m, rotulo));
    await aviso(m);
    const deAntes = m.orden.orden();
    const soltar = m.entrada.retener('estado');
    await m.u.click(boton(m, rotulo));
    await avanzar(50);
    const deAhora = m.orden.orden();
    expect(deAhora!.estado).toBe('confirmada');
    m.entrada.fijarMiOrden(deAntes, false);
    soltar();
    await avanzar(1);
    m.entrada.fijarMiOrden(deAhora, false);
    esUnaDuda(await aviso(m), true);
    const dichos = new Set<string>();
    const mira = new MutationObserver(() => void dichos.add(within(m.hoja).queryByRole('alert')?.textContent ?? ''));
    mira.observe(m.hoja, { childList: true, subtree: true, characterData: true });
    await within(m.hoja).findByText(hecho);
    mira.disconnect();
    expect([...dichos]).not.toContain(deshecho);
    await seCalla(m);
  });

  // @ac AC-11.1
  // @ac AC-11.5
  it('con la duda de la llamada encima, lo que la mesa enseña también suelta su clave', async () => {
    const m = await enDuda();
    m.orden.perderRespuesta('llamarMesero');
    await m.u.click(boton(m, 'Llamar al mesero'));
    await waitFor(async () => expect(await aviso(m)).toHaveTextContent(/tu mesero recibió el aviso/));
    elCanalLoEnsena(m);
    await within(m.hoja).findByText(hecho);
    await m.orden.servicio.deshacer();
    elCanalLoEnsena(m);
    await within(m.hoja).findByRole('button', { name: rotulo });
    await avanzar(700);
    await m.u.click(boton(m, rotulo));
    await within(m.hoja).findByText(hecho);
    expect(m.orden.orden()!.estado).toBe('confirmada');
    expect(new Set(claves(m, metodo)).size).toBe(2);
  });

  // @ac AC-11.1
  // @ac AC-11.5
  it('mientras no se lee la mesa sigue la duda; al leerla se ve hecho', async () => {
    const m = await enDuda();
    const soltar = m.entrada.retener('estado');
    expect(await tocarOtraVez(m)).toBe(false);
    esUnaDuda(await aviso(m), true);
    soltar();
    await within(m.hoja).findByText(hecho);
    await seCalla(m);
    expect(claves(m, metodo)).toHaveLength(2);
  });

  // @ac AC-11.1
  // @ac AC-11.5
  it('si la mesa no se puede leer sigue la duda, y otro toque repite el mismo intento', async () => {
    const m = await enDuda();
    m.entrada.fallarUnaVez('estado', errorSimulado(500, 'ERROR_INTERNO', 'x'));
    expect(await tocarOtraVez(m)).toBe(false);
    expect(await aviso(m)).toHaveTextContent(/no sabemos si/i);
    expect(boton(m, rotulo)).toBeEnabled();
    await m.u.click(boton(m, rotulo));
    await within(m.hoja).findByText(hecho);
    expect(new Set(claves(m, metodo)).size).toBe(1);
    await seCalla(m);
  });
});

describe('la llamada: la duda dura lo que dura la promesa (AC-12.3)', () => {
  // @ac AC-12.3
  it('a los 3 minutos otro toque ya sería otra llamada, así que el mensaje se va', async () => {
    const m = await enMiOrden();
    m.orden.perderRespuesta('llamarMesero');
    await m.u.click(boton(m, 'Llamar al mesero'));
    await aviso(m);
    await avanzar(170_000);
    const duda = await aviso(m);
    esUnaDuda(duda, true);
    const llamar = boton(m, 'Llamar al mesero');
    await hastaQueSeQuite(duda, 15_000);
    fireEvent.click(llamar, { detail: 1 }); // al irse el mensaje lo de abajo subió: un toque pegado no cuenta
    await seCalla(m);
    expect(claves(m, 'llamarMesero')).toHaveLength(1);
    await avanzar(700);
    await m.u.click(boton(m, 'Llamar al mesero'));
    await within(m.hoja).findByRole('button', { name: /Mesero avisado/ });
    expect(m.orden.avisosAlMesero()).toBe(2);
  });

  // @ac AC-12.3
  it('repetida a la mitad y otra vez sin respuesta: los 3 minutos cuentan desde la primera', async () => {
    const m = await enMiOrden();
    for (const _ of [1, 2]) {
      m.orden.perderRespuesta('llamarMesero');
      await m.u.click(boton(m, 'Llamar al mesero'));
      esUnaDuda(await aviso(m), true);
      await avanzar(90_500);
    }
    await seCalla(m);
    expect(m.orden.avisosAlMesero()).toBe(1);
  });

  // @ac AC-12.3
  it('repetida al final, al mesero no le llega dos veces: el servidor dice que ya está avisado', async () => {
    const m = await enMiOrden();
    m.orden.perderRespuesta('llamarMesero');
    await m.u.click(boton(m, 'Llamar al mesero'));
    await aviso(m);
    await avanzar(175_000); // clave nueva, y todavía dentro de los 3 minutos del servidor
    await m.u.click(boton(m, 'Llamar al mesero'));
    await within(m.hoja).findByRole('button', { name: /Mesero avisado/ });
    expect(claves(m, 'llamarMesero')[1]).not.toBe(claves(m, 'llamarMesero')[0]);
    expect(m.orden.avisosAlMesero()).toBe(1);
    expect(within(m.hoja).queryByRole('alert')).toBeNull();
  });

  // @ac AC-12.3
  it('al acabarse no se lleva la duda de una orden sin confirmar', async () => {
    const m = await enMiOrden([PLATILLO_A]);
    m.orden.perderRespuesta('llamarMesero');
    await m.u.click(boton(m, 'Llamar al mesero'));
    await aviso(m);
    await avanzar(100_000);
    m.orden.fallarUnaVez('confirmar', errorSimulado(0, 'SIN_RED', 'x'));
    await m.u.click(boton(m, 'Confirmar mi orden'));
    await within(m.hoja).findByText(DUDAS.confirmar.sinRed);
    await avanzar(90_000);
    expect((await aviso(m)).textContent).toBe(DUDAS.confirmar.sinRed);
  });

  // @ac AC-12.3
  it('ni otro aviso que se puso encima mientras tanto', async () => {
    const m = await enMiOrden([PLATILLO_A]);
    m.orden.perderRespuesta('llamarMesero');
    await m.u.click(boton(m, 'Llamar al mesero'));
    await aviso(m);
    await avanzar(100_000);
    m.orden.fallarUnaVez('confirmar', errorSimulado(422, 'VALIDACION', 'x'));
    await m.u.click(boton(m, 'Confirmar mi orden'));
    await within(m.hoja).findByText(/No pudimos/);
    await avanzar(90_000);
    expect(await aviso(m)).toHaveTextContent(/No pudimos/);
  });

  // @ac AC-12.3
  it('repetida al final y otra vez sin respuesta: se alcanza a leer', async () => {
    const m = await enMiOrden();
    m.orden.perderRespuesta('llamarMesero');
    await m.u.click(boton(m, 'Llamar al mesero'));
    await aviso(m);
    await avanzar(175_000);
    m.orden.fallarUnaVez('llamarMesero', errorSimulado(0, 'SIN_RED', 'x'));
    await m.u.click(boton(m, 'Llamar al mesero'));
    await avanzar(6_000);
    esUnaDuda(await aviso(m), true);
  });

  // @ac AC-12.3
  it('un «no» que llega después no se va con el plazo de la duda', async () => {
    const m = await enMiOrden();
    m.orden.perderRespuesta('llamarMesero');
    await m.u.click(boton(m, 'Llamar al mesero'));
    await aviso(m);
    await avanzar(100_000);
    m.orden.fallarUnaVez('llamarMesero', errorSimulado(422, 'VALIDACION', 'x'));
    await m.u.click(boton(m, 'Llamar al mesero'));
    expect(await aviso(m)).toHaveTextContent(/No pudimos/);
    await avanzar(82_000);
    expect(await aviso(m)).toHaveTextContent(/No pudimos/);
  });

  // @ac AC-12.3
  it('que ya se hubiera llamado tampoco la borra', async () => {
    const m = await enMiOrden([PLATILLO_A]);
    m.orden.perderRespuesta('confirmar');
    await m.u.click(boton(m, 'Confirmar mi orden'));
    const antes = (await aviso(m)).textContent;
    m.orden.fallarUnaVez('llamarMesero', errorSimulado(429, 'LLAMADA_RECIENTE', 'x', 60));
    await m.u.click(boton(m, 'Llamar al mesero'));
    await within(m.hoja).findByRole('button', { name: /Mesero avisado/ });
    expect(await aviso(m)).toHaveTextContent(antes!);
  });

  // @ac AC-12.3
  it('avisar al mesero no borra la duda de una orden sin confirmar', async () => {
    const m = await enMiOrden([PLATILLO_A]);
    m.orden.perderRespuesta('confirmar');
    await m.u.click(boton(m, 'Confirmar mi orden'));
    const antes = (await aviso(m)).textContent;
    await m.u.click(boton(m, 'Llamar al mesero'));
    await within(m.hoja).findByRole('button', { name: /Mesero avisado/ });
    expect(await aviso(m)).toHaveTextContent(antes!);
  });
});

describe('un «no» del servidor sigue siendo un no', () => {
  const NOES = [
    ['429', () => errorSimulado(429, 'DEMASIADAS_PETICIONES', 'x', 10), /Vamos un poco rápido/],
    ['401', () => errorSimulado(401, 'SIN_CREDENCIAL', 'x'), /Tu lugar en la mesa venció/],
    ['404', () => errorSimulado(404, 'RUTA_NO_ENCONTRADA', 'x'), /No pudimos/],
    ['422', () => errorSimulado(422, 'VALIDACION', 'x'), /No pudimos/],
  ] as const;

  // @ac AC-11.1
  it.each(NOES)('confirmar con %s', async (_codigo, error, texto) => {
    const m = await enMiOrden([PLATILLO_A]);
    m.orden.fallarUnaVez('confirmar', error());
    await m.u.click(boton(m, 'Confirmar mi orden'));
    expect(await aviso(m)).toHaveTextContent(texto);
    expect(await aviso(m)).not.toHaveTextContent(/no sabemos/i);
  });

  // @ac AC-11.5
  it('«No voy a pedir» con un 422: otro toque es otro intento', async () => {
    const m = await enMiOrden();
    m.orden.fallarUnaVez('noVoyAPedir', errorSimulado(422, 'VALIDACION', 'x'));
    await m.u.click(boton(m, 'No voy a pedir'));
    expect(await aviso(m)).toHaveTextContent(/No pudimos/);
    await m.u.click(boton(m, 'No voy a pedir'));
    await within(m.hoja).findByText(/Listo: no vas a pedir/);
    expect(claves(m, 'noVoyAPedir')[1]).not.toBe(claves(m, 'noVoyAPedir')[0]);
  });

  // @ac AC-12.3
  it.each(NOES)('llamar al mesero con %s', async (_codigo, error, texto) => {
    const m = await enMiOrden();
    m.orden.fallarUnaVez('llamarMesero', error());
    await m.u.click(boton(m, 'Llamar al mesero'));
    expect(await aviso(m)).toHaveTextContent(texto);
    expect(await aviso(m)).not.toHaveTextContent(/no sabemos/i);
  });
});
