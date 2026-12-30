import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';

import { Avatar, Boton, Chip, HojaInferior, Rotulo, Tarjeta, useEnfriamientoTrasCambio } from '../compartido/componentes';
import { ErrorApi } from '../compartido/http';
import { Cargando } from '../compartido/pantalla/Cargando';
import { estatusDe, faseDe, hayRecordatorio, minutosDesde, rotulosDeFase, textoMinutos } from './estado';
import { Confirmar } from './Confirmar';
import { apunta, useConservarVista, useRecienMovido } from './conservarVista';
import { yaSobra, type DeOtrasMesas, type DichoConTexto } from './deOtrasMesas';
import { HojaLlave, mismaLlave, type LlaveEnPantalla } from './HojaLlave';
import { HojaValidarPago, type HojaValidar } from './HojaValidarPago';
import { ESPERA_TRAS_MOVERSE_MS } from './Mesas';
import { deOtroGrupo, type PagoSinRegistrar, type PagosSinRegistrar } from './pagosSinRegistrar';
import estilos from './Personal.module.css';
import { useRutasPiso } from './rutasPiso';
import type { ComandaOp, LlamadaOp, LlaveDada, MesaDetalleOp, MiembroOp, Permiso, ServicioPiso } from './servicio';
import { useAlPedirLaMesa } from './releerMesa';
import { alguienConsumio, avisoSinMoverse, cuentaEnLaMesa, desdeUltimaAccion, enCerrarPrimero, minutosPorRevisar, porCobrarCentavos, type AjustesDelPiso } from './sinMovimiento';
import { TarjetaComensal, nombreDe } from './TarjetaComensal';
import { clasificarFallo, dinero, pesos, QUIEN_LIBERA_CON_CARGOS, sinRespuesta, textoDeLectura, VALIDAR_EN_OTRA_VERSION, type FalloDeAccion } from './textos';
import type { Piso } from './usePiso';
import { useRepetirLectura } from './useRepetirLectura';

interface Props {
  servicio: ServicioPiso;
  piso: Piso;
  /** Los pagos que no consta que quedaron, guardados por encima de las rutas. */
  pagos: PagosSinRegistrar;
  /** Lo que contesta una acción cuando su mesa ya no se ve. */
  deOtras: DeOtrasMesas;
  ahora: number;
  alNoAutorizado: (error?: unknown) => void;
}

/** Lo leído dice de qué mesa es, también cuando no trae detalle: el panel cambia de mesa sin volver a montar la pantalla. */
type Vista = { fase: 'cargando' } | ({ mesaId: string } & ({ fase: 'lista'; detalle: MesaDetalleOp } | { fase: 'no_existe' } | { fase: 'error'; mensaje: string }));
const CARGANDO: Vista = { fase: 'cargando' };

/**
 * «Cerrar la cuenta» y «Cerrar todas las cuentas» (AC-30.16): `sesionId` es la que se vio al tocar y la que se manda.
 * `enLaMesa`, la cuenta que había quedado en la mesa al abrirla: si aparece o desaparece, la hoja cambiaría de botón sola.
 * `ultimaAccion` sólo cuando se abre porque la mesa no se movía (el aviso o «cerrar primero»): si se mueve, ya no aplica.
 */
type HojaCerrarTodas = { tipo: 'cerrar_todas'; sesionId: string; enLaMesa: string | null; ultimaAccion?: string | null };

/** La hoja de cerrar con lo que se ve en `d` al tocar; `porSinMovimiento` si la abrió el aviso de una mesa quieta. */
const hojaCerrar = (d: MesaDetalleOp, sesionId: string, porSinMovimiento = false): HojaCerrarTodas => ({
  tipo: 'cerrar_todas',
  sesionId,
  enLaMesa: cuentaEnLaMesa(d)?.id ?? null,
  ...(porSinMovimiento ? { ultimaAccion: desdeUltimaAccion(d.mesa) } : {}),
});

/** Lo que espera confirmación en una hoja inferior. Sólo ids y lo que se vio al tocar: lo vigente se lee de `detalle` en cada render. */
type Hoja =
  | HojaValidar
  | HojaCerrarTodas
  /** `sesionId` es la sesión que se vio al abrir la hoja: la que se manda, nunca la vigente. */
  | { tipo: 'limpia'; sesionId: string }
  | { tipo: 'liberar'; sesionId: string; /** Si había consumo por pagar al abrirla: si cambia con la hoja abierta, el primer toque sólo lo enseña. */ conCargos: boolean }
  /**
   * «Dar entrada» a una mesa que antes pide cerrar la sesión (AC-42.18): `sesionId` es la sesión que se vio al tocar y la que
   * se manda, nunca la vigente. `por` dice qué se ve primero: «Mesa limpia» (pagada), «Reabrir» o «Liberar» (cuenta
   * cerrada) o, sin movimiento desde los minutos de cerrar primero, «Cerrar la cuenta», ir a la cuenta que quedó en la mesa
   * o «Liberar» si nadie consumió (ahí dar la entrada a esa misma sesión queda como secundaria).
   */
  | { tipo: 'cerrar_primero'; sesionId: string; por: 'pagada' | 'cuenta_cerrada' | 'sin_movimiento' }
  | { tipo: 'regresar' }
  | { tipo: 'correcciones'; miembroId: string }
  | { tipo: 'quitar'; miembroId: string }
  | { tipo: 'perdio'; miembroId: string }
  | { tipo: 'pasar'; miembroId: string }
  | { tipo: 'cancelar'; itemId: string };

/** Cómo se anota una acción en camino: la misma clave (`dar_entrada`, `todo_bien`…) existe en todas las mesas. */
const claveEn = (mesaId: string, clave: string) => `${mesaId}|${clave}`;
const esDe = (mesaId: string, enCamino: string) => enCamino.startsWith(claveEn(mesaId, ''));

/** ¿Hay consumo por pagar que nadie validó? (lo que hace que liberar sea «con cargos») */
const conCargosDe = (d: MesaDetalleOp) => d.miembros.some((x) => x.cuenta.estado !== 'retirado' && x.cuenta.estado !== 'pagada' && x.cuenta.consumo_centavos > 0);

