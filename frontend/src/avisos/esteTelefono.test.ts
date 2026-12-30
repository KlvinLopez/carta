import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../compartido/http';
import { DESTINO, navegadorDeAvisos, UA } from '../mocks/navegadorDeAvisos';
import type { AlmacenDeAvisos } from './almacen';
import { huellaDeCuenta, leerMarca, PLAZO_PARA_QUITAR_MS, ponerMarca, quitarEsteTelefono, recordarPorQuitar, revisarEsteTelefono } from './esteTelefono';
import { suscribirDeNuevo } from './navegador';
import type { ServicioAvisos } from './servicio';

let navegador: ReturnType<typeof navegadorDeAvisos>;
beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.useRealTimers();
  navegador?.quitar();
});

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

  it.each([UA.computadora, UA.iphone, UA.tablet])('fuera de un teléfono Android y sin suscripción no se pregunta ni se dice nada (%s)', async (agente) => {
    navegador = navegadorDeAvisos({ agente });
    await marcar();
    const s = servidor();

    expect(await s.revisar()).toEqual({ estado: 'nada' });
    expect(s.servicio.este).not.toHaveBeenCalled();
  });

  // @ac AC-45.21
  it('un Android con «Sitio de escritorio» también deja de recibir lo de otra cuenta', async () => {
    navegador = navegadorDeAvisos({ agente: UA.computadora, suscrito: true, permiso: 'granted' });
    await marcar('ana@ejemplo.test');

    await servidor({ mio: false }).revisar('beto@ejemplo.test');

    expect(navegador.hechos).toContain(`baja:${DESTINO}`);
  });

  // @ac AC-45.21
  it('si lo de otra cuenta no se puede quitar, lo dice y la marca se queda', async () => {
    navegador = navegadorDeAvisos({ suscrito: true, permiso: 'granted' });
    await marcar('ana@ejemplo.test');
    const s = servidor({ mio: false });
    s.servicio.salir.mockRejectedValue(caido);
    navegador.estado.suscripcion = Object.assign(navegador.estado.suscripcion!, { unsubscribe: vi.fn(async () => Promise.reject(new Error('no'))) });

    expect(await s.revisar('beto@ejemplo.test')).toEqual({ estado: 'sin-quitar' });
    expect(leerMarca()?.cuenta).toBe(await huellaDeCuenta('ana@ejemplo.test'));
  });

  // @ac AC-45.24
  it('con el permiso sin contestar nunca dice que avisa, ni lo anota', async () => {
    navegador = navegadorDeAvisos({ suscrito: true, permiso: 'default' });
    const s = servidor();

    expect(await s.revisar()).toEqual({ estado: 'nada' });
    expect(leerMarca()).toBeNull();
  });
});

