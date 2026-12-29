import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { useState } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import {
  crearServicioAjustesSimulado,
  restauranteSemilla,
  type AjustesSimulado,
} from '../../mocks/servicioAjustesSimulado';
import type { Restaurante } from '../armazon/RestauranteActivo';
import { esquema, validador } from '../gestion/utilesContrato';
import { olvidarLoQueEstaEnDuda, SIN_CONFIRMAR } from '../gestion/useGuardadoConDuda';
import { borradorDe, cambiosDeHorario, cierraDeMadrugada, DIAS, erroresDeHorario, ZONAS, type HorarioCambios, type HorarioRestaurante } from './horarioDatos';
import { PantallaAjustesConServicio } from './PantallaAjustes';

const NOCHE = { abre: '18:00', cierra: '02:00' };
const SIN_HORARIO: HorarioRestaurante = restauranteSemilla.horario;
const CON_VIERNES: HorarioRestaurante = {
  horario: { version: 1, dias: { vie: [NOCHE] } },
  zona_horaria: 'America/Mexico_City',
};

function Anfitrion({ sim, inicial }: { sim: AjustesSimulado; inicial: Restaurante }) {
  const [restaurante, setRestaurante] = useState(inicial);
  return <PantallaAjustesConServicio
      avisoEquipo={null} servicio={sim.servicio} restaurante={restaurante} alGuardar={setRestaurante} />;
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

beforeEach(() => olvidarLoQueEstaEnDuda());

describe('contrato del horario (T-3.19)', () => {
  it('RestauranteCambios acepta `horario` parcial y la respuesta lo publica, sin `horarios`', () => {
    const cambios = esquema('RestauranteCambios').properties;
    expect(Object.keys(cambios)).toContain('horario');
    expect(Object.keys(esquema('RestauranteRespuesta').properties)).toContain('horario');
    expect(Object.keys(esquema('RestauranteRespuesta').properties)).not.toContain('horarios');
    // El ajuste «fuera de horario» salió con T-4.26 (tarjeta A15): ni se manda ni se publica.
    expect(Object.keys(esquema('HorarioCambios').properties).sort()).toEqual(['horario', 'zona_horaria']);
    expect(Object.keys(esquema('HorarioRestaurante').properties).sort()).toEqual(['horario', 'zona_horaria']);
    expect(DIAS.map((d) => d.clave)).toEqual(
      ((esquema('Horario').properties['dias'] as { propertyNames: { enum: string[] } }).propertyNames).enum,
    );
  });

  it('el simulado devuelve un RestauranteRespuesta válido y rechaza zona y horas inválidas y el ajuste que ya no existe', async () => {
    const sim = crearServicioAjustesSimulado();
    const respuesta = validador('RestauranteRespuesta');
    const nuevo = await sim.servicio.cambiar('r', { horario: { horario: { version: 1, dias: { vie: [NOCHE] } } } });
    expect(respuesta(nuevo), respuesta(nuevo).errores).toMatchObject({ valido: true });
    expect(nuevo.horario.horario?.dias).toEqual({ vie: [NOCHE] });
    for (const malo of [
      { zona_horaria: 'Marte/Olympus' },
      { fuera_de_horario: 'rechazar' },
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

  it('cambiar sólo la zona manda sólo eso', async () => {
    const { sim, u } = montar(CON_VIERNES);
    await u.selectOptions(seccion().getByLabelText('Zona horaria'), 'America/Cancun');
    await u.click(guardarHorario());
    await screen.findByRole('status');
    expect(sim.ultima('cambiar')?.argumentos[0]).toEqual({ horario: { zona_horaria: 'America/Cancun' } });
    expect(sim.restaurante().horario).toEqual({ ...CON_VIERNES, zona_horaria: 'America/Cancun' });
  });

  // T-4.26 (tarjeta A15): fuera de horario vale la llave y escanear no mete a nadie, así que no queda nada que elegir.
  it('ya no hay ajuste «fuera de horario»: ni se ofrece ni viaja en el PATCH, aunque el restaurante lo traiga de antes', async () => {
    const viejo = { ...CON_VIERNES, fuera_de_horario: 'rechazar' } as HorarioRestaurante;
    const { sim, u } = montar(viejo);
    expect(seccion().queryAllByRole('radio')).toHaveLength(0);
    expect(seccion().queryByText(/Si escanean fuera de horario|Pedir aprobación|solicitud/)).not.toBeInTheDocument();
    expect(cambiosDeHorario(viejo, borradorDe(viejo))).toEqual({});
    await u.selectOptions(seccion().getByLabelText('Zona horaria'), 'America/Cancun');
    await u.click(seccion().getByRole('switch', { name: 'Cerrado: Sábado' }));
    await u.click(guardarHorario());
    await screen.findByRole('status');
    await u.click(seccion().getByRole('switch', { name: /Horario de atención/ }));
    await u.click(guardarHorario());
    await waitFor(() => expect(sim.veces('cambiar')).toBe(2));
    for (const { argumentos } of sim.llamadas.filter((l) => l.metodo === 'cambiar')) {
      expect(validador('RestauranteCambios')(argumentos[0])).toMatchObject({ valido: true });
      expect(JSON.stringify(argumentos[0])).not.toContain('fuera_de_horario');
    }
  });

  it('«sin horario» borra el horario con null y conserva la zona', async () => {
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
    // T-4.63: un 503 no es un «no»: lee, ve lo de antes y lo dice.
    expect(await screen.findByRole('alert')).toHaveTextContent(SIN_CONFIRMAR);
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

  // Revisión de T-3.19 (A1): un horario activo sin ningún día abierto cerraría el QR para siempre.
  it('«Con horario» sin ningún día abierto no manda nada y avisa junto a los días', async () => {
    const { sim, u } = montar();
    await u.click(seccion().getByRole('switch', { name: /Horario de atención/ }));
    await u.click(guardarHorario());
    const aviso = await seccion().findByRole('alert');
    expect(aviso).toHaveTextContent('Marca al menos un día abierto, o elige «Abierto siempre».');
    expect(aviso).toHaveFocus();
    expect(sim.veces('cambiar')).toBe(0);
  });

  it('apagar el único día abierto tampoco manda nada; con un día abierto otra vez, sí', async () => {
    const { sim, u } = montar(CON_VIERNES);
    await u.click(seccion().getByRole('switch', { name: 'Abierto: Viernes' }));
    await u.click(guardarHorario());
    expect(await seccion().findByRole('alert')).toHaveTextContent('Marca al menos un día abierto');
    expect(sim.veces('cambiar')).toBe(0);
    await u.click(seccion().getByRole('switch', { name: 'Cerrado: Lunes' }));
    expect(seccion().queryByText(/Marca al menos un día abierto/)).not.toBeInTheDocument();
    await u.click(guardarHorario());
    await screen.findByRole('status');
    expect(sim.ultima('cambiar')?.argumentos[0]).toEqual({
      horario: { horario: { version: 1, dias: { lun: [{ abre: '13:00', cierra: '23:00' }] } } },
    });
  });

  // B4: los tramos de más no se pierden sin avisar.
  it('apagar un día con tramos de más avisa que se quitarán todos al guardar; volver a abrirlo los conserva', async () => {
    const extra = { abre: '08:00', cierra: '10:00' };
    const horario: HorarioRestaurante = {
      ...CON_VIERNES,
      horario: { version: 1, dias: { vie: [NOCHE, extra], sab: [NOCHE] } },
    };
    const { sim, u } = montar(horario);
    await u.click(seccion().getByRole('switch', { name: 'Abierto: Viernes' }));
    expect(seccion().getByText(/Este día tenía 2 tramos: al guardar se quitarán todos/)).toBeInTheDocument();
    await u.click(seccion().getByRole('switch', { name: 'Cerrado: Viernes' }));
    expect(seccion().queryByText(/se quitarán todos/)).not.toBeInTheDocument();
    expect(guardarHorario()).toBeDisabled(); // vuelve a ser lo que el servidor tiene
    await u.click(seccion().getByRole('switch', { name: 'Abierto: Viernes' }));
    await u.click(guardarHorario());
    await screen.findByRole('status');
    expect(sim.ultima('cambiar')?.argumentos[0]).toEqual({ horario: { horario: { version: 1, dias: { sab: [NOCHE] } } } });
  });

  // B3.6: la zona del restaurante aparece aunque no esté en la lista corta.
  it('muestra seleccionada la zona del restaurante aunque no esté en la lista corta', () => {
    montar({ ...CON_VIERNES, zona_horaria: 'Europe/Madrid' });
    const selector = seccion().getByLabelText('Zona horaria') as HTMLSelectElement;
    expect(selector.value).toBe('Europe/Madrid');
    expect(within(selector).getByRole('option', { name: 'Europe/Madrid' })).toBeInTheDocument();
  });

  // B3.8: un 422 por campo se muestra y el borrador se conserva.
  it('un 422 con errores en horario.zona_horaria se muestra y conserva el borrador', async () => {
    const { sim, u } = montar(CON_VIERNES);
    await u.selectOptions(seccion().getByLabelText('Zona horaria'), 'America/Cancun');
    sim.fallarUnaVez(
      'cambiar',
      new ErrorApi(422, 'PAYLOAD_INVALIDO', 'Dato inválido.', {
        errores: [{ campo: 'body.horario.zona_horaria', mensaje: 'Zona horaria desconocida.', tipo: 'value_error' }],
      }),
    );
    await u.click(guardarHorario());
    expect(await seccion().findByRole('alert')).toHaveTextContent('Zona horaria desconocida.');
    expect(seccion().getByLabelText('Zona horaria')).toHaveValue('America/Cancun');
    expect(guardarHorario()).toBeEnabled();
  });

  // B3.7: lo que manda el editor cumple el esquema publicado, y el simulado responde válido en cada rama.
  it.each([
    ['sólo la zona', async (u: ReturnType<typeof userEvent.setup>) => u.selectOptions(seccion().getByLabelText('Zona horaria'), 'America/Cancun')],
    ['sin horario (null)', async (u: ReturnType<typeof userEvent.setup>) => u.click(seccion().getByRole('switch', { name: /Horario de atención/ }))],
    ['un día', async (u: ReturnType<typeof userEvent.setup>) => u.click(seccion().getByRole('switch', { name: 'Cerrado: Lunes' }))],
  ])('el cuerpo del PATCH cumple RestauranteCambios y la respuesta RestauranteRespuesta: %s', async (_caso, accion) => {
    const { sim, u } = montar(CON_VIERNES);
    await accion(u);
    await u.click(guardarHorario());
    await screen.findByRole('status');
    const cuerpo = sim.ultima('cambiar')?.argumentos[0];
    expect(validador('RestauranteCambios')(cuerpo), JSON.stringify(cuerpo)).toMatchObject({ valido: true });
    const respuesta = sim.restaurante();
    expect(validador('RestauranteRespuesta')(respuesta), validador('RestauranteRespuesta')(respuesta).errores).toMatchObject({ valido: true });
  });

  it('el simulado rechaza como el servidor un horario sin ningún día y las zonas que no son un lugar', async () => {
    const sim = crearServicioAjustesSimulado();
    const malos: HorarioCambios[] = [
      { horario: { version: 1, dias: {} } },
      { horario: { version: 1, dias: { lun: [] } } },
      { zona_horaria: 'localtime' },
      { zona_horaria: 'Factory' },
    ];
    for (const malo of malos) {
      await expect(sim.servicio.cambiar('r', { horario: malo })).rejects.toMatchObject({ estado: 422 });
    }
    expect(sim.restaurante().horario).toEqual(SIN_HORARIO);
  });

  // M1: la frontera norte tiene su zona (sigue el horario de verano de EE. UU.).
  it('la lista corta incluye las zonas de la frontera norte y distingue a Chihuahua', () => {
    expect(ZONAS.map((z) => z.id)).toEqual([
      'America/Mexico_City',
      'America/Cancun',
      'America/Chihuahua',
      'America/Ciudad_Juarez',
      'America/Ojinaga',
      'America/Matamoros',
      'America/Mazatlan',
      'America/Hermosillo',
      'America/Tijuana',
    ]);
    expect(ZONAS.find((z) => z.id === 'America/Chihuahua')?.nombre).toMatch(/resto del estado/);
  });

  it('con horario, el selector ofrece las nueve zonas', async () => {
    const { u } = montar();
    await u.click(seccion().getByRole('switch', { name: /Horario de atención/ }));
    const opciones = within(seccion().getByLabelText('Zona horaria')).getAllByRole('option');
    expect(opciones).toHaveLength(9);
    expect(opciones.map((o) => (o as HTMLOptionElement).value)).toContain('America/Matamoros');
  });

  // M2: el cuerpo de entrada no admite campos de más, ni en el horario ni en el tramo.
  it('el contrato de entrada prohíbe campos de más en el horario y en el tramo', () => {
    expect(esquema('HorarioEntrada').additionalProperties).toBe(false);
    expect(esquema('TramoEntrada').additionalProperties).toBe(false);
    const dias = (esquema('HorarioEntrada').properties['dias'] as { propertyNames: { enum: string[] } }).propertyNames.enum;
    expect(dias).toEqual(DIAS.map((d) => d.clave));
  });

  // M3: «cierra de madrugada» sólo con dos horas válidas.
  it('cierraDeMadrugada es falso si alguna hora no tiene forma HH:MM', () => {
    const dia = (abre: string, cierra: string) => ({ abierto: true, abre, cierra, extra: [] });
    expect(cierraDeMadrugada(dia('18:00', '02:00'))).toBe(true);
    expect(cierraDeMadrugada(dia('13:00', '23:00'))).toBe(false);
    expect(cierraDeMadrugada(dia('18:00', ''))).toBe(false);
    expect(cierraDeMadrugada(dia('', '02:00'))).toBe(false);
    expect(cierraDeMadrugada({ ...dia('18:00', '02:00'), abierto: false })).toBe(false);
  });

  it('con «Cierra» vacío no dice que cierra de madrugada', async () => {
    montar(CON_VIERNES);
    hora('Viernes: cierra', '');
    expect(seccion().queryByText(/Cierra de madrugada/)).not.toBeInTheDocument();
  });

  // M4: el foco va al aviso sólo desde «Guardar».
  it('tras un guardado fallido, apagar el último día no mueve el foco del interruptor al aviso', async () => {
    const { sim, u } = montar(CON_VIERNES);
    hora('Viernes: abre', '19:00');
    sim.fallarUnaVez('cambiar', new ErrorApi(503, 'SERVICIO_NO_DISPONIBLE', 'Sin servicio.'));
    await u.click(guardarHorario());
    await seccion().findByText(SIN_CONFIRMAR);
    const interruptor = seccion().getByRole('switch', { name: 'Abierto: Viernes' });
    await u.click(interruptor);
    const aviso = await seccion().findByText(/Marca al menos un día abierto/);
    expect(aviso).toBeInTheDocument();
    expect(interruptor).toHaveFocus();
    expect(aviso).not.toHaveFocus();
  });
});
