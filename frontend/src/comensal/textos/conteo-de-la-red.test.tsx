/**
 * Apagar el conteo vale también para la red del local (T-4.119, AC-49.32). El teléfono no dice nada aparte: se une **sin**
 * `X-Carta-Conteo`, como cuando el aviso no llegó, y el servidor no cambia. Aquí se mira lo que sale del teléfono y lo que
 * dice el interruptor.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { crearTextosSimulados, SIN_TEXTOS, TEXTOS_PUBLICADOS } from '../../mocks/textosSimulados';
import { crearColaAnalitica } from '../analitica/cola';
import { CLAVE_CONTEO, crearAlmacenConteo } from '../analitica/preferencia';
import { crearServicioEntrada } from '../entrada/servicio';
import { soltarLlaveDelEnlace } from '../llave/enlace';
import { PantallaLlave } from '../llave/PantallaLlave';
import { almacenArmadoDePrueba, botonUnirme, CIFRAS, montarVisita, SECRETO } from '../llave/utilesPrueba';
import { almacenamientoEnMemoria, avanzar } from '../orden/utilesPrueba';
import { ESPERA_TRAS_LLEGAR_MS } from './AlUnirse';
import { ContextoTextos } from './textosDelComensal';
import { BARRA } from '../mesa/utilesPrueba';

const DE_HOY = {
  nombre: 'Contar cómo uso el menú',
  linea: 'Para mejorar el menú: qué abres y cuántas veces, si buscas o filtras y cuánto lo miras antes de unirte. Nunca qué buscaste ni tus alérgenos.',
};
const CON_LA_RED = {
  nombre: 'Contar cómo uso el menú y si entro con el wifi',
  linea:
    'Para mejorar el menú: qué abres y cuántas veces, si buscas o filtras y cuánto lo miras antes de unirte. Al unirte a una mesa también se cuenta, sin decir quién eres, si lo haces con el wifi del restaurante. Nunca qué buscaste ni tus alérgenos.',
};

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  soltarLlaveDelEnlace();
  window.history.pushState(null, '', '/');
  vi.useRealTimers();
});

const publicados = (visto: number | null = null) => crearTextosSimulados({ respuesta: TEXTOS_PUBLICADOS, visto });

/** La cola de verdad de un teléfono que ya sabe del aviso. */
async function colaCon(memoria = almacenamientoEnMemoria()) {
  const s = publicados(3);
  const cola = crearColaAnalitica({ enviar: async () => undefined, enLaMesa: false, aviso: s.textos, conteo: crearAlmacenConteo(() => memoria) });
  s.textos.pedir(() => Promise.reject(new Error('la prueba pone la suya')));
  await avanzar(0);
  return { cola, memoria };
}

describe('la cabecera dice que no se cuente la llegada con el conteo apagado', () => {
  // @ac AC-49.32
  it('apagado no dice qué aviso vio; vuelto a encender, sí', async () => {
    const { cola } = await colaCon();
    expect(cola.conteo()).toBe('aviso/3');
    cola.contar(false);
    expect(cola.conteo()).toBeUndefined();
    cola.contar(true);
    expect(cola.conteo()).toBe('aviso/3');
    cola.detener();
  });

  // @ac AC-49.32
  it('vale lo que se apagó en otra pestaña, sin volver a cargar', async () => {
    const { cola, memoria } = await colaCon();
    crearAlmacenConteo(() => memoria).guardar(false, Date.now());
    expect(cola.conteo()).toBeUndefined();
    cola.detener();
  });

  // @ac AC-49.32
  it('algo guardado que no se entiende cuenta como apagado', async () => {
    const memoria = almacenamientoEnMemoria();
    memoria.setItem(CLAVE_CONTEO, 'no es JSON');
    const { cola } = await colaCon(memoria);
    expect(cola.conteo()).toBeUndefined();
    cola.detener();
  });
});

/** `/m/llave` con la cola, los textos y el cliente de `/p` de verdad, atados como en la app. Sólo la red es de mentira. */
async function montarLlaveDeVerdad(respuestas: (() => Response | Promise<Response>)[]) {
  const texto = publicados();
  const cola = crearColaAnalitica({ enviar: async () => undefined, enLaMesa: false, aviso: texto.textos });
  const enviadas: { conteo: string | undefined; clave: string; cuerpo: Record<string, unknown> }[] = [];
  const buscar = vi.fn(async (_url: string, opciones: RequestInit) => {
    const cabeceras = opciones.headers as Record<string, string>;
    enviadas.push({ conteo: cabeceras['X-Carta-Conteo'], clave: cabeceras['Idempotency-Key']!, cuerpo: JSON.parse(opciones.body as string) });
    return respuestas.shift()!();
  });
  window.history.pushState(null, '', `/m/llave#${SECRETO}`);
  const servicio = crearServicioEntrada(buscar as unknown as typeof fetch, (v) => cola.minutos(v), () => cola.conteo());
  render(
    <ContextoTextos.Provider value={texto.textos}>
      <MemoryRouter initialEntries={['/m/llave']}>
        <Routes>
          <Route path="/m/llave" element={<PantallaLlave servicio={servicio} almacenArmado={almacenArmadoDePrueba().almacen} analitica={cola} />} />
          <Route path="/m/mesa" element={<p>En la mesa</p>} />
        </Routes>
      </MemoryRouter>
    </ContextoTextos.Provider>,
  );
  return { enviadas, u: userEvent.setup({ advanceTimers: vi.advanceTimersByTime }) };
}

