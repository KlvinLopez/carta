import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';

import { Avatar, Boton, Chip, HojaInferior, Rotulo, Tarjeta, useEnfriamientoTrasCambio } from '../compartido/componentes';
import { ErrorApi } from '../compartido/http';
import { Cargando } from '../compartido/pantalla/Cargando';
import { ETIQUETA_ESTADO, estadoVisual, estatusDe, hayRecordatorio, minutosDesde, textoMinutos } from './estado';
import { Confirmar } from './Confirmar';
import { HojaLlave, mismaLlave, type LlaveEnPantalla } from './HojaLlave';
import estilos from './Personal.module.css';
import { useRutasPiso } from './rutasPiso';
import type { ComandaOp, LlamadaOp, LlaveDada, MesaDetalleOp, MiembroOp, Permiso, ServicioPiso, SolicitudOp } from './servicio';
import { TarjetaComensal, nombreDe } from './TarjetaComensal';
import { clasificarFallo, dinero, pesos } from './textos';
import type { Piso } from './usePiso';

interface Props {
  servicio: ServicioPiso;
  piso: Piso;
  ahora: number;
  alNoAutorizado: (error?: unknown) => void;
}

type Vista = { fase: 'cargando' } | { fase: 'lista'; detalle: MesaDetalleOp } | { fase: 'no_existe' } | { fase: 'error'; mensaje: string };

/** Lo que espera confirmación en una hoja inferior. Sólo ids: lo vigente se lee de `detalle` en cada render. */
type Hoja =
  | { tipo: 'validar'; miembroId: string; /** El total que se mostró al tocar: si cambia, se pide tocar de nuevo. */ visto: number }
  | { tipo: 'cerrar_todas' }
  /** `sesionId` es la sesión que se vio al abrir la hoja; `solicitudId`, la tarjeta de la que salió (ofrecer cerrar, AC-33.10). */
  | { tipo: 'limpia'; sesionId: string; solicitudId?: string }
  | { tipo: 'liberar'; sesionId: string; /** Si había consumo por pagar al abrirla: si cambia con la hoja abierta, el primer toque sólo lo enseña. */ conCargos: boolean; solicitudId?: string }
  /**
   * «Dar entrada» a una mesa que antes pide cerrar la sesión (AC-42.18): `sesionId` es la sesión que se vio al tocar y la que
   * se manda, nunca la vigente. `por` dice qué se ve primero: «Mesa limpia» (pagada), «Reabrir» o «Liberar» (cuenta
   * cerrada) o «Liberar» (2 h en rojo; ahí dar la entrada a esa misma sesión queda como secundaria).
   */
  | { tipo: 'cerrar_primero'; sesionId: string; por: 'pagada' | 'cuenta_cerrada' | 'rojo'; conCargos: boolean }
  | { tipo: 'regresar' }
  | { tipo: 'correcciones'; miembroId: string }
  | { tipo: 'quitar'; miembroId: string }
  | { tipo: 'perdio'; miembroId: string }
  | { tipo: 'pasar'; miembroId: string }
  | { tipo: 'cancelar'; itemId: string };

/** AC-42.18: la sesión lleva «2 h en rojo» (`cerrar_primero_min` del servidor, sin acciones) y conviene cerrarla antes de dar la entrada. */
const hayRojoDeDos = (mesa: MesaDetalleOp['mesa'], cerrarPrimeroMin: number | null | undefined, ahora: number) => {
  if (mesa.estado !== 'abierta' || cerrarPrimeroMin == null) return false;
  const minutos = minutosDesde(mesa.ultima_accion_en ?? mesa.abierta_en, ahora);
  return minutos !== null && minutos >= cerrarPrimeroMin;
};

/** ¿Hay consumo por pagar que nadie validó? (lo que hace que liberar sea «con cargos») */
const conCargosDe = (d: MesaDetalleOp) => d.miembros.some((x) => x.cuenta.estado !== 'retirado' && x.cuenta.estado !== 'pagada' && x.cuenta.consumo_centavos > 0);

/** AC-33.10: ofrecer cerrar la sesión anterior sólo para una solicitud de motivo `rojo` y mientras la mesa siga en rojo. */
const ofreceCerrar = (motivo: string, enRojo: boolean) => motivo === 'rojo' && enRojo;

/** Una hoja que salió de la tarjeta de una solicitud sólo vale mientras esa solicitud siga ahí y se siga ofreciendo cerrar. */
const sigueOfreciendo = (solicitudId: string | undefined, d: MesaDetalleOp, enRojo: boolean) =>
  solicitudId === undefined || d.solicitudes.some((x) => x.id === solicitudId && ofreceCerrar(x.motivo, enRojo));

/** ¿Sigue teniendo sentido la hoja con la mesa tal como está ahora? Si no, se cierra con el aviso de «la mesa cambió». */
function hojaVigente(h: Hoja, d: MesaDetalleOp, enRojo: boolean, enRojoDeDos: boolean): boolean {
  const m = (id: string) => d.miembros.find((x) => x.id === id);
  switch (h.tipo) {
    case 'validar':
      return m(h.miembroId)?.cuenta.estado === 'cuenta_cerrada';
    case 'cerrar_todas':
      return d.mesa.estado === 'abierta';
    case 'limpia':
      return d.mesa.sesion_id === h.sesionId && d.mesa.estado === 'pagada' && sigueOfreciendo(h.solicitudId, d, enRojo);
    case 'liberar':
      return d.mesa.sesion_id === h.sesionId && sigueOfreciendo(h.solicitudId, d, enRojo);
    case 'cerrar_primero':
      return d.mesa.sesion_id === h.sesionId && (h.por === 'rojo' ? d.mesa.estado === 'abierta' && enRojoDeDos : d.mesa.estado === h.por);
    case 'regresar':
      return d.mesa.marcada != null;
    case 'correcciones':
    case 'quitar':
    case 'perdio':
    case 'pasar': {
      const e = m(h.miembroId)?.cuenta.estado;
      return e !== undefined && e !== 'retirado' && e !== 'pagada';
    }
    case 'cancelar':
      return d.comandas.some((c) => c.estado === 'abierta' && c.por_comensal.some((p) => p.items.some((i) => i.item_id === h.itemId && i.estado === 'vigente')));
  }
}

