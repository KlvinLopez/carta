/**
 * T-4.25 · la app del personal da la entrada a una mesa con la llave (Spec 004, US-42): cifras grandes, QR y «Entraron
 * N de M» con su cuenta de 3 min, cerrar primero, «No había nadie» y la marca, y las etiquetas de la comanda. El servidor es
 * el simulado del personal (`mocks/servicioOpSimulado.ts`), que valida cada respuesta contra el contrato.
 */
import { act, cleanup, within } from '@testing-library/react';
import qrcode from 'qrcode-generator';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../compartido/http';
import { idMesa, type OpSimulado } from '../mocks/servicioOpSimulado';
import { mismaLlave } from './HojaLlave';
import { avanzar, montar, montarMesa, screen } from './utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** El botón «Mesa N, fase» de una tarjeta, y la tarjeta entera (con lo que acompaña a la fase). */
const botonDeMesa = (numero: number) => screen.getByRole('button', { name: new RegExp(`^Mesa ${numero},`) });
const tarjeta = (numero: number) => botonDeMesa(numero).closest<HTMLElement>('[data-estado]')!;
const llamadasA = (op: OpSimulado, metodo: string) => op.llamadas.filter((l) => l.metodo === metodo);
const DOS = [{ alias: 'Ana' }, { alias: 'Luis' }];
/** El `performance` que el `Scheduler` de React se guardó al cargar: los relojes falsos lo sustituyen en `globalThis`. */
const RELOJ_DEL_SCHEDULER = performance;

/**
 * Toca «Listo» entre el pintado que trae `texto` y el efecto que reacciona a él. `act` vacía los efectos al instante y
 * esconde ese hueco: fuera de él, el observador corre en el microtask que sigue al pintado.
 */
async function tocarListoAlPintar(texto: string, cambiar: () => void) {
  const entorno = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const antes = entorno.IS_REACT_ACT_ENVIRONMENT;
  entorno.IS_REACT_ACT_ENVIRONMENT = false;
  let tocado = false;
  const observador = new MutationObserver(() => {
    if (tocado || !document.body.textContent?.includes(texto)) return;
    tocado = true;
    screen.getByRole('button', { name: 'Listo' }).click();
  });
  observador.observe(document.body, { childList: true, subtree: true, characterData: true });
  let reloj = RELOJ_DEL_SCHEDULER.now();
  vi.spyOn(RELOJ_DEL_SCHEDULER, 'now').mockImplementation(() => (reloj += 10));
  // jsdom deja `window.event` con el último clic; React lo lee para marcar síncrono lo que llega después. En un
  // navegador, cuando llega la lectura no hay ningún evento en curso.
  const eventoEnCurso = Object.getOwnPropertyDescriptor(window, 'event');
  Object.defineProperty(window, 'event', { configurable: true, get: () => undefined });
  try {
    cambiar();
    await vi.waitFor(() => expect(tocado).toBe(true));
    await vi.advanceTimersByTimeAsync(1_000);
  } finally {
    observador.disconnect();
    entorno.IS_REACT_ACT_ENVIRONMENT = antes;
    if (eventoEnCurso) Object.defineProperty(window, 'event', eventoEnCurso);
    else delete (window as { event?: unknown }).event;
  }
}

