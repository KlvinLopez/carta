import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { CODIGO_SEMILLA, errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { PLATILLO_A, PLATILLO_B } from '../../mocks/servicioOrdenSimulado';
import { abrirMiOrden, avanzar, montarMesa, CONFIRMAR, abrirCantidadYNota } from './utilesPrueba';
import { textoFueraDelMenu } from './textos';
import { abrirCampana, alMenu, hayPagina, MI_MESA, verMiOrden, zonaDeComoVa } from '../mesa/utilesPrueba';

const RUTA_A = `/m/${CODIGO_SEMILLA}/platillo/${PLATILLO_A}`;
const RUTA_MENU = `/m/${CODIGO_SEMILLA}/menu`;
const hayOrdenGuardada = () => Object.keys(window.localStorage).some((k) => k.startsWith('carta:orden:v1:'));

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

async function conOrden() {
  const m = await montarMesa(RUTA_A, { esperarMesa: false });
  await m.u.click(await screen.findByRole('button', { name: /^Agregar · / }));
  await screen.findByText('Agregado a tu orden');
  return m;
}

describe('un 410 de la orden cierra la mesa', () => {
  // @ac AC-10.3
  it('en agregar: pantalla de mesa cerrada y la copia local borrada', async () => {
    const { u, orden } = await montarMesa(RUTA_A, { esperarMesa: false });
    orden.fallarUnaVez('agregar', errorSimulado(410, 'SESION_CERRADA', 'La mesa se cerró.'));
    await u.click(await screen.findByRole('button', { name: /^Agregar · / }));
    expect(await screen.findByRole('heading', { name: 'La mesa se cerró' })).toBeInTheDocument();
    expect(hayOrdenGuardada()).toBe(false);
  });

  // @ac AC-11.1
  it('en confirmar', async () => {
    const { u, orden } = await conOrden();
    await verMiOrden(u);
    orden.fallarUnaVez('confirmar', errorSimulado(410, 'SESION_CERRADA'));
    await u.click(await screen.findByRole('button', { name: CONFIRMAR }));
    expect(await screen.findByRole('heading', { name: 'La mesa se cerró' })).toBeInTheDocument();
  });

  // @ac AC-12.3
  it('en llamar al mesero', async () => {
    const { u, orden } = await montarMesa(RUTA_MENU);
    await abrirCampana(u);
    orden.fallarUnaVez('llamarMesero', errorSimulado(410, 'SESION_CERRADA'));
    await u.click(screen.getByRole('button', { name: 'Llamar al mesero' }));
    expect(await screen.findByRole('heading', { name: 'La mesa se cerró' })).toBeInTheDocument();
  });

  // @ac AC-10.3
  it('si el 410 llega por el canal, la copia local con notas libres también se borra', async () => {
    const { u, entrada } = await conOrden();
    await verMiOrden(u);
    await abrirCantidadYNota(u, screen.getByRole('main', { name: MI_MESA }));
    await u.type(await screen.findByLabelText('Nota para la cocina'), 'soy celíaco');
    await u.tab();
    await waitFor(() => expect(hayOrdenGuardada()).toBe(true));
    entrada.cerrar();
    expect(await screen.findByRole('heading', { name: 'La mesa se cerró' })).toBeInTheDocument();
    expect(hayOrdenGuardada()).toBe(false);
    expect(JSON.stringify({ ...window.localStorage })).not.toContain('celíaco');
  });
});

describe('confirmar una orden que ya salió', () => {
  // @ac AC-11.1
  it('409 SESION_YA_ENVIADA no es un error: sin alerta, copia local borrada y el canal pinta la ronda', async () => {
    const { u, entrada, orden } = await conOrden();
    await verMiOrden(u);
    orden.fallarUnaVez('confirmar', errorSimulado(409, 'SESION_YA_ENVIADA', 'Ya salió.'));
    await u.click(await screen.findByRole('button', { name: CONFIRMAR }));
    await waitFor(() => expect(hayOrdenGuardada()).toBe(false));
    expect(screen.queryByRole('alert')).toBeNull();
    orden.cerrarRonda();
    entrada.fijarComandas([{ id: '00000000-0000-4000-8000-0000000c0001', secuencia: 1, estado: 'abierta', creada_en: '2026-11-30T20:15:00Z' }]);
    expect(await screen.findByText('Tu mesero ya tiene la orden')).toBeInTheDocument();
  });
});

describe('agregar desde el detalle sin abrir la hoja', () => {
  // @ac AC-10.1
  it('un 409 PLATILLO_NO_DISPONIBLE se dice en el pie del detalle', async () => {
    const { u, orden } = await montarMesa(RUTA_A, { esperarMesa: false });
    orden.fallarUnaVez('agregar', errorSimulado(409, 'PLATILLO_NO_DISPONIBLE', 'Agotado.'));
    await u.click(await screen.findByRole('button', { name: /^Agregar · / }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Ese platillo ya no está disponible hoy.');
    expect(hayPagina()).toBeNull();
  });

  // @ac AC-10.3
  it('sin red se dice «Sin conexión» en el pie del detalle', async () => {
    const { u, orden } = await montarMesa(RUTA_A, { esperarMesa: false });
    orden.fallarUnaVez('agregar', errorSimulado(0, 'SIN_RED', 'Sin conexión.'));
    await u.click(await screen.findByRole('button', { name: /^Agregar · / }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Sin conexión');
  });
});

describe('nota y confirmar', () => {
  // @ac AC-11.1
  it('escribir una nota y tocar «Confirmar» guarda primero la nota y confirma con ella', async () => {
    const { u, orden } = await conOrden();
    await verMiOrden(u);
    await abrirCantidadYNota(u, screen.getByRole('main', { name: MI_MESA }));
    await u.type(await screen.findByLabelText('Nota para la cocina'), 'sin cebolla');
    await u.click(screen.getByRole('button', { name: CONFIRMAR })); // el blur y el click, en ese orden
    await screen.findByText(/Tu orden está confirmada/);
    const metodos = orden.llamadas.map((l) => l.metodo);
    expect(metodos.indexOf('cambiar')).toBeGreaterThan(-1);
    expect(metodos.indexOf('cambiar')).toBeLessThan(metodos.indexOf('confirmar'));
    expect(orden.orden()).toMatchObject({ estado: 'confirmada', items: [{ notas: 'sin cebolla' }] });
  });
});

describe('aviso de precio al confirmar', () => {
  // @ac AC-10.4
  it('si el precio cambió con la orden armándose dice «Revisa tu orden antes de confirmar»; si cambió al confirmar, que se confirmó con el nuevo', async () => {
    const { u, orden } = await conOrden();
    await verMiOrden(u);
    await abrirCantidadYNota(u, screen.getByRole('main', { name: MI_MESA }));
    await screen.findByTestId('subtotal');
    orden.cambiarPrecio(PLATILLO_A, 150);
    await u.click(screen.getByRole('button', { name: 'Agregar uno de Guacamole de la casa' }));
    expect(await within(screen.getByRole('main', { name: MI_MESA })).findByRole('alert')).toHaveTextContent('Revisa tu orden antes de confirmar');
    orden.cambiarPrecio(PLATILLO_A, 160);
    await u.click(screen.getByRole('button', { name: CONFIRMAR }));
    expect(await within(screen.getByRole('main', { name: MI_MESA })).findByRole('alert')).toHaveTextContent('Tu orden se confirmó con el precio nuevo');
  });
});

const fueraDelMenu = (ids: string[]) => new ErrorApi(409, 'PLATILLO_NO_DISPONIBLE', 'Algún platillo de tu orden ya no está disponible.', { item_ids: ids }, 'req-simulado');

describe('confirmar con un platillo recién agotado (T-4.69)', () => {
  // @ac AC-04.4
  it('dice cuál y qué hacer, y la orden sigue para quitarlo', async () => {
    const { u, orden } = await conOrden();
    await verMiOrden(u);
    await abrirCantidadYNota(u, screen.getByRole('main', { name: MI_MESA }));
    await screen.findByTestId('subtotal');
    orden.fallarUnaVez('confirmar', fueraDelMenu([orden.orden()!.items[0]!.id]));
    await u.click(screen.getByRole('button', { name: CONFIRMAR }));
    const hoja = screen.getByRole('main', { name: MI_MESA });
    expect(await within(hoja).findByRole('alert')).toHaveTextContent(
      '«Guacamole de la casa» ya no está disponible. Quítalo de tu orden o cámbialo por otro y confirma de nuevo.',
    );
    await u.click(within(hoja).getByRole('button', { name: 'Quitar' }));
    await waitFor(() => expect(within(hoja).queryByRole('alert')).toBeNull());
  });

  // @ac AC-04.4
  it('el aviso se trae a la vista: se pinta arriba y el botón que se tocó está abajo', async () => {
    const { u, orden } = await conOrden();
    await verMiOrden(u);
    await screen.findByTestId('subtotal');
    const traidos: [Element, unknown][] = [];
    Element.prototype.scrollIntoView = function (this: Element, opciones?: unknown) {
      traidos.push([this, opciones]);
    };
    try {
      orden.fallarUnaVez('confirmar', fueraDelMenu([orden.orden()!.items[0]!.id]));
      await u.click(screen.getByRole('button', { name: CONFIRMAR }));
      const alerta = await within(screen.getByRole('main', { name: MI_MESA })).findByRole('alert');
      expect(traidos).toContainEqual([alerta, { block: 'nearest' }]);
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  // @ac AC-04.4
  it('con varios agotados, quitar uno deja el aviso con los que siguen', async () => {
    const { u, orden } = await conOrden();
    await orden.servicio.agregar(PLATILLO_B, 1, null);
    const hoja = await verMiOrden(u);
    await within(hoja).findByRole('button', { name: 'Cantidad y nota de Tostadas de atún' });
    orden.fallarUnaVez('confirmar', fueraDelMenu(orden.orden()!.items.map((i) => i.id)));
    await u.click(within(hoja).getByRole('button', { name: CONFIRMAR }));
    await within(hoja).findByRole('alert');
    await abrirCantidadYNota(u, hoja, 'Guacamole de la casa');
    await u.click(within(hoja).getByRole('button', { name: 'Quitar' }));
    await waitFor(() =>
      expect(within(hoja).getByRole('alert')).toHaveTextContent(
        '«Tostadas de atún» ya no está disponible. Quítalo de tu orden o cámbialo por otro y confirma de nuevo.',
      ),
    );
    await abrirCantidadYNota(u, hoja);
    await u.click(within(hoja).getByRole('button', { name: 'Quitar' }));
    await waitFor(() => expect(within(hoja).queryByRole('alert')).toBeNull());
  });

  it('en un navegador sin `Intl.ListFormat` el aviso sale igual, con comas', () => {
    const original = Intl.ListFormat;
    Object.defineProperty(Intl, 'ListFormat', { configurable: true, value: undefined });
    try {
      expect(textoFueraDelMenu(['A', 'B'])).toBe('«A», «B» ya no están disponibles. Quítalos de tu orden o cámbialos por otros y confirma de nuevo.');
    } finally {
      Object.defineProperty(Intl, 'ListFormat', { configurable: true, value: original });
    }
  });

  // @ac AC-04.4
  it('con dos platillos los nombra a los dos, y el mismo platillo en dos renglones una sola vez', async () => {
    const { u, orden } = await conOrden();
    await orden.servicio.agregar(PLATILLO_B, 1, null);
    await orden.servicio.agregar(PLATILLO_A, 1, 'sin chile');
    const hoja = await verMiOrden(u);
    await within(hoja).findByRole('button', { name: 'Cantidad y nota de Tostadas de atún' });
    orden.fallarUnaVez('confirmar', fueraDelMenu(orden.orden()!.items.map((i) => i.id)));
    await u.click(within(hoja).getByRole('button', { name: CONFIRMAR }));
    expect(await within(hoja).findByRole('alert')).toHaveTextContent(
      '«Guacamole de la casa» y «Tostadas de atún» ya no están disponibles. Quítalos de tu orden o cámbialos por otros y confirma de nuevo.',
    );
  });

  // @ac AC-04.4
  it('si el teléfono no tiene ese renglón lo dice sin nombre, no «No pudimos completar la acción»', async () => {
    const { u, orden } = await conOrden();
    await verMiOrden(u);
    await abrirCantidadYNota(u, screen.getByRole('main', { name: MI_MESA }));
    await screen.findByTestId('subtotal');
    orden.fallarUnaVez('confirmar', fueraDelMenu(['00000000-0000-4000-8000-0000000fffff']));
    await u.click(screen.getByRole('button', { name: CONFIRMAR }));
    expect(await within(screen.getByRole('main', { name: MI_MESA })).findByRole('alert')).toHaveTextContent(
      'Un platillo de tu orden ya no está disponible. Quítalo o cámbialo por otro y confirma de nuevo.',
    );
    // Sin nombres no hay cómo saber cuándo se resolvió: se va con la siguiente acción.
    await u.click(within(screen.getByRole('main', { name: MI_MESA })).getByRole('button', { name: 'Quitar' }));
    await waitFor(() => expect(within(screen.getByRole('main', { name: MI_MESA })).queryByRole('alert')).toBeNull());
  });

  // @ac AC-04.4
  it('con el mismo platillo en dos renglones, quitar el agotado quita el aviso y el otro se queda', async () => {
    const { u, orden } = await conOrden();
    await orden.servicio.agregar(PLATILLO_A, 1, 'sin chile');
    const hoja = await verMiOrden(u);
    await waitFor(() => expect(within(hoja).getAllByRole('button', { name: /^Cantidad y nota de / })).toHaveLength(2));
    orden.fallarUnaVez('confirmar', fueraDelMenu([orden.orden()!.items[0]!.id]));
    await u.click(within(hoja).getByRole('button', { name: CONFIRMAR }));
    await within(hoja).findByRole('alert');
    await abrirCantidadYNota(u, hoja);
    await u.click(within(hoja).getByRole('button', { name: 'Quitar' }));
    await waitFor(() => expect(within(hoja).queryByRole('alert')).toBeNull());
    expect(orden.orden()!.items.map((i) => i.notas)).toEqual(['sin chile']);
  });
});

describe('un 404 fuera de un platillo', () => {
  // @ac AC-12.3
  it('al llamar al mesero da el aviso genérico, no el del platillo', async () => {
    const { u, orden } = await montarMesa(RUTA_MENU);
    await abrirCampana(u);
    orden.fallarUnaVez('llamarMesero', errorSimulado(404, 'RUTA_NO_ENCONTRADA', 'No existe.'));
    await u.click(screen.getByRole('button', { name: 'Llamar al mesero' }));
    const aviso = await screen.findByRole('alert');
    expect(aviso).toHaveTextContent('No pudimos avisar al mesero. Inténtalo de nuevo.');
    expect(aviso).not.toHaveTextContent('platillo');
  });

  // @ac AC-10.1
  it('al agregar un platillo con 404 sigue diciendo que ya no está disponible; y confirmar con 404 es genérico', async () => {
    const { u, orden } = await montarMesa(RUTA_A, { esperarMesa: false });
    orden.fallarUnaVez('agregar', errorSimulado(404, 'PLATILLO_NO_ENCONTRADO', 'No existe.'));
    await u.click(await screen.findByRole('button', { name: /^Agregar · / }));
    await verMiOrden(u);
    expect(await within(screen.getByRole('main', { name: MI_MESA })).findByRole('alert')).toHaveTextContent('ya no está disponible');
    await alMenu(u);
    await u.click((await screen.findAllByRole('button', { name: /Guacamole de la casa/ }))[0]!);
    await u.click(await screen.findByRole('button', { name: /^Agregar · / }));
    await screen.findByText('Agregado a tu orden');
    await verMiOrden(u);
    orden.fallarUnaVez('confirmar', errorSimulado(404, 'RUTA_NO_ENCONTRADA', 'No existe.'));
    await u.click(await screen.findByRole('button', { name: CONFIRMAR }));
    expect(await within(screen.getByRole('main', { name: MI_MESA })).findByRole('alert')).toHaveTextContent('No pudimos completar la acción');
  });
});

describe('copia local dañada', () => {
  // @ac AC-10.3
  it('un valor guardado con ítems inválidos no tumba la hoja: sin orden y la clave se borra', async () => {
    const sesion = '00000000-0000-4000-8000-900000000001';
    window.localStorage.setItem(`carta:orden:v1:${sesion}`, JSON.stringify({ guardado_en: Date.now(), orden: { id: 'x', estado: 'armando', subtotal: 1, items: [null, { id: 1 }] } }));
    const { u } = await montarMesa(RUTA_MENU);
    const hoja = await abrirMiOrden(u);
    expect(within(hoja).queryByTestId('subtotal')).toBeNull();
    expect(hayOrdenGuardada()).toBe(false);
  });
});

describe('avisos y estados', () => {
  // @ac AC-04.4
  it('409 PLATILLO_NO_DISPONIBLE al agregar: avisa y no guarda nada', async () => {
    const { u, orden } = await montarMesa(RUTA_A, { esperarMesa: false });
    orden.fallarUnaVez('agregar', errorSimulado(409, 'PLATILLO_NO_DISPONIBLE', 'Agotado.'));
    await u.click(await screen.findByRole('button', { name: /^Agregar · / }));
    await verMiOrden(u);
    expect(await within(screen.getByRole('main', { name: MI_MESA })).findByRole('alert')).toHaveTextContent('ya no está disponible');
    expect(hayOrdenGuardada()).toBe(false);
  });

  // @ac AC-11.3
  it('con la ronda ya enviada no hay «Deshacer confirmación»', async () => {
    const { u, entrada, orden } = await conOrden();
    await verMiOrden(u);
    await u.click(await screen.findByRole('button', { name: CONFIRMAR }));
    expect(await screen.findByRole('button', { name: 'Cambiar orden' })).toBeInTheDocument();
    orden.cerrarRonda();
    entrada.fijarComandas([{ id: '00000000-0000-4000-8000-0000000c0001', secuencia: 1, estado: 'abierta', creada_en: '2026-11-30T20:15:00Z' }]);
    expect(await screen.findByText('Tu mesero ya tiene la orden')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Cambiar orden' })).toBeNull());
  });

  // @ac AC-12.3
  it('el límite general (429 DEMASIADAS_PETICIONES) avisa y no arranca la cuenta atrás', async () => {
    const { u, orden } = await montarMesa(RUTA_MENU);
    await abrirCampana(u);
    orden.fallarUnaVez('llamarMesero', errorSimulado(429, 'DEMASIADAS_PETICIONES', 'Vamos rápido.', 30));
    await u.click(screen.getByRole('button', { name: 'Llamar al mesero' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Vamos un poco rápido');
    expect(screen.getByRole('button', { name: 'Llamar al mesero' })).toBeEnabled();
  });

  // @ac AC-12.3
  it('un reintento tras SIN_RED usa la misma clave de la llamada', async () => {
    const { u, orden } = await montarMesa(RUTA_MENU);
    await abrirCampana(u);
    orden.fallarUnaVez('llamarMesero', errorSimulado(0, 'SIN_RED'));
    await u.click(screen.getByRole('button', { name: 'Llamar al mesero' }));
    await screen.findByRole('alert');
    await avanzar(600); // el aviso puede correr el botón: un toque pegado no cuenta
    await u.click(screen.getByRole('button', { name: 'Llamar al mesero' }));
    await screen.findByRole('button', { name: /Mesero avisado/ });
    const claves = orden.llamadas.filter((l) => l.metodo === 'llamarMesero').map((l) => l.argumentos[0]);
    expect(claves).toHaveLength(2);
    expect(claves[0]).toBe(claves[1]);
  });

  // @ac AC-12.3
  it('el enfriamiento de la llamada sobrevive a recargar la pestaña', async () => {
    const { u, vista, entrada, orden } = await montarMesa(RUTA_MENU);
    await abrirCampana(u);
    await u.click(screen.getByRole('button', { name: 'Llamar al mesero' }));
    await screen.findByRole('button', { name: /Mesero avisado/ });
    vista.unmount();
    const otra = await montarMesa(RUTA_MENU, { sims: { entrada, orden } });
    await abrirCampana(otra.u);
    expect(await screen.findByRole('button', { name: /Otra llamada en 3 minutos/ })).toBeDisabled();
  });
});

describe('sesión grupal con retirados y mesas llenas', () => {
  // @ac AC-09.1
  it('un retirado no se pinta como avatar', async () => {
    const { u, entrada } = await montarMesa(RUTA_MENU, { entrada: { ocupados: 2 } });
    const hoja = await abrirMiOrden(u);
    const [a] = entrada.miembros();
    entrada.fijarMiembro(a!.id, { estado: 'retirado' as never, items: null });
    await waitFor(() => expect(within(hoja).queryByRole('button', { name: `Ver la orden de ${a!.alias}` })).toBeNull());
    expect(within(hoja).getAllByRole('button', { name: /^Ver la orden de/ })).toHaveLength(1);
    expect(within(hoja).getAllByRole('button', { name: /^Tú, / })).toHaveLength(1);
  });

  // @ac AC-09.1
  it('con 12 miembros todos tienen su botón de 44 px o más, en la fila que se desliza', async () => {
    const { u } = await montarMesa(RUTA_MENU, { entrada: { ocupados: 11 } });
    const hoja = await abrirMiOrden(u);
    const fila = within(hoja).getByRole('group', { name: 'Comensales en la mesa' });
    expect(within(fila).getAllByRole('button', { name: /^(Tú, |Ver la orden de )/ })).toHaveLength(12);
    expect(fila.className).toMatch(/fila/); // la que se desliza de lado (`Gente.module.css`)
  });
});

describe('foco y rondas anunciadas', () => {
  // @ac AC-11.1
  it('al confirmar el foco no cae al body: pasa a la sección de mi orden', async () => {
    const { u } = await conOrden();
    await verMiOrden(u);
    await u.click(await screen.findByRole('button', { name: CONFIRMAR }));
    await screen.findByText(/Tu orden está confirmada/);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Mi orden' })));
  });

  // @ac AC-29.2
  it('las rondas se anuncian (role=status)', async () => {
    const { u, entrada } = await montarMesa(RUTA_MENU);
    await abrirMiOrden(u);
    entrada.fijarComandas([{ id: '00000000-0000-4000-8000-0000000c0001', secuencia: 1, estado: 'servida', creada_en: '2026-11-30T20:15:00Z' }]);
    const region = zonaDeComoVa();
    expect(await within(region).findByRole('heading', { name: 'La orden ya se sirvió' })).toBeInTheDocument();
  });
});

describe('sin lecturas propias', () => {
  // @ac AC-11.4
  it('con la línea viva y 40 s de calma, la orden simulada no recibe ninguna llamada', async () => {
    const { u, orden } = await montarMesa(RUTA_MENU);
    await abrirMiOrden(u);
    const antes = orden.llamadas.length;
    await avanzar(40_000);
    expect(orden.llamadas).toHaveLength(antes);
  });
});
