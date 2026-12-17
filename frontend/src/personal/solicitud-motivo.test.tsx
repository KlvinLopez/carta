import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { montarMesa, screen } from './utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
});
afterEach(() => vi.useRealTimers());

const CON_CARGOS = [{ alias: 'Ana', orden: 'lista' as const, consumo: 14500 }];
const SIN_CARGOS = [{ alias: 'Ana', orden: 'armando' as const }];
const PAGADA = [{ alias: 'Ana', cuenta: 'pagada' as const, consumo: 100 }];
const botones = () => screen.getAllByRole('button').map((b) => b.textContent);

describe('motivo de la solicitud de entrada', () => {
  // @ac AC-33.10
  it.each([
    ['entrada_cerrada', 'la entrada está cerrada'],
    ['rojo', 'la mesa lleva mucho sin movimiento'],
    ['fuera_de_horario', 'fuera de horario'],
    ['muchas_entradas', 'muchas entradas desde la misma red'],
  ] as const)('la tarjeta dice el motivo %s', async (motivo, texto) => {
    await montarMesa(2, (o) => {
      o.abrirMesa(2, SIN_CARGOS);
      o.crearSolicitud(2, 'Luis', motivo, false);
    });
    expect(screen.getByText(new RegExp(`quiere entrar a la mesa · ${texto}`))).toBeInTheDocument();
  });

  // @ac AC-33.10
  it('un motivo desconocido sale igual, sin texto de motivo', async () => {
    await montarMesa(2, (o) => {
      o.abrirMesa(2, SIN_CARGOS);
      o.crearSolicitud(2, 'Luis', 'otro_motivo' as never, false);
    });
    expect(screen.getByText('Luis')).toBeInTheDocument();
    expect(screen.getByText('quiere entrar a la mesa')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Aprobar a Luis' })).toBeInTheDocument();
  });
});

describe('solicitud con la mesa en rojo', () => {
  // @ac AC-33.10
  it('fuera de rojo: Aprobar es la primera acción y no se ofrece cerrar', async () => {
    await montarMesa(2, (o) => {
      o.abrirMesa(2, SIN_CARGOS);
      o.ultimaAccion(2, 5);
      o.crearSolicitud(2, 'Luis', 'entrada_cerrada', false);
    });
    const barra = screen.getByRole('button', { name: 'Aprobar a Luis' }).parentElement!;
    expect(Array.from(barra.querySelectorAll('button')).map((b) => b.textContent)).toEqual(['Aprobar', 'Rechazar']);
  });

  // @ac AC-33.10
  it('en rojo y sin cargos: «Liberar» va primero, «Aprobar» segundo, y liberar cierra la sesión anterior', async () => {
    const { op, u } = await montarMesa(2, (o) => {
      o.abrirMesa(2, SIN_CARGOS);
      o.ultimaAccion(2, 60);
      o.crearSolicitud(2, 'Luis', 'rojo', false);
    });
    const barra = screen.getByRole('button', { name: 'Aprobar a Luis' }).parentElement!;
    expect(Array.from(barra.querySelectorAll('button')).map((b) => b.textContent)).toEqual(['Liberar', 'Aprobar', 'Rechazar']);
    await u.click(within0(barra, 'Liberar'));
    await screen.findByText('Liberar la mesa', { selector: 'h2, h3, strong, p' }).catch(() => undefined);
    const confirmar = screen.getAllByRole('button', { name: 'Liberar' });
    await u.click(confirmar[confirmar.length - 1]!);
    await vi.waitFor(() => expect(op.llamadas.some((l) => l.metodo === 'liberar')).toBe(true));
  });

  // @ac AC-33.10
  it('en rojo y pagada: «Mesa limpia» va primero', async () => {
    await montarMesa(2, (o) => {
      o.abrirMesa(2, PAGADA);
      o.ultimaAccion(2, 60);
      o.crearSolicitud(2, 'Luis', 'rojo', false);
    });
    const barra = screen.getByRole('button', { name: 'Aprobar a Luis' }).parentElement!;
    expect(Array.from(barra.querySelectorAll('button')).map((b) => b.textContent)).toEqual(['Mesa limpia', 'Aprobar', 'Rechazar']);
  });

  // @ac AC-33.10
  it('en rojo con cargos y sin permiso de liberar con cargos: sólo Aprobar y Rechazar', async () => {
    await montarMesa(
      2,
      (o) => {
        o.abrirMesa(2, CON_CARGOS);
        o.ultimaAccion(2, 60);
        o.crearSolicitud(2, 'Luis', 'rojo', false);
      },
      { permisos: ['resolver_solicitud'] },
    );
    const barra = screen.getByRole('button', { name: 'Aprobar a Luis' }).parentElement!;
    expect(Array.from(barra.querySelectorAll('button')).map((b) => b.textContent)).toEqual(['Aprobar', 'Rechazar']);
    expect(botones()).not.toContain('Liberar');
  });
});

function within0(raiz: Element, nombre: string): HTMLElement {
  const b = Array.from(raiz.querySelectorAll('button')).find((x) => x.textContent === nombre);
  if (!b) throw new Error(`sin botón ${nombre}`);
  return b;
}
