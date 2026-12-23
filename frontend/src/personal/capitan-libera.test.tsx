import { within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import permisosSembrados from '../mocks/permisos.json';
import type { OpSimulado } from '../mocks/servicioOpSimulado';
import type { Permiso } from './servicio';
import { montarMesa, screen } from './utilesPrueba';

/** AC-36.8 en el teléfono del capitán (T-4.46): «Liberar con cargos» aparece y desaparece con el aviso del piso. */
beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
});
afterEach(() => vi.useRealTimers());

const APAGADO = permisosSembrados.capitan as Permiso[];
const ENCENDIDO: Permiso[] = [...APAGADO, 'liberar_con_cargos'];
const BETO_SE_FUE = (o: OpSimulado) => void o.abrirMesa(2, [{ alias: 'Beto', consumo: 48000 }]);
const liberar = () => screen.queryByRole('button', { name: 'Liberar con cargos' });

/** Doña Lupe mueve el interruptor y el servidor avisa al piso. */
function mueve(op: OpSimulado, encendido: boolean) {
  op.cambiarPermisos(encendido ? ENCENDIDO : APAGADO);
  op.linea.avisar();
}

describe('el dueño mueve el permiso con la mesa abierta en el teléfono', () => {
  // @ac AC-36.8
  it('aparece y desaparece con el aviso, sin volver a escribir el PIN', async () => {
    const { op } = await montarMesa(2, BETO_SE_FUE, { rol: 'capitan' });
    expect(liberar()).not.toBeInTheDocument();
    mueve(op, true);
    await vi.waitFor(() => expect(liberar()).toBeInTheDocument());
    mueve(op, false);
    await vi.waitFor(() => expect(liberar()).not.toBeInTheDocument());
    expect(op.cuantas('entrar')).toBe(0); // la misma sesión de principio a fin
  });

  // @ac AC-36.8
  it('encendido, el capitán libera la mesa de Beto', async () => {
    const { op, u } = await montarMesa(2, BETO_SE_FUE, { rol: 'capitan' });
    mueve(op, true);
    await vi.waitFor(() => expect(liberar()).toBeInTheDocument());
    await u.click(liberar()!);
    const hoja = await screen.findByRole('dialog', { name: 'Liberar con cargos' });
    expect(hoja).toHaveTextContent('liberada sin pago verificado');
    await u.click(within(hoja).getByRole('button', { name: 'Liberar con cargos' }));
    await vi.waitFor(() => expect(op.mesas[1]!.estado).toBe('libre'));
  });

  // @ac AC-36.8
  it('apagado con la hoja abierta y sin que llegue el aviso: el toque no libera y dice «Ya no puedes hacer esto.»', async () => {
    const { op, u } = await montarMesa(2, BETO_SE_FUE, { rol: 'capitan', permisos: ENCENDIDO });
    await u.click(liberar()!);
    const hoja = await screen.findByRole('dialog', { name: 'Liberar con cargos' });
    op.cambiarPermisos(APAGADO);
    await u.click(within(hoja).getByRole('button', { name: 'Liberar con cargos' }));
    expect(await screen.findByText('Ya no puedes hacer esto.')).toBeInTheDocument();
    expect(op.cuantas('liberar')).toBe(1);
    expect(op.mesas[1]!.estado).not.toBe('libre');
    expect(liberar()).not.toBeInTheDocument();
  });

  // @ac AC-36.8
  it('apagado con la hoja abierta y el aviso llega antes que el toque: la hoja deja de ofrecerlo', async () => {
    const { op, u } = await montarMesa(2, BETO_SE_FUE, { rol: 'capitan', permisos: ENCENDIDO });
    await u.click(liberar()!);
    await screen.findByRole('dialog', { name: 'Liberar con cargos' });
    mueve(op, false);
    const hoja = await screen.findByRole('dialog', { name: 'Liberar la mesa' });
    expect(hoja).toHaveTextContent('sólo puede liberarla con cargos el dueño o, si lo permite, un capitán.');
    expect(within(hoja).queryByRole('button', { name: /Liberar/ })).not.toBeInTheDocument();
    expect(op.cuantas('liberar')).toBe(0);
  });
});
