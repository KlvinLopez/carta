import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BAR_NORTE, bajaDe, crearServidorBajaSimulado, LA_CEIBA } from '../../mocks/servidorBajaSimulado';
import { avisoLegal, crearServidorDeAvisosSimulado, crearTextosSimulados, SIN_TEXTOS, textosPublicados } from '../../mocks/textosDelPanelSimulados';
import AreaOperador from '../Area';
// Sus trozos perezosos, ya cargados: con la máquina ocupada tardan más que el segundo que espera `findBy`.
import '../AreaConSesion';
import '../ajustes/PantallaAjustes';
import '../personal/PantallaPersonal';
import type { AlCambiarSesion, ProveedorAcceso } from '../acceso/proveedor';
import type { FabricaProveedor } from '../acceso/Sesion';
import { CLAVE_LEIDOS } from '../almacen';
import type { Restaurante } from '../armazon/RestauranteActivo';
import { ContextoTextos } from './textosDelPanel';

const ANA = { correo: 'ana@ejemplo.mx', nombre: 'Ana' };
const YA_CONSTA = 'Listo: los términos ya constan como aceptados.';

const proveedor = (async () =>
  ({
    entrarConGoogle: vi.fn(async () => {}),
    enviarEnlace: vi.fn(async () => {}),
    esEnlace: vi.fn(async () => false),
    completarEnlace: vi.fn(async () => {}),
    entrarOtraVezConGoogle: vi.fn(async () => 't'),
    completarEnlaceOtraVez: vi.fn(async () => 't'),
    renovar: vi.fn(async () => null as string | null),
    salir: vi.fn(async () => {}),
    suscribir: vi.fn((cambio: AlCambiarSesion) => {
      queueMicrotask(() => cambio(ANA, 'token-ana'));
      return () => {};
    }),
  }) satisfies ProveedorAcceso) as FabricaProveedor;

type Servidor = ReturnType<typeof crearServidorDeAvisosSimulado>;

/** El panel entero en Ajustes, con el cliente HTTP de verdad. `servidor` contesta lo de los textos; lo demás, el de la baja. */
async function montar(servidor: Servidor | null, { restaurantes = [LA_CEIBA], textos = textosPublicados() as unknown, cerrado = false } = {}) {
  const resto = crearServidorBajaSimulado(cerrado ? { restaurantes: [], bajas: [bajaDe(LA_CEIBA)] } : { restaurantes });
  vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => (await servidor?.atender(url, init)) ?? resto.fetch(url, init));
  const fuente = crearTextosSimulados(textos).textos;
  const vista = render(
    <MemoryRouter initialEntries={['/admin/ajustes']}>
      <ContextoTextos.Provider value={fuente}>
        <Routes>
          <Route path="/admin/*" element={<AreaOperador fabrica={proveedor} />} />
        </Routes>
      </ContextoTextos.Provider>
    </MemoryRouter>,
  );
  await screen.findByRole('heading', { level: 1 });
  return { ...vista, resto };
}

