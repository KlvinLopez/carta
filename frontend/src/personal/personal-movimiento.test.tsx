import { render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { crearServicioOpSimulado } from '../mocks/servicioOpSimulado';
import { entrarConPin, montar, screen as pantalla } from './utilesPrueba';
import { TarjetaComensal, type AccionesComensal } from './TarjetaComensal';
import type { MiembroOp } from './servicio';

// T-4.11 (ronda de revisión): el cableado del movimiento del personal.
beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => vi.useRealTimers());

describe('alerta de mesa: el punto con onda sólo en la mesa resaltada', () => {
  it('la mesa con una comanda nueva pinta el punto `alerta` y las demás no', async () => {
    const { op } = await montar();
    op.crearComanda(2);
    // El botón «Mesa N» y su tarjeta, que es la que lleva el punto.
    const tarjetaDe = (nombre: RegExp) => pantalla.getByRole('button', { name: nombre }).closest<HTMLElement>('[data-estado]')!;
    await pantalla.findByRole('button', { name: /^Mesa 2,/ });
    const resaltada = tarjetaDe(/^Mesa 2,/);
    await vi.waitFor(() => expect(resaltada.querySelector('[class*="alerta"]')).not.toBeNull());
    for (const n of [1, 3, 4]) {
      expect(tarjetaDe(new RegExp(`^Mesa ${n},`)).querySelector('[class*="alerta"]')).toBeNull();
    }
    // y la tarjeta que se toca no lleva el bucle antiguo (regla 22)
    expect(resaltada.className).not.toMatch(/latir/);
  });
});

describe('TarjetaComensal: la palomita de «Pagada» se anima sólo tras un cambio de estado', () => {
  const acciones: AccionesComensal = { cerrar: vi.fn(), reabrir: vi.fn(), validar: vi.fn(), correcciones: vi.fn(), quitar: vi.fn(), pasarCuenta: vi.fn() } as unknown as AccionesComensal;
  const miembro = (estado: MiembroOp['cuenta']['estado']): MiembroOp => {
    const sim = crearServicioOpSimulado({ linea: { modo: 'normal' } });
    const [m] = sim.abrirMesa(3, [{ alias: 'Ana', cuenta: 'cuenta_cerrada', consumo: 48000 }]);
    return { ...m!, cuenta: { ...m!.cuenta, estado, pago_validado: estado === 'pagada' ? { en: '2026-12-07T21:10:00Z', por: { tipo: 'personal', nombre: 'Marisol' } } : null } };
  };
  const props = { puede: () => true, acciones, haciendo: new Set<string>() };

  it('al abrir ya pagada: la palomita se pinta hecha; si el pago se valida con la tarjeta a la vista: se dibuja', () => {
    const { container, rerender } = render(<TarjetaComensal miembro={miembro('pagada')} {...props} />);
    expect(within(container).getByText(/Pagada/)).toBeInTheDocument();
    expect(container.querySelector('svg path')!.getAttribute('class')).toBeNull();

    const otra = render(<TarjetaComensal miembro={miembro('cuenta_cerrada')} {...props} />);
    expect(otra.container.querySelector('svg')).toBeNull();
    otra.rerender(<TarjetaComensal miembro={miembro('pagada')} {...props} />);
    expect(otra.container.querySelector('svg path')!.getAttribute('class')).toMatch(/trazo/);
    rerender(<TarjetaComensal miembro={miembro('pagada')} {...props} />);
  });
});

describe('PIN equivocado con prefers-reduced-motion: reduce (regla 21)', () => {
  it('se lee con el texto y el rol de alerta, sin la clase de la sacudida', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('prefers-reduced-motion'), media: q, addEventListener: () => undefined, removeEventListener: () => undefined }));
    try {
      const { u } = await montar({ autenticado: false, esperarMesas: false });
      await entrarConPin(u, 'Luis Ortega', '9999');
      const alerta = await screen.findByRole('alert');
      expect(alerta).toHaveTextContent('PIN incorrecto. Revísalo e inténtalo de nuevo.');
      const puntos = screen.getByRole('img', { name: /dígitos tecleados/ }).parentElement!;
      expect(puntos.className).not.toMatch(/sacude/);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
