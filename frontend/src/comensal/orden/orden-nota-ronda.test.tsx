/**
 * Lo que encontró la revisión de T-4.97: la nota que se escribe mientras algo viaja, la respuesta que se pierde, la orden que
 * se confirma por otro camino, lo que va en la cola al tocar «Confirmar», los caracteres que el servidor rechaza y el foco.
 */
import { pasaElFrenoDelAviso } from '../llave/utilesPrueba';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA, errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { PLATILLO_A, PLATILLO_B } from '../../mocks/servicioOrdenSimulado';
import { ordenParaSubir } from '../armado/servicioArmado';
import { notaParaEnviar } from './nota';
import CASOS from './notasDePrueba.json';
import { avanzar, abrirMiOrden, montarMesa, CONFIRMAR, abrirCantidadYNota } from './utilesPrueba';
import { MI_MESA, alMenu, hayPagina, paginaAbierta } from '../mesa/utilesPrueba';

const PLATILLO_C = '00000000-0000-4000-8000-000000001003';
const CATALOGO = {
  [PLATILLO_A]: { nombre: 'Guacamole de la casa', precio: 145 },
  [PLATILLO_B]: { nombre: 'Tostadas de atún', precio: 185 },
  [PLATILLO_C]: { nombre: 'Flan napolitano', precio: 90 },
};
const UNA_PERDIDA = 'La última nota de Guacamole de la casa no se guardó. Dísela a tu mesero.';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

type Mesa = Awaited<ReturnType<typeof montarMesa>>;

async function conPlatillos(platillos: string[] = [PLATILLO_A], opciones: Parameters<typeof montarMesa>[1] = {}) {
  const m = await montarMesa(`/m/${CODIGO_SEMILLA}/menu`, { orden: { catalogo: CATALOGO }, ...opciones });
  for (const p of platillos) await m.orden.servicio.agregar(p, 1, null);
  const hoja = await abrirMiOrden(m.u);
  await within(hoja).findByRole('button', { name: `Cantidad y nota de ${CATALOGO[platillos.at(-1)! as keyof typeof CATALOGO].nombre}` });
  await abrirCantidadYNota(m.u, hoja);
  return { ...m, hoja };
}

const campos = (hoja: HTMLElement) => within(hoja).getAllByRole<HTMLInputElement>('textbox', { name: 'Nota para la cocina' });
const campo = (hoja: HTMLElement) => campos(hoja)[0]!;
/** Abre «Cantidad y nota» del platillo `i`. Hay un solo campo a la vez y plegar el otro guarda lo suyo (T-4.148). */
const abrirDe = (hoja: HTMLElement, i = 0) => {
  const b = within(hoja).getAllByRole('button', { name: /^Cantidad y nota de / })[i]!;
  if (b.getAttribute('aria-expanded') !== 'true') fireEvent.click(b);
};
/** El campo del platillo `i`, abriéndolo. */
const campoDe = (hoja: HTMLElement, i: number) => (abrirDe(hoja, i), campo(hoja));
const escribir = (el: HTMLElement, texto: string) => fireEvent.change(el, { target: { value: texto } });
const boton = (hoja: HTMLElement, name: string | RegExp) => within(hoja).getByRole('button', { name });
const tocarConfirmar = (hoja: HTMLElement) => fireEvent.click(boton(hoja, CONFIRMAR));
const quitar = (hoja: HTMLElement, i = 0) => {
  abrirDe(hoja, i);
  fireEvent.click(within(hoja).getByRole('button', { name: 'Quitar' }));
};
const confirmada = (hoja: HTMLElement) => within(hoja).findByRole('button', { name: 'Cambiar orden' });
const notas = (m: Pick<Mesa, 'orden'>) => m.orden.orden()?.items.map((i) => i.notas);
const de = (m: Pick<Mesa, 'orden'>, metodo: string) => m.orden.llamadas.filter((l) => l.metodo === metodo);
const caida = () => errorSimulado(503, 'SERVICIO_OCUPADO', 'x');

