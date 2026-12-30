import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { crearServicioSimulado, type OpcionesSimulado } from '../../mocks/servicioSimulado';
import { crearTextosSimulados, SIN_TEXTOS, textosPublicados } from '../../mocks/textosDelPanelSimulados';
import { leerTerminosVistos } from '../almacen';
import { ContextoTextos } from '../textos/textosDelPanel';
import { AsistenteConServicio } from './Asistente';

const CAMBIADOS = new ErrorApi(409, 'TERMINOS_CAMBIADOS', 'Los términos cambiaron. Lee los de ahora y toca otra vez.', { vigente: 2 });
const SIN_RED = new ErrorApi(0, 'SIN_RED', 'No pudimos conectar con Carta. Revisa tu conexión e inténtalo de nuevo.');

async function avanzar(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

type Textos = ReturnType<typeof crearTextosSimulados>;

function montar(textos: Textos, opciones: OpcionesSimulado = {}) {
  const sim = crearServicioSimulado(opciones);
  const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const { container } = render(
    <MemoryRouter>
      <ContextoTextos.Provider value={textos.textos}>
        <AsistenteConServicio servicio={sim.servicio} />
      </ContextoTextos.Provider>
    </MemoryRouter>,
  );
  return { sim, u, container, creados: () => sim.llamadas.filter((l) => l.metodo === 'crearRestaurante') };
}

const nombre = () => screen.getByLabelText('Nombre del restaurante');
const boton = () => screen.queryByRole('button', { name: /Continuar|Acepto y sigo/ })!;
const enLaCarta = () => screen.findByRole('heading', { name: 'Sube tu carta' });

/** Con los textos en pantalla y pasada la guarda del toque pegado. */
async function conTextos(opciones: OpcionesSimulado = {}, version = 1) {
  const textos = crearTextosSimulados(textosPublicados(version));
  const montado = montar(textos, opciones);
  await screen.findByText(/Frase de prueba/);
  await avanzar(700);
  return { ...montado, textos };
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('crear un restaurante con los textos a la mano', () => {
  // @ac AC-49.17
  it('dice junto al botón qué se acepta, con sus dos enlaces en otra pestaña, y manda la versión que se vio', async () => {
    const { u, creados } = await conTextos({}, 3);
    const frase = screen.getByText(/Frase de prueba/);
    const enlaces = [...frase.querySelectorAll('a')];
    expect(enlaces.map((a) => a.getAttribute('href'))).toEqual(['/terminos#restaurantes', '/privacidad']);
    for (const a of enlaces) expect(a).toHaveAttribute('target', '_blank');
    expect(boton()).toHaveTextContent('Acepto y sigo');
    expect(frase.compareDocumentPosition(boton()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await u.type(nombre(), 'La Ceiba');
    await u.click(boton());
    await enLaCarta();
    expect(creados().map((l) => l.argumentos[1])).toEqual([3]);
  });

  // @ac AC-49.16
  it('el aviso corto queda debajo del botón, ya abierto y empezando por su título', async () => {
    await conTextos();
    const aviso = screen.getByRole('region', { name: 'Aviso de privacidad' });
    expect(aviso).toHaveTextContent(/^Aviso corto de prueba/);
    expect(boton().compareDocumentPosition(aviso) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // @ac AC-49.17
  it('Intro o «Ir» en un campo no crea ni acepta nada', async () => {
    const { u, creados, container } = await conTextos();
    await u.type(nombre(), 'La Ceiba');
    for (const campo of container.querySelectorAll('input')) {
      campo.focus();
      await u.keyboard('{Enter}');
    }
    fireEvent.submit(container.querySelector('form')!); // lo que hace un teclado que manda el formulario
    await avanzar(1000);
    expect(creados()).toHaveLength(0);
    expect(container.querySelector('button[type="submit"]')).toBeNull();
    expect(nombre()).toHaveValue('La Ceiba');
  });

  it('dos toques seguidos crean un solo restaurante', async () => {
    const { u, creados } = await conTextos();
    await u.type(nombre(), 'La Ceiba');
    const b = boton();
    act(() => {
      b.click();
      b.click();
    });
    await enLaCarta();
    expect(creados()).toHaveLength(1);
  });

  it('en revisión lo dice', async () => {
    montar(crearTextosSimulados({ ...textosPublicados(), en_revision: true }));
    expect(await screen.findByText('Texto en revisión: todavía no vale.')).toBeInTheDocument();
  });

  // @ac AC-49.17
  it('si la respuesta se pierde no dice que aceptó; repite la misma versión con la misma clave y conserva lo escrito', async () => {
    const { u, sim, creados } = await conTextos({ errores: { crearRestaurante: SIN_RED } });
    await u.type(nombre(), 'La Ceiba');
    await u.click(boton());
    expect(await screen.findByRole('alert')).toHaveTextContent('no sabemos si tu restaurante quedó creado');
    await avanzar(60_000);
    expect(creados().length).toBeGreaterThan(1);
    expect(new Set(creados().map((l) => l.argumentos[1]))).toEqual(new Set([1]));
    expect(new Set(creados().map((l) => l.argumentos[2])).size).toBe(1);
    expect(document.body).not.toHaveTextContent(/aceptad|aceptaste/i);
    expect(nombre()).toHaveValue('La Ceiba');
    expect(boton()).toBeEnabled();
    expect(sim.veces('subirCarta')).toBe(0);
  });
});

describe('los términos cambiaron mientras los leía', () => {
  // @ac AC-49.20
  it('no acepta ninguna, enseña los nuevos, conserva lo escrito y pide otro toque', async () => {
    const { u, sim, creados, textos } = await conTextos();
    await u.type(nombre(), 'La Ceiba');
    await u.type(screen.getByLabelText('Domicilio'), 'Calle de Ejemplo 1');
    sim.fallarUnaVez('crearRestaurante', CAMBIADOS);
    textos.responderCon(textosPublicados(2, 'Frase de ahora'));
    await u.click(boton());
    expect(await screen.findByRole('alert')).toHaveTextContent('Los términos cambiaron. Lee los de ahora y toca otra vez.');
    expect(await screen.findByText(/Frase de ahora/)).toBeInTheDocument();
    expect(textos.peticiones.at(-1)).toEqual({ cache: 'reload' });
    expect(nombre()).toHaveValue('La Ceiba');
    expect(screen.getByLabelText('Domicilio')).toHaveValue('Calle de Ejemplo 1');
    // El segundo toque de un doble toque no acepta lo que acaba de aparecer.
    await u.click(boton());
    expect(creados()).toHaveLength(1);
    await avanzar(700);
    await u.click(boton());
    await enLaCarta();
    expect(creados().map((l) => l.argumentos[1])).toEqual([1, 2]);
  });

  // @ac AC-49.20
  it('si vuelve a cargar la pantalla con los nuevos, que dicen lo mismo, se lo dice hasta que toca', async () => {
    const dicho = 'Los términos cambiaron. Lee los de ahora y toca otra vez.';
    const frase = () => screen.getByText(/Frase de prueba/).innerHTML;
    await conTextos();
    expect(screen.queryByRole('alert')).toBeNull();
    const antes = frase();
    cleanup();
    await conTextos(); // los mismos
    expect(screen.queryByRole('alert')).toBeNull();
    cleanup();
    const { u, creados } = await conTextos({}, 2);
    expect(frase()).toBe(antes);
    expect(screen.getByRole('alert')).toHaveTextContent(dicho);
    await u.type(nombre(), 'La Ceiba');
    expect(screen.getByRole('alert')).toHaveTextContent(dicho);
    await u.click(boton());
    await enLaCarta();
    expect(creados().map((l) => l.argumentos[1])).toEqual([2]);
    expect(leerTerminosVistos()).toBe(2); // y la franja de otro restaurante lo sabe
  });

  // @ac AC-49.20
  it('mientras se está creando no cambia lo que se lee; si no se creó, después sí', async () => {
    const textos = crearTextosSimulados();
    const { u, sim } = montar(textos);
    let fallar!: (e: unknown) => void;
    const crear = vi.spyOn(sim.servicio, 'crearRestaurante').mockImplementationOnce(() => new Promise((_, rechazar) => (fallar = rechazar)));
    textos.contestar(textosPublicados(1, 'Frase de antes'));
    await screen.findByText(/Frase de antes/);
    await avanzar(700);
    await u.type(nombre(), 'La Ceiba');
    await u.click(boton());
    await avanzar(500); // con el dedo ya levantado, sólo los detiene que se esté creando
    expect(boton()).toBeDisabled();
    // Los trae otra parte del panel antes de que se cumplan los 3 s en que esta pantalla los oye.
    textos.responderCon(textosPublicados(2, 'Frase de ahora'));
    await act(async () => void (await textos.textos.traerLosDeAhora(new AbortController().signal)));
    expect(boton()).toBeDisabled();
    expect(screen.getByText(/Frase de antes/)).toBeInTheDocument();
    expect(screen.queryByText(/Frase de ahora/)).toBeNull();
    await act(async () => fallar(SIN_RED));
    expect(await screen.findByText(/Frase de ahora/)).toBeInTheDocument();
    expect(crear.mock.calls.map((c) => c[2])).toEqual([1]);
  });

  // @ac AC-49.18 AC-49.20
  it.each([
    ['no contesta', undefined],
    ['falla', new ErrorApi(503, 'SERVICIO_OCUPADO', 'x')],
    ['manda otra versión', textosPublicados(1)],
    ['llega a medias', { publicados: true }],
  ])('si no se pueden traer los nuevos (%s) deja seguir sin aceptar nada', async (_caso, respuesta) => {
    const { u, sim, creados, textos } = await conTextos();
    await u.type(nombre(), 'La Ceiba');
    sim.fallarUnaVez('crearRestaurante', CAMBIADOS);
    textos.responderCon(respuesta);
    await u.click(boton());
    await avanzar(3_100);
    expect(await screen.findByRole('alert')).toHaveTextContent('Puedes continuar sin aceptar nada');
    expect(boton()).toHaveTextContent('Continuar');
    expect(nombre()).toHaveValue('La Ceiba');
    await avanzar(700);
    await u.click(boton());
    await enLaCarta();
    expect(creados().map((l) => l.argumentos[1])).toEqual([1, undefined]);
  });
});

describe('nada se detiene por los textos', () => {
  // @ac AC-49.18
  it('a los 3 s sin respuesta se queda en «Continuar» aunque lleguen después, y crea sin aceptar', async () => {
    const textos = crearTextosSimulados();
    const { u, creados } = montar(textos);
    expect(boton()).toHaveTextContent('Continuar');
    expect(boton()).toBeEnabled();
    await u.type(nombre(), 'La Ceiba');
    await avanzar(3_100);
    textos.contestar(textosPublicados());
    await avanzar(1_000);
    expect(boton()).toHaveTextContent('Continuar');
    expect(screen.queryByText(/Frase de prueba/)).toBeNull();
    await u.click(boton());
    await enLaCarta();
    expect(creados().map((l) => l.argumentos[1])).toEqual([undefined]);
  });

  // @ac AC-49.18
  it('antes de que lleguen también se puede crear, sin aceptar nada', async () => {
    const textos = crearTextosSimulados();
    const { u, creados } = montar(textos);
    await u.type(nombre(), 'La Ceiba{Enter}');
    await enLaCarta();
    expect(creados().map((l) => l.argumentos[1])).toEqual([undefined]);
  });

  // @ac AC-49.18 AC-49.20
  it('si llegan con el dedo en «Continuar», ese toque crea sin aceptar', async () => {
    const textos = crearTextosSimulados();
    const { u, creados } = montar(textos);
    await u.type(nombre(), 'La Ceiba');
    const b = boton();
    fireEvent.pointerDown(b);
    textos.contestar(textosPublicados());
    await avanzar(50);
    expect(b).toHaveTextContent('Continuar');
    fireEvent.pointerUp(b);
    fireEvent.click(b);
    await enLaCarta();
    expect(creados().map((l) => l.argumentos[1])).toEqual([undefined]);
  });

  // @ac AC-49.20
  it('el toque que ya venía cuando aparecieron no acepta lo que nadie leyó', async () => {
    const textos = crearTextosSimulados();
    const { u, creados } = montar(textos);
    await u.type(nombre(), 'La Ceiba');
    textos.contestar(textosPublicados());
    await waitFor(() => expect(boton()).toHaveTextContent('Acepto y sigo'));
    fireEvent.click(boton());
    fireEvent.click(boton());
    await avanzar(300);
    expect(creados()).toHaveLength(0);
    await avanzar(700);
    fireEvent.click(boton());
    await enLaCarta();
    expect(creados().map((l) => l.argumentos[1])).toEqual([1]);
  });

  // @ac AC-49.18
  it('sin publicar, con un servidor de antes, caído o a medias, la pantalla es la misma y crea como siempre', async () => {
    const pantallas: string[] = [];
    for (const respuesta of [SIN_TEXTOS, new ErrorApi(404, 'X', 'x'), new ErrorApi(429, 'X', 'x'), new ErrorApi(503, 'X', 'x'), SIN_RED, { publicados: true }, null]) {
      const textos = crearTextosSimulados(respuesta);
      const { u, creados, container } = montar(textos);
      await avanzar(700);
      pantallas.push(container.innerHTML.replace(/:r[0-9a-z]+:/g, ':id:'));
      await u.type(nombre(), 'La Ceiba{Enter}');
      await enLaCarta();
      expect(creados().map((l) => l.argumentos[1])).toEqual([undefined]);
      textos.textos.detener();
      document.body.innerHTML = '';
      window.sessionStorage.clear();
    }
    expect(new Set(pantallas).size).toBe(1);
    expect(pantallas[0]).toContain('<button type="submit"');
  });
});
