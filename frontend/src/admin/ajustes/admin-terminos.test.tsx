import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { restauranteSemilla } from '../../mocks/servicioAjustesSimulado';
import type { Restaurante } from '../armazon/RestauranteActivo';
import { TerminosAceptados } from './TerminosAceptados';

/** Las 23:30 del 7 de febrero en Tijuana, ya 8 en la Ciudad de México y en UTC. */
const aceptada = { version: 2, aceptada_en: '2027-02-08T07:30:00Z' };

function montar(terminos: Restaurante['terminos'], zona_horaria = 'America/Mexico_City') {
  const { container } = render(<TerminosAceptados restaurante={{ ...restauranteSemilla, terminos, horario: { horario: null, zona_horaria } }} />);
  return container;
}
const seccion = () => screen.getByRole('region', { name: 'Términos del servicio' });

describe('Ajustes · los términos que se aceptaron', () => {
  // @ac AC-49.19
  it.each([
    ['America/Mexico_City', '8 de febrero de 2027'],
    ['America/Tijuana', '7 de febrero de 2027'],
  ])('dice la versión y el día, en la hora del restaurante (%s)', (zona, dia) => {
    montar({ falta: false, version: 3, aceptada }, zona);
    expect(seccion()).toHaveTextContent(`Aceptados: la versión 2, el ${dia}.`);
    expect(seccion()).not.toHaveTextContent('por aceptar');
  });

  // @ac AC-49.25
  it('con otros por aceptar dice los dos: los que aceptó y que faltan', () => {
    montar({ falta: true, version: 3, aceptada });
    expect(seccion()).toHaveTextContent('Aceptados: la versión 2');
    expect(seccion()).toHaveTextContent('Hay unos nuevos por aceptar.');
  });

  // @ac AC-49.19
  it('sin ninguna aceptada no dice que lo estén, y aquí no se aceptan', () => {
    montar({ falta: true, version: 1, aceptada: null });
    expect(seccion()).toHaveTextContent('Faltan por aceptar.');
    expect(seccion()).not.toHaveTextContent('Aceptados');
    expect(screen.queryByRole('button')).toBeNull();
  });

  // @ac AC-49.5
  it.each([undefined, null])('sin publicar, a un gerente o con un servidor de antes (%s) no hay nada nuevo', (terminos) => {
    expect(montar(terminos)).toBeEmptyDOMElement();
  });

  it('una fecha o una zona que no se entiende no cuesta la pantalla', () => {
    montar({ falta: false, version: 2, aceptada: { version: 2, aceptada_en: 'ayer' } }, 'Marte/Base');
    expect(seccion()).toHaveTextContent('Aceptados: la versión 2.');
  });
});
