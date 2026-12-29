import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import {
  crearServicioAjustesSimulado,
  restauranteSemilla,
  type AjustesSimulado,
  type OpcionesAjustesSimulado,
} from '../../mocks/servicioAjustesSimulado';
import type { Restaurante } from '../armazon/RestauranteActivo';
import { CopiarEnlace, esUrlWeb } from '../gestion/CopiarEnlace';
import { olvidarLoQueEstaEnDuda, SIN_CONFIRMAR } from '../gestion/useGuardadoConDuda';
import { cambiosDe, PantallaAjustesConServicio } from './PantallaAjustes';

/** Como el panel: lo guardado vuelve como la nueva versión del restaurante activo. */
function Anfitrion({ sim, inicial, guardados }: { sim: AjustesSimulado; inicial: Restaurante; guardados: Restaurante[] }) {
  const [restaurante, setRestaurante] = useState(inicial);
  return (
    <PantallaAjustesConServicio
      avisoEquipo={null}
      servicio={sim.servicio}
      restaurante={restaurante}
      alGuardar={(r) => {
        guardados.push(r);
        setRestaurante(r);
      }}
      pie={<button type="button">Salir</button>}
    />
  );
}

function montar(opciones: OpcionesAjustesSimulado = {}) {
  const sim = crearServicioAjustesSimulado(opciones);
  const guardados: Restaurante[] = [];
  const u = userEvent.setup();
  // `userEvent.setup()` instala su propio portapapeles: el de la prueba se pone después.
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: escribir }, configurable: true });
  const vista = render(
    <MemoryRouter>
      <Anfitrion sim={sim} inicial={opciones.restaurante ?? restauranteSemilla} guardados={guardados} />
    </MemoryRouter>,
  );
  return { sim, u, guardados, ...vista };
}
const campo = (nombre: string | RegExp) => screen.getByLabelText(nombre);
const guardar = () => screen.getByRole('button', { name: 'Guardar cambios' });
let escribir: ReturnType<typeof vi.fn>;

beforeEach(() => {
  olvidarLoQueEstaEnDuda(); // vive fuera de la pantalla a propósito: cada prueba empieza sin nada por aclarar
  escribir = vi.fn(async () => {});
});
afterEach(() => vi.restoreAllMocks());

/** La línea de lo que falta, encima de los campos. */
const falta = () => screen.queryByText(/^(Falta|Faltan) tus? /);

describe('domicilio y teléfono (T-4.110)', () => {
  const sin = (cambios: Partial<Restaurante>): OpcionesAjustesSimulado => ({ restaurante: { ...restauranteSemilla, ...cambios } });

  // @ac AC-48.11
  it('los dos campos dicen quién los va a ver', () => {
    montar();
    for (const nombre of ['Domicilio', 'Teléfono']) {
      expect(campo(nombre)).toHaveAccessibleDescription('Lo ven tus comensales al pie del menú.');
    }
  });

  // @ac AC-48.12
  it.each([
    [{ direccion: null, telefono: null }, 'Faltan tu domicilio y tu teléfono: sin ellos, tus comensales no ven al pie del menú dónde estás ni cómo llamarte.'],
    [{ direccion: '', telefono: '55 1234 5678' }, 'Falta tu domicilio: sin él, tus comensales no ven al pie del menú dónde estás.'],
    [{ direccion: 'Calle 1', telefono: '' }, 'Falta tu teléfono: sin él, tus comensales no ven al pie del menú cómo llamarte.'],
  ])('con %o dice cuál falta y por qué, y deja guardar lo demás', async (datos, linea) => {
    const { sim, u } = montar(sin(datos));
    expect(screen.getByText(linea)).toBeInTheDocument();
    await u.clear(campo('Nombre'));
    await u.type(campo('Nombre'), 'Otro');
    await u.click(guardar());
    await screen.findByText('Cambios guardados.');
    expect(sim.ultima('cambiar')!.argumentos[0]).toStrictEqual({ nombre: 'Otro' });
  });

  // @ac AC-48.12
  it('con los dos no dice nada, y la línea se quita al guardar el que faltaba', async () => {
    const completo = montar();
    expect(falta()).toBeNull();
    completo.unmount();
    const { u } = montar(sin({ telefono: null }));
    await u.type(campo('Teléfono'), '55 9999 0000');
    expect(falta()).not.toBeNull(); // habla de lo guardado, no de lo que se está escribiendo
    await u.click(guardar());
    await screen.findByText('Cambios guardados.');
    expect(falta()).toBeNull();
  });

  // @ac AC-48.11
  it('no manda un teléfono que no se puede marcar', async () => {
    const { sim, u } = montar();
    await u.clear(campo('Teléfono'));
    await u.type(campo('Teléfono'), '55 1234 5678 ext 2');
    await u.click(guardar());
    expect(campo('Teléfono')).toHaveAttribute('aria-invalid', 'true');
    expect(campo('Teléfono')).toHaveAccessibleDescription(
      'Escribe un teléfono que se pueda marcar, como 55 1234 5678: sólo el número, sin extensión.',
    );
    expect(sim.veces('cambiar')).toBe(0);
  });

  // @ac AC-48.11
  it('un teléfono guardado antes que no se puede marcar avisa y no impide guardar lo demás', async () => {
    const { sim, u } = montar(sin({ telefono: 'pregunta por Ana' }));
    expect(campo('Teléfono')).toHaveAccessibleDescription(
      'Tus comensales lo leen, pero no pueden tocarlo para llamar. Escribe sólo el número, como 55 1234 5678.',
    );
    await u.clear(campo('Domicilio'));
    await u.type(campo('Domicilio'), 'Calle 2');
    await u.click(guardar());
    await screen.findByText('Cambios guardados.');
    expect(sim.ultima('cambiar')!.argumentos[0]).toStrictEqual({ direccion: 'Calle 2' });
  });
});

