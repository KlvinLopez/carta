import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import {
  crearServicioAjustesSimulado,
  restauranteSemilla,
  type OpcionesAjustesSimulado,
} from '../../mocks/servicioAjustesSimulado';
import { SIN_MOVIMIENTO_DE_FABRICA as DE_FABRICA } from '../../mocks/sinMovimientoSimulado';
import type { Restaurante } from '../armazon/RestauranteActivo';
import { esquema, validador } from '../gestion/utilesContrato';
import { PantallaAjustesConServicio } from './PantallaAjustes';
import { MAX_MINUTOS, MENSAJE_MINUTOS } from './sinMovimientoDatos';

/** Lo que tiene el panel; `poner` es otra parte de la pantalla (u otra persona) que lo cambia por debajo. */
let poner: (r: Restaurante) => void;

function montar(opciones: OpcionesAjustesSimulado & { enPantalla?: Restaurante } = {}) {
  const sim = crearServicioAjustesSimulado(opciones);
  const guardados: Restaurante[] = [];
  function Anfitrion() {
    const [restaurante, setRestaurante] = useState(opciones.enPantalla ?? opciones.restaurante ?? restauranteSemilla);
    poner = setRestaurante;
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
const cuerpos = (sim: ReturnType<typeof montar>['sim']) => sim.llamadas.map((l) => l.argumentos[0]);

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
    const aviso = seccion().getByRole('alert');
    expect(aviso).toHaveTextContent('Revisar va después del rojo, que está en 40 min.');
    expect(aviso.closest('li')).toBe(minutos('Revisar').closest('li'));
    expect(minutos('Revisar')).toHaveAttribute('aria-invalid', 'true');
    expect(minutos('Revisar')).toHaveAccessibleDescription(/Revisar va después del rojo, que está en 40 min\./);
    await u.click(guardar());
    expect(sim.llamadas).toHaveLength(0);
    expect(minutos('Revisar')).toHaveFocus();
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
    expect(seccion().getByRole('alert')).toHaveTextContent('Rojo va después del amarillo, que está en 40 min.');
    expect(minutos('Rojo')).toHaveFocus();
    expect(minutos('Amarillo')).not.toHaveAttribute('aria-invalid');
    expect(sim.llamadas).toHaveLength(0);
  });

  // @ac AC-30.15
  it.each(['', '0', '721', '30.5', '-5', 'media hora', '1e2'])('«%s» no son minutos: lo dice y no manda nada', async (texto) => {
    const { sim, u } = montar();
    await u.clear(minutos('Cerrar primero'));
    if (texto) await u.type(minutos('Cerrar primero'), texto);
    await u.click(guardar());
    expect(seccion().getByRole('alert')).toHaveTextContent(MENSAJE_MINUTOS);
    expect(minutos('Cerrar primero')).toHaveFocus();
    expect(sim.llamadas).toHaveLength(0);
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
    expect(avisos).toEqual([
      'Revisar va después del rojo, que está en 75 min.',
      'Alguien más cambió estos tiempos mientras los editabas. Vuelve a cargar la página para verlos.',
    ]);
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

  it('un fallo de la red no borra lo escrito y deja reintentar', async () => {
    const { sim, u } = montar();
    sim.fallarUnaVez('cambiar', new ErrorApi(0, 'SIN_CONEXION', 'No hay conexión.', {}));
    await escribir(u, 'Revisar', '60');
    await u.click(guardar());
    expect(await seccion().findByRole('alert')).toHaveTextContent('No hay conexión.');
    expect(minutos('Revisar')).toHaveValue('60');
    await u.click(guardar());
    expect(await seccion().findByRole('status')).toBeInTheDocument();
    expect(sim.veces('cambiar')).toBe(2);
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
