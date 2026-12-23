import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { crearServicioEntradaSimulado, errorSimulado, type OpcionesEntradaSimulado } from '../../mocks/servicioEntradaSimulado';
import { crearServicioOrdenSimulado, PLATILLO_A } from '../../mocks/servicioOrdenSimulado';
import type { ServicioOrden } from '../orden/servicioOrden';
import { leerLlaveDelEnlace, soltarLlaveDelEnlace } from './enlace';
import { PantallaLlave } from './PantallaLlave';
import { almacenArmadoDePrueba, armarDosGuacamoles, SECRETO } from './utilesPrueba';

function Destino() {
  const { state } = useLocation() as { state: { entrada?: { miembro: { alias: string } }; noSubieron?: string[] } | null };
  return <p>En la mesa con el pase: {state?.entrada?.miembro.alias}</p>;
}

function montar(url: string, sim = crearServicioEntradaSimulado({ modo: 'llave' }), arm = almacenArmadoDePrueba(), servicioOrden?: ServicioOrden) {
  window.history.pushState(null, '', url);
  const u = userEvent.setup();
  render(
    <BrowserRouter>
      <Routes>
        <Route path="/m/llave" element={<PantallaLlave servicio={sim.servicio} almacenArmado={arm.almacen} servicioOrden={servicioOrden} />} />
        <Route path="/m/mesa" element={<Destino />} />
      </Routes>
    </BrowserRouter>,
  );
  return { sim, arm, u };
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  soltarLlaveDelEnlace();
});
afterEach(() => {
  soltarLlaveDelEnlace();
  window.history.pushState(null, '', '/');
});

