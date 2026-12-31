/**
 * Un teléfono con dos pestañas (AC-34.7): la que se prueba enseña la mesa 3 y la cookie, que es una para todas, pasa a la mesa 5
 * sin que ella se entere. Lo que contesta el servidor sale siempre de la cookie con que llega cada petición.
 */
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { vi } from 'vitest';

import { ErrorApi } from '../../../compartido/http';
import { crearServicioMenuSimulado } from '../../../mocks/servicioMenuComensalSimulado';
import { crearServicioPlatilloSimulado } from '../../../mocks/servicioPlatilloSimulado';
import { errorSimulado } from '../../../mocks/servicioEntradaSimulado';
import { PLATILLO_A } from '../../../mocks/servicioOrdenSimulado';
import AreaComensal from '../../Area';
import { almacenEnMemoria, analiticaFalsa } from '../../menu/utilesPrueba';
import { almacenPropinaEnMemoria, avanzar, conectarServidores } from '../../orden/utilesPrueba';
import { ContextoTextos, textosDelComensal, type TextosDelComensal } from '../../textos/textosDelComensal';
import { marcaDeMesa } from '../espejo';
import type { ServicioEntrada } from '../servicio';
import { BARRA, abrirCampana, hayPagina, MI_CUENTA, MI_MESA, paginaAbierta } from '../../mesa/utilesPrueba';

/** Lo que `SesionMesa` recibe en cada prueba: su archivo la sustituye por ésta con `vi.mock`. */
export const props: { actuales: Record<string, unknown> } = { actuales: {} };

export const CODIGO_DE_LA_3 = 'Aa1Bb2Cc3Dd4Ee5Ff6Gg7H';
export const CODIGO_DE_LA_5 = 'Zz9Yy8Xx7Ww6Vv5Uu4Tt3S';
export const CODIGO_DE_LA_8 = 'Qq8Ww7Ee6Rr5Tt4Yy3Uu2I';
export const ESPEJO = 'carta:invitado:v1';
export const AHORA_EN_LA_5 = 'Ahora estás en la mesa 5 de La Ceiba.';
export const NO_SE_HIZO = 'Lo que acabas de tocar no se hizo.';

type OpcionesCuenta = NonNullable<Parameters<typeof conectarServidores>[0]>['cuenta'];
function mesa(numero: number, codigo: string, primeraSesion: number, comparaLaMesa: boolean, cuenta?: OpcionesCuenta) {
  const sims = conectarServidores({ entrada: { numeroMesa: numero, codigo, primeraSesion, primerMiembro: primeraSesion, comparaLaMesa, conUnidoEn: true, linea: { modo: 'normal' } }, cuenta });
  return { ...sims, codigo, numero };
}
type Mesa = ReturnType<typeof mesa>;

/** Cada método lo contesta quien diga `de` al llegar la petición. */
const repartir = <S extends object>(muestra: S, de: () => S, camino: Camino): S =>
  Object.fromEntries(
    Object.keys(muestra).map((metodo) => [
      metodo,
      (...argumentos: unknown[]) => {
        const r = (de()[metodo as keyof S] as (...a: unknown[]) => unknown)(...argumentos);
        const espera = camino.retenidas.get(metodo);
        camino.retenidas.delete(metodo);
        if (!espera) return r;
        Promise.resolve(r).catch(() => undefined); // un «no» también viaja: lo atiende quien llamó, al llegar
        return espera.then(() => r);
      },
    ]),
  ) as S;

/** El servidor ya contestó y la respuesta viene en camino: por método, la siguiente espera. */
interface Camino {
  retenidas: Map<string, Promise<void>>;
}