/** El motivo de una solicitud en palabras de mesero; un motivo que no conocemos no lleva texto. */
const MOTIVOS_SOLICITUD: Record<string, string> = {
  entrada_cerrada: 'la entrada está cerrada',
  rojo: 'la mesa lleva mucho sin movimiento',
  fuera_de_horario: 'fuera de horario',
  muchas_entradas: 'muchas entradas desde la misma red',
};
const textoMotivo = (motivo: string): string => Object.hasOwn(MOTIVOS_SOLICITUD, motivo) ? MOTIVOS_SOLICITUD[motivo]! : '';

const ETIQUETA_COMANDA = { abierta: 'Nueva', atendida: 'En cocina', servida: 'Servida', cancelada: 'Cancelada' } as const;

/** `/staff/:slug/mesa/:mesaId` (y `/admin/pedidos/mesa/:mesaId` para el dueño, T-3.7): el ciclo de la mesa, sus cuentas, las solicitudes y las correcciones. */
export function DetalleMesa({ servicio, piso, ahora, alNoAutorizado }: Props) {
  const { mesaId = '' } = useParams<{ mesaId: string }>();
  const rutas = useRutasPiso();
  const navegar = useNavigate();
  const [vista, setVista] = useState<Vista>({ fase: 'cargando' });
  const [haciendo, setHaciendo] = useState<ReadonlySet<string>>(new Set());
  const enVuelo = useRef(new Set<string>());
  const [falloLectura, setFalloLectura] = useState(false);
  const [fallo, setFallo] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [hoja, setHoja] = useState<Hoja | null>(null);
  /** La llave que se está enseñando (AC-42.4): sólo en el estado de esta pantalla, nunca en el navegador ni en un registro (AC-42.11). */
  const [llave, setLlave] = useState<LlaveEnPantalla | null>(null);
  const pedida = useRef(0);
  /** Lecturas del detalle que siguen en vuelo (las invalidadas también, hasta que terminan). */
  const leyendo = useRef(0);
  /** Cuántas escrituras de `vista` van (lecturas aplicadas y resultados de acciones): una acción que salió antes de la última no pinta lo viejo. */
  const escrituras = useRef(0);
  const permisos: readonly Permiso[] = piso.mesas?.yo.permisos ?? [];
  const puede = (p: Permiso) => permisos.includes(p);

  const cargar = useCallback(
    async (signal?: AbortSignal) => {
      const mio = ++pedida.current;
      leyendo.current++;
      try {
        const detalle = await servicio.mesa(mesaId, signal);
        if (mio === pedida.current && !signal?.aborted) {
          escrituras.current++;
          setFalloLectura(false);
          setVista({ fase: 'lista', detalle });
        }
      } catch (error) {
        if (signal?.aborted || mio !== pedida.current) return;
        if (error instanceof ErrorApi && error.estado === 401) return alNoAutorizado(error);
        if (error instanceof ErrorApi && error.estado === 404) return setVista({ fase: 'no_existe' });
        setFalloLectura(true);
        setVista((v) => (v.fase === 'lista' ? v : { fase: 'error', mensaje: clasificarFallo(error).texto }));
      } finally {
        leyendo.current--;
      }
    },
    [servicio, mesaId, alNoAutorizado],
  );

  // Una lectura al abrir y otra con cada lectura que aplicó el piso (por aviso del canal o por su respaldo).
  useEffect(() => {
    const control = new AbortController();
    void cargar(control.signal);
    return () => control.abort();
  }, [cargar, piso.version]);

  /**
   * Una acción de la mesa. La respuesta es la mesa ya cambiada: se pinta al instante, sin esperar al canal. Con 409 de
   * «ya está hecho» o con la sesión ya no vigente se recarga la mesa y se avisa sin asustar; los demás 409 llevan el
   * mensaje del servidor tal cual.
   */
  async function ejecutar(
    clave: string,
    hacer: () => Promise<MesaDetalleOp | ComandaOp | LlamadaOp | LlaveDada>,
    permiso?: Permiso,
    /** Un fallo que la pantalla resuelve de otra manera que con su mensaje: devuelve lo que hay que hacer **después** de releer la mesa. */
    alFallar?: (error: unknown) => (() => void) | null,
  ) {
    // Una clave a la vez: un doble toque no manda dos peticiones (el estado llega tarde: la guarda es la ref).
    if (enVuelo.current.has(clave)) return;
    enVuelo.current.add(clave);
    setHaciendo(new Set(enVuelo.current));
    setHoja(null);
    setFallo(null);
    setAviso(null);
    const salio = escrituras.current;
    let resultado: MesaDetalleOp | ComandaOp | LlamadaOp | LlaveDada | null = null;
    /** El permiso que exigía la acción, si el servidor la rechazó con un 404 (T-3.13 lo responde a quien ya no puede). */
    let rechazada: Permiso | null = null;
    let despues: (() => void) | null = null;
    try {
      resultado = await hacer();
    } catch (error) {
      if (error instanceof ErrorApi && error.estado === 401) return alNoAutorizado(error);
      despues = alFallar?.(error) ?? null;
      const f = clasificarFallo(error);
      // Un 404 puede ser «la mesa cambió» o «ya no tienes ese permiso»: tras recargar el piso, si el permiso se fue, se dice.
      if (error instanceof ErrorApi && error.estado === 404 && permiso) rechazada = permiso;
      if (despues) {
        // Resuelto por la pantalla: sin mensaje de error.
      } else if (f.tipo === 'error') setFallo(f.texto);
      else setAviso(f.texto);
    } finally {
      enVuelo.current.delete(clave);
      setHaciendo(new Set(enVuelo.current));
    }
    // La llave no es de la mesa: no hay nada que pintar de ella en la vista. Lo que cambió es el piso («Entraron N de M»):
    // se invalidan las lecturas en vuelo y se vuelve a leer, como con cualquier otra acción.
    if (resultado && 'cifras' in resultado) {
      escrituras.current++;
      pedida.current++;
      await Promise.all([cargar(), piso.recargar()]);
      return;
    }
    // Si desde que salió ya se aplicó una lectura (el canal trajo algo más nuevo), la respuesta de la acción es vieja: se
    // vuelve a leer en vez de pintarla. Si no, se pinta ya y se invalidan las lecturas que seguían en vuelo.
    if (resultado && escrituras.current === salio) {
      // La lectura que volaba puede ser más nueva que esta respuesta (otro cambió algo después): se invalida para que no
      // la pise, y se lanza otra que sólo la confirma.
      const habiaLectura = leyendo.current > 0;
      escrituras.current++;
      pedida.current++;
      if (habiaLectura) void cargar();
      if ('mesa' in resultado) setVista({ fase: 'lista', detalle: resultado });
      else {
        const hecho = resultado;
        setVista((v) =>
          v.fase !== 'lista'
            ? v
            : {
                fase: 'lista',
                detalle: {
                  ...v.detalle,
                  comandas: v.detalle.comandas.map((c) => (c.id === hecho.id && 'secuencia' in hecho ? hecho : c)),
                  llamadas: v.detalle.llamadas.map((l) => (l.id === hecho.id && !('secuencia' in hecho) ? hecho : l)),
                },
              },
        );
      }
      if (!piso.enLinea()) await piso.recargar();
      return;
    }
    await Promise.all([cargar(), piso.recargar()]);
    despues?.();
    // La marca vale sólo para esta recarga: si ya no tiene el permiso que la acción exigía, se dice; si no, sigue «la mesa cambió».
    if (rechazada && !(piso.permisosVigentes() ?? permisos).includes(rechazada)) setAviso('Ya no puedes hacer esto.');
  }

  // La hoja abierta se cierra con el aviso de «la mesa cambió» si lo que confirmaba ya no existe o ya no aplica.
  const detalleVigente = vista.fase === 'lista' ? vista.detalle : null;
  const enRojoVigente = detalleVigente !== null && piso.mesas ? estatusDe(detalleVigente.mesa, piso.mesas.ajustes, ahora)?.color === 'rojo' : false;
  const enRojoDeDosVigente = detalleVigente !== null && piso.mesas ? hayRojoDeDos(detalleVigente.mesa, piso.mesas.ajustes.cerrar_primero_min, ahora) : false;
  const hojaSigue = hoja !== null && detalleVigente !== null && hojaVigente(hoja, detalleVigente, enRojoVigente, enRojoDeDosVigente);
  useEffect(() => {
    if (hoja !== null && detalleVigente !== null && !hojaSigue) {
      setHoja(null);
      setAviso('Esta mesa cambió mientras la veías. Ya la actualizamos.');
    }
  }, [hoja, detalleVigente, hojaSigue]);

  // La llave se dio sobre la sesión que se vio. Con la mesa libre no había ninguna: en cuanto alguien entra con esa llave la
  // mesa abre su sesión y la llave la adopta (si no, «Dar otra llave» seguiría mandando `null` y daría 409). Si la llave del
  // piso es de otro, o la sesión ya no es la que se vio, la hoja se cierra y las cifras se borran.
  const mesaVigente = detalleVigente?.mesa;
  useEffect(() => {
    if (llave === null || mesaVigente === undefined) return;
    const sesionNueva = mesaVigente.sesion_id;
    if (llave.sesionId === null) {
      if (!sesionNueva) return;
      const enCurso = mesaVigente.llave_en_curso;
      // Sin llave en el piso (gastada o vencida) tampoco hay otra: la sesión nueva es la que abrió la nuestra.
      if (enCurso == null || mismaLlave(enCurso.vence_en, llave.venceEn)) setLlave({ ...llave, sesionId: sesionNueva });
      else {
        setLlave(null);
        setAviso('Esta mesa cambió mientras la veías. Ya la actualizamos.');
      }
    } else if (sesionNueva !== llave.sesionId) {
      setLlave(null);
      setAviso('Esta mesa cambió mientras la veías. Ya la actualizamos.');
    }
  }, [llave, mesaVigente]);

  if (vista.fase === 'cargando') return <Cargando texto="Abriendo la mesa…" />;
  const volver = (
    <Boton variante="fantasma" compacto onClick={() => navegar(rutas.mesas)}>
      ← Mesas
    </Boton>
  );
  if (vista.fase === 'no_existe' || vista.fase === 'error') {
    return (
      <section className={estilos.seccion}>
        {volver}
        <p className={vista.fase === 'error' ? estilos.error : estilos.vacio} role="alert">
          {vista.fase === 'error' ? vista.mensaje : 'Esta mesa ya no existe.'}
        </p>
      </section>
    );
  }

  const { detalle } = vista;
  const { mesa } = detalle;
  const sesion = mesa.sesion_id;
  const estado = estadoVisual(mesa, detalle.comandas);
  const pendientes = detalle.llamadas.filter((l) => !l.atendida_en);
  const enMesa = detalle.miembros.filter((m) => m.cuenta.estado !== 'retirado');
  const estatus = piso.mesas ? estatusDe(mesa, piso.mesas.ajustes, ahora) : null;
  const recordatorio = piso.mesas ? hayRecordatorio(estatus, piso.mesas.ajustes) : false;
  const hayListos = detalle.miembros.some((m) => m.cuenta.estado === 'pidiendo' && m.orden === 'lista');
  const hayCargosSinPagar = enMesa.some((m) => m.cuenta.estado !== 'pagada' && m.cuenta.consumo_centavos > 0);
  const dudas = mesa.dudas ?? 0;
  const hayFlotante = detalle.miembros.some((m) => m.cuenta.estado === 'flotante');
  const quedanPidiendo = (excepto: string) => detalle.miembros.some((m) => m.id !== excepto && m.cuenta.estado === 'pidiendo');
  const sesionActual = (hacer: (s: string) => Promise<MesaDetalleOp>) => () => (sesion ? hacer(sesion) : Promise.resolve(detalle));

  /** «Dar entrada»: manda la sesión que se vio (`null` con la mesa libre) y guarda la llave sólo en el estado de la pantalla. */
  const darEntrada = (sesionVista: string | null, cupo?: number) =>
    void ejecutar('dar_entrada', async () => {
      const dada = await servicio.darEntrada(mesa.id, sesionVista, cupo);
      setLlave({ sesionId: sesionVista, datos: dada, venceEn: dada.vence_en, cupo: dada.cupo, mesaNumero: dada.mesa_numero });
      return dada;
    }, undefined, (error) => {
      // La mesa cambió entre ver y tocar (B2): se abre «Cerrar primero» con la sesión que se vio, tras releer la mesa.
      if (sesionVista === null || !(error instanceof ErrorApi) || error.estado !== 409 || error.codigo !== 'CERRAR_PRIMERO') return null;
      const por = error.detalles?.estado;
      if (por !== 'pagada' && por !== 'cuenta_cerrada') return null;
      return () => setHoja({ tipo: 'cerrar_primero', sesionId: sesionVista, por, conCargos: false });
    });
  const alDarEntrada = () => {
    if (!sesion) return darEntrada(null);
    // Con la cuenta cerrada o pagada, o con 2 h en rojo, primero se cierra la sesión (AC-42.18).
    if (mesa.estado === 'pagada' || mesa.estado === 'cuenta_cerrada') return setHoja({ tipo: 'cerrar_primero', sesionId: sesion, por: mesa.estado, conCargos: hayCargosSinPagar });
    if (hayRojoDeDos(mesa, piso.mesas?.ajustes.cerrar_primero_min, ahora)) return setHoja({ tipo: 'cerrar_primero', sesionId: sesion, por: 'rojo', conCargos: hayCargosSinPagar });
    darEntrada(sesion);
  };
  const botonDarEntrada = (
    <Boton compacto variante={enMesa.length === 0 ? 'primario' : 'secundario'} cargando={haciendo.has('dar_entrada')} onClick={alDarEntrada}>
      Dar entrada
    </Boton>
  );

  const acciones = {
    cerrar: (m: MiembroOp) => void ejecutar(m.id, sesionActual((s) => servicio.cerrarCuenta(m.id, s)), 'cerrar_cuenta_comensal'),
    reabrir: (m: MiembroOp) => void ejecutar(m.id, sesionActual((s) => servicio.reabrirCuenta(m.id, s)), 'reabrir'),
    validar: (m: MiembroOp) => setHoja({ tipo: 'validar', miembroId: m.id, visto: m.cuenta.total_a_cobrar_centavos }),
    correcciones: (m: MiembroOp) => setHoja({ tipo: 'correcciones', miembroId: m.id }),
  };

  return (
    <section className={estilos.seccion} aria-label={`Mesa ${mesa.numero}`}>
      {volver}
      <div className={estilos.cabeceraFila}>
        <h2>Mesa {mesa.numero}</h2>
        <Chip tono={estado === 'lista' ? 'vino' : estado === 'en_cocina' ? 'dorado' : estado === 'cuenta_cerrada' || estado === 'pagada' ? 'exito' : 'neutro'}>
          {ETIQUETA_ESTADO[estado]}
        </Chip>
      </div>
      {estatus && (
        <span className={estilos.estatus} data-estatus={estatus.color}>
          {estatus.minutos} min sin acciones
        </span>
      )}
      {fallo && (
        <p className={estilos.error} role="alert">
          {fallo}
        </p>
      )}
      {falloLectura && (
        <p className={estilos.estado} role="status">
          No pudimos actualizar esta mesa. Seguimos intentando.
        </p>
      )}
      {aviso && (
        <p className={estilos.estado} role="status">
          {aviso}
        </p>
      )}
      {pendientes.map((l) => (
        <Tarjeta key={l.id} className={estilos.llamada}>
          <div>
            <strong>{l.motivo === 'mesa_por_limpiar' ? `Mesa ${mesa.numero}: alguien quiere sentarse. Márcala limpia` : 'La mesa llama'}</strong>
            <span>{textoMinutos(minutosDesde(l.creada_en, ahora))}</span>
          </div>
          {l.motivo === 'mesa_por_limpiar' && sesion && puede('mesa_limpia') && mesa.estado === 'pagada' ? (
            <Boton compacto cargando={haciendo.has('limpia')} onClick={() => setHoja({ tipo: 'limpia', sesionId: sesion })}>
              Mesa limpia
            </Boton>
          ) : (
            <Boton compacto cargando={haciendo.has(l.id)} onClick={() => void ejecutar(l.id, () => servicio.atenderLlamada(l.id))}>
              Atender
            </Boton>
          )}
        </Tarjeta>
      ))}
      {sesion && recordatorio && (
        <Tarjeta className={estilos.recordatorio}>
          <strong>Llevan {estatus?.minutos} min sin acciones. ¿Todo bien con la mesa?</strong>
          <Boton compacto cargando={haciendo.has('todo_bien')} onClick={() => void ejecutar('todo_bien', sesionActual((s) => servicio.todoBien(mesa.id, s)))}>
            Todo bien con la mesa
          </Boton>
        </Tarjeta>
      )}
      {detalle.solicitudes.length > 0 && (
        <section className={estilos.seccion} aria-label="Solicitudes de entrada">
          <h3>
            {detalle.solicitudes.length === 1 ? '1 solicitud' : `${detalle.solicitudes.length} solicitudes`}
          </h3>
          {detalle.solicitudes.map((x) => {
            const cerrar: 'limpia' | 'liberar' | null =
              !sesion || !ofreceCerrar(x.motivo, estatus?.color === 'rojo') ? null : mesa.estado === 'pagada' ? (puede('mesa_limpia') ? 'limpia' : null) : !hayCargosSinPagar || puede('liberar_con_cargos') ? 'liberar' : null;
            return (
              <TarjetaSolicitud
                key={x.id}
                solicitud={x}
                cerrar={cerrar}
                puedeResolver={puede('resolver_solicitud')}
                haciendo={haciendo}
                cerrando={hoja?.tipo === 'limpia' || hoja?.tipo === 'liberar' ? hoja.solicitudId === x.id : false}
                servicio={servicio}
                ejecutar={ejecutar}
                alCerrar={() =>
                  setHoja(cerrar === 'limpia' ? { tipo: 'limpia', sesionId: sesion!, solicitudId: x.id } : { tipo: 'liberar', sesionId: sesion!, conCargos: hayCargosSinPagar, solicitudId: x.id })
                }
              />
            );
          })}
        </section>
      )}
      {mesa.marcada && (
        <Tarjeta className={`${estilos.llamada} ${estilos.marca}`} aria-label="Mesa marcada">
          <div>
            <strong>Marcada: no había nadie</strong>
            <span>
              {mesa.marcada.por_nombre ? `La marcó ${mesa.marcada.por_nombre}` : mesa.marcada.por === 'dueno' ? 'La marcó el dueño' : 'La marcó el personal'} ·{' '}
              {textoMinutos(minutosDesde(mesa.marcada.marcada_en, ahora))}. Pide la llave hasta que el dueño la regrese.
            </span>
          </div>
          {servicio.regresar && (
            <Boton compacto cargando={haciendo.has('regresar')} onClick={() => setHoja({ tipo: 'regresar' })}>
              Regresar la mesa
            </Boton>
          )}
        </Tarjeta>
      )}
      {sesion && dudas > 0 && (
        <Tarjeta className={estilos.recordatorio} aria-label="Dudas de la mesa">
          <strong>
            Dijeron «No lo conozco» de {dudas === 1 ? 'un comensal' : `${dudas} comensales`}. Revisa quién es: quítalo de la mesa o toca «Todo bien».
          </strong>
          <Boton compacto cargando={haciendo.has('todo_bien')} onClick={() => void ejecutar('todo_bien', sesionActual((s) => servicio.todoBien(mesa.id, s)))}>
            Todo bien
          </Boton>
        </Tarjeta>
      )}
      {!sesion && (
        <div className={estilos.barra} role="group" aria-label="Acciones de la mesa">
          {botonDarEntrada}
        </div>
      )}
      {sesion && (
        <div className={estilos.barra} role="group" aria-label="Acciones de la mesa">
          {botonDarEntrada}
          {hayListos && (
            <Boton compacto cargando={haciendo.has('ronda')} onClick={() => void ejecutar('ronda', sesionActual((s) => servicio.mandarRonda(mesa.id, s)))}>
              Mandar la ronda
            </Boton>
          )}
          {mesa.estado === 'abierta' && puede('cerrar_cuentas_mesa') && enMesa.length > 0 && (
            <Boton compacto variante="secundario" cargando={haciendo.has('cerrar_todas')} onClick={() => setHoja({ tipo: 'cerrar_todas' })}>
              Cerrar todas las cuentas
            </Boton>
          )}
          {mesa.estado === 'cuenta_cerrada' && puede('reabrir') && (
            <Boton compacto variante="secundario" cargando={haciendo.has('reabrir')} onClick={() => void ejecutar('reabrir', sesionActual((s) => servicio.reabrirMesa(mesa.id, s)), 'reabrir')}>
              Reabrir la mesa
            </Boton>
          )}
          {mesa.estado === 'pagada' && puede('mesa_limpia') && (
            <Boton compacto cargando={haciendo.has('limpia')} onClick={() => setHoja({ tipo: 'limpia', sesionId: sesion })}>
              Mesa limpia
            </Boton>
          )}
          {puede('cambiar_entrada') && (
            <Boton
              compacto
              variante="fantasma"
              cargando={haciendo.has('entrada')}
              onClick={() => void ejecutar('entrada', sesionActual((s) => servicio.cambiarEntrada(mesa.id, s, !mesa.entrada_cerrada)), 'cambiar_entrada')}
            >
              {mesa.entrada_cerrada ? 'Abrir la entrada' : 'Cerrar la entrada'}
            </Boton>
          )}
          {(!hayCargosSinPagar || puede('liberar_con_cargos')) && (
            <Boton compacto variante="fantasma" cargando={haciendo.has('liberar')} onClick={() => setHoja({ tipo: 'liberar', sesionId: sesion, conCargos: hayCargosSinPagar })}>
              {hayCargosSinPagar ? 'Liberar con cargos' : 'Liberar la mesa'}
            </Boton>
          )}
        </div>
      )}
      {mesa.entrada_cerrada && <p className={estilos.estado}>La entrada está cerrada: quien escanee pedirá permiso.</p>}
      {detalle.miembros.length > 0 && (
        <section className={estilos.seccion} aria-label="Comensales">
          <h3>
            {mesa.estado === 'cuenta_cerrada' || mesa.estado === 'pagada' ? 'Comensales' : `Comensales · ${mesa.listos} de ${mesa.comensales} listos`}
          </h3>
          {detalle.miembros
            .filter((m) => m.cuenta.estado !== 'retirado')
            .map((m) => (
              <TarjetaComensal key={m.id} miembro={m} puede={puede} acciones={acciones} haciendo={haciendo} />
            ))}
        </section>
      )}
      {detalle.comandas.length === 0 ? (
        <p className={estilos.vacio}>Sin comandas todavía.</p>
      ) : (
        [...detalle.comandas]
          .sort((a, b) => b.secuencia - a.secuencia)
          .map((c) => (
            <Comanda
              key={c.id}
              comanda={c}
              ahora={ahora}
              haciendo={haciendo}
              onAccion={ejecutar}
              servicio={servicio}
              puedeCancelar={puede('cancelar_item') && sesion === c.sesion_id}
              onCancelar={(itemId) => setHoja({ tipo: 'cancelar', itemId })}
            />
          ))
      )}
      <Hojas
        hoja={hojaSigue ? hoja : null}
        alCerrar={() => setHoja(null)}
        detalle={detalle}
        puede={puede}
        quedanPidiendo={quedanPidiendo}
        hayFlotante={hayFlotante}
        alHacer={(clave, fn, permiso) => void ejecutar(clave, sesionActual(fn), permiso)}
        alHacerEn={(sesionId, clave, fn, permiso) => void ejecutar(clave, () => fn(sesionId), permiso)}
        alDarEntrada={darEntrada}
        alRegresar={() => void ejecutar('regresar', () => servicio.regresar!(mesa.id))}
        servicio={servicio}
        abrir={setHoja}
      />
      {llave && (
        <HojaLlave
          llave={llave}
          enCurso={mesa.llave_en_curso ?? null}
          desfaseMs={piso.desfaseMs}
          cargando={haciendo.has('dar_entrada')}
          fallo={fallo}
          alDarOtra={(cupo) => darEntrada(llave.sesionId, cupo)}
          alVencer={() => setLlave((l) => (l ? { ...l, datos: null } : l))}
          alCerrar={() => setLlave(null)}
        />
      )}
    </section>
  );
}

