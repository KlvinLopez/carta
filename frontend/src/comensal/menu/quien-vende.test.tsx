// T-4.110: al pie del menú, quién vende: nombre, domicilio y teléfono (Spec 010, AC-48.10).
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { crearMenuSemilla } from '../../mocks/servicioMenuComensalSimulado';
import { montarMenu } from './utilesPrueba';

const DOMICILIO = 'Av. de la Reforma 1234\nCol. Centro, Ciudad de México';
const TELEFONO = '(55) 1234-5678';

const con = (restaurante: { direccion?: string | null; telefono?: string | null }) => {
  const menu = crearMenuSemilla();
  return montarMenu({ menu: { ...menu, restaurante: { ...menu.restaurante, ...restaurante } } });
};

/** El pie, ya con el menú a la vista. */
async function pie() {
  await screen.findByRole('heading', { name: 'La Ceiba', level: 1 });
  return document.querySelector<HTMLElement>('[data-quien-vende]');
}

describe('quién vende, al pie del menú', () => {
  // @ac AC-48.10
  it('enseña el nombre, el domicilio y el teléfono, que se puede tocar para llamar', async () => {
    con({ direccion: DOMICILIO, telefono: TELEFONO });
    const datos = (await pie())!;
    expect(within(datos).getByText('La Ceiba')).toBeInTheDocument();
    // Como lo escribió el dueño, con su salto de línea (lo pinta `pre-line`).
    expect(datos.querySelector('address')?.textContent).toBe(DOMICILIO);
    const llamar = within(datos).getByRole('link', { name: TELEFONO });
    expect(llamar).toHaveAttribute('href', 'tel:5512345678');
  });

  // @ac AC-48.10
  it('comparte un solo pie con «Mis ajustes»: quién vende primero', async () => {
    const menu = crearMenuSemilla();
    montarMenu({ menu: { ...menu, restaurante: { ...menu.restaurante, direccion: DOMICILIO } }, props: { onAjustes: () => undefined } });
    const datos = (await pie())!;
    const pies = document.querySelectorAll('footer');
    expect(pies).toHaveLength(1);
    const ajustes = within(pies[0]!).getByRole('button', { name: 'Mis ajustes' });
    expect(pies[0]).toContainElement(datos);
    expect(datos.compareDocumentPosition(ajustes) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // @ac AC-48.10
  it('está al final, después de los platillos', async () => {
    con({ direccion: DOMICILIO });
    const datos = (await pie())!;
    const ultima = [...document.querySelectorAll('section[id^="categoria-"]')].at(-1)!;
    expect(ultima.compareDocumentPosition(datos) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // @ac AC-48.10
  it('con sólo uno de los dos, enseña ése y no deja el hueco del otro', async () => {
    const vista = con({ direccion: DOMICILIO, telefono: null });
    let datos = (await pie())!;
    expect(datos.querySelector('address')).not.toBeNull();
    expect(within(datos).queryByRole('link')).toBeNull();
    vista.unmount();

    con({ direccion: null, telefono: TELEFONO });
    datos = (await pie())!;
    expect(datos.querySelector('address')).toBeNull();
    expect(within(datos).getByRole('link', { name: TELEFONO })).toBeInTheDocument();
  });

  // @ac AC-48.10
  it.each([
    ['ninguno escrito', { direccion: null, telefono: null }],
    ['en blanco', { direccion: '  ', telefono: '' }],
    ['un menú guardado de antes, sin los campos', {}],
  ])('sin nada que decir (%s) no se enseña', async (_, datos) => {
    con(datos);
    expect(await pie()).toBeNull();
  });

  // @ac AC-48.10
  it('un teléfono guardado antes que no se puede marcar se lee, pero no es enlace', async () => {
    con({ telefono: 'pregunta por Ana' });
    const datos = (await pie())!;
    expect(within(datos).getByText('pregunta por Ana')).toBeInTheDocument();
    expect(within(datos).queryByRole('link')).toBeNull();
  });
});
