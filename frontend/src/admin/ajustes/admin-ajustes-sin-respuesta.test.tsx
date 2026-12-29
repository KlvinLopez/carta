/**
 * T-4.63 · «Tu restaurante», el horario y la forma de entrar no dicen «no se pudo» de lo que quizá sí quedó: sin una
 * respuesta clara leen antes de hablar, y lo que está en duda se vuelve a mandar aunque se vea igual a lo guardado. Lo
 * de «Mesas sin movimiento» lo vigila `admin-sin-movimiento.test.tsx`.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import {
  crearServicioAjustesSimulado,
  restauranteSemilla,
  type AjustesSimulado,
  type OpcionesAjustesSimulado,
} from '../../mocks/servicioAjustesSimulado';
import type { Restaurante } from '../armazon/RestauranteActivo';
import { PLAZO_MS } from '../gestion/plazo';
import { COMPROBANDO, olvidarLoQueEstaEnDuda, SIN_CONFIRMAR, sinSaber } from '../gestion/useGuardadoConDuda';
import { TEXTOS_CORREO } from './correoTextos';
import { PantallaAjustesConServicio } from './PantallaAjustes';

afterEach(() => {
  olvidarLoQueEstaEnDuda();
  vi.useRealTimers();
});

/** Lo que tiene el panel; `poner` es otra parte de la pantalla que lo cambia por debajo. */
let tiene: Restaurante;
let poner: (r: Restaurante) => void;
let irse: () => void;
let volver: () => void;

function montar(opciones: OpcionesAjustesSimulado = {}, sim: AjustesSimulado = crearServicioAjustesSimulado({ restaurante: CON_VIERNES, ...opciones })) {
  function Panel() {
    const [restaurante, setRestaurante] = useState(opciones.restaurante ?? CON_VIERNES);
    const [enAjustes, setEnAjustes] = useState(true);
    tiene = restaurante;
    poner = setRestaurante;
    irse = () => setEnAjustes(false);
    volver = () => setEnAjustes(true);
    if (!enAjustes) return null;
    return <PantallaAjustesConServicio
      avisoEquipo={null} key={restaurante.id} servicio={sim.servicio} restaurante={restaurante} alGuardar={setRestaurante} />;
  }
  const vista = render(
    <MemoryRouter>
      <Panel />
    </MemoryRouter>,
  );
  return { sim, u: userEvent.setup(), ...vista };
}

type Usuario = ReturnType<typeof userEvent.setup>;
const datos = () => within(screen.getByRole('form', { name: 'Tu restaurante' }));
const horario = () => within(screen.getByRole('region', { name: 'Horario' }));
const variante = () => within(screen.getByRole('region', { name: 'Cómo se entra a una mesa' }));
const nombre = () => datos().getByLabelText('Nombre');
const zona = () => horario().getByLabelText('Zona horaria');
const radio = (cual: 'Segura' | 'Cómoda') => variante().getByRole('radio', { name: new RegExp(`^${cual}`) });

const CON_VIERNES: Restaurante = {
  ...restauranteSemilla,
  horario: { horario: { version: 1, dias: { vie: [{ abre: '18:00', cierra: '02:00' }] } }, zona_horaria: 'America/Mexico_City' },
};

/** Cada sección, con un cambio y su regreso. */
const SECCIONES = [
  {
    seccion: 'Tu restaurante',
    donde: datos,
    boton: 'Guardar cambios',
    exito: 'Cambios guardados.',
    cambiar: async (u: Usuario) => {
      await u.clear(nombre());
      await u.type(nombre(), 'El Paso Norte');
    },
    regresar: async (u: Usuario) => {
      await u.clear(nombre());
      await u.type(nombre(), 'Taquería El Paso');
    },
    guardado: (r: Restaurante) => r.nombre,
    antes: 'Taquería El Paso',
    despues: 'El Paso Norte',
    cuerpoDeAntes: { nombre: 'Taquería El Paso' },
    seVe: () => (nombre() as HTMLInputElement).value,
  },
  {
    seccion: 'Horario',
    donde: horario,
    boton: 'Guardar horario',
    exito: 'Horario guardado. Aplica desde el siguiente escaneo.',
    cambiar: async (u: Usuario) => void (await u.selectOptions(zona(), 'America/Cancun')),
    regresar: async (u: Usuario) => void (await u.selectOptions(zona(), 'America/Mexico_City')),
    guardado: (r: Restaurante) => r.horario.zona_horaria,
    antes: 'America/Mexico_City',
    despues: 'America/Cancun',
    cuerpoDeAntes: { horario: { zona_horaria: 'America/Mexico_City' } },
    seVe: () => (zona() as HTMLSelectElement).value,
  },
  {
    seccion: 'Cómo se entra a una mesa',
    donde: variante,
    boton: 'Guardar forma de entrar',
    exito: 'Guardado. Aplica a la siguiente persona que se una.',
    cambiar: async (u: Usuario) => void (await u.click(radio('Cómoda'))),
    regresar: async (u: Usuario) => void (await u.click(radio('Segura'))),
    guardado: (r: Restaurante) => r.variante_entrada,
    antes: 'segura',
    despues: 'comoda',
    cuerpoDeAntes: { variante_entrada: 'segura' },
    seVe: () => ((radio('Cómoda') as HTMLInputElement).checked ? 'comoda' : 'segura'),
  },
] as const;
type Seccion = (typeof SECCIONES)[number];

const boton = (s: Seccion) => s.donde().getByRole('button', { name: s.boton });
const exito = (s: Seccion) => s.donde().queryByText(s.exito);
const cuerpos = (sim: AjustesSimulado) => sim.llamadas.filter((l) => l.metodo === 'cambiar').map((l) => l.argumentos[0]);