interface PropsTarjetaSolicitud {
  solicitud: SolicitudOp;
  /** Qué se ofrece primero (AC-33.10): cerrar la sesión anterior, o nada. */
  cerrar: 'limpia' | 'liberar' | null;
  puedeResolver: boolean;
  haciendo: ReadonlySet<string>;
  /** La hoja de confirmar el cierre, abierta desde esta tarjeta. */
  cerrando: boolean;
  servicio: ServicioPiso;
  ejecutar: (clave: string, hacer: () => Promise<MesaDetalleOp>, permiso?: Permiso) => Promise<void>;
  alCerrar: () => void;
}

/** La tarjeta de una solicitud de entrada: quién, por qué y, en rojo, cerrar la sesión anterior antes de aprobar. */
function TarjetaSolicitud({ solicitud: x, cerrar, puedeResolver, haciendo, cerrando, servicio, ejecutar, alCerrar }: PropsTarjetaSolicitud) {
  // Los botones cambian de lugar cuando la mesa cruza el umbral del rojo: el toque que venía en camino no cuenta.
  const enfriando = useEnfriamientoTrasCambio(cerrar);
  const motivo = textoMotivo(x.motivo);
  // Cerrar y aprobar no van a la vez: si «Aprobar» gana el candado, la persona entra a la sesión vieja y la liberación la cierra después.
  const cerrandoAhora = haciendo.has('liberar') || haciendo.has('limpia') || cerrando;
  const resolviendo = haciendo.has(x.id);
  return (
    <Tarjeta className={estilos.llamada}>
      <div>
        <strong>{x.alias}</strong>
        <span>quiere entrar a la mesa{motivo ? ` · ${motivo}` : ''}</span>
      </div>
      {puedeResolver && (
        <div className={estilos.barra}>
          {cerrar && (
            <Boton compacto cargando={haciendo.has(cerrar)} disabled={resolviendo} onClick={alCerrar}>
              {cerrar === 'limpia' ? 'Mesa limpia' : 'Liberar'}
            </Boton>
          )}
          <Boton
            compacto
            variante={cerrar ? 'secundario' : 'primario'}
            cargando={resolviendo}
            disabled={cerrandoAhora}
            aria-label={`Aprobar a ${x.alias}`}
            onClick={() => {
              if (enfriando()) return;
              void ejecutar(x.id, () => servicio.aprobar(x.id), 'resolver_solicitud');
            }}
          >
            Aprobar
          </Boton>
          <Boton
            compacto
            variante="secundario"
            cargando={resolviendo}
            disabled={cerrandoAhora}
            aria-label={`Rechazar a ${x.alias}`}
            onClick={() => {
              if (enfriando()) return;
              void ejecutar(x.id, () => servicio.rechazar(x.id), 'resolver_solicitud');
            }}
          >
            Rechazar
          </Boton>
        </div>
      )}
    </Tarjeta>
  );
}

