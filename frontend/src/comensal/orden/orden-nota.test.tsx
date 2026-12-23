/**
 * Quién lee la nota para la cocina (T-4.65, B27): la frase va con cada campo donde se escribe, antes y después de unirse, y no
 * sale donde la nota sólo se lee.
 */
import { screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA } from '../../mocks/servicioEntradaSimulado';
import { PLATILLO_A, PLATILLO_B } from '../../mocks/servicioOrdenSimulado';
import { abrirMiOrden, montarMesa } from './utilesPrueba';

const FRASE = 'La leen tu mesa y el personal.';
const RUTA_A = `/m/${CODIGO_SEMILLA}/platillo/${PLATILLO_A}`;

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

/** Cada campo de nota se describe con la frase por un id que existe, es único y está en su propio platillo. */
function comprobarCampos(zona: HTMLElement, cuantos: number) {
  const campos = within(zona).getAllByRole('textbox', { name: 'Nota para la cocina' });
  expect(campos).toHaveLength(cuantos);
  const ids = campos.map((campo) => {
    expect(campo).toHaveAccessibleDescription(FRASE);
    const id = campo.getAttribute('aria-describedby')!;
    expect(document.querySelectorAll(`[id="${id}"]`)).toHaveLength(1);
    const frase = document.getElementById(id)!;
    expect(campo.closest('li')).toContainElement(frase);
    // Debajo del campo, que así no cambia de lugar; y sólo texto: nada que tocar ni que cerrar.
    expect(campo.compareDocumentPosition(frase) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(frase.children).toHaveLength(0);
    return id;
  });
  expect(new Set(ids).size).toBe(cuantos);
  expect(within(zona).getAllByText(FRASE)).toHaveLength(cuantos);
}

describe('la nota para la cocina dice quién la lee', () => {
  // @ac AC-10.5
  it('en la mesa, cada campo de la hoja lleva la frase con su propio id', async () => {
    const { u, orden } = await montarMesa(`/m/${CODIGO_SEMILLA}/menu`);
    await orden.servicio.agregar(PLATILLO_A, 1, null);
    await orden.servicio.agregar(PLATILLO_B, 1, null);
    const hoja = await abrirMiOrden(u);
    await within(hoja).findByRole('group', { name: /Cantidad de Guacamole/ });
    comprobarCampos(hoja, 2);
  });

  // @ac AC-10.5
  it('antes de unirse a la mesa, lo que se arma en el teléfono también la lleva', async () => {
    const { u, orden, entrada } = await montarMesa(RUTA_A, { entrada: { modo: 'llave' }, esperarMesa: false });
    await u.click(await screen.findByRole('button', { name: /^Agregar a mi orden/ }));
    await screen.findByText('Agregado a tu orden');
    await u.click(screen.getByRole('button', { name: 'Ver mi orden' }));
    const hoja = await screen.findByRole('dialog', { name: 'Mi orden' });
    // Sin unirse: el botón principal es «Unirme» y nada salió al servidor.
    expect(within(hoja).getByRole('button', { name: 'Unirme a la mesa' })).toBeInTheDocument();
    expect(orden.llamadas).toHaveLength(0);
    expect(entrada.llamadas.filter((l) => l.metodo === 'unirse')).toHaveLength(0);
    comprobarCampos(hoja, 1);
  });

  // @ac AC-10.5
  it('donde la nota sólo se lee (ya confirmada, o la orden de otra persona) la frase no sale', async () => {
    const { u, orden, entrada } = await montarMesa(`/m/${CODIGO_SEMILLA}/menu`, { entrada: { ocupados: 1 } });
    await orden.servicio.agregar(PLATILLO_A, 1, 'soy alérgica al limón');
    const hoja = await abrirMiOrden(u);
    await u.click(await within(hoja).findByRole('button', { name: 'Confirmar mi orden' }));
    await within(hoja).findByRole('button', { name: 'Deshacer confirmación' });
    const otro = entrada.miembros()[0]!;
    entrada.fijarMiembro(otro.id, { estado: 'armando', items: [{ platillo_id: PLATILLO_B, nombre: 'Flan napolitano', cantidad: 1, notas: 'Sin caramelo' }] });
    await u.click(within(hoja).getByRole('button', { name: `Ver la orden de ${otro.alias}` }));
    await within(hoja).findByText(/Sin caramelo/);
    expect(within(hoja).getByText(/soy alérgica al limón/)).toBeInTheDocument();
    expect(within(hoja).queryByText(FRASE, { exact: false })).toBeNull();
  });
});
