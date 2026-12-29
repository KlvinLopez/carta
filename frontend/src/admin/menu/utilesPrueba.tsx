import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { crearServicioMenuSimulado, platilloDe, type OpcionesMenuSimulado } from '../../mocks/servicioMenuSimulado';
import type { Restaurante } from '../armazon/RestauranteActivo';
import { PantallaMenuConServicio } from './PantallaMenu';
import type { CambiosPlatillo, Platillo } from './tipos';

export const RESTAURANTE = {
  id: '11111111-1111-4111-8111-111111111111',
  nombre: 'Taquería El Paso',
  slug: 'taqueria-el-paso',
  tema: 'vino',
  activo: true,
} as Restaurante;

/**
 * El reloj del teléfono, parado: avanza sólo cuando la prueba lo dice, tarde lo que tarde la CI entre dos toques. En
 * `beforeEach`, con `vi.restoreAllMocks()` en `afterEach`.
 */
export function pararElReloj(): (ms: number) => void {
  let hora = 10_000; // Entera: con decimales, 600 ms después pueden ser 599.99…
  vi.spyOn(performance, 'now').mockImplementation(() => hora);
  return (ms) => void (hora += ms);
}

/** Monta la pantalla Menú con el servicio simulado (sin red, sin Firebase). */
export function montarMenu(opciones: OpcionesMenuSimulado = {}) {
  const sim = crearServicioMenuSimulado(opciones);
  const u = userEvent.setup();
  const vista = render(
    <MemoryRouter>
      <PantallaMenuConServicio servicio={sim.servicio} restaurante={RESTAURANTE} />
    </MemoryRouter>,
  );
  return { sim, u, ...vista };
}

export type M = ReturnType<typeof montarMenu>;

export const MOLE: Partial<Platillo> = { nombre: 'Mole negro', descripcion: 'Con pato', alergenos: ['cacahuate', 'ajonjoli'] };
export const SIN_SABER = 'No sabemos si se guardó. Toca «Guardar cambios» otra vez para asegurarte.';
export const NO_SABEMOS = `No pudimos conectar. ${SIN_SABER}`;
export const SIN_RED = () => new ErrorApi(0, 'SIN_RED', 'No pudimos conectar.');

/**
 * La respuesta del próximo guardado no llega. `antes`: el cambio sí se aplicó; `nunca`: no; `tarde`: se aplica después de la siguiente
 * lectura, justo antes de que salga el siguiente guardado.
 */
export function perder(m: M, seAplica: 'antes' | 'nunca' | 'tarde' = 'antes', error: unknown = SIN_RED()) {
  const real = m.sim.servicio.cambiarPlatillo.bind(m.sim.servicio);
  let perdida = false;
  let enCamino: (() => Promise<unknown>) | null = null;
  m.sim.servicio.cambiarPlatillo = async (id, c) => {
    if (!perdida) {
      perdida = true;
      if (seAplica === 'antes') await real(id, c);
      if (seAplica === 'tarde') enCamino = () => real(id, c);
      throw error;
    }
    await enCamino?.();
    enCamino = null;
    return real(id, c);
  };
}