const sinRed = () => new ErrorApi(0, 'SIN_RED', 'No pudimos conectar con Carta.');
const lanza = (error: unknown) => () => {
  throw error;
};
const nunca = () => new Promise<never>(() => {});

/** Las formas de quedarse sin respuesta después de que el servidor ya guardó. */
const SIN_RESPUESTA: [string, () => unknown][] = [
  ['sin red', lanza(sinRed())],
  ['un 500', lanza(new ErrorApi(500, 'ERROR_INTERNO', 'Algo salió mal.'))],
  ['un 503 del borde', lanza(new ErrorApi(503, 'SERVICIO_NO_DISPONIBLE', 'Sin servicio.'))],
  ['un 408', lanza(new ErrorApi(408, 'PETICION_LENTA', 'Tardó demasiado.'))],
  ['un 429', lanza(new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'Espera un momento.'))],
  ['una respuesta ilegible', () => '<!doctype html>'],
];

describe.each(SECCIONES)('$seccion sin respuesta (T-4.63)', (s) => {
  it.each(SIN_RESPUESTA)('con %s y el cambio ya hecho, lee y dice que quedó', async (_como, falla) => {
    const { sim, u } = montar();
    sim.alContestar('cambiar', falla);
    await s.cambiar(u);
    await u.click(boton(s));
    expect(await s.donde().findByText(s.exito)).toBeInTheDocument();
    expect(sim.veces('leer')).toBe(1);
    expect(s.donde().queryByRole('alert')).not.toBeInTheDocument();
    expect(s.seVe()).toBe(s.despues);
    expect(s.guardado(tiene)).toBe(s.despues);
    expect(boton(s)).toBeDisabled();
  });

  it('a los 15 s sin respuesta dice que lo está comprobando, y luego que quedó', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { sim, u } = montar();
    let contestar!: () => void;
    sim.alContestar('cambiar', nunca);
    sim.alContestar('leer', () => new Promise<void>((listo) => (contestar = listo)));
    await s.cambiar(u);
    await u.click(boton(s));
    await act(() => vi.advanceTimersByTimeAsync(PLAZO_MS - 100));
    expect(sim.veces('leer')).toBe(0);
    expect(boton(s)).toHaveAttribute('aria-busy', 'true');
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(s.donde().getByRole('alert')).toHaveTextContent(COMPROBANDO);
    expect(exito(s)).not.toBeInTheDocument();
    await act(async () => contestar());
    expect(exito(s)).toBeInTheDocument();
    expect(s.donde().queryByRole('alert')).not.toBeInTheDocument();
  });

  it('si no guardó, lee y dice que sigue lo de antes, sin soltar lo elegido', async () => {
    const { sim, u } = montar();
    sim.fallarUnaVez('cambiar', sinRed());
    await s.cambiar(u);
    await u.click(boton(s));
    expect(await s.donde().findByRole('alert')).toHaveTextContent(SIN_CONFIRMAR);
    expect(sim.veces('leer')).toBe(1);
    expect(exito(s)).not.toBeInTheDocument();
    expect(s.seVe()).toBe(s.despues);
    expect(boton(s)).toBeEnabled();
    await u.click(boton(s));
    expect(await s.donde().findByText(s.exito)).toBeInTheDocument();
    expect(s.guardado(sim.restaurante())).toBe(s.despues);
  });

  it('si tampoco puede leer no asegura nada', async () => {
    const { sim, u } = montar();
    sim.alContestar('cambiar', lanza(sinRed()));
    sim.alContestar('leer', lanza(sinRed()));
    await s.cambiar(u);
    await u.click(boton(s));
    expect(await s.donde().findByRole('alert')).toHaveTextContent(sinSaber(s.boton));
    expect(exito(s)).not.toBeInTheDocument();
    expect(boton(s)).toBeEnabled();
  });

  it('lo que está en duda se vuelve a mandar aunque se vea igual a lo guardado (entró tarde)', async () => {
    const { sim, u } = montar();
    sim.fallarUnaVez('cambiar', sinRed()); // todavía no entra
    await s.cambiar(u);
    await u.click(boton(s));
    await s.donde().findByRole('alert');
    await s.regresar(u);
    expect(boton(s)).toBeEnabled();
    // El primer cambio entra ahora, después de la lectura.
    await act(async () => void (await sim.servicio.cambiar('r', cuerpos(sim)[0] as never)));
    await u.click(boton(s));
    expect(await s.donde().findByText(s.exito)).toBeInTheDocument();
    expect(cuerpos(sim).at(-1)).toStrictEqual(s.cuerpoDeAntes);
    expect(s.guardado(sim.restaurante())).toBe(s.antes);
    expect(boton(s)).toBeDisabled();
  });

  it('lo que se regresó no se voltea si el cambio tardío aparece en la pantalla antes de guardar', async () => {
    const { sim, u } = montar();
    sim.fallarUnaVez('cambiar', sinRed());
    await s.cambiar(u);
    await u.click(boton(s));
    await s.donde().findByRole('alert');
    await s.regresar(u);
    await act(async () => void (await sim.servicio.cambiar('r', cuerpos(sim)[0] as never)));
    act(() => poner(sim.restaurante())); // lo trae la respuesta de otra sección
    expect(s.seVe()).toBe(s.antes);
    await u.click(boton(s));
    expect(await s.donde().findByText(s.exito)).toBeInTheDocument();
    expect(s.guardado(sim.restaurante())).toBe(s.antes);
  });

  it('un 4xx es un no: no lee, lo dice, y volver a lo de antes apaga el botón', async () => {
    const { sim, u } = montar();
    sim.fallarUnaVez('cambiar', new ErrorApi(422, 'PAYLOAD_INVALIDO', 'Eso no se puede.'));
    await s.cambiar(u);
    await u.click(boton(s));
    expect(await s.donde().findByRole('alert')).toHaveTextContent('Eso no se puede.');
    expect(sim.veces('leer')).toBe(0);
    await s.regresar(u);
    expect(boton(s)).toBeDisabled();
  });

  it('salir a medio guardar y volver: comprueba solo y no dice nada de más', async () => {
    const { sim, u } = montar();
    sim.alContestar('cambiar', nunca);
    await s.cambiar(u);
    await u.click(boton(s));
    act(() => irse());
    let contestar!: () => void;
    sim.alContestar('leer', () => new Promise<void>((listo) => (contestar = listo)));
    act(() => volver());
    expect(boton(s)).toHaveAttribute('aria-busy', 'true');
    expect(s.seVe()).toBe(s.despues);
    expect(exito(s)).not.toBeInTheDocument();
    await act(async () => contestar());
    expect(exito(s)).toBeInTheDocument();
    expect(sim.veces('leer')).toBe(1);
  });

  it.each(['antes de la lectura', 'después de una lectura que aún no lo veía'])(
    'salir, volver y que la respuesta de antes llegue %s: dice que quedó y no se queda con lo escrito',
    async (cuando) => {
      const { sim, u } = montar();
      let contestar!: () => void;
      let entrar!: () => void;
      // El servidor tarda en guardar y en contestar: hasta `entrar` la lectura todavía ve lo de antes.
      const guardarDeVerdad = sim.servicio.cambiar;
      sim.servicio.cambiar = async (...argumentos) => {
        await new Promise<void>((listo) => (entrar = listo));
        return guardarDeVerdad(...argumentos);
      };
      await s.cambiar(u);
      await u.click(boton(s));
      act(() => irse());
      if (cuando === 'antes de la lectura') sim.alContestar('leer', () => new Promise<void>((listo) => (contestar = listo)));
      await act(async () => volver());
      await act(async () => entrar());
      if (cuando === 'antes de la lectura') await act(async () => contestar());
      expect(await s.donde().findByText(s.exito)).toBeInTheDocument();
      expect(s.donde().queryByRole('alert')).not.toBeInTheDocument();
      expect(s.seVe()).toBe(s.despues);
      expect(boton(s)).toBeDisabled();
      // Ya no hay nada «escrito aquí»: lo que otra persona cambie se ve y no se regresa.
      sim.cambiarPorFuera(CON_VIERNES);
      act(() => poner(CON_VIERNES));
      expect(s.seVe()).toBe(s.antes);
      expect(boton(s)).toBeDisabled();
    },
  );

  it('lo que no se pudo comprobar sigue ahí al volver, y el botón encendido', async () => {
    const { sim, u } = montar();
    sim.fallarUnaVez('cambiar', sinRed());
    await s.cambiar(u);
    await u.click(boton(s));
    await s.donde().findByRole('alert');
    act(() => irse());
    sim.alContestar('leer', lanza(sinRed()));
    act(() => volver());
    expect(await s.donde().findByRole('alert')).toHaveTextContent(sinSaber(s.boton));
    expect(s.seVe()).toBe(s.despues);
    expect(boton(s)).toBeEnabled();
  });

  it('otro restaurante no ve la duda de éste', async () => {
    const primero = montar();
    primero.sim.alContestar('cambiar', lanza(sinRed()));
    primero.sim.alContestar('leer', lanza(sinRed()));
    await s.cambiar(primero.u);
    await primero.u.click(boton(s));
    await s.donde().findByRole('alert');
    primero.unmount();
    const otro = montar({ restaurante: { ...CON_VIERNES, id: '22222222-2222-4222-8222-222222222222' } });
    expect(s.donde().queryByRole('alert')).not.toBeInTheDocument();
    expect(boton(s)).toBeDisabled();
    expect(otro.sim.veces('leer')).toBe(0);
  });

  it('al guardar, el foco pasa a lo que se anuncia; si la persona ya está en otra cosa, no se le mueve', async () => {
    const { sim, u } = montar();
    await s.cambiar(u);
    await u.click(boton(s));
    await waitFor(() => expect(s.donde().getByRole('status')).toHaveFocus());

    let contestar!: () => void;
    sim.alContestar('cambiar', () => new Promise<void>((listo) => (contestar = listo)));
    await s.regresar(u);
    await u.click(boton(s));
    expect(boton(s)).toHaveFocus(); // mientras va en camino sigue siendo donde estaba
    const enlace = screen.getByRole('link', { name: 'Ir a Mesas' });
    enlace.focus();
    await act(async () => contestar());
    expect(exito(s)).toBeInTheDocument();
    expect(enlace).toHaveFocus();
  });
});

