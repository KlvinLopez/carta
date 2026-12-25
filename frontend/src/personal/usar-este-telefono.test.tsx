import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { validador } from '../admin/gestion/utilesContrato';
import { ErrorApi, ESTADO_SIN_RED } from '../compartido/http';
import { crearServicioOpSimulado, SLUG_SIMULADO } from '../mocks/servicioOpSimulado';
import { ENLACE_SIN_USO } from './AparatoNoAutorizado';
import { leerEnlaceDeEsteTelefono, soltarEnlaceDeEsteTelefono } from './enlace';
import { hayEntradaVigente } from './entradaEnEsteTelefono';
import { crearServicioOp } from './servicio';
import { ESPERA_ANTES_DE_USARLO_MS } from './UsarEsteTelefono';
import { avanzar, entrarConPin, montar, ocultar, screen } from './utilesPrueba';

const SECRETO = 'Zx9_'.repeat(10) + 'abc';
const OTRO_SECRETO = 'Yw8-'.repeat(10) + 'def';
const RUTA = `/staff/${SLUG_SIMULADO}`;

const abrir = (fragmento: string, ruta = RUTA) => window.history.replaceState(null, '', ruta + fragmento);
/** Lo que hace `main.tsx` antes de pintar, y después la app del personal en un teléfono sin autorizar. */
async function llegar(opciones: Parameters<typeof montar>[0] = {}, secreto = SECRETO) {
  abrir(`#pase=${secreto}`);
  leerEnlaceDeEsteTelefono();
  return montar({ aparato: 'sin_autorizar', autenticado: false, esperarMesas: false, enlace: { secreto: SECRETO }, ...opciones });
}
const pregunta = () => screen.findByRole('heading', { name: '¿Usar este teléfono en La Ceiba?' });
const nombres = () => screen.findByRole('heading', { name: '¿Quién eres?' });
const pantallaDelCodigo = () => screen.findByRole('img', { name: /^Código QR de / });
const boton = (nombre: string) => screen.getByRole('button', { name: nombre });
type Persona = Awaited<ReturnType<typeof montar>>['u'];
/** Como una persona: cuando el botón ya responde. */
async function decirQueSi(u: Persona) {
  await vi.waitFor(() => expect(boton('Sí, usarlo')).not.toHaveAttribute('aria-disabled'));
  await u.click(boton('Sí, usarlo'));
}
const sinRed = () => new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'Sin conexión.');
const metodos = (op: { llamadas: { metodo: string }[] }) => op.llamadas.map((l) => l.metodo);
/** Todo lo que el navegador guarda o enseña de esta página. */
const aLaVista = () =>
  [window.location.href, document.title, document.documentElement.outerHTML, JSON.stringify({ ...window.localStorage }), JSON.stringify({ ...window.sessionStorage }), JSON.stringify(window.history.state)].join('\n');

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  soltarEnlaceDeEsteTelefono();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.useRealTimers();
  soltarEnlaceDeEsteTelefono();
  window.history.replaceState(null, '', '/');
});

describe('el enlace (AC-41.16)', () => {
  // @ac AC-41.16
  it('sale de la barra al leerlo, se recuerda sólo en memoria y se suelta', () => {
    const entradas = window.history.length;
    abrir(`?x=1#pase=${SECRETO}`);
    expect(leerEnlaceDeEsteTelefono()).toEqual({ secreto: SECRETO });
    expect(window.location.pathname + window.location.search + window.location.hash).toBe(`${RUTA}?x=1`);
    expect(window.history.length).toBe(entradas);
    expect(aLaVista()).not.toContain(SECRETO);
    expect(leerEnlaceDeEsteTelefono()).toEqual({ secreto: SECRETO });
    soltarEnlaceDeEsteTelefono();
    expect(leerEnlaceDeEsteTelefono()).toBeNull();
  });

  it('el fragmento de otra área ni se lee ni se quita', () => {
    for (const ruta of ['/m/llave', '/m/abc', '/', '/staffeta/x']) {
      abrir(`#pase=${SECRETO}`, ruta);
      expect(leerEnlaceDeEsteTelefono()).toBeNull();
      expect(window.location.hash).toBe(`#pase=${SECRETO}`);
    }
  });

  it('uno sin la forma del nuestro sale de la barra igual y no se manda', () => {
    for (const malo of ['', SECRETO.slice(1), `${SECRETO}a`, `${SECRETO}&x=1`, `${SECRETO.slice(3)}%20'`]) {
      soltarEnlaceDeEsteTelefono();
      abrir(`#pase=${malo}`);
      expect(leerEnlaceDeEsteTelefono()).toEqual({ secreto: null });
      expect(window.location.hash).toBe('');
    }
    soltarEnlaceDeEsteTelefono();
    abrir('#otra-cosa');
    expect(leerEnlaceDeEsteTelefono()).toBeNull();
    expect(window.location.hash).toBe('');
  });
});

