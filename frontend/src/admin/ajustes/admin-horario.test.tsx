import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import {
  crearServicioAjustesSimulado,
  restauranteSemilla,
  type AjustesSimulado,
} from '../../mocks/servicioAjustesSimulado';
import type { Restaurante } from '../armazon/RestauranteActivo';
import { esquema, validador } from '../gestion/utilesContrato';
import { borradorDe, cambiosDeHorario, DIAS, erroresDeHorario, type HorarioRestaurante } from './horario';
import { PantallaAjustesConServicio } from './PantallaAjustes';

const NOCHE = { abre: '18:00', cierra: '02:00' };
const SIN_HORARIO: HorarioRestaurante = restauranteSemilla.horario;
const CON_VIERNES: HorarioRestaurante = {
  horario: { version: 1, dias: { vie: [NOCHE] } },
  zona_horaria: 'America/Mexico_City',
  fuera_de_horario: 'pedir_aprobacion',
};

function Anfitrion({ sim, inicial }: { sim: AjustesSimulado; inicial: Restaurante }) {
  const [restaurante, setRestaurante] = useState(inicial);
  return <PantallaAjustesConServicio servicio={sim.servicio} restaurante={restaurante} alGuardar={setRestaurante} />;
}
function montar(horario: HorarioRestaurante = SIN_HORARIO) {
  const restaurante = { ...restauranteSemilla, horario };
  const sim = crearServicioAjustesSimulado({ restaurante });
  render(
    <MemoryRouter>
      <Anfitrion sim={sim} inicial={restaurante} />
    </MemoryRouter>,
  );
  return { sim, u: userEvent.setup() };
}
const seccion = () => within(screen.getByRole('region', { name: 'Horario' }));
const guardarHorario = () => seccion().getByRole('button', { name: 'Guardar horario' });
const hora = (etiqueta: string, valor: string) => fireEvent.change(seccion().getByLabelText(etiqueta), { target: { value: valor } });

describe('contrato del horario (T-3.19)', () => {
  it('RestauranteCambios acepta `horario` parcial y la respuesta lo publica, sin `horarios`', () => {
    const cambios = esquema('RestauranteCambios').properties;
    expect(Object.keys(cambios)).toContain('horario');
    expect(Object.keys(esquema('RestauranteRespuesta').properties)).toContain('horario');
    expect(Object.keys(esquema('RestauranteRespuesta').properties)).not.toContain('horarios');
    expect(Object.keys(esquema('HorarioCambios').properties).sort()).toEqual(['fuera_de_horario', 'horario', 'zona_horaria']);
    expect(DIAS.map((d) => d.clave)).toEqual(
      ((esquema('Horario').properties['dias'] as { propertyNames: { enum: string[] } }).propertyNames).enum,
    );
  });

  it('el simulado devuelve un RestauranteRespuesta válido y rechaza zona, ajuste y horas inválidos', async () => {
    const sim = crearServicioAjustesSimulado();
    const respuesta = validador('RestauranteRespuesta');
    const nuevo = await sim.servicio.cambiar('r', { horario: { horario: { version: 1, dias: { vie: [NOCHE] } } } });
    expect(respuesta(nuevo), respuesta(nuevo).errores).toMatchObject({ valido: true });
    expect(nuevo.horario.horario?.dias).toEqual({ vie: [NOCHE] });
    for (const malo of [
      { zona_horaria: 'Marte/Olympus' },
      { fuera_de_horario: 'ignorar' },
      { horario: { version: 1, dias: { lun: [{ abre: '25:00', cierra: '02:00' }] } } },
    ]) {
      await expect(sim.servicio.cambiar('r', { horario: malo as never })).rejects.toMatchObject({ estado: 422 });
    }
  });

  it('el simulado es parcial: lo que no viene no cambia y `horario: null` borra', async () => {
    const sim = crearServicioAjustesSimulado({ restaurante: { ...restauranteSemilla, horario: CON_VIERNES } });
    const zona = await sim.servicio.cambiar('r', { horario: { zona_horaria: 'America/Cancun' } });
    expect(zona.horario).toEqual({ ...CON_VIERNES, zona_horaria: 'America/Cancun' });
    const borrado = await sim.servicio.cambiar('r', { horario: { horario: null } });
    expect(borrado.horario.horario).toBeNull();
    expect(borrado.horario.zona_horaria).toBe('America/Cancun');
  });
});

describe('cambios del borrador', () => {
  it('sin tocar nada no hay cambios; sólo viaja lo que cambió', () => {
    const b = borradorDe(CON_VIERNES);
    expect(cambiosDeHorario(CON_VIERNES, b)).toEqual({});
    expect(cambiosDeHorario(CON_VIERNES, { ...b, zona: 'America/Cancun' })).toEqual({ zona_horaria: 'America/Cancun' });
    expect(cambiosDeHorario(CON_VIERNES, { ...b, fuera: 'rechazar' })).toEqual({ fuera_de_horario: 'rechazar' });
    expect(cambiosDeHorario(CON_VIERNES, { ...b, conHorario: false })).toEqual({ horario: null });
  });

  it('un tramo que abre y cierra a la misma hora es un error del cliente', () => {
    const b = borradorDe(CON_VIERNES);
    b.dias.vie = { ...b.dias.vie, cierra: '18:00' };
    expect(erroresDeHorario(b)).toHaveProperty('vie');
  });
});

