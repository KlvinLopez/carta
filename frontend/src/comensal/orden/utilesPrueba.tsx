import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useNavigate, type NavigateFunction } from 'react-router-dom';
import { vi } from 'vitest';

import { CODIGO_SEMILLA, crearServicioEntradaSimulado, type OpcionesEntradaSimulado } from '../../mocks/servicioEntradaSimulado';
import { crearServicioMenuSimulado } from '../../mocks/servicioMenuComensalSimulado';
import { crearServicioPlatilloSimulado } from '../../mocks/servicioPlatilloSimulado';
import { crearServicioCuentaSimulado, type OpcionesCuentaSimulado } from '../../mocks/servicioCuentaSimulado';
import { crearServicioOrdenSimulado, type OpcionesOrdenSimulado } from '../../mocks/servicioOrdenSimulado';
import { crearAlmacenPropina, type AlmacenPropina } from '../cuenta/propina';
import type { Analitica } from '../analitica/cola';
import { almacenEnMemoria, analiticaFalsa } from '../menu/utilesPrueba';
import type { PaseInicial } from '../entrada/useEntrada';
import { SesionMesa } from '../SesionMesa';
import { ContextoTextos, textosDelComensal, type TextosDelComensal } from '../textos/textosDelComensal';
import { crearAlmacenArmado, type AlmacenArmado } from '../armado/almacenArmado';
import type { AlmacenCierre } from '../cuenta/almacenCierre';
import { BARRA, MI_MESA, paginaAbierta } from '../mesa/utilesPrueba';
import { crearAlmacenOrden } from './almacenOrden';

/** Un `Storage` mínimo en memoria. */
export function almacenamientoEnMemoria(): Storage {
  const datos = new Map<string, string>();
  return {
    getItem: (k: string) => datos.get(k) ?? null,
    setItem: (k: string, v: string) => void datos.set(k, v),
    removeItem: (k: string) => void datos.delete(k),
    key: (i: number) => [...datos.keys()][i] ?? null,
    get length() {
      return datos.size;
    },
    clear: () => datos.clear(),
  } as unknown as Storage;
}

export const avanzar = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

/**
 * Avanza de poco en poco hasta que `elemento` se quita, como mucho `tope` ms. Con `shouldAdvanceTime` el reloj simulado corre
 * también con el de verdad: contar los milisegundos justos falla cuando la máquina va cargada.
 */
export async function hastaQueSeQuite(elemento: Element, tope: number) {
  const limite = Date.now() + tope;
  while (elemento.isConnected && Date.now() < limite) await avanzar(50);
}

/** La mesa completa: entrada y canal simulados (línea normal), menú, detalle, orden y almacén en `localStorage`. */
/** Un almacén de propina por defecto en memoria (el de `localStorage` sirve igual; éste no se pisa entre pruebas). */
export function almacenPropinaEnMemoria(inicial: number | null = null): AlmacenPropina {
  const datos = new Map<string, string>();
  if (inicial !== null) datos.set('carta:propina:v1', JSON.stringify({ v: 1, porcentaje: inicial }));
  const almacen = {
    getItem: (k: string) => datos.get(k) ?? null,
    setItem: (k: string, v: string) => void datos.set(k, v),
    removeItem: (k: string) => void datos.delete(k),
  } as unknown as Storage;
  return crearAlmacenPropina(() => almacen);
}

/** Los tres servidores de una mesa, conectados entre sí como en el de verdad. */
export function conectarServidores(opciones: {
  entrada?: OpcionesEntradaSimulado;
  orden?: OpcionesOrdenSimulado;
  cuenta?: OpcionesCuentaSimulado;
  sims?: { entrada: ReturnType<typeof crearServicioEntradaSimulado>; orden: ReturnType<typeof crearServicioOrdenSimulado>; cuenta?: ReturnType<typeof crearServicioCuentaSimulado> };
}) {
  const entrada = opciones.sims?.entrada ?? crearServicioEntradaSimulado({ linea: { modo: 'normal' }, ...opciones.entrada });
  const orden = opciones.sims?.orden ?? crearServicioOrdenSimulado({ alCambiar: (o) => entrada.fijarMiOrden(o), alLlamar: () => entrada.fijarLlamada(), ...opciones.orden });
  // La cuenta cambia el estado del comensal en la mesa (como el servidor: cambia el ETag de su estado y avisa) y, cerrada,
  // descarta lo que se armaba y ya no deja pedir.
  const cuenta =
    opciones.sims?.cuenta ??
    crearServicioCuentaSimulado({
      alCambiar: (c) => {
        if (c.estado === 'pidiendo') orden.reabrirCuenta();
        else orden.cerrarCuenta();
        entrada.fijarFase(c.estado === 'pagada' ? 'pagada' : c.estado === 'cuenta_cerrada' ? 'cuenta_cerrada' : 'armando');
      },
      alCambiarMesa: (cuentas) => entrada.fijarCuentasEnLaMesa(cuentas),
      ...opciones.cuenta,
    });
  // Toda escritura dice la mesa que se veía y se compara con la del pase (AC-34.7), aquí y en todas las pruebas de la mesa.
  orden.compararCon(entrada.sesionDelPase);
  cuenta.compararCon(entrada.sesionDelPase);
  return { entrada, orden, cuenta };
}

