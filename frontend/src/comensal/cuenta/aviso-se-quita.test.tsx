/**
 * El aviso de una lectura fallida de la cuenta se quita solo cuando el servidor vuelve (T-4.96, AC-13.5), también con la
 * hoja abierta y la cuenta sin cerrar; y la lectura que contesta no borra lo que se le respondió a la persona por algo
 * que intentó.
 */
import { act, renderHook, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi, ESTADO_SIN_RED } from '../../compartido/http';
import { CODIGO_SEMILLA } from '../../mocks/servicioEntradaSimulado';
import { crearServicioCuentaSimulado } from '../../mocks/servicioCuentaSimulado';
import type { SesionEstado } from '../entrada/servicio';
import { abrirMiOrden, avanzar, montarMesa, screen } from '../orden/utilesPrueba';
import type { RespuestaCuenta } from './servicioCuenta';
import { useCuenta } from './useCuenta';

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  ocultar(false);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function ocultar(oculto: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => oculto });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (oculto ? 'hidden' : 'visible') });
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
}

const GENERICO = 'No pudimos completar la acción. Inténtalo de nuevo.';
const SIN_CONEXION = 'Sin conexión. Tu cuenta sigue como estaba; inténtalo de nuevo cuando vuelva la red.';
const EN_10_MIN = 22;
const ocupado = (reintentarEn: number | null = null) => new ErrorApi(503, 'SERVICIO_OCUPADO', 'x', {}, null, reintentarEn);
const sinRed = () => new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'x');
const seVe = (texto: string) => screen.queryByText(texto) !== null;

async function conLaHoja() {
  const m = await montarMesa(`/m/${CODIGO_SEMILLA}/menu`);
  await m.u.click(within(await abrirMiOrden(m.u)).getByRole('button', { name: 'Cerrar mi cuenta' }));
  const hoja = await screen.findByRole('dialog', { name: 'Cerrar mi cuenta' });
  await avanzar(1000);
  const lecturas = () => m.cuenta.llamadas.filter((l) => l.metodo === 'obtener').length;
  const cambiaLaMesa = async () => {
    act(() => m.entrada.fijarFase('armando'));
    await avanzar(200);
  };
  return { ...m, hoja, lecturas, cambiaLaMesa };
}
const caida = (cuenta: ReturnType<typeof crearServicioCuentaSimulado>, veces = 100, error: () => ErrorApi = () => ocupado()) => {
  for (let i = 0; i < veces; i++) cuenta.fallarUnaVez('obtener', error());
};
async function pasan(ms: number) {
  for (let queda = ms; queda > 0; queda -= 60_000) await avanzar(Math.min(queda, 60_000));
}