describe('una lectura sólo pone lo suyo (T-4.63)', () => {
  const OTRA_PERSONA: Partial<Restaurante> = {
    telefono: '55 0000 0000',
    email: 'otra@elpaso.example',
    horario: { horario: null, zona_horaria: 'America/Tijuana' },
    variante_entrada: 'comoda',
  };
  const SUYO = [
    ['Tu restaurante', ['telefono', 'email']],
    ['Horario', ['horario']],
    ['Cómo se entra a una mesa', ['variante_entrada']],
  ] as const;

  it.each(SECCIONES)('la de $seccion no trae lo que alguien cambió en las otras', async (s) => {
    const { sim, u } = montar();
    await screen.findByText(TEXTOS_CORREO.de_la_cuenta);
    sim.fallarUnaVez('cambiar', sinRed());
    sim.cambiarPorFuera(OTRA_PERSONA);
    await s.cambiar(u);
    await u.click(boton(s));
    await waitFor(() => expect(boton(s)).not.toHaveAttribute('aria-busy'));
    expect(sim.veces('leer')).toBe(1);
    const suyos = SUYO.find(([seccion]) => seccion === s.seccion)![1] as readonly string[];
    for (const campo of ['telefono', 'email', 'horario', 'variante_entrada'] as const) {
      expect(tiene[campo], campo).toEqual(suyos.includes(campo) ? OTRA_PERSONA[campo] : CON_VIERNES[campo]);
    }
  });

  it('la del correo trae sólo el correo', async () => {
    const { sim } = montar();
    await screen.findByText(TEXTOS_CORREO.de_la_cuenta);
    sim.cambiarPorFuera(OTRA_PERSONA);
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    await waitFor(() => expect(tiene.email).toBe('otra@elpaso.example'));
    expect(tiene.telefono).toBe(restauranteSemilla.telefono);
    expect(tiene.variante_entrada).toBe('segura');
    expect(tiene.horario).toEqual(CON_VIERNES.horario);
  });

  it('dos secciones en duda a la vez se comprueban cada una, sin pisarse', async () => {
    const { sim, u } = montar();
    sim.alContestar('cambiar', nunca);
    sim.alContestar('cambiar', nunca);
    await SECCIONES[0].cambiar(u);
    await u.click(boton(SECCIONES[0]));
    await SECCIONES[2].cambiar(u);
    await u.click(boton(SECCIONES[2]));
    act(() => irse());
    act(() => volver());
    for (const s of [SECCIONES[0], SECCIONES[2]]) expect(await s.donde().findByText(s.exito)).toBeInTheDocument();
    expect(tiene.nombre).toBe('El Paso Norte');
    expect(tiene.variante_entrada).toBe('comoda');
  });
});

