/**
 * La lectura suelta de la mesa que usa «Yo pago la de Ana» (`useEntrada.releer`, T-4.53) y lo que T-4.52 cambió del
 * nombre: a quien ya no está en la mesa no se le deja cambiarlo, y el «●» con que Carta numera no se puede escribir.
 */
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { crearServidorDeLineas } from '../../mocks/lineaSimulada';
import { CODIGO_SEMILLA, crearServicioEntradaSimulado, errorSimulado, sinLlaves } from '../../mocks/servicioEntradaSimulado';
import { PantallaEntrada } from './PantallaEntrada';
import { VERSION_DE_NINGUNA, type Relectura, type RespuestaEstado, type ServicioEntrada, type SesionEstado } from './servicio';
import { useEntrada } from './useEntrada';

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.useRealTimers();
});

const YO = { id: 'm-1', alias: 'Viejo', color_avatar: '#4F1728', rol: 'host' as const };
const SESION = { id: 's-1', estado: 'activa' as const, mesa: { numero: 7, capacidad: 4 }, restaurante: { id: 'r', nombre: 'La Ceiba', slug: 'la-ceiba', logo_url: null, tema: 'vino' } };
/** Un estado de una sola versión: el nombre dice la de la mesa y el platillo, la de la orden propia. */
const deLaVersion = (v: string): SesionEstado => ({ ...estadoCon(v), mi_orden: { estado: 'armando', items: [{ id: v }] } as unknown as SesionEstado['mi_orden'] });
const estadoCon = (alias: string, id = SESION.id): SesionEstado => ({ id, estado: 'activa', mesa: SESION.mesa, yo: YO.id, listos: 0, total_miembros: 1, miembros: [{ ...YO, alias, estado: 'armando' }] });

/** Cada lectura de la mesa queda pendiente hasta que la prueba la contesta. La primera es la del canal. */
function guion(modo: 'no_existe' | 'normal' = 'no_existe', anunciada = () => '"x"') {
  const lineas = crearServidorDeLineas(anunciada, { modo });
  const lecturas: { etag: string | null; esperada?: string | null; traer: (e: SesionEstado, etag?: string) => void; responder: (v: string) => void; fallar: (error: unknown) => void }[] = [];
  const servicio: ServicioEntrada = {
    ...sinLlaves,
    async entrar() {
      return { sesion: SESION, miembro: YO };
    },
    estado(etag, _signal, esperada) {
      return new Promise<RespuestaEstado>((resolver, rechazar) => {
        const traer = (e: SesionEstado, suEtag = `"${lecturas.length}"`) => resolver({ sinCambios: false, estado: e, etag: suEtag });
        /** Como el servidor: 304 si lo que mandó el teléfono es la versión `v`. */
        const responder = (v: string) => (etag === `"${v}"` ? resolver({ sinCambios: true }) : traer(deLaVersion(v), `"${v}"`));
        lecturas.push({ etag, esperada, traer, responder, fallar: rechazar });
      });
    },
    async cambiarAlias(alias) {
      return { ...YO, alias };
    },
    salir: () => Promise.reject(new Error('no se usa')),
    abrirLinea: () => lineas.abrir('/api/v1/p/sesion/eventos'),
  };
  return { servicio, lecturas, lineas };
}

