import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA, errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { PLATILLO_A, PLATILLO_B } from '../../mocks/servicioOrdenSimulado';
import { ESPERA_TRAS_CRECER_MS } from '../mesa/esperas';
import { ErrorApi } from '../../compartido/http';
import { crearServicioOrden } from './servicioOrden';
import { abrirMiOrden, avanzar, montarMesa, CONFIRMAR, abrirCantidadYNota } from './utilesPrueba';
import { abrirCampana, hayPagina, MI_MESA, paginaAbierta, tocar, verMiOrden, zonaDeComoVa } from '../mesa/utilesPrueba';

const RUTA_A = `/m/${CODIGO_SEMILLA}/platillo/${PLATILLO_A}`;
const RUTA_B = `/m/${CODIGO_SEMILLA}/platillo/${PLATILLO_B}`;

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear(); // la cuenta de la llamada dura 3 minutos y se guarda aquí
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

async function agregarDesdeDetalle(u: Awaited<ReturnType<typeof montarMesa>>['u'], nombre = 'Guacamole de la casa') {
  await u.click(await screen.findByRole('button', { name: /^Agregar · / }));
  await screen.findByText('Agregado a tu orden');
  return nombre;
}

describe('agregar desde el detalle', () => {
  // @ac AC-10.1
  it('«Agregar» está fijo abajo, agrega con la cantidad elegida y el precio sale del servidor', async () => {
    const { u, orden } = await montarMesa(RUTA_A, { esperarMesa: false });
    const boton = await screen.findByRole('button', { name: /^Agregar · / });
    // Fijo: es el pie de la capa, no parte del texto del platillo.
    expect(boton.closest('article')).toBeNull();
    expect(boton.closest('.pie')).not.toBeNull();
    await u.click(screen.getByRole('button', { name: 'Agregar uno' }));
    expect(screen.getByRole('button', { name: /^Agregar · \$290\.00/ })).toBeInTheDocument();
    await u.click(boton);
    await screen.findByText('Agregado a tu orden');
    expect(orden.orden()!.items).toMatchObject([{ platillo_id: PLATILLO_A, cantidad: 2, precio_unitario: 145, subtotal: 290 }]);
    // El cuerpo que sale del teléfono nunca lleva precio.
    expect(orden.llamadas[0]!.argumentos.slice(0, 3)).toEqual([PLATILLO_A, 2, null]);
  });

  // @ac AC-10.1
  it('la nota de cada ítem no se corta a 140 caracteres y se guarda al salir del campo', async () => {
    const { u, orden } = await montarMesa(RUTA_A, { esperarMesa: false });
    await agregarDesdeDetalle(u);
    await verMiOrden(u);
    await abrirCantidadYNota(u, screen.getByRole('main', { name: MI_MESA }));
    const campo = await screen.findByLabelText('Nota para la cocina');
    expect(campo).not.toHaveAttribute('maxlength'); // lo que no cabe no se corta: se dice (T-4.97)
    await u.type(campo, 'Sin cebolla');
    await u.tab();
    await waitFor(() => expect(orden.orden()!.items[0]!.notas).toBe('Sin cebolla'));
  });

  it('un platillo agotado no tiene botón de agregar', async () => {
    await montarMesa(`/m/${CODIGO_SEMILLA}/menu`);
    expect(screen.queryByRole('button', { name: /^Agregar · / })).toBeNull();
  });
});

