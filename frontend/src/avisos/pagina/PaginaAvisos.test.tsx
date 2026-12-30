import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { DESTINO, navegadorDeAvisos, UA, type Opciones } from '../../mocks/navegadorDeAvisos';
import type { AlmacenDeAvisos, AvisoGuardado, CualAviso } from '../almacen';
import { HAY_AVISO } from '../mensajes';
import type { ServicioSinSesion } from '../servicio';
import { CADA_CUANTO_PREGUNTA_MS, PaginaAvisos } from './PaginaAvisos';

let navegador: ReturnType<typeof navegadorDeAvisos>;
beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.useRealTimers();
  navegador?.quitar();
});

const AHORA = new Date(2026, 11, 26, 14, 30);

function montar(opciones: Opciones = {}, { conectado = false, avisos = {} as Partial<Record<CualAviso, AvisoGuardado>> } = {}) {
  navegador = navegadorDeAvisos({ agente: UA.iphone, instalada: true, ...opciones });
  const servicio = {
    llave: vi.fn<ServicioSinSesion['llave']>(async () => ({ llave_publica: 'BAAA' })),
    pedirCodigo: vi.fn<ServicioSinSesion['pedirCodigo']>(async () => ({ codigo: 'K7QM-4TXR', vence_en_s: 600 })),
    sigo: vi.fn<ServicioSinSesion['sigo']>(async () => ({ conectado })),
  };
  const almacen: AlmacenDeAvisos = { guardar: vi.fn(async () => undefined), leer: vi.fn(async (cual: CualAviso) => avisos[cual] ?? null), borrar: vi.fn(async () => undefined) };
  let ahora = AHORA;
  const vista = render(<PaginaAvisos servicio={servicio} almacen={almacen} ahora={() => ahora} />);
  return { ...vista, servicio, almacen, avisos, adelantar: (ms: number) => (ahora = new Date(ahora.getTime() + ms)) };
}

const boton = () => screen.findByRole('button', { name: 'Activar' });
const aviso = (titulo: string, llego = AHORA.getTime() - 60_000): AvisoGuardado => ({ titulo, cuerpo: 'La más antigua: mesa 4.', restauranteId: null, llego });