describe('«Dar entrada» enseña la llave en pantalla (AC-42.4)', () => {
  // @ac AC-42.4
  it('con la mesa libre: un toque, las cifras en grande, el QR, «Entraron 0 de 4» y la cuenta de 3 min', async () => {
    const { op, u } = await montarMesa(1, () => {});
    await u.click(screen.getByRole('button', { name: 'Dar entrada' }));
    expect(await screen.findByRole('dialog', { name: 'Mesa 1: dar entrada' })).toBeInTheDocument();
    // La sesión que se vio: la mesa libre no tiene ninguna.
    expect(llamadasA(op, 'darEntrada')[0]!.argumentos).toEqual([idMesa(1), null]);
    expect(screen.getByRole('group', { name: /^Cifras de la llave: 4 8 2 9 2 0$/ })).toHaveTextContent('482 920');
    expect(screen.getByText('Entraron 0 de 4')).toBeInTheDocument();
    expect(screen.getByRole('timer')).toHaveTextContent('Vence en 3:00');
    await avanzar(61_000);
    expect(screen.getByRole('timer')).toHaveTextContent(/Vence en 1:5\d/);
  });

  // @ac AC-42.4
  it('el QR lleva el enlace de la llave (no las cifras), se pide por import() y no lo nombra para los lectores de pantalla', async () => {
    const { u } = await montarMesa(1, () => {});
    await u.click(screen.getByRole('button', { name: 'Dar entrada' }));
    const qr = await screen.findByRole('img', { name: 'Código QR de la llave de la mesa' });
    const esperado = qrcode(0, 'M');
    esperado.addData('https://carta.cooking/m/llave#secreto1', 'Byte');
    esperado.make();
    const n = esperado.getModuleCount();
    let d = '';
    for (let f = 0; f < n; f++) for (let c = 0; c < n; c++) if (esperado.isDark(f, c)) d += `M${c + 4} ${f + 4}h1v1h-1z`;
    expect(qr.querySelector('path')?.getAttribute('d')).toBe(d);
    expect(qr.getAttribute('aria-label')).not.toMatch(/secreto|carta\.cooking/);
  });

  // @ac AC-42.4
  it('«Entraron N de M» sube conforme entran, también desde el piso, y una llave nueva sustituye a la anterior', async () => {
    const { op, u } = await montarMesa(1, () => {});
    await u.click(screen.getByRole('button', { name: 'Dar entrada' }));
    await screen.findByText('Entraron 0 de 4');
    act(() => op.entraron(1, 2));
    expect(await screen.findByText('Entraron 2 de 4')).toBeInTheDocument();
    // Otra llave (con un lugar más): las cifras cambian y las anteriores ya no están.
    await u.click(screen.getByRole('button', { name: 'Un lugar más' }));
    await vi.waitFor(() => expect(llamadasA(op, 'darEntrada')).toHaveLength(2));
    expect(llamadasA(op, 'darEntrada')[1]!.argumentos).toEqual([idMesa(1), null, 5]);
    expect(await screen.findByText('Entraron 0 de 5')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: /^Cifras de la llave: 4 8 2 9 2 7$/ })).toHaveTextContent('482 927');
    expect(screen.queryByText('482 920')).not.toBeInTheDocument();
  });

  // @ac AC-42.4
  it('la tarjeta de la mesa en el piso dice «Entraron N de M» mientras la llave vive', async () => {
    const { op, u } = await montarMesa(1, () => {});
    await u.click(screen.getByRole('button', { name: 'Dar entrada' }));
    await screen.findByText('Entraron 0 de 4');
    act(() => op.entraron(1, 1));
    await screen.findByText('Entraron 1 de 4');
    await u.click(screen.getByRole('button', { name: 'Listo' }));
    await u.click(screen.getByRole('button', { name: '← Mesas' }));
    expect(await within(tarjeta(1)).findByText('Entraron 1 de 4')).toBeInTheDocument();
    // A los 3 min la llave ya no vale: deja de aparecer (el reloj de la lista da la hora cada 30 s) aunque nada más haya cambiado.
    await avanzar(215_000);
    expect(within(tarjeta(1)).queryByText(/Entraron/)).not.toBeInTheDocument();
  });

  // @ac AC-42.4
  it('a los 3 min la llave vence: las cifras y el QR salen de la pantalla y se ofrece otra', async () => {
    const { u } = await montarMesa(1, () => {});
    await u.click(screen.getByRole('button', { name: 'Dar entrada' }));
    await screen.findByRole('img', { name: 'Código QR de la llave de la mesa' });
    await avanzar(181_000);
    expect(await screen.findByText(/La llave venció/)).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: /^Cifras de la llave/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'Código QR de la llave de la mesa' })).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/482 9\d\d/);
    expect(screen.getByRole('button', { name: 'Dar otra llave' })).toBeEnabled();
  });

  // @ac AC-42.4
  it('si otro aparato da una llave nueva en la mesa, la tuya deja de enseñarse', async () => {
    const { op, u } = await montarMesa(1, () => {});
    await u.click(screen.getByRole('button', { name: 'Dar entrada' }));
    await screen.findByRole('group', { name: /^Cifras de la llave/ });
    // Pasan unos segundos (la tolerancia de «es la misma llave» es de 1 s) y otro aparato da la suya.
    await avanzar(5_000);
    act(() => op.otraLlave(1, 4));
    expect(await screen.findByText(/Alguien más dio una llave nueva/)).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: /^Cifras de la llave/ })).not.toBeInTheDocument();
  });

  // @ac AC-42.4
  it('un doble toque manda una sola petición', async () => {
    const { op, u } = await montarMesa(1, () => {});
    const suelta = op.retener('darEntrada');
    const boton = screen.getByRole('button', { name: 'Dar entrada' });
    await u.click(boton);
    await u.click(boton);
    suelta();
    await screen.findByRole('dialog', { name: 'Mesa 1: dar entrada' });
    expect(llamadasA(op, 'darEntrada')).toHaveLength(1);
  });

  // @ac AC-42.4
  it('con una mesa abierta y en verde se da la entrada con la sesión que se vio', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, DOS));
    await u.click(screen.getByRole('button', { name: 'Dar entrada' }));
    await screen.findByRole('dialog', { name: 'Mesa 2: dar entrada' });
    expect(llamadasA(op, 'darEntrada')[0]!.argumentos).toEqual([idMesa(2), op.mesas[1]!.sesion_id]);
  });
});

