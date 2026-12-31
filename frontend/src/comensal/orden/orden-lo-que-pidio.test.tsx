/**
 * T-4.131 (decisión B59): quien ya pidió ve de cada orden enviada lo que pidió, y «N de M listos» sólo sale mientras cuenta algo.
 * Desde T-4.152 (B65) la más reciente en la que pidió va en grande y las demás en un renglón que se abre.
 */
import { act, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MIEMBRO_CUENTA } from '../../mocks/servicioCuentaSimulado';
import { PLATILLO_A } from '../../mocks/servicioOrdenSimulado';
import { CODIGO_SEMILLA, errorSimulado } from '../../mocks/servicioEntradaSimulado';
import type { OpcionesCuentaSimulado, PartidaSimulada } from '../../mocks/servicioCuentaSimulado';
import { abrirMiOrden, avanzar, montarMesa, abrirCantidadYNota } from './utilesPrueba';
import { ENTRE_LECTURAS_DE_LAS_RONDAS_MS, useLecturaPorComandaNueva } from '../cuenta/useLecturaDeLasRondas';
import { abrirCampana, MI_MESA, alMenu, paginaAbierta, zonaDeComoVa } from '../mesa/utilesPrueba';

const RUTA = `/m/${CODIGO_SEMILLA}/menu`;
const OTRA_PERSONA = '00000000-0000-4000-8000-000000000099';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

type Estado = 'abierta' | 'atendida' | 'servida' | 'cancelada';
const comanda = (secuencia: number, estado: Estado) => ({ id: `00000000-0000-4000-8000-0000000c000${secuencia}`, secuencia, estado, creada_en: '2026-12-29T20:15:00Z' });

const GUACAMOLE: PartidaSimulada = { nombre: 'Guacamole de la casa', cantidad: 1, subtotalCentavos: 14500, ronda: 1 };
const TOSTADAS: PartidaSimulada = { nombre: 'Tostadas de atún', cantidad: 2, subtotalCentavos: 37000, ronda: 1 };
const AGUA: PartidaSimulada = { nombre: 'Agua de jamaica', cantidad: 1, subtotalCentavos: 9500, ronda: 2 };

/** La mesa con sus rondas ya enviadas y «Mi orden» a la vista. */
async function conRondas(partidas: PartidaSimulada[], comandas = [comanda(1, 'abierta')], cuenta: OpcionesCuentaSimulado = {}) {
  const mesa = await montarMesa(RUTA, { cuenta: { partidas, ...cuenta } });
  await act(async () => mesa.entrada.fijarComandas(comandas));
  const hoja = await abrirMiOrden(mesa.u);
  await avanzar(0);
  return { ...mesa, hoja };
}