describe('«Tu restaurante»: lo propio (T-4.63)', () => {
  const correo = () => datos().getByLabelText('Correo');
  const escribir = async (u: Usuario, campo: HTMLElement, texto: string) => {
    await u.clear(campo);
    await u.type(campo, texto);
  };

  it('lo que el servidor guarda limpio también es «quedó»', async () => {
    const { sim, u } = montar();
    sim.alContestar('cambiar', lanza(sinRed()));
    fireEvent.change(nombre(), { target: { value: '  El   Paso\u200b Norte \u200d' } });
    fireEvent.change(datos().getByLabelText('Domicilio'), { target: { value: 'Calle 1  # 2\u200b' } });
    await u.click(boton(SECCIONES[0]));
    expect(await datos().findByText('Cambios guardados.')).toBeInTheDocument();
    expect(sim.restaurante().nombre).toBe('El Paso Norte');
    expect(nombre()).toHaveValue('El Paso Norte');
    expect(datos().getByLabelText('Domicilio')).toHaveValue('Calle 1  # 2');
  });

  it('mientras se guarda los campos no se editan: lo que se escribiera se perdería', async () => {
    const { sim, u } = montar();
    sim.alContestar('cambiar', nunca);
    await SECCIONES[0].cambiar(u);
    await u.click(boton(SECCIONES[0]));
    for (const etiqueta of ['Nombre', 'Domicilio', 'Teléfono', 'Correo', /Logo/]) {
      expect(datos().getByLabelText(etiqueta)).toHaveAttribute('readonly');
    }
  });

  it('un correo en duda no se da por comprobado, ni el de antes, y volver a mandarlo no manda dos correos', async () => {
    const { sim, u } = montar();
    await screen.findByText(TEXTOS_CORREO.de_la_cuenta);
    sim.alContestar('cambiar', lanza(sinRed()));
    sim.alContestar('leer', lanza(sinRed()));
    await escribir(u, correo(), 'caja@elpaso.example');
    await u.click(boton(SECCIONES[0]));
    await datos().findByText(sinSaber('Guardar cambios'));
    expect(screen.queryByText(TEXTOS_CORREO.de_la_cuenta)).not.toBeInTheDocument();
    await escribir(u, correo(), restauranteSemilla.email!);
    expect(screen.queryByText(TEXTOS_CORREO.de_la_cuenta)).not.toBeInTheDocument();
    await escribir(u, correo(), 'caja@elpaso.example');
    await u.click(boton(SECCIONES[0]));
    await datos().findByText('Cambios guardados.');
    expect(await screen.findByText(TEXTOS_CORREO.esperando)).toBeInTheDocument();
    expect(sim.veces('mandarCorreo')).toBe(0);
  });

  it('a quien no es el dueño no se le vuelve a mandar el correo en duda', async () => {
    const sim = crearServicioAjustesSimulado({ restaurante: CON_VIERNES, rol: 'otro' });
    sim.alContestar('correo', nunca); // todavía no se sabe quién es
    const { u } = montar({}, sim);
    sim.fallarUnaVez('cambiar', sinRed());
    sim.alContestar('leer', lanza(sinRed()));
    await escribir(u, correo(), 'caja@elpaso.example');
    await escribir(u, nombre(), 'El Paso Norte');
    await u.click(boton(SECCIONES[0]));
    await datos().findByText(sinSaber('Guardar cambios'));
    act(() => irse());
    act(() => volver()); // ahora sí contesta quién es
    expect(await datos().findByText('Sólo el dueño puede cambiarlo.')).toBeInTheDocument();
    await waitFor(() => expect(boton(SECCIONES[0])).not.toHaveAttribute('aria-busy'));
    await u.click(boton(SECCIONES[0]));
    expect(await datos().findByText('Cambios guardados.')).toBeInTheDocument();
    expect(cuerpos(sim).at(-1)).toStrictEqual({ nombre: 'El Paso Norte' });
  });

  it('lo que está en duda se manda también junto con lo que se cambie después', async () => {
    const { sim, u } = montar();
    sim.fallarUnaVez('cambiar', sinRed());
    await SECCIONES[0].cambiar(u);
    await u.click(boton(SECCIONES[0]));
    await datos().findByRole('alert');
    await SECCIONES[0].regresar(u);
    await escribir(u, datos().getByLabelText('Teléfono'), '55 9999 0000');
    await u.click(boton(SECCIONES[0]));
    await datos().findByText('Cambios guardados.');
    expect(cuerpos(sim).at(-1)).toStrictEqual({ nombre: 'Taquería El Paso', telefono: '55 9999 0000' });
  });
});

