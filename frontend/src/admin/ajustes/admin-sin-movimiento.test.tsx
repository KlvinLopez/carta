import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import {
  crearServicioAjustesSimulado,
  restauranteSemilla,
  type OpcionesAjustesSimulado,
} from '../../mocks/servicioAjustesSimulado';
import { aplicarSinMovimiento, SIN_MOVIMIENTO_DE_FABRICA as DE_FABRICA } from '../../mocks/sinMovimientoSimulado';
import type { Restaurante } from '../armazon/RestauranteActivo';
import { PLAZO_MS } from '../gestion/plazo';
import { esquema, validador } from '../gestion/utilesContrato';
import { PantallaAjustesConServicio } from './PantallaAjustes';
import { MAX_MINUTOS, MENSAJE_MINUTOS, type SinMovimiento } from './sinMovimientoDatos';
import { COMPROBANDO, olvidarLoQueEstaEnDuda, OTRO_LO_CAMBIO, SIN_CONFIRMAR, SIN_SABER } from './useSinMovimiento';

afterEach(() => {
  olvidarLoQueEstaEnDuda();
  vi.useRealTimers();
});

/** Lo que tiene el panel; `poner` es otra parte de la pantalla (u otra persona) que lo cambia por debajo. */
let poner: (r: Restaurante) => void;
/** Cambiar de sección del panel y regresar: Ajustes se desmonta y lo que el panel tiene se queda. */
let irse: () => void;
let volver: () => void;

function montar(opciones: OpcionesAjustesSimulado & { enPantalla?: Restaurante } = {}) {
  const sim = crearServicioAjustesSimulado(opciones);
  const guardados: Restaurante[] = [];
  function Anfitrion() {
    const [restaurante, setRestaurante] = useState(opciones.enPantalla ?? opciones.restaurante ?? restauranteSemilla);
    const [enAjustes, setEnAjustes] = useState(true);
    poner = setRestaurante;
    irse = () => setEnAjustes(false);
    volver = () => setEnAjustes(true);
    if (!enAjustes) return null;
    return (
      <PantallaAjustesConServicio
        servicio={sim.servicio}
        restaurante={restaurante}
        alGuardar={(r) => {
          guardados.push(r);
          setRestaurante(r);
        }}
      />
    );
  }
  render(
    <MemoryRouter>
      <Anfitrion />
    </MemoryRouter>,
  );
  return { sim, u: userEvent.setup(), guardados };
}

const seccion = () => within(screen.getByRole('form', { name: 'Mesas sin movimiento' }));
const minutos = (zona: string) => seccion().getByRole('textbox', { name: `${zona} desde (minutos)` });
const sonido = (zona: string) => seccion().getByRole('switch', { name: new RegExp(`: ${zona}$`) });
const guardar = () => seccion().getByRole('button', { name: 'Guardar tiempos y sonidos' });
type Sim = ReturnType<typeof montar>['sim'];
/** Los `PATCH`, sin las lecturas. */
const cuerpos = (sim: Sim) => sim.llamadas.filter((l) => l.metodo === 'cambiar').map((l) => l.argumentos[0]);
const con = (parte: Partial<SinMovimiento>): Restaurante => ({ ...restauranteSemilla, mesas_sin_movimiento: { ...DE_FABRICA, ...parte } });
const sinRed = () => new ErrorApi(0, 'SIN_RED', 'No pudimos conectar con Carta.');
const lanza = (error: unknown) => () => {
  throw error;
};
const campos = () => ['Amarillo', 'Rojo', 'Revisar', 'Cerrar primero'].map((z) => (minutos(z) as HTMLInputElement).value);
/** El error va en el renglón de esa zona, y en ningún otro. */
function soloSeQuejaDe(zona: string, mensaje: string) {
  for (const z of ['Amarillo', 'Rojo', 'Revisar', 'Cerrar primero']) {
    if (z === zona) expect(minutos(z)).toHaveAttribute('aria-invalid', 'true');
    else expect(minutos(z), z).not.toHaveAttribute('aria-invalid');
  }
  expect(minutos(zona)).toHaveAccessibleDescription(expect.stringContaining(mensaje));
}

async function escribir(u: ReturnType<typeof userEvent.setup>, zona: string, texto: string) {
  await u.clear(minutos(zona));
  await u.type(minutos(zona), texto);
}