/** Con lo mío ya enviado, «Cerrar mi cuenta» está en la campana (B67). */
async function cerrarDesdeLaCampana(u: Parameters<typeof abrirCampana>[0]) {
  const hoja = await abrirCampana(u);
  await u.click(within(hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
}

/** Lo pedido en la orden `n`, esté en grande o en su renglón. */
const loPedido = (n: number) => screen.queryByRole('list', { name: `Lo que pediste en la orden ${n}` });
/** Lo que suma lo mío en la orden `n` (lo que antes decía «Lo tuyo»); `null` si no hay suma que decir. */
const loSuyo = (n: number) => (loPedido(n)!.closest('details') ?? loPedido(n)!.parentElement!).querySelector('[data-total]')?.textContent ?? null;
const enLaPagina = () => screen.getByRole('main', { name: MI_MESA });
/** La orden ya salió: abajo está «Ver cómo va mi orden», «Pedir algo más» o, cerrada la cuenta, «Mi cuenta». */
const salio = () => within(document.querySelector<HTMLElement>('[data-pie]')!).findByRole('button', { name: /Ver cómo va mi orden|Pedir algo más|^Mi cuenta$/ });
/** El renglón de una orden que no va en grande. */
const otraOrden = (n: number) => within(zonaDeComoVa('otras')).getByText(`Orden ${n}`).closest<HTMLElement>('[aria-atomic="true"]')!;
const renglones = (n: number) =>
  within(loPedido(n)!)
    .getAllByRole('listitem')
    .map((li) => li.textContent);
const lecturas = (mesa: { cuenta: { llamadas: { metodo: string }[] } }) => mesa.cuenta.llamadas.filter((l) => l.metodo === 'obtener').length;
const contador = () => screen.queryByText(/de \d+ listos/);

describe('«N de M listos» sólo mientras cuenta algo (AC-11.6)', () => {
  // @ac AC-11.6
  it('sale mientras la mesa no haya enviado nada, y ya no al salir la ronda ni mientras se prepara o ya está servida', async () => {
    const { u, entrada } = await montarMesa(RUTA, { entrada: { ocupados: 1 } });
    await abrirMiOrden(u);
    expect(screen.getByText('0 de 2 listos')).toBeInTheDocument();
    for (const estado of ['abierta', 'atendida', 'servida'] as const) {
      await act(async () => entrada.fijarComandas([comanda(1, estado)]));
      await salio();
      expect(contador()).toBeNull();
    }
    // La mesa y la orden de cada quien siguen ahí.
    expect(screen.getByRole('group', { name: 'Comensales en la mesa' })).toBeInTheDocument();
  });

  // @ac AC-11.6
  it('vuelve cuando alguien agrega algo, y se va otra vez cuando eso sale', async () => {
    const { u, entrada } = await montarMesa(RUTA, { entrada: { ocupados: 1 } });
    const otro = entrada.miembros()[0]!.id;
    await abrirMiOrden(u);
    await act(async () => entrada.fijarComandas([comanda(1, 'abierta')]));
    await salio();
    expect(contador()).toBeNull();

    await act(async () => entrada.fijarMiembro(otro, { items: [{ platillo_id: '00000000-0000-4000-8000-0000000f0001', nombre: 'Flan', cantidad: 1, notas: null }] }));
    expect(await screen.findByText('0 de 2 listos')).toBeInTheDocument();

    await act(async () => {
      entrada.fijarMiembro(otro, { items: null });
      entrada.fijarComandas([comanda(1, 'abierta'), comanda(2, 'abierta')]);
    });
    await waitFor(() => zonaDeComoVa('otras'));
    expect(contador()).toBeNull();
  });

  const FLAN = { platillo_id: '00000000-0000-4000-8000-0000000f0001', nombre: 'Flan', cantidad: 1, notas: null };

  // @ac AC-11.6
  it('quien agregó y quitó después de la ronda no lo trae de vuelta: una orden vacía no es algo sin enviar', async () => {
    const { u, entrada } = await montarMesa(RUTA, { entrada: { ocupados: 1 } });
    const otro = entrada.miembros()[0]!.id;
    await abrirMiOrden(u);
    await act(async () => entrada.fijarComandas([comanda(1, 'abierta')]));
    await salio();
    await act(async () => entrada.fijarMiembro(otro, { items: [] }));
    await avanzar(0);
    expect(contador()).toBeNull();
  });

  // @ac AC-11.6
  it('quien está solo y agrega algo después de la ronda vuelve a ver «0 de 1»: lo suyo también cuenta', async () => {
    const { u, entrada } = await montarMesa(RUTA);
    await abrirMiOrden(u);
    await act(async () => entrada.fijarComandas([comanda(1, 'abierta')]));
    await salio();
    expect(contador()).toBeNull();
    const yo = entrada.miembros().at(-1)?.id ?? MIEMBRO_CUENTA;
    await act(async () => entrada.fijarMiembro(yo, { items: [FLAN] }));
    expect(await screen.findByText('0 de 1 listos')).toBeInTheDocument();
  });

  // @ac AC-11.6
  it('con un solo comensal tampoco queda «0 de 1» después de enviar', async () => {
    const { u, entrada } = await montarMesa(RUTA);
    await abrirMiOrden(u);
    expect(screen.getByText('0 de 1 listos')).toBeInTheDocument();
    await act(async () => entrada.fijarComandas([comanda(1, 'abierta')]));
    await salio();
    expect(contador()).toBeNull();
  });

  // @ac AC-11.6, AC-11.5
  it('quien dijo «No voy a pedir» cuenta como listo mientras no salga la ronda', async () => {
    const { u, entrada } = await montarMesa(RUTA, { entrada: { ocupados: 1 } });
    await abrirMiOrden(u);
    const otro = entrada.miembros()[0]!.id;
    await act(async () => entrada.fijarMiembro(otro, { estado: 'listo', items: [] }));
    expect(await screen.findByText('1 de 2 listos')).toBeInTheDocument();
  });

  // @ac AC-11.6
  it('con la cuenta cerrada y con la cuenta pagada no sale', async () => {
    const { u, entrada } = await montarMesa(RUTA);
    await abrirMiOrden(u);
    expect(contador()).not.toBeNull();
    for (const fase of ['cuenta_cerrada', 'pagada'] as const) {
      await act(async () => entrada.fijarFase(fase));
      // Cerrada la cuenta ya no hay «Mi orden»: la mesa se ve desde la hoja si seguía abierta.
      await salio();
      expect(contador()).toBeNull();
    }
  });
});

describe('de cada orden, lo que pedí en ella (AC-12.7)', () => {
  // @ac AC-12.7
  it('cantidad, nombre, precio y lo que suma, cada ronda lo suyo', async () => {
    await conRondas([GUACAMOLE, TOSTADAS, AGUA], [comanda(1, 'servida'), comanda(2, 'abierta')]);
    expect(renglones(1)).toEqual(['1 × Guacamole de la casa$145.00', '2 × Tostadas de atún$370.00']);
    expect(loSuyo(1)).toBe('$515.00');
    expect(renglones(2)).toEqual(['Agua de jamaica$95.00']);
    expect(loSuyo(2)).toBe('$95.00');
    // La más reciente va en grande; la anterior, en su renglón con cómo va.
    expect(otraOrden(1)).toHaveTextContent('Orden 1 · Servida');
    expect(within(zonaDeComoVa()).getByText('Tu mesero ya tiene la orden')).toBeInTheDocument();
  });

  // @ac AC-12.7
  it('sólo lo que pidió esa persona, aunque se haya quedado con la cuenta de otra, y lo suyo suma lo que dice su cuenta', async () => {
    const deOtra: PartidaSimulada = { nombre: 'Cerveza', cantidad: 2, subtotalCentavos: 13000, ronda: 1, pidio: OTRA_PERSONA };
    await conRondas([GUACAMOLE, deOtra]);
    expect(renglones(1)).toEqual(['Guacamole de la casa$145.00']);
    expect(loSuyo(1)).toBe('$145.00');
  });

  // @ac AC-12.7
  it('sin cuentas ajenas, lo pintado en todas las rondas suma el consumo de la cuenta', async () => {
    const { cuenta } = await conRondas([GUACAMOLE, TOSTADAS, AGUA], [comanda(1, 'servida'), comanda(2, 'servida')]);
    const sumas = [1, 2].map((n) => Number(loSuyo(n)!.replace(/[^0-9.]/g, '')) * 100);
    expect(sumas[0]! + sumas[1]!).toBe(cuenta.cuenta().consumo_centavos);
  });

  // @ac AC-12.7
  it('lo que aún no sale no aparece en ninguna ronda ni suma', async () => {
    await conRondas([GUACAMOLE, { ...AGUA, ronda: null }]);
    expect(renglones(1)).toEqual(['Guacamole de la casa$145.00']);
    expect(loSuyo(1)).toBe('$145.00');
    expect(enLaPagina()).not.toHaveTextContent('Agua de jamaica');
  });

  // @ac AC-12.7
  it('lo que el personal cancela se dice ahí y deja de sumar', async () => {
    const mesa = await conRondas([GUACAMOLE, TOSTADAS]);
    expect(loSuyo(1)).toBe('$515.00');
    await act(async () => {
      mesa.cuenta.cambiarPartidas([GUACAMOLE, { ...TOSTADAS, cancelada: true }]);
      mesa.entrada.fijarComandas([comanda(1, 'abierta')]);
    });
    await avanzar(5_000); // en 5 s o menos, a mano
    expect(renglones(1)).toEqual(['Guacamole de la casa$145.00', '2 × Tostadas de atún(cancelado por el personal) · no se cobra']);
    expect(loSuyo(1)).toBe('$145.00');
  });

  // @ac AC-12.7
  it('lo cancelado se ve como en «Mi cuenta», y lo que sí se cobra no', async () => {
    await conRondas([GUACAMOLE, { ...TOSTADAS, cancelada: true }]);
    const [vigente, cancelado] = within(loPedido(1)!).getAllByRole('listitem');
    expect(within(cancelado!).getByText('(cancelado por el personal) · no se cobra')).toHaveClass('noSeCobra');
    expect(vigente!.querySelector('.noSeCobra')).toBeNull();
  });

  // @ac AC-12.7
  it('si todo lo de una ronda se canceló no hay suma: ni un $0 que parezca cierto', async () => {
    await conRondas([{ ...GUACAMOLE, cancelada: true }], [comanda(1, 'cancelada')]);
    expect(renglones(1)).toEqual(['Guacamole de la casa(cancelado por el personal) · no se cobra']);
    expect(enLaPagina()).not.toHaveTextContent('$');
  });

  // @ac AC-12.7
  it('quien no pidió en esa ronda la ve sin renglones', async () => {
    await conRondas([AGUA], [comanda(1, 'servida'), comanda(2, 'abierta')]);
    expect(otraOrden(1)).toHaveTextContent('Orden 1 · Servida');
    expect(loPedido(1)).toBeNull();
    expect(loPedido(2)).not.toBeNull(); // el control: en la que sí pidió están
  });

  // @ac AC-12.7
  it('con un servidor que todavía no dice la ronda, se ve cómo va y nada de lo pedido', async () => {
    const mesa = await conRondas([{ ...GUACAMOLE, ronda: undefined }]);
    expect(lecturas(mesa)).toBeGreaterThan(0);
    expect(within(enLaPagina()).getByText('Tu mesero ya tiene la orden')).toBeInTheDocument();
    expect(loPedido(1)).toBeNull();
    expect(enLaPagina()).not.toHaveTextContent('$');
  });

  // @ac AC-12.7
  it('mientras llegan las partidas la ronda se ve como antes, y luego aparecen', async () => {
    const mesa = await montarMesa(RUTA, { cuenta: { partidas: [GUACAMOLE] } });
    const soltar = mesa.cuenta.retener('obtener');
    await act(async () => mesa.entrada.fijarComandas([comanda(1, 'abierta')]));
    await abrirMiOrden(mesa.u);
    expect(within(enLaPagina()).getByText('Tu mesero ya tiene la orden')).toBeInTheDocument();
    expect(enLaPagina()).not.toHaveTextContent('$');
    await act(async () => soltar());
    expect(loSuyo(1)).toBe('$145.00');
  });

  // @ac AC-12.7
  it('si la lectura falla la ronda se ve como antes y se vuelve a pedir sola', async () => {
    const mesa = await montarMesa(RUTA, { cuenta: { partidas: [GUACAMOLE] } });
    mesa.cuenta.fallarUnaVez('obtener', errorSimulado(503, 'SERVICIO_OCUPADO'));
    await act(async () => mesa.entrada.fijarComandas([comanda(1, 'abierta')])); // la adelantada falla
    mesa.cuenta.fallarUnaVez('obtener', errorSimulado(503, 'SERVICIO_OCUPADO')); // y la de al abrir
    await abrirMiOrden(mesa.u);
    await avanzar(0);
    expect(lecturas(mesa)).toBe(2);
    expect(loPedido(1)).toBeNull();
    expect(enLaPagina()).not.toHaveTextContent('$');
    await avanzar(5_000);
    expect(loSuyo(1)).toBe('$145.00');
    expect(lecturas(mesa)).toBe(3);
  });

  // @ac AC-12.7
  it('una lectura vieja que contesta después no pinta encima de la nueva', async () => {
    const mesa = await montarMesa(RUTA, { cuenta: { partidas: [GUACAMOLE, TOSTADAS] } });
    await act(async () => mesa.entrada.fijarComandas([comanda(1, 'abierta')]));
    const soltarLaVieja = mesa.cuenta.retener('obtener');
    await abrirMiOrden(mesa.u);
    const soltarLaNueva = mesa.cuenta.retener('obtener');
    await act(async () => {
      mesa.cuenta.cambiarPartidas([GUACAMOLE, { ...TOSTADAS, cancelada: true }]);
      mesa.entrada.fijarComandas([comanda(1, 'abierta')]);
    });
    await avanzar(ENTRE_LECTURAS_DE_LAS_RONDAS_MS);
    expect(lecturas(mesa)).toBe(3);
    await act(async () => soltarLaNueva());
    expect(loSuyo(1)).toBe('$145.00');
    await act(async () => soltarLaVieja());
    expect(loSuyo(1)).toBe('$145.00');
  });
});

describe('los renglones no le ponen otro botón bajo el dedo (T-4.131)', () => {
  /** El testigo: un botón de abajo de la página, que abre una hoja. Antes era «Llamar al mesero», que ahora está en la campana. */
  const ajustes = () => enLaHoja('Mis ajustes');
  const seAbrieron = () => screen.queryByRole('dialog', { name: 'Mis ajustes' }) !== null;
  const enLaHoja = (nombre: string) => within(screen.getByRole('main', { name: MI_MESA })).getByRole('button', { name: nombre });

  /**
   * El reloj del enfriamiento, parado: el de las pruebas avanza también con el tiempo real, y con la máquina cargada los
   * toques de un mismo caso pasaban de los 600 ms. Devuelve cómo adelantarlo.
   */
  function pararElReloj() {
    let ahora = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => ahora);
    return (ms: number) => void (ahora += ms);
  }

  /** «Mi orden» abierta hace rato, con la ronda enviada y la cuenta todavía en camino: red lenta. */
  async function esperandoLosRenglones() {
    const mesa = await montarMesa(RUTA, { cuenta: { partidas: [GUACAMOLE, TOSTADAS] } });
    const soltar = mesa.cuenta.retener('obtener');
    await act(async () => mesa.entrada.fijarComandas([comanda(1, 'abierta')]));
    await abrirMiOrden(mesa.u);
    await avanzar(2_000);
    expect(loPedido(1)).toBeNull();
    return { ...mesa, llegan: () => act(async () => soltar()) };
  }

  // @ac AC-12.7
  it('al llegar, el toque de los primeros 600 ms no cierra y no abre nada; pasados, sí', async () => {
    const mesa = await esperandoLosRenglones();
    const pasan = pararElReloj();
    await mesa.llegan();
    expect(loPedido(1)).not.toBeNull();
    // Con lo mío ya enviado, «Cerrar mi cuenta» se fue a la campana (B67): lo que sube a su sitio tampoco responde.
    expect(screen.queryByRole('button', { name: 'Cerrar mi cuenta' })).toBeNull();
    for (const nombre of ['Agregar a alguien', 'Mis ajustes', 'Ver cómo va mi orden']) await mesa.u.click(enLaHoja(nombre));
    await avanzar(0);
    expect(seAbrieron()).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('main', { name: MI_MESA })).toBeInTheDocument();

    // Las cifras a mano: comparar con la constante no la vigilaría.
    pasan(599);
    await mesa.u.click(ajustes());
    await avanzar(0);
    expect(seAbrieron()).toBe(false);
    pasan(1);
    await mesa.u.click(ajustes());
    await avanzar(0);
    expect(seAbrieron()).toBe(true);
  });

  // @ac AC-12.7
  it('sin renglones nuevos el toque pasa a la primera: el control de que sólo los detiene lo que acaba de crecer', async () => {
    const mesa = await esperandoLosRenglones();
    await mesa.u.click(ajustes());
    await avanzar(0);
    expect(seAbrieron()).toBe(true);
  });

  // @ac AC-12.7
  it('también cuando sale otra ronda con la hoja abierta', async () => {
    const mesa = await conRondas([GUACAMOLE]);
    await avanzar(2_000);
    pararElReloj();
    await act(async () => mesa.entrada.fijarComandas([comanda(1, 'abierta'), comanda(2, 'abierta')]));
    await mesa.u.click(ajustes());
    await avanzar(0);
    expect(seAbrieron()).toBe(false);
  });

  // @ac AC-12.7
  it('y cuando aparece el contador, que empuja todo lo demás', async () => {
    const mesa = await montarMesa(RUTA, { entrada: { ocupados: 1 } });
    await act(async () => mesa.entrada.fijarComandas([comanda(1, 'abierta')]));
    await abrirMiOrden(mesa.u);
    await avanzar(2_000);
    expect(contador()).toBeNull();
    pararElReloj();
    await act(async () => mesa.entrada.fijarMiembro(mesa.entrada.miembros()[0]!.id, { items: [{ platillo_id: '00000000-0000-4000-8000-0000000f0001', nombre: 'Flan', cantidad: 1, notas: null }] }));
    expect(contador()).not.toBeNull();
    await mesa.u.click(ajustes());
    await avanzar(0);
    expect(seAbrieron()).toBe(false);
  });

  // @ac AC-12.7
  it('lo que no cambia el alto no detiene el toque', async () => {
    const mesa = await conRondas([GUACAMOLE], [comanda(1, 'abierta')], {});
    await avanzar(2_000);
    pararElReloj(); // así, un enfriamiento de más no se escaparía con el tiempo real
    await act(async () => mesa.cuenta.cambiarPartidas([{ ...GUACAMOLE }]));
    await act(async () => mesa.entrada.fijarComandas([comanda(1, 'abierta')]));
    await avanzar(0);
    await mesa.u.click(ajustes());
    await avanzar(0);
    expect(seAbrieron()).toBe(true);
  });

  // @ac AC-12.7
  it('cerrar la página quita la espera: al reabrirla sólo cuenta la de recién abierta', async () => {
    const mesa = await esperandoLosRenglones();
    const pasan = pararElReloj();
    await mesa.llegan();
    await alMenu(mesa.u);
    await abrirMiOrden(mesa.u);
    pasan(600);
    await mesa.u.click(ajustes());
    await avanzar(0);
    expect(seAbrieron()).toBe(true);
  });

  // @ac AC-12.7
  it('también cuando el personal cancela un platillo mío: su renglón crece aunque la ronda siga igual', async () => {
    const mesa = await conRondas([GUACAMOLE, TOSTADAS]);
    await avanzar(6_000);
    const pasan = pararElReloj();
    await act(async () => {
      mesa.cuenta.cambiarPartidas([GUACAMOLE, { ...TOSTADAS, cancelada: true }]);
      mesa.entrada.fijarComandas([comanda(1, 'abierta')]);
    });
    await avanzar(0);
    expect(renglones(1)[1]).toContain('cancelado por el personal');
    await mesa.u.click(ajustes());
    await avanzar(0);
    expect(seAbrieron()).toBe(false);
    pasan(600);
    await mesa.u.click(ajustes());
    await avanzar(0);
    expect(seAbrieron()).toBe(true);
  });

  // @ac AC-12.7
  it('lo mío sin enviar que trae la cuenta no enciende la espera: el siguiente «+» cuenta', async () => {
    const mesa = await conRondas([GUACAMOLE]);
    await act(async () => void (await mesa.orden.servicio.agregar(PLATILLO_A, 1, null)));
    await avanzar(12_000); // que ni la lectura pendiente de ese cambio quede a menos de 5 s
    await abrirCantidadYNota(mesa.u, mesa.hoja);
    await avanzar(1000);
    const mas = () => enLaHoja('Agregar uno de Guacamole de la casa');
    pararElReloj();
    mesa.cuenta.cambiarPartidas([GUACAMOLE, { ...GUACAMOLE, ronda: null }]);
    const antes = lecturas(mesa);
    await mesa.u.click(mas());
    await avanzar(0);
    expect(lecturas(mesa)).toBe(antes + 1); // la cuenta ya llegó con esa partida sin ronda
    await mesa.u.click(mas());
    await avanzar(0);
    expect(mesa.orden.orden()!.items[0]!.cantidad).toBe(3);
  });

  // @ac AC-12.7
  it('el teclado y la flecha de la página pasan', async () => {
    const mesa = await esperandoLosRenglones();
    pararElReloj();
    await mesa.llegan();
    ajustes().focus();
    await mesa.u.keyboard('{Enter}');
    await avanzar(0);
    expect(seAbrieron()).toBe(true);
    await mesa.u.keyboard('{Escape}');
    await act(async () => mesa.entrada.fijarComandas([comanda(1, 'abierta'), comanda(2, 'abierta')]));
    await alMenu(mesa.u);
    expect(screen.queryByRole('main', { name: MI_MESA })).toBeNull();
  });
});