describe('el horario: lo propio (T-4.63)', () => {
  const s = SECCIONES[1];

  it('un día apagado en duda se ve apagado al volver y vuelve a mandarse; «Con horario» sin días sigue avisando', async () => {
    const { sim, u } = montar();
    sim.fallarUnaVez('cambiar', sinRed());
    await u.click(horario().getByRole('switch', { name: 'Cerrado: Lunes' }));
    await u.click(boton(s));
    await horario().findByRole('alert');
    act(() => irse());
    act(() => volver());
    expect(horario().getByRole('switch', { name: 'Abierto: Lunes' })).toBeInTheDocument();
    await u.click(horario().getByRole('switch', { name: 'Abierto: Lunes' }));
    expect(boton(s)).toBeEnabled();
    await u.click(boton(s));
    await horario().findByText(s.exito);
    expect(cuerpos(sim).at(-1)).toEqual({ horario: { horario: CON_VIERNES.horario.horario } });
  });

  it('la lectura trae la zona que otra persona cambió: reintentar los días no la regresa', async () => {
    const { sim, u } = montar();
    sim.fallarUnaVez('cambiar', sinRed());
    sim.cambiarPorFuera({ horario: { ...CON_VIERNES.horario, zona_horaria: 'America/Tijuana' } });
    await u.click(horario().getByRole('switch', { name: 'Cerrado: Lunes' }));
    await u.click(boton(s));
    await horario().findByRole('alert');
    expect(zona()).toHaveValue('America/Tijuana');
    await u.click(boton(s));
    await horario().findByText(s.exito);
    expect(sim.restaurante().horario.zona_horaria).toBe('America/Tijuana');
    expect(cuerpos(sim).at(-1)).not.toHaveProperty('horario.zona_horaria');
  });

  it('la lectura trae los días que otra persona cambió: reintentar la zona no los regresa', async () => {
    const { sim, u } = montar();
    const deOtro = { version: 1 as const, dias: { mar: [{ abre: '09:00', cierra: '17:00' }] } };
    sim.fallarUnaVez('cambiar', sinRed());
    sim.cambiarPorFuera({ horario: { ...CON_VIERNES.horario, horario: deOtro } });
    await s.cambiar(u);
    await u.click(boton(s));
    await horario().findByRole('alert');
    expect(horario().getByRole('switch', { name: 'Abierto: Martes' })).toBeInTheDocument();
    await u.click(boton(s));
    await horario().findByText(s.exito);
    expect(sim.restaurante().horario).toEqual({ horario: deOtro, zona_horaria: 'America/Cancun' });
  });

  it('un día regresado no se voltea si el cambio tardío aparece antes de guardar', async () => {
    const { sim, u } = montar();
    sim.fallarUnaVez('cambiar', sinRed());
    await u.click(horario().getByRole('switch', { name: 'Cerrado: Lunes' }));
    await u.click(boton(s));
    await horario().findByRole('alert');
    await u.click(horario().getByRole('switch', { name: 'Abierto: Lunes' }));
    await act(async () => void (await sim.servicio.cambiar('r', cuerpos(sim)[0] as never)));
    act(() => poner(sim.restaurante()));
    expect(horario().getByRole('switch', { name: 'Cerrado: Lunes' })).toBeInTheDocument();
    await u.click(boton(s));
    await horario().findByText(s.exito);
    expect(sim.restaurante().horario).toEqual(CON_VIERNES.horario);
  });

  it('quitar el horario sin respuesta: si quedó, lo dice', async () => {
    const { sim, u } = montar();
    sim.alContestar('cambiar', lanza(sinRed()));
    await u.click(horario().getByRole('switch', { name: /Horario de atención/ }));
    await u.click(boton(s));
    expect(await horario().findByText(s.exito)).toBeInTheDocument();
    expect(sim.restaurante().horario.horario).toBeNull();
  });
});

describe('la forma de entrar: lo propio (T-4.63)', () => {
  const s = SECCIONES[2];

  it('a quien no es el dueño, al reintentar le contesta el 404 y la sección se va sin dejar duda', async () => {
    const sim = crearServicioAjustesSimulado({ restaurante: CON_VIERNES, rol: 'otro' });
    const { u } = montar({}, sim);
    sim.fallarUnaVez('cambiar', sinRed());
    await s.cambiar(u);
    await u.click(boton(s));
    await variante().findByRole('alert');
    await u.click(boton(s));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Cómo se entra a una mesa' })).not.toBeInTheDocument());
    act(() => irse());
    act(() => volver());
    expect(sim.veces('leer')).toBe(1);
    expect(screen.getByRole('button', { name: 'Guardar forma de entrar' })).toBeDisabled();
  });
});

/** La respuesta del siguiente `PATCH` se queda en camino, con lo que el servidor tenía al hacerlo. */
function retenerRespuesta(sim: AjustesSimulado) {
  let soltar!: () => void;
  sim.alContestar('cambiar', () => new Promise<void>((listo) => (soltar = listo)));
  return () => act(async () => soltar());
}