describe('editor de horario (US-38)', () => {
  // @ac AC-38.7
  it('guarda 18:00 a 02:00 el viernes con un PATCH parcial y lo muestra tal cual vuelve', async () => {
    const { sim, u } = montar();
    expect(seccion().queryByLabelText('Viernes: abre')).not.toBeInTheDocument();
    expect(guardarHorario()).toBeDisabled();
    await u.click(seccion().getByRole('switch', { name: /Horario de atención/ }));
    await u.click(seccion().getByRole('switch', { name: 'Cerrado: Viernes' }));
    hora('Viernes: abre', '18:00');
    hora('Viernes: cierra', '02:00');
    expect(seccion().getByText('Cierra de madrugada, ya el día siguiente.')).toBeInTheDocument();
    await u.click(guardarHorario());
    await screen.findByText('Horario guardado. Aplica desde el siguiente escaneo.');
    expect(sim.ultima('cambiar')?.argumentos[0]).toEqual({ horario: { horario: { version: 1, dias: { vie: [NOCHE] } } } });
    expect(sim.restaurante().horario.horario?.dias).toEqual({ vie: [NOCHE] });
    expect(seccion().getByLabelText('Viernes: abre')).toHaveValue('18:00');
    expect(guardarHorario()).toBeDisabled();
  });

  it('cambiar sólo la zona o sólo el ajuste manda sólo eso', async () => {
    const { sim, u } = montar(CON_VIERNES);
    await u.selectOptions(seccion().getByLabelText('Zona horaria'), 'America/Cancun');
    await u.click(guardarHorario());
    await screen.findByRole('status');
    expect(sim.ultima('cambiar')?.argumentos[0]).toEqual({ horario: { zona_horaria: 'America/Cancun' } });
    await u.click(seccion().getByRole('radio', { name: /Rechazar/ }));
    await u.click(guardarHorario());
    await waitFor(() => expect(sim.veces('cambiar')).toBe(2));
    expect(sim.ultima('cambiar')?.argumentos[0]).toEqual({ horario: { fuera_de_horario: 'rechazar' } });
    expect(sim.restaurante().horario).toEqual({ ...CON_VIERNES, zona_horaria: 'America/Cancun', fuera_de_horario: 'rechazar' });
  });

  it('«sin horario» borra el horario con null y conserva zona y ajuste', async () => {
    const { sim, u } = montar(CON_VIERNES);
    await u.click(seccion().getByRole('switch', { name: /Horario de atención/ }));
    expect(seccion().queryByLabelText('Zona horaria')).not.toBeInTheDocument();
    await u.click(guardarHorario());
    await screen.findByRole('status');
    expect(sim.ultima('cambiar')?.argumentos[0]).toEqual({ horario: { horario: null } });
    expect(sim.restaurante().horario).toEqual({ ...CON_VIERNES, horario: null });
  });

  it('si el servidor no aplica nada, el borrador se conserva y se reintenta', async () => {
    const { sim, u } = montar(CON_VIERNES);
    await u.click(seccion().getByRole('switch', { name: 'Cerrado: Sábado' }));
    hora('Sábado: abre', '10:00');
    hora('Sábado: cierra', '15:00');
    sim.fallarUnaVez('cambiar', new ErrorApi(503, 'SERVICIO_NO_DISPONIBLE', 'Sin servicio.'));
    await u.click(guardarHorario());
    expect(await screen.findByRole('alert')).toHaveTextContent('Sin servicio.');
    expect(seccion().getByLabelText('Sábado: abre')).toHaveValue('10:00');
    expect(sim.restaurante().horario.horario?.dias).toEqual({ vie: [NOCHE] });
    await u.click(guardarHorario());
    await screen.findByRole('status');
    expect(sim.restaurante().horario.horario?.dias).toEqual({ vie: [NOCHE], sab: [{ abre: '10:00', cierra: '15:00' }] });
  });

  it('un tramo vacío no sale: se avisa y no se manda nada', async () => {
    const { sim, u } = montar(CON_VIERNES);
    hora('Viernes: cierra', '18:00');
    await u.click(guardarHorario());
    expect(await seccion().findByRole('alert')).toHaveTextContent('no pueden ser la misma hora');
    expect(sim.veces('cambiar')).toBe(0);
  });

  it('conserva los tramos de más que el editor no toca', async () => {
    const extra = { abre: '08:00', cierra: '10:00' };
    const horario: HorarioRestaurante = { ...CON_VIERNES, horario: { version: 1, dias: { vie: [NOCHE, extra] } } };
    const { sim, u } = montar(horario);
    expect(seccion().getByText(/1 tramo más que se conserva tal cual/)).toBeInTheDocument();
    hora('Viernes: abre', '19:00');
    await u.click(guardarHorario());
    await screen.findByRole('status');
    expect(sim.restaurante().horario.horario?.dias).toEqual({ vie: [{ abre: '19:00', cierra: '02:00' }, extra] });
  });
});