describe('si la lectura falla no quedan los renglones de antes (AC-12.7)', () => {
  const CADUCA: [string, () => ReturnType<typeof errorSimulado>][] = [
    ['429', () => errorSimulado(429, 'DEMASIADAS_PETICIONES', 'Espera.', 30)],
    ['503', () => errorSimulado(503, 'SERVICIO_OCUPADO', 'Ocupado.', 30)],
    ['sin red', () => errorSimulado(0, 'SIN_RED', 'Sin red.')],
  ];

  // @ac AC-12.7
  it.each(CADUCA)('con %s se quitan, y vuelven al contestar', async (_nombre, fallo) => {
    const mesa = await conRondas([GUACAMOLE, TOSTADAS]);
    expect(loSuyo(1)).toBe('$515.00');
    await alMenu(mesa.u);
    mesa.cuenta.cambiarPartidas([GUACAMOLE, { ...TOSTADAS, cancelada: true }]);
    await act(async () => mesa.entrada.fijarComandas([comanda(1, 'abierta')]));
    mesa.cuenta.fallarUnaVez('obtener', fallo());
    await abrirMiOrden(mesa.u);
    await avanzar(0);
    expect(loPedido(1)).toBeNull();
    expect(enLaPagina()).not.toHaveTextContent('$');
    await avanzar(40_000);
    expect(loSuyo(1)).toBe('$145.00');
  });

  // @ac AC-12.7
  it('mientras una lectura nueva va en camino, los que había se quedan', async () => {
    const mesa = await conRondas([GUACAMOLE]);
    const soltar = mesa.cuenta.retener('obtener');
    await act(async () => mesa.entrada.fijarComandas([comanda(1, 'atendida')]));
    await avanzar(0);
    expect(lecturas(mesa)).toBe(3);
    expect(loSuyo(1)).toBe('$145.00');
    await act(async () => soltar());
  });
});

