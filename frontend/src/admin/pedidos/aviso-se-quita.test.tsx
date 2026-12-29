/**
 * Un aviso de «no pudimos» se quita solo cuando el servidor vuelve (T-4.96, AC-13.5). El detalle de la mesa (app del
 * personal y panel del dueño) y «Turno» leen por su cuenta, fuera del canal: la lectura que falla se repite sola. Cada
 * prueba de que se quita lleva su control: con el servidor todavía caído sigue, y salen las lecturas del retroceso.
 */
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect } from 'react';
import { MemoryRouter, Route, Routes, useNavigate, type NavigateFunction } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { crearCliente, ErrorApi, ESTADO_SIN_RED } from '../../compartido/http';
import { crearServicioOpSimulado, idMesa, idPlatillo, SLUG_SIMULADO, type MetodoOp, type OpSimulado } from '../../mocks/servicioOpSimulado';
import { crearFetchPedidos } from '../../mocks/servicioPedidosSimulado';
import { ESPERA_TRAS_MOVERSE_MS } from '../../personal/Mesas';
import type { ResumenTurno } from '../../personal/servicio';
import { alertaFalsa, avanzar, montar as montarApp, ocultar as ocultarPagina } from '../../personal/utilesPrueba';
import { VistaPedidos } from './PantallaPedidos';
import { crearServicioPedidos } from './servicio';

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  // El azar en su punto medio: cada espera del reintento es exactamente la suya.
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  ocultar(false);
});
afterEach(() => {
  window.localStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const RID = '00000000-0000-4000-8000-0000000000a1';
const AVISO_MESA = 'No pudimos actualizar esta mesa. Seguimos intentando.';
const AVISO_TURNO = 'No pudimos hacerlo. Inténtalo de nuevo en un momento.';
/** 3, 9, 21 y 45 s, y de ahí cada 30 hasta los 585: las de 10 minutos de retroceso. */
const EN_10_MIN = 22;
const ocupado = (reintentarEn: number | null = null) => new ErrorApi(503, 'SERVICIO_OCUPADO', 'x', {}, null, reintentarEn);
/** Como el navegador, las dos señales a la vez: el canal mira `hidden` y el sondeo, `visibilityState`. */
function ocultar(oculto: boolean) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (oculto ? 'hidden' : 'visible') });
  ocultarPagina(oculto);
}
const caido = (op: OpSimulado, metodo: MetodoOp, veces = 100, error: () => ErrorApi = ocupado) => {
  for (let i = 0; i < veces; i++) op.fallarSiguiente(metodo, error());
};
const seVe = (texto: string) => screen.queryByText(texto) !== null;

/** Con la línea sana, un latido cada 30 s: nada de la línea hace leer. */
async function pasan(op: OpSimulado, ms: number) {
  for (let queda = ms; queda > 0; queda -= 30_000) {
    op.linea.latir(op.etagMesas());
    await avanzar(Math.min(queda, 30_000));
  }
}

type Preparar = (op: OpSimulado) => void;
let navegar: NavigateFunction;
function Capturar() {
  const n = useNavigate();
  useEffect(() => {
    navegar = n;
  }, [n]);
  return null;
}
const conAna: Preparar = (o) => {
  o.abrirMesa(2, [{ alias: 'Ana', consumo: 48000 }]);
  o.abrirMesa(3, [{ alias: 'Beto', consumo: 12000 }]);
};

async function detalleEnLaApp(preparar: Preparar, esperar = true) {
  const r = await montarApp({ preparar, ruta: `/staff/${SLUG_SIMULADO}/mesa/${idMesa(2)}`, esperarMesas: false });
  if (esperar) await screen.findByRole('heading', { name: 'Mesa 2' });
  return { op: r.op, u: r.u };
}

async function detalleEnElPanel(preparar: Preparar, esperar = true) {
  const op = crearServicioOpSimulado({ rol: 'capitan', linea: { modo: 'normal' } });
  preparar(op);
  const api = crearCliente({ token: () => 'token-de-guion', fetch: crearFetchPedidos(op, { rid: RID }).buscar });
  const servicio = crearServicioPedidos(api, RID, { crearFuente: (ruta) => op.linea.abrir(ruta) });
  const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  render(
    <MemoryRouter initialEntries={[`/admin/pedidos/mesa/${idMesa(2)}`]}>
      <Capturar />
      <Routes>
        <Route path="/admin/pedidos/*" element={<VistaPedidos servicio={servicio} nombre="La Ceiba" alerta={alertaFalsa()} />} />
      </Routes>
    </MemoryRouter>,
  );
  if (esperar) await screen.findByRole('heading', { name: 'Mesa 2' });
  return { op, u };
}

const PANTALLAS = [
  ['la app del personal', detalleEnLaApp],
  ['el panel del dueño', detalleEnElPanel],
] as const;

/** Algo cambia en la mesa: el canal avisa, el piso lee y el detalle se vuelve a pedir. */
async function cambiaLaMesa(op: OpSimulado) {
  op.crearComanda(2);
  await avanzar(100);
}

