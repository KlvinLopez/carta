/**
 * La nota para la cocina no se pierde ni se corta en silencio (T-4.97, AC-10.1, AC-10.3 y AC-10.6). «Confirmar mi orden»
 * no cuenta con que el `blur` haya guardado (puede fallar o seguir en camino), así que aquí se toca con `fireEvent.click`,
 * sin `blur`.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { errorSimulado, CODIGO_SEMILLA } from '../../mocks/servicioEntradaSimulado';
import { PLATILLO_A, PLATILLO_B } from '../../mocks/servicioOrdenSimulado';
import * as observabilidad from '../../observabilidad';
import { analiticaFalsa } from '../menu/utilesPrueba';
import { avanzar, abrirMiOrden, montarMesa, CONFIRMAR, abrirCantidadYNota } from './utilesPrueba';
import { MI_MESA, alMenu, hayPagina, paginaAbierta } from '../mesa/utilesPrueba';

const PLATILLO_C = '00000000-0000-4000-8000-000000001003';
const CATALOGO = {
  [PLATILLO_A]: { nombre: 'Guacamole de la casa', precio: 145 },
  [PLATILLO_B]: { nombre: 'Tostadas de atún', precio: 185 },
  [PLATILLO_C]: { nombre: 'Flan napolitano', precio: 90 },
};
const RUTA = `/m/${CODIGO_SEMILLA}/menu`;
const QUIEN_LEE = 'La leen tu mesa y el personal.';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

type Mesa = Awaited<ReturnType<typeof montarMesa>>;

/** La mesa con estos platillos en mi orden y «Mi orden» abierta. */
async function conPlatillos(platillos: string[] = [PLATILLO_A], opciones: Parameters<typeof montarMesa>[1] = {}) {
  const m = await montarMesa(RUTA, { orden: { catalogo: CATALOGO }, ...opciones });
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
const notas = (m: Pick<Mesa, 'orden'>) => m.orden.orden()?.items.map((i) => i.notas);
const de = (m: Pick<Mesa, 'orden'>, metodo: string) => m.orden.llamadas.filter((l) => l.metodo === metodo);
const caida = () => errorSimulado(503, 'SERVICIO_OCUPADO', 'x');

describe('confirmar guarda antes la nota que está escrita (AC-10.6)', () => {
  // @ac AC-10.6
  it('escribir y tocar «Confirmar» sin salir del campo: la orden sale con la nota', async () => {
    const m = await conPlatillos();
    escribir(campo(m.hoja), 'sin cebolla');
    tocarConfirmar(m.hoja);
    await within(m.hoja).findByRole('button', { name: 'Cambiar orden' });
    expect(notas(m)).toEqual(['sin cebolla']);
    expect(m.orden.llamadas.map((l) => l.metodo).slice(-2)).toEqual(['cambiar', 'confirmar']);
  });

  // @ac AC-10.6
  it('si no se puede guardar, no confirma, lo dice y conserva lo escrito; otro toque repite', async () => {
    const m = await conPlatillos();
    escribir(campo(m.hoja), 'soy alérgica al cacahuate');
    m.orden.fallarUnaVez('cambiar', caida());
    tocarConfirmar(m.hoja);
    expect(await within(m.hoja).findByRole('alert')).toHaveTextContent('No pudimos completar la acción. Inténtalo de nuevo.');
    expect(de(m, 'confirmar')).toHaveLength(0);
    expect(m.orden.orden()?.estado).toBe('armando');
    expect(campo(m.hoja)).toHaveValue('soy alérgica al cacahuate');
    await waitFor(() => expect(boton(m.hoja, CONFIRMAR)).toBeEnabled());
    tocarConfirmar(m.hoja);
    await within(m.hoja).findByRole('button', { name: 'Cambiar orden' });
    expect(notas(m)).toEqual(['soy alérgica al cacahuate']);
  });

  // @ac AC-10.6
  it('con dos platillos, si falla la nota del segundo no confirma; la del primero quedó y la del segundo sigue escrita', async () => {
    const m = await conPlatillos([PLATILLO_A, PLATILLO_B]);
    escribir(campo(m.hoja), 'sin cebolla');
    escribir(campoDe(m.hoja, 1), 'sin mayonesa'); // plegar la primera ya la mandó
    await waitFor(() => expect(notas(m)).toEqual(['sin cebolla', null]));
    m.orden.fallarUnaVez('cambiar', caida());
    tocarConfirmar(m.hoja);
    await within(m.hoja).findByRole('alert');
    expect(de(m, 'confirmar')).toHaveLength(0);
    expect(notas(m)).toEqual(['sin cebolla', null]);
    expect(campo(m.hoja)).toHaveValue('sin mayonesa');
    expect(within(m.hoja).getByText('«sin cebolla»')).toBeInTheDocument();
  });

  // @ac AC-10.6
  it('mientras guarda, «Confirmar» no admite otro toque y sale una sola confirmación', async () => {
    const m = await conPlatillos();
    escribir(campo(m.hoja), 'sin cebolla');
    const soltar = m.orden.retener('cambiar');
    tocarConfirmar(m.hoja);
    await waitFor(() => expect(boton(m.hoja, CONFIRMAR)).toBeDisabled());
    tocarConfirmar(m.hoja);
    await act(async () => soltar());
    await within(m.hoja).findByRole('button', { name: 'Cambiar orden' });
    expect(de(m, 'cambiar')).toHaveLength(1);
    expect(de(m, 'confirmar')).toHaveLength(1);
  });

  // @ac AC-10.6
  it('lo que se sigue escribiendo mientras guarda también sale antes de confirmar', async () => {
    const m = await conPlatillos();
    escribir(campo(m.hoja), 'sin cebolla');
    const soltar = m.orden.retener('cambiar');
    tocarConfirmar(m.hoja);
    await waitFor(() => expect(de(m, 'cambiar')).toHaveLength(1));
    escribir(campo(m.hoja), 'sin cebolla ni cilantro');
    await act(async () => soltar());
    await within(m.hoja).findByRole('button', { name: 'Cambiar orden' });
    expect(notas(m)).toEqual(['sin cebolla ni cilantro']);
  });

  // @ac AC-10.6
  it('lo que el servidor guarda distinto de lo mandado no se reenvía ni se da por perdido', async () => {
    const m = await conPlatillos([PLATILLO_A]);
    const original = m.orden.servicio.cambiar;
    // El servidor quita los caracteres invisibles (U+200B), que el teléfono sí manda.
    m.orden.servicio.cambiar = (id, cambios) => original(id, cambios.notas === undefined ? cambios : { ...cambios, notas: cambios.notas!.replace(/\u200b/g, '') });
    const soltar = m.orden.retener('cambiar');
    escribir(campo(m.hoja), 'sin sal\u200b');
    tocarConfirmar(m.hoja);
    await waitFor(() => expect(de(m, 'cambiar')).toHaveLength(1));
    // Mientras viaja se añade un espacio: lo mismo para mandar, otro texto en el campo.
    escribir(campo(m.hoja), 'sin sal\u200b ');
    await act(async () => soltar());
    await within(m.hoja).findByRole('button', { name: 'Cambiar orden' });
    expect(de(m, 'cambiar')).toHaveLength(1);
    expect(screen.queryByText(/no se guardó/)).toBeNull();
  });

  // @ac AC-10.6
  it('la nota que ya salió al dejar el campo no sale otra vez: «Confirmar» espera a ésa y confirma después', async () => {
    const m = await conPlatillos();
    const soltar = m.orden.retener('cambiar');
    escribir(campo(m.hoja), 'sin cebolla');
    fireEvent.blur(campo(m.hoja));
    tocarConfirmar(m.hoja);
    fireEvent.blur(campo(m.hoja)); // y otra vez, como al tocar fuera mientras espera
    await avanzar(50);
    expect(de(m, 'cambiar')).toHaveLength(1);
    expect(de(m, 'confirmar')).toHaveLength(0);
    await act(async () => soltar());
    await within(m.hoja).findByRole('button', { name: 'Cambiar orden' });
    expect(de(m, 'cambiar')).toHaveLength(1);
    expect(de(m, 'confirmar')).toHaveLength(1);
    expect(notas(m)).toEqual(['sin cebolla']);
  });

  // @ac AC-10.6
  it('si la que ya iba en camino falla, no se confirma ni se manda otra; el siguiente toque sí', async () => {
    const m = await conPlatillos();
    const soltar = m.orden.retener('cambiar');
    m.orden.fallarUnaVez('cambiar', caida());
    escribir(campo(m.hoja), 'sin cebolla');
    fireEvent.blur(campo(m.hoja));
    tocarConfirmar(m.hoja);
    await act(async () => soltar());
    await within(m.hoja).findByRole('alert');
    await avanzar(50);
    expect(de(m, 'cambiar')).toHaveLength(1);
    expect(de(m, 'confirmar')).toHaveLength(0);
    expect(campo(m.hoja)).toHaveValue('sin cebolla');
    tocarConfirmar(m.hoja);
    await within(m.hoja).findByRole('button', { name: 'Cambiar orden' });
    expect(de(m, 'cambiar')).toHaveLength(2);
    expect(notas(m)).toEqual(['sin cebolla']);
  });

  // @ac AC-10.6
  it('borrar la nota mientras la anterior va en camino también se guarda antes de confirmar', async () => {
    const m = await conPlatillos();
    const soltar = m.orden.retener('cambiar');
    escribir(campo(m.hoja), 'sin cebolla');
    fireEvent.blur(campo(m.hoja));
    escribir(campo(m.hoja), ''); // se arrepiente
    expect(campo(m.hoja)).toHaveValue('');
    tocarConfirmar(m.hoja);
    await act(async () => soltar());
    await within(m.hoja).findByRole('button', { name: 'Cambiar orden' });
    expect(notas(m)).toEqual([null]);
    expect(de(m, 'confirmar')).toHaveLength(1);
  });

  // @ac AC-10.6
  it('«Confirmarlos y cerrar mi cuenta» guarda la nota antes de cerrar', async () => {
    const m = await conPlatillos([PLATILLO_A], { cuenta: { pendientesSinConfirmar: 1 } });
    escribir(campo(m.hoja), 'sin cebolla');
    fireEvent.click(boton(m.hoja, 'Cerrar mi cuenta'));
    const cuenta = await paginaAbierta('Cerrar mi cuenta');
    await m.u.click(await within(cuenta).findByRole('button', { name: 'Cerrar mi cuenta' }));
    const soltar = m.orden.retener('cambiar');
    fireEvent.click(await within(cuenta).findByRole('button', { name: 'Confirmarlos y cerrar mi cuenta' }));
    await waitFor(() => expect(de(m, 'cambiar')).toHaveLength(1));
    expect(m.cuenta.llamadas.filter((l) => l.metodo === 'cerrar')).toHaveLength(1);
    await act(async () => soltar());
    await waitFor(() => expect(m.cuenta.llamadas.filter((l) => l.metodo === 'cerrar')).toHaveLength(2));
    expect(de(m, 'cambiar')[0]!.argumentos[1]).toEqual({ notas: 'sin cebolla' });
  });

  // @ac AC-10.6
  it('en la cuenta, si no se puede guardar, no se cierra y se dice ahí mismo; lo escrito sigue', async () => {
    const m = await conPlatillos([PLATILLO_A], { cuenta: { pendientesSinConfirmar: 1 } });
    escribir(campo(m.hoja), 'sin cebolla');
    fireEvent.click(boton(m.hoja, 'Cerrar mi cuenta'));
    const cuenta = await paginaAbierta('Cerrar mi cuenta');
    await m.u.click(await within(cuenta).findByRole('button', { name: 'Cerrar mi cuenta' }));
    m.orden.fallarUnaVez('cambiar', caida());
    await m.u.click(await within(cuenta).findByRole('button', { name: 'Confirmarlos y cerrar mi cuenta' }));
    expect(await within(cuenta).findByText('No pudimos completar la acción. Inténtalo de nuevo.')).toHaveAttribute('role', 'alert');
    expect(m.cuenta.llamadas.filter((l) => l.metodo === 'cerrar')).toHaveLength(1);
    await alMenu(m.u);
    const otraVez = await abrirMiOrden(m.u);
    expect(campoDe(otraVez, 0)).toHaveValue('sin cebolla');
  });
});

describe('una nota que no cabe no se corta ni se manda (AC-10.1)', () => {
  // @ac AC-10.1
  it('mientras se escribe de más, el aviso de ese campo se pone a la vista; el de otro, no', async () => {
    const aLaVista: Element[] = [];
    const previo = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      aLaVista.push(this);
    };
    try {
      const m = await conPlatillos([PLATILLO_A, PLATILLO_B]);
      const avisos = () => aLaVista.filter((el) => /letras: sobra/.test(el.textContent ?? ''));
      escribir(campoDe(m.hoja, 1), 'y'.repeat(150));
      expect(avisos()).toHaveLength(0);
      abrirDe(m.hoja, 0);
      campo(m.hoja).focus();
      escribir(campo(m.hoja), 'x'.repeat(141));
      expect(avisos()).toHaveLength(1);
      expect(avisos()[0]).toHaveTextContent('sobra 1.');
    } finally {
      Element.prototype.scrollIntoView = previo;
    }
  });

  // @ac AC-10.1
  it('el texto pegado entra entero y abajo dice cuántas sobran, ligado al campo', async () => {
    const m = await conPlatillos();
    const texto = 'x'.repeat(152);
    expect(campo(m.hoja)).not.toHaveAttribute('maxlength');
    escribir(campo(m.hoja), texto);
    expect(campo(m.hoja)).toHaveValue(texto);
    expect(within(m.hoja).getByText('Máximo 140 letras: sobran 12.')).toBeInTheDocument();
    expect(campo(m.hoja)).toHaveAttribute('aria-invalid', 'true');
    expect(campo(m.hoja)).toHaveAccessibleDescription(`${QUIEN_LEE} Máximo 140 letras: sobran 12.`);
    fireEvent.blur(campo(m.hoja));
    await avanzar(50);
    expect(de(m, 'cambiar')).toHaveLength(0);
    escribir(campo(m.hoja), 'x'.repeat(141));
    expect(within(m.hoja).getByText('Máximo 140 letras: sobra 1.')).toBeInTheDocument();
    escribir(campo(m.hoja), 'x'.repeat(140));
    expect(within(m.hoja).queryByText(/Máximo 140 letras/)).toBeNull();
    expect(campo(m.hoja)).not.toHaveAttribute('aria-invalid');
    expect(campo(m.hoja)).toHaveAccessibleDescription(QUIEN_LEE);
  });

  // @ac AC-10.1
  it('«Confirmar» no sigue y lleva el foco al campo que no cabe, el segundo de tres', async () => {
    const m = await conPlatillos([PLATILLO_A, PLATILLO_B, PLATILLO_C]);
    escribir(campoDe(m.hoja, 1), 'y'.repeat(150));
    escribir(campoDe(m.hoja, 2), 'z'.repeat(150));
    escribir(campoDe(m.hoja, 0), 'sin cebolla');
    tocarConfirmar(m.hoja);
    // Se pliega la que estaba abierta y se abre, con el foco, la segunda.
    expect(document.activeElement).toBe(campo(m.hoja));
    expect(campo(m.hoja)).toHaveValue('y'.repeat(150));
    expect(campo(m.hoja).closest('li')).toHaveTextContent('Tostadas de atún');
    await avanzar(50);
    expect(de(m, 'cambiar')).toHaveLength(0);
    expect(de(m, 'confirmar')).toHaveLength(0);
  });

  // @ac AC-10.1
  it('«Confirmarlos y cerrar mi cuenta» tampoco sigue: abre «Mi orden» con el foco en ese campo', async () => {
    const m = await conPlatillos([PLATILLO_A, PLATILLO_B], { cuenta: { pendientesSinConfirmar: 2 } });
    escribir(campoDe(m.hoja, 1), 'y'.repeat(150));
    fireEvent.click(boton(m.hoja, 'Cerrar mi cuenta'));
    const cuenta = await paginaAbierta('Cerrar mi cuenta');
    await m.u.click(await within(cuenta).findByRole('button', { name: 'Cerrar mi cuenta' }));
    await m.u.click(await within(cuenta).findByRole('button', { name: 'Confirmarlos y cerrar mi cuenta' }));
    const hoja = await paginaAbierta(MI_MESA);
    await waitFor(() => expect(document.activeElement).toBe(campo(hoja)));
    expect(campo(hoja).closest('li')).toHaveTextContent('Tostadas de atún');
    expect(screen.queryByRole('main', { name: 'Cerrar mi cuenta' })).toBeNull();
    expect(m.cuenta.llamadas.filter((l) => l.metodo === 'cerrar')).toHaveLength(1);
    expect(de(m, 'cambiar')).toHaveLength(0);
  });

  // @ac AC-10.1
  it('140 emojis caben y salen enteros; 141 no', async () => {
    const m = await conPlatillos();
    escribir(campo(m.hoja), '🌶'.repeat(141));
    expect(within(m.hoja).getByText('Máximo 140 letras: sobra 1.')).toBeInTheDocument();
    tocarConfirmar(m.hoja);
    await avanzar(50);
    expect(de(m, 'confirmar')).toHaveLength(0);
    escribir(campo(m.hoja), '🌶'.repeat(140));
    expect(within(m.hoja).queryByText(/Máximo 140 letras/)).toBeNull();
    tocarConfirmar(m.hoja);
    await within(m.hoja).findByRole('button', { name: 'Cambiar orden' });
    expect(notas(m)).toEqual(['🌶'.repeat(140)]);
  });

  // @ac AC-10.1
  it('al salir del campo, 140 emojis también salen enteros', async () => {
    const m = await conPlatillos();
    escribir(campo(m.hoja), '🌶'.repeat(140));
    fireEvent.blur(campo(m.hoja));
    await waitFor(() => expect(notas(m)).toEqual(['🌶'.repeat(140)]));
    expect(campo(m.hoja).value).toBe('🌶'.repeat(140));
  });

  // @ac AC-10.1
  it('los espacios de las orillas no cuentan y no viajan', async () => {
    const m = await conPlatillos();
    escribir(campo(m.hoja), `   ${'x'.repeat(140)}   `);
    expect(within(m.hoja).queryByText(/Máximo 140 letras/)).toBeNull();
    tocarConfirmar(m.hoja);
    await within(m.hoja).findByRole('button', { name: 'Cambiar orden' });
    // Lo que salió del teléfono, no lo que guardó el simulador, que también recorta.
    expect(de(m, 'cambiar').map((l) => l.argumentos[1])).toEqual([{ notas: 'x'.repeat(140) }]);
  });
});

