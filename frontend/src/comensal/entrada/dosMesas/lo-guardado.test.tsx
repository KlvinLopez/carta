/**
 * AC-34.7, AC-10.3: lo que el teléfono guarda de una mesa se borra al saberse que ya no está en ella, y nunca por un «ya no estás»
 * que habla de otra. La orden que se arma puede llevar una nota con un dato de salud: ni se pierde ni se queda.
 */
import { act, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../../compartido/http';
import { errorSimulado } from '../../../mocks/servicioEntradaSimulado';
import { almacenArmadoLocal } from '../../armado/almacenArmado';
import { avanzar } from '../../orden/utilesPrueba';
import type { SesionMesa } from '../../SesionMesa';
import { marcaDeMesa } from '../espejo';
import { abrirPestana, avisarDelEspejo, CODIGO_DE_LA_3, CODIGO_DE_LA_5, conPlatillo, dosMesas, enLaMesa, ESPEJO, pestanaEnLa3, ponerVisible, props, tocar, type DosMesas } from './utilesPrueba';
import { BARRA } from '../../mesa/utilesPrueba';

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
  // @ac AC-10.3 AC-34.7 AC-42.1
  it.each<[string, (d: DosMesas) => void, string]>([
    ['al volver con el pase, si se cerró', (d) => d.la3.entrada.cerrar(), '/m/mesa/menu'],
    ['al volver con el pase, si la quitaron', (d) => d.la3.entrada.retirar(), '/m/mesa/menu'],
    ['al escanearla otra vez, si se cerró', (d) => d.la3.entrada.cerrar(), `/m/${CODIGO_DE_LA_3}/menu`],
  ])('%s con la app cerrada', async (_, pierde, ruta) => {
    const d = await dosMesas();
    conNotaSinMandar(d.la3);
    const mesa = marcaDeMesa(CODIGO_DE_LA_3);
    almacenArmadoLocal.marcarVisto('la-ceiba', mesa);
    pierde(d);
    // Con el código, el servidor ya no la reconoce como comensal de esa mesa.
    const ver = d.servicio.ver;
    d.servicio.ver = async (codigo, signal) => ({ ...(await ver(codigo, signal)), soy_comensal: false });
    abrirPestana(d, ruta);
    await avanzar(1_000);
    expect(nota(d.la3)).toBe(false);
    expect(espejo()).toBeNull();
    // Quien la acaba de escanear la está viendo: sin red, su menú vuelve.
    expect(almacenArmadoLocal.slugVisto(mesa)).toBe(ruta === '/m/mesa/menu' ? null : 'la-ceiba');
  });

  /** Se cerró con la app cerrada y la vuelve a escanear: el servidor ya no la reconoce como comensal de esa mesa. */
  async function escaneaLaQueSeCerro() {
    const d = await dosMesas();
    conNotaSinMandar(d.la3);
    d.la3.entrada.cerrar();
    const ver = d.servicio.ver;
    d.servicio.ver = async (codigo, signal) => ({ ...(await ver(codigo, signal)), soy_comensal: false });
    return d;
  }

  // @ac AC-10.3 AC-34.7
  it.each<[string, (d: DosMesas) => void]>([
    ['el pase es de otra mesa, donde sí está', (d) => d.cookieDe(d.la5)],
    ['Carta dice que ya no hay pase', (d) => (d.servicio.estado = () => Promise.reject(errorSimulado(401, 'NO_AUTENTICADO')))],
  ])('si %s, sólo se va lo que se armaba en la que escaneó', async (_, cambia) => {
    const d = await escaneaLaQueSeCerro();
    conNotaSinMandar(d.la5);
    cambia(d);
    abrirPestana(d, `/m/${CODIGO_DE_LA_3}/menu`);
    await screen.findByRole('button', { name: /^Unirme/ });
    await avanzar(1_000);
    expect(nota(d.la3)).toBe(false);
    expect(nota(d.la5)).toBe(true);
  });

  // @ac AC-34.7
  it('y si el pase dice que sigue en ella, no se va nada', async () => {
    const d = await dosMesas();
    conNotaSinMandar(d.la3);
    const ver = d.servicio.ver;
    d.servicio.ver = async (codigo, signal) => ({ ...(await ver(codigo, signal)), soy_comensal: false });
    const estado = vi.fn(d.servicio.estado);
    d.servicio.estado = estado;
    abrirPestana(d, `/m/${CODIGO_DE_LA_3}/menu`);
    await screen.findByRole('button', { name: /^Unirme/ });
    await avanzar(1_000);
    expect(estado).toHaveBeenCalledTimes(1);
    expect(nota(d.la3)).toBe(true);
    expect(espejo()?.sesion).toBe(d.la3.entrada.sesion());
  });

  const FALLOS: [string, () => Error][] = [
    ['sin red', () => errorSimulado(0, 'SIN_CONEXION')],
    ['un 503', () => errorSimulado(503, 'SERVICIO_OCUPADO')],
    ['un 429', () => errorSimulado(429, 'DEMASIADAS_PETICIONES')],
    ['un 401 que no es de Carta', () => errorSimulado(401, 'ERROR_INTERNO')],
  ];
  // @ac AC-10.3 AC-34.7
  it.each(FALLOS)('si al preguntar de cuál habla no contesta (%s), se vuelve a preguntar hasta saberlo, y ya no más', async (_, fallo) => {
    const d = await escaneaLaQueSeCerro();
    const estado = vi.fn(d.servicio.estado).mockRejectedValueOnce(fallo());
    d.servicio.estado = estado;
    abrirPestana(d, `/m/${CODIGO_DE_LA_3}/menu`);
    await screen.findByRole('button', { name: /^Unirme/ });
    await avanzar(1_000);
    expect(nota(d.la3)).toBe(true); // nadie ha dicho de cuál habla
    await avanzar(30_000);
    expect(nota(d.la3)).toBe(false);
    await avanzar(120_000);
    expect(estado).toHaveBeenCalledTimes(2);
  });

  // @ac AC-10.3 AC-34.7
  it('y respeta lo que pide esperar, sin preguntar con la página oculta ni después de unirse', async () => {
    const d = await escaneaLaQueSeCerro();
    const estado = vi.fn(d.servicio.estado).mockRejectedValue(new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'x', {}, 'r', 90));
    d.servicio.estado = estado;
    const u = abrirPestana(d, `/m/${CODIGO_DE_LA_3}/menu`);
    await screen.findByRole('button', { name: /^Unirme/ });
    await avanzar(85_000);
    expect(estado).toHaveBeenCalledTimes(1);
    await ponerVisible(false);
    await avanzar(300_000);
    expect(estado).toHaveBeenCalledTimes(1);
    await ponerVisible(true);
    await avanzar(1_100);
    expect(estado).toHaveBeenCalledTimes(2);
    d.cookieDe(d.la5); // ya en una mesa, lo de la visita anterior no se pregunta más
    d.servicio.unirse = async () => d.entradas.la5;
    await tocar(u, /^Unirme/)();
    await enLaMesa(5);
    // La línea de la mesa lee diciendo qué versión espera; la pregunta de la visita anterior, no.
    const preguntas = () => estado.mock.calls.filter((args) => args.length === 2).length;
    const alUnirse = preguntas();
    await avanzar(200_000);
    expect(preguntas()).toBe(alUnirse);
  });

  // @ac AC-10.3 AC-34.7
  it('de la mesa de ahora, si se cierra, tampoco se recuerda cuál era', async () => {
    const d = await dosMesas();
    await pestanaEnLa3(d);
    const suya = marcaDeMesa(CODIGO_DE_LA_5);
    d.pasarA(d.la5);
    almacenArmadoLocal.marcarVisto('la-ceiba', suya); // la miró en la otra pestaña antes de unirse
    d.la5.entrada.cerrar();
    d.la3.entrada.sentarOtro();
    await titulo('La mesa se cerró');
    expect(almacenArmadoLocal.slugVisto(suya)).toBeNull();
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
  it.each<[string, (d: DosMesas) => Promise<unknown>]>([
    ['al saberse que otra pestaña la guardó', avisarDelEspejo],
    ['al avisar la línea', async (d) => d.la3.entrada.sentarOtro()],
    [
      'al reintentar solo, tras quedarse sin red',
      async (d) => {
        d.la5.entrada.fallarUnaVez('estado', errorSimulado(0, 'SIN_CONEXION'));
        await avisarDelEspejo();
        await titulo('Sin conexión');
        await avanzar(30_000);
      },
    ],
  ])('con una API de antes, %s, si la de ahora se cerró se olvida cuál era', async (_, enterarse) => {
    const d = await dosMesas({ comparaLaMesa: false });
    await conPlatillo(d);
    await pestanaEnLa3(d);
    conNotaSinMandar(d.la3);
    d.pasarA(d.la5);
    d.la5.entrada.cerrar();
    await enterarse(d);
    await titulo('La mesa se cerró');
    expect(espejo()).toBeNull();
    expect(nota(d.la3)).toBe(false);
  });

  // @ac AC-10.3 AC-34.7
  it.each<[string, (d: DosMesas) => void, string]>([
    ['lo quitaron', (d) => d.la5.entrada.retirar(), 'Ya no estás en la mesa'],
    ['se cerró', (d) => d.la5.entrada.cerrar(), 'La mesa se cerró'],
  ])('si la línea se abrió ya con la otra y dice que %s, se olvida cuál era', async (_, pierde, dice) => {
    const d = await dosMesas();
    await pestanaEnLa3(d);
    const suya = marcaDeMesa(CODIGO_DE_LA_5);
    almacenArmadoLocal.marcarVisto('la-ceiba', suya);
    // Se corta, se lee (todavía la 3) y al segundo se abre otra: entre medias se cambió en otra pestaña.
    await act(async () => d.la3.entrada.lineas.cortar());
    d.pasarA(d.la5);
    d.retenerRespuesta('estado');
    await avanzar(1_500);
    expect(d.la5.entrada.lineas.abiertas()).toHaveLength(1);
    await act(async () => pierde(d));
    await titulo(dice);
    expect(espejo()).toBeNull();
    expect(almacenArmadoLocal.slugVisto(suya)).toBeNull();
  });

  // @ac AC-10.3 AC-34.7
  it('en `/m/<código>`, al saberse que ya está en otra, se borra lo que se armaba en la dejada y se conserva lo demás', async () => {
    const d = await dosMesas();
    await conPlatillo(d);
    const u = await pestanaEnLa3(d, `/m/${CODIGO_DE_LA_3}/menu`);
    conNotaSinMandar(d.la3);
    conNotaSinMandar(d.la5);
    d.pasarA(d.la5);
    await tocar(u, BARRA)();
    await avanzar(700);
    await tocar(u, /^Confirmar mi orden/)();
    await titulo('Ya estás en la mesa 5 de La Ceiba');
    expect(nota(d.la3)).toBe(false);
    expect(nota(d.la5)).toBe(true);
    expect(espejo()?.sesion).toBe(d.la5.entrada.sesion());
  });
});

