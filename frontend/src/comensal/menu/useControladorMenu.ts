import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { ErrorApi } from '../../compartido/http';
import { analiticaDelComensal, type Analitica } from '../analitica/cola';
import { claseDeError, type ClaseError } from '../entrada/errores';
import { consultaEfectiva } from './busqueda';
import { almacenFiltrosLocal, FILTROS_VACIOS, hayFiltros, mismosFiltros, type AlmacenFiltros, type Filtros } from './filtros';
import { tarjetaAbierta } from './posicion';
import type { MenuLeido, ServicioMenu } from './servicioMenu';
import { usePorPreguntar } from './usePorPreguntar';
import { esPasajero, regresosDeLaRed, useReintentoSolo } from './useReintentoSolo';

export type EstadoMenu =
  | { fase: 'cargando' }
  | { fase: 'listo'; menu: MenuLeido }
  | { fase: 'error'; clase: ClaseError; reintentarEn: number | null; pasajero: boolean; salida: number | undefined };

/**
 * Mientras el menú está a la vista se vuelve a pedir cada 25 s (AC-04.4: un platillo agotado se ve en ≤ 60 s). La
 * cuenta: el servidor y el borde no sirven una copia anterior a un cambio más de 30 s desde que se armó
 * (`S_MAXAGE_SEGUNDOS = 30` en `app/services/menu_publico.py`) + 25 s hasta el siguiente turno = 55 s; quedan 5 s para
 * la red y la deriva del temporizador. Son 2.4 peticiones por minuto y por comensal, casi siempre un 304 (el navegador
 * revalida con el `ETag`), frente al límite de 120. Pausado en segundo plano; al volver la pestaña se pide enseguida,
 * pero no antes de `ESPERA_MINIMA_MENU_MS` desde la última lectura.
 */
export const INTERVALO_MENU_MS = 25_000;
export const ESPERA_MINIMA_MENU_MS = 5_000;
/** Con una copia en pantalla y red, el siguiente turno es pronto: la respuesta tardía ya actualizó la copia. */
export const INTERVALO_COPIA_MS = 8_000;

/** Mismo contenido (y mismo origen: red o copia): no hace falta cambiar el estado ni repintar. */
function mismoMenu(a: MenuLeido, b: MenuLeido): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

const CARGANDO: EstadoMenu = { fase: 'cargando' };

/** `salida`: `regresosDeLaRed()` antes de pedir lo que falló (`useReintentoSolo`). */
function deFallo(error: unknown, salida?: number): EstadoMenu {
  return { fase: 'error', clase: claseDeError(error), reintentarEn: error instanceof ErrorApi ? error.reintentarEn : null, pasajero: esPasajero(error), salida };
}

/** Lo pedido sin un worker que controle la página no pasó por él: no quedó copia para cuando falte la red (ADR-016). */
function sinWorker(): boolean {
  return typeof navigator === 'undefined' || !navigator.serviceWorker?.controller;
}

/** Cuánto se espera sin teclear para contar una búsqueda como «asentada» (analítica; no filtra la lista). */
export const ESPERA_BUSQUEDA_MS = 800;

export interface OpcionesControladorMenu {
  /** `sesion.restaurante.slug`; `null` mientras la entrada no responde (no se pide nada). */
  slug: string | null;
  servicio: ServicioMenu;
  analitica?: Analitica;
  almacen?: AlmacenFiltros;
  /**
   * `true` mientras la pantalla del menú está de verdad a la vista (ni la bienvenida, ni el detalle de un platillo
   * encima). `menu_view` se manda cuando hay un menú cargado **y** esto es verdad, una vez por carga (decisión de
   * Calvin, 12 de noviembre: abrir directo un platillo no cuenta como ver el menú). Por omisión `true`.
   */
  aLaVista?: boolean;
}

/**
 * Todo lo que el menú recuerda mientras la persona va y viene entre pantallas (bienvenida, menú,
 * detalle del platillo): los datos del menú, lo escrito en el buscador y los filtros aplicados. Vive en
 * `SesionMesa`, por encima de las rutas: volver muestra la misma lista, sin esqueleto y sin otro
 * `menu_view`. Se pide en cuanto `entrar` responde; sin sondeo propio (el navegador revalida con el `ETag`).
 */
