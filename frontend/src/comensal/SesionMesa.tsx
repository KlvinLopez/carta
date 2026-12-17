import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, Outlet, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';

import { Celebracion } from '../compartido/componentes';
import type { Analitica } from './analitica/cola';
import { avisoUnico, useSinRed } from './entrada/AvisoConexion';
import { espejoLocal, marcaDeMesa, type Espejo } from './entrada/espejo';
import { pantallaSinMesa, servicioEntradaReal, slugDeConsulta, VistaEntrada } from './entrada/PantallaEntrada';
import type { ServicioEntrada } from './entrada/servicio';
import { useEntrada } from './entrada/useEntrada';
import { HojaAjustes } from './cuenta/HojaAjustes';
import { BarraCuenta } from './cuenta/BarraCuenta';
import { HojaCuenta } from './cuenta/HojaCuenta';
import { almacenPropinaLocal, type AlmacenPropina } from './cuenta/propina';
import { servicioCuentaReal, type ServicioCuenta } from './cuenta/servicioCuenta';
import { useCuenta } from './cuenta/useCuenta';
import type { AlmacenFiltros } from './menu/filtros';
import { MenuVista, type PropsMenuVista } from './menu/Menu';
import { servicioMenuReal, type ServicioMenu } from './menu/servicioMenu';
import { useControladorMenu, type ControladorMenu } from './menu/useControladorMenu';
import { almacenOrdenLocal, type AlmacenOrden } from './orden/almacenOrden';
import { BarraOrden } from './orden/BarraOrden';
import { HojaOrden } from './orden/HojaOrden';
import { servicioOrdenReal, type ServicioOrden } from './orden/servicioOrden';
import { textoDeAviso } from './orden/textos';
import { useOrden } from './orden/useOrden';
import estilosCapa from './platillo/Platillo.module.css';
import { CapaPlatillo, EsqueletoPlatillo, PlatilloNoExiste, PlatilloVista } from './platillo/Platillo';
import { servicioPlatilloReal, type ServicioPlatillo } from './platillo/servicioPlatillo';

export interface PropsSesionMesa {
  codigo: string;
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
  /** «Seguir en la mesa N» de la pantalla «ya estás en otra mesa»; por omisión una carga completa de `/m/<codigo>` (T-4.16). */
  irAMesa?: (codigo: string) => void;
}

/**
 * La sesión del comensal en esta pestaña. Por encima de las rutas viven **una sola vez** `useEntrada` (el
 * sondeo de la mesa sigue vivo al pasar de la bienvenida al menú y no se crea otro comensal) y el
 * controlador del menú (datos, búsqueda y filtros: volver de «Mi mesa» o del detalle muestra la misma
 * lista, sin esqueleto y sin otro `menu_view`). El menú se pide en cuanto `entrar` responde. Toda ruta
 * cuelga de `/m/<codigo>/…`.
 */
