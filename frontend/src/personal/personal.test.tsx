import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi, ESTADO_SIN_RED } from '../compartido/http';
import { PIN_SIMULADO } from '../mocks/servicioOpSimulado';
import { avanzar, entrarConPin, montar, ocultar, screen } from './utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
});
afterEach(() => vi.useRealTimers());

const tarjeta = (numero: number) => screen.getByRole('button', { name: new RegExp(`^Mesa ${numero},`) });

describe('entrada con PIN', () => {
  // @ac AC-26.1
  it('sin cookie muestra los nombres del personal activo y pide un PIN de 4 a 6 dígitos', async () => {
    const { u } = await montar({ autenticado: false, esperarMesas: false });
    expect(await screen.findByRole('heading', { name: '¿Quién eres?' })).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Entrar como Luis Ortega' }));
    expect(screen.getByText('Teclea tu PIN de 4 a 6 dígitos.')).toBeInTheDocument();
    const entrar = screen.getByRole('button', { name: 'Entrar' });
    for (const d of '123') await u.click(screen.getByRole('button', { name: d }));
    expect(entrar).toBeDisabled();
    await u.click(screen.getByRole('button', { name: '4' }));
    expect(entrar).toBeEnabled();
    // Más de 6 dígitos no caben.
    for (const d of '56789') await u.click(screen.getByRole('button', { name: d }));
    expect(screen.getByRole('img', { name: '6 dígitos tecleados' })).toBeInTheDocument();
  });

  // @ac AC-26.1
  it('un PIN equivocado da un mensaje uniforme y se borra; el correcto lleva a las mesas, sin guardar el PIN', async () => {
    const { u, op } = await montar({ autenticado: false, esperarMesas: false });
    await entrarConPin(u, 'Luis Ortega', '9999');
    expect(await screen.findByRole('alert')).toHaveTextContent('PIN incorrecto');
    expect(screen.getByRole('img', { name: '0 dígitos tecleados' })).toBeInTheDocument();
    for (const d of PIN_SIMULADO) await u.click(screen.getByRole('button', { name: d }));
    await u.click(screen.getByRole('button', { name: 'Entrar' }));
    expect(await screen.findByRole('heading', { name: 'Mesas' })).toBeInTheDocument();
    expect(JSON.stringify({ ...window.localStorage })).not.toContain(PIN_SIMULADO);
    expect(JSON.stringify({ ...window.sessionStorage })).not.toContain(PIN_SIMULADO);
    expect(op.cuantas('entrar')).toBe(2);
  });

  it('un 429 dice cuánto esperar y sin red conserva el PIN tecleado', async () => {
    const { u, op } = await montar({ autenticado: false, esperarMesas: false });
    op.fallarSiguiente('entrar', new ErrorApi(429, 'DEMASIADOS_INTENTOS', 'x', {}, null, 30));
    await entrarConPin(u, 'Luis Ortega');
    expect(await screen.findByRole('alert')).toHaveTextContent('Espera 30 s');
    op.fallarSiguiente('entrar', new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'x'));
    for (const d of '1234') await u.click(screen.getByRole('button', { name: d }));
    await u.click(screen.getByRole('button', { name: 'Entrar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Sin conexión');
    expect(screen.getByRole('img', { name: '4 dígitos tecleados' })).toBeInTheDocument();
  });

  it('un restaurante que no existe lo dice y deja reintentar', async () => {
    await montar({ autenticado: false, esperarMesas: false, ruta: '/staff/otro-lugar' });
    expect(await screen.findByText(/No encontramos este restaurante/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Volver a intentar' })).toBeInTheDocument();
  });

  it('una cookie que deja de valer manda a la entrada; cambiar de persona y salir también', async () => {
    const { op, u } = await montar();
    op.vencerSesion();
    op.crearComanda(3);
    expect(await screen.findByRole('heading', { name: '¿Quién eres?' })).toBeInTheDocument();
    await entrarConPin(u, 'Luis Ortega');
    await screen.findByRole('heading', { name: 'Mesas' });
    await u.click(screen.getByRole('button', { name: 'Cambiar de persona' }));
    expect(await screen.findByRole('heading', { name: '¿Quién eres?' })).toBeInTheDocument();
    await entrarConPin(u, 'Valeria Ruiz');
    await screen.findByRole('heading', { name: 'Mesas' });
    await u.click(screen.getByRole('button', { name: 'Salir' }));
    expect(await screen.findByRole('heading', { name: '¿Quién eres?' })).toBeInTheDocument();
    expect(op.cuantas('salir')).toBe(1);
  });

  it('la línea que cierra por baja o cambio de PIN vuelve a la entrada con el motivo', async () => {
    const { op } = await montar();
    await avanzar(10);
    op.linea.terminar('persona_inactiva');
    expect(await screen.findByRole('heading', { name: '¿Quién eres?' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Tu cuenta se dio de baja');
  });
});

describe('lista de mesas', () => {
  // @ac AC-28.1
  it('pinta cada mesa con su estado y el tiempo desde la comanda, calculado en el teléfono', async () => {
    const { op } = await montar();
    expect(tarjeta(1)).toHaveAttribute('data-estado', 'libre');
    expect(tarjeta(2)).toHaveAttribute('data-estado', 'armando');
    expect(tarjeta(2)).toHaveTextContent('1 listos');
    op.crearComanda(3, undefined, 4);
    const lista = await screen.findByRole('button', { name: 'Mesa 3, Comanda lista' });
    expect(lista).toHaveAttribute('data-estado', 'lista');
    await avanzar(30_000);
    expect(lista).toHaveTextContent('Hace 4 min');
    await avanzar(60_000);
    expect(tarjeta(3)).toHaveTextContent('Hace 5 min');
    await op.servicio.atenderComanda(op.comandas[0]!.id);
    expect(await screen.findByRole('button', { name: 'Mesa 3, Atendida' })).toHaveAttribute('data-estado', 'atendida');
  });

  // @ac AC-12.2
  // @ac AC-13.2
  it('una comanda nueva suena y resalta su tarjeta 10 s; lo que ya estaba al entrar no suena', async () => {
    const { op, alerta } = await montar();
    expect(alerta.sonar).not.toHaveBeenCalled();
    op.crearComanda(2);
    const t = await screen.findByRole('button', { name: 'Mesa 2, Comanda lista' });
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
    expect(t).toHaveAttribute('data-resaltada', 'true');
    await avanzar(9_000);
    expect(tarjeta(2)).toHaveAttribute('data-resaltada', 'true');
    await avanzar(1_500);
    expect(tarjeta(2)).not.toHaveAttribute('data-resaltada');
    // Una segunda lectura sin comandas nuevas no vuelve a sonar.
    op.crearLlamada(4);
    await screen.findByText('Mesa 4 llama');
    expect(alerta.sonar).toHaveBeenCalledTimes(2);
  });

  // @ac AC-13.2
  it('las llamadas van arriba de las mesas, con sonido y resaltado, y se atienden de un toque', async () => {
    const { op, alerta, u } = await montar();
    op.crearLlamada(2);
    const aviso = await screen.findByText('Mesa 2 llama');
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
    const llamadas = screen.getByRole('region', { name: 'Llamadas' });
    const mesas = screen.getByRole('region', { name: 'Mesas' });
    expect(llamadas.compareDocumentPosition(mesas) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(aviso.closest('[data-resaltada]')).not.toBeNull();
    await u.click(screen.getByRole('button', { name: 'Atender la llamada de la mesa 2' }));
    await vi.waitFor(() => expect(screen.queryByText('Mesa 2 llama')).not.toBeInTheDocument());
    expect(op.cuantas('atenderLlamada')).toBe(1);
  });
});

describe('cambios por aviso, sin sondeo (ADR-018)', () => {
  // @ac AC-13.4
  // @ac AC-28.3
  it('con la línea sana no pregunta por su cuenta y refleja cada cambio por aviso en menos de 5 s', async () => {
    const { op } = await montar();
    await avanzar(100);
    const lecturas = op.cuantas('mesas');
    await avanzar(30_000);
    expect(op.cuantas('mesas')).toBe(lecturas);
    op.crearComanda(2);
    await avanzar(1_000);
    expect(tarjeta(2)).toHaveAttribute('data-estado', 'lista');
    expect(op.cuantas('mesas')).toBe(lecturas + 1);
  });

  // @ac AC-28.3
  it('sólo si la línea falla pregunta cada 5 s (modo degradado)', async () => {
    const { op } = await montar({ linea: { modo: 'no_existe' } });
    await avanzar(12_000);
    const antes = op.cuantas('mesas');
    op.crearComanda(2);
    await avanzar(5_500);
    expect(tarjeta(2)).toHaveAttribute('data-estado', 'lista');
    await avanzar(10_000);
    expect(op.cuantas('mesas')).toBeGreaterThanOrEqual(antes + 3);
  });

  // @ac AC-28.3
  it('con la página oculta no hay línea ni peticiones y al volver se lee una vez', async () => {
    const { op } = await montar();
    await avanzar(100);
    expect(op.linea.abiertas()).toHaveLength(1);
    ocultar(true);
    await avanzar(60_000);
    expect(op.linea.abiertas()).toHaveLength(0);
    const lecturas = op.cuantas('mesas');
    await avanzar(60_000);
    expect(op.cuantas('mesas')).toBe(lecturas);
    op.crearComanda(3);
    ocultar(false);
    await avanzar(2_000);
    expect(op.cuantas('mesas')).toBe(lecturas + 1);
    expect(tarjeta(3)).toHaveAttribute('data-estado', 'lista');
    expect(op.linea.abiertas()).toHaveLength(1);
  });

  // @ac AC-13.5
  it('sin red muestra «sin conexión» conservando lo pintado, reintenta solo y la comanda pendiente sigue ahí', async () => {
    const { op } = await montar();
    op.crearComanda(2);
    await screen.findByRole('button', { name: 'Mesa 2, Comanda lista' });
    op.fallarSiguiente('mesas', new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'x'));
    op.crearLlamada(3);
    expect(await screen.findByText(/Sin conexión\. Reintentando/)).toBeInTheDocument();
    expect(tarjeta(2)).toHaveAttribute('data-estado', 'lista');
    await avanzar(6_000);
    await vi.waitFor(() => expect(screen.queryByText(/Sin conexión\. Reintentando/)).not.toBeInTheDocument());
    expect(screen.getByText('Mesa 3 llama')).toBeInTheDocument();
    expect(tarjeta(2)).toHaveAttribute('data-estado', 'lista');
  });

  it('un error del servidor lo dice con otras palabras y vuelve a la normalidad', async () => {
    const { op } = await montar();
    op.fallarSiguiente('comandas', new ErrorApi(503, 'SERVICIO_OCUPADO', 'x'));
    op.crearComanda(2);
    expect(await screen.findByText(/El servidor no responde/)).toBeInTheDocument();
    await avanzar(6_000);
    await vi.waitFor(() => expect(screen.queryByText(/El servidor no responde/)).not.toBeInTheDocument());
  });
});

describe('detalle de mesa', () => {
  // @ac AC-13.3
  it('la comanda va por comensal con Atender y luego Servida', async () => {
    const { op, u } = await montar();
    op.crearComanda(3, [{ nombre: 'Cochinita pibil', cantidad: 2, notas: 'sin chile' }]);
    await u.click(await screen.findByRole('button', { name: 'Mesa 3, Comanda lista' }));
    expect(await screen.findByRole('heading', { name: 'Mesa 3' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Ana/ })).toBeInTheDocument();
    expect(screen.getByText(/2 × Cochinita pibil/)).toBeInTheDocument();
    expect(screen.getByText(/sin chile/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Servida' })).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Atender' }));
    expect(await screen.findByRole('button', { name: 'Servida' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Atender' })).not.toBeInTheDocument();
    expect(screen.getByText(/atendió Luis Ortega/)).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Servida' }));
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Servida' })).not.toBeInTheDocument());
    expect(op.comandas[0]!.estado).toBe('servida');
    await u.click(screen.getByRole('button', { name: '← Mesas' }));
    expect(await screen.findByRole('button', { name: 'Mesa 3, Armando' })).toBeInTheDocument();
  });

  it('un 409 al atender recarga la mesa y avisa, sin perder la comanda', async () => {
    const { op, u } = await montar();
    op.crearComanda(3);
    await u.click(await screen.findByRole('button', { name: 'Mesa 3, Comanda lista' }));
    await screen.findByRole('heading', { name: 'Mesa 3' });
    // Otro mesero la atendió un instante antes de que llegara su aviso: el servidor responde 409.
    op.fallarSiguiente('atenderComanda', new ErrorApi(409, 'COMANDA_YA_ATENDIDA', 'x'));
    await u.click(screen.getByRole('button', { name: 'Atender' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('cambió mientras lo veías');
    expect(op.cuantas('mesa')).toBeGreaterThanOrEqual(2);
    expect(screen.getByLabelText('Comanda 1')).toBeInTheDocument();
  });

  it('el detalle se actualiza solo cuando llega otra comanda de la misma mesa', async () => {
    const { op, u } = await montar();
    op.crearComanda(3);
    await u.click(await screen.findByRole('button', { name: 'Mesa 3, Comanda lista' }));
    await screen.findByRole('heading', { name: 'Mesa 3' });
    op.crearComanda(3, [{ nombre: 'Flan de cajeta', cantidad: 1 }]);
    expect(await screen.findByText(/1 × Flan de cajeta/)).toBeInTheDocument();
    expect(screen.getByLabelText('Comanda 2')).toBeInTheDocument();
  });

  it('una mesa que ya no existe lo dice y deja volver', async () => {
    const { u } = await montar({ ruta: '/staff/la-ceiba/mesa/00000000-0000-4000-8000-000000000999', esperarMesas: false });
    expect(await screen.findByText('Esta mesa ya no existe.')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: '← Mesas' }));
    expect(await screen.findByRole('heading', { name: 'Mesas' })).toBeInTheDocument();
  });
});

describe('agotado', () => {
  // @ac AC-27.1
  it('busca un platillo y lo marca agotado con un interruptor; el servidor lo registra', async () => {
    const { op, u } = await montar();
    await u.click(screen.getByRole('button', { name: 'Agotado' }));
    const hoja = await screen.findByRole('dialog');
    await u.type(screen.getByRole('searchbox', { name: 'Buscar platillo' }), 'poz');
    await avanzar(400);
    const interruptor = await screen.findByRole('switch', { name: 'Pozole rojo: agotado' });
    expect(screen.queryByRole('switch', { name: /Flan/ })).not.toBeInTheDocument();
    expect(interruptor).toHaveAttribute('aria-checked', 'false');
    await u.click(interruptor);
    expect(interruptor).toHaveAttribute('aria-checked', 'true');
    await vi.waitFor(() => expect(op.platillos[1]!.disponible).toBe(false));
    expect(op.cuantas('marcarDisponible')).toBe(1);
    expect(hoja).toHaveTextContent('Lo marcó Luis Ortega');
    await u.click(interruptor);
    await vi.waitFor(() => expect(op.platillos[1]!.disponible).toBe(true));
  });

  // @ac AC-27.1
  it('si falla vuelve el interruptor y avisa', async () => {
    const { op, u } = await montar();
    await u.click(screen.getByRole('button', { name: 'Agotado' }));
    await avanzar(400);
    const interruptor = await screen.findByRole('switch', { name: 'Cochinita pibil: agotado' });
    op.fallarSiguiente('marcarDisponible', new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'x'));
    await u.click(interruptor);
    expect(await screen.findByRole('alert')).toHaveTextContent('Sin conexión');
    expect(interruptor).toHaveAttribute('aria-checked', 'false');
    expect(op.platillos[0]!.disponible).toBe(true);
  });
});

describe('capitán', () => {
  // @ac AC-26.4
  // @ac AC-39.3
  it('el capitán ve la pestaña Turno y las mismas mesas; el mesero no la ve', async () => {
    const mesero = await montar({ rol: 'mesero' });
    expect(screen.getByRole('button', { name: 'Mesa 1, Libre' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Turno' })).not.toBeInTheDocument();
    expect(screen.queryByText('Capitán')).not.toBeInTheDocument();
    expect(mesero.op.cuantas('resumen')).toBe(0);
  });

  // @ac AC-26.4
  // @ac AC-39.3
  it('Turno muestra el resumen del turno y lo vuelve a pedir con cada cambio', async () => {
    const { op, u } = await montar({ rol: 'capitan' });
    expect(screen.getByRole('button', { name: 'Mesa 1, Libre' })).toBeInTheDocument();
    expect(screen.getByText('Capitán')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Turno' }));
    expect(await screen.findByRole('heading', { name: 'Turno de hoy' })).toBeInTheDocument();
    expect(await screen.findByText('Atención media')).toBeInTheDocument();
    const antes = op.cuantas('resumen');
    op.crearComanda(2);
    await vi.waitFor(() => expect(op.cuantas('resumen')).toBeGreaterThan(antes));
    await u.click(screen.getByRole('button', { name: 'Mesas' }));
    expect(await screen.findByRole('button', { name: 'Mesa 1, Libre' })).toBeInTheDocument();
  });
});