describe('la pregunta (AC-41.15)', () => {
  // @ac AC-41.15
  it('«Sí, usarlo» autoriza este teléfono sin escribir un código, y sigue pidiendo el PIN', async () => {
    const { op, u } = await llegar();
    const titulo = await pregunta();
    await vi.waitFor(() => expect(titulo).toHaveFocus());
    expect(op.aparato.autorizado).toBe(false);
    await decirQueSi(u);
    await nombres();
    expect(op.aparato.autorizado).toBe(true);
    expect(op.cuantas('canjearPase')).toBe(1);
    expect(op.cuantas('pedirCodigoAparato')).toBe(0);
    expect(screen.queryByRole('heading', { name: 'Mesas' })).toBeNull();
    await entrarConPin(u, 'Luis Ortega');
    await screen.findByRole('heading', { name: 'Mesas' });
  });

  // @ac AC-41.17
  it('abrir el enlace sólo mira: nada más sale al servidor hasta que la persona contesta', async () => {
    const { op } = await llegar();
    await pregunta();
    await act(() => vi.advanceTimersByTimeAsync(90_000));
    expect(new Set(metodos(op))).toEqual(new Set(['mirarPase']));
    expect(op.aparato.autorizado).toBe(false);
  });

  // @ac AC-41.17
  it('si dejará de servir en otro restaurante lo dice arriba de los botones, y «No» lo deja todo como estaba', async () => {
    const { op, u } = await llegar({ enlace: { secreto: SECRETO, otro: 'El Farolito' } });
    await pregunta();
    const aviso = screen.getByText('Este teléfono dejará de servir en El Farolito.');
    expect(aviso.compareDocumentPosition(boton('Sí, usarlo')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await u.click(boton('No'));
    // Lo que esta entrada enseña sin el enlace: el código de siempre, sin decir que algo falló.
    await pantallaDelCodigo();
    expect(screen.queryByText(ENLACE_SIN_USO)).toBeNull();
    expect(op.cuantas('canjearPase')).toBe(0);
    expect(op.aparato.autorizado).toBe(false);
    expect(leerEnlaceDeEsteTelefono()).toBeNull();
  });

  // @ac AC-41.17
  it('dice de qué restaurante es, con su dirección, y cuándo contestar que no: el nombre no es único', async () => {
    await llegar();
    await pregunta();
    expect(screen.getByText(`/staff/${SLUG_SIMULADO}`)).toBeInTheDocument();
    const consejo = screen.getByText('Di que sí sólo si acabas de tocar «Usar este teléfono» en tu panel. Si te mandaron este enlace, toca «No».');
    expect(consejo.compareDocumentPosition(boton('Sí, usarlo')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // @ac AC-41.17
  it('un toque pegado a cuando aparece la pregunta no contesta, y cada uno vuelve a contar', async () => {
    const { op, u } = await llegar();
    await pregunta();
    for (let i = 0; i < 3; i++) {
      await u.click(boton('Sí, usarlo'));
      expect(boton('Sí, usarlo')).toHaveAttribute('aria-disabled', 'true');
      await avanzar(ESPERA_ANTES_DE_USARLO_MS - 200);
    }
    expect(op.cuantas('canjearPase')).toBe(0);
    await avanzar(200);
    await u.click(boton('Sí, usarlo'));
    await nombres();
    expect(op.cuantas('canjearPase')).toBe(1);
  });

  // @ac AC-41.17
  it('tampoco el que despierta el teléfono: al volver a la página se espera otra vez', async () => {
    const { op, u } = await llegar();
    await pregunta();
    await avanzar(ESPERA_ANTES_DE_USARLO_MS);
    ocultar(true);
    await avanzar(5000);
    ocultar(false);
    await u.click(boton('Sí, usarlo'));
    expect(op.cuantas('canjearPase')).toBe(0);
    await avanzar(ESPERA_ANTES_DE_USARLO_MS);
    await u.click(boton('Sí, usarlo'));
    await nombres();
  });

  // @ac AC-41.17
  it('sin otro restaurante no avisa de nada', async () => {
    await llegar();
    await pregunta();
    expect(document.body.textContent).not.toMatch(/dejará de servir/);
  });

  // @ac AC-41.15
  it('un teléfono que ya está autorizado aquí pasa derecho a los nombres, sin preguntar ni gastar el enlace', async () => {
    const { op } = await llegar({ aparato: 'autorizado', autenticado: true });
    await nombres();
    expect(op.cuantas('canjearPase')).toBe(0);
    expect(screen.queryByRole('button', { name: 'Sí, usarlo' })).toBeNull();
  });

  // @ac AC-41.16
  it('dos toques seguidos lo usan una vez, y mientras contesta no se puede decir que no', async () => {
    const { op, u } = await llegar();
    await pregunta();
    await avanzar(ESPERA_ANTES_DE_USARLO_MS);
    const soltar = op.retener('canjearPase');
    await u.dblClick(boton('Sí, usarlo'));
    expect(boton('No')).toBeDisabled();
    soltar();
    await nombres();
    expect(op.cuantas('canjearPase')).toBe(1);
  });

  // @ac AC-41.16
  it('el secreto no queda en la barra, el historial, el título, la página ni lo guardado', async () => {
    const { u } = await llegar();
    await pregunta();
    expect(aLaVista()).not.toContain(SECRETO);
    await decirQueSi(u);
    await nombres();
    expect(aLaVista()).not.toContain(SECRETO);
    expect(leerEnlaceDeEsteTelefono()).toBeNull();
  });

  it('en una pestaña que ya estaba abierta, el mismo enlace pregunta y sale de la barra', async () => {
    window.history.replaceState(null, '', RUTA);
    const { op } = await montar({ aparato: 'sin_autorizar', autenticado: false, esperarMesas: false, enlace: { secreto: SECRETO } });
    await pantallaDelCodigo();
    abrir(`#pase=${SECRETO}`);
    act(() => void window.dispatchEvent(new HashChangeEvent('hashchange')));
    await pregunta();
    expect(window.location.hash).toBe('');
    expect(op.cuantas('mirarPase')).toBe(1);
  });
});

describe('cuando no sirve o no contesta (AC-41.16)', () => {
  it('uno mal formado en una pestaña que ya estaba abierta se dice y sale de la barra', async () => {
    window.history.replaceState(null, '', RUTA);
    const { op } = await montar({ aparato: 'sin_autorizar', autenticado: false, esperarMesas: false });
    await pantallaDelCodigo();
    expect(screen.queryByText(ENLACE_SIN_USO)).toBeNull();
    abrir('#pase=corto');
    act(() => void window.dispatchEvent(new HashChangeEvent('hashchange')));
    expect(await screen.findByText(ENLACE_SIN_USO)).toBeInTheDocument();
    expect(window.location.hash).toBe('');
    expect(op.cuantas('mirarPase')).toBe(0);
  });

  it('lo sigue diciendo aunque falle pedir el código', async () => {
    await llegar({ preparar: (o) => o.fallarSiguiente('pedirCodigoAparato', sinRed()) }, OTRO_SECRETO);
    await screen.findByRole('button', { name: 'Volver a intentar' });
    expect(screen.queryByRole('img', { name: /^Código QR de / })).toBeNull();
    expect(screen.getByText(ENLACE_SIN_USO)).toBeInTheDocument();
  });

  it('deja de decirlo en cuanto el teléfono queda autorizado por el camino de siempre', async () => {
    const { op } = await llegar({ consultaCadaS: 2 }, OTRO_SECRETO);
    await pantallaDelCodigo();
    expect(screen.getByText(ENLACE_SIN_USO)).toBeInTheDocument();
    // Se autorizó y, antes de la primera respuesta buena, dejó de servir: sólo cuenta que se autorizó.
    op.fallarSiguiente('personal', new ErrorApi(403, 'APARATO_NO_AUTORIZADO', 'x'));
    op.fallarSiguiente('pedirCodigoAparato', sinRed());
    op.aparato.aprobar();
    await avanzar(2500);
    expect(op.cuantas('personal')).toBe(1);
    await screen.findByRole('button', { name: 'Volver a intentar' });
    expect(screen.queryByText(ENLACE_SIN_USO)).toBeNull();
  });

  it('en un teléfono que ya servía no reaparece horas después, cuando deja de servir', async () => {
    const { op } = await llegar({ aparato: 'autorizado', autenticado: true }, OTRO_SECRETO);
    await screen.findByRole('heading', { name: 'Mesas' });
    op.aparato.darDeBaja();
    await pantallaDelCodigo();
    expect(screen.queryByText(ENLACE_SIN_USO)).toBeNull();
  });

  // @ac AC-41.16
  it('uno que no sirve lleva al código de siempre y dice qué hacer', async () => {
    const { op } = await llegar({}, OTRO_SECRETO);
    await pantallaDelCodigo();
    expect(screen.getByText(ENLACE_SIN_USO)).toBeInTheDocument();
    expect(op.cuantas('canjearPase')).toBe(0);
    expect(leerEnlaceDeEsteTelefono()).toBeNull();
  });

  it('uno mal formado hace lo mismo sin mandarlo', async () => {
    const { op } = await llegar({}, 'corto');
    await pantallaDelCodigo();
    expect(screen.getByText(ENLACE_SIN_USO)).toBeInTheDocument();
    expect(op.cuantas('mirarPase')).toBe(0);
  });

  // @ac AC-41.16
  it('si venció mientras la persona lo pensaba, también', async () => {
    const { op, u } = await llegar();
    await pregunta();
    op.aparato.vencerEnlace();
    await decirQueSi(u);
    await pantallaDelCodigo();
    expect(screen.getByText(ENLACE_SIN_USO)).toBeInTheDocument();
    expect(op.aparato.autorizado).toBe(false);
  });

  it.each([
    ['sin red', sinRed(), 'Sin conexión. Revisa tu red e inténtalo de nuevo.'],
    ['con un 429', new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'x', {}, null, 5), 'Demasiados intentos seguidos. Espera un momento y vuelve a intentar.'],
    ['con un 408', new ErrorApi(408, 'TIEMPO_AGOTADO', 'x'), 'Algo falló de nuestro lado. Inténtalo de nuevo en un momento.'],
  ])('%s al mirarlo no dice que no sirve, y se vuelve a intentar con el mismo enlace', async (_caso, fallo, mensaje) => {
    const { op, u } = await llegar({ preparar: (o) => o.fallarSiguiente('mirarPase', fallo) });
    await screen.findByRole('heading', { name: 'No pudimos revisar el enlace' });
    expect(screen.getByRole('alert')).toHaveTextContent(mensaje);
    expect(document.body.textContent).not.toMatch(/ya no sirve/);
    await u.click(boton('Volver a intentar'));
    await pregunta();
    expect(op.llamadas.map((l) => [l.metodo, l.argumentos[0]])).toEqual([
      ['mirarPase', SECRETO],
      ['mirarPase', SECRETO],
    ]);
  });

  it('«Usar un código» lleva al código de siempre y olvida el enlace', async () => {
    const { u } = await llegar({ preparar: (o) => o.fallarSiguiente('mirarPase', sinRed()) });
    await u.click(await screen.findByRole('button', { name: 'Usar un código' }));
    await pantallaDelCodigo();
    expect(screen.queryByText(ENLACE_SIN_USO)).toBeNull();
    expect(leerEnlaceDeEsteTelefono()).toBeNull();
  });

  // @ac AC-41.15
  it('si se perdió la respuesta pero quedó autorizado, pasa a los nombres', async () => {
    const { op, u } = await llegar();
    await pregunta();
    op.fallarSiguiente('canjearPase', sinRed());
    op.aparato.autorizar(); // el servidor sí lo hizo
    await decirQueSi(u);
    await nombres();
    expect(op.cuantas('canjearPase')).toBe(1);
  });

  // @ac AC-41.16
  it.each([
    ['sin red', () => sinRed()],
    ['un 502', () => new ErrorApi(502, 'ERROR', 'x')],
    ['un 408', () => new ErrorApi(408, 'TIEMPO_AGOTADO', 'x')],
    ['un 200 que no se puede leer', () => new ErrorApi(200, 'RESPUESTA_INVALIDA', 'x')],
  ])('sin respuesta (%s) y sin quedar, manda al panel: no lo repite ni dice que no se pudo', async (_caso, fallo) => {
    const { op, u } = await llegar();
    await pregunta();
    op.fallarSiguiente('canjearPase', fallo());
    await decirQueSi(u);
    await screen.findByRole('heading', { name: 'Falta un paso' });
    expect(screen.getByRole('alert')).toHaveTextContent('Vuelve a tu panel y toca otra vez «Usar este teléfono».');
    expect(document.body.textContent).not.toMatch(/no se pudo|no pudimos|ya no sirva/i);
    expect([op.cuantas('canjearPase'), op.cuantas('personal')]).toEqual([1, 1]);
  });

  it('sin poder comprobarlo dice que no se sabe y deja revisar otra vez', async () => {
    const { op, u } = await llegar();
    await pregunta();
    op.fallarSiguiente('canjearPase', sinRed());
    op.fallarSiguiente('personal', sinRed());
    await decirQueSi(u);
    await screen.findByRole('heading', { name: 'No sabemos si quedó' });
    op.aparato.autorizar();
    await u.click(boton('Revisar otra vez'));
    await nombres();
    expect(op.cuantas('canjearPase')).toBe(1);
  });

  // @ac AC-41.17
  it('sin respuesta en uno que servía en otro restaurante dice además que quizá ya no sirve ahí', async () => {
    const quiza = 'Puede que este teléfono ya no sirva en El Farolito.';
    const { op, u } = await llegar({ enlace: { secreto: SECRETO, otro: 'El Farolito' } });
    await pregunta();
    expect(screen.queryByText(quiza)).toBeNull();
    op.fallarSiguiente('canjearPase', sinRed());
    op.fallarSiguiente('personal', sinRed());
    await decirQueSi(u);
    await screen.findByRole('heading', { name: 'No sabemos si quedó' });
    expect(screen.getByText(quiza)).toBeInTheDocument();
    await u.click(boton('Revisar otra vez'));
    await screen.findByRole('heading', { name: 'Falta un paso' });
    expect(screen.getByText(quiza)).toBeInTheDocument();
  });

  // @ac AC-41.17
  it('con veinte aparatos no lo dice: ahí no cambió nada', async () => {
    const { u } = await llegar({ enlace: { secreto: SECRETO, otro: 'El Farolito', lleno: true } });
    await pregunta();
    await decirQueSi(u);
    await screen.findByRole('heading', { name: 'Ya no caben más aparatos' });
    expect(document.body.textContent).not.toMatch(/El Farolito/);
  });

  // @ac AC-41.8
  it('con veinte aparatos lo dice con el mensaje del servidor', async () => {
    const { op, u } = await llegar({ enlace: { secreto: SECRETO, lleno: true } });
    await pregunta();
    await decirQueSi(u);
    await screen.findByRole('heading', { name: 'Ya no caben más aparatos' });
    expect(screen.getByRole('alert')).toHaveTextContent('Ya tienes 20 aparatos autorizados. Da de baja uno antes de autorizar otro.');
    expect(op.cuantas('personal')).toBe(0);
    await u.click(boton('Entendido'));
    await pantallaDelCodigo();
    expect(screen.queryByText(ENLACE_SIN_USO)).toBeNull();
    expect(leerEnlaceDeEsteTelefono()).toBeNull();
  });

  it('un 429 no se hizo: se queda en la pregunta y se puede volver a tocar', async () => {
    const { op, u } = await llegar();
    await pregunta();
    op.fallarSiguiente('canjearPase', new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'x', {}, null, 5));
    await decirQueSi(u);
    expect(await screen.findByRole('alert')).toHaveTextContent(/Espera un momento/);
    await decirQueSi(u);
    await nombres();
  });
});

describe('el servicio contra el contrato', () => {
  it('manda el secreto sólo en el cuerpo y valida lo que recibe', async () => {
    const mirado = { restaurante: { nombre: 'La Ceiba', slug: SLUG_SIMULADO }, ya_autorizado: false, dejara_de_servir_en: null };
    const hecho = { restaurante: mirado.restaurante };
    const respuestas: unknown[] = [mirado, hecho, { ...mirado, dejara_de_servir_en: undefined }, {}];
    const buscar = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(respuestas.shift()), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const servicio = crearServicioOp(buscar);
    expect(await servicio.mirarPase(SECRETO, SLUG_SIMULADO)).toEqual(mirado);
    expect(await servicio.canjearPase(SECRETO, SLUG_SIMULADO)).toEqual(hecho);
    await expect(servicio.mirarPase(SECRETO, SLUG_SIMULADO)).rejects.toMatchObject({ codigo: 'RESPUESTA_INVALIDA' });
    await expect(servicio.canjearPase(SECRETO, SLUG_SIMULADO)).rejects.toMatchObject({ codigo: 'RESPUESTA_INVALIDA' });
    const pedidas = buscar.mock.calls.map(([url, init]) => [init?.method, String(url), init?.body]);
    const cuerpo = JSON.stringify({ pase: SECRETO, slug: SLUG_SIMULADO });
    expect(pedidas.slice(0, 2)).toEqual([
      ['POST', '/api/v1/op/aparatos/pase/mirar', cuerpo],
      ['POST', '/api/v1/op/aparatos/pase/canjear', cuerpo],
    ]);
    expect(validador('PresentarPase')(JSON.parse(cuerpo)).valido).toBe(true);
  });

  it('lo que contesta el simulado cumple el contrato', async () => {
    const op = crearServicioOpSimulado({ aparato: 'sin_autorizar', enlace: { secreto: SECRETO, otro: 'El Farolito' } });
    expect(validador('PaseMiradoRespuesta')(await op.servicio.mirarPase(SECRETO, SLUG_SIMULADO)).valido).toBe(true);
    expect(validador('PaseCanjeadoRespuesta')(await op.servicio.canjearPase(SECRETO, SLUG_SIMULADO)).valido).toBe(true);
    // Una sola vez.
    await expect(op.servicio.canjearPase(SECRETO, SLUG_SIMULADO)).rejects.toMatchObject({ estado: 410 });
  });
});

describe('lo que se recordaba de antes (T-4.69)', () => {
  // @ac AC-41.13
  it('autorizar con el enlace olvida la entrada anterior: se pide el PIN, también al recargar', async () => {
    const { u } = await llegar();
    expect(hayEntradaVigente(SLUG_SIMULADO)).toBe(true); // control: alguien había entrado en este teléfono
    await decirQueSi(u);
    await nombres();
    expect(hayEntradaVigente(SLUG_SIMULADO)).toBe(false);
  });
});
