import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { crearServicioAvisoEquipoSimulado } from '../../mocks/servicioAvisoEquipoSimulado';
import { crearServicioSimulado } from '../../mocks/servicioSimulado';
import { CLAVE_ALTA } from '../almacen';
import { AsistenteConServicio } from './Asistente';

const RESTAURANTE = { id: '11111111-1111-4111-8111-111111111111', nombre: 'La Ceiba', slug: 'la-ceiba' };
const TITULO = 'El aviso que leerá tu equipo';

function montar(aviso: ReturnType<typeof crearServicioAvisoEquipoSimulado>) {
  window.sessionStorage.setItem(CLAVE_ALTA, JSON.stringify({ paso: 'personal', restaurante: RESTAURANTE, mesas: [], equipo: [] }));
  const sim = crearServicioSimulado();
  render(
    <MemoryRouter>
      <AsistenteConServicio servicio={sim.servicio} avisoEquipo={aviso.servicio} />
    </MemoryRouter>,
  );
  return { sim, u: userEvent.setup() };
}

beforeEach(() => window.sessionStorage.clear());
afterEach(() => window.sessionStorage.clear());

describe('«Tu equipo» en el alta', () => {
  // @ac AC-49.15
  it('deja leer y enseñar el aviso antes de dar de alta a alguien, sin perder lo escrito', async () => {
    const { sim, u } = montar(crearServicioAvisoEquipoSimulado());
    await u.type(screen.getByLabelText('Nombre'), 'Tomás');
    await u.type(screen.getByLabelText('PIN (4 a 6 números)'), '4821');
    const titulo = await screen.findByRole('heading', { name: TITULO });
    // Llega después y va al final: no mueve ni el formulario ni «Omitir por ahora».
    for (const nombre of ['Agregar persona', 'Omitir por ahora']) {
      expect(screen.getByRole('button', { name: nombre }).compareDocumentPosition(titulo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    await u.click(screen.getByRole('button', { name: 'Leer el aviso' }));
    expect(screen.getByRole('heading', { name: 'En la pantalla del PIN' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Al tocar «Aviso de privacidad»' })).toBeInTheDocument();
    expect(screen.getByLabelText('PIN (4 a 6 números)')).toHaveValue('4821');
    await u.click(screen.getByRole('button', { name: 'Agregar persona' }));
    await screen.findByRole('list', { name: 'Personal agregado' });
    expect(sim.llamadas.find((l) => l.metodo === 'crearPersonal')?.argumentos[0]).toEqual({ nombre: 'Tomás', rol: 'mesero' });
    expect(screen.getByRole('heading', { name: 'En la pantalla del PIN' })).toBeInTheDocument(); // sigue abierto para la siguiente
  });

  // @ac AC-49.5
  it.each([
    ['sin publicar', () => crearServicioAvisoEquipoSimulado({ publicados: false })],
    [
      'con la lectura caída',
      () => {
        const aviso = crearServicioAvisoEquipoSimulado();
        aviso.fallarSiguiente(new ErrorApi(503, 'SERVICIO_OCUPADO', 'x'));
        return aviso;
      },
    ],
  ])('%s es la de siempre y se puede seguir', async (_caso, crear) => {
    const aviso = crear();
    const { u } = montar(aviso);
    await waitFor(() => expect(aviso.cuantas()).toBe(1));
    expect(screen.queryByRole('heading', { name: TITULO })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    await u.click(screen.getByRole('button', { name: 'Omitir por ahora' }));
    expect(screen.queryByLabelText('PIN (4 a 6 números)')).toBeNull();
  });
});