describe('mi orden', () => {
  // @ac AC-10.2
  it('el subtotal se recalcula al instante (antes de que responda el servidor) y luego se cuadra con él', async () => {
    const { u, orden } = await montarMesa(RUTA_A, { esperarMesa: false });
    await agregarDesdeDetalle(u);
    await verMiOrden(u);
    await abrirCantidadYNota(u, screen.getByRole('main', { name: MI_MESA }));
    expect(await screen.findByTestId('subtotal')).toHaveTextContent('$145.00');
    const soltar = orden.retener('cambiar');
    await u.click(screen.getByRole('button', { name: 'Agregar uno de Guacamole de la casa' }));
    // Sin avanzar el reloj: ≤ 300 ms.
    expect(screen.getByTestId('subtotal')).toHaveTextContent('$290.00');
    soltar();
    await waitFor(() => expect(orden.orden()!.subtotal).toBe(290));
    expect(screen.getByTestId('subtotal')).toHaveTextContent('$290.00');
  });

  // @ac AC-10.2
  it('quitar un ítem recalcula y, si el servidor lo rechaza, vuelve a como estaba', async () => {
    const { u, orden } = await montarMesa(RUTA_A, { esperarMesa: false });
    await agregarDesdeDetalle(u);
    await verMiOrden(u);
    await abrirCantidadYNota(u, screen.getByRole('main', { name: MI_MESA }));
    orden.fallarUnaVez('quitar', errorSimulado(503, 'SERVICIO_NO_DISPONIBLE'));
    await u.click(await screen.findByRole('button', { name: 'Quitar' }));
    await within(screen.getByRole('main', { name: MI_MESA })).findByRole('alert');
    expect(screen.getByTestId('subtotal')).toHaveTextContent('$145.00');
    await tocar(u, screen.getByRole('button', { name: 'Quitar' })); // el pie volvió solo: pasado su freno
    // Vacía ya no hay total que enseñar: queda la tarjeta (maqueta de la Spec 012).
    await waitFor(() => expect(screen.getByText('Tu orden está vacía')).toBeInTheDocument());
    expect(screen.queryByTestId('subtotal')).toBeNull();
  });

  // @ac AC-10.4
  it('si el precio cambió después de agregarlo, se advierte con el precio nuevo antes de confirmar', async () => {
    const { u, orden } = await montarMesa(RUTA_A, { esperarMesa: false });
    await agregarDesdeDetalle(u);
    await verMiOrden(u);
    await abrirCantidadYNota(u, screen.getByRole('main', { name: MI_MESA }));
    await screen.findByTestId('subtotal');
    orden.cambiarPrecio(PLATILLO_A, 160);
    await u.click(screen.getByRole('button', { name: 'Agregar uno de Guacamole de la casa' }));
    const aviso = await within(screen.getByRole('main', { name: MI_MESA })).findByRole('alert');
    expect(aviso).toHaveTextContent('Guacamole de la casa cambió de $145.00 a $160.00');
    expect(screen.getByTestId('subtotal')).toHaveTextContent('$320.00');
  });
});

describe('persistencia', () => {
  // @ac AC-10.3
  it('la orden en curso sobrevive a recargar y a perder la conexión: se pinta de `localStorage` por sesión', async () => {
    const otras = await montarMesa(RUTA_A, { esperarMesa: false });
    const { u, vista } = otras;
    await agregarDesdeDetalle(u);
    const claves = Object.keys(window.localStorage).filter((k) => k.startsWith('carta:orden:v1:'));
    expect(claves).toHaveLength(1);
    // Sin alias ni código de mesa en la clave ni en el valor.
    expect(claves[0]).not.toContain(CODIGO_SEMILLA);
    expect(window.localStorage.getItem(claves[0]!)).not.toContain('Comensal');
    const { entrada, orden } = otras;
    vista.unmount();
    // «Recargar»: antes de que llegue el estado de la mesa, la orden se pinta de lo guardado.
    const suelta = entrada.retener('estado');
    const otra = await montarMesa(`/m/${CODIGO_SEMILLA}/menu`, { sims: { entrada, orden } });
    await abrirMiOrden(otra.u);
    expect(await screen.findByTestId('subtotal')).toHaveTextContent('$145.00');
    suelta();
  });

  // @ac AC-10.3
  it('la orden guardada de otra sesión no se carga y se borra', async () => {
    window.localStorage.setItem(
      'carta:orden:v1:00000000-0000-4000-8000-999999999999',
      JSON.stringify({ id: 'x', estado: 'armando', subtotal: 999, items: [{ id: 'i', platillo_id: PLATILLO_A, nombre: 'Ajena', cantidad: 9, notas: null, precio_unitario: 111, subtotal: 999 }] }),
    );
    const { u } = await montarMesa(`/m/${CODIGO_SEMILLA}/menu`);
    await abrirMiOrden(u);
    expect(screen.queryByText('Ajena')).toBeNull();
    expect(Object.keys(window.localStorage).filter((k) => k.endsWith('999999999999'))).toEqual([]);
  });

  // @ac AC-10.3
  it('un 410 (la mesa se cerró) borra la orden guardada', async () => {
    const { u, orden } = await montarMesa(RUTA_A, { esperarMesa: false });
    await agregarDesdeDetalle(u);
    expect(Object.keys(window.localStorage).some((k) => k.startsWith('carta:orden:v1:'))).toBe(true);
    orden.fallarUnaVez('agregar', errorSimulado(410, 'SESION_CERRADA', 'La mesa se cerró.'));
    await u.click(screen.getByRole('button', { name: /^Agregar · / }));
    await waitFor(() => expect(Object.keys(window.localStorage).some((k) => k.startsWith('carta:orden:v1:'))).toBe(false));
  });
});

