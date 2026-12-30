// La tarjeta «Activar avisos» y lo que la rodea (T-4.71): el permiso sólo al tocar, qué dice de cada aparato, el toque
// de un aviso y el manifiesto. El servidor de avisos es falso y el navegador, `mocks/navegadorDeAvisos`.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { aBytes } from '../../avisos/navegador';
import { CAMBIALO_EN_LOS_AJUSTES } from '../../avisos/textos';
import { ErrorApi, ESTADO_SIN_RED } from '../../compartido/http';
import { ESPERA_TRAS_CAMBIO_MS } from '../../compartido/useSinMoverLoDeAbajo';
import { DESTINO, navegadorDeAvisos, UA, type NavegadorFalso, type Opciones } from '../../mocks/navegadorDeAvisos';
import { crearServicioOpSimulado, idMesa, PIN_SIMULADO, SLUG_SIMULADO, type OpcionesOpSimulado, type OpSimulado } from '../../mocks/servicioOpSimulado';
import { anotarEntrada } from '../entradaEnEsteTelefono';
import { alertaFalsa, entrarConPin } from '../utilesPrueba';
import { AppPersonal, MOTIVO_PIN_PARA_AVISOS } from '../Area';
import { enlazarManifiesto } from './manifiesto';
import { AMBITO_DEL_PERSONAL } from './navegador';
import { crearServicioAvisosPersonal, type ServicioAvisosPersonal } from './servicio';
import { QUE_VA_A_PASAR } from './TarjetaAvisos';
import * as textos from './useAvisosDelAparato';

const LLAVE = 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM';
const OTRA_LLAVE = `B${'A'.repeat(86)}`;

let navegador: NavegadorFalso | null = null;
afterEach(() => {
  navegador?.quitar();
  navegador = null;
  document.head.innerHTML = '';
});

/** La regla del servidor en pequeño: recibe el aparato cuyo destino se activó, sea quien sea el que entre (AC-45.32). */
function avisosFalsos() {
  let activado: string | null = null;
  const servicio = {
    este: vi.fn(async (destino: string | null) => ({ recibe: destino !== null && destino === activado, llave_publica: LLAVE as string | null })),
    activar: vi.fn(async (s: { destino: string }) => {
      activado = s.destino;
      return { recibe: true, llave_publica: LLAVE as string | null };
    }),
    prueba: vi.fn(async () => ({ salio: 'si' as 'si' | 'quiza' | 'no' | 'ya_no_existe' })),
    quitar: vi.fn(async () => {
      activado = null;
      return { recibe: false, llave_publica: LLAVE as string | null };
    }),
  } satisfies ServicioAvisosPersonal;
  return { servicio, ponerActivado: (destino: string | null) => void (activado = destino) };
}

const error = (estado: number, codigo: string) => new ErrorApi(estado, codigo, 'mensaje del servidor');

let ruta = '';
function Donde() {
  ruta = useLocation().pathname;
  return null;
}

interface PropsMontar extends OpcionesOpSimulado {
  navegadorCon?: Opciones;
  avisos?: ReturnType<typeof avisosFalsos>;
  ruta?: string;
  preparar?: (op: OpSimulado) => void;
  esperar?: RegExp | string;
}

async function montar({ navegadorCon, avisos = avisosFalsos(), ruta: inicial, preparar, esperar = 'Mesas', ...opciones }: PropsMontar = {}) {
  navegador = navegadorDeAvisos({ ambito: AMBITO_DEL_PERSONAL, ...navegadorCon });
  const op = crearServicioOpSimulado({ linea: { modo: 'normal' }, ...opciones });
  preparar?.(op);
  // Alguien ya entró con su PIN en este teléfono (T-4.69): así se abre el piso.
  anotarEntrada(SLUG_SIMULADO);
  const u = userEvent.setup();
  render(
    <MemoryRouter initialEntries={[inicial ?? `/staff/${SLUG_SIMULADO}`]}>
      <Donde />
      <Routes>
        <Route path="/staff/:slug/*" element={<AppPersonal servicio={op.servicio} alerta={alertaFalsa()} avisos={avisos.servicio} />} />
      </Routes>
    </MemoryRouter>,
  );
  await screen.findByRole('heading', { name: esperar });
  return { op, u, avisos, navegador };
}

const tarjeta = () => screen.findByRole('region', { name: 'Avisos en este aparato' });
const activar = () => screen.findByRole('button', { name: 'Activar avisos' });
/** Lo que tarda en atender un toque la tarjeta que acaba de cambiar. */
const quieta = () => act(() => new Promise((seguir) => setTimeout(seguir, ESPERA_TRAS_CAMBIO_MS + 20)));

