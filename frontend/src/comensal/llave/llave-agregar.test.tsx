import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import qrcode from 'qrcode-generator';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { montarMesa } from '../orden/utilesPrueba';
import { HojaAgregar } from './HojaAgregar';
import { MI_MESA, paginaAbierta } from '../mesa/utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

const avanzar = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

function abrirAgregar() {
  return montarMesa(undefined, { entrada: { modo: 'llave' }, esperarMesa: false });
}

describe('«Agregar a alguien» (AC-42.5)', () => {
  // @ac AC-42.5
  it('con la mesa abierta: QR con el enlace tal cual, cifras agrupadas y cuenta atrás de 2 min; al cerrar se tira todo', async () => {
    const m = await abrirAgregar();
    // Un comensal entra con la llave del personal y abre «Agregar a alguien» desde «Mi mesa».
    m.entrada.darLlave({ cifras: '482913', secreto: 'secreto-de-prueba-aaaaaaaa', cupo: 4 });
    await m.u.click(await screen.findByRole('button', { name: 'Unirme a la mesa 7' }));
    await m.u.type(screen.getByLabelText('Las seis cifras de la entrada'), '482913');
    await m.u.click(screen.getByRole('button', { name: 'Entrar a la mesa' }));
    await m.u.click(await screen.findByRole('button', { name: /^Mi orden/ }));
    await m.u.click(within(await paginaAbierta(MI_MESA)).getByRole('button', { name: 'Agregar a alguien' }));
    const hoja = await screen.findByRole('dialog', { name: 'Agregar a alguien' });
    // Las cifras, de tres en tres, y su lectura para lector de pantalla.
    const cifras = await within(hoja).findByLabelText(/^Cifras:/);
    expect(cifras).toHaveTextContent(/^\d{3} \d{3}$/);
    expect(within(hoja).getByRole('timer')).toHaveTextContent('Vence en 2:00');
    // El QR lleva el enlace: abre Carta con la cámara.
    const qr = await within(hoja).findByRole('img', { name: 'Código QR de la llave' });
    const enlace = 'https://carta.example/m/llave#secreto-de-la-llave-1-aaaaaaaa';
    const esperado = qrcode(0, 'M');
    esperado.addData(enlace, 'Byte');
    esperado.make();
    const n = esperado.getModuleCount();
    let d = '';
    for (let f = 0; f < n; f++) for (let c = 0; c < n; c++) if (esperado.isDark(f, c)) d += `M${c + 4} ${f + 4}h1v1h-1z`;
    expect(qr.querySelector('path')?.getAttribute('d')).toBe(d);
    // La cuenta baja y, al llegar a cero, ofrece otra.
    await avanzar(61_000);
    expect(within(hoja).getByRole('timer')).toHaveTextContent('Vence en 0:59');
    await avanzar(60_000);
    expect(within(hoja).getByText('Esta entrada ya venció.')).toBeInTheDocument();
    expect(within(hoja).queryByRole('img', { name: 'Código QR de la llave' })).toBeNull();
    // Ni las cifras ni el enlace quedaron en ningún almacén del teléfono (AC-42.11).
    const guardado = JSON.stringify({ ...window.localStorage }) + JSON.stringify({ ...window.sessionStorage });
    expect(guardado).not.toContain('secreto-de-la-llave');
    expect(guardado).not.toMatch(/(?<!\d)73190\d(?!\d)/);
  });

  // @ac AC-42.5
  it('vencida, «Dar otra entrada» pide una llave nueva (otras cifras, otro enlace)', async () => {
    const m = await abrirAgregar();
    m.entrada.darLlave({ cifras: '482913', secreto: 'secreto-de-prueba-aaaaaaaa', cupo: 4 });
    await m.u.click(await screen.findByRole('button', { name: 'Unirme a la mesa 7' }));
    await m.u.type(screen.getByLabelText('Las seis cifras de la entrada'), '482913');
    await m.u.click(screen.getByRole('button', { name: 'Entrar a la mesa' }));
    await m.u.click(await screen.findByRole('button', { name: /^Mi orden/ }));
    await m.u.click(within(await paginaAbierta(MI_MESA)).getByRole('button', { name: 'Agregar a alguien' }));
    const hoja = await screen.findByRole('dialog', { name: 'Agregar a alguien' });
    const primeras = (await within(hoja).findByLabelText(/^Cifras:/)).textContent;
    await avanzar(121_000);
    await m.u.click(await within(hoja).findByRole('button', { name: 'Dar otra entrada' }));
    const otras = (await within(hoja).findByLabelText(/^Cifras:/)).textContent;
    expect(otras).not.toBe(primeras);
    expect(m.entrada.llamadas.filter((l) => l.metodo === 'agregar')).toHaveLength(2);
  });
});