/** La mesa a la vista, con la lectura del canal todavía pendiente (`lecturas[0]`). */
async function enLaMesa(...linea: Parameters<typeof guion>) {
  const g = guion(...linea);
  const h = renderHook(() => useEntrada(CODIGO_SEMILLA, g.servicio));
  await waitFor(() => expect(h.result.current.vista.fase).toBe('lista'));
  await waitFor(() => expect(g.lecturas).toHaveLength(1));
  return { ...g, h };
}
/** Lo mismo en `/m/mesa`, donde la mesa es la de la cookie (T-4.145); `pasar` recibe la otra mesa. */
async function enLaMesaDelPase() {
  const g = guion('normal', () => '"1"');
  const pasar = vi.fn();
  const paso = { cuenta: { horas: [] }, pasar };
  const pase = { entrada: { sesion: SESION, miembro: YO } };
  const h = renderHook(() => useEntrada(null, g.servicio, undefined, pase, paso));
  await waitFor(() => expect(g.lecturas).toHaveLength(1));
  await act(async () => g.lecturas[0]!.traer(estadoCon('Del canal')));
  return { ...g, h, pasar };
}
const enLaOtra = (): SesionEstado => ({ ...estadoCon('En la otra', 's-2'), restaurante: { ...SESION.restaurante, nombre: 'Otra casa', slug: 'otra-casa' } });
type Hook = Awaited<ReturnType<typeof enLaMesa>>['h'];
const aliasPintado = (h: Hook) => (h.result.current.vista.fase === 'lista' ? h.result.current.vista.estado?.miembros[0]?.alias : undefined);
const pintado = (h: Hook) => {
  const estado = h.result.current.vista.fase === 'lista' ? h.result.current.vista.estado : null;
  return { mesa: estado?.miembros[0]?.alias, orden: estado?.mi_orden?.items[0]?.id };
};
/** Pide una lectura suelta sin esperar a que conteste. */
function pedir(h: Hook) {
  let pendiente!: Promise<Relectura>;
  act(() => {
    pendiente = h.result.current.releer();
  });
  return pendiente;
}

