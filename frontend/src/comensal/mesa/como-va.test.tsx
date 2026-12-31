/**
 * T-4.152 (Spec 012, B65): en qué va lo que pedí. El aviso de que el mesero ya tiene la orden, los tres pasos y «Comida
 * entregada». Todo sobre lo que pinta «Mi mesa»: nada de funciones sueltas.
 */
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PartidaSimulada } from '../../mocks/servicioCuentaSimulado';
import { CODIGO_SEMILLA, errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { PLATILLO_A } from '../../mocks/servicioOrdenSimulado';
import { dejarCuenta, paginaCuenta } from '../cuenta/utilesPrueba';
import { abrirMiOrden, avanzar, montarMesa } from '../orden/utilesPrueba';
import { MI_MESA, abrirCampana, hayPagina, paginaAbierta, tocar, zonaDeComoVa } from './utilesPrueba';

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
const comanda = (secuencia: number, estado: Estado) => ({ id: `00000000-0000-4000-8000-0000000c000${secuencia}`, secuencia, estado, creada_en: '2026-12-31T20:15:00Z' });

const MOLE: PartidaSimulada = { nombre: 'Mole negro de Oaxaca', cantidad: 1, subtotalCentavos: 38500, ronda: 1 };
const ENSALADA: PartidaSimulada = { nombre: 'Ensalada de nopales', cantidad: 1, subtotalCentavos: 10500, ronda: 1 };
const FLAN: PartidaSimulada = { nombre: 'Flan de cajeta', cantidad: 2, subtotalCentavos: 19000, ronda: 2 };

/** La mesa con sus órdenes ya enviadas y «Mi mesa» a la vista. */
async function conOrdenes(partidas: PartidaSimulada[], comandas = [comanda(1, 'abierta')], otros = {}) {
  const mesa = await montarMesa(RUTA, { cuenta: { partidas }, ...otros });
  await act(async () => mesa.entrada.fijarComandas(comandas));
  const pagina = await abrirMiOrden(mesa.u);
  await avanzar(0);
  return { ...mesa, pagina };
}

const poner = async (mesa: { entrada: { fijarComandas: (c: ReturnType<typeof comanda>[]) => void } }, comandas: ReturnType<typeof comanda>[]) => {
  await act(async () => mesa.entrada.fijarComandas(comandas));
  await avanzar(0);
};

const pie = () => within(document.querySelector<HTMLElement>('[data-pie]')!);
const estado = () => zonaDeComoVa();
const pasos = () =>
  within(screen.getByRole('list', { name: 'Cómo va la orden' }))
    .getAllByRole('listitem')
    .map((li) => `${li.textContent}${li.getAttribute('aria-current') === 'step' ? ' *' : ''}`);
const renglonDeLaOrden = (n: number) => within(zonaDeComoVa('otras')).getByText(`Orden ${n}`).closest<HTMLElement>('[aria-atomic="true"]')!;
const loPedido = (n: number) => screen.queryByRole('list', { name: `Lo que pediste en la orden ${n}` });
const renglones = (n: number) =>
  within(loPedido(n)!)
    .getAllByRole('listitem')
    .map((li) => li.textContent);
const enLaCocina = async (partidas = [MOLE, ENSALADA]) => {
  const mesa = await conOrdenes(partidas, [comanda(1, 'atendida')]);
  return mesa;
};

/** El reloj de verdad detenido: cuánto falta para que un toque vuelva a contar se dice a mano. */
function pararElReloj() {
  let ahora = Date.now();
  vi.spyOn(Date, 'now').mockImplementation(() => ahora);
  return (ms: number) => void (ahora += ms);
}

describe('al salir la orden, el mesero ya la tiene (AC-50.12)', () => {
  // @ac AC-50.12
  it('se va «Confirmar», dice que el mesero la tiene y ofrece ver cómo va', async () => {
    const mesa = await montarMesa(RUTA);
    await act(async () => void (await mesa.orden.servicio.agregar(PLATILLO_A, 1, null)));
    const pagina = await abrirMiOrden(mesa.u);
    expect(within(pagina).getByRole('button', { name: /^Confirmar mi orden/ })).toBeInTheDocument();
    await act(async () => mesa.orden.cerrarRonda());
    await poner(mesa, [comanda(1, 'abierta')]);
    expect(estado()).toHaveTextContent('Tu mesero ya tiene la ordenCuando la tome, pasa a la cocina.');
    expect(within(pagina).queryByRole('button', { name: /^Confirmar/ })).toBeNull();
    expect(screen.queryByRole('list', { name: 'Cómo va la orden' })).toBeNull();

    await tocar(mesa.u, pie().getByRole('button', { name: 'Ver cómo va mi orden' }));
    await avanzar(0);
    expect(pasos()).toEqual(['Enviada *', 'En la cocina', 'Servida']);
    expect(within(estado()).getByRole('heading', { name: 'Tu mesero ya tiene la orden' })).toBeInTheDocument();
  });

  // @ac AC-50.12
  it('las zonas que se anuncian no llevan nombre: en un iPhone esconderían lo de dentro', async () => {
    await conOrdenes([MOLE, FLAN], [comanda(1, 'atendida'), comanda(2, 'abierta')]);
    for (const zona of [zonaDeComoVa(), zonaDeComoVa('otras')]) {
      expect(zona).not.toHaveAttribute('aria-label');
      expect(zona).not.toHaveAttribute('aria-labelledby');
    }
  });

  // @ac AC-50.12
  it('lo que ya salió queda debajo del aviso, con su foto, su nota y lo que suma', async () => {
    const mesa = await conOrdenes([{ ...MOLE, notas: 'Sin ajonjolí' }, ENSALADA]);
    expect(renglones(1)).toEqual(['Mole negro de Oaxaca«Sin ajonjolí»$385.00', 'Ensalada de nopales$105.00']);
    expect(within(mesa.pagina).getByRole('heading', { name: 'Mi orden' }).parentElement).toHaveTextContent('Mi orden$490.00');
  });

  // @ac AC-50.12
  it('mientras armo otra, no hay aviso: la orden de antes es un renglón', async () => {
    const mesa = await conOrdenes([MOLE]);
    await act(async () => void (await mesa.orden.servicio.agregar(PLATILLO_A, 1, null)));
    await avanzar(0);
    expect(screen.queryByText('Tu mesero ya tiene la orden')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ver cómo va mi orden' })).toBeNull();
    expect(renglonDeLaOrden(1)).toHaveTextContent('Orden 1 · Enviada');
    expect(pie().getByRole('button', { name: /^Confirmar mi orden/ })).toBeInTheDocument();
  });
});

describe('tres pasos con lo que pedí en esa orden (AC-50.16)', () => {
  // @ac AC-50.16
  it('al tocar «Atender» se enciende «En la cocina», con mi mole y mi ensalada debajo, sin tocar nada', async () => {
    const mesa = await conOrdenes([MOLE, ENSALADA]);
    await poner(mesa, [comanda(1, 'atendida')]);
    expect(pasos()).toEqual(['Enviada', 'En la cocina *', 'Servida']);
    expect(within(estado()).getByRole('heading', { name: 'Tu comida se está preparando' })).toBeInTheDocument();
    expect(estado()).toHaveTextContent('Aquí vas a ver cuando la sirvan.');
    expect(renglones(1)).toEqual(['Mole negro de Oaxaca$385.00', 'Ensalada de nopales$105.00']);
    expect(within(mesa.pagina).getByRole('heading', { name: 'Lo que pediste' }).parentElement).toHaveTextContent('$490.00');
    // La gente, después de los pasos.
    const gente = within(mesa.pagina).getByRole('group', { name: 'Comensales en la mesa' });
    expect(screen.getByRole('list', { name: 'Cómo va la orden' }).compareDocumentPosition(gente)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(within(mesa.pagina).getByRole('heading', { name: 'En la mesa 7' })).toBeInTheDocument();
    expect(pie().getByRole('button', { name: 'Pedir algo más' })).toBeInTheDocument();
  });

  // @ac AC-50.16
  it('con «Pedir algo más» se vuelve al menú', async () => {
    const mesa = await enLaCocina();
    await tocar(mesa.u, pie().getByRole('button', { name: 'Pedir algo más' }));
    await avanzar(0);
    expect(hayPagina()).toBeNull();
  });

  // @ac AC-50.16
  // @ac AC-50.24
  it('«Llamar al mesero» abre la hoja de la campana, y al cerrarla el foco vuelve al botón', async () => {
    const mesa = await enLaCocina();
    const llamar = pie().getByRole('button', { name: 'Llamar al mesero' });
    await tocar(mesa.u, llamar);
    const hoja = await screen.findByRole('dialog', { name: '¿Qué necesitas?' });
    expect(within(hoja).getByRole('button', { name: 'Llamar al mesero' })).toBeInTheDocument();
    await mesa.u.click(within(hoja).getByRole('button', { name: 'Cerrar' }));
    await avanzar(0);
    expect(llamar).toHaveFocus();
  });
});

describe('sin prometer lo que no se sabe (AC-50.17)', () => {
  // @ac AC-50.17
  it('en la cocina no hay minutos, porcentaje ni quién viene, y el brillo no se anuncia', async () => {
    const mesa = await conOrdenes([MOLE], [comanda(1, 'atendida')]);
    await avanzar(20 * 60_000);
    expect(estado().textContent).not.toMatch(/\d|min|%|porciento|llega en|viene/i);
    expect(screen.getByRole('list', { name: 'Cómo va la orden' }).textContent).not.toMatch(/\d|%/);
    const brillo = estado().querySelector('[data-brillo]');
    expect(brillo).not.toBeNull();
    expect(brillo).toHaveAttribute('aria-hidden', 'true');
    expect(mesa.pagina.querySelector('progress, [role="progressbar"]')).toBeNull();
  });

  // @ac AC-50.17
  it('sólo en la cocina hay brillo', async () => {
    const mesa = await conOrdenes([MOLE], [comanda(1, 'servida')]);
    expect(mesa.pagina.querySelector('[data-brillo]')).toBeNull();
  });
});

describe('varias órdenes: la más reciente en grande (AC-50.18)', () => {
  // @ac AC-50.18
  it('las entradas servidas y los postres recién enviados: los postres en grande y «Orden 1 · Servida»', async () => {
    const mesa = await conOrdenes([MOLE, ENSALADA, FLAN], [comanda(1, 'servida'), comanda(2, 'abierta')]);
    await tocar(mesa.u, pie().getByRole('button', { name: 'Ver cómo va mi orden' }));
    await avanzar(0);
    expect(pasos()).toEqual(['Enviada *', 'En la cocina', 'Servida']);
    expect(renglones(2)).toEqual(['2 × Flan de cajeta$190.00']);
    const antes = within(mesa.pagina).getByText(/Orden 1/).closest('details')!;
    expect(antes).toHaveTextContent('Orden 1 · Servida$490.00');
    expect(antes).not.toHaveAttribute('open');
    await tocar(mesa.u, within(antes).getByText(/Orden 1/));
    expect(within(antes).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['1 × Mole negro de Oaxaca$385.00', '1 × Ensalada de nopales$105.00']);
  });

  // @ac AC-50.18
  it('una orden en la que no pedí queda en su renglón, sin importe ni nada que abrir', async () => {
    await conOrdenes([MOLE], [comanda(1, 'atendida'), comanda(2, 'abierta')]);
    expect(renglonDeLaOrden(2)).toHaveTextContent('Orden 2 · Enviada');
    expect(renglonDeLaOrden(2).closest('details')).toBeNull();
    expect(pasos()).toEqual(['Enviada', 'En la cocina *', 'Servida']); // la mía, la que sigue
    expect(renglones(1)).toEqual(['Mole negro de Oaxaca$385.00']);
  });
});

describe('«Comida entregada», sólo cuando es cierto (AC-50.19)', () => {
  // @ac AC-50.19
  it('al tocar «Servida»: lo dice, con «Pedir algo más» y «Cerrar mi cuenta»', async () => {
    const mesa = await conOrdenes([MOLE, ENSALADA], [comanda(1, 'atendida')]);
    await poner(mesa, [comanda(1, 'servida')]);
    expect(pasos()).toEqual(['Enviada', 'En la cocina', 'Servida *']);
    expect(within(estado()).getByRole('heading', { name: 'Comida entregada' })).toBeInTheDocument();
    expect(estado()).toHaveTextContent('¡Disfruta tu comida!');
    expect(estado()).toHaveTextContent('Cuando termines, cierra tu cuenta aquí.');
    expect(pie().getByRole('button', { name: 'Pedir algo más' })).toBeInTheDocument();
    expect(pie().queryByRole('button', { name: 'Llamar al mesero' })).toBeNull();
    await tocar(mesa.u, pie().getByRole('button', { name: 'Cerrar mi cuenta' }));
    expect(await paginaAbierta('Cerrar mi cuenta')).toBeInTheDocument();
  });

  // @ac AC-50.19
  it('todo lo mío cancelado no es «entregada»', async () => {
    const mesa = await conOrdenes([{ ...MOLE, cancelada: true }], [comanda(1, 'cancelada')]);
    expect(screen.queryByText('Comida entregada')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Cómo va la orden' })).toBeNull();
    expect(within(estado()).getByRole('heading', { name: 'Lo que pediste se canceló' })).toBeInTheDocument();
    expect(pie().queryByRole('button', { name: 'Cerrar mi cuenta' })).toBeNull();
    expect(mesa.pagina).toHaveTextContent('no se cobra');
  });

  // @ac AC-50.19
  it('con algo mío sin servir en otra orden, tampoco', async () => {
    const mesa = await conOrdenes([MOLE, FLAN], [comanda(1, 'atendida'), comanda(2, 'abierta')]);
    await poner(mesa, [comanda(1, 'atendida'), comanda(2, 'servida')]);
    await tocarVerSiEsta(mesa);
    expect(screen.queryByText('Comida entregada')).toBeNull();
    expect(pie().queryByRole('button', { name: 'Cerrar mi cuenta' })).toBeNull();
    expect(within(estado()).getByRole('heading', { name: 'La orden 2 ya se sirvió' })).toBeInTheDocument();
    expect(estado()).toHaveTextContent('Falta la orden 1.');
  });

  // @ac AC-50.19
  it('con lo mío sin enviar, tampoco', async () => {
    await conOrdenes([MOLE, { ...FLAN, ronda: null }], [comanda(1, 'servida')]);
    expect(screen.queryByText('Comida entregada')).toBeNull();
  });

  // @ac AC-50.19
  it('la orden que acaba de salir con lo mío, y mi cuenta sin releer, no se da por entregada', async () => {
    const mesa = await montarMesa(RUTA, { cuenta: { partidas: [MOLE] } });
    await poner(mesa, [comanda(1, 'servida')]);
    await act(async () => void (await mesa.orden.servicio.agregar(PLATILLO_A, 1, null)));
    const pagina = await abrirMiOrden(mesa.u);
    await avanzar(0);
    mesa.cuenta.retener('obtener'); // lo mío de la orden 2 no llega
    await mesa.u.click(within(pagina).getByRole('button', { name: /^Confirmar/ }));
    await avanzar(0);
    await act(async () => mesa.orden.cerrarRonda());
    await poner(mesa, [comanda(1, 'servida'), comanda(2, 'atendida')]);
    expect(within(pagina).queryByText('Comida entregada')).toBeNull();
    expect(pie().queryByRole('button', { name: 'Cerrar mi cuenta' })).toBeNull();
  });

  // @ac AC-50.19
  it('sin poder leer mi cuenta no afirma que ya me sirvieron', async () => {
    const mesa = await montarMesa(RUTA, { cuenta: { partidas: [MOLE] } });
    mesa.cuenta.fallarUnaVez('obtener', errorSimulado(503, 'SERVICIO_OCUPADO'));
    await poner(mesa, [comanda(1, 'servida')]);
    mesa.cuenta.retener('obtener');
    await abrirMiOrden(mesa.u);
    expect(screen.queryByText('Comida entregada')).toBeNull();
    expect(within(estado()).getByRole('heading', { name: 'La orden ya se sirvió' })).toBeInTheDocument();
  });
});

describe('lo grande es de una orden en la que sigo pidiendo algo (AC-50.18)', () => {
  // @ac AC-50.18
  it('si de la última me cancelaron todo lo mío, en grande queda la anterior', async () => {
    await conOrdenes([MOLE, { ...FLAN, cancelada: true }], [comanda(1, 'atendida'), comanda(2, 'abierta')]);
    expect(within(estado()).getByRole('heading', { name: 'Tu comida se está preparando' })).toBeInTheDocument();
    expect(renglones(1)).toEqual(['Mole negro de Oaxaca$385.00']);
    expect(renglonDeLaOrden(2)).toHaveTextContent('Orden 2 · Enviada');
  });

  /** Confirmo con «Mi mesa» abierta y la orden sale: la pantalla apunta por sí sola que la nueva se llevó lo mío. */
  async function confirmaYSale(mesa: Awaited<ReturnType<typeof montarMesa>>, pagina: HTMLElement, comandas: ReturnType<typeof comanda>[]) {
    await tocar(mesa.u, within(pagina).getByRole('button', { name: /^Confirmar/ }));
    await avanzar(0);
    expect(mesa.orden.orden()?.estado).toBe('confirmada');
    await act(async () => mesa.orden.cerrarRonda());
    await poner(mesa, comandas);
  }

  // @ac AC-50.19
  it('si de la que acaba de salir me cancelaron todo, se dice: no que mi comida se está preparando', async () => {
    const mesa = await montarMesa(RUTA, { cuenta: { partidas: [{ ...MOLE, cancelada: true }] } });
    await act(async () => void (await mesa.orden.servicio.agregar(PLATILLO_A, 1, null)));
    const pagina = await abrirMiOrden(mesa.u);
    await poner(mesa, []);
    await confirmaYSale(mesa, pagina, [comanda(1, 'atendida')]);
    expect(within(estado()).getByRole('heading', { name: 'Lo que pediste se canceló' })).toBeInTheDocument();
    expect(screen.queryByText('Tu comida se está preparando')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Cómo va la orden' })).toBeNull();
  });

  // @ac AC-50.18
  it('si de la nueva me cancelan todo con la página abierta, en grande vuelve la anterior', async () => {
    const mesa = await conOrdenes([MOLE], [comanda(1, 'atendida')]);
    await act(async () => void (await mesa.orden.servicio.agregar(PLATILLO_A, 1, null)));
    await avanzar(0);
    await act(async () => mesa.cuenta.cambiarPartidas([MOLE, FLAN]));
    await confirmaYSale(mesa, mesa.pagina, [comanda(1, 'atendida'), comanda(2, 'abierta')]);
    await act(async () => mesa.cuenta.cambiarPartidas([MOLE, { ...FLAN, cancelada: true }]));
    await poner(mesa, [comanda(1, 'atendida'), comanda(2, 'abierta')]);
    await avanzar(5_000);
    expect(within(estado()).getByRole('heading', { name: 'Tu comida se está preparando' })).toBeInTheDocument();
    expect(renglones(1)).toEqual(['Mole negro de Oaxaca$385.00']);
    expect(renglonDeLaOrden(2)).toHaveTextContent('Orden 2 · Enviada');
  });
});

describe('una orden en la que no pedí no se toma por mía (AC-50.18)', () => {
  // @ac AC-50.18
  it('mi confirmación contesta «enviada» antes de que la mesa la enseñe: la orden que sale después es de otra persona', async () => {
    const mesa = await montarMesa(RUTA, { cuenta: { partidas: [MOLE, FLAN] } });
    await poner(mesa, [comanda(1, 'servida')]);
    await act(async () => void (await mesa.orden.servicio.agregar(PLATILLO_A, 1, null)));
    await abrirMiOrden(mesa.u);
    await avanzar(0);
    // Como el servidor: si mi confirmación completa la mesa, contesta mi orden ya «enviada»; la mesa la borra después.
    const mandada = { ...mesa.orden.orden()!, estado: 'enviada' as const };
    await act(async () => mesa.orden.fijar(mandada));
    await poner(mesa, [comanda(1, 'servida'), comanda(2, 'abierta')]);
    await act(async () => mesa.orden.fijar(null));
    await poner(mesa, [comanda(1, 'servida'), comanda(2, 'abierta'), comanda(3, 'abierta')]);

    expect(renglones(2)[0]).toContain('Flan de cajeta');
    expect(renglonDeLaOrden(3)).toHaveTextContent('Orden 3 · Enviada');
    expect(loPedido(3)).toBeNull();
  });
});

const DE_OTRO: PartidaSimulada = { ...MOLE, pidio: OTRA_PERSONA };
const AGUA: PartidaSimulada = { nombre: 'Agua de jamaica', cantidad: 1, subtotalCentavos: 4500, ronda: 3 };

const cerrarLaCuenta = async (mesa: { entrada: { fijarFase: (f: 'cuenta_cerrada') => void } }) => {
  await act(async () => mesa.entrada.fijarFase('cuenta_cerrada'));
  await avanzar(0);
};
/** Los botones que hay abajo, con su nombre. */
const botonesDeAbajo = () => pie().queryAllByRole('button').map((b) => b.textContent);

describe('qué va en grande y en qué vista (AC-50.12 y AC-50.18)', () => {
  // @ac AC-50.18
  it('quien dijo «No voy a pedir» no toma por suya la orden de los demás', async () => {
    const mesa = await montarMesa(RUTA, { cuenta: { partidas: [DE_OTRO] } });
    await poner(mesa, []);
    const pagina = await abrirMiOrden(mesa.u);
    await avanzar(1_000);
    await tocar(mesa.u, within(pagina).getByRole('button', { name: 'No voy a pedir' }));
    await avanzar(0);
    expect(mesa.orden.orden()).toMatchObject({ estado: 'confirmada', items: [] });
    await act(async () => mesa.orden.cerrarRonda());
    await poner(mesa, [comanda(1, 'atendida')]);
    expect(within(estado()).getByRole('heading', { name: 'La orden de la mesa se está preparando' })).toBeInTheDocument();
    expect(screen.queryByText('Tu comida se está preparando')).toBeNull();
  });

  // @ac AC-50.12
  it('confirmé la segunda y espero a los demás: abajo queda «Cambiar orden», no los botones de la anterior', async () => {
    const mesa = await conOrdenes([MOLE]);
    await act(async () => void (await mesa.orden.servicio.agregar(PLATILLO_A, 1, null)));
    await avanzar(1_000);
    await tocar(mesa.u, pie().getByRole('button', { name: /^Confirmar/ }));
    await avanzar(0);
    expect(mesa.orden.orden()?.estado).toBe('confirmada');
    expect(botonesDeAbajo()).toEqual(['Cambiar orden']);
    expect(screen.queryByText('Tu mesero ya tiene la orden')).toBeNull();
  });

  // @ac AC-50.12
  it('ya había visto cómo va la primera: al salir la segunda vuelve el aviso', async () => {
    const mesa = await conOrdenes([MOLE, FLAN]);
    await tocar(mesa.u, pie().getByRole('button', { name: 'Ver cómo va mi orden' }));
    await avanzar(0);
    await poner(mesa, [comanda(1, 'atendida'), comanda(2, 'abierta')]);
    expect(estado()).toHaveTextContent('Tu mesero ya tiene la orden');
    expect(pie().getByRole('button', { name: 'Ver cómo va mi orden' })).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Cómo va la orden' })).toBeNull();
  });

  // @ac AC-50.18
  it('si la última orden de la mesa se canceló, en grande queda la que sigue', async () => {
    await conOrdenes([DE_OTRO], [comanda(1, 'atendida'), comanda(2, 'cancelada')]);
    expect(within(estado()).getByRole('heading', { name: 'La orden de la mesa se está preparando' })).toBeInTheDocument();
    expect(renglonDeLaOrden(2)).toHaveTextContent('Orden 2 · Cancelada');
  });

  // @ac AC-50.24
  it('con una orden confirmada sin salir y la cuenta ya cerrada, se sigue viendo cómo va la anterior', async () => {
    const mesa = await conOrdenes([MOLE], [comanda(1, 'atendida')]);
    await act(async () => void (await mesa.orden.servicio.agregar(PLATILLO_A, 1, null)));
    await avanzar(1_000);
    await tocar(mesa.u, pie().getByRole('button', { name: /^Confirmar/ }));
    await avanzar(0);
    await cerrarLaCuenta(mesa);
    expect(mesa.orden.orden()?.estado).toBe('confirmada');
    expect(pasos()).toEqual(['Enviada', 'En la cocina *', 'Servida']);
  });

  // @ac AC-50.19
  it('con la cuenta ya cerrada, «Comida entregada» no pide cerrarla', async () => {
    const mesa = await conOrdenes([MOLE], [comanda(1, 'servida')]);
    await cerrarLaCuenta(mesa);
    expect(within(estado()).getByRole('heading', { name: 'Comida entregada' })).toBeInTheDocument();
    expect(estado()).not.toHaveTextContent('Cuando termines');
  });

  // @ac AC-50.19
  it('con dos órdenes mías sin servir, las nombra', async () => {
    await conOrdenes([MOLE, FLAN, AGUA], [comanda(1, 'atendida'), comanda(2, 'abierta'), comanda(3, 'servida')]);
    expect(within(estado()).getByRole('heading', { name: 'La orden 3 ya se sirvió' })).toBeInTheDocument();
    expect(estado()).toHaveTextContent('Faltan las órdenes 1 y 2.');
  });
});

describe('lo cancelado (AC-50.24)', () => {
  // @ac AC-50.24
  it('un platillo cancelado no abre su página desde «Lo que pediste»', async () => {
    await conOrdenes([MOLE, { ...ENSALADA, cancelada: true }], [comanda(1, 'atendida')]);
    const [vigente, cancelado] = within(loPedido(1)!).getAllByRole('listitem');
    expect(within(vigente!).getByRole('button', { name: /ver el platillo/ })).toBeInTheDocument();
    expect(within(cancelado!).queryByRole('button')).toBeNull();
  });

  // @ac AC-50.24
  it('en el renglón de otra orden, lo cancelado dice «no se cobra» en lugar de su precio', async () => {
    const mesa = await conOrdenes([MOLE, { ...ENSALADA, cancelada: true }, FLAN], [comanda(1, 'servida'), comanda(2, 'atendida')]);
    const antes = within(zonaDeComoVa('otras')).getByText('Orden 1').closest('details')!;
    await tocar(mesa.u, within(antes).getByText('Orden 1'));
    expect(within(antes).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      '1 × Mole negro de Oaxaca$385.00',
      '1 × Ensalada de nopales (cancelado por el personal)no se cobra',
    ]);
    expect(antes.querySelector('summary')).toHaveTextContent('$385.00');
  });
});

describe('el lector de pantalla y el foco (AC-50.26)', () => {
  // @ac AC-50.26
  it('al llegar «Comida entregada», la página vuelve arriba aunque se hubiera bajado', async () => {
    const mesa = await enLaCocina();
    const contenido = mesa.pagina.querySelector(':scope > header + *') as HTMLElement;
    contenido.scrollTop = 300;
    await poner(mesa, [comanda(1, 'atendida')]);
    expect(contenido.scrollTop).toBe(300); // lo mismo de antes no la mueve
    await poner(mesa, [comanda(1, 'servida')]);
    expect(contenido.scrollTop).toBe(0);
  });

  // @ac AC-50.26
  it('en Safari, que no le da el foco al botón que se toca, al cerrar la campana el foco vuelve a «Llamar al mesero»', async () => {
    const mesa = await enLaCocina();
    await avanzar(1_000);
    const llamar = pie().getByRole('button', { name: 'Llamar al mesero' });
    fireEvent.click(llamar, { detail: 1 }); // sin el foco que `userEvent` pondría
    const hoja = await screen.findByRole('dialog', { name: '¿Qué necesitas?' });
    await mesa.u.click(within(hoja).getByRole('button', { name: 'Cerrar' }));
    await avanzar(0);
    expect(llamar).toHaveFocus();
  });
});

/** Quien ya está viendo cómo va se queda; quien está en el aviso lo abre. */
async function tocarVerSiEsta(mesa: Awaited<ReturnType<typeof conOrdenes>>) {
  const ver = screen.queryByRole('button', { name: 'Ver cómo va mi orden' });
  if (ver) await tocar(mesa.u, ver);
  await avanzar(0);
}

describe('lo que ya está hoy se conserva (AC-50.24)', () => {
  // @ac AC-50.24
  it('con la cuenta cerrada no hay aviso que ofrezca ver cómo va: los pasos ya están', async () => {
    const mesa = await conOrdenes([MOLE]);
    const { suelta } = await cierraConLaPaginaALaVista(mesa);
    await act(async () => suelta());
    await avanzar(0);
    expect(pasos()).toEqual(['Enviada *', 'En la cocina', 'Servida']);
    expect(screen.queryByRole('button', { name: 'Ver cómo va mi orden' })).toBeNull();
    expect(estado()).toHaveTextContent('Tu cuenta está cerrada.');
  });

  // @ac AC-50.24
  it('con una cuenta que quedó en la mesa, «Llamar al mesero» está una sola vez, junto a ella', async () => {
    const mesa = await enLaCocina();
    dejarCuenta(mesa);
    await avanzar(0);
    expect(pie().queryByRole('button', { name: 'Llamar al mesero' })).toBeNull();
    expect(within(mesa.pagina).getAllByRole('button', { name: 'Llamar al mesero' })).toHaveLength(1);
  });

  // @ac AC-50.24
  it('lo cancelado va tachado, dice que no se cobra y no suma', async () => {
    const mesa = await conOrdenes([MOLE, { ...ENSALADA, cancelada: true }], [comanda(1, 'atendida')]);
    expect(renglones(1)[0]).toBe('Mole negro de Oaxaca$385.00');
    expect(renglones(1)[1]).toBe('Ensalada de nopales(cancelado por el personal) · no se cobra');
    const cancelado = within(loPedido(1)!).getAllByRole('listitem')[1]!;
    expect(cancelado.querySelector('.noSeCobra')).not.toBeNull();
    expect(within(mesa.pagina).getByRole('heading', { name: 'Lo que pediste' }).parentElement).toHaveTextContent(/\$385\.00$/);
  });

  // @ac AC-50.24
  it('quien no pidió nada ve cómo va la orden de la mesa, sin «Lo que pediste» ni «Comida entregada»', async () => {
    const deOtro = { ...MOLE, pidio: OTRA_PERSONA };
    const mesa = await conOrdenes([deOtro], [comanda(1, 'atendida')]);
    expect(within(estado()).getByRole('heading', { name: 'La orden de la mesa se está preparando' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Lo que pediste' })).toBeNull();
    await poner(mesa, [comanda(1, 'servida')]);
    expect(screen.queryByText('Comida entregada')).toBeNull();
    expect(within(estado()).getByRole('heading', { name: 'La orden ya se sirvió' })).toBeInTheDocument();
  });

  // @ac AC-50.24
  it('con mi cuenta cerrada sigue viéndose cómo va, lo dice y lleva a la cuenta, sin pedir ni cerrar', async () => {
    const mesa = await conOrdenes([MOLE], [comanda(1, 'atendida')]);
    await act(async () => mesa.entrada.fijarFase('cuenta_cerrada'));
    await avanzar(0);
    expect(mesa.pagina).toHaveTextContent('Tu cuenta está cerrada.');
    expect(pasos()).toEqual(['Enviada', 'En la cocina *', 'Servida']);
    expect(pie().queryByRole('button', { name: /Pedir|Cerrar mi cuenta|Llamar/ })).toBeNull();
    expect(screen.queryByText('Cuando termines, cierra tu cuenta aquí.')).toBeNull();
    await tocar(mesa.u, pie().getByRole('button', { name: 'Mi cuenta' }));
    expect(await paginaAbierta('Mi cuenta')).toBeInTheDocument();
  });
});

describe('cambia sola: el toque que iba a lo de antes no cuenta (AC-50.26)', () => {
  // Cada `pasos` mueve la página bajo el dedo: se prueba uno por uno, para que falle si falta su guarda.
  async function esperaEl600(mesa: Awaited<ReturnType<typeof conOrdenes>>, cambiar: () => Promise<void>, cual: string) {
    const pasan = pararElReloj();
    await cambiar();
    fireEvent.click(pie().getByRole('button', { name: cual }), { detail: 1 });
    await avanzar(0);
    expect(hayPagina()).toBe(mesa.pagina);
    expect(screen.queryByRole('dialog')).toBeNull();
    pasan(599);
    fireEvent.click(pie().getByRole('button', { name: cual }), { detail: 1 });
    await avanzar(0);
    expect(hayPagina()).toBe(mesa.pagina);
    pasan(1);
    fireEvent.click(pie().getByRole('button', { name: cual }), { detail: 1 });
    await avanzar(0);
  }

  // @ac AC-50.26
  it('al tocar el mesero «Atender», lo que aparece no atiende un toque durante 600 ms', async () => {
    const mesa = await conOrdenes([MOLE]);
    await avanzar(1_000);
    await esperaEl600(mesa, () => poner(mesa, [comanda(1, 'atendida')]), 'Pedir algo más');
    expect(hayPagina()).toBeNull();
  });

  // @ac AC-50.26
  it('al tocar «Servida», «Cerrar mi cuenta» no atiende un toque durante 600 ms', async () => {
    const mesa = await enLaCocina();
    await avanzar(1_000);
    await esperaEl600(mesa, () => poner(mesa, [comanda(1, 'servida')]), 'Cerrar mi cuenta');
    expect(hayPagina()).not.toBe(mesa.pagina);
  });

  // @ac AC-50.26
  it('al salir la orden, «Ver cómo va mi orden» no atiende un toque durante 600 ms', async () => {
    const mesa = await montarMesa(RUTA, { cuenta: { partidas: [MOLE] } });
    await act(async () => void (await mesa.orden.servicio.agregar(PLATILLO_A, 1, null)));
    const pagina = await abrirMiOrden(mesa.u);
    await avanzar(1_000);
    const pasan = pararElReloj();
    await act(async () => mesa.orden.cerrarRonda());
    await poner(mesa, [comanda(1, 'abierta')]);
    fireEvent.click(pie().getByRole('button', { name: 'Ver cómo va mi orden' }), { detail: 1 });
    await avanzar(0);
    expect(screen.queryByRole('list', { name: 'Cómo va la orden' })).toBeNull();
    pasan(600);
    fireEvent.click(pie().getByRole('button', { name: 'Ver cómo va mi orden' }), { detail: 1 });
    await avanzar(0);
    expect(pagina).toContainElement(screen.getByRole('list', { name: 'Cómo va la orden' }));
  });

  // @ac AC-50.26
  it('lo que llega tarde de mi cuenta también mueve la página', async () => {
    const mesa = await montarMesa(RUTA, { cuenta: { partidas: [MOLE] } });
    const soltar = mesa.cuenta.retener('obtener');
    await poner(mesa, [comanda(1, 'atendida')]);
    const pagina = await abrirMiOrden(mesa.u);
    await avanzar(1_000);
    expect(loPedido(1)).toBeNull();
    const pasan = pararElReloj();
    await act(async () => soltar());
    await avanzar(0);
    expect(loPedido(1)).not.toBeNull();
    fireEvent.click(pie().getByRole('button', { name: 'Pedir algo más' }), { detail: 1 });
    await avanzar(0);
    expect(hayPagina()).toBe(pagina);
    pasan(600);
    fireEvent.click(pie().getByRole('button', { name: 'Pedir algo más' }), { detail: 1 });
    await avanzar(0);
    expect(hayPagina()).toBeNull();
  });
});

/** Cierro mi cuenta, la respuesta tarda y regreso a «Mi mesa»; al soltarla, la cuenta queda cerrada con esa página a la vista. */
async function cierraConLaPaginaALaVista(mesa: Awaited<ReturnType<typeof conOrdenes>>) {
  // Con lo mío ya enviado, «Cerrar mi cuenta» está en la campana (B67, T-4.151).
  await mesa.u.click(within(await abrirCampana(mesa.u)).getByRole('button', { name: 'Cerrar mi cuenta' }));
  const cuenta = await paginaCuenta();
  const suelta = mesa.cuenta.retener('cerrar');
  await mesa.u.click(within(cuenta).getByRole('button', { name: 'Cerrar mi cuenta' }));
  await mesa.u.click(screen.getByRole('button', { name: 'Volver a mi mesa' }));
  const pagina = await paginaAbierta('Mi mesa');
  await avanzar(1_000);
  return { pagina, suelta };
}

// Con «cómo va» ya a la vista, cerrarse la cuenta sólo cambia los botones de abajo: ésos también esperan.
describe('cambia sola: la cuenta que se cierra (AC-50.26)', () => {
  // @ac AC-50.26
  it('«Mi cuenta», que aparece donde estaban los botones, no atiende un toque durante 600 ms', async () => {
    const mesa = await enLaCocina();
    const { pagina, suelta } = await cierraConLaPaginaALaVista(mesa);
    const pasan = pararElReloj();
    await act(async () => suelta());
    const miCuenta = await within(pagina).findByRole('button', { name: 'Mi cuenta' });
    fireEvent.click(miCuenta, { detail: 1 });
    await avanzar(0);
    expect(hayPagina()).toBe(pagina);
    pasan(600);
    fireEvent.click(miCuenta, { detail: 1 });
    await avanzar(0);
    expect(hayPagina()).not.toBe(pagina);
  });
});

describe('el foco y el lector de pantalla saben qué pasó', () => {
  // @ac AC-50.26
  it('la región ya estaba antes de que saliera la orden: lo que llega se anuncia', async () => {
    const mesa = await montarMesa(RUTA);
    await act(async () => void (await mesa.orden.servicio.agregar(PLATILLO_A, 1, null)));
    const pagina = await abrirMiOrden(mesa.u);
    const region = zonaDeComoVa('estado', pagina);
    expect(region).toBeEmptyDOMElement();
    await act(async () => mesa.orden.cerrarRonda());
    await poner(mesa, [comanda(1, 'abierta')]);
    expect(estado()).toBe(region);
    expect(region).toHaveTextContent('Tu mesero ya tiene la orden');
  });

  // @ac AC-50.26
  it('lo que se anuncia al cambiar es el paso, no toda la lista', async () => {
    const mesa = await conOrdenes([MOLE, ENSALADA], [comanda(1, 'atendida')]);
    expect(estado()).not.toHaveTextContent('Mole');
    expect(estado()).not.toContainElement(loPedido(1));
    expect(mesa.pagina).toContainElement(loPedido(1));
  });

  // @ac AC-50.26
  it('al tocar «Ver cómo va mi orden», el foco que tenía el botón pasa a lo que se anuncia', async () => {
    const mesa = await conOrdenes([MOLE]);
    const ver = pie().getByRole('button', { name: 'Ver cómo va mi orden' });
    act(() => ver.focus());
    await tocar(mesa.u, ver);
    await avanzar(0);
    expect(estado()).toHaveFocus();
  });

  // @ac AC-50.26
  it('si el botón con el foco se va porque ya me sirvieron, el foco no se pierde', async () => {
    const mesa = await enLaCocina();
    const llamar = pie().getByRole('button', { name: 'Llamar al mesero' });
    act(() => llamar.focus());
    await poner(mesa, [comanda(1, 'servida')]);
    expect(estado()).toHaveFocus();
  });

  // @ac AC-50.16
  it('el título de la página sigue ahí para el lector aunque no se vea', async () => {
    const mesa = await enLaCocina();
    expect(screen.getByRole('main', { name: MI_MESA })).toBe(mesa.pagina);
    const titulo = within(mesa.pagina).getByRole('heading', { level: 1, name: 'Mi mesa' });
    expect(titulo.parentElement).toHaveClass('titularOculto');
  });
});
