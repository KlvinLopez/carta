// Crear el restaurante y las mesas en el asistente cuando se pierde la respuesta (T-4.134).
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { crearServicioSimulado, type Simulado } from '../../mocks/servicioSimulado';
import { crearTextosSimulados, SIN_TEXTOS, textosPublicados } from '../../mocks/textosDelPanelSimulados';
import { SIN_RESPUESTA } from '../../mocks/unaVez';
import { guardarIntento, leerIntento, VIGENCIA_INTENTO_MS } from '../gestion/intentos';
import { PLAZO_MS } from '../gestion/plazo';
import { ContextoTextos } from '../textos/textosDelPanel';
import { AsistenteConServicio } from './Asistente';

const CAMBIADOS = new ErrorApi(409, 'TERMINOS_CAMBIADOS', 'Los términos cambiaron. Lee los de ahora y toca otra vez.', { vigente: 2 });

async function avanzar(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function montar(sim: Simulado = crearServicioSimulado(), textos = crearTextosSimulados(SIN_TEXTOS)) {
  const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const vista = render(
    <MemoryRouter>
      <ContextoTextos.Provider value={textos.textos}>
        <AsistenteConServicio servicio={sim.servicio} />
      </ContextoTextos.Provider>
    </MemoryRouter>,
  );
  return { sim, u, textos, vista };
}

const nombre = () => screen.getByLabelText('Nombre del restaurante');
const seguir = () => screen.getByRole('button', { name: /^(Continuar|Acepto y sigo)$/ });
const comprobar = () => screen.queryByRole('button', { name: 'Comprobar' });
const enLaCarta = () => screen.findByRole('heading', { name: 'Sube tu carta' });
const altas = (sim: Simulado) => sim.llamadas.filter((l) => l.metodo === 'crearRestaurante');
const claves = (sim: Simulado) => new Set(altas(sim).map((l) => l.argumentos[2]));
/** Lo que oye esta pestaña cuando otra escribe en el almacenamiento, que ya lo trae. */
const desdeOtraPestana = (cambio: Record<string, unknown>) =>
  act(async () => {
    const clave = 'carta.panel.intento.restaurante';
    const crudo = JSON.stringify({ ...JSON.parse(window.localStorage.getItem(clave)!), ...cambio });
    window.localStorage.setItem(clave, crudo);
    window.dispatchEvent(new StorageEvent('storage', { key: clave, newValue: crudo, storageArea: window.localStorage }));
  });
const nombres = (sim: Simulado) => sim.restaurantes().map((r) => r.nombre);

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('el restaurante, si se pierde la respuesta', () => {
  // @ac AC-49.17
  it('ya había quedado: no dice que no se creó, lo repite solo y sigue con ése', async () => {
    const { sim, u } = montar();
    sim.perderRespuesta('crearRestaurante');
    await u.type(nombre(), 'La Ceiba');
    await u.click(seguir());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No nos llegó la respuesta y no sabemos si tu restaurante quedó creado. Lo seguimos comprobando; no se crea otro.',
    );
    expect(document.body).not.toHaveTextContent(/No pudimos crear/);
    await avanzar(5_000);
    await enLaCarta();
    expect(nombres(sim)).toEqual(['La Ceiba']);
    expect(claves(sim).size).toBe(1);
    // Pidió eso mismo: no hay nada que contarle.
    expect(screen.queryByText(/ya se había creado/)).toBeNull();
  });

  // @ac AC-49.17
  it('no había llegado: al repetir se crea uno, y tocar otra vez el botón no crea otro', async () => {
    const { sim, u } = montar();
    sim.fallarUnaVez('crearRestaurante', SIN_RESPUESTA);
    sim.perderRespuesta('crearRestaurante');
    await u.type(nombre(), 'La Ceiba');
    await u.click(seguir());
    await screen.findByRole('alert');
    await u.click(seguir());
    await u.click(seguir());
    await enLaCarta();
    expect(nombres(sim)).toEqual(['La Ceiba']);
    expect(claves(sim).size).toBe(1);
  });

  it('una que no contesta nunca también es no saberlo, y pasado el plazo espera a «Comprobar»', async () => {
    const { sim, u } = montar();
    const crear = vi.spyOn(sim.servicio, 'crearRestaurante').mockImplementation(() => new Promise(() => undefined));
    await u.type(nombre(), 'La Ceiba');
    await u.click(seguir());
    await avanzar(PLAZO_MS - 1_000);
    expect(screen.queryByRole('alert')).toBeNull();
    await avanzar(1_000);
    expect(screen.getByRole('alert')).toHaveTextContent('Lo seguimos comprobando');
    await avanzar(200_000);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Pediste crear «La Ceiba» y no sabemos si quedó. Revisa tu conexión y toca «Comprobar»: si ya existe, seguimos con él y no se crea otro.',
    );
    const van = crear.mock.calls.length;
    expect(van).toBeGreaterThan(2);
    await avanzar(600_000);
    expect(crear.mock.calls.length).toBe(van); // sin otro toque ya no sale nada
    const antes = new Set(crear.mock.calls.map((l) => l[3]?.clave));
    crear.mockRestore();
    await u.click(comprobar()!);
    await enLaCarta();
    expect(nombres(sim)).toEqual(['La Ceiba']);
    expect(antes).toEqual(claves(sim)); // el mismo intento de principio a fin
  });

  it.each([
    ['un 503', new ErrorApi(503, 'SERVICIO_OCUPADO', 'Inténtalo en un momento.')],
    ['un 429', new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'Espera un momento.')],
    ['un 408', new ErrorApi(408, 'SUBIDA_INCOMPLETA', 'No llegó completa.')],
    ['un 200 que no se pudo leer', new ErrorApi(200, 'RESPUESTA_INVALIDA', 'No se pudo leer.')],
    ['un 403 que no escribió Carta', new ErrorApi(403, 'ERROR_INTERNO', 'Algo salió mal.')],
  ])('%s no dice que no se hizo', async (_caso, fallo) => {
    const { sim, u } = montar();
    sim.fallarUnaVez('crearRestaurante', fallo);
    await u.type(nombre(), 'La Ceiba');
    await u.click(seguir());
    expect(await screen.findByRole('alert')).toHaveTextContent('no sabemos si tu restaurante quedó creado');
    await avanzar(5_000);
    await enLaCarta();
    expect(claves(sim).size).toBe(1);
  });

  it('un 4xx de Carta sí lo dice: no se repite y no deja nada en duda', async () => {
    const { sim, u } = montar();
    sim.fallarUnaVez('crearRestaurante', new ErrorApi(422, 'PAYLOAD_INVALIDO', 'Revisa el nombre.'));
    await u.type(nombre(), 'La Ceiba');
    await u.click(seguir());
    expect(await screen.findByRole('alert')).toHaveTextContent('Revisa el nombre.');
    await avanzar(60_000);
    expect(altas(sim)).toHaveLength(1);
    expect(leerIntento('restaurante')).toBeNull();
    expect(comprobar()).toBeNull();
  });

  // @ac AC-49.17
  it('corregir el nombre en duda no crea dos: si el de antes quedó, sigue con ése y se lo dice', async () => {
    const { sim, u } = montar();
    sim.perderRespuesta('crearRestaurante');
    await u.type(nombre(), 'La Seiba');
    await u.click(seguir());
    await screen.findByRole('alert');
    await u.clear(nombre());
    await u.type(nombre(), 'La Ceiba');
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Pediste crear «La Seiba» y no sabemos si quedó. Al tocar «Continuar» lo comprobamos: si ya existe, seguimos con él y no se crea otro.',
    );
    expect(comprobar()).toBeNull();
    // Lo que se está corrigiendo no sale solo.
    await avanzar(60_000);
    expect(altas(sim)).toHaveLength(1);
    await u.click(seguir());
    await enLaCarta();
    expect(nombres(sim)).toEqual(['La Seiba']);
    expect(screen.getByText(/ya se había creado como «La Seiba», así que seguimos con él y no creamos otro/)).toBeInTheDocument();
  });

  it('si el de antes no había quedado, se crea con lo que dice ahora y no hay nada que contar', async () => {
    const { sim, u } = montar();
    sim.fallarUnaVez('crearRestaurante', SIN_RESPUESTA);
    await u.type(nombre(), 'La Seiba');
    await u.click(seguir());
    await screen.findByRole('alert');
    await u.clear(nombre());
    await u.type(nombre(), 'La Ceiba');
    await u.click(seguir());
    await enLaCarta();
    expect(nombres(sim)).toEqual(['La Ceiba']);
    expect(screen.queryByText(/ya se había creado/)).toBeNull();
  });

  it('cambiar algo con la primera todavía en camino: al caerse no se repite sola lo de antes', async () => {
    const { sim, u } = montar();
    let fallar!: (e: unknown) => void;
    vi.spyOn(sim.servicio, 'crearRestaurante').mockImplementationOnce(() => new Promise((_, r) => (fallar = r)));
    await u.type(nombre(), 'La Seiba');
    await u.click(seguir());
    await u.type(nombre(), ' Norte');
    await act(async () => fallar(SIN_RESPUESTA));
    expect(await screen.findByRole('alert')).toHaveTextContent('Al tocar «Continuar» lo comprobamos');
    await avanzar(60_000);
    expect(altas(sim)).toHaveLength(0);
  });

  it('un rechazo que no habla del intento de antes no quita la duda; el tope sí', async () => {
    const { sim, u } = montar();
    sim.perderRespuesta('crearRestaurante');
    await u.type(nombre(), 'La Ceiba');
    await u.click(seguir());
    await screen.findByRole('alert');
    sim.fallarUnaVez('crearRestaurante', new ErrorApi(422, 'PAYLOAD_INVALIDO', 'Revisa el teléfono.'));
    await u.click(seguir());
    expect(await screen.findByText('Revisa el teléfono.')).toBeInTheDocument();
    expect(comprobar()).toBeInTheDocument();
    await avanzar(60_000);
    expect(altas(sim)).toHaveLength(2);
    await u.click(comprobar()!);
    await enLaCarta();
    expect(nombres(sim)).toEqual(['La Ceiba']);

    cleanup();
    window.sessionStorage.clear();
    const otra = montar();
    otra.sim.fallarUnaVez('crearRestaurante', SIN_RESPUESTA);
    otra.sim.fallarUnaVez('crearRestaurante', new ErrorApi(409, 'TOPE_DE_RESTAURANTES', 'Llegaste al tope.'));
    await otra.u.type(nombre(), 'La Ceiba');
    await otra.u.click(seguir());
    await screen.findByRole('alert');
    await avanzar(5_000);
    expect(screen.getByRole('alert')).toHaveTextContent('Llegaste al tope. Los dados de baja también cuentan.');
    expect(leerIntento('restaurante')).toBeNull();
  });
});

