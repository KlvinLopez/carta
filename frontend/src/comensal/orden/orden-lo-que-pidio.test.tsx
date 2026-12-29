/**
 * T-4.131 (decisión B59): quien ya pidió ve debajo de cada ronda lo que pidió, y «N de M listos» sólo sale mientras cuenta algo.
 */
import { act, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA, errorSimulado } from '../../mocks/servicioEntradaSimulado';
import type { OpcionesCuentaSimulado, PartidaSimulada } from '../../mocks/servicioCuentaSimulado';
import { abrirMiOrden, avanzar, montarMesa } from './utilesPrueba';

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

const rondas = () => screen.getByRole('status', { name: 'Las rondas de la mesa' });
const loPedido = (n: number) => within(rondas()).queryByRole('list', { name: `Lo que pediste en la ronda ${n}` });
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
      await screen.findByText(/Ronda 1:/);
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
    await screen.findByText(/Ronda 1:/);
    expect(contador()).toBeNull();

    await act(async () => entrada.fijarMiembro(otro, { items: [{ platillo_id: '00000000-0000-4000-8000-0000000f0001', nombre: 'Flan', cantidad: 1, notas: null }] }));
    expect(await screen.findByText('0 de 2 listos')).toBeInTheDocument();

    await act(async () => {
      entrada.fijarMiembro(otro, { items: null });
      entrada.fijarComandas([comanda(1, 'abierta'), comanda(2, 'abierta')]);
    });
    await screen.findByText(/Ronda 2:/);
    expect(contador()).toBeNull();
  });

  // @ac AC-11.6
  it('con un solo comensal tampoco queda «0 de 1» después de enviar', async () => {
    const { u, entrada } = await montarMesa(RUTA);
    await abrirMiOrden(u);
    expect(screen.getByText('0 de 1 listos')).toBeInTheDocument();
    await act(async () => entrada.fijarComandas([comanda(1, 'abierta')]));
    await screen.findByText(/Ronda 1:/);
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
      await screen.findByText(/Ronda 1:/);
      expect(contador()).toBeNull();
    }
  });
});