describe('mesas sin movimiento (AC-30.15, tarjeta A4)', () => {
  // @ac AC-30.15
  it('enseña los cuatro tiempos en su orden, con sólo «Revisar» sonando de fábrica y el verde sin interruptor', () => {
    montar();
    expect(seccion().getAllByRole('textbox').map((c) => (c as HTMLInputElement).value)).toEqual(['20', '40', '80', '120']);
    expect(['Amarillo', 'Rojo', 'Revisar', 'Cerrar primero'].map((z) => sonido(z).getAttribute('aria-checked'))).toEqual([
      'false',
      'false',
      'true',
      'false',
    ]);
    expect(seccion().getAllByRole('switch')).toHaveLength(4);
    expect(seccion().getByText('hasta 20 min · nunca suena')).toBeInTheDocument();
    expect(guardar()).toBeDisabled();
  });

  // @ac AC-30.15
  it('dice que con la app del personal cerrada no suena, y no promete un sonido que todavía no existe', () => {
    montar();
    expect(seccion().getByText(/Con la app del personal cerrada no suena nada\./)).toHaveTextContent(
      'empezarán a funcionar con la próxima versión de la app del personal',
    );
  });

  // @ac AC-30.15
  it('Doña Lupe pone revisar en 60 y enciende el sonido del rojo: manda sólo eso, de una vez', async () => {
    const { sim, u, guardados } = montar();
    await escribir(u, 'Revisar', '60');
    await u.click(sonido('Rojo'));
    await u.click(guardar());
    expect(await seccion().findByRole('status')).toHaveTextContent('Guardado.');
    expect(cuerpos(sim)).toStrictEqual([{ mesas_sin_movimiento: { revisar_min: 60, sonidos: { rojo: true } } }]);
    expect(guardados[0]!.mesas_sin_movimiento).toStrictEqual({
      ...DE_FABRICA,
      revisar_min: 60,
      sonidos: { ...DE_FABRICA.sonidos, rojo: true },
    });
    expect(minutos('Revisar')).toHaveValue('60');
    expect(sonido('Rojo')).toBeChecked();
    expect(guardar()).toBeDisabled();
  });

  // @ac AC-30.15
  it('revisar en 30 con el rojo en 40: lo dice en su renglón al salir del campo, lleva ahí y no manda nada', async () => {
    const { sim, u } = montar();
    await escribir(u, 'Revisar', '30');
    expect(seccion().queryByRole('alert')).not.toBeInTheDocument(); // a medio escribir no se regaña
    await u.tab();
    expect(await seccion().findByRole('alert')).toHaveTextContent('Revisar va después del rojo, que está en 40 min.');
    soloSeQuejaDe('Revisar', 'Revisar va después del rojo, que está en 40 min.');
    await u.click(guardar());
    await waitFor(() => expect(minutos('Revisar')).toHaveFocus());
    expect(cuerpos(sim)).toHaveLength(0);
    // Corregirlo quita el aviso sin esperar a salir del campo.
    await escribir(u, 'Revisar', '41');
    expect(seccion().queryByRole('alert')).not.toBeInTheDocument();
    await u.click(guardar());
    await waitFor(() => expect(cuerpos(sim)).toStrictEqual([{ mesas_sin_movimiento: { revisar_min: 41 } }]));
  });

  // @ac AC-30.15
  it('dos tiempos iguales tampoco valen, y el aviso va en el que va después aunque se cambie el de antes', async () => {
    const { sim, u } = montar();
    await escribir(u, 'Amarillo', '40');
    await u.keyboard('{Enter}'); // sin tocar el botón, como con «Listo» del teclado
    expect(await seccion().findByRole('alert')).toHaveTextContent('Rojo va después del amarillo, que está en 40 min.');
    soloSeQuejaDe('Rojo', 'Rojo va después del amarillo, que está en 40 min.');
    await waitFor(() => expect(minutos('Rojo')).toHaveFocus());
    expect(cuerpos(sim)).toHaveLength(0);
  });

  // @ac AC-30.15
  it.each(['', '0', '721', '30.5', '-5', 'media hora', '1e2'])('«%s» no son minutos: lo dice y no manda nada', async (texto) => {
    const { sim, u } = montar();
    await u.clear(minutos('Cerrar primero'));
    if (texto) await u.type(minutos('Cerrar primero'), texto);
    await u.click(guardar());
    expect(seccion().getByRole('alert')).toHaveTextContent(MENSAJE_MINUTOS);
    soloSeQuejaDe('Cerrar primero', MENSAJE_MINUTOS);
    await waitFor(() => expect(minutos('Cerrar primero')).toHaveFocus());
    expect(sim.llamadas).toHaveLength(0); // ni una lectura: aquí no hay nada que comparar
  });

  // @ac AC-30.15
  it('mover los cuatro a la vez se guarda con una sola petición, y el verde sigue al amarillo', async () => {
    const { sim, u } = montar();
    for (const [zona, valor] of [['Amarillo', '90'], ['Rojo', '180'], ['Revisar', '300'], ['Cerrar primero', '720']] as const) {
      await escribir(u, zona, valor);
    }
    expect(seccion().getByText('hasta 90 min · nunca suena')).toBeInTheDocument();
    await u.click(guardar());
    await waitFor(() =>
      expect(cuerpos(sim)).toStrictEqual([
        { mesas_sin_movimiento: { amarillo_min: 90, rojo_min: 180, revisar_min: 300, cerrar_primero_min: 720 } },
      ]),
    );
    expect(await seccion().findByRole('status')).toBeInTheDocument();
  });

  // @ac AC-30.15
  it('dejarlo como estaba apaga el botón: no hay nada que guardar', async () => {
    const { u } = montar();
    await u.click(sonido('Amarillo'));
    await escribir(u, 'Rojo', '45');
    expect(guardar()).toBeEnabled();
    await u.click(sonido('Amarillo'));
    await escribir(u, 'Rojo', ' 40 ');
    expect(guardar()).toBeDisabled();
  });

  // @ac AC-30.15
  it('si otra persona subió el rojo mientras tanto, enseña lo que contesta el servidor en su renglón y pide recargar', async () => {
    const { sim, u } = montar({
      restaurante: { ...restauranteSemilla, mesas_sin_movimiento: { ...DE_FABRICA, rojo_min: 75 } },
      enPantalla: restauranteSemilla,
    });
    await escribir(u, 'Revisar', '60');
    await u.click(guardar());
    const avisos = (await seccion().findAllByRole('alert')).map((a) => a.textContent);
    expect(avisos).toEqual(['Revisar va después del rojo, que está en 75 min.', OTRO_LO_CAMBIO]);
    soloSeQuejaDe('Revisar', 'Revisar va después del rojo, que está en 75 min.');
    expect(minutos('Revisar')).toHaveValue('60'); // lo escrito no se pierde
    expect(sim.restaurante().mesas_sin_movimiento!.revisar_min).toBe(80);
    await escribir(u, 'Revisar', '80');
    expect(seccion().queryByRole('alert')).not.toBeInTheDocument();
  });

  // @ac AC-30.15
  it('lo que no se ha tocado sigue a lo guardado: guardar no regresa el cambio de otra persona', async () => {
    const { sim, u } = montar();
    await u.click(sonido('Rojo'));
    act(() => poner({ ...restauranteSemilla, mesas_sin_movimiento: { ...DE_FABRICA, cerrar_primero_min: 200 } }));
    expect(minutos('Cerrar primero')).toHaveValue('200');
    await u.click(guardar());
    await waitFor(() => expect(cuerpos(sim)).toStrictEqual([{ mesas_sin_movimiento: { sonidos: { rojo: true } } }]));
  });

  // @ac AC-30.15
  it('después de guardar se ve lo que cambie otra persona, y volver a editar quita «Guardado»', async () => {
    const { u } = montar();
    await escribir(u, 'Revisar', '60');
    await u.click(sonido('Rojo'));
    await u.click(guardar());
    expect(await seccion().findByRole('status')).toHaveTextContent('Guardado.');
    act(() => poner(con({ revisar_min: 70 })));
    expect(minutos('Revisar')).toHaveValue('70');
    expect(sonido('Rojo')).not.toBeChecked();
    expect(guardar()).toBeDisabled();
    await escribir(u, 'Revisar', '75');
    expect(seccion().queryByRole('status')).not.toBeInTheDocument();
  });

  // @ac AC-30.15
  it('mientras guarda no se puede tocar nada, y un doble envío manda una sola petición', async () => {
    const { sim, u } = montar();
    let contestar!: () => void;
    sim.alContestar('cambiar', () => new Promise<void>((listo) => (contestar = listo)));
    await escribir(u, 'Revisar', '60');
    const formulario = screen.getByRole('form', { name: 'Mesas sin movimiento' });
    act(() => {
      fireEvent.submit(formulario);
      fireEvent.submit(formulario);
    });
    for (const control of [...seccion().getAllByRole('textbox'), ...seccion().getAllByRole('switch')]) expect(control).toBeDisabled();
    fireEvent.submit(formulario);
    await waitFor(() => expect(contestar).toBeDefined());
    expect(cuerpos(sim)).toHaveLength(1);
    await act(async () => contestar());
    expect(await seccion().findByRole('status')).toHaveTextContent('Guardado.');
    for (const control of [...seccion().getAllByRole('textbox'), ...seccion().getAllByRole('switch')]) expect(control).toBeEnabled();
    expect(cuerpos(sim)).toHaveLength(1);
  });

  // @ac AC-30.15
  it('escribir algo y devolverlo a como estaba no es un cambio: si otra persona guarda después, no se le pisa', async () => {
    const { u } = montar();
    await escribir(u, 'Cerrar primero', '90');
    await escribir(u, 'Cerrar primero', '120');
    await u.click(sonido('Rojo'));
    await u.click(sonido('Rojo'));
    act(() => poner(con({ cerrar_primero_min: 300, sonidos: { ...DE_FABRICA.sonidos, rojo: true } })));
    expect(minutos('Cerrar primero')).toHaveValue('300');
    expect(sonido('Rojo')).toBeChecked();
    expect(guardar()).toBeDisabled();
  });

  it('con un servidor de antes, que no trae estos ajustes, la sección no sale y lo demás sigue', () => {
    const sinEllos = { ...restauranteSemilla };
    delete sinEllos.mesas_sin_movimiento;
    montar({ restaurante: sinEllos });
    expect(screen.queryByText('Mesas sin movimiento')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Horario' })).toBeInTheDocument();
  });

  it('el tope y lo que se manda y se recibe son los del contrato', () => {
    const { properties } = esquema('MesasSinMovimientoCambios');
    for (const campo of ['amarillo_min', 'rojo_min', 'revisar_min', 'cerrar_primero_min']) {
      expect(properties[campo]).toMatchObject({ type: 'integer', minimum: 1, maximum: MAX_MINUTOS });
    }
    expect(validador('MesasSinMovimiento')(DE_FABRICA)).toMatchObject({ valido: true });
    expect(validador('RestauranteRespuesta')(restauranteSemilla)).toMatchObject({ valido: true });
  });
});

describe('sin una respuesta clara al guardar', () => {
  // @ac AC-30.15
  it.each([
    ['se cae la red', () => lanza(sinRed())],
    ['contesta un 502 del borde', () => lanza(new ErrorApi(502, 'ERROR_INTERNO', 'Algo salió mal.'))],
    ['contesta un 408', () => lanza(new ErrorApi(408, 'TIEMPO_AGOTADO', 'Tardó demasiado.'))],
    ['llega algo que no es un restaurante', () => () => ({ hola: 1 })],
  ])('%s con el cambio ya hecho: lo lee, dice «Guardado» y volver a 120 se puede guardar', async (_caso, perder) => {
    const { sim, u, guardados } = montar();
    sim.alContestar('cambiar', perder());
    await escribir(u, 'Cerrar primero', '600');
    await u.click(guardar());
    expect(await seccion().findByRole('status')).toHaveTextContent('Guardado.');
    expect(seccion().queryByRole('alert')).not.toBeInTheDocument();
    expect(guardados.at(-1)!.mesas_sin_movimiento!.cerrar_primero_min).toBe(600); // el panel también lo sabe
    expect(guardar()).toBeDisabled();
    await escribir(u, 'Cerrar primero', '120');
    await u.click(guardar());
    await waitFor(() => expect(sim.restaurante().mesas_sin_movimiento!.cerrar_primero_min).toBe(120));
  });

  // @ac AC-30.15
  it('si no quedó, lo dice sin asegurar que no, conserva lo escrito y deja reintentar', async () => {
    const { sim, u } = montar();
    sim.fallarUnaVez('cambiar', sinRed());
    await escribir(u, 'Revisar', '60');
    await u.click(guardar());
    expect(await seccion().findByRole('alert')).toHaveTextContent(SIN_CONFIRMAR);
    expect(minutos('Revisar')).toHaveValue('60');
    await u.click(guardar());
    expect(await seccion().findByRole('status')).toHaveTextContent('Guardado.');
    expect(seccion().queryByRole('alert')).not.toBeInTheDocument();
    expect(cuerpos(sim)).toHaveLength(2);
  });

  // @ac AC-30.15
  it('si lo que se perdió era sólo un sonido y no quedó, tampoco dice «Guardado»', async () => {
    const { sim, u } = montar();
    sim.fallarUnaVez('cambiar', sinRed());
    await u.click(sonido('Rojo'));
    await u.click(guardar());
    expect(await seccion().findByRole('alert')).toHaveTextContent(SIN_CONFIRMAR);
    expect(seccion().queryByRole('status')).not.toBeInTheDocument();
    expect(sonido('Rojo')).toBeChecked();
    expect(guardar()).toBeEnabled();
  });

  // @ac AC-30.15
  it('si tampoco se puede leer, dice que no lo sabe y el botón sigue activo aunque se vuelva a escribir lo de antes', async () => {
    const { sim, u } = montar();
    sim.alContestar('cambiar', lanza(sinRed()));
    sim.alContestar('leer', lanza(sinRed()));
    await escribir(u, 'Cerrar primero', '600');
    await u.click(sonido('Rojo'));
    await u.click(guardar());
    expect(await seccion().findByRole('alert')).toHaveTextContent(SIN_SABER);
    expect(minutos('Cerrar primero')).toHaveValue('600');
    expect(guardar()).toBeEnabled();
    // Se arrepiente: la pantalla cree que lo guardado es 120 y sin sonido, y el servidor tiene 600 y con él.
    await escribir(u, 'Cerrar primero', '120');
    await u.click(sonido('Rojo'));
    expect(seccion().getByRole('alert')).toHaveTextContent(SIN_SABER);
    expect(guardar()).toBeEnabled();
    await u.click(guardar());
    expect(await seccion().findByRole('status')).toHaveTextContent('Guardado.');
    expect(cuerpos(sim).at(-1)).toStrictEqual({ mesas_sin_movimiento: { cerrar_primero_min: 120, sonidos: { rojo: false } } });
    expect(sim.restaurante().mesas_sin_movimiento).toStrictEqual(DE_FABRICA);
    expect(seccion().queryByRole('alert')).not.toBeInTheDocument();
  });

  // @ac AC-30.15
  it('el cambio entra en el servidor después de haberlo leído: volver a lo de antes se manda igual', async () => {
    const { sim, u } = montar();
    sim.fallarUnaVez('cambiar', sinRed());
    await escribir(u, 'Cerrar primero', '600');
    await u.click(guardar());
    expect(await seccion().findByRole('alert')).toHaveTextContent(SIN_CONFIRMAR);
    sim.cambiarPorFuera({ mesas_sin_movimiento: { ...DE_FABRICA, cerrar_primero_min: 600 } }); // el que iba en camino
    await escribir(u, 'Cerrar primero', '120');
    await u.click(guardar());
    await waitFor(() => expect(sim.restaurante().mesas_sin_movimiento!.cerrar_primero_min).toBe(120));
  });

  // @ac AC-30.15
  it('si el servidor nunca contesta, a los 15 s lo dice, comprueba y suelta los campos', async () => {
    const { sim } = montar();
    vi.useFakeTimers();
    const nunca = () => new Promise(() => {});
    sim.alContestar('cambiar', nunca);
    sim.alContestar('leer', nunca);
    fireEvent.change(minutos('Cerrar primero'), { target: { value: '600' } });
    fireEvent.click(guardar());
    await act(() => vi.advanceTimersByTimeAsync(PLAZO_MS - 1));
    expect(seccion().queryByRole('alert')).not.toBeInTheDocument();
    expect(minutos('Revisar')).toBeDisabled();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(seccion().getByRole('alert')).toHaveTextContent(COMPROBANDO);
    await act(() => vi.advanceTimersByTimeAsync(PLAZO_MS));
    expect(seccion().getByRole('alert')).toHaveTextContent(SIN_SABER);
    expect(minutos('Revisar')).toBeEnabled();
    expect(sonido('Rojo')).toBeEnabled();
    expect(guardar()).toBeEnabled();
  });

  // @ac AC-30.15
  it('un 4xx sí dice que no: no lee, y con el límite de peticiones dice cuánto esperar', async () => {
    const { sim, u } = montar();
    sim.fallarUnaVez('cambiar', new ErrorApi(404, 'RECURSO_NO_ENCONTRADO', 'No encontramos lo que buscas.'));
    await escribir(u, 'Revisar', '60');
    await u.click(guardar());
    expect(await seccion().findByRole('alert')).toHaveTextContent('No encontramos lo que buscas.');
    expect(sim.veces('leer')).toBe(0);
    await escribir(u, 'Revisar', '80');
    expect(guardar()).toBeDisabled(); // nada quedó en duda
    await escribir(u, 'Revisar', '60');
    sim.fallarUnaVez('cambiar', new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'Demasiados cambios seguidos.', {}, null, 120));
    await u.click(guardar());
    expect(await seccion().findByText('Demasiados cambios seguidos. Podrás volver a intentarlo en 2 minutos.')).toBeInTheDocument();
    expect(sim.veces('leer')).toBe(1);
  });

  // @ac AC-30.15
  it('un 422 después de una duda no la borra: lo que quizá quedó se sigue mandando', async () => {
    const { sim, u } = montar();
    sim.alContestar('cambiar', lanza(sinRed()));
    sim.alContestar('leer', lanza(sinRed()));
    await escribir(u, 'Cerrar primero', '600');
    await u.click(guardar());
    await seccion().findByText(SIN_SABER);
    sim.fallarUnaVez('cambiar', new ErrorApi(422, 'PAYLOAD_INVALIDO', 'Dato inválido.'));
    await escribir(u, 'Cerrar primero', '120');
    await u.click(guardar());
    expect(await seccion().findByRole('alert')).toHaveTextContent('Dato inválido.');
    expect(guardar()).toBeEnabled();
    await u.click(guardar());
    await waitFor(() => expect(sim.restaurante().mesas_sin_movimiento!.cerrar_primero_min).toBe(120));
  });

  // @ac AC-30.15
  it('quien sale de Ajustes a medio guardar y vuelve no encuentra los tiempos de antes con el botón apagado', async () => {
    const { sim, u } = montar();
    let perder!: (error: unknown) => void;
    sim.alContestar('cambiar', () => new Promise((_, no) => (perder = no)));
    await escribir(u, 'Cerrar primero', '600');
    await u.click(guardar());
    await waitFor(() => expect(perder).toBeDefined());
    act(() => irse());
    await act(async () => perder(sinRed()));
    expect(sim.veces('leer')).toBe(0); // sin nadie mirando no se lee
    act(() => volver());
    expect(await seccion().findByRole('status')).toHaveTextContent('Guardado.');
    expect(minutos('Cerrar primero')).toHaveValue('600');
    expect(guardar()).toBeDisabled();
  });

  // @ac AC-30.15
  it('quien vuelve antes de que el servidor conteste ve lo que mandó, y no puede quedarse creyendo que sigue lo de antes', async () => {
    const { sim, u } = montar();
    sim.alContestar('cambiar', () => new Promise(() => {})); // sigue en camino
    await escribir(u, 'Cerrar primero', '600');
    await u.click(sonido('Rojo'));
    await u.click(guardar());
    await waitFor(() => expect(cuerpos(sim)).toHaveLength(1));
    act(() => irse());
    sim.alContestar('leer', lanza(sinRed()));
    act(() => volver());
    expect(await seccion().findByRole('alert')).toHaveTextContent(SIN_SABER);
    expect(minutos('Cerrar primero')).toHaveValue('600');
    expect(sonido('Rojo')).toBeChecked();
    expect(guardar()).toBeEnabled();
  });

  // @ac AC-30.15
  it('la lectura sólo cambia estos ajustes: una más vieja que otro guardado del panel no lo regresa', async () => {
    const { sim, u, guardados } = montar();
    let contestar!: () => void;
    sim.alContestar('cambiar', lanza(sinRed()));
    sim.alContestar('leer', () => new Promise<void>((listo) => (contestar = listo)));
    await escribir(u, 'Revisar', '60');
    await u.click(guardar());
    await waitFor(() => expect(contestar).toBeDefined());
    act(() => poner({ ...restauranteSemilla, nombre: 'Taquería Nueva' })); // guardado en «Tu restaurante» mientras tanto
    await act(async () => contestar());
    expect(guardados.at(-1)).toMatchObject({ nombre: 'Taquería Nueva', mesas_sin_movimiento: { revisar_min: 60 } });
  });
});