export async function dosMesas({ comparaLaMesa = true, cuentaDeLa3, puedeCambiarse = true, textos = textosDelComensal }: { comparaLaMesa?: boolean; cuentaDeLa3?: OpcionesCuenta; puedeCambiarse?: boolean; textos?: TextosDelComensal } = {}) {
  const la3 = mesa(3, CODIGO_DE_LA_3, 300, comparaLaMesa, cuentaDeLa3);
  const la5 = mesa(5, CODIGO_DE_LA_5, 500, comparaLaMesa);
  /** La que se escanea estando en otra: se une uno sin cifras (variante cómoda). */
  const la8 = mesa(8, CODIGO_DE_LA_8, 800, comparaLaMesa);
  const entradas = { la3: await la3.entrada.servicio.entrar(la3.codigo), la5: await la5.entrada.servicio.entrar(la5.codigo) };
  let cookie: Mesa = la3;
  const porCookie = () => cookie;
  const camino: Camino = { retenidas: new Map() };
  const porCodigo = (codigo: unknown) => {
    const m = [la3, la5, la8].find((x) => x.codigo === codigo);
    if (!m) throw errorSimulado(404, 'MESA_NO_ENCONTRADA');
    return m;
  };
  const yaEstaEn = (m: Mesa, enCambio: boolean) =>
    new ErrorApi(409, 'YA_EN_OTRA_MESA', `Ya estás en la mesa ${m.numero} de La Ceiba.`, {
      mesa_numero: m.numero,
      restaurante: { nombre: 'La Ceiba', slug: 'la-ceiba' },
      puede_cambiarse: puedeCambiarse,
      puede_llamar: true,
      ...(comparaLaMesa ? { sesion_id: m.entrada.sesion() } : {}),
      ...(enCambio ? { sigue_en_mesa: m.numero } : {}),
    });
  /** Cada intento de unirse o cambiarse que llegó: con qué clave y qué mesa se veía. */
  const alUnirse: { clave: string; cambiarme: boolean; sesion: string | undefined }[] = [];
  const porElCodigo: Pick<ServicioEntrada, 'ver' | 'entrar' | 'unirse'> = {
    async ver(codigo, signal) {
      const m = porCodigo(codigo);
      return { ...(await m.entrada.servicio.ver(codigo, signal)), variante: 'comoda', soy_comensal: m === porCookie() };
    },
    async entrar(codigo, signal) {
      const m = porCodigo(codigo);
      // Con el pase de otra mesa viva el servidor no sienta a nadie: a esto no se debe llegar.
      if (m !== porCookie()) throw errorSimulado(409, 'YA_EN_OTRA_MESA');
      return m.entrada.servicio.entrar(codigo, signal);
    },
    async unirse(datos, clave, signal, como) {
      const destino = porCodigo(datos.codigo);
      const suya = porCookie();
      const cambiarme = datos.cambiarme === true;
      alUnirse.push({ clave, cambiarme, sesion: como?.sesion });
      if (suya !== destino) {
        const veiaOtra = comparaLaMesa && como?.sesion !== undefined && como.sesion !== suya.entrada.sesion();
        if (!cambiarme || veiaOtra) throw yaEstaEn(suya, cambiarme);
        cookie = destino;
      }
      return destino.entrada.servicio.entrar(destino.codigo, signal);
    },
  };
  const servicio: ServicioEntrada = repartir(la3.entrada.servicio, () => ({ ...porCookie().entrada.servicio, ...porElCodigo }), camino);
  const huella = (m: Mesa) => {
    const { miembro, sesion } = m === la3 ? entradas.la3 : entradas.la5; // a la 8 sólo se llega cambiándose
    return JSON.stringify({ miembro: miembro.id, sesion: m.entrada.sesion(), slug: sesion.restaurante.slug, mesa: marcaDeMesa(m.codigo) });
  };
  const guardar = (m: Mesa) => window.localStorage.setItem(ESPEJO, huella(m));
  guardar(la3);
  const menu = crearServicioMenuSimulado();
  const cola = analiticaFalsa();
  return {
    la3,
    la5,
    la8,
    alUnirse,
    entradas,
    menu,
    cola,
    textos,
    /** Lo que recibe la pantalla: los servicios de la cookie y nada de una prueba a otra. */
    props: {
      servicio,
      servicioMenu: menu.servicio,
      servicioPlatillo: crearServicioPlatilloSimulado().servicio,
      servicioOrden: repartir(la3.orden.servicio, () => porCookie().orden.servicio, camino),
      servicioCuenta: repartir(la3.cuenta.servicio, () => porCookie().cuenta.servicio, camino),
      almacenPropina: almacenPropinaEnMemoria(),
      almacenFiltros: almacenEnMemoria().almacen,
      analitica: cola.analitica,
    } as Record<string, unknown>,
    servicio,
    /**
     * En otra pestaña pasó a esa mesa: la cookie y lo guardado cambian. Esta pestaña no se entera sola: el evento `storage` sólo
     * lo recibe si se le manda (`avisarDelEspejo`).
     */
    pasarA(m: Mesa) {
      cookie = m;
      guardar(m);
    },
    /** La respuesta del siguiente `metodo`, ya dada por el servidor de la cookie, no llega hasta llamar a lo que devuelve. */
    retenerRespuesta(metodo: string) {
      let soltar!: () => void;
      camino.retenidas.set(metodo, new Promise((r) => (soltar = r)));
      return soltar;
    },
    /** En qué mesa está de verdad la persona, según el servidor. */
    esta: () => cookie.numero,
    /** Sólo la cookie: lo guardado se queda como estaba (una respuesta tardía la regresó, T-4.157). */
    cookieDe(m: Mesa) {
      cookie = m;
    },
  };
}
export type DosMesas = Awaited<ReturnType<typeof dosMesas>>;

/** Lo que el navegador le dice a las demás pestañas cuando una escribe en `localStorage`. */
export const avisarDelEspejo = () =>
  act(async () => {
    window.dispatchEvent(new StorageEvent('storage', { key: ESPEJO, newValue: window.localStorage.getItem(ESPEJO) }));
  });