const pasar = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
/** Lo que tarda en contestar un toque después de un cambio de la franja (600 ms). */
const quieta = () => pasar(650);
/** Un toque de dedo: con `detail` 1, como los de verdad; el del teclado llega en 0. */
const tocar = (e: HTMLElement) => fireEvent.click(e, { detail: 1 });
const region = (name: string) => screen.findByRole('region', { name });
const volverALaPestana = () => act(async () => void document.dispatchEvent(new Event('visibilitychange')));
const acepto = () => screen.getByRole('button', { name: 'Acepto' });
const conAceptar = (...mas: Parameters<typeof avisoLegal>[0][]) =>
  crearServidorDeAvisosSimulado({ [LA_CEIBA.id]: [avisoLegal('falta_aceptar'), ...mas.map((t) => avisoLegal(t))] });

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('aceptar desde la franja', () => {
  // @ac AC-49.19
  it('pide aceptar sin cerrar nada, manda la versión que se vio y se va cuando el servidor lo confirma', async () => {
    const servidor = conAceptar();
    await montar(servidor);
    const franja = await region('Términos por aceptar');
    expect(franja).toHaveTextContent('Frase de prueba: falta_aceptar 1.');
    expect(within(franja).queryByRole('button', { name: 'Entendido' })).toBeNull();
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
    await quieta();

    let soltar!: () => void;
    servidor.fallar('aceptar', new Promise<void>((r) => (soltar = r)));
    tocar(acepto());
    tocar(acepto());
    await pasar(50);
    expect(document.body).not.toHaveTextContent(YA_CONSTA); // todavía no contesta
    soltar();
    expect(await screen.findByText(YA_CONSTA)).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Acepto' })).toBeNull();
    expect(servidor.aceptaciones()).toEqual([{ metodo: 'POST', ruta: `/admin/restaurantes/${LA_CEIBA.id}/aceptacion`, acepto: 'terminos/1' }]);
    // Al ir a otra sección ya no lo repite.
    fireEvent.click(screen.getByRole('link', { name: 'Personal' }));
    await waitFor(() => expect(document.body).not.toHaveTextContent(YA_CONSTA));
  });

  // @ac AC-49.19
  it('dos toques en el mismo instante mandan una sola aceptación', async () => {
    const servidor = conAceptar();
    await montar(servidor);
    await region('Términos por aceptar');
    await quieta();
    const boton = acepto();
    act(() => {
      boton.click();
      boton.click();
    });
    await screen.findByText(YA_CONSTA);
    expect(servidor.aceptaciones()).toHaveLength(1);
  });

  // @ac AC-49.19
  it('aparece y se va sola cuando acepta el otro dueño', async () => {
    const servidor = conAceptar();
    await montar(servidor);
    await region('Términos por aceptar');
    servidor.estado.avisos[LA_CEIBA.id] = [];
    await pasar(1050); // la guarda del sondeo
    await volverALaPestana();
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Términos por aceptar' })).toBeNull());
    expect(document.body).not.toHaveTextContent(YA_CONSTA); // no lo tocó aquí
  });

  // @ac AC-49.19
  it('lo acepte quien lo acepte, Ajustes dice qué versión y cuándo, sin recargar', async () => {
    const porAceptar = { ...LA_CEIBA, terminos: { falta: true, version: 1, aceptada: null } };
    const enAjustes = () => screen.getByRole('region', { name: 'Términos del servicio' });
    // Aquí mismo.
    const servidor = conAceptar();
    const { unmount } = await montar(servidor, { restaurantes: [porAceptar] });
    await region('Términos por aceptar');
    expect(enAjustes()).toHaveTextContent('Faltan por aceptar.');
    await quieta();
    tocar(acepto());
    await screen.findByText(YA_CONSTA);
    expect(enAjustes()).toHaveTextContent('Aceptados: la versión 1, el 29 de diciembre de 2026.');
    expect(enAjustes()).not.toHaveTextContent('Faltan');
    unmount();
    // En el teléfono del otro dueño.
    const otro = conAceptar();
    await montar(otro, { restaurantes: [porAceptar] });
    await region('Términos por aceptar');
    otro.estado.avisos[LA_CEIBA.id] = [];
    otro.estado.aceptadas[LA_CEIBA.id] = { version: 1, aceptada_en: '2026-12-29T18:00:00Z' };
    await pasar(1050);
    await volverALaPestana();
    await waitFor(() => expect(enAjustes()).toHaveTextContent('Aceptados: la versión 1, el 29 de diciembre de 2026.'));
    expect(document.body).not.toHaveTextContent(YA_CONSTA);
  });

  // @ac AC-49.5
  it('sin nada que decir no pide nada de más', async () => {
    const servidor = crearServidorDeAvisosSimulado({ [LA_CEIBA.id]: [] });
    await montar(servidor);
    await waitFor(() => expect(servidor.lecturas()).toBe(1));
    await pasar(50);
    expect(servidor.peticiones).toHaveLength(1);
    expect(screen.queryByRole('region', { name: 'Términos del servicio' })).toBeNull();
  });

  // @ac AC-49.19
  it.each([
    ['el 404 de un proxy', () => new Response('<html>', { status: 404 }), true],
    ['un 503', () => new Response('', { status: 503 }), true],
    ['un 200 a medias', () => new Response('{}'), true],
    // Carta dice que no está: ya no es suyo, o se dio de baja en otro teléfono.
    ['el 404 de Carta', () => new Response(JSON.stringify({ error: { codigo: 'RECURSO_NO_ENCONTRADO', mensaje: 'x' } }), { status: 404 }), false],
  ])('al releer, %s se lleva lo que faltaba aceptar sólo si lo dice Carta', async (_caso, fallo, sigue) => {
    const servidor = conAceptar();
    await montar(servidor);
    await region('Términos por aceptar');
    servidor.fallar('leer', fallo());
    await pasar(1050);
    await volverALaPestana();
    await pasar(100);
    expect(servidor.lecturas()).toBe(2);
    expect(screen.queryAllByRole('region', { name: 'Términos por aceptar' })).toHaveLength(sigue ? 1 : 0);
  });

  // @ac AC-49.20
  it('si cambiaron, enseña los nuevos y el segundo toque de un doble toque no los acepta', async () => {
    const servidor = conAceptar();
    await montar(servidor);
    await region('Términos por aceptar');
    await quieta();
    servidor.estado.vigente = 2;
    servidor.estado.avisos[LA_CEIBA.id] = [avisoLegal('falta_aceptar', { acepta: 2 })];
    tocar(acepto());
    expect(await screen.findByText('Frase de prueba: falta_aceptar 2.')).toBeInTheDocument();
    expect(screen.getByText('Los términos cambiaron. Lee los de ahora y toca otra vez.')).toBeInTheDocument();
    tocar(acepto());
    await pasar(50);
    expect(servidor.aceptaciones().map((p) => p.acepto)).toEqual(['terminos/1']);
    await quieta();
    tocar(acepto());
    await screen.findByText(YA_CONSTA);
    expect(servidor.aceptaciones().map((p) => p.acepto)).toEqual(['terminos/1', 'terminos/2']);
  });

  // @ac AC-49.19
  it('si la respuesta se pierde lo pregunta, y sólo entonces dice que consta', async () => {
    const servidor = conAceptar();
    await montar(servidor);
    await region('Términos por aceptar');
    await quieta();
    let soltar!: () => void;
    servidor.fallar('aceptar', 'perdida');
    servidor.fallar('ver', new Promise<void>((r) => (soltar = r)));
    tocar(acepto());
    expect(await screen.findByText(/No sabemos si tu aceptación quedó guardada/)).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(YA_CONSTA);
    soltar();
    expect(await screen.findByText(YA_CONSTA)).toBeInTheDocument();
    expect(servidor.aceptaciones()).toHaveLength(1);
  });

  // @ac AC-49.19
  it('si no llegó lo dice, no lo repite sola y otro toque sí la guarda', async () => {
    const servidor = conAceptar();
    await montar(servidor);
    await region('Términos por aceptar');
    await quieta();
    servidor.fallar('aceptar', 'sin-red');
    tocar(acepto());
    expect(await screen.findByText(/todavía no consta/)).toBeInTheDocument();
    await quieta();
    expect(servidor.aceptaciones()).toHaveLength(1);
    tocar(acepto());
    await screen.findByText(YA_CONSTA);
    expect(servidor.aceptaciones()).toHaveLength(2);
  });

  // @ac AC-49.19
  it.each(['<html>', '{}', 'null', '{"version":1}'])('un 200 ilegible tampoco es «aceptado»: %s', async (cuerpo) => {
    const servidor = conAceptar();
    await montar(servidor);
    await region('Términos por aceptar');
    await quieta();
    servidor.fallar('aceptar', new Response(cuerpo));
    tocar(acepto());
    expect(await screen.findByText(/todavía no consta/)).toBeInTheDocument();
  });

  // @ac AC-49.25
  it('con otros ya aceptados enlaza los nuevos y los que le siguen valiendo, en otra pestaña', async () => {
    const nuevos = avisoLegal('nuevos_piden_aceptarse', { acepta: 3, pagina: '/terminos/restaurantes/3', pagina_aceptada: '/terminos/restaurantes/1' });
    await montar(crearServidorDeAvisosSimulado({ [LA_CEIBA.id]: [nuevos] }));
    const franja = await region('Términos nuevos por aceptar');
    for (const [nombre, pagina] of [['Leer los términos nuevos', '/terminos/restaurantes/3'], ['Leer los que ya aceptaste', '/terminos/restaurantes/1']] as const) {
      const enlace = within(franja).getByRole('link', { name: nombre });
      expect(enlace).toHaveAttribute('href', pagina);
      expect(enlace).toHaveAttribute('target', '_blank');
    }
  });
});