const json = (estado: number, cuerpo: unknown) => () => new Response(JSON.stringify(cuerpo), { status: estado, headers: { 'Content-Type': 'application/json' } });
const sinRed = () => Promise.reject(new TypeError('sin red'));
const ENTRA = json(200, {
  sesion: { id: 's1', mesa: { numero: 7 }, restaurante: { nombre: 'La Ceiba', slug: 'la-ceiba' } },
  miembro: { id: 'm1', alias: 'Ana' },
});
const EN_OTRA_MESA = json(409, {
  error: {
    codigo: 'YA_EN_OTRA_MESA',
    mensaje: 'm',
    detalles: { mesa_numero: 7, restaurante: { nombre: 'La Ceiba', slug: 'la-ceiba' }, puede_cambiarse: true, puede_llamar: true },
    request_id: 'r',
  },
});
const elInterruptor = () => screen.findByRole('switch', { name: CON_LA_RED.nombre });
const tocar = async (u: ReturnType<typeof userEvent.setup>, nombre: string) => {
  const boton = await screen.findByRole('button', { name: nombre });
  await screen.findByRole('region', { name: 'Aviso de privacidad' });
  await avanzar(ESPERA_TRAS_LLEGAR_MS);
  await u.click(boton);
};

describe('las formas de unirse que no pasan por la hoja', () => {
  // @ac AC-49.32
  it('en `/m/llave` y en «Cambiarme a esta mesa», apagado no se manda', async () => {
    const m = await montarLlaveDeVerdad([EN_OTRA_MESA, ENTRA]);
    await m.u.click(await elInterruptor());
    await tocar(m.u, 'Unirme a la mesa');
    await screen.findByRole('button', { name: 'Cambiarme a esta mesa' });
    await tocar(m.u, 'Cambiarme a esta mesa');
    await screen.findByText('En la mesa');
    expect(m.enviadas.map((e) => [e.cuerpo.cambiarme ?? false, e.conteo])).toEqual([
      [false, undefined],
      [true, undefined],
    ]);
  });

  // @ac AC-49.32
  it('encendido se manda, y si se apaga entre dos intentos con la misma clave, el segundo ya no', async () => {
    const m = await montarLlaveDeVerdad([sinRed, ENTRA]);
    await tocar(m.u, 'Unirme a la mesa');
    expect(await screen.findByRole('alert')).toHaveTextContent('Sin conexión');
    await m.u.click(await elInterruptor());
    await tocar(m.u, 'Unirme a la mesa');
    await screen.findByText('En la mesa');
    expect(m.enviadas.map((e) => e.conteo)).toEqual(['aviso/3', undefined]);
    expect(m.enviadas[1]!.clave).toBe(m.enviadas[0]!.clave);
  });
});

const hoja = () => screen.findByRole('dialog', { name: 'Mis ajustes' });
const abrir = async () => fireEvent.click(await screen.findByRole('button', { name: 'Mis ajustes' }));
const cerrar = async () => {
  fireEvent.click(within(await hoja()).getByRole('button', { name: 'Cerrar mis ajustes' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
};
async function loQueDice(texto: { nombre: string; linea: string }) {
  const interruptor = within(await hoja()).getByRole('switch');
  expect(interruptor).toHaveAccessibleName(texto.nombre);
  expect(interruptor).toHaveAccessibleDescription(texto.linea);
}

describe('el interruptor dice las dos cosas sólo cuando las dos pueden pasar', () => {
  // @ac AC-49.32
  it('publicados, el nombre y la línea dicen las dos', async () => {
    const s = publicados();
    await montarVisita({ textos: s.textos });
    await vi.waitFor(() => expect(s.textos.leer().publicados).not.toBeNull()); // los pide con el menú ya pintado
    await abrir();
    await loQueDice(CON_LA_RED);
  });

  // @ac AC-49.5
  it.each([
    ['sin publicar', SIN_TEXTOS],
    ['sin saber', undefined],
  ])('%s, los de hoy: apagarlo ahí no quita la llegada', async (_nombre, respuesta) => {
    await montarVisita({ textos: crearTextosSimulados({ respuesta }).textos });
    await abrir();
    await loQueDice(DE_HOY);
  });

  it('si se sabe con la hoja abierta no cambia bajo el dedo; al volver a abrirla, sí', async () => {
    const s = crearTextosSimulados();
    await montarVisita({ textos: s.textos });
    await vi.waitFor(() => expect(s.peticiones()).toBe(1));
    await abrir();
    await loQueDice(DE_HOY);
    await act(async () => s.contestar(TEXTOS_PUBLICADOS));
    await loQueDice(DE_HOY);
    await cerrar();
    await abrir();
    await loQueDice(CON_LA_RED);
  });
});

describe('apagarlo no cambia lo que se le enseñó', () => {
  // @ac AC-49.32
  it('apagado junto al botón, el aviso queda enseñado y no vuelve a salir en la mesa', async () => {
    const s = publicados();
    const cola = crearColaAnalitica({ enviar: async () => undefined, enLaMesa: false, aviso: s.textos });
    const m = await montarVisita({ textos: s.textos, analitica: cola });
    m.entrada.darLlave({ cifras: CIFRAS, secreto: SECRETO, cupo: 4 });
    await m.u.click(await botonUnirme());
    await m.u.click(screen.getByRole('switch', { name: CON_LA_RED.nombre }));
    await avanzar(ESPERA_TRAS_LLEGAR_MS);
    await m.u.type(screen.getByLabelText('Las seis cifras de la entrada'), CIFRAS);
    await m.u.click(screen.getByRole('button', { name: 'Entrar a la mesa' }));
    await screen.findByRole('button', { name: BARRA });
    await avanzar(1_000);
    expect(s.guardado()).toBe('3');
    expect(screen.queryByRole('button', { name: 'Leer el aviso' })).toBeNull();
    cola.detener();
  });
});
