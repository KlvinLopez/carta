import { afterEach, describe, expect, it, vi } from 'vitest';

import { iniciarLectura } from './camara';

const original = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
afterEach(() => {
  vi.unstubAllGlobals();
  if (original) Object.defineProperty(navigator, 'mediaDevices', original);
  else Reflect.deleteProperty(navigator, 'mediaDevices');
});

describe('iniciarLectura', () => {
  it('si el permiso se niega después de detener(), no se llama a alFallar ni a alLeer', async () => {
    let negar: (e: unknown) => void = () => undefined;
    const getUserMedia = vi.fn(() => new Promise<MediaStream>((_, rechazar) => (negar = rechazar)));
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    const alLeer = vi.fn();
    const alFallar = vi.fn();
    const lectura = iniciarLectura(document.createElement('video'), alLeer, alFallar);
    lectura.detener();
    negar(new DOMException('no', 'NotAllowedError'));
    await new Promise((r) => setTimeout(r, 10));
    expect(alFallar).not.toHaveBeenCalled();
    expect(alLeer).not.toHaveBeenCalled();
  });

  it('sin detener(), un permiso negado sí llama a alFallar una vez', async () => {
    const getUserMedia = vi.fn(() => Promise.reject(new DOMException('no', 'NotAllowedError')));
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    const alFallar = vi.fn();
    iniciarLectura(document.createElement('video'), vi.fn(), alFallar);
    await new Promise((r) => setTimeout(r, 10));
    expect(alFallar).toHaveBeenCalledTimes(1);
    expect(alFallar).toHaveBeenCalledWith('denegado');
  });
});