describe('antes de instalarla', () => {
  // @ac AC-45.9
  it('en Safari enseña los pasos y no ofrece activar ni pregunta nada', async () => {
    const { servicio } = montar({ instalada: false });

    expect(await screen.findByText('Toca «Agregar a Inicio».')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Toca «Compartir».',
      'Toca «Agregar a Inicio».',
      'Si aparece, deja encendido «Abrir como app web».',
      'Toca «Agregar».',
    ]);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(navegador.pedirPermiso).not.toHaveBeenCalled();
    expect(navegador.serviceWorker.register).not.toHaveBeenCalled();
    expect(servicio.sigo).not.toHaveBeenCalled();
  });

  it('fuera de un iPhone lo dice y manda al panel', async () => {
    montar({ agente: UA.android });

    expect(await screen.findByText(/Esta página es para los avisos en iPhone/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Abrir mi panel' })).toHaveAttribute('href', '/admin/ajustes');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('desde el ícono', () => {
  // @ac AC-45.8
  it('no pide el permiso hasta que alguien toca Activar', async () => {
    montar();

    await boton();

    expect(navegador.pedirPermiso).not.toHaveBeenCalled();
    expect(navegador.serviceWorker.register).not.toHaveBeenCalled();
  });

  // @ac AC-45.9
  it('activar: permiso, worker, suscripción y el código para el panel', async () => {
    const usuario = userEvent.setup();
    const { servicio } = montar();

    await usuario.click(await boton());

    expect(await screen.findByText('K7QM-4TXR')).toBeInTheDocument();
    expect(screen.getByText(/Vence a las 14:40\./)).toBeInTheDocument();
    expect(navegador.hechos.map((h) => h.split(':')[0])).toEqual(['permiso', 'registrar', 'suscribir']);
    expect(servicio.pedirCodigo).toHaveBeenCalledWith({ destino: DESTINO, p256dh: 'p'.repeat(87), auth: 'a'.repeat(22) });
  });

  // @ac AC-45.28
  it('el código no queda en la dirección, ni en un almacén', async () => {
    const usuario = userEvent.setup();
    montar();

    await usuario.click(await boton());
    await screen.findByText('K7QM-4TXR');

    expect(window.location.href).not.toContain('K7QM');
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain('K7QM');
  });

  // @ac AC-45.10
  it('cuando el dueño lo conecta, dice Conectado sin que nadie toque nada', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { servicio } = montar();
    await usuario.click(await boton());
    await screen.findByText('K7QM-4TXR');

    await act(() => vi.advanceTimersByTimeAsync(CADA_CUANTO_PREGUNTA_MS));
    expect(screen.getByText('K7QM-4TXR')).toBeInTheDocument();

    servicio.sigo.mockResolvedValue({ conectado: true });
    await act(() => vi.advanceTimersByTimeAsync(CADA_CUANTO_PREGUNTA_MS));

    expect(screen.getByText(/Conectado\./)).toBeInTheDocument();
    expect(screen.queryByText('K7QM-4TXR')).not.toBeInTheDocument();
  });

  it('el código vencido se quita y se puede pedir otro', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const usuario = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { adelantar } = montar();
    await usuario.click(await boton());
    await screen.findByText('K7QM-4TXR');

    adelantar(600_000);
    await act(() => vi.advanceTimersByTimeAsync(CADA_CUANTO_PREGUNTA_MS));

    expect(screen.getByText('El código venció. Pide otro.')).toBeInTheDocument();
    expect(screen.queryByText('K7QM-4TXR')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Activar' })).toBeInTheDocument();
  });

  // @ac AC-45.10
  it('al volver a abrirla ya conectada, lo dice y no ofrece activar', async () => {
    montar({ suscrito: true, permiso: 'granted' }, { conectado: true });

    expect(await screen.findByText(/Conectado\./)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  // @ac AC-45.24
  it('si la quitaron, dice que ya no recibe y ofrece activar otra vez', async () => {
    localStorage.setItem('carta.avisos.conectado', '1');
    montar({ suscrito: true, permiso: 'granted' }, { conectado: false });

    expect(await screen.findByText('Este teléfono ya no recibe avisos.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Activar' })).toBeInTheDocument();
  });

  // @ac AC-45.24
  it('sin poder preguntar no dice que dejó de recibir', async () => {
    localStorage.setItem('carta.avisos.conectado', '1');
    navegador = navegadorDeAvisos({ agente: UA.iphone, instalada: true, suscrito: true, permiso: 'granted' });
    const servicio = { llave: vi.fn(), pedirCodigo: vi.fn(), sigo: vi.fn(async () => Promise.reject(new ErrorApi(0, 'SIN_CONEXION', 'sin red'))) };

    render(<PaginaAvisos servicio={servicio} almacen={{ guardar: vi.fn(), leer: vi.fn(async () => null), borrar: vi.fn() }} />);

    expect(await screen.findByText(/No pudimos comprobar/)).toBeInTheDocument();
    expect(screen.queryByText('Este teléfono ya no recibe avisos.')).not.toBeInTheDocument();
  });

  // @ac AC-45.11
  it('si dice que no, explica cómo cambiarlo y no insiste', async () => {
    const usuario = userEvent.setup();
    const { servicio } = montar({ respuesta: 'denied' });

    await usuario.click(await boton());

    expect(await screen.findByText(/Este teléfono no te va a avisar\. Para cambiarlo/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(servicio.pedirCodigo).not.toHaveBeenCalled();
    expect(navegador.serviceWorker.register).not.toHaveBeenCalled();
  });

  // @ac AC-45.11
  it('con el permiso ya negado no lo vuelve a pedir', async () => {
    montar({ permiso: 'denied' });

    expect(await screen.findByText(/Este teléfono no te va a avisar/)).toBeInTheDocument();
    expect(navegador.pedirPermiso).not.toHaveBeenCalled();
  });

  // @ac AC-45.11
  it('un iPhone que no puede lo dice', async () => {
    montar({ sinPush: true });

    expect(await screen.findByText(/Actualiza tu iPhone/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it.each([
    [new ErrorApi(503, 'AVISOS_NO_DISPONIBLES', 'no'), 'Por ahora no se pueden activar avisos.'],
    [new ErrorApi(409, 'DEMASIADOS_CODIGOS', 'Hay demasiados códigos pendientes.'), 'Hay demasiados códigos pendientes.'],
    [new ErrorApi(0, 'SIN_CONEXION', 'x'), 'Algo falló al activar. Revisa tu señal y toca «Activar» otra vez.'],
  ])('un fallo al pedir el código se dice sin inventar (%s)', async (fallo, texto) => {
    const usuario = userEvent.setup();
    const { servicio } = montar();
    servicio.pedirCodigo.mockRejectedValue(fallo);

    await usuario.click(await boton());

    expect(await screen.findByRole('alert')).toHaveTextContent(texto);
  });
});

describe('conectado, cómo llegar al panel', () => {
  // @ac AC-45.20
  it('aunque no haya llegado ningún aviso de comandas, ofrece abrir el panel', async () => {
    montar({ suscrito: true, permiso: 'granted' }, { conectado: true });

    expect(await screen.findByText(/Conectado\./)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Abrir mi panel' })).toHaveAttribute('href', '/admin');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  // @ac AC-45.20
  it('con un aviso guardado no sale dos veces', async () => {
    montar({ suscrito: true, permiso: 'granted' }, { conectado: true, avisos: { ultimo: aviso('2 comandas sin atender · La Ceiba') } });

    await screen.findByText('2 comandas sin atender · La Ceiba');
    await screen.findByText(/Conectado\./);

    expect(screen.getAllByRole('link', { name: 'Abrir mi panel' })).toHaveLength(1);
  });
});

describe('el aviso que llegó', () => {
  // @ac AC-45.20
  it('enseña el que se tocó, la hora y cómo llegar al panel', async () => {
    montar({ suscrito: true, permiso: 'granted' }, { conectado: true, avisos: { tocado: aviso('2 comandas sin atender · La Ceiba') } });

    expect(await screen.findByText('2 comandas sin atender · La Ceiba')).toBeInTheDocument();
    expect(screen.getByText('La más antigua: mesa 4.')).toBeInTheDocument();
    expect(screen.getByText('Llegó a las 14:29.')).toBeInTheDocument();
    expect(screen.getByText('Llama al restaurante. Para ver las mesas, abre tu panel.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Abrir mi panel' })).toHaveAttribute('href', '/admin');
  });

  // @ac AC-45.20
  it('uno que llegó después del tocado gana', async () => {
    montar(
      { suscrito: true, permiso: 'granted' },
      { conectado: true, avisos: { tocado: aviso('el viejo', 1_000), ultimo: aviso('el nuevo') } },
    );

    expect(await screen.findByText('el nuevo')).toBeInTheDocument();
    expect(screen.queryByText('el viejo')).not.toBeInTheDocument();
  });

  // @ac AC-45.20
  it('con la página abierta, el worker le avisa y enseña el nuevo', async () => {
    const { avisos } = montar({ suscrito: true, permiso: 'granted' }, { conectado: true });
    await screen.findByText(/Conectado\./);

    avisos.tocado = aviso('3 comandas sin atender · La Ceiba');
    act(() => navegador.mensaje({ tipo: HAY_AVISO }));

    expect(await screen.findByText('3 comandas sin atender · La Ceiba')).toBeInTheDocument();
  });

  it('el texto del aviso se pinta como texto', async () => {
    montar({ suscrito: true, permiso: 'granted' }, { conectado: true, avisos: { ultimo: aviso('<img src=x onerror=alert(1)>') } });

    expect(await screen.findByText('<img src=x onerror=alert(1)>')).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
  });
});

describe('activar sin desconectar lo que ya estaba', () => {
  const reloj = () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  };

  // @ac AC-45.24
  it('al vencer el código pregunta antes de ofrecer otro, y sigue preguntando', async () => {
    const usuario = reloj();
    const { servicio, adelantar } = montar();
    await usuario.click(await boton());
    await screen.findByText('K7QM-4TXR');

    adelantar(600_000);
    servicio.sigo.mockResolvedValue({ conectado: true });
    await act(() => vi.advanceTimersByTimeAsync(CADA_CUANTO_PREGUNTA_MS));

    expect(screen.getByText(/Conectado\./)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Activar' })).not.toBeInTheDocument();
  });

  // @ac AC-45.24
  it('conectado después de vencer: lo dice sin que nadie toque nada', async () => {
    const usuario = reloj();
    const { servicio, adelantar } = montar();
    await usuario.click(await boton());
    await screen.findByText('K7QM-4TXR');
    adelantar(600_000);
    await act(() => vi.advanceTimersByTimeAsync(CADA_CUANTO_PREGUNTA_MS));
    await act(() => vi.advanceTimersByTimeAsync(CADA_CUANTO_PREGUNTA_MS));
    expect(screen.getByText('El código venció. Pide otro.')).toBeInTheDocument();

    servicio.sigo.mockResolvedValue({ conectado: true });
    await act(() => vi.advanceTimersByTimeAsync(CADA_CUANTO_PREGUNTA_MS));

    expect(screen.getByText(/Conectado\./)).toBeInTheDocument();
  });

  // @ac AC-45.10
  it('con respuestas más lentas que la pregunta también llega a «Conectado»', async () => {
    const usuario = reloj();
    const { servicio } = montar();
    await usuario.click(await boton());
    await screen.findByText('K7QM-4TXR');
    servicio.sigo.mockImplementation(() => new Promise((r) => setTimeout(() => r({ conectado: true }), CADA_CUANTO_PREGUNTA_MS * 2 + 500)));

    await act(() => vi.advanceTimersByTimeAsync(CADA_CUANTO_PREGUNTA_MS * 4));

    expect(screen.getByText(/Conectado\./)).toBeInTheDocument();
  });

  // @ac AC-45.24
  it('tocar «Activar» estando ya conectado no estrena suscripción', async () => {
    const usuario = userEvent.setup();
    const { servicio } = montar({ suscrito: true, permiso: 'granted' });
    await boton();
    servicio.sigo.mockResolvedValue({ conectado: true });

    await usuario.click(await boton());

    expect(await screen.findByText(/Conectado\./)).toBeInTheDocument();
    expect(navegador.hechos.filter((h) => h.startsWith('baja') || h === 'suscribir')).toEqual([]);
    expect(servicio.pedirCodigo).not.toHaveBeenCalled();
  });

  // @ac AC-45.8
  it('el permiso se pide en el mismo toque, antes de esperar nada', async () => {
    montar();

    fireEvent.click(await boton());

    expect(navegador.pedirPermiso).toHaveBeenCalledTimes(1);
    await screen.findByText('K7QM-4TXR');
  });

  it('dos toques seguidos piden un solo código', async () => {
    const { servicio } = montar();
    const activarBoton = await boton();

    fireEvent.click(activarBoton);
    expect(activarBoton).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(activarBoton);
    await screen.findByText('K7QM-4TXR');

    expect(servicio.pedirCodigo).toHaveBeenCalledTimes(1);
  });

  // @ac AC-45.20
  it('el que se tocó gana a uno que llegó antes del toque, aunque haya llegado después que él', async () => {
    montar(
      { suscrito: true, permiso: 'granted' },
      { conectado: true, avisos: { tocado: { ...aviso('el que toqué', 1_000), tocadoEn: AHORA.getTime() }, ultimo: aviso('el otro') } },
    );

    expect(await screen.findByText('el que toqué')).toBeInTheDocument();
    expect(screen.queryByText('el otro')).not.toBeInTheDocument();
  });
});