describe('el QR de la llave abre Carta (AC-42.6, AC-42.9, AC-42.11)', () => {
  // @ac AC-42.11
  it('el secreto sale de la barra antes de pintar nada y no se guarda en ningún almacén', async () => {
    const { sim, u } = montar(`/m/llave#${SECRETO}`);
    sim.darLlave({ cifras: '482913', secreto: SECRETO, cupo: 4 });
    // Ya en el primer render: ni en la barra ni en el historial ni en lo que el enrutador cree que es la dirección.
    expect(window.location.hash).toBe('');
    expect(window.location.href).not.toContain(SECRETO);
    expect(window.history.state === null || !JSON.stringify(window.history.state).includes(SECRETO)).toBe(true);
    await u.click(await screen.findByRole('button', { name: 'Unirme a la mesa' }));
    expect(await screen.findByText(/En la mesa con el pase/)).toBeInTheDocument();
    const almacenes = JSON.stringify({ ...window.localStorage }) + JSON.stringify({ ...window.sessionStorage });
    expect(almacenes).not.toContain(SECRETO);
    expect(window.location.href).not.toContain(SECRETO);
  });

  // @ac AC-42.6
  it('se une con la llave, sin código de mesa, con lo armado y los minutos; lo que no subió viaja al destino con su nombre', async () => {
    const arm = almacenArmadoDePrueba();
    armarDosGuacamoles(arm.almacen);
    arm.pasan(4);
    const { sim, u } = montar(`/m/llave#${SECRETO}`, undefined, arm);
    sim.darLlave({ cifras: '482913', secreto: SECRETO, cupo: 4 });
    sim.noSuben([PLATILLO_A]);
    await u.click(await screen.findByRole('button', { name: 'Unirme a la mesa' }));
    await screen.findByText(/En la mesa con el pase/);
    const [llamada] = sim.llamadas.filter((l) => l.metodo === 'unirse');
    expect(llamada!.argumentos[0]).toMatchObject({ llave: SECRETO, minutosMenu: 4, orden: [{ platillo_id: PLATILLO_A, cantidad: 2 }] });
    expect(llamada!.argumentos[0]).not.toHaveProperty('codigo');
    expect(arm.almacen.leerCualquiera()).toBeNull();
  });

  // @ac AC-42.9
  it('una llave vencida, sin lugares o sustituida dice «Esta entrada ya no vale. Pide que te den otra»', async () => {
    const { sim, u } = montar(`/m/llave#${SECRETO}`);
    sim.darLlave({ cifras: '482913', secreto: 'otra-llave-aaaaaaaaaaaaaaaa', cupo: 4 });
    await u.click(await screen.findByRole('button', { name: 'Unirme a la mesa' }));
    expect(await screen.findByRole('heading', { name: 'Esta entrada ya no vale' })).toBeInTheDocument();
    expect(screen.getByText('Pide que te den otra.')).toBeInTheDocument();
  });

  // @ac AC-42.9
  it('sin secreto en la dirección (se recargó la página) dice lo mismo y no llama al servidor', async () => {
    const { sim } = montar('/m/llave');
    expect(await screen.findByRole('heading', { name: 'Esta entrada ya no vale' })).toBeInTheDocument();
    expect(sim.llamadas).toHaveLength(0);
  });

  // @ac AC-42.11
  it('un fragmento con forma rara no se manda', async () => {
    const { sim } = montar('/m/llave#%E0%A4%A');
    expect(await screen.findByRole('heading', { name: 'Esta entrada ya no vale' })).toBeInTheDocument();
    expect(sim.llamadas).toHaveLength(0);
    expect(window.location.hash).toBe('');
  });

  // @ac AC-42.6
  it('un fallo de red conserva la clave del intento y deja repetirlo con el mismo toque', async () => {
    const { sim, u } = montar(`/m/llave#${SECRETO}`);
    sim.darLlave({ cifras: '482913', secreto: SECRETO, cupo: 4 });
    sim.fallarUnaVez('unirse', errorSimulado(0, 'SIN_RED', 'Sin red.'));
    await u.click(await screen.findByRole('button', { name: 'Unirme a la mesa' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Sin conexión/);
    await u.click(screen.getByRole('button', { name: 'Unirme a la mesa' }));
    await screen.findByText(/En la mesa con el pase/);
    const claves = sim.llamadas.filter((l) => l.metodo === 'unirse').map((l) => l.argumentos[1]);
    expect(claves).toHaveLength(2);
    expect(claves[0]).toBe(claves[1]);
  });
});

describe('un 5xx al unirse es transitorio, como en la hoja de cifras (B1)', () => {
  // @ac AC-42.6
  it('503 y reintento llevan la misma Idempotency-Key: si la respuesta se perdió, el servidor repite la entrada', async () => {
    const { sim, u } = montar(`/m/llave#${SECRETO}`);
    sim.darLlave({ cifras: '482913', secreto: SECRETO, cupo: 1 });
    sim.fallarUnaVez('unirse', errorSimulado(503, 'NO_DISPONIBLE', 'Luego.'));
    await u.click(await screen.findByRole('button', { name: 'Unirme a la mesa' }));
    await screen.findByRole('alert');
    await u.click(screen.getByRole('button', { name: 'Unirme a la mesa' }));
    await screen.findByText(/En la mesa con el pase/);
    const claves = sim.llamadas.filter((l) => l.metodo === 'unirse').map((l) => l.argumentos[1]);
    expect(claves).toHaveLength(2);
    expect(claves[0]).toBe(claves[1]);
  });

  // @ac AC-42.6
  it('un 4xx definitivo suelta la clave: el siguiente intento es otro', async () => {
    const { sim, u } = montar(`/m/llave#${SECRETO}`);
    sim.darLlave({ cifras: '482913', secreto: SECRETO, cupo: 1 });
    sim.fallarUnaVez('unirse', errorSimulado(422, 'PAYLOAD_INVALIDO', 'x'));
    await u.click(await screen.findByRole('button', { name: 'Unirme a la mesa' }));
    await screen.findByRole('alert');
    await u.click(screen.getByRole('button', { name: 'Unirme a la mesa' }));
    await screen.findByText(/En la mesa con el pase/);
    const claves = sim.llamadas.filter((l) => l.metodo === 'unirse').map((l) => l.argumentos[1]);
    expect(claves[0]).not.toBe(claves[1]);
  });
});

describe('leerLlaveDelEnlace', () => {
  it('lo lee una vez: la segunda lectura sin fragmento nuevo recuerda lo leído y soltar lo olvida', () => {
    window.history.pushState(null, '', `/m/llave?x=1#${SECRETO}`);
    expect(leerLlaveDelEnlace()).toBe(SECRETO);
    expect(window.location.hash).toBe('');
    expect(window.location.search).toBe('?x=1');
    expect(leerLlaveDelEnlace()).toBe(SECRETO);
    soltarLlaveDelEnlace();
    expect(leerLlaveDelEnlace()).toBeNull();
  });
});

describe('cambiarse de mesa con el QR de una llave (AC-34.6)', () => {
  const boton = (name: string) => screen.findByRole('button', { name });
  const guardado = () => JSON.stringify({ ...window.localStorage }) + JSON.stringify({ ...window.sessionStorage });
  /** Sigue en la mesa 7, con dos guacamoles armados, abre el QR de la llave de la 8 y toca «Unirme»: «Ya estás en la mesa 7». */
  async function desdeLaSiete(opciones: OpcionesEntradaSimulado = {}) {
    const arm = almacenArmadoDePrueba();
    armarDosGuacamoles(arm.almacen);
    const m = montar(`/m/llave#${SECRETO}`, crearServicioEntradaSimulado({ modo: 'llave', numeroMesa: 8, otraMesa: { numero: 7 }, ...opciones }), arm);
    m.sim.darLlave({ cifras: '482913', secreto: SECRETO, cupo: 1 });
    await m.u.click(await boton('Unirme a la mesa'));
    await screen.findByRole('heading', { name: 'Ya estás en la mesa 7 de La Ceiba' });
    return m;
  }
  const uniones = (sim: ReturnType<typeof crearServicioEntradaSimulado>) => sim.llamadas.filter((l) => l.metodo === 'unirse');

  // @ac AC-34.6
  it('un toque: la misma llave con `cambiarme`, sin «salir», y sigue en `/m/mesa` con el pase', async () => {
    const { sim, arm, u } = await desdeLaSiete();
    await u.click(await boton('Cambiarme a esta mesa'));
    expect(await screen.findByText(/En la mesa con el pase/)).toBeInTheDocument();
    expect(sim.llamadas.some((l) => l.metodo === 'salir')).toBe(false);
    const [primera, segunda] = uniones(sim);
    expect(primera!.argumentos[0]).not.toHaveProperty('cambiarme');
    expect(segunda!.argumentos[0]).toEqual({ ...(primera!.argumentos[0] as object), cambiarme: true });
    expect(sim.otraMesa()).toBe('fuera');
    expect(arm.almacen.leerCualquiera()).toBeNull(); // lo armado subió con el cambio
  });

  // @ac AC-34.6
  it.each<[string, OpcionesEntradaSimulado, (sim: ReturnType<typeof crearServicioEntradaSimulado>) => void, RegExp]>([
    ['la 8 está llena', { ocupados: 12 }, () => undefined, /La mesa 8 ya está completa/],
    ['la llave venció', {}, (sim) => sim.vencerLlave(), /La entrada que te dieron para la otra mesa ya no vale. Pide que te den otra/],
  ])('%s: dice por qué, sigue en la 7 y no se pierde lo armado', async (_caso, opciones, alterar, motivo) => {
    const { sim, arm, u } = await desdeLaSiete(opciones);
    alterar(sim);
    await u.click(await boton('Cambiarme a esta mesa'));
    expect(await screen.findByRole('heading', { name: 'Sigues en la mesa 7' })).toBeInTheDocument();
    expect(screen.getByText(motivo)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /código/ })).toBeNull(); // con el QR no hay cifras que escribir
    expect(sim.otraMesa()).toBe('dentro');
    expect(arm.almacen.leerCualquiera()?.items).toEqual([expect.objectContaining({ platillo_id: PLATILLO_A, cantidad: 2 })]);
    await u.click(await boton('Seguir en la mesa 7'));
    expect(await screen.findByText(/En la mesa con el pase/)).toBeInTheDocument();
  });

  // @ac AC-34.6
  it('si algo le impide salir de la 7, lo dice y ofrece llamar a su mesero', async () => {
    const { sim, u } = await desdeLaSiete();
    sim.conCargosPorPagar('Tienes consumo por pagar.');
    await u.click(await boton('Cambiarme a esta mesa'));
    expect(await boton('Llamar a mi mesero')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('ya no puedes cambiarte por tu cuenta');
    expect(sim.otraMesa()).toBe('dentro');
  });

  // @ac AC-34.6
  // @ac AC-42.11
  it('si se pierde la respuesta, lo repite con la misma clave y recoge la misma entrada; el secreto no se guarda nunca', async () => {
    const { sim, u } = await desdeLaSiete();
    sim.perderRespuesta();
    expect(guardado()).not.toContain(SECRETO);
    await u.click(await boton('Cambiarme a esta mesa'));
    await screen.findByRole('heading', { name: 'Estamos confirmando tu cambio de mesa' });
    expect(guardado()).not.toContain(SECRETO);
    await u.click(await boton('Intentarlo ahora'));
    expect(await screen.findByText(/En la mesa con el pase/)).toBeInTheDocument();
    const [, primera, repetida] = uniones(sim);
    expect(repetida!.argumentos.slice(0, 2)).toEqual(primera!.argumentos.slice(0, 2));
    expect(sim.lugaresUsados()).toBe(1);
  });

  // @ac AC-34.6
  it.each<[string, OpcionesEntradaSimulado, string]>([
    ['entra a la 8 con la llave que sigue en memoria', {}, ''],
    ['si la 8 está llena, dice eso y no que siga en la 7', { ocupados: 12 }, 'Esta mesa ya está completa'],
  ])('si al llamar al mesero la 7 ya se cerró, %s', async (_caso, opciones, dice) => {
    const sim = crearServicioEntradaSimulado({ modo: 'llave', numeroMesa: 8, otraMesa: { numero: 7 }, ...opciones });
    sim.conCargosPorPagar('Tienes consumo por pagar.'); // el 409 ya llega sin «Cambiarme»: sólo «Seguir» y «Llamar»
    const orden = crearServicioOrdenSimulado();
    orden.fallarUnaVez('llamarMesero', errorSimulado(410, 'SESION_CERRADA'));
    const { u } = montar(`/m/llave#${SECRETO}`, sim, undefined, orden.servicio);
    sim.darLlave({ cifras: '482913', secreto: SECRETO, cupo: 1 });
    await u.click(await boton('Unirme a la mesa'));
    const llamar = await boton('Llamar a mi mesero');
    sim.cerrarLaOtra();
    await u.click(llamar);
    if (dice) expect(await screen.findByRole('heading', { name: dice })).toBeInTheDocument();
    else expect(await screen.findByText(/En la mesa con el pase/)).toBeInTheDocument();
    expect(uniones(sim)).toHaveLength(2);
    expect(uniones(sim)[1]!.argumentos[0]).toMatchObject({ llave: SECRETO });
    expect(uniones(sim)[1]!.argumentos[0]).not.toHaveProperty('cambiarme');
  });
});