/** El servidor guarda la nota y el teléfono no llega a saberlo: ni respuesta ni aviso de la mesa (una vez). */
function perderRespuesta(m: Pick<Mesa, 'orden' | 'entrada'>) {
  const real = m.orden.servicio.cambiar;
  m.orden.servicio.cambiar = async (itemId, cambios) => {
    m.orden.servicio.cambiar = real;
    const avisar = m.entrada.fijarMiOrden;
    m.entrada.fijarMiOrden = () => undefined;
    await real(itemId, cambios);
    m.entrada.fijarMiOrden = avisar;
    throw caida();
  };
}

describe('lo escrito mientras viaja «confirmar» no se traga (AC-10.6)', () => {
  // @ac AC-10.6
  it('el campo queda de sólo lectura, sin perder el foco, y no cambia', async () => {
    const m = await conPlatillos();
    const soltar = m.orden.retener('confirmar');
    escribir(campo(m.hoja), 'sin cebolla');
    campo(m.hoja).focus();
    tocarConfirmar(m.hoja);
    await waitFor(() => expect(de(m, 'confirmar')).toHaveLength(1));
    expect(campo(m.hoja)).toHaveAttribute('readonly');
    expect(campo(m.hoja)).toBeEnabled();
    escribir(campo(m.hoja), 'sin cebolla y soy alérgica al cacahuate');
    expect(campo(m.hoja)).toHaveValue('sin cebolla');
    await act(async () => soltar());
    await confirmada(m.hoja);
    expect(notas(m)).toEqual(['sin cebolla']);
    expect(screen.queryByText(/no se guardó/)).toBeNull();
  });

  // @ac AC-10.6
  it('si la confirmación falla, se puede volver a escribir', async () => {
    const m = await conPlatillos();
    m.orden.fallarUnaVez('confirmar', caida());
    escribir(campo(m.hoja), 'sin cebolla');
    tocarConfirmar(m.hoja);
    await within(m.hoja).findByRole('alert');
    expect(campo(m.hoja)).not.toHaveAttribute('readonly');
    escribir(campo(m.hoja), 'sin chile');
    tocarConfirmar(m.hoja);
    await confirmada(m.hoja);
    expect(notas(m)).toEqual(['sin chile']);
  });

  // @ac AC-10.6
  it('mientras se guardan las notas sigue editable; cambiar de idea dos veces manda la última', async () => {
    const m = await conPlatillos();
    const primera = m.orden.retener('cambiar');
    escribir(campo(m.hoja), 'sin nuez');
    tocarConfirmar(m.hoja);
    await waitFor(() => expect(de(m, 'cambiar')).toHaveLength(1));
    expect(campo(m.hoja)).not.toHaveAttribute('readonly');
    escribir(campo(m.hoja), 'con nuez');
    let segunda!: () => void;
    // `soltar` quita la retención que haya: la segunda se pone después, antes de que salga el segundo guardado.
    await act(async () => {
      primera();
      segunda = m.orden.retener('cambiar');
    });
    await waitFor(() => expect(de(m, 'cambiar')).toHaveLength(2));
    escribir(campo(m.hoja), 'sin nuez');
    await act(async () => segunda());
    await confirmada(m.hoja);
    expect(notas(m)).toEqual(['sin nuez']);
    expect(de(m, 'confirmar')).toHaveLength(1);
  });
});

