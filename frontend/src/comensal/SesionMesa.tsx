import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Navigate, Outlet, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';

import { Boton, Celebracion } from '../compartido/componentes';
import { analiticaDelComensal, type Analitica } from './analitica/cola';
import { almacenArmadoLocal, type AlmacenArmado } from './armado/almacenArmado';
import { crearServicioArmado, ordenParaSubir } from './armado/servicioArmado';
import { avisoUnico, useSinRed } from './entrada/AvisoConexion';
import { SE_DICEN_EN_LA_HOJA, type ResultadoCambio } from './entrada/cambio';
import { AvisoCambioDeMesa, frasesDelCambio, usePorDecir, useSinToquesTrasCambiar } from './entrada/CambioDeMesa';
import type { ClaseError } from './entrada/errores';
import { espejoLocal, marcaDeMesa, type Espejo } from './entrada/espejo';
import { conLaMesaQueSeVe, DE_LA_CUENTA, DE_LA_ORDEN, loQueNoSalio } from './entrada/mesaQueSeVe';
import { PantallaError } from './entrada/PantallaError';
import { CLASES_CON_MENU, pantallaSinMesa, servicioEntradaReal, slugDeConsulta, VistaEntrada, type AccionesOtraMesa } from './entrada/PantallaEntrada';
import type { EntrarRespuesta, ServicioEntrada } from './entrada/servicio';
import { useEntrada, type ComoUnirse, type PaseInicial, type PasoDeMesa, type ResultadoUnirse } from './entrada/useEntrada';
import { AvisoNoSubieron } from './llave/AvisoNoSubieron';
import { AvisosDeLaMesa } from './llave/AvisosDeLaMesa';
import { Campana } from './llamar/Campana';
import { HojaCampana } from './llamar/HojaCampana';
import { HojaAgregar } from './llave/HojaAgregar';
import { HojaUnirme, MENSAJES_UNIRSE } from './llave/HojaUnirme';
import { HojaAjustes } from './cuenta/HojaAjustes';
import { AvisoYaPasoEnElMenu } from './cuenta/CuentasEnLaMesa';
import { PaginaCuenta } from './cuenta/PaginaCuenta';
import { almacenPropinaLocal, type AlmacenPropina } from './cuenta/propina';
import { servicioCuentaReal, type ServicioCuenta } from './cuenta/servicioCuenta';
import type { AlmacenCierre } from './cuenta/almacenCierre';
import { useCierreDelPersonal } from './cuenta/useCierreDelPersonal';
import { useCuenta } from './cuenta/useCuenta';
import { useTomarCuenta } from './cuenta/useTomarCuenta';
import { perdioElFoco } from './mesa/foco';
import { MiMesa, MiOrdenSinMesa } from './mesa/MiMesa';
import { usePaginas, type Paginas } from './mesa/usePaginas';
import { BarraDeAbajo } from './menu/BarraDeAbajo';
import { useDelMenu, type DelMenu } from './menu/delMenu';
import type { AlmacenFiltros } from './menu/filtros';
import { MenuVista, type PropsMenuVista } from './menu/Menu';
import { servicioMenuReal, type ServicioMenu } from './menu/servicioMenu';
import { useControladorMenu, type ControladorMenu } from './menu/useControladorMenu';
import { almacenOrdenLocal, type AlmacenOrden } from './orden/almacenOrden';
import { servicioOrdenReal, type MiOrden, type ServicioOrden } from './orden/servicioOrden';
import { textoDeAviso } from './orden/textos';
import { useOrden } from './orden/useOrden';
import { HojaAvisoTardio, TarjetaAvisoTardio } from './textos/AvisoTardio';
import { usePedirTextos } from './textos/servicioTextos';
import { useEstadoTextos, useTextosDelComensal } from './textos/textosDelComensal';
import estilosCapa from './platillo/Platillo.module.css';
import { CapaPlatillo, EsqueletoPlatillo, PlatilloNoExiste, PlatilloVista } from './platillo/Platillo';
import { servicioPlatilloReal, type ServicioPlatillo } from './platillo/servicioPlatillo';

/**
 * Fallos de la entrada que **no** quitan la copia del menú: sólo una respuesta definitiva del servidor la sustituye por su
 * pantalla. El ADR-016, punto 3, lo dice de la respuesta del menú; aquí se aplica la misma idea a la entrada (T-4.36). Sin red,
 * un 429 y lo genérico (5xx, un 200 ilegible del portal del wifi) se vuelven a preguntar.
 */
const CONSERVAN_LA_COPIA: readonly ClaseError[] = ['sin_conexion', 'limite', 'generico'];
/** Lo que al unirse sin cifras no dice que haga falta una llave: se queda en la misma hoja y se vuelve a tocar. */
const PUEDE_REPETIRSE: readonly string[] = ['ocupado', 'sin_conexion', 'limite', 'generico'];
/** Sin mesa no hay orden donde guardar: se dice por qué en vez de perder el platillo diciendo «Agregado». */
function porQueNoSeAgrega(clase: ClaseError): string {
  if (clase === 'llena') return 'Esta mesa ya está completa. Pide al mesero que te ayude a sumarte.';
  if (clase === 'mesa_cerrando') return 'Esta mesa está cerrando su cuenta y no se puede agregar. Habla con tu mesero.';
  if (clase === 'sin_conexion') return 'Sin conexión. Podrás agregarlo cuando vuelva la red.';
  return 'Estamos teniendo un problema. Podrás agregarlo cuando respondamos.';
}

export interface PropsSesionMesa {
  /** El código del QR de la mesa; `null` en `/m/mesa`, que vuelve a su mesa con el pase y no necesita ninguno (A5). */
  codigo: string | null;
  /** Sólo con `codigo = null`: lo que ya se sabe de la mesa al llegar (una entrada recién hecha o el restaurante de «Seguir»). */
  pase?: PaseInicial;
  /** Platillos armados antes de unirse que no subieron (de `/m/llave`): se dicen una vez. */
  noSubieron?: string[];
  /** Lo que trae la navegación es de otra mesa, o no se sabe: nada de ahí se dice. */
  historialAjeno?: boolean;
  /** Lo que se arma antes de unirse (AC-42.1): sólo en el teléfono. */
  almacenArmado?: AlmacenArmado;
  /** Pruebas y capturas inyectan los servicios simulados. */
  servicio?: ServicioEntrada;
  servicioMenu?: ServicioMenu;
  servicioPlatillo?: ServicioPlatillo;
  servicioOrden?: ServicioOrden;
  servicioCuenta?: ServicioCuenta;
  /** La propina por defecto del comensal: sólo en su teléfono (`carta:propina:v1`). */
  almacenPropina?: AlmacenPropina;
  almacenOrden?: AlmacenOrden;
  /** La marca de «ya vi que me cerraron la cuenta» (`carta:cierre:v1`): sólo en su teléfono. */
  almacenCierre?: AlmacenCierre;
  analitica?: Analitica;
  almacenFiltros?: AlmacenFiltros;
  espejo?: Espejo;
  /** «Seguir en la mesa N» de la pantalla «ya estás en otra mesa» (A5): por omisión navega a `/m/mesa`, que la lee con el pase. */
  irAMesa?: (restaurante: { nombre: string; slug: string } | null) => void;
}

