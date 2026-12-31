import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { CODIGO_SEMILLA, errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { act, renderHook } from '@testing-library/react';
import { crearServicioCuentaSimulado, MIEMBRO_CUENTA } from '../../mocks/servicioCuentaSimulado';
import type { SesionEstado } from '../entrada/servicio';
import { useCuenta } from './useCuenta';
import { abrirMiOrden, avanzar, diferido, montarMesa } from '../orden/utilesPrueba';
import { BARRA, alMenu, hayPagina, paginaAbierta, pasaElFreno, regresar } from '../mesa/utilesPrueba';

const RUTA = `/m/${CODIGO_SEMILLA}/menu`;

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

/** Abre «Cerrar mi cuenta» desde la hoja de la orden. */
async function abrirCuenta(u: Awaited<ReturnType<typeof montarMesa>>['u']) {
  const hojaOrden = await abrirMiOrden(u);
  await u.click(within(hojaOrden).getByRole('button', { name: 'Cerrar mi cuenta' }));
  return paginaAbierta('Cerrar mi cuenta');
}
const texto = (id: string) => screen.getByTestId(id).textContent;

describe('cerrar mi cuenta y el desglose', () => {
  // @ac AC-29.6
  it('antes de cerrar se ven los ítems, el consumo, la propina y el total', async () => {
    const { u } = await montarMesa(RUTA);
    const hoja = await abrirCuenta(u);
    const partidas = within(hoja).getByRole('list', { name: 'Lo que consumiste' });
    expect(within(partidas).getByText(/2 × Enchiladas suizas/)).toBeInTheDocument();
    expect(within(partidas).getByText('$290.00')).toBeInTheDocument();
    expect(texto('consumo')).toBe('$480.00');
    expect(texto('propina')).toBe('sin elegir');
    expect(texto('total')).toBe('$480.00');
  });

  // @ac AC-29.6
  it('al cerrarla, el servidor recibe la propina declarada y se ve el desglose con la propina fijada y el total', async () => {
    const { u, cuenta } = await montarMesa(RUTA);
    const hoja = await abrirCuenta(u);
    await u.click(within(hoja).getByRole('button', { name: '15 %' }));
    await u.click(within(hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
    await screen.findByRole('heading', { name: 'Cerraste tu cuenta.' });
    expect(cuenta.llamadas.filter((l) => l.metodo === 'cerrar')[0]!.argumentos).toEqual([7200, null]);
    expect(texto('consumo')).toBe('$480.00');
    expect(texto('propina')).toBe('$72.00');
    expect(texto('total')).toBe('$552.00');
    // De la cuenta cerrada se vuelve al menú, no a «Mi mesa»: la barra de abajo ya es «Mi cuenta» con el total, y la orden no se
    // puede seguir armando.
    await regresar(u);
    expect(hayPagina()).toBeNull();
    expect(await screen.findByRole('button', { name: 'Mi cuenta · $552.00' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: BARRA })).toBeNull();
  });

  // @ac AC-37.10
  it('con la cuenta cerrada se ve consumo, propina y total para enseñarle al mesero', async () => {
    const { u } = await montarMesa(RUTA);
    const hoja = await abrirCuenta(u);
    await u.click(within(hoja).getByRole('button', { name: '15 %' }));
    await u.click(within(hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
    const tarjeta = await screen.findByRole('region', { name: 'Para enseñar al mesero' });
    expect(within(tarjeta).getByText('Consumo')).toBeInTheDocument();
    expect(within(tarjeta).getByTestId('consumo')).toHaveTextContent('$480.00');
    expect(within(tarjeta).getByTestId('propina')).toHaveTextContent('$72.00');
    expect(within(tarjeta).getByTestId('total')).toHaveTextContent('$552.00');
  });

  it('cerrar sin elegir propina manda null, no cero (el servidor la guarda como «sin elegir»)', async () => {
    const { u, cuenta } = await montarMesa(RUTA);
    const hoja = await abrirCuenta(u);
    await u.click(within(hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
    await screen.findByRole('heading', { name: 'Cerraste tu cuenta.' });
    expect(cuenta.llamadas.find((l) => l.metodo === 'cerrar')!.argumentos).toEqual([null, null]);
  });

  // @ac AC-29.6
  it('con platillos sin confirmar pregunta, y manda la decisión: confirmarlos o descartarlos', async () => {
    const { u, cuenta } = await montarMesa(RUTA, { cuenta: { pendientesSinConfirmar: 1 } });
    const hoja = await abrirCuenta(u);
    await u.click(within(hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
    expect(await within(hoja).findByRole('alert')).toHaveTextContent('platillos sin confirmar');
    await u.click(within(hoja).getByRole('button', { name: 'Descartarlos y cerrar mi cuenta' }));
    await screen.findByRole('heading', { name: 'Cerraste tu cuenta.' });
    expect(cuenta.llamadas.filter((l) => l.metodo === 'cerrar').map((l) => l.argumentos[1])).toEqual([null, 'descartar']);
  });

  // @ac AC-04.4
  it('«Confirmarlos y cerrar» con un platillo recién agotado dice cuál, no «No pudimos completar la acción»', async () => {
    const m = await montarMesa(RUTA, { cuenta: { pendientesSinConfirmar: 1 } });
    await act(async () => void (await m.orden.servicio.agregar('00000000-0000-4000-8000-000000001001', 1, null)));
    const hoja = await abrirCuenta(m.u);
    await m.u.click(within(hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
    const confirmarlos = await within(hoja).findByRole('button', { name: 'Confirmarlos y cerrar mi cuenta' });
    m.cuenta.fallarUnaVez('cerrar', new ErrorApi(409, 'PLATILLO_NO_DISPONIBLE', 'Algo se agotó.', { item_ids: [m.orden.orden()!.items[0]!.id] }, 'req-simulado'));
    await m.u.click(confirmarlos);
    const aviso = await within(hoja).findByText(/ya no está disponible/);
    expect(aviso).toHaveTextContent('«Guacamole de la casa» ya no está disponible. Quítalo de tu orden o cámbialo por otro y confirma de nuevo.');
    expect(within(hoja).queryByText(/No pudimos completar/)).toBeNull();
    expect(m.cuenta.cuenta().estado).toBe('pidiendo');
    // La salida que no depende de ese platillo sigue ahí.
    expect(within(hoja).getByRole('button', { name: 'Descartarlos y cerrar mi cuenta' })).toBeEnabled();
  });

  it('«Volver» tras la pregunta no cierra nada', async () => {
    const { u, cuenta } = await montarMesa(RUTA, { cuenta: { pendientesSinConfirmar: 2 } });
    const hoja = await abrirCuenta(u);
    await u.click(within(hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
    await u.click(await within(hoja).findByRole('button', { name: 'Volver' }));
    expect(within(hoja).getByRole('button', { name: 'Cerrar mi cuenta' })).toBeInTheDocument();
    expect(cuenta.cuenta().estado).toBe('pidiendo');
  });

  it('un total fuera de rango se explica y no cierra', async () => {
    const { u, cuenta } = await montarMesa(RUTA);
    const hoja = await abrirCuenta(u);
    cuenta.fallarUnaVez('cerrar', errorSimulado(422, 'TOTAL_FUERA_DE_RANGO', 'El total pasa del tope.'));
    await u.click(within(hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
    expect(await within(hoja).findByRole('alert')).toHaveTextContent('pasa del máximo');
    expect(cuenta.cuenta().estado).toBe('pidiendo');
  });

  it('sin red conserva la cuenta como estaba y se puede reintentar', async () => {
    const { u, cuenta } = await montarMesa(RUTA);
    const hoja = await abrirCuenta(u);
    cuenta.fallarUnaVez('cerrar', errorSimulado(0, 'SIN_RED', 'Sin conexión.'));
    await u.click(within(hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
    expect(await within(hoja).findByText(/Sin conexión\. Tu cuenta sigue como estaba/)).toBeInTheDocument();
    await u.click(within(hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
    await screen.findByRole('heading', { name: 'Cerraste tu cuenta.' });
  });

  it('un doble toque en «Cerrar mi cuenta» sólo manda una petición', async () => {
    const { u, cuenta } = await montarMesa(RUTA);
    const hoja = await abrirCuenta(u);
    const suelta = cuenta.retener('cerrar');
    const boton = within(hoja).getByRole('button', { name: 'Cerrar mi cuenta' });
    await u.click(boton);
    await u.click(boton);
    suelta();
    await screen.findByRole('heading', { name: 'Cerraste tu cuenta.' });
    expect(cuenta.llamadas.filter((l) => l.metodo === 'cerrar')).toHaveLength(1);
  });

  // @ac AC-29.6
  it('«Marisol cerró tu cuenta»: si la cerró el personal, la mesa avisa y la cuenta aparece cerrada', async () => {
    const { u, cuenta } = await montarMesa(RUTA);
    cuenta.cerrarPorPersonal('Marisol', 4800);
    // T-4.57: se abre sola (`cierre-personal.test.tsx`).
    await screen.findByRole('heading', { name: 'Marisol cerró tu cuenta.' });
    expect(texto('total')).toBe('$528.00');
    await alMenu(u);
    await screen.findByRole('button', { name: 'Mi cuenta · $528.00' });
  });
});

describe('«Ya pagué» y el pago validado', () => {
  async function conCuentaCerrada(propina = 7200) {
    const m = await montarMesa(RUTA);
    const hoja = await abrirCuenta(m.u);
    await m.u.click(within(hoja).getByRole('button', { name: propina === 7200 ? '15 %' : 'Sin propina' }));
    await m.u.click(within(hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
    await screen.findByRole('heading', { name: 'Cerraste tu cuenta.' });
    await pasaElFreno(); // al cerrarla los botones cambian de lugar
    return { ...m, hoja };
  }

  it('«Ya pagué» sólo avisa al personal: la cuenta sigue por pagar hasta que ellos validen', async () => {
    const { u, cuenta, hoja } = await conCuentaCerrada();
    await u.click(within(hoja).getByRole('button', { name: 'Ya pagué' }));
    expect(await within(hoja).findByText(/Avisamos a tu mesero que ya pagaste/)).toBeInTheDocument();
    expect(cuenta.cuenta().aviso_pagado_en).not.toBeNull();
    expect(cuenta.cuenta().pago_validado).toBeNull();
    expect(within(hoja).getByRole('button', { name: 'Ya avisaste que pagaste' })).toBeDisabled();
  });

  // @ac AC-37.8
  it('la propina se puede cambiar hasta que el personal valide el pago, y el total se ajusta en el acto', async () => {
    const { u, cuenta, hoja } = await conCuentaCerrada();
    await u.click(within(hoja).getByRole('button', { name: '10 %' }));
    await waitFor(() => expect(texto('propina')).toBe('$48.00'));
    expect(texto('total')).toBe('$528.00');
    // Una propina a medida (monto): $100 → total $580.
    await u.click(within(hoja).getByRole('button', { name: 'Otra' }));
    await u.type(within(hoja).getByLabelText('Monto de propina (MXN)'), '100');
    await u.click(within(hoja).getByRole('button', { name: 'Aplicar propina' }));
    await waitFor(() => expect(texto('total')).toBe('$580.00'));
    expect(cuenta.llamadas.filter((l) => l.metodo === 'cambiarPropina').map((l) => l.argumentos[0])).toEqual([4800, 10000]);
  });

  // @ac AC-37.8
  it('una vez validado el pago ya no se puede cambiar la propina y se agradece', async () => {
    const { cuenta, hoja } = await conCuentaCerrada();
    cuenta.validarPago('Marisol');
    expect(await within(hoja).findByText('Marisol validó tu pago. ¡Gracias!')).toBeInTheDocument();
    expect(within(hoja).queryByRole('group', { name: 'Propina' })).toBeNull();
    expect(within(hoja).queryByRole('button', { name: 'Ya pagué' })).toBeNull();
  });

  // @ac AC-29.17
  it.each([
    ['la dueña desde su panel', 'operador' as const, 'Guadalupe Prueba Prueba', 'El encargado'],
    ['Marisol', 'personal' as const, 'Marisol', 'Marisol'],
  ])('si cerró y validó %s, el teléfono pinta el nombre que manda el servidor', async (_quien, tipo, cuentaDe, nombre) => {
    const { u, cuenta } = await montarMesa(RUTA);
    const hoja = await abrirCuenta(u);
    cuenta.cerrarPorPersonal(cuentaDe, 7200, tipo);
    expect(await within(hoja).findByRole('heading', { name: `${nombre} cerró tu cuenta.` })).toBeInTheDocument();
    cuenta.validarPago(cuentaDe, tipo);
    expect(await within(hoja).findByText(`${nombre} validó tu pago. ¡Gracias!`)).toBeInTheDocument();
  });

  // @ac AC-37.8
  it('si el personal validó justo antes de cambiar, la propina queda como estaba y se explica', async () => {
    const { u, cuenta, hoja } = await conCuentaCerrada();
    cuenta.fallarUnaVez('cambiarPropina', errorSimulado(409, 'PAGO_YA_VALIDADO', 'Ya validaron tu pago.'));
    await u.click(within(hoja).getByRole('button', { name: '20 %' }));
    expect(await within(hoja).findByText(/ya validó tu pago: la propina quedó como estaba/)).toBeInTheDocument();
    expect(texto('propina')).toBe('$72.00');
  });
});

describe('la propina por defecto', () => {
  // @ac AC-37.1
  it('sin haber elegido, ningún botón de propina arranca marcado en el checkout', async () => {
    const { u } = await montarMesa(RUTA);
    const hoja = await abrirCuenta(u);
    for (const b of within(hoja).getByRole('group', { name: 'Propina' }).querySelectorAll('button')) expect(b).toHaveAttribute('aria-pressed', 'false');
    expect(texto('propina')).toBe('sin elegir');
  });

  // @ac AC-37.1
  // @ac AC-37.2
  it('la propina por defecto de sus ajustes arranca el checkout, suma al total y se puede quitar o cambiar', async () => {
    const { u } = await montarMesa(RUTA, { propinaPorDefecto: 15 });
    const hoja = await abrirCuenta(u);
    expect(within(hoja).getByRole('button', { name: '15 %' })).toHaveAttribute('aria-pressed', 'true');
    expect(texto('propina')).toBe('$72.00');
    expect(texto('total')).toBe('$552.00');
    await u.click(within(hoja).getByRole('button', { name: 'Sin propina' }));
    expect(texto('total')).toBe('$480.00');
  });

  // @ac AC-37.3
  it('al cambiar la propina el desglose se ajusta en el acto, con un monto o un porcentaje a medida', async () => {
    const { u } = await montarMesa(RUTA, { propinaPorDefecto: 15 });
    const hoja = await abrirCuenta(u);
    await u.click(within(hoja).getByRole('button', { name: 'Otra' }));
    await u.type(within(hoja).getByLabelText('Monto de propina (MXN)'), '100');
    await u.click(within(hoja).getByRole('button', { name: 'Aplicar propina' }));
    expect(texto('total')).toBe('$580.00');
    await u.click(within(hoja).getByRole('button', { name: 'Otra' }));
    await u.click(within(hoja).getByRole('button', { name: 'Porcentaje' }));
    await u.type(within(hoja).getByLabelText('Porcentaje de propina'), '12');
    await u.click(within(hoja).getByRole('button', { name: 'Aplicar propina' }));
    expect(texto('propina')).toBe('$57.60');
  });

  // @ac AC-37.4
  it('la propina es sobre el consumo: con $480 y 10 % son $48', async () => {
    const { u } = await montarMesa(RUTA);
    const hoja = await abrirCuenta(u);
    await u.click(within(hoja).getByRole('button', { name: '10 %' }));
    expect(texto('propina')).toBe('$48.00');
    expect(texto('total')).toBe('$528.00');
  });

  it('un monto mal escrito se explica y no cambia nada', async () => {
    const { u } = await montarMesa(RUTA);
    const hoja = await abrirCuenta(u);
    await u.click(within(hoja).getByRole('button', { name: 'Otra' }));
    await u.type(within(hoja).getByLabelText('Monto de propina (MXN)'), '1.234');
    await u.click(within(hoja).getByRole('button', { name: 'Aplicar propina' }));
    expect(await within(hoja).findByRole('alert')).toHaveTextContent('Escribe un monto en pesos');
    expect(texto('propina')).toBe('sin elegir');
  });

  // @ac AC-37.1
  it('en «Mis ajustes» se elige la propina por defecto y se guarda sólo en el teléfono: nada viaja al servidor', async () => {
    const { u, almacenPropina, cuenta, entrada } = await montarMesa(RUTA);
    const hojaOrden = await abrirMiOrden(u);
    await u.click(within(hojaOrden).getByRole('button', { name: 'Mis ajustes' }));
    const ajustes = await screen.findByRole('dialog', { name: 'Mis ajustes' });
    await u.click(within(ajustes).getByRole('button', { name: '20 %' }));
    expect(almacenPropina.leer()).toBe(20);
    expect(within(ajustes).getByText('Por defecto: 20 %.')).toBeInTheDocument();
    // Regla dura 10: antes de cerrar la cuenta no sale ninguna propina; ni siquiera se lee la cuenta.
    expect(cuenta.llamadas.filter((l) => l.metodo === 'cerrar' || l.metodo === 'cambiarPropina')).toHaveLength(0);
    expect(entrada.llamadas.some((l) => JSON.stringify(l.argumentos).includes('propina'))).toBe(false);
    await u.click(within(ajustes).getByRole('button', { name: 'Quitar mi propina por defecto' }));
    expect(almacenPropina.leer()).toBeNull();
  });
});

describe('la cuenta nunca lleva precios del teléfono', () => {
  it('lo que se manda al servidor es sólo la propina en centavos y la decisión sobre lo pendiente', async () => {
    const { u, cuenta } = await montarMesa(RUTA, { propinaPorDefecto: 10 });
    const hoja = await abrirCuenta(u);
    await u.click(within(hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
    await screen.findByRole('heading', { name: 'Cerraste tu cuenta.' });
    const cierre = cuenta.llamadas.find((l) => l.metodo === 'cerrar')!;
    expect(cierre.argumentos).toEqual([4800, null]);
  });
});

describe('ronda de la maestra', () => {
  // @ac AC-37.2
  it('«Otra» escrita sin «Aplicar» vale como aplicada al cerrar la cuenta', async () => {
    const { u, cuenta } = await montarMesa(RUTA);
    const hoja = await abrirCuenta(u);
    await u.click(within(hoja).getByRole('button', { name: 'Otra' }));
    await u.type(within(hoja).getByLabelText('Monto de propina (MXN)'), '50');
    await u.click(within(hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
    await screen.findByRole('heading', { name: 'Cerraste tu cuenta.' });
    expect(cuenta.llamadas.find((l) => l.metodo === 'cerrar')!.argumentos).toEqual([5000, null]);
    expect(texto('propina')).toBe('$50.00');
  });

  // @ac AC-37.2
  it('un monto inválido escrito en «Otra» no cierra y explica el monto', async () => {
    const { u, cuenta } = await montarMesa(RUTA);
    const hoja = await abrirCuenta(u);
    await u.click(within(hoja).getByRole('button', { name: 'Otra' }));
    await u.type(within(hoja).getByLabelText('Monto de propina (MXN)'), '1.234');
    await u.click(within(hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
    expect(await within(hoja).findByRole('alert')).toHaveTextContent('Escribe un monto en pesos');
    expect(cuenta.llamadas.filter((l) => l.metodo === 'cerrar')).toHaveLength(0);
  });

  // @ac AC-37.3
  it('un monto que pasa del máximo dice que pasa del máximo, no que está mal escrito', async () => {
    const { u } = await montarMesa(RUTA);
    const hoja = await abrirCuenta(u);
    await u.click(within(hoja).getByRole('button', { name: 'Otra' }));
    await u.type(within(hoja).getByLabelText('Monto de propina (MXN)'), '2000000');
    await u.click(within(hoja).getByRole('button', { name: 'Aplicar propina' }));
    expect(await within(hoja).findByRole('alert')).toHaveTextContent('La propina máxima es de $1,000,000.');
  });

  // @ac AC-29.6
  it('el desglose pinta la parte del comensal y suma el consumo: una pizza de $300 en tres partes', async () => {
    const m = await montarMesa(RUTA);
    const base = m.cuenta.cuenta();
    const otro = '00000000-0000-4000-8000-0000000000aa';
    const pizza = {
      ...base.partidas[0]!,
      nombre: 'Pizza',
      cantidad: 1,
      subtotal_centavos: 30000,
      responde: [
        { miembro_id: MIEMBRO_CUENTA, parte_pb: 3334, importe_centavos: 10001 },
        { miembro_id: otro, parte_pb: 3333, importe_centavos: 10000 },
        { miembro_id: otro, parte_pb: 3333, importe_centavos: 9999 },
      ],
    };
    vi.spyOn(m.cuenta.servicio, 'obtener').mockResolvedValue({ sinCambios: false, etag: '"p"', cuenta: { ...base, partidas: [pizza], consumo_centavos: 10001, total_a_cobrar_centavos: 10001 } });
    const hoja = await abrirCuenta(m.u);
    const lista = await within(hoja).findByRole('list', { name: 'Lo que consumiste' });
    expect(within(lista).getByText(/\$100\.01/)).toBeInTheDocument();
    expect(within(lista).getByText(/tu parte de \$300\.00/)).toBeInTheDocument();
    expect(texto('consumo')).toBe('$100.01');
  });

  // @ac AC-37.3
  it('una lectura de la cuenta pedida antes de cambiar la propina no pisa la respuesta del cambio', async () => {
    const m = await montarMesa(RUTA);
    const hoja = await abrirCuenta(m.u);
    await m.u.click(within(hoja).getByRole('button', { name: '15 %' }));
    await m.u.click(within(hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
    await screen.findByRole('heading', { name: 'Cerraste tu cuenta.' });
    await pasaElFreno();
    const vieja = m.cuenta.cuenta(); // con el 15 %
    const lenta = diferido<Awaited<ReturnType<typeof m.cuenta.servicio.obtener>>>();
    vi.spyOn(m.cuenta.servicio, 'obtener').mockImplementationOnce(() => lenta.promesa); // sólo la primera lectura es lenta
    m.entrada.fijarFase('cuenta_cerrada'); // un aviso de la mesa dispara esa lectura
    await avanzar(50);
    await m.u.click(within(hoja).getByRole('button', { name: '10 %' }));
    await waitFor(() => expect(texto('propina')).toBe('$48.00'));
    lenta.resolver({ sinCambios: false, cuenta: vieja, etag: '"vieja"' }); // llega después de la respuesta del cambio
    await avanzar(100);
    expect(texto('propina')).toBe('$48.00');
  });

  // @ac AC-37.3
  it('«Confirmarlos y cerrar» con una propina en porcentaje la recalcula sobre el consumo que quedó', async () => {
    const m = await montarMesa(RUTA, { cuenta: { pendientesSinConfirmar: 1, pendientesCentavos: 10000 } });
    const hoja = await abrirCuenta(m.u);
    await m.u.click(within(hoja).getByRole('button', { name: '10 %' }));
    await m.u.click(within(hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
    await m.u.click(await within(hoja).findByRole('button', { name: 'Confirmarlos y cerrar mi cuenta' }));
    await screen.findByRole('heading', { name: 'Cerraste tu cuenta.' });
    await waitFor(() => expect(texto('propina')).toBe('$58.00')); // 10 % de $580, no de $480
    expect(m.cuenta.llamadas.filter((l) => l.metodo === 'cambiarPropina').map((l) => l.argumentos[0])).toEqual([5800]);
  });

  // @ac AC-37.8
  it('si el servidor sí validó el pago, el 409 hace releer la cuenta y se ve validada sin aviso de la mesa', async () => {
    const m = await montarMesa(RUTA, { cuenta: { alCambiar: () => undefined } });
    const hoja = await abrirCuenta(m.u);
    await m.u.click(within(hoja).getByRole('button', { name: '15 %' }));
    await m.u.click(within(hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
    await screen.findByRole('heading', { name: 'Cerraste tu cuenta.' });
    await pasaElFreno();
    m.cuenta.validarPago('Marisol'); // el servidor lo sabe; el teléfono todavía no
    await m.u.click(within(hoja).getByRole('button', { name: '20 %' }));
    expect(await within(hoja).findByText('Marisol validó tu pago. ¡Gracias!')).toBeInTheDocument();
    expect(texto('propina')).toBe('$72.00');
  });

  // @ac AC-29.6
  it('al cambiar de identidad (reentrada) no se pinta ni un instante la cuenta de la anterior', async () => {
    const sim = crearServicioCuentaSimulado();
    sim.cerrarPorPersonal('Marisol'); // la cuenta va con lo que dice la mesa: cerrada (T-4.131)
    const estadoDe = (yo: string) => ({ id: 'S', yo, miembros: [{ id: yo, alias: 'x', estado: 'cuenta_cerrada' }], total_miembros: 1, listos: 0 }) as unknown as SesionEstado;
    const { result, rerender } = renderHook((p: { estado: SesionEstado }) => useCuenta({ estado: p.estado, servicio: sim.servicio, activa: false }), { initialProps: { estado: estadoDe('a') } });
    await waitFor(() => expect(result.current.cuenta).not.toBeNull());
    const suelta = sim.retener('obtener');
    rerender({ estado: estadoDe('b') });
    expect(result.current.cuenta).toBeNull(); // la de «a» ya no está mientras llega la de «b»
    await act(async () => suelta());
  });
});