interface PropsHojas {
  hoja: Hoja | null;
  alCerrar: () => void;
  detalle: MesaDetalleOp;
  puede: (p: Permiso) => boolean;
  quedanPidiendo: (excepto: string) => boolean;
  hayFlotante: boolean;
  servicio: ServicioPiso;
  alHacer: (clave: string, fn: (sesion: string) => Promise<MesaDetalleOp>, permiso?: Permiso) => void;
  /** Como `alHacer`, pero con la sesión que vio la hoja: si ya no es la vigente, el servidor responde 409 `SESION_NO_VIGENTE`. */
  alHacerEn: (sesionId: string, clave: string, fn: (sesion: string) => Promise<MesaDetalleOp>, permiso?: Permiso) => void;
  /** «Dar entrada» a la sesión que vio la hoja (la de «Cerrar primero»: AC-42.18). */
  alDarEntrada: (sesionId: string | null) => void;
  alRegresar: () => void;
  abrir: (h: Hoja) => void;
}

function Hojas({ hoja, alCerrar, detalle, puede, quedanPidiendo, hayFlotante, servicio, alHacer, alHacerEn, alDarEntrada, alRegresar, abrir }: PropsHojas) {
  const mesa = detalle.mesa;
  if (!hoja) return null;
  const miembro = 'miembroId' in hoja ? detalle.miembros.find((x) => x.id === hoja.miembroId) : undefined;
  switch (hoja.tipo) {
    case 'validar': {
      const m = miembro!;
      const c = m.cuenta;
      const total = c.total_a_cobrar_centavos;
      // El comensal puede cambiar su propina hasta que el personal valide: si el total cambió con la hoja abierta, no se
      // confirma con el toque que venía en camino; se muestra el total nuevo y se pide tocar de nuevo.
      const cambio = hoja.visto !== total;
      return (
        <Confirmar
          abierta
          onCerrar={alCerrar}
          titulo={`Validar el pago de ${nombreDe(m)}`}
          descripcion={`consumo ${pesos(c.consumo_centavos)} · propina ${pesos(c.propina_centavos ?? 0)} · cobrar ${pesos(total)}`}
          etiqueta={cambio ? `Ver el total nuevo (${pesos(total)})` : `Sí, cobré ${pesos(total)}`}
          onConfirmar={() => (cambio ? abrir({ tipo: 'validar', miembroId: m.id, visto: total }) : alHacer(m.id, (s) => servicio.validarPago(m.id, s), 'validar_pago'))}
        >
          {cambio && (
            <p className={estilos.estado} role="status">
              La cuenta cambió mientras confirmabas: ahora son {pesos(total)}.
            </p>
          )}
          <p className={estilos.nota}>Carta no cobra: sólo registra que ya cobraste. La propina se anota a tu nombre.</p>
        </Confirmar>
      );
    }
    case 'cerrar_todas':
      return (
        <Confirmar
          abierta
          onCerrar={alCerrar}
          titulo="Cerrar todas las cuentas"
          descripcion="Se cierra la cuenta de cada comensal y se descarta lo que no confirmó."
          etiqueta="Cerrar todas"
          onConfirmar={() => alHacer('cerrar_todas', (s) => servicio.cerrarCuentasMesa(mesa.id, s), 'cerrar_cuentas_mesa')}
        >
          {hayFlotante && <p className={estilos.nota}>Hay una cuenta flotante: primero hay que liberarla con cargos o pasarla.</p>}
        </Confirmar>
      );
    case 'limpia':
      return (
        <Confirmar
          abierta
          onCerrar={alCerrar}
          titulo={`Mesa ${mesa.numero} limpia`}
          descripcion="Termina la sesión y deja pasar a quien esté esperando."
          etiqueta="Sí, está limpia"
          onConfirmar={() => alHacerEn(hoja.sesionId, 'limpia', (s) => servicio.mesaLimpia(mesa.id, s), 'mesa_limpia')}
        />
      );
    case 'liberar':
      return (
        <HojaLiberar
          hoja={hoja}
          detalle={detalle}
          alCerrar={alCerrar}
          abrir={abrir}
          alLiberar={(conCargos, motivo) => alHacerEn(hoja.sesionId, 'liberar', (s) => servicio.liberar(mesa.id, s, conCargos, motivo), conCargos ? 'liberar_con_cargos' : undefined)}
        />
      );
    case 'cerrar_primero': {
      const conCargos = conCargosDe(detalle);
      const puedeLiberar = !conCargos || puede('liberar_con_cargos');
      const liberar = (
        <Boton ancho variante={hoja.por === 'rojo' ? 'primario' : 'secundario'} onClick={() => abrir({ tipo: 'liberar', sesionId: hoja.sesionId, conCargos })}>
          <Rotulo>{conCargos ? 'Liberar con cargos' : 'Liberar'}</Rotulo>
        </Boton>
      );
      return (
        <HojaInferior
          abierta
          onCerrar={alCerrar}
          titulo={`Mesa ${mesa.numero}: ciérrala primero`}
          descripcion={
            hoja.por === 'pagada'
              ? 'La mesa ya pagó y nadie la marcó limpia. Márcala limpia y luego da la entrada.'
              : hoja.por === 'cuenta_cerrada'
                ? 'La cuenta está cerrada: reábrela o libera la mesa y luego da la entrada.'
                : 'Lleva mucho sin movimiento: libérala y luego da la entrada, o dala a esta misma sesión.'
          }
        >
          <div className={estilos.hoja}>
            {hoja.por === 'pagada' &&
              (puede('mesa_limpia') ? (
                <Boton ancho onClick={() => abrir({ tipo: 'limpia', sesionId: hoja.sesionId })}>
                  Mesa limpia
                </Boton>
              ) : (
                <p className={estilos.nota}>Pide a quien pueda marcarla limpia.</p>
              ))}
            {hoja.por === 'cuenta_cerrada' && puede('reabrir') && (
              <Boton ancho onClick={() => alHacerEn(hoja.sesionId, 'reabrir', (s) => servicio.reabrirMesa(mesa.id, s), 'reabrir')}>
                Reabrir la mesa
              </Boton>
            )}
            {hoja.por !== 'pagada' && puedeLiberar && liberar}
            {hoja.por !== 'pagada' && !puedeLiberar && <p className={estilos.nota}>Hay consumo por pagar: pide a un capitán que la libere con cargos.</p>}
            {hoja.por === 'rojo' && (
              <Boton ancho variante="fantasma" onClick={() => alDarEntrada(hoja.sesionId)}>
                Dar entrada a esta sesión
              </Boton>
            )}
            <Boton ancho variante="fantasma" onClick={alCerrar}>
              Ahora no
            </Boton>
          </div>
        </HojaInferior>
      );
    }
    case 'regresar':
      return (
        <Confirmar
          abierta
          onCerrar={alCerrar}
          titulo={`Regresar la mesa ${mesa.numero}`}
          descripcion="Quita la marca «No había nadie»: la mesa vuelve a recibir a quien escanee como cualquier otra."
          etiqueta="Sí, regresarla"
          onConfirmar={alRegresar}
        />
      );
    case 'quitar': {
      const m = miembro!;
      return (
        <Confirmar
          abierta
          onCerrar={alCerrar}
          titulo={`Quitar a ${nombreDe(m)}`}
          descripcion="Sale de la mesa y su teléfono lo sabe. Sólo si no responde por ningún platillo."
          etiqueta="Quitar de la mesa"
          onConfirmar={() => alHacer(m.id, (s) => servicio.quitar(m.id, s), 'quitar_comensal')}
        />
      );
    }
    case 'perdio': {
      const m = miembro!;
      const sola = !quedanPidiendo(m.id);
      return (
        <Confirmar
          abierta
          onCerrar={alCerrar}
          titulo={`${nombreDe(m)} perdió su lugar`}
          descripcion="Sale de la mesa y su cuenta queda flotante: sigue debiendo lo que pidió."
          etiqueta="Perdió su lugar"
          onConfirmar={() => alHacer(m.id, (s) => servicio.perdioSuLugar(m.id, s), 'quitar_comensal')}
        >
          {sola && <p className={estilos.nota}>Nadie más sigue pidiendo: su cuenta quedará flotante y sólo se libera con «Liberar con cargos».</p>}
        </Confirmar>
      );
    }
    case 'cancelar': {
      const nombre = detalle.comandas.flatMap((c) => c.por_comensal.flatMap((p) => p.items)).find((i) => i.item_id === hoja.itemId)?.nombre ?? 'el platillo';
      return (
        <Confirmar
          abierta
          onCerrar={alCerrar}
          titulo={`Cancelar ${nombre}`}
          descripcion="Sólo antes de que la cocina empiece. Deja de contar en la cuenta."
          etiqueta="Cancelar el platillo"
          onConfirmar={() => alHacer(hoja.itemId, (s) => servicio.cancelarItem(hoja.itemId, s), 'cancelar_item')}
        />
      );
    }
    case 'pasar': {
      const origen = miembro!;
      const destinos = detalle.miembros.filter((m) => m.id !== origen.id && m.cuenta.estado === 'pidiendo');
      return (
        <HojaInferior abierta onCerrar={alCerrar} titulo={`Pasar la cuenta de ${nombreDe(origen)}`} descripcion="Todos sus cargos pasan a quien elijas, sin que tenga que aceptar.">
          <div className={estilos.hoja}>
            {destinos.length === 0 ? (
              <p className={estilos.nota}>Nadie más sigue pidiendo en la mesa.</p>
            ) : (
              destinos.map((d) => (
                <Boton key={d.id} ancho variante="secundario" onClick={() => alHacer(origen.id, (s) => servicio.pasarCuenta(origen.id, s, d.id), 'pasar_cuenta')}>
                  Pasar a {nombreDe(d)}
                </Boton>
              ))
            )}
            <Boton ancho variante="fantasma" onClick={alCerrar}>
              Ahora no
            </Boton>
          </div>
        </HojaInferior>
      );
    }
    case 'correcciones': {
      const m = miembro!;
      const cargos = m.cuenta.partidas.some((p) => p.estado === 'vigente');
      return (
        <HojaInferior abierta onCerrar={alCerrar} titulo={`Correcciones de ${nombreDe(m)}`} descripcion={cargos ? 'Tiene platillos pedidos.' : 'No tiene platillos pedidos.'}>
          <div className={estilos.hoja}>
            {puede('quitar_comensal') && !cargos && (
              <Boton ancho variante="secundario" onClick={() => abrir({ tipo: 'quitar', miembroId: m.id })}>
                Quitar de la mesa
              </Boton>
            )}
            {puede('pasar_cuenta') && cargos && (
              <Boton ancho variante="secundario" onClick={() => abrir({ tipo: 'pasar', miembroId: m.id })}>
                Pasar la cuenta
              </Boton>
            )}
            {puede('quitar_comensal') && cargos && m.cuenta.estado === 'pidiendo' && (
              <Boton ancho variante="secundario" onClick={() => abrir({ tipo: 'perdio', miembroId: m.id })}>
                Perdió su lugar
              </Boton>
            )}
            <Boton ancho variante="fantasma" onClick={alCerrar}>
              Cerrar
            </Boton>
          </div>
        </HojaInferior>
      );
    }
  }
}