describe('datos del restaurante (US-21)', () => {
  it('muestra lo que hay y deja «Guardar cambios» apagado hasta que algo cambie', async () => {
    montar();
    expect(campo('Nombre')).toHaveValue('Taquería El Paso');
    expect(campo('Domicilio')).toHaveValue('Av. Juárez 120, Centro');
    expect(campo('Teléfono')).toHaveValue('55 1234 5678');
    expect(campo('Correo')).toHaveValue('hola@elpaso.mx');
    expect(campo(/Logo/)).toHaveValue('');
    expect(guardar()).toBeDisabled();
  });

  it('el PATCH lleva sólo los campos que cambiaron; vaciar uno opcional lo manda como null', async () => {
    const { sim, u, guardados } = montar();
    await u.clear(campo('Teléfono'));
    await u.type(campo('Teléfono'), '55 9999 0000');
    await u.clear(campo('Domicilio'));
    await u.click(guardar());
    expect(await screen.findByText('Cambios guardados.')).toBeInTheDocument();
    expect(sim.ultima('cambiar')!.argumentos[0]).toStrictEqual({ telefono: '55 9999 0000', direccion: null });
    expect(guardados).toHaveLength(1);
    expect(guardados[0]!.telefono).toBe('55 9999 0000');
    // Tras guardar, el formulario parte de lo guardado y vuelve a apagarse.
    expect(guardar()).toBeDisabled();
    expect(campo('Domicilio')).toHaveValue('');
  });

  it('cambiosDe ignora espacios sobrantes y no manda lo que no cambió', () => {
    const v = { nombre: ' Taquería El Paso ', direccion: 'Av. Juárez 120, Centro', telefono: '55 1234 5678', email: 'hola@elpaso.mx', logo_url: '' };
    expect(cambiosDe(restauranteSemilla, v)).toStrictEqual({});
    expect(cambiosDe(restauranteSemilla, { ...v, nombre: 'Nuevo' })).toStrictEqual({ nombre: 'Nuevo' });
    expect(cambiosDe(restauranteSemilla, { ...v, logo_url: ' https://a.mx/l.png ' })).toStrictEqual({ logo_url: 'https://a.mx/l.png' });
  });

  it('no envía un nombre vacío', async () => {
    const { sim, u } = montar();
    await u.clear(campo('Nombre'));
    await u.click(guardar());
    expect(await screen.findByText('Escribe el nombre de tu restaurante.')).toBeInTheDocument();
    expect(sim.veces('cambiar')).toBe(0);
  });

  it.each([
    ['http://logo.example.com/a.png'],
    ['javascript:alert(1)'],
    ['https://usuario:clave@logo.example.com/a.png'],
    ['logo.png'],
  ])('rechaza el logo «%s» en el cliente (sólo https)', async (url) => {
    const { sim, u } = montar();
    await u.type(campo(/Logo/), url);
    await u.click(guardar());
    expect(await screen.findByText(/debe empezar con https:\/\//)).toBeInTheDocument();
    expect(campo(/Logo/)).toHaveAttribute('aria-invalid', 'true');
    expect(sim.veces('cambiar')).toBe(0);
  });

  it('guarda un logo https', async () => {
    const { sim, u } = montar();
    await u.type(campo(/Logo/), 'https://logo.example.com/a.png');
    await u.click(guardar());
    await screen.findByText('Cambios guardados.');
    expect(sim.ultima('cambiar')!.argumentos[0]).toStrictEqual({ logo_url: 'https://logo.example.com/a.png' });
  });

  it('rechaza un correo mal escrito', async () => {
    const { sim, u } = montar();
    await u.clear(campo('Correo'));
    await u.type(campo('Correo'), 'sin-arroba');
    await u.click(guardar());
    expect(await screen.findByText(/Escribe un correo válido/)).toBeInTheDocument();
    expect(sim.veces('cambiar')).toBe(0);
  });

  it('dice para qué es el correo y qué pasa sin él, y no guarda dos direcciones en el campo (T-4.29)', async () => {
    const { sim, u } = montar();
    expect(campo('Correo')).toHaveAccessibleDescription(
      'Aquí te avisamos si una comanda lleva más de 10 minutos sin atender. Sin correo no hay respaldo si tu teléfono está apagado.',
    );
    await u.clear(campo('Correo'));
    await u.type(campo('Correo'), 'hola@elpaso.mx, gerente@elpaso.mx');
    await u.click(guardar());
    expect(await screen.findByText(/Escribe un correo válido, uno solo/)).toBeInTheDocument();
    expect(sim.veces('cambiar')).toBe(0);
    // Vaciarlo es la forma de dejar de recibir los avisos: el servidor lo recibe como null.
    await u.clear(campo('Correo'));
    await u.click(guardar());
    await screen.findByText('Cambios guardados.');
    expect(sim.ultima('cambiar')!.argumentos[0]).toStrictEqual({ email: null });
  });

  it('un correo guardado que no es una dirección avisa y no impide guardar lo demás (T-4.29)', async () => {
    const viejo = { ...restauranteSemilla, email: 'hola@elpaso.mx, gerente@elpaso.mx' };
    const { sim, u } = montar({ restaurante: viejo });
    expect(campo('Correo')).toHaveAttribute('aria-invalid', 'true');
    expect(campo('Correo')).toHaveAccessibleDescription(/Por este correo no llega ningún aviso/);
    await u.clear(campo('Teléfono'));
    await u.type(campo('Teléfono'), '55 9999 0000');
    await u.click(guardar());
    await screen.findByText('Cambios guardados.');
    expect(sim.ultima('cambiar')!.argumentos[0]).toStrictEqual({ telefono: '55 9999 0000' });
    expect(campo('Correo')).toHaveAccessibleDescription(/Por este correo no llega ningún aviso/);
    // En cuanto lo toca, vuelve la regla de siempre: otro mal escrito no se guarda y uno bueno sí.
    await u.clear(campo('Correo'));
    await u.type(campo('Correo'), 'hola@elpaso');
    expect(campo('Correo')).not.toHaveAttribute('aria-invalid');
    await u.click(guardar());
    expect(await screen.findByText(/Escribe un correo válido, uno solo/)).toBeInTheDocument();
    expect(sim.veces('cambiar')).toBe(1);
    await u.type(campo('Correo'), '.mx');
    await u.click(guardar());
    await waitFor(() => expect(sim.veces('cambiar')).toBe(2));
    expect(sim.ultima('cambiar')!.argumentos[0]).toStrictEqual({ email: 'hola@elpaso.mx' });
  });

  it('un 422 del servidor sobre un campo se muestra junto a ese campo, sin «detail»', async () => {
    const { sim, u } = montar();
    sim.fallarUnaVez(
      'cambiar',
      new ErrorApi(422, 'PAYLOAD_INVALIDO', 'Datos inválidos', {
        errores: [{ campo: 'body.telefono', mensaje: 'Ese teléfono es muy largo.', tipo: 'string_too_long' }],
      }),
    );
    await u.clear(campo('Teléfono'));
    await u.type(campo('Teléfono'), '55 9999 0000');
    await u.click(guardar());
    await waitFor(() => expect(campo('Teléfono')).toHaveAttribute('aria-invalid', 'true'));
    expect(campo('Teléfono')).toHaveAccessibleDescription('Ese teléfono es muy largo.');
    expect(screen.queryByText('Cambios guardados.')).toBeNull();
  });

  // T-4.63: sin red lee antes de hablar; aquí lee que sigue lo de antes.
  it('un error de red muestra el mensaje y conserva lo escrito para reintentar', async () => {
    const { sim, u } = montar();
    sim.fallarUnaVez('cambiar', new ErrorApi(0, 'SIN_RED', 'No pudimos conectar con Carta.'));
    await u.clear(campo('Nombre'));
    await u.type(campo('Nombre'), 'Otro nombre');
    await u.click(guardar());
    expect(await screen.findByRole('alert')).toHaveTextContent(SIN_CONFIRMAR);
    expect(campo('Nombre')).toHaveValue('Otro nombre');
    await u.click(guardar());
    expect(await screen.findByText('Cambios guardados.')).toBeInTheDocument();
  });
});

describe('enlaces públicos', () => {
  it('no publica ninguna URL de mesa: el código de la mesa es su credencial (A1)', async () => {
    const { container } = montar();
    await screen.findByRole('button', { name: 'Copiar entrada del personal' });
    expect(container.innerHTML).not.toContain('/m/');
    expect(container.innerHTML).not.toContain('codigo_publico');
    expect(screen.queryByText(/ejemplo: la mesa 1/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Copiar menú/ })).toBeNull();
    // Y dice por dónde entran los comensales.
    expect(screen.getByText(/Tus comensales abren el menú con el QR de cada mesa/)).toBeInTheDocument();
    expect(screen.queryByText(/Fase 2/)).not.toBeInTheDocument();
  });

  // Una API de antes (marcha atrás con la pestaña abierta) no manda `enlace_personal`.
  // @ac AC-43.9
  it('sin el enlace en la respuesta no enseña un enlace vacío ni ofrece copiar «undefined»', async () => {
    const { enlace_personal: _sinEl, ...restaurante } = restauranteSemilla;
    montar({ restaurante: restaurante as Restaurante });
    expect(await screen.findByRole('link', { name: 'Ir a Mesas' })).toBeInTheDocument();
    expect(screen.queryByText('Entrada del personal')).toBeNull();
    expect(screen.queryByRole('button', { name: /Copiar entrada/ })).toBeNull();
  });

  it('no pide mesas al servidor: Ajustes ya no depende de ellas', async () => {
    const { sim } = montar();
    await screen.findByRole('button', { name: 'Copiar entrada del personal' });
    expect(sim.llamadas.map((l) => l.metodo)).toEqual(['correo']); // cómo está el correo (T-4.58), y nada más
  });

  it('«Mesas» es un enlace del router (no recarga la página ni tira el token) y mide ≥ 44 px por CSS', async () => {
    montar();
    const enlace = screen.getByRole('link', { name: 'Ir a Mesas' });
    expect(enlace).toHaveAttribute('href', '/admin/mesas');
    expect(enlace.className).toContain('enlaceTocable');
    const fuente = await import('node:fs').then((fs) => fs.readFileSync('src/admin/gestion/Gestion.module.css', 'utf8'));
    expect(fuente).toMatch(/\.enlaceTocable,\s*a\.url \{[^}]*min-height: var\(--tactil\)/);
  });

  // @ac AC-43.9
  it('la entrada del personal es la que da el servidor, en la dirección de la carta, no en la del panel', async () => {
    const { u } = montar();
    expect(screen.getByText('Entrada del personal')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'https://carta.cooking/staff/taqueria-el-paso' })).toBeInTheDocument();
    await u.click(await screen.findByRole('button', { name: 'Copiar entrada del personal' }));
    expect(escribir).toHaveBeenCalledWith('https://carta.cooking/staff/taqueria-el-paso');
    expect(escribir.mock.calls[0]![0]).not.toContain(window.location.host);
    // El nombre dice lo mismo que se ve (WCAG 2.5.3, T-4.69).
    expect(screen.getByRole('button', { name: 'Copiado entrada del personal' })).toHaveTextContent('Copiado');
  });

  it('si el navegador no deja copiar lo dice y el enlace sigue a la vista', async () => {
    escribir.mockRejectedValue(new Error('denegado'));
    const { u } = montar();
    await u.click(await screen.findByRole('button', { name: 'Copiar entrada del personal' }));
    expect(await screen.findByText(/No pudimos copiar/)).toBeInTheDocument();
    expect(screen.getByText(/staff\/taqueria-el-paso/)).toBeInTheDocument();
  });
});

