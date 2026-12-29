/**
 * El aviso de privacidad de quien atiende, en la pantalla del PIN (T-4.115, AC-49.13 y AC-49.14): el corto llega con los
 * nombres, el completo se pide al tocarlo y con los textos sin publicar no hay nada nuevo.
 */
import { cleanup, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../compartido/http';
import { avanzar, montar, screen } from './utilesPrueba';

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const sinNadie = { sinEntrada: true, esperarMesas: false } as const;
const conAviso = { ...sinNadie, avisoDelEquipo: true } as const;
const nombres = () => screen.findByRole('heading', { name: '¿Quién eres?' });
const enlace = () => screen.queryByRole('button', { name: 'Aviso de privacidad' });
const hoja = () => screen.queryByRole('dialog', { name: 'Aviso de privacidad' });
const DEL_CORTO = /La Ceiba, en Calle Inventada 1: párrafo corto que inventan las pruebas/;
const puntos = () => screen.getByRole('img', { name: /dígitos tecleados/ });

describe('con los textos sin publicar', () => {
  // @ac AC-49.5
  it('la pantalla del PIN no gana ningún enlace ni aviso, ni pide nada más', async () => {
    const { op, u } = await montar(sinNadie);
    await nombres();
    expect(enlace()).not.toBeInTheDocument();
    expect(screen.queryByText(/Texto en revisión/)).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Entrar como Luis Ortega' }));
    expect(enlace()).not.toBeInTheDocument();
    expect(op.cuantas('avisoPersonal')).toBe(0);
  });
});

describe('con los textos publicados', () => {
  // @ac AC-49.13
  it('el aviso corto llega con los nombres, sin otra petición, y se ve en los nombres y en el teclado', async () => {
    const { op, u } = await montar(conAviso);
    await nombres();
    expect(screen.getByRole('button', { name: 'Entrar como Luis Ortega' })).toBeInTheDocument();
    expect(screen.getByText(DEL_CORTO)).toBeInTheDocument();
    expect(screen.getByText('Texto en revisión: todavía no vale.')).toBeInTheDocument();
    expect(enlace()).toBeInTheDocument();
    expect(op.cuantas('personal')).toBe(1);
    expect(op.cuantas('avisoPersonal')).toBe(0);
    // Va después de los nombres: no los empuja.
    const ultimo = screen.getAllByRole('button', { name: /^Entrar como / }).at(-1)!;
    expect(ultimo.compareDocumentPosition(screen.getByText(DEL_CORTO)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await u.click(screen.getByRole('button', { name: 'Entrar como Luis Ortega' }));
    expect(screen.getByText(DEL_CORTO)).toBeInTheDocument();
    expect(enlace()).toBeInTheDocument();
    // Va después del teclado y de «Entrar»: no los empuja.
    const entrar = screen.getByRole('button', { name: 'Entrar' });
    expect(entrar.compareDocumentPosition(screen.getByText(DEL_CORTO)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // @ac AC-49.13
  it('sin versión en revisión no lo dice', async () => {
    await montar({ ...conAviso, avisoEnRevision: false });
    await nombres();
    expect(screen.getByText(DEL_CORTO)).toBeInTheDocument();
    expect(screen.queryByText(/Texto en revisión/)).not.toBeInTheDocument();
  });

  // @ac AC-49.4
  it('«Aviso de privacidad» abre el completo ahí mismo y al cerrar siguen el nombre elegido y el PIN tecleado', async () => {
    const { op, u } = await montar(conAviso);
    await u.click(await screen.findByRole('button', { name: 'Entrar como Luis Ortega' }));
    await u.click(screen.getByRole('button', { name: '1' }));
    await u.click(screen.getByRole('button', { name: '2' }));

    await u.click(enlace()!);
    const dialogo = hoja()!;
    expect(await within(dialogo).findByRole('heading', { name: '1. Primera sección inventada' })).toBeInTheDocument();
    expect(within(dialogo).getByText(/caja@laceiba.example/)).toBeInTheDocument();
    expect(within(dialogo).getByText('Texto en revisión: todavía no vale.')).toBeInTheDocument();
    expect(op.cuantas('avisoPersonal')).toBe(1);

    await u.click(within(dialogo).getByRole('button', { name: 'Cerrar' }));
    await avanzar(1_000);
    expect(hoja()).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Hola, Luis Ortega' })).toBeInTheDocument();
    expect(puntos()).toHaveAccessibleName('2 dígitos tecleados');
  });

  // @ac AC-49.13
  it('con la hoja abierta, un teclado físico no teclea el PIN ni entra', async () => {
    const { op, u } = await montar(conAviso);
    await u.click(await screen.findByRole('button', { name: 'Entrar como Luis Ortega' }));
    await u.keyboard('12');
    await u.click(enlace()!);
    await within(hoja()!).findByRole('heading', { name: '1. Primera sección inventada' });
    await u.keyboard('34');
    await u.keyboard('{Backspace}');
    hoja()!.focus();
    await u.keyboard('{Enter}');
    expect(puntos()).toHaveAccessibleName('2 dígitos tecleados');
    expect(op.cuantas('entrar')).toBe(0);
  });

  // @ac AC-49.13
  it('si el botón que tenía el foco se va, el foco se queda en la hoja y el teclado sigue sin ser el PIN', async () => {
    const { op, u } = await montar(conAviso);
    await u.click(await screen.findByRole('button', { name: 'Entrar como Luis Ortega' }));
    await u.keyboard('123');
    op.fallarSiguiente('avisoPersonal', new ErrorApi(500, 'ERROR_INTERNO', 'Algo falló.'));
    await u.click(enlace()!);
    await u.click(await within(hoja()!).findByRole('button', { name: 'Volver a intentar' }));
    await within(hoja()!).findByRole('heading', { name: '1. Primera sección inventada' });
    expect(hoja()!.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(document.body);
    await u.keyboard('4{Enter}');
    expect(puntos()).toHaveAccessibleName('3 dígitos tecleados');
    expect(op.cuantas('entrar')).toBe(0);
  });

  // @ac AC-49.13
  it('con la hoja abierta tampoco cuenta una tecla que llega desde fuera de ella', async () => {
    const { op, u } = await montar(conAviso);
    await u.click(await screen.findByRole('button', { name: 'Entrar como Luis Ortega' }));
    await u.keyboard('1234');
    await u.click(enlace()!);
    await within(hoja()!).findByRole('heading', { name: '1. Primera sección inventada' });
    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    await u.keyboard('5{Backspace}{Enter}');
    expect(puntos()).toHaveAccessibleName('4 dígitos tecleados');
    expect(op.cuantas('entrar')).toBe(0);
  });

  // @ac AC-49.13
  it('el teclado empieza arriba, y los nombres también al volver', async () => {
    const arriba = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    try {
      const { u } = await montar(conAviso);
      await nombres();
      await u.click(screen.getByRole('button', { name: 'Entrar como Luis Ortega' }));
      expect(arriba).toHaveBeenLastCalledWith(0, 0);
      arriba.mockClear();
      await u.click(screen.getByRole('button', { name: 'Atrás' }));
      expect(arriba).toHaveBeenLastCalledWith(0, 0);
    } finally {
      arriba.mockRestore();
    }
  });

  // @ac AC-49.13
  it('si el completo no llega, lo dice y lo vuelve a pedir solo', async () => {
    const { op, u } = await montar(conAviso);
    await nombres();
    op.fallarSiguiente('avisoPersonal', new ErrorApi(0, 'SIN_CONEXION', 'Sin conexión.'));
    await u.click(enlace()!);
    expect(await within(hoja()!).findByRole('alert')).toHaveTextContent('No pudimos abrir el aviso.');
    await avanzar(8_000);
    expect(await within(hoja()!).findByRole('heading', { name: '1. Primera sección inventada' })).toBeInTheDocument();
    expect(within(hoja()!).queryByRole('alert')).not.toBeInTheDocument();
    expect(op.cuantas('avisoPersonal')).toBe(2);
  });

  // @ac AC-49.13
  it('«Volver a intentar» lo pide al momento, y entrar no espera a ningún aviso', async () => {
    const { op, u } = await montar(conAviso);
    await nombres();
    op.fallarSiguiente('avisoPersonal', new ErrorApi(500, 'ERROR_INTERNO', 'Algo falló.'));
    await u.click(enlace()!);
    await u.click(await within(hoja()!).findByRole('button', { name: 'Volver a intentar' }));
    expect(await within(hoja()!).findByRole('heading', { name: '1. Primera sección inventada' })).toBeInTheDocument();
    await u.click(within(hoja()!).getByRole('button', { name: 'Cerrar' }));
    await avanzar(1_000);
    await u.click(screen.getByRole('button', { name: 'Entrar como Luis Ortega' }));
    for (const d of '1234') await u.click(screen.getByRole('button', { name: d }));
    await u.click(screen.getByRole('button', { name: 'Entrar' }));
    expect(await screen.findByRole('heading', { name: 'Mesas' })).toBeInTheDocument();
    expect(op.cuantas('avisoPersonal')).toBe(2);
  });
});
