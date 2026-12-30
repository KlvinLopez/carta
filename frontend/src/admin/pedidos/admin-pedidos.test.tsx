/**
 * T-3.7 · el dueño opera desde su panel (`/admin/pedidos`, AC-36.6, AC-39.2): la vista del personal sobre
 * `/admin/restaurantes/{rid}` con su token, la línea con el pase de línea y el sondeo de 5 s sólo como modo degradado.
 * El servidor es el simulado del personal (`mocks/servicioPedidosSimulado.ts`), que valida cada respuesta con Ajv.
 */
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { FUENTE_CERRADA, FUENTE_CONECTANDO, motivosDeFin, type FuenteEventos } from '../../compartido/eventos/canal';
import { crearCliente, ErrorApi, ESTADO_SIN_RED } from '../../compartido/http';
import { crearFetchPedidos, PERMISOS_DUENO, type OpcionesPedidosSimulado } from '../../mocks/servicioPedidosSimulado';
import { crearServicioOpSimulado, idComanda, idLlamada, idMesa, type OpSimulado } from '../../mocks/servicioOpSimulado';
import { FuenteSimulada } from '../../mocks/lineaSimulada';
import { atrasarLecturas } from '../../mocks/workerAtrasado';
import type { ServicioPiso } from '../../personal/servicio';
import { historialDelNavegador } from '../../personal/utilesPrueba';
import { VistaPedidos } from './PantallaPedidos';
import { crearServicioPedidos, FuenteConPase, RENOVAR_PASE_MS, rutaEventosDueno } from './servicio';

const RID = '00000000-0000-4000-8000-0000000000a1';
const BASE = `/api/v1/admin/restaurantes/${RID}`;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
});
afterEach(() => vi.useRealTimers());

const avanzar = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

/** La red se traga la petición: ni contesta ni falla. Sólo termina si quien la hizo la corta. */
const sinRespuesta: typeof fetch = (_entrada, init) =>
  new Promise((_, rechazar) => init?.signal?.addEventListener('abort', () => rechazar(new DOMException('cortada', 'AbortError'))));

function montar(
  preparar: (op: OpSimulado) => void = () => {},
  opciones: Partial<OpcionesPedidosSimulado> & { ruta?: string; comandasSinVersion?: boolean; seLaTraga?: (ruta: string) => boolean } = {},
) {
  const op = crearServicioOpSimulado({ rol: 'capitan', linea: { modo: 'normal' }, comandasSinVersion: opciones.comandasSinVersion });
  preparar(op);
  const fetchSimulado = crearFetchPedidos(op, { rid: RID, ...opciones });
  const buscar: typeof fetch = (entrada, init) => (opciones.seLaTraga?.(String(entrada)) ? sinRespuesta : fetchSimulado.buscar)(entrada, init);
  const api = crearCliente({ token: () => 'token-de-lupe', fetch: buscar });
  const fuentes: string[] = [];
  const servicio = crearServicioPedidos(api, RID, {
    crearFuente: (ruta) => {
      fuentes.push(ruta);
      return op.linea.abrir(ruta);
    },
  });
  const alerta = { sonar: vi.fn<() => void>(), soltar: vi.fn<() => void>() };
  const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const { Capturar, atras } = historialDelNavegador();
  const vista = render(
    <MemoryRouter initialEntries={[opciones.ruta ?? '/admin/pedidos']}>
      <Capturar />
      <Routes>
        <Route path="/admin/pedidos/*" element={<VistaPedidos servicio={servicio} nombre="Fonda Doña Lupe" alerta={alerta} />} />
      </Routes>
    </MemoryRouter>,
  );
  return { op, u, atras, vista, peticiones: fetchSimulado.peticiones, fuentes, alerta };
}

const rutas = (p: { metodo: string; ruta: string }[]) => p.map((x) => `${x.metodo} ${x.ruta}`);

describe('las ocupadas y la gente en el panel (T-4.154)', () => {
  // @ac AC-50.33
  // @ac AC-50.34
  it('dice cuántas mesas están ocupadas y quiénes llevan cuánto, sin la pestaña «Pedidos» de la app del personal', async () => {
    montar((o) => o.abrirMesa(2, [{ alias: 'Ana' }, { alias: 'Beto' }], { abierta_en: new Date(Date.now() - 41.5 * 60_000).toISOString() }));
    const titulo = (await screen.findByRole('heading', { name: 'Mesas' })).parentElement!;
    expect(within(titulo).getByText('3 de 4 ocupadas')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Mesa 2,/ }).closest('[data-estado]')).toHaveTextContent('2 personas · 41 min');
    expect(screen.queryByRole('group', { name: 'Secciones' })).not.toBeInTheDocument();
  });
});

describe('una mesa sin movimiento también se ve y suena en el panel', () => {
  // @ac AC-30.13
  it('sin acceso, lo que quedó en memoria no suena', async () => {
    const { op, alerta } = montar((o) => {
      o.abrirMesa(2, [{ alias: 'Ana', consumo: 48000 }]);
      o.ultimaAccion(2, 79);
    });
    await screen.findByRole('heading', { name: 'Mesas' });
    await act(async () => op.linea.terminar('acceso_revocado'));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    for (let i = 0; i < 6; i++) await avanzar(30_000);
    expect(alerta.sonar).not.toHaveBeenCalled();
  });

  // @ac AC-30.13
  // @ac AC-30.14
  it('suena una vez al llegar a revisar, con el aviso, y «Todo bien» sale por la ruta del dueño', async () => {
    const { op, u, alerta, peticiones } = montar((o) => {
      o.abrirMesa(2, [{ alias: 'Ana', consumo: 48000 }]);
      o.ultimaAccion(2, 79);
    });
    await screen.findByRole('heading', { name: 'Mesas' });
    expect(screen.queryByRole('region', { name: 'Sin movimiento' })).not.toBeInTheDocument();
    for (let i = 0; i < 4; i++) {
      op.linea.latir(op.etagMesas());
      await avanzar(30_000);
    }
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
    const aviso = screen.getByRole('region', { name: 'Sin movimiento' });
    expect(within(aviso).getByRole('button', { name: /^Mesa 2: 8[01] min sin moverse$/ })).toBeInTheDocument();
    await u.click(within(aviso).getByRole('button', { name: 'Todo bien en la mesa 2' }));
    await vi.waitFor(() => expect(rutas(peticiones)).toContain(`POST ${BASE}/pedidos/mesas/${idMesa(2)}/todo-bien`));
    await vi.waitFor(() => expect(screen.queryByRole('region', { name: 'Sin movimiento' })).not.toBeInTheDocument());
  });
});