/**
 * La mesa de esta pestaña. En `/m/mesa` la mesa es la de la cookie, y una pestaña vieja puede traer en su historial la entrada
 * de otra (de otro día y de otro restaurante): se pinta mientras no se sabe más y, en cuanto el servidor dice cuál es
 * (T-4.145), **se monta todo otra vez** con la suya. Así la orden que se armaba, las hojas abiertas, la cuenta, el canal y la
 * carta de la otra se van juntos, y no hay que acordarse de limpiar cada cosa.
 */
export function SesionMesa(props: PropsSesionMesa) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [cuenta] = useState<PasoDeMesa['cuenta']>(() => ({ horas: [] }));
  const [pasada, setPasada] = useState<{ n: number; pase: PaseInicial } | null>(null);
  const cambio = usePorDecir();
  if (props.codigo !== null) return <MesaMontada {...props} cambio={cambio} />;
  const pasar = (entrada: EntrarRespuesta) => {
    setPasada((antes) => ({ n: (antes?.n ?? 0) + 1, pase: { entrada } }));
    // Lo que traía el historial era de la otra mesa: sin quitarlo, al recargar se volvería a pintar. Un platillo suyo no está en
    // esta carta, y «Mi mesa» o «Mi cuenta» abiertas eran las de la otra: queda el menú, en el mismo lugar del historial (volver
    // atrás llevaría a la página que sí trae lo de la otra).
    navigate(/^\/m\/mesa\/(platillo|orden|cuenta)(\/|$)/i.test(pathname) ? '/m/mesa/menu' : pathname, { replace: true, state: null });
  };
  return <MesaMontada key={pasada?.n ?? 0} {...props} {...(pasada ? { pase: pasada.pase, noSubieron: undefined, historialAjeno: true, trasPasar: true } : {})} paso={{ cuenta, pasar }} cambio={cambio} />;
}

interface PropsMesaMontada extends PropsSesionMesa {
  paso?: PasoDeMesa;
  /** Se montó al pasar de otra mesa: lo que traía la navegación era de aquélla. */
  trasPasar?: boolean;
  /** Lo que se tocó en una mesa que ya no era la del pase, por decir en la de ahora (AC-34.7). */
  cambio: ReturnType<typeof usePorDecir>;
}

/**
 * La sesión del comensal en esta pestaña. Por encima de las rutas viven **una sola vez** `useEntrada` (el
 * sondeo de la mesa sigue vivo al pasar de la bienvenida al menú y no se crea otro comensal) y el
 * controlador del menú (datos, búsqueda y filtros: volver de «Mi mesa» o del detalle muestra la misma
 * lista, sin esqueleto y sin otro `menu_view`). El menú se pide en cuanto `entrar` responde. Toda ruta
 * cuelga de `/m/<codigo>/…`.
 */
