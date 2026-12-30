import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { Navigate, Route, Routes, useLocation, useMatch, useNavigate, useParams } from 'react-router-dom';

import { Avatar, Boton, Chip } from '../compartido/componentes';
import { ErrorApi } from '../compartido/http';
import { Cargando } from '../compartido/pantalla/Cargando';
import { Pantalla, estilosPantalla as e } from '../compartido/pantalla/Pantalla';
import { Agotado } from './Agotado';
import { AparatoNoAutorizado } from './AparatoNoAutorizado';
import { conAparato, MOTIVO_FIN_APARATO } from './aparato';
import { crearAlerta, type Alerta } from './alerta';
import { enlazarManifiesto } from './avisos/manifiesto';
import { crearServicioAvisosPersonal, type ServicioAvisosPersonal } from './avisos/servicio';
import { TarjetaAvisos } from './avisos/TarjetaAvisos';
import { useToqueDelAviso } from './avisos/toque';
import { useAvisosDelAparato, type BajaPendiente } from './avisos/useAvisosDelAparato';
import { useDeOtrasMesas } from './deOtrasMesas';
import { DetalleMesa } from './DetalleMesa';
import { leerEnlaceDeEsteTelefono, soltarEnlaceDeEsteTelefono } from './enlace';
import { Entrada } from './Entrada';
import { anotarEntrada, hayEntradaVigente, olvidarEntrada } from './entradaEnEsteTelefono';
import { LoDeOtrasMesas } from './LoDeOtrasMesas';
import { Mesas } from './Mesas';
import { Pedidos } from './Pedidos';
import { usePagosSinRegistrar } from './pagosSinRegistrar';
import estilos from './Personal.module.css';
import { FALTA_AVISAR_QUE_SALISTE, useSalidaPendiente } from './salidaPendiente';
import { crearServicioOp, type ServicioOp } from './servicio';
import { MOTIVO_FIN } from './textos';
import { pedidosPorServir } from './estado';
import { Turno } from './Turno';
import { useSonidoSinMovimiento } from './sinMovimiento';
import { UsarEsteTelefono } from './UsarEsteTelefono';
import { useAhora } from './useAhora';
import { usePiso } from './usePiso';
import { QueMesaLlama } from './QueMesaLlama';
import { useRutasPiso } from './rutasPiso';

const servicioPorOmision = crearServicioOp();
const avisosPorOmision = crearServicioAvisosPersonal();
/** Lo que dice la entrada cuando la tarjeta de avisos manda a escribir el PIN. */
export const MOTIVO_PIN_PARA_AVISOS = 'Escribe tu PIN y vuelve a tocar «Activar avisos».';

/**
 * Área del personal (`/staff/:slug`): entrada con PIN, lista de mesas y llamadas, detalle de mesa, «Agotado» y,
 * para el capitán, la pestaña *Turno* (P06 y P07 simplificadas; el ciclo de la mesa llega con T-3.16).
 */
export default function AreaPersonal() {
  return <AppPersonal servicio={servicioPorOmision} />;
}

interface PropsApp {
  servicio: ServicioOp;
  alerta?: Alerta;
  avisos?: ServicioAvisosPersonal;
}

/**
 * La dirección de «Pedidos» (T-4.154) y la de «Turno» (T-4.129). La raíz es «Mesas», y el detalle de una mesa también es
 * de «Mesas».
 */
function useRutasDeSeccion(): { pedidos: string; turno: string } {
  const { mesas } = useRutasPiso();
  return { pedidos: `${mesas}/pedidos`, turno: `${mesas}/turno` };
}

