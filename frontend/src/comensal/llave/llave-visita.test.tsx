import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { CODIGO_SEMILLA, errorSimulado, type OpcionesEntradaSimulado } from '../../mocks/servicioEntradaSimulado';
import { PLATILLO_A } from '../../mocks/servicioOrdenSimulado';
import { almacenArmadoDePrueba, armarDosGuacamoles, botonUnirme, CIFRAS, montarVisita, SECRETO } from './utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

const llamadasA = (m: Awaited<ReturnType<typeof montarVisita>>, metodo: string) => m.entrada.llamadas.filter((l) => l.metodo === metodo);

describe('ver no es entrar (AC-42.1, AC-42.3)', () => {
  // @ac AC-42.1
  it('escanear enseña el menú sin unirse: sólo se lee la mesa, y arma su orden en el teléfono', async () => {
    const m = await montarVisita({ ruta: `/m/${CODIGO_SEMILLA}` });
    // El código del QR lleva al menú, no a una bienvenida de la mesa.
    expect(await screen.findByRole('heading', { name: 'La Ceiba' })).toBeInTheDocument();
    expect(llamadasA(m, 'ver')).toHaveLength(1);
    expect(llamadasA(m, 'entrar')).toHaveLength(0);
    expect(llamadasA(m, 'unirse')).toHaveLength(0);
    expect(llamadasA(m, 'estado')).toHaveLength(0);
    expect(m.entrada.miembros()).toHaveLength(0); // nadie se sentó
    expect(screen.queryByRole('heading', { name: /Estás en la mesa/ })).toBeNull();
    expect((await screen.findAllByText('Guacamole de la casa')).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Unirme a la mesa 7' })).toBeInTheDocument();
  });

  // @ac AC-42.1
  it('lo armado vive sólo en el teléfono: el servicio de la orden de la mesa no se toca y el precio sale del menú', async () => {
    const { almacen } = almacenArmadoDePrueba();
    const m = await montarVisita({ ruta: `/m/${CODIGO_SEMILLA}/platillo/${PLATILLO_A}`, almacenArmado: almacen });
    await m.u.click(await screen.findByRole('button', { name: /^Agregar a mi orden/ }));
    await screen.findByText('Agregado a tu orden');
    expect(m.orden.llamadas).toHaveLength(0);
    const guardado = almacen.leerCualquiera();
    expect(guardado?.items).toMatchObject([{ platillo_id: PLATILLO_A, cantidad: 1, nombre: 'Guacamole de la casa' }]);
    // Lo guardado no lleva el código de la mesa ni ninguna llave (AC-42.11).
    expect(JSON.stringify(guardado)).not.toContain(CODIGO_SEMILLA);
    await m.u.click(screen.getByRole('button', { name: 'Ver mi orden' }));
    const dialogo = await screen.findByRole('dialog');
    expect(within(dialogo).getByText('Guacamole de la casa')).toBeInTheDocument();
    expect(within(dialogo).getByTestId('subtotal')).toHaveTextContent('$145.00');
    // Antes de unirse no hay confirmar ni llamar al mesero: el botón es «Unirme a la mesa».
    expect(within(dialogo).queryByRole('button', { name: 'Confirmar mi orden' })).toBeNull();
    expect(within(dialogo).queryByRole('button', { name: 'Llamar al mesero' })).toBeNull();
    expect(within(dialogo).getByRole('button', { name: 'Unirme a la mesa' })).toBeInTheDocument();
  });

  // @ac AC-42.3
  it('la pantalla y la respuesta a unas cifras son las mismas con la mesa libre, ocupada o con la cuenta cerrada', async () => {
    const texto = async (preparar: (m: Awaited<ReturnType<typeof montarVisita>>) => void) => {
      const m = await montarVisita({ entrada: { ocupados: 0 } });
      preparar(m);
      await botonUnirme();
      await m.u.click(await botonUnirme());
      const dialogo = await screen.findByRole('dialog');
      await m.u.type(within(dialogo).getByLabelText('Las seis cifras de la entrada'), '111111');
      await m.u.click(within(dialogo).getByRole('button', { name: 'Entrar a la mesa' }));
      await within(dialogo).findByRole('alert');
      const t = document.body.textContent;
      m.vista.unmount();
      return t;
    };
    const libre = await texto(() => undefined);
    const ocupada = await texto((m) => {
      m.entrada.sentarOtro();
      m.entrada.sentarOtro();
    });
    const cerrando = await texto((m) => {
      m.entrada.sentarOtro();
      m.entrada.fijarFase('cuenta_cerrada');
    });
    expect(libre).toContain('Ese código no es');
    expect(ocupada).toBe(libre);
    expect(cerrando).toBe(libre);
  });
});

describe('«Unirme» con las cifras (AC-42.6, AC-42.24)', () => {
  // @ac AC-42.6
  it('seis casillas, ayuda de la cámara y, con las cifras, es comensal con lo armado en su orden', async () => {
    const { almacen } = almacenArmadoDePrueba();
    armarDosGuacamoles(almacen);
    const m = await montarVisita({ almacenArmado: almacen });
    m.entrada.darLlave({ cifras: CIFRAS, secreto: SECRETO, cupo: 4 });
    await m.u.click(await botonUnirme());
    const dialogo = await screen.findByRole('dialog');
    expect(within(dialogo).getByText(/apunta la cámara de tu teléfono al QR/i)).toBeInTheDocument();
    expect(dialogo.querySelectorAll('[aria-hidden="true"]').length).toBeGreaterThanOrEqual(6); // las seis casillas
    const entrar = within(dialogo).getByRole('button', { name: 'Entrar a la mesa' });
    expect(entrar).toBeDisabled();
    await m.u.type(within(dialogo).getByLabelText('Las seis cifras de la entrada'), '482 913');
    expect(entrar).toBeEnabled();
    await m.u.click(entrar);
    expect(await screen.findByRole('button', { name: /^Mi orden/ })).toBeInTheDocument();
    const [llamada] = llamadasA(m, 'unirse');
    expect(llamada!.argumentos[0]).toMatchObject({ codigo: CODIGO_SEMILLA, cifras: CIFRAS, orden: [{ platillo_id: PLATILLO_A, cantidad: 2 }] });
    expect(m.entrada.subidos()).toEqual([{ platillo_id: PLATILLO_A, cantidad: 2 }]);
    expect(m.entrada.miembros()).toHaveLength(1);
    // Ya subió: lo armado se va del teléfono, y con él lo demás.
    expect(almacen.leerCualquiera()).toBeNull();
  });

  // @ac AC-42.6
  it('lo que el servidor no sube sale en no_subieron: se quita de lo armado y se dice con su nombre', async () => {
    const { almacen } = almacenArmadoDePrueba();
    armarDosGuacamoles(almacen);
    const m = await montarVisita({ almacenArmado: almacen });
    m.entrada.darLlave({ cifras: CIFRAS, secreto: SECRETO, cupo: 4 });
    m.entrada.noSuben([PLATILLO_A]);
    await m.u.click(await botonUnirme());
    await m.u.type(screen.getByLabelText('Las seis cifras de la entrada'), CIFRAS);
    await m.u.click(screen.getByRole('button', { name: 'Entrar a la mesa' }));
    expect(await screen.findByText(/No pudimos subir a tu orden: Guacamole de la casa/)).toBeInTheDocument();
    expect(almacen.leerCualquiera()).toBeNull();
  });

  // @ac AC-42.24
  it('manda los minutos que miró el menú, acotados a [0, 120] también en el teléfono', async () => {
    const { almacen, pasan } = almacenArmadoDePrueba();
    armarDosGuacamoles(almacen);
    pasan(6);
    expect(almacen.minutosVistos()).toBe(6);
    const m = await montarVisita({ almacenArmado: almacen });
    m.entrada.darLlave({ cifras: CIFRAS, secreto: SECRETO, cupo: 4 });
    await m.u.click(await botonUnirme());
    await m.u.type(screen.getByLabelText('Las seis cifras de la entrada'), CIFRAS);
    await m.u.click(screen.getByRole('button', { name: 'Entrar a la mesa' }));
    await screen.findByRole('button', { name: /^Mi orden/ });
    expect(llamadasA(m, 'unirse')[0]!.argumentos[0]).toMatchObject({ minutosMenu: 6 });
  });

  // @ac AC-42.24
  it('una visita de cinco horas cuenta 120 y un reloj atrasado, 0', () => {
    const { almacen, pasan } = almacenArmadoDePrueba();
    almacen.marcarVisto('la-ceiba');
    pasan(5 * 60);
    expect(almacen.minutosVistos()).toBe(120);
    pasan(-6 * 60);
    expect(almacen.minutosVistos()).toBe(0);
  });

  // @ac AC-42.3
  it('unas cifras que no meten a nadie dicen «Ese código no es» y se vuelven a escribir con otra clave de intento', async () => {
    const m = await montarVisita();
    m.entrada.darLlave({ cifras: CIFRAS, secreto: SECRETO, cupo: 4 });
    await m.u.click(await botonUnirme());
    const campo = screen.getByLabelText('Las seis cifras de la entrada');
    await m.u.type(campo, '000000');
    await m.u.click(screen.getByRole('button', { name: 'Entrar a la mesa' }));
    expect(await screen.findByText('Ese código no es.')).toBeInTheDocument();
    expect(campo).toHaveValue('');
    await m.u.type(campo, CIFRAS);
    await m.u.click(screen.getByRole('button', { name: 'Entrar a la mesa' }));
    await screen.findByRole('button', { name: /^Mi orden/ });
    const claves = llamadasA(m, 'unirse').map((l) => l.argumentos[1]);
    expect(claves).toHaveLength(2);
    expect(claves[0]).not.toBe(claves[1]);
  });

  // @ac AC-42.6
  it('la Idempotency-Key es de un intento: se conserva tras un fallo de red y cambia tras una respuesta definitiva', async () => {
    const m = await montarVisita();
    m.entrada.darLlave({ cifras: CIFRAS, secreto: SECRETO, cupo: 4 });
    await m.u.click(await botonUnirme());
    const escribir = async () => {
      const campo = screen.getByLabelText('Las seis cifras de la entrada') as HTMLInputElement;
      if (campo.value !== CIFRAS) await m.u.type(campo, CIFRAS);
      await m.u.click(screen.getByRole('button', { name: 'Entrar a la mesa' }));
    };
    m.entrada.fallarUnaVez('unirse', errorSimulado(0, 'SIN_RED', 'Sin red.'));
    await escribir();
    expect(await screen.findByText(/Sin conexión/)).toBeInTheDocument();
    m.entrada.fallarUnaVez('unirse', errorSimulado(503, 'NO_DISPONIBLE', 'Luego.'));
    await escribir();
    await waitFor(() => expect(llamadasA(m, 'unirse')).toHaveLength(2));
    await escribir(); // éste entra
    await screen.findByRole('button', { name: /^Mi orden/ });
    const claves = llamadasA(m, 'unirse').map((l) => l.argumentos[1]);
    expect(claves).toHaveLength(3);
    expect(new Set(claves).size).toBe(1); // el mismo intento repetido
  });

  // @ac AC-42.6
  // @ac AC-42.7
  it.each<[string, OpcionesEntradaSimulado, (m: Awaited<ReturnType<typeof montarVisita>>) => void, RegExp]>([
    ['completa', { ocupados: 12 }, () => undefined, /Esta mesa ya está completa/],
    ['cerrando su cuenta', { ocupados: 2 }, (m) => m.entrada.cerrarCuentaDeLaMesa(), /Esta mesa está cerrando su cuenta; habla con tu mesero/],
  ])('con la mesa %s lo dice en la misma hoja, que sigue abierta; al cerrarla sigue el menú con su botón y lo armado', async (_caso, entrada, alterar, dice) => {
    const { almacen } = almacenArmadoDePrueba();
    armarDosGuacamoles(almacen);
    const m = await montarVisita({ almacenArmado: almacen, entrada });
    m.entrada.darLlave({ cifras: CIFRAS, secreto: SECRETO, cupo: 4 });
    alterar(m);
    await m.u.click(await botonUnirme());
    const dialogo = await screen.findByRole('dialog');
    const campo = within(dialogo).getByLabelText('Las seis cifras de la entrada');
    await m.u.type(campo, CIFRAS);
    await m.u.click(within(dialogo).getByRole('button', { name: 'Entrar a la mesa' }));
    expect(await within(dialogo).findByRole('alert')).toHaveTextContent(dice);
    expect(campo).toHaveValue(CIFRAS); // el código es bueno: si se hace un lugar, basta con volver a tocar
    expect(m.entrada.lugaresUsados()).toBe(0);
    await m.u.click(within(dialogo).getByRole('button', { name: 'Cerrar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await botonUnirme()).toBeInTheDocument();
    expect(screen.getAllByText('Guacamole de la casa').length).toBeGreaterThan(0);
    expect(almacen.leerCualquiera()?.items).toHaveLength(1);
  });

  // @ac AC-42.6
  it('si se hace un lugar mientras la hoja sigue abierta, el mismo código entra al volver a tocar', async () => {
    const m = await montarVisita({ entrada: { ocupados: 2 } });
    m.entrada.darLlave({ cifras: CIFRAS, secreto: SECRETO, cupo: 4 });
    const llena = new ErrorApi(409, 'SESION_LLENA', 'La mesa está llena.', { restaurante: { nombre: 'La Ceiba', slug: 'la-ceiba' } }, 'req', null);
    m.entrada.fallarUnaVez('unirse', llena);
    await m.u.click(await botonUnirme());
    await m.u.type(screen.getByLabelText('Las seis cifras de la entrada'), CIFRAS);
    await m.u.click(screen.getByRole('button', { name: 'Entrar a la mesa' }));
    await screen.findByText(/Esta mesa ya está completa/);
    await m.u.click(screen.getByRole('button', { name: 'Entrar a la mesa' }));
    await screen.findByRole('button', { name: /^Mi orden/ });
    const claves = llamadasA(m, 'unirse').map((l) => l.argumentos[1]);
    expect(claves[0]).not.toBe(claves[1]); // el rechazo fue definitivo: es otro intento
  });
});

describe('la variante cómoda y fuera de horario (AC-42.13, AC-42.26)', () => {
  // @ac AC-42.13
  it('«Unirme» sin cifras entra mientras la ventana está abierta; si ya no, pide las cifras sin perder lo armado', async () => {
    const m = await montarVisita({ entrada: { variante: 'comoda' } });
    m.entrada.abrirVentanaComoda(true);
    await m.u.click(await botonUnirme());
    await screen.findByRole('button', { name: /^Mi orden/ });
    expect(llamadasA(m, 'unirse')[0]!.argumentos[0]).toMatchObject({ codigo: CODIGO_SEMILLA });
    expect(llamadasA(m, 'unirse')[0]!.argumentos[0]).not.toHaveProperty('cifras', expect.anything());
  });

  // @ac AC-42.13
  it('con la ventana cerrada, «Unirme» abre las cifras con la explicación (LLAVE_NECESARIA)', async () => {
    const m = await montarVisita({ entrada: { variante: 'comoda' } });
    await m.u.click(await botonUnirme());
    const dialogo = await screen.findByRole('dialog');
    expect(within(dialogo).getByText(/tu mesero te da la entrada a tu mesa/)).toBeInTheDocument();
    expect(within(dialogo).getByLabelText('Las seis cifras de la entrada')).toBeInTheDocument();
  });

  // @ac AC-42.13
  it('con la ventana abierta y la mesa completa, «Unirme» sin cifras lo dice en la hoja', async () => {
    const m = await montarVisita({ entrada: { variante: 'comoda', ocupados: 12 } });
    m.entrada.abrirVentanaComoda(true);
    await m.u.click(await botonUnirme());
    const dialogo = await screen.findByRole('dialog');
    expect(within(dialogo).getByText(/Esta mesa ya está completa/)).toBeInTheDocument();
    expect(within(dialogo).getByLabelText('Las seis cifras de la entrada')).toBeInTheDocument();
  });

  // @ac AC-42.13
  it('al escribir unas cifras manda su respuesta: la frase con la que se abrió la hoja ya no sale junto a la nueva', async () => {
    const m = await montarVisita({ entrada: { variante: 'comoda', ocupados: 12 } });
    m.entrada.abrirVentanaComoda(true);
    m.entrada.darLlave({ cifras: CIFRAS, secreto: SECRETO, cupo: 1 });
    await m.u.click(await botonUnirme());
    const dialogo = await screen.findByRole('dialog');
    expect(within(dialogo).getByRole('status')).toHaveTextContent('Esta mesa ya está completa');
    await m.u.type(within(dialogo).getByLabelText('Las seis cifras de la entrada'), '111111');
    await m.u.click(within(dialogo).getByRole('button', { name: 'Entrar a la mesa' }));
    expect(await within(dialogo).findByRole('alert')).toHaveTextContent('Ese código no es.');
    expect(within(dialogo).queryByText(/Esta mesa ya está completa/)).toBeNull();
    // Y con unas buenas se dice una sola vez que está completa.
    await m.u.type(within(dialogo).getByLabelText('Las seis cifras de la entrada'), CIFRAS);
    await m.u.click(within(dialogo).getByRole('button', { name: 'Entrar a la mesa' }));
    expect(await within(dialogo).findAllByText(/Esta mesa ya está completa/)).toHaveLength(1);
  });

  // @ac AC-42.26
  it('fuera de horario el menú sigue a la vista y lo dice; la llave vale igual', async () => {
    const m = await montarVisita({ entrada: { abierto: false } });
    expect(await screen.findByText(/Ahora estamos cerrados/)).toBeInTheDocument();
    m.entrada.darLlave({ cifras: CIFRAS, secreto: SECRETO, cupo: 4 });
    await m.u.click(await botonUnirme());
    await m.u.type(screen.getByLabelText('Las seis cifras de la entrada'), CIFRAS);
    await m.u.click(screen.getByRole('button', { name: 'Entrar a la mesa' }));
    await screen.findByRole('button', { name: /^Mi orden/ });
  });
});
