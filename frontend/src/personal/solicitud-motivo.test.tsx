import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { avanzar } from './utilesPrueba';

import { montarMesa, screen } from './utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
});
afterEach(() => vi.useRealTimers());

const CON_CARGOS = [{ alias: 'Ana', orden: 'lista' as const, consumo: 14500 }];
const SIN_CARGOS = [{ alias: 'Ana', orden: 'armando' as const }];
const PAGADA = [{ alias: 'Ana', cuenta: 'pagada' as const, consumo: 100 }];
const idSesion = (n: number) => `00000000-0000-4000-8000-0f${String(n).padStart(10, '0')}`;
const nombres = (barra: Element) => Array.from(barra.querySelectorAll('button')).map((b) => b.textContent);
const botones = () => screen.getAllByRole('button').map((b) => b.textContent);

describe('motivo de la solicitud de entrada', () => {
  // @ac AC-33.10
  it.each([
    ['entrada_cerrada', 'la entrada está cerrada'],
    ['rojo', 'la mesa lleva mucho sin movimiento'],
    ['fuera_de_horario', 'fuera de horario'],
    ['muchas_entradas', 'muchas entradas desde la misma red'],
  ] as const)('la tarjeta dice el motivo %s', async (motivo, texto) => {
    await montarMesa(2, (o) => {
      o.abrirMesa(2, SIN_CARGOS);
      o.crearSolicitud(2, 'Luis', motivo, false);
    });
    expect(screen.getByText(new RegExp(`quiere entrar a la mesa · ${texto}`))).toBeInTheDocument();
  });

  // @ac AC-33.10
  it('un motivo desconocido sale igual, sin texto de motivo', async () => {
    await montarMesa(2, (o) => {
      o.abrirMesa(2, SIN_CARGOS);
      o.crearSolicitud(2, 'Luis', 'otro_motivo' as never, false);
      o.crearSolicitud(2, 'Raúl', 'constructor' as never, false);
    });
    expect(screen.queryByText(/function|Object/)).not.toBeInTheDocument();
    expect(screen.getByText('Raúl').parentElement).toHaveTextContent(/^Raúlquiere entrar a la mesa$/);
    expect(screen.getByText('Luis')).toBeInTheDocument();
    expect(screen.getAllByText('quiere entrar a la mesa')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Aprobar a Luis' })).toBeInTheDocument();
  });
});

describe('solicitud con la mesa en rojo', () => {
  // @ac AC-33.10
  it('fuera de rojo: Aprobar es la primera acción y no se ofrece cerrar', async () => {
    await montarMesa(2, (o) => {
      o.abrirMesa(2, SIN_CARGOS);
      o.ultimaAccion(2, 5);
      o.crearSolicitud(2, 'Luis', 'entrada_cerrada', false);
    });
    const barra = screen.getByRole('button', { name: 'Aprobar a Luis' }).parentElement!;
    expect(Array.from(barra.querySelectorAll('button')).map((b) => b.textContent)).toEqual(['Aprobar', 'Rechazar']);
  });

  // @ac AC-33.10
  it('en rojo y sin cargos: «Liberar» va primero, «Aprobar» segundo, y liberar cierra la sesión anterior', async () => {
    const { op, u } = await montarMesa(2, (o) => {
      o.abrirMesa(2, SIN_CARGOS);
      o.ultimaAccion(2, 60);
      o.crearSolicitud(2, 'Luis', 'rojo', false);
    });
    const barra = screen.getByRole('button', { name: 'Aprobar a Luis' }).parentElement!;
    expect(Array.from(barra.querySelectorAll('button')).map((b) => b.textContent)).toEqual(['Liberar', 'Aprobar', 'Rechazar']);
    await u.click(within0(barra, 'Liberar'));
    await screen.findByText('Liberar la mesa', { selector: 'h2, h3, strong, p' }).catch(() => undefined);
    const confirmar = screen.getAllByRole('button', { name: 'Liberar' });
    await u.click(confirmar[confirmar.length - 1]!);
    await vi.waitFor(() => expect(op.llamadas.some((l) => l.metodo === 'liberar')).toBe(true));
  });

  // @ac AC-33.10
  it('en rojo y pagada: «Mesa limpia» va primero', async () => {
    await montarMesa(2, (o) => {
      o.abrirMesa(2, PAGADA);
      o.ultimaAccion(2, 60);
      o.crearSolicitud(2, 'Luis', 'rojo', false);
    });
    const barra = screen.getByRole('button', { name: 'Aprobar a Luis' }).parentElement!;
    expect(Array.from(barra.querySelectorAll('button')).map((b) => b.textContent)).toEqual(['Mesa limpia', 'Aprobar', 'Rechazar']);
  });

  // @ac AC-33.10
  it('en rojo con cargos y sin permiso de liberar con cargos: sólo Aprobar y Rechazar', async () => {
    await montarMesa(
      2,
      (o) => {
        o.abrirMesa(2, CON_CARGOS);
        o.ultimaAccion(2, 60);
        o.crearSolicitud(2, 'Luis', 'rojo', false);
      },
      { permisos: ['resolver_solicitud'] },
    );
    const barra = screen.getByRole('button', { name: 'Aprobar a Luis' }).parentElement!;
    expect(Array.from(barra.querySelectorAll('button')).map((b) => b.textContent)).toEqual(['Aprobar', 'Rechazar']);
    expect(botones()).not.toContain('Liberar');
  });
});

function within0(raiz: Element, nombre: string): HTMLElement {
  const b = Array.from(raiz.querySelectorAll('button')).find((x) => x.textContent === nombre);
  if (!b) throw new Error(`sin botón ${nombre}`);
  return b;
}

describe('ofrecer cerrar sólo por una solicitud de rojo', () => {
  // @ac AC-33.10
  it.each([
    [45, 'muchas_entradas'],
    [60, 'entrada_cerrada'],
    [60, 'fuera_de_horario'],
  ] as const)('con la mesa a %i min y el motivo %s no se ofrece cerrar y Aprobar es la primaria', async (min, motivo) => {
    await montarMesa(2, (o) => {
      o.abrirMesa(2, SIN_CARGOS);
      o.ultimaAccion(2, min);
      o.crearSolicitud(2, 'Luis', motivo, false);
    });
    const barra = screen.getByRole('button', { name: 'Aprobar a Luis' }).parentElement!;
    expect(nombres(barra)).toEqual(['Aprobar', 'Rechazar']);
    expect(screen.getByRole('button', { name: 'Aprobar a Luis' }).className).not.toBe(screen.getByRole('button', { name: 'Rechazar a Luis' }).className);
  });

  // @ac AC-33.10
  it('Aprobar es secundaria cuando se ofrece cerrar (como Rechazar) y primaria si no (como Liberar)', async () => {
    await montarMesa(2, (o) => {
      o.abrirMesa(2, SIN_CARGOS);
      o.ultimaAccion(2, 60);
      o.crearSolicitud(2, 'Luis', 'rojo', false);
    });
    const aprobar = screen.getByRole('button', { name: 'Aprobar a Luis' });
    expect(aprobar.className).toBe(screen.getByRole('button', { name: 'Rechazar a Luis' }).className);
    expect(aprobar.className).not.toBe(within0(aprobar.parentElement!, 'Liberar').className);
  });

  // @ac AC-33.10
  it('en rojo y pagada sin el permiso de mesa limpia: sólo Aprobar y Rechazar', async () => {
    await montarMesa(
      2,
      (o) => {
        o.abrirMesa(2, PAGADA);
        o.ultimaAccion(2, 60);
        o.crearSolicitud(2, 'Luis', 'rojo', false);
      },
      { permisos: ['resolver_solicitud'] },
    );
    const barra = screen.getByRole('button', { name: 'Aprobar a Luis' }).parentElement!;
    expect(nombres(barra)).toEqual(['Aprobar', 'Rechazar']);
  });
});

describe('la hoja de cerrar fija su sesión y caduca con su condición', () => {
  // @ac AC-33.10
  it('desde la barra: si la mesa pasa a una sesión nueva con la hoja abierta, la hoja se cierra y no se libera la nueva', async () => {
    const { op, u } = await montarMesa(2, (o) => {
      o.abrirMesa(2, SIN_CARGOS);
    });
    await u.click(screen.getByRole('button', { name: 'Liberar la mesa' }));
    await screen.findByRole('dialog');
    // Otro mesero libera la sesión 1 y alguien abre la 2; el aviso hace que el teléfono vuelva a leer.
    op.abrirMesa(2, SIN_CARGOS, { sesion_id: '00000000-0000-4000-8000-0f00000000ff' });
    op.crearSolicitud(2, 'Otro', 'entrada_cerrada');
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByText(/Esta mesa cambió mientras la veías/)).toBeInTheDocument();
    expect(op.llamadas.some((l) => l.metodo === 'liberar')).toBe(false);
  });

  // @ac AC-33.10
  it('desde la tarjeta: al confirmar se manda la sesión que se vio al abrir la hoja', async () => {
    const { op, u } = await montarMesa(2, (o) => {
      o.abrirMesa(2, SIN_CARGOS);
      o.ultimaAccion(2, 60);
      o.crearSolicitud(2, 'Luis', 'rojo', false);
    });
    await u.click(within0(screen.getByRole('button', { name: 'Aprobar a Luis' }).parentElement!, 'Liberar'));
    await u.click(within0(await screen.findByRole('dialog'), 'Liberar'));
    await vi.waitFor(() => expect(op.llamadas.some((l) => l.metodo === 'liberar')).toBe(true));
    expect(op.llamadas.filter((l) => l.metodo === 'liberar').every((l) => l.argumentos[1] === idSesion(2))).toBe(true);
  });

  // @ac AC-33.10
  it('si la mesa sale de rojo con la hoja abierta, la hoja se cierra y no se libera', async () => {
    const { op, u } = await montarMesa(2, (o) => {
      o.abrirMesa(2, SIN_CARGOS);
      o.ultimaAccion(2, 60);
      o.crearSolicitud(2, 'Luis', 'rojo', false);
    });
    await u.click(within0(screen.getByRole('button', { name: 'Aprobar a Luis' }).parentElement!, 'Liberar'));
    await screen.findByRole('dialog');
    op.ultimaAccion(2, 1);
    op.crearSolicitud(2, 'Otro', 'entrada_cerrada'); // avisa: el teléfono vuelve a leer
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByText(/Esta mesa cambió mientras la veías/)).toBeInTheDocument();
    expect(op.llamadas.some((l) => l.metodo === 'liberar')).toBe(false);
  });

  // @ac AC-33.10
  it('si aparecen cargos con la hoja abierta, el primer toque sólo lo enseña', async () => {
    const { op, u } = await montarMesa(2, (o) => {
      o.abrirMesa(2, SIN_CARGOS);
      o.ultimaAccion(2, 60);
      o.crearSolicitud(2, 'Luis', 'rojo', false);
    });
    await u.click(within0(screen.getByRole('button', { name: 'Aprobar a Luis' }).parentElement!, 'Liberar'));
    const hoja = await screen.findByRole('dialog');
    op.silenciarAvisos();
    op.abrirMesa(2, CON_CARGOS);
    op.ultimaAccion(2, 60);
    // La hoja sigue (misma sesión, sigue en rojo) pero ahora hay consumo: el toque que venía en camino sólo lo enseña.
    op.silenciarAvisos(false);
    op.crearSolicitud(2, 'Otro', 'rojo');
    await avanzar(300);
    await vi.waitFor(() => expect(within0(hoja, 'Ver cómo quedó')).toBeInTheDocument());
    await u.click(within0(hoja, 'Ver cómo quedó'));
    expect(op.llamadas.some((l) => l.metodo === 'liberar')).toBe(false);
    await u.click(within0(await screen.findByRole('dialog'), 'Liberar con cargos'));
    await vi.waitFor(() => expect(op.llamadas.some((l) => l.metodo === 'liberar' && l.argumentos[2] === true)).toBe(true));
  });
});