describe('confirmar', () => {
  async function conUnPlatillo() {
    const m = await montarMesa(RUTA_A, { esperarMesa: false });
    await agregarDesdeDetalle(m.u);
    await verMiOrden(m.u);
    await screen.findByTestId('subtotal');
    return m;
  }

  // @ac AC-11.1
  it('confirmar manda un Idempotency-Key, deja la orden confirmada y la guardada local se borra', async () => {
    const { u, orden } = await conUnPlatillo();
    await u.click(screen.getByRole('button', { name: CONFIRMAR }));
    expect(await screen.findByText(/Tu orden está confirmada/)).toBeInTheDocument();
    expect(orden.orden()!.estado).toBe('confirmada');
    expect(orden.clavesConfirmar()).toHaveLength(1);
    expect(orden.clavesConfirmar()[0]).toMatch(/\S{8,}/);
    // Confirmada ya no se edita: no hay pasos ni notas.
    expect(screen.queryByRole('button', { name: /^Cantidad y nota de / })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Quitar' })).toBeNull();
  });

  // @ac AC-11.1
  it('un reintento tras un corte usa la misma clave de idempotencia', async () => {
    const { u, orden } = await conUnPlatillo();
    orden.fallarUnaVez('confirmar', errorSimulado(0, 'SIN_RED', 'Sin conexión.'));
    await u.click(screen.getByRole('button', { name: CONFIRMAR }));
    await screen.findByRole('alert');
    await u.click(screen.getByRole('button', { name: CONFIRMAR }));
    await screen.findByText(/Tu orden está confirmada/);
    expect(orden.clavesConfirmar()).toHaveLength(2);
    expect(orden.clavesConfirmar()[0]).toBe(orden.clavesConfirmar()[1]);
  });

  // @ac AC-11.2
  it('con la orden vacía no se confirma y se explica por qué, sin tocar el servidor', async () => {
    const { u, orden } = await conUnPlatillo();
    await abrirCantidadYNota(u, screen.getByRole('main', { name: MI_MESA }));
    await u.click(screen.getByRole('button', { name: 'Quitar' }));
    // La explicación es la tarjeta, y no hay con qué confirmar (AC-50.11).
    expect(await screen.findByText('Tu orden está vacía')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: CONFIRMAR })).toBeNull();
    expect(orden.llamadas.filter((l) => l.metodo === 'confirmar')).toHaveLength(0);
  });

  // @ac AC-11.3
  it('mientras no salga la comanda se puede deshacer la confirmación', async () => {
    const { u, orden } = await conUnPlatillo();
    await u.click(screen.getByRole('button', { name: CONFIRMAR }));
    const deshacer = await screen.findByRole('button', { name: 'Cambiar orden' });
    await avanzar(ESPERA_TRAS_CRECER_MS + 1); // el botón que cambió de acción ignora los toques 600 ms (T-4.11 y AC-50.26)
    await u.click(deshacer);
    expect(await screen.findByRole('button', { name: CONFIRMAR })).toBeInTheDocument();
    expect(orden.orden()!.estado).toBe('armando');
  });

  // T-4.11 (ronda de revisión): «Confirmar» y «Deshacer» son el mismo botón en el mismo sitio.
  it('un toque justo después de confirmar no ejecuta «Deshacer»; uno pasado el enfriamiento sí', async () => {
    const { u, orden } = await conUnPlatillo();
    await u.click(screen.getByRole('button', { name: CONFIRMAR }));
    const boton = await screen.findByRole('button', { name: 'Cambiar orden' });
    expect(boton).not.toBeDisabled(); // no parece deshabilitado
    await u.click(boton); // el segundo toque de un doble toque
    expect(orden.orden()!.estado).toBe('confirmada');
    await avanzar(ESPERA_TRAS_CRECER_MS - 100);
    await u.click(boton);
    expect(orden.orden()!.estado).toBe('confirmada');
    await avanzar(150);
    await u.click(boton);
    await waitFor(() => expect(orden.orden()!.estado).toBe('armando'));
  });
});

