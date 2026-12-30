/**
 * Confirmar, «No voy a pedir» y «Llamar al mesero» cuando la respuesta se pierde (T-4.142): el servidor **sí** lo hizo. El
 * teléfono no puede decir que no; dice que no sabe y que tocar otra vez no lo manda dos veces. Que eso sea cierto se
 * comprueba contra la base en `tests/integration/test_confirmar_una_vez_carreras.py` y `test_llamar_mesero.py`.
 */
import { waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { CODIGO_SEMILLA, errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { PLATILLO_A, PLATILLO_B } from '../../mocks/servicioOrdenSimulado';
import { abrirMiOrden, avanzar, montarMesa } from './utilesPrueba';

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

/** «Mi orden» abierta. La mesa no avisa de lo que hace la orden: lo enseña `elCanalLoEnsena`, cuando la prueba quiere. */
async function enMiOrden(platillos: string[] = []): Promise<Mesa> {
  const m = await montarMesa(RUTA, { orden: { alCambiar: () => undefined } });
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
    m.orden.perderRespuesta('confirmar');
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
    await m.u.click(await within(m.hoja).findByRole('button', { name: 'Deshacer' }));
    expect(claves(m, 'deshacer')).toHaveLength(0);
    await avanzar(700);
    await m.u.click(boton(m, 'Deshacer'));
    await waitFor(() => expect(claves(m, 'deshacer')).toHaveLength(1));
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
    esUnaDuda(await aviso(m), true);
    await avanzar(10_500);
    await seCalla(m);
    await m.u.click(boton(m, 'Llamar al mesero')); // al irse el mensaje lo de abajo subió: un toque pegado no cuenta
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
  it('repetida al final y otra vez sin respuesta: se alcanza a leer, y al mesero no le llega dos veces', async () => {
    const m = await enMiOrden();
    m.orden.perderRespuesta('llamarMesero');
    await m.u.click(boton(m, 'Llamar al mesero'));
    await aviso(m);
    await avanzar(175_000);
    m.orden.fallarUnaVez('llamarMesero', errorSimulado(0, 'SIN_RED', 'x'));
    await m.u.click(boton(m, 'Llamar al mesero'));
    await avanzar(6_000);
    esUnaDuda(await aviso(m), true);
    expect(claves(m, 'llamarMesero')[1]).not.toBe(claves(m, 'llamarMesero')[0]);
    expect(m.orden.avisosAlMesero()).toBe(1);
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