describe('«Activar avisos» (AC-45.35)', () => {
  // @ac AC-45.35
  it('al abrir no pide el permiso ni registra nada: dice qué va a pasar y ofrece el botón', async () => {
    const { navegador: n, avisos } = await montar();
    expect(within(await tarjeta()).getByText(QUE_VA_A_PASAR)).toBeInTheDocument();
    await activar();
    expect(n.pedirPermiso).not.toHaveBeenCalled();
    expect(n.hechos).toEqual([]);
    expect(avisos.servicio.este).toHaveBeenCalledWith(null);
  });

  // @ac AC-45.35
  it('al tocar: primero el permiso, luego su worker en /staff/_avisos/, la suscripción y activar', async () => {
    const { u, navegador: n, avisos } = await montar();
    await u.click(await activar());
    await screen.findByText('Este aparato te avisa');
    expect(n.hechos).toEqual([
      'permiso',
      `registrar:/staff/_avisos/sw.js:${JSON.stringify({ scope: '/staff/_avisos/', updateViaCache: 'none' })}`,
      'suscribir',
    ]);
    expect(avisos.servicio.activar).toHaveBeenCalledWith({ destino: DESTINO, p256dh: 'p'.repeat(87), auth: 'a'.repeat(22) });
  });

  // @ac AC-45.35
  it('sin recibir y con una suscripción, activar la da de baja y estrena otra con la llave de ahora', async () => {
    const { u, navegador: n } = await montar({ navegadorCon: { suscrito: true, permiso: 'granted' } });
    await u.click(await activar());
    await screen.findByText('Este aparato te avisa');
    expect(n.hechos.filter((h) => !h.startsWith('registrar:'))).toEqual([`baja:${DESTINO}`, 'suscribir']);
    expect(n.registro.pushManager.subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: aBytes(LLAVE) });
  });

  const DE_ANTES = { suscrito: true, permiso: 'granted' as const, llaveDeAntes: aBytes(OTRA_LLAVE) };
  const sinRegistrar = (hechos: string[]) => hechos.filter((h) => !h.startsWith('registrar:'));

  // @ac AC-45.32
  it('al abrir con la suscripción hecha con otra llave, estrena una y la guarda sin preguntar nada', async () => {
    const { avisos, navegador: n } = await montar({ navegadorCon: DE_ANTES });
    await screen.findByText('Este aparato te avisa');
    expect(sinRegistrar(n.hechos)).toEqual([`baja:${DESTINO}`, 'suscribir']);
    expect(n.registro.pushManager.subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: aBytes(LLAVE) });
    expect(avisos.servicio.activar).toHaveBeenCalledTimes(1);
    expect(avisos.servicio.activar.mock.calls[0]![0].destino).not.toBe(DESTINO);
    expect(n.pedirPermiso).not.toHaveBeenCalled();
  });

  it.each([
    ['la llave es la misma', { ...DE_ANTES, llaveDeAntes: aBytes(LLAVE) }],
    ['no hay permiso', { ...DE_ANTES, permiso: 'default' as const }],
  ])('al abrir no estrena suscripción si %s', async (_caso, navegadorCon) => {
    const { avisos, navegador: n } = await montar({ navegadorCon });
    await activar();
    expect(n.hechos).toEqual([]);
    expect(avisos.servicio.activar).not.toHaveBeenCalled();
  });

  it('tras estrenar la suscripción no dice que avisa si Carta contesta que no recibe', async () => {
    const avisos = avisosFalsos();
    avisos.servicio.activar.mockResolvedValueOnce({ recibe: false, llave_publica: LLAVE });
    await montar({ avisos, navegadorCon: DE_ANTES });
    await waitFor(() => expect(avisos.servicio.activar).toHaveBeenCalledTimes(1));
    expect(await activar()).toBeInTheDocument();
    expect(screen.queryByText('Este aparato te avisa')).not.toBeInTheDocument();
  });

  it('con `llave_publica` nula los avisos están apagados, no hay otra llave: la suscripción se queda', async () => {
    const avisos = avisosFalsos();
    avisos.servicio.este.mockResolvedValue({ recibe: false, llave_publica: null });
    const { navegador: n } = await montar({ avisos, navegadorCon: DE_ANTES });
    await vi.waitFor(() => expect(avisos.servicio.este).toHaveBeenCalled());
    expect(n.hechos).toEqual([]);
    expect(n.estado.suscripcion?.endpoint).toBe(DESTINO);
    expect(avisos.servicio.activar).not.toHaveBeenCalled();
  });

  it('si el navegador exige un toque para suscribir, queda el botón', async () => {
    const avisos = avisosFalsos();
    const { u, navegador: n } = await montar({
      avisos,
      navegadorCon: DE_ANTES,
      preparar: () => navegador!.registro.pushManager.subscribe.mockRejectedValueOnce(new DOMException('sin toque', 'NotAllowedError')),
    });
    const boton = await activar();
    expect(avisos.servicio.activar).not.toHaveBeenCalled();
    await u.click(boton);
    await screen.findByText('Este aparato te avisa');
    expect(n.estado.suscripcion).not.toBeNull();
  });

  it('con la llave cambiada la renueva también cuando Carta cree que le manda: con la de antes no llegaría', async () => {
    const avisos = avisosFalsos();
    avisos.ponerActivado(DESTINO);
    const { navegador: n } = await montar({ avisos, navegadorCon: DE_ANTES });
    await waitFor(() => expect(avisos.servicio.activar).toHaveBeenCalledTimes(1));
    expect(sinRegistrar(n.hechos)).toEqual([`baja:${DESTINO}`, 'suscribir']);
  });

  it('una llave nueva que se quedó sin red se vuelve a intentar al volver la red', async () => {
    const avisos = avisosFalsos();
    avisos.servicio.activar.mockRejectedValueOnce(error(ESTADO_SIN_RED, 'SIN_RED'));
    await montar({ avisos, navegadorCon: DE_ANTES });
    await activar();
    await act(async () => void window.dispatchEvent(new Event('online')));
    expect(await screen.findByText('Este aparato te avisa')).toBeInTheDocument();
    expect(avisos.servicio.activar).toHaveBeenCalledTimes(2);
  });

  it('si esa activación sí había llegado, no se repite', async () => {
    const avisos = avisosFalsos();
    avisos.servicio.activar.mockImplementationOnce(async (s) => {
      avisos.ponerActivado(s.destino);
      throw error(ESTADO_SIN_RED, 'SIN_RED');
    });
    await montar({ avisos, navegadorCon: DE_ANTES });
    await activar();
    await act(async () => void window.dispatchEvent(new Event('online')));
    expect(await screen.findByText('Este aparato te avisa')).toBeInTheDocument();
    expect(avisos.servicio.activar).toHaveBeenCalledTimes(1);
  });

  it('una llave nueva que pide el PIN se guarda sola después de escribirlo', async () => {
    const avisos = avisosFalsos();
    avisos.servicio.activar.mockRejectedValueOnce(error(409, 'AVISOS_PIDEN_TU_PIN'));
    const { u } = await montar({ avisos, navegadorCon: DE_ANTES });
    await u.click(within(await tarjeta()).getByRole('button', { name: 'Escribir mi PIN' }));
    await entrarConPin(u, 'Valeria Ruiz', PIN_SIMULADO);
    expect(await screen.findByText('Este aparato te avisa')).toBeInTheDocument();
    expect(avisos.servicio.activar).toHaveBeenCalledTimes(2);
  });

  it('con la sesión de antes, la llave nueva se guarda después del PIN (409)', async () => {
    const avisos = avisosFalsos();
    avisos.servicio.activar.mockRejectedValueOnce(new ErrorApi(409, 'AVISOS_PIDEN_TU_PIN', 'x'));
    await montar({ avisos, navegadorCon: DE_ANTES });
    expect(within(await tarjeta()).getByRole('button', { name: /PIN/ })).toBeInTheDocument();
  });

  // @ac AC-45.35
  it('si dice que no, lo dice y no insiste', async () => {
    const { u, avisos, navegador: n } = await montar({ navegadorCon: { respuesta: 'denied' } });
    await u.click(await activar());
    expect(await screen.findByText(new RegExp(CAMBIALO_EN_LOS_AJUSTES.slice(0, 40)))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Activar avisos' })).not.toBeInTheDocument();
    expect(avisos.servicio.activar).not.toHaveBeenCalled();
    expect(n.hechos).toEqual(['permiso']);
  });

  it('si cierra la pregunta sin contestar, el botón se queda', async () => {
    const { u, avisos } = await montar({ navegadorCon: { respuesta: 'default' } });
    await u.click(await activar());
    expect(await screen.findByText(textos.SIN_PERMISO)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Activar avisos' })).toBeInTheDocument();
    expect(avisos.servicio.activar).not.toHaveBeenCalled();
  });

  // @ac AC-45.35
  it('con las notificaciones ya bloqueadas no hay botón', async () => {
    const { navegador: n } = await montar({ navegadorCon: { permiso: 'denied' } });
    expect(await screen.findByText('Este aparato no te va a avisar')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Activar avisos' })).not.toBeInTheDocument();
    expect(n.pedirPermiso).not.toHaveBeenCalled();
  });

  // @ac AC-45.35
  it('un navegador que no puede lo dice, sin pedir el permiso ni registrar nada', async () => {
    const { avisos, navegador: n } = await montar({ navegadorCon: { sinPush: true } });
    expect(await screen.findByText(/Este navegador no puede avisarte/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Activar avisos' })).not.toBeInTheDocument();
    expect(avisos.servicio.este).toHaveBeenCalledWith(null);
    expect(n.hechos).toEqual([]);
    expect(n.serviceWorker.getRegistration).not.toHaveBeenCalled();
  });

  it.each([
    ['un iPhone', UA.iphone, 0],
    ['un iPad', 'Mozilla/5.0 (iPad; CPU OS 18_5 like Mac OS X) Mobile/15E148', 0],
    ['un iPad que se anuncia como Mac', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/18.5 Safari/605.1.15', 5],
  ])('%s fuera de la pantalla de inicio enseña cómo ponerla', async (_cual, agente, dedos) => {
    Object.defineProperty(window.navigator, 'maxTouchPoints', { configurable: true, value: dedos });
    try {
      const { navegador: n } = await montar({ navegadorCon: { agente, sinPush: true } });
      expect(await screen.findByText(/sólo llegan si Carta está en la pantalla de inicio/)).toBeInTheDocument();
      expect(screen.getByText('Toca «Agregar a Inicio».')).toBeInTheDocument();
      // El ícono de antes abre la carta: hay que decir cuál es el nuevo.
      expect(screen.getByText(/Abre el ícono nuevo, «Personal».*ícono de antes/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Activar avisos' })).not.toBeInTheDocument();
      expect(n.hechos).toEqual([]);
    } finally {
      Reflect.deleteProperty(window.navigator, 'maxTouchPoints');
    }
  });

  it.each([
    ['un iPhone sin el ícono', { agente: UA.iphone, sinPush: true }],
    ['un navegador que no puede', { sinPush: true }],
  ])('%s con los avisos apagados en Carta (503) no ve ninguna explicación', async (_cual, navegadorCon) => {
    const avisos = avisosFalsos();
    avisos.servicio.este.mockRejectedValue(error(503, 'AVISOS_NO_DISPONIBLES'));
    await montar({ avisos, navegadorCon });
    await waitFor(() => expect(avisos.servicio.este).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByRole('region', { name: 'Avisos en este aparato' })).not.toBeInTheDocument();
  });

  it('con `llave_publica` nula, al que no puede tampoco se le explica nada', async () => {
    const avisos = avisosFalsos();
    avisos.servicio.este.mockResolvedValue({ recibe: false, llave_publica: null });
    await montar({ avisos, navegadorCon: { sinPush: true } });
    await waitFor(() => expect(avisos.servicio.este).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByRole('region', { name: 'Avisos en este aparato' })).not.toBeInTheDocument();
  });

  it('el iPhone con la app en la pantalla de inicio sí ofrece activar', async () => {
    await montar({ navegadorCon: { agente: UA.iphone, instalada: true } });
    expect(await activar()).toBeInTheDocument();
  });

  // @ac AC-45.35
  it('con la sesión de antes (409) explica que hace falta el PIN y lleva a escribirlo', async () => {
    const avisos = avisosFalsos();
    avisos.servicio.activar.mockRejectedValueOnce(error(409, 'AVISOS_PIDEN_TU_PIN'));
    const { u } = await montar({ avisos });
    await u.click(await activar());
    const escribir = await screen.findByRole('button', { name: 'Escribir mi PIN' });
    await quieta();
    await u.click(escribir);
    expect(await screen.findByText(MOTIVO_PIN_PARA_AVISOS)).toBeInTheDocument();
    // Después del PIN, la tarjeta vuelve a ofrecerlos.
    await entrarConPin(u, 'Valeria Ruiz', PIN_SIMULADO);
    expect(await activar()).toBeInTheDocument();
  });

  it('una dirección que no sirve (409) deja el botón para intentarlo otra vez', async () => {
    const avisos = avisosFalsos();
    avisos.servicio.activar.mockRejectedValueOnce(error(409, 'SUSCRIPCION_NO_VALIDA'));
    const { u } = await montar({ avisos });
    await u.click(await activar());
    expect(await screen.findByText(textos.DIRECCION_QUE_NO_SIRVE)).toBeInTheDocument();
    await quieta();
    await u.click(screen.getByRole('button', { name: 'Activar avisos' }));
    expect(await screen.findByText('Este aparato te avisa')).toBeInTheDocument();
  });

  it('sin respuesta no dice que no quedó: pregunta, y enseña lo que hay', async () => {
    const avisos = avisosFalsos();
    avisos.servicio.activar.mockImplementationOnce(async (s) => {
      avisos.ponerActivado(s.destino);
      throw error(ESTADO_SIN_RED, 'SIN_RED');
    });
    const { u } = await montar({ avisos });
    await u.click(await activar());
    expect(await screen.findByText('Este aparato te avisa')).toBeInTheDocument();
    expect(screen.getByText(textos.NO_SE_SABE)).toBeInTheDocument();
  });

  /** Las mesas ya están a la vista y la tarjeta llega después: es lo normal, porque pregunta por su cuenta. */
  const conLaTarjetaTarde = async () => {
    const avisos = avisosFalsos();
    let llegar = () => {};
    avisos.servicio.este.mockImplementationOnce(() => new Promise((bien) => (llegar = () => bien({ recibe: false, llave_publica: LLAVE }))));
    const montado = await montar({ avisos });
    const mesa = await screen.findByRole('button', { name: /^Mesa 1,/ });
    await waitFor(() => expect(avisos.servicio.este).toHaveBeenCalled());
    return { ...montado, mesa, llegar: () => act(async () => llegar()) };
  };

  // @ac AC-14.2
  it('la tarjeta que llega sola no atiende el toque que iba a una mesa; el teclado sí', async () => {
    const { u, navegador: n, llegar } = await conLaTarjetaTarde();
    await llegar();
    await u.click(await activar());
    expect(n.pedirPermiso).not.toHaveBeenCalled();
    (await activar()).focus();
    fireEvent.click(await activar());
    await waitFor(() => expect(n.pedirPermiso).toHaveBeenCalledTimes(1));
  });

  // @ac AC-14.2
  it('las mesas que empuja la tarjeta no atienden un toque hasta que se asientan', async () => {
    const { u, mesa, llegar } = await conLaTarjetaTarde();
    // jsdom no acomoda nada: la rejilla baja lo que mide la tarjeta en cuanto está en la página.
    const caja = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const baja = this.matches('section[aria-label="Mesas"]') && document.querySelector('[aria-label="Avisos en este aparato"]') ? 180 : 0;
      return new DOMRect(0, 300 + baja, 300, 100);
    });
    try {
      await llegar();
      await activar();
      await u.click(mesa);
      expect(ruta).toBe(`/staff/${SLUG_SIMULADO}`);
      await quieta();
      await u.click(mesa);
      expect(ruta).toBe(`/staff/${SLUG_SIMULADO}/mesa/${idMesa(1)}`);
    } finally {
      caja.mockRestore();
    }
  });

  it('un doble toque pide el permiso una vez y activa una vez', async () => {
    const { u, avisos, navegador: n } = await montar();
    await u.dblClick(await activar());
    await screen.findByText('Este aparato te avisa');
    expect(n.pedirPermiso).toHaveBeenCalledTimes(1);
    expect(avisos.servicio.activar).toHaveBeenCalledTimes(1);
  });

  it('con los avisos apagados en Carta no pinta nada', async () => {
    const avisos = avisosFalsos();
    avisos.servicio.este.mockRejectedValue(error(503, 'AVISOS_NO_DISPONIBLES'));
    await montar({ avisos });
    await waitFor(() => expect(avisos.servicio.este).toHaveBeenCalled());
    expect(screen.queryByRole('region', { name: 'Avisos en este aparato' })).not.toBeInTheDocument();
  });

  it('con los avisos apagados y una suscripción en el navegador, deja quitarla', async () => {
    const avisos = avisosFalsos();
    avisos.servicio.este.mockRejectedValue(error(503, 'AVISOS_NO_DISPONIBLES'));
    avisos.servicio.quitar.mockResolvedValue({ recibe: false, llave_publica: null });
    const { u, navegador: n } = await montar({ avisos, navegadorCon: { suscrito: true, permiso: 'granted' } });
    await u.click(within(await tarjeta()).getByRole('button', { name: 'Quitar' }));
    // Queda dicho, con el foco ahí: el botón que se tocó ya no está.
    const dicho = await screen.findByText(textos.QUITADOS);
    await waitFor(() => expect(dicho).toHaveFocus());
    expect(screen.queryByRole('button', { name: 'Quitar' })).not.toBeInTheDocument();
    expect(avisos.servicio.quitar).toHaveBeenCalled();
    expect(n.hechos).toContain(`baja:${DESTINO}`);
  });
});

describe('la batería de un Android (AC-45.38)', () => {
  const dondeVa = () => screen.queryByText(/Ajustes → Aplicaciones → Chrome → Batería → Sin restricciones/);
  const sinElla = () => screen.queryByText(/cargador/);
  const boton = () => screen.queryByRole('button', { name: '¿Tarda en avisar?' });
  const recibiendo = (navegadorCon: Opciones = {}) => {
    const avisos = avisosFalsos();
    avisos.ponerActivado(DESTINO);
    return { avisos, navegadorCon: { suscrito: true, permiso: 'granted' as const, ...navegadorCon } };
  };
  /** A una mesa y de vuelta: la tarjeta se desmonta, como al salir de Mesas. */
  const salirYVolver = async (u: ReturnType<typeof userEvent.setup>) => {
    await quieta();
    await u.click(screen.getByRole('button', { name: /^Mesa 3,/ }));
    await u.click(await screen.findByRole('button', { name: '← Mesas' }));
    await screen.findByText('Este aparato te avisa');
  };

  // @ac AC-45.38
  it('recién activado salen abiertos, sin detener la activación ni la de prueba, y el botón los recoge', async () => {
    const { u, avisos } = await montar();
    await activar();
    expect(dondeVa()).not.toBeInTheDocument();
    expect(boton()).not.toBeInTheDocument();

    await u.click(await activar());
    await screen.findByText('Este aparato te avisa');
    expect(within(await tarjeta()).getByText(/Ajustes → Aplicaciones → Chrome → Batería → Sin restricciones/)).toBeInTheDocument();
    expect(within(await tarjeta()).getByText(/Conectado al cargador no pasa\./)).toBeInTheDocument();
    expect(boton()).toHaveAttribute('aria-expanded', 'true');
    expect(avisos.servicio.activar).toHaveBeenCalledTimes(1);

    await quieta();
    await u.click(screen.getByRole('button', { name: 'Mandar una de prueba' }));
    expect(await screen.findByText(textos.COMO_SALIO.si)).toBeInTheDocument();
    expect(dondeVa()).toBeInTheDocument();

    await quieta();
    await u.click(boton()!);
    expect(boton()).toHaveAttribute('aria-expanded', 'false');
    expect(dondeVa()).not.toBeInTheDocument();
    expect(sinElla()).not.toBeInTheDocument();
  });

  // @ac AC-45.38
  it('al salir de Mesas y volver quedan recogidos, y el botón los abre', async () => {
    const { u } = await montar();
    await u.click(await activar());
    await screen.findByText('Este aparato te avisa');
    expect(dondeVa()).toBeInTheDocument();

    await salirYVolver(u);
    expect(dondeVa()).not.toBeInTheDocument();
    expect(boton()).toHaveAttribute('aria-expanded', 'false');
    await u.click(boton()!);
    expect(dondeVa()).toBeInTheDocument();
    expect(boton()).toHaveAttribute('aria-expanded', 'true');
  });

  // @ac AC-45.38
  it.each([
    ['un Android', {}],
    ['una tableta Android', { agente: UA.tablet }],
  ])('en %s que ya recibía salen recogidos bajo «¿Tarda en avisar?»', async (_cual, navegadorCon) => {
    const { u } = await montar(recibiendo(navegadorCon));
    await screen.findByText('Este aparato te avisa');
    expect(dondeVa()).not.toBeInTheDocument();
    expect(boton()).toHaveAttribute('aria-expanded', 'false');
    await u.click(boton()!);
    expect(dondeVa()).toBeInTheDocument();
    expect(sinElla()).toBeInTheDocument();
  });

  // @ac AC-45.38
  it('al quitar los avisos se van con ellos', async () => {
    const { u } = await montar(recibiendo());
    await u.click(await screen.findByRole('button', { name: '¿Tarda en avisar?' }));
    await u.click(screen.getByRole('button', { name: 'Quitar' }));
    expect(await activar()).toBeInTheDocument();
    expect(boton()).not.toBeInTheDocument();
    expect(dondeVa()).not.toBeInTheDocument();
    expect(sinElla()).not.toBeInTheDocument();
  });

  // @ac AC-45.38
  it.each([
    ['un iPhone con la app en la pantalla de inicio', { agente: UA.iphone, instalada: true }],
    ['un iPad con la app en la pantalla de inicio', { agente: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) Mobile/15E148', instalada: true }],
    ['una computadora', { agente: UA.computadora }],
  ])('en %s que recibe no hay renglones ni botón', async (_cual, navegadorCon) => {
    await montar(recibiendo(navegadorCon));
    await screen.findByText('Este aparato te avisa');
    expect(boton()).not.toBeInTheDocument();
    expect(dondeVa()).not.toBeInTheDocument();
    expect(sinElla()).not.toBeInTheDocument();
  });
});

describe('un aparato que ya recibe', () => {
  const recibiendo = () => {
    const avisos = avisosFalsos();
    avisos.ponerActivado(DESTINO);
    return { avisos, navegadorCon: { suscrito: true, permiso: 'granted' as const } };
  };

  it.each([
    ['si', textos.COMO_SALIO.si],
    ['quiza', textos.COMO_SALIO.quiza],
    ['no', textos.COMO_SALIO.no],
  ] as const)('la de prueba que sale «%s» lo dice', async (salio, texto) => {
    const { avisos, navegadorCon } = recibiendo();
    avisos.servicio.prueba.mockResolvedValueOnce({ salio });
    const { u } = await montar({ avisos, navegadorCon });
    await u.click(await screen.findByRole('button', { name: 'Mandar una de prueba' }));
    expect(await screen.findByText(texto)).toBeInTheDocument();
    expect(screen.getByText('Este aparato te avisa')).toBeInTheDocument();
  });

  it.each([
    ['409 AVISOS_SIN_ACTIVAR', () => Promise.reject(error(409, 'AVISOS_SIN_ACTIVAR'))],
    ['ya_no_existe', () => Promise.resolve({ salio: 'ya_no_existe' as const })],
  ])('si la de prueba dice que ya no recibe (%s), vuelve a ofrecer activarlos', async (_cual, responde) => {
    const { avisos, navegadorCon } = recibiendo();
    avisos.servicio.prueba.mockImplementationOnce(async () => {
      avisos.ponerActivado(null);
      return responde();
    });
    const { u } = await montar({ avisos, navegadorCon });
    await u.click(await screen.findByRole('button', { name: 'Mandar una de prueba' }));
    expect(await activar()).toBeInTheDocument();
    expect(screen.getByText(textos.YA_NO_RECIBE)).toBeInTheDocument();
  });

  it('a las muchas de prueba (429) lo dice', async () => {
    const { avisos, navegadorCon } = recibiendo();
    avisos.servicio.prueba.mockRejectedValueOnce(error(429, 'DEMASIADAS_PETICIONES'));
    const { u } = await montar({ avisos, navegadorCon });
    await u.click(await screen.findByRole('button', { name: 'Mandar una de prueba' }));
    expect(await screen.findByText(textos.DEMASIADAS_PRUEBAS)).toBeInTheDocument();
  });

  it('«Quitar» lo quita en Carta y en el navegador', async () => {
    const { avisos, navegadorCon } = recibiendo();
    const { u, navegador: n } = await montar({ avisos, navegadorCon });
    await u.click(await screen.findByRole('button', { name: 'Quitar' }));
    expect(await activar()).toBeInTheDocument();
    expect(screen.getByText(textos.QUITADOS)).toHaveFocus();
    expect(avisos.servicio.quitar).toHaveBeenCalledTimes(1);
    expect(n.hechos).toContain(`baja:${DESTINO}`);
  });

  it('«Quitar» sin red en Carta ni en el navegador no dice que quedó', async () => {
    const { avisos, navegadorCon } = recibiendo();
    avisos.servicio.quitar.mockRejectedValueOnce(error(ESTADO_SIN_RED, 'SIN_RED'));
    const { u, navegador: n } = await montar({ avisos, navegadorCon });
    await screen.findByText('Este aparato te avisa');
    n.registro.pushManager.getSubscription.mockRejectedValueOnce(new Error('x'));
    await u.click(screen.getByRole('button', { name: 'Quitar' }));
    expect(await screen.findByText(textos.NO_SE_SABE_SI_SE_QUITARON)).toBeInTheDocument();
    // El aparato sigue recibiendo: nada queda pendiente para quitarlo solo más tarde.
    await act(async () => void window.dispatchEvent(new Event('online')));
    expect(avisos.servicio.quitar).toHaveBeenCalledTimes(1);
  });

  it('«Quitar» sin red, con la mitad del navegador hecha, deja de decir que este aparato avisa', async () => {
    const { avisos, navegadorCon } = recibiendo();
    const { u, navegador: n } = await montar({ avisos, navegadorCon });
    await screen.findByText('Este aparato te avisa');
    avisos.servicio.quitar.mockRejectedValue(error(ESTADO_SIN_RED, 'SIN_RED'));
    avisos.servicio.este.mockRejectedValue(error(ESTADO_SIN_RED, 'SIN_RED'));
    await u.click(screen.getByRole('button', { name: 'Quitar' }));
    expect(await screen.findByText(textos.QUITADOS)).toBeInTheDocument();
    expect(screen.queryByText('Este aparato te avisa')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Activar avisos' })).toBeInTheDocument();
    expect(n.estado.suscripcion).toBeNull();
  });

  const volverLaRed = () => act(async () => void window.dispatchEvent(new Event('online')));
  /** «Quitar» con el navegador cumplido y Carta contestando `fallo` una vez. */
  const quitarConCartaFallando = async (fallo = error(ESTADO_SIN_RED, 'SIN_RED')) => {
    const { avisos, navegadorCon } = recibiendo();
    const montado = await montar({ avisos, navegadorCon });
    await screen.findByText('Este aparato te avisa');
    avisos.servicio.quitar.mockRejectedValueOnce(fallo);
    await montado.u.click(screen.getByRole('button', { name: 'Quitar' }));
    expect(await screen.findByText(textos.QUITADOS)).toBeInTheDocument();
    return { ...montado, avisos };
  };

  it.each([
    ['sin red', () => error(ESTADO_SIN_RED, 'SIN_RED')],
    ['un 503', () => error(503, 'SERVICIO_OCUPADO')],
    ['un 429', () => error(429, 'DEMASIADAS_PETICIONES')],
  ])('«Quitar» con %s en Carta se repite al volver la red, antes de preguntar, y una sola vez', async (_cual, fallo) => {
    const { avisos } = await quitarConCartaFallando(fallo());
    expect(avisos.servicio.quitar).toHaveBeenCalledTimes(1);

    await volverLaRed();
    expect(avisos.servicio.quitar).toHaveBeenCalledTimes(2);
    expect(avisos.servicio.quitar.mock.invocationCallOrder[1]).toBeLessThan(avisos.servicio.este.mock.invocationCallOrder.at(-1)!);
    await volverLaRed();
    expect(avisos.servicio.quitar).toHaveBeenCalledTimes(2);
  });

  it('si la repetición tampoco llega, se intenta a la siguiente vuelta', async () => {
    const { avisos } = await quitarConCartaFallando();
    avisos.servicio.quitar.mockRejectedValueOnce(error(ESTADO_SIN_RED, 'SIN_RED'));
    await volverLaRed();
    await volverLaRed();
    expect(avisos.servicio.quitar).toHaveBeenCalledTimes(3);
    await volverLaRed();
    expect(avisos.servicio.quitar).toHaveBeenCalledTimes(3);
  });

  it('una negativa de Carta ya es una respuesta: no se repite', async () => {
    const { avisos } = await quitarConCartaFallando(error(422, 'DATOS_INVALIDOS'));
    await volverLaRed();
    expect(avisos.servicio.quitar).toHaveBeenCalledTimes(1);
  });

  it('si antes se activan otra vez, el «Quitar» pendiente se olvida', async () => {
    const { avisos, u } = await quitarConCartaFallando();
    await quieta();
    await u.click(await activar());
    await screen.findByText('Este aparato te avisa');
    await volverLaRed();
    expect(avisos.servicio.quitar).toHaveBeenCalledTimes(1);
  });

  it('con la repetición en camino no sale otra, y «Activar» espera a que llegue', async () => {
    const { avisos, u } = await quitarConCartaFallando();
    let contestar = () => {};
    avisos.servicio.quitar.mockImplementationOnce(
      () =>
        new Promise((_bien, mal) => {
          contestar = () => mal(error(ESTADO_SIN_RED, 'SIN_RED'));
        }),
    );
    await volverLaRed();
    await volverLaRed();
    expect(avisos.servicio.quitar).toHaveBeenCalledTimes(2);

    await quieta();
    await u.click(await activar());
    expect(avisos.servicio.activar).not.toHaveBeenCalled();
    await act(async () => contestar());
    await screen.findByText('Este aparato te avisa');
    // Lo que acaba de activar no lo quita un pendiente viejo, aunque ése también se quedara sin respuesta.
    await volverLaRed();
    expect(avisos.servicio.quitar).toHaveBeenCalledTimes(2);
  });

  it('si el propio «Quitar» pide el PIN, también queda pendiente para después de escribirlo', async () => {
    const { avisos, navegadorCon } = recibiendo();
    const { u } = await montar({ avisos, navegadorCon });
    await screen.findByText('Este aparato te avisa');
    avisos.servicio.quitar.mockRejectedValueOnce(error(401, 'NO_AUTENTICADO'));
    await u.click(screen.getByRole('button', { name: 'Quitar' }));
    await entrarConPin(u, 'Valeria Ruiz', PIN_SIMULADO);
    await waitFor(() => expect(avisos.servicio.quitar).toHaveBeenCalledTimes(2));
  });

  it('si al volver ya pide el PIN, se repite después de escribirlo', async () => {
    const { avisos, u } = await quitarConCartaFallando();
    avisos.servicio.quitar.mockRejectedValueOnce(error(401, 'NO_AUTENTICADO'));
    avisos.servicio.este.mockRejectedValueOnce(error(401, 'NO_AUTENTICADO'));
    await volverLaRed();
    await entrarConPin(u, 'Valeria Ruiz', PIN_SIMULADO);
    await waitFor(() => expect(avisos.servicio.quitar).toHaveBeenCalledTimes(3));
  });

  it('con el permiso otra vez en «preguntar» no dice que avisa, aunque Carta le mande', async () => {
    const { avisos } = recibiendo();
    await montar({ avisos, navegadorCon: { suscrito: true, permiso: 'default' } });
    expect(await activar()).toBeInTheDocument();
    expect(screen.queryByText('Este aparato te avisa')).not.toBeInTheDocument();
  });

  it.each([
    ['sin red', () => error(ESTADO_SIN_RED, 'SIN_RED')],
    ['un 503', () => error(503, 'SERVICIO_OCUPADO')],
  ])('la de prueba con %s dice que no se sabe si salió', async (_cual, fallo) => {
    const { avisos, navegadorCon } = recibiendo();
    avisos.servicio.prueba.mockRejectedValueOnce(fallo());
    const { u } = await montar({ avisos, navegadorCon });
    await u.click(await screen.findByRole('button', { name: 'Mandar una de prueba' }));
    expect(await screen.findByText(textos.COMO_SALIO.quiza)).toBeInTheDocument();
  });

  /** Con el reloj en la mano: la segunda mirada a la bandeja es 2 s después [supuesto]. */
  const quitarYDejarLlegarOtro = async () => {
    const { avisos, navegadorCon } = recibiendo();
    const { navegador: n } = await montar({ avisos, navegadorCon });
    await screen.findByText('Este aparato te avisa');
    const puesta = { close: vi.fn() };
    n.puestas.push(puesta);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(screen.getByRole('button', { name: 'Quitar' }));
    expect(await screen.findByText(textos.QUITADOS)).toBeInTheDocument();
    expect(puesta.close).toHaveBeenCalled();
    const tardia = { close: vi.fn() };
    n.puestas.push(tardia);
    return { tardia };
  };
  const pasar = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

  it('«Quitar» quita los avisos que seguían puestos, y el que aparece justo después', async () => {
    const { tardia } = await quitarYDejarLlegarOtro();
    await pasar(2_000);
    expect(tardia.close).toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('si se vuelve a activar antes de la segunda pasada, lo que llegue se queda', async () => {
    const { tardia } = await quitarYDejarLlegarOtro();
    fireEvent.click(screen.getByRole('button', { name: 'Activar avisos' }));
    await screen.findByText('Este aparato te avisa');
    await pasar(2_000);
    expect(tardia.close).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('si la segunda pasada falla (la página se va), no hace ruido', async () => {
    await quitarYDejarLlegarOtro();
    navegador!.registro.getNotifications.mockRejectedValue(new DOMException('cerrada', 'InvalidStateError'));
    await pasar(2_000);
    vi.useRealTimers();
  });

  it('si no se supo si se quitaron, no se toca la bandeja', async () => {
    const { avisos, navegadorCon } = recibiendo();
    avisos.servicio.quitar.mockRejectedValueOnce(error(ESTADO_SIN_RED, 'SIN_RED'));
    const { u, navegador: n } = await montar({ avisos, navegadorCon });
    await screen.findByText('Este aparato te avisa');
    const puesta = { close: vi.fn() };
    n.puestas.push(puesta);
    n.registro.pushManager.getSubscription.mockRejectedValueOnce(new Error('x'));
    await u.click(screen.getByRole('button', { name: 'Quitar' }));
    expect(await screen.findByText(textos.NO_SE_SABE_SI_SE_QUITARON)).toBeInTheDocument();
    expect(puesta.close).not.toHaveBeenCalled();
  });

  // Tocarla lleva al PIN y, después, a su mesa (AC-45.34): quien entre la necesita.
  it('«Salir» deja puesta la comanda sin atender', async () => {
    const { avisos, navegadorCon } = recibiendo();
    const { u, navegador: n } = await montar({ avisos, navegadorCon });
    await screen.findByText('Este aparato te avisa');
    const puesta = { close: vi.fn() };
    n.puestas.push(puesta);
    await u.click(screen.getByRole('button', { name: 'Salir' }));
    await screen.findByRole('heading', { name: '¿Quién eres?' });
    expect(puesta.close).not.toHaveBeenCalled();
  });

  // @ac AC-45.32
  it('«Salir» no quita la suscripción: quien entra después recibe sin activarlos otra vez', async () => {
    const { avisos, navegadorCon } = recibiendo();
    const { u, op, navegador: n } = await montar({ avisos, navegadorCon });
    await screen.findByText('Este aparato te avisa');
    const salir = vi.spyOn(op.servicio, 'salir');
    await u.click(screen.getByRole('button', { name: 'Salir' }));
    // El servidor es quien deja de enviarle: al salir se vacía la sesión del aparato.
    await screen.findByRole('heading', { name: '¿Quién eres?' });
    expect(salir).toHaveBeenCalledTimes(1);
    expect(n.hechos.filter((h) => h.startsWith('baja:'))).toEqual([]);
    expect(avisos.servicio.quitar).not.toHaveBeenCalled();
    await entrarConPin(u, 'Luis Ortega', PIN_SIMULADO);
    expect(await screen.findByText('Este aparato te avisa')).toBeInTheDocument();
    expect(avisos.servicio.activar).not.toHaveBeenCalled();
  });
});

describe('cuando la app deja de valer', () => {
  it('un 401 al preguntar lleva a la entrada', async () => {
    const avisos = avisosFalsos();
    avisos.servicio.este.mockRejectedValue(error(401, 'SIN_CREDENCIAL'));
    await montar({ avisos, esperar: '¿Quién eres?' });
  });

  it('un 403 del aparato lleva al aviso del aparato', async () => {
    const avisos = avisosFalsos();
    avisos.servicio.este.mockRejectedValue(error(403, 'APARATO_NO_AUTORIZADO'));
    await montar({ avisos, esperar: /aparato/i });
  });
});

describe('el toque de un aviso (AC-45.34)', () => {
  // @ac AC-45.34
  it('con la app abierta se mueve a la mesa que manda el worker', async () => {
    const { navegador: n } = await montar();
    n.mensaje({ tipo: 'carta-abrir-mesa', ruta: `/staff/${SLUG_SIMULADO}/mesa/${idMesa(3)}` });
    expect(await screen.findByRole('heading', { name: 'Mesa 3' })).toBeInTheDocument();
  });

  // @ac AC-45.34
  it('estando en otra mesa, abre la del aviso', async () => {
    const { navegador: n } = await montar({ ruta: `/staff/${SLUG_SIMULADO}/mesa/${idMesa(2)}`, esperar: 'Mesa 2' });
    n.mensaje({ tipo: 'carta-abrir-mesa', ruta: `/staff/${SLUG_SIMULADO}/mesa/${idMesa(3)}` });
    expect(await screen.findByRole('heading', { name: 'Mesa 3' })).toBeInTheDocument();
  });

  // @ac AC-45.34
  it('en la entrada con PIN guarda la mesa: después de entrar se ve', async () => {
    const { u, navegador: n } = await montar();
    await u.click(screen.getByRole('button', { name: 'Cambiar de persona' }));
    await screen.findByRole('heading', { name: '¿Quién eres?' });
    n.mensaje({ tipo: 'carta-abrir-mesa', ruta: `/staff/${SLUG_SIMULADO}/mesa/${idMesa(3)}` });
    await entrarConPin(u, 'Valeria Ruiz', PIN_SIMULADO);
    expect(await screen.findByRole('heading', { name: 'Mesa 3' })).toBeInTheDocument();
  });

  it.each([
    ['de otro restaurante', `/staff/otro/mesa/${idMesa(3)}`],
    ['del panel', '/admin/pedidos'],
    ['con una mesa sin forma de id', `/staff/${SLUG_SIMULADO}/mesa/..`],
  ])('una ruta %s no se sigue', async (_cual, destino) => {
    const { navegador: n } = await montar();
    // Dentro de `act`: si se siguiera, la pantalla ya habría cambiado al mirar.
    await act(async () => {
      n.mensaje({ tipo: 'carta-abrir-mesa', ruta: destino });
      n.mensaje({ tipo: 'otra-cosa', ruta: `/staff/${SLUG_SIMULADO}/mesa/${idMesa(3)}` });
    });
    expect(screen.getByRole('heading', { name: 'Mesas' })).toBeInTheDocument();
    expect(ruta).toBe(`/staff/${SLUG_SIMULADO}`);
  });
});

describe('lo que un toque deja atrás (AC-45.34)', () => {
  const abrirOtraMesa = (n: NavegadorFalso) => act(async () => n.mensaje({ tipo: 'carta-abrir-mesa', ruta: `/staff/${SLUG_SIMULADO}/mesa/${idMesa(3)}` }));

  // @ac AC-45.34
  it('las cifras de la mesa que se estaba viendo no salen sobre la del aviso', async () => {
    const { u, navegador: n } = await montar({ ruta: `/staff/${SLUG_SIMULADO}/mesa/${idMesa(2)}`, esperar: 'Mesa 2' });
    await u.click(await screen.findByRole('button', { name: 'Dar entrada' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await abrirOtraMesa(n);
    expect(await screen.findByRole('heading', { name: 'Mesa 3' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // Tampoco lo que quedaría dicho de la otra mesa.
    expect(screen.queryByText(/Esta mesa cambió mientras la veías/)).not.toBeInTheDocument();
  });

  // @ac AC-45.34
  it('la hoja de «Agotado» se cierra', async () => {
    const { u, navegador: n } = await montar();
    await u.click(await screen.findByRole('button', { name: 'Agotado' }));
    expect(await screen.findByRole('dialog', { name: 'Agotado' })).toBeInTheDocument();
    await abrirOtraMesa(n);
    expect(await screen.findByRole('heading', { name: 'Mesa 3' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('el aviso de la mesa que ya se está viendo (AC-45.34)', () => {
  // @ac AC-45.34
  it('también cierra la hoja de «Agotado»: la ruta no cambia, pero se tocó para verla', async () => {
    const { u, navegador: n } = await montar({ ruta: `/staff/${SLUG_SIMULADO}/mesa/${idMesa(3)}`, esperar: 'Mesa 3' });
    await u.click(await screen.findByRole('button', { name: 'Agotado' }));
    expect(await screen.findByRole('dialog', { name: 'Agotado' })).toBeInTheDocument();
    await act(async () => n.mensaje({ tipo: 'carta-abrir-mesa', ruta: `/staff/${SLUG_SIMULADO}/mesa/${idMesa(3)}` }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Mesa 3' })).toBeInTheDocument();
  });
});

describe('el permiso, la relectura y las respuestas fuera de orden (AC-45.35)', () => {
  const recibiendo = () => {
    const avisos = avisosFalsos();
    avisos.ponerActivado(DESTINO);
    return { avisos, navegadorCon: { suscrito: true, permiso: 'granted' as const } };
  };

  // @ac AC-45.35
  it('el permiso se pide en el mismo toque, sin esperar nada antes: si no, el navegador ya no pregunta', async () => {
    const { navegador: n } = await montar();
    const boton = await activar();
    fireEvent.click(boton);
    expect(n.pedirPermiso).toHaveBeenCalledTimes(1);
    await screen.findByText('Este aparato te avisa');
  });

  it.each([
    ['la red', () => void window.dispatchEvent(new Event('online'))],
    ['la pestaña', () => void document.dispatchEvent(new Event('visibilitychange'))],
  ])('al volver %s se vuelve a preguntar', async (_cual, volver) => {
    const { avisos } = await montar();
    await activar();
    const antes = avisos.servicio.este.mock.calls.length;
    avisos.servicio.este.mockResolvedValue({ recibe: false, llave_publica: null });
    await act(async () => volver());
    expect(avisos.servicio.este).toHaveBeenCalledTimes(antes + 1);
    expect(screen.queryByRole('button', { name: 'Activar avisos' })).not.toBeInTheDocument();
  });

  it('con las notificaciones bloqueadas no dice que avisa, aunque Carta le mande', async () => {
    const { avisos } = recibiendo();
    await montar({ avisos, navegadorCon: { suscrito: true, permiso: 'denied' } });
    expect(await screen.findByText('Este aparato no te va a avisar')).toBeInTheDocument();
    expect(screen.queryByText('Este aparato te avisa')).not.toBeInTheDocument();
  });

  it('una respuesta vieja que llega después no pisa a la nueva', async () => {
    const avisos = avisosFalsos();
    let soltarLaPrimera: () => void = () => {};
    avisos.servicio.este.mockImplementationOnce(
      () => new Promise((resolver) => (soltarLaPrimera = () => resolver({ recibe: false, llave_publica: LLAVE }))),
    );
    avisos.servicio.este.mockResolvedValue({ recibe: true, llave_publica: LLAVE });
    await montar({ avisos, navegadorCon: { suscrito: true, permiso: 'granted' } });
    await waitFor(() => expect(avisos.servicio.este).toHaveBeenCalledTimes(1));
    await act(async () => void window.dispatchEvent(new Event('online')));
    expect(await screen.findByText('Este aparato te avisa')).toBeInTheDocument();
    await act(async () => soltarLaPrimera());
    expect(screen.getByText('Este aparato te avisa')).toBeInTheDocument();
  });

  it('sin el worker de avisos, la suscripción de otro worker no cuenta', async () => {
    const { avisos } = await montar({ navegadorCon: { suscrito: true, permiso: 'granted', ambito: '/' } });
    await activar();
    expect(avisos.servicio.este).toHaveBeenCalledWith(null);
    expect(avisos.servicio.este).not.toHaveBeenCalledWith(DESTINO);
  });

  describe.each([
    ['activar', 'Activar avisos', false],
    ['prueba', 'Mandar una de prueba', true],
    ['quitar', 'Quitar', true],
  ] as const)('al %s', (accion, boton, yaRecibe) => {
    // Con el 403 la app pide un código de aparato; aquí el aparato ya está autorizado y vuelve sola a los nombres.
    it.each([
      [401, 'SIN_CREDENCIAL', false],
      [403, 'APARATO_NO_AUTORIZADO', true],
    ] as const)('un %i saca de las mesas', async (estado, codigo, pideAparato) => {
      const avisos = avisosFalsos();
      if (yaRecibe) avisos.ponerActivado(DESTINO);
      avisos.servicio[accion].mockRejectedValueOnce(error(estado, codigo));
      const { op, u } = await montar({ avisos, navegadorCon: yaRecibe ? { suscrito: true, permiso: 'granted' } : {} });
      await u.click(await screen.findByRole('button', { name: boton }));
      expect(await screen.findByRole('heading', { name: '¿Quién eres?' })).toBeInTheDocument();
      expect(op.llamadas.some((l) => l.metodo === 'pedirCodigoAparato')).toBe(pideAparato);
    });
  });
});

describe('el ícono de la pantalla de inicio (AC-45.36)', () => {
  // Desde el `index.html` de verdad: Safari se queda con el primer manifiesto que lee, así que el HTML no trae ninguno.
  const preparar = () => {
    document.head.innerHTML = new DOMParser().parseFromString(readFileSync(join(__dirname, '../../../index.html'), 'utf8'), 'text/html').head.innerHTML;
  };
  const enlaces = () => Array.from(document.querySelectorAll('link[rel="manifest"]'), (l) => l.getAttribute('href'));
  /** Todos los manifiestos enlazados y el nombre que propone el iPhone: con dos, o ninguno, el arreglo no tiene dos entradas. */
  const puesto = () => [...enlaces(), document.querySelector('meta[name="apple-mobile-web-app-title"]')!.getAttribute('content')];
  const PERSONAL = ['/staff/la-ceiba/app.webmanifest', 'Personal'];
  const CARTA = ['/manifest.webmanifest', 'Carta'];

  // @ac AC-45.36
  it('la app del personal crea el enlace a su manifiesto, y la carta tiene el suyo al pasar de una a otra', () => {
    preparar();
    expect(enlaces()).toEqual([]);
    enlazarManifiesto('/staff/la-ceiba');
    expect(puesto()).toEqual(PERSONAL);
    const enlace = document.querySelector('link[rel="manifest"]');
    enlazarManifiesto('/staff/la-ceiba/mesa/abc');
    expect(puesto()).toEqual(PERSONAL);
    enlazarManifiesto('/m/abc');
    expect(puesto()).toEqual(CARTA);
    expect(document.querySelector('link[rel="manifest"]')).toBe(enlace);
  });

  // @ac AC-45.36
  it.each(['/', '/m/abc', '/staff', '/staff/', '/staff/_avisos/', '/staff/La%20Ceiba', '/staff/La-Ceiba', '/staff/a..b', '/admin'])('en %s queda un solo enlace, el de la carta', (donde) => {
    preparar();
    enlazarManifiesto(donde);
    enlazarManifiesto(donde);
    expect(puesto()).toEqual(CARTA);
  });

  // Un enlace pegado con un salto de línea: el enrutador lo limpia después (`SinControlesEnLaRuta`), pero el enlace al
  // manifiesto ya tiene que haber nacido siendo el del personal.
  // @ac AC-45.36
  it.each(['/staff/la-ceiba%0A', '/staff/la-ceiba%0d%0a', '/staff/la-ceiba%7F/mesa/abc'])('en %s nace ya con el del personal', (donde) => {
    preparar();
    enlazarManifiesto(donde);
    expect(puesto()).toEqual(PERSONAL);
  });

  // Una copia del HTML de una versión anterior todavía trae el enlace: se cambia ése, no se añade otro.
  it('con un HTML que ya trae el enlace no quedan dos', () => {
    preparar();
    document.head.insertAdjacentHTML('beforeend', '<link rel="manifest" href="/manifest.webmanifest">');
    enlazarManifiesto('/staff/la-ceiba');
    expect(puesto()).toEqual(PERSONAL);
  });

  it('si el enlace no se puede crear, no lanza: la app arranca igual', () => {
    const roto = document.implementation.createHTMLDocument('');
    roto.createElement = () => {
      throw new Error('no se pudo');
    };
    expect(() => enlazarManifiesto('/staff/la-ceiba', roto)).not.toThrow();
  });

  // @ac AC-45.36
  it('al entrar a `/staff/<slug>` en la misma pestaña se pone, y al salir de ahí se quita', async () => {
    preparar();
    await montar();
    expect(puesto()).toEqual([`/staff/${SLUG_SIMULADO}/app.webmanifest`, 'Personal']);
    cleanup();
    expect(puesto()).toEqual(CARTA);
  });
});

describe('las rutas de avisos de /op', () => {
  it('cada llamada con su método, su dirección y su cuerpo', async () => {
    const pedidas: [string, string | undefined, unknown][] = [];
    const buscar = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      pedidas.push([String(url), init?.method, init?.body]);
      const cuerpo = String(url).endsWith('/prueba') ? { salio: 'si' } : { recibe: false, llave_publica: null };
      return new Response(JSON.stringify(cuerpo), { status: 200 });
    }) as unknown as typeof fetch;
    const servicio = crearServicioAvisosPersonal(buscar);
    await servicio.este(null);
    await servicio.activar({ destino: DESTINO, p256dh: 'p', auth: 'a' });
    await servicio.prueba();
    await servicio.quitar();
    expect(pedidas).toEqual([
      ['/api/v1/op/avisos/este', 'POST', '{"destino":null}'],
      ['/api/v1/op/avisos/activar', 'POST', JSON.stringify({ destino: DESTINO, p256dh: 'p', auth: 'a' })],
      ['/api/v1/op/avisos/prueba', 'POST', undefined],
      ['/api/v1/op/avisos/quitar', 'POST', undefined],
    ]);
  });

  it('una respuesta sin la forma del contrato es un error, no un «sí»', async () => {
    const servicio = crearServicioAvisosPersonal((async () => new Response('{"recibe":"si"}', { status: 200 })) as unknown as typeof fetch);
    await expect(servicio.este(null)).rejects.toMatchObject({ codigo: 'RESPUESTA_INVALIDA' });
  });
});