describe('lo escrito sin guardar no se pierde (AC-10.3)', () => {
  // @ac AC-10.3
  it('cerrar la hoja con Escape y volver a abrirla: el campo lo conserva', async () => {
    const m = await conPlatillos();
    escribir(campo(m.hoja), 'término medio');
    await alMenu(m.u);
    expect(hayPagina()).toBeNull();
    const otra = await abrirMiOrden(m.u);
    expect(within(otra).getByText('«término medio»')).toBeInTheDocument(); // plegada también se lee
    expect(campoDe(otra, 0)).toHaveValue('término medio');
  });

  // @ac AC-10.3
  it('recargar con una nota a medias: el campo la trae, y al confirmar sale', async () => {
    const m = await conPlatillos([PLATILLO_A, PLATILLO_B]);
    escribir(campoDe(m.hoja, 1), 'sin mayo');
    cleanup();
    const otra = await montarMesa(RUTA, { sims: { entrada: m.entrada, orden: m.orden } });
    const hoja = await abrirMiOrden(otra.u);
    await within(hoja).findByText('«sin mayo»');
    expect(within(hoja).getByText('Sin guardar').closest('li')).toHaveTextContent('Tostadas de atún');
    expect(campoDe(hoja, 1)).toHaveValue('sin mayo');
    tocarConfirmar(hoja);
    await within(hoja).findByRole('button', { name: 'Cambiar orden' });
    expect(notas(m)).toEqual([null, 'sin mayo']);
  });

  // @ac AC-10.3
  it('un cambio de la mesa a media palabra no pisa lo escrito', async () => {
    const m = await conPlatillos();
    escribir(campo(m.hoja), 'sin ceb');
    await m.orden.servicio.agregar(PLATILLO_B, 1, null);
    await within(m.hoja).findByRole('button', { name: 'Cantidad y nota de Tostadas de atún' });
    expect(campo(m.hoja)).toHaveValue('sin ceb');
    expect(de(m, 'cambiar')).toHaveLength(0);
  });

  // @ac AC-10.3
  it('si el servidor ya lo tenía aunque se perdió su respuesta, se suelta: un cambio posterior se ve', async () => {
    const m = await conPlatillos();
    const cambiar = m.orden.servicio.cambiar;
    m.orden.servicio.cambiar = async (...a) => {
      m.orden.servicio.cambiar = cambiar;
      await cambiar(...a); // el servidor la guarda
      throw caida(); // y el teléfono no llega a saberlo
    };
    escribir(campo(m.hoja), 'sin cebolla');
    fireEvent.blur(campo(m.hoja));
    await waitFor(() => expect(notas(m)).toEqual(['sin cebolla']));
    // La mesa cambia y el teléfono lee lo que de verdad quedó.
    await m.orden.servicio.agregar(PLATILLO_B, 1, null);
    await within(m.hoja).findByRole('button', { name: 'Cantidad y nota de Tostadas de atún' });
    // Desde otra pestaña se cambia esa nota: aquí se ve la nueva, no la que se escribió antes.
    await cambiar(m.orden.orden()!.items[0]!.id, { notas: 'sin chile' });
    await m.orden.servicio.agregar(PLATILLO_C, 1, null);
    await within(m.hoja).findByRole('button', { name: 'Cantidad y nota de Flan napolitano' });
    expect(campo(m.hoja)).toHaveValue('sin chile');
  });

  // @ac AC-10.3
  it('lo escrito se va con su platillo cuando se quita', async () => {
    const m = await conPlatillos([PLATILLO_A, PLATILLO_B]);
    escribir(campo(m.hoja), 'z'.repeat(150));
    await m.u.click(within(m.hoja).getByRole('button', { name: 'Quitar' }));
    await waitFor(() => expect(within(m.hoja).getAllByRole('button', { name: /^Cantidad y nota de / })).toHaveLength(1));
    expect(Object.values({ ...window.localStorage }).join()).not.toContain('zzz');
    tocarConfirmar(m.hoja);
    await within(m.hoja).findByRole('button', { name: 'Cambiar orden' });
  });

  // @ac AC-10.3
  it('ya guardada o confirmada, no queda copia de lo escrito en el teléfono', async () => {
    const m = await conPlatillos();
    escribir(campo(m.hoja), 'sin cebolla');
    expect(Object.values({ ...window.localStorage }).join()).toContain('sin cebolla');
    tocarConfirmar(m.hoja);
    await within(m.hoja).findByRole('button', { name: 'Cambiar orden' });
    expect(Object.values({ ...window.localStorage }).join()).not.toContain('sin cebolla');
    await avanzar(1000); // el botón que acaba de cambiar no atiende un toque pegado
    await m.u.click(boton(m.hoja, 'Cambiar orden'));
    await within(m.hoja).findByRole('button', { name: CONFIRMAR });
    expect(within(m.hoja).getByText('«sin cebolla»')).toBeInTheDocument();
    expect(campoDe(m.hoja, 0)).toHaveValue('sin cebolla');
  });
});

