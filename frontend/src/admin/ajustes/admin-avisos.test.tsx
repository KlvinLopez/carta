import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { leerMarca, PLAZO_PARA_QUITAR_MS, ponerMarca } from '../../avisos/esteTelefono';
import type { ComoEsta } from '../../avisos/esteTelefono';
import { ErrorApi } from '../../compartido/http';
import { DESTINO, navegadorDeAvisos, UA, type Opciones } from '../../mocks/navegadorDeAvisos';
import { iphoneEsperando, servicioAvisosSimulado, sinRed, telefono } from '../../mocks/servicioAvisosSimulado';
import { useState } from 'react';
import { validador } from '../gestion/utilesContrato';
import { ContextoEsteTelefonoParaPruebas } from '../avisos/EsteTelefono';
import { AvisosDeAjustes, CADA_CUANTO_MIRA_MS, PARA_CONFIRMAR_MS, VIGILAR_QUITADO_MS } from './Avisos';
import { PARA_MANDAR_OTRA_MS } from './HojaIphone';
import type { Correo } from './servicio';

let navegador: ReturnType<typeof navegadorDeAvisos>;
beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.useRealTimers();
  navegador?.quitar();
});

const CORREO: Correo = { correo: 'lupe@ejemplo.test', estado: 'de_la_cuenta', puede_cambiarlo: true, puede_mandar: true, reintentar_en_s: 0, puede_desde: null };
const RESTAURANTE = { id: '6f1f5b0a-1111-4222-8333-944455556666', nombre: 'La Ceiba' };

interface Montaje extends Opciones {
  como?: ComoEsta | null;
  esDueno?: boolean;
  correo?: Correo | null;
  lista?: Parameters<typeof servicioAvisosSimulado>[0];
}

function montar({ como = { estado: 'nada' }, esDueno = true, correo = CORREO, lista, ...opciones }: Montaje = {}) {
  navegador = navegadorDeAvisos(opciones);
  const sim = servicioAvisosSimulado(lista);
  // Lo que contestará la siguiente revisión del teléfono; sin decirlo, la revisión no cambia nada.
  const siguiente: { como?: ComoEsta } = {};
  let poner: (c: ComoEsta) => void = () => undefined;
  const revisar = vi.fn(async () => void (siguiente.como && poner({ ...siguiente.como })));
  function Con() {
    const [estado, setEstado] = useState(como);
    poner = setEstado;
    return (
      <ContextoEsteTelefonoParaPruebas.Provider value={{ como: estado, revisar, toque: null, olvidarToque: vi.fn() }}>
        <AvisosDeAjustes servicio={sim.servicio} restaurante={RESTAURANTE} correo={correo} esDueno={esDueno} cuenta="lupe@ejemplo.test" />
      </ContextoEsteTelefonoParaPruebas.Provider>
    );
  }
  const vista = render(
    <MemoryRouter initialEntries={['/admin/ajustes']}>
      <div id="app">
        <Con />
      </div>
    </MemoryRouter>,
  );
  return { ...vista, sim, revisar, siguiente };
}

const activar = () => screen.findByRole('button', { name: 'Activar en este teléfono' });
const reloj = () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
};
/**
 * Toca «Activar» y espera a que la activación salga. La huella de la cuenta se calcula de verdad, fuera del reloj de la
 * prueba: adelantarlo antes de eso no adelanta nada, y con la máquina cargada la prueba salía en rojo.
 */
const tocarActivar = async (u: ReturnType<typeof reloj>, sim: ReturnType<typeof montar>['sim']) => {
  await u.click(await activar());
  await vi.waitFor(() => expect(sim.servicio.activar).toHaveBeenCalled(), { timeout: 5000 });
};

describe('el servicio simulado', () => {
  it('contesta con las formas del contrato', async () => {
    const { servicio } = servicioAvisosSimulado({ telefonos: [telefono()] });
    const comprobar = (nombre: string, valor: unknown) => expect(validador(nombre)(valor), nombre).toMatchObject({ valido: true });
    comprobar('AvisosRespuesta', await servicio.misTelefonos());
    comprobar('AvisosRespuesta', await servicioAvisosSimulado({ llave_publica: null }).servicio.misTelefonos());
    comprobar('PruebaRespuesta', await servicio.conCodigo('r', 'K7QM-4TXR'));
    comprobar('TelefonoRespuesta', await servicio.numero('r', iphoneEsperando.id, '47'));
    comprobar('EsteTelefono', await servicio.este('x'));
  });
});

