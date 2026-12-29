import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { TextoLegal, type BloqueTexto, type TrozoTexto } from './TextoLegal';

afterEach(cleanup);

const t = (texto: string, extra: Partial<TrozoTexto> = {}): TrozoTexto => ({ texto, negrita: false, enlace: null, ...extra });

const BLOQUES: BloqueTexto[] = [
  { tipo: 'titulo', nivel: 1, trozos: [t('Aviso')] },
  { tipo: 'titulo', nivel: 2, trozos: [t('Qué usamos')] },
  { tipo: 'parrafo', trozos: [t('Persona <img src=x onerror=alert(1)> & '), t('en negrita', { negrita: true }), t(' y '), t('el aviso', { enlace: '/privacidad' })] },
  { tipo: 'cita', trozos: [t('Una cita')] },
  { tipo: 'lista', ordenada: false, elementos: [[t('uno')], [t('dos')]] },
  { tipo: 'lista', ordenada: true, elementos: [[t('primero')]] },
  { tipo: 'tabla', encabezado: [[t('Qué')], [t('Cuánto')]], filas: [[[t('El apodo')], [t('24 meses')]]] },
];

describe('TextoLegal', () => {
  // @ac AC-49.3
  it('pinta cada bloque como texto, sin crear nada de lo escrito', () => {
    const { container } = render(<TextoLegal bloques={BLOQUES} />);

    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Aviso');
    expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('Qué usamos');
    expect(container.querySelector('p')?.textContent).toBe('Persona <img src=x onerror=alert(1)> & en negrita y el aviso');
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('strong')?.textContent).toBe('en negrita');
    expect(container.querySelector('blockquote')?.textContent).toBe('Una cita');
    expect([...container.querySelectorAll('ul li')].map((li) => li.textContent)).toEqual(['uno', 'dos']);
    expect(container.querySelectorAll('ol li')).toHaveLength(1);
  });

  it('abre los enlaces en otra pestaña sin darles la nuestra', () => {
    render(<TextoLegal bloques={BLOQUES} />);
    const enlace = screen.getByRole('link', { name: 'el aviso' });
    expect(enlace.getAttribute('href')).toBe('/privacidad');
    expect(enlace.getAttribute('target')).toBe('_blank');
    expect(enlace.getAttribute('rel')).toBe('noopener noreferrer');
  });

  // @ac AC-49.4
  it('sólo el enlace que va solo en su párrafo crece para el dedo: dos en el mismo se pisarían', () => {
    const enlazar = (texto: string) => t(texto, { enlace: `/${texto}` });
    render(
      <TextoLegal
        bloques={[
          { tipo: 'parrafo', trozos: [t('Lee '), enlazar('privacidad'), t('.')] },
          { tipo: 'parrafo', trozos: [t('Aceptas los '), enlazar('terminos'), t(' y el '), enlazar('aviso'), t('.')] },
        ]}
      />,
    );
    const crece = (nombre: string) => screen.getByRole('link', { name: nombre }).className.split(' ').some((c) => c.includes('amplio'));
    expect(crece('privacidad')).toBe(true);
    expect(crece('terminos')).toBe(false);
    expect(crece('aviso')).toBe(false);
  });

  it('la tabla conserva sus columnas y cada dato dice de cuál es sin repetirlo al lector', () => {
    render(<TextoLegal bloques={BLOQUES} />);
    const tabla = screen.getByRole('table');
    expect(within(tabla).getAllByRole('columnheader').map((c) => c.textContent)).toEqual(['Qué', 'Cuánto']);
    const celdas = within(tabla).getAllByRole('cell');
    expect(celdas.map((c) => c.textContent)).toEqual(['QuéEl apodo', 'Cuánto24 meses']);
    expect(celdas.map((c) => c.querySelector('[aria-hidden="true"]')?.textContent)).toEqual(['Qué', 'Cuánto']);
  });

  it('el encabezado más alto se pone donde quepa en la pantalla que lo usa', () => {
    render(<TextoLegal bloques={BLOQUES} nivel={3} />);
    expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('Aviso');
    expect(screen.getByRole('heading', { level: 4 }).textContent).toBe('Qué usamos');
  });
});
