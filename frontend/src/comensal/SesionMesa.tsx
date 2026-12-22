import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, Outlet, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';

import { Celebracion } from '../compartido/componentes';
import type { Analitica } from './analitica/cola';
import { almacenArmadoLocal, type AlmacenArmado } from './armado/almacenArmado';
import { crearServicioArmado, ordenParaSubir } from './armado/servicioArmado';
import { avisoUnico, useSinRed } from './entrada/AvisoConexion';
import { espejoLocal, marcaDeMesa, type Espejo } from './entrada/espejo';
import { pantallaSinMesa, servicioEntradaReal, slugDeConsulta, VistaEntrada } from './entrada/PantallaEntrada';
import type { ServicioEntrada } from './entrada/servicio';
import { useEntrada, type ComoUnirse, type PaseInicial, type ResultadoUnirse } from './entrada/useEntrada';
import { AvisoNoSubieron } from './llave/AvisoNoSubieron';
import { AvisosDeLaMesa } from './llave/AvisosDeLaMesa';
import { BarraUnirme } from './llave/BarraUnirme';
import { HojaAgregar } from './llave/HojaAgregar';
import { HojaUnirme, MENSAJES_UNIRSE } from './llave/HojaUnirme';
import { HojaAjustes } from './cuenta/HojaAjustes';
import { BarraCuenta } from './cuenta/BarraCuenta';
import { HojaCuenta } from './cuenta/HojaCuenta';
import { almacenPropinaLocal, type AlmacenPropina } from './cuenta/propina';
import { servicioCuentaReal, type ServicioCuenta } from './cuenta/servicioCuenta';
import { useCuenta } from './cuenta/useCuenta';
import type { AlmacenFiltros } from './menu/filtros';
import { MenuVista, type PropsMenuVista } from './menu/Menu';
import { servicioMenuReal, type ServicioMenu } from './menu/servicioMenu';
import { INTERVALO_COPIA_MS, useControladorMenu, type ControladorMenu } from './menu/useControladorMenu';
import { almacenOrdenLocal, type AlmacenOrden } from './orden/almacenOrden';
import { BarraOrden } from './orden/BarraOrden';
import { HojaOrden } from './orden/HojaOrden';
import { servicioOrdenReal, type ServicioOrden } from './orden/servicioOrden';
import { textoDeAviso } from './orden/textos';
import { useOrden } from './orden/useOrden';
import estilosCapa from './platillo/Platillo.module.css';
import { CapaPlatillo, EsqueletoPlatillo, PlatilloNoExiste, PlatilloVista } from './platillo/Platillo';
import { servicioPlatilloReal, type ServicioPlatillo } from './platillo/servicioPlatillo';

/** Con la copia a la vista no hay mesa ni orden donde guardar: se dice en vez de perder el platillo en silencio. */
const AVISO_AGREGAR_SIN_RED = 'Sin conexión. Podrás agregarlo cuando vuelva la red.';

export interface PropsSesionMesa {
  /** El código del QR de la mesa; `null` en `/m/mesa`, que vuelve a su mesa con el pase y no necesita ninguno (A5). */
  codigo: string | null;
  /** Sólo con `codigo = null`: lo que ya se sabe de la mesa al llegar (una entrada recién hecha o el restaurante de «Seguir»). */
  pase?: PaseInicial;
  /** Platillos armados antes de unirse que no subieron (de `/m/llave`): se dicen una vez. */
  noSubieron?: string[];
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
  analitica?: Analitica;
  almacenFiltros?: AlmacenFiltros;
  espejo?: Espejo;
  /** «Seguir en la mesa N» de la pantalla «ya estás en otra mesa» (A5): por omisión navega a `/m/mesa`, que la lee con el pase. */
  irAMesa?: (restaurante: { nombre: string; slug: string } | null) => void;
}

/**
 * La sesión del comensal en esta pestaña. Por encima de las rutas viven **una sola vez** `useEntrada` (el
 * sondeo de la mesa sigue vivo al pasar de la bienvenida al menú y no se crea otro comensal) y el
 * controlador del menú (datos, búsqueda y filtros: volver de «Mi mesa» o del detalle muestra la misma
 * lista, sin esqueleto y sin otro `menu_view`). El menú se pide en cuanto `entrar` responde. Toda ruta
 * cuelga de `/m/<codigo>/…`.
 */