describe('las peticiones que añade (T-4.131)', () => {
  const PLAZO = ENTRE_LECTURAS_DE_LAS_RONDAS_MS;
  /** Otro agrega, se une o confirma: llega un estado nuevo de la mesa con las mismas rondas. */
  const cambioDeOtro = (mesa: { entrada: { fijarComandas: (c: ReturnType<typeof comanda>[]) => void } }) => act(async () => mesa.entrada.fijarComandas([comanda(1, 'abierta')]));
  /** La hoja abierta y su lectura hecha hace más de un plazo: dos, la adelantada y la de al abrir. */
  async function conOtro() {
    const mesa = await montarMesa(RUTA, { cuenta: { partidas: [GUACAMOLE, TOSTADAS] } });
    await act(async () => mesa.entrada.fijarComandas([comanda(1, 'abierta')]));
    await abrirMiOrden(mesa.u);
    await avanzar(PLAZO + 1_000);
    expect(lecturas(mesa)).toBe(2);
    return mesa;
  }

  // @ac AC-12.7
  it('65 cambios de otros en 42 s dan 10 lecturas o menos, y la última trae lo último', async () => {
    const mesa = await conOtro();
    for (let i = 1; i <= 65; i += 1) {
      if (i === 65) mesa.cuenta.cambiarPartidas([GUACAMOLE, { ...TOSTADAS, cancelada: true }]);
      await cambioDeOtro(mesa);
      await avanzar(42_000 / 65);
    }
    await avanzar(PLAZO);
    expect(lecturas(mesa) - 2).toBeLessThanOrEqual(10);
    expect(lecturas(mesa) - 2).toBeGreaterThanOrEqual(8); // no es que dejara de leer
    expect(loSuyo(1)).toBe('$145.00');
  });

  // @ac AC-12.7
  it('una ronda que cambia se lee al instante, sin esperar el plazo', async () => {
    const mesa = await conOtro();
    await cambioDeOtro(mesa);
    await avanzar(0);
    expect(lecturas(mesa)).toBe(3);
    await cambioDeOtro(mesa);
    await avanzar(1_000);
    expect(lecturas(mesa)).toBe(3); // dentro del plazo, queda pendiente
    await act(async () => mesa.entrada.fijarComandas([comanda(1, 'atendida')]));
    await avanzar(0);
    expect(lecturas(mesa)).toBe(4);
    await avanzar(PLAZO);
    expect(lecturas(mesa)).toBe(4); // la pendiente iba en ésa
  });

  // @ac AC-12.7
  it('con el reloj del teléfono atrasado una hora, un cambio de la mesa se sigue leyendo en 5 s', async () => {
    const mesa = await conOtro();
    vi.setSystemTime(Date.now() - 3_600_000);
    await cambioDeOtro(mesa);
    await avanzar(5_000);
    expect(lecturas(mesa)).toBe(3);
  });

  // @ac AC-12.7
  it('al cerrar la hoja se cancela la lectura pendiente', async () => {
    const mesa = await conOtro();
    await cambioDeOtro(mesa);
    await cambioDeOtro(mesa);
    await avanzar(0);
    expect(lecturas(mesa)).toBe(3);
    await alMenu(mesa.u);
    await avanzar(PLAZO * 3);
    expect(lecturas(mesa)).toBe(3);
  });

  // @ac AC-12.7
  it('si entra otra persona en este teléfono, la pendiente se cambia por una ya', async () => {
    const mesa = await conOtro();
    await cambioDeOtro(mesa);
    await cambioDeOtro(mesa);
    await avanzar(0);
    expect(lecturas(mesa)).toBe(3); // la segunda quedó pendiente
    await act(async () => {
      mesa.entrada.expirarToken();
      mesa.entrada.fijarComandas([comanda(1, 'abierta')]);
    });
    await avanzar(500);
    expect(lecturas(mesa)).toBe(4);
  });

  // @ac AC-12.7
  it('la que quedó pendiente con la página oculta sale al volver, aunque la mesa no haya cambiado', async () => {
    const mesa = await conOtro();
    await cambioDeOtro(mesa);
    await cambioDeOtro(mesa);
    await avanzar(0);
    expect(lecturas(mesa)).toBe(3);
    const visibilidad = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    await avanzar(PLAZO * 3);
    expect(lecturas(mesa)).toBe(3);
    visibilidad.mockReturnValue('visible');
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    await avanzar(0);
    expect(lecturas(mesa)).toBe(4);
  });

  // @ac AC-12.7
  it('una al abrir «Mi orden» con una ronda enviada y una por cada cambio de las rondas, sin sondeo', async () => {
    const mesa = await montarMesa(RUTA, { cuenta: { partidas: [GUACAMOLE] } });
    await act(async () => mesa.entrada.fijarComandas([comanda(1, 'abierta')]));
    await avanzar(120_000);
    expect(lecturas(mesa)).toBe(1); // la adelantada
    await abrirMiOrden(mesa.u);
    await avanzar(0);
    expect(lecturas(mesa)).toBe(2);
    await avanzar(120_000);
    expect(lecturas(mesa)).toBe(2); // nada se repite con el reloj

    await act(async () => mesa.entrada.fijarComandas([comanda(1, 'atendida')]));
    await avanzar(0);
    expect(lecturas(mesa)).toBe(3);
  });

  // @ac AC-12.7
  it('sin ninguna ronda enviada, abrir «Mi orden» no lee la cuenta', async () => {
    const mesa = await montarMesa(RUTA);
    await abrirMiOrden(mesa.u);
    await avanzar(60_000);
    expect(lecturas(mesa)).toBe(0);
  });

  // @ac AC-12.7
  it('con la página oculta no sale ninguna, y al volver sí', async () => {
    const mesa = await conRondas([GUACAMOLE]);
    expect(lecturas(mesa)).toBe(2);
    const visibilidad = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    await act(async () => mesa.entrada.fijarComandas([comanda(1, 'atendida')]));
    await avanzar(120_000);
    expect(lecturas(mesa)).toBe(2);
    visibilidad.mockReturnValue('visible');
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    await avanzar(2_000);
    expect(lecturas(mesa)).toBe(3);
    expect(within(enLaPagina()).getByRole('heading', { name: 'Tu comida se está preparando' })).toBeInTheDocument();
  });
});

