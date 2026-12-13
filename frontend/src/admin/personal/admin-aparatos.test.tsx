import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { aparatoDe } from '../../mocks/servicioAparatosSimulado';
import { AVISO_DE_SEGURIDAD } from './HojaAparato';
import { montarAparatos } from './utilesAparatos';

const fila = (nombre: string) => screen.getByRole('heading', { name: nombre }).closest('li')!;
const abrirHoja = async (u: ReturnType<typeof montarAparatos>['u']) => {
  await u.click(screen.getByRole('button', { name: 'Autorizar un aparato' }));
  return screen.findByRole('dialog', { name: 'Autorizar un aparato' });
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-13T12:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('lista (AC-41.6)', () => {
  // @ac AC-41.6
  it('cada aparato muestra nombre, alta, último uso, quién entró y cuándo vence', async () => {
    montarAparatos();
    await screen.findByRole('heading', { name: 'Tablet de la barra' });
    const barra = fila('Tablet de la barra');
    expect(within(barra).getByText(/Autorizado el 1 de diciembre/)).toBeInTheDocument();
    expect(within(barra).getByText(/Usado hace 3 min · Entró Ernesto/)).toBeInTheDocument();
    expect(within(barra).getByText(/Vence el .*si no se usa/)).toBeInTheDocument();
    expect(within(fila('Teléfono de Marisol')).getByText(/Usado hace 16 h · Nadie ha entrado todavía/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Aparatos autorizados (2 de 20)' })).toBeInTheDocument();
  });

  // @ac AC-41.6
  it('renombrar guarda el nombre nuevo; dar de baja pide confirmación y avisa del turno abierto', async () => {
    const { u, sim } = montarAparatos();
    await screen.findByRole('heading', { name: 'Tablet de la barra' });
    await u.click(screen.getByRole('button', { name: 'Renombrar Tablet de la barra' }));
    const campo = await screen.findByLabelText('Nombre del aparato');
    await u.clear(campo);
    await u.type(campo, 'Tablet de la terraza');
    await u.click(screen.getByRole('button', { name: 'Guardar nombre' }));
    expect(await screen.findByRole('heading', { name: 'Tablet de la terraza' })).toBeInTheDocument();
    expect(sim.aparatos().map((a) => a.nombre)).toContain('Tablet de la terraza');

    await u.click(screen.getByRole('button', { name: 'Dar de baja Tablet de la terraza' }));
    const hoja = await screen.findByRole('dialog', { name: /¿Dar de baja «Tablet de la terraza»\?/ });
    expect(within(hoja).getByText(/sale en su siguiente petición.*otro aparato/)).toBeInTheDocument();
    expect(sim.veces('darDeBaja')).toBe(0);
    await u.click(within(hoja).getByRole('button', { name: 'Dar de baja' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Tablet de la terraza' })).toBeNull());
    expect(sim.veces('darDeBaja')).toBe(1);
  });

  it('«Mejor no» no da de baja', async () => {
    const { u, sim } = montarAparatos();
    await screen.findByRole('heading', { name: 'Tablet de la barra' });
    await u.click(screen.getByRole('button', { name: 'Dar de baja Tablet de la barra' }));
    await u.click(await screen.findByRole('button', { name: 'Mejor no' }));
    expect(sim.veces('darDeBaja')).toBe(0);
    expect(screen.getByRole('heading', { name: 'Tablet de la barra' })).toBeInTheDocument();
  });

  it('si la baja falla el aparato sigue y sale el mensaje del servidor', async () => {
    const { u, sim } = montarAparatos();
    await screen.findByRole('heading', { name: 'Tablet de la barra' });
    sim.fallarUnaVez('darDeBaja', new ErrorApi(503, 'ERROR_INTERNO', 'El servicio no está disponible.'));
    await u.click(screen.getByRole('button', { name: 'Dar de baja Tablet de la barra' }));
    await u.click(await screen.findByRole('button', { name: 'Dar de baja' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('El servicio no está disponible.');
    expect(screen.getByRole('heading', { name: 'Tablet de la barra' })).toBeInTheDocument();
  });

  it('un aparato recién autorizado que nadie ha usado se pinta como llega, sin reglas propias', async () => {
    montarAparatos({ aparatos: [aparatoDe(1, { nombre: 'Nuevo', ultimo_uso_en: '2026-12-13T12:00:00Z', ultima_persona: null })] });
    await screen.findByRole('heading', { name: 'Nuevo' });
    expect(within(fila('Nuevo')).getByText(/Usado hace un momento · Nadie ha entrado todavía/)).toBeInTheDocument();
  });

  it('sin aparatos explica cómo conseguir un código', async () => {
    montarAparatos({ aparatos: [] });
    expect(await screen.findByText(/Aún no hay aparatos autorizados/)).toBeInTheDocument();
  });
});

describe('autorizar (AC-41.2, AC-41.7, AC-41.8)', () => {
  // @ac AC-41.2
  it('el código se escribe en minúsculas y sin guion, con nombre; el aparato entra a la lista', async () => {
    const { u, sim } = montarAparatos();
    await screen.findByRole('heading', { name: 'Tablet de la barra' });
    await abrirHoja(u);
    await u.type(screen.getByLabelText('Código del aparato'), 'k7qm3xra');
    await u.type(screen.getByLabelText('Nombre del aparato'), 'Teléfono de Luis');
    await u.click(screen.getByRole('button', { name: 'Autorizar aparato' }));
    expect(await screen.findByRole('heading', { name: 'Teléfono de Luis' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(sim.llamadas.find((l) => l.metodo === 'aprobar')?.argumentos[0]).toEqual({ codigo: 'k7qm3xra', nombre: 'Teléfono de Luis' });
  });

  it('pide código y nombre antes de enviar', async () => {
    const { u, sim } = montarAparatos();
    await screen.findByRole('heading', { name: 'Tablet de la barra' });
    await abrirHoja(u);
    await u.click(screen.getByRole('button', { name: 'Autorizar aparato' }));
    expect(screen.getByText('Escribe el código que ves en el aparato.')).toBeInTheDocument();
    expect(screen.getByText(/Ponle un nombre/)).toBeInTheDocument();
    expect(sim.veces('aprobar')).toBe(0);
  });

  // @ac AC-41.2
  it('el texto de seguridad está visible junto al campo del código, con y sin error', async () => {
    const { u } = montarAparatos();
    await screen.findByRole('heading', { name: 'Tablet de la barra' });
    const hoja = await abrirHoja(u);
    expect(within(hoja).getByText(AVISO_DE_SEGURIDAD)).toBeVisible();
    await u.click(within(hoja).getByRole('button', { name: 'Autorizar aparato' }));
    expect(within(hoja).getByText(AVISO_DE_SEGURIDAD)).toBeVisible();
    expect(AVISO_DE_SEGURIDAD).toBe(
      'Aprueba sólo un código que veas en un aparato que tengas enfrente. Carta nunca te va a pedir un código.',
    );
  });

  // @ac AC-41.7
  it('un código vencido, usado o ajeno da un solo mensaje y deja intentar con otro', async () => {
    const { u } = montarAparatos();
    await screen.findByRole('heading', { name: 'Tablet de la barra' });
    await abrirHoja(u);
    await u.type(screen.getByLabelText('Código del aparato'), 'AAAA-BBBB');
    await u.type(screen.getByLabelText('Nombre del aparato'), 'X');
    await u.click(screen.getByRole('button', { name: 'Autorizar aparato' }));
    expect(await screen.findByText('Ese código ya no sirve; pide uno nuevo en el aparato.')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    const campo = screen.getByLabelText('Código del aparato');
    await u.clear(campo);
    await u.type(campo, 'K7QM-3XRA');
    await u.click(screen.getByRole('button', { name: 'Autorizar aparato' }));
    expect(await screen.findByRole('heading', { name: 'X' })).toBeInTheDocument();
  });

  // @ac AC-41.8
  it('con 20 aparatos el panel pide dar de baja uno antes de autorizar otro', async () => {
    const veinte = Array.from({ length: 20 }, (_, i) => aparatoDe(i + 1, { nombre: `Aparato ${String(i + 1).padStart(2, '0')}` }));
    montarAparatos({ aparatos: veinte });
    await screen.findByRole('heading', { name: 'Aparatos autorizados (20 de 20)' });
    expect(screen.getByText(/Ya tienes 20 aparatos autorizados. Da de baja uno/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Autorizar un aparato' })).toBeDisabled();
  });

  // @ac AC-41.8
  it('si el servidor responde DEMASIADOS_APARATOS al enviar, la hoja muestra su mensaje', async () => {
    const { u, sim } = montarAparatos();
    await screen.findByRole('heading', { name: 'Tablet de la barra' });
    sim.fallarUnaVez(
      'aprobar',
      new ErrorApi(409, 'DEMASIADOS_APARATOS', 'Ya tienes 20 aparatos autorizados. Da de baja uno antes de autorizar otro.'),
    );
    await abrirHoja(u);
    await u.type(screen.getByLabelText('Código del aparato'), 'K7QM3XRA');
    await u.type(screen.getByLabelText('Nombre del aparato'), 'Y');
    await u.click(screen.getByRole('button', { name: 'Autorizar aparato' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Da de baja uno antes de autorizar otro.');
  });
});

describe('solo el propietario (AC-41.10)', () => {
  // @ac AC-41.10
  it('con 404 la sección no se pinta (ni título ni error) y no se reintenta', async () => {
    const { sim } = montarAparatos({ propietario: false });
    await screen.findByRole('heading', { name: 'Capitanes (1)' });
    await waitFor(() => expect(sim.veces('listar')).toBe(1));
    expect(screen.queryByText(/Aparatos autorizados/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Autorizar un aparato' })).toBeNull();
    expect(sim.veces('listar')).toBe(1);
  });

  it('otro error de carga sí se muestra, con «Reintentar»', async () => {
    const { u, sim } = montarAparatos({ errores: { listar: new ErrorApi(503, 'ERROR_INTERNO', 'El servicio no está disponible.') } });
    expect(await screen.findByText('El servicio no está disponible.')).toBeInTheDocument();
    await u.click(screen.getAllByRole('button', { name: 'Reintentar' }).at(-1)!);
    await waitFor(() => expect(sim.veces('listar')).toBe(2));
  });
});

describe('códigos pendientes', () => {
  it('con 0 pendientes no hay botón; con alguno, cuenta y descarta con confirmación', async () => {
    const vacio = montarAparatos();
    await screen.findByRole('heading', { name: 'Tablet de la barra' });
    expect(screen.queryByRole('button', { name: 'Descartar los códigos pendientes' })).toBeNull();
    vacio.unmount();

    const { u, sim } = montarAparatos({ pendientes: 3 });
    await screen.findByRole('heading', { name: 'Tablet de la barra' });
    expect(screen.getByText('3 códigos esperan aprobación.')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Descartar los códigos pendientes' }));
    expect(sim.veces('descartarPendientes')).toBe(0);
    await u.click(await screen.findByRole('button', { name: 'Descartar códigos' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Descartar los códigos pendientes' })).toBeNull());
    expect(sim.veces('descartarPendientes')).toBe(1);
    expect(sim.pendientes()).toBe(0);
  });
});

describe('cámara', () => {
  it('sin BarcodeDetector no hay botón de cámara', async () => {
    const { u } = montarAparatos();
    await screen.findByRole('heading', { name: 'Tablet de la barra' });
    await abrirHoja(u);
    expect(screen.queryByRole('button', { name: /cámara/i })).toBeNull();
  });

  it('con BarcodeDetector lee el QR, rellena el código y apaga la cámara; sin permiso avisa y deja escribir', async () => {
    const parar = vi.fn();
    const pista = { stop: parar };
    let leer = async (): Promise<{ rawValue: string }[]> => [];
    class Detector {
      detect() {
        return leer();
      }
    }
    vi.stubGlobal('BarcodeDetector', Detector);
    const getUserMedia = vi.fn(async () => ({ getTracks: () => [pista] }) as unknown as MediaStream);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);

    const { u } = montarAparatos();
    await screen.findByRole('heading', { name: 'Tablet de la barra' });
    await abrirHoja(u);
    leer = async () => [{ rawValue: 'K7QM-3XRA' }];
    await u.click(screen.getByRole('button', { name: 'Escanear el QR con la cámara' }));
    await waitFor(() => expect(screen.getByLabelText('Código del aparato')).toHaveValue('K7QM-3XRA'));
    expect(parar).toHaveBeenCalled();

    getUserMedia.mockRejectedValueOnce(new DOMException('no', 'NotAllowedError'));
    await u.click(screen.getByRole('button', { name: 'Escanear el QR con la cámara' }));
    expect(await screen.findByText(/No pudimos abrir la cámara/)).toBeInTheDocument();
  });

  it('cerrar la hoja con la cámara encendida la apaga', async () => {
    const parar = vi.fn();
    class Detector {
      detect() {
        return Promise.resolve([]);
      }
    }
    vi.stubGlobal('BarcodeDetector', Detector);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: async () => ({ getTracks: () => [{ stop: parar }] }) },
    });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const { u } = montarAparatos();
    await screen.findByRole('heading', { name: 'Tablet de la barra' });
    await abrirHoja(u);
    await u.click(screen.getByRole('button', { name: 'Escanear el QR con la cámara' }));
    await screen.findByLabelText('Cámara para leer el código QR');
    await waitFor(() => expect(navigator.mediaDevices.getUserMedia).toBeDefined());
    await u.click(screen.getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(parar).toHaveBeenCalled());
  });
});
