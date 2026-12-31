import { render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it } from 'vitest';

import type { SesionEstado } from '../entrada/servicio';
import { BarraOrden } from './BarraOrden';
import { Gente } from '../mesa/Gente';
import type { ControladorOrden } from './useOrden';
import { BARRA } from '../mesa/utilesPrueba';

// T-4.11 (ronda de revisión): el número rebota ante un cambio, no al pintarse, y el cableado sigue al valor.
const controlador = (cantidad: number, subtotal: number | null) => ({ cantidad, orden: subtotal === null ? null : { subtotal }, adelanto: { piezas: 0, centavos: 0 } }) as unknown as ControladorOrden;
const boton = () => screen.getByRole('button', { name: BARRA });
const rebota = () => boton().querySelector('span span')!.className;

describe('BarraOrden: «N platillos · $ · revisar»', () => {
  it('no rebota al montarse; rebota cuando la cantidad cambia', () => {
    const { rerender } = render(<BarraOrden estado={null} aviso={null} controlador={controlador(1, 145)} onAbrir={() => undefined} />);
    expect(rebota()).not.toMatch(/rebota/);
    rerender(<BarraOrden estado={null} aviso={null} controlador={controlador(2, 290)} onAbrir={() => undefined} />);
    expect(rebota()).toMatch(/rebota/);
    expect(boton()).toHaveTextContent('2 platillos');
  });

  it('el primer pintado tras la carga asíncrona de la orden no rebota', () => {
    const { rerender } = render(<BarraOrden estado={null} aviso={null} controlador={controlador(0, null)} onAbrir={() => undefined} />);
    rerender(<BarraOrden estado={null} aviso={null} controlador={controlador(2, 290)} onAbrir={() => undefined} />);
    expect(boton()).toHaveTextContent('2 platillos');
    expect(rebota()).not.toMatch(/rebota/);
  });

  it('con `memoria` (la barra no existe en el detalle) rebota al volver si cambió, y no si no cambió', () => {
    const memoria = createRef<unknown>() as { current: unknown };
    const a = render(<BarraOrden estado={null} aviso={null} controlador={controlador(1, 145)} onAbrir={() => undefined} memoria={memoria} />);
    a.unmount(); // se abre un platillo
    const b = render(<BarraOrden estado={null} aviso={null} controlador={controlador(2, 290)} onAbrir={() => undefined} memoria={memoria} />);
    expect(rebota()).toMatch(/rebota/); // se agregó algo en el detalle
    b.unmount();
    render(<BarraOrden estado={null} aviso={null} controlador={controlador(2, 290)} onAbrir={() => undefined} memoria={memoria} />);
    expect(rebota()).not.toMatch(/rebota/); // se abrió y se cerró sin agregar
  });
});

describe('«N de M listos»', () => {
  const estado = (listos: number, total: number) => ({ listos, total_miembros: total, yo: 'a', miembros: [], comandas: [] }) as unknown as SesionEstado;
  const linea = () => screen.getByRole('status');
  const fila = (listos: number, total: number) => <Gente estado={estado(listos, total)} elegido={null} onElegir={() => undefined} idPanel="panel" />;

  it('rebota cuando cambia «listos» (aunque el texto cambie por el total) y no cuando sólo cambia el total', () => {
    const { rerender } = render(fila(0, 3));
    expect(linea().firstElementChild!.className).not.toMatch(/rebota/);
    rerender(fila(0, 4));
    expect(linea()).toHaveTextContent('0 de 4 listos');
    expect(linea().firstElementChild!.className).not.toMatch(/rebota/);
    rerender(fila(1, 4));
    expect(linea()).toHaveTextContent('1 de 4 listos');
    expect(linea().firstElementChild!.className).toMatch(/rebota/);
  });
});