describe('CopiarEnlace', () => {
  it('vuelve a «Copiar» a los 2,5 s y no deja el temporizador al desmontar', async () => {
    vi.useFakeTimers();
    try {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: escribir }, configurable: true });
      const vista = render(
        <ul>
          <CopiarEnlace etiqueta="Entrada" url="https://carta.cooking/staff/x" />
        </ul>,
      );
      await act(async () => screen.getByRole('button', { name: 'Copiar entrada' }).click());
      expect(screen.getByRole('button', { name: 'Copiado entrada' })).toHaveTextContent('Copiado');
      await act(async () => vi.advanceTimersByTime(2400));
      expect(screen.getByRole('button', { name: 'Copiado entrada' })).toHaveTextContent('Copiado');
      await act(async () => vi.advanceTimersByTime(200));
      expect(screen.getByRole('button', { name: 'Copiar entrada' })).toHaveTextContent('Copiar');
      expect(screen.getByRole('button', { name: 'Copiar entrada' })).not.toHaveTextContent('Copiado');
      await act(async () => screen.getByRole('button', { name: 'Copiar entrada' }).click());
      vista.unmount();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['https://carta.cooking/staff/x', true],
    ['javascript:alert(1)', false],
    ['data:text/html,<b>x</b>', false],
    ['ftp://x.mx/a', false],
  ])('esUrlWeb(%s) = %s', (url, esperado) => {
    expect(esUrlWeb(url)).toBe(esperado);
  });

  it('http sólo se vuelve vínculo en desarrollo', () => {
    vi.stubEnv('DEV', true);
    expect(esUrlWeb('http://localhost:8000/staff/x')).toBe(true);
    vi.stubEnv('DEV', false);
    expect(esUrlWeb('http://carta.cooking/staff/x')).toBe(false);
    vi.unstubAllEnvs();
  });
});