describe('las cifras y el QR sólo viven en la pantalla (AC-42.11)', () => {
  // @ac AC-42.11
  it('no van a ningún almacenamiento del navegador, ni a la consola, ni a la URL', async () => {
    const consola = [vi.spyOn(console, 'log'), vi.spyOn(console, 'info'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error'), vi.spyOn(console, 'debug')];
    const { u } = await montarMesa(1, () => {});
    await u.click(screen.getByRole('button', { name: 'Dar entrada' }));
    await screen.findByRole('group', { name: /^Cifras de la llave/ });
    await screen.findByRole('img', { name: 'Código QR de la llave de la mesa' });
    const guardado = JSON.stringify({ ...window.localStorage }) + JSON.stringify({ ...window.sessionStorage });
    // Las seis cifras sueltas, con o sin espacio: «482» a secas también sale en una hora guardada (…965482).
    const llave = /(?<!\d)482(?:%20|\D)?9\d\d(?!\d)|secreto|carta\.cooking/;
    expect(screen.getByRole('group', { name: /^Cifras de la llave/ }).textContent).toMatch(llave);
    expect(guardado).not.toMatch(llave);
    expect(window.location.pathname + window.location.search + window.location.hash).not.toMatch(llave);
    for (const espia of consola) expect(JSON.stringify(espia.mock.calls)).not.toMatch(llave);
    // Al cerrar la hoja las cifras salen de la pantalla.
    await u.click(screen.getByRole('button', { name: 'Listo' }));
    expect(document.body.textContent).not.toMatch(/482 9\d\d/);
  });
});

describe('cerrar primero (AC-42.18)', () => {
  // @ac AC-42.18
  it('con la mesa pagada, «Mesa limpia» va primero y no se da ninguna llave', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Ana', cuenta: 'pagada', consumo: 14500 }]));
    const sesion = op.mesas[1]!.sesion_id!;
    await u.click(screen.getByRole('button', { name: 'Dar entrada' }));
    const hoja = await screen.findByRole('dialog', { name: 'Mesa 2: ciérrala primero' });
    expect(within(hoja).queryByRole('button', { name: /Dar entrada/ })).not.toBeInTheDocument();
    expect(llamadasA(op, 'darEntrada')).toHaveLength(0);
    await u.click(within(hoja).getByRole('button', { name: 'Mesa limpia' }));
    await u.click(await screen.findByRole('button', { name: 'Sí, está limpia' }));
    await vi.waitFor(() => expect(llamadasA(op, 'mesaLimpia')).toHaveLength(1));
    // La hoja mandó la sesión que se vio al tocar, no otra.
    expect(llamadasA(op, 'mesaLimpia')[0]!.argumentos).toEqual([idMesa(2), sesion]);
    // Ya libre, se da la entrada de un toque.
    await u.click(await screen.findByRole('button', { name: 'Dar entrada' }));
    expect(await screen.findByRole('dialog', { name: 'Mesa 2: dar entrada' })).toBeInTheDocument();
    expect(llamadasA(op, 'darEntrada')[0]!.argumentos).toEqual([idMesa(2), null]);
  });

  // La última acción fue hace 130 min: pasó «cerrar primero» (120, que manda el piso).
  const sinMovimiento =
    (semillas: Parameters<OpSimulado['abrirMesa']>[1], haceMin = 130) =>
    (o: OpSimulado) => {
      o.abrirMesa(2, semillas);
      o.ultimaAccion(2, haceMin);
    };
  const CON_CONSUMO = [{ alias: 'Ana', consumo: 14500 }, { alias: 'Luis' }];
  const abrirDarEntrada = async (preparar: (o: OpSimulado) => void, opciones: Parameters<typeof montarMesa>[2] = {}) => {
    const r = await montarMesa(2, preparar, opciones);
    await r.u.click(screen.getByRole('button', { name: 'Dar entrada' }));
    const hoja = await screen.findByRole('dialog', { name: 'Mesa 2: ciérrala primero' });
    const botones = () => within(hoja).getAllByRole('button').map((b) => b.textContent).filter((t) => t !== '×');
    return { ...r, hoja, botones };
  };

  // @ac AC-42.18
  // @ac AC-30.9
  it('sin movimiento y con consumo, «Cerrar la cuenta» va primero, sin «Liberar», y dar la entrada a esa sesión queda como secundaria', async () => {
    const { op, u, hoja, botones } = await abrirDarEntrada(sinMovimiento(CON_CONSUMO));
    const sesion = op.mesas[1]!.sesion_id!;
    expect(botones()).toEqual(['Cerrar la cuenta', 'Dar entrada a esta sesión', 'Ahora no']);
    expect(llamadasA(op, 'darEntrada')).toHaveLength(0);
    await u.click(within(hoja).getByRole('button', { name: 'Dar entrada a esta sesión' }));
    await screen.findByRole('dialog', { name: 'Mesa 2: dar entrada' });
    expect(llamadasA(op, 'darEntrada')[0]!.argumentos).toEqual([idMesa(2), sesion]);
    // Una sola hoja inferior: la de «Cerrar primero» se cierra al pedir la llave.
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });

  // @ac AC-30.16
  // @ac AC-42.18
  it('«Cerrar la cuenta» desde ahí pregunta «¿Seguro?» antes de cerrar la sesión que se vio', async () => {
    const { op, u, hoja } = await abrirDarEntrada(sinMovimiento(CON_CONSUMO));
    const sesion = op.mesas[1]!.sesion_id!;
    await u.click(within(hoja).getByRole('button', { name: 'Cerrar la cuenta' }));
    await screen.findByRole('dialog', { name: '¿Seguro? La mesa 2 ya no podrá pedir más' });
    expect(llamadasA(op, 'cerrarCuentasMesa')).toHaveLength(0);
    await u.click(screen.getByRole('button', { name: 'Sí, cerrar' }));
    await vi.waitFor(() => expect(llamadasA(op, 'cerrarCuentasMesa')).toHaveLength(1));
    expect(llamadasA(op, 'cerrarCuentasMesa')[0]!.argumentos).toEqual([idMesa(2), sesion]);
    expect(llamadasA(op, 'darEntrada')).toHaveLength(0);
  });

  // @ac AC-42.18
  // @ac AC-30.9
  it('si nadie ha consumido nada, ofrece «Liberar» y libera la sesión que se vio', async () => {
    const { op, u, hoja, botones } = await abrirDarEntrada(sinMovimiento(DOS));
    const sesion = op.mesas[1]!.sesion_id!;
    expect(botones()).toEqual(['Liberar', 'Dar entrada a esta sesión', 'Ahora no']);
    await u.click(within(hoja).getByRole('button', { name: 'Liberar' }));
    await u.click(await screen.findByRole('button', { name: 'Liberar' }));
    await vi.waitFor(() => expect(llamadasA(op, 'liberar')).toHaveLength(1));
    expect(llamadasA(op, 'liberar')[0]!.argumentos).toEqual([idMesa(2), sesion, false]);
  });

  // @ac AC-42.18
  it('quien ya pagó también consumió: no se ofrece «Liberar»', async () => {
    const { botones } = await abrirDarEntrada(sinMovimiento([{ alias: 'Ana', cuenta: 'pagada', consumo: 14500 }, { alias: 'Luis' }]));
    expect(botones()).toEqual(['Cerrar la cuenta', 'Dar entrada a esta sesión', 'Ahora no']);
  });

  // @ac AC-42.18
  // @ac AC-31.8
  it('con una cuenta que quedó en la mesa, lo primero es ir a ella', async () => {
    const { u, hoja, botones } = await abrirDarEntrada(sinMovimiento([{ alias: 'Dani', consumo: 14500, cuenta: 'flotante' }, { alias: 'Ana' }]), { rol: 'capitan' });
    expect(botones()).toEqual(['Ir a la cuenta de Dani', 'Dar entrada a esta sesión', 'Ahora no']);
    // Con una cuenta en la mesa el servidor negaría cerrarla: el texto manda a resolverla, no a cerrar.
    expect(hoja).toHaveTextContent('la cuenta de Dani quedó en la mesa: resuélvela primero');
    expect(hoja).not.toHaveTextContent('cierra la cuenta');
    await u.click(within(hoja).getByRole('button', { name: 'Ir a la cuenta de Dani' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await vi.waitFor(() => expect(screen.getByRole('region', { name: 'Comensal Dani' })).toHaveFocus());
  });

  // @ac AC-42.18
  // @ac AC-31.10
  it('sin permiso para cerrar lo dice, y puede dar la entrada', async () => {
    const { hoja, botones } = await abrirDarEntrada(sinMovimiento(CON_CONSUMO), { permisos: [] });
    expect(botones()).toEqual(['Dar entrada a esta sesión', 'Ahora no']);
    expect(hoja).toHaveTextContent('Pide a quien pueda cerrar la cuenta.');
  });

  // @ac AC-42.18
  // @ac AC-30.9
  it('con menos de los minutos de cerrar primero no se pide cerrar nada: se da la entrada', async () => {
    const { op, u } = await montarMesa(2, sinMovimiento(CON_CONSUMO, 110));
    await u.click(screen.getByRole('button', { name: 'Dar entrada' }));
    await screen.findByRole('dialog', { name: 'Mesa 2: dar entrada' });
    expect(llamadasA(op, 'darEntrada')).toHaveLength(1);
  });

  // @ac AC-42.18
  it('los minutos de cerrar primero son los que manda el piso', async () => {
    const { botones } = await abrirDarEntrada((o) => {
      sinMovimiento(CON_CONSUMO, 100)(o);
      o.cambiarSinMovimiento({ cerrar_primero_min: 90 });
    });
    expect(botones()).toEqual(['Cerrar la cuenta', 'Dar entrada a esta sesión', 'Ahora no']);
  });

  // @ac AC-42.18
  it('si alguien toca «Todo bien» con la hoja abierta, la hoja se cierra', async () => {
    const { op } = await abrirDarEntrada(sinMovimiento(CON_CONSUMO));
    await act(() => op.servicio.todoBien(idMesa(2), op.mesas[1]!.sesion_id!));
    expect(await screen.findByText('Esta mesa cambió mientras la veías. Ya la actualizamos.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  // @ac AC-42.18
  it('si la mesa cambia de sesión con la hoja abierta, la hoja se cierra y no manda nada con la sesión vieja', async () => {
    const { op, u } = await montarMesa(2, (o) => {
      o.abrirMesa(2, DOS);
      o.ultimaAccion(2, 170);
    });
    await u.click(screen.getByRole('button', { name: 'Dar entrada' }));
    await screen.findByRole('dialog', { name: 'Mesa 2: ciérrala primero' });
    op.mesas[1]!.sesion_id = '00000000-0000-4000-8000-0000000f9999';
    act(() => op.entraron(2, 0));
    expect(await screen.findByText('Esta mesa cambió mientras la veías. Ya la actualizamos.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(llamadasA(op, 'darEntrada')).toHaveLength(0);
  });

  // @ac AC-42.18
  it('un 409 CERRAR_PRIMERO sin `detalles.estado` muestra el mensaje del servidor y no abre ninguna llave', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, DOS));
    op.fallarSiguiente('darEntrada', new ErrorApi(409, 'CERRAR_PRIMERO', 'La cuenta de esta mesa ya se cerró: ciérrala primero.'));
    await u.click(screen.getByRole('button', { name: 'Dar entrada' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('La cuenta de esta mesa ya se cerró: ciérrala primero.');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('«No había nadie» y la mesa marcada (AC-42.20)', () => {
  // @ac AC-42.20
  it('al liberar se puede decir «No había nadie»: la mesa queda marcada en el piso y en su detalle', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, DOS));
    const sesion = op.mesas[1]!.sesion_id!;
    await u.click(screen.getByRole('button', { name: 'Liberar la mesa' }));
    await u.click(await screen.findByRole('button', { name: 'No había nadie en la mesa' }));
    await u.click(screen.getByRole('button', { name: 'Liberar' }));
    await vi.waitFor(() => expect(llamadasA(op, 'liberar')).toHaveLength(1));
    expect(llamadasA(op, 'liberar')[0]!.argumentos).toEqual([idMesa(2), sesion, false, 'no_habia_nadie']);
    const marca = await screen.findByLabelText('Mesa marcada');
    expect(marca).toHaveTextContent('Marcada: no había nadie');
    expect(marca).toHaveTextContent('La marcó Luis Ortega');
    // El personal no la regresa: es del dueño.
    expect(within(marca).queryByRole('button', { name: 'Regresar la mesa' })).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: '← Mesas' }));
    expect(await within(tarjeta(2)).findByText('Marcada: no había nadie')).toBeInTheDocument();
  });

  // @ac AC-42.20
  it('sin tocar «No había nadie» se libera como siempre, sin marca ni motivo', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, DOS));
    await u.click(screen.getByRole('button', { name: 'Liberar la mesa' }));
    await u.click(await screen.findByRole('button', { name: 'Liberar' }));
    await vi.waitFor(() => expect(llamadasA(op, 'liberar')).toHaveLength(1));
    expect(llamadasA(op, 'liberar')[0]!.argumentos).toEqual([idMesa(2), expect.any(String), false]);
    expect(op.mesas[1]!.marcada).toBeNull();
  });

  // @ac AC-42.20
  it('una mesa marcada por otra persona se ve marcada con su hora y su autor', async () => {
    await montarMesa(1, (o) => o.marcar(1, 'personal', 'Marisol'));
    const marca = await screen.findByLabelText('Mesa marcada');
    expect(marca).toHaveTextContent('La marcó Marisol');
    expect(marca).toHaveTextContent('Hace 10 min');
    expect(marca).toHaveTextContent('Pide la llave hasta que el dueño la regrese');
  });
});

describe('la tarjeta de la comanda (AC-42.19, AC-42.21)', () => {
  const conComanda = (extra: Parameters<OpSimulado['crearComanda']>[4]) => (o: OpSimulado) => {
    o.abrirMesa(2, DOS);
    o.crearComanda(2, undefined, 0, false, extra);
  };

  // @ac AC-42.19
  it('dice cuántos teléfonos hay en la mesa', async () => {
    await montarMesa(2, conComanda({ telefonos_en_la_mesa: 5 }));
    expect(within(await screen.findByLabelText('Comanda 1')).getByText('5 teléfonos en la mesa')).toBeInTheDocument();
  });

  // @ac AC-42.19
  it('con un solo teléfono, en singular; sin el dato, nada', async () => {
    await montarMesa(2, conComanda({ telefonos_en_la_mesa: 1 }));
    expect(await screen.findByText('1 teléfono en la mesa')).toBeInTheDocument();
    cleanup();
    await montarMesa(2, conComanda({}));
    await screen.findByLabelText('Comanda 1');
    expect(screen.queryByText(/en la mesa$/)).not.toBeInTheDocument();
  });

  // @ac AC-42.21
  it('«Confirma en la mesa» es una etiqueta: no impide atender la comanda', async () => {
    const { op, u } = await montarMesa(2, conComanda({ confirma_en_la_mesa: true }));
    const comanda = await screen.findByLabelText('Comanda 1');
    expect(within(comanda).getByText('Confirma en la mesa')).toBeInTheDocument();
    await u.click(within(comanda).getByRole('button', { name: 'Atender' }));
    await vi.waitFor(() => expect(llamadasA(op, 'atenderComanda')).toHaveLength(1));
    expect(await within(screen.getByLabelText('Comanda 1')).findByText('En cocina')).toBeInTheDocument();
  });

  // @ac AC-42.21
  it('una comanda sin la etiqueta no la lleva', async () => {
    await montarMesa(2, conComanda({ confirma_en_la_mesa: false }));
    await screen.findByLabelText('Comanda 1');
    expect(screen.queryByText('Confirma en la mesa')).not.toBeInTheDocument();
  });
});

describe('«No lo conozco» llega al personal (AC-42.16)', () => {
  // @ac AC-42.16
  it('el piso lo avisa en la mesa y el detalle dice de quién; «Todo bien» lo quita', async () => {
    const { op, u } = await montar({
      preparar: (o) => {
        o.abrirMesa(2, [{ alias: 'Ana' }, { alias: 'Luis' }, { alias: 'Beto' }]);
        o.dudar(2, 'Beto', 2);
      },
    });
    expect(within(tarjeta(2)).getByText('«No lo conozco»')).toBeInTheDocument();
    await u.click(botonDeMesa(2));
    const aviso = await screen.findByLabelText('Dudas de la mesa');
    expect(aviso).toHaveTextContent('Dijeron «No lo conozco» de un comensal');
    expect(within(screen.getByLabelText('Comensal Beto')).getByText('2 dicen que no lo conocen')).toBeInTheDocument();
    await u.click(within(aviso).getByRole('button', { name: 'Todo bien' }));
    await vi.waitFor(() => expect(llamadasA(op, 'todoBien')).toHaveLength(1));
    expect(llamadasA(op, 'todoBien')[0]!.argumentos).toEqual([idMesa(2), op.mesas[1]!.sesion_id]);
    await vi.waitFor(() => expect(screen.queryByLabelText('Dudas de la mesa')).not.toBeInTheDocument());
  });
});

describe('la ronda 1 de revisión de T-4.25', () => {
  // @ac AC-42.4
  it('A1: la llave dada con la mesa libre adopta la sesión que abre quien entra, y «Un lugar más» ya no da 409', async () => {
    const { op, u } = await montarMesa(1, () => {});
    await u.click(screen.getByRole('button', { name: 'Dar entrada' }));
    await screen.findByText('Entraron 0 de 4');
    // Entra una persona con la llave: la mesa abre su sesión y la llave sigue siendo la misma.
    act(() => {
      op.abrirMesa(1, [{ alias: 'Ana' }]);
      op.entraron(1, 1);
    });
    expect(await screen.findByText('Entraron 1 de 4')).toBeInTheDocument();
    const sesion = op.mesas[0]!.sesion_id!;
    await u.click(screen.getByRole('button', { name: 'Un lugar más' }));
    await vi.waitFor(() => expect(llamadasA(op, 'darEntrada')).toHaveLength(2));
    // La segunda llamada lleva la sesión nueva (no `null`) y la hoja enseña la llave nueva.
    expect(llamadasA(op, 'darEntrada')[1]!.argumentos).toEqual([idMesa(1), sesion, 5]);
    expect(await screen.findByText('Entraron 0 de 5')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // @ac AC-42.4
  it('A1: si la llave del piso ya no es la tuya cuando la mesa abre su sesión, la hoja se cierra con el aviso de siempre', async () => {
    const { op, u } = await montarMesa(1, () => {});
    await u.click(screen.getByRole('button', { name: 'Dar entrada' }));
    await screen.findByText('Entraron 0 de 4');
    await avanzar(5_000);
    act(() => {
      op.abrirMesa(1, [{ alias: 'Ana' }]);
      op.otraLlave(1, 4);
    });
    expect(await screen.findByText('Esta mesa cambió mientras la veías. Ya la actualizamos.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/482 9\d\d/);
  });

  // @ac AC-42.4
  it('T-4.69: «Dar otra llave» y «Listo» antes de que conteste: la hoja no se reabre sola', async () => {
    const { op, u } = await montarMesa(1, () => {});
    await u.click(screen.getByRole('button', { name: 'Dar entrada' }));
    await screen.findByRole('img', { name: 'Código QR de la llave de la mesa' });
    await avanzar(181_000);
    const soltar = op.retener('darEntrada');
    await u.click(await screen.findByRole('button', { name: 'Dar otra llave' }));
    await u.click(screen.getByRole('button', { name: 'Listo' }));
    await act(async () => soltar());
    await avanzar(1_000);
    expect(llamadasA(op, 'darEntrada')).toHaveLength(2);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // Control: un toque nuevo en «Dar entrada» sí la enseña.
    await u.click(screen.getByRole('button', { name: 'Dar entrada' }));
    expect(await screen.findByRole('dialog', { name: 'Mesa 1: dar entrada' })).toBeInTheDocument();
  });

  // @ac AC-42.4
  it('T-4.69: «Listo» tocado justo cuando la mesa libre abre su sesión cierra la hoja y no vuelve a abrirse', async () => {
    const { op, u } = await montarMesa(1, () => {});
    await u.click(screen.getByRole('button', { name: 'Dar entrada' }));
    await screen.findByText('Entraron 0 de 4');
    await tocarListoAlPintar('Comensales ·', () => {
      op.abrirMesa(1, [{ alias: 'Ana' }]);
      op.entraron(1, 1);
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/482 9\d\d/);
  });

  // @ac AC-42.4
  it('T-4.69: con la hoja recién cerrada, un grupo nuevo en la mesa no avisa de «la mesa cambió»', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Ana' }]));
    await u.click(screen.getByRole('button', { name: 'Dar entrada' }));
    await screen.findByRole('dialog', { name: 'Mesa 2: dar entrada' });
    await tocarListoAlPintar('Zoe', () => {
      op.abrirMesa(2, [{ alias: 'Zoe' }], { sesion_id: '00000000-0000-4000-8000-0f0000000999' });
      op.entraron(2, 1);
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText('Esta mesa cambió mientras la veías. Ya la actualizamos.')).not.toBeInTheDocument();
  });

  // @ac AC-42.4
  it('B1: dos `vence_en` que difieren en fracciones de segundo son la misma llave', async () => {
    expect(mismaLlave('2026-12-18T20:03:00.123456Z', '2026-12-18T20:03:00.123Z')).toBe(true);
    expect(mismaLlave('2026-12-18T20:03:00Z', '2026-12-18T20:03:00.900Z')).toBe(true);
    expect(mismaLlave('2026-12-18T20:03:00Z', '2026-12-18T20:03:05Z')).toBe(false);
    const { op, u } = await montarMesa(1, () => {});
    await u.click(screen.getByRole('button', { name: 'Dar entrada' }));
    await screen.findByText('Entraron 0 de 4');
    // El piso serializa el vencimiento con medio segundo de diferencia: sigue siendo la llave buena.
    op.mesas[0]!.llave_en_curso!.vence_en = new Date(Date.parse(op.mesas[0]!.llave_en_curso!.vence_en) + 500).toISOString();
    act(() => op.entraron(1, 1));
    expect(await screen.findByText('Entraron 1 de 4')).toBeInTheDocument();
    expect(screen.queryByText(/Alguien más dio una llave nueva/)).not.toBeInTheDocument();
    expect(screen.getByRole('group', { name: /^Cifras de la llave/ })).toBeInTheDocument();
  });

  // @ac AC-42.18
  it('B2: un 409 CERRAR_PRIMERO con la mesa ya pagada abre «Cerrar primero» con la sesión que se vio', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Ana', consumo: 14500 }]));
    const sesion = op.mesas[1]!.sesion_id!;
    // La mesa se pagó entre ver y tocar: el teléfono todavía la ve abierta.
    op.mesas[1]!.estado = 'pagada';
    await u.click(screen.getByRole('button', { name: 'Dar entrada' }));
    const hoja = await screen.findByRole('dialog', { name: 'Mesa 2: ciérrala primero' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    await u.click(within(hoja).getByRole('button', { name: 'Mesa limpia' }));
    await u.click(await screen.findByRole('button', { name: 'Sí, está limpia' }));
    await vi.waitFor(() => expect(llamadasA(op, 'mesaLimpia')).toHaveLength(1));
    expect(llamadasA(op, 'mesaLimpia')[0]!.argumentos).toEqual([idMesa(2), sesion]);
  });

  // @ac AC-42.18
  it.each(['mesero', 'capitan'] as const)('con consumo por pagar, a un %s sin el permiso le dice quién puede liberarla', async (rol) => {
    const { u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Ana', cuenta: 'cuenta_cerrada', consumo: 14500 }], { estado: 'cuenta_cerrada' }), { rol });
    await u.click(screen.getByRole('button', { name: 'Dar entrada' }));
    const hoja = await screen.findByRole('dialog', { name: 'Mesa 2: ciérrala primero' });
    expect(within(hoja).getByText('Hay consumo por pagar: sólo puede liberarla con cargos el dueño o, si lo permite, un capitán.')).toBeInTheDocument();
    expect(within(hoja).queryByRole('button', { name: /Liberar/ })).not.toBeInTheDocument();
  });

  // @ac AC-42.18
  it('B2: con la cuenta ya cerrada ofrece «Reabrir la mesa» o «Liberar»', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Ana' }]), { rol: 'capitan' });
    op.mesas[1]!.estado = 'cuenta_cerrada';
    await u.click(screen.getByRole('button', { name: 'Dar entrada' }));
    const hoja = await screen.findByRole('dialog', { name: 'Mesa 2: ciérrala primero' });
    expect(within(hoja).getByRole('button', { name: 'Reabrir la mesa' })).toBeInTheDocument();
    expect(within(hoja).getByRole('button', { name: 'Liberar' })).toBeInTheDocument();
    expect(within(hoja).queryByRole('button', { name: /Dar entrada a esta sesión/ })).not.toBeInTheDocument();
  });
});
