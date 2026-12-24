import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import AreaOperador from '../Area';
import { validador } from '../gestion/utilesContrato';
import PantallaCorreo from './PantallaCorreo';
import type { ServicioEnlace } from './servicio';

// De mitades: nada con forma de credencial entera en el repositorio.
const PASE = `${'a'.repeat(22)}.${'b'.repeat(43)}`;
const OTRO_PASE = `${'c'.repeat(22)}.${'d'.repeat(43)}`;
const fallo = (estado: number, codigo: string) => new ErrorApi(estado, codigo, 'No encontramos lo que buscas.');

function servicio(cambios: Partial<Record<keyof ServicioEnlace, unknown>> = {}) {
  const s = {
    ver: vi.fn(async () => ({ restaurante: '«La Ceiba»' as string | null })),
    aceptar: vi.fn(async () => undefined),
    rechazar: vi.fn(async () => undefined),
    ...cambios,
  };
  return s as typeof s & ServicioEnlace;
}
/** El botón que aparece donde se tocó otro ignora un toque pegado: aquí el tiempo pasa. */
const pasarElTiempo = () => {
  const base = Date.now() + 1000;
  vi.spyOn(Date, 'now').mockReturnValue(base);
};
async function montar(s = servicio(), pase: string | null = PASE) {
  const u = userEvent.setup();
  render(<PantallaCorreo inicial={pase} servicio={s} />);
  await waitFor(() => expect(screen.getByRole('heading')).toHaveFocus());
  pasarElTiempo();
  return { s, u };
}
const titulo = () => screen.getByRole('heading').textContent;
const si = () => screen.getByRole('button', { name: 'Sí, avísenme aquí' });
const no = () => screen.getByRole('button', { name: 'No es para mí' });

afterEach(() => vi.restoreAllMocks());