/** El siguiente `PATCH` tarda entero: no entra en el servidor ni contesta hasta que se suelta. */
function elSiguienteTarda(sim: AjustesSimulado) {
  let entrar!: () => void;
  const deVerdad = sim.servicio.cambiar;
  sim.servicio.cambiar = async (...argumentos) => {
    sim.servicio.cambiar = deVerdad;
    await new Promise<void>((listo) => (entrar = listo));
    return deVerdad(...argumentos);
  };
  return () => act(async () => entrar());
}

/** Guarda con la respuesta por llegar, se va de Ajustes y vuelve: la lectura todavía no ve el cambio. */
async function irseAMedioGuardar(s: Seccion, u: Usuario, sim: AjustesSimulado) {
  const entrar = elSiguienteTarda(sim);
  await s.cambiar(u);
  await u.click(boton(s));
  act(() => irse());
  await act(async () => volver());
  await waitFor(() => expect(boton(s)).not.toHaveAttribute('aria-busy'));
  return entrar;
}

describe.each(SECCIONES)('$seccion: la respuesta tardía no toca lo que se está escribiendo (T-4.63)', (s) => {
  it.each([1, 2])('lo regresado sin tocar «Guardar» no se voltea ni se da por guardado (salidas: %i)', async (veces) => {
    const { sim, u } = montar();
    const entrar = await irseAMedioGuardar(s, u, sim);
    for (let i = 1; i < veces; i += 1) {
      act(() => irse());
      await act(async () => volver());
      await waitFor(() => expect(boton(s)).not.toHaveAttribute('aria-busy'));
    }
    await s.regresar(u);
    await entrar();
    expect(s.seVe()).toBe(s.antes);
    expect(exito(s)).not.toBeInTheDocument();
    expect(s.donde().queryByRole('alert')).not.toBeInTheDocument();
    expect(s.guardado(tiene)).toBe(s.despues);
    expect(boton(s)).toBeEnabled();
    await u.click(boton(s));
    expect(await s.donde().findByText(s.exito)).toBeInTheDocument();
    expect(s.guardado(sim.restaurante())).toBe(s.antes);
  });

  it('con un segundo intento rechazado, la respuesta del primero no borra el «no» ni dice «guardado»', async () => {
    const { sim, u } = montar();
    const entrar = await irseAMedioGuardar(s, u, sim);
    sim.fallarUnaVez('cambiar', new ErrorApi(422, 'PAYLOAD_INVALIDO', 'Eso no se puede.'));
    await u.click(boton(s)); // sin editar nada: se manda lo que estaba en duda
    expect(await s.donde().findByRole('alert')).toHaveTextContent('Eso no se puede.');
    await entrar();
    expect(s.donde().getByRole('alert')).toHaveTextContent('Eso no se puede.');
    expect(exito(s)).not.toBeInTheDocument();
  });
});

describe('lo recién escrito sobrevive a la respuesta tardía (T-4.63)', () => {
  it('«Tu restaurante»: el teléfono escrito al volver no se borra, y se manda', async () => {
    const [s] = SECCIONES;
    const { sim, u } = montar();
    const entrar = await irseAMedioGuardar(s, u, sim);
    const telefono = () => datos().getByLabelText('Teléfono');
    await u.clear(telefono());
    await u.type(telefono(), '55 1111 2222');
    await entrar();
    expect(telefono()).toHaveValue('55 1111 2222');
    expect(exito(s)).not.toBeInTheDocument();
    expect(boton(s)).toBeEnabled();
    await u.click(boton(s));
    expect(await datos().findByText(s.exito)).toBeInTheDocument();
    expect(cuerpos(sim).at(-1)).toStrictEqual({ telefono: '55 1111 2222' });
  });

  it('el horario: el día recién tocado no se regresa', async () => {
    const s = SECCIONES[1];
    const { sim, u } = montar();
    const entrar = await irseAMedioGuardar(s, u, sim);
    await u.click(horario().getByRole('switch', { name: 'Cerrado: Lunes' }));
    await entrar();
    expect(horario().getByRole('switch', { name: 'Abierto: Lunes' })).toBeInTheDocument();
    expect(exito(s)).not.toBeInTheDocument();
    await u.click(boton(s));
    expect(await horario().findByText(s.exito)).toBeInTheDocument();
    expect(sim.restaurante().horario.horario?.dias).toHaveProperty('lun');
    expect(sim.restaurante().horario.zona_horaria).toBe(s.despues);
  });

  it('«Mesas sin movimiento»: los minutos recién escritos no se borran', async () => {
    const tiempos = () => within(screen.getByRole('form', { name: 'Mesas sin movimiento' }));
    const minutos = (zonaDe: string) => tiempos().getByRole('textbox', { name: `${zonaDe} desde (minutos)` });
    const guardar = () => tiempos().getByRole('button', { name: 'Guardar tiempos y sonidos' });
    const escribirMinutos = async (u: Usuario, zonaDe: string, valor: string) => {
      await u.clear(minutos(zonaDe));
      await u.type(minutos(zonaDe), valor);
    };
    const { sim, u } = montar();
    const entrar = elSiguienteTarda(sim);
    await escribirMinutos(u, 'Revisar', '60');
    await u.click(guardar());
    act(() => irse());
    await act(async () => volver());
    await waitFor(() => expect(guardar()).not.toHaveAttribute('aria-busy'));
    await escribirMinutos(u, 'Rojo', '45');
    await entrar();
    expect(minutos('Rojo')).toHaveValue('45');
    expect(minutos('Revisar')).toHaveValue('60');
    expect(tiempos().queryByText(/^Guardado\./)).not.toBeInTheDocument();
    await u.click(guardar());
    await waitFor(() => expect(sim.restaurante().mesas_sin_movimiento?.rojo_min).toBe(45));
    expect(cuerpos(sim).at(-1)).toStrictEqual({ mesas_sin_movimiento: { rojo_min: 45 } });
  });

  it('«Mesas sin movimiento»: lo que se regresó no se voltea si el cambio tardío aparece antes de guardar', async () => {
    const tiempos = () => within(screen.getByRole('form', { name: 'Mesas sin movimiento' }));
    const amarillo = () => tiempos().getByRole('textbox', { name: 'Amarillo desde (minutos)' });
    const sonido = () => tiempos().getByRole('switch', { name: /: Rojo$/ });
    const guardar = () => tiempos().getByRole('button', { name: 'Guardar tiempos y sonidos' });
    const { sim, u } = montar();
    sim.fallarUnaVez('cambiar', sinRed());
    await u.clear(amarillo());
    await u.type(amarillo(), '25');
    await u.click(sonido());
    await u.click(guardar());
    await tiempos().findByText(SIN_CONFIRMAR);
    await u.clear(amarillo());
    await u.type(amarillo(), '20');
    await u.click(sonido());
    await act(async () => void (await sim.servicio.cambiar('r', cuerpos(sim)[0] as never)));
    act(() => poner(sim.restaurante()));
    expect(amarillo()).toHaveValue('20');
    expect(sonido()).toHaveAttribute('aria-checked', 'false');
    await u.click(guardar());
    await waitFor(() => expect(sim.restaurante().mesas_sin_movimiento?.amarillo_min).toBe(20));
    expect(sim.restaurante().mesas_sin_movimiento?.sonidos.rojo).toBe(false);
  });
});

