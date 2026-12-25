import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../compartido/http';
import { DESTINO, navegadorDeAvisos, UA } from '../mocks/navegadorDeAvisos';
import { huellaDeCuenta, leerMarca, ponerMarca, quitarEsteTelefono, revisarEsteTelefono } from './esteTelefono';
import type { ServicioAvisos } from './servicio';

let navegador: ReturnType<typeof navegadorDeAvisos>;
beforeEach(() => localStorage.clear());
afterEach(() => navegador?.quitar());

const caido = new ErrorApi(503, 'SERVICIO_OCUPADO', 'ocupado');

function servidor({ mio = true, deAlguien = true } = {}) {
  const servicio = {
    este: vi.fn(async (_d: string) => ({ conectado: mio, telefono_id: mio ? 't1' : null })),
    salir: vi.fn(async (_d: string) => undefined),
  };
  const sinSesion = { sigo: vi.fn(async (_d: string) => ({ conectado: deAlguien })) };
  const revisar = (correo = 'ana@ejemplo.test') => revisarEsteTelefono(correo, servicio as unknown as ServicioAvisos, sinSesion);
  return { servicio, sinSesion, revisar };
}

const marcar = async (correo = 'ana@ejemplo.test', activado = true) => ponerMarca({ cuenta: await huellaDeCuenta(correo), activado });

describe('quitar este teléfono', () => {
  // @ac AC-45.21
  it('lo quita del servidor y del navegador, y olvida la marca', async () => {
    navegador = navegadorDeAvisos({ suscrito: true, permiso: 'granted' });
    await marcar();
    const { servicio } = servidor();

    await quitarEsteTelefono(servicio);

    expect(servicio.salir).toHaveBeenCalledWith(DESTINO, expect.anything());
    expect(navegador.hechos).toContain(`baja:${DESTINO}`);
    expect(leerMarca()).toBeNull();
  });

  // @ac AC-45.21
  it('sin red, el navegador se da de baja igual', async () => {
    navegador = navegadorDeAvisos({ suscrito: true, permiso: 'granted' });
    await marcar();
    const { servicio } = servidor();
    servicio.salir.mockRejectedValue(new ErrorApi(0, 'SIN_CONEXION', 'sin red'));

    await quitarEsteTelefono(servicio);

    expect(navegador.hechos).toContain(`baja:${DESTINO}`);
    expect(leerMarca()).toBeNull();
  });

  it('si fallan las dos cosas, la marca se queda para la siguiente cuenta', async () => {
    navegador = navegadorDeAvisos({ suscrito: true, permiso: 'granted' });
    await marcar();
    const { servicio } = servidor();
    servicio.salir.mockRejectedValue(caido);
    navegador.estado.suscripcion = Object.assign(navegador.estado.suscripcion!, { unsubscribe: vi.fn(async () => Promise.reject(new Error('no'))) });

    await quitarEsteTelefono(servicio);

    expect(leerMarca()).not.toBeNull();
  });

  it('la marca guarda una huella, no el correo', async () => {
    await marcar('ana@ejemplo.test');
    expect(localStorage.getItem('carta.avisos.cuenta')).not.toContain('ana');
    expect(await huellaDeCuenta(' ANA@ejemplo.test ')).toBe(await huellaDeCuenta('ana@ejemplo.test'));
  });
});

describe('al abrir el panel', () => {
  // @ac AC-45.21
  it('si entra otra cuenta, el teléfono deja de recibir sin preguntar nada', async () => {
    navegador = navegadorDeAvisos({ suscrito: true, permiso: 'granted' });
    await marcar('ana@ejemplo.test');
    const s = servidor({ mio: false });

    expect(await s.revisar('beto@ejemplo.test')).toEqual({ estado: 'nada' });

    expect(s.servicio.salir).toHaveBeenCalledWith(DESTINO, expect.anything());
    expect(navegador.hechos).toContain(`baja:${DESTINO}`);
    expect(navegador.pedirPermiso).not.toHaveBeenCalled();
    expect(leerMarca()).toBeNull();
  });

  // @ac AC-45.21
  it('sin marca, una suscripción que es de otra persona también se quita', async () => {
    navegador = navegadorDeAvisos({ suscrito: true, permiso: 'granted' });
    const s = servidor({ mio: false, deAlguien: true });

    await s.revisar();

    expect(navegador.hechos).toContain(`baja:${DESTINO}`);
  });

  it('el que sigue conectado a mi cuenta dice que me avisa', async () => {
    navegador = navegadorDeAvisos({ suscrito: true, permiso: 'granted' });
    const s = servidor();

    expect(await s.revisar()).toEqual({ estado: 'te-avisa', telefonoId: 't1' });
    expect(leerMarca()?.activado).toBe(true);
  });

  // @ac AC-45.24
  it.each([
    ['el navegador quitó el permiso', { suscrito: true, permiso: 'denied' as const }, true],
    ['el navegador ya no tiene la suscripción', { suscrito: false, permiso: 'granted' as const }, true],
    ['Carta ya no lo tiene', { suscrito: true, permiso: 'granted' as const }, false],
  ])('ya no recibe si %s', async (_c, opciones, mio) => {
    navegador = navegadorDeAvisos(opciones);
    await marcar();

    expect(await servidor({ mio }).revisar()).toEqual({ estado: 'ya-no-recibe' });
    expect(navegador.pedirPermiso).not.toHaveBeenCalled();
  });

  // @ac AC-45.24
  it('si no se puede preguntar, no cambia nada', async () => {
    navegador = navegadorDeAvisos({ suscrito: true, permiso: 'granted' });
    await marcar();
    const s = servidor();
    s.servicio.este.mockRejectedValue(caido);

    expect(await s.revisar()).toEqual({ estado: 'sin-saber' });
    expect(navegador.hechos.filter((h) => h.startsWith('baja'))).toEqual([]);
    expect(leerMarca()?.activado).toBe(true);
  });

  it('un teléfono que no llegó a confirmar no «deja de recibir»', async () => {
    navegador = navegadorDeAvisos({ suscrito: true, permiso: 'granted' });
    await marcar('ana@ejemplo.test', false);

    expect(await servidor({ mio: false }).revisar()).toEqual({ estado: 'nada' });
  });

  it.each([UA.computadora, UA.iphone, UA.tablet])('fuera de un teléfono Android no se pregunta nada (%s)', async (agente) => {
    navegador = navegadorDeAvisos({ agente, suscrito: true });
    const s = servidor();

    expect(await s.revisar()).toEqual({ estado: 'nada' });
    expect(s.servicio.este).not.toHaveBeenCalled();
  });
});