interface PropsHojaLiberar {
  hoja: Extract<Hoja, { tipo: 'liberar' }>;
  detalle: MesaDetalleOp;
  alCerrar: () => void;
  abrir: (h: Hoja) => void;
  alLiberar: (conCargos: boolean, motivo?: 'no_habia_nadie') => void;
}

/** Liberar la mesa. Sin consumo por pagar se puede decir «No había nadie» (AC-42.20): la mesa queda marcada hasta que el dueño la regrese. */
function HojaLiberar({ hoja, detalle, alCerrar, abrir, alLiberar }: PropsHojaLiberar) {
  const [nadie, setNadie] = useState(false);
  const conCargos = hoja.conCargos;
  // Si el consumo por pagar cambió con la hoja abierta, el toque que venía en camino no libera: se enseña lo nuevo.
  const ahoraConCargos = conCargosDe(detalle);
  const cambio = ahoraConCargos !== conCargos;
  const verConCargos = cambio ? ahoraConCargos : conCargos;
  return (
    <Confirmar
      abierta
      onCerrar={alCerrar}
      titulo={verConCargos ? 'Liberar con cargos' : 'Liberar la mesa'}
      descripcion={
        verConCargos
          ? 'Queda anotada como «liberada sin pago verificado»: hay consumo que nadie validó.'
          : 'La mesa no tiene consumo por pagar: se libera y todos salen de ella.'
      }
      etiqueta={cambio ? 'Ver cómo quedó' : verConCargos ? 'Liberar con cargos' : 'Liberar'}
      onConfirmar={() => (cambio ? abrir({ ...hoja, conCargos: ahoraConCargos }) : alLiberar(conCargos, !conCargos && nadie ? 'no_habia_nadie' : undefined))}
    >
      {!verConCargos && (
        <Boton ancho variante={nadie ? 'primario' : 'fantasma'} aria-pressed={nadie} onClick={() => setNadie((v) => !v)}>
          No había nadie en la mesa
        </Boton>
      )}
      {!verConCargos && nadie && <p className={estilos.nota}>La mesa queda marcada y pide la llave hasta que el dueño la regrese.</p>}
    </Confirmar>
  );
}

