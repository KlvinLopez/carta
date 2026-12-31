import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { iniciarCanal, type Canal, type Lectura } from '../../compartido/eventos/canal';
import { iniciarSondeo } from '../../compartido/eventos/sondeo';
import { ErrorApi } from '../../compartido/http';
import { intervaloPorFase } from '../canal/fase';
import { AZAR_DEL_REINTENTO_SOLO, esPasajero, regresosDeLaRed, REINTENTO_SOLO_MAX_MS, REINTENTO_SOLO_MS, useReintentoSolo } from '../menu/useReintentoSolo';
import { crearEscrituras } from '../orden/escrituras';
import { SE_DICEN_EN_LA_HOJA, useCambio } from './cambio';
import { crearClaveDeIntento } from './claveDeIntento';
import { dondeEstoy, type DondeEstoy } from './dondeEstoy';
import { claseDeError, detallesDeRechazo, esDefinitivo, esTransitorio, sinEnvoltura, type ClaseError, type DetallesRechazo } from './errores';
import { espejoLocal, marcaDeMesa, type Espejo } from './espejo';
import { conLaMesaQueSeVe, DE_LA_ENTRADA, type EnDuda, type MesaCambiada } from './mesaQueSeVe';
import { useOtraPestana } from './otraPestana';
import { RUTA_EVENTOS_COMENSAL, VERSION_DE_NINGUNA, type DatosUnirse, type EntrarRespuesta, type ItemArmado, type MesaVista, type MiembroRespuesta, type Relectura, type RespuestaEstado, type ServicioEntrada, type SesionEstado, type SesionResumen } from './servicio';

/**
 * Una sola reentrada automática tras un 401 (cubre el token de 6 h vencido). Cada `entrar` sin
 * cookie crea un comensal: si el 401 vuelve enseguida, el navegador no guarda la cookie y no se
 * insiste sin que la persona toque. Se reinicia cuando una lectura del estado funciona de verdad.
 */
const REENTRADAS_MAXIMAS = 1;
/** Cuántas veces seguidas se pide la mesa con `releer` si algo cambió mientras volaba [supuesto]: con más, es que no se pudo. */
const MAX_RELECTURAS = 5;

/**
 * Cuántas veces pasa sola una pestaña a la mesa de la cookie, o pregunta cuál es (AC-34.7), en un minuto (T-4.145). Es sólo un
 * seguro contra una cookie que cambie sin parar: cambiarse de mesa un par de veces seguidas no debe llegar. No lo borra una lectura buena, porque
 * tras pasar siempre hay una. Supuesto: 5 (dato por conseguir en el piloto: cuántas veces se cambia de mesa una persona).
 */
export const PASOS_MAXIMOS = 5;
export const PASOS_VENTANA_MS = 60_000;

const desfaseDe = (fecha: number | null | undefined) => (fecha == null ? null : fecha - Date.now());

export interface DatosMesa {
  sesion: SesionResumen;
  yo: MiembroRespuesta;
  /** `null` hasta la primera lectura del estado. */
  estado: SesionEstado | null;
  /** El reloj del servidor menos el del teléfono al leer `estado`; `null` si la respuesta no dijo la hora. */
  desfaseMs?: number | null;
  /** El servidor reconoció al mismo invitado que el espejo local recordaba (AC-01.4). */
  regresa: boolean;
  /** La última lectura del estado falló: se conserva lo pintado y se avisa sin tapar la pantalla. */
  aviso: 'red' | 'servidor' | null;
}

export type VistaEntrada =
  | { fase: 'cargando' }
  /** Escaneó el QR y todavía no es comensal (AC-42.1): ve el menú y arma su orden en su teléfono; no cuenta en la mesa. */
  | { fase: 'viendo'; mesa: MesaVista }
  | ({ fase: 'lista' } & DatosMesa)
  | {
      fase: 'error';
      clase: ClaseError;
      restaurante: string | null;
      reintentarEn: number | null;
      detalles: DetallesRechazo | null;
      fallo: FalloEntrada | null;
      /** Lo que se acabó es otra mesa, y la que se enseñaba sigue siendo la suya: lo que tenía guardado de ella se queda (AC-34.7). */
      eraOtra?: boolean;
    };

/**
 * El fallo con que se abrió la pantalla de error. Su identidad es la de la espera del reintento solo (T-4.106): un reintento
 * que vuelve a fallar no crea otro, así que ni la espera ni la pantalla empiezan de nuevo.
 */
export interface FalloEntrada {
  clase: ClaseError;
  reintentarEn: number | null;
  pasajero: boolean;
  /** `regresosDeLaRed()` al pedir lo que falló (`useReintentoSolo`); `undefined` si no se sabe. */
  salida: number | undefined;
}

export type ResultadoSalir =
  | { ok: true }
  | { ok: false; motivo: 'cargos'; mensaje: string }
  | { ok: false; motivo: 'sin_conexion' | 'limite' | 'generico' | 'cerrada' | 'credencial' | 'ocupado' };

/** Unirse con una llave (Spec 004): lo que la hoja de unirse le dice a la persona; el resto cambia la vista. */
export type ResultadoUnirse =
  | { ok: true; noSubieron: string[] }
  | { ok: false; motivo: 'codigo_incorrecto' | 'llave_vencida' | 'llave_necesaria' | 'entrada_cerrada' | 'llena' | 'mesa_cerrando' | 'sin_conexion' | 'limite' | 'generico' | 'ocupado' };

/** Con qué se une: las cifras (con el código de la mesa de este escaneo), el secreto del QR de la llave o nada (variante cómoda). */
export interface ComoUnirse {
  cifras?: string;
  llave?: string;
}

/** Lo que el teléfono armó antes de unirse (AC-42.1, AC-42.6) y los minutos que miró el menú (AC-42.24). */
export interface ArmadoAlUnirse {
  orden: ItemArmado[];
  minutosMenu: number;
}

/**
 * `/m/mesa` (A5): volver a su mesa **con el pase**, sin código de mesa. `entrada` es lo que ya se sabe (de una entrada recién
 * hecha: no hace falta preguntar); sin ella se lee `GET /p/sesion` con la cookie, que dice también de qué restaurante es
 * (T-4.145). `restaurante` (de «Seguir en la mesa N») y el espejo son para una API de antes, que no lo dice.
 */
export interface PaseInicial {
  entrada?: EntrarRespuesta;
  restaurante?: { nombre: string; slug: string } | null;
}

/**
 * Sólo en `/m/mesa` (T-4.145): el servidor dijo que la cookie es de otra mesa que la que se enseña (una pestaña vieja). Quien
 * tiene la pantalla la monta otra vez con `entrada`, para que nada de la mesa anterior pase a ésta. `cuenta` vive con él, por
 * encima de lo que se vuelve a montar.
 */
export interface PasoDeMesa {
  cuenta: { horas: number[] };
  pasar: (entrada: EntrarRespuesta) => void;
}

