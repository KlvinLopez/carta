import { screen, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { montarMenu } from './utilesPrueba';

describe('T-4.69: las filas del menú del panel', () => {
  // @ac AC-04.4
  it('«Editar <platillo>» cubre el nombre y el precio sin meterlos en su nombre, y abre el editor', async () => {
    const { u } = montarMenu();
    const botones = await screen.findAllByRole('button', { name: /^Editar (?!categoría)/ });
    for (const b of botones) {
      expect(b).toBeEmptyDOMElement();
      expect(b).toHaveAccessibleDescription(/\$\d+\.\d{2}/);
    }
    await u.click(botones[0]!);
    const nombre = botones[0]!.getAttribute('aria-label')!.replace(/^Editar /, '');
    expect(within(await screen.findByRole('dialog')).getByDisplayValue(nombre)).toBeInTheDocument();
  });

  // @ac AC-04.4
  it('«agotado» llega también a quien usa lector de pantalla', async () => {
    const { u } = montarMenu();
    const boton = await screen.findByRole('button', { name: 'Editar Pastor' });
    expect(boton).not.toHaveAccessibleDescription(/Agotado/);
    await u.click(screen.getByRole('switch', { name: /Disponible.*Pastor/ }));
    expect(boton).toHaveAccessibleDescription(/Agotado/);
  });

  // @ac AC-39.1
  it('un platillo agotado se apaga por la foto y el color, no bajando la opacidad de su texto', () => {
    const css = readFileSync(join(__dirname, 'Menu.module.css'), 'utf8');
    const apagadas = [...css.matchAll(/([^{}]*\.apagada[^{}]*)\{([^}]*)\}/g)];
    expect(apagadas.length).toBeGreaterThan(0);
    for (const [, selector, cuerpo] of apagadas) {
      // La opacidad sólo cabe en la miniatura: el precio tiene que leerse (contraste AA).
      if (/opacity/.test(cuerpo!)) expect(selector!.trim()).toMatch(/\.miniatura$/);
    }
    expect(css).toMatch(/\.apagada \.precio[^{]*\{[^}]*color:\s*var\(--carbon-suave\)/);
  });
});