describe('el panel con el otro worker atrasado (T-4.87)', () => {
  // @ac AC-40.2
  // @ac AC-39.2
  it.each([
    ['las dos lecturas', ['mesas', 'comandas']],
    ['sólo las comandas', ['comandas']],
  ] as const)('si caen en él %s, la comanda se ve y suena en menos de medio segundo', async (_nombre, lecturas) => {
    const { op, alerta } = montar();
    await screen.findByRole('heading', { name: 'Mesas' });
    const worker = await atrasarLecturas(op, [...lecturas]);
    await avanzar(1000);
    op.crearComanda(2);
    await avanzar(50);
    expect(screen.getAllByText(/^Comanda lista/)).toHaveLength(1);
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
    expect(worker.forzadas).toBe(1);
  });

  // @ac AC-40.2
  it('si su copia es de hace un instante, la repetición ya trae la comanda', async () => {
    const { op, alerta } = montar();
    await screen.findByRole('heading', { name: 'Mesas' });
    await avanzar(1000);
    await atrasarLecturas(op, ['comandas']);
    op.crearComanda(2);
    await avanzar(50);
    expect(screen.queryAllByText(/^Comanda lista/)).toHaveLength(0);
    await avanzar(500);
    expect(screen.getAllByText(/^Comanda lista/)).toHaveLength(1);
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
  });

  // @ac AC-40.2
  it('con un servidor de antes, que no dice de qué versión son las comandas, repite una vez por aviso y ni una más', async () => {
    const { op, peticiones } = montar(() => {}, { comandasSinVersion: true });
    const lecturas = () => peticiones.filter((p) => p.ruta === `${BASE}/mesas-vivo`).length;
    await screen.findByRole('heading', { name: 'Mesas' });
    await avanzar(1000);
    const n = lecturas();
    op.crearComanda(2);
    await avanzar(5000);
    expect(screen.getAllByText(/^Comanda lista/)).toHaveLength(1);
    expect(lecturas()).toBe(n + 2);
  });
});

