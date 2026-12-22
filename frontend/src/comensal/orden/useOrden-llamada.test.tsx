import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { crearAlmacenOrden } from './almacenOrden';
import type { ServicioOrden } from './servicioOrden';
import { diferido } from './utilesPrueba';
import { useOrden } from './useOrden';

const guardadas = () => Object.entries({ ...window.sessionStorage }).filter(([k]) => k.startsWith('carta:llamada:'));

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

/** El hook solo, con `llamarMesero` retenido: cada llamada se resuelve o se rechaza a mano. */
function montar(sesion = 'A') {
  const llamadas: { clave: string; d: ReturnType<typeof diferido<unknown>> }[] = [];
  const servicio = {
    llamarMesero: (clave: string) => {
      const d = diferido<unknown>();
      llamadas.push({ clave, d });
      return d.promesa;
    },
  } as unknown as ServicioOrden;
  const almacen = crearAlmacenOrden();
  const vista = renderHook((p: { sesionId: string }) => useOrden({ sesionId: p.sesionId, estado: null, servicio, almacen }), { initialProps: { sesionId: sesion } });
  const tocar = () => {
    let respuesta!: Promise<boolean>;
    act(() => void (respuesta = vista.result.current.llamarMesero()));
    return respuesta;
  };
  return { llamadas, tocar, ...vista };
}

describe('la llamada y el cambio de sesión (AC-12.3)', () => {
  // @ac AC-12.3
  it.each([
    ['sale bien', (d: ReturnType<typeof diferido<unknown>>) => d.resolver({})],
    ['dice que ya se llamó', (d: ReturnType<typeof diferido<unknown>>) => d.rechazar(new ErrorApi(429, 'LLAMADA_RECIENTE', 'x', {}, null, 120))],
    ['falla', (d: ReturnType<typeof diferido<unknown>>) => d.rechazar(new ErrorApi(0, 'SIN_RED', 'x'))],
  ])('una llamada de la sesión anterior que %s no toca la de ahora', async (_caso, responder) => {
    const { llamadas, tocar, rerender, result } = montar('A');
    const respuesta = tocar();
    rerender({ sesionId: 'B' });
    await act(async () => {
      responder(llamadas[0]!.d);
      await respuesta;
    });
    expect(result.current.segundosDeLlamada).toBe(0);
    expect(result.current.aviso).toBeNull();
    expect(guardadas()).toEqual([]);
  });

  // @ac AC-12.3
  it('en otra sesión un toque es otra llamada, con su propia clave', async () => {
    const { llamadas, tocar, rerender } = montar('A');
    const primera = tocar();
    await act(async () => {
      llamadas[0]!.d.rechazar(new ErrorApi(0, 'SIN_RED', 'x'));
      await primera;
    });
    rerender({ sesionId: 'B' });
    void tocar();
    expect(llamadas[1]!.clave).not.toBe(llamadas[0]!.clave);
  });

  // @ac AC-12.3
  it.each(['Infinity', String(Date.now() + 3_780_000), 'no es un número'])('una cuenta guardada imposible (%s) se descarta', async (guardado) => {
    window.sessionStorage.setItem('carta:llamada:v1:A', guardado);
    const { result } = montar('A');
    await act(async () => void (await Promise.resolve()));
    expect(result.current.segundosDeLlamada).toBe(0);
    if (guardado !== 'no es un número') expect(guardadas()).toEqual([]);
  });
});