describe('lo que «Mi orden» deja leído no se enseña como cierto en otro lado (T-4.131)', () => {
  const barra = () => screen.findByRole('button', { name: /^Mi cuenta/ });
  /** Sale la ronda 1, se abre y se cierra «Mi orden» (la cuenta queda leída «pidiendo»), y sale la 2 sin abrirla. */
  async function leidaYCrecida() {
    const mesa = await conRondas([GUACAMOLE]);
    expect(loSuyo(1)).toBe('$145.00');
    await alMenu(mesa.u);
    mesa.cuenta.cambiarPartidas([GUACAMOLE, { nombre: 'Parrillada', cantidad: 1, subtotalCentavos: 48000, ronda: 2 }]);
    await act(async () => mesa.entrada.fijarComandas([comanda(1, 'abierta'), comanda(2, 'abierta')]));
    return mesa;
  }

  // @ac AC-29.5
  it('si el personal cierra la cuenta y su lectura falla, la barra no dice el total de antes', async () => {
    const mesa = await leidaYCrecida();
    mesa.cuenta.fallarUnaVez('obtener', errorSimulado(503, 'SERVICIO_OCUPADO', 'Ocupado.', 30));
    await act(async () => mesa.cuenta.cerrarPorPersonal('Marisol'));
    await avanzar(0);
    expect(await barra()).toHaveTextContent(/^Mi cuenta →$/);
  });

  // @ac AC-29.5
  it('y con la lectura buena dice el total de ahora', async () => {
    const mesa = await leidaYCrecida();
    await act(async () => mesa.cuenta.cerrarPorPersonal('Marisol'));
    await paginaAbierta(/cuenta/i); // leída, se abre sola: la barra sale al volver al menú
    await alMenu(mesa.u);
    expect(await barra()).toHaveTextContent('Mi cuenta · $625.00');
  });

  // @ac AC-29.6
  it('otra persona en este teléfono no recibe la cuenta que iba en camino', async () => {
    const mesa = await montarMesa(RUTA, { cuenta: { partidas: [GUACAMOLE] } });
    await act(async () => mesa.entrada.fijarComandas([comanda(1, 'abierta')]));
    await avanzar(0);
    mesa.cuenta.cambiarPartidas([GUACAMOLE]); // la de al abrir trae un 200, no un 304
    const soltar = mesa.cuenta.retener('obtener');
    await abrirMiOrden(mesa.u);
    expect(lecturas(mesa)).toBe(2); // la adelantada y la de al abrir, que es la retenida
    // Vence el pase: se vuelve a entrar como otro miembro, en una mesa sin rondas enviadas.
    await act(async () => {
      mesa.entrada.expirarToken();
      mesa.entrada.fijarComandas([]);
    });
    await avanzar(5_000);
    await act(async () => soltar());
    await avanzar(0);
    const lasDeAntes = lecturas(mesa);
    mesa.cuenta.retener('obtener'); // la de la persona nueva todavía no llega
    await avanzar(1_000);
    await mesa.u.click(screen.getByRole('button', { name: 'Cerrar mi cuenta' }));
    await avanzar(0);
    expect(lecturas(mesa)).toBeGreaterThan(lasDeAntes);
    expect(within(screen.getByRole('main', { name: /cuenta/i })).queryAllByText(/145\.00/)).toEqual([]);
  });
});

