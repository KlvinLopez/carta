import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { montarMenu } from './utilesPrueba';

describe('T-4.69: la tarjeta de un platillo', () => {
  // @ac AC-04.4
  it('«Ver <platillo>» no mete dentro de sí la descripción ni el precio, que se leen como texto de la tarjeta', async () => {
    const onAbrir = vi.fn();
    const { u } = montarMenu({ props: { onAbrir } });
    const botones = await screen.findAllByRole('button', { name: /^Ver (?!\d|todo)/ });
    for (const b of botones) {
      // Lo que se ve dentro del control va en su nombre (WCAG 2.5.3): aquí el control no lleva texto propio.
      expect(b).toBeEmptyDOMElement();
      const tarjeta = b.closest<HTMLElement>('[data-platillo]')!;
      expect(tarjeta).toHaveTextContent(b.getAttribute('aria-label')!.replace(/^Ver /, ''));
      expect(tarjeta).toHaveTextContent('$');
    }
    await u.click(botones[0]!);
    expect(onAbrir).toHaveBeenCalledWith(botones[0]!.closest<HTMLElement>('[data-platillo]')!.dataset.platillo);
    expect(botones[0]).toHaveFocus();
  });
});