function MesaMontada({ codigo, pase, paso, cambio, trasPasar = false, historialAjeno = false, noSubieron: noSubieronInicial, almacenArmado = almacenArmadoLocal, servicio = servicioEntradaReal, servicioMenu = servicioMenuReal, servicioPlatillo = servicioPlatilloReal, servicioOrden = servicioOrdenReal, servicioCuenta = servicioCuentaReal, almacenPropina = almacenPropinaLocal, almacenOrden = almacenOrdenLocal, almacenCierre, analitica, almacenFiltros, espejo = espejoLocal, irAMesa }: PropsMesaMontada) {
  const entrada = useEntrada(codigo, servicio, espejo, pase, paso, {
    alCambiarDeMesa: cambio.decir,
    // `/m/<código>` no se monta otra vez: lo que hubiera encima era de la mesa que se quita.
    alPreguntar: () => {
      paginas.quitar();
      setCampanaAbierta(false);
      setAgregarAbierta(false);
      setAjustesAbiertos(false);
      setUnirmeAbierta(false);
      setAvisoAbierto(false);
      menu.quitarLoDeEncima();
    },
    alOlvidarOrden: (sesion) => almacenOrden.borrar(sesion),
    alOlvidarMesa: (mesa) => almacenArmado.olvidarMesa(mesa),
  });
  const navigate = useNavigate();
  const { vista } = entrada;
  /** `/m/<codigo>` o, con el pase, `/m/mesa`: toda ruta de la mesa cuelga de aquí. */
  const base = codigo === null ? '/m/mesa' : `/m/${codigo}`;
  const paginas = usePaginas(base);
  const ordenAbierta = paginas.capa === 'orden';
  const cuentaAbierta = paginas.capa === 'cuenta';
  const [unirmeAbierta, setUnirmeAbierta] = useState(false);
  /** Mientras «Unirme» viaja, lo armado ya salió: un «+» de entonces se quedaría fuera sin decirlo (AC-50.4). */
  const [uniendose, setUniendose] = useState(false);
  /** «Agregar» del platillo abierto, tocado mientras tanto: espera y agrega donde haya quedado la persona. */
  const alTerminarDeUnirse = useRef<(() => void)[]>([]);
  const agregarAhora = useRef<(id: string, cantidad: number) => Promise<boolean>>(() => Promise.resolve(false));
  useEffect(() => {
    if (!uniendose) alTerminarDeUnirse.current.splice(0).forEach((seguir) => seguir());
  }, [uniendose]);
  const [avisoUnirme, setAvisoUnirme] = useState<string | null>(null);
  /** La hoja sin casillas: la entrada sin código, con los textos publicados (AC-49.8). */
  const [unirmeSinCifras, setUnirmeSinCifras] = useState(false);
  const [agregarAbierta, setAgregarAbierta] = useState(false);
  const [noSubieron, setNoSubieron] = useState<string[]>(noSubieronInicial ?? []);
  /** Lo que `/m/llave` no mandó porque su nota no cabe: llega con la navegación; mal formado se ignora. */
  const ubicacion = useLocation();
  const [notaLarga, setNotaLarga] = useState<string[]>(() => {
    const v = historialAjeno ? null : (ubicacion.state as { notaLarga?: unknown } | null)?.notaLarga;
    return Array.isArray(v) && v.every((x): x is string => typeof x === 'string') ? v : [];
  });
  const cerrarLoQueNoSubio = () => {
    setNoSubieron([]);
    setNotaLarga([]);
    // Llegaron con la navegación y el historial los conserva: sin quitarlos, al recargar se volverían a decir.
    const estado = ubicacion.state as Record<string, unknown> | null;
    if (!estado || !('noSubieron' in estado || 'notaLarga' in estado)) return;
    const { noSubieron: _subidos, notaLarga: _largas, ...demas } = estado;
    navigate(ubicacion, { replace: true, state: demas });
  };
  /** La nota que no cabe y que «Mi orden» debe enfocar al abrirse (AC-10.1). */
  const [enfocarNota, setEnfocarNota] = useState<{ itemId: string; n: number } | null>(null);
  const irALaNota = (itemId: string) => {
    setEnfocarNota((antes) => ({ itemId, n: (antes?.n ?? 0) + 1 }));
    paginas.abrir('orden');
  };
  const irAMesaPase = irAMesa ?? ((restaurante: { nombre: string; slug: string } | null) => navigate('/m/mesa', { state: { restaurante } }));
  const memoriaBarra = useRef<unknown>(undefined);
  /** La cantidad elegida en cada platillo abierto, por su entrada en el historial: de «Ver mi orden» se vuelve a ella. */
  const cantidades = useRef(new Map<string, number>());
  const [campanaAbierta, setCampanaAbierta] = useState(false);
  const [ajustesAbiertos, setAjustesAbiertos] = useState(false);
  const mesaCerrada = vista.fase === 'error' && !vista.eraOtra && (vista.clase === 'cerrada' || vista.clase === 'mesa_invalida' || vista.clase === 'fuera_de_la_mesa' || vista.clase === 'salio');
  // Lo guardado de una mesa que se cerró con la app cerrada (notas libres): lo vencido se va al abrir; lo de esta misma mesa,
  // cuando el servidor dice que ya no está en ella (`useEntrada`). La de otra mesa espera a vencer.
  useEffect(() => {
    almacenOrden.purgarVencidas();
  }, [almacenOrden]);
  // La orden vive por encima de las rutas: el estado de la mesa le llega por el canal de `useEntrada`, sin sondeo propio.
  const sesionId = vista.fase === 'lista' ? vista.sesion.id : null;
  // Toda escritura dice la mesa que se ve, y la del toque es la que viaja (AC-34.7).
  const { enDuda, mesaCambio } = entrada;
  const ordenDeLaMesa = useMemo(() => conLaMesaQueSeVe(servicioOrden, DE_LA_ORDEN, sesionId, enDuda, mesaCambio), [servicioOrden, sesionId, enDuda, mesaCambio]);
  const cuentaDeLaMesa = useMemo(() => conLaMesaQueSeVe(servicioCuenta, DE_LA_CUENTA, sesionId, enDuda, mesaCambio), [servicioCuenta, sesionId, enDuda, mesaCambio]);
  const orden = useOrden({
    sesionId,
    estado: vista.fase === 'lista' ? vista.estado : null,
    desfaseMs: vista.fase === 'lista' ? vista.desfaseMs : null,
    servicio: ordenDeLaMesa,
    almacen: almacenOrden,
    alCerrarse: entrada.cerrarMesa,
    alSalirDeLaMesa: entrada.fueraDeLaMesa,
    mesaCerrada,
    escrituras: entrada.escrituras,
    releer: entrada.releer,
    alQuedarSinSalir: (espera) => sesionId !== null && mesaCambio(loQueNoSalio(sesionId, enDuda, espera)),
  });
  // Mi cuenta (T-3.15): se lee con su página abierta o con la cuenta ya cerrada; la mesa avisa por el canal, sin sondeo propio.
  const cuenta = useCuenta({
    estado: vista.fase === 'lista' ? vista.estado : null,
    servicio: cuentaDeLaMesa,
    activa: cuentaAbierta,
    // La campana ofrece cerrar la cuenta con lo que ya salió: abierta, se lee como con las rondas a la vista (AC-50.20).
    ordenALaVista: ordenAbierta || campanaAbierta,
    alCerrarse: entrada.cerrarMesa,
    alSalirDeLaMesa: entrada.fueraDeLaMesa,
  });
  // «Yo pago la de Ana» (T-4.53): por encima de las páginas, para que cerrar una no pierda un pago sin respuesta.
  const tomar = useTomarCuenta({
    estado: vista.fase === 'lista' ? vista.estado : null,
    enLaMesa: vista.fase === 'lista',
    tomar: cuenta.tomar,
    releerCuenta: cuenta.refrescar,
    vigilar: cuenta.vigilar,
    partidas: cuenta.cuenta?.partidas,
    ocupado: cuenta.ocupado,
    releer: entrada.releer,
    miCuenta: cuenta.miCuenta,
  });
  const ruta = ubicacion.pathname;
  // `menu_view` sólo con la pantalla del menú a la vista: ni la bienvenida ni el detalle de un platillo cuentan.
  const menuALaVista = ruta.replace(/\/+$/, '') === `${base}/menu`;
  // La entrada puede fallar sin que el servidor haya dicho nada definitivo (sin red no hay ni cookie ni `slug` que
  // esperar). Si el teléfono recuerda que este mismo código fue de ese restaurante (se unió: el espejo; sólo escaneó: lo
  // armado), el menú se pide igual: el service worker lo sirve de su copia. De la mesa sólo se compara su huella.
  // En `/m/mesa` no hay código (entró con el QR del mesero): lo dice sólo el espejo, nunca el historial (T-4.156).
  const sinRespuesta = vista.fase === 'error' && !entrada.sinCopia && CONSERVAN_LA_COPIA.includes(vista.clase);
  const slugGuardado = useMemo(() => {
    if (!sinRespuesta) return null;
    const huella = espejo.leer();
    if (codigo === null) return huella?.slug ?? null;
    const marca = marcaDeMesa(codigo);
    return huella?.slug && huella.mesa === marca ? huella.slug : almacenArmado.slugVisto(marca);
  }, [sinRespuesta, espejo, almacenArmado, codigo]);
  // Al reintentar `entrar` la vista pasa un instante por «cargando»: la copia sigue a la vista, con su último fallo, hasta
  // que haya respuesta (sin esqueleto ni parpadeo). Una ref basta: sólo se lee al pintar.
  const copiaActiva = useRef<{ slug: string; clase: ClaseError } | null>(null);
  if (vista.fase === 'error') copiaActiva.current = slugGuardado === null ? null : { slug: slugGuardado, clase: vista.clase };
  else if (vista.fase !== 'cargando') copiaActiva.current = null;
  const copia = copiaActiva.current;
  const slugCopia = copia?.slug ?? null;
  // Con la copia a la vista el navegador puede decir que hay red (un fallo suelto, el servidor con problemas) y no llegará
  // ningún `online`: la entrada se sigue pidiendo sola (`useEntrada`, T-4.106), y con la copia también lo genérico.
  const hayCopia = slugCopia !== null;
  const { ponerCopiaALaVista } = entrada;
  useEffect(() => {
    ponerCopiaALaVista(hayCopia);
  }, [hayCopia, ponerCopiaALaVista]);
  // Sin mesa pero con menú a la vista: la mesa que se escaneó (AC-42.1) o un rechazo que deja verlo (cerrando su cuenta, llena).
  const slugSinMesa = slugDeConsulta(entrada) ?? slugCopia;
  const slugDelMenu = vista.fase === 'lista' ? vista.sesion.restaurante.slug : slugSinMesa;
  // Sólo quien ya es comensal manda su analítica; lo de quien mira espera a que se una (T-4.69).
  const enLaMesa = vista.fase === 'lista';
  // «Mis ajustes» se abre en la mesa o desde el pie del menú (AC-48.9). Si las dos cosas dejan de estar (salió, la mesa
  // se cerró), la hoja no vuelve sola después.
  const hayAjustes = enLaMesa || slugSinMesa !== null;
  if (ajustesAbiertos && !hayAjustes) setAjustesAbiertos(false);
  useEffect(() => {
    (analitica ?? analiticaDelComensal()).situar(slugDelMenu, enLaMesa, sesionId ?? undefined);
  }, [analitica, slugDelMenu, enLaMesa, sesionId]);
  const menu = useControladorMenu({
    slug: slugDelMenu,
    servicio: servicioMenu,
    analitica,
    almacen: almacenFiltros,
    aLaVista: menuALaVista,
  });

  // La entrada se recupera y el menú de la copia falló (no había copia del worker): se pide una vez más, ya con mesa.
  const conMesa = vista.fase === 'lista' || vista.fase === 'viendo';
  const veniaDeCopia = useRef(false);
  if (hayCopia) veniaDeCopia.current = true;
  const faseDelMenu = menu.estado.fase;
  // Los textos legales, después de pintar el menú, que no los espera (o de que se sepa que aquí no hay menú que pintar).
  usePedirTextos(faseDelMenu !== 'cargando' || vista.fase === 'error');
  const textos = useTextosDelComensal();
  const { publicados, aviso: avisoDeDatos } = useEstadoTextos();
  const { reintentar: pedirElMenu } = menu;
  useEffect(() => {
    if (!conMesa || !veniaDeCopia.current || faseDelMenu === 'cargando') return;
    veniaDeCopia.current = false;
    if (faseDelMenu === 'error') pedirElMenu();
  }, [conMesa, faseDelMenu, pedirElMenu]);

  const delMenu = useDelMenu(menu);
  // Antes de unirse (AC-42.1): lo que se arma vive sólo en este teléfono, con la misma orden de siempre y un servicio local.
  const slugViendo = vista.fase === 'viendo' ? vista.mesa.restaurante.slug : null;
  const menuListo = menu.estado.fase === 'listo' ? menu.estado.menu : null;
  const menuRef = useRef(menuListo);
  menuRef.current = menuListo;
  useEffect(() => {
    // Desde cuándo mira el menú este teléfono (AC-42.24): se anota la primera vez que lo ve, con la huella de la mesa.
    if (slugViendo) almacenArmado.marcarVisto(slugViendo, codigo === null ? undefined : marcaDeMesa(codigo));
  }, [slugViendo, almacenArmado, codigo]);
  // Lo que el servidor niega se olvida: un código que ya no vale (regenerado, mesa de baja) deja de enseñar la copia;
  // una mesa cerrada o un lugar que ya no es nuestro no dejan recuerdo, como el espejo (AC-28.2, AC-34.4).
  // Sólo la huella propia: la del código de la ruta o, en `/m/mesa`, la del espejo (leída al llegar, antes de que la
  // entrada lo reescriba) si es de esta misma sesión. Si no se sabe cuál es, no se borra nada: otra pestaña puede acabar de
  // escanear otra mesa.
  const rechazo = vista.fase === 'error' ? vista.clase : null;
  const eraOtra = vista.fase === 'error' && vista.eraOtra === true;
  const [alLlegar] = useState(() => (codigo === null ? espejo.leer() : null));
  const sesionVista = useRef<string | null>(null);
  if (vista.fase === 'lista') sesionVista.current = vista.sesion.id;
  useEffect(() => {
    if (eraOtra) return;
    if (rechazo !== 'mesa_invalida' && rechazo !== 'cerrada' && rechazo !== 'fuera_de_la_mesa' && rechazo !== 'salio') return;
    const propia = codigo !== null ? marcaDeMesa(codigo) : alLlegar?.sesion === sesionVista.current ? alLlegar?.mesa : undefined;
    if (propia) almacenArmado.olvidarMesa(propia);
  }, [rechazo, eraOtra, codigo, alLlegar, almacenArmado]);
  const servicioArmado = useMemo(() => crearServicioArmado({ slug: slugViendo ?? '', menu: () => menuRef.current, almacen: almacenArmado }), [slugViendo, almacenArmado]);
  const armado = useOrden({ sesionId: slugViendo, estado: null, servicio: servicioArmado, almacen: almacenArmado });
  const controladorActivo = vista.fase === 'lista' ? orden : armado;
  /** Fuera de la mesa y sin estar viéndola (copia, mesa llena o cerrando) no hay dónde guardar lo que se agrega. */
  const noSeAgrega = conMesa ? null : porQueNoSeAgrega(vista.fase === 'error' ? vista.clase : (copia?.clase ?? 'generico'));

  agregarAhora.current = (id, cantidad) => (noSeAgrega !== null ? Promise.resolve(false) : controladorActivo.agregar(id, cantidad));

  /** Ya es comensal de esta mesa: lo armado subió (y lo que no, se dice con su nombre) y las hojas de antes de unirse se cierran. */
  const yaEnLaMesa = (armadoAntes: MiOrden | null, noSubieronIds: string[]) => {
    setNoSubieron(noSubieronIds.map((id) => armadoAntes?.items.find((i) => i.platillo_id === id)?.nombre).filter((n): n is string => Boolean(n)));
    almacenArmado.limpiar();
    setUnirmeAbierta(false);
    if (paginas.enPagina) paginas.volver();
  };
  /**
   * Unirse con lo armado y los minutos que miró el menú (AC-42.6, AC-42.24); lo que no subió se dice con su nombre. Lo escrito
   * sin guardar sube (AC-10.3). Desde aquí nunca va una nota que no cabe: `alUnirme` se detiene antes en su campo.
   */
  const unirse = async (como: ComoUnirse): Promise<ResultadoUnirse> => {
    const armadoAhora = armado.orden;
    setUniendose(true);
    try {
      const r = await entrada.unirse(como, { orden: ordenParaSubir(armadoAhora, armado.notas), minutosMenu: almacenArmado.minutosVistos() });
      if (r.ok) yaEnLaMesa(armadoAhora, r.noSubieron);
      return r;
    } finally {
      setUniendose(false);
    }
  };
  /** Lo mismo al cambiarse de mesa (AC-34.6): desde «ya estás en la mesa N» no se está viendo el menú, así que lo armado se lee del teléfono. */
  const alCambiarse = async (hacer: () => Promise<ResultadoCambio>): Promise<ResultadoCambio> => {
    const armadoAhora = almacenArmado.leerCualquiera();
    const r = await hacer();
    if (r.ok) yaEnLaMesa(armadoAhora, r.noSubieron);
    // Ya no está en la mesa de antes y ésta no lo aceptó: se le dice por qué, no se le deja en el menú como si nada.
    else if (r.motivo === 'otra_pantalla') {
      if (SE_DICEN_EN_LA_HOJA.includes(r.clase)) {
        setAvisoUnirme((MENSAJES_UNIRSE as Record<string, string>)[r.clase] ?? null);
        abrirUnirme();
      } else if (CLASES_CON_MENU.includes(r.clase)) {
        // Llena o cerrando su cuenta dejan ver el menú, que taparía el motivo. Los demás ya se leen aquí: navegar montaría dos
        // veces la misma pantalla, y el lector la diría dos veces.
        navigate(base, { replace: true });
      }
    }
    return r;
  };
  /** «Ver mi mesa» sin saber si se cambió: si ya está en ésta, lo armado subió con el cambio. */
  const verMiMesa = async () => {
    const armadoAhora = almacenArmado.leerCualquiera();
    const r = await entrada.verMiMesa();
    if (r.donde === 'esta') yaEnLaMesa(armadoAhora, r.respuesta.no_subieron ?? []);
    else if (r.donde === 'ninguna') setUnirmeAbierta(false); // vuelve al menú, no a las casillas que dejó abiertas
    return r;
  };
  /** «Unirme»: en la variante cómoda se intenta sin llave y, si ya no se puede, se piden las cifras; en la segura, siempre cifras. */
  const alUnirme = async () => {
    // Un segundo toque mientras «Unirme» viaja no hace nada: contesta el primero.
    if (vista.fase !== 'viendo' || uniendose) return;
    // Con un campo que corregir a la vista no se sigue: se va a él.
    const larga = armado.notaQueNoCabe();
    if (larga !== null) return irALaNota(larga);
    // Unirse se hace desde el menú: si «Mi mesa» ocupara el lugar de esta página, «Confirmar mi orden» quedaría bajo el dedo.
    if (paginas.enPagina) paginas.volver();
    if (vista.mesa.variante === 'comoda' && textos.leer().publicados === null) {
      const r = await unirse({});
      if (!r.ok) {
        setAvisoUnirme(r.motivo === 'llave_necesaria' || r.motivo === 'ocupado' ? MENSAJES_UNIRSE.llave_necesaria : MENSAJES_UNIRSE[r.motivo]);
        abrirUnirme();
      }
      return;
    }
    setAvisoUnirme(null);
    // Publicados, antes de unirse se leen los renglones: la misma hoja, sin casillas (AC-49.8).
    abrirUnirme(vista.mesa.variante === 'comoda');
  };
  const abrirUnirme = (sinCifras = false) => {
    setUnirmeSinCifras(sinCifras);
    setUnirmeAbierta(true);
  };
  /** Desde la hoja sin casillas. Si ya no se puede sin llave, la misma hoja pide las cifras y dice por qué. */
  const unirseSinCifras = async (): Promise<ResultadoUnirse> => {
    const r = await unirse({});
    if (r.ok || PUEDE_REPETIRSE.includes(r.motivo)) return r;
    setAvisoUnirme(MENSAJES_UNIRSE[r.motivo as keyof typeof MENSAJES_UNIRSE]);
    setUnirmeSinCifras(false);
    return { ok: false, motivo: 'ocupado' }; // ya se dijo arriba: la hoja no lo repite
  };
  /** Con las cifras de la llave y el código de la mesa que se escaneó (AC-42.6). */
  const unirseConCifras = (cifras: string) => {
    setAvisoUnirme(null); // lo que explicaba por qué se pidieron ya no viene al caso: manda la respuesta a estas cifras
    return unirse({ cifras });
  };
  // Con una API de antes, `/m/mesa` leída sólo con el pase (recarga, otra pestaña) no trae el nombre ni el logo del
  // restaurante: los pone el menú, que ya se pide. No se guarda nada más en el teléfono.
  const entradaConMarca =
    vista.fase === 'lista' && !vista.sesion.restaurante.nombre && menuListo
      ? { ...entrada, vista: { ...vista, sesion: { ...vista.sesion, restaurante: { ...vista.sesion.restaurante, nombre: menuListo.restaurante.nombre, logo_url: menuListo.restaurante.logo_url } } } }
      : entrada;
  const otraMesa: AccionesOtraMesa = {
    servicioOrden,
    irAMesa: irAMesaPase,
    cambio: { cambiarse: (signal) => alCambiarse(() => entrada.cambio.cambiarse(signal)) },
    verMiMesa,
    // Vuelve a ver la mesa que se escaneó, con las casillas ya abiertas.
    onOtroCodigo: () => {
      setAvisoUnirme(null);
      abrirUnirme();
      void entrada.reintentar();
    },
    analitica,
    noSeHizo: cambio.porDecir?.noSeHizo === true,
    callarNoSeHizo: cambio.callar,
  };

  // AC-34.7: lo que se tocó en la mesa de antes, dicho en la de ahora. Lo que el servidor ya dio por acabado lo cuenta su pantalla.
  const frases = frasesDelCambio(cambio.porDecir, vista);
  const hayCambioQueDecir = frases.length > 0;
  const { callar, porDecir } = cambio;
  // Con la mesa ya a la vista y sin nada que decir se olvida: quedándose, callaría lo del siguiente cambio.
  const nadaQueDecir = conMesa ? !hayCambioQueDecir : rechazo === 'ya_en_otra_mesa' && porDecir?.noSeHizo === false;
  const seAcabo = rechazo === 'mesa_invalida' || rechazo === 'cerrada' || rechazo === 'fuera_de_la_mesa' || rechazo === 'salio' || rechazo === 'sin_pase';
  useEffect(() => {
    if (porDecir !== null && (seAcabo || nadaQueDecir)) callar();
  }, [porDecir, seAcabo, nadaQueDecir, callar]);
  useSinToquesTrasCambiar(trasPasar || entrada.contestadas > 0 || cambio.leidos > 0 ? `${entrada.contestadas}:${cambio.leidos}` : null);

  // Otra carta empieza por arriba, no a la altura a la que se había quedado la de la otra mesa.
  useEffect(() => {
    if (trasPasar) window.scrollTo?.(0, 0);
  }, [trasPasar]);

  // Al volver del detalle el menú se coloca solo donde estaba: el navegador no debe adelantarse.
  useEffect(() => {
    if (!('scrollRestoration' in window.history)) return;
    const antes = window.history.scrollRestoration;
    window.history.scrollRestoration = 'manual';
    return () => {
      window.history.scrollRestoration = antes;
    };
  }, []);

  // Un solo aviso a la vez: la copia guardada, la falta de red o el último sondeo fallido de la mesa.
  const sinRed = useSinRed();
  const sondeo = vista.fase === 'lista' ? vista.aviso : null;
  const deCopia = menu.estado.fase === 'listo' && menu.estado.menu.deCopia === true;
  // Si sólo falló la mesa y el menú llegó fresco, se avisa igual que cuando a un comensal le falla la lectura de su mesa.
  const sondeoDeCopia = copia ? (copia.clase === 'sin_conexion' ? 'red' : 'servidor') : null;
  const avisoMenu = avisoUnico({ deCopia, sinRed, sondeo: sondeo ?? sondeoDeCopia });
  const avisoBienvenida = avisoUnico({ deCopia: false, sinRed, sondeo });

  /** Del menú al detalle: se anota cuál tarjeta se tocó (el menú sigue montado bajo la capa). */
  const abrirPlatillo = (id: string) => {
    menu.recordarTarjeta(id);
    paginas.abrir({ platillo: id });
  };
  const volverAlMenu = () => paginas.volver();
  /** Con mi cuenta cerrada o pagada ya no se pide desde este teléfono (AC-29.6). */
  const cuentaCerrada = vista.fase === 'lista' && cuenta.miCuenta !== 'pidiendo';

  // AC-29.19: la cuenta que cierra el personal se abre sola, y lo que hubiera encima se cierra. El foco se suelta antes:
  // así no vuelve después a un campo que sacaría el teclado ni a un botón que ya no sirve.
  const abrirPorCierre = () => {
    // Quien ya la está mirando: la página cambia sola y el foco es cosa suya; las hojas de encima se quitan igual.
    if (!cuentaAbierta) (document.activeElement as HTMLElement | null)?.blur?.();
    setCampanaAbierta(false);
    setAgregarAbierta(false);
    setAjustesAbiertos(false);
    setAvisoAbierto(false);
    menu.quitarLoDeEncima();
    paginas.ponerLaCuenta();
  };
  const cierre = useCierreDelPersonal({
    sesionId: vista.fase === 'lista' ? vista.sesion.id : null,
    cuenta,
    porPedir: orden.porPedir,
    perdidos: orden.perdidos,
    olvidarPorPedir: orden.olvidarPorPedir,
    mesaCerrada,
    aLaVista: cuentaAbierta,
    abrir: abrirPorCierre,
    almacen: almacenCierre,
  });
  // Salir de una página se nota en la dirección: con la flecha, con «atrás» del teléfono o porque otra ocupó su lugar.
  const paginaAnterior = useRef(paginas.capa);
  useLayoutEffect(() => {
    const antes = paginaAnterior.current;
    paginaAnterior.current = paginas.capa;
    if (antes === paginas.capa) return;
    if (antes === 'orden') setEnfocarNota(null);
    if (antes === 'cuenta') {
      cierre.alSalirDeLaPagina();
      tomar.volver();
    }
    // Lo que se dijo ya se vio; lo que siga sin respuesta se sigue comprobando.
    if (antes === 'orden' || antes === 'cuenta') tomar.olvidarResultado();
  }, [paginas.capa]); // eslint-disable-line react-hooks/exhaustive-deps
  // Con la cuenta cerrada, a «Mi mesa» sólo se llega con «atrás» o recargando: ya no hay nada que pedir ahí. Si se cierra con la
  // página a la vista, se queda.
  const llegoCon = useRef<{ capa: string | null; cerrada: boolean | null }>({ capa: null, cerrada: null });
  const cerradaAhora = vista.fase === 'lista' && vista.estado !== null ? cuentaCerrada : null;
  useEffect(() => {
    if (llegoCon.current.capa !== paginas.capa) llegoCon.current = { capa: paginas.capa, cerrada: null };
    if (llegoCon.current.cerrada !== null || cerradaAhora === null) return;
    llegoCon.current.cerrada = cerradaAhora;
    if (paginas.capa === 'orden' && cerradaAhora) paginas.volver();
  }, [paginas, cerradaAhora]);
  // Al acabarse la mesa se acaba su página: si vuelve a entrar, empieza por el menú.
  const seFueLaMesa = rechazo !== null && !CONSERVAN_LA_COPIA.includes(rechazo);
  useEffect(() => {
    if (seFueLaMesa) paginas.quitar();
  }, [seFueLaMesa, paginas]);
  // Se unió sin que el aviso llegara (AC-49.11): una tarjeta en la mesa y, al abrirla, el aviso entero. Su uso se cuenta
  // desde que toca «Entendido»; cerrarlo de otra forma, o «Ahora no», lo deja para la próxima vez que abra Carta.
  const [avisoAbierto, setAvisoAbierto] = useState(false);
  const [avisoPospuesto, setAvisoPospuesto] = useState(false);
  if (avisoAbierto && !enLaMesa) setAvisoAbierto(false); // si vuelve a unirse, no se abre solo
  const cerrarElAviso = (entendido: boolean) => {
    if (entendido) textos.ensenado();
    else setAvisoPospuesto(true);
    setAvisoAbierto(false);
  };
  /** Las otras dos pilas de arriba van en el mismo sitio: la tarjeta espera su turno. */
  const otroAvisoArriba = noSubieron.length > 0 || notaLarga.length > 0 || orden.notasPerdidas.length > 0 || tomar.pasadas.length > 0;
  // «Mi cuenta» no enseña los platillos: si cambian con ella a la vista, la persona no los vio (AC-50.5).
  const enCuenta = paginas.capa === 'cuenta' && vista.fase === 'lista';
  const ordenAlVerLaCuenta = useRef<string>();
  const hayOrden = Boolean(orden.orden); // recargando en «Mi cuenta», la orden llega después que la página
  useEffect(() => {
    if (!enCuenta) ordenAlVerLaCuenta.current = undefined;
    else if (hayOrden) ordenAlVerLaCuenta.current ??= orden.comoSeVe();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- sólo al verse la página por primera vez con la orden
  }, [enCuenta, hayOrden]);
  /** Antes de «Confirmarlos y cerrar mi cuenta»: lo mismo que «Confirmar»; lo que hay que corregir o revisar se ve en «Mi mesa». */
  const antesDeConfirmarLoPendiente = async (): Promise<boolean> => {
    const { lista, notaLarga: larga, noAlDia } = await orden.prepararConfirmacion(['cerrar'], ordenAlVerLaCuenta.current);
    if (larga !== undefined) irALaNota(larga);
    else if (noAlDia) paginas.abrir('orden'); // «Mi cuenta» no enseña los platillos
    return lista;
  };
  const miCuentaPagada = cuenta.miCuenta === 'pagada' || Boolean(cuenta.cuenta?.pago_validado);
  // Al volver al menú, si quien abrió la página (o «Unirme», desde ella) ya no está, el foco queda en la barra, que lleva otra
  // vez a ella.
  const barra = useRef<HTMLButtonElement>(null);
  const encimaDelMenu = paginas.enPagina || unirmeAbierta;
  const habiaAlgo = useRef(false);
  useEffect(() => {
    if (habiaAlgo.current && !encimaDelMenu && perdioElFoco()) barra.current?.focus();
    habiaAlgo.current = encimaDelMenu;
  }, [encimaDelMenu]);
  const campana = enLaMesa ? <Campana controlador={orden} onAbrir={() => setCampanaAbierta(true)} /> : undefined;
  const conBarra = paginas.capa === null || paginas.capa === 'menu';

  return (
    <>
    <Routes>
      <Route
        index
        element={
          // Escanear enseña el menú (AC-42.1): sin ser comensal no hay bienvenida de la mesa, la pantalla es el menú.
          // Sin red y con la copia de esta mesa, también.
          vista.fase === 'viendo' || slugCopia !== null ? <Navigate to={`${base}/menu`} replace /> : <VistaEntrada entrada={entradaConMarca} aviso={avisoBienvenida} onVerMenu={() => navigate(`${base}/menu`)} onAgregar={() => setAgregarAbierta(true)} otraMesa={otraMesa} cierres={menu.cierres} />
        }
      />
      <Route
        element={
          // Un enlace directo al menú o al detalle espera la entrada (cookie y mesa); si falla, el mismo fallo de siempre.
          vista.fase === 'lista' || slugSinMesa !== null ? (
            <MenuConCapa
              controlador={menu}
              mesa={vista.fase === 'lista' ? vista.sesion.mesa.numero : vista.fase === 'viendo' ? vista.mesa.mesa_numero : null}
              aviso={avisoMenu}
              onAbrir={abrirPlatillo}
              onAjustes={() => setAjustesAbiertos(true)}
              campana={campana}
              pedir={{ controlador: controladorActivo, noSeAgrega: uniendose ? 'Te estás uniendo a la mesa.' : noSeAgrega, cuentaCerrada }}
              capa={paginas.capa}
              cerrado={vista.fase === 'viendo' && !vista.mesa.abierto}
            />
          ) : (
            pantallaSinMesa(entrada, () => navigate(`${base}/menu`), otraMesa)
          )
        }
      >
        <Route path="menu" element={null} />
        <Route
          path="orden"
          element={
            vista.fase === 'lista' ? (
              <MiMesa
                key="mesa"
                controlador={orden}
                estado={vista.estado}
                numeroMesa={vista.sesion.mesa.numero}
                restaurante={entradaConMarca.vista.fase === 'lista' ? entradaConMarca.vista.sesion.restaurante.nombre : ''}
                campana={campana}
                partidas={cuenta.partidasAlDia}
                delMenu={delMenu}
                enfocarNota={enfocarNota}
                enLaMesa={{
                  tomar,
                  pagado: miCuentaPagada,
                  miCuentaCerrada: cuentaCerrada,
                  onElegir: (id) => {
                    paginas.abrir('cuenta');
                    tomar.elegir(id);
                  },
                }}
                onVolver={volverAlMenu}
                onPedir={volverAlMenu}
                onAbrirPlatillo={(id) => paginas.abrir({ platillo: id })}
                onCambiarAlias={entrada.cambiarAlias}
                onAgregar={() => setAgregarAbierta(true)}
                onCampana={() => setCampanaAbierta(true)}
                onCerrarCuenta={() => paginas.abrir('cuenta')}
                onAjustes={() => setAjustesAbiertos(true)}
              />
            ) : vista.fase === 'viendo' ? (
              <MiOrdenSinMesa
                key="sin-mesa"
                controlador={armado}
                delMenu={delMenu}
                enfocarNota={enfocarNota}
                previa={{ numeroMesa: vista.mesa.mesa_numero, onUnirme: () => void alUnirme() }}
                onVolver={volverAlMenu}
                onPedir={volverAlMenu}
              />
            ) : (
              <Navigate to={`${base}/menu`} replace />
            )
          }
        />
        <Route
          path="cuenta"
          element={
            vista.fase === 'lista' ? (
              <PaginaCuenta
                controlador={cuenta}
                almacenPropina={almacenPropina}
                campana={campana}
                controladorOrden={orden}
                tomar={tomar}
                orden={{
                  antesDeConfirmar: antesDeConfirmarLoPendiente,
                  congelar: orden.congelar,
                  nombres: (ids) => [...new Set((orden.orden?.items ?? []).filter((i) => ids.includes(i.id)).map((i) => i.nombre))],
                  aviso: orden.aviso ? textoDeAviso(orden.aviso) : null,
                }}
                sinPedir={cierre.sinPedir}
                onVolverAlMenu={volverAlMenu}
                onVolverAMiMesa={() => paginas.volver('orden')}
                onAjustes={() => setAjustesAbiertos(true)}
              />
            ) : (
              <Navigate to={`${base}/menu`} replace />
            )
          }
        />
        <Route path="platillo/:id" element={<RutaPlatillo sinCodigo={codigo === null} servicio={servicioPlatillo} controlador={menu} delMenu={delMenu} analitica={analitica} onAgregar={(id, n) => (uniendose ? new Promise<boolean>((listo) => alTerminarDeUnirse.current.push(() => listo(agregarAhora.current(id, n)))) : agregarAhora.current(id, n))} onVerOrden={() => paginas.abrir('orden')} cantidades={cantidades.current} piezas={controladorActivo.cantidad} avisoOrden={noSeAgrega ?? (controladorActivo.aviso ? textoDeAviso(controladorActivo.aviso) : null)} cuentaCerrada={cuentaCerrada} onVolver={volverAlMenu} />} />
      </Route>
      <Route path="*" element={<Navigate to={base} replace />} />
    </Routes>
    {/* Hitos del comensal (T-4.11): una ronda que pasa a servida y el pago que el personal valida. Lo que ya estaba al abrir no celebra. */}
    <Celebracion
      // Una persona o una sesión nuevas empiezan sin lo ya visto; y no hay punto de partida hasta tener la mesa **y** mi cuenta.
      key={vista.fase === 'lista' ? `${vista.sesion.id}:${vista.estado?.yo ?? ''}` : 'sin-mesa'}
      lista={vista.fase === 'lista' && vista.estado !== null && (cuenta.cuenta !== null || cuenta.miCuenta === 'pidiendo')}
      claves={[
        ...(vista.fase === 'lista' ? (vista.estado?.comandas ?? []).filter((c) => c.estado === 'servida').map((c) => `ronda:${c.id}`) : []),
        ...(cuenta.cuenta?.pago_validado ? ['pago'] : []),
      ]}
    />
    {conBarra && (vista.fase === 'lista' || vista.fase === 'viendo') && (
      <BarraDeAbajo
        controlador={controladorActivo}
        estado={vista.fase === 'lista' ? vista.estado : null}
        sinMesa={vista.fase === 'viendo' ? { numeroMesa: vista.mesa.mesa_numero, onUnirme: () => void alUnirme() } : undefined}
        cuentaCerrada={cuentaCerrada}
        cuenta={cuenta.cuenta}
        memoria={memoriaBarra}
        refBoton={barra}
        onMiMesa={() => paginas.abrir('orden')}
        onMiCuenta={() => paginas.abrir('cuenta')}
      />
    )}
    {vista.fase === 'viendo' && (
      <HojaUnirme abierta={unirmeAbierta} onCerrar={() => setUnirmeAbierta(false)} numeroMesa={vista.mesa.mesa_numero} aviso={avisoUnirme} sinCifras={unirmeSinCifras} onUnirse={unirmeSinCifras ? unirseSinCifras : unirseConCifras} analitica={analitica} />
    )}
    {hayCambioQueDecir && <AvisoCambioDeMesa frases={frases} onEntendido={cambio.entendido} onSeguir={callar} />}
    {vista.fase === 'lista' && !hayCambioQueDecir && (
      <AvisosDeLaMesa key={vista.sesion.id} estado={vista.estado} servicio={entrada.deLaMesa} alSalirDeLaMesa={entrada.fueraDeLaMesa} alCerrarse={entrada.cerrarMesa} enEspera={cuentaAbierta}>
        {/* En el detalle de un platillo no se interrumpe a quien está eligiendo; en una página, a quien pide o paga. */}
        {publicados && avisoDeDatos.estado === 'por_ensenar' && !avisoAbierto && !avisoPospuesto && !otroAvisoArriba && conBarra && (
          <TarjetaAvisoTardio textos={publicados} onLeer={() => setAvisoAbierto(true)} onAhoraNo={() => cerrarElAviso(false)} />
        )}
      </AvisosDeLaMesa>
    )}
    <HojaAvisoTardio textos={publicados} abierta={avisoAbierto} onEntendido={() => cerrarElAviso(true)} onCerrar={() => cerrarElAviso(false)} analitica={analitica ?? analiticaDelComensal()} />
    {vista.fase === 'lista' && !hayCambioQueDecir && !paginas.enPagina && <AvisoYaPasoEnElMenu tomar={tomar} />}
    {vista.fase === 'lista' && !hayCambioQueDecir && !cuentaAbierta && (
      <AvisoNoSubieron
        nombres={noSubieron}
        notaLarga={notaLarga}
        onCerrar={cerrarLoQueNoSubio}
        // Con «Mi mesa» abierta se lee dentro de ella.
        notasPerdidas={paginas.enPagina ? [] : orden.notasPerdidas}
        onEntendidoPerdidas={orden.olvidarNotasPerdidas}
      />
    )}
    {vista.fase === 'lista' && (
      <HojaAgregar abierta={agregarAbierta} onCerrar={() => setAgregarAbierta(false)} servicio={entrada.deLaMesa} alSalirDeLaMesa={entrada.fueraDeLaMesa} alCerrarse={entrada.cerrarMesa} />
    )}
    {vista.fase === 'lista' && (
      <HojaCampana
        abierta={campanaAbierta}
        onCerrar={() => setCampanaAbierta(false)}
        controlador={orden}
        estado={vista.estado}
        partidas={cuenta.partidasAlDia}
        cuentaAbierta={!cuentaCerrada}
        enElMenu={paginas.capa === 'menu'}
        enLaCuenta={paginas.capa === 'cuenta'}
        onPedir={() => {
          setCampanaAbierta(false);
          volverAlMenu();
        }}
        onCerrarCuenta={() => {
          setCampanaAbierta(false);
          paginas.abrir('cuenta');
        }}
      />
    )}
    <HojaAjustes
      abierta={ajustesAbiertos && hayAjustes}
      onCerrar={() => setAjustesAbiertos(false)}
      almacenPropina={almacenPropina}
      analitica={analitica ?? analiticaDelComensal()}
      onSalir={enLaMesa ? entrada.salir : null}
    />
    </>
  );
}