describe.each(PANTALLAS)('el detalle de la mesa en %s', (_nombre, montar) => {
  const lecturas = (op: OpSimulado) => op.cuantas('mesa');

  // @ac AC-13.5
  it('el aviso se quita solo a los 3 s, sin que la mesa cambie, y no se sigue leyendo', async () => {
    const { op } = await montar(conAna);
    await avanzar(1000);
    op.fallarSiguiente('mesa', ocupado());
    await cambiaLaMesa(op);
    expect(seVe(AVISO_MESA)).toBe(true);
    const antes = lecturas(op);
    await avanzar(2_000);
    expect([lecturas(op) - antes, seVe(AVISO_MESA)]).toEqual([0, true]);
    await avanzar(1_100);
    expect([lecturas(op) - antes, seVe(AVISO_MESA)]).toEqual([1, false]);
    await pasan(op, 600_000);
    expect(lecturas(op) - antes).toBe(1);
  });

  // @ac AC-13.5
  it('control: con el servidor todavía caído el aviso sigue y salen sólo las lecturas del retroceso', async () => {
    const { op } = await montar(conAna);
    await avanzar(1000);
    caido(op, 'mesa');
    await cambiaLaMesa(op);
    const antes = lecturas(op);
    await pasan(op, 600_000);
    expect([lecturas(op) - antes, seVe(AVISO_MESA)]).toEqual([EN_10_MIN, true]);
  });

  // @ac AC-13.5
  it('la primera lectura que falla también se repite: la mesa sale sola', async () => {
    const { op } = await montar((o) => {
      conAna(o);
      o.fallarSiguiente('mesa', ocupado());
    }, false);
    await screen.findByText(AVISO_TURNO); // el texto de la lectura que falló, sin mesa
    expect(screen.queryByRole('heading', { name: 'Mesa 2' })).toBeNull();
    await avanzar(3_100);
    expect(screen.getByRole('heading', { name: 'Mesa 2' })).toBeInTheDocument();
    expect([seVe(AVISO_TURNO), seVe(AVISO_MESA), lecturas(op)]).toEqual([false, false, 2]);
  });

  // @ac AC-13.5
  it('control: con el servidor caído desde el principio sigue el error y salen las del retroceso', async () => {
    const { op } = await montar((o) => {
      conAna(o);
      caido(o, 'mesa');
    }, false);
    await screen.findByText(AVISO_TURNO);
    const antes = lecturas(op);
    await pasan(op, 600_000);
    expect([lecturas(op) - antes, seVe(AVISO_TURNO)]).toEqual([EN_10_MIN, true]);
  });

  // @ac AC-13.5
  it.each([
    ['sin red', () => new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'x')],
    ['408', () => new ErrorApi(408, 'PETICION_LENTA', 'x')],
    ['429', () => new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'x')],
    ['500', () => new ErrorApi(500, 'ERROR_INTERNO', 'x')],
    ['un 200 que no se deja leer', () => new ErrorApi(200, 'ERROR_INTERNO', 'x')],
  ])('se repite lo que puede cambiar: %s', async (_que, error) => {
    const { op } = await montar(conAna);
    await avanzar(1000);
    op.fallarSiguiente('mesa', error());
    await cambiaLaMesa(op);
    const antes = lecturas(op);
    await avanzar(3_100);
    expect(lecturas(op) - antes).toBe(1);
  });

  // @ac AC-13.5
  it.each([
    ['un 403', () => new ErrorApi(403, 'ORIGEN_NO_PERMITIDO', 'x')],
    ['un 422', () => new ErrorApi(422, 'DATOS_INVALIDOS', 'x')],
    ['un 404', () => new ErrorApi(404, 'MESA_NO_ENCONTRADA', 'x')],
  ])('%s no se repite', async (_que, error) => {
    const { op } = await montar(conAna);
    await avanzar(1000);
    op.fallarSiguiente('mesa', error());
    await cambiaLaMesa(op);
    const antes = lecturas(op);
    await pasan(op, 600_000);
    expect(lecturas(op) - antes).toBe(0);
  });

  // @ac AC-13.5
  it('si la repetición contesta 404, se dice y no insiste', async () => {
    const { op } = await montar(conAna);
    await avanzar(1000);
    op.fallarSiguiente('mesa', ocupado());
    op.fallarSiguiente('mesa', new ErrorApi(404, 'MESA_NO_ENCONTRADA', 'x'));
    await cambiaLaMesa(op);
    const antes = lecturas(op);
    await pasan(op, 600_000);
    expect([lecturas(op) - antes, seVe('Esta mesa ya no existe.')]).toEqual([1, true]);
  });

  // @ac AC-13.5
  it('la repetición no se adelanta al Retry-After', async () => {
    const { op } = await montar(conAna);
    await avanzar(1000);
    op.fallarSiguiente('mesa', ocupado(60));
    await cambiaLaMesa(op);
    const antes = lecturas(op);
    await pasan(op, 59_000);
    expect(lecturas(op) - antes).toBe(0);
    await pasan(op, 7_100);
    expect([lecturas(op) - antes, seVe(AVISO_MESA)]).toEqual([1, false]);
  });

  // @ac AC-13.5
  it('tampoco al que pidió otra lectura mientras la repetición esperaba su turno', async () => {
    const { op } = await montar(conAna);
    await avanzar(1000);
    op.fallarSiguiente('mesa', ocupado());
    op.fallarSiguiente('mesa', ocupado(60)); // la del siguiente aviso
    await cambiaLaMesa(op);
    await avanzar(1_000);
    await cambiaLaMesa(op);
    const antes = lecturas(op);
    await pasan(op, 59_000);
    expect(lecturas(op) - antes).toBe(0);
    await pasan(op, 30_000);
    expect([lecturas(op) - antes, seVe(AVISO_MESA)]).toEqual([1, false]);
  });

  // @ac AC-28.3
  it('con la página oculta no sale ninguna; al volver, sí', async () => {
    const { op } = await montar(conAna);
    await avanzar(1000);
    caido(op, 'mesa', 1);
    await cambiaLaMesa(op);
    ocultar(true);
    const antes = lecturas(op);
    await avanzar(600_000);
    expect(lecturas(op) - antes).toBe(0);
    ocultar(false);
    await avanzar(1_100);
    expect(seVe(AVISO_MESA)).toBe(false);
  });

  // @ac AC-13.5
  it('al salir de la mesa no se sigue repitiendo', async () => {
    const { op, u } = await montar(conAna);
    await avanzar(1000);
    caido(op, 'mesa');
    await cambiaLaMesa(op);
    await u.click(screen.getByRole('button', { name: '← Mesas' }));
    const antes = lecturas(op);
    await pasan(op, 600_000);
    expect(lecturas(op) - antes).toBe(0);
  });

  // @ac AC-13.5
  it('con una acción en camino no se repite; al contestar, sí', async () => {
    const { op, u } = await montar(conAna);
    op.crearLlamada(2);
    await avanzar(1000);
    caido(op, 'mesa', 2); // la del aviso y la que sigue a lo que la acción cambia en el piso
    await cambiaLaMesa(op);
    const soltar = op.retener('atenderLlamada');
    await avanzar(ESPERA_TRAS_MOVERSE_MS); // lo recién llegado no atiende el toque (T-4.128)
    await u.click(screen.getByRole('button', { name: 'Atender' }));
    const antes = lecturas(op);
    await pasan(op, 120_000);
    expect([lecturas(op) - antes, seVe(AVISO_MESA)]).toEqual([0, true]);
    soltar();
    await pasan(op, 60_000);
    expect(seVe(AVISO_MESA)).toBe(false);
  });

  // @ac AC-13.5
  it('pidiendo 2 s cada vez, en 10 minutos salen las del retroceso, no una cada 2 s', async () => {
    const { op } = await montar(conAna);
    await avanzar(1000);
    caido(op, 'mesa', 1000, () => ocupado(2));
    await cambiaLaMesa(op);
    const antes = lecturas(op);
    await pasan(op, 600_000);
    expect(lecturas(op) - antes).toBe(EN_10_MIN);
  });

  // @ac AC-13.5
  it.each([
    [0, 1_900, 600],
    [1, 3_000, 700],
  ])('la primera se mueve ±20 %% al azar: con %d no sale antes de %d ms', async (azar, todavia, despues) => {
    const { op } = await montar(conAna);
    await avanzar(1000);
    vi.mocked(Math.random).mockReturnValue(azar);
    op.fallarSiguiente('mesa', ocupado());
    await cambiaLaMesa(op);
    const antes = lecturas(op);
    await avanzar(todavia - 100);
    expect(lecturas(op) - antes).toBe(0);
    await avanzar(despues);
    expect(lecturas(op) - antes).toBe(1);
  });

  // @ac AC-13.5
  it('un Retry-After de una hora se queda en el tope de 5 minutos', async () => {
    const { op } = await montar(conAna);
    await avanzar(1000);
    op.fallarSiguiente('mesa', ocupado(3600));
    await cambiaLaMesa(op);
    const antes = lecturas(op);
    await pasan(op, 295_000);
    expect(lecturas(op) - antes).toBe(0);
    await pasan(op, 40_000);
    expect([lecturas(op) - antes, seVe(AVISO_MESA)]).toEqual([1, false]);
  });

  // @ac AC-13.5
  it('con el reloj del aparato corregido una hora atrás, la repetición sale a su hora', async () => {
    const { op } = await montar(conAna);
    await avanzar(1000);
    op.fallarSiguiente('mesa', ocupado(2));
    await cambiaLaMesa(op);
    vi.setSystemTime(Date.now() - 3_600_000);
    const antes = lecturas(op);
    await avanzar(3_500);
    expect([lecturas(op) - antes, seVe(AVISO_MESA)]).toEqual([1, false]);
  });

  // @ac AC-13.5
  it.each([
    ['no pide espera', null],
    ['pide 2 s', 2],
  ])('otro fallo que %s no acorta los 60 s que ya pidió el servidor', async (_que, segundos) => {
    const { op } = await montar(conAna);
    await avanzar(1000);
    op.fallarSiguiente('mesa', ocupado()); // arranca la repetición a los 3 s
    op.fallarSiguiente('mesa', ocupado(60)); // la del siguiente aviso pide esperar
    op.fallarSiguiente('mesa', ocupado(segundos)); // y la de otro cambio
    for (let i = 0; i < 3; i++) await cambiaLaMesa(op);
    const antes = lecturas(op);
    await pasan(op, 55_000);
    expect(lecturas(op) - antes).toBe(0);
  });

  // @ac AC-13.5
  it('una lectura que contesta olvida la espera pedida: el siguiente fallo se repite a los 3 s', async () => {
    const { op } = await montar(conAna);
    await avanzar(1000);
    op.fallarSiguiente('mesa', ocupado(60));
    await cambiaLaMesa(op);
    await avanzar(1_000);
    await cambiaLaMesa(op); // ésta contesta
    expect(seVe(AVISO_MESA)).toBe(false);
    op.fallarSiguiente('mesa', ocupado());
    await cambiaLaMesa(op);
    const antes = lecturas(op);
    await avanzar(3_500);
    expect([lecturas(op) - antes, seVe(AVISO_MESA)]).toEqual([1, false]);
  });

  // @ac AC-13.5
  it('con una lectura del aviso en camino la repetición se salta su turno', async () => {
    const { op } = await montar(conAna);
    await avanzar(1000);
    op.fallarSiguiente('mesa', ocupado());
    await cambiaLaMesa(op);
    const soltar = op.retener('mesa');
    await cambiaLaMesa(op); // la del aviso, que tarda
    const antes = lecturas(op);
    await pasan(op, 12_000); // dos turnos saltados; el panel corta una lectura a los 15 s
    expect(lecturas(op) - antes).toBe(0);
    await act(async () => soltar());
    await avanzar(100);
    expect(seVe(AVISO_MESA)).toBe(false);
  });

  // @ac AC-13.5
  it('la lectura que contesta no borra lo que se respondió a una acción', async () => {
    const { op, u } = await montar(conAna);
    op.crearLlamada(2);
    await avanzar(1000);
    op.fallarSiguiente('atenderLlamada', new ErrorApi(500, 'ERROR_INTERNO', 'x'));
    op.fallarSiguiente('mesa', ocupado()); // la relectura que sigue a la acción fallida
    await avanzar(ESPERA_TRAS_MOVERSE_MS); // lo recién llegado no atiende el toque (T-4.128)
    await u.click(screen.getByRole('button', { name: 'Atender' }));
    await avanzar(100);
    const fallo = 'No sabemos si se aplicó. Revisa la mesa antes de repetirlo.';
    expect([seVe(fallo), seVe(AVISO_MESA)]).toEqual([true, true]);
    await avanzar(3_100);
    expect([seVe(fallo), seVe(AVISO_MESA)]).toEqual([true, false]);
  });
});