interface PropsComanda {
  comanda: ComandaOp;
  ahora: number;
  haciendo: ReadonlySet<string>;
  servicio: ServicioPiso;
  puedeCancelar: boolean;
  onAccion: (clave: string, hacer: () => Promise<ComandaOp | LlamadaOp | MesaDetalleOp>) => Promise<void>;
  onCancelar: (itemId: string) => void;
}

function Comanda({ comanda, ahora, haciendo, servicio, puedeCancelar, onAccion, onCancelar }: PropsComanda) {
  // «Atender» y «Servida» comparten botón y lugar: un toque que llega justo después del cambio no ejecuta la acción contraria.
  const enfriando = useEnfriamientoTrasCambio(comanda.estado);
  return (
    <Tarjeta className={estilos.comanda} aria-label={`Comanda ${comanda.secuencia}`}>
      <div className={estilos.comandaCabeza}>
        <strong>Comanda {comanda.secuencia}</strong>
        <Chip tono={comanda.estado === 'abierta' ? 'vino' : comanda.estado === 'atendida' ? 'dorado' : 'neutro'}>{ETIQUETA_COMANDA[comanda.estado]}</Chip>
        {/* El paso de «Nueva» a «En cocina» a «Servida» se anuncia (un cambio en una región viva; no al montarse). */}
        <span className={estilos.soloLectores} role="status">
          Comanda {comanda.secuencia}: {ETIQUETA_COMANDA[comanda.estado]}
        </span>
      </div>
      <span className={estilos.nota}>
        {textoMinutos(minutosDesde(comanda.creada_en, ahora))}
        {comanda.atendida_por ? ` · atendió ${comanda.atendida_por}` : ''}
      </span>
      {comanda.telefonos_en_la_mesa != null && (
        <span className={estilos.nota}>{comanda.telefonos_en_la_mesa === 1 ? '1 teléfono en la mesa' : `${comanda.telefonos_en_la_mesa} teléfonos en la mesa`}</span>
      )}
      {comanda.confirma_en_la_mesa && <Chip tono="dorado">Confirma en la mesa</Chip>}
      {comanda.por_comensal.map((p) => (
        <div key={p.miembro_id} className={estilos.comensal}>
          <h4>
            <Avatar nombre={p.alias} tamano="chico" /> {p.alias}
          </h4>
          <ul>
            {p.items.map((i) => (
              <li key={i.item_id} className={i.estado === 'cancelado_personal' ? estilos.cancelado : undefined}>
                {i.cantidad} × {i.nombre}
                {i.notas && <span className={estilos.nota}> — {i.notas}</span>}
                {i.estado === 'cancelado_personal' && <span className={estilos.nota}> (cancelado)</span>}
                {i.estado === 'vigente' && comanda.estado === 'abierta' && puedeCancelar && (
                  <Boton compacto variante="fantasma" aria-label={`Cancelar ${i.nombre} de ${p.alias}`} onClick={() => onCancelar(i.item_id)}>
                    Cancelar
                  </Boton>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
      <span className={estilos.total}>Total estimado {dinero(comanda.total_estimado)}</span>
      {/* El mismo botón con otro rótulo («Atender» → «Servida»): el cambio de estado se ve sin que la pantalla se mueva. */}
      {(comanda.estado === 'abierta' || comanda.estado === 'atendida') && (
        <Boton
          ancho
          variante={comanda.estado === 'abierta' ? 'primario' : 'secundario'}
          cargando={haciendo.has(comanda.id)}
          conservarFoco
          onClick={() => {
            if (enfriando()) return;
            void onAccion(comanda.id, () => (comanda.estado === 'abierta' ? servicio.atenderComanda(comanda.id) : servicio.servirComanda(comanda.id)));
          }}
        >
          <Rotulo>{comanda.estado === 'abierta' ? 'Atender' : 'Servida'}</Rotulo>
        </Boton>
      )}
    </Tarjeta>
  );
}
