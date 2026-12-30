/**
 * T-4.94 · la conexión del servidor con su base murió a mitad de una escritura: nadie sabe si quedó hecha. El servidor contesta
 * 500 `BASE_NO_DISPONIBLE` sin `Retry-After` (`app/core/errores.py`), y ninguna pantalla puede leerlo como «no se hizo».
 *
 * No es un 503 a propósito: para el panel, un 503 es «el servidor no aplicó nada». Los dos controles lo enseñan con las mismas
 * pantallas; si dejan de verlo, lo de arriba no prueba nada.
 */
import { render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { constaQueNo } from '../admin/armazon/bajas';
import PantallaCorreo from '../admin/correo/PantallaCorreo';
import type { ServicioEnlace } from '../admin/correo/servicio';
import { noSeAplico } from '../admin/gestion/mensajes';
import { HojaPin } from '../admin/personal/HojaPersona';
import type { Personal } from '../admin/personal/servicio';
import { useCambio, type ResultadoCambio } from '../comensal/entrada/cambio';
import { claseDeError, esTransitorio } from '../comensal/entrada/errores';
import { iniciarRepeticion, REPETIR_CADA_MS } from '../comensal/entrada/repetirCambio';
import { crearServicioEntrada, type DatosUnirse } from '../comensal/entrada/servicio';
import { clasificarFallo, sinRespuesta } from '../personal/textos';
import { crearCliente, ErrorApi } from './http';

const REVISA = 'Carta tardó demasiado en contestar. Revisa cómo quedó y vuelve a intentarlo.';
const MUCHA_GENTE = 'Estamos atendiendo a muchas personas; inténtalo en un momento.';

function contesta(estado: number, codigo: string, mensaje: string, cabeceras: Record<string, string> = {}): Response {
  const cuerpo = { error: { codigo, mensaje, detalles: {}, request_id: 'r-1' } };
  return new Response(JSON.stringify(cuerpo), { status: estado, headers: { 'Content-Type': 'application/json', ...cabeceras } });
}
/** Lo que manda `manejar_base` cuando la conexión se pierde en una escritura. */
const sinBase = () => contesta(500, 'BASE_NO_DISPONIBLE', REVISA);
/** El control: la base cortó y deshizo. */
const ocupado = () => contesta(503, 'SERVICIO_OCUPADO', MUCHA_GENTE, { 'Retry-After': '2' });

/** El error tal como sale del cliente del panel y del personal. */
async function errorDe(respuesta: () => Response): Promise<ErrorApi> {
  const cliente = crearCliente({ token: () => 't', alNoAutorizado: () => undefined, fetch: async () => respuesta() });
  const error: unknown = await cliente.solicitar('POST', '/x', { cuerpo: {} }).catch((e: unknown) => e);
  if (!(error instanceof ErrorApi)) throw new Error('no falló como un error de la API');
  return error;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('la base murió a mitad de una escritura: el comensal y el personal', () => {
  // @ac AC-40.5
  it('el comensal lo reintenta con la misma clave', async () => {
    const error = await errorDe(sinBase);
    expect(claseDeError(error)).toBe('generico');
    expect(esTransitorio(error)).toBe(true);
    expect(error.reintentarEn).toBeNull();
  });

  // @ac AC-40.5
  it('el personal lee que no se sabe si se aplicó', async () => {
    const error = await errorDe(sinBase);
    expect(sinRespuesta(error)).toBe(true);
    expect(clasificarFallo(error)).toEqual({ tipo: 'error', texto: 'No sabemos si se aplicó. Revisa la mesa antes de repetirlo.' });
  });

  // @ac AC-40.5
  it('«Cambiarme a esta mesa» repite solo el mismo intento, con la misma clave, y no afirma nada', async () => {
    vi.useFakeTimers();
    const claves: (string | null)[] = [];
    vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => {
      claves.push(new Headers(init.headers).get('Idempotency-Key'));
      return sinBase();
    });
    const noDebe = vi.fn();
    const contestada = vi.fn<(r: ResultadoCambio) => void>();
    const entrada = () => ({ codigo_mesa: 'x', alias: 'Ana' }) as unknown as DatosUnirse;
    const { result } = renderHook(() => useCambio({ servicio: crearServicioEntrada(), entrada, veia: () => null, alEntrar: noDebe, alEstarEnOtra: noDebe, alCaminoNormal: noDebe }));

    expect(await result.current.cambiarse()).toEqual({ ok: false, motivo: 'sin_respuesta', reintentarEn: null });
    const { detener } = iniciarRepeticion({
      desde: Date.now(),
      alInstante: false,
      pedidaS: null,
      repetir: result.current.cambiarse,
      alEnviar: () => undefined,
      alContestar: contestada,
      alVencer: noDebe,
    });
    await vi.advanceTimersByTimeAsync(REPETIR_CADA_MS * 1.5);
    detener();
    expect(claves).toHaveLength(2);
    expect(claves[0]).toBeTruthy();
    expect(claves[1]).toBe(claves[0]);
    expect(contestada).not.toHaveBeenCalled();
    expect(noDebe).not.toHaveBeenCalled();
  });
});

describe('la base murió a mitad de una escritura: el panel, que distingue el 503', () => {
  const luis = { id: 'p-1', nombre: 'Luis', rol: 'mesero', activo: true } as unknown as Personal;

  async function cambiarElPin(respuesta: () => Response) {
    const u = userEvent.setup();
    render(<HojaPin persona={luis} alReasignar={async () => Promise.reject(await errorDe(respuesta))} alCerrar={() => undefined} />);
    await u.type(screen.getByLabelText('PIN nuevo (4 a 6 números)'), '4829');
    await u.type(screen.getByLabelText('Repite el PIN nuevo'), '4829');
    await u.click(screen.getByRole('button', { name: 'Cambiar PIN' }));
    return { dice: (await screen.findByRole('alert')).textContent, pin: screen.getByLabelText<HTMLInputElement>('PIN nuevo (4 a 6 números)').value };
  }

  async function aceptarElCorreo(respuesta: () => Response) {
    const u = userEvent.setup();
    const servicio = {
      ver: async () => ({ restaurante: '«La Ceiba»' }),
      aceptar: async () => Promise.reject(await errorDe(respuesta)),
      rechazar: async () => undefined,
    } as unknown as ServicioEnlace;
    render(<PantallaCorreo inicial={`${'a'.repeat(22)}.${'b'.repeat(43)}`} servicio={servicio} />);
    const si = await screen.findByRole('button', { name: 'Sí, avísenme aquí' });
    const despues = Date.now() + 1000; // un toque pegado al cambio de pantalla se ignora
    vi.spyOn(Date, 'now').mockReturnValue(despues);
    await u.click(si);
    return (await screen.findByRole('alert')).textContent;
  }

  // @ac AC-40.5
  it('no da nada por no hecho', async () => {
    const error = await errorDe(sinBase);
    expect(noSeAplico(error)).toBe(false);
    expect(constaQueNo(error)).toBe(false);
    expect(await cambiarElPin(sinBase)).toEqual({ dice: `${REVISA} Vuelve a escribir el PIN.`, pin: '' });
  });

  // @ac AC-40.5
  it('el correo dice que no sabe si quedó', async () => {
    expect(await aceptarElCorreo(sinBase)).toBe('No sabemos si quedó guardado. Toca otra vez.');
  });

  it('control: con un 503, las mismas pantallas sí lo dan por no hecho', async () => {
    const error = await errorDe(ocupado);
    expect(noSeAplico(error)).toBe(true);
    expect(constaQueNo(error)).toBe(true);
    expect(await cambiarElPin(ocupado)).toEqual({ dice: MUCHA_GENTE, pin: '4829' });
  });

  it('control: con un 503, el correo no dice que no sabe', async () => {
    expect(await aceptarElCorreo(ocupado)).toBe(MUCHA_GENTE);
  });
});