export function SesionMesa({ codigo, pase, noSubieron: noSubieronInicial, almacenArmado = almacenArmadoLocal, servicio = servicioEntradaReal, servicioMenu = servicioMenuReal, servicioPlatillo = servicioPlatilloReal, servicioOrden = servicioOrdenReal, servicioCuenta = servicioCuentaReal, almacenPropina = almacenPropinaLocal, almacenOrden = almacenOrdenLocal, analitica, almacenFiltros, espejo = espejoLocal, irAMesa }: PropsSesionMesa) {
  const entrada = useEntrada(codigo, servicio, espejo, pase);
  const navigate = useNavigate();
  const { vista } = entrada;
  /** `/m/<codigo>` o, con el pase, `/m/mesa`: toda ruta de la mesa cuelga de aquí. */
  const base = codigo === null ? '/m/mesa' : `/m/${codigo}`;
  const [ordenAbierta, setOrdenAbierta] = useState(false);
  const [unirmeAbierta, setUnirmeAbierta] = useState(false);
  const [avisoUnirme, setAvisoUnirme] = useState<string | null>(null);
  const [agregarAbierta, setAgregarAbierta] = useState(false);
  const [noSubieron, setNoSubieron] = useState<string[]>(noSubieronInicial ?? []);
  const irAMesaPase = irAMesa ?? ((restaurante: { nombre: string; slug: string } | null) => navigate('/m/mesa', { state: { restaurante } }));
  const memoriaBarra = useRef<unknown>(undefined);
  const [cuentaAbierta, setCuentaAbierta] = useState(false);
  const [ajustesAbiertos, setAjustesAbiertos] = useState(false);
  // La orden vive por encima de las rutas: el estado de la mesa le llega por el canal de `useEntrada`, sin sondeo propio.
  const orden = useOrden({
    sesionId: vista.fase === 'lista' ? vista.sesion.id : null,
    estado: vista.fase === 'lista' ? vista.estado : null,
    servicio: servicioOrden,
    almacen: almacenOrden,
    alCerrarse: entrada.cerrarMesa,
    alSalirDeLaMesa: entrada.fueraDeLaMesa,
    mesaCerrada: vista.fase === 'error' && (vista.clase === 'cerrada' || vista.clase === 'mesa_invalida' || vista.clase === 'fuera_de_la_mesa' || vista.clase === 'salio'),
  });
  // Mi cuenta (T-3.15): se lee con la hoja abierta o ya cerrada; la mesa avisa por el canal, sin sondeo propio.
  const cuenta = useCuenta({
    estado: vista.fase === 'lista' ? vista.estado : null,
    servicio: servicioCuenta,
    activa: cuentaAbierta,
    alCerrarse: entrada.cerrarMesa,
    alSalirDeLaMesa: entrada.fueraDeLaMesa,
  });
  const { pathname: ruta } = useLocation();
  // `menu_view` sólo con la pantalla del menú a la vista: ni la bienvenida ni el detalle de un platillo cuentan.
  const menuALaVista = ruta.replace(/\/+$/, '') === `${base}/menu`;
  // Sin red la entrada falla (no hay cookie ni `slug` que esperar). Si el teléfono recuerda que este mismo código
  // fue de ese restaurante (se unió: el espejo; sólo escaneó: lo armado), el menú se pide igual: el service worker
  // lo sirve de su copia y lo dice en pantalla. De la mesa sólo se compara su huella.
  const sinConexionEntrada = vista.fase === 'error' && vista.clase === 'sin_conexion';
  const slugGuardado = useMemo(() => {
    if (!sinConexionEntrada || codigo === null) return null;
    const marca = marcaDeMesa(codigo);
    const huella = espejo.leer();
    return huella?.slug && huella.mesa === marca ? huella.slug : almacenArmado.slugVisto(marca);
  }, [sinConexionEntrada, espejo, almacenArmado, codigo]);
  // Al volver la red `entrar` se reintenta y la vista pasa un instante por «cargando»: el menú de la copia sigue a
  // la vista hasta que haya respuesta (sin esqueleto ni parpadeo). Una ref basta: sólo se lee al pintar.
  const copiaActiva = useRef<string | null>(null);
  if (vista.fase === 'lista' || vista.fase === 'viendo') copiaActiva.current = null;
  else if (slugGuardado !== null) copiaActiva.current = slugGuardado;
  else if (vista.fase === 'error') copiaActiva.current = null;
  const slugCopia = copiaActiva.current;
  // Con la copia a la vista y el navegador diciendo que hay red (un fallo suelto, una red lenta) no llegará ningún
  // `online`: se vuelve a preguntar solo, porque con red manda el servidor. Con la red caída u oculta, nada.
  const conCopiaSinRespuesta = slugCopia !== null && sinConexionEntrada;
  const { reintentar } = entrada;
  useEffect(() => {
    if (!conCopiaSinRespuesta) return;
    const t = setInterval(() => {
      if (!document.hidden && navigator.onLine) void reintentar();
    }, INTERVALO_COPIA_MS);
    return () => clearInterval(t);
  }, [conCopiaSinRespuesta, reintentar]);
  // Sin mesa pero con menú a la vista: la mesa que se escaneó (AC-42.1) o un rechazo que deja verlo (cerrando su cuenta, llena).
  const slugSinMesa = slugDeConsulta(entrada) ?? slugCopia;
  const menu = useControladorMenu({
    slug: vista.fase === 'lista' ? vista.sesion.restaurante.slug : slugSinMesa,
    servicio: servicioMenu,
    analitica,
    almacen: almacenFiltros,
    aLaVista: menuALaVista,
  });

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
  const rechazo = vista.fase === 'error' ? vista.clase : null;
  useEffect(() => {
    if (rechazo === 'mesa_invalida' && codigo !== null) almacenArmado.olvidarMesa(marcaDeMesa(codigo));
    else if (rechazo === 'cerrada' || rechazo === 'fuera_de_la_mesa' || rechazo === 'salio') almacenArmado.olvidarMesa();
  }, [rechazo, codigo, almacenArmado]);
  const servicioArmado = useMemo(() => crearServicioArmado({ slug: slugViendo ?? '', menu: () => menuRef.current, almacen: almacenArmado }), [slugViendo, almacenArmado]);
  const armado = useOrden({ sesionId: slugViendo, estado: null, servicio: servicioArmado, almacen: almacenArmado });
  const controladorActivo = vista.fase === 'lista' ? orden : armado;

  /** Unirse con lo armado y los minutos que miró el menú (AC-42.6, AC-42.24); lo que no subió se dice con su nombre. */
  const unirse = async (como: ComoUnirse): Promise<ResultadoUnirse> => {
    const armadoAhora = armado.orden;
    const r = await entrada.unirse(como, { orden: ordenParaSubir(armadoAhora), minutosMenu: almacenArmado.minutosVistos() });
    if (r.ok) {
      setNoSubieron(r.noSubieron.map((id) => armadoAhora?.items.find((i) => i.platillo_id === id)?.nombre).filter((n): n is string => Boolean(n)));
      almacenArmado.limpiar();
      setUnirmeAbierta(false);
      setOrdenAbierta(false);
    }
    return r;
  };
  /** «Unirme»: en la variante cómoda se intenta sin llave y, si ya no se puede, se piden las cifras; en la segura, siempre cifras. */
  const alUnirme = async () => {
    if (vista.fase !== 'viendo') return;
    setOrdenAbierta(false);
    if (vista.mesa.variante === 'comoda') {
      const r = await unirse({});
      if (!r.ok) {
        setAvisoUnirme(r.motivo === 'llave_necesaria' || r.motivo === 'ocupado' ? MENSAJES_UNIRSE.llave_necesaria : MENSAJES_UNIRSE[r.motivo]);
        setUnirmeAbierta(true);
      }
      return;
    }
    setAvisoUnirme(null);
    setUnirmeAbierta(true);
  };
  /** Con las cifras de la llave y el código de la mesa que se escaneó (AC-42.6). */
  const unirseConCifras = (cifras: string) => unirse({ cifras });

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
  const avisoMenu = avisoUnico({ deCopia, sinRed, sondeo });
  const avisoBienvenida = avisoUnico({ deCopia: false, sinRed, sondeo });

  /** Del menú al detalle: se anota cuál tarjeta se tocó (el menú sigue montado bajo la capa). */
  const abrirPlatillo = (id: string) => {
    menu.recordarTarjeta(id);
    navigate(`${base}/platillo/${id}`, { state: { desdeMenu: true } });
  };
  // Con un enlace directo no hay a dónde «regresar»: se sustituye el detalle por el menú, sin apilar otra entrada.
  const volverAlMenu = () => navigate(`${base}/menu`, { replace: true });

  const enDetalle = ruta.startsWith(`${base}/platillo/`);
  return (
    <>
    <Routes>
      <Route
        index
        element={
          // Escanear enseña el menú (AC-42.1): sin ser comensal no hay bienvenida de la mesa, la pantalla es el menú.
          // Sin red y con la copia de esta mesa, también.
          vista.fase === 'viendo' || slugCopia !== null ? <Navigate to={`${base}/menu`} replace /> : <VistaEntrada entrada={entrada} aviso={avisoBienvenida} onVerMenu={() => navigate(`${base}/menu`)} onAgregar={() => setAgregarAbierta(true)} otraMesa={{ servicioOrden, irAMesa: irAMesaPase }} />
        }
      />
      <Route
        element={
          // Un enlace directo al menú o al detalle espera la entrada (cookie y mesa); si falla, el mismo fallo de siempre.
          vista.fase === 'lista' || slugSinMesa !== null ? (
            <MenuConCapa
              codigo={base}
              controlador={menu}
              mesa={vista.fase === 'lista' ? vista.sesion.mesa.numero : vista.fase === 'viendo' ? vista.mesa.mesa_numero : null}
              aviso={avisoMenu}
              onAbrir={abrirPlatillo}
              onVolver={vista.fase === 'lista' ? () => navigate(base) : undefined}
              cerrado={vista.fase === 'viendo' && !vista.mesa.abierto}
            />
          ) : (
            pantallaSinMesa(entrada, () => navigate(`${base}/menu`), { servicioOrden, irAMesa: irAMesaPase })
          )
        }
      >
        <Route path="menu" element={null} />
        <Route path="platillo/:id" element={<RutaPlatillo servicio={servicioPlatillo} controlador={menu} analitica={analitica} onAgregar={(id, n) => (slugCopia !== null ? Promise.resolve(false) : controladorActivo.agregar(id, n))} onVerOrden={() => setOrdenAbierta(true)} avisoOrden={slugCopia !== null ? AVISO_AGREGAR_SIN_RED : controladorActivo.aviso ? textoDeAviso(controladorActivo.aviso) : null} onVolver={volverAlMenu} />} />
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
    {vista.fase === 'lista' && !enDetalle && (cuenta.miCuenta === 'pidiendo' ? <BarraOrden controlador={orden} memoria={memoriaBarra} onAbrir={() => setOrdenAbierta(true)} /> : <BarraCuenta cuenta={cuenta.cuenta} onAbrir={() => setCuentaAbierta(true)} />)}
    {vista.fase === 'viendo' && !enDetalle && (
      <BarraUnirme numeroMesa={vista.mesa.mesa_numero} cantidad={armado.cantidad} subtotal={armado.orden?.subtotal ?? null} onVerOrden={() => setOrdenAbierta(true)} onUnirme={() => void alUnirme()} />
    )}
    {vista.fase === 'viendo' && (
      <>
        <HojaOrden
          abierta={ordenAbierta}
          onCerrar={() => setOrdenAbierta(false)}
          controlador={armado}
          estado={null}
          previa={{ onUnirme: () => void alUnirme() }}
          onPedir={() => {
            setOrdenAbierta(false);
            navigate(`${base}/menu`);
          }}
        />
        <HojaUnirme abierta={unirmeAbierta} onCerrar={() => setUnirmeAbierta(false)} numeroMesa={vista.mesa.mesa_numero} aviso={avisoUnirme} onUnirse={unirseConCifras} />
      </>
    )}
    {vista.fase === 'lista' && (
      <AvisosDeLaMesa key={vista.sesion.id} estado={vista.estado} servicio={servicio} alSalirDeLaMesa={entrada.fueraDeLaMesa} alCerrarse={entrada.cerrarMesa} />
    )}
    {vista.fase === 'lista' && noSubieron.length > 0 && <AvisoNoSubieron nombres={noSubieron} onCerrar={() => setNoSubieron([])} />}
    {vista.fase === 'lista' && (
      <HojaAgregar abierta={agregarAbierta} onCerrar={() => setAgregarAbierta(false)} servicio={servicio} alSalirDeLaMesa={entrada.fueraDeLaMesa} alCerrarse={entrada.cerrarMesa} />
    )}
    {vista.fase === 'lista' && (
      <HojaOrden
        abierta={ordenAbierta}
        onCerrar={() => setOrdenAbierta(false)}
        controlador={orden}
        estado={vista.estado}
        onAbrirPlatillo={(id) => {
          setOrdenAbierta(false);
          navigate(`${base}/platillo/${id}`);
        }}
        onPedir={() => {
          setOrdenAbierta(false);
          navigate(`${base}/menu`);
        }}
        onCerrarCuenta={() => {
          setOrdenAbierta(false);
          setCuentaAbierta(true);
        }}
        onAjustes={() => {
          setOrdenAbierta(false);
          setAjustesAbiertos(true);
        }}
        onAgregar={() => {
          setOrdenAbierta(false);
          setAgregarAbierta(true);
        }}
      />
    )}
    {vista.fase === 'lista' && (
      <>
        <HojaCuenta
          abierta={cuentaAbierta}
          onCerrar={() => setCuentaAbierta(false)}
          controlador={cuenta}
          almacenPropina={almacenPropina}
          onAjustes={() => {
            setCuentaAbierta(false);
            setAjustesAbiertos(true);
          }}
        />
        <HojaAjustes abierta={ajustesAbiertos} onCerrar={() => setAjustesAbiertos(false)} almacenPropina={almacenPropina} onSalir={entrada.salir} />
      </>
    )}
    </>
  );
}