describe('tras un guardado sin respuesta, «Confirmar» manda lo que dice el campo (AC-10.6)', () => {
  // @ac AC-10.6
  it('la nota se borró en el servidor y la persona la volvió a escribir: sale', async () => {
    const m = await conPlatillos();
    escribir(campo(m.hoja), 'alergia al cacahuate');
    fireEvent.blur(campo(m.hoja));
    await waitFor(() => expect(notas(m)).toEqual(['alergia al cacahuate']));
    perderRespuesta(m);
    escribir(campo(m.hoja), '');
    fireEvent.blur(campo(m.hoja));
    await within(m.hoja).findByRole('alert');
    expect(notas(m)).toEqual([null]); // el servidor sí borró
    escribir(campo(m.hoja), 'alergia al cacahuate');
    tocarConfirmar(m.hoja);
    await confirmada(m.hoja);
    expect(notas(m)).toEqual(['alergia al cacahuate']);
  });

  // @ac AC-10.6
  it('al revés: una nota que la persona ya borró no sale', async () => {
    const m = await conPlatillos();
    perderRespuesta(m);
    escribir(campo(m.hoja), 'con chile');
    fireEvent.blur(campo(m.hoja));
    await within(m.hoja).findByRole('alert');
    escribir(campo(m.hoja), '');
    tocarConfirmar(m.hoja);
    await confirmada(m.hoja);
    expect(notas(m)).toEqual([null]);
  });

  // @ac AC-10.6
  it('sin tocar nada después, se vuelve a mandar lo que se ve', async () => {
    const m = await conPlatillos();
    m.orden.fallarUnaVez('cambiar', caida());
    escribir(campo(m.hoja), 'x');
    fireEvent.blur(campo(m.hoja));
    await within(m.hoja).findByRole('alert');
    escribir(campo(m.hoja), '');
    tocarConfirmar(m.hoja);
    await confirmada(m.hoja);
    expect(de(m, 'cambiar').map((l) => l.argumentos[1])).toEqual([{ notas: 'x' }, { notas: '' }]);
  });
});

describe('la duda sobre una nota se acaba (AC-10.6)', () => {
  // @ac AC-10.6
  it('con un guardado que contestó bien: «Confirmar» ya no la manda', async () => {
    const m = await conPlatillos();
    m.orden.fallarUnaVez('cambiar', caida());
    escribir(campo(m.hoja), 'sin sal');
    fireEvent.blur(campo(m.hoja));
    await within(m.hoja).findByRole('alert');
    fireEvent.blur(campo(m.hoja));
    await waitFor(() => expect(notas(m)).toEqual(['sin sal']));
    tocarConfirmar(m.hoja);
    await confirmada(m.hoja);
    expect(de(m, 'cambiar')).toHaveLength(2);
  });

  // @ac AC-10.6
  it('cuando la orden deja de armarse: al deshacer y confirmar no se manda otra vez', async () => {
    const m = await conPlatillos();
    perderRespuesta(m);
    escribir(campo(m.hoja), 'sin sal');
    fireEvent.blur(campo(m.hoja));
    await within(m.hoja).findByRole('alert');
    await act(async () => void (await m.orden.servicio.confirmar('otra-pestaña')));
    await confirmada(m.hoja);
    await avanzar(1000); // el botón recién cambiado no responde al toque
    await m.u.click(boton(m.hoja, 'Cambiar orden'));
    await within(m.hoja).findByRole('button', { name: CONFIRMAR });
    await avanzar(1000);
    tocarConfirmar(m.hoja);
    await confirmada(m.hoja);
    expect(de(m, 'cambiar')).toHaveLength(1);
    expect(notas(m)).toEqual(['sin sal']);
  });
});

