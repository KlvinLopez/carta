import { screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { montarAparatos } from './utilesAparatos';

const original = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
const abrirHoja = async (u: ReturnType<typeof montarAparatos>['u']) => {
  await screen.findByRole('heading', { name: 'Tablet de la barra' });
  await u.click(screen.getByRole('button', { name: 'Autorizar un aparato' }));
  await screen.findByRole('dialog', { name: 'Autorizar un aparato' });
};
const escanear = () => screen.getByRole('button', { name: 'Escanear el QR con la cámara' });

/** Cámara falsa: `getUserMedia` puede quedar pendiente hasta que la prueba lo resuelva. */
function camara(diferida = false) {
  const parar = vi.fn();
  const flujo = { getTracks: () => [{ stop: parar }] } as unknown as MediaStream;
  let abrir: (f: MediaStream) => void = () => undefined;
  const getUserMedia = vi.fn(() => (diferida ? new Promise<MediaStream>((r) => (abrir = r)) : Promise.resolve(flujo)));
  const construido = vi.fn();
  let leer: () => Promise<{ rawValue: string }[]> = async () => [];
  class Detector {
    constructor() {
      construido();
    }
    detect() {
      return leer();
    }
  }
  vi.stubGlobal('BarcodeDetector', Detector);
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
  return { parar, getUserMedia, construido, abrir: () => abrir(flujo), leyendo: (f: typeof leer) => (leer = f) };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-13T12:00:00Z') });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (original) Object.defineProperty(navigator, 'mediaDevices', original);
  else Reflect.deleteProperty(navigator, 'mediaDevices');
});

describe('cámara para el QR', () => {
  it('sin BarcodeDetector no hay botón de cámara, aunque getUserMedia exista', async () => {
    camara();
    vi.stubGlobal('BarcodeDetector', undefined);
    const { u } = montarAparatos();
    await abrirHoja(u);
    expect(screen.queryByRole('button', { name: /cámara/i })).toBeNull();
  });

  it('lee el QR, rellena el código y apaga la cámara; un QR que no es un código se ignora y sigue leyendo', async () => {
    const c = camara();
    const { u } = montarAparatos();
    await abrirHoja(u);
    const lecturas = [[{ rawValue: 'https://x.mx/staff/la-ceiba?c=k7qm3xra' }], [{ rawValue: 'K7QM-3XRA' }]];
    c.leyendo(async () => lecturas.shift() ?? []);
    await u.click(escanear());
    await waitFor(() => expect(screen.getByLabelText('Código del aparato')).toHaveValue('K7QM-3XRA'), { timeout: 3000 });
    expect(c.parar).toHaveBeenCalled();
    expect(escanear()).toBeInTheDocument();
  });

  it('sin permiso avisa y deja escribir el código', async () => {
    const c = camara();
    c.getUserMedia.mockRejectedValueOnce(new DOMException('no', 'NotAllowedError'));
    const { u } = montarAparatos();
    await abrirHoja(u);
    await u.click(escanear());
    expect(await screen.findByText(/No pudimos abrir la cámara/)).toBeInTheDocument();
    expect(escanear()).toBeInTheDocument();
  });

  it('cerrar la hoja antes de que el navegador abra la cámara: al abrir se apaga y no se construye el detector', async () => {
    const c = camara(true);
    const { u } = montarAparatos();
    await abrirHoja(u);
    await u.click(screen.getByRole('button', { name: 'Escanear el QR con la cámara' }));
    await u.click(screen.getByRole('button', { name: 'Cancelar' }));
    c.abrir();
    await waitFor(() => expect(c.parar).toHaveBeenCalledTimes(1));
    expect(c.construido).not.toHaveBeenCalled();
  });

  it('«Apagar la cámara» antes de que abra: se apaga al abrir y el botón vuelve a «Escanear…»', async () => {
    const c = camara(true);
    const { u } = montarAparatos();
    await abrirHoja(u);
    await u.click(escanear());
    await u.click(screen.getByRole('button', { name: 'Apagar la cámara' }));
    expect(escanear()).toBeInTheDocument();
    c.abrir();
    await waitFor(() => expect(c.parar).toHaveBeenCalledTimes(1));
    expect(c.construido).not.toHaveBeenCalled();
  });

  it('ocultar la página con la cámara encendida (aun sin abrir) la apaga y vuelve «Escanear…»', async () => {
    const c = camara(true);
    const { u } = montarAparatos();
    await abrirHoja(u);
    await u.click(escanear());
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() => expect(escanear()).toBeInTheDocument());
    c.abrir();
    await waitFor(() => expect(c.parar).toHaveBeenCalledTimes(1));
    expect(c.construido).not.toHaveBeenCalled();
  });

  it('con la cámara leyendo, apagar y después un detect con código: no se rellena nada', async () => {
    const c = camara();
    let soltar: (v: { rawValue: string }[]) => void = () => undefined;
    c.leyendo(() => new Promise((r) => (soltar = r)));
    const { u } = montarAparatos();
    await abrirHoja(u);
    await u.click(escanear());
    await waitFor(() => expect(c.construido).toHaveBeenCalled());
    await u.click(screen.getByRole('button', { name: 'Apagar la cámara' }));
    soltar([{ rawValue: 'K7QM-3XRA' }]);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByLabelText('Código del aparato')).toHaveValue('');
  });

  it('dos toques seguidos no dejan dos flujos vivos', async () => {
    const c = camara();
    const { u } = montarAparatos();
    await abrirHoja(u);
    const boton = escanear();
    await u.dblClick(boton);
    expect(c.getUserMedia).toHaveBeenCalledTimes(1);
  });
});
