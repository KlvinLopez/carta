import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../compartido/http';
import type { Permiso } from './servicio';
import { montarMesa, screen } from './utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
});
afterEach(() => vi.useRealTimers());

const SIN_CERRAR: Permiso[] = ['marcar_agotado', 'validar_pago', 'quitar_comensal', 'pasar_cuenta'];

describe('heredados de T-3.16', () => {
  // (a) T-3.13 responde 404 a quien ya no tiene el permiso: no es «la mesa cambió».
  it('un 404 por falta de permiso dice «Ya no puedes hacer esto.» tras recargar el piso', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Ana' }]));
    op.cambiarPermisos(SIN_CERRAR); // el dueño se lo quitó; el teléfono todavía no lo sabe
    op.fallarSiguiente('cerrarCuenta', new ErrorApi(404, 'NO_ENCONTRADO', 'No encontrado.'));
    await u.click(screen.getByRole('button', { name: 'Cerrar la cuenta de Ana' }));
    expect(await screen.findByText('Ya no puedes hacer esto.')).toBeInTheDocument();
    // El botón ya no se ofrece (el piso trajo los permisos nuevos) y el texto viejo no quedó.
    expect(screen.queryByText(/Esta mesa cambió mientras la veías/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cerrar la cuenta de Ana' })).toBeNull();
  });

  it('un 404 con los mismos permisos sigue siendo «Esta mesa cambió mientras la veías»', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Ana' }]));
    op.fallarSiguiente('cerrarCuenta', new ErrorApi(404, 'NO_ENCONTRADO', 'No encontrado.'));
    await u.click(screen.getByRole('button', { name: 'Cerrar la cuenta de Ana' }));
    expect(await screen.findByText('Esta mesa cambió mientras la veías. Ya la actualizamos.')).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(screen.queryByText('Ya no puedes hacer esto.')).toBeNull();
  });

  // (b) con otra acción del mismo comensal en vuelo, «Correcciones» no se ofrece (confirmar no haría nada visible).
  it('«Correcciones» se deshabilita mientras vuela otra acción de ese comensal', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Ana', consumo: 14500 }, { alias: 'Beto' }]));
    const suelta = op.retener('cerrarCuenta');
    await u.click(screen.getByRole('button', { name: 'Cerrar la cuenta de Ana' }));
    expect(screen.getByRole('button', { name: 'Correcciones de Ana' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Correcciones de Beto' })).toBeEnabled();
    await act(async () => suelta());
    await vi.waitFor(() => expect(screen.getByLabelText('Comensal Ana')).toHaveTextContent('cuenta cerrada'));
  });

  // (c) con la cuenta cerrada o pagada, «N de M listos» no significa nada (AC-30.12).
  // @ac AC-30.12
  it.each([
    ['cuenta_cerrada', 'cuenta_cerrada'],
    ['pagada', 'pagada'],
  ] as const)('con la mesa en %s el encabezado dice cuántos comensales son, sin conteo', async (cuenta, estado) => {
    await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Ana', cuenta, consumo: 14500 }, { alias: 'Beto', cuenta, consumo: 9000 }], { estado }));
    expect(screen.getByRole('heading', { name: 'Comensales · 2' })).toBeInTheDocument();
    expect(screen.queryByText(/listos/)).toBeNull();
  });
});

describe('ronda de la maestra: «Ya no puedes hacer esto.» sólo para la recarga del propio 404 (B1)', () => {
  const sinPasar: Permiso[] = ['marcar_agotado', 'cerrar_cuenta_comensal', 'validar_pago', 'quitar_comensal'];

  it('un 404 con los mismos permisos y, después, que el dueño quite otro permiso, no dice «Ya no puedes hacer esto.»', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Ana' }]));
    op.fallarSiguiente('cerrarCuenta', new ErrorApi(404, 'NO_ENCONTRADO', 'No encontrado.'));
    await u.click(screen.getByRole('button', { name: 'Cerrar la cuenta de Ana' }));
    expect(await screen.findByText('Esta mesa cambió mientras la veías. Ya la actualizamos.')).toBeInTheDocument();
    // Minutos después: el dueño le quita al rol OTRO permiso y el piso se recarga por un aviso.
    op.cambiarPermisos(sinPasar);
    op.crearComanda(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.queryByText('Ya no puedes hacer esto.')).toBeNull();
  });

  it('lo mismo quitando después el MISMO permiso de la acción que había fallado: el botón desaparece y nada más', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Ana' }]));
    op.fallarSiguiente('cerrarCuenta', new ErrorApi(404, 'NO_ENCONTRADO', 'No encontrado.'));
    await u.click(screen.getByRole('button', { name: 'Cerrar la cuenta de Ana' }));
    await screen.findByText('Esta mesa cambió mientras la veías. Ya la actualizamos.');
    op.cambiarPermisos(['marcar_agotado', 'validar_pago', 'quitar_comensal', 'pasar_cuenta']);
    op.crearComanda(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.queryByText('Ya no puedes hacer esto.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cerrar la cuenta de Ana' })).toBeNull();
  });

  it('sólo cuenta el permiso de la acción que falló: perder otro mientras tanto no dispara el aviso', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Ana' }]));
    op.cambiarPermisos(sinPasar); // quita `pasar_cuenta`, que «Cerrar su cuenta» no exige
    op.fallarSiguiente('cerrarCuenta', new ErrorApi(404, 'NO_ENCONTRADO', 'No encontrado.'));
    await u.click(screen.getByRole('button', { name: 'Cerrar la cuenta de Ana' }));
    expect(await screen.findByText('Esta mesa cambió mientras la veías. Ya la actualizamos.')).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.queryByText('Ya no puedes hacer esto.')).toBeNull();
  });

  it('un 409 de una acción seguido de una pérdida de permiso no dice «Ya no puedes hacer esto.»', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Ana' }]));
    op.fallarSiguiente('cerrarCuenta', new ErrorApi(409, 'SESION_NO_VIGENTE', 'x'));
    await u.click(screen.getByRole('button', { name: 'Cerrar la cuenta de Ana' }));
    await screen.findByText('Esta mesa cambió mientras la veías. Ya la actualizamos.');
    op.cambiarPermisos(['marcar_agotado', 'validar_pago', 'quitar_comensal', 'pasar_cuenta']);
    op.crearComanda(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.queryByText('Ya no puedes hacer esto.')).toBeNull();
  });

  // Una acción que no exige permiso nunca dice «Ya no puedes hacer esto.»
  it('liberar una mesa sin consumo (sin `liberar_con_cargos`) con un 404 dice «Esta mesa cambió…», no «Ya no puedes…»', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Ana' }]));
    op.fallarSiguiente('liberar', new ErrorApi(404, 'NO_ENCONTRADO', 'No encontrado.'));
    await u.click(screen.getByRole('button', { name: 'Liberar la mesa' }));
    await u.click(await screen.findByRole('button', { name: 'Liberar' }));
    expect(await screen.findByText('Esta mesa cambió mientras la veías. Ya la actualizamos.')).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.queryByText('Ya no puedes hacer esto.')).toBeNull();
  });

  it('«Todo bien con la mesa» (de todo el personal) con un 404, sin `marcar_agotado`, dice «Esta mesa cambió…», nunca «Ya no puedes…»', async () => {
    const { op, u } = await montarMesa(
      2,
      (o) => {
        o.abrirMesa(2, [{ alias: 'Ana' }]);
        o.ultimaAccion(2, 32);
      },
      { permisos: ['validar_pago'] },
    );
    op.fallarSiguiente('todoBien', new ErrorApi(404, 'NO_ENCONTRADO', 'No encontrado.'));
    await u.click(screen.getByRole('button', { name: 'Todo bien con la mesa' }));
    expect(await screen.findByText('Esta mesa cambió mientras la veías. Ya la actualizamos.')).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.queryByText('Ya no puedes hacer esto.')).toBeNull();
  });
});