describe('cerrar y reabrir la hoja no sustituye la llave (AC-42.5)', () => {
  const llaveNueva = (n: number) => ({ cifras: String(481000 + n), enlace: `https://carta.example/m/llave#secreto-${n}-aaaaaaaaaaaaaaa`, vence_en: new Date(Date.now() + 120_000).toISOString(), cupo: 1, entradas: 0, mesa_numero: 7 });
  const montar = () => {
    let n = 0;
    const agregar = vi.fn(async () => llaveNueva(++n));
    const alto = <T,>(abierta: boolean) => <HojaAgregar abierta={abierta} onCerrar={() => undefined} servicio={{ agregar }} /> as T;
    const vista = render(alto(true));
    return { agregar, vista, abrir: (a: boolean) => vista.rerender(alto(a)) };
  };

  // @ac AC-42.5
  it('cerrar y reabrir a los 5 s enseña las mismas cifras con su cuenta y llama a «agregar» una sola vez', async () => {
    const { agregar, abrir } = montar();
    const primeras = (await screen.findByLabelText(/^Cifras:/)).textContent;
    await avanzar(1000);
    abrir(false);
    await avanzar(5000);
    abrir(true);
    expect((await screen.findByLabelText(/^Cifras:/)).textContent).toBe(primeras);
    expect(agregar).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('timer')).toHaveTextContent(/Vence en 1:5\d/);
  });

  // @ac AC-42.5
  it('reabrir con la llave vencida pide otra', async () => {
    const { agregar, abrir } = montar();
    const primeras = (await screen.findByLabelText(/^Cifras:/)).textContent;
    abrir(false);
    await avanzar(121_000);
    abrir(true);
    await vi.waitFor(() => expect(agregar).toHaveBeenCalledTimes(2));
    expect((await screen.findByLabelText(/^Cifras:/)).textContent).not.toBe(primeras);
  });

  // @ac AC-42.5
  it('«Dar otra» sí sustituye la llave que está en pantalla', async () => {
    const { agregar } = montar();
    const primeras = (await screen.findByLabelText(/^Cifras:/)).textContent;
    const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await u.click(screen.getByRole('button', { name: 'Dar otra' }));
    await vi.waitFor(() => expect(agregar).toHaveBeenCalledTimes(2));
    expect((await screen.findByLabelText(/^Cifras:/)).textContent).not.toBe(primeras);
  });

  // @ac AC-42.5
  it('si la hoja se cierra con la petición en vuelo, la llave que llega se enseña al reabrir y no se pide otra', async () => {
    let soltar!: (l: ReturnType<typeof llaveNueva>) => void;
    const agregar = vi.fn(() => new Promise<ReturnType<typeof llaveNueva>>((r) => (soltar = r)));
    const hoja = (abierta: boolean) => <HojaAgregar abierta={abierta} onCerrar={() => undefined} servicio={{ agregar }} />;
    const vista = render(hoja(true));
    vista.rerender(hoja(false));
    await act(async () => soltar(llaveNueva(1)));
    vista.rerender(hoja(true));
    expect((await screen.findByLabelText(/^Cifras:/)).textContent).toContain('481');
    expect(agregar).toHaveBeenCalledTimes(1);
  });
});

describe('«Agregar a alguien»: errores', () => {
  const montarHoja = (servicio: Parameters<typeof HojaAgregar>[0]['servicio'], extra: Partial<Parameters<typeof HojaAgregar>[0]> = {}) => {
    const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const vista = render(<HojaAgregar abierta onCerrar={() => undefined} servicio={servicio} {...extra} />);
    return { u, vista };
  };
  const conError = (e: ReturnType<typeof errorSimulado>) => ({ agregar: () => Promise.reject(e) });

  // @ac AC-42.5
  it('429 con Retry-After dice cuánto esperar y deja reintentar', async () => {
    montarHoja(conError(errorSimulado(429, 'DEMASIADAS_PETICIONES', 'Espera.', 7)));
    expect(await screen.findByRole('alert')).toHaveTextContent('Espera 7 s');
    expect(screen.getByRole('button', { name: 'Intentar de nuevo' })).toBeInTheDocument();
  });

  // @ac AC-42.5
  it('409 CUENTA_CERRADA y 409 ENTRADA_CERRADA se explican, sin «Algo salió mal»', async () => {
    const a = montarHoja(conError(errorSimulado(409, 'CUENTA_CERRADA', 'x')));
    expect(await screen.findByRole('alert')).toHaveTextContent('La cuenta de la mesa ya se cerró');
    a.vista.unmount();
    montarHoja(conError(errorSimulado(409, 'ENTRADA_CERRADA', 'x')));
    expect(await screen.findByRole('alert')).toHaveTextContent('La entrada a esta mesa está cerrada; tu mesero puede dar la entrada.');
  });

  // @ac AC-42.5
  it('403 FUERA_DE_LA_MESA y 410 avisan a la mesa en vez de pintar un error', async () => {
    const fuera = vi.fn();
    montarHoja(conError(errorSimulado(403, 'FUERA_DE_LA_MESA', 'x')), { alSalirDeLaMesa: fuera });
    await vi.waitFor(() => expect(fuera).toHaveBeenCalledTimes(1));
    const cerrada = vi.fn();
    montarHoja(conError(errorSimulado(410, 'SESION_CERRADA', 'x')), { alCerrarse: cerrada });
    await vi.waitFor(() => expect(cerrada).toHaveBeenCalledTimes(1));
  });
});