describe('lo que se da por leído', () => {
  // @ac AC-49.24 AC-49.19
  it('la de aceptar no tapa la de un cambio, y aceptar no se la lleva', async () => {
    const servidor = conAceptar('antes_de_que_cambien');
    await montar(servidor);
    await region('Términos por aceptar');
    await region('Los términos van a cambiar');
    await quieta();
    servidor.fallar('leer', new Promise(() => {})); // ni un instante, aunque la relectura tarde
    tocar(acepto());
    await screen.findByText(YA_CONSTA);
    expect(screen.getByRole('region', { name: 'Los términos van a cambiar' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Términos por aceptar' })).toBeNull();
  });

  // @ac AC-49.27 AC-49.26
  it('«Entendido» se recuerda en el aparato sin decir quién ni qué, y no se lleva a los demás', async () => {
    const servidor = crearServidorDeAvisosSimulado({ [LA_CEIBA.id]: [avisoLegal('cambio_un_proveedor'), avisoLegal('uso_nuevo')] });
    const { unmount } = await montar(servidor);
    const franja = await region('Cambió un servicio');
    await quieta();
    tocar(within(franja).getByRole('button', { name: 'Entendido' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Cambió un servicio' })).toBeNull());
    expect(await region('Un uso nuevo de tus datos')).toHaveFocus();
    expect(window.localStorage.getItem(CLAVE_LEIDOS)).toBe('["clave-de-cambio_un_proveedor"]');
    unmount();
    await montar(servidor);
    await region('Un uso nuevo de tus datos');
    expect(screen.queryByRole('region', { name: 'Cambió un servicio' })).toBeNull();
  });

  // @ac AC-49.19
  it('la de aceptar sigue ahí aunque el aparato diga que ya se leyó', async () => {
    window.localStorage.setItem(CLAVE_LEIDOS, '["terminos/1"]');
    await montar(conAceptar());
    await region('Términos por aceptar');
  });

  // @ac AC-49.26
  it('lo que leyó una persona no se lo quita a otra, y se quita en la otra pestaña de la misma', async () => {
    window.localStorage.setItem(CLAVE_LEIDOS, '["clave-de-otra-persona"]');
    await montar(crearServidorDeAvisosSimulado({ [LA_CEIBA.id]: [avisoLegal('uso_nuevo')] }));
    await region('Un uso nuevo de tus datos');
    window.localStorage.setItem(CLAVE_LEIDOS, '["clave-de-uso_nuevo"]');
    act(() => void window.dispatchEvent(new StorageEvent('storage', { key: CLAVE_LEIDOS })));
    expect(screen.queryByRole('region', { name: 'Un uso nuevo de tus datos' })).toBeNull();
  });

  // @ac AC-49.27
  it('sin dónde guardarlo, «Entendido» vale mientras dure la página', async () => {
    await montar(crearServidorDeAvisosSimulado({ [LA_CEIBA.id]: [avisoLegal('cambia_un_proveedor')] }));
    await region('Va a cambiar un servicio');
    await quieta();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Bloqueado', 'SecurityError');
    });
    tocar(screen.getByRole('button', { name: 'Entendido' }));
    expect(screen.queryByRole('region', { name: 'Va a cambiar un servicio' })).toBeNull();
    await pasar(1050);
    await volverALaPestana();
    await pasar(100);
    expect(screen.queryByRole('region', { name: 'Va a cambiar un servicio' })).toBeNull();
  });

  // @ac AC-49.19
  it('el toque que ya venía cuando llegó la franja no da nada por leído', async () => {
    await montar(crearServidorDeAvisosSimulado({ [LA_CEIBA.id]: [avisoLegal('antes_de_que_cambien')] }));
    await region('Los términos van a cambiar');
    tocar(screen.getByRole('button', { name: 'Entendido' }));
    expect(screen.getByRole('region', { name: 'Los términos van a cambiar' })).toBeInTheDocument();
    // El teclado no apunta a un lugar: ése sí.
    fireEvent.click(screen.getByRole('button', { name: 'Entendido' }), { detail: 0 });
    expect(screen.queryByRole('region', { name: 'Los términos van a cambiar' })).toBeNull();
  });
});

describe('de quién es y qué no detiene', () => {
  // @ac AC-49.19
  it('al cambiar de restaurante enseña la del nuevo', async () => {
    const servidor = crearServidorDeAvisosSimulado({ [LA_CEIBA.id]: [avisoLegal('falta_aceptar')], [BAR_NORTE.id]: [avisoLegal('antes_de_que_cambien')] });
    await montar(servidor, { restaurantes: [LA_CEIBA, BAR_NORTE] as Restaurante[] });
    await region('Términos por aceptar');
    fireEvent.click(screen.getByRole('button', { name: 'La Ceiba' }));
    const lista = await screen.findByRole('dialog', { name: 'Tus restaurantes' });
    let soltar!: () => void;
    servidor.fallar('leer', new Promise<void>((r) => (soltar = r)));
    fireEvent.click(within(lista).getByText('Bar Norte'));
    // Mientras llega la del nuevo, la del otro ya no está: «Acepto» aceptaría por el que no es.
    expect(screen.queryByRole('region', { name: 'Términos por aceptar' })).toBeNull();
    soltar();
    await region('Los términos van a cambiar');
    expect(screen.queryByRole('region', { name: 'Términos por aceptar' })).toBeNull();
  });

  // @ac AC-49.19
  it('con el restaurante dado de baja no la pide ni la pinta', async () => {
    const servidor = conAceptar();
    await montar(servidor, { cerrado: true });
    await pasar(100);
    expect(servidor.peticiones).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Acepto' })).toBeNull();
  });

  // @ac AC-49.19
  it('uno mal formado no se pinta, y no se lleva a los demás ni a la pantalla', async () => {
    const servidor = conAceptar();
    const rotos = [{ ...avisoLegal('uso_nuevo'), bloques: [{ tipo: 'parrafo' }] }, { ...avisoLegal('uso_nuevo'), tipo: 'otro' }, { ...avisoLegal('falta_aceptar'), acepta: null }, null];
    servidor.estado.avisos[LA_CEIBA.id] = [...rotos, avisoLegal('antes_de_que_cambien')] as never;
    const { container } = await montar(servidor);
    await region('Los términos van a cambiar');
    expect(container.querySelectorAll('[data-franja-legal] section')).toHaveLength(1);
  });

  // @ac AC-49.5
  it('con los textos apagados, con un servidor de antes o con esto caído, el panel es el de siempre', async () => {
    const pantallas: string[] = [];
    const caido = (r: Response) => {
      const s = conAceptar();
      s.fallar('leer', r);
      return s;
    };
    const casos: [Servidor | null, unknown][] = [
      [null, new Error('sin red')],
      [crearServidorDeAvisosSimulado({ [LA_CEIBA.id]: [] }), SIN_TEXTOS],
      [crearServidorDeAvisosSimulado({}), SIN_TEXTOS],
      [caido(new Response('{}', { status: 503 })), SIN_TEXTOS],
      [caido(new Response('{"avisos": 3}')), { publicados: true }],
    ];
    for (const [servidor, textos] of casos) {
      const { container, unmount } = await montar(servidor, { textos });
      await screen.findByRole('heading', { name: 'Ajustes' });
      await pasar(150);
      const franja = container.querySelector('[data-franja-legal]')!;
      expect(franja).toHaveTextContent('');
      expect(franja.className).toMatch(/vacia/); // fuera del flujo: no suma un hueco
      expect(screen.queryByRole('navigation', { name: 'Textos legales' })).toBeNull();
      pantallas.push(container.innerHTML.replace(/:r[0-9a-z]+:/g, ':id:'));
      unmount();
    }
    expect(new Set(pantallas).size).toBe(1);
  });

  // @ac AC-49.4
  it('al pie del panel enlaza las cuatro páginas en otra pestaña', async () => {
    await montar(conAceptar());
    const pie = await screen.findByRole('navigation', { name: 'Textos legales' });
    const enlaces = within(pie).getAllByRole('link');
    expect(enlaces.map((a) => a.getAttribute('href'))).toEqual(['/privacidad', '/terminos#restaurantes', '/acerca', '/derechos-de-autor']);
    for (const a of enlaces) expect(a).toHaveAttribute('target', '_blank');
  });
});