describe('con el panel abierto desde hace horas', () => {
  const YA_CAMBIADOS = { amarillo_min: 5, rojo_min: 10, revisar_min: 15, cerrar_primero_min: 30 };
  const viejo = () => montar({ restaurante: con(YA_CAMBIADOS), enPantalla: restauranteSemilla });

  // @ac AC-30.15
  it('un orden que sólo choca con lo que se ve viejo no se rechaza: lo lee y lo guarda', async () => {
    const { sim, u } = viejo();
    await escribir(u, 'Cerrar primero', '60'); // aquí revisar se ve en 80; en el servidor está en 15
    await u.click(guardar());
    expect(await seccion().findByRole('status')).toHaveTextContent('Guardado.');
    expect(cuerpos(sim)).toStrictEqual([{ mesas_sin_movimiento: { cerrar_primero_min: 60 } }]);
    expect(sim.veces('leer')).toBe(1); // salir del campo y tocar «Guardar» comparten la lectura
    expect(campos()).toEqual(['5', '10', '15', '60']);
  });

  // @ac AC-30.15
  it('al salir del campo tampoco dice algo falso, ni mientras lo comprueba', async () => {
    const { sim, u } = viejo();
    let contestar!: () => void;
    sim.alContestar('leer', () => new Promise<void>((listo) => (contestar = listo)));
    await escribir(u, 'Cerrar primero', '60');
    await u.tab();
    await waitFor(() => expect(contestar).toBeDefined());
    expect(seccion().queryByRole('alert')).not.toBeInTheDocument();
    await act(async () => contestar());
    expect(seccion().queryByRole('alert')).not.toBeInTheDocument();
    expect(campos()).toEqual(['5', '10', '15', '60']);
    expect(cuerpos(sim)).toHaveLength(0);
  });

  // @ac AC-30.15
  it('si con lo leído sigue sin caber, lo dice con el tiempo de ahora y no manda nada', async () => {
    const { sim, u } = viejo();
    await escribir(u, 'Cerrar primero', '12');
    await u.click(guardar());
    expect(await seccion().findByRole('alert')).toHaveTextContent('Cerrar primero va después de revisar, que está en 15 min.');
    soloSeQuejaDe('Cerrar primero', 'que está en 15 min.');
    expect(cuerpos(sim)).toHaveLength(0);
  });

  // @ac AC-30.15
  it('entre dos tiempos que cambió el dueño no hay nada que leer; y si no se puede leer, compara con lo que hay', async () => {
    const { sim, u } = montar();
    await escribir(u, 'Rojo', '50');
    await escribir(u, 'Revisar', '45');
    await u.click(guardar());
    expect(await seccion().findByRole('alert')).toHaveTextContent('Revisar va después del rojo, que está en 50 min.');
    expect(sim.veces('leer')).toBe(0);
    await escribir(u, 'Rojo', '40');
    await escribir(u, 'Revisar', '30');
    sim.alContestar('leer', lanza(sinRed()));
    sim.alContestar('leer', lanza(sinRed()));
    await u.click(guardar());
    expect(await seccion().findByRole('alert')).toHaveTextContent('Revisar va después del rojo, que está en 40 min.');
    expect(cuerpos(sim)).toHaveLength(0);
  });

  // @ac AC-30.15
  it('lo que se iba a mandar ya estaba guardado: lo dice y no manda nada', async () => {
    const { sim, u } = viejo();
    await escribir(u, 'Cerrar primero', '30');
    await u.click(guardar());
    expect(await seccion().findByRole('status')).toHaveTextContent('Guardado.');
    expect(cuerpos(sim)).toHaveLength(0);
  });

  // @ac AC-30.15
  it('una lectura que salió antes de guardar y llega después no regresa los tiempos de antes', async () => {
    const { sim, u, guardados } = montar();
    let contestar!: () => void;
    sim.alContestar('leer', () => new Promise<void>((listo) => (contestar = listo)));
    await escribir(u, 'Revisar', '30'); // choca con el rojo: al salir del campo se lee
    await u.tab();
    await waitFor(() => expect(contestar).toBeDefined());
    await escribir(u, 'Revisar', '60');
    await u.click(guardar());
    expect(await seccion().findByRole('status')).toHaveTextContent('Guardado.');
    await act(async () => contestar());
    expect(minutos('Revisar')).toHaveValue('60');
    expect(guardados.at(-1)!.mesas_sin_movimiento!.revisar_min).toBe(60);
  });

  // @ac AC-30.15
  it('un error ya comprobado no desaparece y vuelve cada vez que se sale de un campo', async () => {
    const { sim, u } = montar();
    await escribir(u, 'Revisar', '30');
    await u.tab();
    await seccion().findByRole('alert');
    expect(sim.veces('leer')).toBe(1);
    await u.click(minutos('Amarillo'));
    await u.tab();
    expect(seccion().getByRole('alert')).toBeInTheDocument();
    expect(sim.veces('leer')).toBe(1);
  });
});