export function ponerVisible(visible: boolean) {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(visible ? 'visible' : 'hidden');
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(!visible);
  return act(async () => void document.dispatchEvent(new Event('visibilitychange')));
}

/** Con la carta a la vista o en la bienvenida. */
export const enLaMesa = (numero: number) => screen.findByText(new RegExp(`^(Mesa|Estás en la mesa) ${numero}$`));

/** Abre una pestaña en esa dirección. */
export function abrirPestana(d: DosMesas, ruta: string, estado: unknown = null) {
  props.actuales = d.props;
  cleanup();
  window.history.replaceState(estado, '', ruta);
  render(
    <ContextoTextos.Provider value={d.textos}>
      <BrowserRouter>
        <Routes>
          <Route path="/m/:codigo/*" element={<AreaComensal />} />
        </Routes>
      </BrowserRouter>
    </ContextoTextos.Provider>,
  );
  return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
}

/** Una pestaña en la mesa 3, con todo en orden: su cookie, su espejo y su línea son de ella. */
export async function pestanaEnLa3(d: DosMesas, ruta = '/m/mesa/menu', estado: unknown = null) {
  const u = abrirPestana(d, ruta, estado);
  await screen.findByRole('button', { name: /^(Mi mesa|Orden confirmada|Sin pedir en esta orden|\d+ platillos?|Mi cuenta)( ·|$)/ });
  await avanzar(100);
  return u;
}
export type Persona = Awaited<ReturnType<typeof pestanaEnLa3>>;

/** Estando en la 3 escanea la 8 y toca «Unirme»: el servidor le dice que ya está en la 3. */
export async function yaEstasEnLa3(d: DosMesas) {
  const u = abrirPestana(d, `/m/${CODIGO_DE_LA_8}/menu`);
  await u.click(await screen.findByRole('button', { name: /^Unirme/ }));
  await screen.findByRole('heading', { name: 'Ya estás en la mesa 3 de La Ceiba' });
  await avanzar(700);
  return u;
}

/** Con una hoja abierta, el de la hoja; si no, el de la página. */
export const boton = async (nombre: string | RegExp) => {
  const [primero] = await screen.findAllByRole('button', { name: nombre });
  const hoja = screen.queryByRole('dialog') ?? hayPagina();
  return (hoja && within(hoja).queryByRole('button', { name: nombre })) ?? primero!;
};
export const tocar = (u: Persona, nombre: string | RegExp) => async () => u.click(await boton(nombre));
export const abrirOrden = async (u: Persona) => {
  await u.click(await boton(BARRA));
  await paginaAbierta(MI_MESA);
  await avanzar(700); // lo recién abierto no responde a un toque pegado
  // La cantidad y «Quitar» viven en «Cantidad y nota» (T-4.148): se abre la del primer platillo, que no manda nada.
  const cantidadYNota = screen.queryAllByRole('button', { name: /^Cantidad y nota de / })[0];
  if (cantidadYNota) await u.click(cantidadYNota);
};
/** «Llamar al mesero» vive en la hoja de la campana. */
export const abrirLaCampana = async (u: Persona) => void (await abrirCampana(u));
export const conPlatillo = (d: DosMesas) => act(async () => void (await d.la3.orden.servicio.agregar(PLATILLO_A, 1, null, 'antes')));
export const conCuentaCerrada = (d: DosMesas) => act(async () => void (await d.la3.cuenta.servicio.cerrar(null, null)));
export const abrirCuenta = async (u: Persona) => {
  await u.click(await boton(/^Mi cuenta/));
  await paginaAbierta(MI_CUENTA);
  await avanzar(700);
};

export function dejarLaDeAna(d: DosMesas) {
  act(() => {
    const ana = d.la3.entrada.sentarOtro();
    d.la3.entrada.fijarMiembro(ana.id, { alias: 'Ana', unido_en: '2026-01-01T00:00:00Z' });
    d.la3.cuenta.dejarEnLaMesa({ miembroId: ana.id, alias: 'Ana', color: ana.color_avatar });
  });
}

/** Todo lo que una escritura puede cambiar en una mesa. */
export const loDe = ({ entrada, orden, cuenta }: DosMesas['la5']) =>
  JSON.stringify({ orden: orden.orden(), cuenta: cuenta.cuenta(), miembros: entrada.miembros(), avisos: orden.avisosAlMesero(), hechas: [...orden.llamadas, ...cuenta.llamadas.filter((l) => l.metodo !== 'obtener'), ...entrada.llamadas.filter((l) => ['agregar', 'noLoConozco', 'cambiarAlias', 'salir'].includes(l.metodo))] });

export const aviso = () => screen.queryByRole('alert')?.textContent ?? '';