describe('useEntrada.releer', () => {
  // @ac AC-31.14
  it('pinta lo que trae, y lo devuelve', async () => {
    const { h, lecturas } = await enLaMesa();
    const releida = pedir(h);
    await act(async () => lecturas[1]!.traer(estadoCon('Recién')));
    expect(await releida).toEqual({ estado: estadoCon('Recién'), reintentarEnS: null });
    expect(aliasPintado(h)).toBe('Recién');
  });

  // @ac AC-40.2
  it('pide la mesa de ahora: con la versión que ya se ve, un worker atrasado contestaría su copia', async () => {
    const { h, lecturas } = await enLaMesa();
    await act(async () => lecturas[0]!.traer(estadoCon('Del canal'))); // su versión es "1"
    const releida = pedir(h);
    const suelta = lecturas.at(-1)!;
    expect(suelta.esperada).toBe(VERSION_DE_NINGUNA);
    await act(async () => suelta.traer(estadoCon('Recién')));
    await releida;
    expect(aliasPintado(h)).toBe('Recién');
  });

  // @ac AC-40.2
  it('si trajo algo de antes de lo último que anunció la línea, el canal la repite sola', async () => {
    const { h, lecturas } = await enLaMesa('normal', () => '"1"');
    await act(async () => lecturas[0]!.traer(estadoCon('Del canal'))); // "1", la anunciada
    const releida = pedir(h);
    await act(async () => lecturas[1]!.traer(estadoCon('De antes'))); // "2": no es la anunciada
    await releida;
    expect(aliasPintado(h)).toBe('De antes');
    await act(async () => void (await vi.advanceTimersByTimeAsync(500)));
    expect(lecturas).toHaveLength(3);
    expect(lecturas[2]!.esperada).toBe('"1"');
  });

  // @ac AC-40.2
  it('si la lectura del canal contesta después con algo más viejo, lo último que anunció la línea se vuelve a pedir', async () => {
    const { h, lecturas, lineas } = await enLaMesa('normal', () => '"1"');
    await act(async () => lecturas[0]!.traer(estadoCon('Primero'), '"1"'));
    act(() => lineas.avisar('"2"')); // la del canal, que tarda
    expect(lecturas).toHaveLength(2);
    const releida = pedir(h);
    await act(async () => lecturas[2]!.traer(estadoCon('Lo último'), '"3"'));
    await releida;
    act(() => lineas.avisar('"3"')); // ya se tiene: no pide nada
    await act(async () => lecturas[1]!.traer(estadoCon('De antes'), '"2"'));
    expect(aliasPintado(h)).toBe('De antes');
    await act(async () => void (await vi.advanceTimersByTimeAsync(500)));
    expect(lecturas).toHaveLength(4);
    expect(lecturas[3]!.esperada).toBe('"3"');
    await act(async () => lecturas[3]!.traer(estadoCon('Lo último'), '"3"'));
    expect(aliasPintado(h)).toBe('Lo último');
  });

  // @ac AC-40.2
  // @ac AC-31.14
  it('con una mesa de una versión y mi orden de otra a la vista, se pide entera: un 304 las dejaría así para siempre', async () => {
    const { h, lecturas, lineas } = await enLaMesa('normal', () => '"v3"');
    await act(async () => lecturas[0]!.responder('v1'));
    await act(async () => void (await vi.advanceTimersByTimeAsync(500)));
    await act(async () => lecturas[1]!.responder('v1')); // la única repetición por el `hola`: todavía nada nuevo
    const terminar = h.result.current.escrituras.empezar(); // agrega un platillo
    act(() => lineas.avisar('"v2"')); // otra persona pidió: la lectura del canal, que tarda
    expect(lecturas).toHaveLength(3);
    act(() => terminar());
    const releida = pedir(h); // «Yo pago la de Ana»
    await act(async () => lecturas[3]!.responder('v3'));
    await releida;
    act(() => lineas.avisar('"v3"')); // ya se tiene: no pide nada
    expect(lecturas).toHaveLength(4);
    await act(async () => lecturas[2]!.responder('v2')); // salió antes de que terminara la escritura
    expect(pintado(h)).toEqual({ mesa: 'v2', orden: 'v3' });
    expect(lecturas).toHaveLength(5);
    await act(async () => lecturas[4]!.responder('v3'));
    expect(pintado(h)).toEqual({ mesa: 'v3', orden: 'v3' });
    // Y si no: ningún latido volvía a leer, porque la versión ya era «la que se tiene».
    for (let i = 0; i < 24; i++) act(() => lineas.latir('"v3"'));
    expect(lecturas).toHaveLength(5);
    act(() => lineas.avisar('"v4"')); // ya entera, vuelve a decir cuál tiene
    expect(lecturas.map((l) => l.etag)).toEqual([null, '"v1"', '"v1"', null, null, '"v3"']);
  });

  // @ac AC-40.2
  it('un 304 que llega tarde habla de lo que se mandó, no de lo que se pintó mientras volaba', async () => {
    const { h, lecturas, lineas } = await enLaMesa('normal', () => '"v1"');
    await act(async () => lecturas[0]!.responder('v1'));
    act(() => lineas.avisar('"v2"')); // la del canal, que tarda
    const releida = pedir(h);
    await act(async () => lecturas[2]!.responder('v2'));
    await releida;
    act(() => lineas.avisar('"v1"')); // se deshizo: espera a que termine la que vuela
    await act(async () => lecturas[1]!.responder('v1')); // 304
    await act(async () => lecturas[3]!.responder('v1'));
    expect(pintado(h)).toEqual({ mesa: 'v1', orden: 'v1' });
  });

  // @ac AC-31.14
  it('si el canal pintó otra versión mientras tanto, no la pisa: no se sabe cuál es más nueva, y se pide otra', async () => {
    const { h, lecturas } = await enLaMesa();
    const releida = pedir(h);
    await act(async () => lecturas[0]!.traer(estadoCon('Del canal'), '"nueva"'));
    await act(async () => lecturas[1]!.traer(estadoCon('Atrasada'), '"otra"'));
    expect(aliasPintado(h)).toBe('Del canal');
    expect(lecturas).toHaveLength(3);
    await act(async () => lecturas[2]!.traer(estadoCon('La de ahora')));
    expect((await releida).estado?.miembros[0]?.alias).toBe('La de ahora');
    expect(aliasPintado(h)).toBe('La de ahora');
  });

  // @ac AC-31.14
  it('si el canal pintó la misma versión, vale ésa', async () => {
    const { h, lecturas } = await enLaMesa();
    const releida = pedir(h);
    await act(async () => lecturas[0]!.responder('v1'));
    await act(async () => lecturas[1]!.responder('v1'));
    expect((await releida).estado).toEqual(deLaVersion('v1'));
    expect(lecturas).toHaveLength(2);
  });

  // @ac AC-10.6
  it('lo que pinta el canal de una lectura de antes no la tira: ésta sí trae mi orden', async () => {
    const { h, lecturas, lineas } = await enLaMesa('normal', () => '"v1"');
    await act(async () => lecturas[0]!.responder('v1'));
    const terminar = h.result.current.escrituras.empezar(); // cambia un platillo, y es un 404
    act(() => lineas.avisar('"v2"')); // lo quitó otra pestaña: la lectura del canal, que sale antes de que termine
    act(() => terminar());
    const releida = pedir(h);
    await act(async () => lecturas[1]!.responder('v2'));
    expect(pintado(h)).toEqual({ mesa: 'v2', orden: 'v1' });
    await act(async () => lecturas[2]!.responder('v2'));
    expect((await releida).estado?.mi_orden?.items[0]?.id).toBe('v2');
    expect(pintado(h)).toEqual({ mesa: 'v2', orden: 'v2' });
  });

  // @ac AC-31.14
  it('con la mesa cambiando en cada vuelta deja de insistir y dice que no pudo', async () => {
    const { h, lecturas, lineas } = await enLaMesa('normal', () => '"v0"');
    await act(async () => lecturas[0]!.responder('v0'));
    const releida = pedir(h);
    for (let n = 1; n <= 5; n++) {
      const suelta = lecturas.at(-1)!;
      act(() => lineas.avisar(`"v${n}"`));
      await act(async () => lecturas.at(-1)!.responder(`v${n}`));
      await act(async () => suelta.responder('otra'));
    }
    expect(await releida).toEqual({ estado: null, reintentarEnS: null });
    expect(pintado(h)).toEqual({ mesa: 'v5', orden: 'v5' });
    expect(lecturas).toHaveLength(1 + 5 + 5);
  });

  // @ac AC-10.2
  it('si mientras tanto termina o sale una escritura de mi orden, puede no traerla: no se pinta y se pide otra', async () => {
    const { h, lecturas } = await enLaMesa();
    await act(async () => lecturas[0]!.responder('v1'));
    const releida = pedir(h);
    const terminar = h.result.current.escrituras.empezar(); // quita un platillo
    await act(async () => lecturas.at(-1)!.responder('de antes'));
    expect(pintado(h)).toEqual({ mesa: 'v1', orden: 'v1' });
    const pedidas = lecturas.length;
    await act(async () => terminar());
    expect(lecturas).toHaveLength(pedidas + 1); // cuando ya no queda ninguna en camino
    act(() => h.result.current.escrituras.empezar()()); // otra, que empieza y termina mientras ésta vuela
    await act(async () => lecturas.at(-1)!.responder('de antes'));
    expect(pintado(h)).toEqual({ mesa: 'v1', orden: 'v1' });
    await act(async () => lecturas.at(-1)!.responder('v2'));
    expect((await releida).estado).toEqual(deLaVersion('v2'));
    expect(pintado(h)).toEqual({ mesa: 'v2', orden: 'v2' });
  });

  // @ac AC-31.14
  it('pedida antes de un cambio de nombre, no lo pisa: se pide otra', async () => {
    const { h, lecturas } = await enLaMesa();
    await act(async () => lecturas[0]!.traer(estadoCon('Viejo')));
    const releida = pedir(h);
    const posicion = lecturas.length - 1;
    await act(async () => void (await h.result.current.cambiarAlias('Luz')));
    await act(async () => lecturas[posicion]!.traer(estadoCon('Viejo')));
    expect(aliasPintado(h)).toBe('Luz');
    await act(async () => lecturas.at(-1)!.traer(estadoCon('Luz')));
    expect((await releida).estado?.miembros[0]?.alias).toBe('Luz');
  });

  // @ac AC-01.4
  it('con el pase, si trae otra mesa se pasa a ella: ni se pinta en ésta ni se devuelve como de ésta', async () => {
    const { h, lecturas, pasar } = await enLaMesaDelPase();
    const releida = pedir(h);
    await act(async () => lecturas[1]!.traer(enLaOtra()));
    expect(await releida).toEqual({ estado: null, reintentarEnS: null });
    expect(pasar).toHaveBeenCalledTimes(1);
    expect(pasar.mock.calls[0]![0]).toMatchObject({ sesion: { id: 's-2', restaurante: { slug: 'otra-casa' } }, miembro: { id: YO.id } });
    expect(aliasPintado(h)).toBe('Del canal');
  });

  // Quien se cambió y volvió: la respuesta de cuando estaba en la otra llega al final.
  // @ac AC-01.4
  it('pero no con una que el canal ya dejó vieja: se pregunta otra vez', async () => {
    const { h, lecturas, lineas, pasar } = await enLaMesaDelPase();
    const releida = pedir(h);
    act(() => lineas.avisar('"2"'));
    await act(async () => lecturas[2]!.traer(estadoCon('De vuelta'), '"2"'));
    await act(async () => lecturas[1]!.traer(enLaOtra(), '"de la otra"'));
    expect(pasar).not.toHaveBeenCalled();
    expect(lecturas).toHaveLength(4);
    await act(async () => lecturas[3]!.traer(estadoCon('Recién'), '"3"'));
    expect((await releida).estado?.miembros[0]?.alias).toBe('Recién');
    expect(pasar).not.toHaveBeenCalled();
  });

  // @ac AC-31.14
  it('lo de otra sesión no se pinta', async () => {
    const { h, lecturas } = await enLaMesa();
    const releida = pedir(h);
    await act(async () => lecturas[1]!.traer(estadoCon('De otra', 's-2')));
    expect((await releida).estado).toBeNull();
    expect(aliasPintado(h)).toBeUndefined();
  });

  // @ac AC-31.14
  it('si falla devuelve lo que el servidor pide esperar, sin tocar la pantalla', async () => {
    const { h, lecturas } = await enLaMesa();
    const releida = pedir(h);
    await act(async () => lecturas[1]!.fallar(new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'm', {}, 'req', 7)));
    expect(await releida).toEqual({ estado: null, reintentarEnS: 7 });
    expect(h.result.current.vista.fase).toBe('lista');
  });
});