describe('debajo de cada ronda, lo que pedí en ella (AC-12.7)', () => {
  // @ac AC-12.7
  it('cantidad, nombre, precio y lo que suma, cada ronda lo suyo', async () => {
    await conRondas([GUACAMOLE, TOSTADAS, AGUA], [comanda(1, 'servida'), comanda(2, 'abierta')]);
    expect(renglones(1)).toEqual(['1 × Guacamole de la casa$145.00', '2 × Tostadas de atún$370.00', 'Lo tuyo$515.00']);
    expect(renglones(2)).toEqual(['1 × Agua de jamaica$95.00', 'Lo tuyo$95.00']);
    // Junto a cómo va esa ronda, en el mismo renglón de la lista.
    expect(loPedido(1)!.parentElement).toHaveTextContent('Ronda 1: Servida');
    expect(loPedido(2)!.parentElement).toHaveTextContent('Ronda 2: Enviada al mesero');
  });

  // @ac AC-12.7
  it('sólo lo que pidió esa persona, aunque se haya quedado con la cuenta de otra, y lo suyo suma lo que dice su cuenta', async () => {
    const deOtra: PartidaSimulada = { nombre: 'Cerveza', cantidad: 2, subtotalCentavos: 13000, ronda: 1, pidio: OTRA_PERSONA };
    await conRondas([GUACAMOLE, deOtra]);
    expect(renglones(1)).toEqual(['1 × Guacamole de la casa$145.00', 'Lo tuyo$145.00']);
  });

  // @ac AC-12.7
  it('sin cuentas ajenas, lo pintado en todas las rondas suma el consumo de la cuenta', async () => {
    const { cuenta } = await conRondas([GUACAMOLE, TOSTADAS, AGUA], [comanda(1, 'servida'), comanda(2, 'servida')]);
    const sumas = [1, 2].map((n) => Number(renglones(n).at(-1)!.replace(/[^0-9.]/g, '')) * 100);
    expect(sumas[0]! + sumas[1]!).toBe(cuenta.cuenta().consumo_centavos);
  });

  // @ac AC-12.7
  it('lo que aún no sale no aparece en ninguna ronda ni suma', async () => {
    await conRondas([GUACAMOLE, { ...AGUA, ronda: null }]);
    expect(renglones(1)).toEqual(['1 × Guacamole de la casa$145.00', 'Lo tuyo$145.00']);
    expect(rondas()).not.toHaveTextContent('Agua de jamaica');
  });

  // @ac AC-12.7
  it('lo que el personal cancela se dice ahí y deja de sumar', async () => {
    const mesa = await conRondas([GUACAMOLE, TOSTADAS]);
    expect(renglones(1).at(-1)).toBe('Lo tuyo$515.00');
    await act(async () => {
      mesa.cuenta.cambiarPartidas([GUACAMOLE, { ...TOSTADAS, cancelada: true }]);
      mesa.entrada.fijarComandas([comanda(1, 'abierta')]);
    });
    await avanzar(0);
    expect(renglones(1)).toEqual(['1 × Guacamole de la casa$145.00', '2 × Tostadas de atún (cancelado por el personal)no se cobra', 'Lo tuyo$145.00']);
  });

  // @ac AC-12.7
  it('si todo lo de una ronda se canceló no hay suma: ni un $0 que parezca cierto', async () => {
    await conRondas([{ ...GUACAMOLE, cancelada: true }], [comanda(1, 'cancelada')]);
    expect(renglones(1)).toEqual(['1 × Guacamole de la casa (cancelado por el personal)no se cobra']);
    expect(rondas()).not.toHaveTextContent('$');
  });

  // @ac AC-12.7
  it('quien no pidió en esa ronda la ve sin renglones', async () => {
    await conRondas([AGUA], [comanda(1, 'servida'), comanda(2, 'abierta')]);
    expect(within(rondas()).getByText('Servida')).toBeInTheDocument();
    expect(loPedido(1)).toBeNull();
    expect(loPedido(2)).not.toBeNull(); // el control: en la que sí pidió están
  });

  // @ac AC-12.7
  it('con un servidor que todavía no dice la ronda, las rondas se ven como antes', async () => {
    const mesa = await conRondas([{ ...GUACAMOLE, ronda: undefined }]);
    expect(lecturas(mesa)).toBeGreaterThan(0);
    expect(within(rondas()).getByText('Enviada al mesero')).toBeInTheDocument();
    expect(loPedido(1)).toBeNull();
    expect(rondas()).not.toHaveTextContent('$');
  });

  // @ac AC-12.7
  it('mientras llegan las partidas la ronda se ve como antes, y luego aparecen', async () => {
    const mesa = await montarMesa(RUTA, { cuenta: { partidas: [GUACAMOLE] } });
    await act(async () => mesa.entrada.fijarComandas([comanda(1, 'abierta')]));
    const soltar = mesa.cuenta.retener('obtener');
    await abrirMiOrden(mesa.u);
    expect(within(rondas()).getByText('Enviada al mesero')).toBeInTheDocument();
    expect(rondas()).not.toHaveTextContent('$');
    await act(async () => soltar());
    expect(renglones(1).at(-1)).toBe('Lo tuyo$145.00');
  });

  // @ac AC-12.7
  it('si la lectura falla la ronda se ve como antes y se vuelve a pedir sola', async () => {
    const mesa = await montarMesa(RUTA, { cuenta: { partidas: [GUACAMOLE] } });
    await act(async () => mesa.entrada.fijarComandas([comanda(1, 'abierta')]));
    mesa.cuenta.fallarUnaVez('obtener', errorSimulado(503, 'SERVICIO_OCUPADO'));
    await abrirMiOrden(mesa.u);
    await avanzar(0);
    expect(lecturas(mesa)).toBe(1);
    expect(loPedido(1)).toBeNull();
    expect(rondas()).not.toHaveTextContent('$');
    await avanzar(5_000);
    expect(renglones(1).at(-1)).toBe('Lo tuyo$145.00');
    expect(lecturas(mesa)).toBe(2);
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
    await avanzar(0);
    await act(async () => soltarLaNueva());
    expect(renglones(1).at(-1)).toBe('Lo tuyo$145.00');
    await act(async () => soltarLaVieja());
    expect(renglones(1).at(-1)).toBe('Lo tuyo$145.00');
  });
});

describe('las peticiones que añade (T-4.131)', () => {
  // @ac AC-12.7
  it('una al abrir «Mi orden» con una ronda enviada y una por cada cambio de la mesa; sin sondeo y sin la hoja, ninguna', async () => {
    const mesa = await montarMesa(RUTA, { cuenta: { partidas: [GUACAMOLE] } });
    await act(async () => mesa.entrada.fijarComandas([comanda(1, 'abierta')]));
    await avanzar(120_000);
    expect(lecturas(mesa)).toBe(0); // con la hoja cerrada

    await abrirMiOrden(mesa.u);
    await avanzar(0);
    expect(lecturas(mesa)).toBe(1);
    await avanzar(120_000);
    expect(lecturas(mesa)).toBe(1); // nada se repite con el reloj

    await act(async () => mesa.entrada.fijarComandas([comanda(1, 'atendida')]));
    await avanzar(0);
    expect(lecturas(mesa)).toBe(2);

    await mesa.u.click(screen.getByRole('button', { name: 'Cerrar mi orden' }));
    await act(async () => mesa.entrada.fijarComandas([comanda(1, 'servida')]));
    await avanzar(1_000);
    expect(lecturas(mesa)).toBe(2);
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
    expect(lecturas(mesa)).toBe(1);
    const visibilidad = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    await act(async () => mesa.entrada.fijarComandas([comanda(1, 'atendida')]));
    await avanzar(120_000);
    expect(lecturas(mesa)).toBe(1);
    visibilidad.mockReturnValue('visible');
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    await avanzar(2_000);
    expect(lecturas(mesa)).toBe(2);
    expect(within(rondas()).getByText('En preparación')).toBeInTheDocument();
  });
});
