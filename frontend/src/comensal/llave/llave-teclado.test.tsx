import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { medir, ponerVista, quitarVista, type VistaDePrueba } from '../../compartido/vistaDePrueba';
import { HojaUnirme } from './HojaUnirme';

let vista: VistaDePrueba;
beforeEach(() => {
  vista = ponerVista();
});
afterEach(() => quitarVista());

describe('«Unirme» con el teclado abierto (T-4.104)', () => {
  // @ac AC-42.6
  it('se desplaza hasta que se ven las casillas y «Entrar a la mesa», no sólo el campo', () => {
    render(<HojaUnirme abierta onCerrar={() => undefined} numeroMesa={7} onUnirse={vi.fn()} />);
    const campo = screen.getByLabelText('Las seis cifras de la entrada');
    const entrar = screen.getByRole('button', { name: 'Entrar a la mesa' });
    const contenido = screen.getByRole('dialog').lastElementChild as HTMLElement;
    medir(contenido, 100, 300);
    medir(campo, 300, 64);
    medir(entrar, 420, 52);
    contenido.scrollTop = 0;
    act(() => campo.focus());
    vista.teclado(450);
    expect(contenido.scrollTop).toBe(420 + 52 + 8 - 400);
  });
});