describe('las otras secciones de Ajustes, cuando llega lo que guardó otra persona', () => {
  const DE_OTRA_PERSONA: Partial<Restaurante> = {
    nombre: 'Taquería El Paso Nueva',
    telefono: null,
    variante_entrada: 'segura',
    horario: { horario: { version: 1, dias: { vie: [{ abre: '18:00', cierra: '02:00' }] } }, zona_horaria: 'America/Cancun' },
  };
  const comoda: Restaurante = { ...restauranteSemilla, variante_entrada: 'comoda' };
  const boton = (name: string) => screen.getByRole('button', { name });
  const BOTONES = ['Guardar cambios', 'Guardar horario', 'Guardar forma de entrar'];
  const escribirEn = async (u: ReturnType<typeof userEvent.setup>, campo: string, valor: string) => {
    await u.clear(screen.getByLabelText(campo));
    await u.type(screen.getByLabelText(campo), valor);
  };

  // @ac AC-30.15 AC-42.14
  it('guardar los tiempos trae lo de los demás: se ve en su sección y ningún otro botón se enciende', async () => {
    const { sim, u } = montar({ restaurante: comoda });
    sim.cambiarPorFuera(DE_OTRA_PERSONA);
    await escribir(u, 'Revisar', '60');
    await u.click(guardar());
    await seccion().findByRole('status');
    expect(screen.getByRole('radio', { name: /^Segura/ })).toBeChecked();
    expect(screen.getByLabelText('Nombre')).toHaveValue('Taquería El Paso Nueva');
    expect(screen.getByLabelText('Teléfono')).toHaveValue('');
    expect(screen.getByLabelText('Viernes: abre')).toHaveValue('18:00');
    expect(screen.getByLabelText('Zona horaria')).toHaveValue('America/Cancun');
    for (const nombre of BOTONES) expect(boton(nombre), nombre).toBeDisabled();
  });

  // @ac AC-30.15 AC-42.14
  it('lo que el dueño estaba cambiando en ellas se queda, y se guarda sólo eso', async () => {
    const { sim, u } = montar({ restaurante: comoda });
    await u.type(screen.getByLabelText('Dirección'), ' Norte');
    await u.click(screen.getByRole('switch', { name: /: Horario de atención$/ }));
    act(() => poner({ ...comoda, ...DE_OTRA_PERSONA, variante_entrada: 'comoda', horario: restauranteSemilla.horario }));
    expect(screen.getByLabelText('Dirección')).toHaveValue('Av. Juárez 120, Centro Norte');
    expect(screen.getByRole('switch', { name: /: Horario de atención$/ })).toBeChecked();
    await u.click(screen.getByRole('radio', { name: /^Segura/ }));
    await u.click(boton('Guardar forma de entrar'));
    await screen.findByText(/Aplica a la siguiente persona que se una/);
    await u.click(boton('Guardar cambios'));
    await screen.findByText('Cambios guardados.');
    expect(cuerpos(sim)).toStrictEqual([{ variante_entrada: 'segura' }, { direccion: 'Av. Juárez 120, Centro Norte' }]);
    expect(screen.getByRole('switch', { name: /: Horario de atención$/ })).toBeChecked(); // y su borrador sigue ahí
  });

  // @ac AC-30.15 AC-42.14
  it('después de guardar cada una, lo que cambie otra persona también se ve', async () => {
    const conHorario = { ...DE_OTRA_PERSONA.horario!, zona_horaria: 'America/Mexico_City' };
    const { sim, u } = montar({ restaurante: { ...restauranteSemilla, variante_entrada: 'segura', horario: conHorario } });
    await escribirEn(u, 'Nombre', 'Taquería Mía');
    await u.click(boton('Guardar cambios'));
    await screen.findByText('Cambios guardados.');
    await u.click(screen.getByRole('radio', { name: /^Cómoda/ }));
    await u.click(boton('Guardar forma de entrar'));
    await screen.findByText(/Aplica a la siguiente persona que se una/);
    await u.selectOptions(screen.getByLabelText('Zona horaria'), 'America/Tijuana');
    await u.click(boton('Guardar horario'));
    await waitFor(() => expect(sim.restaurante().horario.zona_horaria).toBe('America/Tijuana'));
    await waitFor(() => expect(boton('Guardar horario')).toBeDisabled());
    act(() => poner({ ...sim.restaurante(), ...DE_OTRA_PERSONA }));
    expect(screen.getByLabelText('Nombre')).toHaveValue('Taquería El Paso Nueva');
    expect(screen.getByRole('radio', { name: /^Segura/ })).toBeChecked();
    expect(screen.getByLabelText('Zona horaria')).toHaveValue('America/Cancun');
    for (const nombre of BOTONES) expect(boton(nombre), nombre).toBeDisabled();
  });

  // @ac AC-30.15 AC-42.14
  it('devolver algo a como estaba no lo deja como cambio', async () => {
    const { u } = montar({ restaurante: comoda });
    await u.type(screen.getByLabelText('Nombre'), 'x');
    await u.type(screen.getByLabelText('Nombre'), '{Backspace}');
    await u.click(screen.getByRole('radio', { name: /^Segura/ }));
    await u.click(screen.getByRole('radio', { name: /^Cómoda/ }));
    await u.click(screen.getByRole('switch', { name: /: Horario de atención$/ }));
    await u.click(screen.getByRole('switch', { name: /: Horario de atención$/ }));
    act(() => poner({ ...comoda, ...DE_OTRA_PERSONA }));
    for (const nombre of BOTONES) expect(boton(nombre), nombre).toBeDisabled();
    expect(screen.getByLabelText('Nombre')).toHaveValue('Taquería El Paso Nueva');
  });
});

describe('el simulador se comporta como el servidor', () => {
  it('los sonidos guardados que no vienen en el cuerpo se quedan', () => {
    const guardado = { ...DE_FABRICA, sonidos: { amarillo: true, rojo: false, revisar: false, cerrar_primero: true } };
    expect(aplicarSinMovimiento(guardado, { sonidos: { rojo: true } })).toStrictEqual({ ...guardado, sonidos: { ...guardado.sonidos, rojo: true } });
    expect(aplicarSinMovimiento(guardado, { revisar_min: 90 })).toStrictEqual({ ...guardado, revisar_min: 90 });
  });
});
