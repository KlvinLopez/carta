import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi, crearCliente } from '../../compartido/http';
import { menuSemilla } from '../../mocks/menuSemilla';
import { crearServicioSimulado, YA_NO_ESTA } from '../../mocks/servicioSimulado';
import { AsistenteConServicio } from './Asistente';
import { validarArchivo, validarFirma } from './archivo';
import { aBorrador, operaciones, platilloVacio, categoriaVacia, type Borrador } from './borrador';
import { guardarComoArchivo } from './descarga';
import PasoConfirmar from './PasoConfirmar';
import PasoListo, { esUrlWeb } from './PasoListo';
import PasoRevision, { instrumentacion } from './PasoRevision';
import { crearServicioAlta } from './servicio';

type U = ReturnType<typeof userEvent.setup>;

function montar(opciones: Parameters<typeof crearServicioSimulado>[0] = {}) {
  const sim = crearServicioSimulado(opciones);
  const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  render(
    <MemoryRouter>
      <AsistenteConServicio servicio={sim.servicio} />
    </MemoryRouter>,
  );
  return { sim, u };
}
async function avanzar(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
async function hastaCarta(u: U) {
  await u.type(screen.getByLabelText('Nombre del restaurante'), 'Taquería El Paso');
  await u.click(screen.getByRole('button', { name: 'Continuar' }));
  await screen.findByRole('heading', { name: 'Sube tu carta' });
}
async function hastaConfirmar(u: U) {
  await hastaCarta(u);
  await u.upload(screen.getByLabelText('Elegir archivo'), new File(['%PDF-1.4 x'], 'c.pdf', { type: 'application/pdf' }));
  await u.click(await screen.findByRole('button', { name: 'Subir y leer mi carta' }));
  await avanzar(4000);
  await u.click(await screen.findByRole('button', { name: 'Revisar mi carta' }));
  const cecina = (await screen.findAllByLabelText('Platillo')).find((el) => (el as HTMLInputElement).value === 'Cecina enchilada')!.closest('li') as HTMLElement;
  await u.type(within(cecina).getByLabelText('Precio'), '38');
  await u.click(screen.getByRole('button', { name: 'Continuar' }));
  await screen.findByRole('heading', { name: '¿Todo listo para crear tu menú?' });
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.sessionStorage.clear();
  window.localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('B3 · el archivo se valida por contenido antes de subir', () => {
  it('tipo, tamaño exacto y extensión con `type` vacío', () => {
    expect(validarArchivo({ name: 'virus.exe', type: '', size: 10 })).toMatch(/PDF, JPG o PNG/);
    expect(validarArchivo({ name: 'sin-extension', type: '', size: 10 })).toMatch(/PDF, JPG o PNG/);
    expect(validarArchivo({ name: 'c.pdf', type: 'application/pdf', size: 20 * 1024 * 1024 - 1 })).toBeNull();
  });

  it('firma: %PDF-, JPEG y PNG pasan; un ejecutable renombrado a .pdf no', async () => {
    expect(await validarFirma(new Blob(['%PDF-1.7 hola']))).toBeNull();
    expect(await validarFirma(new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])]))).toBeNull();
    expect(await validarFirma(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d])]))).toBeNull();
    expect(await validarFirma(new Blob(['MZ\x90\x00 programa']))).toMatch(/no parece ser un PDF/);
    expect(await validarFirma(new Blob([]))).toMatch(/no parece ser un PDF/);
  });

  it('en pantalla: un .pdf que no lo es no se sube', async () => {
    const { sim, u } = montar();
    await hastaCarta(u);
    const entrada = screen.getByLabelText('Elegir archivo');
    fireEvent.change(entrada, { target: { files: [new File(['MZ binario'], 'carta.pdf', { type: 'application/pdf' })] } });
    expect(await screen.findByRole('alert')).toHaveTextContent('no parece ser un PDF, JPG o PNG');
    expect(screen.getByRole('button', { name: 'Subir y leer mi carta' })).toBeDisabled();
    fireEvent.change(entrada, { target: { files: [new File(['x'], 'virus.exe', { type: '' })] } });
    expect(await screen.findByRole('alert')).toHaveTextContent('Sólo podemos leer cartas en PDF, JPG o PNG.');
    expect(sim.veces('subirCarta')).toBe(0);
  });
});