describe('quitar, con plazo y sin dejar rastro', () => {
  const colgado = () => new Promise<never>(() => undefined);
  const sinRastro = () => {
    const almacen: AlmacenDeAvisos = { guardar: vi.fn(), leer: vi.fn(async () => null), borrar: vi.fn(async () => undefined) };
    return almacen;
  };

  // @ac AC-45.21
  it('sigue en cuanto una de las dos bajas sale, aunque la otra no conteste', async () => {
    navegador = navegadorDeAvisos({ suscrito: true, permiso: 'granted' });
    await marcar();
    const { servicio } = servidor();
    servicio.salir.mockImplementation(colgado);

    expect(await quitarEsteTelefono(servicio, sinRastro())).toBe(true);
    expect(leerMarca()).toBeNull();
  });

  // @ac AC-45.21
  it('con las dos mudas contesta que no quedó al acabarse el plazo, y ni antes', async () => {
    navegador = navegadorDeAvisos({ suscrito: true, permiso: 'granted' });
    await marcar();
    const { servicio } = servidor();
    servicio.salir.mockImplementation(colgado);
    navegador.estado.suscripcion = Object.assign(navegador.estado.suscripcion!, { unsubscribe: vi.fn(colgado) });
    vi.useFakeTimers();
    let quedo: boolean | null = null;

    void quitarEsteTelefono(servicio, sinRastro()).then((r) => (quedo = r));
    await vi.advanceTimersByTimeAsync(PLAZO_PARA_QUITAR_MS - 1);
    expect(quedo).toBeNull();
    await vi.advanceTimersByTimeAsync(1);

    expect(quedo).toBe(false);
    expect(leerMarca()).not.toBeNull();
    // Corto: quien toca «Salir» está esperando.
    expect(PLAZO_PARA_QUITAR_MS).toBe(3_000);
  });

  // @ac AC-45.21
  it('cierra las notificaciones puestas y borra el aviso guardado, aunque la baja falle', async () => {
    navegador = navegadorDeAvisos({ suscrito: true, permiso: 'granted' });
    const puesta = { close: vi.fn() };
    navegador.puestas.push(puesta);
    const almacen = sinRastro();
    const { servicio } = servidor();
    servicio.salir.mockRejectedValue(caido);
    navegador.estado.suscripcion = Object.assign(navegador.estado.suscripcion!, { unsubscribe: vi.fn(async () => false) });

    expect(await quitarEsteTelefono(servicio, almacen)).toBe(false);

    expect(puesta.close).toHaveBeenCalled();
    expect(almacen.borrar).toHaveBeenCalled();
  });

  /** La segunda mirada a la bandeja, 2 s después [supuesto]. */
  const quitarYDejarLlegarOtro = async () => {
    navegador = navegadorDeAvisos({ suscrito: true, permiso: 'granted' });
    const almacen = sinRastro();
    const { servicio } = servidor();
    vi.useFakeTimers();
    // Sin adelantar el reloj: «Salir» no espera a la segunda mirada.
    expect(await quitarEsteTelefono(servicio, almacen)).toBe(true);
    // El que venía en camino: el worker lo enseña, y lo guarda, después de la primera.
    const tardia = { close: vi.fn() };
    navegador.puestas.push(tardia);
    return { almacen, tardia };
  };

  // @ac AC-45.21
  it('el aviso que aparece justo después se quita en una segunda pasada', async () => {
    const { almacen, tardia } = await quitarYDejarLlegarOtro();
    await vi.advanceTimersByTimeAsync(1_999);
    expect(tardia.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(tardia.close).toHaveBeenCalledTimes(1);
    expect(almacen.borrar).toHaveBeenCalledTimes(2);
  });

  it('si la segunda pasada falla (la página se va), no hace ruido', async () => {
    const { almacen } = await quitarYDejarLlegarOtro();
    navegador.registro.getNotifications.mockRejectedValue(new DOMException('cerrada', 'InvalidStateError'));
    vi.mocked(almacen.borrar).mockRejectedValue(new DOMException('cerrada', 'InvalidStateError'));
    await vi.advanceTimersByTimeAsync(2_000);
  });

  it('si se vuelve a activar antes, lo que llegue ya es nuevo y se queda', async () => {
    const { tardia } = await quitarYDejarLlegarOtro();
    await suscribirDeNuevo('AAAA');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(tardia.close).not.toHaveBeenCalled();
  });

  it('funciona en un navegador sin `AbortSignal.timeout`', async () => {
    navegador = navegadorDeAvisos({ suscrito: true, permiso: 'granted' });
    const original = AbortSignal.timeout;
    Reflect.deleteProperty(AbortSignal, 'timeout');
    try {
      const { servicio } = servidor();
      expect(await quitarEsteTelefono(servicio, sinRastro())).toBe(true);
      expect(navegador.hechos).toContain(`baja:${DESTINO}`);
    } finally {
      AbortSignal.timeout = original;
    }
  });
});

describe('una baja que llega después del plazo', () => {
  const tarde = async () => {
    navegador = navegadorDeAvisos({ suscrito: true, permiso: 'granted' });
    const { servicio } = servidor();
    servicio.salir.mockImplementation(() => new Promise<undefined>((r) => setTimeout(() => r(undefined), PLAZO_PARA_QUITAR_MS * 2)));
    Object.assign(navegador.estado.suscripcion!, { unsubscribe: vi.fn(async () => Promise.reject(new Error('no'))) });
    vi.useFakeTimers();
    const trabajo = quitarEsteTelefono(servicio);
    await vi.advanceTimersByTimeAsync(PLAZO_PARA_QUITAR_MS);
    expect(await trabajo).toBe(false);
    await recordarPorQuitar('ana@ejemplo.test');
  };

  // @ac AC-45.21
  it.each([true, false])('quita el pendiente, hubiera o no marca (%s)', async (conMarca) => {
    if (conMarca) await marcar();
    await tarde();
    expect(leerMarca()?.porQuitar).toBe(true);
    await vi.advanceTimersByTimeAsync(PLAZO_PARA_QUITAR_MS);
    expect(leerMarca()).toBeNull();
  });

  // @ac AC-45.24
  it('no borra la marca de quien volvió a entrar: sin ella no se le diría «ya no recibe»', async () => {
    await marcar();
    await tarde();
    await marcar(); // lo que hace `revisarEsteTelefono` al ver que sigue conectado
    await vi.advanceTimersByTimeAsync(PLAZO_PARA_QUITAR_MS);
    expect(leerMarca()?.activado).toBe(true);
  });
});
