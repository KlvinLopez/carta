import { within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { montar, montarMesa, screen } from './utilesPrueba';

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.localStorage.clear();
});
afterEach(() => vi.useRealTimers());

const palabras = (texto: string) => texto.normalize('NFKD').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/** Las palabras del nombre empiezan por las que se ven, en su orden (WCAG 2.5.3 pide que las contenga). */
function empiezaPorLoQueSeVe(control: HTMLElement) {
  const visibles = palabras(control.textContent ?? '');
  const nombre = palabras(control.getAttribute('aria-label') ?? control.textContent ?? '');
  expect(visibles.length).toBeGreaterThan(0);
  expect(nombre.slice(0, visibles.length)).toEqual(visibles);
}

describe('T-4.69: el nombre accesible empieza por el texto que se ve', () => {
  // @ac AC-39.1
  it('la tarjeta de una mesa: «Mesa N» y su fase a la vista; lo demás, fuera del botón y como descripción', async () => {
    await montar({
      preparar: (op) => {
        op.abrirMesa(2, [{ alias: 'Ana', orden: 'armando' }, { alias: 'Beto', orden: 'lista' }]);
      },
    });
    const libre = await screen.findByRole('button', { name: 'Mesa 1, Libre' });
    empiezaPorLoQueSeVe(libre);
    expect(libre).not.toHaveAccessibleDescription();

    const ocupada = screen.getByRole('button', { name: /^Mesa 2, Ordenando/ });
    empiezaPorLoQueSeVe(ocupada);
    expect(ocupada).toHaveAccessibleDescription(/min sin acciones/);
    expect(within(ocupada).queryByText(/sin acciones/)).not.toBeInTheDocument();
  });

  // @ac AC-39.1
  it('las acciones sobre la cuenta de un comensal', async () => {
    const { u } = await montarMesa(2, (op) => {
      op.abrirMesa(2, [{ alias: 'Ana', orden: 'enviada', consumo: 14500 }]);
    });
    const cerrar = await screen.findByRole('button', { name: /^Cerrar la cuenta de Ana/ });
    empiezaPorLoQueSeVe(cerrar);
    empiezaPorLoQueSeVe(screen.getByRole('button', { name: /^Correcciones de Ana/ }));
    await u.click(cerrar);
    empiezaPorLoQueSeVe(await screen.findByRole('button', { name: /^Validar el pago de Ana/ }));
    empiezaPorLoQueSeVe(screen.getByRole('button', { name: /^Reabrir la cuenta de Ana/ }));
  });
});

/** Las palabras que un control enseña dentro de sí van seguidas en su nombre (WCAG 2.5.3). */
function contieneLoQueSeVe(control: HTMLElement) {
  const nombre = ` ${palabras(control.getAttribute('aria-label') ?? control.textContent ?? '').join(' ')} `;
  expect(nombre).toContain(` ${palabras(control.textContent ?? '').join(' ')} `.replace('  ', ' '));
}

describe('T-4.69: quién eres', () => {
  // @ac AC-41.1
  it('«Entrar como <nombre>» cubre la tarjeta sin meter en su nombre las iniciales ni otro texto', async () => {
    const { u } = await montar({ autenticado: false, sinEntrada: true, esperarMesas: false });
    const botones = await screen.findAllByRole('button', { name: /^Entrar como / });
    botones.forEach(contieneLoQueSeVe);
    const persona = botones[0]!.getAttribute('aria-label')!.replace('Entrar como ', '');
    expect(screen.getByRole('heading', { name: persona })).toBeInTheDocument();
    await u.click(botones[0]!);
    expect(await screen.findByRole('heading', { name: new RegExp(persona) })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Entrar como / })).not.toBeInTheDocument();
  });
});