describe('B6 · subir y «capturar a mano» no se pisan', () => {
  it('mientras sube, «Prefiero capturarla a mano» está deshabilitado y el doble toque es un solo POST', async () => {
    let soltar: () => void = () => {};
    const sim = crearServicioSimulado();
    const original = sim.servicio.subirCarta;
    sim.servicio.subirCarta = (rid, archivo, signal) =>
      new Promise((resolver, rechazar) => {
        signal?.addEventListener('abort', () => rechazar(new DOMException('abortado', 'AbortError')));
        soltar = () => void original(rid, archivo, signal).then(resolver);
      });
    const llamadas = vi.spyOn(sim.servicio, 'subirCarta');
    const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(
      <MemoryRouter>
        <AsistenteConServicio servicio={sim.servicio} />
      </MemoryRouter>,
    );
    await hastaCarta(u);
    await u.upload(screen.getByLabelText('Elegir archivo'), new File(['%PDF-1.4'], 'c.pdf', { type: 'application/pdf' }));
    const subir = await screen.findByRole('button', { name: 'Subir y leer mi carta' });
    await u.click(subir);
    await u.click(subir);
    expect(llamadas).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Prefiero capturarla a mano' })).toBeDisabled();
    // Cancelar al desmontar: la señal se aborta.
    const señal = llamadas.mock.calls[0]![2] as AbortSignal;
    expect(señal.aborted).toBe(false);
    soltar();
  });

  it('desmontar con la subida en vuelo aborta la petición', async () => {
    const sim = crearServicioSimulado();
    const llamadas = vi.spyOn(sim.servicio, 'subirCarta').mockImplementation(() => new Promise(() => {}));
    const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const vista = render(
      <MemoryRouter>
        <AsistenteConServicio servicio={sim.servicio} />
      </MemoryRouter>,
    );
    await hastaCarta(u);
    await u.upload(screen.getByLabelText('Elegir archivo'), new File(['%PDF-1.4'], 'c.pdf', { type: 'application/pdf' }));
    await u.click(await screen.findByRole('button', { name: 'Subir y leer mi carta' }));
    const señal = llamadas.mock.calls[0]![2] as AbortSignal;
    vista.unmount();
    expect(señal.aborted).toBe(true);
  });
});