export function AppPersonal({ servicio: servicioCrudo, alerta: alertaDada, avisos = avisosPorOmision }: PropsApp) {
  const { slug = '' } = useParams<{ slug: string }>();
  const navegar = useNavigate();
  const rutas = useRutasPiso();
  const seccion = useRutasDeSeccion();
  const enTurno = useMatch(seccion.turno) !== null;
  const enPedidos = useMatch(seccion.pedidos) !== null;
  // Por encima de las pantallas: el aviso se toca también con la app en la entrada con PIN.
  useToqueDelAviso(slug);
  useEffect(() => {
    enlazarManifiesto(`/staff/${slug}`);
    return () => enlazarManifiesto('/');
  }, [slug]);
  const alerta = useMemo(() => alertaDada ?? crearAlerta(), [alertaDada]);
  useEffect(() => () => alerta.soltar(), [alerta]);
  // El panel se intenta primero sólo si alguien entró aquí hace menos de lo que dura su cookie; si no, pedir el piso y
  // la línea sería un 401 seguro (T-4.69). Un 401 manda a la entrada; un 403 `APARATO_NO_AUTORIZADO` (de cualquier ruta,
  // o el `fin` de la línea) manda al aviso del aparato, que no es lo mismo.
  // «Salir» olvida esa marca también sin red, así que la cookie que sigue viva no abre el piso (T-4.71).
  const [dentro, setDentro] = useState(() => hayEntradaVigente(slug));
  const [sinAparato, setSinAparato] = useState(false);
  const [motivo, setMotivo] = useState<string | null>(null);
  const [ciclo, setCiclo] = useState(0);
  // «Usar este teléfono» (T-4.64): mientras se pregunta no se pinta ni se pide nada más, tampoco un código.
  const [enlace, setEnlace] = useState(leerEnlaceDeEsteTelefono);
  const [enlaceSinUso, setEnlaceSinUso] = useState(enlace?.secreto === null);
  useEffect(() => {
    // El mismo enlace abierto en una pestaña que ya estaba aquí no recarga la página: sólo cambia el fragmento.
    const alCambiar = () => {
      const nuevo = leerEnlaceDeEsteTelefono();
      setEnlace(nuevo);
      setEnlaceSinUso(nuevo?.secreto === null);
    };
    window.addEventListener('hashchange', alCambiar);
    return () => window.removeEventListener('hashchange', alCambiar);
  }, []);
  const soltarEnlace = useCallback((sinUso: boolean) => {
    soltarEnlaceDeEsteTelefono();
    setEnlace(null);
    setEnlaceSinUso(sinUso);
  }, []);
  // Una respuesta que salió antes de volver a autorizar el aparato no lo vuelve a tumbar.
  const generacion = useRef(0);
  const vivo = useRef(true);
  useEffect(() => {
    vivo.current = true;
    return () => {
      vivo.current = false;
    };
  }, []);
  const servicio = useMemo(
    () =>
      conAparato(
        servicioCrudo,
        () => generacion.current,
        (g) => {
          if (vivo.current && g === generacion.current) setSinAparato(true);
        },
        // Este teléfono ya servía: «Ese enlace ya no sirve» no se guarda para cuando deje de servir, horas después.
        () => {
          if (vivo.current) setEnlaceSinUso(false);
        },
      ),
    [servicioCrudo],
  );

  const salida = useSalidaPendiente(servicio);
  const { alEntrar } = salida;
  const servicioDeEntrada = useMemo<ServicioOp>(() => ({ ...servicio, entrar: (...de) => alEntrar(() => servicio.entrar(...de)) }), [servicio, alEntrar]);
  // Sin aparato, la entrada anterior ya no vale: una autorización nueva pide el PIN (AC-41.13).
  useEffect(() => {
    if (sinAparato) olvidarEntrada(slug);
  }, [sinAparato, slug]);

  const salir = useCallback((texto: string | null) => {
    olvidarEntrada(slug);
    setMotivo(texto);
    setDentro(false);
  }, [slug]);
  const alSinAparato = useCallback(() => setSinAparato(true), []);
  const porRenovar = useRef(false);
  const porQuitar = useRef<BajaPendiente>({ falta: false, enCamino: null });
  // En el mismo toque: se apunta, se manda y se vuelve a la entrada. Nada de aquí espera a la red (AC-45.32).
  const cerrarSesion = () => {
    salida.salir();
    salir(null);
  };

  // El aparato quedó autorizado (AC-41.2, AC-41.15): sin volver a escanear nada, a la lista de nombres y el teclado de PIN.
  const alAutorizar = () => {
    generacion.current += 1;
    olvidarEntrada(slug);
    soltarEnlace(false);
    setSinAparato(false);
    setMotivo(null);
    setCiclo((c) => c + 1);
    setDentro(false);
  };

  if (enlace?.secreto) {
    return (
      <UsarEsteTelefono
        key={enlace.secreto}
        servicio={servicioCrudo}
        slug={slug}
        secreto={enlace.secreto}
        onAutorizado={alAutorizar}
        onSeguir={() => soltarEnlace(false)}
        onNoSirve={() => soltarEnlace(true)}
      />
    );
  }
  if (sinAparato) return <AparatoNoAutorizado servicio={servicioCrudo} slug={slug} onAutorizado={alAutorizar} enlaceSinUso={enlaceSinUso} />;
  if (!dentro) {
    return (
      <Entrada
        servicio={servicioDeEntrada}
        slug={slug}
        motivo={motivo}
        pendiente={salida.fallo ? FALTA_AVISAR_QUE_SALISTE : null}
        onEntrar={() => {
          // Con PIN se empieza en «Mesas»; el enlace a una mesa se respeta.
          if (enTurno || enPedidos) navegar(rutas.mesas, { replace: true });
          anotarEntrada(slug);
          setMotivo(null);
          setCiclo((c) => c + 1);
          setDentro(true);
        }}
      />
    );
  }
  return <Panel key={ciclo} slug={slug} servicio={servicio} avisos={avisos} alerta={alerta} onSalir={salir} onSinAparato={alSinAparato} onCerrarSesion={cerrarSesion} porRenovar={porRenovar} porQuitar={porQuitar} />;
}