describe('una sola acción sobre la tarjeta en rojo', () => {
  // @ac AC-33.10
  it('con Aprobar en vuelo, Liberar no abre su hoja; con la hoja abierta, Aprobar y Rechazar no responden', async () => {
    const { op, u } = await montarMesa(2, (o) => {
      o.abrirMesa(2, SIN_CARGOS);
      o.ultimaAccion(2, 60);
      o.crearSolicitud(2, 'Luis', 'rojo', false);
    });
    const barra = () => screen.getByRole('button', { name: 'Aprobar a Luis', hidden: true }).parentElement!;
    // Hoja abierta: Aprobar y Rechazar quedan deshabilitados.
    await u.click(within0(barra(), 'Liberar'));
    await screen.findByRole('dialog');
    expect(screen.getByRole('button', { name: 'Aprobar a Luis', hidden: true })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Rechazar a Luis', hidden: true })).toBeDisabled();
    expect(op.llamadas.some((l) => l.metodo === 'aprobar' || l.metodo === 'rechazar')).toBe(false);
  });

  // @ac AC-33.10
  it('con Aprobar en vuelo, «Liberar» está deshabilitado', async () => {
    const { op, u } = await montarMesa(2, (o) => {
      o.abrirMesa(2, SIN_CARGOS);
      o.ultimaAccion(2, 60);
      o.crearSolicitud(2, 'Luis', 'rojo', false);
    });
    op.silenciarAvisos();
    op.retener('aprobar');
    await u.click(screen.getByRole('button', { name: 'Aprobar a Luis' }));
    expect(within0(screen.getByRole('button', { name: 'Rechazar a Luis' }).parentElement!, 'Liberar')).toBeDisabled();
  });
});

describe('los botones no cambian de sitio bajo el dedo', () => {
  // @ac AC-33.10
  it('al cruzar el rojo, un toque en la segunda posición antes del enfriamiento no aprueba', async () => {
    const { op, u } = await montarMesa(2, (o) => {
      o.abrirMesa(2, SIN_CARGOS);
      o.ultimaAccion(2, 39);
      o.crearSolicitud(2, 'Luis', 'rojo', false);
    });
    expect(nombres(screen.getByRole('button', { name: 'Aprobar a Luis' }).parentElement!)).toEqual(['Aprobar', 'Rechazar']);
    await avanzar(95_000);
    const barra = screen.getByRole('button', { name: 'Aprobar a Luis' }).parentElement!;
    expect(nombres(barra)).toEqual(['Liberar', 'Aprobar', 'Rechazar']);
    // Quien iba a tocar «Rechazar» (la segunda posición de antes) toca ahora «Aprobar».
    await u.click(screen.getByRole('button', { name: 'Aprobar a Luis' }));
    expect(op.llamadas.some((l) => l.metodo === 'aprobar')).toBe(false);
  });
});