/**
 * El menú y, encima, lo que se abra: el detalle de un platillo, «Mi mesa» o «Mi cuenta». El menú **no se desmonta**:
 * su posición de desplazamiento, los tamaños que el navegador ya midió (`content-visibility`) y el foco
 * quedan como estaban, así que volver deja la tarjeta exactamente donde se tocó, con 22 o con 222 platillos.
 * Mientras hay algo encima el menú no se puede leer ni tocar (`inert` y `aria-hidden`).
 */
function MenuConCapa({ capa, controlador, ...resto }: Omit<PropsMenuVista, 'onAbrir'> & { capa: Paginas['capa']; onAbrir: (id: string) => void }) {
  const abierto = capa !== null && capa !== 'menu';
  const anterior = useRef(capa);
  const { devolverFoco } = controlador;
  useEffect(() => {
    // Al cerrarse el detalle, el foco vuelve a la tarjeta que se abrió. (De las páginas se encarga `MesaMontada`.)
    if (anterior.current === 'platillo' && !abierto) devolverFoco();
    anterior.current = capa;
  }, [capa, abierto, devolverFoco]);
  const tapado = abierto ? ({ inert: '' } as Record<string, string>) : {};
  const encima: ReactNode = <Outlet />;
  return (
    <>
      <div aria-hidden={abierto || undefined} className={estilosCapa.directo} {...tapado}>
        <MenuVista controlador={controlador} {...resto} />
      </div>
      {/* Las páginas traen su propia capa (`mesa/Pagina.tsx`). */}
      {capa === 'platillo' ? <CapaPlatillo>{encima}</CapaPlatillo> : abierto && encima}
    </>
  );
}

