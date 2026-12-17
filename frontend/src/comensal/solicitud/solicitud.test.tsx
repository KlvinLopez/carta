import { act, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA, errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { ErrorApi } from '../../compartido/http';
import { abrirMiOrden, avanzar, montarMesa } from '../orden/utilesPrueba';
import { PantallaSolicitud } from './PantallaSolicitud';

const RUTA = `/m/${CODIGO_SEMILLA}`;
const PROHIBIDO = /segur|protec|bloque|prohib|no permitid|ilegal|fraude|trampa/i;

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visible });
});
afterEach(() => {
  visible = 'visible';
  vi.useRealTimers();
});
let visible: 'visible' | 'hidden' = 'visible';
function verse(v: 'visible' | 'hidden') {
  visible = v;
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

async function pedirEntrada(motivo: 'entrada_cerrada' | 'fuera_de_horario' | 'muchas_entradas' = 'entrada_cerrada') {
  const m = await montarMesa(RUTA, { esperarMesa: false, entrada: { solicitud: motivo } });
  await screen.findByRole('heading', { name: motivo === 'fuera_de_horario' ? 'Ahora estamos fuera de horario' : 'Pide entrar a esta mesa' });
  await avanzar(10); // el foco al título (efecto de montaje) llega antes de escribir: con relojes simulados se atrasa
  await m.u.type(screen.getByLabelText('Tu nombre'), 'Luis');
  await m.u.click(screen.getByRole('button', { name: 'Avisar a mi mesero' }));
  await screen.findByRole('heading', { name: 'Esperando a tu mesero' });
  return m;
}
const llamadas = (m: Awaited<ReturnType<typeof montarMesa>>, metodo: string) => m.entrada.llamadas.filter((l) => l.metodo === metodo);

describe('pedir entrada a una mesa cerrada (F3-4)', () => {
  // @ac AC-33.2
  it('con la entrada cerrada pide un nombre y manda la solicitud; el mesero la ve con ese nombre', async () => {
    const m = await pedirEntrada();
    expect(llamadas(m, 'pedirEntrada')[0]!.argumentos).toEqual([CODIGO_SEMILLA, 'Luis']);
    expect(screen.getByText(/Le avisamos a La Ceiba que quieres entrar a la mesa 7/)).toBeInTheDocument();
  });

  it('fuera de horario con solicitud permitida lo dice y pide el nombre', async () => {
    await pedirEntrada('fuera_de_horario');
    expect(screen.getByRole('heading', { name: 'Esperando a tu mesero' })).toBeInTheDocument();
  });

  // @ac AC-33.9
  it('muchas entradas desde la misma red: el texto genérico, sin hablar de horario ni de entrada cerrada', async () => {
    const m = await montarMesa(RUTA, { esperarMesa: false, entrada: { solicitud: 'muchas_entradas' } });
    await screen.findByRole('heading', { name: 'Pide entrar a esta mesa' });
    expect(screen.getByText('Para entrar a esta mesa, escribe tu nombre y le avisamos a tu mesero.')).toBeInTheDocument();
    expect(screen.queryByText(/horario|cerrad/i)).not.toBeInTheDocument();
    expect(screen.queryByText(PROHIBIDO)).not.toBeInTheDocument();
    await avanzar(10);
    await m.u.type(screen.getByLabelText('Tu nombre'), 'Luis');
    await m.u.click(screen.getByRole('button', { name: 'Avisar a mi mesero' }));
    await screen.findByRole('heading', { name: 'Esperando a tu mesero' });
  });

  it('un nombre no permitido se explica y se puede cambiar', async () => {
    const m = await montarMesa(RUTA, { esperarMesa: false, entrada: { solicitud: 'entrada_cerrada' } });
    await screen.findByRole('heading', { name: 'Pide entrar a esta mesa' });
    await avanzar(10);
    await m.u.type(screen.getByLabelText('Tu nombre'), 'tonto');
    m.entrada.fallarUnaVez('pedirEntrada', errorSimulado(422, 'ALIAS_NO_PERMITIDO', 'No.'));
    await m.u.click(screen.getByRole('button', { name: 'Avisar a mi mesero' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Ese nombre no está disponible');
    expect(screen.getByRole('heading', { name: 'Pide entrar a esta mesa' })).toBeInTheDocument();
  });

  it('mientras espera, el menú se puede ver sin estar en la mesa', async () => {
    const m = await pedirEntrada();
    await m.u.click(screen.getByRole('button', { name: 'Ver el menú' }));
    expect((await screen.findAllByText('Guacamole de la casa')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /^Mi orden/ })).toBeNull();
  });

  // @ac AC-33.5
  it('aprobada: entra a la mesa sola, sin volver a escanear', async () => {
    const m = await pedirEntrada();
    m.entrada.responderSolicitud('aprobada');
    await avanzar(5000);
    expect(await screen.findByRole('heading', { name: 'Estás en la mesa 7' })).toBeInTheDocument();
    expect(llamadas(m, 'solicitud').length).toBeGreaterThanOrEqual(1);
    // El alias que pidió es el que el mesero aprobó.
    expect(m.entrada.miembros().map((x) => x.alias)).toContain('Luis');
  });

  // @ac AC-33.5
  it('rechazada: «No pudimos agregarte», con el menú a la vista y sin seguir preguntando', async () => {
    const m = await pedirEntrada();
    m.entrada.responderSolicitud('rechazada');
    await avanzar(5000);
    await screen.findByRole('heading', { name: 'No pudimos agregarte' });
    const n = llamadas(m, 'solicitud').length;
    await avanzar(60_000);
    expect(llamadas(m, 'solicitud')).toHaveLength(n);
    expect(screen.getByRole('button', { name: 'Ver el menú' })).toBeInTheDocument();
  });

  it('vencida: se puede pedir de nuevo y vuelve a pedir el nombre', async () => {
    const m = await pedirEntrada();
    m.entrada.responderSolicitud('vencida');
    await avanzar(5000);
    await screen.findByRole('heading', { name: 'Tu solicitud venció' });
    await m.u.click(screen.getByRole('button', { name: 'Pedir de nuevo' }));
    expect(await screen.findByRole('heading', { name: 'Pide entrar a esta mesa' })).toBeInTheDocument();
  });

  // @ac AC-33.11
  it('el mesero liberó la mesa: «La mesa ya está libre» y «Entrar» lo sienta en una sesión nueva', async () => {
    const m = await pedirEntrada();
    m.entrada.liberarMesa();
    await avanzar(5000);
    expect(await screen.findByRole('heading', { name: 'La mesa ya está libre' })).toBeInTheDocument();
    expect(screen.getByText('El personal de La Ceiba liberó la mesa 7. Toca «Entrar» para sentarte.')).toBeInTheDocument();
    // Tras liberar, la entrada puede pedir nombre otra vez (horario, entrada cerrada, tope): el texto no promete lo contrario.
    expect(screen.queryByText(/esperar a nadie/)).toBeNull();
    expect(screen.queryByText(/Nadie la atendió/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Pedir de nuevo' })).toBeNull();
    // Ya no pregunta por la solicitud.
    const preguntas = llamadas(m, 'solicitud').length;
    await avanzar(60_000);
    expect(llamadas(m, 'solicitud')).toHaveLength(preguntas);
    const entradas = llamadas(m, 'entrar').length;
    await m.u.click(screen.getByRole('button', { name: 'Entrar' }));
    expect(await screen.findByRole('heading', { name: 'Estás en la mesa 7' })).toBeInTheDocument();
    // `entrar` con el código que el teléfono ya tenía, una sola vez.
    const nuevas = llamadas(m, 'entrar').slice(entradas);
    expect(nuevas).toHaveLength(1);
    expect(nuevas[0]!.argumentos[0]).toBe(CODIGO_SEMILLA);
    expect(m.entrada.llamadas.filter((l) => l.metodo === 'pedirEntrada')).toHaveLength(1);
  });

  // @ac AC-33.11
  it('«Entrar» sigue las reglas de un escaneo normal: si la mesa nueva pide nombre, lo pide', async () => {
    const m = await pedirEntrada();
    m.entrada.liberarMesa();
    m.entrada.exigirSolicitud('fuera_de_horario');
    await avanzar(5000);
    await screen.findByRole('heading', { name: 'La mesa ya está libre' });
    await m.u.click(screen.getByRole('button', { name: 'Entrar' }));
    expect(await screen.findByRole('heading', { name: 'Ahora estamos fuera de horario' })).toBeInTheDocument();
  });

  // @ac AC-33.11
  it('la pantalla misma sólo deja salir un «Entrar» aunque lleguen dos toques antes de volver a pintarse', () => {
    const onEntrar = vi.fn();
    const solicitud = { estado: 'vencida', cierre: 'mesa_liberada', motivo: 'rojo', alias: 'Luis', mesa_numero: 7, restaurante_nombre: 'La Ceiba', restaurante_slug: 'la-ceiba', vence_en: '2026-12-17T21:10:00Z' } as const;
    render(<PantallaSolicitud solicitud={solicitud} onVerMenu={() => undefined} onPedirDeNuevo={() => undefined} onEntrar={onEntrar} />);
    const boton = screen.getByRole('button', { name: 'Entrar' });
    act(() => {
      boton.click();
      boton.click();
    });
    expect(onEntrar).toHaveBeenCalledTimes(1);
  });

  // @ac AC-33.11
  it('«Entrar» no sale dos veces con un doble toque (de punta a punta)', async () => {
    const m = await pedirEntrada();
    m.entrada.liberarMesa();
    await avanzar(5000);
    await screen.findByRole('heading', { name: 'La mesa ya está libre' });
    const entradas = llamadas(m, 'entrar').length;
    const soltar = m.entrada.retener('entrar');
    const boton = screen.getByRole('button', { name: 'Entrar' });
    act(() => {
      boton.click();
      boton.click();
    });
    soltar();
    expect(await screen.findByRole('heading', { name: 'Estás en la mesa 7' })).toBeInTheDocument();
    expect(llamadas(m, 'entrar').slice(entradas)).toHaveLength(1);
  });

  it('si el servidor ya no la conoce (404) se trata como vencida', async () => {
    const m = await pedirEntrada();
    m.entrada.fallarUnaVez('solicitud', errorSimulado(404, 'SOLICITUD_NO_ENCONTRADA', 'No encontramos esta solicitud.'));
    await avanzar(5000);
    await screen.findByRole('heading', { name: 'Tu solicitud venció' });
  });

  it('sin red avisa sin tapar la espera y sigue intentando', async () => {
    const m = await pedirEntrada();
    m.entrada.fallarUnaVez('solicitud', errorSimulado(0, 'SIN_RED', 'Sin conexión.'));
    await avanzar(5000);
    expect(await screen.findByText('Sin conexión. Seguimos intentando.')).toBeInTheDocument();
    await avanzar(30_000);
    await waitFor(() => expect(screen.queryByText('Sin conexión. Seguimos intentando.')).toBeNull());
  });

  // @ac AC-33.2
  // F3-4: el sondeo de 5 s sólo corre mientras la página se ve.
  it('con la pestaña oculta no pregunta; al volver a verse pregunta enseguida y entra si la aprobaron', async () => {
    const m = await pedirEntrada();
    await avanzar(5000);
    verse('hidden');
    const antes = llamadas(m, 'solicitud').length;
    m.entrada.responderSolicitud('aprobada');
    await avanzar(10 * 60_000);
    expect(llamadas(m, 'solicitud')).toHaveLength(antes);
    expect(screen.getByRole('heading', { name: 'Esperando a tu mesero' })).toBeInTheDocument();
    verse('visible');
    await avanzar(10);
    expect(await screen.findByRole('heading', { name: 'Estás en la mesa 7' })).toBeInTheDocument();
    expect(llamadas(m, 'solicitud').length).toBeGreaterThan(antes);
  });
});

describe('rechazos al entrar', () => {
  async function rechazadaCon(error: ErrorApi) {
    const m = await montarMesa(RUTA, { esperarMesa: false, entrada: { errores: { entrar: error } } });
    return m;
  }
  const detalles = { restaurante: { nombre: 'La Ceiba', slug: 'la-ceiba' } };

  const otraMesa = (numero = 7, restaurante = 'La Ceiba', slug = 'la-ceiba') => new ErrorApi(409, 'YA_EN_OTRA_MESA', `Ya estás en la mesa ${numero} de ${restaurante}.`, { mesa_numero: numero, restaurante: { nombre: restaurante, slug } }, 'req', null);

  // @ac AC-34.1
  it('escanear otra mesa estando en una: «Ya estás en la mesa 7 de La Ceiba» y cómo volver (sin código, por el historial)', async () => {
    vi.spyOn(window.history, 'length', 'get').mockReturnValue(3);
    const atras = vi.spyOn(window.history, 'back').mockImplementation(() => undefined);
    const m = await rechazadaCon(otraMesa());
    expect(await screen.findByRole('heading', { name: 'Ya estás en la mesa 7 de La Ceiba' })).toBeInTheDocument();
    // Un servidor viejo no manda el código de la mesa: «Seguir en la mesa 7» regresa por el historial, si lo hay.
    await m.u.click(screen.getByRole('button', { name: 'Seguir en la mesa 7' }));
    expect(atras).toHaveBeenCalledTimes(1);
  });

  // @ac AC-34.2
  // Con la cuenta cerrada sin pagar el servidor sigue contestando el mismo 409: el teléfono no decide nada distinto, así que
  // esta prueba sólo ve que otro restaurante y otro número se pintan igual. La cobertura real de AC-34.2 es la del backend
  // (`test_con_la_cuenta_cerrada_sin_pagar_sigue_el_aviso`).
  it('otra mesa de otro restaurante se pinta con sus propios datos', async () => {
    await rechazadaCon(otraMesa(12, 'Otra Casa', 'otra-casa'));
    expect(await screen.findByRole('heading', { name: 'Ya estás en la mesa 12 de Otra Casa' })).toBeInTheDocument();
  });

  // @ac AC-34.5
  it('no se presenta como control de seguridad: ningún texto habla de seguridad, protección o bloqueo', async () => {
    const error = new ErrorApi(409, 'YA_EN_OTRA_MESA', 'Ya estás en la mesa 7 de La Ceiba.', { mesa_numero: 7, restaurante: { nombre: 'La Ceiba', slug: 'la-ceiba' } }, 'req', null);
    await rechazadaCon(error);
    await screen.findByRole('heading', { name: 'Ya estás en la mesa 7 de La Ceiba' });
    expect(document.body.textContent ?? '').not.toMatch(PROHIBIDO);
  });

  // @ac AC-34.5
  it('tampoco la nota de «Salir de la mesa» en los ajustes habla de seguridad', async () => {
    const m = await montarMesa(`${RUTA}/menu`);
    const hoja = await abrirMiOrden(m.u);
    await m.u.click(within(hoja).getByRole('button', { name: 'Mis ajustes' }));
    const ajustes = await screen.findByRole('dialog', { name: 'Mis ajustes' });
    expect(within(ajustes).getByText(/Sueltas tu lugar/)).toBeInTheDocument();
    expect(ajustes.textContent ?? '').not.toMatch(PROHIBIDO);
  });

  // @ac AC-34.3
  it('cuando el pago queda validado (o la mesa se libera) y se vuelve a escanear, entra normal', async () => {
    const m = await montarMesa(RUTA, { esperarMesa: false, entrada: { errores: {} } });
    await m.vista.unmount();
    const bloqueada = await montarMesa(RUTA, { esperarMesa: false, entrada: { errores: { entrar: otraMesa() } } });
    await screen.findByRole('heading', { name: 'Ya estás en la mesa 7 de La Ceiba' });
    bloqueada.vista.unmount();
    // El servidor ya lo suelta: el mismo teléfono escanea otra vez y entra.
    await montarMesa(RUTA, { sims: { entrada: m.entrada, orden: m.orden } });
    expect(await screen.findByRole('heading', { name: 'Estás en la mesa 7' })).toBeInTheDocument();
  });

  // @ac AC-38.2
  it('fuera de horario sin solicitud: «Ahora estamos cerrados» con el menú visible', async () => {
    const m = await rechazadaCon(new ErrorApi(403, 'RESTAURANTE_CERRADO', 'Ahora estamos cerrados. Puedes ver el menú.', detalles, 'req', null));
    expect(await screen.findByRole('heading', { name: 'Ahora estamos cerrados' })).toBeInTheDocument();
    await m.u.click(screen.getByRole('button', { name: 'Ver el menú' }));
    expect((await screen.findAllByText('Guacamole de la casa')).length).toBeGreaterThan(0);
  });

  // @ac AC-29.5
  it('«Esta mesa está cerrando su cuenta»: manda a hablar con el mesero y deja ver el menú', async () => {
    await rechazadaCon(new ErrorApi(409, 'MESA_CERRANDO_CUENTA', 'Esta mesa está cerrando su cuenta; habla con tu mesero.', detalles, 'req', null));
    expect(await screen.findByRole('heading', { name: 'Esta mesa está cerrando su cuenta' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ver el menú' })).toBeInTheDocument();
  });

  // @ac AC-33.4
  it('«Esta mesa está ocupada» con el tope de solicitudes', async () => {
    await rechazadaCon(new ErrorApi(409, 'MESA_OCUPADA', 'Esta mesa está ocupada; habla con tu mesero.', detalles, 'req', null));
    expect(await screen.findByRole('heading', { name: 'Esta mesa está ocupada' })).toBeInTheDocument();
  });
});

describe('salir de la mesa', () => {
  async function conAjustes() {
    const m = await montarMesa(`${RUTA}/menu`);
    const hoja = await abrirMiOrden(m.u);
    await m.u.click(within(hoja).getByRole('button', { name: 'Mis ajustes' }));
    const ajustes = await screen.findByRole('dialog', { name: 'Mis ajustes' });
    return { ...m, ajustes };
  }

  // @ac AC-34.4
  it('sin cargos pendientes, «Salir de la mesa» suelta el lugar y lo dice', async () => {
    const { u, ajustes, entrada } = await conAjustes();
    await u.click(within(ajustes).getByRole('button', { name: 'Salir de la mesa' }));
    await u.click(within(ajustes).getByRole('button', { name: 'Sí, salir de la mesa' }));
    expect(await screen.findByRole('heading', { name: 'Saliste de la mesa' })).toBeInTheDocument();
    expect(entrada.llamadas.filter((l) => l.metodo === 'salir')).toHaveLength(1);
    // La línea ya no escucha: nadie sigue preguntando por una mesa que ya no es suya.
    const lecturas = entrada.llamadas.filter((l) => l.metodo === 'estado').length;
    await avanzar(10 * 60_000);
    expect(entrada.llamadas.filter((l) => l.metodo === 'estado')).toHaveLength(lecturas);
  });

  // @ac AC-34.4
  it('con consumo por pagar el servidor dice no: se ve su mensaje con el nombre del restaurante y sigue en la mesa', async () => {
    const { u, ajustes, entrada } = await conAjustes();
    entrada.conCargosPorPagar('Tienes consumo por pagar; habla con La Ceiba.');
    await u.click(within(ajustes).getByRole('button', { name: 'Salir de la mesa' }));
    await u.click(within(ajustes).getByRole('button', { name: 'Sí, salir de la mesa' }));
    expect(await within(ajustes).findByRole('alert')).toHaveTextContent('habla con La Ceiba');
    expect(screen.queryByRole('heading', { name: 'Saliste de la mesa' })).toBeNull();
  });

  // @ac AC-34.4
  it('con platillos por servir el mensaje es el del servidor («platillos por servir»)', async () => {
    const { u, ajustes, entrada } = await conAjustes();
    entrada.conCargosPorPagar('Tienes platillos por servir; habla con La Ceiba.');
    await u.click(within(ajustes).getByRole('button', { name: 'Salir de la mesa' }));
    await u.click(within(ajustes).getByRole('button', { name: 'Sí, salir de la mesa' }));
    expect(await within(ajustes).findByRole('alert')).toHaveTextContent('platillos por servir; habla con La Ceiba');
  });

  it('«Cancelar» tras pedir confirmar no manda nada', async () => {
    const { u, ajustes, entrada } = await conAjustes();
    await u.click(within(ajustes).getByRole('button', { name: 'Salir de la mesa' }));
    await u.click(within(ajustes).getByRole('button', { name: 'Cancelar' }));
    expect(entrada.llamadas.filter((l) => l.metodo === 'salir')).toHaveLength(0);
  });
});