/**
 * El menú y, encima, el detalle de un platillo como capa. El menú **no se desmonta** al abrir un platillo:
 * su posición de desplazamiento, los tamaños que el navegador ya midió (`content-visibility`) y el foco
 * quedan como estaban, así que volver deja la tarjeta exactamente donde se tocó, con 22 o con 222 platillos.
 * Mientras la capa está abierta el menú no se puede leer ni tocar (`inert` y `aria-hidden`).
 */
function MenuConCapa({ codigo: base, controlador, ...resto }: Omit<PropsMenuVista, 'onAbrir'> & { codigo: string; onAbrir: (id: string) => void }) {
  const { pathname } = useLocation();
  const abierto = pathname.startsWith(`${base}/platillo/`);
  const estabaAbierto = useRef(abierto);
  const { devolverFoco } = controlador;
  useEffect(() => {
    // Al cerrarse el detalle, el foco vuelve a la tarjeta que se abrió.
    if (estabaAbierto.current && !abierto) devolverFoco();
    estabaAbierto.current = abierto;
  }, [abierto, devolverFoco]);
  const tapado = abierto ? ({ inert: '' } as Record<string, string>) : {};
  return (
    <>
      <div aria-hidden={abierto || undefined} className={estilosCapa.directo} {...tapado}>
        <MenuVista controlador={controlador} {...resto} />
      </div>
      {abierto && (
        <CapaPlatillo>
          <Outlet />
        </CapaPlatillo>
      )}
    </>
  );
}