describe('dos secciones que se cruzan no se pisan (T-4.63)', () => {
  const [deDatos, deHorario, deVariante] = SECCIONES;
  const guardarYVer = async (s: Seccion, u: Usuario) => {
    await s.cambiar(u);
    await u.click(boton(s));
  };

  it('A: la respuesta de «Tu restaurante» llega después de la forma de entrar y no la regresa', async () => {
    const { sim, u } = montar();
    const soltar = retenerRespuesta(sim);
    await guardarYVer(deDatos, u);
    await guardarYVer(deVariante, u);
    await variante().findByText(deVariante.exito);
    await soltar();
    expect(datos().getByText(deDatos.exito)).toBeInTheDocument();
    expect(radio('Cómoda')).toBeChecked();
    expect(tiene.variante_entrada).toBe('comoda');
    expect(tiene.nombre).toBe('El Paso Norte');
    expect(boton(deVariante)).toBeDisabled();
  });

  it('B: la respuesta vieja no esconde el día que se acaba de abrir, y el siguiente guardado no lo pierde', async () => {
    const { sim, u } = montar();
    const soltar = retenerRespuesta(sim);
    await guardarYVer(deDatos, u);
    await u.click(horario().getByRole('switch', { name: 'Cerrado: Lunes' }));
    await u.click(boton(deHorario));
    await horario().findByText(deHorario.exito);
    await soltar();
    expect(horario().getByRole('switch', { name: 'Abierto: Lunes' })).toBeInTheDocument();
    await u.click(horario().getByRole('switch', { name: 'Cerrado: Martes' }));
    await u.click(boton(deHorario));
    await horario().findByText(deHorario.exito);
    expect(Object.keys(sim.restaurante().horario.horario!.dias).sort()).toEqual(['lun', 'mar', 'vie']);
  });

  it.each(['se queda en Ajustes', 'se vuelve a ir'])(
    'C: la respuesta de antes de salir llega después de guardar otra sección (%s)',
    async (despues) => {
      const { sim, u } = montar();
      const soltar = retenerRespuesta(sim);
      sim.alContestar('leer', lanza(sinRed()));
      await guardarYVer(deDatos, u);
      act(() => irse());
      await act(async () => volver());
      await datos().findByText(sinSaber('Guardar cambios'));
      await guardarYVer(deVariante, u);
      await variante().findByText(deVariante.exito);
      if (despues === 'se vuelve a ir') act(() => irse());
      await soltar();
      expect(tiene.variante_entrada).toBe('comoda');
      expect(tiene.nombre).toBe('El Paso Norte');
    },
  );

  it('E: dos respuestas que llegan fuera de Ajustes ponen cada una lo suyo', async () => {
    const { sim, u } = montar();
    const soltarDatos = retenerRespuesta(sim);
    await guardarYVer(deDatos, u);
    const soltarVariante = retenerRespuesta(sim);
    await guardarYVer(deVariante, u);
    act(() => irse());
    await soltarDatos();
    await soltarVariante();
    expect(tiene).toStrictEqual({ ...CON_VIERNES, nombre: 'El Paso Norte', variante_entrada: 'comoda' });
  });

  it('D: el que salió con otro en camino pone sólo lo suyo, aunque nada saliera después', async () => {
    const { sim, u } = montar();
    const entrar = elSiguienteTarda(sim);
    await guardarYVer(deDatos, u);
    const soltar = retenerRespuesta(sim); // la forma de entrar contesta con lo de antes de que entrara el nombre
    await guardarYVer(deVariante, u);
    await entrar();
    await soltar();
    expect(tiene.nombre).toBe('El Paso Norte');
    expect(tiene.variante_entrada).toBe('comoda');
  });

  it('sin cruce, la respuesta trae el restaurante entero, como antes', async () => {
    const { sim, u } = montar();
    await guardarYVer(deDatos, u);
    await datos().findByText(deDatos.exito);
    sim.cambiarPorFuera({ horario: { horario: null, zona_horaria: 'America/Tijuana' } });
    await guardarYVer(deVariante, u);
    await variante().findByText(deVariante.exito);
    expect(tiene.horario.zona_horaria).toBe('America/Tijuana');
  });

  it('olvidar también olvida lo que iba en camino', async () => {
    const colgado = montar();
    colgado.sim.alContestar('cambiar', nunca);
    await guardarYVer(deDatos, colgado.u);
    colgado.unmount();
    olvidarLoQueEstaEnDuda();
    const { sim, u } = montar();
    sim.cambiarPorFuera({ horario: { horario: null, zona_horaria: 'America/Tijuana' } });
    await guardarYVer(deVariante, u);
    await variante().findByText(deVariante.exito);
    expect(tiene.horario.zona_horaria).toBe('America/Tijuana');
  });
});