/**
 * Una apertura del detalle = una instancia (`key` = la entrada del historial): dos platillos seguidos no
 * comparten estado. «Volver» regresa al menú si está debajo; con un enlace directo
 * sustituye el detalle por él (`usePaginas`). Con el menú ya cargado, un id que no está en él (de otro restaurante,
 * dado de baja, mal escrito) es «ya no está en el menú»: no se pide el detalle ni se cuenta una vista. Si el menú falla,
 * con código de mesa se pide igual; en `/m/mesa` (`sinCodigo`) la dirección no dice de qué restaurante es, y una pestaña vieja
 * enseñaría el de otro bajo esta mesa: se dice que el menú falló, y se reintenta como en él (T-4.145).
 * Si el menú se vuelve a cargar con un platillo ya a la vista, ése no se desmonta, tampoco si falla: ya se sabe que es de
 * esta mesa, y olvidaría los alérgenos que ya dijo.
 */
function RutaPlatillo({ sinCodigo, servicio, controlador, delMenu, analitica, onAgregar, onVerOrden, cantidades, piezas, avisoOrden, cuentaCerrada, onVolver }: { sinCodigo: boolean; servicio: ServicioPlatillo; controlador: ControladorMenu; delMenu: DelMenu; analitica?: Analitica; onAgregar: (id: string, cantidad: number) => Promise<boolean>; onVerOrden: () => void; cantidades: Map<string, number>; piezas: number; avisoOrden: string | null; cuentaCerrada: boolean; onVolver: () => void }) {
  const { id: crudo = '' } = useParams<{ id: string }>();
  const id = crudo.toLowerCase(); // los UUID del servidor van en minúsculas; la ruta puede venir como sea
  const ubicacion = useLocation();
  const estadoMenu = controlador.estado;
  const enMemoria = delMenu(id);
  // De esta apertura, no de la ruta: el siguiente platillo sí espera al menú.
  const [pintada, setPintada] = useState<string | null>(null);
  const alPintar = useCallback(() => setPintada(ubicacion.key), [ubicacion.key]);
  if (estadoMenu.fase === 'cargando' && pintada !== ubicacion.key) return <EsqueletoPlatillo onVolver={onVolver} />;
  if (estadoMenu.fase === 'listo' && !enMemoria) return <PlatilloNoExiste onVolver={onVolver} />;
  if (estadoMenu.fase === 'error' && sinCodigo && pintada !== ubicacion.key)
    return (
      <PantallaError clase={estadoMenu.clase} reintentarEn={estadoMenu.reintentarEn} onReintentar={controlador.reintentar}>
        <Boton variante="secundario" onClick={onVolver}>
          Volver al menú
        </Boton>
      </PantallaError>
    );
  return <PlatilloVista key={ubicacion.key} id={id} servicio={servicio} enMemoria={enMemoria} alLeerElMenu={controlador.alLeer} alPintar={alPintar} analitica={analitica} onAgregar={onAgregar} cantidad={cantidades.get(ubicacion.key)} alElegirCantidad={(n) => cantidades.set(ubicacion.key, n)} onVerOrden={onVerOrden} piezas={piezas} avisoOrden={avisoOrden} cuentaCerrada={cuentaCerrada} porPreguntar={controlador.porPreguntar} onVolver={onVolver} />;
}
