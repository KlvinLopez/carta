// T-4.76: lo escrito en alérgenos o etiquetas sin tocar «Agregar» cuenta también en la revisión del PDF.
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { menuSemilla } from '../../mocks/menuSemilla';
import { crearServicioSimulado } from '../../mocks/servicioSimulado';
import { AsistenteConServicio } from './Asistente';
import { aBorrador, aResultado, operaciones, type Borrador } from './borrador';
import PasoRevision from './PasoRevision';

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.sessionStorage.clear();
  window.localStorage.clear();
});
afterEach(() => vi.useRealTimers());

/** El borrador de ejemplo con el único precio que falta ya escrito: lo demás no estorba a «Continuar». */
function revisable(): Borrador {
  const b = aBorrador(menuSemilla);
  const cecina = b.categorias.flatMap((c) => c.platillos).find((p) => p.nombre === 'Cecina enchilada')!;
  return operaciones.editarPlatillo(b, cecina.clave, { precio: '38', precioRevisado: true });
}

function montar(inicial: Borrador = revisable()) {
  const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const estado = { borrador: inicial, continuar: vi.fn() };
  function Tabla() {
    const [b, setB] = useState(inicial);
    estado.borrador = b;
    return <PasoRevision borrador={b} alCambiar={setB} alContinuar={estado.continuar} />;
  }
  render(<Tabla />);
  return { u, estado };
}

function fila(nombre: string): HTMLElement {
  const campo = screen.getAllByLabelText('Platillo').find((el) => (el as HTMLInputElement).value === nombre);
  if (!campo) throw new Error(`No hay un platillo «${nombre}»`);
  return campo.closest('li') as HTMLElement;
}
const campo = (platillo: string, nombre: 'Alérgenos' | 'Etiquetas' = 'Alérgenos') =>
  within(fila(platillo)).getByRole('textbox', { name: nombre });
const enviado = (b: Borrador, nombre: string) =>
  aResultado(b).categorias.flatMap((c) => c.platillos).find((p) => p.nombre === nombre)!;
const continuar = (u: ReturnType<typeof userEvent.setup>) => u.click(screen.getByRole('button', { name: 'Continuar' }));

