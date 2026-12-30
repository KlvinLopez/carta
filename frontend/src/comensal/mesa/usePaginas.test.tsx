import { act, render } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { usePaginas, type Paginas } from './usePaginas';

// T-4.147 (AC-50.8): qué queda en el historial. «Atrás» del teléfono y la flecha nunca llevan a la misma página dos veces.
const BASE = '/m/abc';
let paginas: Paginas;
let navigate: NavigateFunction;
let ruta: string;

function Sonda() {
  paginas = usePaginas(BASE);
  navigate = useNavigate();
  ruta = useLocation().pathname;
  return null;
}
type Entrada = string | { pathname: string; state: unknown };
const montar = (...historial: Entrada[]) =>
  render(
    <MemoryRouter initialEntries={historial}>
      <Sonda />
    </MemoryRouter>,
  );
/** Un toque de una persona: entre uno y otro pasa más de lo que dura la guarda del doble toque. */
const toca = async (hacer: () => void) => {
  await act(async () => hacer());
  await act(async () => void (await vi.advanceTimersByTimeAsync(700)));
};
const atras = () => toca(() => navigate(-1));

beforeEach(() => void vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('las páginas en el historial', () => {
  // @ac AC-50.8
  it('la flecha regresa al menú que ya estaba: «atrás» después no vuelve a «Mi mesa»', async () => {
    montar(BASE, `${BASE}/menu`);
    await toca(() => paginas.abrir('orden'));
    expect([ruta, paginas.capa, paginas.enPagina]).toEqual([`${BASE}/orden`, 'orden', true]);
    await toca(() => paginas.volver());
    expect(ruta).toBe(`${BASE}/menu`);
    await atras();
    expect(ruta).toBe(BASE);
  });

  // @ac AC-50.8
  it('de la cuenta, a «Mi mesa» o al menú, sin apilar otra vez lo que ya estaba', async () => {
    montar(BASE, `${BASE}/menu`);
    await toca(() => paginas.abrir('orden'));
    await toca(() => paginas.abrir('cuenta'));
    await toca(() => paginas.volver('orden'));
    expect(ruta).toBe(`${BASE}/orden`);
    await toca(() => paginas.abrir('cuenta'));
    await toca(() => paginas.volver('menu'));
    expect(ruta).toBe(`${BASE}/menu`);
    await atras();
    expect(ruta).toBe(BASE);
  });

  // @ac AC-50.8
  it('desde un platillo, «atrás» regresa al platillo y la flecha va al menú', async () => {
    montar(BASE, `${BASE}/menu`);
    await toca(() => paginas.abrir({ platillo: 'p1' }));
    await toca(() => paginas.abrir('orden'));
    await atras();
    expect(ruta).toBe(`${BASE}/platillo/p1`);
    await toca(() => paginas.abrir('orden'));
    await toca(() => paginas.volver());
    expect(ruta).toBe(`${BASE}/menu`);
    await atras();
    expect(ruta).toBe(BASE);
  });

  // @ac AC-50.8
  it.each(['orden', 'cuenta', 'platillo/p1'])('con un enlace directo a /%s la flecha pone el menú en su lugar', async (que) => {
    montar('/otra', `${BASE}/${que}`);
    await toca(() => paginas.volver());
    expect(ruta).toBe(`${BASE}/menu`);
    await atras();
    expect(ruta).toBe('/otra');
  });

  // @ac AC-50.8
  it('el segundo toque de un doble toque no abre otra encima, y un toque posterior sí abre', async () => {
    montar(BASE, `${BASE}/menu`);
    await toca(() => {
      paginas.abrir('orden');
      paginas.abrir('orden');
    });
    await atras();
    expect(ruta).toBe(`${BASE}/menu`);
    await toca(() => paginas.abrir('orden'));
    expect(ruta).toBe(`${BASE}/orden`);
  });

  // @ac AC-50.8
  it('un historial de otra versión o mal formado se trata como un enlace directo; el de la versión de antes, no', async () => {
    montar('/otra', { pathname: `${BASE}/platillo/p1`, state: { debajo: ['menu', 'inventada'] } });
    await toca(() => paginas.volver());
    await atras();
    expect(ruta).toBe('/otra');
    montar('/otra', `${BASE}/menu`, { pathname: `${BASE}/platillo/p1`, state: { desdeMenu: true } });
    await toca(() => paginas.volver());
    await atras();
    expect(ruta).toBe('/otra');
  });
});

describe('la cuenta que se abre sola (AC-29.19), en el historial', () => {
  // @ac AC-29.19
  it.each([
    ['el menú', []],
    ['«Mi mesa»', ['orden']],
    ['un platillo', ['platillo']],
    ['«Mi mesa» abierta desde un platillo', ['platillo', 'orden']],
    ['un platillo de otro, abierto desde «Mi mesa»', ['orden', 'platillo']],
  ] as const)('encima de %s: queda una sola página y «atrás» lleva al menú', async (_, encima) => {
    montar(BASE, `${BASE}/menu`);
    for (const capa of encima) await toca(() => paginas.abrir(capa === 'platillo' ? { platillo: 'p1' } : capa));
    await toca(() => paginas.ponerLaCuenta());
    expect(ruta).toBe(`${BASE}/cuenta`);
    await atras();
    expect(ruta).toBe(`${BASE}/menu`);
    await atras();
    expect(ruta).toBe(BASE);
  });

  // @ac AC-29.19
  it('con la cuenta ya a la vista no hace nada, y con un enlace directo ocupa su lugar', async () => {
    montar(BASE, `${BASE}/menu`);
    await toca(() => paginas.abrir('cuenta'));
    await toca(() => paginas.ponerLaCuenta());
    await atras();
    expect(ruta).toBe(`${BASE}/menu`);
    montar('/otra', `${BASE}/orden`);
    await toca(() => paginas.ponerLaCuenta());
    expect(ruta).toBe(`${BASE}/cuenta`);
    await atras();
    expect(ruta).toBe('/otra');
  });
});

describe('la mesa se acaba o cambia', () => {
  // @ac AC-50.24
  it('`quitar` deja el menú en lugar de la página, y no toca lo que no es una página', async () => {
    montar(BASE, `${BASE}/orden`);
    await toca(() => paginas.quitar());
    expect(ruta).toBe(`${BASE}/menu`);
    await toca(() => paginas.abrir({ platillo: 'p1' }));
    await toca(() => paginas.quitar());
    expect(ruta).toBe(`${BASE}/platillo/p1`);
  });

  // @ac AC-50.8
  it('quien regresa y toca otro platillo enseguida lo abre: la guarda del doble toque acaba al llegar', async () => {
    montar(BASE, `${BASE}/menu`);
    await act(async () => paginas.abrir({ platillo: 'p1' }));
    await act(async () => navigate(-1));
    await act(async () => paginas.abrir({ platillo: 'p2' }));
    expect(ruta).toBe(`${BASE}/platillo/p2`);
    await act(async () => paginas.volver());
    expect(ruta).toBe(`${BASE}/menu`);
  });
});