describe('la cuenta que cerró el personal y todavía no se lee no se enseña como abierta (T-4.131)', () => {
  const hojaDeCuenta = () => screen.getByRole('main', { name: /cuenta/i });
  const enLaCuenta = () => within(hojaDeCuenta());
  const boton = () => enLaCuenta().queryByRole('button', { name: 'Cerrar mi cuenta' });
  /** Sale una ronda, la persona no abre nada (la cuenta queda leída «pidiendo»), el personal la cierra y ella toca «Mi cuenta». */
  async function cierreSinLeer(antesDeCerrar: (mesa: Awaited<ReturnType<typeof montarMesa>>) => void) {
    const mesa = await montarMesa(RUTA, { cuenta: { partidas: [GUACAMOLE] } });
    await act(async () => mesa.entrada.fijarComandas([comanda(1, 'abierta')]));
    await avanzar(0);
    expect(lecturas(mesa)).toBe(1);
    antesDeCerrar(mesa);
    await act(async () => mesa.cuenta.cerrarPorPersonal('Marisol'));
    await avanzar(0);
    await mesa.u.click(screen.getByRole('button', { name: /^Mi cuenta/ }));
    await avanzar(0);
    return mesa;
  }

  // @ac AC-29.5
  it('con la lectura en camino se dice que carga: ni el botón de cerrar ni la propina', async () => {
    let soltar = () => {};
    await cierreSinLeer((mesa) => (soltar = mesa.cuenta.retener('obtener')));
    expect(hojaDeCuenta()).toHaveAccessibleName('Mi cuenta');
    expect(enLaCuenta().getByText('Cargando tu cuenta…')).toBeInTheDocument();
    expect(boton()).toBeNull();
    expect(enLaCuenta().queryByText('¿Dejas propina?')).toBeNull();
    await act(async () => soltar());
    await avanzar(0);
    expect(enLaCuenta().getAllByText('Marisol cerró tu cuenta.')).toHaveLength(1);
    expect(boton()).toBeNull();
  });

  // @ac AC-29.5
  it('con la lectura fallando no dice que la cuenta sigue como estaba', async () => {
    await cierreSinLeer((mesa) => mesa.cuenta.fallarUnaVez('obtener', errorSimulado(0, 'SIN_RED', 'Sin red.')));
    expect(enLaCuenta().getByRole('alert')).toHaveTextContent(/^Sin conexión\. Revisa tu red e inténtalo otra vez\.$/);
    expect(boton()).toBeNull();
    await avanzar(5_000);
    expect(enLaCuenta().getAllByText('Marisol cerró tu cuenta.')).toHaveLength(1);
    expect(enLaCuenta().queryByRole('alert')).toBeNull();
  });

  /** «Cerrar mi cuenta» propio, con el aviso de la mesa antes que la respuesta y la lectura que nace de él retenida. */
  async function cierroYElAvisoLlegaAntes(preparar: (mesa: Awaited<ReturnType<typeof montarMesa>>) => void = () => {}) {
    const mesa = await conRondas([GUACAMOLE]);
    await cerrarDesdeLaCampana(mesa.u);
    await paginaAbierta('Cerrar mi cuenta');
    await avanzar(1_000);
    preparar(mesa);
    const soltarRespuesta = mesa.cuenta.retenerRespuesta('cerrar');
    const soltarLectura = mesa.cuenta.retener('obtener');
    const elBoton = boton()!;
    const antes = lecturas(mesa);
    await mesa.u.click(elBoton);
    await avanzar(0);
    expect(lecturas(mesa)).toBeGreaterThan(antes); // el aviso ya llegó: de él nace la lectura retenida
    return { mesa, elBoton, soltarRespuesta, soltarLectura };
  }
  const botonIntacto = (elBoton: HTMLElement) => {
    expect(elBoton).toBeInTheDocument();
    expect(elBoton).toHaveFocus();
    expect(enLaCuenta().queryByText('Cargando tu cuenta…')).toBeNull();
  };

  // @ac AC-29.5
  it.each(['primero la respuesta', 'primero la lectura'])('mi propio cierre no desmonta el botón ni suelta el foco: %s', async (orden) => {
    const { elBoton, soltarRespuesta, soltarLectura } = await cierroYElAvisoLlegaAntes();
    botonIntacto(elBoton);
    const pasos = orden === 'primero la respuesta' ? [soltarRespuesta, soltarLectura] : [soltarLectura, soltarRespuesta];
    for (const soltar of pasos) {
      await act(async () => soltar());
      await avanzar(0);
      expect(enLaCuenta().getAllByText('Cerraste tu cuenta.')).toHaveLength(1);
    }
  });

  // @ac AC-29.5
  it('mientras va mi cierre, la barra no dice el total de antes', async () => {
    const { mesa } = await cierroYElAvisoLlegaAntes();
    await alMenu(mesa.u);
    await avanzar(0);
    expect(screen.getByRole('button', { name: /^Mi cuenta/ })).toHaveTextContent(/^Mi cuenta →$/);
  });

  // @ac AC-29.5
  it('si la respuesta de mi cierre se pierde y la lectura del aviso llega después, se vuelve a leer', async () => {
    const { soltarRespuesta, soltarLectura } = await cierroYElAvisoLlegaAntes((mesa) => mesa.cuenta.perderRespuesta('cerrar'));
    await act(async () => soltarRespuesta());
    await avanzar(0);
    await act(async () => soltarLectura());
    await avanzar(0);
    expect(enLaCuenta().getAllByText('Cerraste tu cuenta.')).toHaveLength(1);
  });
});

