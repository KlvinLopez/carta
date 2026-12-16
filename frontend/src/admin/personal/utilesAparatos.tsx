import { render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { crearServicioAparatosSimulado, type OpcionesAparatosSimulado } from '../../mocks/servicioAparatosSimulado';
import { crearServicioPersonalSimulado } from '../../mocks/servicioPersonalSimulado';
import { PantallaPersonalConServicio } from './PantallaPersonal';
import { RESTAURANTE } from './utilesPrueba';

/** Pantalla Personal con el servicio de aparatos simulado (sin red, sin Firebase). */
export function montarAparatos(opciones: OpcionesAparatosSimulado = {}) {
  const sim = crearServicioAparatosSimulado(opciones);
  const personal = crearServicioPersonalSimulado();
  const u = userEvent.setup();
  const vista = render(<PantallaPersonalConServicio servicio={personal.servicio} servicioAparatos={sim.servicio} restaurante={RESTAURANTE} />);
  return { sim, u, ...vista };
}