describe('Doña Lupe sola atiende, valida pagos y limpia mesas desde su panel (AC-36.6)', () => {
  // @ac AC-36.6
  it('atiende la llamada, valida el pago con el total a cobrar y marca la mesa limpia, todo con su token', async () => {
    const { op, u, peticiones } = montar((o) => {
      o.abrirMesa(2, [{ alias: 'Ana', cuenta: 'cuenta_cerrada', consumo: 48000, propina: 7200 }]);
      o.crearLlamada(2, false);
    });
    await screen.findByRole('heading', { name: 'Mesas' });
    const sesion = op.mesas[1]!.sesion_id!;

    await u.click(await screen.findByRole('button', { name: 'Atender la llamada de la mesa 2' }));
    await vi.waitFor(() => expect(rutas(peticiones)).toContain(`POST ${BASE}/pedidos/llamadas/${idLlamada(11)}/atender`));

    await u.click(screen.getByRole('button', { name: /^Mesa 2,/ }));
    await screen.findByRole('heading', { name: 'Mesa 2' });
    await u.click(screen.getByRole('button', { name: 'Validar el pago de Ana' }));
    await u.click(await screen.findByRole('button', { name: 'Sí, cobré $552.00' }));
    await vi.waitFor(() => expect(screen.getByLabelText('Comensal Ana')).toHaveTextContent('Pagada'));
    await u.click(screen.getByRole('button', { name: 'Mesa limpia' }));
    await u.click(await screen.findByRole('button', { name: 'Sí, está limpia' }));
    expect(await screen.findAllByText('Libre')).not.toHaveLength(0);

    const validar = peticiones.find((p) => p.ruta.endsWith('/pago/validar'))!;
    expect(validar.ruta).toMatch(new RegExp(`^${BASE}/pedidos/miembros/[0-9a-f-]{36}/pago/validar$`));
    expect(validar.cuerpo).toEqual({ sesion_id: sesion, total_visto_centavos: 55200 });
    expect(peticiones.find((p) => p.ruta.endsWith('/limpia'))!.cuerpo).toEqual({ sesion_id: sesion });
    // Ninguna petición sin el token, ninguna a `/op`.
    expect(peticiones.every((p) => p.autorizacion === 'Bearer token-de-lupe')).toBe(true);
    expect(peticiones.every((p) => p.ruta.startsWith(BASE))).toBe(true);
  });

  // @ac AC-29.16
  it('si la propina cambió antes de tocar, la hoja del panel no se cierra: relee y pide tocar con el total nuevo', async () => {
    const { op, u, peticiones } = montar((o) => o.abrirMesa(2, [{ alias: 'Beto', cuenta: 'cuenta_cerrada', consumo: 48000, propina: 4800 }]), {
      ruta: `/admin/pedidos/mesa/${idMesa(2)}`,
    });
    await u.click(await screen.findByRole('button', { name: 'Validar el pago de Beto' }));
    const cobre = await screen.findByRole('button', { name: 'Sí, cobré $528.00' });
    op.cambiarPropina(2, 'Beto', 7200); // el panel todavía no lo sabe
    await u.click(cobre);
    const hoja = screen.getByRole('dialog', { name: 'Validar el pago de Beto' });
    expect(await within(hoja).findByRole('alert')).toHaveTextContent('El pago no se validó: la cuenta cambió. Revisa el total nuevo.');
    const nuevo = await within(hoja).findByRole('button', { name: 'Ver el total nuevo ($552.00)' });
    expect(screen.getByLabelText('Comensal Beto')).toHaveTextContent('Beto · cuenta cerrada');
    await vi.waitFor(() => expect(nuevo).not.toHaveAttribute('aria-disabled'));
    await u.dblClick(nuevo); // el segundo toque no cobra lo que apenas se está enseñando
    const cobrar = await screen.findByRole('button', { name: 'Sí, cobré $552.00' });
    expect(peticiones.filter((p) => p.ruta.endsWith('/pago/validar'))).toHaveLength(1);
    await vi.waitFor(() => expect(cobrar).not.toHaveAttribute('aria-disabled'));
    await u.click(cobrar);
    await vi.waitFor(() => expect(screen.getByLabelText('Comensal Beto')).toHaveTextContent('Pagada'));
    const sesion_id = op.mesas[1]!.sesion_id;
    expect(peticiones.filter((p) => p.ruta.endsWith('/pago/validar')).map((p) => p.cuerpo)).toEqual([
      { sesion_id, total_visto_centavos: 52800 },
      { sesion_id, total_visto_centavos: 55200 },
    ]);
  });

  // @ac AC-36.6
  it('ve todos los botones del dueño: reabrir y liberar con cargos, que el mesero no tiene', async () => {
    montar((o) => o.abrirMesa(2, [{ alias: 'Ana', cuenta: 'cuenta_cerrada', consumo: 48000 }]), { ruta: `/admin/pedidos/mesa/${idMesa(2)}` });
    await screen.findByRole('heading', { name: 'Mesa 2' });
    expect(screen.getByRole('button', { name: 'Reabrir la mesa' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Liberar/ })).toBeInTheDocument();
  });

  // @ac AC-29.12
  it('libera con cargos, y la confirmación dice que queda sin pago verificado', async () => {
    const { u } = montar((o) => o.abrirMesa(2, [{ alias: 'Ana', consumo: 48000 }]), { ruta: `/admin/pedidos/mesa/${idMesa(2)}` });
    await u.click(await screen.findByRole('button', { name: 'Liberar con cargos' }));
    expect(await screen.findByText(/liberada sin pago verificado/)).toBeInTheDocument();
    await u.click(screen.getAllByRole('button', { name: 'Liberar con cargos' }).at(-1)!);
    await vi.waitFor(() => expect(screen.queryByLabelText('Comensal Ana')).not.toBeInTheDocument());
  });

  // @ac AC-29.12
  it('si aparece consumo por pagar con la hoja abierta, el primer toque sólo lo enseña y el segundo libera con cargos', async () => {
    const { op, u, peticiones } = montar((o) => o.abrirMesa(2, [{ alias: 'Ana', orden: 'armando' }]), { ruta: `/admin/pedidos/mesa/${idMesa(2)}` });
    const sesion_id = op.mesas[1]!.sesion_id;
    await u.click(await screen.findByRole('button', { name: 'Liberar la mesa' }));
    const hoja = await screen.findByRole('dialog');
    // La misma sesión, ahora con consumo que nadie validó.
    op.abrirMesa(2, [{ alias: 'Ana', orden: 'lista', consumo: 14500 }]);
    op.linea.avisar();
    await vi.waitFor(() => expect(within(hoja).getByRole('button', { name: 'Ver cómo quedó' })).toBeInTheDocument());
    await u.click(within(hoja).getByRole('button', { name: 'Ver cómo quedó' }));
    const liberaciones = () => peticiones.filter((p) => p.metodo === 'POST' && p.ruta.endsWith('/liberar'));
    expect(liberaciones()).toHaveLength(0);
    await u.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Liberar con cargos' }));
    await vi.waitFor(() => expect(liberaciones()).toHaveLength(1));
    expect(liberaciones()[0]!.cuerpo).toMatchObject({ sesion_id, con_cargos: true });
  });

  it('atiende y sirve una comanda nueva con las rutas del panel', async () => {
    const { u, peticiones } = montar((o) => {
      o.abrirMesa(2, [{ alias: 'Ana', orden: 'lista' }]);
      o.crearComanda(2, undefined, 0, false);
    }, { ruta: `/admin/pedidos/mesa/${idMesa(2)}` });
    await screen.findByRole('heading', { name: 'Mesa 2' });
    await u.click(await screen.findByRole('button', { name: /^Atender/ }));
    await vi.waitFor(() => expect(rutas(peticiones)).toContain(`POST ${BASE}/pedidos/comandas/${idComanda(11)}/atender`));
  });
});