describe('largos por puntos de código (B5)', () => {
  it('los campos no llevan maxLength del DOM y un nombre de 200 emojis cabe, 201 no', async () => {
    const { sim, u } = montar();
    for (const nombre of ['Nombre', 'Domicilio', 'Teléfono', 'Correo', /Logo/]) expect(campo(nombre)).not.toHaveAttribute('maxlength');
    await u.clear(campo('Nombre'));
    await u.click(campo('Nombre'));
    await u.paste('😀'.repeat(201));
    await u.click(guardar());
    expect(await screen.findByText('Admite hasta 200 caracteres.')).toBeInTheDocument();
    expect(sim.veces('cambiar')).toBe(0);
    await u.clear(campo('Nombre'));
    await u.click(campo('Nombre'));
    await u.paste('😀'.repeat(200));
    await u.click(guardar());
    await screen.findByText('Cambios guardados.');
    expect(sim.ultima('cambiar')!.argumentos[0]).toStrictEqual({ nombre: '😀'.repeat(200) });
  });

  it('teléfono de 21 puntos de código no se envía', async () => {
    const { sim, u } = montar();
    await u.clear(campo('Teléfono'));
    await u.type(campo('Teléfono'), '1'.repeat(21));
    await u.click(guardar());
    expect(await screen.findByText('Admite hasta 20 caracteres.')).toBeInTheDocument();
    expect(sim.veces('cambiar')).toBe(0);
  });
});