describe('la cuenta se pide una vez por lo que la cambia (AC-12.7)', () => {
  // @ac AC-12.7
  it('con «Mi orden» a la vista, el cierre del personal la pide una sola vez', async () => {
    const mesa = await conRondas([GUACAMOLE]);
    await avanzar(ENTRE_LECTURAS_DE_LAS_RONDAS_MS + 1_000);
    const antes = lecturas(mesa);
    await act(async () => mesa.cuenta.cerrarPorPersonal('Marisol'));
    await avanzar(0);
    expect(lecturas(mesa) - antes).toBe(1);
  });

  // @ac AC-12.7
  it('abrir la cuenta desde «Mi orden» la vuelve a leer', async () => {
    const mesa = await conRondas([GUACAMOLE]);
    await avanzar(1_000);
    const antes = lecturas(mesa);
    await cerrarDesdeLaCampana(mesa.u);
    await paginaAbierta('Cerrar mi cuenta');
    await avanzar(0);
    expect(lecturas(mesa) - antes).toBe(1);
  });
});

describe('lo que oye el lector de pantalla (AC-12.7)', () => {
  // @ac AC-12.7
  it('cómo va cada orden, y no todo lo que se pidió en ella', async () => {
    await conRondas([GUACAMOLE, AGUA], [comanda(1, 'servida'), comanda(2, 'abierta')]);
    expect(zonaDeComoVa('otras')).toHaveAttribute('aria-atomic', 'false');
    expect(otraOrden(1)).toHaveAttribute('aria-atomic', 'true');
    expect(otraOrden(1)).not.toContainElement(loPedido(1));
    const enGrande = zonaDeComoVa();
    expect(enGrande).not.toContainElement(loPedido(2));
    expect(enGrande).not.toHaveTextContent('Agua de jamaica');
  });
});