/** Lo que la pantalla hace cuando la entrada sabe algo que no es sólo suyo. */
export interface AvisosDeLaEntrada {
  /** Se tocó algo en una mesa que ya no es la del pase: hay que decirlo, aunque esta pantalla ya no esté (AC-34.7). */
  alCambiarDeMesa?: (c: MesaCambiada) => void;
  /** Se quita la mesa mientras se pregunta cuál es: nada de lo que tuviera encima vuelve con la que resulte. */
  alPreguntar?: () => void;
  /** Ya no está en esa sesión: la orden que se armaba en ella se borra del teléfono. */
  alOlvidarOrden?: (sesion: string) => void;
  /** Ni en esa mesa (su huella). */
  alOlvidarMesa?: (mesa: string) => void;
}

export type ResultadoAlias =
  | { ok: true }
  | { ok: false; motivo: 'alias_no_permitido' | 'invalido' | 'credencial' | 'sin_conexion' | 'limite' | 'generico' | 'ocupado' };

// Una sola entrada en vuelo por servicio y código: el doble toque, el doble montaje de StrictMode y dos pestañas
// montadas a la vez comparten la misma llamada (si no, sin cookie previa cada una crearía un comensal). Se puede
// cancelar: una entrada lenta de otra mesa no debe dejar su cookie por encima de la de la mesa actual. «Entrar» es
// **ver** la mesa (AC-42.1) y, sólo si este teléfono ya es comensal de ella, reanudarla.
type ResultadoEntrada = { tipo: 'dentro'; respuesta: EntrarRespuesta } | { tipo: 'viendo'; mesa: MesaVista };
/** `otra`: no es comensal de la mesa que se abrió porque su pase es de ésa (AC-34.7). */
type ResultadoPregunta = ResultadoEntrada | { tipo: 'otra'; estado: SesionEstado };
interface EnVuelo {
  promesa: Promise<ResultadoEntrada>;
  control: AbortController;
  /** `regresosDeLaRed()` al pedirla: si al fallar cambió, la red volvió con ella en camino (T-4.123). */
  salida: number;
  /** Cuántos la esperan. Sólo el reintento solo se va antes de que responda, con su señal. */
  esperan: number;
}
const enVuelo = new WeakMap<ServicioEntrada, Map<string, EnVuelo>>();
const CLAVE_PASE = '\u0000pase';

type RestauranteDeLaMesa = SesionResumen['restaurante'];

/** Lo que `entrar` habría contestado, dicho por el estado de la mesa; `null` si no se sabe quién es o de qué restaurante. */
function entradaDelEstado(e: SesionEstado, restaurante: RestauranteDeLaMesa | null | undefined): EntrarRespuesta | null {
  const yo = e.miembros.find((m) => m.id === e.yo);
  if (!yo || !restaurante?.slug) return null;
  return {
    sesion: { id: e.id, estado: e.estado, mesa: e.mesa, restaurante },
    miembro: { id: yo.id, alias: yo.alias, color_avatar: yo.color_avatar, rol: yo.rol },
  };
}

/** De qué restaurante es la mesa según el teléfono: sólo cuando una API de antes no lo dice. */
function restauranteRecordado(e: SesionEstado, pase: PaseInicial, espejo: Espejo): RestauranteDeLaMesa {
  // Manda el `slug` guardado, si es de la sesión de la cookie. El del historial (`pase`) queda para cuando no hay espejo de
  // esta sesión: esa pestaña puede ser vieja y de otro restaurante, y lo de aquí se vuelve a guardar.
  const huella = espejo.leer();
  const slug = (huella?.sesion === e.id ? huella.slug : undefined) ?? pase.restaurante?.slug ?? '';
  const nombre = pase.restaurante?.slug === slug ? pase.restaurante.nombre : '';
  return { id: '', nombre, slug, logo_url: null, tema: 'vino' };
}

/** Con el restaurante que dice el servidor; la misma sesión si no cambió nada (o si no lo dice). */
function conRestaurante(sesion: SesionResumen, dicho: RestauranteDeLaMesa | null | undefined): SesionResumen {
  const antes = sesion.restaurante;
  if (!dicho || (antes.id === dicho.id && antes.slug === dicho.slug && antes.nombre === dicho.nombre && antes.logo_url === dicho.logo_url && antes.tema === dicho.tema)) return sesion;
  return { ...sesion, restaurante: dicho };
}

/** `/m/mesa`: el pase (la cookie) basta para leer la mesa y su restaurante. */
async function entrarPorPase(servicio: ServicioEntrada, pase: PaseInicial, espejo: Espejo, signal: AbortSignal): Promise<ResultadoEntrada> {
  if (pase.entrada) return { tipo: 'dentro', respuesta: pase.entrada };
  const r = await servicio.estado(null, signal);
  if (r.sinCambios) throw new ErrorApi(401, 'TOKEN_EXPIRADO', 'Tu sesión venció.');
  const respuesta = entradaDelEstado(r.estado, r.estado.restaurante ?? restauranteRecordado(r.estado, pase, espejo));
  if (!respuesta) throw new ErrorApi(401, 'TOKEN_EXPIRADO', 'Tu sesión venció.');
  return { tipo: 'dentro', respuesta };
}

/**
 * La entrada, compartida: la que va en camino para ese código, o una nueva. Con `dejar` (el reintento solo, que no la pidió
 * nadie) se deja de esperar al cancelarse la señal (la página se ocultó) y, si no la espera nadie más, se cancela en ese
 * momento: el siguiente la pide de nuevo. Lo que pidió la persona o el montaje no la deja, así que ningún reintento se lo
 * cancela.
 */
function entrarUnica(servicio: ServicioEntrada, codigo: string | null, pase: PaseInicial, espejo: Espejo, dejar?: AbortSignal): EnVuelo {
  const clave = codigo ?? CLAVE_PASE;
  let porCodigo = enVuelo.get(servicio);
  if (!porCodigo) enVuelo.set(servicio, (porCodigo = new Map()));
  let vuelo = porCodigo.get(clave);
  if (!vuelo) {
    const control = new AbortController();
    const salida = regresosDeLaRed();
    const hacer = async (): Promise<ResultadoEntrada> => {
      if (codigo === null) return entrarPorPase(servicio, pase, espejo, control.signal);
      const mesa = await servicio.ver(codigo, control.signal);
      if (!mesa.soy_comensal) return { tipo: 'viendo', mesa };
      // La respuesta ya venía y ya nadie la espera (la página se ocultó): no se reanuda (T-4.106).
      if (control.signal.aborted) throw new DOMException('cancelado', 'AbortError');
      return { tipo: 'dentro', respuesta: await servicio.entrar(codigo, control.signal) };
    };
    const promesa = hacer().finally(() => {
      if (porCodigo.get(clave)?.promesa === promesa) porCodigo.delete(clave);
    });
    vuelo = { promesa, control, salida, esperan: 0 };
    porCodigo.set(clave, vuelo);
  }
  const esperado = vuelo;
  esperado.esperan += 1;
  dejar?.addEventListener(
    'abort',
    () => {
      esperado.esperan -= 1;
      if (esperado.esperan > 0) return;
      esperado.control.abort();
      if (porCodigo.get(clave) === esperado) porCodigo.delete(clave);
    },
    { once: true },
  );
  return esperado;
}