export function SesionMesa({ codigo, servicio = servicioEntradaReal, servicioMenu = servicioMenuReal, servicioPlatillo = servicioPlatilloReal, servicioOrden = servicioOrdenReal, servicioCuenta = servicioCuentaReal, almacenPropina = almacenPropinaLocal, almacenOrden = almacenOrdenLocal, analitica, almacenFiltros, espejo = espejoLocal, irAMesa }: PropsSesionMesa) {
  const entrada = useEntrada(codigo, servicio, espejo);
  const navigate = useNavigate();
  const { vista } = entrada;
  const [ordenAbierta, setOrdenAbierta] = useState(false);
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
  const menuALaVista = ruta.replace(/\/+$/, '') === `/m/${codigo}/menu`;
  // Sin red la entrada falla (no hay cookie ni `slug` que esperar). Si el espejo recuerda que este mismo código
  // fue de ese restaurante, el menú se pide igual: el service worker lo sirve de su copia y lo dice en pantalla.
  const sinConexionEntrada = vista.fase === 'error' && vista.clase === 'sin_conexion';
  const slugGuardado = useMemo(() => {
    if (!sinConexionEntrada) return null;
    const huella = espejo.leer();
    return huella?.slug && huella.mesa === marcaDeMesa(codigo) ? huella.slug : null;
  }, [sinConexionEntrada, espejo, codigo]);
  // Al volver la red `entrar` se reintenta y la vista pasa un instante por «cargando»: el menú de la copia sigue a
  // la vista hasta que haya mesa (sin esqueleto ni parpadeo). Una ref basta: sólo se lee al pintar.
  const copiaActiva = useRef<string | null>(null);
  if (vista.fase === 'lista') copiaActiva.current = null;
  else if (slugGuardado !== null) copiaActiva.current = slugGuardado;
  else if (vista.fase === 'error') copiaActiva.current = null;
  const slugCopia = copiaActiva.current;
  // Sin mesa pero con menú a la vista: la solicitud en espera, el restaurante cerrado, la mesa ocupada (F3-4, AC-38.2).
  const slugSinMesa = slugDeConsulta(entrada) ?? slugCopia;
  const menu = useControladorMenu({
    slug: vista.fase === 'lista' ? vista.sesion.restaurante.slug : slugSinMesa,
    servicio: servicioMenu,
    analitica,
    almacen: almacenFiltros,
    aLaVista: menuALaVista,
  });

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
    navigate(`/m/${codigo}/platillo/${id}`, { state: { desdeMenu: true } });
  };
  // Con un enlace directo no hay a dónde «regresar»: se sustituye el detalle por el menú, sin apilar otra entrada.
  const volverAlMenu = () => navigate(`/m/${codigo}/menu`, { replace: true });

  const enDetalle = ruta.startsWith(`/m/${codigo}/platillo/`);
  return (
    <>
    <Routes>
      <Route index element={<VistaEntrada entrada={entrada} aviso={avisoBienvenida} onVerMenu={() => navigate(`/m/${codigo}/menu`)} otraMesa={{ servicioOrden, irAMesa }} />} />
      <Route
        element={
          // Un enlace directo al menú o al detalle espera la entrada (cookie y mesa); si falla, el mismo fallo de siempre.
          vista.fase === 'lista' || slugSinMesa !== null ? (
            <MenuConCapa
              codigo={codigo}
              controlador={menu}
              mesa={vista.fase === 'lista' ? vista.sesion.mesa.numero : null}
              aviso={avisoMenu}
              onAbrir={abrirPlatillo}
              onVolver={() => navigate(`/m/${codigo}`)}
            />
          ) : (
            pantallaSinMesa(entrada, () => navigate(`/m/${codigo}/menu`), { servicioOrden, irAMesa })
          )
        }
      >
        <Route path="menu" element={null} />
        <Route path="platillo/:id" element={<RutaPlatillo servicio={servicioPlatillo} controlador={menu} analitica={analitica} onAgregar={(id, n) => orden.agregar(id, n)} onVerOrden={() => setOrdenAbierta(true)} avisoOrden={orden.aviso ? textoDeAviso(orden.aviso) : null} onVolver={volverAlMenu} />} />
      </Route>
      <Route path="*" element={<Navigate to={`/m/${codigo}`} replace />} />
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
    {vista.fase === 'lista' && (
      <HojaOrden
        abierta={ordenAbierta}
        onCerrar={() => setOrdenAbierta(false)}
        controlador={orden}
        estado={vista.estado}
        onAbrirPlatillo={(id) => {
          setOrdenAbierta(false);
          navigate(`/m/${codigo}/platillo/${id}`);
        }}
        onPedir={() => {
          setOrdenAbierta(false);
          navigate(`/m/${codigo}/menu`);
        }}
        onCerrarCuenta={() => {
          setOrdenAbierta(false);
          setCuentaAbierta(true);
        }}
        onAjustes={() => {
          setOrdenAbierta(false);
          setAjustesAbiertos(true);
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
function MenuConCapa({ codigo, controlador, ...resto }: Omit<PropsMenuVista, 'onAbrir'> & { codigo: string; onAbrir: (id: string) => void }) {
  const { pathname } = useLocation();
  const abierto = pathname.startsWith(`/m/${codigo}/platillo/`);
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
