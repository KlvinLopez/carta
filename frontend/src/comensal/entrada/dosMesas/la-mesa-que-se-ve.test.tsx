/**
 * AC-34.7: nada de lo que se toca en la pantalla de una mesa cambia otra. El teléfono tiene dos pestañas y una sola cookie: la que
 * se prueba enseña la mesa 3, en otra pestaña pasó a la 5 y ésta no se enteró. Se entra por donde entra la persona (el área, el
 * historial y el espejo de verdad) y los servidores comparan como el de verdad.
 */
import { pasaElFrenoDelAviso } from '../../llave/utilesPrueba';
import { act, screen, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { avanzar } from '../../orden/utilesPrueba';
import type { SesionMesa } from '../../SesionMesa';
import { abrirCuenta, abrirLaCampana, abrirOrden, AHORA_EN_LA_5, aviso, boton, CODIGO_DE_LA_3, conCuentaCerrada, conPlatillo, dejarLaDeAna, dosMesas, enLaMesa, loDe, NO_SE_HIZO, pestanaEnLa3, props, tocar, type DosMesas, type Persona } from './utilesPrueba';
import { hayPagina, MI_MESA, paginaAbierta } from '../../mesa/utilesPrueba';
import { CONFIRMAR } from '../../orden/utilesPrueba';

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

interface Escritura {
  que: string;
  servidor: 'orden' | 'cuenta' | 'entrada';
  metodo: string;
  ruta?: string;
  /** Cómo está la mesa 3 antes de abrir la pestaña. */
  antes?: (d: DosMesas) => unknown;
  /** Hasta donde el siguiente toque manda la petición; devuelve ese toque. */
  llegar: (u: Persona, d: DosMesas) => Promise<() => Promise<void>>;
}

/** Las quince escrituras de una mesa, cada una por el toque que la manda. */
const ESCRITURAS: Escritura[] = [
  {
    que: '«Agregar»',
    servidor: 'orden',
    metodo: 'agregar',
    llegar: async (u) => {
      await u.click(await boton('Ver Guacamole de la casa'));
      return tocar(u, /^Agregar · /);
    },
  },
  { que: 'la cantidad', servidor: 'orden', metodo: 'cambiar', antes: conPlatillo, llegar: async (u) => (await abrirOrden(u), tocar(u, 'Agregar uno de Guacamole de la casa')) },
  { que: '«Quitar»', servidor: 'orden', metodo: 'quitar', antes: conPlatillo, llegar: async (u) => (await abrirOrden(u), tocar(u, 'Quitar')) },
  { que: '«Confirmar mi orden»', servidor: 'orden', metodo: 'confirmar', antes: conPlatillo, llegar: async (u) => (await abrirOrden(u), tocar(u, CONFIRMAR)) },
  {
    que: '«Deshacer confirmación»',
    servidor: 'orden',
    metodo: 'deshacer',
    antes: async (d) => {
      await conPlatillo(d);
      await act(async () => void (await d.la3.orden.servicio.confirmar('antes')));
    },
    llegar: async (u) => (await abrirOrden(u), tocar(u, 'Cambiar orden')),
  },
  { que: '«No voy a pedir»', servidor: 'orden', metodo: 'noVoyAPedir', llegar: async (u) => (await abrirOrden(u), tocar(u, 'No voy a pedir')) },
  { que: '«Llamar al mesero»', servidor: 'orden', metodo: 'llamarMesero', llegar: async (u) => (await abrirLaCampana(u), tocar(u, 'Llamar al mesero')) },
  {
    que: '«Cerrar mi cuenta»',
    servidor: 'cuenta',
    metodo: 'cerrar',
    llegar: async (u) => {
      await abrirOrden(u);
      await u.click(await boton('Cerrar mi cuenta'));
      const hoja = await paginaAbierta(/cuenta/i);
      await u.click(await within(hoja).findByRole('button', { name: 'Sin propina' }));
      await avanzar(700);
      return async () => u.click(within(hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
    },
  },
  { que: 'la propina', servidor: 'cuenta', metodo: 'cambiarPropina', antes: conCuentaCerrada, llegar: async (u) => (await abrirCuenta(u), tocar(u, '15 %')) },
  { que: '«Ya pagué»', servidor: 'cuenta', metodo: 'yaPague', antes: conCuentaCerrada, llegar: async (u) => (await abrirCuenta(u), tocar(u, 'Ya pagué')) },
  {
    que: '«Yo pago la de Ana»',
    servidor: 'cuenta',
    metodo: 'tomarCuenta',
    antes: (d) => dejarLaDeAna(d),
    llegar: async (u) => {
      await abrirOrden(u);
      await u.click(await boton('Yo pago la de Ana'));
      await paginaAbierta('Pagar otra cuenta');
      await avanzar(700);
      return tocar(u, /^Yo pago la de Ana/);
    },
  },
  { que: '«Agregar a alguien»', servidor: 'entrada', metodo: 'agregar', llegar: async (u) => (await abrirOrden(u), tocar(u, 'Agregar a alguien')) },
  {
    que: '«No lo conozco»',
    servidor: 'entrada',
    metodo: 'noLoConozco',
    llegar: async (u, d) => {
      act(() => void d.la3.entrada.sentarOtro());
      await boton('No lo conozco');
      await pasaElFrenoDelAviso();
      return tocar(u, 'No lo conozco');
    },
  },
  {
    que: 'el nombre',
    servidor: 'entrada',
    metodo: 'cambiarAlias',
    ruta: '/m/mesa',
    llegar: async (u) => {
      await u.click(await boton(/Cambiar mi nombre/));
      const campo = screen.getByRole('textbox', { name: 'Tu nombre' });
      await u.clear(campo);
      await u.type(campo, 'Regina');
      return tocar(u, 'Guardar');
    },
  },
  {
    que: '«Salir de la mesa»',
    servidor: 'entrada',
    metodo: 'salir',
    llegar: async (u) => {
      await abrirOrden(u);
      await u.click(await boton('Mis ajustes'));
      await u.click(await boton('Salir de la mesa'));
      return tocar(u, 'Sí, salir de la mesa');
    },
  },
];

describe('una pestaña que no se enteró del cambio no toca la mesa de ahora (AC-34.7)', () => {
  // @ac AC-34.7
  it.each(ESCRITURAS)('$que: no se hace en la 5, y la persona ve su mesa de ahora y que no se hizo', async ({ servidor, metodo, ruta, antes, llegar }) => {
    const d = await dosMesas();
    await antes?.(d);
    const u = await pestanaEnLa3(d, ruta);
    const toque = await llegar(u, d);
    d.pasarA(d.la5);
    const de5 = loDe(d.la5);
    await toque();
    await avanzar(100);
    // Nada cambió en la mesa 5, y a su servidor le llegó de qué mesa era el toque.
    expect(loDe(d.la5)).toBe(de5);
    expect(d.la5[servidor].salidas).toEqual([{ metodo, sesion: d.la3.entrada.sesion() }]);
    await enLaMesa(5);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(hayPagina()).toBeNull();
    expect(aviso()).toContain(`${AHORA_EN_LA_5} ${NO_SE_HIZO}`);
  });

  // @ac AC-34.7
  it('con la app de siempre en una sola mesa, cada escritura dice la que se ve y no cambia nada más', async () => {
    const d = await dosMesas();
    await conPlatillo(d);
    const u = await pestanaEnLa3(d);
    await abrirOrden(u);
    await u.click(await boton('Agregar uno de Guacamole de la casa'));
    await avanzar(100);
    expect(d.la3.orden.salidas.at(-1)).toEqual({ metodo: 'cambiar', sesion: d.la3.entrada.sesion() });
    expect(d.la3.orden.orden()?.items[0]?.cantidad).toBe(2);
    expect(aviso()).toBe('');
    expect(screen.getByRole('main', { name: MI_MESA })).toBeInTheDocument();
  });

  // @ac AC-34.7
  it('en `/m/<código>` queda «Ya estás en la mesa 5», con que no se hizo por delante y una sola salida', async () => {
    const d = await dosMesas();
    await conPlatillo(d);
    const u = await pestanaEnLa3(d, `/m/${CODIGO_DE_LA_3}/menu`);
    await abrirOrden(u);
    d.pasarA(d.la5);
    await u.click(await boton(CONFIRMAR));
    const titulo = await screen.findByRole('heading', { name: 'Ya estás en la mesa 5 de La Ceiba' });
    const frase = screen.getByText(NO_SE_HIZO);
    expect(frase.compareDocumentPosition(titulo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(d.la5.orden.orden()).toBeNull();
    // No se intentó sentar a nadie en ninguna de las dos.
    expect([...d.la3.entrada.llamadas, ...d.la5.entrada.llamadas].filter((l) => l.metodo === 'entrar' || l.metodo === 'unirse')).toHaveLength(3);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Seguir en la mesa 5']);
  });
});