function cancelarEntrada(servicio: ServicioEntrada, codigo: string | null) {
  enVuelo.get(servicio)?.get(codigo ?? CLAVE_PASE)?.control.abort();
}

// Cuántas instancias vivas esperan la entrada de cada código. Sólo cuando la última se va (un
// desmontaje real, un código nuevo) se cancela la `entrar` en vuelo: si otra instancia se monta con el
// mismo código antes de que responda (StrictMode, volver de otra ruta), la comparte en vez de recibir un
// `AbortError` que se pintaría como «Algo salió mal».
const usuarios = new WeakMap<ServicioEntrada, Map<string, number>>();

function sumarUsuario(servicio: ServicioEntrada, codigo: string | null, delta: 1 | -1): number {
  const clave = codigo ?? CLAVE_PASE;
  let porCodigo = usuarios.get(servicio);
  if (!porCodigo) usuarios.set(servicio, (porCodigo = new Map()));
  const n = Math.max(0, (porCodigo.get(clave) ?? 0) + delta);
  if (n === 0) porCodigo.delete(clave);
  else porCodigo.set(clave, n);
  return n;
}

const SIN_PASE: PaseInicial = {};

/**
 * La entrada a la mesa. Con `codigo` (`/m/<codigo>`) escanear **ve** la mesa: si el teléfono ya es comensal la reanuda y,
 * si no, queda `viendo` el menú hasta que se una con una llave (`unirse`). Con `codigo = null` (`/m/mesa`, A5) vuelve a su
 * mesa con el pase.
 */