describe('T-4.76 · pasar de paso', () => {
  // @ac AC-25.3
  it('lo escrito sin «Agregar» llega al cuerpo que se confirma', async () => {
    const sim = crearServicioSimulado();
    const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(
      <MemoryRouter>
        <AsistenteConServicio servicio={sim.servicio} />
      </MemoryRouter>,
    );
    await u.type(screen.getByLabelText('Nombre del restaurante'), 'Taquería El Paso');
    await u.click(screen.getByRole('button', { name: 'Continuar' }));
    await u.upload(await screen.findByLabelText('Elegir archivo'), new File(['%PDF-1.4 x'], 'c.pdf', { type: 'application/pdf' }));
    await u.click(await screen.findByRole('button', { name: 'Subir y leer mi carta' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(16_000);
    });
    await u.click(await screen.findByRole('button', { name: 'Revisar mi carta' }));
    await screen.findByRole('heading', { name: 'Revisa tu carta' });
    await u.type(within(fila('Cecina enchilada')).getByLabelText('Precio'), '38');
    await u.type(campo('Pastor'), 'cacahuate');
    await u.type(campo('Pastor', 'Etiquetas'), 'picante');
    await continuar(u);
    await u.click(await screen.findByRole('button', { name: 'Confirmar y crear mi menú' }));
    await screen.findByRole('heading', { name: '¿Cuántas mesas tienes?' });
    const [, cuerpo] = sim.ultima('confirmarImportacion')!.argumentos as [string, ReturnType<typeof aResultado>];
    const pastor = cuerpo.categorias.flatMap((c) => c.platillos).find((p) => p.nombre === 'Pastor')!;
    expect(pastor.alergenos_sugeridos).toEqual(['cacahuate']);
    expect(pastor.etiquetas_sugeridas).toContain('picante');
  });

  // @ac AC-25.3
  it.each(['Alérgenos', 'Etiquetas'] as const)('lo que no se puede usar en %s detiene el paso y lo dice', async (nombre) => {
    const { u, estado } = montar();
    await u.type(campo('Pastor', nombre), '🥜');
    await continuar(u);
    expect(estado.continuar).not.toHaveBeenCalled();
    expect(campo('Pastor', nombre)).toHaveValue('🥜');
    expect(campo('Pastor', nombre)).toBeInvalid();
    expect(campo('Pastor', nombre)).toHaveAccessibleDescription(/No pudimos usar «🥜»/);
    expect(screen.getByText(/En «Pastor» hay algo escrito en alérgenos o etiquetas que no se agregó/)).toBeInTheDocument();
    expect(campo('Pastor', nombre)).toHaveFocus();
    expect(within(fila('Pastor')).getByRole('alert')).toHaveTextContent('No pudimos usar «🥜»');
    await u.clear(campo('Pastor', nombre));
    expect(screen.queryByText(/que no se agregó/)).not.toBeInTheDocument();
    await continuar(u);
    expect(estado.continuar).toHaveBeenCalledTimes(1);
  });

  // @ac AC-25.3
  it('lo que no cabe detiene el paso y no se recorta', async () => {
    const base = revisable();
    const pastor = base.categorias[0]!.platillos[0]!;
    const lleno = operaciones.editarPlatillo(base, pastor.clave, { alergenos: Array.from({ length: 29 }, (_, i) => `a${i}`) });
    const { u, estado } = montar(lleno);
    await u.type(campo('Pastor'), 'cacahuate');
    await u.click(within(fila('Pastor')).getByRole('button', { name: '+ Gluten' }));
    await continuar(u);
    expect(estado.continuar).not.toHaveBeenCalled();
    expect(campo('Pastor')).toHaveAccessibleDescription(/Máximo 30 por platillo/);
    await u.clear(campo('Pastor'));
    await u.type(campo('Gringa'), 'puede contener trazas de nuez y de cacahuate');
    await continuar(u);
    expect(estado.continuar).not.toHaveBeenCalled();
    expect(campo('Gringa')).toHaveAccessibleDescription(/es muy largo/);
    expect(enviado(estado.borrador, 'Gringa').alergenos_sugeridos).toEqual(['gluten', 'lacteos']);
  });

  // @ac AC-25.3
  it('lo escrito en un platillo que se quitó no detiene nada', async () => {
    const { u, estado } = montar();
    await u.type(campo('Pastor'), '🥜');
    await u.click(within(fila('Pastor')).getByRole('button', { name: 'Quitar Pastor' }));
    await continuar(u);
    expect(estado.continuar).toHaveBeenCalledTimes(1);
  });

  // @ac AC-25.3
  it('al mover un platillo, lo escrito se va con él', async () => {
    const { u, estado } = montar();
    await u.type(campo('Suadero'), 'cacahuate');
    await u.click(within(fila('Suadero')).getByRole('button', { name: 'Bajar Suadero' }));
    expect(campo('Suadero')).toHaveValue('cacahuate');
    await continuar(u);
    expect(enviado(estado.borrador, 'Suadero').alergenos_sugeridos).toContain('cacahuate');
  });
});

describe('T-4.76 · dice cuál platillo y lleva hasta el campo', () => {
  // @ac AC-25.3
  it('con varios, nombra el primero de la carta, cuenta los demás y enfoca su primer campo', async () => {
    const { u } = montar();
    await u.type(campo('Suadero', 'Etiquetas'), '🥜');
    await u.type(campo('Pastor', 'Etiquetas'), '🥜');
    await continuar(u);
    expect(screen.getByText(/En «Pastor» hay algo escrito.*Pasa lo mismo en 1 platillo más\./)).toBeInTheDocument();
    expect(campo('Pastor', 'Etiquetas')).toHaveFocus();
    // Cada intento vuelve a llevar hasta allí, aunque el campo sea el mismo.
    await u.click(campo('Gringa'));
    await continuar(u);
    expect(campo('Pastor', 'Etiquetas')).toHaveFocus();
  });

  // @ac AC-25.3
  it('a un platillo sin nombre lo dice por su lugar y su categoría', async () => {
    const { u } = montar();
    const nombre = within(fila('Suadero')).getByLabelText('Platillo');
    const suadero = nombre.closest('li') as HTMLElement;
    await u.type(within(suadero).getByRole('textbox', { name: 'Alérgenos' }), '🥜');
    await u.clear(nombre);
    await continuar(u);
    expect(screen.getByText(/En el platillo 2 de Tacos hay algo escrito/)).toBeInTheDocument();
  });

  // @ac AC-25.3
  it('falta un precio y además hay algo que no entra: en el mismo toque se dicen los dos', async () => {
    const { u, estado } = montar(aBorrador(menuSemilla));
    await u.type(campo('Pastor'), '🥜');
    await u.type(campo('Gringa'), 'cacahuate');
    await continuar(u);
    expect(estado.continuar).not.toHaveBeenCalled();
    expect(screen.getByText(/Antes de seguir, corrige 1 detalle/)).toBeInTheDocument();
    expect(screen.getByText(/En «Pastor» hay algo escrito/)).toBeInTheDocument();
    expect(campo('Pastor')).toBeInvalid();
    expect(enviado(estado.borrador, 'Gringa').alergenos_sugeridos).toContain('cacahuate');
  });

  // @ac AC-25.3
  it('una frase larga con Enter se queda escrita y «Continuar» se detiene', async () => {
    const { u, estado } = montar();
    await u.type(campo('Pastor'), 'puede contener trazas de nuez y cacahuate{Enter}');
    expect(campo('Pastor')).toHaveValue('puede contener trazas de nuez y cacahuate');
    expect(campo('Pastor')).toBeValid();
    await continuar(u);
    expect(estado.continuar).not.toHaveBeenCalled();
  });
});

describe('T-4.76 · ocultar los platillos de una categoría', () => {
  const ocultar = (u: ReturnType<typeof userEvent.setup>) =>
    u.click(screen.getByRole('button', { name: 'Ocultar los platillos de Tacos' }));
  const mostrar = (u: ReturnType<typeof userEvent.setup>) =>
    u.click(screen.getByRole('button', { name: /^Mostrar .* de Tacos$/ }));

  // @ac AC-25.3
  it('lo escrito sigue ahí al volver a mostrarlos', async () => {
    const { u } = montar();
    await u.type(campo('Pastor'), 'cacahuate');
    await u.type(campo('Pastor', 'Etiquetas'), 'vegano');
    await ocultar(u);
    await mostrar(u);
    expect(campo('Pastor')).toHaveValue('cacahuate');
    expect(campo('Pastor', 'Etiquetas')).toHaveValue('vegano');
  });

  // @ac AC-25.3
  it('escondido y todo, «Continuar» lo agrega', async () => {
    const { u, estado } = montar();
    await u.type(campo('Pastor'), 'cacahuate');
    await ocultar(u);
    await continuar(u);
    expect(estado.continuar).toHaveBeenCalledTimes(1);
    expect(enviado(estado.borrador, 'Pastor').alergenos_sugeridos).toEqual(['cacahuate']);
  });

  // @ac AC-25.3
  it('escondido y sin poder usarse, la categoría se abre y lo enseña', async () => {
    const { u, estado } = montar();
    await u.type(campo('Pastor'), '🥜');
    await ocultar(u);
    await continuar(u);
    expect(estado.continuar).not.toHaveBeenCalled();
    expect(campo('Pastor')).toHaveValue('🥜');
    expect(campo('Pastor')).toBeInvalid();
    expect(campo('Pastor')).toHaveFocus();
    // Volver a ocultarla no la deja fuera de la vista al intentarlo otra vez.
    await ocultar(u);
    expect(screen.getByText('Hay platillos por corregir en esta categoría.')).toBeInTheDocument();
    await continuar(u);
    expect(estado.continuar).not.toHaveBeenCalled();
    expect(campo('Pastor')).toHaveValue('🥜');
  });
});
