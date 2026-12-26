import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HojaInferior } from './HojaInferior';

/** Padre con botón disparador y una lambda `onCerrar` nueva en cada render, como en las pantallas reales. */
function Disparador({ hijos }: { hijos?: React.ReactNode }) {
  const [abierta, setAbierta] = useState(false);
  const [, setContador] = useState(0);
  return (
    <div id="app">
      <button type="button" onClick={() => setAbierta(true)}>
        Abrir
      </button>
      <button type="button" onClick={() => setContador((n) => n + 1)}>
        Re-render
      </button>
      <HojaInferior abierta={abierta} onCerrar={() => setAbierta(false)} titulo="Mi orden">
        {hijos ?? <p>contenido</p>}
      </HojaInferior>
    </div>
  );
}

describe('HojaInferior', () => {
  it('no renderiza nada cuando está cerrada', () => {
    render(
      <HojaInferior abierta={false} onCerrar={() => undefined} titulo="Mi orden">
        contenido
      </HojaInferior>,
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('abierta es un diálogo modal etiquetado por su título y detiene la página', () => {
    render(
      <HojaInferior abierta onCerrar={() => undefined} titulo="Mi orden">
        <p>Todavía no hay platillos.</p>
      </HojaInferior>,
    );
    const dialogo = screen.getByRole('dialog', { name: 'Mi orden' });
    expect(dialogo).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByText('Todavía no hay platillos.')).toBeInTheDocument();
    // En `<html>`: en `body` no detenía nada (T-4.107).
    expect(document.documentElement.style.overflow).toBe('hidden');
  });

  it('al abrirse recibe el foco y su botón de cierre es type=button', () => {
    render(
      <HojaInferior abierta onCerrar={() => undefined} titulo="Mi orden">
        contenido
      </HojaInferior>,
    );
    expect(screen.getByRole('dialog', { name: 'Mi orden' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Cerrar' })).toHaveAttribute('type', 'button');
  });

  it('se cierra con el fondo', async () => {
    const onCerrar = vi.fn();
    render(
      <HojaInferior abierta onCerrar={onCerrar} titulo="Mi orden">
        contenido
      </HojaInferior>,
    );
    await userEvent.click(screen.getByTestId('fondo-hoja'));
    expect(onCerrar).toHaveBeenCalledTimes(1);
  });

  it('Tab da la vuelta sin contar lo que está dentro de un [hidden]', async () => {
    render(
      <HojaInferior abierta onCerrar={() => undefined} titulo="Mi orden">
        <button type="button">Se ve</button>
        <div hidden>
          <button type="button">Escondido</button>
        </div>
      </HojaInferior>,
    );
    const cerrar = screen.getByRole('button', { name: 'Cerrar' });
    screen.getByRole('button', { name: 'Se ve' }).focus();
    await userEvent.tab();
    expect(cerrar).toHaveFocus();
    await userEvent.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Se ve' })).toHaveFocus();
  });

  it('se cierra con el botón', async () => {
    const onCerrar = vi.fn();
    render(
      <HojaInferior abierta onCerrar={onCerrar} titulo="Mi orden">
        contenido
      </HojaInferior>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Cerrar' }));
    expect(onCerrar).toHaveBeenCalledTimes(1);
  });

  it('se cierra con Escape', async () => {
    const onCerrar = vi.fn();
    render(
      <HojaInferior abierta onCerrar={onCerrar} titulo="Mi orden">
        contenido
      </HojaInferior>,
    );
    await userEvent.keyboard('{Escape}');
    expect(onCerrar).toHaveBeenCalledTimes(1);
  });

  it('si cambia onCerrar mientras está abierta, Escape usa el nuevo', async () => {
    const viejo = vi.fn();
    const nuevo = vi.fn();
    const { rerender } = render(
      <HojaInferior abierta onCerrar={viejo}>
        contenido
      </HojaInferior>,
    );
    rerender(
      <HojaInferior abierta onCerrar={nuevo}>
        contenido
      </HojaInferior>,
    );
    await userEvent.keyboard('{Escape}');
    expect(nuevo).toHaveBeenCalledTimes(1);
    expect(viejo).not.toHaveBeenCalled();
  });

  it('al cerrarse suelta la página', () => {
    const { rerender } = render(
      <HojaInferior abierta onCerrar={() => undefined}>
        contenido
      </HojaInferior>,
    );
    expect(document.documentElement.style.overflow).toBe('hidden');
    rerender(
      <HojaInferior abierta={false} onCerrar={() => undefined}>
        contenido
      </HojaInferior>,
    );
    expect(document.documentElement.style.overflow).toBe('');
  });

  it.each([
    { orden: 'la última primero', cierres: [1, 0] },
    { orden: 'la primera primero', cierres: [0, 1] },
  ])('con dos hojas la página se suelta al cerrar la segunda ($orden)', ({ cierres }) => {
    const app = document.createElement('div');
    app.id = 'app';
    document.body.append(app);
    const dos = (abiertas: boolean[]) => (
      <>
        {abiertas.map((abierta, i) => (
          <HojaInferior key={i} abierta={abierta} onCerrar={() => undefined}>
            hoja {i}
          </HojaInferior>
        ))}
      </>
    );
    const abiertas = [true, false];
    const { rerender } = render(dos(abiertas));
    abiertas[1] = true;
    rerender(dos([...abiertas]));
    abiertas[cierres[0]!] = false;
    rerender(dos([...abiertas]));
    expect(document.documentElement.style.overflow).toBe('hidden');
    expect(app).toHaveAttribute('inert');
    abiertas[cierres[1]!] = false;
    rerender(dos([...abiertas]));
    expect(document.documentElement.style.overflow).toBe('');
    expect(app).not.toHaveAttribute('inert');
    app.remove();
  });

  it.each([
    { donde: 'con barra a la vista (computadora)', ancho: 1009, hueco: '15px' },
    { donde: 'en un teléfono', ancho: 1024, hueco: '' },
  ])('$donde deja de relleno lo que medía la barra y lo quita al cerrar', ({ ancho, hueco }) => {
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(ancho);
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1024);
    const { unmount } = render(
      <HojaInferior abierta onCerrar={() => undefined}>
        contenido
      </HojaInferior>,
    );
    expect(document.documentElement.style.paddingRight).toBe(hueco);
    unmount();
    expect(document.documentElement.style.paddingRight).toBe('');
    vi.restoreAllMocks();
  });

  it('un input dentro conserva el foco aunque el padre vuelva a renderizar', async () => {
    render(<Disparador hijos={<input aria-label="Nota" />} />);
    await userEvent.click(screen.getByRole('button', { name: 'Abrir' }));
    const nota = screen.getByRole('textbox', { name: 'Nota' });
    await userEvent.click(nota);
    await userEvent.keyboard('a');
    await userEvent.click(screen.getByRole('button', { name: 'Re-render' })); // ignorado: #app está inert
    nota.focus();
    await userEvent.keyboard('b');
    expect(nota).toHaveValue('ab');
    expect(nota).toHaveFocus();
  });

  it('mientras está abierta el resto de la página queda inert y al cerrar el foco vuelve al disparador', async () => {
    render(<Disparador />);
    const abrir = screen.getByRole('button', { name: 'Abrir' });
    await userEvent.click(abrir);
    expect(document.getElementById('app')).toHaveAttribute('inert');
    expect(screen.getByRole('dialog')).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.getElementById('app')).not.toHaveAttribute('inert');
    expect(abrir).toHaveFocus();
  });

  it('Tab y Shift+Tab circulan dentro del diálogo', async () => {
    render(
      <HojaInferior abierta onCerrar={() => undefined} titulo="Mi orden">
        <button type="button">Entendido</button>
      </HojaInferior>,
    );
    const dialogo = screen.getByRole('dialog');
    expect(dialogo).toHaveFocus();
    await userEvent.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Entendido' })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Cerrar' })).toHaveFocus();
    expect(dialogo.contains(document.activeElement)).toBe(true);
  });
});

describe('al cerrar, la página vuelve a donde estaba (iOS la mueve para enseñar el campo)', () => {
  let y = 0;
  const scrollTo = vi.fn<(opciones: ScrollToOptions) => void>();

  beforeEach(() => {
    y = 300;
    scrollTo.mockReset().mockImplementation((opciones) => {
      y = opciones.top!;
    });
    vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => y);
    vi.spyOn(window, 'scrollTo').mockImplementation(scrollTo as unknown as typeof window.scrollTo);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState(null, '', '/');
  });

  /** Varias hojas en una pantalla: el padre dice cuáles están abiertas. */
  function Hojas({ abiertas, conCampo = true, alCerrar }: { abiertas: boolean[]; conCampo?: boolean; alCerrar?: () => void }) {
    const algunaAbierta = abiertas.some(Boolean);
    // Como `DetalleMesa`: lo que la pantalla mueve a propósito al cerrarse la hoja corre en un efecto del padre.
    useEffect(() => {
      if (!algunaAbierta) alCerrar?.();
    }, [algunaAbierta, alCerrar]);
    return (
      <>
        {abiertas.map((abierta, i) => (
          <HojaInferior key={i} abierta={abierta} onCerrar={() => undefined} titulo={`Hoja ${i}`}>
            {conCampo ? <textarea aria-label={`Nota ${i}`} /> : <button type="button">Sin gluten</button>}
          </HojaInferior>
        ))}
      </>
    );
  }
  const escribirEn = (i: number) => screen.getByRole('textbox', { name: `Nota ${i}` }).focus();

  // @ac AC-42.6
  it('si se movió, la regresa sin animación al soltar la hoja, y el foco vuelve después sin moverla', async () => {
    render(<Disparador hijos={<textarea aria-label="Nota 0" />} />);
    const abrir = screen.getByRole('button', { name: 'Abrir' });
    await userEvent.click(abrir);
    escribirEn(0);
    y = 522;
    const alMover: unknown[] = [];
    scrollTo.mockImplementationOnce((opciones) => {
      alMover.push(document.documentElement.style.overflow, document.activeElement === abrir);
      y = opciones.top!;
    });
    const enfocar = vi.spyOn(abrir, 'focus');
    await userEvent.keyboard('{Escape}');
    expect(scrollTo.mock.calls).toEqual([[{ top: 300, behavior: 'instant' }]]);
    expect(alMover).toEqual(['', false]); // la página ya suelta y el foco todavía sin devolver
    expect(enfocar).toHaveBeenCalledWith({ preventScroll: true });
    expect(abrir).toHaveFocus();
  });

  // @ac AC-42.6
  it('si no se movió, no se toca', () => {
    const { rerender } = render(<Hojas abiertas={[true]} />);
    escribirEn(0);
    rerender(<Hojas abiertas={[false]} />);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  // @ac AC-42.6
  it('sin un campo de por medio no se toca: la lista que se acorta al filtrar la mueve a propósito', () => {
    const { rerender } = render(<Hojas abiertas={[true]} conCampo={false} />);
    screen.getByRole('button', { name: 'Sin gluten' }).focus();
    y = 120;
    rerender(<Hojas abiertas={[false]} conCampo={false} />);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  // @ac AC-42.6
  it('con un cambio de pantalla en el mismo cierre no se toca: la posición era de la otra', () => {
    const { rerender } = render(<Hojas abiertas={[true]} />);
    escribirEn(0);
    y = 522;
    window.history.pushState(null, '', '/otra-pantalla');
    rerender(<Hojas abiertas={[false]} />);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  // @ac AC-42.6
  it('al cambiar una hoja por otra en el mismo pintado manda la primera posición', () => {
    const { rerender } = render(<Hojas abiertas={[true, false]} />);
    escribirEn(0);
    y = 522;
    rerender(<Hojas abiertas={[false, true]} />);
    expect(y).toBe(300);
    escribirEn(1);
    y = 480;
    rerender(<Hojas abiertas={[false, false]} />);
    expect(y).toBe(300);
  });

  // @ac AC-42.6
  it.each([
    { orden: 'la de encima primero', cierres: [1, 0] },
    { orden: 'la de abajo primero', cierres: [0, 1] },
  ])('con dos a la vez se regresa sólo al soltar la última ($orden)', ({ cierres }) => {
    const abiertas = [true, false];
    const { rerender } = render(<Hojas abiertas={[...abiertas]} />);
    escribirEn(0);
    y = 522;
    abiertas[1] = true;
    rerender(<Hojas abiertas={[...abiertas]} />);
    abiertas[cierres[0]!] = false;
    rerender(<Hojas abiertas={[...abiertas]} />);
    expect(scrollTo).not.toHaveBeenCalled();
    abiertas[cierres[1]!] = false;
    rerender(<Hojas abiertas={[...abiertas]} />);
    expect(scrollTo.mock.calls).toEqual([[{ top: 300, behavior: 'instant' }]]);
  });

  // @ac AC-42.6
  it('también cuando el campo nace con el foco (`autoFocus`)', () => {
    const hoja = (abierta: boolean) => (
      <HojaInferior abierta={abierta} onCerrar={() => undefined}>
        <input autoFocus aria-label="Alias" />
      </HojaInferior>
    );
    const { rerender } = render(hoja(true));
    y = 522;
    rerender(hoja(false));
    expect(y).toBe(300);
  });

  // @ac AC-42.6
  it('lo que la pantalla mueve a propósito al cerrarse la hoja no se deshace', () => {
    const alCerrar = () => window.scrollTo({ top: 900, behavior: 'instant' });
    const { rerender } = render(<Hojas abiertas={[true]} alCerrar={alCerrar} />);
    escribirEn(0);
    y = 522;
    rerender(<Hojas abiertas={[false]} alCerrar={alCerrar} />);
    expect(scrollTo.mock.calls.map(([o]) => o.top)).toEqual([300, 900]);
    expect(y).toBe(900);
  });
});