describe('B10/B11 · confirmar con 409', () => {
  it('409 y la importación sí está confirmada: avisa «ya se había confirmado» y sigue a Mesas', async () => {
    const { sim, u } = montar({ consultasAntesDeTerminar: 0 });
    await hastaConfirmar(u);
    sim.fallarUnaVez('confirmarImportacion', new ErrorApi(409, 'CONFLICTO', 'Ya confirmada.'));
    sim.marcarConfirmada();
    await u.click(screen.getByRole('button', { name: 'Confirmar y crear mi menú' }));
    expect(await screen.findByRole('heading', { name: '¿Cuántas mesas tienes?' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('ya se había confirmado');
  });

  it('409 y la importación NO está confirmada: se queda y muestra el mensaje de la envoltura', async () => {
    const { sim, u } = montar({ consultasAntesDeTerminar: 0 });
    await hastaConfirmar(u);
    sim.fallarUnaVez('confirmarImportacion', new ErrorApi(409, 'CONFLICTO', 'Otra revisión está en curso.'));
    await u.click(screen.getByRole('button', { name: 'Confirmar y crear mi menú' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Otra revisión está en curso.');
    expect(screen.getByRole('heading', { name: '¿Todo listo para crear tu menú?' })).toBeInTheDocument();
  });

  it('con problemas en el borrador el botón de confirmar está deshabilitado', () => {
    const sim = crearServicioSimulado();
    const malo = aBorrador(menuSemilla); // la cecina no trae precio
    render(
      <PasoConfirmar
        servicio={sim.servicio}
        restaurante={{ id: 'r', nombre: 'X', slug: 'x', tema: 'vino', activo: true, creado_en: 'x', horario: { horario: null, zona_horaria: 'America/Mexico_City' }, variante_entrada: 'segura', enlace_personal: 'https://carta.cooking/staff/x' }}
        importacion={{ id: 'i', estado: 'listo', archivo_tipo: 'application/pdf', intentos: 1, creado_en: 'x' }}
        borrador={malo}
        alVolver={() => {}}
        alConfirmar={() => {}}
        alSubirOtraVez={() => {}}
      />,
    );
    expect(screen.getByRole('button', { name: 'Confirmar y crear mi menú' })).toBeDisabled();
  });
});

describe('T-4.80 · la carta que se revisaba ya se borró', () => {
  const confirmar = (u: U) => u.click(screen.getByRole('button', { name: 'Confirmar y crear mi menú' }));
  async function loDiceYSeSubeOtra(u: U) {
    expect(await screen.findByRole('alert')).toHaveTextContent(YA_NO_ESTA);
    expect(screen.queryByRole('button', { name: 'Confirmar y crear mi menú' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Seguir editando' })).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Subir mi carta otra vez' }));
    expect(await screen.findByRole('heading', { name: 'Sube tu carta' })).toBeInTheDocument();
    expect(screen.getByLabelText('Elegir archivo')).toBeInTheDocument();
  }

  // @ac AC-25.3
  it('404 al confirmar: dice qué pasó y sólo queda subirla de nuevo', async () => {
    const { sim, u } = montar({ consultasAntesDeTerminar: 0 });
    await hastaConfirmar(u);
    sim.borrar();
    await confirmar(u);
    await loDiceYSeSubeOtra(u);
  });

  it('409 porque se está borrando en ese momento: lo mismo', async () => {
    const { sim, u } = montar({ consultasAntesDeTerminar: 0 });
    await hastaConfirmar(u);
    sim.apartar();
    await confirmar(u);
    await loDiceYSeSubeOtra(u);
  });

  it('409, y al preguntar ya no estaba: lo mismo', async () => {
    const { sim, u } = montar({ consultasAntesDeTerminar: 0 });
    await hastaConfirmar(u);
    sim.fallarUnaVez('confirmarImportacion', new ErrorApi(409, 'IMPORTACION_NO_LISTA', 'Otra cosa.'));
    sim.borrar();
    await confirmar(u);
    await loDiceYSeSubeOtra(u);
  });

  it.each([
    ['el del restaurante dado de baja en otra pestaña', new ErrorApi(404, 'RECURSO_NO_ENCONTRADO', 'No encontramos lo que buscas.')],
    ['uno sin envoltura', new ErrorApi(404, 'ERROR_DESCONOCIDO', 'Algo salió mal de nuestro lado.')],
  ])('otro 404 (%s) no es la carta borrada: se queda, con lo editado, y el segundo toque confirma', async (_, error) => {
    const { sim, u } = montar({ consultasAntesDeTerminar: 0 });
    await hastaConfirmar(u);
    sim.fallarUnaVez('confirmarImportacion', error);
    await confirmar(u);
    expect(await screen.findByRole('alert')).toHaveTextContent(error.message);
    expect(screen.queryByRole('button', { name: 'Subir mi carta otra vez' })).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Seguir editando' }));
    const cecina = (await screen.findAllByLabelText('Platillo')).find((el) => (el as HTMLInputElement).value === 'Cecina enchilada')!;
    expect(within(cecina.closest('li') as HTMLElement).getByLabelText('Precio')).toHaveValue('38');
    await u.click(screen.getByRole('button', { name: 'Continuar' }));
    await confirmar(u);
    expect(await screen.findByRole('heading', { name: '¿Cuántas mesas tienes?' })).toBeInTheDocument();
    const enviado = sim.ultima('confirmarImportacion')!.argumentos[1] as { categorias: { platillos: { nombre: string; precio: unknown }[] }[] };
    const suya = enviado.categorias.flatMap((k) => k.platillos).find((p) => p.nombre === 'Cecina enchilada');
    expect(Number(suya?.precio)).toBe(38);
  });

  it('409, y al preguntar otro 404: tampoco la da por perdida', async () => {
    const { sim, u } = montar({ consultasAntesDeTerminar: 0 });
    await hastaConfirmar(u);
    sim.fallarUnaVez('confirmarImportacion', new ErrorApi(409, 'CONFLICTO', 'Otra revisión está en curso.'));
    sim.fallarUnaVez('consultarImportacion', new ErrorApi(404, 'RECURSO_NO_ENCONTRADO', 'No encontramos lo que buscas.'));
    await confirmar(u);
    expect(await screen.findByRole('alert')).toHaveTextContent('Otra revisión está en curso.');
    expect(screen.getByRole('button', { name: 'Seguir editando' })).toBeEnabled();
  });

  it('409 por otra cosa, y al preguntar ya estaba apartada: el mensaje es el de la carta', async () => {
    const { sim, u } = montar({ consultasAntesDeTerminar: 0 });
    await hastaConfirmar(u);
    sim.fallarUnaVez('confirmarImportacion', new ErrorApi(409, 'MENU_CAMBIANDO', 'Intenta confirmar otra vez.'));
    sim.apartar();
    await confirmar(u);
    await loDiceYSeSubeOtra(u);
  });

  it('el aviso es un elemento nuevo, también tras otro fallo, y el foco va al título', async () => {
    const { sim, u } = montar({ consultasAntesDeTerminar: 0 });
    await hastaConfirmar(u);
    sim.fallarUnaVez('confirmarImportacion', new ErrorApi(0, 'SIN_RED', 'No pudimos conectar con Carta.'));
    await confirmar(u);
    const antes = [await screen.findByRole('alert'), screen.getByText(/^Al confirmar, esto es lo que verán/)];
    sim.borrar();
    await confirmar(u);
    const titulo = await screen.findByRole('heading', { name: 'No pudimos crear tu menú' });
    expect(titulo).toHaveFocus();
    expect(screen.getByRole('alert')).toHaveTextContent(YA_NO_ESTA);
    for (const viejo of antes) expect(viejo).not.toBeInTheDocument();
  });

  it('409, y al preguntar no hay red: se queda en confirmar, no la da por perdida', async () => {
    const { sim, u } = montar({ consultasAntesDeTerminar: 0 });
    await hastaConfirmar(u);
    sim.fallarUnaVez('confirmarImportacion', new ErrorApi(409, 'CONFLICTO', 'Otra revisión está en curso.'));
    sim.fallarUnaVez('consultarImportacion', new ErrorApi(0, 'SIN_RED', 'No pudimos conectar con Carta.'));
    await confirmar(u);
    expect(await screen.findByRole('alert')).toHaveTextContent('Otra revisión está en curso.');
    expect(screen.getByRole('button', { name: 'Confirmar y crear mi menú' })).toBeEnabled();
  });

  it('apartada mientras se espera la lectura: un solo aviso, y no ofrece reintentar lo que daría 409', async () => {
    const { sim, u } = montar({ sinTerminar: true });
    await hastaCarta(u);
    await u.upload(screen.getByLabelText('Elegir archivo'), new File(['%PDF-1.4 x'], 'c.pdf', { type: 'application/pdf' }));
    await u.click(await screen.findByRole('button', { name: 'Subir y leer mi carta' }));
    await screen.findByRole('heading', { name: 'Estamos leyendo tu carta' });
    sim.apartar();
    await avanzar(3000);
    expect(await screen.findByRole('alert')).toHaveTextContent(YA_NO_ESTA);
    expect(screen.queryByRole('button', { name: 'Reintentar' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Subir otro archivo' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Capturar mis platillos a mano' })).toBeEnabled();
  });

  it('se borra mientras se espera la lectura: la sonda se detiene, lo dice y ofrece otro archivo', async () => {
    const { sim, u } = montar({ sinTerminar: true });
    await hastaCarta(u);
    await u.upload(screen.getByLabelText('Elegir archivo'), new File(['%PDF-1.4 x'], 'c.pdf', { type: 'application/pdf' }));
    await u.click(await screen.findByRole('button', { name: 'Subir y leer mi carta' }));
    await screen.findByRole('heading', { name: 'Estamos leyendo tu carta' });
    sim.borrar();
    await avanzar(9000);
    expect(await screen.findByRole('alert')).toHaveTextContent(YA_NO_ESTA);
    const preguntas = sim.veces('consultarImportacion');
    await avanzar(30_000);
    expect(sim.veces('consultarImportacion')).toBe(preguntas);
    await u.click(screen.getByRole('button', { name: 'Subir otro archivo' }));
    expect(await screen.findByRole('heading', { name: 'Sube tu carta' })).toBeInTheDocument();
  });
});

describe('B11 · errores de la subida con y sin envoltura', () => {
  const RID = 'r1';
  const archivo = () => new File(['%PDF-'], 'c.pdf', { type: 'application/pdf' });
  function servicioCon(respuesta: Response) {
    const cliente = crearCliente({ token: () => 't', fetch: (async () => respuesta) as typeof fetch });
    return crearServicioAlta(cliente);
  }
  const envoltura = (codigo: string, mensaje: string, estado: number) =>
    new Response(JSON.stringify({ error: { codigo, mensaje, detalles: {} } }), {
      status: estado,
      headers: { 'Content-Type': 'application/json' },
    });

  it('con envoltura: 413, 415, 422 y 503 conservan el mensaje del contrato', async () => {
    for (const [estado, mensaje] of [
      [413, 'La carta tiene más de 30 páginas.'],
      [415, 'Ese tipo de archivo no se puede leer.'],
      [422, 'El PDF está protegido con contraseña.'],
      [503, 'La importación no está disponible por ahora.'],
    ] as const) {
      await expect(servicioCon(envoltura('X', mensaje, estado)).subirCarta(RID, archivo())).rejects.toMatchObject({ estado, message: mensaje });
    }
  });

  it('sin envoltura (HTML del borde): 413, 415 y 503 dan un mensaje por estado, sin «Algo salió mal»', async () => {
    for (const [estado, trozo] of [
      [413, 'demasiado grande'],
      [415, 'tipo de archivo'],
      [503, 'no está disponible'],
    ] as const) {
      const html = new Response('<h1>borde</h1>', { status: estado, headers: { 'Retry-After': '30' } });
      await expect(servicioCon(html).subirCarta(RID, archivo())).rejects.toMatchObject({
        estado,
        message: expect.stringContaining(trozo),
        reintentarEn: 30,
      });
    }
  });

  it('en pantalla, un 413 al subir se explica y deja volver a intentar', async () => {
    const { sim, u } = montar();
    await hastaCarta(u);
    sim.fallarUnaVez('subirCarta', new ErrorApi(413, 'ARCHIVO_DEMASIADO_GRANDE', 'La carta tiene más de 30 páginas.'));
    await u.upload(screen.getByLabelText('Elegir archivo'), new File(['%PDF-1.4'], 'c.pdf', { type: 'application/pdf' }));
    await u.click(await screen.findByRole('button', { name: 'Subir y leer mi carta' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('La carta tiene más de 30 páginas.');
    expect(screen.getByRole('button', { name: 'Subir y leer mi carta' })).toBeEnabled();
  });

  it('B7: el QR servido como octet-stream se acepta si empieza por %PDF-; si no, no', async () => {
    const ok = servicioCon(new Response('%PDF-1.4 qr', { status: 200, headers: { 'Content-Type': 'application/octet-stream' } }));
    expect((await ok.descargarQr(RID)).type).toBe('application/pdf');
    const malo = servicioCon(new Response('<html>', { status: 200, headers: { 'Content-Type': 'application/octet-stream' } }));
    await expect(malo.descargarQr(RID)).rejects.toMatchObject({ codigo: 'RESPUESTA_INVALIDA' });
  });
});

describe('B11/B12 · descarga del PDF', () => {
  it('crea el <a download="qr-mesas.pdf">, lo retira y suelta la URL del blob', () => {
    const crear = vi.fn(() => 'blob:prueba');
    const soltar = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: crear, revokeObjectURL: soltar }));
    let anclaVista: HTMLAnchorElement | null = null;
    const clic = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      anclaVista = this;
      expect(this.isConnected).toBe(true);
    });
    guardarComoArchivo(new Blob(['%PDF-'], { type: 'application/pdf' }), 'qr-mesas.pdf');
    expect(clic).toHaveBeenCalledOnce();
    expect(anclaVista!.getAttribute('download')).toBe('qr-mesas.pdf');
    expect(anclaVista!.isConnected).toBe(false);
    // No se suelta enseguida (iOS abre el PDF en otra pestaña): ni a los 10 s…
    vi.advanceTimersByTime(10_000);
    expect(soltar).not.toHaveBeenCalled();
    // …sí al salir de la página o a los 60 s.
    window.dispatchEvent(new Event('pagehide'));
    expect(soltar).toHaveBeenCalledWith('blob:prueba');
    vi.unstubAllGlobals();
  });

  it('a los 60 s suelta la URL aunque no haya pagehide', () => {
    const soltar = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:otra', revokeObjectURL: soltar }));
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    guardarComoArchivo(new Blob(['%PDF-']), 'qr-mesas.pdf');
    vi.advanceTimersByTime(59_000);
    expect(soltar).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(soltar).toHaveBeenCalledWith('blob:otra');
    vi.unstubAllGlobals();
  });
});

describe('B4 · enlaces del paso Listo', () => {
  it('sólo http(s) se vuelve enlace; el resto se muestra como texto', () => {
    expect(esUrlWeb('https://carta.cooking/m/abc')).toBe(true);
    expect(esUrlWeb('http://localhost:5173/staff/x')).toBe(true);
    expect(esUrlWeb('javascript:alert(1)')).toBe(false);
    expect(esUrlWeb('data:text/html,<b>x</b>')).toBe(false);
    expect(esUrlWeb('/m/abc')).toBe(true); // relativo al origen: http(s)
  });

  const restaurante = { id: 'r', nombre: 'X', slug: 'x', tema: 'vino' as const, activo: true, creado_en: 'x', horario: { horario: null, zona_horaria: 'America/Mexico_City' }, variante_entrada: 'segura' as const, enlace_personal: 'https://carta.cooking/staff/x' };

  it('una url_publica o un enlace_personal con javascript: no son un <a href>', () => {
    const mesas = [{ id: 'm', numero: 1, codigo_publico: 'c', url_publica: 'javascript:alert(1)', capacidad: 4, activa: true }];
    render(
      <MemoryRouter>
        <PasoListo restaurante={{ ...restaurante, enlace_personal: 'javascript:alert(2)' }} menuCreado mesas={mesas} hayPersonal alTerminar={() => {}} />
      </MemoryRouter>,
    );
    expect(screen.getByText('javascript:alert(1)').closest('a')).toBeNull();
    expect(screen.getByText('javascript:alert(2)').closest('a')).toBeNull();
  });

  // @ac AC-43.9
  it('el enlace del personal es el del servidor, tal cual', () => {
    render(
      <MemoryRouter>
        <PasoListo restaurante={restaurante} menuCreado mesas={[]} hayPersonal alTerminar={() => {}} />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: 'https://carta.cooking/staff/x' })).toHaveAttribute('href', 'https://carta.cooking/staff/x');
  });

  // Un avance guardado por la versión anterior (tras una marcha atrás, en la misma pestaña) no trae el campo: mejor
  // sin enlace que uno armado aquí o un «undefined».
  it('sin enlace_personal no se enseña ni se inventa', () => {
    const { enlace_personal: _sin, ...viejo } = restaurante;
    render(
      <MemoryRouter>
        <PasoListo restaurante={viejo as typeof restaurante} menuCreado mesas={[]} hayPersonal alTerminar={() => {}} />
      </MemoryRouter>,
    );
    expect(screen.queryByText(/Acceso de tu personal/)).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('/staff/');
  });
});

describe('B5 · chips', () => {
  function Tabla({ inicial }: { inicial: Borrador }) {
    const [b, setB] = useState(inicial);
    return <PasoRevision borrador={b} alCambiar={(f) => setB(f)} alContinuar={() => {}} />;
  }

  it('pegar «Lácteos, huevo» crea dos chips; una clave vacía o demasiado larga se queda escrita y avisa', async () => {
    const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<Tabla inicial={aBorrador(menuSemilla)} />);
    const pastor = screen.getAllByLabelText('Platillo').find((el) => (el as HTMLInputElement).value === 'Pastor')!.closest('li') as HTMLElement;
    const campo = within(pastor).getByRole('textbox', { name: 'Alérgenos' });
    await u.click(campo);
    await u.paste('Lácteos, huevo');
    await u.keyboard('{Enter}');
    const lista = within(within(pastor).getByRole('list', { name: 'Alérgenos' }));
    expect(lista.getByText('Lácteos')).toBeInTheDocument();
    expect(lista.getByText('Huevo')).toBeInTheDocument();
    await u.type(campo, '麩質{Enter}');
    expect(within(pastor).getByRole('status')).toHaveTextContent('No pudimos usar «麩質»');
    expect(campo).toHaveValue('麩質');
    await u.clear(campo);
    await u.paste('a'.repeat(50));
    await u.keyboard('{Enter}');
    expect(within(pastor).getByRole('status')).toHaveTextContent('es muy largo (máximo 40 letras)');
    expect(campo).toHaveValue('a'.repeat(50));
    expect(lista.getAllByRole('listitem')).toHaveLength(2);
  });

  it('al llegar a 30 chips avisa en lugar de ignorar en silencio', async () => {
    const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const base = aBorrador(menuSemilla);
    const pastor = base.categorias[0]!.platillos[0]!;
    const lleno = operaciones.editarPlatillo(base, pastor.clave, { alergenos: Array.from({ length: 29 }, (_, i) => `a${i}`) });
    render(<Tabla inicial={lleno} />);
    const fila = screen.getAllByLabelText('Platillo').find((el) => (el as HTMLInputElement).value === 'Pastor')!.closest('li') as HTMLElement;
    const campo = within(fila).getByRole('textbox', { name: 'Alérgenos' });
    await u.click(campo);
    await u.paste('uno, dos');
    await u.keyboard('{Enter}');
    expect(within(fila).getByRole('status')).toHaveTextContent('Máximo 30');
    expect(within(within(fila).getByRole('list', { name: 'Alérgenos' })).getAllByRole('listitem')).toHaveLength(30);
  });
});

describe('A2 · rendimiento de la tabla de revisión', () => {
  function grande(n: number): Borrador {
    const categorias = [categoriaVacia('Cat 1'), categoriaVacia('Cat 2')];
    for (let i = 0; i < n; i += 1) {
      categorias[i % 2]!.platillos.push({ ...platilloVacio(), nombre: `Plato ${i}`, precio: String(10 + i) });
    }
    return { moneda: 'MXN', avisos: [], notas: [], marcados: 0, categorias };
  }
  function Tabla({ inicial }: { inicial: Borrador }) {
    const [b, setB] = useState(inicial);
    // `setB` es estable: las filas memorizadas no dependen del borrador entero.
    return <PasoRevision borrador={b} alCambiar={setB} alContinuar={() => {}} />;
  }

  it('teclear en un platillo vuelve a renderizar esa fila y ninguna otra', async () => {
    const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<Tabla inicial={grande(30)} />);
    const antes = instrumentacion.filas;
    expect(antes).toBeGreaterThanOrEqual(30);
    const campo = screen.getAllByLabelText('Platillo').find((el) => (el as HTMLInputElement).value === 'Plato 7')!;
    await u.type(campo, 'abc');
    // 3 teclas → 3 renders de UNA fila (no 3 × 30).
    expect(instrumentacion.filas - antes).toBe(3);
  });

  it('con más de 40 platillos sólo la primera categoría arranca abierta y se puede abrir otra', async () => {
    const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    instrumentacion.filas = 0;
    render(<Tabla inicial={grande(60)} />);
    expect(instrumentacion.filas).toBe(30);
    expect(screen.getAllByLabelText('Platillo')).toHaveLength(30);
    await u.click(screen.getByRole('button', { name: /Mostrar 30 platillos de Cat 2/ }));
    expect(screen.getAllByLabelText('Platillo')).toHaveLength(60);
  });

  it('un error en una categoría cerrada la abre al intentar continuar', async () => {
    const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const b = grande(60);
    b.categorias[1]!.platillos[0]!.precio = '';
    render(<Tabla inicial={b} />);
    expect(screen.getAllByLabelText('Platillo')).toHaveLength(30);
    await u.click(screen.getByRole('button', { name: 'Continuar' }));
    expect(await screen.findByText('Falta el precio.')).toBeInTheDocument();
    expect(screen.getAllByLabelText('Platillo')).toHaveLength(60);
  });

  it('con 400 platillos teclear sigue siendo ágil (una fila por tecla)', async () => {
    const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<Tabla inicial={grande(400)} />);
    await u.click(screen.getByRole('button', { name: /Mostrar 200 platillos de Cat 2/ }));
    const antes = instrumentacion.filas;
    const campo = screen.getAllByLabelText('Platillo').find((el) => (el as HTMLInputElement).value === 'Plato 100')!;
    await u.type(campo, 'x');
    expect(instrumentacion.filas - antes).toBe(1);
  });
});
