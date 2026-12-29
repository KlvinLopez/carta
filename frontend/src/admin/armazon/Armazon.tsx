import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation, useSearchParams } from 'react-router-dom';

import { Boton, clasesBoton } from '../../compartido/componentes/Boton';
import { ErrorApi } from '../../compartido/http';
import { estilosPantalla as e } from '../../compartido/pantalla/Pantalla';
import { useSesion } from '../acceso/Sesion';
import { ToqueDelAviso } from '../avisos/ToqueDelAviso';
import { YaNoRecibe } from '../avisos/YaNoRecibe';
import c from '../gestion/Gestion.module.css';
import { EnlacesDelPanel } from '../textos/EnlacesDelPanel';
import { FranjaLegal } from '../textos/FranjaLegal';
import estilos from './Armazon.module.css';
import { EstadoVacio } from './EstadoVacio';
import { IconoAjustes, IconoMenu, IconoMesas, IconoPedidos, IconoPersonal } from './iconos';
import { RestauranteCerrado } from './RestauranteCerrado';
import { RestauranteProvider, useRestauranteActivo } from './RestauranteActivo';
import { SelectorRestaurante } from './SelectorRestaurante';

const SECCIONES: { ruta: string; etiqueta: string; icono: ReactNode }[] = [
  { ruta: 'menu', etiqueta: 'Menú', icono: <IconoMenu /> },
  { ruta: 'mesas', etiqueta: 'Mesas', icono: <IconoMesas /> },
  { ruta: 'personal', etiqueta: 'Personal', icono: <IconoPersonal /> },
  { ruta: 'pedidos', etiqueta: 'Pedidos', icono: <IconoPedidos /> },
  { ruta: 'ajustes', etiqueta: 'Ajustes', icono: <IconoAjustes /> },
];

/**
 * `?baja=<id>` es la vuelta de entrar otra vez: se mira ese restaurante y su sección de Ajustes abre la hoja (y quita el
 * parámetro). Si ya no está abierto, no hay hoja que abrir: se quita aquí, para que no salte al volver a abrirlo.
 */
function useVueltaDeLaBaja() {
  const { estado, elegir } = useRestauranteActivo();
  const [consulta, setConsulta] = useSearchParams();
  const baja = consulta.get('baja');
  // El id se aplica una sola vez: si nadie quita el parámetro (un gerente), no vuelve a mandar en qué se mira.
  const aplicada = useRef<string | null>(null);
  useEffect(() => {
    if (!baja || estado.tipo !== 'listo' || aplicada.current === baja) return;
    aplicada.current = baja;
    const abierto = estado.restaurantes.some((r) => r.id === baja);
    if (abierto || estado.bajas.some((b) => b.restaurante_id === baja)) elegir(baja);
    if (!abierto) {
      consulta.delete('baja');
      setConsulta(consulta, { replace: true });
    }
  }, [baja, estado]);
}

/**
 * Lo que se dice al volver a abrir: el anuncio, y el foco al título de la pantalla que queda (la del dado de baja, que lo
 * tenía, ya no está). Se olvida al ir a otra sección o a otro restaurante.
 */
function Reapertura({ nombre }: { nombre: string }) {
  const { olvidarReapertura } = useRestauranteActivo();
  const { pathname } = useLocation();
  const ruta = useRef(pathname);
  ruta.current = pathname;
  const enfocadaEn = useRef<string | null>(null);
  const aviso = useRef<HTMLParagraphElement>(null);
  const [texto, setTexto] = useState('');

  // La región entra vacía y se llena después: así el lector la anuncia.
  useEffect(() => setTexto(`${nombre} ya está funcionando`), [nombre]);
  useEffect(() => {
    const contenedor = aviso.current!.parentElement!;
    const enfocar = () => {
      const titulo = contenedor.querySelector('h1');
      if (!titulo) return false;
      titulo.tabIndex = -1;
      titulo.focus();
      enfocadaEn.current = ruta.current;
      return true;
    };
    if (enfocar()) return;
    // La pantalla viaja en su propio trozo: su título llega después.
    const observador = new MutationObserver(() => {
      if (enfocar()) observador.disconnect();
    });
    observador.observe(contenedor, { childList: true, subtree: true });
    return () => observador.disconnect();
  }, []);
  useEffect(() => {
    if (enfocadaEn.current !== null && pathname !== enfocadaEn.current) olvidarReapertura();
  }, [pathname]);

  return (
    <p ref={aviso} className={c.exito} role="status">
      {texto}
    </p>
  );
}