export function useEntrada(codigo: string | null, servicio: ServicioEntrada, espejo: Espejo = espejoLocal, pase: PaseInicial = SIN_PASE, paso?: PasoDeMesa, avisos: AvisosDeLaEntrada = {}) {
  const [vista, setVista] = useState<VistaEntrada>({ fase: 'cargando' });
  const [ciclo, setCiclo] = useState(0);
  const vivo = useRef(true);
  const intento = useRef(0);
  const restaurante = useRef<string | null>(null);
  const reentradas = useRef(0);
  const cambiando = useRef(false);
  const [claveUnirse] = useState(crearClaveDeIntento);
  /** La última vez que quiso unirse (con las cifras: sólo en memoria): «Cambiarme a esta mesa» la repite sin volver a escribirlas. */
  const ultimaEntrada = useRef<DatosUnirse | null>(null);
  /** El número de la mesa que se escaneó, para decir cuál no lo aceptó. */
  const mesaEscaneada = useRef<number | null>(null);
  /** Lo último que se pintó, al instante (no al renderizar): un aviso tardío no pisa a uno que ya se pintó. */
  const faseRef = useRef<VistaEntrada['fase']>('cargando');
  /** Miembro vigente: un PATCH tardío de otro miembro (ya reentramos) no lo toca. */
  const yoActual = useRef<string | null>(null);
  /** Sube cada vez que el canal pinta un estado entero (`releer` no pisa lo que llegó mientras tanto). */
  const lecturas = useRef(0);
  /** La versión de lo último que se pintó. */
  const versionPintada = useRef<string | null>(null);
  const canalVivo = useRef<{ canal: Canal; sesion: string } | null>(null);
  /** Sube con cada cambio de alias: una lectura pedida antes de él trae el alias viejo. */
  const cambiosAlias = useRef(0);
  const [escrituras] = useState(crearEscrituras);
  const pasoRef = useRef(paso);
  pasoRef.current = paso;
  /** Ya se pidió montar otra vez: lo que siga llegando a esta pantalla no pide otra. */
  const pasando = useRef(false);
  /** La sesión que esta pantalla ya enseñó. */
  const ensenada = useRef<string | null>(null);
  /** La entrada que esta pantalla traía sabida pinta una sola vez: todo reintento, venga de donde venga, pregunta antes de pintar. */
  const sabida = useRef(pase.entrada);
  const avisosRef = useRef(avisos);
  avisosRef.current = avisos;
  /** Sin pantalla que lo cuente (`/m/<codigo>` no se monta otra vez), las veces se cuentan aquí. */
  const cuentaPropia = useRef<PasoDeMesa['cuenta']>({ horas: [] });
  /** Se está preguntando de qué mesa es el pase; sigue puesto mientras nadie conteste, también entre reintentos. */
  const preguntando = useRef(false);
  /** Cuántas de esas preguntas se contestaron: la pantalla cambió bajo el dedo. */
  const [contestadas, setContestadas] = useState(0);
  /** Lo que salió de esta pantalla sin saberse si quedó. */
  const [enDuda] = useState<EnDuda>(() => new Map());
  /** «Ya estás en la mesa N», como lo dijo el servidor: si al preguntar resulta ser la misma, vuelve con sus botones. */
  const yaEnOtra = useRef<DetallesRechazo | null>(null);
  /** El comensal que otra pestaña había guardado cuando se preguntó por él, sin que la mesa resultara ser la suya. */
  const preguntadoPor = useRef<string | null>(null);

  /**
   * Ya no está en una mesa: se olvida lo guardado de ésa y de ninguna otra. Quien se cambió en otra pestaña tiene ahí la de ahora
   * (T-4.145), y su orden puede llevar una nota sin mandar.
   *
   * Cuál es lo dice el servidor (`dicha`), que habla de la cookie: puede haber vuelto a una mesa que ya dejó. Si no lo dice (una
   * API de antes, un código que ya no vale) se supone la que se enseñó o `preguntada`, la guardada al salir la petición, y la
   * orden sólo se borra si se enseñó aquí. `true`: se acabó otra, y la que se enseñaba sigue siendo la suya.
   *
   * `inexistente` es la huella de un código que no es de ninguna mesa: un 404 habla del código, no del pase, así que sólo se
   * lleva lo guardado con esa huella. Lo de otra mesa se queda, y lo que no dice de qué mesa es (quien entró con el QR del
   * mesero) también (T-4.156): si ya no está en ninguna, lo dirá el servidor en `/m/mesa`.
   */
  const olvidar = useCallback(
    (preguntada?: string, dicha: string | null = null, inexistente?: string): boolean => {
      const { alOlvidarOrden, alOlvidarMesa } = avisosRef.current;
      const huella = espejo.leer();
      const vista = ensenada.current;
      const eraLaGuardada = huella !== null && (dicha === null ? huella.sesion === vista || huella.sesion === preguntada : huella.sesion === dicha);
      const noEsDeEseCodigo = inexistente !== undefined && huella?.mesa !== inexistente;
      if (eraLaGuardada || (dicha === null && vista === null && !noEsDeEseCodigo)) espejo.olvidar();
      // Quien sólo está viendo acaba de escanear esa mesa: lo que se acabó es la visita anterior (sin red, su menú vuelve: AC-42.1).
      if (eraLaGuardada && huella.mesa !== undefined && faseRef.current !== 'viendo') alOlvidarMesa?.(huella.mesa);
      if (dicha !== null) alOlvidarOrden?.(dicha);
      const sigueSiendoSuya = dicha !== null && dicha !== vista && huella?.sesion === vista;
      if (vista !== null && !sigueSiendoSuya) alOlvidarOrden?.(vista);
      return sigueSiendoSuya;
    },
    [espejo],
  );

  const fallar = useCallback(
    (error: unknown, salida?: number, preguntada?: string) => {
      const crudo = claseDeError(error);
      // `/m/mesa` sin un pase que sirva no es un navegador que bloquea cookies: ya no es comensal (A5).
      const clase = codigo === null && crudo === 'credencial' ? 'sin_pase' : crudo;
      const detalles = detallesDeRechazo(error);
      // Una mesa que no existe, una sesión cerrada o un lugar que ya no es nuestro no tienen a quién recordar.
      const inexistente = clase === 'mesa_invalida' && codigo !== null ? marcaDeMesa(codigo) : undefined;
      const eraOtra = clase === 'mesa_invalida' || clase === 'cerrada' || clase === 'fuera_de_la_mesa' ? olvidar(preguntada, detalles.sesion, inexistente) : false;
      if (clase === 'ya_en_otra_mesa') yaEnOtra.current = detalles;
      const espera = error instanceof ErrorApi ? error.reintentarEn : null;
      faseRef.current = 'error';
      const fallo = { clase, reintentarEn: espera, pasajero: esPasajero(error), salida };
      setVista({ fase: 'error', clase, restaurante: detalles.restauranteNombre ?? restaurante.current, reintentarEn: espera, detalles, fallo, eraOtra });
    },
    [olvidar, codigo],
  );

  const aplicar = useCallback(
    (r: EntrarRespuesta) => {
      // En `/m/mesa`, un reintento que da con otra mesa que la que se enseñó también la monta otra vez.
      if (pasoRef.current && ensenada.current !== null && ensenada.current !== r.sesion.id) {
        pasando.current = true;
        pasoRef.current.pasar(r);
        return;
      }
      ensenada.current = r.sesion.id;
      const previo = espejo.leer();
      // En `/m/mesa` no hay código: la huella que ya se sabía de esta misma sesión se queda.
      const mesa = codigo !== null ? marcaDeMesa(codigo) : previo?.sesion === r.sesion.id ? previo.mesa : undefined;
      espejo.guardar({ miembro: r.miembro.id, sesion: r.sesion.id, slug: r.sesion.restaurante.slug, mesa });
      restaurante.current = r.sesion.restaurante.nombre;
      yoActual.current = r.miembro.id;
      ultimaEntrada.current = null; // ya está dentro: las cifras no hacen falta
      preguntadoPor.current = null; // lo guardado vuelve a ser de la que se ve
      setVista({
        fase: 'lista',
        sesion: r.sesion,
        yo: r.miembro,
        estado: null,
        regresa: previo?.miembro === r.miembro.id,
        aviso: null,
      });
    },
    [espejo, codigo],
  );

  /** En `/m/mesa` se pregunta por la mesa del pase: la que esté guardada al salir la petición. Con código se pregunta por ése. */
  const laDelPase = useCallback(() => (codigo === null ? espejo.leer()?.sesion : undefined), [codigo, espejo]);

  /** Lo que contestó una entrada: se pinta la mesa, queda viéndola o se dice en cuál está. */
  const pintar = useCallback(
    (r: ResultadoPregunta) => {
      if (preguntando.current) {
        preguntando.current = false;
        setContestadas((n) => n + 1);
      }
      if (r.tipo === 'otra') {
        const suya = r.estado.id;
        // La que se enseñaba se dejó: lo que se armaba en ella no se queda en el teléfono. El espejo ya es de la otra pestaña.
        if (ensenada.current !== null) avisosRef.current.alOlvidarOrden?.(ensenada.current);
        // No se sabe si podría cambiarse ni si ahí debe algo: eso lo dice el servidor al unirse. La única salida segura es la suya.
        const de = r.estado.restaurante;
        const detalles =
          yaEnOtra.current?.sesion === suya
            ? yaEnOtra.current
            : { restauranteNombre: de?.nombre ?? null, restauranteSlug: de?.slug ?? null, mesaNumero: r.estado.mesa.numero, sesion: suya, puedeCambiarse: false, puedeLlamar: false, sigueEnMesa: null };
        faseRef.current = 'error';
        setVista({ fase: 'error', clase: 'ya_en_otra_mesa', restaurante: null, reintentarEn: null, detalles, fallo: null });
      } else if (r.tipo === 'viendo') {
        restaurante.current = r.mesa.restaurante.nombre;
        mesaEscaneada.current = r.mesa.mesa_numero;
        faseRef.current = 'viendo';
        setVista({ fase: 'viendo', mesa: r.mesa });
      } else aplicar(r.respuesta);
    },
    [aplicar],
  );

  /**
   * Ver la mesa o, con el pase, cuál es. Si se pregunta por la de ahora (AC-34.7) y la del código ya no es suya, se lee con el
   * pase en cuál está: nunca se vuelve a sentar a nadie, que en la variante cómoda sería unirse a la que ya dejó.
   */
  const pedir = useCallback(
    async (vuelo: EnVuelo): Promise<ResultadoPregunta> => {
      const r = await vuelo.promesa;
      if (r.tipo !== 'viendo' || !preguntando.current) return r;
      const preguntada = espejo.leer()?.sesion;
      try {
        const e = await servicio.estado(null);
        return e.sinCambios ? r : { tipo: 'otra', estado: e.estado };
      } catch (error) {
        if (!esDefinitivo(error)) throw error;
        const clase = claseDeError(error);
        if (vivo.current && (clase === 'cerrada' || clase === 'fuera_de_la_mesa')) olvidar(preguntada, detallesDeRechazo(error).sesion);
        return r;
      }
    },
    [servicio, espejo, olvidar],
  );

  const entrar = useCallback(async () => {
    const mio = ++intento.current;
    setVista({ fase: 'cargando' });
    const con = { ...pase, entrada: sabida.current };
    sabida.current = undefined;
    const preguntada = laDelPase();
    const vuelo = entrarUnica(servicio, codigo, con, espejo);
    try {
      const r = await pedir(vuelo);
      if (vivo.current && mio === intento.current) pintar(r);
    } catch (error) {
      if (vivo.current && mio === intento.current) fallar(error, vuelo.salida, preguntada);
    }
  }, [servicio, codigo, pase, espejo, laDelPase, pedir, pintar, fallar]);

  useEffect(() => {
    vivo.current = true;
    sumarUsuario(servicio, codigo, 1);
    void entrar();
    return () => {
      vivo.current = false;
      sumarUsuario(servicio, codigo, -1);
      // Se decide después del desmontaje: un montaje inmediato del mismo código (StrictMode, otra
      // instancia) vuelve a sumar antes y la entrada sigue.
      setTimeout(() => {
        if (!usuarios.get(servicio)?.get(codigo ?? CLAVE_PASE)) cancelarEntrada(servicio, codigo);
      }, 0);
    };
  }, [entrar, servicio, codigo]);

  /** El token venció o no llegó: se vuelve a entrar con el código (crea un comensal nuevo si hace falta). */
  const reentrar = useCallback(async () => {
    if (reentradas.current >= REENTRADAS_MAXIMAS) {
      setVista({ fase: 'error', clase: 'credencial', restaurante: restaurante.current, reintentarEn: null, detalles: null, fallo: null });
      return;
    }
    reentradas.current += 1;
    if (codigo === null) {
      // Con el pase perdido no hay código con el que volver a entrar: se escanea el QR de la mesa (A5).
      faseRef.current = 'error';
      setVista({ fase: 'error', clase: 'sin_pase', restaurante: restaurante.current, reintentarEn: null, detalles: null, fallo: null });
      return;
    }
    const mio = ++intento.current;
    const vuelo = entrarUnica(servicio, codigo, SIN_PASE, espejo);
    try {
      const r = await vuelo.promesa;
      if (!vivo.current || mio !== intento.current) return;
      if (r.tipo === 'viendo') {
        // El pase venció y ya no es comensal: vuelve a ver el menú; para pedir necesita otra llave (Spec 004).
        faseRef.current = 'viendo';
        setVista({ fase: 'viendo', mesa: r.mesa });
      } else {
        aplicar(r.respuesta);
        setCiclo((c) => c + 1);
      }
    } catch (error) {
      if (vivo.current && mio === intento.current) fallar(error, vuelo.salida);
    }
  }, [servicio, codigo, espejo, aplicar, fallar]);

  /** Una vez más que esta pestaña cambia de mesa sola. Pasado el tope lo dice y deja de repetirlo: `false`. */
  const cabeOtroPaso = useCallback((): boolean => {
    const cuenta = pasoRef.current?.cuenta ?? cuentaPropia.current;
    const ahora = Date.now();
    // Una hora por delante de la de ahora es de antes de que el reloj del teléfono se moviera: no cuenta.
    cuenta.horas = cuenta.horas.filter((hora) => hora <= ahora && ahora - hora < PASOS_VENTANA_MS);
    if (cuenta.horas.length < PASOS_MAXIMOS) {
      cuenta.horas.push(ahora);
      return true;
    }
    intento.current += 1; // lo que siga en camino ya no pinta
    preguntando.current = true; // tampoco se sabe de qué mesa es el pase: sin respuesta no se enseña ninguna carta
    faseRef.current = 'error';
    setVista({ fase: 'error', clase: 'credencial', restaurante: null, reintentarEn: null, detalles: null, fallo: null });
    return false;
  }, []);

  /**
   * El estado es de otra sesión que la que se enseña. En `/m/mesa`, si dice quién es y de qué restaurante, se pasa a ésa (lo de
   * antes se quita con la pantalla entera). `false` si no se puede: sin código, sólo queda que el lugar venció.
   */
  const pasarALaDelPase = useCallback((e: SesionEstado): boolean => {
    const destino = pasoRef.current;
    const entrada = destino && entradaDelEstado(e, e.restaurante);
    if (!entrada) return false;
    if (!vivo.current || pasando.current) return true;
    if (!cabeOtroPaso()) return true;
    pasando.current = true;
    destino.pasar(entrada);
    return true;
  }, [cabeOtroPaso]);

  /**
   * AC-34.7: el pase puede ser ya de otra mesa que la que se enseña. Se quita de la vista y se pregunta cuál es, como al abrir la
   * página: mientras nadie conteste no vuelve la de antes, y si no se pudo, lo dice y se reintenta.
   */
  const preguntarCualEs = useCallback(() => {
    if (!vivo.current || pasando.current || preguntando.current) return;
    if (!cabeOtroPaso()) return;
    preguntando.current = true;
    avisosRef.current.alPreguntar?.();
    void entrar();
  }, [cabeOtroPaso, entrar]);

  /**
   * El servidor no hizo lo que se tocó porque el pase ya es de otra mesa. Lo dice todo servicio de la mesa, y se decide sólo aquí.
   * Un «no» tardío de una mesa que ya no se ve no dice nada de la que sí: se cuenta y no se pregunta otra vez.
   */
  const aLaVista = useRef<string | null>(null);
  const mesaCambio = useCallback(
    (c: MesaCambiada) => {
      avisosRef.current.alCambiarDeMesa?.(c);
      if (c.sesion === aLaVista.current) preguntarCualEs();
    },
    [preguntarCualEs],
  );

  /** El nombre para los avisos y el `slug` guardado de esta sesión, con lo que dice el servidor (el dueño pudo cambiarlos). */
  const anotarRestaurante = useCallback(
    ({ id, restaurante: dicho }: SesionEstado) => {
      if (!dicho) return;
      restaurante.current = dicho.nombre;
      const huella = espejo.leer();
      if (huella?.sesion === id && huella.slug !== dicho.slug) espejo.guardar({ ...huella, slug: dicho.slug });
    },
    [espejo],
  );

  // Escaneó la mesa que el teléfono recordaba y ya no es comensal de ella (se cerró o la quitaron con la app cerrada): lo que se
  // guardó no se queda (AC-10.3). De cuál habla lo dice su pase, que pudo volver a otra: hasta que conteste Carta se vuelve a
  // preguntar, con las esperas de todo lo que se pide solo. Si se cierra antes, lo guardado vence solo.
  const soloMira = vista.fase === 'viendo';
  useEffect(() => {
    if (!soloMira || codigo === null) return;
    const guardada = espejo.leer();
    if (guardada?.mesa !== marcaDeMesa(codigo)) return;
    const sondeo = iniciarSondeo({
      cada: REINTENTO_SOLO_MS,
      retrocesoMax: REINTENTO_SOLO_MAX_MS,
      azar: AZAR_DEL_REINTENTO_SOLO,
      retryAfterComoMinimo: true,
      leer: async (_etag, signal) => {
        try {
          const r = await servicio.estado(null, signal);
          if (!signal.aborted && !r.sinCambios && r.estado.id !== guardada.sesion) avisosRef.current.alOlvidarOrden?.(guardada.sesion);
        } catch (error) {
          if (signal.aborted) return { tipo: 'detenida' }; // el sondeo ya no escucha
          if (esPasajero(error) || sinEnvoltura(error)) return { tipo: 'fallo', reintentarEnS: error instanceof ErrorApi ? error.reintentarEn : null };
          // Una API de antes no dice de cuál habla: no se olvida ninguna.
          const { sesion } = detallesDeRechazo(error);
          if (sesion !== null) olvidar(undefined, sesion);
          else if (claseDeError(error) === 'credencial') avisosRef.current.alOlvidarOrden?.(guardada.sesion); // sin pase no está en ninguna
        }
        return { tipo: 'detenida' };
      },
    });
    return () => sondeo.detener();
  }, [soloMira, codigo, servicio, espejo, olvidar]);

  // El estado de la mesa llega por el canal de avisos (ADR-018, T-3.21): una línea por pestaña y la lectura
  // `GET /p/sesion` con su ETag sólo cuando la versión anunciada no es la propia. El sondeo vive dentro del
  // canal, como respaldo y modo degradado por fase de la mesa. `private, no-store`: el 304 es cosa nuestra.
  faseRef.current = vista.fase;
  const clave = vista.fase === 'lista' ? vista.sesion.id : null;
  /** La sesión de la mesa que dice la pantalla, también «Ya estás en la mesa N»: con ella sale lo que se toque (AC-34.7). */
  const seVe = vista.fase === 'error' && vista.clase === 'ya_en_otra_mesa' ? (vista.detalles?.sesion ?? null) : clave;
  aLaVista.current = seVe;
  const deLaMesa = useMemo(() => conLaMesaQueSeVe(servicio, DE_LA_ENTRADA, clave, enDuda, mesaCambio), [servicio, clave, enDuda, mesaCambio]);

  useEffect(() => {
    if (!clave) return;
    let estadoActual: SesionEstado | null = null;
    /** Se ve la mesa de una versión y mi orden de otra: no hay ninguna que mandar, y un 304 las dejaría así para siempre. */
    let aMedias = false;

    /** De quién era lo guardado al abrir la línea: si dice que se acabó, habla de ésa. */
    let deLaLinea: string | undefined;

    const leer = async (etag: string | null, signal: AbortSignal, esperada: string | null): Promise<Lectura> => {
      const preguntada = espejo.leer()?.sesion;
      const versionAlias = cambiosAlias.current;
      const escritas = escrituras.terminadas();
      try {
        const r = await servicio.estado(aMedias ? null : etag, signal, esperada);
        if (signal.aborted) return { tipo: 'fallo', reintentarEnS: null };
        // Pedido antes de un cambio de alias: trae el alias viejo. Se descarta, sin guardar su ETag.
        if (cambiosAlias.current !== versionAlias) return { tipo: 'otra_vez' };
        if (!r.sinCambios && r.estado.id !== clave) {
          // El servidor nos tiene en otra sesión que la de esta entrada: en `/m/mesa` se pasa a la de la cookie y, con código, se
          // pregunta si es otra de esta mesa o la de otra (AC-34.7).
          if (codigo !== null) preguntarCualEs();
          else if (!pasarALaDelPase(r.estado)) void reentrar();
          return { tipo: 'detenida' };
        }
        reentradas.current = 0;
        // Salió antes de que terminara una escritura de la orden: lo de la mesa se pinta ya, mi orden no (puede no traerla).
        const vieja = !r.sinCambios && (escrituras.enCurso() || escrituras.terminadas() !== escritas);
        if (!r.sinCambios) {
          estadoActual = r.estado;
          aMedias = vieja;
          // La de antes no cuenta: no trae mi orden, y ya se pide otra. Contándola, `releer` tiraba la suya, que sí la trae.
          if (!vieja) lecturas.current += 1;
          anotarRestaurante(r.estado);
        }
        // Se mide al llegar la respuesta, no al pintarla.
        const desfaseMs = r.sinCambios ? null : desfaseDe(r.fecha);
        setVista((v) => {
          if (v.fase !== 'lista') return v;
          if (r.sinCambios) return v.aviso ? { ...v, aviso: null } : v;
          return { ...v, sesion: conRestaurante(v.sesion, r.estado.restaurante), estado: vieja ? { ...r.estado, mi_orden: v.estado?.mi_orden } : r.estado, desfaseMs, aviso: null };
        });
        if (vieja) {
          // Se pide otra, sin guardar el ETag de ésta, cuando no quede ninguna en vuelo.
          await escrituras.quietas();
          return { tipo: 'otra_vez' };
        }
        // Un 304 habla de la versión que se mandó: si `releer` pintó otra mientras volaba, la que se ve sigue siendo ésa.
        if (!r.sinCambios) versionPintada.current = r.etag;
        return { tipo: 'ok', etag: versionPintada.current };
      } catch (error) {
        if (signal.aborted) return { tipo: 'fallo', reintentarEnS: null };
        const clase = claseDeError(error);
        // Retirado o flotante (403): la pantalla «ya no estás en la mesa» y el canal se apaga. Sin esto el sondeo
        // degradado preguntaría para siempre con el aviso «servidor».
        if (clase === 'cerrada' || clase === 'mesa_invalida' || clase === 'fuera_de_la_mesa') {
          fallar(error, undefined, preguntada);
          return { tipo: 'detenida' };
        }
        if (clase === 'credencial') {
          void reentrar();
          return { tipo: 'detenida' };
        }
        const aviso = clase === 'sin_conexion' ? 'red' : 'servidor';
        setVista((v) => (v.fase === 'lista' && v.aviso !== aviso ? { ...v, aviso } : v));
        return { tipo: 'fallo', reintentarEnS: error instanceof ErrorApi ? error.reintentarEn : null };
      }
    };

    const canal = iniciarCanal({
      ruta: RUTA_EVENTOS_COMENSAL,
      abrir: () => {
        deLaLinea = espejo.leer()?.sesion;
        return servicio.abrirLinea();
      },
      leer,
      intervaloDegradado: () => intervaloPorFase(estadoActual),
      // Quien escucha ya no vale: la línea ya se detuvo, sin reentrada. Retirado: «ya no estás en la mesa»; el resto
      // (mesa limpia, pase vencido…): «La mesa se cerró».
      alFin: (motivo) => {
        if (motivo === 'reemplazada') return;
        if (motivo === 'retirado') fallar(new ErrorApi(403, 'FUERA_DE_LA_MESA', 'Ya no estás en la mesa.'), undefined, deLaLinea);
        else fallar(new ErrorApi(410, 'SESION_CERRADA', 'La mesa se cerró.'), undefined, deLaLinea);
      },
    });
    canalVivo.current = { canal, sesion: clave };
    return () => {
      canalVivo.current = null;
      canal.detener();
    };
  }, [clave, ciclo, servicio, espejo, codigo, fallar, reentrar, escrituras, preguntarCualEs, pasarALaDelPase, anotarRestaurante]);

  // Un fallo pasajero se vuelve a pedir solo (T-4.106), sin pasar por «cargando»: ver la mesa y, si ya es comensal,
  // reanudarla. Nunca `unirse`. Con la copia del menú a la vista también lo genérico, porque su aviso dice «Seguimos
  // intentando» (T-4.36); lo avisa quien pinta la copia.
  const [copiaALaVista, ponerCopiaALaVista] = useState(false);
  const seRepite = (pasajero: boolean, clase: ClaseError) => pasajero || (copiaALaVista && clase === 'generico');
  const falloVisto = vista.fase === 'error' ? vista.fallo : null;
  const preguntadaAlReintentar = useRef<string | undefined>(undefined);
  useReintentoSolo<ResultadoPregunta>({
    fallo: falloVisto && seRepite(falloVisto.pasajero, falloVisto.clase) ? falloVisto : null,
    pedir: async (signal) => {
      preguntadaAlReintentar.current = laDelPase();
      try {
        // Como todo reintento, pregunta antes de pintar: nunca con la entrada que traía la pantalla (T-4.145).
        return await pedir(entrarUnica(servicio, codigo, { ...pase, entrada: undefined }, espejo, signal));
      } catch (error) {
        // El aviso de la copia dice lo último que falló (la red o el servidor); sin copia la pantalla no cambia.
        const clase = claseDeError(error);
        if (copiaALaVista && !signal.aborted) setVista((v) => (v.fase === 'error' ? { ...v, clase } : v));
        throw error;
      }
    },
    alLlegar: pintar,
    alRendirse: (error) => fallar(error, undefined, preguntadaAlReintentar.current),
    seRepite: (error) => seRepite(esPasajero(error), claseDeError(error)),
  });

  const cambiarAlias = useCallback(
    async (alias: string): Promise<ResultadoAlias> => {
      if (cambiando.current) return { ok: false, motivo: 'ocupado' };
      cambiando.current = true;
      cambiosAlias.current += 1;
      try {
        const m = await deLaMesa.cambiarAlias(alias);
        cambiosAlias.current += 1;
        if (m.id !== yoActual.current) {
          // Reentramos como otro comensal mientras tanto: este cambio ya no es de quien está en pantalla.
          return { ok: false, motivo: 'credencial' };
        }
        if (vivo.current) {
          setVista((v) =>
            v.fase !== 'lista'
              ? v
              : {
                  ...v,
                  yo: m,
                  estado: v.estado
                    ? { ...v.estado, miembros: v.estado.miembros.map((x) => (x.id === m.id ? { ...x, alias: m.alias } : x)) }
                    : null,
                },
          );
        }
        return { ok: true };
      } catch (error) {
        const clase = claseDeError(error);
        if (error instanceof ErrorApi && error.estado === 422) {
          // El alias anterior se queda (AC-03.3).
          return { ok: false, motivo: error.codigo === 'ALIAS_NO_PERMITIDO' ? 'alias_no_permitido' : 'invalido' };
        }
        // Ya no está en la mesa (T-4.52: su nombre es el título de la cuenta que dejó): misma pantalla que `salir`.
        if (clase === 'cerrada' || clase === 'fuera_de_la_mesa') {
          if (vivo.current) fallar(error);
          return { ok: false, motivo: 'generico' };
        }
        if (clase === 'credencial') {
          if (vivo.current) void reentrar();
          return { ok: false, motivo: 'credencial' };
        }
        if (clase === 'mesa_cambiada') return { ok: false, motivo: 'ocupado' }; // la hoja no dice nada: ya lo dice `mesaCambio`
        return { ok: false, motivo: clase === 'sin_conexion' || clase === 'limite' ? clase : 'generico' };
      } finally {
        cambiando.current = false;
      }
    },
    [deLaMesa, fallar, reentrar],
  );

  /** «Salir de la mesa» (AC-34.4). Con consumo por pagar o platillos por servir el servidor dice no, con su mensaje. */
  const salir = useCallback(async (): Promise<ResultadoSalir> => {
    try {
      await deLaMesa.salir();
      if (!vivo.current) return { ok: true };
      olvidar();
      setVista({ fase: 'error', clase: 'salio', restaurante: restaurante.current, reintentarEn: null, detalles: null, fallo: null });
      return { ok: true };
    } catch (error) {
      const clase = claseDeError(error);
      if (error instanceof ErrorApi && error.estado === 409 && error.codigo === 'CARGOS_SIN_PAGAR') {
        return { ok: false, motivo: 'cargos', mensaje: error.message };
      }
      if (clase === 'cerrada') {
        if (vivo.current) fallar(error);
        return { ok: false, motivo: 'cerrada' };
      }
      if (clase === 'fuera_de_la_mesa') {
        if (vivo.current) fallar(error);
        return { ok: true };
      }
      if (clase === 'credencial') {
        if (vivo.current) void reentrar();
        return { ok: false, motivo: 'credencial' };
      }
      if (clase === 'mesa_cambiada') return { ok: false, motivo: 'ocupado' };
      return { ok: false, motivo: clase === 'sin_conexion' || clase === 'limite' ? clase : 'generico' };
    }
  }, [deLaMesa, olvidar, fallar, reentrar]);

  /**
   * «Cambiarme a esta mesa» (AC-34.6, T-4.45): repite la última entrada con `cambiarme`. El espejo no se toca hasta que lo
   * aceptan: si no, «Seguir en la mesa N» se quedaría sin saber cuál es.
   */
  const cambio = useCambio({
    servicio,
    entrada: () => ultimaEntrada.current ?? { codigo: codigo ?? undefined, minutosMenu: 0, orden: [] },
    mesaNueva: () => mesaEscaneada.current,
    veia: () => aLaVista.current,
    alEstarEnOtra: (c) => {
      if (!vivo.current) return;
      avisosRef.current.alCambiarDeMesa?.(c);
      setContestadas((n) => n + 1);
    },
    alEntrar: (r) => {
      if (vivo.current) aplicar(r);
    },
    alCaminoNormal: (error) => {
      if (!vivo.current) return;
      // Ya no tiene otra mesa: es alguien que escaneó ésta y no pudo entrar. Vuelve a verla, con su «Unirme».
      if (SE_DICEN_EN_LA_HOJA.includes(claseDeError(error))) void entrar();
      else fallar(error);
    },
  });

  // Con un cambio en camino o por confirmar no se pregunta: en qué mesa está lo dirá él. Y una sola vez por cada quien: si la
  // cookie volvió a la que se ve (T-4.157), lo guardado sigue diciendo otra y se preguntaría sin fin.
  useOtraPestana(seVe, espejo, ({ miembro }) => {
    if (miembro === preguntadoPor.current || (clave === null && cambio.sinContestar())) return;
    preguntadoPor.current = miembro;
    preguntarCualEs();
  });

  /** «Ver mi mesa» sin saber si el cambio se hizo: entra a ésta si ya es suya y, si no tiene ninguna, vuelve a verla. */
  const verMiMesa = useCallback(async (): Promise<DondeEstoy> => {
    const r = await dondeEstoy(servicio, codigo);
    if (!vivo.current) return r;
    if (r.donde === 'esta') aplicar(r.respuesta);
    else if (r.donde === 'ninguna') void entrar();
    return r;
  }, [servicio, codigo, aplicar, entrar]);

  /**
   * Unirse a la mesa con una llave (Spec 004, AC-42.6): `cifras` (con el código de la mesa que se escaneó), el secreto del QR de
   * la llave o, en la variante cómoda, nada. Lo armado sube con la persona. `Idempotency-Key` por intento (I1): se conserva sólo
   * al repetir el mismo intento tras un fallo transitorio. Lo que sólo importa a la hoja de unirse vuelve en el resultado
   * (código equivocado, llave vencida, mesa llena o cerrando su cuenta) y la vista no cambia: quien no pudo entrar sigue
   * viendo el menú, con su botón. Ya en otra mesa, mesa cerrada o código que no existe sí cambian la vista.
   */
  const unirse = useCallback(
    async (como: ComoUnirse, armado: ArmadoAlUnirse): Promise<ResultadoUnirse> => {
      if (cambiando.current) return { ok: false, motivo: 'ocupado' };
      cambiando.current = true;
      const huella = `${como.llave !== undefined ? 'l' : como.cifras !== undefined ? 'c' : 'n'}:${como.llave ?? como.cifras ?? ''}:${JSON.stringify(armado.orden)}`;
      const clave = claveUnirse.para(huella);
      const datos: DatosUnirse = { codigo: codigo ?? undefined, cifras: como.cifras, llave: como.llave, minutosMenu: armado.minutosMenu, orden: armado.orden };
      ultimaEntrada.current = datos;
      try {
        const r = await servicio.unirse(datos, clave);
        claveUnirse.soltar();
        if (vivo.current) aplicar(r);
        return { ok: true, noSubieron: r.no_subieron ?? [] };
      } catch (error) {
        const clase = claseDeError(error);
        if (!esTransitorio(error)) claveUnirse.soltar();
        if (clase === 'codigo_incorrecto' || clase === 'llave_vencida' || clase === 'llave_necesaria' || clase === 'entrada_cerrada' || clase === 'llena' || clase === 'mesa_cerrando' || clase === 'sin_conexion' || clase === 'limite') return { ok: false, motivo: clase };
        // Ya en otra mesa, mesa cerrada, mesa que no existe: cada una con su pantalla.
        if (vivo.current && (clase === 'ya_en_otra_mesa' || clase === 'mesa_invalida' || clase === 'cerrada')) fallar(error);
        return { ok: false, motivo: 'generico' };
      } finally {
        cambiando.current = false;
      }
    },
    [servicio, codigo, aplicar, fallar, claveUnirse],
  );

  /** Una acción de la orden o de la cuenta supo por un 403 que el personal ya no lo tiene en la mesa. */
  const fueraDeLaMesa = useCallback(() => {
    // El primero en llegar gana: un 403 tardío no cambia «La mesa se cerró» (ni cualquier otra pantalla de error).
    if (vivo.current && faseRef.current !== 'error') fallar(new ErrorApi(403, 'FUERA_DE_LA_MESA', 'Ya no estás en la mesa.'));
  }, [fallar]);

  /** Otra parte de la pantalla (la orden) supo por un 410 que la mesa se cerró: misma vista que cuando lo dice el canal. */
  const cerrarMesa = useCallback(() => {
    if (vivo.current && faseRef.current !== 'error') fallar(new ErrorApi(410, 'SESION_CERRADA', 'La mesa se cerró.'));
  }, [fallar]);

  /**
   * Una lectura suelta de la mesa, fuera del canal, cuando una acción supo que lo pintado ya es viejo o no puede saberlo sola
   * (404 de «Yo pago la de Ana», de «Quitar» o de cambiar un platillo; confirmar tras una respuesta perdida). No programa nada.
   *
   * Devuelve la mesa **que leyó y pintó**, para que se decida con eso y no comparando lo que se ve. La que no se puede pintar
   * no sirve para decidir, y se pide otra: salió antes de que terminara una escritura de la orden o un cambio de nombre, o
   * mientras volaba el canal pintó otra versión, sin que se sepa cuál es más nueva.
   */
  const releer = useCallback(async (): Promise<Relectura> => {
    for (let vuelta = 0; vuelta < MAX_RELECTURAS && vivo.current; vuelta++) {
      const versionAlias = cambiosAlias.current;
      const escritas = escrituras.terminadas();
      const antes = lecturas.current;
      let r: RespuestaEstado;
      try {
        r = await servicio.estado(null, new AbortController().signal, VERSION_DE_NINGUNA);
      } catch (error) {
        // El canal sigue su camino y es quien dice si la mesa se cerró o ya no está en ella.
        return { estado: null, reintentarEnS: error instanceof ErrorApi ? error.reintentarEn : null };
      }
      if (!vivo.current || r.sinCambios || !canalVivo.current) break; // ya sin mesa a la vista
      const { estado, etag } = r;
      const desfaseMs = desfaseDe(r.fecha);
      const cambioMientras = cambiosAlias.current !== versionAlias || (lecturas.current !== antes && versionPintada.current !== etag);
      if (canalVivo.current.sesion !== estado.id) {
        if (cambioMientras) continue;
        pasarALaDelPase(estado); // con código, lo resuelve el canal
        break;
      }
      if (escrituras.enCurso() || escrituras.terminadas() !== escritas) {
        await escrituras.quietas();
        continue;
      }
      if (cambioMientras) continue;
      anotarRestaurante(estado);
      setVista((v) => (v.fase === 'lista' && v.sesion.id === estado.id ? { ...v, sesion: conRestaurante(v.sesion, estado.restaurante), estado, desfaseMs } : v));
      // El canal compara con lo que se ve: si ésta es de antes de lo último que anunció, la repite (T-4.87).
      versionPintada.current = etag;
      canalVivo.current.canal.pintada(etag);
      return { estado, reintentarEnS: null };
    }
    return { estado: null, reintentarEnS: null };
  }, [servicio, escrituras, pasarALaDelPase, anotarRestaurante]);

  /** Lo toca la persona: el tope de pasar de mesa vuelve a cero. */
  const reintentar = useCallback(() => {
    (pasoRef.current?.cuenta ?? cuentaPropia.current).horas = [];
    return entrar();
  }, [entrar]);

  /** Preguntando, la copia guardada del menú no se enseña: puede ser la carta de la mesa de antes. */
  const sinCopia = preguntando.current;
  return { vista, deLaMesa, seVe, enDuda, mesaCambio, contestadas, sinCopia, escrituras, releer, reintentar, ponerCopiaALaVista, cambiarAlias, cerrarMesa, fueraDeLaMesa, unirse, salir, cambio, verMiMesa };
}
