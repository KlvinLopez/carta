/** T-4.149: cuándo no hay «+» con la mesa montada, la barra pieza por pieza y que la tarjeta no crezca. */
import { act, render, screen, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA, errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { BarraCuenta } from '../cuenta/BarraCuenta';
import type { CuentaComensal } from '../cuenta/servicioCuenta';
import { BarraUnirme } from '../llave/BarraUnirme';
import { almacenArmadoDePrueba, botonUnirme, montarVisita } from '../llave/utilesPrueba';
import { BarraOrden } from '../orden/BarraOrden';
import type { ControladorOrden } from '../orden/useOrden';
import { montarMesa } from '../orden/utilesPrueba';
import { alMenu, paginaAbierta } from '../mesa/utilesPrueba';
import { BarraDeAbajo } from './BarraDeAbajo';
import { montarMenu } from './utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, 'onLine');
});

const G = 'Guacamole de la casa';
const enElMenu = (opciones: Parameters<typeof montarMesa>[1] = {}) => montarMesa(`/m/${CODIGO_SEMILLA}/menu`, { esperarMesa: false, entrada: { ocupados: 2 }, ...opciones });
const conMas = () => screen.queryAllByRole('button', { name: /^Agregar / });
const ctl = (extra: Partial<Record<string, unknown>> = {}) =>
  ({ cantidad: 0, orden: null, adelanto: { porPlatillo: new Map(), piezas: 0, centavos: 0 }, avisoDeLaOrden: null, ...extra }) as unknown as ControladorOrden;
const boton = () => screen.getByRole('button');

describe('cuándo no hay «+», en la mesa de verdad', () => {
  // @ac AC-50.3
  it('con mi cuenta cerrada el menú no tiene «+»', async () => {
    const m = await enElMenu();
    await screen.findByRole('button', { name: `Agregar ${G}` });
    m.cuenta.cerrarPorPersonal('Marisol');
    await paginaAbierta('Mi cuenta'); // se abre sola (AC-29.19)
    await alMenu(m.u);
    await screen.findByRole('button', { name: /^Mi cuenta · / });
    expect(conMas()).toHaveLength(0);
  });

  // @ac AC-50.3
  it('sin red y sin mesa (la copia del menú) no hay «+»', async () => {
    const { almacen } = almacenArmadoDePrueba();
    const primera = await montarVisita({ almacenArmado: almacen });
    await botonUnirme();
    primera.vista.unmount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    const sinRed = errorSimulado(0, 'SIN_RED');
    await montarVisita({ almacenArmado: almacen, ruta: `/m/${CODIGO_SEMILLA}/menu`, entrada: { errores: { ver: sinRed, entrar: sinRed } } });
    await screen.findByRole('heading', { name: 'La Ceiba', level: 1 });
    await screen.findByRole('heading', { name: 'Para empezar' });
    expect(conMas()).toHaveLength(0);
  });
});

describe('la barra, pieza por pieza', () => {
  // @ac AC-50.7
  it('cuenta las piezas y el dinero que van en camino', () => {
    const controlador = ctl({ cantidad: 1, orden: { estado: 'armando', subtotal: 145, items: [{}] }, adelanto: { piezas: 2, centavos: 29000 } });
    render(<BarraOrden controlador={controlador} estado={null} aviso={null} onAbrir={() => {}} />);
    expect(boton()).toHaveAccessibleName('3 platillos · $435.00 · revisar');
  });

  // @ac AC-50.4
  it('sin mesa, también cuenta lo que va en camino', () => {
    const controlador = ctl({ cantidad: 1, orden: { subtotal: 145 }, adelanto: { piezas: 1, centavos: 14500 } });
    render(<BarraDeAbajo controlador={controlador} estado={null} sinMesa={{ numeroMesa: 7, onUnirme: () => {} }} cuentaCerrada={false} cuenta={null} memoria={{ current: undefined }} refBoton={null} onMiMesa={() => {}} onMiCuenta={() => {}} />);
    expect(screen.getByRole('button', { name: '2 platillos · $290.00 · revisar' })).toBeInTheDocument();
  });

  // @ac AC-50.7
  it('una orden que ya no tiene piezas mías no suma su subtotal a lo que va en camino', () => {
    const controlador = ctl({ cantidad: 0, orden: { estado: 'armando', subtotal: 500, items: [] }, adelanto: { piezas: 1, centavos: 14500 } });
    render(<BarraOrden controlador={controlador} estado={null} aviso={null} onAbrir={() => {}} />);
    expect(boton()).toHaveAccessibleName('1 platillo · $145.00 · revisar');
  });

  // @ac AC-50.7
  it.each([
    [1, 'Mi mesa 1 persona'],
    [0, 'Mi mesa'],
  ])('sin nada pedido y con %i en la mesa dice «%s»', (total, dicho) => {
    const estado = { total_miembros: total, comandas: [], miembros: [] } as never;
    render(<BarraOrden controlador={ctl()} estado={estado} aviso={null} onAbrir={() => {}} />);
    expect(boton().textContent!.replace('·', '').replace('→', '').replace(/\s+/g, ' ').trim()).toBe(dicho);
  });

  // @ac AC-50.7
  it('la ronda más reciente es la de mayor secuencia, vengan como vengan', () => {
    const comanda = (estado: string, secuencia: number) => ({ id: `c${secuencia}`, secuencia, estado });
    const estado = { total_miembros: 2, miembros: [], comandas: [comanda('atendida', 2), comanda('servida', 1)] } as never;
    render(<BarraOrden controlador={ctl()} estado={estado} aviso={null} onAbrir={() => {}} />);
    expect(boton()).toHaveAccessibleName('Mi mesa · En la cocina');
  });

  // @ac AC-50.7
  it('con la cuenta cerrada dice «Mi cuenta» con su total, y sin total mientras va el propio «Cerrar»', () => {
    const cuenta = (estado: string) => ({ estado, total_a_cobrar_centavos: 56350 }) as unknown as CuentaComensal;
    const vista = render(<BarraCuenta cuenta={cuenta('cuenta_cerrada')} aviso={null} onAbrir={() => {}} />);
    expect(boton()).toHaveAccessibleName('Mi cuenta · $563.50');
    vista.rerender(<BarraCuenta cuenta={cuenta('pidiendo')} aviso={null} onAbrir={() => {}} />);
    expect(boton().textContent).not.toContain('$');
  });

  // @ac AC-50.5
  it('con la cuenta cerrada, lo que no se pudo guardar también se dice sobre la barra', () => {
    render(<BarraDeAbajo controlador={ctl({ avisoDeLaOrden: { tipo: 'cuenta_cerrada' } })} estado={null} cuentaCerrada cuenta={null} memoria={{ current: undefined }} refBoton={null} onMiMesa={() => {}} onMiCuenta={() => {}} />);
    expect(screen.getByRole('alert')).toHaveTextContent('La cuenta de la mesa ya se cerró');
  });

  it('sin nada armado y sin mesa sólo está «Unirme»', () => {
    render(<BarraUnirme numeroMesa={7} cantidad={0} subtotal={0} aviso={null} onVerOrden={() => {}} onUnirme={() => {}} />);
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });
});