interface PropsPanel {
  slug: string;
  servicio: ServicioOp;
  avisos: ServicioAvisosPersonal;
  alerta: Alerta;
  onSalir: (motivo: string | null) => void;
  onSinAparato: () => void;
  onCerrarSesion: () => void;
  porRenovar: MutableRefObject<boolean>;
  porQuitar: MutableRefObject<BajaPendiente>;
}

function Panel({ slug, servicio, avisos: servicioAvisos, alerta, onSalir, onSinAparato, onCerrarSesion, porRenovar, porQuitar }: PropsPanel) {
  // La sección sale de la dirección, así que «atrás» y recargar la respetan.
  const rutas = useRutasPiso();
  const seccion = useRutasDeSeccion();
  const navegar = useNavigate();
  const { key: navegacion, state } = useLocation();
  const desdeLaLista = (state as { desdeLaLista?: boolean } | null)?.desdeLaLista === true;
  const enTurno = useMatch(seccion.turno) !== null;
  const enPedidos = useMatch(seccion.pedidos) !== null;
  const enOtraSeccion = enTurno || enPedidos;
  const enLista = useMatch(rutas.mesas) !== null;
  // «Atrás» no llega al instante: hasta que llegue, un segundo toque retrocedería dos pasos, a la mesa de antes.
  const volviendo = useRef(false);
  useEffect(() => {
    volviendo.current = false;
  }, [enOtraSeccion]);
  const [agotado, setAgotado] = useState(false);
  const alFin = useCallback((m: string) => (m === MOTIVO_FIN_APARATO ? onSinAparato() : onSalir(MOTIVO_FIN[m] ?? null)), [onSalir, onSinAparato]);
  // El único punto de decisión de un 401: `SESION_REVOCADA` (PIN, rol o autorización del aparato) lleva el mismo texto que el `fin` de la línea.
  const alNoAutorizado = useCallback(
    (error?: unknown) => (error instanceof ErrorApi && error.estado === 401 && error.codigo === 'SESION_REVOCADA' ? alFin('sesion_revocada') : onSalir(null)),
    [onSalir, alFin],
  );
  const piso = usePiso({ servicio, alerta, alNoAutorizado, alFin });
  const ahora = useAhora(piso.desfaseMs);
  const sonaron = useSonidoSinMovimiento(piso, alerta, ahora);
  // Por encima de las rutas: un pago que no consta sigue a la vista al salir de la mesa. Se vacía con el panel, al volver al PIN.
  const pagos = usePagosSinRegistrar(piso.mesas?.mesas);
  const deOtras = useDeOtrasMesas();
  const avisos = useAvisosDelAparato({ servicio: servicioAvisos, alNoAutorizado, onSinAparato, porRenovar, porQuitar });
  // Con cada navegación, no con cada ruta: el aviso de la mesa que ya se ve también se toca para verla (AC-45.34).
  useEffect(() => setAgotado(false), [navegacion]);
  const yo = piso.mesas?.yo;
  // Una cookie de otro restaurante no abre el panel bajo esta URL: se pide el PIN de aquí (la cookie vieja se sustituye).
  const otroRestaurante = yo !== undefined && yo.restaurante.slug !== slug;
  useEffect(() => {
    if (otroRestaurante) onSalir(null);
  }, [otroRestaurante, onSalir]);
  if (otroRestaurante) return <Cargando texto="Cargando…" />;

  if (!piso.mesas) {
    if (piso.aviso) {
      return (
        <Pantalla>
          <header className={e.encabezado}>
            <span className={e.marca}>Carta</span>
            <h1 className={e.titulo}>Mesas</h1>
          </header>
          <p className={estilos.aviso} role="status">
            {piso.aviso === 'red' ? 'Sin conexión. Reintentando…' : 'No pudimos cargar las mesas. Reintentando…'}
          </p>
        </Pantalla>
      );
    }
    return <Cargando texto="Cargando las mesas…" />;
  }

  function irAMesas() {
    if (enLista) return;
    // Si a «Pedidos» o a «Turno» se llegó desde la lista, es un paso atrás: ir y volver no amontona historial.
    if (!enOtraSeccion || !desdeLaLista) return void navegar(rutas.mesas);
    if (volviendo.current) return;
    volviendo.current = true;
    navegar(-1);
  }
  function irA(ruta: string, yaEsta: boolean) {
    if (yaEsta) return;
    // Entre «Pedidos» y «Turno» se sustituye: de cualquiera de las dos, «Mesas» sigue a un paso atrás.
    if (enOtraSeccion) navegar(ruta, { replace: true, state: { desdeLaLista } });
    else navegar(ruta, { state: { desdeLaLista: enLista } });
  }

  const persona = yo?.persona ?? null;
  const esCapitan = persona?.rol === 'capitan';
  const puedeAgotar = yo?.permisos.includes('marcar_agotado') ?? false;
  // Sin las comandas todavía no hay cuántas: un «0» diría que todo está servido (AC-50.30).
  const porServir = piso.comandas ? pedidosPorServir(piso.mesas.mesas, piso.comandas.comandas).length : null;
  return (
    <Pantalla>
      <QueMesaLlama piso={piso} ahora={ahora} sonaron={sonaron} enLista={!enOtraSeccion} enPedidos={enPedidos} />
      <header className={estilos.cabecera} data-bajo-franja="">
        <div className={estilos.cabeceraFila}>
          <div className={estilos.quien}>
            <Avatar nombre={persona?.nombre ?? yo?.restaurante.nombre ?? 'Carta'} tamano="chico" />
            <div>
              <p className={e.sobretitulo}>{yo?.restaurante.nombre}</p>
              <h2>{persona?.nombre ?? 'Dueño'}</h2>
            </div>
          </div>
          {esCapitan && <Chip tono="dorado">Capitán</Chip>}
        </div>
        <div className={estilos.acciones}>
          {puedeAgotar && (
            <Boton compacto variante="secundario" onClick={() => setAgotado(true)}>
              Agotado
            </Boton>
          )}
          <Boton compacto variante="fantasma" onClick={() => onSalir(null)}>
            Cambiar de persona
          </Boton>
          <Boton compacto variante="fantasma" onClick={onCerrarSesion}>
            Salir
          </Boton>
        </div>
        {piso.aviso && (
          <p className={estilos.aviso} role="status" data-empuja="">
            {piso.aviso === 'red' ? 'Sin conexión. Reintentando… Lo que ves es lo último que llegó.' : 'El servidor no responde. Reintentando…'}
          </p>
        )}
        <div className={estilos.pestanas} role="group" aria-label="Secciones">
          <Chip activo={!enOtraSeccion} onClick={irAMesas}>
            Mesas
          </Chip>
          <Chip activo={enPedidos} onClick={() => irA(seccion.pedidos, enPedidos)}>
            {porServir === null ? 'Pedidos' : `Pedidos\u00a0· ${porServir}`}
          </Chip>
          {esCapitan && (
            <Chip activo={enTurno} onClick={() => irA(seccion.turno, enTurno)}>
              Turno
            </Chip>
          )}
        </div>
      </header>
      <LoDeOtrasMesas deOtras={deOtras} pagos={pagos} mesas={piso.mesas.mesas} comandas={piso.comandas?.comandas ?? []} enLista={!enOtraSeccion} />
      <Routes>
        <Route
          index
          element={
            <Mesas
              servicio={servicio}
              piso={piso}
              pagos={pagos}
              deOtras={deOtras}
              ahora={ahora}
              alNoAutorizado={alNoAutorizado}
              antesDeLasMesas={<TarjetaAvisos avisos={avisos} onPedirPin={() => onSalir(MOTIVO_PIN_PARA_AVISOS)} />}
            />
          }
        />
        <Route path="pedidos" element={<Pedidos servicio={servicio} piso={piso} deOtras={deOtras} ahora={ahora} alNoAutorizado={alNoAutorizado} />} />
        <Route path="turno" element={esCapitan ? <Turno servicio={servicio} version={piso.version} alNoAutorizado={alNoAutorizado} /> : <Navigate replace to={rutas.mesas} />} />
        <Route path="mesa/:mesaId" element={<DetalleMesa servicio={servicio} piso={piso} pagos={pagos} deOtras={deOtras} ahora={ahora} alNoAutorizado={alNoAutorizado} />} />
      </Routes>
      {puedeAgotar && <Agotado servicio={servicio} abierta={agotado} onCerrar={() => setAgotado(false)} alNoAutorizado={alNoAutorizado} />}
    </Pantalla>
  );
}