/** ¿Sigue teniendo sentido la hoja con la mesa tal como está ahora? Si no, se cierra con el aviso de «la mesa cambió». */
function hojaVigente(h: Hoja, d: MesaDetalleOp, sigueSinMoverse: boolean): boolean {
  const m = (id: string) => d.miembros.find((x) => x.id === id);
  switch (h.tipo) {
    case 'validar':
      return m(h.miembroId)?.cuenta.estado === 'cuenta_cerrada';
    case 'cerrar_todas':
      return (
        d.mesa.sesion_id === h.sesionId &&
        d.mesa.estado === 'abierta' &&
        (cuentaEnLaMesa(d)?.id ?? null) === h.enLaMesa &&
        (h.ultimaAccion === undefined || desdeUltimaAccion(d.mesa) === h.ultimaAccion)
      );
    case 'limpia':
      return d.mesa.sesion_id === h.sesionId && d.mesa.estado === 'pagada';
    case 'liberar':
      return d.mesa.sesion_id === h.sesionId;
    case 'cerrar_primero':
      return d.mesa.sesion_id === h.sesionId && (h.por === 'sin_movimiento' ? sigueSinMoverse : d.mesa.estado === h.por);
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

/**
 * El servidor rechazó un pago y, al releer, esa cuenta ya no se puede validar (la reabrieron, la persona salió): quien cobró
 * puede tener el dinero en la mano y tiene que saber que no quedó registrado. `null` si otra persona sí lo validó.
 */
function avisoDePagoPerdido(miembroId: string, d: MesaDetalleOp): string | null {
  const m = d.miembros.find((x) => x.id === miembroId);
  if (m?.cuenta.estado === 'pagada') return null;
  if (!m || m.cuenta.estado === 'retirado') return 'El pago no quedó registrado: esa persona ya no está en la mesa.';
  return `El pago de ${nombreDe(m)} no quedó registrado: su cuenta cambió. Revísala y vuelve a validarlo.`;
}

/** Lo que dice el servidor cuando la cuenta ya no es la que enseñaba la hoja. */
const LA_CUENTA_CAMBIO = new Set(['TOTAL_CAMBIADO', 'CUENTA_ABIERTA', 'COMENSAL_FUERA_DE_LA_MESA', 'SESION_NO_VIGENTE']);

function comoQuedoElPago(error: unknown, texto: string): Pick<PagoSinRegistrar, 'clase' | 'motivo'> {
  if (sinRespuesta(error)) return { clase: 'sin_respuesta' };
  if (!(error instanceof ErrorApi) || (error.estado === 409 && LA_CUENTA_CAMBIO.has(error.codigo))) return { clase: 'cambio' };
  return { clase: 'rechazado', motivo: error.estado === 422 ? 'Cierra la app, vuelve a abrirla y valídalo otra vez.' : texto };
}

/**
 * El aviso de un pago que no consta, leído contra la mesa de ahora. Con la mesa liberada no se afirma que no quedó (pudo
 * liberarse con cargos) ni se manda a revisar una cuenta que ya no está. `null` si ya sale pagada o la mesa es de otros.
 */
function textoDePagoSinRegistrar(p: PagoSinRegistrar, d: MesaDetalleOp): string | null {
  if (!d.mesa.sesion_id) return `Esta mesa ya se liberó. Confirma con tu equipo si el pago de ${p.nombre} quedó registrado.`;
  const m = d.miembros.find((x) => x.id === p.miembroId);
  if (deOtroGrupo(p, d.mesa) || m?.cuenta.estado === 'pagada') return null;
  const sigue = m !== undefined && m.cuenta.estado !== 'retirado';
  if (p.clase === 'sin_respuesta') return `No sabemos si quedó registrado el pago de ${sigue ? nombreDe(m) : 'esa persona'}: revisa su cuenta antes de repetirlo.`;
  if (p.clase === 'rechazado' && sigue) return `El pago de ${nombreDe(m)} no quedó registrado. ${p.motivo}`;
  return avisoDePagoPerdido(p.miembroId, d);
}

/** El nombre de quien se cobró, para guardarlo con el aviso. */
const nombreEn = (d: MesaDetalleOp | null, miembroId: string): string => {
  const m = d?.miembros.find((x) => x.id === miembroId);
  return m ? nombreDe(m) : 'esa persona';
};

const ETIQUETA_COMANDA = { abierta: 'Nueva', atendida: 'En cocina', servida: 'Servida', cancelada: 'Cancelada' } as const;

/**
 * Lo que va sobre las personas y, al llegar o irse, las mueve: llamadas, pedidos sin atender y las tarjetas que salen
 * solas. «Marcada» no: sale como respuesta a «Liberar» y su botón contesta enseguida.
 */
function loQueMueve({ mesa, llamadas, comandas }: MesaDetalleOp, ajustes: AjustesDelPiso | undefined, ahora: number): string[] {
  const porRevisar = mesa.sesion_id && ajustes ? minutosPorRevisar(mesa, ajustes, ahora) : null;
  const recordatorio = mesa.sesion_id && ajustes && porRevisar === null && hayRecordatorio(estatusDe(mesa, ajustes, ahora), ajustes);
  return [
    ...llamadas.filter((l) => !l.atendida_en).map((l) => l.id),
    ...comandas.filter((c) => c.estado === 'abierta').map((c) => c.id),
    ...(porRevisar !== null ? ['quieta'] : []),
    ...(recordatorio ? ['recordatorio'] : []),
    ...(mesa.sesion_id && (mesa.dudas ?? 0) > 0 ? ['dudas'] : []),
  ];
}

/** `/staff/:slug/mesa/:mesaId` (y `/admin/pedidos/mesa/:mesaId` para el dueño, T-3.7): el ciclo de la mesa, sus cuentas, la llave y las correcciones. */
export function DetalleMesa({ servicio, piso, pagos, deOtras, ahora, alNoAutorizado }: Props) {
  const { mesaId = '' } = useParams<{ mesaId: string }>();
  const rutas = useRutasPiso();
  const navegar = useNavigate();
  const [guardada, setVista] = useState<Vista>(CARGANDO);
  // Sólo se pinta lo de la mesa que dice la dirección: lo de la anterior, con sus botones, actuaría sobre aquélla.
  const vista = guardada.fase !== 'cargando' && guardada.mesaId === mesaId ? guardada : CARGANDO;
  /** Las acciones en camino, una por mesa y clave (`claveEn`): «Dar entrada» de una mesa no ocupa el de otra. */
  const enVuelo = useRef<ReadonlySet<string>>(new Set());
  const [enCamino, setEnCamino] = useState(enVuelo.current);
  /** Las claves en camino de la mesa que se ve: lo que se pinta ocupado. */
  const haciendo = useMemo<ReadonlySet<string>>(() => new Set([...enCamino].filter((c) => esDe(mesaId, c)).map((c) => c.slice(claveEn(mesaId, '').length))), [enCamino, mesaId]);
  /** `sobra`, sólo en lo que se dijo desde la lista: con la mesa así ya no hay nada que repetir (T-4.142). */
  const [fallo, setFallo] = useState<Pick<DichoConTexto, 'texto' | 'sobra'> | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  /**
   * Aparte de `fallo`, que la siguiente acción borra: cada pago que no consta sigue a la vista hasta que alguien toca algo de
   * esa cuenta, aunque entre tanto confirme o cierre la hoja de otra persona o salga de la mesa (viven en `pagos`).
   */
  const { quitar: quitarPagos } = pagos;
  const tocarCuenta = (miembroId: string) => quitarPagos((p) => p.miembroId === miembroId);
  /** La mesa que se está viendo; `null` si la pantalla ya no está. El panel cambia de mesa sin volver a montarla. */
  const mesaAbierta = useRef<string | null>(mesaId);
  // Antes de que conteste nada: entre pintar la mesa nueva y un efecto normal cabe la respuesta de la anterior.
  useLayoutEffect(() => {
    mesaAbierta.current = mesaId;
    return () => {
      mesaAbierta.current = null;
    };
  }, [mesaId]);
  const [hoja, setHoja] = useState<Hoja | null>(null);
  /** La hoja que se ve ahora, para saber al llegar una respuesta si la que la pidió sigue abierta. */
  const hojaRef = useRef<Hoja | null>(null);
  useEffect(() => {
    hojaRef.current = hoja;
  }, [hoja]);
  /** La llave que se está enseñando (AC-42.4): sólo en el estado de esta pantalla, nunca en el navegador ni en un registro (AC-42.11). */
  const [llave, setLlave] = useState<LlaveEnPantalla | null>(null);
  /** La llave que la persona cerró: un efecto que la capturó antes ya no tiene nada que avisar de ella. */
  const llaveCerrada = useRef<LlaveEnPantalla | null>(null);
  const pedida = useRef(0);
  /** Lecturas del detalle que siguen en vuelo (las invalidadas también, hasta que terminan). */
  const leyendo = useRef(0);
  /** La última lectura del detalle que se pidió, mientras no termina: la única que se va a aplicar. */
  const ultimaLectura = useRef<Promise<void> | null>(null);
  /** Cuántas escrituras de `vista` van (lecturas aplicadas y resultados de acciones): una acción que salió antes de la última no pinta lo viejo. */
  const escrituras = useRef(0);
  const permisos: readonly Permiso[] = piso.mesas?.yo.permisos ?? [];
  const puede = (p: Permiso) => permisos.includes(p);
  // La lectura que falla se repite sola (T-4.96). No con una acción de esta mesa en camino, que ya relee, ni con otra
  // lectura en camino, que la repetición dejaría sin efecto.
  const [falloLectura, anotarLectura] = useRepetirLectura((signal) =>
    leyendo.current === 0 && ![...enVuelo.current].some((c) => esDe(mesaId, c)) ? cargar(signal) : undefined,
  );
  // Otra mesa en el panel: nada de la anterior sigue (su hoja, su llave ni sus mensajes; los pagos sin registrar tienen su
  // propia regla) y la lectura de ésta empieza su propio retroceso.
  useEffect(() => {
    anotarLectura(null);
    setHoja(null);
    setLlave(null);
    setFallo(null);
    setAviso(null);
  }, [mesaId, anotarLectura]);
  // Lo que se contestó de ésta sin que se viera, o desde la lista del panel, que va al lado: aquí es suyo.
  const { lista: deLasDemas, quitar: quitarDeLasDemas } = deOtras;
  useEffect(() => {
    for (const d of deLasDemas) {
      if (d.mesaId !== mesaId || d.tipo === 'pago' || (piso.mesas && yaSobra(d, piso.mesas.mesas))) continue;
      if (d.tipo === 'error') setFallo(d);
      else setAviso(d.texto);
    }
    quitarDeLasDemas((d) => d.mesaId === mesaId);
  }, [mesaId, deLasDemas, quitarDeLasDemas]);

  const leerMesa = useCallback(
    async (signal?: AbortSignal) => {
      const mio = ++pedida.current;
      leyendo.current++;
      try {
        const detalle = await servicio.mesa(mesaId, signal);
        if (mio === pedida.current && !signal?.aborted) {
          escrituras.current++;
          anotarLectura(null);
          setVista({ fase: 'lista', mesaId, detalle });
        }
      } catch (error) {
        if (signal?.aborted || mio !== pedida.current) return;
        if (error instanceof ErrorApi && error.estado === 401) return alNoAutorizado(error);
        anotarLectura(error);
        if (error instanceof ErrorApi && error.estado === 404) return setVista({ fase: 'no_existe', mesaId });
        setVista((v) => (v.fase === 'lista' && v.mesaId === mesaId ? v : { fase: 'error', mesaId, mensaje: textoDeLectura(error) }));
      } finally {
        leyendo.current--;
      }
    },
    [servicio, mesaId, alNoAutorizado, anotarLectura],
  );

  const cargar = useCallback(
    (signal?: AbortSignal): Promise<void> => {
      const lectura = leerMesa(signal).finally(() => {
        if (ultimaLectura.current === lectura) ultimaLectura.current = null;
      });
      ultimaLectura.current = lectura;
      return lectura;
    },
    [leerMesa, mesaId],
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
   *
   * La hoja se cierra al tocar, salvo la de validar el pago (`enHoja`): ésa se queda mientras la cuenta siga por pagar y, si
   * el total que se vio ya no es el de la cuenta, dice que el pago no se validó y relee **antes** de soltar el botón
   * (AC-29.16). Si el aviso de la línea trae la cuenta ya pagada antes que la respuesta, la hoja se quita sin esperarla.
   */
  async function ejecutar(
    clave: string,
    hacer: () => Promise<MesaDetalleOp | ComandaOp | LlamadaOp | LlaveDada>,
    permiso?: Permiso,
    /** Un fallo que la pantalla resuelve de otra manera que con su mensaje: devuelve lo que hay que hacer **después** de releer la mesa. */
    alFallar?: (error: unknown) => (() => void) | null,
    /** La hoja de validar el pago mientras la acción está en camino: sustituye a la que se tocó. */
    enHoja?: HojaValidar,
  ) {
    // Una clave a la vez: un doble toque no manda dos peticiones (el estado llega tarde: la guarda es la ref).
    const suya = claveEn(mesaId, clave);
    if (enVuelo.current.has(suya)) return;
    const ocupar = (claves: Iterable<string>) => setEnCamino((enVuelo.current = new Set(claves)));
    ocupar([...enVuelo.current, suya]);
    /** En su mesa, como siempre. Si ya no se ve, con su mesa delante: escrito en la de ahora parecería de ésa. */
    const suNumero = detalleVigente?.mesa.numero ?? 0;
    const decir = (tipo: 'error' | 'aviso', texto: string) => {
      if (mesaAbierta.current === mesaId) {
        if (tipo === 'error') setFallo({ texto });
        else setAviso(texto);
      } else deOtras.decir({ mesaId, numero: suNumero, tipo, texto });
    };
    const decirFallo = (fallo: FalloDeAccion) => decir(fallo.tipo === 'error' ? 'error' : 'aviso', fallo.texto);
    // Tras recargar el piso: si ya no tiene el permiso que la acción exigía, se dice; si no, sigue «la mesa cambió».
    const siYaNoPuede = (exigido: Permiso | null) => {
      if (exigido && !(piso.permisosVigentes() ?? permisos).includes(exigido)) decir('aviso', 'Ya no puedes hacer esto.');
    };
    // Sólo cierra la hoja que lanzó la acción: si mientras tanto se cerró a mano o se abrió otra, no se toca.
    const cerrarHoja = () => setHoja((h) => (enHoja === undefined || h === enHoja ? null : h));
    /** La persona la cerró a mano (o abrió otra) con el pago en camino: el resultado se dice en la mesa. */
    const cerradaAMano = () => enHoja !== undefined && (mesaAbierta.current !== mesaId || hojaRef.current !== enHoja);
    if (enHoja) {
      setHoja(enHoja);
      hojaRef.current = enHoja;
    } else cerrarHoja();
    setFallo(null);
    setAviso(null);
    tocarCuenta(clave); // la clave de una acción sobre una cuenta es su comensal
    const salio = escrituras.current;
    let resultado: MesaDetalleOp | ComandaOp | LlamadaOp | LlaveDada | null = null;
    /** El permiso que exigía la acción, si el servidor la rechazó con un 404 (T-3.13 lo responde a quien ya no puede). */
    let rechazada: Permiso | null = null;
    let despues: (() => void) | null = null;
    /** El fallo ya quedó en `pagos`. */
    let anotado = false;
    let f: FalloDeAccion | null = null;
    try {
      resultado = await hacer();
      if (enHoja) {
        if (cerradaAMano()) {
          const pagada = detalleVigente?.miembros.find((x) => x.id === enHoja.miembroId);
          if (mesaAbierta.current === mesaId) setAviso(pagada ? `Pago validado: ${nombreDe(pagada)}.` : 'Pago validado.');
        }
        cerrarHoja();
      }
    } catch (error) {
      if (error instanceof ErrorApi && error.estado === 401) return alNoAutorizado(error);
      despues = alFallar?.(error) ?? null;
      const deOtraVersion = enHoja !== undefined && error instanceof ErrorApi && error.estado === 422;
      f = deOtraVersion ? { tipo: 'error', texto: VALIDAR_EN_OTRA_VERSION } : clasificarFallo(error);
      if (enHoja) {
        if (error instanceof ErrorApi && error.estado === 409 && error.codigo === 'TOTAL_CAMBIADO' && !cerradaAMano()) {
          setHoja({ ...enHoja, rechazo: f.texto });
          await releerHastaAplicar();
          return;
        }
        if (mesaAbierta.current === mesaId) setAviso(null); // «El pago ya se envió…», si la cerró a mano: ya hay respuesta
        // Sin su hoja, que no quedó registrado no puede irse con la siguiente acción. Ya validado por otra persona no es eso.
        if (cerradaAMano() && !(error instanceof ErrorApi && error.codigo === 'PAGO_YA_VALIDADO')) {
          const { miembroId, sesionId } = enHoja;
          pagos.anotar({ mesaId, miembroId, sesionId, nombre: nombreEn(detalleVigente, miembroId), ...comoQuedoElPago(error, f.texto) });
          anotado = true;
          if (mesaAbierta.current !== mesaId) deOtras.decir({ mesaId, numero: suNumero, tipo: 'pago' });
        }
        cerrarHoja();
      }
      // Un 404 puede ser «la mesa cambió» o «ya no tienes ese permiso»: tras recargar el piso, si el permiso se fue, se dice.
      if (error instanceof ErrorApi && error.estado === 404 && permiso) rechazada = permiso;
      // Lo que la pantalla resuelve (`despues`) es para quien sigue en la mesa; al pago ya anotado lo dicen los pagos.
      if (!anotado && !(despues && mesaAbierta.current === mesaId)) decirFallo(f);
    } finally {
      ocupar([...enVuelo.current].filter((c) => c !== suya));
    }
    // Ya se ve otra mesa (o ninguna): nada de ésta se pinta aquí; el piso sí queda al día.
    if (mesaAbierta.current !== mesaId) {
      await piso.recargar();
      return siYaNoPuede(rechazada);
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
      if ('mesa' in resultado) setVista({ fase: 'lista', mesaId, detalle: resultado });
      else {
        const hecho = resultado;
        setVista((v) =>
          v.fase !== 'lista'
            ? v
            : {
                ...v,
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
    // Mientras se releía pudo pasar a otra mesa: la hoja que abre `despues` es de ésta.
    if (despues && mesaAbierta.current === mesaId) despues();
    else if (despues && f) decirFallo(f);
    siYaNoPuede(rechazada);
  }

  /** Relee la mesa y el piso y no vuelve hasta que se aplicó una lectura posterior a esta llamada (o falló la última). */
  async function releerHastaAplicar() {
    const antes = escrituras.current;
    await Promise.all([cargar(), piso.recargar()]);
    // La lectura propia pudo quedar superada por la que dispara el piso al recargar: ésa es la que trae lo vigente.
    while (escrituras.current === antes && ultimaLectura.current) await ultimaLectura.current;
  }

  // La hoja abierta se cierra con el aviso de «la mesa cambió» si lo que confirmaba ya no existe o ya no aplica.
  const detalleVigente = vista.fase === 'lista' ? vista.detalle : null;
  const sigueSinMoverse = detalleVigente !== null && piso.mesas ? enCerrarPrimero(detalleVigente.mesa, piso.mesas.ajustes, ahora) : false;
  const hojaSigue = hoja !== null && detalleVigente !== null && hojaVigente(hoja, detalleVigente, sigueSinMoverse);
  // Con el pago en camino, que la cuenta salga «pagada» en una lectura es lo que hizo este mismo toque: la hoja deja de
  // pintarse, pero sin el aviso de «la mesa cambió»; lo que haya que decir lo dice la respuesta.
  const hojaEspera = hoja?.tipo === 'validar' && haciendo.has(hoja.miembroId);
  useEffect(() => {
    if (hoja !== null && detalleVigente !== null && !hojaSigue && !hojaEspera) {
      setHoja(null);
      const rechazado = hoja.tipo === 'validar' && hoja.rechazo ? avisoDePagoPerdido(hoja.miembroId, detalleVigente) : null;
      if (rechazado && hoja.tipo === 'validar' && hoja.mesaId === detalleVigente.mesa.id) {
        pagos.anotar({ mesaId: hoja.mesaId, miembroId: hoja.miembroId, sesionId: hoja.sesionId, nombre: nombreEn(detalleVigente, hoja.miembroId), clase: 'cambio' });
      } else setAviso('Esta mesa cambió mientras la veías. Ya la actualizamos.');
    }
  }, [hoja, detalleVigente, hojaSigue, hojaEspera]);

  // Visto pagado, o con otra gente ya en la mesa, el aviso se borra: dejar de pintarlo lo haría volver con la mesa libre.
  useEffect(() => {
    if (detalleVigente === null) return;
    const { mesa: vista, miembros } = detalleVigente;
    quitarPagos((p) => p.mesaId === vista.id && (deOtroGrupo(p, vista) || miembros.some((m) => m.id === p.miembroId && m.cuenta.estado === 'pagada')));
  }, [detalleVigente, pagos.lista, quitarPagos]);

  /** La cuenta a la que hay que llevar a quien mira (AC-30.14). */
  const [irA, setIrA] = useState<string | null>(null);
  const seccion = useRef<HTMLElement>(null);
  // Después de cerrar la hoja (que devuelve el foco a quien la abrió): los efectos de dentro corren antes que éste.
  useEffect(() => {
    if (irA === null || hoja !== null) return;
    const tarjeta = seccion.current?.querySelector<HTMLElement>(`[data-miembro="${irA}"]`);
    tarjeta?.scrollIntoView?.({ block: 'center' });
    tarjeta?.focus({ preventScroll: true });
    setIrA(null);
  }, [irA, hoja]);

  // La llave se dio sobre la sesión que se vio. Con la mesa libre no había ninguna: en cuanto alguien entra con esa llave la
  // mesa abre su sesión y la llave la adopta (si no, «Dar otra llave» seguiría mandando `null` y daría 409). Si la llave del
  // piso es de otro, o la sesión ya no es la que se vio, la hoja se cierra y las cifras se borran.
  const mesaVigente = detalleVigente?.mesa;
  useEffect(() => {
    if (llave === null || llave === llaveCerrada.current || mesaVigente === undefined) return;
    const sesionNueva = mesaVigente.sesion_id;
    if (llave.sesionId === null) {
      if (!sesionNueva) return;
      const enCurso = mesaVigente.llave_en_curso;
      // Sin llave en el piso (gastada o vencida) tampoco hay otra: la sesión nueva es la que abrió la nuestra.
      // Sólo si la llave que capturó el efecto sigue en pantalla: entre el pintado y el efecto pudo caer «Listo» (T-4.69).
      if (enCurso == null || mismaLlave(enCurso.vence_en, llave.venceEn)) setLlave((l) => (l === llave ? { ...llave, sesionId: sesionNueva } : l));
      else {
        setLlave(null);
        setAviso('Esta mesa cambió mientras la veías. Ya la actualizamos.');
      }
    } else if (sesionNueva !== llave.sesionId) {
      setLlave(null);
      setAviso('Esta mesa cambió mientras la veías. Ya la actualizamos.');
    }
  }, [llave, mesaVigente]);

  // Lo que llega o se va mueve lo de abajo: recién movido, no atiende el toque (T-4.128). También las tarjetas que
  // salen solas, por el reloj o por lo que hizo otra persona.
  const recienMovido = useRecienMovido(mesaId, vista.fase === 'lista' ? loQueMueve(vista.detalle, piso.mesas?.ajustes, ahora) : null, ESPERA_TRAS_MOVERSE_MS);
  useConservarVista(ESPERA_TRAS_MOVERSE_MS, `${mesaId}|${vista.fase}`);
  // La franja pide la mesa cuando no trae lo que ella dice; con una lectura en camino ya se está pidiendo.
  useAlPedirLaMesa(mesaId, () => {
    if (leyendo.current === 0) void cargar();
  });

  // Al pintar y con lo que dice la lista, como en ella: el detalle pudo leerse antes que lo que se quiso atender.
  const enLaLista = piso.mesas?.mesas.find((m) => m.id === mesaId);
  if (fallo?.sobra && enLaLista && fallo.sobra(enLaLista)) setFallo(null);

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
  const fase = faseDe(mesa, detalle.comandas, ahora);
  const estado = fase.estado;
  const rotulos = rotulosDeFase(fase);
  const pendientes = detalle.llamadas.filter((l) => !l.atendida_en);
  const atendidas = detalle.llamadas.filter((l) => l.atendida_en);
  const enMesa = detalle.miembros.filter((m) => m.cuenta.estado !== 'retirado');
  const estatus = piso.mesas ? estatusDe(mesa, piso.mesas.ajustes, ahora) : null;
  const recordatorio = piso.mesas ? hayRecordatorio(estatus, piso.mesas.ajustes) : false;
  const hayListos = detalle.miembros.some((m) => m.cuenta.estado === 'pidiendo' && m.orden === 'lista');
  const hayCargosSinPagar = enMesa.some((m) => m.cuenta.estado !== 'pagada' && m.cuenta.consumo_centavos > 0);
  const dudas = mesa.dudas ?? 0;
  const quedanPidiendo = (excepto: string) => detalle.miembros.some((m) => m.id !== excepto && m.cuenta.estado === 'pidiendo');
  const sesionActual = (hacer: (s: string) => Promise<MesaDetalleOp>) => () => (sesion ? hacer(sesion) : Promise.resolve(detalle));

  /** «Dar entrada»: manda la sesión que se vio (`null` con la mesa libre) y guarda la llave sólo en el estado de la pantalla. */
  const darEntrada = (sesionVista: string | null, cupo?: number) =>
    void ejecutar('dar_entrada', async () => {
      const dada = await servicio.darEntrada(mesa.id, sesionVista, cupo);
      const nueva: LlaveEnPantalla = { sesionId: sesionVista, datos: dada, venceEn: dada.vence_en, cupo: dada.cupo, mesaNumero: dada.mesa_numero };
      // La respuesta llega tarde: con la hoja cerrada («Listo») no se reabre, y la llave de una mesa no sale sobre otra (T-4.69).
      if (mesaAbierta.current === mesa.id) setLlave((l) => (llave !== null && l === null ? null : nueva));
      return dada;
    }, undefined, (error) => {
      // La mesa cambió entre ver y tocar (B2): se abre «Cerrar primero» con la sesión que se vio, tras releer la mesa.
      if (sesionVista === null || !(error instanceof ErrorApi) || error.estado !== 409 || error.codigo !== 'CERRAR_PRIMERO') return null;
      const por = error.detalles?.estado;
      if (por !== 'pagada' && por !== 'cuenta_cerrada') return null;
      return () => setHoja({ tipo: 'cerrar_primero', sesionId: sesionVista, por });
    });
  const alDarEntrada = () => {
    if (!sesion) return darEntrada(null);
    // Con la cuenta cerrada o pagada, o sin movimiento desde los minutos de cerrar primero, antes se cierra la sesión (AC-42.18).
    if (mesa.estado === 'pagada' || mesa.estado === 'cuenta_cerrada') return setHoja({ tipo: 'cerrar_primero', sesionId: sesion, por: mesa.estado });
    if (piso.mesas && enCerrarPrimero(mesa, piso.mesas.ajustes, ahora)) return setHoja({ tipo: 'cerrar_primero', sesionId: sesion, por: 'sin_movimiento' });
    darEntrada(sesion);
  };
  const botonDarEntrada = (
    <Boton compacto variante={enMesa.length === 0 ? 'primario' : 'secundario'} cargando={haciendo.has('dar_entrada')} onClick={alDarEntrada}>
      Dar entrada
    </Boton>
  );

  // Con el rechazo ya a la vista lo que sigue en camino es la relectura, no un pago.
  const pagoEnviado = hojaEspera && hoja?.tipo === 'validar' && !hoja.rechazo;
  const validarPago = (h: HojaValidar) => {
    const enviada: HojaValidar = { ...h, rechazo: undefined }; // otro intento: sin el rechazo del anterior
    void ejecutar(h.miembroId, () => servicio.validarPago(h.miembroId, h.sesionId, h.visto), 'validar_pago', undefined, enviada);
  };

  const todoBien = () => void ejecutar('todo_bien', sesionActual((s) => servicio.todoBien(mesa.id, s)));
  const porRevisar = sesion && piso.mesas ? minutosPorRevisar(mesa, piso.mesas.ajustes, ahora) : null;
  const enLaMesa = cuentaEnLaMesa(detalle);
  const porCobrar = porCobrarCentavos(detalle);
  const irALaCuenta = (m: MiembroOp) => (
    <Boton compacto variante="secundario" onClick={() => setIrA(m.id)}>
      Ir a la cuenta de {nombreDe(m)}
    </Boton>
  );
  /** Lo suyo de cada mesa en el aviso (AC-30.14): nunca «Liberar», ni cerrar lo que el servidor negaría. */
  const salidaDelAviso = () => {
    if (!sesion) return null;
    if (enLaMesa) return irALaCuenta(enLaMesa);
    if (!alguienConsumio(detalle)) return null;
    if (mesa.estado === 'abierta' && puede('cerrar_cuentas_mesa')) {
      return (
        <Boton compacto variante="secundario" cargando={haciendo.has('cerrar_todas')} onClick={() => setHoja(hojaCerrar(detalle, sesion, true))}>
          Cerrar la cuenta
        </Boton>
      );
    }
    const porValidar = enMesa.find((m) => m.cuenta.estado === 'cuenta_cerrada');
    if (mesa.estado === 'cuenta_cerrada' && porValidar && puede('validar_pago')) {
      return (
        <Boton compacto variante="secundario" cargando={haciendo.has(porValidar.id)} onClick={() => acciones.validar(porValidar)}>
          Validar el pago
        </Boton>
      );
    }
    if (mesa.estado === 'pagada' && puede('mesa_limpia')) {
      return (
        <Boton compacto variante="secundario" cargando={haciendo.has('limpia')} onClick={() => setHoja({ tipo: 'limpia', sesionId: sesion })}>
          Mesa limpia
        </Boton>
      );
    }
    return null;
  };

  const acciones = {
    cerrar: (m: MiembroOp) => void ejecutar(m.id, sesionActual((s) => servicio.cerrarCuenta(m.id, s)), 'cerrar_cuenta_comensal'),
    reabrir: (m: MiembroOp) => void ejecutar(m.id, sesionActual((s) => servicio.reabrirCuenta(m.id, s)), 'reabrir'),
    validar: (m: MiembroOp) => {
      tocarCuenta(m.id);
      if (sesion) setHoja({ tipo: 'validar', miembroId: m.id, mesaId: mesa.id, sesionId: sesion, visto: m.cuenta.total_a_cobrar_centavos });
    },
    correcciones: (m: MiembroOp) => {
      tocarCuenta(m.id);
      setHoja({ tipo: 'correcciones', miembroId: m.id });
    },
  };

  // Lo que espera a alguien va antes que las personas, lo más viejo primero; atendida, la comanda vuelve abajo (AC-13.7).
  const sinAtender = detalle.comandas.filter((c) => c.estado === 'abierta').sort((a, b) => Date.parse(a.creada_en) - Date.parse(b.creada_en) || a.secuencia - b.secuencia);
  const yaVistas = detalle.comandas.filter((c) => c.estado !== 'abierta').sort((a, b) => b.secuencia - a.secuencia);
  const pintarComanda = (c: ComandaOp, fija = false) => (
    <Comanda
      key={c.id}
      comanda={c}
      fija={fija}
      ahora={ahora}
      haciendo={haciendo}
      onAccion={ejecutar}
      servicio={servicio}
      puedeCancelar={puede('cancelar_item') && sesion === c.sesion_id}
      onCancelar={(itemId) => setHoja({ tipo: 'cancelar', itemId })}
    />
  );

  return (
    <section
      ref={seccion}
      className={estilos.seccion}
      aria-label={`Mesa ${mesa.numero}`}
      data-detalle={mesa.id}
      // Lo que esta pantalla ya sabe atendido, y desde cuándo corre su reloj: el piso puede tardar en decirlo.
      data-atendido={[...atendidas, ...yaVistas].map((x) => x.id).join(' ')}
      data-desde={desdeUltimaAccion(mesa) ?? undefined}
      onClickCapture={(e) => {
        // Las hojas van en un portal (`contains` falso) y tienen sus propias guardas.
        if (!apunta(e) || !e.currentTarget.contains(e.target as Node) || !recienMovido(e.target as Element)) return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {volver}
      <div className={estilos.cabeceraFila}>
        <h2>Mesa {mesa.numero}</h2>
        <div className={estilos.faseCabecera}>
          <Chip tono={estado === 'lista' ? 'vino' : estado === 'en_cocina' ? 'dorado' : estado === 'cuenta_cerrada' || estado === 'pagada' ? 'exito' : 'neutro'}>
            {rotulos.chip}
          </Chip>
          {rotulos.aparte && <span className={estilos.mesaDatos}>{rotulos.aparte}</span>}
        </div>
      </div>
      {estatus && (
        <span className={estilos.estatus} data-estatus={estatus.color} data-aviso="estatus" tabIndex={-1}>
          {estatus.minutos} min sin acciones
        </span>
      )}
      {fallo && (
        // Lo que se puede ir solo sube lo de abajo: un toque pegado no cuenta (`conservarVista`).
        <p className={estilos.error} role="alert" data-empuja={fallo.sobra ? '' : undefined}>
          {fallo.texto}
        </p>
      )}
      {pagos.lista.map((p) => {
        const texto = p.mesaId === mesa.id ? textoDePagoSinRegistrar(p, detalle) : null;
        return (
          texto && (
            <div key={p.miembroId} className={estilos.sinRegistrar}>
              <p className={estilos.error} role="alert">
                {texto}
              </p>
              {!sesion && (
                <Boton compacto variante="fantasma" onClick={() => tocarCuenta(p.miembroId)} aria-label={`Entendido: el pago de ${p.nombre}`}>
                  Entendido
                </Boton>
              )}
            </div>
          )
        );
      })}
      {falloLectura !== null && (
        <p className={estilos.estado} role="status">
          No pudimos actualizar esta mesa. Seguimos intentando.
        </p>
      )}
      {aviso && (
        <p className={estilos.estado} role="status">
          {aviso}
        </p>
      )}
      {/* Una llamada es siempre de la mesa (AC-12.3): nada que llegue de fuera de ella avisa al personal (AC-42.12). */}
      {pendientes.map((l) => (
        <Tarjeta key={l.id} className={estilos.llamada} data-aviso={l.id} data-ancla="llamada" tabIndex={-1}>
          <div>
            <strong>La mesa llama</strong>
            <span>{textoMinutos(minutosDesde(l.creada_en, ahora))}</span>
          </div>
          <Boton compacto cargando={haciendo.has(l.id)} onClick={() => void ejecutar(l.id, () => servicio.atenderLlamada(l.id))}>
            Atender
          </Boton>
        </Tarjeta>
      ))}
      {/* Una sola lista con llave: la comanda cambia de lugar al atenderla sin volver a montarse, y React le devuelve el foco. */}
      {[
        ...sinAtender.map((c, i) => pintarComanda(c, i === 0)),
        // El aviso de «revisar» ocupa el lugar del recordatorio: nunca salen los dos (AC-30.14).
        porRevisar !== null && (
        <Tarjeta key="quieta" className={estilos.sinMoverse} aria-label="Sin movimiento" data-ancla="quieta">
          <strong>{avisoSinMoverse(mesa.numero, porRevisar)}</strong>
          {porCobrar > 0 && <span>Falta cobrar {pesos(porCobrar)}.</span>}
          {enLaMesa && <span>La cuenta de {nombreDe(enLaMesa)} quedó en la mesa.</span>}
          <div className={estilos.barra}>
            <Boton compacto cargando={haciendo.has('todo_bien')} onClick={todoBien}>
              Todo bien
            </Boton>
            {salidaDelAviso()}
          </div>
        </Tarjeta>
        ),
        sesion && porRevisar === null && recordatorio && (
        <Tarjeta key="recordatorio" className={estilos.recordatorio} data-ancla="recordatorio">
          <strong>Llevan {estatus?.minutos} min sin acciones. ¿Todo bien con la mesa?</strong>
          <Boton compacto cargando={haciendo.has('todo_bien')} onClick={todoBien}>
            Todo bien con la mesa
          </Boton>
        </Tarjeta>
        ),
        mesa.marcada && (
        <Tarjeta key="marcada" className={`${estilos.llamada} ${estilos.marca}`} aria-label="Mesa marcada" data-ancla="marcada">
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
        ),
        sesion && dudas > 0 && (
        <Tarjeta key="dudas" className={estilos.recordatorio} aria-label="Dudas de la mesa" data-ancla="dudas">
          <strong>
            Dijeron «No lo conozco» de {dudas === 1 ? 'un comensal' : `${dudas} comensales`}. Revisa quién es: quítalo de la mesa o toca «Todo bien».
          </strong>
          <Boton compacto cargando={haciendo.has('todo_bien')} onClick={todoBien}>
            Todo bien
          </Boton>
        </Tarjeta>
        ),
        !sesion && (
        <div key="acciones" className={estilos.barra} role="group" aria-label="Acciones de la mesa" data-ancla="acciones">
          {botonDarEntrada}
        </div>
        ),
        sesion && (
        <div key="acciones" className={estilos.barra} role="group" aria-label="Acciones de la mesa" data-ancla="acciones">
          {botonDarEntrada}
          {hayListos && (
            <Boton compacto cargando={haciendo.has('ronda')} onClick={() => void ejecutar('ronda', sesionActual((s) => servicio.mandarRonda(mesa.id, s)))}>
              Mandar la ronda
            </Boton>
          )}
          {mesa.estado === 'abierta' && puede('cerrar_cuentas_mesa') && enMesa.length > 0 && (
            <Boton compacto variante="secundario" cargando={haciendo.has('cerrar_todas')} onClick={() => setHoja(hojaCerrar(detalle, sesion))}>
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
        ),
        mesa.entrada_cerrada && (
          <p key="entrada" className={estilos.estado} data-ancla="entrada">
            La entrada está cerrada: sólo entra quien reciba la llave del personal.
          </p>
        ),
        detalle.miembros.length > 0 && (
        <section key="comensales" className={estilos.seccion} aria-label="Comensales">
          {/* El conteo de listos sólo dice algo mientras la mesa ordena (AC-30.12). */}
          <h3>{estado === 'armando' ? `Comensales · ${mesa.listos} de ${mesa.comensales} listos` : `Comensales · ${mesa.comensales}`}</h3>
          {detalle.miembros
            .filter((m) => m.cuenta.estado !== 'retirado')
            .map((m) => (
              <TarjetaComensal key={m.id} miembro={m} puede={puede} acciones={acciones} haciendo={haciendo} />
            ))}
        </section>
        ),
        ...yaVistas.map((c) => pintarComanda(c)),
        detalle.comandas.length === 0 && (
          <p key="sin" className={estilos.vacio}>
            Sin comandas todavía.
          </p>
        ),
      ]}
      <Hojas
        hoja={hojaSigue ? hoja : null}
        alCerrar={() => {
          setHoja(null);
          if (pagoEnviado) setAviso('El pago ya se envió. Aquí te decimos si quedó validado.');
        }}
        detalle={detalle}
        puede={puede}
        quedanPidiendo={quedanPidiendo}
        alIrALaCuenta={(miembroId) => {
          setHoja(null);
          setIrA(miembroId);
        }}
        alHacer={(clave, fn, permiso) => void ejecutar(clave, sesionActual(fn), permiso)}
        alHacerEn={(sesionId, clave, fn, permiso) => void ejecutar(clave, () => fn(sesionId), permiso)}
        alValidar={validarPago}
        validando={hojaEspera}
        pagoEnviado={pagoEnviado}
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
          fallo={fallo?.texto ?? null}
          alDarOtra={(cupo) => darEntrada(llave.sesionId, cupo)}
          alVencer={() => setLlave((l) => (l ? { ...l, datos: null } : l))}
          alCerrar={() => {
            llaveCerrada.current = llave;
            setLlave(null);
          }}
        />
      )}
    </section>
  );
}

interface PropsHojas {
  hoja: Hoja | null;
  alCerrar: () => void;
  detalle: MesaDetalleOp;
  puede: (p: Permiso) => boolean;
  quedanPidiendo: (excepto: string) => boolean;
  /** Cierra la hoja y lleva a la cuenta que quedó en la mesa. */
  alIrALaCuenta: (miembroId: string) => void;
  servicio: ServicioPiso;
  alHacer: (clave: string, fn: (sesion: string) => Promise<MesaDetalleOp>, permiso?: Permiso) => void;
  /** Como `alHacer`, pero con la sesión que vio la hoja: si ya no es la vigente, el servidor responde 409 `SESION_NO_VIGENTE`. */
  alHacerEn: (sesionId: string, clave: string, fn: (sesion: string) => Promise<MesaDetalleOp>, permiso?: Permiso) => void;
  /** Valida el pago con el total que enseñaba la hoja al tocar (AC-29.16). */
  alValidar: (h: HojaValidar) => void;
  validando: boolean;
  /** El pago salió y falta su respuesta: cerrar la hoja no lo cancela. */
  pagoEnviado: boolean;
  /** «Dar entrada» a la sesión que vio la hoja (la de «Cerrar primero»: AC-42.18). */
  alDarEntrada: (sesionId: string | null) => void;
  alRegresar: () => void;
  abrir: (h: Hoja) => void;
}

function Hojas({ hoja, alCerrar, detalle, puede, quedanPidiendo, alIrALaCuenta, servicio, alHacer, alHacerEn, alValidar, validando, pagoEnviado, alDarEntrada, alRegresar, abrir }: PropsHojas) {
  const mesa = detalle.mesa;
  if (!hoja) return null;
  const miembro = 'miembroId' in hoja ? detalle.miembros.find((x) => x.id === hoja.miembroId) : undefined;
  switch (hoja.tipo) {
    case 'validar':
      return <HojaValidarPago key={hoja.miembroId} hoja={hoja} miembro={miembro!} ocupada={validando} enviado={pagoEnviado} alValidar={alValidar} alVerTotal={abrir} alCerrar={alCerrar} />;
    case 'cerrar_todas': {
      // Con una cuenta que quedó en la mesa el servidor lo negaría (AC-31.8): no se pregunta, se lleva a ella.
      const enLaMesa = cuentaEnLaMesa(detalle);
      if (enLaMesa) {
        return (
          <HojaInferior
            abierta
            onCerrar={alCerrar}
            titulo={`La mesa ${mesa.numero} no se puede cerrar todavía`}
            descripcion={`La cuenta de ${nombreDe(enLaMesa)} quedó en la mesa: primero hay que liberarla con cargos o pasarla.`}
          >
            <div className={estilos.hoja}>
              <Boton ancho onClick={() => alIrALaCuenta(enLaMesa.id)}>
                Ir a la cuenta de {nombreDe(enLaMesa)}
              </Boton>
              <Boton ancho variante="fantasma" onClick={alCerrar}>
                Ahora no
              </Boton>
            </div>
          </HojaInferior>
        );
      }
      return (
        <Confirmar
          abierta
          onCerrar={alCerrar}
          titulo={`¿Seguro? La mesa ${mesa.numero} ya no podrá pedir más`}
          descripcion={mesa.platillos_sin_confirmar ? 'Se cierra la cuenta de cada comensal. Hay platillos sin confirmar: se descartan.' : 'Se cierra la cuenta de cada comensal.'}
          etiqueta="Sí, cerrar"
          onConfirmar={() => alHacerEn(hoja.sesionId, 'cerrar_todas', (s) => servicio.cerrarCuentasMesa(mesa.id, s), 'cerrar_cuentas_mesa')}
        />
      );
    }
    case 'limpia':
      return (
        <Confirmar
          abierta
          onCerrar={alCerrar}
          titulo={`Mesa ${mesa.numero} limpia`}
          descripcion="Termina la sesión y deja la mesa libre para la siguiente."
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
          puedeConCargos={puede('liberar_con_cargos')}
          alLiberar={(conCargos, motivo) => alHacerEn(hoja.sesionId, 'liberar', (s) => servicio.liberar(mesa.id, s, conCargos, motivo), conCargos ? 'liberar_con_cargos' : undefined)}
        />
      );
    case 'cerrar_primero': {
      // Todo se lee de la mesa de ahora: la hoja sólo guarda la sesión que se vio.
      const sinMovimiento = hoja.por === 'sin_movimiento';
      const enLaMesa = sinMovimiento ? cuentaEnLaMesa(detalle) : undefined;
      const consumieron = alguienConsumio(detalle);
      const conCargos = conCargosDe(detalle);
      const puedeLiberar = !conCargos || puede('liberar_con_cargos');
      // Sin movimiento, «Liberar» sólo queda si nadie consumió nada; con la cuenta cerrada, como siempre.
      const liberar = (
        <Boton ancho variante={sinMovimiento ? 'primario' : 'secundario'} onClick={() => abrir({ tipo: 'liberar', sesionId: hoja.sesionId, conCargos })}>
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
                : enLaMesa
                  ? `Lleva mucho sin movimiento y la cuenta de ${nombreDe(enLaMesa)} quedó en la mesa: resuélvela primero, o da la entrada a esta misma sesión.`
                  : consumieron
                    ? 'Lleva mucho sin movimiento: cierra la cuenta, o da la entrada a esta misma sesión.'
                    : 'Lleva mucho sin movimiento y nadie ha consumido: libérala, o da la entrada a esta misma sesión.'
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
            {hoja.por === 'cuenta_cerrada' && puedeLiberar && liberar}
            {hoja.por === 'cuenta_cerrada' && !puedeLiberar && <p className={estilos.nota}>Hay consumo por pagar: {QUIEN_LIBERA_CON_CARGOS}.</p>}
            {enLaMesa && (
              <Boton ancho onClick={() => alIrALaCuenta(enLaMesa.id)}>
                Ir a la cuenta de {nombreDe(enLaMesa)}
              </Boton>
            )}
            {sinMovimiento &&
              !enLaMesa &&
              consumieron &&
              (puede('cerrar_cuentas_mesa') ? (
                <Boton ancho onClick={() => abrir(hojaCerrar(detalle, hoja.sesionId, true))}>
                  Cerrar la cuenta
                </Boton>
              ) : (
                <p className={estilos.nota}>Pide a quien pueda cerrar la cuenta.</p>
              ))}
            {sinMovimiento && !consumieron && liberar}
            {sinMovimiento && (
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
          titulo="Dejar su cuenta en la mesa"
          descripcion={`${nombreDe(m)} sale de la mesa y su cuenta se queda en la mesa: sigue debiendo lo que pidió.`}
          etiqueta="Dejar su cuenta en la mesa"
          onConfirmar={() => alHacer(m.id, (s) => servicio.perdioSuLugar(m.id, s), 'quitar_comensal')}
        >
          {sola && (
            <p className={estilos.nota}>
              Nadie más sigue pidiendo: la cuenta quedará en la mesa y {puede('liberar_con_cargos') ? 'sólo se libera con «Liberar con cargos»' : QUIEN_LIBERA_CON_CARGOS}.
            </p>
          )}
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
                Dejar su cuenta en la mesa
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
  puedeConCargos: boolean;
  alLiberar: (conCargos: boolean, motivo?: 'no_habia_nadie') => void;
}

/** Liberar la mesa. Sin consumo por pagar se puede decir «No había nadie» (AC-42.20): la mesa queda marcada hasta que el dueño la regrese. */
function HojaLiberar({ hoja, detalle, alCerrar, abrir, puedeConCargos, alLiberar }: PropsHojaLiberar) {
  const [nadie, setNadie] = useState(false);
  const conCargos = hoja.conCargos;
  // Si el consumo por pagar cambió con la hoja abierta, el toque que venía en camino no libera: se enseña lo nuevo.
  const ahoraConCargos = conCargosDe(detalle);
  const cambio = ahoraConCargos !== conCargos;
  const verConCargos = cambio ? ahoraConCargos : conCargos;
  // Apareció consumo con la hoja abierta (o se quitó el permiso): a quien no puede no se le ofrece liberar.
  if (verConCargos && !puedeConCargos) {
    return (
      <HojaInferior abierta onCerrar={alCerrar} titulo="Liberar la mesa" descripcion={`Hay consumo por pagar: ${QUIEN_LIBERA_CON_CARGOS}.`}>
        <div className={estilos.hoja}>
          <Boton ancho variante="fantasma" onClick={alCerrar}>
            Entendido
          </Boton>
        </div>
      </HojaInferior>
    );
  }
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
  /** La más vieja sin atender: su «Atender» se queda al pie mientras se lee. Los demás, al final de su tarjeta. */
  fija: boolean;
  ahora: number;
  haciendo: ReadonlySet<string>;
  servicio: ServicioPiso;
  puedeCancelar: boolean;
  onAccion: (clave: string, hacer: () => Promise<ComandaOp | LlamadaOp | MesaDetalleOp>) => Promise<void>;
  onCancelar: (itemId: string) => void;
}

function Comanda({ comanda, fija, ahora, haciendo, servicio, puedeCancelar, onAccion, onCancelar }: PropsComanda) {
  // «Atender» y «Servida» comparten botón y lugar: un toque que llega justo después del cambio no ejecuta la acción contraria.
  const enfriando = useEnfriamientoTrasCambio(comanda.estado);
  const pendiente = comanda.estado === 'abierta';
  const enCocina = comanda.estado === 'atendida';
  const idCuando = useId();
  return (
    <Tarjeta
      className={estilos.comanda}
      aria-label={`Comanda ${comanda.secuencia}`}
      data-ancla={`comanda:${comanda.id}:${pendiente ? 'pendiente' : 'vista'}`}
      data-aviso={pendiente ? comanda.id : undefined}
      tabIndex={-1}
    >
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
        <div className={estilos.pieComanda} data-fijo={fija || undefined}>
          <Boton
            ancho
            variante={comanda.estado === 'abierta' ? 'primario' : 'secundario'}
            cargando={haciendo.has(comanda.id)}
            conservarFoco
            aria-describedby={enCocina ? idCuando : undefined}
            onClick={() => {
              if (enfriando()) return;
              void onAccion(comanda.id, () => (comanda.estado === 'abierta' ? servicio.atenderComanda(comanda.id) : servicio.servirComanda(comanda.id)));
            }}
          >
            <Rotulo>{comanda.estado === 'abierta' ? 'Atender' : 'Servida'}</Rotulo>
          </Boton>
          {/* «Servida» se leía como un estado (AC-13.8): va debajo, para que el botón no cambie de lugar. */}
          {enCocina && (
            <p id={idCuando} className={`${estilos.nota} ${estilos.cuandoTocar}`}>
              Tócalo cuando la lleves a la mesa.
            </p>
          )}
        </div>
      )}
    </Tarjeta>
  );
}
