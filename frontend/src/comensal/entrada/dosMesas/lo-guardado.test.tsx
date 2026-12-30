/**
 * AC-34.7, AC-10.3: lo que el teléfono guarda de una mesa se borra al saberse que ya no está en ella, y nunca por un «ya no estás»
 * que habla de otra. La orden que se arma puede llevar una nota con un dato de salud: ni se pierde ni se queda.
 */
import { screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { almacenArmadoLocal } from '../../armado/almacenArmado';
import { avanzar } from '../../orden/utilesPrueba';
import type { SesionMesa } from '../../SesionMesa';
import { marcaDeMesa } from '../espejo';
import { abrirPestana, avisarDelEspejo, CODIGO_DE_LA_3, conPlatillo, dosMesas, ESPEJO, pestanaEnLa3, props, tocar, type DosMesas } from './utilesPrueba';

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

const NOTA = 'alergia al cacahuate';
const copiaDe = (m: DosMesas['la3']) => `carta:orden:v1:${m.entrada.sesion()}`;
/** La orden que se armaba en esa mesa, con una nota que no llegó a mandarse. */
function conNotaSinMandar(m: DosMesas['la3']) {
  const item = { id: '00000000-0000-4000-8000-0000000e0001', platillo_id: '00000000-0000-4000-8000-0000000f0001', nombre: 'Guacamole de la casa', cantidad: 1, notas: null, precio_unitario: 95, subtotal: 95 };
  const orden = { id: '00000000-0000-4000-8000-0000000d0001', estado: 'armando', items: [item], subtotal: 95 };
  window.localStorage.setItem(copiaDe(m), JSON.stringify({ guardado_en: Date.now(), orden, notas: { [item.id]: NOTA } }));
}
const nota = (m: DosMesas['la3']) => window.localStorage.getItem(copiaDe(m))?.includes(NOTA) ?? false;
const espejo = () => JSON.parse(window.localStorage.getItem(ESPEJO) ?? 'null') as { sesion: string } | null;
const titulo = (nombre: string) => screen.findByRole('heading', { name: nombre });

describe('un «ya no estás» sólo olvida la mesa de la que habla', () => {
  // La 3 es la buena; una respuesta tardía regresó la cookie a la 5, de la que ya no es (T-4.157).
  async function laCookieRegreso(d: DosMesas, como: 'cerrada' | 'fuera') {
    if (como === 'cerrada') d.la5.entrada.cerrar();
    else d.la5.entrada.retirar();
    d.cookieDe(d.la5);
  }

  // @ac AC-34.7
  it.each<['cerrada' | 'fuera', string]>([
    ['cerrada', 'La mesa se cerró'],
    ['fuera', 'Ya no estás en la mesa'],
  ])('%s: la pestaña que enseña la buena conserva su orden y su nota', async (como, dice) => {
    const d = await dosMesas();
    await conPlatillo(d);
    await pestanaEnLa3(d);
    conNotaSinMandar(d.la3);
    await laCookieRegreso(d, como);
    d.la3.entrada.sentarOtro(); // la línea avisa y se lee con la cookie que haya
    await titulo(dice);
    expect(espejo()?.sesion).toBe(d.la3.entrada.sesion());
    expect(nota(d.la3)).toBe(true);
  });

  // @ac AC-34.7
  it.each<[string, string]>([
    ['al volver con el pase', '/m/mesa/menu'],
    ['al escanear su mesa', `/m/${CODIGO_DE_LA_3}/menu`],
  ])('%s con la cookie de la otra, tampoco se pierde', async (_, ruta) => {
    const d = await dosMesas();
    conNotaSinMandar(d.la3);
    await laCookieRegreso(d, 'fuera');
    abrirPestana(d, ruta);
    await avanzar(1_000);
    expect(nota(d.la3)).toBe(true);
    expect(espejo()?.sesion).toBe(d.la3.entrada.sesion());
  });

  // @ac AC-34.7
  it.each<[string, string]>([
    ['al volver con el pase', '/m/mesa/menu'],
    ['al escanear su mesa', `/m/${CODIGO_DE_LA_3}/menu`],
  ])('%s contra una API de antes, que no dice de cuál habla, no se borra una orden que no se enseñó', async (_, ruta) => {
    const d = await dosMesas({ comparaLaMesa: false });
    conNotaSinMandar(d.la3);
    await laCookieRegreso(d, 'fuera');
    abrirPestana(d, ruta);
    await avanzar(1_000);
    expect(nota(d.la3)).toBe(true);
    // Con el código, tampoco lo que recuerda la mesa: nadie dijo que hable de ella.
    if (ruta !== '/m/mesa/menu') expect(espejo()?.sesion).toBe(d.la3.entrada.sesion());
  });

  // @ac AC-34.7
  it('al preguntar por ella con el código de la que se dejó, se olvida la dejada y no la de ahora', async () => {
    const d = await dosMesas();
    await pestanaEnLa3(d, `/m/${CODIGO_DE_LA_3}/menu`);
    conNotaSinMandar(d.la3);
    conNotaSinMandar(d.la5);
    d.pasarA(d.la5);
    d.la3.entrada.retirar();
    d.cookieDe(d.la3); // regresó a la dejada
    const ver = d.servicio.ver;
    d.servicio.ver = async (codigo, signal) => ({ ...(await ver(codigo, signal)), soy_comensal: false });
    await avisarDelEspejo();
    await screen.findByRole('button', { name: /^Unirme/ });
    expect(nota(d.la3)).toBe(false);
    expect(nota(d.la5)).toBe(true);
    expect(espejo()?.sesion).toBe(d.la5.entrada.sesion());
  });

  // @ac AC-34.7
  it('y con su código a la vista, al recargar sin red se sigue viendo su menú', async () => {
    const d = await dosMesas();
    await pestanaEnLa3(d, `/m/${CODIGO_DE_LA_3}/menu`);
    const mesa = marcaDeMesa(CODIGO_DE_LA_3);
    almacenArmadoLocal.marcarVisto('la-ceiba', mesa); // la miró antes de unirse
    await laCookieRegreso(d, 'fuera');
    d.la3.entrada.sentarOtro();
    await titulo('Ya no estás en la mesa');
    expect(almacenArmadoLocal.slugVisto(mesa)).toBe('la-ceiba');
  });
});

describe('lo de la mesa que se dejó no se queda en el teléfono (AC-10.3)', () => {
  // @ac AC-10.3 AC-34.7
  it.each<[string, (d: DosMesas) => void, string]>([
    ['al volver con el pase, si se cerró', (d) => d.la3.entrada.cerrar(), '/m/mesa/menu'],
    ['al volver con el pase, si la quitaron', (d) => d.la3.entrada.retirar(), '/m/mesa/menu'],
    ['al escanearla otra vez, si se cerró', (d) => d.la3.entrada.cerrar(), `/m/${CODIGO_DE_LA_3}/menu`],
  ])('%s con la app cerrada', async (_, pierde, ruta) => {
    const d = await dosMesas();
    conNotaSinMandar(d.la3);
    pierde(d);
    // Con el código, el servidor ya no la reconoce como comensal de esa mesa.
    const ver = d.servicio.ver;
    d.servicio.ver = async (codigo, signal) => ({ ...(await ver(codigo, signal)), soy_comensal: false });
    abrirPestana(d, ruta);
    await avanzar(1_000);
    expect(nota(d.la3)).toBe(false);
    expect(espejo()).toBeNull();
  });

  // @ac AC-10.3 AC-34.7
  it('si ya se había cambiado en otra pestaña y también ésa se cerró, no queda ninguna de las dos', async () => {
    const d = await dosMesas();
    await conPlatillo(d);
    await pestanaEnLa3(d);
    conNotaSinMandar(d.la3);
    conNotaSinMandar(d.la5);
    d.pasarA(d.la5);
    d.la5.entrada.cerrar();
    d.la3.entrada.sentarOtro();
    await titulo('La mesa se cerró');
    expect(nota(d.la3)).toBe(false);
    expect(nota(d.la5)).toBe(false);
    expect(espejo()).toBeNull();
  });

  // @ac AC-10.3 AC-34.7
  it('con una API de antes, si se preguntó por la que guardó otra pestaña y se cerró, se olvida cuál era', async () => {
    const d = await dosMesas({ comparaLaMesa: false });
    await conPlatillo(d);
    await pestanaEnLa3(d);
    conNotaSinMandar(d.la3);
    d.pasarA(d.la5);
    d.la5.entrada.cerrar();
    await avisarDelEspejo();
    await titulo('La mesa se cerró');
    expect(espejo()).toBeNull();
    expect(nota(d.la3)).toBe(false);
  });

  // @ac AC-10.3 AC-34.7
  it('en `/m/<código>`, al saberse que ya está en otra, se borra lo que se armaba en la dejada y se conserva lo demás', async () => {
    const d = await dosMesas();
    await conPlatillo(d);
    const u = await pestanaEnLa3(d, `/m/${CODIGO_DE_LA_3}/menu`);
    conNotaSinMandar(d.la3);
    conNotaSinMandar(d.la5);
    d.pasarA(d.la5);
    await tocar(u, /^Mi orden/)();
    await avanzar(700);
    await tocar(u, /^Confirmar mi orden/)();
    await titulo('Ya estás en la mesa 5 de La Ceiba');
    expect(nota(d.la3)).toBe(false);
    expect(nota(d.la5)).toBe(true);
    expect(espejo()?.sesion).toBe(d.la5.entrada.sesion());
  });
});