describe('lista y detalle a la vez (AC-39.2)', () => {
  // @ac AC-29.16
  it('un pago en camino con la hoja cerrada y la persona ya en otra mesa: no la repinta, y la lista lleva a la primera', async () => {
    const { op, u } = montar(
      (o) => {
        o.abrirMesa(2, [{ alias: 'Beto', cuenta: 'cuenta_cerrada', consumo: 48000, propina: 4800 }, { alias: 'Ana', consumo: 100 }]);
        o.abrirMesa(3, [{ alias: 'Zoe', consumo: 100 }]);
      },
      { ruta: `/admin/pedidos/mesa/${idMesa(2)}` },
    );
    await u.click(await screen.findByRole('button', { name: 'Validar el pago de Beto' }));
    await screen.findByRole('button', { name: 'Sí, cobré $528.00' });
    op.cambiarPropina(2, 'Beto', 7200);
    const soltar = op.retener('validarPago');
    await u.click(screen.getByRole('button', { name: 'Sí, cobré $528.00' }));
    await u.click(screen.getByRole('button', { name: 'Cerrar: el pago ya se envió' }));
    await u.click(screen.getByRole('button', { name: /^Mesa 3,/ }));
    await screen.findByRole('heading', { name: 'Mesa 3' });
    const lecturas = op.cuantas('mesa');
    soltar();
    const linea = await screen.findByRole('button', { name: 'Mesa 2: revisa el pago de Beto.' });
    await avanzar(1_000);
    expect(screen.getByRole('heading', { name: 'Mesa 3' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Mesa 2' })).not.toBeInTheDocument();
    expect(op.llamadas.filter((l) => l.metodo === 'mesa').slice(lecturas).map((l) => l.argumentos[0])).not.toContain(idMesa(2));
    await u.click(linea);
    expect(await screen.findByText('El pago de Beto no quedó registrado: su cuenta cambió. Revísala y vuelve a validarlo.')).toHaveAttribute('role', 'alert');
  });

  // @ac AC-29.16
  it.each([
    ['rechazado', (op: OpSimulado) => op.cambiarPropina(2, 'Beto', 7200)],
    ['sin respuesta', (op: OpSimulado) => op.fallarSiguiente('validarPago', new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'x'))],
  ])('pasar a otra mesa con la hoja abierta: el pago %s queda en la lista', async (_nombre, preparar) => {
    const { op, u, atras } = montar((o) => {
      o.abrirMesa(2, [{ alias: 'Beto', cuenta: 'cuenta_cerrada', consumo: 48000, propina: 4800 }, { alias: 'Ana', consumo: 100 }]);
      o.abrirMesa(3, [{ alias: 'Zoe', consumo: 100 }]);
    });
    await u.click(await screen.findByRole('button', { name: /^Mesa 3,/ }));
    await screen.findByRole('heading', { name: 'Mesa 3' });
    await u.click(screen.getByRole('button', { name: /^Mesa 2,/ }));
    await u.click(await screen.findByRole('button', { name: 'Validar el pago de Beto' }));
    await screen.findByRole('button', { name: 'Sí, cobré $528.00' });
    preparar(op);
    const soltar = op.retener('validarPago');
    await u.click(screen.getByRole('button', { name: 'Sí, cobré $528.00' }));
    await vi.waitFor(() => expect(op.cuantas('validarPago')).toBe(1));
    // El «atrás» del navegador, con la mesa 3 todavía sin leer: la hoja no alcanza a cerrarse sola.
    const leer = op.retener('mesa');
    await atras();
    soltar();
    expect(await screen.findByRole('button', { name: 'Mesa 2: revisa el pago de Beto.' })).toBeInTheDocument();
    leer();
    await screen.findByRole('heading', { name: 'Mesa 3' });
  });

  // @ac AC-31.8
  it('al dueño, que sí puede, «Dejar su cuenta en la mesa» le nombra «Liberar con cargos»', async () => {
    const { u } = montar((o) => o.abrirMesa(2, [{ alias: 'Dani', consumo: 14500 }]), { ruta: `/admin/pedidos/mesa/${idMesa(2)}` });
    await u.click(await screen.findByRole('button', { name: 'Correcciones de Dani' }));
    await u.click(await screen.findByRole('button', { name: 'Dejar su cuenta en la mesa' }));
    expect(await screen.findByText('Nadie más sigue pidiendo: la cuenta quedará en la mesa y sólo se libera con «Liberar con cargos».')).toBeInTheDocument();
  });

  // @ac AC-39.2
  it('con una mesa elegida se ven la lista de mesas y el detalle en la misma pantalla', async () => {
    const { vista } = montar((o) => o.abrirMesa(2, [{ alias: 'Ana', consumo: 100 }]), { ruta: `/admin/pedidos/mesa/${idMesa(2)}` });
    await screen.findByRole('heading', { name: 'Mesa 2' });
    const columnas = vista.container.querySelector('[data-con-mesa]');
    expect(columnas).not.toBeNull();
    expect(within(columnas as HTMLElement).getByRole('heading', { name: 'Mesas' })).toBeInTheDocument();
    expect(within(columnas as HTMLElement).getByRole('button', { name: /^Mesa 2,/ })).toBeInTheDocument();
  });

  // @ac AC-39.2
  it('sin mesa elegida, el lado del detalle invita a elegir una y no hay `data-con-mesa`', async () => {
    const { vista } = montar();
    await screen.findByRole('heading', { name: 'Mesas' });
    expect(screen.getByText(/Elige una mesa/)).toBeInTheDocument();
    expect(vista.container.querySelector('[data-con-mesa]')).toBeNull();
  });
});

describe('la línea del panel: el pase de línea antes de abrir (ADR-018 punto 9)', () => {
  it('canjea el pase y después abre `/api/v1/admin/eventos`; un aviso relee `mesas-vivo`', async () => {
    const { op, peticiones, fuentes } = montar();
    await screen.findByRole('heading', { name: 'Mesas' });
    await avanzar(50);
    const canje = peticiones.findIndex((p) => p.metodo === 'POST' && p.ruta === `${BASE}/linea`);
    expect(canje).toBeGreaterThanOrEqual(0);
    expect(fuentes).toEqual([rutaEventosDueno(RID)]);
    const antes = peticiones.filter((p) => p.ruta.endsWith('/mesas-vivo')).length;
    op.crearLlamada(3);
    expect(await screen.findByText('Mesa 3 llama')).toBeInTheDocument();
    expect(peticiones.filter((p) => p.ruta.endsWith('/mesas-vivo')).length).toBeGreaterThan(antes);
  });

  it('sin línea (3 intentos fallidos) pregunta cada 5 s: el modo degradado', async () => {
    const { op, peticiones } = montar((o) => o.linea.cambiarModo('no_existe'));
    await screen.findByRole('heading', { name: 'Mesas' });
    await avanzar(10_000);
    const antes = peticiones.filter((p) => p.ruta.endsWith('/mesas-vivo')).length;
    await avanzar(10_000);
    const despues = peticiones.filter((p) => p.ruta.endsWith('/mesas-vivo')).length;
    expect(despues - antes).toBeGreaterThanOrEqual(2);
    expect(despues - antes).toBeLessThanOrEqual(3);
    op.linea.cambiarModo('normal');
  });

  // La tableta sigue en el wifi y el router se quedó sin internet: nada falla y nada llega (T-4.89).
  // @ac AC-40.13
  // @ac AC-39.2
  it.each([0, 0.9999])('la línea se calla y las lecturas se quedan sin respuesta: el panel lo dice y, al volver la red, ve la comanda (azar %d)', async (suerte) => {
    const azar = vi.spyOn(Math, 'random').mockReturnValue(suerte); // la espera al azar tras el silencio, en sus dos extremos
    onTestFinished(() => azar.mockRestore());
    let caida = false;
    const { op, alerta } = montar(undefined, { seLaTraga: () => caida });
    await screen.findByRole('heading', { name: 'Mesas' });
    await avanzar(1000);
    caida = true;
    op.linea.callar();
    op.crearComanda(2);
    await avanzar(40_000 + 5000); // el plazo del silencio y la espera al azar
    expect(screen.queryByText(/^Sin conexión/)).not.toBeInTheDocument();
    await avanzar(15_000);
    expect(screen.getByText(/^Sin conexión/)).toBeInTheDocument();
    caida = false;
    await avanzar(40_000); // con tiempo de que se rinda la que hubiera salido justo antes
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/^Sin conexión/)).not.toBeInTheDocument();
  });

  it('al abrir una línea sólo se canjea si el pase tiene 15 min o más; si la línea falla antes de abrir, se canjea otra vez', async () => {
    let ahora = 0;
    const canjes: number[] = [];
    const api = {
      solicitar: vi.fn(async (metodo: string, ruta: string) => {
        if (metodo === 'POST' && ruta.endsWith('/linea')) canjes.push(ahora);
        return undefined;
      }),
    } as unknown as Parameters<typeof crearServicioPedidos>[0];
    const creadas: FuenteSimulada[] = [];
    const servicio = crearServicioPedidos(api, RID, {
      ahora: () => ahora,
      crearFuente: (ruta) => {
        const f = new FuenteSimulada(ruta);
        creadas.push(f);
        return f;
      },
    });
    // Como el canal: cada línea nueva sustituye (y cierra) a la anterior.
    let abierta: FuenteEventos | null = null;
    const abrir = () => {
      abierta?.close();
      abierta = servicio.abrirLinea();
    };
    abrir();
    await avanzar(1);
    expect(canjes).toEqual([0]);
    ahora = 10 * 60_000;
    abrir();
    await avanzar(1);
    expect(canjes).toEqual([0]);
    ahora = RENOVAR_PASE_MS;
    abrir();
    await avanzar(1);
    expect(canjes).toEqual([0, RENOVAR_PASE_MS]);
    // Un 401 de la línea (pase perdido o vencido): la fuente queda cerrada y el siguiente intento vuelve a canjear.
    creadas.at(-1)!.rechazar();
    ahora += 1000;
    abrir();
    await avanzar(1);
    expect(canjes).toEqual([0, RENOVAR_PASE_MS, RENOVAR_PASE_MS + 1000]);
    abierta!.close();
  });

  it('dos restaurantes abren cada uno su línea (`/admin/eventos/{rid}`) y canjean su propio pase', async () => {
    const OTRO = '00000000-0000-4000-8000-0000000000b2';
    const canjes: string[] = [];
    const api = {
      solicitar: vi.fn(async (_m: string, ruta: string) => {
        canjes.push(ruta);
        return undefined;
      }),
    } as unknown as Parameters<typeof crearServicioPedidos>[0];
    const rutasAbiertas: string[] = [];
    const crearFuente = (ruta: string) => {
      rutasAbiertas.push(ruta);
      return new FuenteSimulada(ruta);
    };
    crearServicioPedidos(api, RID, { crearFuente }).abrirLinea();
    crearServicioPedidos(api, OTRO, { crearFuente }).abrirLinea();
    await avanzar(1);
    expect(rutasAbiertas).toEqual([`/api/v1/admin/eventos/${RID}`, `/api/v1/admin/eventos/${OTRO}`]);
    expect(canjes).toEqual([`/admin/restaurantes/${RID}/linea`, `/admin/restaurantes/${OTRO}/linea`]);
  });

  it('si el canje falla, la fuente queda CLOSED con un error (como un 4xx del navegador) y no se crea la línea', async () => {
    let creada = false;
    const errores: string[] = [];
    const f: FuenteEventos = new FuenteConPase(
      Promise.reject(new Error('503')),
      () => {
        creada = true;
        return new FuenteSimulada(rutaEventosDueno(RID));
      },
      () => errores.push('invalidar'),
    );
    f.addEventListener('error', () => errores.push('error'));
    expect(f.readyState).toBe(FUENTE_CONECTANDO);
    await avanzar(1);
    expect(f.readyState).toBe(FUENTE_CERRADA);
    expect(errores).toEqual(['invalidar', 'error']);
    expect(creada).toBe(false);
  });

  it('cerrar antes de que termine el canje no abre la línea', async () => {
    let soltar = () => {};
    let creada = false;
    const f = new FuenteConPase(
      new Promise<void>((r) => (soltar = r)),
      () => {
        creada = true;
        return new FuenteSimulada(rutaEventosDueno(RID));
      },
      () => {},
    );
    f.close();
    soltar();
    await avanzar(1);
    expect(creada).toBe(false);
    expect(f.readyState).toBe(FUENTE_CERRADA);
  });

  it('`fin` con `acceso_revocado` deja de leer y lo dice; el motivo ya estaba en `motivosDeFin`', async () => {
    expect(motivosDeFin).toContain('acceso_revocado');
    const { op, peticiones } = montar();
    await screen.findByRole('heading', { name: 'Mesas' });
    await avanzar(50);
    op.linea.terminar('acceso_revocado');
    expect(await screen.findByRole('alert')).toHaveTextContent('Ya no tienes acceso a este restaurante.');
    const antes = peticiones.length;
    await avanzar(120_000);
    expect(peticiones.length).toBe(antes);
  });
});