describe('los términos entre los dos intentos', () => {
  // @ac AC-49.17
  it('si ya se había creado, vale lo que aceptó entonces: no se acepta otra vez', async () => {
    const { sim, u } = montar(undefined, crearTextosSimulados(textosPublicados(1)));
    await screen.findByText(/Frase de prueba/);
    await avanzar(700);
    sim.perderRespuesta('crearRestaurante');
    sim.fallarUnaVez('crearRestaurante', undefined as unknown as ErrorApi);
    sim.fallarUnaVez('crearRestaurante', CAMBIADOS);
    await u.type(nombre(), 'La Ceiba');
    await u.click(seguir());
    await screen.findByRole('alert');
    await avanzar(5_000);
    await enLaCarta();
    expect(nombres(sim)).toEqual(['La Ceiba']);
    expect(altas(sim).map((l) => l.argumentos[1])).toEqual([1, 1]);
  });

  // @ac AC-49.17 AC-49.20
  it('si no se había creado, el 409 lo aclara: enseña los de ahora y hace falta otro toque', async () => {
    const textos = crearTextosSimulados(textosPublicados(1, 'Frase de antes'));
    const { sim, u } = montar(undefined, textos);
    await screen.findByText(/Frase de antes/);
    await avanzar(700);
    sim.fallarUnaVez('crearRestaurante', SIN_RESPUESTA);
    sim.fallarUnaVez('crearRestaurante', CAMBIADOS);
    textos.responderCon(textosPublicados(2, 'Frase de ahora'));
    await u.type(nombre(), 'La Ceiba');
    await u.click(seguir());
    await screen.findByRole('alert');
    await avanzar(5_000);
    expect(await screen.findByText(/Frase de ahora/)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(CAMBIADOS.message);
    expect(comprobar()).toBeNull();
    await avanzar(60_000);
    expect(altas(sim)).toHaveLength(2);
    await u.click(seguir());
    await enLaCarta();
    expect(nombres(sim)).toEqual(['La Ceiba']);
    expect(altas(sim).map((l) => l.argumentos[1])).toEqual([1, 1, 2]);
  });
});

describe('recargar, y dos pestañas', () => {
  // @ac AC-49.17
  it('recargar en duda no manda nada; con el nombre puesto, continuar sigue con el que ya quedó', async () => {
    const sim = crearServicioSimulado();
    const primera = montar(sim);
    sim.perderRespuesta('crearRestaurante');
    await primera.u.type(nombre(), 'La Ceiba');
    await primera.u.type(screen.getByLabelText('Domicilio'), 'Calle de Ejemplo 1');
    await primera.u.type(screen.getByLabelText('Teléfono'), '55 0000 0000');
    await primera.u.type(screen.getByLabelText('Correo (opcional)'), 'dueno@ejemplo.mx');
    await primera.u.click(seguir());
    await screen.findByRole('alert');
    const guardado = JSON.stringify({ ...window.localStorage, ...window.sessionStorage });
    expect(guardado).not.toMatch(/Calle|0000 0000|ejemplo\.mx/);
    primera.vista.unmount();

    const { u } = montar(sim);
    expect(nombre()).toHaveValue('La Ceiba');
    expect(screen.getByRole('alert')).toHaveTextContent('Pediste crear «La Ceiba» y no sabemos si quedó. Al tocar «Continuar» lo comprobamos');
    await avanzar(60_000);
    expect(altas(sim)).toHaveLength(1);
    await u.click(seguir());
    await enLaCarta();
    expect(nombres(sim)).toEqual(['La Ceiba']);
    // No se sabe qué más había escrito: se le dice dónde corregirlo.
    expect(screen.getByText(/corrígelo en Ajustes/)).toBeInTheDocument();
  });

  it('las dos en duda, o una que no se enteró: el mismo restaurante', async () => {
    const sim = crearServicioSimulado();
    const una = montar(sim);
    await una.u.type(nombre(), 'La Ceiba');
    // La otra pestaña, ya abierta con lo mismo escrito, crea primero.
    const clave = '11111111-2222-4333-8444-555555555555';
    await sim.servicio.crearRestaurante({ nombre: 'La Ceiba' }, undefined, undefined, { clave, alRepetir: () => undefined });
    guardarIntento('restaurante', { clave, desde: Date.now(), datos: { nombre: 'La Ceiba' }, quedo: Date.now() + 1 });
    await una.u.click(seguir());
    await enLaCarta();
    expect(nombres(sim)).toEqual(['La Ceiba']);
    expect(screen.getByText(/ya se había creado como «La Ceiba»/)).toBeInTheDocument();
  });

  it('uno que ya quedó no estorba al siguiente: es otro intento', async () => {
    const sim = crearServicioSimulado();
    const primera = montar(sim);
    await primera.u.type(nombre(), 'La Ceiba');
    await primera.u.click(seguir());
    await enLaCarta();
    primera.vista.unmount();
    window.sessionStorage.clear();
    await avanzar(1_000);
    const { u } = montar(sim);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(nombre()).toHaveValue('');
    await u.type(nombre(), 'La Ceiba');
    await u.click(seguir());
    await enLaCarta();
    expect(nombres(sim)).toEqual(['La Ceiba', 'La Ceiba']);
    expect(claves(sim).size).toBe(2);
  });
});

describe('las mesas del asistente, si se pierde la respuesta', () => {
  async function hastaMesas(sim = crearServicioSimulado()) {
    const m = montar(sim);
    await m.u.type(nombre(), 'La Ceiba');
    await m.u.click(seguir());
    await m.u.click(await screen.findByRole('button', { name: /mano/ }));
    await screen.findByRole('heading', { name: '¿Cuántas mesas tienes?' });
    return m;
  }
  const crear = () => screen.getByRole('button', { name: 'Crear mesas' });

  // @ac AC-21.1
  it('ya habían quedado: las repite solo y son las que pidió, no el doble', async () => {
    const { sim, u } = await hastaMesas();
    sim.perderRespuesta('crearMesas');
    await u.click(crear());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No nos llegó la respuesta y no sabemos si tus 8 mesas quedaron creadas. Lo seguimos comprobando; no se crean de más.',
    );
    await avanzar(5_000);
    expect(await screen.findByText(/Creamos 8 mesas/)).toBeInTheDocument();
    expect(sim.mesas()).toHaveLength(8);
    expect(screen.queryByText(/ya estaban creadas/)).toBeNull();
  });

  // @ac AC-21.1
  it('cambiar la cantidad en duda: sigue con las que ya quedaron y lo dice', async () => {
    const { sim, u } = await hastaMesas();
    sim.perderRespuesta('crearMesas');
    await u.click(crear());
    await screen.findByRole('alert');
    await u.click(screen.getByRole('button', { name: 'Más mesas' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Pediste 8 mesas y no sabemos si quedaron creadas. Al tocar «Crear mesas» lo comprobamos');
    await avanzar(60_000);
    expect(sim.veces('crearMesas')).toBe(1);
    await u.click(crear());
    expect(await screen.findByText(/Creamos 8 mesas/)).toBeInTheDocument();
    expect(screen.getByText('Las 8 mesas que pediste antes ya estaban creadas, así que no creamos otras.')).toBeInTheDocument();
    expect(sim.mesas()).toHaveLength(8);
  });

  // @ac AC-21.1
  it('la respuesta llega a una pantalla que ya se cerró: la de ahora las lee y lo dice', async () => {
    const sim = crearServicioSimulado();
    const primera = await hastaMesas(sim);
    const deVerdad = sim.servicio.crearMesas;
    let contestar!: () => void;
    vi.spyOn(sim.servicio, 'crearMesas').mockImplementationOnce(async (...a) => {
      const nuevas = await deVerdad(...a);
      await new Promise<void>((r) => (contestar = r));
      return nuevas;
    });
    await primera.u.click(crear());
    primera.vista.unmount();
    montar(sim);
    expect(await screen.findByRole('alert')).toHaveTextContent('Pediste 8 mesas y no sabemos');
    await act(async () => contestar());
    expect(await screen.findByText(/Creamos 8 mesas/)).toBeInTheDocument();
    expect(screen.getByText(/Las 8 mesas que pediste antes ya estaban creadas/)).toBeInTheDocument();
    expect(sim.veces('crearMesas')).toBe(1);
  });

  // @ac AC-21.1
  it('cambiar la cantidad antes de que contesten: dice cuáles quedaron', async () => {
    const { sim, u } = await hastaMesas();
    const deVerdad = sim.servicio.crearMesas;
    let contestar!: () => void;
    vi.spyOn(sim.servicio, 'crearMesas').mockImplementationOnce(async (...a) => {
      await new Promise<void>((r) => (contestar = r));
      return deVerdad(...a);
    });
    await u.click(crear());
    await u.click(screen.getByRole('button', { name: 'Más mesas' }));
    await act(async () => contestar());
    expect(await screen.findByText(/Creamos 8 mesas/)).toBeInTheDocument();
    expect(screen.getByText(/Las 8 mesas que pediste antes ya estaban creadas/)).toBeInTheDocument();
  });

  // @ac AC-21.1
  it('recargar en duda: con los mismos números puestos, «Comprobar» trae las que quedaron', async () => {
    const sim = crearServicioSimulado();
    const primera = await hastaMesas(sim);
    await primera.u.click(screen.getByRole('button', { name: 'Más mesas' }));
    sim.perderRespuesta('crearMesas');
    await primera.u.click(crear());
    await screen.findByRole('alert');
    primera.vista.unmount();
    const { u } = montar(sim);
    expect(await screen.findByRole('spinbutton', { name: 'Mesas' })).toHaveValue(9);
    await avanzar(60_000);
    expect(sim.veces('crearMesas')).toBe(1);
    await u.click(comprobar()!);
    expect(await screen.findByText(/Creamos 9 mesas/)).toBeInTheDocument();
    await waitFor(() => expect(sim.mesas()).toHaveLength(9));
  });
});

describe('una duda que se aclara en otra pestaña', () => {
  /** «La Ceiba» quedó y nadie lo sabe; esta pestaña se abre con la duda. */
  async function enDuda() {
    const sim = crearServicioSimulado();
    const primera = montar(sim);
    sim.perderRespuesta('crearRestaurante');
    await primera.u.type(nombre(), 'La Seiba');
    await primera.u.click(seguir());
    await screen.findByRole('alert');
    primera.vista.unmount();
    const { u } = montar(sim);
    expect(screen.getByRole('alert')).toHaveTextContent('Pediste crear «La Seiba» y no sabemos si quedó.');
    return { sim, u, quedo: () => ({ quedo: Date.now(), ids: [sim.restaurantes()[0]!.id] }) };
  }

  // @ac AC-49.17
  it('lo oye: sigue con ése sin un toque ni otra petición, y lo dice', async () => {
    const { sim, quedo } = await enDuda();
    await desdeOtraPestana(quedo());
    await enLaCarta();
    expect(altas(sim)).toHaveLength(1);
    expect(screen.getByText(/ya se había creado como «La Seiba», así que seguimos con él/)).toBeInTheDocument();
  });

  // @ac AC-49.17
  it.each([
    ['no lo oyó', false],
    ['lo oyó y no pudo leerlo', true],
  ])('%s: con el nombre corregido y el aviso a la vista, sigue con el que quedó', async (_caso, loOye) => {
    const { sim, u, quedo } = await enDuda();
    if (loOye) {
      sim.fallarUnaVez('consultarRestaurante', SIN_RESPUESTA);
      await desdeOtraPestana(quedo());
    } else guardarIntento('restaurante', { ...leerIntento('restaurante')!, quedo: Date.now() });
    await u.clear(nombre());
    await u.type(nombre(), 'La Ceiba');
    expect(screen.getByRole('alert')).toHaveTextContent('si ya existe, seguimos con él y no se crea otro');
    await u.click(seguir());
    await enLaCarta();
    expect(nombres(sim)).toEqual(['La Seiba']);
    expect(claves(sim).size).toBe(1);
  });

  it('allá le dijeron que no: el aviso se quita diciéndolo, y el siguiente es otro intento', async () => {
    const sim = crearServicioSimulado();
    guardarIntento('restaurante', { clave: 'k-1', desde: Date.now(), datos: { nombre: 'La Ceiba' } });
    const { u } = montar(sim);
    await desdeOtraPestana({ no: true });
    expect(screen.getByRole('alert')).toHaveTextContent('«La Ceiba» no se creó. Puedes intentarlo otra vez.');
    await u.click(seguir());
    await enLaCarta();
    expect([...claves(sim)]).not.toContain('k-1');
  });
});

describe('lo que dice un rechazo, el tiempo y lo que se cambia con la petición en camino', () => {
  // @ac AC-49.17
  it.each([
    ['una dirección ocupada con otro nombre', new ErrorApi(409, 'CONFLICTO', 'Ya hay un restaurante con esa dirección.')],
    ['los términos, con otro nombre', CAMBIADOS],
    ['un teléfono mal escrito', new ErrorApi(422, 'PAYLOAD_INVALIDO', 'Revisa el teléfono.')],
  ])('%s no dice nada del que venía en camino', async (_caso, rechazo) => {
    const { sim, u } = montar();
    sim.fallarUnaVez('crearRestaurante', SIN_RESPUESTA);
    sim.fallarUnaVez('crearRestaurante', rechazo);
    await u.type(nombre(), 'La Ceiba');
    await u.click(seguir());
    await screen.findByRole('alert');
    await u.type(nombre(), ' Norte');
    await u.click(seguir());
    expect(await screen.findByText(/Pediste crear «La Ceiba» y no sabemos si quedó/)).toBeInTheDocument();
    const [clave] = [...claves(sim)] as string[];
    await sim.servicio.crearRestaurante({ nombre: 'La Ceiba' }, undefined, undefined, { clave: clave!, alRepetir: () => undefined });
    await u.click(seguir());
    await enLaCarta();
    expect(nombres(sim)).toEqual(['La Ceiba']);
    expect(screen.getByText(/ya se había creado como «La Ceiba»/)).toBeInTheDocument();
  });

  // @ac AC-49.17
  it('mandado sin aceptar y repetido aceptando: que cambiaran los términos no dice nada del primero, que no los llevaba', async () => {
    const textos = crearTextosSimulados();
    const { sim, u } = montar(undefined, textos);
    sim.fallarUnaVez('crearRestaurante', SIN_RESPUESTA);
    sim.fallarUnaVez('crearRestaurante', CAMBIADOS);
    await u.type(nombre(), 'La Ceiba');
    await u.click(seguir());
    await screen.findByRole('alert');
    textos.responderCon(textosPublicados(2));
    let hora = performance.now();
    vi.spyOn(performance, 'now').mockImplementation(() => (hora += 1_000)); // ningún toque va pegado al cambio de la frase
    await act(async () => textos.contestar(textosPublicados(1)));
    await avanzar(200);
    await u.click(screen.getByRole('button', { name: 'Acepto y sigo' }));
    expect(await screen.findByText(CAMBIADOS.message)).toBeInTheDocument();
    expect(screen.getByText(/Pediste crear «La Ceiba» y no sabemos si quedó/)).toBeInTheDocument();
    await avanzar(200); // con el dedo todavía encima no cambian los términos que se ven
    await u.click(seguir());
    await enLaCarta();
    expect(altas(sim).map((l) => l.argumentos[1])).toEqual([undefined, 1, 2]);
    expect(claves(sim).size).toBe(1);
  });

  // @ac AC-49.17
  it('pasadas las 23 h un toque no crea otro: lo dice, y hace falta tocar otra vez', async () => {
    const { sim, u } = montar();
    sim.perderRespuesta('crearRestaurante');
    await u.type(nombre(), 'La Ceiba');
    await u.click(seguir());
    await screen.findByRole('alert');
    await u.type(nombre(), '!');
    vi.setSystemTime(Date.now() + VIGENCIA_INTENTO_MS);
    await u.click(seguir());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Pasó demasiado tiempo y ya no podemos comprobar si «La Ceiba» quedó. Búscalo en tu panel antes de crear otro.',
    );
    expect(altas(sim)).toHaveLength(1);
    expect(leerIntento('restaurante')).toBeNull();
  });

  // @ac AC-49.17
  it('corregir el nombre antes de que conteste: al seguir dice con cuál quedó', async () => {
    const { sim, u } = montar();
    const deVerdad = sim.servicio.crearRestaurante;
    let contestar!: () => void;
    vi.spyOn(sim.servicio, 'crearRestaurante').mockImplementationOnce(async (...a) => {
      await new Promise<void>((r) => (contestar = r));
      return deVerdad(...a);
    });
    await u.type(nombre(), 'La Ceiva');
    await u.click(seguir());
    await u.clear(nombre());
    await u.type(nombre(), 'La Ceiba');
    await act(async () => contestar());
    await enLaCarta();
    expect(nombres(sim)).toEqual(['La Ceiva']);
    expect(screen.getByText(/ya se había creado como «La Ceiva».*Si cambiaste algún dato, corrígelo en Ajustes\./)).toBeInTheDocument();
  });
});
