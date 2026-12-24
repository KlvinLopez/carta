import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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
  // @ac AC-43.20
  it.each([
    ['sin BarcodeDetector (Safari de iPhone)', () => vi.stubGlobal('BarcodeDetector', undefined)],
    ['sin getUserMedia', () => Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined })],
  ])('%s: no hay botón de cámara, dice por qué y el campo del código está', async (_caso, quitar) => {
    camara();
    quitar();
    const { u } = montarAparatos();
    await abrirHoja(u);
    expect(screen.queryByRole('button', { name: /cámara/i })).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Este navegador no lee códigos con la cámara. Escribe el código que ves en el aparato.',
    );
    expect(screen.getByLabelText('Código del aparato')).toBeVisible();
    expect(screen.getByLabelText('Código del aparato')).toBeEnabled();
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

  // @ac AC-43.20
  it.each([
    ['NotAllowedError', 'El navegador tiene bloqueada la cámara. Permítela en los ajustes del sitio o escribe el código que ves en el aparato.'],
    ['SecurityError', 'El navegador tiene bloqueada la cámara. Permítela en los ajustes del sitio o escribe el código que ves en el aparato.'],
    ['NotFoundError', 'No encontramos una cámara en este equipo. Escribe el código que ves en el aparato.'],
    ['OverconstrainedError', 'No encontramos una cámara en este equipo. Escribe el código que ves en el aparato.'],
    ['NotReadableError', 'Otra aplicación está usando la cámara. Ciérrala y vuelve a intentar.'],
    ['AbortError', 'No pudimos abrir la cámara. Escribe el código que ves en el aparato.'],
  ])('si la cámara falla con %s dice por qué y deja escribir el código', async (nombre, texto) => {
    const c = camara();
    c.getUserMedia.mockRejectedValueOnce(new DOMException('no', nombre));
    const { u } = montarAparatos();
    await abrirHoja(u);
    await u.click(escanear());
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(texto));
    expect(escanear()).toBeInTheDocument();
    expect(screen.getByLabelText('Código del aparato')).toBeVisible();
    await u.type(screen.getByLabelText('Código del aparato'), 'K7QM');
    expect(screen.getByLabelText('Código del aparato')).toHaveValue('K7QM');
  });

  // @ac AC-43.20
  it('si el detector no se puede crear con la cámara abierta, lo dice y apaga la cámara', async () => {
    const c = camara();
    vi.stubGlobal(
      'BarcodeDetector',
      class {
        constructor() {
          throw new TypeError('formato no admitido');
        }
      },
    );
    const { u } = montarAparatos();
    await abrirHoja(u);
    await u.click(escanear());
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('No pudimos abrir la cámara.'));
    expect(c.parar).toHaveBeenCalled();
  });

  // Android sin el servicio de lectura: `BarcodeDetector` existe y cada `detect` rechaza. Antes, cámara encendida y silencio.
  // @ac AC-43.20
  it('si el detector nunca puede leer (NotSupportedError), dice que no hay lector y apaga la cámara', async () => {
    const c = camara();
    const detectar = vi.fn(async (): Promise<{ rawValue: string }[]> => {
      throw new DOMException('no', 'NotSupportedError');
    });
    c.leyendo(detectar);
    const { u } = montarAparatos();
    await abrirHoja(u);
    await u.click(escanear());
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Este navegador no lee códigos con la cámara.'));
    expect(c.parar).toHaveBeenCalled();
    expect(escanear()).toBeInTheDocument();
    expect(detectar).toHaveBeenCalledTimes(1);
  });

  it('un cuadro que no se pudo leer no es un fallo: sigue leyendo', async () => {
    const c = camara();
    const lecturas = [async () => Promise.reject(new DOMException('no', 'InvalidStateError')), async () => [{ rawValue: 'K7QM-3XRA' }]];
    c.leyendo(() => lecturas.shift()!());
    const { u } = montarAparatos();
    await abrirHoja(u);
    await u.click(escanear());
    await waitFor(() => expect(screen.getByLabelText('Código del aparato')).toHaveValue('K7QM-3XRA'), { timeout: 3000 });
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  // Muchos lectores de pantalla no anuncian una región que nace ya con su texto.
  // @ac AC-43.20
  it('la región que dice el motivo ya está, vacía, antes de que haya motivo: sólo cambia su texto', async () => {
    const c = camara();
    c.getUserMedia.mockRejectedValueOnce(new DOMException('no', 'NotAllowedError'));
    const { u } = montarAparatos();
    await abrirHoja(u);
    const region = screen.getByRole('status');
    expect(region).toBeEmptyDOMElement();
    await u.click(escanear());
    await waitFor(() => expect(region).toHaveTextContent('tiene bloqueada la cámara'));
    expect(screen.getByRole('status')).toBe(region);
  });

  // `base.css` pone `video { display: block }`, que gana al atributo `hidden`: se veía una caja negra con la cámara
  // apagada, encima del motivo. jsdom no carga las hojas, así que se mira la regla.
  it('con la cámara apagada el video no se ve: su clase respeta `hidden`', async () => {
    camara();
    const { u } = montarAparatos();
    await abrirHoja(u);
    const video = screen.getByLabelText('Cámara para leer el código QR');
    expect(video).toHaveAttribute('hidden');
    const css = readFileSync(resolve(process.cwd(), 'src/admin/gestion/Gestion.module.css'), 'utf8');
    expect(css).toMatch(/\.video\[hidden\]\s*\{\s*display:\s*none;?\s*\}/);
  });

  // @ac AC-43.20
  it('al volver a intentar, el motivo de antes se quita', async () => {
    const c = camara(true);
    const { u } = montarAparatos();
    await abrirHoja(u);
    c.getUserMedia.mockRejectedValueOnce(new DOMException('no', 'NotAllowedError'));
    await u.click(escanear());
    await screen.findByText(/tiene bloqueada la cámara/);
    await u.click(escanear());
    expect(screen.queryByText(/tiene bloqueada la cámara/)).toBeNull();
    c.abrir();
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