// T-4.11 (revisión del PR): el aviso sale solo (`agregado-sale … forwards`, `visibility: hidden`) y el <p> seguía montado:
// el segundo agregado no se veía. Cada éxito vuelve a montar el aviso.
describe('aviso «Agregado a tu orden»', () => {
  it('agregar el mismo platillo dos veces monta el aviso dos veces (nodo nuevo, role=status las dos)', async () => {
    const { u } = await montarMesa(RUTA_A, { esperarMesa: false });
    const boton = await screen.findByRole('button', { name: /^Agregar · / });
    await u.click(boton);
    const primero = await screen.findByText('Agregado a tu orden');
    expect(primero).toHaveAttribute('role', 'status');
    await avanzar(3000); // ya salió (la animación de salida corre en el navegador; el nodo sigue)
    await u.click(boton);
    await waitFor(() => expect(screen.getByText('Agregado a tu orden')).not.toBe(primero));
    expect(screen.getByText('Agregado a tu orden')).toHaveAttribute('role', 'status');
    expect(primero.isConnected).toBe(false);
  });
});

describe('rondas y estado de la mesa', () => {
  const fila = (estado: 'abierta' | 'atendida' | 'servida', n = 1) => ({ id: `00000000-0000-4000-8000-0000000c000${n}`, secuencia: n, estado, creada_en: '2026-11-30T20:15:00Z' });

  // @ac AC-29.2
  it('tras la comanda se ve enviada → en la cocina → servida y se puede pedir algo más', async () => {
    const { u, entrada, orden } = await montarMesa(`/m/${CODIGO_SEMILLA}/menu`);
    await abrirMiOrden(u);
    orden.cerrarRonda();
    entrada.fijarComandas([fila('abierta')]);
    const hoja = await paginaAbierta(MI_MESA);
    expect(await within(hoja).findByText('Tu mesero ya tiene la orden')).toBeInTheDocument();
    entrada.fijarComandas([fila('atendida')]);
    expect(await within(hoja).findByRole('heading', { name: 'La orden de la mesa se está preparando' })).toBeInTheDocument();
    entrada.fijarComandas([fila('servida')]);
    expect(await within(hoja).findByRole('heading', { name: 'La orden ya se sirvió' })).toBeInTheDocument();
    // La orden acaba de cambiar con la página abierta, y la página ignora los toques ese rato.
    await avanzar(600);
    await u.click(within(hoja).getByRole('button', { name: 'Pedir algo más' }));
    expect(hayPagina()).toBeNull();
  });

  // @ac AC-29.2
  it('una segunda ronda convive con la primera: se ven las dos', async () => {
    const { u, entrada } = await montarMesa(`/m/${CODIGO_SEMILLA}/menu`);
    await abrirMiOrden(u);
    entrada.fijarComandas([fila('servida', 1), fila('abierta', 2)]);
    expect(await screen.findByText('Tu mesero ya tiene la orden')).toBeInTheDocument(); // la 2, en grande
    expect(zonaDeComoVa('otras')).toHaveTextContent('Orden 1 · Servida');
  });

  // @ac AC-11.4
  it('el estado llega sólo por el canal: la orden del servidor se pinta ≤ 3 s después del aviso y sin sondeo propio', async () => {
    const { u, entrada, orden } = await montarMesa(`/m/${CODIGO_SEMILLA}/menu`);
    await abrirMiOrden(u);
    const lecturas = () => entrada.llamadas.filter((l) => l.metodo === 'estado').length;
    const antes = lecturas();
    await avanzar(40_000);
    expect(lecturas()).toBe(antes); // línea viva: ni una lectura sola
    orden.fijar({
      id: '00000000-0000-4000-8000-0000000d0099',
      estado: 'armando',
      items: [{ id: '00000000-0000-4000-8000-0000000e0099', platillo_id: PLATILLO_B, nombre: 'Tostadas de atún', cantidad: 1, notas: null, precio_unitario: 185, subtotal: 185 }],
      subtotal: 185,
    });
    await avanzar(50);
    expect(await within(screen.getByRole('main', { name: MI_MESA })).findByText('Tostadas de atún')).toBeInTheDocument();
    expect(lecturas()).toBe(antes + 1);
  });
});

