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
import { crearServicioOpSimulado, idMesa, SLUG_SIMULADO, type MetodoOp, type OpSimulado } from '../../mocks/servicioOpSimulado';
import { crearFetchPedidos } from '../../mocks/servicioPedidosSimulado';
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
    await avanzar(2_800);
    expect([lecturas(op) - antes, seVe(AVISO_MESA)]).toEqual([0, true]);
    await avanzar(300);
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
    await u.click(screen.getByRole('button', { name: 'Atender' }));
    const antes = lecturas(op);
    await pasan(op, 120_000);
    expect([lecturas(op) - antes, seVe(AVISO_MESA)]).toEqual([0, true]);
    soltar();
    await pasan(op, 60_000);
    expect(seVe(AVISO_MESA)).toBe(false);
  });

  // @ac AC-13.5
  it('la lectura que contesta no borra lo que se respondió a una acción', async () => {
    const { op, u } = await montar(conAna);
    op.crearLlamada(2);
    await avanzar(1000);
    op.fallarSiguiente('atenderLlamada', new ErrorApi(500, 'ERROR_INTERNO', 'x'));
    op.fallarSiguiente('mesa', ocupado()); // la relectura que sigue a la acción fallida
    await u.click(screen.getByRole('button', { name: 'Atender' }));
    await avanzar(100);
    const fallo = 'No sabemos si se aplicó. Revisa la mesa antes de repetirlo.';
    expect([seVe(fallo), seVe(AVISO_MESA)]).toEqual([true, true]);
    await avanzar(3_100);
    expect([seVe(fallo), seVe(AVISO_MESA)]).toEqual([true, false]);
  });
});

describe('el detalle de la mesa en el panel, al pasar de una mesa a otra', () => {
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
  it('una repetición que llega tarde no pisa lo que trajo una lectura más nueva', async () => {
    const { op, veces, soltar } = await conUnaEnElAire(() => cifras(1));
    await avanzar(3_100); // la repetición va en camino
    expect(veces()).toBe(2);
    op.crearComanda(3); // y una lectura nueva la pasa
    await avanzar(100);
    expect(enPantalla()).toBe('2');
    await soltar();
    expect(enPantalla()).toBe('2');
  });

  // @ac AC-26.4
  it.each([
    ['trae cifras viejas', () => cifras(1)],
    [
      'falla',
      (): ResumenTurno => {
        throw ocupado();
      },
    ],
  ])('una lectura del piso que la repetición rebasó no la pisa si al final %s', async (_que, alFinal) => {
    const { op, veces, soltar } = await conUnaEnElAire(alFinal);
    op.crearComanda(3); // la lectura que sigue al cambio tarda
    await avanzar(100);
    await avanzar(3_100); // y la repetición la rebasa
    expect([veces(), enPantalla()]).toEqual([3, '2']);
    await soltar();
    expect([enPantalla(), seVe(AVISO_TURNO)]).toEqual(['2', false]);
  });
});