describe('un código que no existe sólo olvida lo suyo (T-4.156)', () => {
  const QR_MALO = 'AAAAAAAAAAAAAAAAAAAAAA';
  const noExiste = () => titulo('No encontramos esta mesa');
  const elEspejo = () => window.localStorage.getItem(ESPEJO);
  /** Otra pestaña abre un QR que no es de ninguna mesa. */
  async function abreElMalo(d: DosMesas) {
    abrirPestana(d, `/m/${QR_MALO}`);
    await noExiste();
    await avanzar(1_000);
  }

  // @ac AC-42.1 AC-42.15
  it('lo guardado de la mesa buena se queda, con su orden y su nota', async () => {
    const d = await dosMesas();
    await pestanaEnLa3(d);
    conNotaSinMandar(d.la3);
    const antes = elEspejo();
    await abreElMalo(d);
    expect(elEspejo()).toBe(antes);
    expect(nota(d.la3)).toBe(true);
  });

  // @ac AC-42.1 AC-42.15
  it('y al volver a ella sin red, su carta sigue ahí', async () => {
    const d = await dosMesas();
    await pestanaEnLa3(d);
    await abreElMalo(d);
    d.servicio.estado = () => Promise.reject(errorSimulado(0, 'SIN_CONEXION'));
    abrirPestana(d, '/m/mesa');
    await titulo('La Ceiba');
  });

  /** Lo guardado, como quedaría con esa huella de mesa (o sin ninguna: entró con el QR del mesero). */
  function conHuella(mesa: string | undefined) {
    const { miembro, sesion, slug } = JSON.parse(elEspejo()!) as Record<string, string>;
    window.localStorage.setItem(ESPEJO, JSON.stringify({ miembro, sesion, slug, mesa }));
    return elEspejo();
  }

  // @ac AC-10.3 AC-42.1
  it('se olvida si es de ese código (lo regeneraron)', async () => {
    const d = await dosMesas();
    conHuella(marcaDeMesa(QR_MALO));
    await abreElMalo(d);
    expect(elEspejo()).toBeNull();
  });

  // @ac AC-42.1 AC-42.15
  it('se queda si no dice de qué mesa es: un 404 habla del código, no del pase', async () => {
    const d = await dosMesas();
    const antes = conHuella(undefined);
    await abreElMalo(d);
    expect(elEspejo()).toBe(antes);
  });
});