describe('los renglones ya están cuando se abre «Mi orden» (AC-12.7)', () => {
  const lista = () => loPedido(1);
  const seAbrenLosAjustes = async (mesa: { u: { click: (e: Element) => Promise<void> } }) => {
    await mesa.u.click(within(screen.getByRole('main', { name: MI_MESA })).getByRole('button', { name: 'Mis ajustes' }));
    await avanzar(0);
    return screen.queryByRole('dialog', { name: 'Mis ajustes' }) !== null;
  };

  // @ac AC-12.7
  it('con la hoja cerrada: una al cargar una mesa con rondas, una por comanda nueva y ninguna por lo demás', async () => {
    const mesa = await montarMesa(RUTA, { cuenta: { partidas: [GUACAMOLE] }, entrada: { ocupados: 1 }, preparar: ({ entrada }) => entrada.fijarComandas([comanda(1, 'abierta')]) });
    await avanzar(0);
    expect(lecturas(mesa)).toBe(1);
    for (const estado of ['atendida', 'servida'] as const) await act(async () => mesa.entrada.fijarComandas([comanda(1, estado)]));
    await act(async () => mesa.entrada.fijarMiembro(mesa.entrada.miembros()[0]!.id, { items: [{ platillo_id: '00000000-0000-4000-8000-0000000f0001', nombre: 'Flan', cantidad: 1, notas: null }] }));
    await avanzar(60_000);
    expect(lecturas(mesa)).toBe(1);
    await act(async () => mesa.entrada.fijarComandas([comanda(1, 'servida'), comanda(2, 'abierta')]));
    await avanzar(60_000);
    expect(lecturas(mesa)).toBe(2);
  });

  // @ac AC-12.7
  it('se pintan en el mismo pintado en que se abre, y el primer toque ya cuenta', async () => {
    const mesa = await montarMesa(RUTA, { cuenta: { partidas: [GUACAMOLE] } });
    await act(async () => mesa.entrada.fijarComandas([comanda(1, 'abierta')]));
    await avanzar(0);
    mesa.cuenta.retener('obtener'); // la de al abrir no llega: lo que se ve es lo adelantado
    await abrirMiOrden(mesa.u);
    expect(lista()).not.toBeNull();
    expect(await seAbrenLosAjustes(mesa)).toBe(true);
  });

  // @ac AC-12.7
  it.each([
    ['un 304', false],
    ['un 200 que dice lo mismo', true],
  ])('%s al abrir no mueve nada: el toque pasa', async (_nombre, conOtraVersion) => {
    const mesa = await montarMesa(RUTA, { cuenta: { partidas: [GUACAMOLE] } });
    await act(async () => mesa.entrada.fijarComandas([comanda(1, 'abierta')]));
    await avanzar(0);
    if (conOtraVersion) mesa.cuenta.cambiarPartidas([GUACAMOLE]);
    const soltar = mesa.cuenta.retener('obtener');
    await abrirMiOrden(mesa.u);
    let ahora = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => ahora);
    await act(async () => soltar());
    ahora += 1;
    expect(lecturas(mesa)).toBe(2);
    expect(await seAbrenLosAjustes(mesa)).toBe(true);
  });

  // @ac AC-12.7
  it('si la adelantada falla no se insiste con la hoja cerrada: se lee al abrir', async () => {
    const mesa = await montarMesa(RUTA, { cuenta: { partidas: [GUACAMOLE] } });
    mesa.cuenta.fallarUnaVez('obtener', errorSimulado(503, 'SERVICIO_OCUPADO'));
    await act(async () => mesa.entrada.fijarComandas([comanda(1, 'abierta')]));
    await avanzar(120_000);
    expect(lecturas(mesa)).toBe(1);
    await abrirMiOrden(mesa.u);
    await avanzar(0);
    expect(lecturas(mesa)).toBe(2);
    expect(lista()).not.toBeNull();
  });

  // @ac AC-12.7
  it('con la página oculta no sale, y al volver sí', async () => {
    const mesa = await montarMesa(RUTA, { cuenta: { partidas: [GUACAMOLE] } });
    const visibilidad = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    await act(async () => mesa.entrada.fijarComandas([comanda(1, 'abierta')]));
    await avanzar(120_000);
    expect(lecturas(mesa)).toBe(0);
    visibilidad.mockReturnValue('visible');
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    await avanzar(2_000);
    expect(lecturas(mesa)).toBe(1);
  });

  // @ac AC-12.7
  it('con la página oculta no lee, aunque llegue una comanda nueva; la lee con la siguiente que llegue a la vista', () => {
    const leer = vi.fn(() => Promise.resolve());
    const visibilidad = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const { rerender } = renderHook((p: { comandas: { id: string }[] }) => useLecturaPorComandaNueva('yo', p.comandas, false, leer), { initialProps: { comandas: [comanda(1, 'abierta')] } });
    expect(leer).not.toHaveBeenCalled();
    visibilidad.mockReturnValue('visible');
    rerender({ comandas: [comanda(1, 'abierta')] });
    expect(leer).toHaveBeenCalledTimes(1);
  });

  // @ac AC-12.7
  it('a otra persona en este teléfono se le adelanta la suya', async () => {
    const mesa = await montarMesa(RUTA, { cuenta: { partidas: [GUACAMOLE] } });
    await act(async () => mesa.entrada.fijarComandas([comanda(1, 'abierta')]));
    await avanzar(0);
    expect(lecturas(mesa)).toBe(1);
    await act(async () => {
      mesa.entrada.expirarToken();
      mesa.entrada.fijarComandas([comanda(1, 'abierta')]);
    });
    await avanzar(5_000);
    expect(lecturas(mesa)).toBe(2);
  });
});