// La nota puede decir algo de salud («soy alérgica a…»): va al servidor como nota y a ningún otro lado.
describe('lo escrito no viaja a la observabilidad ni a la analítica (AC-10.3)', () => {
  // @ac AC-10.3
  it('ni al fallar el guardado, ni al no caber, ni al quitar a la persona de la mesa', async () => {
    const capturar = vi.spyOn(observabilidad, 'capturarError');
    const consola = (['log', 'info', 'warn', 'error', 'debug'] as const).map((n) => vi.spyOn(console, n));
    const sueltos: unknown[] = [];
    const apuntar = (e: Event) => sueltos.push((e as ErrorEvent).error ?? (e as PromiseRejectionEvent).reason);
    window.addEventListener('error', apuntar);
    window.addEventListener('unhandledrejection', apuntar);
    const cola = analiticaFalsa();
    const m = await conPlatillos([PLATILLO_A], { analitica: cola.analitica });
    m.orden.fallarUnaVez('cambiar', caida());
    escribir(campo(m.hoja), 'soy alérgica al cacahuate');
    tocarConfirmar(m.hoja);
    await within(m.hoja).findByRole('alert');
    escribir(campo(m.hoja), `cacahuate ${'x'.repeat(150)}`);
    tocarConfirmar(m.hoja);
    m.orden.fallarUnaVez('cambiar', errorSimulado(403, 'FUERA_DE_LA_MESA', 'Ya no estás en la mesa.'));
    escribir(campo(m.hoja), 'sin cacahuate');
    fireEvent.blur(campo(m.hoja));
    await screen.findByRole('heading', { name: 'Ya no estás en la mesa' });
    const salio = [cola.registrar, cola.analitica.situar, cola.analitica.vaciar, capturar, ...consola].flatMap((f) => vi.mocked(f).mock.calls);
    expect(salio.map((args) => args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : JSON.stringify(a))).join(' ')).join('\n')).not.toContain('cacahuate');
    expect(sueltos).toEqual([]);
    window.removeEventListener('error', apuntar);
    window.removeEventListener('unhandledrejection', apuntar);
    vi.restoreAllMocks();
  });
});
