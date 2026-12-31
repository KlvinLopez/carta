/**
 * Última ronda de T-4.97: casos con una respuesta perdida o un toque en una ventana corta en los que la nota o la orden se
 * perdían sin decirlo. Ninguno puede quitar una alergia en silencio ni dejar a alguien esperando lo que no se pidió.
 */
import { act, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA, errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { PLATILLO_A, PLATILLO_B } from '../../mocks/servicioOrdenSimulado';
import type { SesionEstado } from '../entrada/servicio';
import { crearAlmacenOrden } from './almacenOrden';
import type { MiOrden, ServicioOrden } from './servicioOrden';
import { useOrden } from './useOrden';
import { avanzar, abrirMiOrden, diferido, montarMesa, CONFIRMAR, abrirCantidadYNota } from './utilesPrueba';
import { alMenu, hayPagina, paginaAbierta } from '../mesa/utilesPrueba';

const DOS = {
  [PLATILLO_A]: { nombre: 'Guacamole de la casa', precio: 145 },
  [PLATILLO_B]: { nombre: 'Tostadas de atún', precio: 185 },
};
/** Dos platillos distintos que se llaman igual: el aviso no puede confundirlos. */
const IGUALES = { ...DOS, [PLATILLO_B]: { nombre: 'Guacamole de la casa', precio: 185 } };
const ALERGIA = 'soy alérgica al cacahuate';
const GENERICO = 'No pudimos completar la acción. Inténtalo de nuevo.';
const UNA_PERDIDA = 'La última nota de Guacamole de la casa no se guardó. Dísela a tu mesero.';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

type Mesa = Awaited<ReturnType<typeof montarMesa>>;

async function conPlatillos(platillos: string[] = [PLATILLO_A], opciones: Parameters<typeof montarMesa>[1] = {}, catalogo: typeof DOS = DOS) {
  const m = await montarMesa(`/m/${CODIGO_SEMILLA}/menu`, { orden: { catalogo }, ...opciones });
  for (const p of platillos) await m.orden.servicio.agregar(p, 1, null);
  const hoja = await abrirMiOrden(m.u);
  await within(hoja).findAllByRole('button', { name: `Cantidad y nota de ${catalogo[platillos.at(-1)! as keyof typeof catalogo].nombre}` });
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
const mas = (hoja: HTMLElement, i = 0) => {
  abrirDe(hoja, i);
  fireEvent.click(within(hoja).getByRole('button', { name: /^Agregar uno de / }));
};
/** «+», «−» y «Quitar» del primer platillo. */
const botonesDeOrden = (hoja: HTMLElement) => [/^Agregar uno de /, /^Quitar uno de /, /^Quitar$/].map((name) => within(hoja).getAllByRole('button', { name })[0]!);
const confirmada = (hoja: HTMLElement) => within(hoja).findByRole('button', { name: 'Cambiar orden' });
const notas = (m: Pick<Mesa, 'orden'>) => m.orden.orden()?.items.map((i) => i.notas);
const de = (m: Pick<Mesa, 'orden'>, metodo: string) => m.orden.llamadas.filter((l) => l.metodo === metodo);
/** Lo que se anuncia, sin el texto del botón que lo cierra. */
const alertas = () => screen.queryAllByRole('alert').map((a) => a.textContent!.replace(/Entendido$/, ''));
const caida = () => errorSimulado(503, 'SERVICIO_OCUPADO', 'x');

/** El servidor guarda y la respuesta se pierde; el canal también está caído hasta llamar lo que se devuelve. */
function cortarRed(m: Pick<Mesa, 'orden' | 'entrada'>) {
  const real = m.orden.servicio.cambiar;
  const volver = m.entrada.retener('estado');
  m.orden.servicio.cambiar = async (itemId, cambios) => {
    m.orden.servicio.cambiar = real;
    await real(itemId, cambios);
    throw errorSimulado(0, 'SIN_RED', 'Sin red.');
  };
  return volver;
}

/** Cada `cambiar` espera a que la prueba diga si responde (`ok`) o falla (`mal`). */
function puertas(m: Pick<Mesa, 'orden'>, guardar: (nota: string) => string = (n) => n) {
  const real = m.orden.servicio.cambiar;
  const abiertas: { ok: () => Promise<void>; mal: (e?: unknown) => Promise<void> }[] = [];
  m.orden.servicio.cambiar = async (itemId, cambios) => {
    const d = diferido<void>();
    abiertas.push({ ok: () => act(async () => d.resolver()), mal: (e = caida()) => act(async () => d.rechazar(e)) });
    await d.promesa;
    return real(itemId, typeof cambios.notas === 'string' ? { ...cambios, notas: guardar(cambios.notas) } : cambios);
  };
  return abiertas;
}

/** La orden sale confirmada desde otra pestaña, y aquí se deshace. */
async function confirmarEnOtraPestana(m: Mesa & { hoja: HTMLElement }) {
  await act(async () => void (await m.orden.servicio.confirmar(`otra-${Math.random()}`)));
  await confirmada(m.hoja);
}
async function deshacer(m: Mesa & { hoja: HTMLElement }) {
  await avanzar(1000);
  fireEvent.click(boton(m.hoja, 'Cambiar orden'));
  await within(m.hoja).findByRole('button', { name: CONFIRMAR });
  await avanzar(1000);
  abrirDe(m.hoja); // confirmada, «Cantidad y nota» quedó plegada
}

describe('con la nota en duda, volver a lo guardado se vuelve a mandar (AC-10.6)', () => {
  // @ac AC-10.6
  it.each([
    ['borrada sin respuesta y vuelta a escribir igual', ALERGIA, '', ALERGIA],
    ['cambiada sin respuesta y vuelta a borrar', '', 'con mucho cacahuate', ''],
  ])('%s', async (_caso, primero, perdido, ultimo) => {
    const m = await conPlatillos();
    if (primero) {
      escribir(campo(m.hoja), primero);
      fireEvent.blur(campo(m.hoja));
      await waitFor(() => expect(notas(m)).toEqual([primero]));
      await avanzar(100);
    }
    const volver = cortarRed(m);
    escribir(campo(m.hoja), perdido);
    fireEvent.blur(campo(m.hoja));
    await within(m.hoja).findByRole('alert');
    escribir(campo(m.hoja), ultimo);
    fireEvent.blur(campo(m.hoja));
    await avanzar(50);
    await act(async () => volver());
    await avanzar(3000);
    expect(campo(m.hoja)).toHaveValue(ultimo);
    tocarConfirmar(m.hoja);
    await confirmada(m.hoja);
    await avanzar(100);
    expect(notas(m)).toEqual([ultimo || null]);
    expect(alertas()).toEqual([]);
  });

  // @ac AC-10.6
  it('y mientras no conste, la copia del teléfono la guarda', async () => {
    const m = await conPlatillos();
    escribir(campo(m.hoja), ALERGIA);
    fireEvent.blur(campo(m.hoja));
    await waitFor(() => expect(notas(m)).toEqual([ALERGIA]));
    await avanzar(100);
    cortarRed(m);
    escribir(campo(m.hoja), '');
    fireEvent.blur(campo(m.hoja));
    await within(m.hoja).findByRole('alert');
    escribir(campo(m.hoja), ALERGIA);
    expect(Object.values({ ...window.localStorage }).join()).toContain('"notas":{');
  });
});

describe('mientras viaja la confirmación la orden no se cambia (AC-10.6)', () => {
  // @ac AC-10.6
  it('«+», «−» y «Quitar» se ven deshabilitados y no mandan nada; si la confirmación falla, vuelven', async () => {
    const m = await conPlatillos();
    mas(m.hoja);
    await avanzar(500);
    const soltar = m.orden.retener('confirmar');
    m.orden.fallarUnaVez('confirmar', caida());
    const antes = de(m, 'cambiar').length;
    tocarConfirmar(m.hoja);
    await waitFor(() => expect(de(m, 'confirmar')).toHaveLength(1));
    for (const b of botonesDeOrden(m.hoja)) expect(b).toBeDisabled();
    mas(m.hoja);
    await act(async () => soltar());
    await within(m.hoja).findByRole('alert');
    await avanzar(100);
    expect(de(m, 'cambiar')).toHaveLength(antes);
    for (const b of botonesDeOrden(m.hoja)) expect(b).toBeEnabled();
    expect(campo(m.hoja)).not.toHaveAttribute('readonly');
  });

  // @ac AC-10.6
  it('tampoco salen por el controlador: ni con la confirmación en camino ni con la orden congelada', async () => {
    const llamadas: string[] = [];
    const enEspera = diferido<MiOrden>();
    const pedir = (metodo: string) => () => {
      llamadas.push(metodo);
      return enEspera.promesa;
    };
    const servicio = { cambiar: pedir('cambiar'), quitar: pedir('quitar'), confirmar: pedir('confirmar') } as unknown as ServicioOrden;
    const almacen = crearAlmacenOrden();
    const item = { id: 'i1', platillo_id: PLATILLO_A, nombre: 'Guacamole', cantidad: 2, notas: null, precio_unitario: 145, subtotal: 290 };
    const mi_orden: MiOrden = { id: 'o1', estado: 'armando', items: [item], subtotal: 290 };
    const estado = { id: 'S', yo: 'y', miembros: [], total_miembros: 1, listos: 0, mi_orden } as unknown as SesionEstado;
    const { result } = renderHook(() => useOrden({ sesionId: 'S', estado, servicio, almacen }));
    let soltar!: () => void;
    act(() => void (soltar = result.current.congelar()));
    await act(async () => {
      expect(await result.current.cambiar('i1', { cantidad: 3 })).toBe(false);
      expect(await result.current.quitar('i1')).toBe(false);
      result.current.escribirNota('i1', 'tarde');
    });
    expect(llamadas).toEqual([]);
    expect(result.current.notas).toEqual({});
    act(() => soltar());
    await act(async () => void result.current.confirmar());
    await act(async () => {
      void result.current.cambiar('i1', { cantidad: 3 });
      void result.current.quitar('i1');
    });
    expect(llamadas).toEqual(['confirmar']);
  });
});

describe('«Confirmar» que no se hizo lo dice, y el aviso se queda (AC-10.6)', () => {
  // @ac AC-10.6
  it('aunque al volver la red el canal traiga la nota', async () => {
    const m = await conPlatillos();
    const volver = cortarRed(m);
    escribir(campo(m.hoja), ALERGIA);
    tocarConfirmar(m.hoja);
    await within(m.hoja).findByRole('alert');
    await act(async () => volver());
    await avanzar(5000);
    expect(de(m, 'confirmar')).toHaveLength(0);
    expect(alertas().length).toBeGreaterThan(0);
  });

  // @ac AC-10.6
  it('en «Confirmarlos y cerrar mi cuenta» se ve en esa hoja', async () => {
    const m = await conPlatillos([PLATILLO_A], { cuenta: { pendientesSinConfirmar: 1 } });
    escribir(campo(m.hoja), ALERGIA);
    await m.u.click(boton(m.hoja, 'Cerrar mi cuenta'));
    const cuenta = await paginaAbierta('Cerrar mi cuenta');
    await m.u.click(within(cuenta).getByRole('button', { name: 'Cerrar mi cuenta' }));
    const tocar = await within(cuenta).findByRole('button', { name: 'Confirmarlos y cerrar mi cuenta' });
    const volver = cortarRed(m);
    fireEvent.click(tocar);
    await avanzar(100);
    await act(async () => volver());
    await avanzar(5000);
    expect(m.cuenta.llamadas.filter((l) => l.metodo === 'cerrar')).toHaveLength(1);
    expect(within(cuenta).getAllByRole('alert').map((a) => a.textContent)).toContainEqual(expect.stringMatching(/Sin conexión|No pudimos/));
  });

  // @ac AC-10.6
  it('también si otro toque había limpiado el aviso de lo que falló', async () => {
    const m = await conPlatillos([PLATILLO_A, PLATILLO_B]);
    const abiertas = puertas(m);
    mas(m.hoja, 0);
    mas(m.hoja, 1);
    tocarConfirmar(m.hoja);
    await waitFor(() => expect(abiertas).toHaveLength(1));
    await abiertas[0]!.mal();
    await waitFor(() => expect(abiertas).toHaveLength(2));
    mas(m.hoja, 1);
    await abiertas[1]!.ok();
    await waitFor(() => expect(abiertas).toHaveLength(3));
    await abiertas[2]!.ok();
    await avanzar(500);
    expect(de(m, 'confirmar')).toHaveLength(0);
    expect(alertas()).toEqual([GENERICO]);
  });

  // @ac AC-10.6
  it('si el fallo ya dijo por qué, se queda ese aviso', async () => {
    const m = await conPlatillos();
    m.orden.fallarUnaVez('cambiar', errorSimulado(429, 'DEMASIADAS_PETICIONES', 'x'));
    escribir(campo(m.hoja), ALERGIA);
    tocarConfirmar(m.hoja);
    await within(m.hoja).findByRole('alert');
    await avanzar(500);
    expect(alertas()).toHaveLength(1);
    expect(alertas()).not.toEqual([GENERICO]);
  });

  // @ac AC-10.6
  it('si la orden ya no se arma, no se dice que algo falló', async () => {
    const m = await conPlatillos();
    m.orden.fallarUnaVez('cambiar', errorSimulado(409, 'SESION_YA_ENVIADA', 'x'));
    escribir(campo(m.hoja), ALERGIA);
    tocarConfirmar(m.hoja);
    await waitFor(() => expect(alertas()).toContain(UNA_PERDIDA));
    await avanzar(500);
    expect(screen.queryByText(GENERICO)).toBeNull();
  });
});

describe('«Confirmarlos y cerrar mi cuenta» congela la orden sólo mientras viaja ese cierre (AC-10.6)', () => {
  const pedirCierre = async (m: Mesa & { hoja: HTMLElement }) => {
    await m.u.click(boton(m.hoja, 'Cerrar mi cuenta'));
    const cuenta = await paginaAbierta('Cerrar mi cuenta');
    await m.u.click(within(cuenta).getByRole('button', { name: 'Cerrar mi cuenta' }));
    return cuenta;
  };
  const volverAMiOrden = async (m: Mesa) => {
    await alMenu(m.u);
    await waitFor(() => expect(hayPagina()).toBeNull());
    const hoja = await abrirMiOrden(m.u);
    await abrirCantidadYNota(m.u, hoja);
    return hoja;
  };
  /** El cierre del servidor espera a la prueba; con «confirmar», primero confirma lo que tiene (como el de verdad). */
  function retenerCierre(m: Mesa, cual: 'confirmar' | null) {
    const real = m.cuenta.servicio.cerrar;
    const d = diferido<void>();
    const enCocina: unknown[] = [];
    let llego = false;
    m.cuenta.servicio.cerrar = async (propina, pendientes) => {
      if (pendientes === cual) {
        llego = true;
        await d.promesa;
        if (cual === 'confirmar') {
          await m.orden.servicio.confirmar('desde-la-cuenta');
          enCocina.push(...notas(m)!);
        }
      }
      return real(propina, pendientes);
    };
    return { enCocina, llegado: () => waitFor(() => expect(llego).toBe(true)), soltar: () => act(async () => d.resolver()), fallar: () => act(async () => d.rechazar(caida())) };
  }

  // @ac AC-10.6
  it('con ese cierre en camino no se escribe ni se toca la orden', async () => {
    const m = await conPlatillos([PLATILLO_A], { cuenta: { pendientesSinConfirmar: 1 } });
    mas(m.hoja);
    await avanzar(500);
    const cierre = retenerCierre(m, 'confirmar');
    const cuenta = await pedirCierre(m);
    await m.u.click(await within(cuenta).findByRole('button', { name: 'Confirmarlos y cerrar mi cuenta' }));
    await cierre.llegado();
    const hoja = await volverAMiOrden(m);
    expect(campo(hoja)).toHaveAttribute('readonly');
    for (const b of botonesDeOrden(hoja)) expect(b).toBeDisabled();
    escribir(campo(hoja), ALERGIA);
    expect(campo(hoja)).toHaveValue('');
    await cierre.soltar();
    await avanzar(3000);
    expect(cierre.enCocina).toEqual([null]);
  });

  // @ac AC-10.6
  it('si ese cierre falla, la orden se puede cambiar otra vez', async () => {
    const m = await conPlatillos([PLATILLO_A], { cuenta: { pendientesSinConfirmar: 1 } });
    mas(m.hoja);
    await avanzar(500);
    const cierre = retenerCierre(m, 'confirmar');
    const cuenta = await pedirCierre(m);
    await m.u.click(await within(cuenta).findByRole('button', { name: 'Confirmarlos y cerrar mi cuenta' }));
    await cierre.llegado();
    await cierre.fallar();
    await avanzar(500);
    const hoja = await volverAMiOrden(m);
    expect(campo(hoja)).not.toHaveAttribute('readonly');
    for (const b of botonesDeOrden(hoja)) expect(b).toBeEnabled();
  });

  // @ac AC-10.6
  it('el primer intento de cerrar, que no confirma nada, no la congela', async () => {
    const m = await conPlatillos([PLATILLO_A], { cuenta: { pendientesSinConfirmar: 1 } });
    const cierre = retenerCierre(m, null);
    await pedirCierre(m);
    await cierre.llegado();
    const hoja = await volverAMiOrden(m);
    expect(campo(hoja)).not.toHaveAttribute('readonly');
    expect(boton(hoja, 'Quitar')).toBeEnabled();
    await cierre.soltar();
  });
});

describe('lo escrito mientras se guardan las notas también se guarda (AC-10.6)', () => {
  // @ac AC-10.6
  it('aunque llegue con el último guardado ya en camino', async () => {
    const m = await conPlatillos();
    const abiertas = puertas(m);
    escribir(campo(m.hoja), 'sin cebolla');
    tocarConfirmar(m.hoja);
    await waitFor(() => expect(abiertas).toHaveLength(1));
    mas(m.hoja);
    await abiertas[0]!.ok();
    await waitFor(() => expect(abiertas).toHaveLength(2));
    escribir(campo(m.hoja), `sin cebolla, ${ALERGIA}`);
    await abiertas[1]!.ok();
    await waitFor(() => expect(abiertas).toHaveLength(3));
    await abiertas[2]!.ok();
    await confirmada(m.hoja);
    expect(notas(m)).toEqual([`sin cebolla, ${ALERGIA}`]);
    expect(alertas()).toEqual([]);
  });

  // @ac AC-10.6
  it.each([
    ['', false],
    [', también después de un 404 ya aclarado (T-4.142)', true],
  ])('tres vueltas como mucho: si se sigue escribiendo, no confirma y lo dice%s', async (_cuando, con404) => {
    const m = await conPlatillos();
    if (con404) {
      m.orden.fallarUnaVez('cambiar', errorSimulado(404, 'PLATILLO_NO_ENCONTRADO', 'x'));
      mas(m.hoja);
      await waitFor(() => expect(alertas()).toEqual(['Ese platillo ya no está disponible hoy.']));
    }
    const abiertas = puertas(m);
    escribir(campo(m.hoja), 'nota 0');
    tocarConfirmar(m.hoja);
    for (let i = 0; i < 3; i++) {
      await waitFor(() => expect(abiertas).toHaveLength(i + 1));
      escribir(campo(m.hoja), `nota ${i + 1}`);
      await abiertas[i]!.ok();
    }
    await avanzar(500);
    expect(abiertas).toHaveLength(3);
    expect(de(m, 'confirmar')).toHaveLength(0);
    expect(alertas()).toEqual([GENERICO]);
    expect(campo(m.hoja)).toHaveValue('nota 3');
  });

  // @ac AC-10.6
  it('si el servidor la guarda distinta, lo mismo no se manda dos veces', async () => {
    const m = await conPlatillos();
    const abiertas = puertas(m, (n) => n.toUpperCase());
    escribir(campo(m.hoja), 'sin cebolla');
    tocarConfirmar(m.hoja);
    await waitFor(() => expect(abiertas).toHaveLength(1));
    escribir(campo(m.hoja), 'sin cebolla ');
    await abiertas[0]!.ok();
    await confirmada(m.hoja);
    expect(abiertas).toHaveLength(1);
  });

  // @ac AC-10.6
  it('una nota que ya no cabe, escrita durante el guardado, no se manda: lleva a corregirla sin decir que algo falló', async () => {
    const m = await conPlatillos([PLATILLO_A, PLATILLO_B]);
    const abiertas = puertas(m);
    escribir(campos(m.hoja)[0]!, 'sin cebolla');
    tocarConfirmar(m.hoja);
    await waitFor(() => expect(abiertas).toHaveLength(1));
    escribir(campoDe(m.hoja, 1), 'y'.repeat(141));
    await abiertas[0]!.ok();
    await avanzar(500);
    expect(abiertas).toHaveLength(1);
    expect(de(m, 'confirmar')).toHaveLength(0);
    expect(screen.queryByText(GENERICO)).toBeNull();
    expect(campo(m.hoja)).toHaveValue('y'.repeat(141));
  });

  // @ac AC-10.6
  it('quitar un platillo mientras tanto no manda su nota ni detiene la confirmación', async () => {
    const m = await conPlatillos([PLATILLO_A, PLATILLO_B]);
    const soltar = m.orden.retener('cambiar');
    escribir(campo(m.hoja), 'sin cebolla');
    escribir(campoDe(m.hoja, 1), 'sin mayonesa'); // plegar la primera ya la mandó
    tocarConfirmar(m.hoja);
    await waitFor(() => expect(de(m, 'cambiar')).toHaveLength(1));
    fireEvent.click(within(m.hoja).getByRole('button', { name: 'Quitar' }));
    await act(async () => soltar());
    await avanzar(500);
    expect(alertas()).toEqual([]);
    expect(de(m, 'cambiar')).toHaveLength(1);
    expect(de(m, 'confirmar')).toHaveLength(1);
    expect(notas(m)).toEqual(['sin cebolla']);
  });

  // @ac AC-10.4
  it('el cambio de precio se avisa aunque antes se guarde una nota', async () => {
    const m = await conPlatillos();
    escribir(campo(m.hoja), 'sin cebolla');
    m.orden.cambiarPrecio(PLATILLO_A, 199);
    tocarConfirmar(m.hoja);
    await confirmada(m.hoja);
    await avanzar(200);
    expect(alertas()).toEqual([expect.stringContaining('cambió de')]);
  });
});

describe('la cocina recibe lo que se ve en el campo, con la red lenta (AC-10.6)', () => {
  const salirCon = (hoja: HTMLElement, texto: string) => {
    escribir(campo(hoja), texto);
    fireEvent.blur(campo(hoja));
  };

  // @ac AC-10.6
  it('A en camino, escribe B y sale del campo, vuelve a A: se manda A otra vez', async () => {
    const m = await conPlatillos();
    const soltar = m.orden.retener('cambiar');
    escribir(campo(m.hoja), ALERGIA);
    tocarConfirmar(m.hoja);
    await waitFor(() => expect(de(m, 'cambiar')).toHaveLength(1));
    salirCon(m.hoja, 'sin sal');
    escribir(campo(m.hoja), ALERGIA);
    await act(async () => soltar());
    await avanzar(2000);
    expect(notas(m)).toEqual([ALERGIA]);
    expect(de(m, 'confirmar')).toHaveLength(1);
    expect(alertas()).toEqual([]);
  });

  // @ac AC-10.6
  it('A y sale, la vacía y sale, vuelve a A y «Confirmar», todo en un viaje', async () => {
    const m = await conPlatillos();
    const soltar = m.orden.retener('cambiar');
    salirCon(m.hoja, ALERGIA);
    salirCon(m.hoja, '');
    escribir(campo(m.hoja), ALERGIA);
    tocarConfirmar(m.hoja);
    await act(async () => soltar());
    await avanzar(2000);
    expect(notas(m)).toEqual([ALERGIA]);
    expect(de(m, 'confirmar')).toHaveLength(1);
    expect(alertas()).toEqual([]);
  });

  // @ac AC-10.6
  it('lo que no se pudo guardar en un «Confirmar» se vuelve a mandar en el siguiente', async () => {
    const m = await conPlatillos();
    m.orden.fallarUnaVez('cambiar', caida());
    escribir(campo(m.hoja), ALERGIA);
    tocarConfirmar(m.hoja);
    await within(m.hoja).findByRole('alert');
    await avanzar(500);
    tocarConfirmar(m.hoja);
    await confirmada(m.hoja);
    expect(notas(m)).toEqual([ALERGIA]);
  });
});

describe('el aviso de nota perdida dice lo que sigue perdido (AC-10.6)', () => {
  // @ac AC-10.6
  it('si la nota después sí se guardó, sale del aviso', async () => {
    const m = await conPlatillos();
    escribir(campo(m.hoja), ALERGIA);
    await confirmarEnOtraPestana(m);
    expect(alertas()).toEqual([UNA_PERDIDA]);
    await deshacer(m);
    escribir(campo(m.hoja), ALERGIA);
    tocarConfirmar(m.hoja);
    await confirmada(m.hoja);
    await avanzar(500);
    expect(notas(m)).toEqual([ALERGIA]);
    expect(alertas()).toEqual([]);
  });

  // @ac AC-10.6
  it('dos platillos que se llaman igual: guardar la nota de uno no calla la del otro', async () => {
    const m = await conPlatillos([PLATILLO_A, PLATILLO_B], {}, IGUALES);
    escribir(campo(m.hoja), 'sin cebolla');
    m.orden.fallarUnaVez('cambiar', caida()); // la de la primera no se guarda al plegarla
    escribir(campoDe(m.hoja, 1), 'sin mayonesa');
    await confirmarEnOtraPestana(m);
    await deshacer(m);
    escribir(campoDe(m.hoja, 0), 'sin cebolla');
    fireEvent.blur(campo(m.hoja));
    await waitFor(() => expect(alertas()).toEqual([UNA_PERDIDA]));
  });

  // @ac AC-10.6
  it('dos notas que se pierden en momentos distintos salen las dos', async () => {
    const m = await conPlatillos([PLATILLO_A, PLATILLO_B]);
    escribir(campo(m.hoja), 'sin cebolla');
    await confirmarEnOtraPestana(m);
    await deshacer(m);
    escribir(campoDe(m.hoja, 1), 'sin mayonesa');
    await confirmarEnOtraPestana(m);
    expect(alertas()).toEqual(['Las últimas notas de Guacamole de la casa y Tostadas de atún no se guardaron. Díselas a tu mesero.']);
  });

  // @ac AC-10.6
  it('la misma, perdida dos veces, sale una sola vez', async () => {
    const m = await conPlatillos();
    escribir(campo(m.hoja), 'sin cebolla');
    await confirmarEnOtraPestana(m);
    await deshacer(m);
    escribir(campo(m.hoja), 'sin cebolla');
    await confirmarEnOtraPestana(m);
    expect(alertas()).toEqual([UNA_PERDIDA]);
  });

  // @ac AC-10.6
  it('al cambiar de sesión, el de la mesa anterior se va', () => {
    const almacen = crearAlmacenOrden();
    const servicio = {} as ServicioOrden;
    const item = { id: 'i1', platillo_id: PLATILLO_A, nombre: 'Guacamole', cantidad: 1, notas: null, precio_unitario: 145, subtotal: 145 };
    const con = (estado: MiOrden['estado']) => ({ id: 'S', yo: 'y', miembros: [], total_miembros: 1, listos: 0, mi_orden: { id: 'o1', estado, items: [item], subtotal: 145 } }) as unknown as SesionEstado;
    const { result, rerender } = renderHook((p: { estado: SesionEstado | null; sesionId: string }) => useOrden({ ...p, servicio, almacen }), {
      initialProps: { estado: con('armando') as SesionEstado | null, sesionId: 'S' },
    });
    act(() => result.current.escribirNota('i1', ALERGIA));
    rerender({ estado: con('confirmada'), sesionId: 'S' });
    expect(result.current.notasPerdidas).toEqual(['Guacamole']);
    rerender({ estado: null, sesionId: 'otra-mesa' });
    expect(result.current.notasPerdidas).toEqual([]);
  });
});