describe('la tarjeta', () => {
  // @ac AC-50.1
  it('las etiquetas, debajo del precio, se siguen leyendo en la descripción del botón que abre el platillo', async () => {
    montarMenu({ props: { onAbrir: () => {} } });
    await screen.findByRole('heading', { name: 'Para empezar' });
    const conEtiqueta = [...document.querySelectorAll<HTMLElement>('section[id^="categoria-"] [data-platillo]')].find((t) => t.querySelector('[id$="e"]'));
    expect(conEtiqueta).toBeDefined();
    const etiquetas = conEtiqueta!.querySelector('[id$="e"]')!;
    expect(conEtiqueta!.querySelector(`[aria-describedby~="${etiquetas.id}"]`)).not.toBeNull();
  });
});

describe('la tarjeta mide lo mismo con «+» que con «− 1 +» (AC-50.1: el menú no se mueve)', () => {
  // @ac AC-50.1
  it('el control ocupa los mismos tres lugares antes y después del primer toque', async () => {
    const m = await enElMenu();
    const grupo = await screen.findByRole('group', { name: G });
    expect(grupo.children).toHaveLength(3);
    expect(grupo.children[0]!.className).toBe('contadorHueco');
    await m.u.click(within(grupo).getByRole('button', { name: `Agregar ${G}` }));
    await screen.findByRole('button', { name: `Quitar uno de ${G}` });
    expect(grupo.children).toHaveLength(3);
  });

  // @ac AC-50.1
  it('el hueco mide lo que el botón, y el pie de la fila reserva su alto aunque no haya «+»', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/comensal/menu/Menu.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toMatch(/\.contadorBoton,\s*\.contadorHueco\s*\{[^}]*width:\s*44px;\s*height:\s*44px;/);
    expect(css).toMatch(/\.pieDeFila > \.platilloDatos\s*\{[^}]*min-height:\s*44px;/);
  });
});

describe('la barra cuando ya no hay nada que hacer, o no se sabe', () => {
  it('con la orden confirmada la barra se pinta quieta', () => {
    render(<BarraOrden controlador={ctl({ orden: { estado: 'confirmada', items: [{}], subtotal: 1 } })} estado={null} aviso={null} onAbrir={() => {}} />);
    expect(boton().className).toBe('botonQuieto');
  });

  // @ac AC-50.5
  it('una confirmación de la que no se sabe si quedó también se dice sobre la barra del menú', async () => {
    let sinAviso: ((o: unknown) => void) | undefined;
    const m = await enElMenu({
      orden: { alCambiar: (o) => sinAviso?.(o) },
      preparar: ({ entrada }) => {
        sinAviso = (o) => entrada.fijarMiOrden(o as never, false);
      },
    });
    await m.u.click(await screen.findByRole('button', { name: `Agregar ${G}` }));
    await m.u.click(await screen.findByRole('button', { name: /^1 platillo / }));
    await paginaAbierta('Mi mesa');
    await act(async () => void (await vi.advanceTimersByTimeAsync(700)));
    m.orden.perderRespuesta('confirmar');
    await m.u.click(screen.getByRole('button', { name: 'Confirmar mi orden' }));
    await screen.findByText(/no sabemos si tu orden quedó confirmada/);
    await alMenu(m.u);
    expect(screen.getByRole('alert')).toHaveTextContent('no sabemos si tu orden quedó confirmada');
  });
});