describe('la página del enlace de un correo (US-45)', () => {
  // @ac AC-45.3
  it('dice qué restaurante quiere avisar y no comprueba nada hasta el botón', async () => {
    const { s, u } = await montar();
    expect(titulo()).toBe('¿Te avisamos aquí?');
    expect(screen.getByText('El restaurante «La Ceiba» quiere que sus avisos lleguen a este correo.')).toBeInTheDocument();
    expect(s.ver).toHaveBeenCalledWith(PASE, expect.anything());
    expect(s.aceptar).not.toHaveBeenCalled();
    expect(s.rechazar).not.toHaveBeenCalled();
    await u.click(si());
    expect(s.aceptar).toHaveBeenCalledTimes(1);
    expect(titulo()).toBe('Listo');
    expect(screen.getByRole('heading')).toHaveFocus();
    expect(screen.queryByRole('button')).toBeNull();
  });

  // @ac AC-45.4
  it('«No es para mí» lo dice y cierra', async () => {
    const { s, u } = await montar();
    await u.click(no());
    expect(s.rechazar).toHaveBeenCalledTimes(1);
    expect(s.aceptar).not.toHaveBeenCalled();
    expect(titulo()).toBe('Entendido');
  });

  // @ac AC-45.4
  // @ac AC-45.5
  it('uno que ya no sirve lo dice, y todavía deja decir que no', async () => {
    const { s, u } = await montar(servicio({ ver: vi.fn(async () => ({ restaurante: null })) }));
    expect(titulo()).toBe('Este enlace ya no sirve');
    expect(screen.queryByRole('button', { name: 'Sí, avísenme aquí' })).toBeNull();
    await u.click(no());
    expect(s.rechazar).toHaveBeenCalledTimes(1);
    expect(titulo()).toBe('Entendido');
  });

  // @ac AC-45.5
  it('si deja de servir mientras la leía, lo dice; el mismo doble toque no dice que no', async () => {
    const { s, u } = await montar(servicio({ aceptar: vi.fn(async () => Promise.reject(fallo(409, 'ENLACE_YA_NO_SIRVE'))) }));
    await u.click(si());
    expect(titulo()).toBe('Este enlace ya no sirve');
    await u.click(no()); // `Date.now` sigue parado: el toque llega pegado al anterior
    expect(s.rechazar).not.toHaveBeenCalled();
    vi.mocked(Date.now).mockReturnValue(Date.now() + 700);
    await u.click(no());
    expect(s.rechazar).toHaveBeenCalledTimes(1);
  });

  it('uno que no existe dice lo mismo y no ofrece nada', async () => {
    await montar(servicio({ ver: vi.fn(async () => Promise.reject(fallo(404, 'RECURSO_NO_ENCONTRADO'))) }));
    expect(titulo()).toBe('Este enlace ya no sirve');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('al recargar ya no hay pase: pide abrir otra vez el enlace, sin llamar a nadie', async () => {
    const { s } = await montar(servicio(), null);
    expect(titulo()).toBe('Abre otra vez el enlace');
    expect(s.ver).not.toHaveBeenCalled();
  });

  it('si no se pudo abrir, se puede volver a intentar', async () => {
    const ver = vi.fn().mockRejectedValueOnce(new ErrorApi(0, 'SIN_RED', 'No pudimos conectar con Carta.')).mockResolvedValue({ restaurante: '«La Ceiba»' });
    const { u } = await montar(servicio({ ver }));
    expect(titulo()).toBe('No pudimos abrir tu enlace');
    await u.click(screen.getByRole('button', { name: 'Volver a intentar' }));
    await waitFor(() => expect(titulo()).toBe('¿Te avisamos aquí?'));
  });

  it.each([
    [0, 'SIN_RED', 'No sabemos si quedó guardado. Toca otra vez.'],
    [500, 'ERROR_INTERNO', 'No sabemos si quedó guardado. Toca otra vez.'],
    [503, 'SERVICIO_OCUPADO', 'No encontramos lo que buscas.'],
  ])('un %i al contestar no dice que no se guardó, y repetir vale', async (estado, codigo, texto) => {
    const aceptar = vi.fn().mockRejectedValueOnce(fallo(estado, codigo)).mockResolvedValue(undefined);
    const { u } = await montar(servicio({ aceptar }));
    await u.click(si());
    expect(screen.getByRole('alert')).toHaveTextContent(texto);
    await u.click(si());
    expect(titulo()).toBe('Listo');
  });

  it('dos toques seguidos son una petición, y el foco no se pierde', async () => {
    let soltar = () => {};
    const { s, u } = await montar(servicio({ aceptar: vi.fn(() => new Promise<void>((listo) => (soltar = listo))) }));
    await u.click(si());
    await u.click(si());
    await u.click(no());
    expect(s.aceptar).toHaveBeenCalledTimes(1);
    expect(s.rechazar).not.toHaveBeenCalled();
    await act(async () => soltar());
    expect(titulo()).toBe('Listo');
  });
});

describe('el pase y la barra', () => {
  let llamadas: { url: string; cabeceras: Record<string, string>; cuerpo: unknown }[];
  beforeEach(() => {
    llamadas = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: URL, init: RequestInit) => {
        llamadas.push({ url: String(url), cabeceras: init.headers as Record<string, string>, cuerpo: JSON.parse(String(init.body)) });
        return new Response(JSON.stringify({ restaurante: '«La Ceiba»' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }),
    );
    window.history.replaceState(null, '', `/admin/correo#${PASE}`);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    window.history.replaceState(null, '', '/');
  });

  // @ac AC-45.27
  it('sale de la barra antes de pintar la página y viaja sólo en el cuerpo, sin sesión', async () => {
    const guardado = vi.spyOn(Storage.prototype, 'setItem');
    const fabrica = vi.fn(async () => Promise.reject(new Error('aquí no se entra con cuenta')));
    render(
      <StrictMode>
        <BrowserRouter>
          <Routes>
            <Route path="/admin/*" element={<AreaOperador fabrica={fabrica} />} />
          </Routes>
        </BrowserRouter>
      </StrictMode>,
    );
    expect(window.location.href).not.toContain('#'); // ya en el primer pintado, con la página todavía bajando
    expect(await screen.findByRole('button', { name: 'Sí, avísenme aquí' })).toBeInTheDocument();
    expect(fabrica).not.toHaveBeenCalled();
    const [{ url, cabeceras, cuerpo }] = llamadas as [(typeof llamadas)[number]];
    expect(new URL(url).pathname).toBe('/api/v1/admin/correo/ver');
    expect(url).not.toContain(PASE);
    expect(cabeceras).not.toHaveProperty('Authorization');
    expect(cuerpo).toStrictEqual({ pase: PASE });
    expect(validador('PaseDelEnlace')(cuerpo)).toEqual({ valido: true, errores: '[]' });
    expect(new Set(llamadas.map((l) => new URL(l.url).pathname))).toEqual(new Set(['/api/v1/admin/correo/ver']));
    expect(guardado).not.toHaveBeenCalled();
    expect(document.body.innerHTML).not.toContain(PASE);

    // Otro enlace en la misma pestaña: el navegador no recarga.
    window.history.replaceState(null, '', `/admin/correo#${OTRO_PASE}`);
    await act(async () => void window.dispatchEvent(new HashChangeEvent('hashchange')));
    await waitFor(() => expect(llamadas.at(-1)!.cuerpo).toStrictEqual({ pase: OTRO_PASE }));
    expect(window.location.href).not.toContain('#');
  });
});