describe('si la orden deja de armarse con algo escrito sin guardar, se dice (AC-10.6)', () => {
  const confirmarEnOtraPestana = (m: Mesa) => act(async () => void (await m.orden.servicio.confirmar('otra-pestaña')));

  // @ac AC-10.6
  it('confirmada por otro camino: avisa, también con la hoja cerrada, y «Entendido» lo quita', async () => {
    const m = await conPlatillos();
    escribir(campo(m.hoja), 'soy alérgica al cacahuate');
    await confirmarEnOtraPestana(m);
    await confirmada(m.hoja);
    expect(await within(m.hoja).findByText(UNA_PERDIDA)).toBeInTheDocument();
    await alMenu(m.u);
    await waitFor(() => expect(hayPagina()).toBeNull());
    expect(screen.getByText(UNA_PERDIDA)).toBeInTheDocument();
    await pasaElFrenoDelAviso();
    await m.u.click(screen.getByRole('button', { name: 'Entendido' }));
    expect(screen.queryByText(UNA_PERDIDA)).toBeNull();
  });

  // @ac AC-10.6
  it('la ronda salió y ya no hay orden: avisa con los dos nombres', async () => {
    const m = await conPlatillos([PLATILLO_A, PLATILLO_B]);
    escribir(campo(m.hoja), 'sin cebolla');
    m.orden.fallarUnaVez('cambiar', caida()); // la de la primera no se guarda al plegarla
    escribir(campoDe(m.hoja, 1), 'sin mayonesa');
    await avanzar(50);
    await act(async () => m.orden.cerrarRonda());
    expect(await screen.findByText('Las últimas notas de Guacamole de la casa y Tostadas de atún no se guardaron. Díselas a tu mesero.')).toBeInTheDocument();
  });

  // @ac AC-10.6
  it('si sólo cambian espacios no se dice nada', async () => {
    const m = await conPlatillos();
    escribir(campo(m.hoja), 'sin cebolla');
    fireEvent.blur(campo(m.hoja));
    await waitFor(() => expect(notas(m)).toEqual(['sin cebolla']));
    escribir(campo(m.hoja), '  sin   cebolla ');
    await confirmarEnOtraPestana(m);
    await confirmada(m.hoja);
    expect(screen.queryByText(/no se guardó/)).toBeNull();
  });

  // @ac AC-10.6
  it('de un platillo que la persona quitó no se dice nada', async () => {
    const m = await conPlatillos([PLATILLO_A, PLATILLO_B]);
    escribir(campo(m.hoja), 'sin cebolla');
    quitar(m.hoja, 0);
    await waitFor(() => expect(within(m.hoja).getAllByRole('button', { name: /^Cantidad y nota de / })).toHaveLength(1));
    await act(async () => m.orden.cerrarRonda());
    await avanzar(100);
    expect(screen.queryByText(/no se guard/)).toBeNull();
  });

  // @ac AC-10.6
  it.each<[string, boolean]>([
    ['la cierra el personal', false],
    ['ya está pagada cuando el teléfono se entera', true],
  ])('si la cuenta %s, lo que se descarta no se anuncia aquí', async (_caso, pagada) => {
    const m = await conPlatillos();
    escribir(campo(m.hoja), 'sin cebolla');
    await act(async () => {
      m.cuenta.cerrarPorPersonal('Marisol');
      if (pagada) m.cuenta.validarPago('Marisol');
    });
    if (!pagada) {
      // La cuenta se abre sola (AC-29.19): el teléfono ya se enteró.
      await paginaAbierta('Mi cuenta');
      await alMenu(m.u);
      await waitFor(() => expect(hayPagina()).toBeNull());
    }
    await avanzar(500);
    await waitFor(() => expect(within(document.body).queryAllByRole('textbox', { name: 'Nota para la cocina' })).toHaveLength(0));
    expect(m.orden.orden()).toBeNull();
    expect(screen.queryByText(/no se guard/)).toBeNull();
  });

  // @ac AC-10.6
  it('el guardado choca con «la ronda ya salió»: avisa', async () => {
    const m = await conPlatillos();
    m.orden.fallarUnaVez('cambiar', errorSimulado(409, 'SESION_YA_ENVIADA', 'x'));
    escribir(campo(m.hoja), 'soy alérgica al cacahuate');
    tocarConfirmar(m.hoja);
    expect(await screen.findByText(UNA_PERDIDA)).toBeInTheDocument();
    expect(de(m, 'confirmar')).toHaveLength(0);
  });

  // @ac AC-10.6
  it('la orden que se armaba se sustituye por otra: avisa', async () => {
    const m = await conPlatillos();
    escribir(campo(m.hoja), 'soy alérgica al cacahuate');
    const vieja = m.orden.orden()!;
    await act(async () =>
      m.orden.fijar({ ...vieja, id: '00000000-0000-4000-8000-00000000beef', items: vieja.items.map((i) => ({ ...i, id: '00000000-0000-4000-8000-00000000feed' })) }),
    );
    expect(await within(m.hoja).findByText(UNA_PERDIDA)).toBeInTheDocument();
  });

  // @ac AC-10.6
  it('una nota en duda que el campo ya no enseña como quedó: avisa', async () => {
    const m = await conPlatillos();
    perderRespuesta(m);
    escribir(campo(m.hoja), 'con chile');
    fireEvent.blur(campo(m.hoja));
    await within(m.hoja).findByRole('alert');
    escribir(campo(m.hoja), ''); // el teléfono cree que ya está así
    await confirmarEnOtraPestana(m);
    expect(await within(m.hoja).findByText(UNA_PERDIDA)).toBeInTheDocument();
  });

  // @ac AC-10.6
  it('una acción contesta con otra orden (la ronda salió sin que llegara el aviso): avisa', async () => {
    const m = await conPlatillos();
    escribir(campo(m.hoja), 'soy alérgica al cacahuate');
    const orden = m.orden.orden()!;
    m.orden.servicio.cambiar = async () => ({ ...orden, id: '00000000-0000-4000-8000-00000000beef', items: [] });
    fireEvent.click(within(within(m.hoja).getByRole('group', { name: 'Cantidad de Guacamole de la casa' })).getAllByRole('button')[1]!);
    expect(await within(m.hoja).findByText(UNA_PERDIDA)).toBeInTheDocument();
  });

  // @ac AC-10.6
  it('de un platillo que se está quitando cuando sale la ronda no se dice nada', async () => {
    const m = await conPlatillos();
    escribir(campo(m.hoja), 'sin cebolla');
    const orden = m.orden.orden()!;
    m.orden.servicio.quitar = async () => ({ ...orden, estado: 'enviada', items: [], subtotal: 0 });
    quitar(m.hoja);
    await avanzar(500);
    expect(screen.queryByText(/no se guard/)).toBeNull();
  });

  // @ac AC-10.6
  it('de una nota que no se escribió en este teléfono no se dice nada', async () => {
    const m = await conPlatillos();
    const orden = m.orden.orden()!;
    await act(async () => m.orden.fijar({ ...orden, estado: 'confirmada', items: orden.items.map((i) => ({ ...i, notas: 'de la otra pestaña' })) }));
    await confirmada(m.hoja);
    expect(screen.queryByText(/no se guard/)).toBeNull();
  });

  // @ac AC-10.6
  it('con la mesa cerrada no se dice nada', async () => {
    const m = await conPlatillos([PLATILLO_A], { entrada: { linea: { modo: 'normal' } } });
    escribir(campo(m.hoja), 'sin cebolla');
    m.entrada.cerrar();
    await screen.findByRole('heading', { name: 'La mesa se cerró' });
    expect(screen.queryByText(/no se guard/)).toBeNull();
  });
});