describe('el pase se renueva con el token mientras la línea vive (ronda de la maestra, B2)', () => {
  /**
   * El servidor simulado de la línea con la regla del pase: cada cierre programado (10 min) el navegador reconecta solo,
   * sin pasar por el panel, y la reconexión sólo entra si el último canje tiene menos de 30 min (si no, 401 y la fuente
   * queda cerrada para siempre).
   */
  function conPaseQueVence() {
    const VIDA_PASE_MS = 30 * 60_000;
    let ultimoCanje: number | null = null;
    let canjeFalla: number | null = null;
    const r = montar((o) => o.abrirMesa(2, [{ alias: 'Ana', consumo: 100 }]), {
      canjeFalla: () => {
        if (canjeFalla !== null) return canjeFalla;
        ultimoCanje = Date.now();
        return null;
      },
    });
    let rechazos = 0;
    const cierreProgramado = () => {
      const vigente = ultimoCanje !== null && Date.now() - ultimoCanje < VIDA_PASE_MS - 3000;
      if (!vigente) rechazos += 1;
      r.op.linea.cambiarModo(vigente ? 'normal' : 'prohibida');
      r.op.linea.cortar('cortar');
    };
    const canjes = () => r.peticiones.filter((p) => p.metodo === 'POST' && p.ruta === `${BASE}/linea`).length;
    return { ...r, cierreProgramado, canjes, rechazos: () => rechazos, fallarCanje: (estado: number | null) => (canjeFalla = estado) };
  }

  it('una línea viva 40 min, con cuatro reconexiones nativas, nunca llega con el pase vencido y no se recrea', async () => {
    const { cierreProgramado, canjes, rechazos, fuentes } = conPaseQueVence();
    await screen.findByRole('heading', { name: 'Mesas' });
    await avanzar(100);
    expect(canjes()).toBe(1);
    for (let i = 0; i < 4; i++) {
      await avanzar(10 * 60_000);
      cierreProgramado();
      await avanzar(4000);
    }
    expect(rechazos()).toBe(0);
    // Ningún `EventSource` nuevo: el canal nunca tuvo que leer y recrear la línea por el pase.
    expect(fuentes).toHaveLength(1);
    // El canje inicial y uno cada 15 min con la línea abierta (a los 15 y a los 30): no uno por latido.
    expect(canjes()).toBe(3);
  });

  it('un pase reusado al abrir otra línea se renueva cuando cumple sus 15 min, no 15 min después de abrir', async () => {
    let ahora = 0;
    const canjes: number[] = [];
    const api = {
      solicitar: vi.fn(async () => {
        canjes.push(ahora);
      }),
    } as unknown as Parameters<typeof crearServicioPedidos>[0];
    const servicio = crearServicioPedidos(api, RID, { ahora: () => ahora, crearFuente: (r) => new FuenteSimulada(r) });
    servicio.abrirLinea().close();
    await avanzar(1);
    ahora = 14 * 60_000;
    servicio.abrirLinea();
    await avanzar(1);
    expect(canjes).toEqual([0]);
    ahora = 15 * 60_000;
    await avanzar(60_000);
    expect(canjes).toEqual([0, 15 * 60_000]);
  });

  it.each([
    ['detenido', (n: number) => 0 * n],
    ['que retrocede', (n: number) => -n * 1000],
  ])('con el reloj %s la renovación programada se hace igual (canjear con forzar)', async (_nombre, reloj) => {
    let llamadas = 0;
    const canjes: number[] = [];
    const api = {
      solicitar: vi.fn(async () => {
        canjes.push(llamadas);
      }),
    } as unknown as Parameters<typeof crearServicioPedidos>[0];
    // En un navegador un temporizador puede dispararse antes de lo que dice `Date.now()`, o el reloj retroceder: la
    // renovación no puede depender de que el reloj diga que ya pasaron 15 min.
    const servicio = crearServicioPedidos(api, RID, { ahora: () => reloj(llamadas++), crearFuente: (r) => new FuenteSimulada(r) });
    const fuente = servicio.abrirLinea();
    await avanzar(1);
    expect(canjes).toHaveLength(1);
    // La primera se programa con la edad del pase: si el reloj retrocede, se atrasa lo que retrocedió (aquí segundos).
    await avanzar(RENOVAR_PASE_MS + 10_000);
    expect(canjes).toHaveLength(2);
    await avanzar(RENOVAR_PASE_MS);
    expect(canjes).toHaveLength(3);
    fuente.close();
  });

  it('si el reloj retrocede 1 h entre el canje y abrir otra línea, se canjea al abrir y se renueva a los 15 min', async () => {
    let ahora = 0;
    const canjes: number[] = [];
    const api = {
      solicitar: vi.fn(async () => {
        canjes.push(ahora);
      }),
    } as unknown as Parameters<typeof crearServicioPedidos>[0];
    const servicio = crearServicioPedidos(api, RID, { ahora: () => ahora, crearFuente: (r) => new FuenteSimulada(r) });
    servicio.abrirLinea().close();
    await avanzar(1);
    ahora = -60 * 60_000;
    const fuente = servicio.abrirLinea();
    await avanzar(1);
    // Una edad negativa no es un pase fresco: canje nuevo al abrir.
    expect(canjes).toEqual([0, -60 * 60_000]);
    await avanzar(RENOVAR_PASE_MS);
    expect(canjes).toHaveLength(3);
    fuente.close();
  });

  it('la primera renovación nunca se programa más allá de 15 min, diga lo que diga la edad del pase', async () => {
    let renovaciones = 0;
    const f = new FuenteConPase(
      Promise.resolve(),
      () => new FuenteSimulada(rutaEventosDueno(RID)),
      () => {},
      async () => {
        renovaciones += 1;
      },
      () => 75 * 60_000,
    );
    await avanzar(RENOVAR_PASE_MS + 1);
    expect(renovaciones).toBe(1);
    f.close();
  });

  it('cerrar la fuente no deja ningún temporizador vivo (ni el de la renovación)', async () => {
    const api = { solicitar: vi.fn(async () => undefined) } as unknown as Parameters<typeof crearServicioPedidos>[0];
    const servicio = crearServicioPedidos(api, RID, { crearFuente: (r) => new FuenteSimulada(r) });
    const fuente = servicio.abrirLinea();
    await avanzar(1);
    expect(vi.getTimerCount()).toBe(1);
    fuente.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('con la página oculta no queda ninguna renovación pendiente', async () => {
    const { canjes } = conPaseQueVence();
    await screen.findByRole('heading', { name: 'Mesas' });
    await avanzar(100);
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await avanzar(60 * 60_000);
    expect(canjes()).toBe(1);
  });

  it('un fallo transitorio de la renovación no cierra la línea y se reintenta al minuto; un 404 no deja un bucle', async () => {
    const { canjes, fallarCanje, fuentes, peticiones } = conPaseQueVence();
    await screen.findByRole('heading', { name: 'Mesas' });
    await avanzar(100);
    fallarCanje(503);
    await avanzar(15 * 60_000 + 100);
    expect(canjes()).toBe(2);
    await avanzar(30_000);
    expect(canjes()).toBe(2);
    fallarCanje(null);
    await avanzar(31_000);
    expect(canjes()).toBe(3);
    expect(fuentes).toHaveLength(1);
    // Un 404 (ya no es dueño): ni una renovación más mientras viva esta línea.
    fallarCanje(404);
    await avanzar(15 * 60_000 + 100);
    const tras404 = canjes();
    await avanzar(10 * 60_000);
    expect(canjes()).toBe(tras404);
    expect(peticiones.length).toBeLessThan(200);
  });
});

describe('quien no es el dueño (decisión pendiente de Calvin: sólo el propietario)', () => {
  it('con 404 en `mesas-vivo`, quien entra por la URL ve la sección que no existe, sin error ni reintento', async () => {
    const { peticiones } = montar(() => {}, { acceso: 'no_dueno' });
    await vi.waitFor(() => expect(peticiones.length).toBeGreaterThan(0));
    expect(await screen.findByText('Esta sección no existe en tu panel. Vuelve al menú para seguir.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ir a mi panel' })).toHaveAttribute('href', '/admin/menu');
    expect(screen.queryByRole('heading', { name: 'Pedidos' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    const antes = peticiones.length;
    await avanzar(120_000);
    expect(peticiones.length).toBe(antes);
  });
});

describe('el servicio del panel', () => {
  // @ac AC-40.2
  it('las comandas dicen de qué versión de las mesas son, con cambios y sin ellos', async () => {
    const op = crearServicioOpSimulado({ rol: 'capitan' });
    const s = crearServicioPedidos(crearCliente({ token: () => 'token-de-lupe', fetch: crearFetchPedidos(op, { rid: RID }).buscar }), RID);
    const con = await s.comandas(null);
    if (con.sinCambios) throw new Error('la primera trae los datos');
    expect(con.version).toBe(op.etagMesas());
    expect(await s.comandas(con.etag)).toMatchObject({ sinCambios: true, version: op.etagMesas() });
  });

  // Las del comensal y del personal ya vencían a los 15 s; una de éstas sin respuesta dejaba al canal esperándola.
  // @ac AC-40.13
  // @ac AC-39.2
  it.each([
    ['las mesas', (s: ServicioPiso, signal?: AbortSignal) => s.mesas(null, signal)],
    ['las comandas', (s: ServicioPiso, signal?: AbortSignal) => s.comandas(null, signal)],
    ['una mesa', (s: ServicioPiso, signal?: AbortSignal) => s.mesa(idMesa(2), signal)],
  ])('leer %s se rinde a los 15 s, y antes si quien la pidió la corta', async (_nombre, leer) => {
    const buscar = vi.fn(sinRespuesta);
    const s = crearServicioPedidos(crearCliente({ token: () => 'token-de-lupe', fetch: buscar }), RID);
    const cortadaEnLaRed = () => buscar.mock.lastCall?.[1]?.signal?.aborted;
    const vencida = vi.fn<(e: unknown) => void>();
    leer(s).catch(vencida);
    await avanzar(14_900);
    expect(vencida).not.toHaveBeenCalled();
    expect(cortadaEnLaRed()).toBe(false);
    await avanzar(200);
    expect(vencida.mock.calls[0]![0]).toMatchObject({ estado: ESTADO_SIN_RED });
    expect(cortadaEnLaRed()).toBe(true); // no basta con dejar de esperarla: la petición no sigue viva

    const control = new AbortController();
    const cortada = vi.fn<(e: unknown) => void>();
    leer(s, control.signal).catch(cortada);
    await avanzar(1000);
    control.abort();
    await avanzar(10);
    expect(cortada).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  // @ac AC-36.6
  it('cada acción va a `/admin/restaurantes/{rid}/pedidos` con el mismo cuerpo que en `/op`', async () => {
    const llamadas: [string, string, unknown][] = [];
    const api = {
      solicitar: vi.fn(async (metodo: string, ruta: string, op?: { cuerpo?: unknown }) => {
        llamadas.push([metodo, ruta, op?.cuerpo]);
        return ruta.includes('/comandas/') || ruta.includes('/llamadas/')
          ? { id: 'x', mesa_id: 'm', estado: 'atendida', creada_en: 't', por_comensal: [] }
          : { mesa: { id: 'm', numero: 1, estado: 'abierta' }, miembros: [], comandas: [], llamadas: [] };
      }),
    } as unknown as Parameters<typeof crearServicioPedidos>[0];
    const s = crearServicioPedidos(api, RID);
    const P = `/admin/restaurantes/${RID}/pedidos`;
    await s.atenderComanda('c1');
    await s.servirComanda('c1');
    await s.atenderLlamada('l1');
    await s.cerrarCuentasMesa('m1', 's1');
    await s.mesaLimpia('m1', 's1');
    await s.reabrirMesa('m1', 's1');
    await s.liberar('m1', 's1', true);
    await s.todoBien('m1', 's1');
    await s.mandarRonda('m1', 's1');
    await s.cambiarEntrada('m1', 's1', true);
    await s.cerrarCuenta('i1', 's1');
    await s.reabrirCuenta('i1', 's1');
    await s.validarPago('i1', 's1', 52800);
    await s.quitar('i1', 's1');
    await s.perdioSuLugar('i1', 's1');
    await s.pasarCuenta('i1', 's1', 'i2');
    await s.cancelarItem('t1', 's1');
    expect(llamadas).toEqual([
      ['POST', `${P}/comandas/c1/atender`, undefined],
      ['POST', `${P}/comandas/c1/servir`, undefined],
      ['POST', `${P}/llamadas/l1/atender`, undefined],
      ['POST', `${P}/mesas/m1/cuentas/cerrar`, { sesion_id: 's1' }],
      ['POST', `${P}/mesas/m1/limpia`, { sesion_id: 's1' }],
      ['POST', `${P}/mesas/m1/reabrir`, { sesion_id: 's1' }],
      ['POST', `${P}/mesas/m1/liberar`, { sesion_id: 's1', con_cargos: true }],
      ['POST', `${P}/mesas/m1/todo-bien`, { sesion_id: 's1' }],
      ['POST', `${P}/mesas/m1/mandar-ronda`, { sesion_id: 's1' }],
      ['POST', `${P}/mesas/m1/entrada`, { sesion_id: 's1', cerrada: true }],
      ['POST', `${P}/miembros/i1/cuenta/cerrar`, { sesion_id: 's1' }],
      ['POST', `${P}/miembros/i1/cuenta/reabrir`, { sesion_id: 's1' }],
      ['POST', `${P}/miembros/i1/pago/validar`, { sesion_id: 's1', total_visto_centavos: 52800 }],
      ['POST', `${P}/miembros/i1/quitar`, { sesion_id: 's1' }],
      ['POST', `${P}/miembros/i1/flotante`, { sesion_id: 's1' }],
      ['POST', `${P}/miembros/i1/pasar-cuenta`, { sesion_id: 's1', destino_miembro_id: 'i2' }],
      ['POST', `${P}/items/t1/cancelar`, { sesion_id: 's1' }],
    ]);
    // Las solicitudes de entrada salieron con T-4.26 (Spec 004, A14): el panel tampoco las aprueba ni las rechaza.
    expect(Object.keys(s).filter((m) => /solicitud|aprobar|rechazar/i.test(m))).toEqual([]);
  });

  it('el simulado valida con Ajv: una respuesta fuera del contrato hace fallar la prueba', async () => {
    const op = crearServicioOpSimulado({ rol: 'capitan' });
    const { buscar } = crearFetchPedidos(op, { rid: RID });
    const bien = await buscar(`http://localhost${BASE}/mesas-vivo`, { headers: { Authorization: 'Bearer t' } });
    expect(bien.status).toBe(200);
    expect(((await bien.json()) as { yo: { permisos: unknown[] } }).yo.permisos).toEqual(PERMISOS_DUENO);
    const original = op.servicio.mesas;
    op.servicio.mesas = async (...a) => {
      const r = await original(...a);
      return r.sinCambios ? r : { ...r, datos: { ...r.datos, mesas: [{ numero: 'uno' }] as never } };
    };
    await expect(buscar(`http://localhost${BASE}/mesas-vivo`, { headers: { Authorization: 'Bearer t' } })).rejects.toThrow(/fuera del contrato \(MesasDueno\)/);
  });
});