describe('la hoja de la cuenta sin cerrar', () => {
  // @ac AC-13.5
  it('el aviso se quita solo a los 3 s, sin que la mesa cambie, y no se sigue leyendo', async () => {
    const m = await conLaHoja();
    caida(m.cuenta, 1);
    await m.cambiaLaMesa();
    expect(seVe(GENERICO)).toBe(true);
    const antes = m.lecturas();
    await avanzar(2_000);
    expect([m.lecturas() - antes, seVe(GENERICO)]).toEqual([0, true]);
    await avanzar(1_100);
    expect([m.lecturas() - antes, seVe(GENERICO)]).toEqual([1, false]);
    await pasan(600_000);
    expect(m.lecturas() - antes).toBe(1);
  });

  // @ac AC-13.5
  it('control: con el servidor todavía caído el aviso sigue y salen sólo las lecturas del retroceso', async () => {
    const m = await conLaHoja();
    caida(m.cuenta);
    await m.cambiaLaMesa();
    const antes = m.lecturas();
    await pasan(600_000);
    expect([m.lecturas() - antes, seVe(GENERICO)]).toEqual([EN_10_MIN, true]);
  });

  // @ac AC-13.5
  it('un 404 se dice y no insiste', async () => {
    const m = await conLaHoja();
    m.cuenta.fallarUnaVez('obtener', new ErrorApi(404, 'CUENTA_NO_ENCONTRADA', 'x'));
    await m.cambiaLaMesa();
    const antes = m.lecturas();
    await pasan(600_000);
    expect([m.lecturas() - antes, seVe(GENERICO)]).toEqual([0, true]);
  });

  // @ac AC-28.3
  it('con la página oculta no sale ninguna; al cerrar la hoja, tampoco', async () => {
    const m = await conLaHoja();
    caida(m.cuenta);
    await m.cambiaLaMesa();
    ocultar(true);
    let antes = m.lecturas();
    await pasan(600_000);
    expect(m.lecturas() - antes).toBe(0);
    ocultar(false);
    await avanzar(5_000);
    await m.u.click(within(m.hoja).getByRole('button', { name: 'Cerrar la hoja de mi cuenta' }));
    antes = m.lecturas();
    await pasan(600_000);
    expect(m.lecturas() - antes).toBe(0);
  });

  // @ac AC-13.5
  it('la lectura que contesta no borra lo que se le respondió a la persona', async () => {
    const m = await conLaHoja();
    m.cuenta.fallarUnaVez('cerrar', sinRed());
    await m.u.click(within(m.hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
    await screen.findByText(SIN_CONEXION);
    const antes = m.lecturas();
    await m.cambiaLaMesa();
    expect([m.lecturas() - antes, seVe(SIN_CONEXION)]).toEqual([1, true]);
  });

  // @ac AC-13.5
  it('una lectura que falla después no sustituye la respuesta, ni la repetición que contesta la borra', async () => {
    const m = await conLaHoja();
    m.cuenta.fallarUnaVez('cerrar', sinRed());
    await m.u.click(within(m.hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
    await screen.findByText(SIN_CONEXION);
    caida(m.cuenta, 1);
    await m.cambiaLaMesa();
    const antes = m.lecturas();
    expect([seVe(SIN_CONEXION), seVe(GENERICO)]).toEqual([true, false]);
    await avanzar(3_100);
    expect([m.lecturas() - antes, seVe(SIN_CONEXION)]).toEqual([1, true]);
  });

  // @ac AC-13.5
  it('la respuesta a la persona se va al cerrar la hoja: al volver a abrirla no está', async () => {
    const m = await conLaHoja();
    m.cuenta.fallarUnaVez('cerrar', sinRed());
    await m.u.click(within(m.hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
    await screen.findByText(SIN_CONEXION);
    await m.u.click(within(m.hoja).getByRole('button', { name: 'Cerrar la hoja de mi cuenta' }));
    await avanzar(1000);
    await m.u.click(within(await abrirMiOrden(m.u)).getByRole('button', { name: 'Cerrar mi cuenta' }));
    await screen.findByRole('dialog', { name: 'Cerrar mi cuenta' });
    await avanzar(1000);
    expect(seVe(SIN_CONEXION)).toBe(false);
  });
});

describe('lo respondido a la persona, en la hoja', () => {
  // @ac AC-13.5
  it.each([['la mesa avisa antes que la respuesta', true], ['la respuesta llega antes que el aviso', false]])(
    'si el cierre sí se hizo y se perdió la respuesta, no dice las dos cosas: %s',
    async (_orden, antes) => {
      const m = await conLaHoja();
      const soltar = antes ? m.cuenta.retenerRespuesta('cerrar') : null;
      m.cuenta.perderRespuesta('cerrar');
      await m.u.click(within(m.hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
      await avanzar(300);
      await act(async () => soltar?.());
      await avanzar(300);
      expect([seVe('Cerraste tu cuenta.'), seVe(SIN_CONEXION)]).toEqual([true, false]);
    },
  );
});

describe('useCuenta', () => {
  const estado = (yo: string, mio: string) => ({ id: 'S', yo, miembros: [{ id: yo, alias: 'x', estado: mio }], total_miembros: 1, listos: 0 }) as unknown as SesionEstado;

  type Cuenta = ReturnType<typeof useCuenta>;
  /** El hook con una mesa que se puede avisar (`avisa`, como el canal) y la hoja abierta o no. */
  async function conElHook(sim = crearServicioCuentaSimulado(), mio = 'armando', servicio = sim.servicio) {
    const h = renderHook((p: { estado: SesionEstado; activa: boolean }) => useCuenta({ estado: p.estado, servicio, activa: p.activa }), {
      initialProps: { estado: estado('a', mio), activa: true },
    });
    await avanzar(100);
    let props = { estado: estado('a', mio), activa: true };
    const pon = async (cambios: Partial<typeof props>) => {
      props = { ...props, ...cambios };
      h.rerender(props);
      await avanzar(100);
    };
    return {
      sim,
      ahora: (): Cuenta => h.result.current,
      avisa: (m = mio) => pon({ estado: estado('a', m) }),
      hoja: (activa: boolean) => pon({ activa }),
      hacer: async (f: (c: Cuenta) => Promise<unknown>) => act(async () => void (await f(h.result.current))),
      lecturas: () => sim.llamadas.filter((l) => l.metodo === 'obtener').length,
    };
  }

  // @ac AC-13.5
  it.each<[string, 'cerrar' | 'yaPague' | 'cambiarPropina', (c: Cuenta) => Promise<unknown>]>([
    ['cerrar', 'cerrar', (c) => c.cerrar(0)],
    ['«Ya pagué»', 'yaPague', (c) => c.yaPague()],
    ['la propina', 'cambiarPropina', (c) => c.cambiarPropina(5000)],
  ])('%s sin respuesta pero hecho: la respuesta se va al leer la cuenta nueva', async (_que, metodo, accion) => {
    const sim = crearServicioCuentaSimulado();
    if (metodo !== 'cerrar') await sim.servicio.cerrar(0, null);
    const m = await conElHook(sim, metodo === 'cerrar' ? 'armando' : 'cuenta_cerrada');
    sim.perderRespuesta(metodo);
    await m.hacer(accion);
    expect(m.ahora().aviso).toBe('sin_conexion');
    await m.avisa('cuenta_cerrada');
    expect(m.ahora().aviso).toBeNull();
  });

  // @ac AC-13.5
  it('«Ya pagué» sin respuesta y ya validado: no queda «sigue como estaba»', async () => {
    const sim = crearServicioCuentaSimulado();
    await sim.servicio.cerrar(0, null);
    const m = await conElHook(sim, 'cuenta_cerrada');
    sim.perderRespuesta('yaPague');
    await m.hacer((c) => c.yaPague());
    sim.validarPago('Marisol');
    await m.avisa('pagada');
    expect([m.ahora().aviso, m.ahora().cuenta?.estado]).toEqual([null, 'pagada']);
  });

  // @ac AC-13.5
  it('un 503 al cerrar y después la cierra Marisol: la respuesta se va', async () => {
    const m = await conElHook();
    m.sim.fallarUnaVez('cerrar', ocupado());
    await m.hacer((c) => c.cerrar(0));
    expect(m.ahora().aviso).toBe('generico');
    m.sim.cerrarPorPersonal('Marisol');
    await m.avisa('cuenta_cerrada');
    expect(m.ahora().aviso).toBeNull();
  });

  /** «Ya pagué» en camino, la cuenta cambia por otra cosa y después falla con `error`. */
  async function cambiaMientrasViaja(error: ErrorApi) {
    const sim = crearServicioCuentaSimulado();
    await sim.servicio.cerrar(0, null);
    const m = await conElHook(sim, 'cuenta_cerrada');
    sim.fallarUnaVez('yaPague', error);
    const soltar = sim.retener('yaPague');
    act(() => void m.ahora().yaPague());
    await sim.servicio.cambiarPropina(5000);
    await m.avisa('cuenta_cerrada');
    await act(async () => soltar());
    return m;
  }
  const rechazo = (estado: number) => new ErrorApi(estado, estado === 429 ? 'DEMASIADAS_PETICIONES' : 'PAYLOAD_INVALIDO', 'x');

  // @ac AC-13.5
  it.each([
    [429, 'limite'],
    [422, 'generico'],
  ])('un %d dice que no se hizo: sale aunque la cuenta cambiara en el camino, y se va cuando vuelve a cambiar', async (status, aviso) => {
    const m = await cambiaMientrasViaja(rechazo(status));
    expect(m.ahora().aviso).toBe(aviso);
    await m.avisa('cuenta_cerrada'); // 304
    expect(m.ahora().aviso).toBe(aviso);
    await m.sim.servicio.cambiarPropina(6000);
    await m.avisa('cuenta_cerrada');
    expect(m.ahora().aviso).toBeNull();
  });

  // @ac AC-13.5
  it.each([
    ['sin respuesta', sinRed()],
    ['un 408', new ErrorApi(408, 'TIEMPO_AGOTADO', 'x')],
    ['un 503', ocupado()],
    ['un 500', new ErrorApi(500, 'ERROR_INTERNO', 'x')],
    ['un 200 que no se deja leer', new ErrorApi(200, 'RESPUESTA_INVALIDA', 'x')],
  ])('con %s pudo hacerse: con otra cuenta a la vista no se dice nada', async (_que, error) => {
    const m = await cambiaMientrasViaja(error);
    expect([m.ahora().aviso, m.ahora().cuenta?.propina_centavos]).toEqual([null, 5000]);
  });

  // @ac AC-13.5
  it('con la cuenta igual, la respuesta sigue tras varias lecturas buenas y malas', async () => {
    const m = await conElHook();
    m.sim.fallarUnaVez('cerrar', sinRed());
    await m.hacer((c) => c.cerrar(0));
    const vistas: unknown[] = [];
    await m.avisa(); // 304
    vistas.push(m.ahora().aviso);
    m.sim.anotarItems([]); // otra versión con lo mismo: un 200 idéntico
    await m.avisa();
    vistas.push(m.ahora().aviso);
    m.sim.fallarUnaVez('obtener', ocupado());
    await m.avisa();
    vistas.push(m.ahora().aviso);
    await avanzar(3_500); // la repetición contesta
    vistas.push(m.ahora().aviso);
    expect(vistas).toEqual(['sin_conexion', 'sin_conexion', 'sin_conexion', 'sin_conexion']);
  });

  // @ac AC-13.5
  it('un 401 se va cuando una lectura contesta, con la misma cuenta', async () => {
    const m = await conElHook();
    m.sim.fallarUnaVez('cerrar', new ErrorApi(401, 'NO_AUTENTICADO', 'x'));
    await m.hacer((c) => c.cerrar(0));
    expect(m.ahora().aviso).toBe('credencial');
    await m.avisa();
    expect(m.ahora().aviso).toBeNull();
  });

  // @ac AC-13.5
  it('lo que falló con la hoja ya cerrada no sale al abrirla media hora después', async () => {
    const m = await conElHook();
    const soltar = m.sim.retener('cerrar');
    m.sim.fallarUnaVez('cerrar', sinRed());
    act(() => void m.ahora().cerrar(0));
    await m.hoja(false);
    await act(async () => soltar());
    await pasan(30 * 60_000);
    await m.hoja(true);
    expect(m.ahora().aviso).toBeNull();
  });

  // @ac AC-13.5
  it('«Yo pago la de Ana» que por fin contesta sola quita la respuesta anterior', async () => {
    const m = await conElHook();
    m.sim.dejarEnLaMesa({ miembroId: '00000000-0000-4000-8000-000000000002', alias: 'Ana' });
    m.sim.fallarUnaVez('cerrar', sinRed());
    await m.hacer((c) => c.cerrar(0));
    await m.hacer((c) => c.tomar('00000000-0000-4000-8000-000000000002', 13000, true));
    expect([m.ahora().aviso, m.ahora().cuenta?.consumo_centavos]).toEqual([null, 61000]);
  });

  /** Cada lectura de la cuenta queda en la mano de la prueba. */
  async function enLaMano() {
    const sim = crearServicioCuentaSimulado();
    const enElAire: { contesta: (r: RespuestaCuenta) => void; falla: (e: unknown) => void }[] = [];
    const m = await conElHook(sim, 'armando', { ...sim.servicio, obtener: () => new Promise<RespuestaCuenta>((contesta, falla) => enElAire.push({ contesta, falla })) });
    const de = (consumo: number): RespuestaCuenta => ({ sinCambios: false, cuenta: { ...sim.cuenta(), consumo_centavos: consumo }, etag: `"${consumo}"` });
    const contesta = async (i: number, r: RespuestaCuenta) => act(async () => enElAire[i]!.contesta(r));
    const falla = async (i: number) => act(async () => enElAire[i]!.falla(ocupado()));
    await contesta(0, de(48000));
    await m.avisa();
    await falla(1);
    await avanzar(3_100); // la 2 es la repetición
    await m.avisa(); // la 3, la que pide el canal
    return { ...m, enElAire, de, contesta, falla, visto: () => [m.ahora().cuenta?.consumo_centavos, m.ahora().aviso] };
  }

  // @ac AC-13.5
  it('la repetición que llega después de la del canal no pisa lo más nuevo', async () => {
    const m = await enLaMano();
    await m.contesta(3, m.de(60000));
    await m.contesta(2, m.de(48000));
    expect(m.visto()).toEqual([60000, null]);
  });

  // @ac AC-13.5
  it('una repetición que falla después de que la del canal contestó no pone el aviso', async () => {
    const m = await enLaMano();
    await m.contesta(3, m.de(60000));
    await m.falla(2);
    expect(m.visto()).toEqual([60000, null]);
    await avanzar(31_000);
    expect(m.enElAire.length).toBe(4);
  });

  // @ac AC-13.5
  it('si la del canal falla, un 304 de la repetición anterior no quita el aviso ni apaga el reintento', async () => {
    const m = await enLaMano();
    await m.falla(3);
    await m.contesta(2, { sinCambios: true });
    expect(m.visto()).toEqual([48000, 'generico']);
    await avanzar(31_000);
    expect(m.enElAire.length).toBe(5);
  });

  // @ac AC-13.5
  it('las dos a la vez, la repetición bien y la del canal mal: el reintento sigue vivo', async () => {
    const m = await enLaMano();
    const sigue = m.de(48000);
    await act(async () => {
      m.enElAire[2]!.contesta(sigue);
      m.enElAire[3]!.falla(ocupado());
    });
    await avanzar(31_000);
    expect(m.enElAire.length).toBe(5);
    await m.contesta(4, sigue);
    expect(m.visto()).toEqual([48000, null]);
  });

  // @ac AC-13.5
  it('con una lectura del canal en camino la repetición se salta su turno', async () => {
    const m = await enLaMano();
    await m.falla(3);
    await m.falla(2);
    await m.avisa(); // la 4, del canal, se queda en el aire
    await pasan(120_000);
    expect(m.enElAire.length).toBe(5);
  });

  /** La primera lectura ya contestó y la siguiente falla; la repetición queda programada. */
  async function conFallo(error = ocupado()) {
    const m = await conElHook();
    m.sim.fallarUnaVez('obtener', error);
    await m.avisa();
    return m;
  }

  // @ac AC-13.5
  it('no se adelanta al Retry-After que pidió otra lectura', async () => {
    const m = await conFallo();
    m.sim.fallarUnaVez('obtener', ocupado(60));
    await m.avisa();
    const antes = m.lecturas();
    await pasan(55_000);
    expect(m.lecturas() - antes).toBe(0);
    await pasan(20_000);
    expect(m.lecturas() - antes).toBe(1);
  });

  // @ac AC-13.5
  it.each([
    ['no pide espera', null],
    ['pide 2 s', 2],
  ])('otro fallo que %s no acorta los 60 s que ya pidió el servidor', async (_que, segundos) => {
    const m = await conFallo(); // arranca la repetición a los 3 s
    m.sim.fallarUnaVez('obtener', ocupado(60));
    await m.avisa();
    m.sim.fallarUnaVez('obtener', ocupado(segundos));
    await m.avisa();
    const antes = m.lecturas();
    await pasan(55_000);
    expect(m.lecturas() - antes).toBe(0);
  });

  // @ac AC-13.5
  it('una lectura que contesta olvida la espera pedida: el siguiente fallo se repite a los 3 s', async () => {
    const m = await conFallo(ocupado(60));
    await m.avisa(); // ésta contesta
    m.sim.fallarUnaVez('obtener', ocupado());
    await m.avisa();
    const antes = m.lecturas();
    await avanzar(3_500);
    expect([m.lecturas() - antes, m.ahora().aviso]).toEqual([1, null]);
  });

  // @ac AC-13.5
  it('mientras la última lectura sigue en camino se dice que está cargando, aunque conteste una anterior', async () => {
    const sim = crearServicioCuentaSimulado();
    const enElAire: ((r: RespuestaCuenta) => void)[] = [];
    const m = await conElHook(sim, 'armando', { ...sim.servicio, obtener: () => new Promise<RespuestaCuenta>((ok) => enElAire.push(ok)) });
    await m.avisa();
    await act(async () => enElAire[0]!({ sinCambios: true }));
    expect(m.ahora().cargando).toBe(true);
    await act(async () => enElAire[1]!({ sinCambios: true }));
    expect(m.ahora().cargando).toBe(false);
  });

  // @ac AC-13.5
  it('con un Retry-After llegado con la página oculta, al volver espera', async () => {
    const m = await conElHook();
    const soltar = m.sim.retener('obtener');
    m.sim.fallarUnaVez('obtener', ocupado(60));
    await m.avisa();
    ocultar(true);
    await act(async () => soltar());
    ocultar(false);
    const antes = m.lecturas();
    await pasan(55_000);
    expect(m.lecturas() - antes).toBe(0);
    await pasan(20_000);
    expect(m.lecturas() - antes).toBe(1);
  });

  // @ac AC-13.5
  it('un Retry-After de una hora se queda en el tope de 5 minutos', async () => {
    const m = await conFallo(ocupado(3600));
    const antes = m.lecturas();
    await pasan(295_000);
    expect(m.lecturas() - antes).toBe(0);
    await pasan(40_000);
    expect(m.lecturas() - antes).toBe(1);
  });

  // @ac AC-13.5
  it('con el reloj del teléfono corregido una hora atrás, la repetición sale a su hora', async () => {
    const m = await conFallo(ocupado(2));
    vi.setSystemTime(Date.now() - 3_600_000);
    const antes = m.lecturas();
    await avanzar(3_500);
    expect(m.lecturas() - antes).toBe(1);
  });

  // @ac AC-13.5
  it('pidiendo 2 s cada vez, en 10 minutos salen las del retroceso, no una cada 2 s', async () => {
    const m = await conElHook();
    caida(m.sim, 1000, () => ocupado(2));
    await m.avisa();
    const antes = m.lecturas();
    await pasan(600_000);
    expect(m.lecturas() - antes).toBe(EN_10_MIN);
  });

  // @ac AC-13.5
  it('una lectura pedida antes de una acción no pisa lo que ésta contestó', async () => {
    const sim = crearServicioCuentaSimulado();
    await sim.servicio.cerrar(0, null);
    const m = await conElHook(sim, 'cuenta_cerrada');
    const soltar = sim.retener('obtener');
    sim.anotarItems([]); // otra versión: la lectura en el aire trae la cuenta de antes de «Ya pagué»
    await m.avisa('cuenta_cerrada');
    await m.hacer((c) => c.yaPague());
    await act(async () => soltar());
    expect(m.ahora().cuenta?.aviso_pagado_en).not.toBeNull();
  });

  // @ac AC-13.5
  it('con la cuenta cerrada y cayendo, cerrar y reabrir la hoja deja el aviso', async () => {
    const sim = crearServicioCuentaSimulado();
    await sim.servicio.cerrar(0, null);
    const m = await conElHook(sim, 'cuenta_cerrada');
    caida(sim);
    await m.avisa('cuenta_cerrada');
    await m.hoja(false);
    const cerrada = m.ahora().aviso;
    await m.hoja(true);
    expect([cerrada, m.ahora().aviso]).toEqual(['generico', 'generico']);
  });

  // @ac AC-13.5
  it('con una acción en camino no se repite la lectura; al contestar, sí', async () => {
    const sim = crearServicioCuentaSimulado();
    await sim.servicio.cerrar(0, null);
    const cerrada = estado('a', 'cuenta_cerrada');
    caida(sim, 1);
    const { result } = renderHook(() => useCuenta({ estado: cerrada, servicio: sim.servicio, activa: true }));
    await avanzar(100);
    expect(result.current.aviso).toBe('generico');
    const lecturas = () => sim.llamadas.filter((l) => l.metodo === 'obtener').length;
    const antes = lecturas();
    const soltar = sim.retener('yaPague');
    act(() => void result.current.yaPague());
    await pasan(120_000);
    expect(lecturas() - antes).toBe(0);
    await act(async () => soltar());
    await pasan(60_000);
    expect(lecturas() - antes).toBe(1);
    expect(result.current.aviso).toBeNull();
  });

  // @ac AC-13.5
  it('otra persona en el teléfono no hereda la respuesta que se le dio a la anterior', async () => {
    const sim = crearServicioCuentaSimulado();
    const { result, rerender } = renderHook((p: { estado: SesionEstado }) => useCuenta({ estado: p.estado, servicio: sim.servicio, activa: true }), { initialProps: { estado: estado('a', 'armando') } });
    await avanzar(100);
    sim.fallarUnaVez('cerrar', sinRed());
    await act(async () => void (await result.current.cerrar(0)));
    expect(result.current.aviso).toBe('sin_conexion');
    rerender({ estado: estado('b', 'armando') });
    await avanzar(100);
    expect(result.current.aviso).toBeNull();
  });
});