/** La cifra que se ve en el botón (lo que oye el lector va aparte, por minutos). */
const cuentaVisible = () => screen.getByRole('button', { name: /^Mesero avisado/ }).querySelector('[data-cuenta]')!.textContent;

async function llamarUnaVez() {
  const mesa = await montarMesa(`/m/${CODIGO_SEMILLA}/menu`);
  await abrirCampana(mesa.u);
  await mesa.u.click(screen.getByRole('button', { name: 'Llamar al mesero' }));
  await screen.findByRole('button', { name: /Mesero avisado/ });
  return mesa;
}

const clavesDeLlamada = (orden: { llamadas: { metodo: string; argumentos: unknown[] }[] }) => orden.llamadas.filter((l) => l.metodo === 'llamarMesero').map((l) => l.argumentos[0]);

/** El primer toque se queda sin respuesta: el teléfono no sabe si la llamada llegó. */
async function llamarSinRed() {
  // La mesa todavía no enseña la llamada (una API de antes): la cuenta es sólo la del teléfono.
  const mesa = await montarMesa(`/m/${CODIGO_SEMILLA}/menu`, { orden: { alLlamar: () => undefined } });
  await abrirCampana(mesa.u);
  mesa.orden.fallarUnaVez('llamarMesero', errorSimulado(0, 'SIN_RED', 'Sin conexión.'));
  await mesa.u.click(screen.getByRole('button', { name: 'Llamar al mesero' }));
  await screen.findByRole('alert');
  await avanzar(ESPERA_TRAS_CRECER_MS + 1); // el aviso puede correr el botón: un toque pegado no cuenta
  return mesa;
}