export function useControladorMenu({ slug, servicio, analitica, almacen = almacenFiltrosLocal, aLaVista = true }: OpcionesControladorMenu) {
  const cola = useMemo(() => analitica ?? analiticaDelComensal(), [analitica]);
  // Con el `slug` con que se pidió (T-4.145): la carta de otro restaurante no se pinta ni un instante bajo esta mesa, y un
  // efecto que la quitara correría después de pintarla.
  const [cargado, setCargado] = useState<{ slug: string | null; estado: EstadoMenu }>({ slug, estado: CARGANDO });
  const estado = cargado.slug === slug ? cargado.estado : CARGANDO;
  const [intento, setIntento] = useState(0);
  const [escrito, setEscrito] = useState('');
  const [filtros, setFiltros] = useState<Filtros>(() => almacen.leer());
  // La tarjeta que se abrió: el menú sigue montado bajo el detalle y, al volver, el foco regresa a ella.
  const abierta = useRef<HTMLElement | null>(null);
  const ultimaLectura = useRef(0);
  // La última lectura lograda salió sin worker: hay que repetirla en cuanto lo haya.
  const faltaCopia = useRef(false);
  // Una carga lograda deja una vista pendiente; se cuenta en cuanto el menú está a la vista (ver `aLaVista`).
  const [vistaPendiente, setVistaPendiente] = useState(false);
  // Quien espera la siguiente lectura aunque venga igual (el platillo abierto): una que no cambia nada no repinta el menú.
  const oyentes = useRef(new Set<() => void>());
  const avisarQueSeLeyo = () => oyentes.current.forEach((avisar) => avisar());
  const alLeer = useCallback((oyente: () => void) => {
    oyentes.current.add(oyente);
    return () => void oyentes.current.delete(oyente);
  }, []);

  const recibir = useCallback((de: string, menu: MenuLeido, sinCopia: boolean) => {
    ultimaLectura.current = Date.now();
    faltaCopia.current = sinCopia;
    setCargado({ slug: de, estado: { fase: 'listo', menu } });
    // Una carga lograda, un `menu_view` (cuando el menú esté a la vista): la carga abortada del doble efecto de
    // StrictMode no cuenta.
    setVistaPendiente(true);
    avisarQueSeLeyo();
  }, []);

  useEffect(() => {
    if (slug === null) return;
    const control = new AbortController();
    setCargado({ slug, estado: CARGANDO });
    const sinCopia = sinWorker();
    const salida = regresosDeLaRed();
    servicio.menu(slug, control.signal).then(
      (menu) => {
        if (!control.signal.aborted) recibir(slug, menu, sinCopia);
      },
      (error: unknown) => {
        if (!control.signal.aborted) setCargado({ slug, estado: deFallo(error, salida) });
      },
    );
    return () => control.abort();
  }, [slug, servicio, intento, recibir]);

  useEffect(() => {
    if (!vistaPendiente || !aLaVista) return;
    setVistaPendiente(false);
    cola.registrar('menu_view');
  }, [vistaPendiente, aLaVista, cola]);

  const reintentar = useCallback(() => setIntento((n) => n + 1), []);

  // AC-04.4: con el menú a la vista se vuelve a pedir, en silencio y sin otro `menu_view`. Si cambió algo
  // (un platillo agotado, uno que ya no está) se actualiza el estado conservando búsqueda, filtros y
  // posición; si la red falla se conserva lo que se ve. Si la respuesta viene de la copia, lo dice el
  // propio menú (`deCopia`) y al volver la red se pide otra vez sin esperar el minuto.
  const listo = estado.fase === 'listo';
  const deCopia = estado.fase === 'listo' && estado.menu.deCopia === true;
  const deCopiaAhora = useRef(false);
  deCopiaAhora.current = deCopia;
  useEffect(() => {
    if (!listo || slug === null) return;
    let parar = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let control: AbortController | null = null;
    let espera: ReturnType<typeof setTimeout> | undefined;

    const refrescar = async () => {
      control?.abort();
      const propio = (control = new AbortController());
      ultimaLectura.current = Date.now();
      const sinCopia = sinWorker();
      try {
        const menu = await servicio.menu(slug, propio.signal);
        if (propio.signal.aborted) return;
        faltaCopia.current = sinCopia;
        setCargado((antes) => {
          const previo = antes.estado;
          if (antes.slug !== slug || previo.fase !== 'listo') return antes;
          // Un refresco que devuelve la copia (red lenta, plazo vencido) no sustituye un menú leído de la red ni
          // enciende el aviso: se trata como un refresco fallido. Si ya se veía una copia y trae otro contenido, se
          // actualiza. Una respuesta de la red siempre sustituye (y apaga el aviso).
          if (menu.deCopia && !previo.menu.deCopia) return antes;
          return mismoMenu(previo.menu, menu) ? antes : { slug, estado: { fase: 'listo', menu } };
        });
        avisarQueSeLeyo();
      } catch {
        // Se conserva el menú que ya se ve; el siguiente turno lo intenta de nuevo.
      }
    };
    const programar = () => {
      clearTimeout(timer);
      const sigue = deCopiaAhora.current && navigator.onLine ? INTERVALO_COPIA_MS : INTERVALO_MENU_MS;
      if (!parar) timer = setTimeout(turno, sigue);
    };
    function turno() {
      if (parar || document.hidden) return; // la pestaña al volver retoma el reloj
      void refrescar();
      programar();
    }
    const alVolverLaPestana = () => {
      if (document.hidden) return;
      if (Date.now() - ultimaLectura.current >= ESPERA_MINIMA_MENU_MS) void refrescar();
      programar();
    };
    // `online` puede parpadear (una red que cae y vuelve): no más de una lectura cada `ESPERA_MINIMA_MENU_MS`. Si hubo una
    // hace poco se programa una para cuando acabe la espera (no se pierde), y los eventos que llegan mientras tanto
    // se juntan en ella. Con la página oculta no se lee, que volver a la pestaña ya lee. La espera sí se
    // programa: quien vuelve antes de que acabe no llega a los 5 s y, sin ella, se quedaría sin esa lectura.
    const alVolverLaRed = () => {
      const falta = ESPERA_MINIMA_MENU_MS - (Date.now() - ultimaLectura.current);
      if (falta <= 0) {
        clearTimeout(espera);
        espera = undefined;
        if (document.hidden) return;
        void refrescar();
        programar();
      } else if (espera === undefined) {
        espera = setTimeout(() => {
          espera = undefined;
          if (parar || document.hidden) return;
          void refrescar();
          programar();
        }, falta);
      }
    };
    // El worker tomó la página y lo que se ve se pidió sin él: una vez más, sin espera mínima.
    const alTomarControl = () => {
      if (!faltaCopia.current) return;
      void refrescar();
      programar();
    };
    // Primera visita: el worker toma la página cuando termina de instalarse. Se pide el menú una vez más para que la
    // copia quede guardada ahora y no al siguiente turno.
    const contenedor = typeof navigator === 'undefined' ? undefined : navigator.serviceWorker;
    contenedor?.addEventListener?.('controllerchange', alTomarControl);
    document.addEventListener('visibilitychange', alVolverLaPestana);
    window.addEventListener('online', alVolverLaRed);
    programar();
    // El aviso pudo llegar mientras el primer menú seguía en camino, cuando aún no había quien lo escuchara.
    if (!sinWorker()) alTomarControl();
    return () => {
      parar = true;
      clearTimeout(timer);
      clearTimeout(espera);
      control?.abort();
      document.removeEventListener('visibilitychange', alVolverLaPestana);
      window.removeEventListener('online', alVolverLaRed);
      contenedor?.removeEventListener?.('controllerchange', alTomarControl);
    };
  }, [listo, slug, servicio]);

  // T-4.105: «lo intentamos de nuevo en cuanto vuelva» tiene que ser cierto, llegue o no un `online`.
  useReintentoSolo({
    fallo: slug !== null && estado.fase === 'error' && estado.pasajero ? estado : null,
    pedir: async (signal) => {
      const sinCopia = sinWorker();
      return { de: slug!, menu: await servicio.menu(slug!, signal), sinCopia };
    },
    alLlegar: ({ de, menu, sinCopia }) => recibir(de, menu, sinCopia),
    alRendirse: (error) => setCargado({ slug, estado: deFallo(error) }),
  });

  // Analítica: sin texto libre. Sólo «hubo una búsqueda» (asentada) y «hubo un filtro».
  const consulta = consultaEfectiva(escrito);
  useEffect(() => {
    if (!consulta) return;
    const t = setTimeout(() => cola.registrar('search'), ESPERA_BUSQUEDA_MS);
    return () => clearTimeout(t);
  }, [consulta, cola]);

  const aplicarFiltros = useCallback(
    (nuevos: Filtros) => {
      if (mismosFiltros(nuevos, filtros)) return;
      setFiltros(nuevos);
      almacen.guardar(nuevos);
      cola.registrar('filter');
    },
    [filtros, almacen, cola],
  );

  const limpiarTodo = useCallback(() => {
    setEscrito('');
    if (hayFiltros(filtros)) {
      setFiltros(FILTROS_VACIOS);
      almacen.guardar(FILTROS_VACIOS);
    }
  }, [filtros, almacen]);

  // Aquí y no en la lista: el platillo abierto dice lo mismo que su tarjeta.
  const { alergenosOpciones, descartados, porPreguntar } = usePorPreguntar(estado.fase === 'listo' ? estado.menu : null, filtros);

  const recordarTarjeta = useCallback((id: string) => {
    abierta.current = tarjetaAbierta(id);
  }, []);
  const devolverFoco = useCallback(() => {
    const tarjeta = abierta.current;
    abierta.current = null;
    // El foco va al botón de la tarjeta; la tarjeta misma no se enfoca.
    if (tarjeta?.isConnected) (tarjeta.querySelector('button') ?? tarjeta).focus({ preventScroll: true });
  }, []);

  // T-4.57: la cuenta que cerró el personal se abre sobre el menú. La búsqueda y la hoja de filtros se cierran (los
  // filtros guardados se quedan) y la tarjeta que se abrió ya no recibe el foco al quitarse el detalle.
  const [cierres, setCierres] = useState(0);
  const quitarLoDeEncima = useCallback(() => {
    setEscrito('');
    abierta.current = null;
    setCierres((n) => n + 1);
  }, []);

  return { estado, reintentar, alLeer, recordarTarjeta, devolverFoco, escrito, setEscrito, consulta, filtros, aplicarFiltros, limpiarTodo, alergenosOpciones, descartados, porPreguntar, cierres, quitarLoDeEncima };
}

export type ControladorMenu = ReturnType<typeof useControladorMenu>;