describe('«Confirmar» espera primero lo que va en la cola (AC-10.6)', () => {
  // @ac AC-10.6
  it('si «Quitar» falla, no confirma y se queda el aviso de ese fallo', async () => {
    const m = await conPlatillos([PLATILLO_A, PLATILLO_B]);
    const soltar = m.orden.retener('quitar');
    m.orden.fallarUnaVez('quitar', caida());
    quitar(m.hoja, 0);
    tocarConfirmar(m.hoja);
    await avanzar(50);
    expect(de(m, 'confirmar')).toHaveLength(0);
    await act(async () => soltar());
    await within(m.hoja).findByRole('alert');
    await avanzar(50);
    expect(de(m, 'confirmar')).toHaveLength(0);
    expect(within(m.hoja).getAllByRole('button', { name: /^Cantidad y nota de / })).toHaveLength(2);
  });

  // @ac AC-10.6
  it('si sale bien, confirma una sola vez y con la orden que quedó', async () => {
    const m = await conPlatillos([PLATILLO_A, PLATILLO_B]);
    const soltar = m.orden.retener('quitar');
    quitar(m.hoja, 0);
    tocarConfirmar(m.hoja);
    await act(async () => soltar());
    await confirmada(m.hoja);
    expect(de(m, 'confirmar')).toHaveLength(1);
    expect(m.orden.orden()!.items.map((i) => i.nombre)).toEqual(['Tostadas de atún']);
  });

  // @ac AC-10.6
  it.each([
    ['una nota a medias', 'sin ceb'],
    ['una nota que no cabía', 'y'.repeat(141)],
  ])('quitar un platillo con %s y confirmar enseguida: confirma sin quejas', async (_caso, texto) => {
    const m = await conPlatillos([PLATILLO_A, PLATILLO_B]);
    escribir(campos(m.hoja)[0]!, texto);
    const soltar = m.orden.retener('quitar');
    quitar(m.hoja, 0);
    tocarConfirmar(m.hoja);
    await act(async () => soltar());
    await confirmada(m.hoja);
    expect(within(m.hoja).queryByRole('alert')).toBeNull();
    expect(de(m, 'cambiar')).toHaveLength(0);
  });

  // @ac AC-10.6
  it('también espera lo que se toca mientras ya estaba esperando', async () => {
    const m = await conPlatillos([PLATILLO_A, PLATILLO_B, PLATILLO_C]);
    const primera = m.orden.retener('quitar');
    const segunda = m.orden.retener('cambiar');
    quitar(m.hoja, 0);
    tocarConfirmar(m.hoja);
    fireEvent.click(within(m.hoja).getByRole('button', { name: 'Cantidad y nota de Tostadas de atún' }));
    fireEvent.click(within(within(m.hoja).getByRole('group', { name: 'Cantidad de Tostadas de atún' })).getAllByRole('button')[1]!);
    await act(async () => primera());
    await avanzar(50);
    const tercera = m.orden.retener('quitar');
    m.orden.fallarUnaVez('quitar', caida());
    quitar(m.hoja, 1); // el flan
    await act(async () => segunda());
    await avanzar(50);
    await act(async () => tercera());
    await within(m.hoja).findByRole('alert');
    await avanzar(50);
    expect(de(m, 'confirmar')).toHaveLength(0);
  });

  // @ac AC-10.6
  it('lo que falló antes del toque ya se dijo y no bloquea', async () => {
    const m = await conPlatillos([PLATILLO_A, PLATILLO_B]);
    m.orden.fallarUnaVez('quitar', caida());
    quitar(m.hoja, 0);
    await within(m.hoja).findByRole('alert');
    tocarConfirmar(m.hoja);
    await confirmada(m.hoja);
    expect(de(m, 'confirmar')).toHaveLength(1);
  });

  // @ac AC-10.6
  it('«Confirmarlos y cerrar mi cuenta» tampoco sigue si algo de la cola falla', async () => {
    const m = await conPlatillos([PLATILLO_A, PLATILLO_B], { cuenta: { pendientesSinConfirmar: 1 } });
    const soltar = m.orden.retener('quitar');
    m.orden.fallarUnaVez('quitar', caida());
    quitar(m.hoja, 0);
    await m.u.click(boton(m.hoja, 'Cerrar mi cuenta'));
    const cuenta = await paginaAbierta('Cerrar mi cuenta');
    await m.u.click(within(cuenta).getByRole('button', { name: 'Cerrar mi cuenta' }));
    await m.u.click(await within(cuenta).findByRole('button', { name: 'Confirmarlos y cerrar mi cuenta' }));
    const antes = m.cuenta.llamadas.filter((l) => l.metodo === 'cerrar').length;
    await act(async () => soltar());
    await within(cuenta).findByText('No pudimos completar la acción. Inténtalo de nuevo.');
    expect(m.cuenta.llamadas.filter((l) => l.metodo === 'cerrar')).toHaveLength(antes);
  });
});