describe('cuándo se ve', () => {
  it.each([
    ['sin llave y sin teléfonos', { lista: { llave_publica: null } }],
    ['a quien no es el dueño y no tiene ninguno', { esDueno: false }],
  ])('%s no aparece', async (_c, opciones) => {
    const { sim } = montar(opciones as Montaje);
    await waitFor(() => expect(sim.servicio.misTelefonos).toHaveBeenCalled());
    await act(async () => undefined);
    expect(screen.queryByRole('heading', { name: 'Avisos' })).not.toBeInTheDocument();
  });

  it('sin llave y con teléfonos se ve la lista con «Quitar» y no se ofrece activar', async () => {
    montar({ lista: { llave_publica: null, telefonos: [telefono()] } });
    expect(await screen.findByRole('button', { name: 'Quitar' })).toBeInTheDocument();
    expect(screen.getByText('Por ahora los avisos están apagados: estos teléfonos no van a sonar.')).toBeInTheDocument();
    for (const nombre of ['Activar en este teléfono', 'Conectar un iPhone', 'Mandar una de prueba']) {
      expect(screen.queryByRole('button', { name: nombre })).not.toBeInTheDocument();
    }
  });

  it('con un servidor que no tiene avisos no aparece', async () => {
    navegador = navegadorDeAvisos();
    const sim = servicioAvisosSimulado();
    sim.servicio.misTelefonos.mockRejectedValue(new ErrorApi(404, 'RECURSO_NO_ENCONTRADO', 'no'));
    render(
      <MemoryRouter>
        <AvisosDeAjustes servicio={sim.servicio} restaurante={RESTAURANTE} correo={CORREO} esDueno cuenta="x" />
      </MemoryRouter>,
    );
    await act(async () => undefined);
    expect(screen.queryByRole('heading', { name: 'Avisos' })).not.toBeInTheDocument();
  });

  it('en una computadora sólo ofrece conectar un teléfono', async () => {
    montar({ agente: UA.computadora });
    expect(await screen.findByRole('button', { name: 'Conectar un iPhone' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Activar en este teléfono' })).not.toBeInTheDocument();
    expect(screen.getByText(/abre tu panel en ese teléfono/)).toBeInTheDocument();
  });

  it('explica a quién se avisa y cuándo', async () => {
    montar();
    expect(await screen.findByText(/10 minutos sin atender, avisamos a tu personal\. Si pasa de 25 minutos, a ti \(a los 10/)).toBeInTheDocument();
  });
});

describe('activar en este Android', () => {
  // @ac AC-45.8
  it('no pide el permiso al cargar', async () => {
    montar();
    await activar();
    expect(navegador.pedirPermiso).not.toHaveBeenCalled();
    expect(navegador.serviceWorker.register).not.toHaveBeenCalled();
  });

  // @ac AC-45.8
  it('pide el permiso al tocar y dice «Activado» sólo cuando el teléfono confirma', async () => {
    const u = reloj();
    const { sim } = montar();
    sim.servicio.este.mockResolvedValue({ conectado: false, telefono_id: null });

    await tocarActivar(u, sim);
    await screen.findByText('Esperando a que tu teléfono confirme…');
    await act(() => vi.advanceTimersByTimeAsync(CADA_CUANTO_MIRA_MS * 2));
    expect(screen.queryByText(/Activado/)).not.toBeInTheDocument();

    sim.servicio.este.mockResolvedValue({ conectado: true, telefono_id: telefono().id });
    await act(() => vi.advanceTimersByTimeAsync(CADA_CUANTO_MIRA_MS));

    expect(await screen.findByText('Activado. Este teléfono ya recibe tus avisos.')).toBeInTheDocument();
    expect(navegador.hechos.map((h) => h.split(':')[0])).toEqual(['permiso', 'registrar', 'suscribir']);
    expect(sim.servicio.activar).toHaveBeenCalledWith(RESTAURANTE.id, expect.objectContaining({ destino: DESTINO }), expect.anything());
    expect(leerMarca()).toMatchObject({ activado: true });
  });

  // @ac AC-45.8
  it('si en 30 segundos no llega, dice que no llegó la confirmación', async () => {
    const u = reloj();
    const { sim } = montar();
    sim.servicio.este.mockResolvedValue({ conectado: false, telefono_id: null });

    await tocarActivar(u, sim);
    await screen.findByText('Esperando a que tu teléfono confirme…');
    await act(() => vi.advanceTimersByTimeAsync(PARA_CONFIRMAR_MS + CADA_CUANTO_MIRA_MS));

    expect(screen.getByRole('alert')).toHaveTextContent('No nos llegó la confirmación. Prueba otra vez.');
    expect(screen.getByRole('button', { name: 'Activar en este teléfono' })).toBeInTheDocument();
  });

  it('sin respuesta al activar, pregunta si quedó en vez de decir que no', async () => {
    const u = reloj();
    const { sim } = montar();
    sim.servicio.activar.mockRejectedValue(sinRed());
    sim.servicio.este.mockResolvedValue({ conectado: true, telefono_id: telefono().id });

    await tocarActivar(u, sim);
    await act(() => vi.advanceTimersByTimeAsync(CADA_CUANTO_MIRA_MS));

    expect(await screen.findByText(/Activado\./)).toBeInTheDocument();
    expect(navegador.hechos.filter((h) => h.startsWith('baja'))).toEqual([]);
  });

  it('un rechazo sí se dice, y el navegador no se queda suscrito', async () => {
    const u = userEvent.setup();
    const { sim } = montar();
    sim.servicio.activar.mockRejectedValue(new ErrorApi(409, 'DEMASIADOS_TELEFONOS', 'Ya tienes 5 teléfonos.'));

    await u.click(await activar());

    expect(await screen.findByRole('alert')).toHaveTextContent('Ya tienes 5 teléfonos.');
    expect(navegador.hechos).toContain(`baja:${DESTINO}`);
    expect(leerMarca()).toBeNull();
    expect(sim.servicio.este).not.toHaveBeenCalled();
  });

  // @ac AC-45.11
  it('si dice que no, explica por dónde se le avisa y cómo cambiarlo, sin volver a preguntar', async () => {
    const u = userEvent.setup();
    const { sim } = montar({ respuesta: 'denied' });

    await u.click(await activar());

    expect(await screen.findByText(/Este teléfono no te va a avisar\. Te escribiremos a lupe@ejemplo\.test\. Para cambiarlo/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Activar en este teléfono' })).not.toBeInTheDocument();
    expect(sim.servicio.activar).not.toHaveBeenCalled();
  });

  // @ac AC-45.11
  it('con el correo apagado no promete escribir', async () => {
    montar({ permiso: 'denied', correo: { ...CORREO, puede_mandar: false } });
    const dicho = await screen.findByText(/Este teléfono no te va a avisar/);
    expect(dicho).not.toHaveTextContent('Te escribiremos');
    expect(navegador.pedirPermiso).not.toHaveBeenCalled();
  });

  // @ac AC-45.24
  it('mientras recibe no ofrece activar', async () => {
    montar({ como: { estado: 'te-avisa', telefonoId: telefono().id }, lista: { telefonos: [telefono()] } });
    expect(await screen.findByText('Este teléfono te avisa.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Activar en este teléfono' })).not.toBeInTheDocument();
    expect(screen.getByRole('listitem', { name: 'Android, este teléfono' })).toBeInTheDocument();
  });

  // @ac AC-45.24
  it('si ya no recibe lo dice y ofrece activar, sin activarlo solo', async () => {
    montar({ como: { estado: 'ya-no-recibe' }, permiso: 'granted' });
    expect(await screen.findByText('Este teléfono ya no recibe avisos.')).toBeInTheDocument();
    expect(await activar()).toBeInTheDocument();
    expect(navegador.serviceWorker.register).not.toHaveBeenCalled();
  });

  // @ac AC-45.24
  it('sin poder preguntar, a quien ya había activado no le ofrece nada', async () => {
    localStorage.setItem('carta.avisos.cuenta', JSON.stringify({ cuenta: 'x', activado: true }));
    montar({ como: { estado: 'sin-saber' }, lista: { telefonos: [telefono()] } });
    await screen.findByRole('button', { name: 'Conectar un iPhone' });
    expect(screen.queryByRole('button', { name: 'Activar en este teléfono' })).not.toBeInTheDocument();
  });
});

describe('la batería de un Android (AC-45.38)', () => {
  const dondeVa = () => screen.queryByText(/Ajustes → Aplicaciones → Chrome → Batería → Sin restricciones/);
  const sinElla = () => screen.queryByText(/cargador/);

  // @ac AC-45.38
  it('antes de activar no dice nada, y al activar salen los dos renglones sin preguntar nada', async () => {
    const u = reloj();
    const { sim, siguiente } = montar();
    siguiente.como = { estado: 'te-avisa', telefonoId: telefono().id };
    await screen.findByRole('button', { name: 'Activar en este teléfono' });
    expect(dondeVa()).not.toBeInTheDocument();

    await tocarActivar(u, sim);
    await act(() => vi.advanceTimersByTimeAsync(CADA_CUANTO_MIRA_MS));

    expect(await screen.findByText('Activado. Este teléfono ya recibe tus avisos.')).toBeInTheDocument();
    expect(dondeVa()).toBeInTheDocument();
    expect(screen.getByText('Si no lo cambias, un aviso puede tardar un cuarto de hora. Conectado al cargador no pasa.')).toBeInTheDocument();
    // No espera a que se cambie nada: queda activado, sin botón ni pregunta aparte.
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /listo|ya lo|batería|sin restricciones/i })).not.toBeInTheDocument();
    expect(sim.servicio.activar).toHaveBeenCalledTimes(1);
  });

  // @ac AC-45.38
  it('a quien ya recibe se le quedan junto a «Este teléfono te avisa»', async () => {
    montar({ como: { estado: 'te-avisa', telefonoId: telefono().id }, permiso: 'granted' });
    expect(await screen.findByText('Este teléfono te avisa.')).toBeInTheDocument();
    expect(dondeVa()).toBeInTheDocument();
    expect(sinElla()).toBeInTheDocument();
    // En Ajustes se quedan a la vista: aquí no hay botón que los recoja.
    expect(screen.queryByRole('button', { name: '¿Tarda en avisar?' })).not.toBeInTheDocument();
  });

  // @ac AC-45.38
  it.each([
    ['un iPhone', UA.iphone],
    ['una computadora', UA.computadora],
    ['una tablet', UA.tablet],
  ])('en %s no salen', async (_cual, agente) => {
    montar({ agente, como: { estado: 'te-avisa', telefonoId: telefono().id }, permiso: 'granted' });
    await screen.findByRole('button', { name: 'Conectar un iPhone' });
    expect(dondeVa()).not.toBeInTheDocument();
    expect(sinElla()).not.toBeInTheDocument();
  });
});

describe('conectar un iPhone', () => {
  async function abrir(opciones: Montaje = {}) {
    const u = reloj();
    const todo = montar({ agente: UA.computadora, ...opciones });
    await u.click(await screen.findByRole('button', { name: 'Conectar un iPhone' }));
    const hoja = screen.getByRole('dialog', { name: 'Conectar un iPhone' });
    return { u, hoja, ...todo };
  }
  const conCodigo = async (u: ReturnType<typeof userEvent.setup>, hoja: HTMLElement) => {
    await u.type(within(hoja).getByLabelText('Código del iPhone'), 'K7QM-4TXR');
    await u.click(within(hoja).getByRole('button', { name: 'Conectar' }));
  };

  // @ac AC-45.10
  it('da la dirección con su QR y advierte antes del código', async () => {
    const { hoja } = await abrir();
    expect(within(hoja).getByText(`${window.location.origin}/admin/avisos/`)).toBeInTheDocument();
    expect(await within(hoja).findByRole('img', { name: 'Código QR de la página de avisos' })).toBeInTheDocument();
    expect(within(hoja).getByText(/Escríbelo sólo si tienes ese iPhone en la mano\. Quien lo tenga verá los avisos de La Ceiba/)).toBeInTheDocument();
  });

  // @ac AC-45.10
  it('código y número: activado', async () => {
    const { u, hoja, sim } = await abrir();
    await conCodigo(u, hoja);
    await u.type(await within(hoja).findByLabelText('Número que llegó al iPhone'), '47');
    await u.click(within(hoja).getByRole('button', { name: 'Confirmar' }));

    expect(await within(hoja).findByText('Activado. Ese iPhone ya recibe tus avisos.')).toBeInTheDocument();
    expect(sim.servicio.conCodigo).toHaveBeenCalledWith(RESTAURANTE.id, 'K7QM-4TXR', expect.anything());
    expect(sim.servicio.numero).toHaveBeenCalledWith(RESTAURANTE.id, iphoneEsperando.id, '47', expect.anything());
    expect(window.location.href).not.toContain('K7QM');
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain('K7QM');
  });

  // @ac AC-45.10
  it('con el número malo dice cuántos intentos quedan y no lo da por conectado', async () => {
    const { u, hoja } = await abrir();
    await conCodigo(u, hoja);
    await u.type(await within(hoja).findByLabelText('Número que llegó al iPhone'), '12');
    await u.click(within(hoja).getByRole('button', { name: 'Confirmar' }));

    expect(await within(hoja).findByRole('alert')).toHaveTextContent('Ese no es. Te quedan 2 intentos.');
    expect(within(hoja).queryByText(/Activado/)).not.toBeInTheDocument();
  });

  it('a los 30 segundos ofrece mandar otra', async () => {
    const { u, hoja, sim } = await abrir();
    await conCodigo(u, hoja);
    await within(hoja).findByLabelText('Número que llegó al iPhone');
    expect(within(hoja).queryByRole('button', { name: '¿No llegó? Mandar otra' })).not.toBeInTheDocument();

    await act(() => vi.advanceTimersByTimeAsync(PARA_MANDAR_OTRA_MS));
    await u.click(within(hoja).getByRole('button', { name: '¿No llegó? Mandar otra' }));

    expect(sim.servicio.probar).toHaveBeenCalledWith(RESTAURANTE.id, iphoneEsperando.id, expect.anything());
    expect(await within(hoja).findByText('Mandamos otra. Mira ese iPhone.')).toBeInTheDocument();
  });

  it('si se pierde la respuesta del código, lo encuentra en la lista y sigue con el número', async () => {
    const { u, hoja, sim } = await abrir();
    sim.servicio.conCodigo.mockImplementation(async () => {
      sim.datos.telefonos.push({ ...iphoneEsperando });
      throw sinRed();
    });
    await conCodigo(u, hoja);
    expect(await within(hoja).findByLabelText('Número que llegó al iPhone')).toBeInTheDocument();
  });

  it('un código que no vale se dice con las palabras del servidor', async () => {
    const { u, hoja, sim } = await abrir();
    sim.servicio.conCodigo.mockRejectedValue(new ErrorApi(409, 'CODIGO_NO_VALIDO', 'Ese código no sirve.'));
    await conCodigo(u, hoja);
    expect(await within(hoja).findByRole('alert')).toHaveTextContent('Ese código no sirve.');
  });

  it('el que quedó esperando se termina desde la lista', async () => {
    const u = userEvent.setup();
    montar({ agente: UA.computadora, lista: { telefonos: [{ ...iphoneEsperando }] } });
    await u.click(await screen.findByRole('button', { name: 'Escribir el número' }));
    expect(screen.getByLabelText('Número que llegó al iPhone')).toBeInTheDocument();
  });
});

describe('la lista', () => {
  const quitar = async (u: ReturnType<typeof userEvent.setup>) => {
    await u.click(await screen.findByRole('button', { name: 'Quitar' }));
    await u.click(screen.getByRole('button', { name: 'Sí, quitarlo' }));
  };

  // @ac AC-45.19
  it('manda una de prueba', async () => {
    const u = userEvent.setup();
    const { sim } = montar({ agente: UA.computadora, lista: { telefonos: [telefono()] } });
    await u.click(await screen.findByRole('button', { name: 'Mandar una de prueba' }));
    expect(await screen.findByText('Le mandamos una de prueba. Mira ese teléfono.')).toBeInTheDocument();
    expect(sim.servicio.probar).toHaveBeenCalledWith(RESTAURANTE.id, telefono().id, expect.anything());
  });

  // @ac AC-45.21
  it('quitar pide confirmación y lo quita', async () => {
    const u = userEvent.setup();
    montar({ agente: UA.computadora, lista: { telefonos: [telefono()] } });
    await quitar(u);
    expect(await screen.findByText('Teléfono quitado.')).toBeInTheDocument();
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument();
  });

  // @ac AC-45.21
  it('al quitar el que se tiene en la mano, el navegador también se da de baja', async () => {
    const u = userEvent.setup();
    const { sim } = montar({ como: { estado: 'te-avisa', telefonoId: telefono().id }, suscrito: true, permiso: 'granted', lista: { telefonos: [telefono()] } });
    await quitar(u);
    await waitFor(() => expect(sim.servicio.salir).toHaveBeenCalled());
    expect(navegador.hechos).toContain(`baja:${DESTINO}`);
  });

  it('sin respuesta nunca dice que no se pudo: vigila hasta saber', async () => {
    const u = reloj();
    const { sim } = montar({ agente: UA.computadora, lista: { telefonos: [telefono()] } });
    sim.servicio.quitar.mockRejectedValue(sinRed());

    await quitar(u);
    expect(await screen.findByText('No sabemos si se quitó. Lo estamos comprobando.')).toBeInTheDocument();
    expect(screen.queryByText(/No pudimos/)).not.toBeInTheDocument();

    // El servidor lo confirma más tarde.
    sim.datos.telefonos = [];
    await act(() => vi.advanceTimersByTimeAsync(VIGILAR_QUITADO_MS));

    expect(await screen.findByText('Teléfono quitado.')).toBeInTheDocument();
  });

  it('si ya no existía, está quitado', async () => {
    const u = userEvent.setup();
    const { sim } = montar({ agente: UA.computadora, lista: { telefonos: [telefono()] } });
    sim.servicio.quitar.mockRejectedValue(new ErrorApi(404, 'RECURSO_NO_ENCONTRADO', 'No existe'));
    await quitar(u);
    expect(await screen.findByText('Teléfono quitado.')).toBeInTheDocument();
  });
});

describe('lo que no se sabe no se dice como hecho', () => {
  // @ac AC-45.8
  it('si preguntar por la confirmación falla, no dice «Activado»', async () => {
    const u = reloj();
    const { sim } = montar();
    sim.servicio.este.mockRejectedValue(sinRed());

    await tocarActivar(u, sim);
    await screen.findByText('Esperando a que tu teléfono confirme…');
    await act(() => vi.advanceTimersByTimeAsync(PARA_CONFIRMAR_MS));

    expect(screen.getByRole('alert')).toHaveTextContent('No nos llegó la confirmación.');
    expect(screen.queryByText(/Activado/)).not.toBeInTheDocument();
  });

  // @ac AC-45.8
  it('los 30 segundos son de reloj, aunque la pregunta no conteste nunca', async () => {
    const u = reloj();
    const { sim } = montar();
    sim.servicio.este.mockImplementation(() => new Promise(() => undefined));

    await tocarActivar(u, sim);
    await screen.findByText('Esperando a que tu teléfono confirme…');
    await act(() => vi.advanceTimersByTimeAsync(28_000));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(2_000));

    expect(screen.getByRole('alert')).toHaveTextContent('No nos llegó la confirmación.');
    expect(PARA_CONFIRMAR_MS).toBe(30_000);
  });

  // @ac AC-45.8
  it('un 5xx al activar es duda: pregunta y no desconecta', async () => {
    const u = reloj();
    const { sim } = montar();
    sim.servicio.activar.mockRejectedValue(new ErrorApi(503, 'SERVICIO_OCUPADO', 'ocupado'));
    sim.servicio.este.mockResolvedValue({ conectado: true, telefono_id: telefono().id });

    await tocarActivar(u, sim);
    await act(() => vi.advanceTimersByTimeAsync(CADA_CUANTO_MIRA_MS));

    expect(await screen.findByText(/Activado\./)).toBeInTheDocument();
    expect(navegador.hechos.filter((h) => h.startsWith('baja'))).toEqual([]);
  });

  // @ac AC-45.8
  it('el permiso se pide en el mismo toque, antes de esperar nada', async () => {
    montar();

    fireEvent.click(await activar());

    expect(navegador.pedirPermiso).toHaveBeenCalledTimes(1);
  });

  it('dos toques seguidos activan una sola vez', async () => {
    const { sim } = montar();
    sim.servicio.activar.mockImplementation(() => new Promise(() => undefined));
    const boton = await activar();

    fireEvent.click(boton);
    expect(boton).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(boton);

    await waitFor(() => expect(sim.servicio.activar).toHaveBeenCalled());
    await act(async () => undefined);
    expect(sim.servicio.activar).toHaveBeenCalledTimes(1);
    expect(navegador.pedirPermiso).toHaveBeenCalledTimes(1);
  });

  // @ac AC-45.10
  it('el número sin respuesta no pasa a «Activado»', async () => {
    const u = userEvent.setup();
    const { sim } = montar({ agente: UA.computadora, lista: { telefonos: [{ ...iphoneEsperando }] } });
    sim.servicio.numero.mockRejectedValue(sinRed());
    await u.click(await screen.findByRole('button', { name: 'Escribir el número' }));
    await u.type(screen.getByLabelText('Número que llegó al iPhone'), '47');
    await u.click(screen.getByRole('button', { name: 'Confirmar' }));

    expect(await screen.findByText('No sabemos si quedó. Toca «Confirmar» otra vez.')).toBeInTheDocument();
    expect(screen.queryByText(/Activado/)).not.toBeInTheDocument();
  });

  // @ac AC-45.24
  it('el «Activado» se va cuando el teléfono se quita', async () => {
    const u = reloj();
    const { sim, siguiente } = montar();
    siguiente.como = { estado: 'te-avisa', telefonoId: telefono().id };
    await tocarActivar(u, sim);
    await act(() => vi.advanceTimersByTimeAsync(CADA_CUANTO_MIRA_MS));
    await screen.findByText(/Activado\./);

    siguiente.como = { estado: 'nada' };
    await u.click(await screen.findByRole('button', { name: 'Quitar' }));
    await u.click(screen.getByRole('button', { name: 'Sí, quitarlo' }));

    await waitFor(() => expect(screen.queryByText(/Activado\./)).not.toBeInTheDocument());
    expect(await activar()).toBeInTheDocument();
  });

  // @ac AC-45.21
  it('quitar otro teléfono no da de baja éste', async () => {
    const u = userEvent.setup();
    const otro = telefono({ id: '9f1f5b0a-1111-4222-8333-944455556666', clase: 'iphone' });
    const { sim } = montar({ como: { estado: 'te-avisa', telefonoId: telefono().id }, suscrito: true, permiso: 'granted', lista: { telefonos: [telefono(), otro] } });

    await u.click(within(await screen.findByRole('listitem', { name: 'iPhone' })).getByRole('button', { name: 'Quitar' }));
    await u.click(screen.getByRole('button', { name: 'Sí, quitarlo' }));

    expect(await screen.findByText('Teléfono quitado.')).toBeInTheDocument();
    expect(sim.servicio.salir).not.toHaveBeenCalled();
    expect(navegador.hechos.filter((h) => h.startsWith('baja'))).toEqual([]);
  });

  // @ac AC-45.21
  it('sin respuesta al quitar, una lectura que falla no deja de comprobar', async () => {
    const u = reloj();
    const { sim } = montar({ agente: UA.computadora, lista: { telefonos: [telefono()] } });
    sim.servicio.quitar.mockRejectedValue(sinRed());
    await u.click(await screen.findByRole('button', { name: 'Quitar' }));
    await u.click(screen.getByRole('button', { name: 'Sí, quitarlo' }));
    await screen.findByText('No sabemos si se quitó. Lo estamos comprobando.');

    sim.servicio.misTelefonos.mockRejectedValueOnce(sinRed());
    await act(() => vi.advanceTimersByTimeAsync(VIGILAR_QUITADO_MS));
    sim.datos.telefonos = [];
    await act(() => vi.advanceTimersByTimeAsync(VIGILAR_QUITADO_MS));

    expect(await screen.findByText('Teléfono quitado.')).toBeInTheDocument();
  });

  // @ac AC-45.11
  it('con el correo sin comprobar no promete escribir', async () => {
    montar({ permiso: 'denied', correo: { ...CORREO, estado: 'falta' } });
    expect(await screen.findByText(/Este teléfono no te va a avisar/)).not.toHaveTextContent('Te escribiremos');
  });

  // @ac AC-45.11
  it('con un iPhone conectado no dice que no hay otra forma', async () => {
    montar({ permiso: 'denied', correo: { ...CORREO, puede_mandar: false }, lista: { telefonos: [telefono({ clase: 'iphone' })] } });
    expect(await screen.findByText(/Tu otro teléfono conectado sí te avisa\./)).not.toHaveTextContent('no tienes otra forma');
  });

  // @ac AC-45.21
  it('quitar éste desde la lista olvida la marca aunque la baja del navegador no conteste', async () => {
    const u = userEvent.setup();
    ponerMarca({ cuenta: 'huella', activado: true });
    const { sim } = montar({ como: { estado: 'te-avisa', telefonoId: telefono().id }, suscrito: true, permiso: 'granted', lista: { telefonos: [telefono()] } });
    sim.servicio.salir.mockImplementation(() => new Promise<never>(() => undefined));
    Object.assign(navegador.estado.suscripcion!, { unsubscribe: vi.fn(() => new Promise<boolean>(() => undefined)) });

    await u.click(await screen.findByRole('button', { name: 'Quitar' }));
    await u.click(screen.getByRole('button', { name: 'Sí, quitarlo' }));

    await screen.findByText('Teléfono quitado.', undefined, { timeout: PLAZO_PARA_QUITAR_MS + 1500 });
    expect(leerMarca()).toBeNull();
  }, 10_000);

  // @ac AC-45.21
  it('quitar el último con los avisos apagados dice que se quitó', async () => {
    const u = userEvent.setup();
    const { sim } = montar({ como: { estado: 'sin-saber' }, suscrito: true, permiso: 'granted', lista: { llave_publica: null, telefonos: [telefono()] } });

    await u.click(await screen.findByRole('button', { name: 'Quitar' }));
    await u.click(screen.getByRole('button', { name: 'Sí, quitarlo' }));
    await waitFor(() => expect(sim.datos.telefonos).toEqual([]));
    await act(async () => undefined);

    expect(screen.getByText('Teléfono quitado.')).toBeInTheDocument();
  });

  it('cerrar la hoja con el código en camino no la vuelve a abrir', async () => {
    const u = userEvent.setup();
    const { sim } = montar({ agente: UA.computadora });
    let contestar = () => {};
    sim.servicio.conCodigo.mockImplementation(() => new Promise((r) => (contestar = () => r({ salio: 'si', telefono: { ...iphoneEsperando } }))));
    await u.click(await screen.findByRole('button', { name: 'Conectar un iPhone' }));
    await u.type(screen.getByLabelText('Código del iPhone'), 'K7QM-4TXR');
    await u.click(screen.getByRole('button', { name: 'Conectar' }));
    await u.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await act(async () => contestar());

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('si el aviso con el número no salió, no dice que llegó y deja mandar otra ya', async () => {
    const u = userEvent.setup();
    const { sim } = montar({ agente: UA.computadora });
    sim.servicio.conCodigo.mockResolvedValue({ salio: 'no', telefono: { ...iphoneEsperando } });
    await u.click(await screen.findByRole('button', { name: 'Conectar un iPhone' }));
    await u.type(screen.getByLabelText('Código del iPhone'), 'K7QM-4TXR');
    await u.click(screen.getByRole('button', { name: 'Conectar' }));

    expect(await screen.findByText('El aviso con el número no salió. Toca «Mandar otra».')).toBeInTheDocument();
    expect(screen.queryByText(/A tu iPhone le llegó/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '¿No llegó? Mandar otra' })).toBeInTheDocument();
  });
});
