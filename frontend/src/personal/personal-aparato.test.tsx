import { act, render } from '@testing-library/react';
import { StrictMode } from 'react';
import qrcode from 'qrcode-generator';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { validador } from '../admin/gestion/utilesContrato';
import { ErrorApi, ESTADO_SIN_RED } from '../compartido/http';
import { crearServicioOpSimulado, SLUG_SIMULADO } from '../mocks/servicioOpSimulado';
import { consultaCadaMs, esRechazoDeAparato } from './aparato';
import { crearServicioOp } from './servicio';
import { clasificarFallo } from './textos';
import { AparatoNoAutorizado } from './AparatoNoAutorizado';
import { avanzar, entrarConPin, montar, montarMesa, screen } from './utilesPrueba';

let visibilidad: 'visible' | 'hidden' = 'visible';
beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => visibilidad === 'hidden' });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibilidad });
});
afterEach(() => {
  visibilidad = 'visible';
  vi.useRealTimers();
});
function verse(v: 'visible' | 'hidden') {
  visibilidad = v;
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

const rechazo = () => new ErrorApi(403, 'APARATO_NO_AUTORIZADO', 'Este aparato no está autorizado.');
const aviso = () => screen.findByRole('heading', { name: 'Este aparato no está autorizado' });
const sinAutorizar = (extra: Parameters<typeof montar>[0] = {}) => montar({ aparato: 'sin_autorizar', autenticado: false, esperarMesas: false, ...extra });
const codigoEnPantalla = () => document.body.textContent?.match(/[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}/)?.[0] ?? null;

describe('aparato sin autorizar: el aviso con el código (AC-41.1)', () => {
  // @ac AC-41.1
  it('muestra el aviso neutro con el código y su QR, sin nombres, teclado ni el nombre del restaurante', async () => {
    const { op } = await sinAutorizar();
    await aviso();
    expect(await screen.findByRole('img', { name: /^Código QR de / })).toBeInTheDocument();
    const codigo = codigoEnPantalla();
    expect(codigo).toMatch(/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
    expect(screen.getByText(/Pídele al dueño o gerente del restaurante que lo autorice con este código/)).toBeInTheDocument();
    expect(screen.getByText(/Enséñaselo en persona/)).toBeInTheDocument();
    // Nada de nombres, teclado ni el nombre del restaurante; ningún enlace ni «manda este código».
    expect(screen.queryByRole('heading', { name: '¿Quién eres?' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Entrar/ })).toBeNull();
    expect(screen.queryByRole('button', { name: '1' })).toBeNull();
    expect(screen.queryByText(/La Ceiba|Luis Ortega|Valeria/)).toBeNull();
    expect(document.querySelector('a')).toBeNull();
    expect(document.body.textContent).not.toMatch(/manda|envía|enlace/i);
    // Y no se pidió la lista de nombres (daría 403).
    expect(op.cuantas('personal')).toBe(0);
    expect(op.cuantas('pedirCodigoAparato')).toBe(1);
  });

  it('el título recibe el foco y la hora de vencimiento se pinta', async () => {
    await sinAutorizar();
    await screen.findByRole('img', { name: /^Código QR de / });
    await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Este aparato no está autorizado' })).toHaveFocus());
    expect(document.body.textContent).toMatch(/vence a las \d{1,2}:\d{2}/);
  });

  it('el QR lleva el código tal cual (XXXX-XXXX), nunca una URL', async () => {
    await sinAutorizar();
    const qr = await screen.findByRole('img', { name: /^Código QR de / });
    const codigo = codigoEnPantalla()!;
    const esperado = qrcode(0, 'M');
    esperado.addData(codigo, 'Alphanumeric');
    esperado.make();
    const n = esperado.getModuleCount();
    let d = '';
    for (let f = 0; f < n; f++) for (let c = 0; c < n; c++) if (esperado.isDark(f, c)) d += `M${c + 4} ${f + 4}h1v1h-1z`;
    expect(qr.querySelector('path')?.getAttribute('d')).toBe(d);
    expect(qr.getAttribute('viewBox')).toBe(`0 0 ${n + 8} ${n + 8}`);
    // Un código con forma de URL daría otro dibujo (y otro modo de codificación).
    const url = qrcode(0, 'M');
    url.addData(`https://carta.example/${codigo}`, 'Byte');
    url.make();
    expect(url.getModuleCount()).not.toBe(n);
  });
});

describe('la espera (AC-41.2)', () => {
  // @ac AC-41.2
  it('al aprobarlo el dueño pasa solo a la lista de nombres, sin tocar nada', async () => {
    const { op } = await sinAutorizar();
    await aviso();
    await screen.findByRole('img', { name: /^Código QR de / });
    await avanzar(5000);
    expect(op.cuantas('consultarCodigoAparato')).toBe(1);
    expect(screen.queryByRole('heading', { name: '¿Quién eres?' })).toBeNull();
    op.aparato.aprobar();
    await avanzar(5000);
    expect(await screen.findByRole('heading', { name: '¿Quién eres?' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Entrar como Luis Ortega' })).toBeInTheDocument();
    expect(op.aparato.autorizado).toBe(true);
    // Ya no pregunta más.
    const n = op.cuantas('consultarCodigoAparato');
    await avanzar(30_000);
    expect(op.cuantas('consultarCodigoAparato')).toBe(n);
  });

  // @ac AC-41.2
  it('la primera pregunta espera el plazo del servidor (no sale junto al POST) y respeta consulta_cada_s', async () => {
    const { op } = await sinAutorizar({ consultaCadaS: 7 });
    await aviso();
    await screen.findByRole('img', { name: /^Código QR de / });
    await avanzar(6900);
    expect(op.cuantas('consultarCodigoAparato')).toBe(0);
    await avanzar(200);
    expect(op.cuantas('consultarCodigoAparato')).toBe(1);
  });

  it('un consulta_cada_s fuera de [2, 60] s (o raro) se cambia por 5 s', () => {
    expect(consultaCadaMs(1)).toBe(5000);
    expect(consultaCadaMs(61)).toBe(5000);
    expect(consultaCadaMs(0)).toBe(5000);
    expect(consultaCadaMs(-3)).toBe(5000);
    expect(consultaCadaMs(Number.NaN)).toBe(5000);
    expect(consultaCadaMs('5')).toBe(5000);
    expect(consultaCadaMs(undefined)).toBe(5000);
    expect(consultaCadaMs(2)).toBe(2000);
    expect(consultaCadaMs(60)).toBe(60_000);
  });

  // @ac AC-41.1
  it('con la página oculta no sale ninguna petición; al volver a verse pregunta enseguida', async () => {
    const { op } = await sinAutorizar();
    await aviso();
    await screen.findByRole('img', { name: /^Código QR de / });
    verse('hidden');
    const antes = op.llamadas.length;
    await avanzar(120_000);
    expect(op.llamadas.length).toBe(antes);
    op.aparato.aprobar();
    verse('visible');
    await avanzar(1);
    expect(await screen.findByRole('heading', { name: '¿Quién eres?' })).toBeInTheDocument();
  });

  it('si la página nace oculta no pide el código hasta verse', async () => {
    visibilidad = 'hidden';
    const { op } = await sinAutorizar();
    await avanzar(60_000);
    expect(op.cuantas('pedirCodigoAparato')).toBe(0);
    verse('visible');
    await avanzar(1);
    expect(await screen.findByRole('img', { name: /^Código QR de / })).toBeInTheDocument();
    expect(op.cuantas('pedirCodigoAparato')).toBe(1);
  });

  it('sin red, 429 o 5xx no sacan de la espera: se avisa y el código sigue', async () => {
    const { op } = await sinAutorizar();
    await aviso();
    await screen.findByRole('img', { name: /^Código QR de / });
    const codigo = codigoEnPantalla();
    for (const falla of [new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'x'), new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'x', {}, null, 3), new ErrorApi(503, 'X', 'x')]) {
      op.fallarSiguiente('consultarCodigoAparato', falla);
      await avanzar(70_000);
    }
    expect(codigoEnPantalla()).toBe(codigo);
    expect(screen.queryByText('El código venció')).toBeNull();
    op.aparato.aprobar();
    await avanzar(70_000);
    expect(await screen.findByRole('heading', { name: '¿Quién eres?' })).toBeInTheDocument();
  });

  it('con la base caída pregunta cada vez menos, aunque el 503 pida 2 s: 21 veces en 10 minutos, y no 298', async () => {
    vi.useFakeTimers(); // el reloj de verdad no lo mueve: la cuenta es exacta
    const { servicio } = crearServicioOpSimulado({ aparato: 'sin_autorizar' });
    const consultar = vi.spyOn(servicio, 'consultarCodigoAparato').mockRejectedValue(new ErrorApi(503, 'BASE_NO_DISPONIBLE', 'x', {}, null, 2));
    render(<AparatoNoAutorizado servicio={servicio} slug={SLUG_SIMULADO} onAutorizado={() => undefined} />);
    await avanzar(0);
    expect(codigoEnPantalla()).not.toBeNull();
    await avanzar(600_000);
    expect(consultar).toHaveBeenCalledTimes(21);
  });

  // @ac AC-41.1
  it('410 CODIGO_VENCIDO pide uno nuevo: botón, otro código y la espera sigue', async () => {
    const { op, u } = await sinAutorizar();
    await aviso();
    await screen.findByRole('img', { name: /^Código QR de / });
    const viejo = codigoEnPantalla();
    op.aparato.vencerCodigo();
    await avanzar(5000);
    expect(await screen.findByRole('heading', { name: 'El código venció' })).toBeInTheDocument();
    expect(codigoEnPantalla()).toBeNull();
    const preguntas = op.cuantas('consultarCodigoAparato');
    await avanzar(60_000);
    expect(op.cuantas('consultarCodigoAparato')).toBe(preguntas);
    await u.click(screen.getByRole('button', { name: 'Pedir un código nuevo' }));
    await screen.findByRole('img', { name: /^Código QR de / });
    expect(codigoEnPantalla()).not.toBe(viejo);
    expect(op.cuantas('pedirCodigoAparato')).toBe(2);
  });

  // @ac AC-41.1
  it('409 DEMASIADOS_CODIGOS muestra el mensaje del servidor con un botón, y no reintenta sola', async () => {
    const { op, u } = await sinAutorizar({ preparar: (o) => o.fallarSiguiente('pedirCodigoAparato', new ErrorApi(409, 'DEMASIADOS_CODIGOS', 'Hay muchos códigos esperando. Habla con el dueño.')) });
    expect(await screen.findByRole('alert')).toHaveTextContent('Hay muchos códigos esperando. Habla con el dueño.');
    expect(codigoEnPantalla()).toBeNull();
    await avanzar(120_000);
    expect(op.cuantas('pedirCodigoAparato')).toBe(1);
    await u.click(screen.getByRole('button', { name: 'Volver a intentar' }));
    expect(await screen.findByRole('img', { name: /^Código QR de / })).toBeInTheDocument();
    expect(op.cuantas('pedirCodigoAparato')).toBe(2);
  });

  it('sin red al pedir el código, o un 404 del restaurante, da un aviso neutro con «Volver a intentar»', async () => {
    const { u } = await sinAutorizar({ preparar: (o) => o.fallarSiguiente('pedirCodigoAparato', new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'x')) });
    expect(await screen.findByRole('alert')).toHaveTextContent('Sin conexión');
    await u.click(screen.getByRole('button', { name: 'Volver a intentar' }));
    expect(await screen.findByRole('img', { name: /^Código QR de / })).toBeInTheDocument();
  });

  it('un restaurante que no existe no se distingue: no dice nada de él', async () => {
    await montar({ aparato: 'sin_autorizar', autenticado: false, esperarMesas: false, ruta: '/staff/no-existe' });
    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos pedir el código');
    expect(document.body.textContent).not.toMatch(/no existe|no encontramos/i);
  });

  // @ac AC-41.2
  it('409 APARATO_YA_AUTORIZADO al pedir el código pasa a la lista de nombres', async () => {
    // Otra pestaña lo autorizó entre el 403 y la petición del código: el servidor contesta 409 y la cookie ya vale.
    await sinAutorizar({
      preparar: (o) => {
        const pedir = o.servicio.pedirCodigoAparato;
        o.servicio.pedirCodigoAparato = async (...a) => {
          o.aparato.autorizar();
          return pedir(...a);
        };
      },
    });
    expect(await screen.findByRole('heading', { name: '¿Quién eres?' })).toBeInTheDocument();
  });

  it('desmontar con la pregunta pendiente no vuelve a pintar ni a llamar nada', async () => {
    const { op } = await sinAutorizar();
    await aviso();
    await screen.findByRole('img', { name: /^Código QR de / });
    const suelta = op.retener('consultarCodigoAparato');
    await avanzar(5000);
    expect(op.cuantas('consultarCodigoAparato')).toBe(1);
    // Cambia de pantalla (alguien más lo autorizó) con la respuesta todavía en el aire.
    op.aparato.aprobar();
    const antes = op.llamadas.length;
    act(() => suelta());
    await avanzar(60_000);
    expect(screen.queryByText(/Seguimos intentando/)).toBeNull();
    expect(op.llamadas.length).toBeLessThanOrEqual(antes + 3);
  });
});

describe('aparato autorizado (AC-41.4)', () => {
  // @ac AC-41.4
  it('la entrada es la de siempre y no pide ningún código', async () => {
    const { op, u } = await montar({ autenticado: false, esperarMesas: false });
    expect(await screen.findByRole('heading', { name: '¿Quién eres?' })).toBeInTheDocument();
    await entrarConPin(u, 'Luis Ortega');
    expect(await screen.findByRole('heading', { name: 'Mesas' })).toBeInTheDocument();
    expect(op.cuantas('pedirCodigoAparato')).toBe(0);
    expect(op.cuantas('consultarCodigoAparato')).toBe(0);
  });
});

describe('baja o vencimiento del aparato: la vuelta al aviso desde cualquier pantalla (AC-41.3, AC-41.5, AC-41.11)', () => {
  const quieto = async (op: Awaited<ReturnType<typeof montar>>['op']) => {
    // «Nada pidiendo»: ni lecturas ni la lista de nombres ni reentrada al PIN.
    const sellos = ['mesas', 'comandas', 'personal', 'entrar', 'mesa'] as const;
    const antes = sellos.map((m) => op.cuantas(m));
    await avanzar(120_000);
    expect(sellos.map((m) => op.cuantas(m))).toEqual(antes);
    expect(screen.queryByRole('heading', { name: '¿Quién eres?' })).toBeNull();
    expect(screen.queryByRole('button', { name: '1' })).toBeNull();
  };

  // @ac AC-41.5
  it('el `fin` de la línea con su motivo vuelve al aviso desde las mesas, sin reentrada al PIN', async () => {
    const { op } = await montar();
    op.aparato.darDeBaja(); // la línea abierta recibe `fin` con `aparato_no_autorizado`
    await aviso();
    expect(await screen.findByRole('img', { name: /^Código QR de / })).toBeInTheDocument();
    expect(op.linea.abiertas()).toHaveLength(0);
    await quieto(op);
  });

  // @ac AC-41.5
  it('un 403 de una lectura (sin `fin`) también vuelve al aviso', async () => {
    const { op } = await montar();
    op.aparato.darDeBaja(false);
    op.crearComanda(2); // un aviso de la línea → el piso relee → 403
    await aviso();
    await quieto(op);
  });

  // @ac AC-41.3
  it('desde el detalle de una mesa', async () => {
    const { op } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Ana' }, { alias: 'Beto' }]));
    op.aparato.darDeBaja(false);
    op.crearComanda(2);
    await aviso();
    await quieto(op);
  });

  // @ac AC-41.11
  it('desde la lista de nombres: el 403 de `GET /personal` no se pinta como error de carga', async () => {
    // El aparato se da de baja entre el 401 de las mesas y la petición de los nombres.
    const { op } = await montar({
      autenticado: false,
      esperarMesas: false,
      preparar: (o) => {
        const personal = o.servicio.personal;
        o.servicio.personal = async (...a) => {
          o.aparato.darDeBaja(false);
          return personal(...a);
        };
      },
    });
    await aviso();
    expect(screen.queryByText(/No pudimos abrir la lista/)).toBeNull();
    await quieto(op);
  });

  // @ac AC-41.3
  it('desde el teclado del PIN: el 403 de `entrar` vuelve al aviso y no se llama «PIN incorrecto»', async () => {
    const { op, u } = await montar({ autenticado: false, esperarMesas: false });
    await u.click(await screen.findByRole('button', { name: 'Entrar como Luis Ortega' }));
    op.aparato.darDeBaja(false);
    for (const d of '1234') await u.click(screen.getByRole('button', { name: d }));
    await u.click(screen.getByRole('button', { name: 'Entrar' }));
    await aviso();
    expect(screen.queryByText(/PIN incorrecto/)).toBeNull();
    await quieto(op);
  });

  // @ac AC-41.5
  it('desde el turno del capitán', async () => {
    const { op, u } = await montar({ rol: 'capitan' });
    await u.click(screen.getByRole('button', { name: 'Turno' }));
    op.aparato.darDeBaja(false);
    op.crearComanda(2);
    await aviso();
    await quieto(op);
  });

  // @ac AC-41.9
  it('el aparato de otro restaurante es uno no autorizado: el 403 de la lista de nombres lleva al aviso de éste', async () => {
    const { op } = await sinAutorizar({ ruta: `/staff/${SLUG_SIMULADO}` });
    await aviso();
    expect(op.cuantas('personal')).toBe(0);
  });

  // @ac AC-41.11
  it('al autorizarlo de nuevo, una respuesta vieja del aparato anterior no lo vuelve a tumbar', async () => {
    const { op } = await montar();
    const suelta = op.retener('mesas');
    op.aparato.darDeBaja(false);
    op.crearComanda(2); // el piso relee: `mesas` dice 403 pero su respuesta queda en el aire
    // Desde el heredado de T-3.7 las comandas se leen **después** de las mesas: el aviso lo abre el `fin` de la línea.
    op.linea.terminar('aparato_no_autorizado');
    await aviso();
    op.aparato.aprobar(); // sin código pedido todavía: pide uno primero
    await avanzar(1);
    suelta();
    await avanzar(1000);
    expect(op.cuantas('pedirCodigoAparato')).toBeGreaterThanOrEqual(1);
  });
});

describe('un 403 del aparato no es el 401 de la persona', () => {
  it('el 401 manda al PIN y el 403 al aviso; son clases distintas', async () => {
    const { op } = await montar();
    op.vencerSesion();
    op.crearComanda(2);
    expect(await screen.findByRole('heading', { name: '¿Quién eres?' })).toBeInTheDocument();
    expect(op.cuantas('pedirCodigoAparato')).toBe(0);
  });

  it('clasificarFallo lo reconoce y esRechazoDeAparato exige estado y código', () => {
    expect(clasificarFallo(rechazo())).toEqual({ tipo: 'error', texto: 'Este aparato ya no está autorizado.' });
    expect(esRechazoDeAparato(rechazo())).toBe(true);
    expect(esRechazoDeAparato(new ErrorApi(403, 'ORIGEN_NO_PERMITIDO', 'x'))).toBe(false);
    expect(esRechazoDeAparato(new ErrorApi(401, 'APARATO_NO_AUTORIZADO', 'x'))).toBe(false);
    expect(esRechazoDeAparato(new Error('x'))).toBe(false);
  });
});

describe('cliente y mock del aparato', () => {
  it('el mock cumple el contrato (Ajv contra mocks/openapi.json)', async () => {
    const op = crearServicioOpSimulado({ aparato: 'sin_autorizar' });
    const ok = (nombre: string, valor: unknown) => {
      const r = validador(nombre)(valor);
      expect(r.valido, `${nombre}: ${r.errores}`).toBe(true);
    };
    ok('CodigoAparatoRespuesta', await op.servicio.pedirCodigoAparato(SLUG_SIMULADO));
    ok('EstadoCodigoAparato', await op.servicio.consultarCodigoAparato());
    op.aparato.aprobar();
    ok('EstadoCodigoAparato', await op.servicio.consultarCodigoAparato());
    await expect(op.servicio.mesas(null)).resolves.toBeTruthy();
    op.aparato.darDeBaja(false);
    await expect(op.servicio.mesas(null)).rejects.toMatchObject({ estado: 403, codigo: 'APARATO_NO_AUTORIZADO' });
    await expect(op.servicio.personal(SLUG_SIMULADO)).rejects.toMatchObject({ estado: 403 });
  });

  it('pide POST /op/aparatos/codigo con el slug y GET /op/aparatos/codigo, con la cookie del propio origen', async () => {
    const op = crearServicioOpSimulado({ aparato: 'sin_autorizar' });
    const codigo = await op.servicio.pedirCodigoAparato(SLUG_SIMULADO);
    const buscar = vi.fn(async (_url: string, init?: RequestInit) =>
      new Response(JSON.stringify(init?.method === 'POST' ? codigo : { estado: 'pendiente', vence_en: null }), { status: init?.method === 'POST' ? 201 : 200, headers: { 'Content-Type': 'application/json' } }),
    );
    const servicio = crearServicioOp(buscar as unknown as typeof fetch);
    await servicio.pedirCodigoAparato('la-ceiba');
    await servicio.consultarCodigoAparato();
    const [[urlP, initP], [urlG, initG]] = buscar.mock.calls as unknown as [string, RequestInit][];
    expect(urlP).toBe('/api/v1/op/aparatos/codigo');
    expect(initP.method).toBe('POST');
    expect(JSON.parse(String(initP.body))).toEqual({ slug: 'la-ceiba' });
    expect(urlG).toBe('/api/v1/op/aparatos/codigo');
    expect(initG.method).toBe('GET');
    expect(initP.credentials).toBe('same-origin');
    expect((initP.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it('una respuesta con la forma equivocada es un error, no un código', async () => {
    const buscar = vi.fn(async () => new Response(JSON.stringify({ codigo: 'https://x.test', vence_en: 'x', consulta_cada_s: 5 }), { status: 201, headers: { 'Content-Type': 'application/json' } }));
    const servicio = crearServicioOp(buscar as unknown as typeof fetch);
    await expect(servicio.pedirCodigoAparato('la-ceiba')).rejects.toBeInstanceOf(ErrorApi);
  });
});


describe('el canal reconoce todo motivo de `fin` del contrato', () => {
  // Regresión de T-3.29: un motivo que no estaba en `motivosDeFin` (canal.ts) se descartaba y la línea no volvía al aviso.
  it('cada motivo del enum de Fin está en motivosDeFin', async () => {
    const { esquema } = await import('../admin/gestion/utilesContrato');
    const { motivosDeFin } = await import('../compartido/eventos/canal');
    const enumDelContrato = (esquema('Fin').properties.motivo as { enum: string[] }).enum;
    expect(enumDelContrato.length).toBeGreaterThan(0);
    for (const m of enumDelContrato) expect(motivosDeFin).toContain(m);
    expect(motivosDeFin).toContain('aparato_no_autorizado');
  });
});


// --- Ronda de la maestra (B2, C1, C2) ---------------------------------------------------------------------------------

const montarAviso = (op: ReturnType<typeof crearServicioOpSimulado>, alAutorizar = vi.fn<() => void>(), estricto = false) => {
  const el = <AparatoNoAutorizado servicio={op.servicio} slug={SLUG_SIMULADO} onAutorizado={alAutorizar} />;
  return { alAutorizar, ...render(estricto ? <StrictMode>{el}</StrictMode> : el) };
};

describe('el `fin` solo, sin que las lecturas den 403 (AC-41.5)', () => {
  // @ac AC-41.5
  it('con las lecturas en 200, el `fin` con `aparato_no_autorizado` por sí solo vuelve al aviso y nada reentra', async () => {
    const { op } = await montar();
    const suelta = op.retener('pedirCodigoAparato'); // el aviso se queda en «preparando» y se pueden contar las llamadas
    op.linea.terminar('aparato_no_autorizado');
    await aviso();
    expect(op.aparato.autorizado).toBe(true); // el servidor sigue contestando 200: sólo el `fin` mandó
    const sellos = ['mesas', 'comandas', 'personal', 'entrar', 'mesa'] as const;
    const antes = sellos.map((m) => op.cuantas(m));
    await avanzar(120_000);
    expect(sellos.map((m) => op.cuantas(m))).toEqual(antes);
    expect(screen.queryByRole('heading', { name: '¿Quién eres?' })).toBeNull();
    act(() => suelta());
  });
});

describe('la generación: una respuesta anterior a la autorización no vuelve a tumbar (AC-41.11)', () => {
  // @ac AC-41.11
  it('una lectura vieja que tarda en decir 403 no devuelve al aviso a un aparato recién autorizado', async () => {
    const { op } = await montar();
    const suelta = op.retener('mesas');
    op.aparato.darDeBaja(false);
    op.crearComanda(2); // el piso relee: `mesas` dice 403 pero su respuesta queda en el aire
    // Desde el heredado de T-3.7 las comandas se leen **después** de las mesas: el aviso lo abre el `fin` de la línea.
    op.linea.terminar('aparato_no_autorizado');
    await aviso();
    await screen.findByRole('img', { name: /^Código QR de / });
    op.aparato.aprobar();
    await avanzar(5000);
    expect(await screen.findByRole('heading', { name: '¿Quién eres?' })).toBeInTheDocument();
    act(() => suelta()); // llega el 403 viejo
    await avanzar(2000);
    expect(screen.getByRole('heading', { name: '¿Quién eres?' })).toBeInTheDocument();
    expect(op.cuantas('pedirCodigoAparato')).toBe(1);
  });
});

describe('desmontar de verdad el aviso', () => {
  // @ac AC-41.1
  it('con el código a la vista, desmontar frena la espera y aborta la pregunta en vuelo', async () => {
    const op = crearServicioOpSimulado({ aparato: 'sin_autorizar' });
    const consultar = op.servicio.consultarCodigoAparato;
    const senales: (AbortSignal | undefined)[] = [];
    op.servicio.consultarCodigoAparato = (signal) => {
      senales.push(signal);
      return consultar(signal);
    };
    const suelta = op.retener('consultarCodigoAparato');
    const { unmount } = montarAviso(op);
    await screen.findByRole('img', { name: /^Código QR de / });
    await avanzar(5000);
    expect(senales).toHaveLength(1);
    unmount();
    expect(senales[0]!.aborted).toBe(true);
    act(() => suelta());
    await avanzar(120_000);
    expect(op.cuantas('consultarCodigoAparato')).toBe(1);
    expect(op.cuantas('pedirCodigoAparato')).toBe(1);
  });

  // @ac AC-41.1
  it('desmontar tras el código frena la espera aunque nada esté en vuelo', async () => {
    const op = crearServicioOpSimulado({ aparato: 'sin_autorizar' });
    const { unmount } = montarAviso(op);
    await screen.findByRole('img', { name: /^Código QR de / });
    unmount();
    await avanzar(120_000);
    expect(op.cuantas('consultarCodigoAparato')).toBe(0);
    expect(op.cuantas('pedirCodigoAparato')).toBe(1);
  });

  // @ac AC-41.2
  it('con el POST retenido, desmontar lo aborta y su respuesta tardía no hace nada (ni pasa a la lista)', async () => {
    const op = crearServicioOpSimulado({ aparato: 'sin_autorizar' });
    const pedir = op.servicio.pedirCodigoAparato;
    let senal: AbortSignal | undefined;
    op.servicio.pedirCodigoAparato = (slug, signal) => {
      senal = signal;
      return pedir(slug, signal);
    };
    op.fallarSiguiente('pedirCodigoAparato', new ErrorApi(409, 'APARATO_YA_AUTORIZADO', 'Ya autorizado.'));
    const suelta = op.retener('pedirCodigoAparato');
    const { unmount, alAutorizar } = montarAviso(op);
    await avanzar(1);
    expect(op.cuantas('pedirCodigoAparato')).toBe(1);
    unmount();
    expect(senal!.aborted).toBe(true);
    act(() => suelta());
    await avanzar(10_000);
    expect(alAutorizar).not.toHaveBeenCalled();
    expect(op.cuantas('consultarCodigoAparato')).toBe(0);
  });

  // @ac AC-41.1
  it('si nace oculta y se desmonta, hacerse visible después no pide el código', async () => {
    visibilidad = 'hidden';
    const op = crearServicioOpSimulado({ aparato: 'sin_autorizar' });
    const { unmount } = montarAviso(op);
    await avanzar(1000);
    unmount();
    verse('visible');
    await avanzar(1000);
    expect(op.cuantas('pedirCodigoAparato')).toBe(0);
  });
});

describe('no pedir el código con la página oculta (AC-41.1)', () => {
  // @ac AC-41.1
  it('el componente nace oculto: 0 POST hasta verse; entonces 1', async () => {
    visibilidad = 'hidden';
    const op = crearServicioOpSimulado({ aparato: 'sin_autorizar' });
    montarAviso(op);
    await avanzar(60_000);
    expect(op.cuantas('pedirCodigoAparato')).toBe(0);
    verse('visible');
    await avanzar(1);
    expect(await screen.findByRole('img', { name: /^Código QR de / })).toBeInTheDocument();
    expect(op.cuantas('pedirCodigoAparato')).toBe(1);
  });
});

describe('un solo POST por visita (C2)', () => {
  it('montar y desmontar en el mismo tic no pide el código', async () => {
    const op = crearServicioOpSimulado({ aparato: 'sin_autorizar' });
    const { unmount } = montarAviso(op);
    unmount();
    await avanzar(1000);
    expect(op.cuantas('pedirCodigoAparato')).toBe(0);
  });

  it('montar y dejar correr pide un código, también con StrictMode', async () => {
    const op = crearServicioOpSimulado({ aparato: 'sin_autorizar' });
    montarAviso(op, undefined, true);
    await screen.findByRole('img', { name: /^Código QR de / });
    await avanzar(1000);
    expect(op.cuantas('pedirCodigoAparato')).toBe(1);
  });
});

describe('fallos al pedir el código y 4xx definitivos al consultarlo', () => {
  it('429 al pedir dice «Demasiados intentos seguidos» con «Volver a intentar»; 503 da el genérico', async () => {
    const { u } = await sinAutorizar({ preparar: (o) => o.fallarSiguiente('pedirCodigoAparato', new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'x', {}, null, 3)) });
    expect(await screen.findByRole('alert')).toHaveTextContent('Demasiados intentos seguidos');
    await u.click(screen.getByRole('button', { name: 'Volver a intentar' }));
    await screen.findByRole('img', { name: /^Código QR de / });
  });

  it('503 al pedir el código: el mensaje genérico, sin el del servidor', async () => {
    await sinAutorizar({ preparar: (o) => o.fallarSiguiente('pedirCodigoAparato', new ErrorApi(503, 'X', 'detalle interno')) });
    const alerta = await screen.findByRole('alert');
    expect(alerta).toHaveTextContent('No pudimos pedir el código');
    expect(alerta).not.toHaveTextContent('detalle interno');
  });

  // @ac AC-41.1
  it.each([400, 403, 404])('un %i al consultar el código no se cura reintentando: pide uno nuevo', async (estado) => {
    const { op, u } = await sinAutorizar();
    await screen.findByRole('img', { name: /^Código QR de / });
    op.fallarSiguiente('consultarCodigoAparato', new ErrorApi(estado, 'OTRO', 'x'));
    await avanzar(5000);
    expect(await screen.findByRole('heading', { name: 'El código venció' })).toBeInTheDocument();
    const preguntas = op.cuantas('consultarCodigoAparato');
    await avanzar(60_000);
    expect(op.cuantas('consultarCodigoAparato')).toBe(preguntas);
    await u.click(screen.getByRole('button', { name: 'Pedir un código nuevo' }));
    expect(await screen.findByRole('img', { name: /^Código QR de / })).toBeInTheDocument();
  });

  it.each([408, 429, 503])('un %i al consultar sigue en la espera con su aviso', async (estado) => {
    const { op } = await sinAutorizar();
    await screen.findByRole('img', { name: /^Código QR de / });
    op.fallarSiguiente('consultarCodigoAparato', new ErrorApi(estado, 'X', 'x'));
    await avanzar(5000);
    expect(await screen.findByText('No pudimos revisar la autorización. Seguimos intentando.')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'El código venció' })).toBeNull();
  });

  it('sin red al consultar: «Sin conexión. Seguimos intentando.»', async () => {
    const { op } = await sinAutorizar();
    await screen.findByRole('img', { name: /^Código QR de / });
    op.fallarSiguiente('consultarCodigoAparato', new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'x'));
    await avanzar(5000);
    expect(await screen.findByText('Sin conexión. Seguimos intentando.')).toBeInTheDocument();
  });

  it('un 429 con Retry-After no vuelve a preguntar antes de ese plazo', async () => {
    const { op } = await sinAutorizar();
    await screen.findByRole('img', { name: /^Código QR de / });
    op.fallarSiguiente('consultarCodigoAparato', new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'x', {}, null, 30));
    await avanzar(5000);
    expect(op.cuantas('consultarCodigoAparato')).toBe(1);
    await avanzar(25_000);
    expect(op.cuantas('consultarCodigoAparato')).toBe(1);
    await avanzar(6000);
    expect(op.cuantas('consultarCodigoAparato')).toBe(2);
  });
});

describe('cada llamada del servicio pasa por la guarda del aparato (AC-41.3)', () => {
  // @ac AC-41.3
  it('el 403 de una acción del detalle lleva al aviso', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Ana' }]));
    op.retener('pedirCodigoAparato'); // el aviso queda en «preparando» (el mock sigue autorizado)
    op.fallarSiguiente('cerrarCuenta', rechazo());
    await u.click(screen.getByRole('button', { name: 'Cerrar la cuenta de Ana' }));
    await aviso();
  });

  // @ac AC-41.3
  it('el 403 de `resumen` (Turno) lleva al aviso', async () => {
    const { op, u } = await montar({ rol: 'capitan' });
    op.retener('pedirCodigoAparato');
    op.fallarSiguiente('resumen', rechazo());
    await u.click(screen.getByRole('button', { name: 'Turno' }));
    await aviso();
  });

  // @ac AC-41.3
  it('el 403 de `marcarDisponible` (Agotado) lleva al aviso', async () => {
    const { op, u } = await montar();
    await u.click(screen.getByRole('button', { name: 'Agotado' }));
    await avanzar(400);
    const interruptor = await screen.findByRole('switch', { name: 'Cochinita pibil: agotado' });
    op.retener('pedirCodigoAparato');
    op.fallarSiguiente('marcarDisponible', rechazo());
    await u.click(interruptor);
    await aviso();
  });
});