describe('lo que el servidor rechazaría no llega a él (AC-10.1)', () => {
  // @ac AC-10.1
  it.each(CASOS)('«$escrito» se manda como «$se_manda»', ({ escrito, se_manda }) => {
    expect(notaParaEnviar(escrito)).toBe(se_manda);
  });

  // @ac AC-10.1
  it('un tabulador pegado se ve como espacio y la orden sale', async () => {
    const m = await conPlatillos();
    escribir(campo(m.hoja), '•\tsin nuez');
    expect(campo(m.hoja)).toHaveValue('• sin nuez');
    tocarConfirmar(m.hoja);
    await confirmada(m.hoja);
    expect(notas(m)).toEqual(['• sin nuez']);
  });

  // @ac AC-10.1
  it('cambiar una nota guardada por algo que no se ve la borra', async () => {
    const m = await conPlatillos();
    escribir(campo(m.hoja), 'sin sal');
    fireEvent.blur(campo(m.hoja));
    await waitFor(() => expect(notas(m)).toEqual(['sin sal']));
    escribir(campo(m.hoja), ' \u200b ');
    fireEvent.blur(campo(m.hoja));
    await waitFor(() => expect(notas(m)).toEqual([null]));
    expect(de(m, 'cambiar').at(-1)!.argumentos[1]).toEqual({ notas: '' });
  });

  // @ac AC-10.1
  it('lo armado que se guardó antes de este cambio sube limpio', () => {
    const item = (id: string, notas: string) => ({ id, platillo_id: id, nombre: id, cantidad: 1, notas, precio_unitario: 1, subtotal: 1 });
    const armada = { id: 'o', estado: 'armando' as const, subtotal: 2, items: [item('a', '•\tsin nuez'), item('b', '\u200b')] };
    expect(ordenParaSubir(armada)).toEqual([
      { platillo_id: 'a', cantidad: 1, notas: '• sin nuez' },
      { platillo_id: 'b', cantidad: 1 },
    ]);
  });

  // @ac AC-10.1
  it('una nota sin nada visible cuenta como vacía: no se manda y la orden sale', async () => {
    const m = await conPlatillos();
    escribir(campo(m.hoja), '\u200b');
    fireEvent.blur(campo(m.hoja));
    tocarConfirmar(m.hoja);
    await confirmada(m.hoja);
    expect(de(m, 'cambiar')).toHaveLength(0);
    expect(screen.queryByText(/no se guardó/)).toBeNull();
  });
});