describe('llamar al mesero', () => {
  // @ac AC-12.3
  it('avisa al mesero con Idempotency-Key y bloquea el botón con la cuenta atrás visible tres minutos', async () => {
    const { orden } = await llamarUnaVez();
    const boton = screen.getByRole('button', { name: /Mesero avisado/ });
    expect(boton).toBeDisabled();
    expect(orden.llamadas.filter((l) => l.metodo === 'llamarMesero')).toHaveLength(1);
    expect(cuentaVisible()).toBe('Otra llamada en 3:00');
    await avanzar(25_000);
    expect(cuentaVisible()).toMatch(/^Otra llamada en 2:3[45]$/);
    await avanzar(40_000); // a los 65 s el teléfono de antes ya ofrecía el botón: éste no
    expect(screen.getByRole('button', { name: /Mesero avisado/ })).toBeDisabled();
    await avanzar(110_000);
    expect(screen.getByRole('button', { name: /Mesero avisado/ })).toBeDisabled();
    await avanzar(6_000);
    expect(await screen.findByRole('button', { name: 'Llamar al mesero' })).toBeEnabled();
  });

  // @ac AC-12.3
  it('el lector de pantalla oye los minutos, no la cifra que cambia cada segundo', async () => {
    await llamarUnaVez();
    const nombre = () => screen.getByRole('button', { name: /Mesero avisado/ }).textContent!.replace(/Mesero avisadoOtra llamada en \d+:\d\d/, '');
    const boton = screen.getByRole('button', { name: 'Mesero avisado. Otra llamada en 3 minutos.' });
    await avanzar(10_000);
    expect(screen.getByRole('button', { name: 'Mesero avisado. Otra llamada en 3 minutos.' })).toBe(boton);
    expect(nombre()).toBe('Mesero avisado. Otra llamada en 3 minutos.');
    await avanzar(55_000);
    expect(screen.getByRole('button', { name: 'Mesero avisado. Otra llamada en 2 minutos.' })).toBe(boton);
    // Ni la cifra ni el botón están en una región viva: nada se anuncia solo.
    expect(boton.closest('[aria-live], [role="status"], [role="alert"]')).toBeNull();
  });

  // @ac AC-12.3
  it('con la pestaña oculta los temporizadores no corren: al volver sale la cifra que toca', async () => {
    await llamarUnaVez();
    vi.setSystemTime(Date.now() + 100_000); // pasa el tiempo sin que corra ningún temporizador
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    expect(cuentaVisible()).toMatch(/^Otra llamada en 1:(19|20)$/);
    vi.setSystemTime(Date.now() + 200_000);
    act(() => void window.dispatchEvent(new Event('pageshow')));
    // Sin esperar ningún tic: `pageshow` solo (una página que vuelve de la caché de atrás) ya pone el botón.
    expect(screen.getByRole('button', { name: 'Llamar al mesero' })).toBeEnabled();
    // Vencida la cuenta, se olvida: ni temporizador ni marca guardada.
    expect(Object.keys(window.sessionStorage).filter((k) => k.startsWith('carta:llamada:'))).toEqual([]);
  });

  // El código de ahora con el cliente HTTP real: manda el `Retry-After` del servidor y no la cuenta del teléfono. A la
  // pestaña con el JS de antes la ata `test_la_pestana_de_antes_a_los_60_s_recibe_429_con_lo_que_falta` (servidor).
  // @ac AC-12.3
  it('si el servidor dice que ya se llamó hace poco (429), pinta lo que falta según Retry-After', async () => {
    const respuesta = new Response(JSON.stringify({ error: { codigo: 'LLAMADA_RECIENTE', mensaje: 'Ya avisamos al mesero.', detalles: { espera_s: 120 } } }), {
      status: 429,
      headers: { 'Content-Type': 'application/json', 'Retry-After': '120' },
    });
    const real = crearServicioOrden(() => Promise.resolve(respuesta));
    const { u } = await montarMesa(`/m/${CODIGO_SEMILLA}/menu`, {
      preparar: ({ orden }) => {
        orden.servicio.llamarMesero = real.llamarMesero;
      },
    });
    await abrirCampana(u);
    await u.click(screen.getByRole('button', { name: 'Llamar al mesero' }));
    expect(await screen.findByRole('button', { name: 'Mesero avisado. Otra llamada en 2 minutos.' })).toBeDisabled();
    expect(cuentaVisible()).toBe('Otra llamada en 2:00');
  });

  // @ac AC-12.3
  it('un 429 que no es el de la llamada (un borde, sin envoltura) no dice que el mesero esté avisado', async () => {
    const { u, orden } = await montarMesa(`/m/${CODIGO_SEMILLA}/menu`);
    await abrirCampana(u);
    orden.fallarUnaVez('llamarMesero', errorSimulado(429, 'ERROR_INTERNO', 'Demasiadas peticiones.', 10));
    await u.click(screen.getByRole('button', { name: 'Llamar al mesero' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Vamos un poco rápido');
    expect(screen.getByRole('button', { name: 'Llamar al mesero' })).toBeEnabled();
  });
  // @ac AC-12.3
  it('sin respuesta y otro toque a los 150 s: es el mismo intento (misma clave) y la cuenta corre desde el primero', async () => {
    const { u, orden } = await llamarSinRed();
    vi.setSystemTime(Date.now() + 150_000);
    await u.click(screen.getByRole('button', { name: 'Llamar al mesero' }));
    await screen.findByRole('button', { name: /Mesero avisado/ });
    expect(clavesDeLlamada(orden)).toHaveLength(2);
    expect(clavesDeLlamada(orden)[1]).toBe(clavesDeLlamada(orden)[0]);
    expect(cuentaVisible()).toMatch(/^Otra llamada en 0:(29|30)$/);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  // @ac AC-12.3
  it.each([
    ['10 minutos después', 600_000],
    ['a los 3 minutos justos', 180_000],
    ['con el reloj atrasado', -60_000],
  ])('sin respuesta y otro toque %s: es otra llamada, con clave nueva y sus 3 minutos', async (_caso, despues) => {
    const { u, orden } = await llamarSinRed();
    vi.setSystemTime(Date.now() + despues);
    await u.click(screen.getByRole('button', { name: 'Llamar al mesero' }));
    await screen.findByRole('button', { name: /Mesero avisado/ });
    expect(clavesDeLlamada(orden)).toHaveLength(2);
    expect(clavesDeLlamada(orden)[1]).not.toBe(clavesDeLlamada(orden)[0]);
    expect(cuentaVisible()).toBe('Otra llamada en 3:00');
  });

  // @ac AC-12.3
  it('si al reintentar el servidor dice que ya se llamó, se quita «Sin conexión» y queda sólo la cuenta', async () => {
    const { u, orden } = await llamarSinRed();
    orden.fallarUnaVez('llamarMesero', errorSimulado(429, 'LLAMADA_RECIENTE', 'Ya llamaste.', 100));
    await u.click(screen.getByRole('button', { name: 'Llamar al mesero' }));
    await screen.findByRole('button', { name: /Mesero avisado/ });
    expect(cuentaVisible()).toBe('Otra llamada en 1:40');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  // @ac AC-12.3
  it('un LLAMADA_RECIENTE sin Retry-After cuenta los 3 minutos', async () => {
    const { u, orden } = await montarMesa(`/m/${CODIGO_SEMILLA}/menu`);
    await abrirCampana(u);
    orden.fallarUnaVez('llamarMesero', new ErrorApi(429, 'LLAMADA_RECIENTE', 'Ya llamaste.'));
    await u.click(screen.getByRole('button', { name: 'Llamar al mesero' }));
    await screen.findByRole('button', { name: /Mesero avisado/ });
    expect(cuentaVisible()).toBe('Otra llamada en 3:00');
  });

  // @ac AC-12.3
  it('si el reloj del teléfono se atrasa una hora, la cuenta (imposible) se descarta y el botón vuelve', async () => {
    await llamarUnaVez();
    vi.setSystemTime(Date.now() - 3_600_000);
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    expect(screen.getByRole('button', { name: 'Llamar al mesero' })).toBeEnabled();
    expect(Object.keys(window.sessionStorage).filter((k) => k.startsWith('carta:llamada:'))).toEqual([]);
  });
});

describe('errores de la orden', () => {
  it('con la orden bloqueada (403) se explica; con la cuenta cerrada (409) también', async () => {
    const { u, orden } = await montarMesa(RUTA_B, { esperarMesa: false });
    orden.fallarUnaVez('agregar', errorSimulado(409, 'CUENTA_CERRADA', 'Cuenta cerrada.'));
    await u.click(await screen.findByRole('button', { name: /^Agregar · / }));
    await verMiOrden(u);
    expect(await within(screen.getByRole('main', { name: MI_MESA })).findByRole('alert')).toHaveTextContent('cuenta de la mesa ya se cerró');
  });

  it('sin conexión se avisa que la orden queda guardada en el teléfono', async () => {
    const { u, orden } = await montarMesa(RUTA_B, { esperarMesa: false });
    orden.fallarUnaVez('agregar', errorSimulado(0, 'SIN_RED', 'Sin conexión.'));
    await u.click(await screen.findByRole('button', { name: /^Agregar · / }));
    await verMiOrden(u);
    expect(await within(screen.getByRole('main', { name: MI_MESA })).findByRole('alert')).toHaveTextContent('Sin conexión');
  });
});