describe('el detalle de la mesa en el panel, al pasar de una mesa a otra', () => {
  const ir = async (ruta: string) => {
    await act(async () => void navegar(ruta));
    await avanzar(100);
  };
  const aLaMesa = (n: number) => ir(`/admin/pedidos/mesa/${idMesa(n)}`);
  const titulo = (n: number) => screen.queryByRole('heading', { name: `Mesa ${n}` }) !== null;
  const boton = (name: string) => screen.queryByRole('button', { name });
  /** Las mesas 2 y 3 sin nadie: las dos mandan la sesión `null` al dar entrada. */
  const libres: Preparar = (o) => {
    for (const m of o.mesas.filter((x) => x.numero === 2 || x.numero === 3)) {
      Object.assign(m, { estado: 'libre', sesion_id: null, abierta_en: null, ultima_accion_en: null, comensales: 0, listos: 0 });
    }
  };

  // @ac AC-13.5
  it('mientras la nueva se lee no se ve nada de la anterior, y «Dar entrada» va a la que dice la dirección', async () => {
    const { op, u } = await detalleEnElPanel(libres);
    const soltar = op.retener('mesa');
    await aLaMesa(3);
    expect([titulo(2), boton('Dar entrada'), seVe('Abriendo la mesa…')]).toEqual([false, null, true]);
    await act(async () => soltar());
    await avanzar(100);
    expect(titulo(3)).toBe(true);
    await u.click(screen.getByRole('button', { name: 'Dar entrada' }));
    expect(op.llamadas.filter((l) => l.metodo === 'darEntrada').map((l) => l.argumentos)).toEqual([[idMesa(3), null]]);
  });

  // @ac AC-13.5
  it('si la lectura de la nueva falla, sale su error sin nada de la anterior, y se repite sola', async () => {
    const { op } = await detalleEnElPanel(libres);
    op.fallarSiguiente('mesa', ocupado());
    await aLaMesa(3);
    expect([seVe(AVISO_TURNO), titulo(2), boton('Dar entrada'), seVe('Abriendo la mesa…')]).toEqual([true, false, null, false]);
    await avanzar(3_100);
    expect([seVe(AVISO_TURNO), titulo(3)]).toEqual([false, true]);
  });

  // @ac AC-13.5
  it('«ya no existe» es de su mesa: ni deja ver la anterior ni se le queda a la siguiente', async () => {
    const { op } = await detalleEnElPanel(conAna);
    await ir('/admin/pedidos/mesa/00000000-0000-4000-8000-00000000dead');
    expect([seVe('Esta mesa ya no existe.'), titulo(2)]).toEqual([true, false]);
    const soltar = op.retener('mesa');
    await aLaMesa(3);
    expect([seVe('Esta mesa ya no existe.'), seVe('Abriendo la mesa…')]).toEqual([false, true]);
    await act(async () => soltar());
  });

  const CAMBIO = 'Esta mesa cambió mientras la veías. Ya la actualizamos.';

  // @ac AC-13.5
  it('la hoja abierta se cierra al cambiar de mesa, sin decir que «cambió», y no vuelve', async () => {
    const { op, u } = await detalleEnElPanel(conAna);
    await u.click(screen.getByRole('button', { name: 'Liberar con cargos' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    const soltar = op.retener('mesa');
    await aLaMesa(3);
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => soltar());
    await avanzar(100);
    expect([titulo(3), screen.queryByRole('dialog'), seVe(CAMBIO)]).toEqual([true, null, false]);
    await aLaMesa(2);
    expect([titulo(2), screen.queryByRole('dialog')]).toEqual([true, null]);
  });

  // @ac AC-13.5
  it('la llave abierta se va al cambiar de mesa y no vuelve, también entre dos libres', async () => {
    const { u } = await detalleEnElPanel(libres);
    await u.click(screen.getByRole('button', { name: 'Dar entrada' }));
    await screen.findByRole('dialog', { name: 'Mesa 2: dar entrada' });
    await aLaMesa(3);
    expect([titulo(3), screen.queryByRole('dialog'), seVe(CAMBIO)]).toEqual([true, null, false]);
    await aLaMesa(2);
    expect([titulo(2), screen.queryByRole('dialog')]).toEqual([true, null]);
  });

  // @ac AC-13.5
  it('volver a la primera la enseña bien, aunque la otra no haya contestado', async () => {
    const { op } = await detalleEnElPanel(conAna);
    const soltar = op.retener('mesa');
    await aLaMesa(3);
    await aLaMesa(2);
    expect([titulo(2), screen.queryByLabelText('Comensal Ana') !== null]).toEqual([true, true]);
    await act(async () => soltar());
    await avanzar(100);
    expect([titulo(2), titulo(3)]).toEqual([true, false]);
  });

  // @ac AC-13.5
  it.each([
    ['falló', new ErrorApi(500, 'ERROR_INTERNO', 'x'), 'No sabemos si se aplicó. Revisa la mesa antes de repetirlo.'],
    ['avisó que la mesa cambió', new ErrorApi(404, 'NO_ENCONTRADO', 'x'), 'Esta mesa cambió mientras la veías. Ya la actualizamos.'],
  ])('lo que se respondió a una acción de la anterior (%s) no sale sobre la nueva', async (_que, error, dicho) => {
    const { op, u } = await detalleEnElPanel(conAna);
    op.crearLlamada(2);
    await avanzar(1000);
    op.fallarSiguiente('atenderLlamada', error);
    await avanzar(ESPERA_TRAS_MOVERSE_MS); // lo recién llegado no atiende el toque (T-4.128)
    await u.click(screen.getByRole('button', { name: 'Atender' }));
    await avanzar(100);
    expect(seVe(dicho)).toBe(true);
    await aLaMesa(3);
    expect([titulo(3), seVe(dicho)]).toEqual([true, false]);
  });

  // @ac AC-13.5
  it.each([
    ['ya en la otra mesa', false],
    ['ida y vuelta antes de que conteste', true],
  ])('un pago de la anterior que falla se sigue diciendo en la suya, %s', async (_que, volverAntes) => {
    const { op, u } = await detalleEnElPanel(conAna);
    await u.click(screen.getByRole('button', { name: 'Cerrar la cuenta de Ana' }));
    await avanzar(1000);
    const soltar = op.retener('validarPago');
    op.fallarSiguiente('validarPago', new ErrorApi(500, 'ERROR_INTERNO', 'x'));
    await u.click(screen.getByRole('button', { name: 'Validar el pago de Ana' }));
    await avanzar(1000);
    await u.click(screen.getByRole('button', { name: 'Sí, cobré $480.00' }));
    await aLaMesa(3);
    if (volverAntes) await aLaMesa(2);
    await act(async () => soltar());
    await avanzar(100);
    if (!volverAntes) await aLaMesa(2);
    expect([titulo(2), seVe('No sabemos si quedó registrado el pago de Ana: revisa su cuenta antes de repetirlo.')]).toEqual([true, true]);
  });

  // @ac AC-13.5
  it('con una acción de la anterior todavía en camino, la lectura de ésta se repite', async () => {
    const { op, u } = await detalleEnElPanel(conAna);
    op.crearLlamada(2);
    await avanzar(1000);
    const soltar = op.retener('atenderLlamada');
    await u.click(screen.getByRole('button', { name: 'Atender' }));
    op.fallarSiguiente('mesa', ocupado());
    await act(async () => void navegar(`/admin/pedidos/mesa/${idMesa(3)}`));
    await avanzar(100);
    expect([seVe(AVISO_TURNO), titulo(3)]).toEqual([true, false]);
    await avanzar(3_100);
    expect([seVe(AVISO_TURNO), titulo(3)]).toEqual([false, true]);
    await act(async () => soltar());
  });

  // @ac AC-13.5
  it('lo de la anterior no se repite y la nueva empieza con su propio retroceso', async () => {
    const { op } = await detalleEnElPanel(conAna);
    await avanzar(1000);
    caido(op, 'mesa', 6);
    await cambiaLaMesa(op);
    await pasan(op, 60_000); // ya espaciado a 30 s
    for (let i = 0; i < 10 && op.cuantas('mesa') < 7; i++) await pasan(op, 30_000); // se gastan los seis fallos
    expect(op.cuantas('mesa')).toBe(7);
    caido(op, 'mesa', 1);
    const pedidas = () => op.llamadas.filter((l) => l.metodo === 'mesa').map((l) => l.argumentos[0]);
    const antes = pedidas().length;
    await act(async () => navegar(`/admin/pedidos/mesa/${idMesa(3)}`));
    await avanzar(100);
    await avanzar(3_100);
    expect(pedidas().slice(antes)).toEqual([idMesa(3), idMesa(3)]);
    expect(screen.getByRole('heading', { name: 'Mesa 3' })).toBeInTheDocument();
    expect(seVe(AVISO_MESA)).toBe(false);
  });
});

describe('«Turno» del capitán', () => {
  const lecturas = (op: OpSimulado) => op.cuantas('resumen');
  async function turno(preparar: Preparar = () => {}) {
    const r = await montarApp({ rol: 'capitan', preparar });
    await avanzar(1000);
    await r.u.click(screen.getByRole('button', { name: 'Turno' }));
    await avanzar(100);
    return r;
  }

  // @ac AC-26.4
  it('el aviso se quita solo a los 3 s y salen las cifras, sin que nada cambie', async () => {
    const { op } = await turno((o) => o.fallarSiguiente('resumen', ocupado()));
    expect([seVe(AVISO_TURNO), seVe('Atención media')]).toEqual([true, false]);
    const antes = lecturas(op);
    await avanzar(3_100);
    expect([seVe(AVISO_TURNO), seVe('Atención media'), lecturas(op) - antes]).toEqual([false, true, 1]);
    await pasan(op, 600_000);
    expect(lecturas(op) - antes).toBe(1);
  });

  // @ac AC-26.4
  it('control: con el servidor todavía caído el aviso sigue y salen sólo las lecturas del retroceso', async () => {
    const { op } = await turno((o) => caido(o, 'resumen'));
    const antes = lecturas(op);
    await pasan(op, 600_000);
    expect([lecturas(op) - antes, seVe(AVISO_TURNO)]).toEqual([EN_10_MIN, true]);
  });

  // @ac AC-26.4
  it('un 404 (ya no es capitán) se dice y no insiste', async () => {
    const { op } = await turno((o) => o.fallarSiguiente('resumen', new ErrorApi(404, 'NO_ENCONTRADO', 'x')));
    const antes = lecturas(op);
    await pasan(op, 600_000);
    expect([lecturas(op) - antes, seVe('Esto ya no existe o ya no es tuyo. Ya lo actualizamos.')]).toEqual([0, true]);
  });

  // @ac AC-13.5
  it('un 401 manda a la entrada y no se repite', async () => {
    const { op } = await turno((o) => o.fallarSiguiente('resumen', new ErrorApi(401, 'NO_AUTENTICADO', 'x')));
    expect(await screen.findByRole('heading', { name: '¿Quién eres?' })).toBeInTheDocument();
    const antes = lecturas(op);
    await avanzar(600_000);
    expect(lecturas(op) - antes).toBe(0);
  });

  // @ac AC-26.4
  it('no se adelanta al Retry-After', async () => {
    const { op } = await turno((o) => o.fallarSiguiente('resumen', ocupado(60)));
    const antes = lecturas(op);
    await pasan(op, 59_000);
    expect(lecturas(op) - antes).toBe(0);
    await pasan(op, 7_100);
    expect(lecturas(op) - antes).toBe(1);
  });

  // @ac AC-28.3
  it('con la página oculta no sale ninguna, y al cambiar de pestaña tampoco', async () => {
    const { op, u } = await turno((o) => caido(o, 'resumen'));
    ocultar(true);
    let antes = lecturas(op);
    await avanzar(600_000);
    expect(lecturas(op) - antes).toBe(0);
    ocultar(false);
    await avanzar(1_100);
    await u.click(screen.getByRole('button', { name: 'Mesas' }));
    antes = lecturas(op);
    await pasan(op, 600_000);
    expect(lecturas(op) - antes).toBe(0);
  });

  const cifras = (comandas: number): ResumenTurno => ({ desde: '2026-12-26T18:00:00Z', comandas, comandas_servidas: 0, mesas_atendidas: 0, llamadas: 0, atencion_media_s: null });
  const enPantalla = () => screen.getByText('Comandas').previousElementSibling?.textContent;

  /** La primera lectura falla y la segunda se queda en el aire hasta `soltar`; las demás traen un 2. */
  async function conUnaEnElAire(alFinal: () => ResumenTurno) {
    let soltar!: () => void;
    let veces = 0;
    const { op } = await turno((o) => {
      o.servicio.resumen = async () => {
        veces += 1;
        if (veces === 1) throw ocupado();
        if (veces === 2) {
          await new Promise<void>((r) => (soltar = r));
          return alFinal();
        }
        return cifras(2);
      };
    });
    return { op, veces: () => veces, soltar: () => act(async () => soltar()) };
  }

  // @ac AC-26.4
  it.each([
    ['trae cifras viejas', () => cifras(1)],
    [
      'falla',
      (): ResumenTurno => {
        throw ocupado();
      },
    ],
  ])('una repetición que llega tarde no pisa lo que trajo una lectura más nueva, ni si al final %s', async (_que, alFinal) => {
    const { op, veces, soltar } = await conUnaEnElAire(alFinal);
    await avanzar(3_100); // la repetición va en camino
    expect(veces()).toBe(2);
    op.crearComanda(3); // y una lectura nueva la pasa
    await avanzar(100);
    expect(enPantalla()).toBe('2');
    await soltar();
    expect([enPantalla(), seVe(AVISO_TURNO)]).toEqual(['2', false]);
  });

  // @ac AC-26.4
  it.each([
    ['trae cifras viejas', () => cifras(1)],
    [
      'falla con un 404',
      (): ResumenTurno => {
        throw new ErrorApi(404, 'NO_ENCONTRADO', 'x');
      },
    ],
  ])('si la lectura más nueva falló, una repetición que llega tarde no quita su aviso ni apaga el reintento, ni si %s', async (_que, alFinal) => {
    let soltar!: () => void;
    let veces = 0;
    const { op } = await turno((o) => {
      o.servicio.resumen = async () => {
        veces += 1;
        if (veces === 1 || veces === 3) throw ocupado();
        if (veces === 2) {
          await new Promise<void>((r) => (soltar = r));
          return alFinal();
        }
        return cifras(2);
      };
    });
    await avanzar(3_100); // la repetición va en camino
    op.crearComanda(3); // y la lectura que sigue al cambio falla
    await avanzar(100);
    expect(veces).toBe(3);
    await act(async () => soltar());
    expect(seVe(AVISO_TURNO)).toBe(true);
    await pasan(op, 31_000);
    expect([enPantalla(), seVe(AVISO_TURNO)]).toEqual(['2', false]);
  });

  // @ac AC-26.4
  it('con una lectura del piso en camino la repetición se salta su turno', async () => {
    const { op, veces, soltar } = await conUnaEnElAire(() => cifras(1));
    op.crearComanda(3); // la lectura que sigue al cambio tarda
    await avanzar(100);
    await avanzar(10_000);
    expect(veces()).toBe(2);
    await soltar();
    expect([enPantalla(), seVe(AVISO_TURNO)]).toEqual(['1', false]);
  });
});

describe('«Agotado»', () => {
  const lecturas = (op: OpSimulado) => op.cuantas('platillos');
  const BUSCAR = 'Buscar platillo';
  const interruptor = (nombre = 'Flan de cajeta') => screen.getByRole('switch', { name: `${nombre}: agotado` });
  const marcado = (nombre?: string) => interruptor(nombre).getAttribute('aria-checked');
  const platillosALaVista = () => screen.queryAllByRole('switch').length;

  async function agotado(preparar: Preparar = () => undefined) {
    const { op, u } = await montarApp({ preparar });
    await avanzar(300);
    const abrir = async () => {
      await u.click(screen.getByRole('button', { name: 'Agotado' }));
      await avanzar(400);
    };
    await abrir();
    const escribir = async (texto: string) => {
      await u.type(screen.getByRole('searchbox', { name: BUSCAR }), texto);
      await avanzar(400);
    };
    return { op, u, abrir, escribir };
  }

  // @ac AC-13.5
  it('el aviso se quita solo y sale lo que dice el campo', async () => {
    const { op, escribir } = await agotado();
    op.fallarSiguiente('platillos', ocupado());
    await escribir('f');
    expect(seVe(AVISO_TURNO)).toBe(true);
    const antes = lecturas(op);
    await avanzar(2_000);
    expect(lecturas(op) - antes).toBe(0);
    await avanzar(1_100);
    expect([lecturas(op) - antes, seVe(AVISO_TURNO), platillosALaVista()]).toEqual([1, false, 1]);
    expect(screen.getByRole('searchbox', { name: BUSCAR })).toHaveValue('f');
    await pasan(op, 600_000);
    expect(lecturas(op) - antes).toBe(1);
  });

  // @ac AC-13.5
  it('control: con el servidor todavía caído el aviso sigue y salen sólo las lecturas del retroceso', async () => {
    const { op, escribir } = await agotado();
    caido(op, 'platillos');
    await escribir('f');
    const antes = lecturas(op);
    await pasan(op, 600_000);
    expect([lecturas(op) - antes, seVe(AVISO_TURNO)]).toEqual([EN_10_MIN, true]);
  });

  // @ac AC-13.5
  it('con la hoja cerrada no sale ninguna', async () => {
    const { op, u, escribir } = await agotado();
    caido(op, 'platillos');
    await escribir('f');
    await u.click(screen.getByRole('button', { name: 'Cerrar' }));
    const antes = lecturas(op);
    await pasan(op, 600_000);
    expect(lecturas(op) - antes).toBe(0);
  });

  // @ac AC-13.5
  it('un 404 se dice y no insiste; un 401 manda a la entrada', async () => {
    const { op, escribir } = await agotado();
    op.fallarSiguiente('platillos', new ErrorApi(404, 'NO_ENCONTRADO', 'x'));
    await escribir('f');
    const antes = lecturas(op);
    await pasan(op, 600_000);
    expect(lecturas(op) - antes).toBe(0);
    op.fallarSiguiente('platillos', new ErrorApi(401, 'NO_AUTENTICADO', 'x'));
    await escribir('l');
    expect(screen.getByRole('heading', { name: '¿Quién eres?' })).toBeInTheDocument();
  });

  // @ac AC-13.5
  it('un interruptor que falla con la hoja ya cerrada no sale al abrirla después', async () => {
    let fallar!: () => void;
    const { op, u, abrir } = await agotado((o) => {
      o.servicio.marcarDisponible = async () => {
        await new Promise<void>((ok) => (fallar = ok));
        throw new ErrorApi(409, 'CONFLICTO', 'x');
      };
    });
    await u.click(interruptor());
    await u.click(screen.getByRole('button', { name: 'Cerrar' }));
    await act(async () => fallar());
    await pasan(op, 30 * 60_000);
    await abrir();
    expect([screen.queryByRole('alert'), marcado()]).toEqual([null, 'false']);
  });

  /** Las búsquedas quedan en la mano de la prueba. */
  function busquedas(op: OpSimulado) {
    const original = op.servicio.platillos;
    const enElAire: (() => Promise<void>)[] = [];
    let aMano = false;
    op.servicio.platillos = async (q, signal) => {
      const r = await original(q, signal);
      if (aMano) await new Promise<void>((ok) => enElAire.push(async () => act(async () => ok())));
      return r;
    };
    return {
      retener: () => (aMano = true),
      soltar: (i: number) => enElAire[i]!(),
      dejar: () => (aMano = false),
    };
  }

  // @ac AC-13.5
  it('una repetición con lo de antes no se pinta si ya se escribió otra cosa', async () => {
    let mano!: ReturnType<typeof busquedas>;
    const { op, u } = await agotado((o) => (mano = busquedas(o)));
    op.fallarSiguiente('platillos', ocupado());
    await u.type(screen.getByRole('searchbox', { name: BUSCAR }), 'o');
    await avanzar(400);
    mano.retener();
    await avanzar(3_100); // la repetición, con «o», en el aire
    await u.type(screen.getByRole('searchbox', { name: BUSCAR }), 'z'); // «oz»: sólo el pozole
    const antes = platillosALaVista();
    await mano.soltar(0);
    expect(platillosALaVista()).toBe(antes);
  });

  // @ac AC-13.5
  it('si la búsqueda nueva falló, una repetición que falla tarde no apaga su reintento', async () => {
    let retener = false;
    let soltar!: () => void;
    const { op, u } = await agotado((o) => {
      const platillos = o.servicio.platillos;
      o.servicio.platillos = async (q, signal) => {
        const r = await platillos(q, signal);
        if (retener) {
          retener = false;
          await new Promise<void>((ok) => (soltar = ok));
          throw new ErrorApi(404, 'NO_ENCONTRADO', 'x');
        }
        return r;
      };
    });
    op.fallarSiguiente('platillos', ocupado());
    await u.type(screen.getByRole('searchbox', { name: BUSCAR }), 'o');
    await avanzar(400);
    retener = true;
    await avanzar(3_100); // la repetición, en el aire
    op.fallarSiguiente('platillos', ocupado());
    await u.type(screen.getByRole('searchbox', { name: BUSCAR }), 'z'); // «oz» falla
    await avanzar(400);
    await act(async () => soltar());
    await pasan(op, 31_000);
    expect([seVe(AVISO_TURNO), platillosALaVista()]).toEqual([false, 1]);
  });

  // @ac AC-13.5
  it('con una búsqueda escrita en camino la repetición se salta su turno', async () => {
    let mano!: ReturnType<typeof busquedas>;
    const { op, escribir } = await agotado((o) => (mano = busquedas(o)));
    op.fallarSiguiente('platillos', ocupado());
    await escribir('f');
    mano.retener();
    await escribir('l');
    const antes = lecturas(op);
    await pasan(op, 60_000);
    expect(lecturas(op) - antes).toBe(0);
    await mano.soltar(0);
    expect(seVe(AVISO_TURNO)).toBe(false);
  });

  // @ac AC-13.5
  it('lo que se respondió a un interruptor no lo quita ni lo sustituye una búsqueda, y se va al cerrar la hoja', async () => {
    const { op, u, abrir, escribir } = await agotado();
    op.fallarSiguiente('marcarDisponible', new ErrorApi(409, 'CONFLICTO', 'x'));
    await u.click(interruptor());
    await avanzar(100);
    const respuesta = screen.getByRole('alert').textContent!;
    await escribir('f');
    expect(screen.getByRole('alert').textContent).toBe(respuesta);
    op.fallarSiguiente('platillos', new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'x'));
    await escribir('l');
    expect(screen.getAllByRole('alert').map((e) => e.textContent)).toEqual([respuesta]);
    await avanzar(3_100);
    expect(screen.getByRole('alert').textContent).toBe(respuesta);
    await u.click(screen.getByRole('button', { name: 'Cerrar' }));
    await abrir();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  // @ac AC-13.5
  it('una búsqueda que salió antes del interruptor no lo regresa', async () => {
    let mano!: ReturnType<typeof busquedas>;
    const { u, escribir } = await agotado((o) => (mano = busquedas(o)));
    mano.retener();
    await escribir('f'); // trae «disponible» y se queda en el aire
    await u.click(interruptor());
    await avanzar(100);
    await mano.soltar(0);
    expect([platillosALaVista(), marcado()]).toEqual([1, 'true']);
  });

  // @ac AC-13.5
  it.each([
    ['se aplica', false, 'true'],
    ['se rechaza', true, 'false'],
  ])('una búsqueda con el interruptor en camino no lo regresa; después %s', async (_que, falla, queda) => {
    let contestar!: () => void;
    const { u, escribir } = await agotado((o) => {
      const original = o.servicio.marcarDisponible;
      o.servicio.marcarDisponible = async (id, disponible) => {
        await new Promise<void>((ok) => (contestar = ok)); // el servidor todavía no lo aplica
        if (falla) throw new ErrorApi(409, 'CONFLICTO', 'x');
        return original(id, disponible);
      };
    });
    await u.click(interruptor());
    await escribir('f');
    expect(marcado()).toBe('true');
    await act(async () => contestar());
    expect(marcado()).toBe(queda);
    await escribir('l'); // una búsqueda ya posterior trae lo mismo del servidor
    expect(marcado()).toBe(queda);
  });

  // @ac AC-13.5
  it('una búsqueda que sale después de contestado el interruptor trae lo del servidor', async () => {
    const { op, u, escribir } = await agotado();
    await u.click(interruptor());
    await avanzar(100);
    await op.servicio.marcarDisponible(idPlatillo(3), true); // alguien más lo regresa
    await escribir('f');
    expect(marcado()).toBe('false');
  });
});