type Metodo = 'cambiarPlatillo' | 'darDeBaja' | 'reordenarPlatillos' | 'listarPlatillos' | 'quitarFoto';
/** Qué le pasa a una petición: `real` la hace de verdad. */
export type Como = (real: () => Promise<unknown>) => Promise<unknown>;
export const quedoSinRespuesta: Como = async (real) => {
  await real();
  throw SIN_RED();
};
export const nuncaLlego: Como = async () => {
  throw SIN_RED();
};
/** Se queda en camino hasta `soltar()`. `antes`: lo que pasa al salir; la respuesta (o el fallo) llega al soltarla. */
export function enCamino(antes: Como = (real) => real()): { como: Como; soltar: () => Promise<void> } {
  let abrir = () => {};
  const puerta = new Promise<void>((r) => (abrir = r));
  return {
    como: async (real) => {
      const [listo] = await Promise.allSettled([antes(real).then((x) => structuredClone(x))]);
      await puerta;
      if (listo.status === 'rejected') throw listo.reason;
      return listo.value;
    },
    soltar: () =>
      act(async () => {
        abrir();
        for (let i = 0; i < 20; i += 1) await Promise.resolve();
      }),
  };
}
/** Lo que le pasa a cada llamada de ese método, en orden (`null`: la de verdad); de ahí en adelante, las de verdad. */
export function laRed(m: M, metodo: Metodo, ...como: (Como | null)[]) {
  const real = m.sim.servicio[metodo].bind(m.sim.servicio) as (...a: unknown[]) => Promise<unknown>;
  Object.assign(m.sim.servicio, {
    [metodo]: (...a: unknown[]) => {
      const este = como.shift();
      return este ? este(() => real(...a)) : real(...a);
    },
  });
}

/** Una carta de un platillo y su hoja, con el reloj parado. Se llama una vez, arriba del archivo. */
export function conLaHoja() {
  let avanzar: (ms: number) => void;
  beforeEach(() => {
    avanzar = pararElReloj();
  });
  afterEach(() => void vi.restoreAllMocks());
  const pasaUnRato = () => avanzar(600);

  const abrirHoja = async (m: M) => {
    await m.u.click(screen.getByRole('button', { name: /^Editar / }));
    await screen.findByRole('dialog');
  };
  async function abrir(parche: Partial<Platillo> = MOLE) {
    const m = montarMenu({ platillos: [platilloDe(1, parche)] });
    await screen.findByRole('heading', { name: /^Tacos/ });
    pasaUnRato();
    await abrirHoja(m);
    return m;
  }
  const hoja = () => screen.getByRole('dialog');
  const campo = (nombre: string) => within(hoja()).getByRole('textbox', { name: nombre });
  return {
    pasaUnRato,
    abrirHoja,
    abrir,
    base: (m: M) => m.sim.platillos[0]!,
    hoja,
    categoria: () => within(hoja()).getByRole('combobox', { name: 'Categoría' }),
    campo,
    chips: (lista = 'Alérgenos') =>
      within(within(hoja()).getByRole('list', { name: lista }))
        .queryAllByRole('listitem')
        .map((li) => li.textContent!.replace('×', '')),
    cambios: (m: M) => m.sim.llamadasDe('cambiarPlatillo').map((l) => l.argumentos[1] as CambiosPlatillo),
    cerrada: () => waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument()),
    quitar: (m: M, nombre: string) => m.u.click(within(hoja()).getByRole('button', { name: new RegExp(`Quitar.*${nombre}`, 'i') })),
    poner: (m: M, nombre: string, lista = 'Alérgenos') => m.u.type(campo(lista), `${nombre}{Enter}`),
    async escribir(m: M, nombre: string, texto: string) {
      await m.u.clear(campo(nombre));
      if (texto) await m.u.type(campo(nombre), texto);
    },
    async guardar(m: M) {
      pasaUnRato();
      await m.u.click(within(hoja()).getByRole('button', { name: 'Guardar cambios' }));
    },
    loDice: async (texto: string | RegExp) => expect(await within(hoja()).findByText(texto)).toBeInTheDocument(),
    /** La siguiente lectura no contesta hasta que se suelta, con lo que había al pedirla o con `error`. */
    retenerLaLectura(m: M, error?: unknown) {
      const real = m.sim.servicio.listarPlatillos.bind(m.sim.servicio);
      let soltar = () => {};
      m.sim.servicio.listarPlatillos = async (...a) => {
        m.sim.servicio.listarPlatillos = real;
        const leido = error ? undefined : structuredClone(await real(...a));
        await new Promise<void>((r) => (soltar = r));
        if (!leido) throw error;
        return leido;
      };
      return () => act(async () => soltar());
    },
  };
}