describe('el nombre (T-4.52)', () => {
  async function abrirNombre(sim: ReturnType<typeof crearServicioEntradaSimulado>) {
    render(<PantallaEntrada codigo={CODIGO_SEMILLA} servicio={sim.servicio} />);
    const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await u.click(await screen.findByRole('button', { name: /Cambiar mi nombre/ }));
    const campo = screen.getByRole('textbox', { name: 'Tu nombre' });
    await u.clear(campo);
    await u.type(campo, 'Luz');
    return u;
  }

  // @ac AC-31.13
  it('quien ya no está en la mesa y lo intenta cambiar ve «ya no estás en la mesa», no un error genérico', async () => {
    const sim = crearServicioEntradaSimulado();
    const u = await abrirNombre(sim);
    sim.fallarUnaVez('cambiarAlias', errorSimulado(403, 'FUERA_DE_LA_MESA', 'Ya no estás en la mesa.'));
    await u.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByRole('heading', { name: 'Ya no estás en la mesa' })).toBeInTheDocument();
  });

  // @ac AC-31.13
  it('el simulado, como el servidor: quita el «●» y da 403 a quien salió', async () => {
    const sim = crearServicioEntradaSimulado();
    await sim.servicio.entrar(CODIGO_SEMILLA);
    expect((await sim.servicio.cambiarAlias('Ana ●')).alias).toBe('Ana');
    await expect(sim.servicio.cambiarAlias('●\u{FE0F} ⚫')).rejects.toMatchObject({ estado: 422 });
    sim.retirar();
    await expect(sim.servicio.cambiarAlias('Beto')).rejects.toMatchObject({ estado: 403, codigo: 'FUERA_DE_LA_MESA' });
  });
});