describe('el foco no salta de más (AC-10.1)', () => {
  // @ac AC-10.1
  it('corregida la nota y habiendo salido por «Mis ajustes», al volver a «Mi orden» no lleva al campo', async () => {
    const m = await conPlatillos([PLATILLO_A, PLATILLO_B], { cuenta: { pendientesSinConfirmar: 1 } });
    escribir(campoDe(m.hoja, 1), 'y'.repeat(141));
    await m.u.click(boton(m.hoja, 'Cerrar mi cuenta'));
    const cuenta = await paginaAbierta('Cerrar mi cuenta');
    await m.u.click(within(cuenta).getByRole('button', { name: 'Cerrar mi cuenta' }));
    await m.u.click(await within(cuenta).findByRole('button', { name: 'Confirmarlos y cerrar mi cuenta' }));
    const hoja = await paginaAbierta(MI_MESA);
    await waitFor(() => expect(document.activeElement).toBe(campo(hoja)));
    expect(campo(hoja).closest('li')).toHaveTextContent('Tostadas de atún');
    escribir(campo(hoja), 'corta');
    await m.u.click(within(hoja).getByRole('button', { name: 'Mis ajustes' }));
    const ajustes = await screen.findByRole('dialog', { name: 'Mis ajustes' });
    await m.u.click(within(ajustes).getByRole('button', { name: /^Cerrar/ }));
    await alMenu(m.u);
    const otra = await abrirMiOrden(m.u);
    await avanzar(100);
    expect(within(otra).queryByRole('textbox', { name: 'Nota para la cocina' })).toBeNull(); // nada se abrió solo
  });
});