/** Lo que contesta el servidor, cuando la prueba quiera: bien (`soltar`) o mal (`romper`). */
function enElAire() {
  let soltar!: () => void;
  let romper!: (error: unknown) => void;
  const hacer = () => new Promise<void>((bien, mal) => ((soltar = bien), (romper = mal)));
  return { hacer, soltar: () => act(async () => soltar()), romper: (error: unknown) => act(async () => romper(error)) };
}

describe('dos envíos de la misma sección en camino (T-4.63)', () => {
  const [s] = SECCIONES;

  /** Manda uno, sale, vuelve sin poder leer y manda otro: los dos siguen sin contestar. */
  async function dosEnCamino() {
    const { sim, u } = montar();
    const viejo = enElAire();
    const nuevo = enElAire();
    sim.alContestar('cambiar', viejo.hacer);
    await s.cambiar(u);
    await u.click(boton(s));
    act(() => irse());
    sim.alContestar('leer', lanza(sinRed()));
    await act(async () => volver());
    await datos().findByText(sinSaber(s.boton));
    sim.alContestar('cambiar', nuevo.hacer);
    await u.type(nombre(), ' Dos');
    await u.click(boton(s));
    return { sim, viejo, nuevo };
  }

  it.each(['contesta que sí', 'contesta que no'])('el viejo %s: ni «guardado» ni se olvida la duda del nuevo', async (como) => {
    const { sim, viejo, nuevo } = await dosEnCamino();
    await (como === 'contesta que sí' ? viejo.soltar() : viejo.romper(new ErrorApi(422, 'PAYLOAD_INVALIDO', 'Eso no se puede.')));
    expect(exito(s)).not.toBeInTheDocument();
    expect(boton(s)).toHaveAttribute('aria-busy', 'true');
    sim.alContestar('leer', lanza(sinRed()));
    await nuevo.romper(sinRed());
    // El texto, tal cual: es lo que lee el dueño.
    expect(await datos().findByText('No sabemos si se guardó. Toca «Guardar cambios» otra vez para asegurarte.')).toBeInTheDocument();
    expect(boton(s)).toBeEnabled();
  });
});

describe('lo que está en duda se ve y se manda tal cual al volver (T-4.63)', () => {
  /** Guarda sin respuesta, sale de Ajustes y vuelve sin poder leer. */
  async function dejarEnDudaYVolver(sim: AjustesSimulado, u: Usuario, s: Seccion) {
    sim.fallarUnaVez('cambiar', sinRed());
    await u.click(boton(s));
    await s.donde().findByRole('alert');
    act(() => irse());
    sim.alContestar('leer', lanza(sinRed()));
    await act(async () => volver());
  }

  it('un campo que se dejó vacío', async () => {
    const [s] = SECCIONES;
    const { sim, u } = montar();
    await u.clear(datos().getByLabelText('Domicilio'));
    await dejarEnDudaYVolver(sim, u, s);
    expect(datos().getByLabelText('Domicilio')).toHaveValue('');
    await u.click(boton(s));
    await datos().findByText(s.exito);
    expect(cuerpos(sim).at(-1)).toStrictEqual({ direccion: null });
  });

  it('el horario apagado', async () => {
    const s = SECCIONES[1];
    const { sim, u } = montar();
    await u.click(horario().getByRole('switch', { name: /Horario de atención/ }));
    await dejarEnDudaYVolver(sim, u, s);
    expect(horario().queryByRole('switch', { name: /Viernes/ })).not.toBeInTheDocument();
    await u.click(boton(s));
    await horario().findByText(s.exito);
    expect(cuerpos(sim).at(-1)).toStrictEqual({ horario: { horario: null } });
  });
});

describe('dos detalles más (T-4.63)', () => {
  it('un emoji compuesto en el nombre también cuenta como guardado', async () => {
    const [s] = SECCIONES;
    const { sim, u } = montar();
    sim.alContestar('cambiar', lanza(sinRed()));
    fireEvent.change(nombre(), { target: { value: 'Tacos \u{1F468}\u200d\u{1F373}' } });
    await u.click(boton(s));
    expect(await datos().findByText(s.exito)).toBeInTheDocument();
  });

  it('la lectura del correo y la de una sección que llegan juntas no se pisan', async () => {
    const s = SECCIONES[2];
    const { sim, u } = montar();
    await screen.findByText(TEXTOS_CORREO.de_la_cuenta);
    const deSeccion = enElAire();
    const deCorreo = enElAire();
    sim.fallarUnaVez('cambiar', sinRed());
    sim.cambiarPorFuera({ email: 'otra@elpaso.example', variante_entrada: 'comoda' });
    sim.alContestar('leer', deSeccion.hacer);
    await s.cambiar(u);
    await u.click(boton(s));
    sim.alContestar('leer', deCorreo.hacer);
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    await waitFor(() => expect(sim.veces('leer')).toBe(2));
    await act(async () => void (await Promise.all([deCorreo.soltar(), deSeccion.soltar()])));
    expect(tiene.email).toBe('otra@elpaso.example');
    expect(tiene.variante_entrada).toBe('comoda');
  });
});