/**
 * Una apertura del detalle = una instancia (`key` = la entrada del historial): dos platillos seguidos no
 * comparten estado. «Volver» regresa en el historial si se llegó desde el menú; con un enlace directo
 * sustituye el detalle por el menú. Con el menú ya cargado, un id que no está en él (de otro restaurante,
 * dado de baja, mal escrito) es «ya no está en el menú»: no se pide el detalle ni se cuenta una vista.
 */
function RutaPlatillo({ servicio, controlador, analitica, onAgregar, onVerOrden, avisoOrden, onVolver }: { servicio: ServicioPlatillo; controlador: ControladorMenu; analitica?: Analitica; onAgregar: (id: string, cantidad: number) => Promise<boolean>; onVerOrden: () => void; avisoOrden: string | null; onVolver: () => void }) {
  const { id: crudo = '' } = useParams<{ id: string }>();
  const id = crudo.toLowerCase(); // los UUID del servidor van en minúsculas; la ruta puede venir como sea
  const ubicacion = useLocation();
  const navigate = useNavigate();
  const desdeMenu = (ubicacion.state as { desdeMenu?: boolean } | null)?.desdeMenu === true;
  const volver = desdeMenu ? () => navigate(-1) : onVolver;
  const estadoMenu = controlador.estado;
  const enMemoria = useMemo(() => {
    if (estadoMenu.fase !== 'listo') return null;
    for (const c of estadoMenu.menu.categorias) {
      const p = c.platillos.find((x) => x.id === id);
      if (p) return { ...p, categoria_nombre: c.nombre };
    }
    return null;
  }, [estadoMenu, id]);
  if (estadoMenu.fase === 'cargando') return <EsqueletoPlatillo onVolver={volver} />;
  if (estadoMenu.fase === 'listo' && !enMemoria) return <PlatilloNoExiste onVolver={volver} />;
  return <PlatilloVista key={ubicacion.key} id={id} servicio={servicio} enMemoria={enMemoria} analitica={analitica} onAgregar={onAgregar} onVerOrden={onVerOrden} avisoOrden={avisoOrden} onVolver={volver} />;
}