function Contenido() {
  const { estado, activo, cerrado, reabierto, olvidarReapertura, reintentar, reemplazar } = useRestauranteActivo();
  const { salir, saliendo } = useSesion();
  useVueltaDeLaBaja();
  const mirado = activo?.id ?? cerrado?.restaurante_id;
  useEffect(() => {
    if (reabierto && mirado && mirado !== reabierto) olvidarReapertura();
  }, [reabierto, mirado]);

  if (estado.tipo === 'cargando') {
    return (
      <div className={e.centrado} role="status" aria-live="polite">
        <div className={e.espera} aria-hidden="true" />
        <p className={e.texto}>Preparando tu panel…</p>
      </div>
    );
  }
  if (estado.tipo === 'error') {
    return (
      <EstadoVacio
        glifo="!"
        titulo="No pudimos cargar tu panel"
        accion={
          <div className={estilos.acciones}>
            <Boton onClick={reintentar}>Reintentar</Boton>
            <Boton variante="fantasma" conservarFoco cargando={saliendo} onClick={() => void salir()}>
              Salir
            </Boton>
          </div>
        }
      >
        {estado.mensaje}
      </EstadoVacio>
    );
  }
  if (estado.restaurantes.length === 0 && estado.bajas.length === 0) {
    return (
      <EstadoVacio
        glifo="C"
        titulo="Todavía no tienes un restaurante"
        accion={
          <div className={estilos.acciones}>
            <Link to="/admin/alta" className={clasesBoton()}>
              Crear mi restaurante
            </Link>
            <Boton variante="fantasma" conservarFoco cargando={saliendo} onClick={() => void salir()}>
              Salir
            </Boton>
          </div>
        }
      >
        Sube tu carta y en minutos tendrás tu menú, tus mesas y tus pedidos aquí.
      </EstadoVacio>
    );
  }
  if (cerrado) return <RestauranteCerrado key={cerrado.id} baja={cerrado} />;
  return (
    <>
      {activo && activo.id === reabierto && <Reapertura nombre={activo.nombre} />}
      {activo && <FranjaLegal key={activo.id} restaurante={activo} alCambiar={reemplazar} />}
      <YaNoRecibe />
      <Outlet />
    </>
  );
}

/**
 * ¿Ve los pedidos en vivo quien entró? El contrato no publica su rol: sólo el dueño (`propietario`, decisión pendiente de
 * Calvin) recibe 200 de `mesas-vivo`; con 404 «Pedidos» no se pinta, sin error ni reintento (como los aparatos). Con
 * cualquier otro fallo (sin red) se pinta: la pantalla misma reintenta.
 */
function usePedidosVisibles(): boolean {
  const { api } = useSesion();
  const { activo } = useRestauranteActivo();
  const [ocultos, setOcultos] = useState<ReadonlySet<string>>(new Set());
  const rid = activo?.id ?? null;
  useEffect(() => {
    if (!rid) return;
    const control = new AbortController();
    api.leerConVersion(`/admin/restaurantes/${encodeURIComponent(rid)}/mesas-vivo`, { signal: control.signal }).then(
      () => undefined,
      (error: unknown) => {
        if (!control.signal.aborted && error instanceof ErrorApi && error.estado === 404) setOcultos((o) => new Set([...o, rid]));
      },
    );
    return () => control.abort();
  }, [api, rid]);
  return rid === null || !ocultos.has(rid);
}

function Navegacion() {
  const pedidos = usePedidosVisibles();
  return (
    <nav className={estilos.navegacion} aria-label="Secciones del panel">
      {SECCIONES.filter(({ ruta }) => ruta !== 'pedidos' || pedidos).map(({ ruta, etiqueta, icono }) => (
        <NavLink key={ruta} to={`/admin/${ruta}`} className={estilos.enlace}>
          {icono}
          {etiqueta}
        </NavLink>
      ))}
    </nav>
  );
}

/** Dado de baja no hay secciones a las que ir: el panel va sin navegación. */
function Marco() {
  const { cerrado } = useRestauranteActivo();
  return (
    <div className={estilos.armazon}>
      {!cerrado && <Navegacion />}
      <main className={`pantalla ${estilos.contenido} ${cerrado ? estilos.sinNavegacion : ''}`}>
        <header className={estilos.cabecera}>
          <span className={estilos.marca}>Carta</span>
          <SelectorRestaurante />
        </header>
        <div className={e.lista}>
          <Contenido />
        </div>
        <EnlacesDelPanel />
      </main>
    </div>
  );
}

/** Armazón del panel del operador: cabecera con selector, contenido y navegación de cinco secciones. */
export default function Armazon() {
  // Con la cuenta como llave: si en esta pestaña entra otra (por ejemplo, desde otra pestaña, sin pasar por «sin
  // sesión»), nada de lo que se había leído de la anterior se queda en pantalla (T-4.69).
  const { estado } = useSesion();
  const cuenta = estado.tipo === 'con-sesion' ? estado.usuario.correo : null;
  return (
    <RestauranteProvider key={cuenta ?? ''}>
      <ToqueDelAviso />
      <Marco />
    </RestauranteProvider>
  );
}
