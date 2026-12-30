import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ENFRIAMIENTO_TRAS_CAMBIO_MS } from '../compartido/componentes';
import { ErrorApi, ESTADO_SIN_RED } from '../compartido/http';
import { PIN_SIMULADO, SLUG_SIMULADO } from '../mocks/servicioOpSimulado';
import { waitFor } from '@testing-library/react';
import { hayEntradaVigente } from './entradaEnEsteTelefono';
import { avanzar, entrarConPin, montar, ocultar, screen } from './utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
});
afterEach(() => vi.useRealTimers());

/** El botón «Mesa N, fase» de una tarjeta, y la tarjeta entera (con lo que acompaña a la fase). */
const botonDeMesa = (numero: number) => screen.getByRole('button', { name: new RegExp(`^Mesa ${numero},`) });
const tarjeta = (numero: number) => botonDeMesa(numero).closest<HTMLElement>('[data-estado]')!;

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
    // La marca de T-4.69 se mira por su forma, no buscando el PIN en ella: su hora en milisegundos puede traer esas cifras.
    const { 'carta:personal:v1': marca, ...resto } = { ...window.localStorage } as Record<string, string>;
    expect(JSON.parse(marca!)).toEqual({ slug: SLUG_SIMULADO, desde: expect.any(Number) });
    expect(hayEntradaVigente(SLUG_SIMULADO)).toBe(true); // y `desde` es la hora de ahora, no otro número
    expect(JSON.stringify([resto, { ...window.sessionStorage }])).not.toContain(PIN_SIMULADO);
    expect(op.cuantas('entrar')).toBe(2);
  });

  // T-4.11 (ronda de revisión): «Atender» y «Servida» son el mismo botón en el mismo sitio.
  it('un toque justo después de Atender no marca la comanda Servida; uno pasado el enfriamiento sí; el cambio se anuncia', async () => {
    const { op, u } = await montar();
    op.crearComanda(3, [{ nombre: 'Cochinita pibil', cantidad: 2 }]);
    await u.click(await screen.findByRole('button', { name: /^Mesa 3, Comanda lista(\s·\s\d+\smin)?$/ }));
    await screen.findByRole('heading', { name: 'Mesa 3' });
    // Mientras el servidor contesta el botón no se deshabilita: sigue siendo el elemento con el foco.
    const soltar = op.retener('atenderComanda');
    const atender = screen.getByRole('button', { name: 'Atender' });
    atender.focus();
    await u.click(atender);
    await waitFor(() => expect(atender).toHaveAttribute('aria-busy', 'true'));
    expect(atender).not.toBeDisabled();
    expect(atender).toHaveAttribute('aria-disabled', 'true');
    expect(document.activeElement).toBe(atender);
    soltar();
    const servida = await screen.findByRole('button', { name: 'Servida' });
    expect(servida).not.toBeDisabled();
    expect(screen.getByText('Comanda 1: En cocina', { selector: '[role="status"]' })).toBeInTheDocument();
    await u.click(servida); // doble toque
    expect(op.comandas[0]!.estado).toBe('atendida');
    await avanzar(ENFRIAMIENTO_TRAS_CAMBIO_MS + 1);
    await u.click(screen.getByRole('button', { name: 'Servida' }));
    await vi.waitFor(() => expect(op.comandas[0]!.estado).toBe('servida'));
  });

  // T-4.11: la sacudida acompaña al error, nunca lo sustituye (regla 21): el texto en rojo y el rol de alerta bastan sin movimiento.
  it('un PIN equivocado sacude los puntos y, además, lo dice con texto', async () => {
    const { u } = await montar({ autenticado: false, esperarMesas: false });
    const puntos = () => screen.getByRole('img', { name: /dígitos tecleados/ }).parentElement!;
    await entrarConPin(u, 'Luis Ortega', '9999');
    expect(await screen.findByRole('alert')).toHaveTextContent('PIN incorrecto. Revísalo e inténtalo de nuevo.');
    expect(puntos().className).toMatch(/sacude/);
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

  // @ac AC-41.13
  it('la línea que cierra con sesion_revocada dice que la sesión terminó y pide el PIN otra vez', async () => {
    const { op } = await montar();
    await avanzar(10);
    op.linea.terminar('sesion_revocada');
    expect(await screen.findByRole('heading', { name: '¿Quién eres?' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Tu sesión terminó. Escribe tu PIN otra vez.');
    expect(screen.queryByText(/Tu PIN o tu rol/)).toBeNull();
  });

  // @ac AC-41.13
  it('un 401 SESION_REVOCADA al leer las mesas pinta el texto nuevo y vuelve a pedir el PIN', async () => {
    const { op } = await montar();
    await avanzar(10);
    op.fallarSiguiente('mesas', new ErrorApi(401, 'SESION_REVOCADA', 'x'));
    op.linea.avisar('W/"nuevo"');
    expect(await screen.findByRole('heading', { name: '¿Quién eres?' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Tu sesión terminó. Escribe tu PIN otra vez.');
    expect(screen.queryByText(/Tu PIN o tu rol/)).toBeNull();
  });

  // @ac AC-41.13
  it('un 401 SESION_REVOCADA en una acción del detalle pinta el texto nuevo y vuelve a pedir el PIN', async () => {
    const { op, u } = await montar();
    op.crearComanda(3);
    await u.click(await screen.findByRole('button', { name: /^Mesa 3, Comanda lista(\s·\s\d+\smin)?$/ }));
    await screen.findByRole('heading', { name: 'Mesa 3' });
    op.fallarSiguiente('atenderComanda', new ErrorApi(401, 'SESION_REVOCADA', 'x'));
    await u.click(screen.getByRole('button', { name: 'Atender' }));
    expect(await screen.findByRole('heading', { name: '¿Quién eres?' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Tu sesión terminó. Escribe tu PIN otra vez.');
  });

  it('un 401 con otro código vuelve al PIN sin texto de sesión', async () => {
    const { op } = await montar();
    await avanzar(10);
    op.fallarSiguiente('mesas', new ErrorApi(401, 'NO_AUTENTICADO', 'x'));
    op.linea.avisar('W/"nuevo"');
    expect(await screen.findByRole('heading', { name: '¿Quién eres?' })).toBeInTheDocument();
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('lista de mesas', () => {
  // @ac AC-28.1
  it('pinta cada mesa con su estado y el tiempo desde la comanda, calculado en el teléfono', async () => {
    const { op } = await montar();
    expect(tarjeta(1)).toHaveAttribute('data-estado', 'libre');
    expect(tarjeta(2)).toHaveAttribute('data-estado', 'armando');
    expect(tarjeta(2)).toHaveTextContent('Ordenando · 1 de 2 listos');
    op.crearComanda(3, undefined, 4);
    const lista = (await screen.findByRole('button', { name: /^Mesa 3, Comanda lista(\s·\s\d+\smin)?$/ })).closest<HTMLElement>('[data-estado]')!;
    expect(lista).toHaveAttribute('data-estado', 'lista');
    await avanzar(30_000);
    expect(lista).toHaveTextContent('Comanda lista · 4 min');
    await avanzar(60_000);
    expect(tarjeta(3)).toHaveTextContent('Comanda lista · 5 min');
    await op.servicio.atenderComanda(op.comandas[0]!.id);
    expect((await screen.findByRole('button', { name: /^Mesa 3, En cocina(\s·\s\d+\smin)?$/ })).closest('[data-estado]')).toHaveAttribute('data-estado', 'en_cocina');
  });

  // @ac AC-12.2
  // @ac AC-13.2
  it('una comanda nueva suena y resalta su tarjeta 10 s; lo que ya estaba al entrar no suena', async () => {
    const { op, alerta } = await montar();
    expect(alerta.sonar).not.toHaveBeenCalled();
    op.crearComanda(2);
    const t = (await screen.findByRole('button', { name: /^Mesa 2, Comanda lista(\s·\s\d+\smin)?$/ })).closest<HTMLElement>('[data-estado]')!;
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
    await screen.findByRole('button', { name: /^Mesa 2, Comanda lista(\s·\s\d+\smin)?$/ });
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
    await u.click(await screen.findByRole('button', { name: /^Mesa 3, Comanda lista(\s·\s\d+\smin)?$/ }));
    expect(await screen.findByRole('heading', { name: 'Mesa 3' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Ana/ })).toBeInTheDocument();
    expect(screen.getByText(/2 × Cochinita pibil/)).toBeInTheDocument();
    expect(screen.getByText(/sin chile/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Servida' })).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Atender' }));
    expect(await screen.findByRole('button', { name: 'Servida' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Atender' })).not.toBeInTheDocument();
    expect(screen.getByText(/atendió Luis Ortega/)).toBeInTheDocument();
    await avanzar(ENFRIAMIENTO_TRAS_CAMBIO_MS + 1);
    await u.click(screen.getByRole('button', { name: 'Servida' }));
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Servida' })).not.toBeInTheDocument());
    expect(op.comandas[0]!.estado).toBe('servida');
    await u.click(screen.getByRole('button', { name: '← Mesas' }));
    expect(await screen.findByRole('button', { name: /^Mesa 3, Atendida(\s·\s\d+\smin)?$/ })).toBeInTheDocument();
  });

  it('un 409 al atender recarga la mesa y avisa, sin perder la comanda', async () => {
    const { op, u } = await montar();
    op.crearComanda(3);
    await u.click(await screen.findByRole('button', { name: /^Mesa 3, Comanda lista(\s·\s\d+\smin)?$/ }));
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
    await u.click(await screen.findByRole('button', { name: /^Mesa 3, Comanda lista(\s·\s\d+\smin)?$/ }));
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
  it('si no quedó vuelve el interruptor y avisa', async () => {
    const { op, u } = await montar();
    await u.click(screen.getByRole('button', { name: 'Agotado' }));
    await avanzar(400);
    const interruptor = await screen.findByRole('switch', { name: 'Cochinita pibil: agotado' });
    op.fallarSiguiente('marcarDisponible', new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'x'));
    await u.click(interruptor);
    expect(await screen.findByRole('alert')).toHaveTextContent('«Cochinita pibil» sigue disponible.');
    expect(interruptor).toHaveAttribute('aria-checked', 'false');
    expect(op.platillos[0]!.disponible).toBe(true);
  });
});

describe('capitán', () => {
  // @ac AC-26.4
  // @ac AC-39.3
  it('el capitán ve la pestaña Turno y las mismas mesas; el mesero no la ve', async () => {
    const mesero = await montar({ rol: 'mesero' });
    expect(screen.getByRole('button', { name: /^Mesa 1, Libre(\s·\s\d+\smin)?$/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Turno' })).not.toBeInTheDocument();
    expect(screen.queryByText('Capitán')).not.toBeInTheDocument();
    expect(mesero.op.cuantas('resumen')).toBe(0);
  });

  // @ac AC-26.4
  // @ac AC-39.3
  it('Turno muestra el resumen del turno y lo vuelve a pedir con cada cambio', async () => {
    const { op, u } = await montar({ rol: 'capitan' });
    expect(screen.getByRole('button', { name: /^Mesa 1, Libre(\s·\s\d+\smin)?$/ })).toBeInTheDocument();
    expect(screen.getByText('Capitán')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Turno' }));
    expect(await screen.findByRole('heading', { name: 'Turno de hoy' })).toBeInTheDocument();
    expect(await screen.findByText('Atención media')).toBeInTheDocument();
    const antes = op.cuantas('resumen');
    op.crearComanda(2);
    await vi.waitFor(() => expect(op.cuantas('resumen')).toBeGreaterThan(antes));
    await u.click(screen.getByRole('button', { name: 'Mesas' }));
    expect(await screen.findByRole('button', { name: /^Mesa 1, Libre(\s·\s\d+\smin)?$/ })).toBeInTheDocument();
  });
});

describe('ronda de revisión de la maestra', () => {
  // @ac AC-13.2
  it('B1: lo que ya estaba al entrar no suena; una comanda y una llamada nuevas suenan una vez cada una', async () => {
    const { op, alerta } = await montar({ sembrar: { comandas: [3], llamadas: [2] } });
    expect(screen.getByText('Mesa 2 llama')).toBeInTheDocument();
    expect(tarjeta(3)).toHaveAttribute('data-estado', 'lista');
    await avanzar(200);
    expect(alerta.sonar).not.toHaveBeenCalled();
    expect(tarjeta(3)).not.toHaveAttribute('data-resaltada');
    op.crearComanda(4);
    await screen.findByRole('button', { name: /^Mesa 4, Comanda lista(\s·\s\d+\smin)?$/ });
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
    op.crearLlamada(1);
    await screen.findByText('Mesa 1 llama');
    expect(alerta.sonar).toHaveBeenCalledTimes(2);
  });

  it('B2: al salir o cambiar de persona la línea se cierra y no quedan lecturas', async () => {
    const { op, u } = await montar();
    await avanzar(100);
    expect(op.linea.abiertas()).toHaveLength(1);
    await u.click(screen.getByRole('button', { name: 'Cambiar de persona' }));
    await screen.findByRole('heading', { name: '¿Quién eres?' });
    expect(op.linea.abiertas()).toHaveLength(0);
    let lecturas = op.cuantas('mesas');
    await avanzar(120_000);
    expect(op.cuantas('mesas')).toBe(lecturas);
    await entrarConPin(u, 'Valeria Ruiz');
    await screen.findByRole('heading', { name: 'Mesas' });
    await avanzar(100);
    expect(op.linea.abiertas()).toHaveLength(1);
    await u.click(screen.getByRole('button', { name: 'Salir' }));
    await screen.findByRole('heading', { name: '¿Quién eres?' });
    lecturas = op.cuantas('mesas');
    expect(op.linea.abiertas()).toHaveLength(0);
    await avanzar(120_000);
    expect(op.cuantas('mesas')).toBe(lecturas);
    expect(op.linea.abiertas()).toHaveLength(0);
  });

  it('B3: servir una comanda con otra abierta en la misma mesa relee el detalle abierto', async () => {
    const { op, u } = await montar();
    const a = op.crearComanda(3);
    op.crearComanda(3, [{ nombre: 'Flan de cajeta', cantidad: 1 }]);
    await u.click(await screen.findByRole('button', { name: /^Mesa 3, Comanda lista(\s·\s\d+\smin)?$/ }));
    await screen.findByRole('heading', { name: 'Mesa 3' });
    expect(screen.queryByText('En cocina')).not.toBeInTheDocument();
    await op.servicio.atenderComanda(a.id);
    await vi.waitFor(() => expect(screen.getAllByText('En cocina')).toHaveLength(1));
    await avanzar(500);
    const antes = op.cuantas('mesa');
    await op.servicio.servirComanda(a.id);
    await vi.waitFor(() => expect(op.cuantas('mesa')).toBeGreaterThan(antes));
    expect(await screen.findByText('Servida')).toBeInTheDocument();
  });

  it('C3: una acción deja una sola lectura del detalle, de mesas y de comandas', async () => {
    const { op, u } = await montar();
    op.crearComanda(3);
    await u.click(await screen.findByRole('button', { name: /^Mesa 3, Comanda lista(\s·\s\d+\smin)?$/ }));
    await screen.findByRole('heading', { name: 'Mesa 3' });
    await avanzar(1_500);
    const antes = { mesa: op.cuantas('mesa'), mesas: op.cuantas('mesas'), comandas: op.cuantas('comandas') };
    await u.click(screen.getByRole('button', { name: 'Atender' }));
    await screen.findByRole('button', { name: 'Servida' });
    await avanzar(1_500);
    expect(op.cuantas('mesa') - antes.mesa).toBe(1);
    expect(op.cuantas('mesas') - antes.mesas).toBe(1);
    expect(op.cuantas('comandas') - antes.comandas).toBe(1);
  });

  // @ac AC-28.3
  it('C1: el modo degradado cuenta sus lecturas cada 5 s exactos', async () => {
    const { op } = await montar({ linea: { modo: 'no_existe' } });
    await avanzar(12_000);
    // Se sincroniza con una lectura y se mide el siguiente intervalo.
    let n = op.cuantas('mesas');
    while (op.cuantas('mesas') === n) await avanzar(100);
    n = op.cuantas('mesas');
    await avanzar(4_800);
    expect(op.cuantas('mesas')).toBe(n);
    await avanzar(300);
    expect(op.cuantas('mesas')).toBe(n + 1);
  });

  it('C1: manda If-None-Match con el ETag de su última respuesta y un 304 no relee el detalle', async () => {
    const { op, u } = await montar();
    await avanzar(100);
    const etag = op.etagMesas();
    op.crearComanda(3);
    await screen.findByRole('button', { name: /^Mesa 3, Comanda lista(\s·\s\d+\smin)?$/ });
    const ultimas = (m: 'mesas' | 'comandas') => op.llamadas.filter((l) => l.metodo === m).map((l) => l.argumentos[0]);
    // La lectura que siguió al aviso mandó el ETag viejo, nunca el que anunció la línea.
    expect(ultimas('mesas').at(-1)).toBe(etag);
    expect(ultimas('mesas').at(-1)).not.toBe(op.etagMesas());
    expect(String(ultimas('comandas').at(-1))).toMatch(/^"c:/);
    expect(ultimas('comandas').at(-1)).not.toBe(`"c:${op.etagMesas().slice(3)}`);
    await u.click(screen.getByRole('button', { name: /^Mesa 3, Comanda lista(\s·\s\d+\smin)?$/ }));
    await screen.findByRole('heading', { name: 'Mesa 3' });
    await avanzar(500);
    const detalle = op.cuantas('mesa');
    // Sin cambios: ocultar y volver lee, el servidor contesta 304 y el detalle no se vuelve a pedir.
    ocultar(true);
    await avanzar(1_000);
    ocultar(false);
    await avanzar(2_000);
    expect(ultimas('mesas').at(-1)).toBe(op.etagMesas());
    expect(op.cuantas('mesa')).toBe(detalle);
  });

  it('C1: un 404 de /op/mesas lleva a la entrada, igual que un 401', async () => {
    const { op } = await montar();
    op.fallarSiguiente('mesas', new ErrorApi(404, 'NO_ENCONTRADO', 'x'));
    op.crearComanda(3);
    expect(await screen.findByRole('heading', { name: '¿Quién eres?' })).toBeInTheDocument();
  });

  // @ac AC-26.4
  it('C1: sin el permiso marcar_agotado no hay botón «Agotado»', async () => {
    await montar({ permisos: ['cerrar_cuenta_comensal'] });
    expect(screen.queryByRole('button', { name: 'Agotado' })).not.toBeInTheDocument();
  });

  // @ac AC-27.1
  it('C1: la búsqueda de agotado espera 250 ms y manda una sola petición por ráfaga de teclas', async () => {
    const { op, u } = await montar();
    await u.click(screen.getByRole('button', { name: 'Agotado' }));
    await avanzar(400);
    expect(op.cuantas('platillos')).toBe(1);
    await u.type(screen.getByRole('searchbox', { name: 'Buscar platillo' }), 'poz');
    await avanzar(200);
    expect(op.cuantas('platillos')).toBe(1);
    await avanzar(100);
    expect(op.cuantas('platillos')).toBe(2);
    expect(op.llamadas.filter((l) => l.metodo === 'platillos').at(-1)!.argumentos[0]).toBe('poz');
  });

  // @ac AC-28.1
  it('C1: las mesas salen ordenadas por número aunque el servidor las mande revueltas', async () => {
    const { op } = await montar();
    op.mesas.reverse();
    op.crearComanda(2);
    await screen.findByRole('button', { name: /^Mesa 2, Comanda lista(\s·\s\d+\smin)?$/ });
    const numeros = screen.getAllByRole('button', { name: /^Mesa \d,/ }).map((b) => Number(/^Mesa (\d),/.exec(b.getAttribute('aria-label')!)![1]));
    expect(numeros).toEqual([1, 2, 3, 4]);
  });

  it('C1: una llamada ya atendida no se lista ni suena', async () => {
    const { op, alerta } = await montar();
    const leer = op.servicio.comandas;
    op.servicio.comandas = async (etag) => {
      const r = await leer(etag);
      if (!r.sinCambios) r.datos.llamadas.push({ id: '00000000-0000-4000-8000-0c00000099', mesa_id: op.mesas[3]!.id, mesa_numero: 4, motivo: 'atencion', creada_en: new Date().toISOString(), atendida_en: new Date().toISOString() });
      return r;
    };
    op.crearComanda(2);
    await screen.findByRole('button', { name: /^Mesa 2, Comanda lista(\s·\s\d+\smin)?$/ });
    expect(screen.queryByText('Mesa 4 llama')).not.toBeInTheDocument();
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
  });
});

describe('useAhora', () => {
  // @ac AC-28.3
  it('se pausa con la página oculta y se reanuda al volver', async () => {
    const { renderHook } = await import('@testing-library/react');
    const { useAhora } = await import('./useAhora');
    const { unmount } = renderHook(() => useAhora());
    expect(vi.getTimerCount()).toBe(1);
    ocultar(true);
    expect(vi.getTimerCount()).toBe(0);
    ocultar(false);
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('segunda ronda de la maestra', () => {
  // @ac AC-28.1
  it('B2: una ronda abierta sigue «Comanda lista», con su tiempo, aunque otra posterior ya se sirvió', async () => {
    const { op } = await montar();
    op.crearComanda(3, undefined, 7);
    const segunda = op.crearComanda(3, [{ nombre: 'Flan de cajeta', cantidad: 1 }]);
    await op.servicio.atenderComanda(segunda.id);
    await op.servicio.servirComanda(segunda.id);
    const t = (await screen.findByRole('button', { name: /^Mesa 3, Comanda lista(\s·\s\d+\smin)?$/ })).closest<HTMLElement>('[data-estado]')!;
    expect(t).toHaveAttribute('data-estado', 'lista');
    await avanzar(30_000);
    expect(t).toHaveTextContent('Comanda lista · 7 min');
  });

  // @ac AC-28.1
  it('B2: una comanda pendiente de otra sesión de la misma mesa no la pinta', async () => {
    const { op } = await montar();
    const ajena = op.crearComanda(2);
    ajena.sesion_id = '00000000-0000-4000-8000-0f0000009999';
    op.comandas[op.comandas.length - 1]!.sesion_id = ajena.sesion_id;
    op.linea.avisar();
    await avanzar(1_000);
    expect(tarjeta(2)).toHaveAttribute('data-estado', 'armando'); // lo suyo, sin la comanda ajena
  });

  it('B2: el detalle usa la misma regla que la lista', async () => {
    const { op, u } = await montar();
    op.crearComanda(3, undefined, 7);
    const segunda = op.crearComanda(3, [{ nombre: 'Flan de cajeta', cantidad: 1 }]);
    await op.servicio.atenderComanda(segunda.id);
    await op.servicio.servirComanda(segunda.id);
    await u.click(await screen.findByRole('button', { name: /^Mesa 3, Comanda lista(\s·\s\d+\smin)?$/ }));
    await screen.findByRole('heading', { name: 'Mesa 3' });
    expect(screen.getByText(/^Comanda lista · \d+ min$/)).toBeInTheDocument();
  });

  it('C1: con la cookie revocada, atender una llamada desde la lista vuelve a la entrada', async () => {
    const { op, u } = await montar();
    op.crearLlamada(2);
    await screen.findByText('Mesa 2 llama');
    op.vencerSesion();
    await u.click(screen.getByRole('button', { name: 'Atender la llamada de la mesa 2' }));
    expect(await screen.findByRole('heading', { name: '¿Quién eres?' })).toBeInTheDocument();
  });

  it('C2: la cookie de otro restaurante no abre el panel bajo la URL de éste: pide la entrada de la URL', async () => {
    const { op } = await montar({ ruta: '/staff/otro-lugar', esperarMesas: false });
    await vi.waitFor(() => expect(op.cuantas('personal')).toBeGreaterThan(0));
    expect(op.llamadas.find((l) => l.metodo === 'personal')!.argumentos[0]).toBe('otro-lugar');
    expect(screen.queryByRole('heading', { name: 'Mesas' })).not.toBeInTheDocument();
    expect(await screen.findByText(/No encontramos este restaurante/)).toBeInTheDocument();
    expect(op.linea.abiertas()).toHaveLength(0);
  });
});