describe('lo que cambia mientras «Confirmar» prepara el envío (AC-10.6)', () => {

  // @ac AC-10.6
  it.each<[string, 'quitar' | 'cambiar']>([
    ['«Quitar»', 'quitar'],
    ['«+»', 'cambiar'],
  ])('mientras se guarda la nota se toca %s en otro platillo y falla: no confirma y queda ese aviso', async (_boton, metodo) => {
    const m = await conPlatillos([PLATILLO_A, PLATILLO_B]);
    const soltarNota = m.orden.retener('cambiar');
    escribir(campo(m.hoja), 'sin sal');
    tocarConfirmar(m.hoja);
    await waitFor(() => expect(de(m, 'cambiar')).toHaveLength(1));
    abrirDe(m.hoja, 1); // la otra: su «Quitar» y su «+»
    let soltarOtro!: () => void;
    await act(async () => {
      // La nota ya salió; lo que se retiene desde aquí es el toque en el otro platillo.
      soltarNota();
      soltarOtro = m.orden.retener(metodo);
      m.orden.fallarUnaVez(metodo, caida());
      if (metodo === 'quitar') quitar(m.hoja, 1);
      else fireEvent.click(within(m.hoja).getByRole('button', { name: 'Agregar uno de Tostadas de atún' }));
    });
    await avanzar(300);
    expect(de(m, 'confirmar')).toHaveLength(0);
    await act(async () => soltarOtro());
    await within(m.hoja).findByRole('alert');
    await avanzar(300);
    expect(de(m, 'confirmar')).toHaveLength(0);
    expect(boton(m.hoja, CONFIRMAR)).toBeEnabled();
  });

  // @ac AC-10.6
  it('mientras se guarda la nota se quita el único platillo: orden vacía y ningún «confirmar»', async () => {
    const m = await conPlatillos();
    const soltar = m.orden.retener('cambiar');
    escribir(campo(m.hoja), 'sin sal');
    tocarConfirmar(m.hoja);
    await waitFor(() => expect(de(m, 'cambiar')).toHaveLength(1));
    quitar(m.hoja);
    await act(async () => soltar());
    await within(m.hoja).findByText('Agrega al menos un platillo antes de confirmar tu orden.');
    await avanzar(500);
    expect(de(m, 'quitar')).toHaveLength(1);
    expect(de(m, 'confirmar')).toHaveLength(0);
  });

  // @ac AC-11.2
  it('«Quitar» el único platillo y enseguida «Confirmar»: orden vacía y ningún «confirmar»', async () => {
    const m = await conPlatillos();
    const soltar = m.orden.retener('quitar');
    escribir(campo(m.hoja), 'sin sal');
    quitar(m.hoja);
    // Vacía ya no hay qué tocar: el pie se fue y queda la tarjeta.
    expect(within(m.hoja).queryByRole('button', { name: CONFIRMAR })).toBeNull();
    expect(within(m.hoja).getByText('Tu orden está vacía')).toBeInTheDocument();
    await act(async () => soltar());
    await avanzar(500);
    expect(de(m, 'confirmar')).toHaveLength(0);
  });

  // @ac AC-10.6
  it('mientras espera la cola, el botón está ocupado y otro toque no prepara otra confirmación', async () => {
    const m = await conPlatillos([PLATILLO_A, PLATILLO_B]);
    const soltar = m.orden.retener('quitar');
    quitar(m.hoja, 1);
    tocarConfirmar(m.hoja);
    expect(boton(m.hoja, CONFIRMAR)).toBeDisabled();
    tocarConfirmar(m.hoja);
    await act(async () => soltar());
    await confirmada(m.hoja);
    expect(de(m, 'confirmar')).toHaveLength(1);
  });
});