export async function montarMesa(
  ruta = `/m/${CODIGO_SEMILLA}`,
  opciones: {
    entrada?: OpcionesEntradaSimulado;
    orden?: OpcionesOrdenSimulado;
    cuenta?: OpcionesCuentaSimulado;
    /** Porcentaje de propina por defecto guardado en el teléfono; `null` = nunca eligió. */
    propinaPorDefecto?: number | null;
    esperarMesa?: boolean;
    /** Deja la mesa como estaba «antes» de abrir la app (una recarga con el pago ya validado, una ronda ya servida…). */
    preparar?: (s: { entrada: ReturnType<typeof crearServicioEntradaSimulado>; orden: ReturnType<typeof crearServicioOrdenSimulado>; cuenta: ReturnType<typeof crearServicioCuentaSimulado>; menu: ReturnType<typeof crearServicioMenuSimulado> }) => void;
    /** «Seguir en la mesa N» de «ya estás en otra mesa»: sin esto sería una carga completa de la página. */
    irAMesa?: (restaurante: { nombre: string; slug: string } | null) => void;
    /** Lo que se arma antes de unirse (AC-42.1); por omisión uno en memoria, para que ninguna prueba toque `localStorage`. */
    almacenArmado?: AlmacenArmado;
    /** Dónde guarda el teléfono que ya vio un cierre; por omisión, `localStorage`. */
    analitica?: Analitica;
    almacenCierre?: AlmacenCierre;
    /** `/m/mesa` (A5): la mesa se lee con el pase, sin código de mesa. */
    pase?: PaseInicial;
    /** Lo que `/m/llave` dejó sin subir (nombres): se dice una vez. */
    noSubieron?: string[];
    /** Los textos legales; por omisión, sin publicar (`pruebas/setup.ts`). */
    textos?: TextosDelComensal;
    /** El estado con que se llega a la ruta (lo que deja `navigate`). */
    alNavegar?: unknown;
    /** Los mismos servidores de una pantalla anterior (una recarga): `cuenta` ya trae su cableado. */
    sims?: {
      entrada: ReturnType<typeof crearServicioEntradaSimulado>;
      orden: ReturnType<typeof crearServicioOrdenSimulado>;
      cuenta?: ReturnType<typeof crearServicioCuentaSimulado>;
    };
  } = {},
) {
  const { entrada, orden, cuenta } = conectarServidores(opciones);
  const almacenPropina = almacenPropinaEnMemoria(opciones.propinaPorDefecto ?? null);
  const menu = crearServicioMenuSimulado();
  opciones.preparar?.({ entrada, orden, cuenta, menu });
  const platillo = crearServicioPlatilloSimulado();
  const cola = opciones.analitica ? { analitica: opciones.analitica } : analiticaFalsa();
  const almacenArmado = opciones.almacenArmado ?? crearAlmacenArmado(() => almacenamientoEnMemoria());
  const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  let navegar!: NavigateFunction;
  const Historial = () => {
    navegar = useNavigate();
    return null;
  };
  const vista = render(
    <MemoryRouter initialEntries={[opciones.alNavegar === undefined ? ruta : { pathname: ruta, state: opciones.alNavegar }]}>
      <Historial />
      <ContextoTextos.Provider value={opciones.textos ?? textosDelComensal}>
      <Routes>
        <Route
          path="/m/:codigo/*"
          element={
            <SesionMesa
              codigo={opciones.pase ? null : CODIGO_SEMILLA}
              pase={opciones.pase}
              noSubieron={opciones.noSubieron}
              servicio={entrada.servicio}
              servicioMenu={menu.servicio}
              servicioPlatillo={platillo.servicio}
              servicioOrden={orden.servicio}
              servicioCuenta={cuenta.servicio}
              almacenPropina={almacenPropina}
              almacenOrden={crearAlmacenOrden()}
              almacenArmado={almacenArmado}
              almacenCierre={opciones.almacenCierre}
              analitica={cola.analitica}
              almacenFiltros={almacenEnMemoria().almacen}
              irAMesa={opciones.irAMesa}
            />
          }
        />
      </Routes>
      </ContextoTextos.Provider>
    </MemoryRouter>,
  );
  if (opciones.esperarMesa !== false) await screen.findByRole('button', { name: BARRA });
  /** `navegar(-1)` es «atrás» del teléfono. */
  return { entrada, orden, cuenta, almacenPropina, almacenArmado, menu, platillo, u, vista, navegar: (pasos: number) => void navegar(pasos) };
}

/** De la barra a «Mi mesa» (o a «Mi orden», sin mesa). */
export async function abrirMiOrden(u: ReturnType<typeof userEvent.setup>) {
  await u.click(await screen.findByRole('button', { name: BARRA }));
  return paginaAbierta(MI_MESA);
}

/** El botón del pie que confirma: con su total y, si sólo falta esta persona, diciéndolo (T-4.148). */
export const CONFIRMAR = /^Confirmar(\. Sólo faltas tú| mi orden)/;

/**
 * Abre «Cantidad y nota» de un platillo de mi orden (la cantidad, «Quitar» y la nota viven ahí desde T-4.148); sin `nombre`, el
 * primero. Ya abierto, no hace nada.
 */
export async function abrirCantidadYNota(u: ReturnType<typeof userEvent.setup>, donde: HTMLElement, nombre?: string) {
  const botones = await within(donde).findAllByRole('button', { name: nombre ? `Cantidad y nota de ${nombre}` : /^Cantidad y nota de / });
  const boton = botones[0]!;
  if (boton.getAttribute('aria-expanded') !== 'true') await u.click(boton);
  return boton;
}

export { screen, waitFor };

/** Una promesa que se resuelve o rechaza a mano. */
export function diferido<T>() {
  let resolver!: (v: T) => void;
  let rechazar!: (e: unknown) => void;
  const promesa = new Promise<T>((res, rej) => {
    resolver = res;
    rechazar = rej;
  });
  return { promesa, resolver, rechazar };
}
