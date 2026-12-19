import { useCallback, useEffect, useRef, useState } from 'react';

import { iniciarCanal, type Lectura } from '../../compartido/eventos/canal';
import { iniciarSondeo } from '../../compartido/eventos/sondeo';
import { ErrorApi } from '../../compartido/http';
import { intervaloPorFase } from '../canal/fase';
import { crearClaveDeIntento } from './claveDeIntento';
import { claseDeError, detallesDeRechazo, type ClaseError, type DetallesRechazo } from './errores';
import { espejoLocal, marcaDeMesa, type Espejo } from './espejo';
import { RUTA_EVENTOS_COMENSAL, type EntrarRespuesta, type ItemArmado, type MesaVista, type MiembroRespuesta, type ServicioEntrada, type SesionEstado, type SesionResumen, type SolicitudEstado } from './servicio';

/**
 * Una sola reentrada automática tras un 401 (cubre el token de 6 h vencido). Cada `entrar` sin
 * cookie crea un comensal: si el 401 vuelve enseguida, el navegador no guarda la cookie y no se
 * insiste sin que la persona toque. Se reinicia cuando una lectura del estado funciona de verdad.
 */
const REENTRADAS_MAXIMAS = 1;

export interface DatosMesa {
  sesion: SesionResumen;
  yo: MiembroRespuesta;
  /** `null` hasta la primera lectura del estado. */
  estado: SesionEstado | null;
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
  /** La mesa pide pasar por el personal (entrada cerrada o fuera de horario): falta el nombre que verá (AC-33.2). */
  | { fase: 'pide_nombre'; detalles: DetallesRechazo }
  /** Solicitud enviada: se espera la respuesta del personal (F3-4). `aviso`: la última pregunta falló. */
  | { fase: 'espera'; solicitud: SolicitudEstado; aviso: 'red' | 'servidor' | null }
  /** Mesa pagada que nadie marcó limpia: se avisó al personal y este teléfono pregunta solo (AC-29.13, AC-29.14). */
  | { fase: 'espera_mesa'; detalles: DetallesRechazo; aviso: 'red' | 'servidor' | null }
  | { fase: 'error'; clase: ClaseError; restaurante: string | null; reintentarEn: number | null; detalles: DetallesRechazo | null };

export type ResultadoPedirNombre =
  | { ok: true }
  | { ok: false; motivo: 'alias_no_permitido' | 'invalido' | 'sin_conexion' | 'limite' | 'generico' | 'ocupado' };

export type ResultadoSalir =
  | { ok: true }
  | { ok: false; motivo: 'cargos'; mensaje: string }
  | { ok: false; motivo: 'sin_conexion' | 'limite' | 'generico' | 'cerrada' | 'credencial' | 'ocupado' };

/** «Cambiarme a esta mesa» (AC-34.1): `ok` sólo significa que salió y que la entrada a la mesa nueva ya corre (su resultado es la vista). */
export type ResultadoCambio =
  | { ok: true }
  | { ok: false; motivo: 'cargos' | 'sin_conexion' | 'limite' | 'generico' };

/** Unirse con una llave (Spec 004): lo que la hoja de unirse le dice a la persona; el resto cambia la vista. */
export type ResultadoUnirse =
  | { ok: true; noSubieron: string[] }
  | { ok: false; motivo: 'codigo_incorrecto' | 'llave_vencida' | 'llave_necesaria' | 'entrada_cerrada' | 'sin_conexion' | 'limite' | 'generico' | 'ocupado' };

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
 * hecha: no hace falta preguntar); sin ella se lee `GET /p/sesion` con la cookie y el restaurante sale de `restaurante`
 * (de «Seguir en la mesa N») o, si no, del espejo.
 */
export interface PaseInicial {
  entrada?: EntrarRespuesta;
  restaurante?: { nombre: string; slug: string } | null;
}

export type ResultadoAlias =
  | { ok: true }
  | { ok: false; motivo: 'alias_no_permitido' | 'invalido' | 'credencial' | 'sin_conexion' | 'limite' | 'generico' | 'ocupado' };

// Una sola entrada en vuelo por servicio y código: el doble toque, el doble montaje de StrictMode y dos pestañas
// montadas a la vez comparten la misma llamada (si no, sin cookie previa cada una crearía un comensal). Se puede
// cancelar: una entrada lenta de otra mesa no debe dejar su cookie por encima de la de la mesa actual. «Entrar» es
// **ver** la mesa (AC-42.1) y, sólo si este teléfono ya es comensal de ella, reanudarla.
type ResultadoEntrada = { tipo: 'dentro'; respuesta: EntrarRespuesta } | { tipo: 'viendo'; mesa: MesaVista };
interface EnVuelo {
  promesa: Promise<ResultadoEntrada>;
  control: AbortController;
}
const enVuelo = new WeakMap<ServicioEntrada, Map<string, EnVuelo>>();
const CLAVE_PASE = '\u0000pase';

/** `/m/mesa`: el pase (la cookie) basta para leer la mesa; el restaurante lo trae quien navega o el espejo. */
async function entrarPorPase(servicio: ServicioEntrada, pase: PaseInicial, espejo: Espejo, signal: AbortSignal): Promise<ResultadoEntrada> {
  if (pase.entrada) return { tipo: 'dentro', respuesta: pase.entrada };
  const r = await servicio.estado(null, signal);
  if (r.sinCambios) throw new ErrorApi(401, 'TOKEN_EXPIRADO', 'Tu sesión venció.');
  const e = r.estado;
  const yo = e.miembros.find((m) => m.id === e.yo);
  const slug = pase.restaurante?.slug ?? espejo.leer()?.slug ?? '';
  if (!yo || !slug) throw new ErrorApi(401, 'TOKEN_EXPIRADO', 'Tu sesión venció.');
  return {
    tipo: 'dentro',
    respuesta: {
      sesion: { id: e.id, estado: e.estado, mesa: e.mesa, restaurante: { id: '', nombre: pase.restaurante?.nombre ?? '', slug, logo_url: null, tema: 'vino' } },
      miembro: { id: yo.id, alias: yo.alias, color_avatar: yo.color_avatar, rol: yo.rol },
    },
  };
}

function entrarUnica(servicio: ServicioEntrada, codigo: string | null, pase: PaseInicial, espejo: Espejo): Promise<ResultadoEntrada> {
  const clave = codigo ?? CLAVE_PASE;
  let porCodigo = enVuelo.get(servicio);
  if (!porCodigo) enVuelo.set(servicio, (porCodigo = new Map()));
  const actual = porCodigo.get(clave);
  if (actual) return actual.promesa;
  const control = new AbortController();
  const hacer = async (): Promise<ResultadoEntrada> => {
    if (codigo === null) return entrarPorPase(servicio, pase, espejo, control.signal);
    const mesa = await servicio.ver(codigo, control.signal);
    if (!mesa.soy_comensal) return { tipo: 'viendo', mesa };
    return { tipo: 'dentro', respuesta: await servicio.entrar(codigo, control.signal) };
  };
  const promesa = hacer().finally(() => {
    if (porCodigo.get(clave)?.promesa === promesa) porCodigo.delete(clave);
  });
  porCodigo.set(clave, { promesa, control });
  return promesa;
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
export function useEntrada(codigo: string | null, servicio: ServicioEntrada, espejo: Espejo = espejoLocal, pase: PaseInicial = SIN_PASE) {
  const [vista, setVista] = useState<VistaEntrada>({ fase: 'cargando' });
  const [ciclo, setCiclo] = useState(0);
  const vivo = useRef(true);
  const intento = useRef(0);
  const restaurante = useRef<string | null>(null);
  const reentradas = useRef(0);
  const cambiando = useRef(false);
  const [claveUnirse] = useState(crearClaveDeIntento);
  /** Lo último que se pintó, al instante (no al renderizar): un aviso tardío no pisa a uno que ya se pintó. */
  const faseRef = useRef<VistaEntrada['fase']>('cargando');
  /** Miembro vigente: un PATCH tardío de otro miembro (ya reentramos) no lo toca. */
  const yoActual = useRef<string | null>(null);
  /** Sube con cada cambio de alias: una lectura pedida antes de él trae el alias viejo. */
  const cambiosAlias = useRef(0);

  const fallar = useCallback(
    (error: unknown) => {
      const crudo = claseDeError(error);
      // `/m/mesa` sin un pase que sirva no es un navegador que bloquea cookies: ya no es comensal (A5).
      const clase = codigo === null && crudo === 'credencial' ? 'sin_pase' : crudo;
      if (clase === 'mesa_por_limpiar') {
        // La mesa pasó a pagada sin limpiar: el servidor ya dejó el aviso y la cookie. Se espera igual venga de `entrar`,
        // de una reentrada tras un 401 o de quien escribía su nombre.
        const detalles = detallesDeRechazo(error);
        restaurante.current = detalles.restauranteNombre ?? restaurante.current;
        faseRef.current = 'espera_mesa';
        setVista({ fase: 'espera_mesa', detalles, aviso: null });
        return;
      }
      // Una mesa que no existe, una sesión cerrada o un lugar que ya no es nuestro no tienen a quién recordar.
      if (clase === 'mesa_invalida' || clase === 'cerrada' || clase === 'fuera_de_la_mesa') espejo.olvidar();
      const espera = error instanceof ErrorApi ? error.reintentarEn : null;
      const detalles = detallesDeRechazo(error);
      faseRef.current = 'error';
      setVista({ fase: 'error', clase, restaurante: detalles.restauranteNombre ?? restaurante.current, reintentarEn: espera, detalles });
    },
    [espejo, codigo],
  );

  const aplicar = useCallback(
    (r: EntrarRespuesta) => {
      const previo = espejo.leer();
      espejo.guardar({ miembro: r.miembro.id, sesion: r.sesion.id, slug: r.sesion.restaurante.slug, mesa: codigo === null ? undefined : marcaDeMesa(codigo) });
      restaurante.current = r.sesion.restaurante.nombre;
      yoActual.current = r.miembro.id;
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

  const entrar = useCallback(async () => {
    const mio = ++intento.current;
    setVista({ fase: 'cargando' });
    try {
      const r = await entrarUnica(servicio, codigo, pase, espejo);
      if (!vivo.current || mio !== intento.current) return;
      if (r.tipo === 'viendo') {
        restaurante.current = r.mesa.restaurante.nombre;
        faseRef.current = 'viendo';
        setVista({ fase: 'viendo', mesa: r.mesa });
      } else aplicar(r.respuesta);
    } catch (error) {
      if (!vivo.current || mio !== intento.current) return;
      if (error instanceof ErrorApi && error.estado === 409 && error.codigo === 'SOLICITUD_NECESARIA') {
        // Entrada cerrada o fuera de horario: se pide un nombre y se manda la solicitud (AC-33.2).
        const detalles = detallesDeRechazo(error);
        restaurante.current = detalles.restauranteNombre ?? restaurante.current;
        setVista({ fase: 'pide_nombre', detalles });
        return;
      }
      fallar(error);
    }
  }, [servicio, codigo, pase, espejo, aplicar, fallar]);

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
      setVista({ fase: 'error', clase: 'credencial', restaurante: restaurante.current, reintentarEn: null, detalles: null });
      return;
    }
    reentradas.current += 1;
    if (codigo === null) {
      // Con el pase perdido no hay código con el que volver a entrar: se escanea el QR de la mesa (A5).
      faseRef.current = 'error';
      setVista({ fase: 'error', clase: 'sin_pase', restaurante: restaurante.current, reintentarEn: null, detalles: null });
      return;
    }
    const mio = ++intento.current;
    try {
      const r = await entrarUnica(servicio, codigo, SIN_PASE, espejo);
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
      if (vivo.current && mio === intento.current) fallar(error);
    }
  }, [servicio, codigo, espejo, aplicar, fallar]);

  // El estado de la mesa llega por el canal de avisos (ADR-018, T-3.21): una línea por pestaña y la lectura
  // `GET /p/sesion` con su ETag sólo cuando la versión anunciada no es la propia. El sondeo vive dentro del
  // canal, como respaldo y modo degradado por fase de la mesa. `private, no-store`: el 304 es cosa nuestra.
  faseRef.current = vista.fase;
  const clave = vista.fase === 'lista' ? vista.sesion.id : null;
  useEffect(() => {
    if (!clave) return;
    let estadoActual: SesionEstado | null = null;

    const leer = async (etag: string | null, signal: AbortSignal): Promise<Lectura> => {
      const versionAlias = cambiosAlias.current;
      try {
        const r = await servicio.estado(etag, signal);
        if (signal.aborted) return { tipo: 'fallo', reintentarEnS: null };
        // Pedido antes de un cambio de alias: trae el alias viejo. Se descarta, sin guardar su ETag.
        if (cambiosAlias.current !== versionAlias) return { tipo: 'otra_vez' };
        if (!r.sinCambios && r.estado.id !== clave) {
          // El servidor nos tiene en otra sesión que la de esta entrada: se vuelve a entrar con el código.
          void reentrar();
          return { tipo: 'detenida' };
        }
        reentradas.current = 0;
        if (!r.sinCambios) estadoActual = r.estado;
        setVista((v) => {
          if (v.fase !== 'lista') return v;
          if (r.sinCambios) return v.aviso ? { ...v, aviso: null } : v;
          return { ...v, estado: r.estado, aviso: null };
        });
        return { tipo: 'ok', etag: r.sinCambios ? etag : r.etag };
      } catch (error) {
        if (signal.aborted) return { tipo: 'fallo', reintentarEnS: null };
        const clase = claseDeError(error);
        // Retirado o flotante (403): la pantalla «ya no estás en la mesa» y el canal se apaga. Sin esto el sondeo
        // degradado preguntaría para siempre con el aviso «servidor».
        if (clase === 'cerrada' || clase === 'mesa_invalida' || clase === 'fuera_de_la_mesa') {
          fallar(error);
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
      abrir: () => servicio.abrirLinea(),
      leer,
      intervaloDegradado: () => intervaloPorFase(estadoActual),
      // Quien escucha ya no vale: la línea ya se detuvo, sin reentrada. Retirado: «ya no estás en la mesa»; el resto
      // (mesa limpia, pase vencido…): «La mesa se cerró».
      alFin: (motivo) => {
        if (motivo === 'reemplazada') return;
        if (motivo === 'retirado') fallar(new ErrorApi(403, 'FUERA_DE_LA_MESA', 'Ya no estás en la mesa.'));
        else fallar(new ErrorApi(410, 'SESION_CERRADA', 'La mesa se cerró.'));
      },
    });
    return () => canal.detener();
  }, [clave, ciclo, servicio, fallar, reentrar]);

  // Si la entrada falló por falta de red, al volver la conexión se reintenta sola.
  const sinConexion = vista.fase === 'error' && vista.clase === 'sin_conexion';
  useEffect(() => {
    if (!sinConexion) return;
    const alVolver = () => void entrar();
    window.addEventListener('online', alVolver);
    return () => window.removeEventListener('online', alVolver);
  }, [sinConexion, entrar]);

  const cambiarAlias = useCallback(
    async (alias: string): Promise<ResultadoAlias> => {
      if (cambiando.current) return { ok: false, motivo: 'ocupado' };
      cambiando.current = true;
      cambiosAlias.current += 1;
      try {
        const m = await servicio.cambiarAlias(alias);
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
        if (clase === 'cerrada') {
          if (vivo.current) fallar(error);
          return { ok: false, motivo: 'generico' };
        }
        if (clase === 'credencial') {
          if (vivo.current) void reentrar();
          return { ok: false, motivo: 'credencial' };
        }
        return { ok: false, motivo: clase === 'sin_conexion' || clase === 'limite' ? clase : 'generico' };
      } finally {
        cambiando.current = false;
      }
    },
    [servicio, fallar, reentrar],
  );

  /** Manda la solicitud con el nombre que verá el personal (AC-33.2). Entró directo si la mesa ya no la pide. */
  const pedirNombre = useCallback(
    async (alias: string): Promise<ResultadoPedirNombre> => {
      if (cambiando.current) return { ok: false, motivo: 'ocupado' };
      if (codigo === null) return { ok: false, motivo: 'generico' };
      cambiando.current = true;
      try {
        const r = await servicio.pedirEntrada(codigo, alias.trim());
        if (!vivo.current) return { ok: true };
        if (r.tipo === 'entro') aplicar(r.respuesta);
        else setVista({ fase: 'espera', solicitud: r.solicitud, aviso: null });
        return { ok: true };
      } catch (error) {
        const clase = claseDeError(error);
        if (error instanceof ErrorApi && error.estado === 422) {
          return { ok: false, motivo: error.codigo === 'ALIAS_NO_PERMITIDO' ? 'alias_no_permitido' : 'invalido' };
        }
        if (clase === 'sin_conexion' || clase === 'limite') return { ok: false, motivo: clase };
        // Mesa ocupada, llena, cerrando cuenta, ya en otra mesa, cerrado: cada una con su pantalla.
        if (vivo.current && (clase === 'mesa_ocupada' || clase === 'llena' || clase === 'mesa_cerrando' || clase === 'mesa_por_limpiar' || clase === 'ya_en_otra_mesa' || clase === 'restaurante_cerrado' || clase === 'mesa_invalida' || clase === 'cerrada')) {
          fallar(error);
        }
        return { ok: false, motivo: 'generico' };
      } finally {
        cambiando.current = false;
      }
    },
    [servicio, codigo, aplicar, fallar],
  );

  // La espera de la solicitud: sin línea de avisos (todavía no es miembro), sondeo de 5 s sólo mientras se ve (ADR-018 punto 10).
  const esperando = vista.fase === 'espera' && vista.solicitud.estado === 'pendiente';
  useEffect(() => {
    if (!esperando) return;
    const sondeo = iniciarSondeo({
      leer: async (etag, signal): Promise<Lectura> => {
        try {
          const r = await servicio.solicitud(etag, signal);
          if (signal.aborted) return { tipo: 'fallo', reintentarEnS: null };
          if (r.sinCambios) {
            setVista((v) => (v.fase === 'espera' && v.aviso ? { ...v, aviso: null } : v));
            return { tipo: 'ok', etag };
          }
          if (r.solicitud.estado === 'aprobada') {
            // La respuesta ya trajo la cookie de invitado: se entra sin volver a escanear (F3-4).
            void entrar();
            return { tipo: 'detenida' };
          }
          setVista((v) => (v.fase === 'espera' ? { ...v, solicitud: r.solicitud, aviso: null } : v));
          return r.solicitud.estado === 'pendiente' ? { tipo: 'ok', etag: r.etag } : { tipo: 'detenida' };
        } catch (error) {
          if (signal.aborted) return { tipo: 'fallo', reintentarEnS: null };
          if (error instanceof ErrorApi && error.estado === 404) {
            // Sin cookie válida o ya purgada: equivale a una solicitud vencida.
            setVista((v) => (v.fase === 'espera' ? { ...v, solicitud: { ...v.solicitud, estado: 'vencida' } } : v));
            return { tipo: 'detenida' };
          }
          const aviso = claseDeError(error) === 'sin_conexion' ? 'red' : 'servidor';
          setVista((v) => (v.fase === 'espera' && v.aviso !== aviso ? { ...v, aviso } : v));
          return { tipo: 'fallo', reintentarEnS: error instanceof ErrorApi ? error.reintentarEn : null };
        }
      },
    });
    return () => sondeo.detener();
  }, [esperando, servicio, entrar]);

  // La espera de la mesa por limpiar (T-3.26): tampoco hay línea (no es miembro); pregunta con el mismo `entrar`
  // cada `preguntar_cada_s` sólo mientras se ve. 200 entra solo (AC-29.14); `ESPERA_VENCIDA` y cualquier otro rechazo
  // definitivo detienen la pregunta: otra sería un escaneo nuevo, con aviso y espera nuevos (AC-29.15).
  const esperandoMesa = vista.fase === 'espera_mesa';
  const cadaMesaS = (vista.fase === 'espera_mesa' ? vista.detalles.preguntarCadaS : null) ?? 5;
  useEffect(() => {
    if (!esperandoMesa || codigo === null) return;
    const sondeo = iniciarSondeo({
      cada: cadaMesaS * 1000,
      primeraLecturaTrasCada: true, // acaba de preguntar el `entrar` que nos trajo aquí
      leer: async (_etag, signal): Promise<Lectura> => {
        try {
          const r = await servicio.entrar(codigo, signal);
          if (signal.aborted || !vivo.current) return { tipo: 'detenida' };
          aplicar(r);
          return { tipo: 'detenida' };
        } catch (error) {
          if (signal.aborted) return { tipo: 'fallo', reintentarEnS: null };
          if (error instanceof ErrorApi && error.estado === 409 && error.codigo === 'MESA_POR_LIMPIAR') {
            setVista((v) => (v.fase === 'espera_mesa' && v.aviso ? { ...v, aviso: null } : v));
            return { tipo: 'ok', etag: null };
          }
          if (error instanceof ErrorApi && error.estado === 409 && error.codigo === 'SOLICITUD_NECESARIA') {
            // Ya limpia, pero la mesa pide pasar por el personal (entrada cerrada o fuera de horario).
            const detalles = detallesDeRechazo(error);
            setVista({ fase: 'pide_nombre', detalles });
            return { tipo: 'detenida' };
          }
          const clase = claseDeError(error);
          if (clase === 'sin_conexion' || clase === 'limite' || clase === 'generico' || clase === 'credencial') {
            const aviso = clase === 'sin_conexion' ? 'red' : 'servidor';
            setVista((v) => (v.fase === 'espera_mesa' && v.aviso !== aviso ? { ...v, aviso } : v));
            return { tipo: 'fallo', reintentarEnS: error instanceof ErrorApi ? error.reintentarEn : null };
          }
          fallar(error);
          return { tipo: 'detenida' };
        }
      },
    });
    return () => sondeo.detener();
  }, [esperandoMesa, cadaMesaS, servicio, codigo, aplicar, fallar]);

  /** «Salir de la mesa» (AC-34.4). Con consumo por pagar o platillos por servir el servidor dice no, con su mensaje. */
  const salir = useCallback(async (): Promise<ResultadoSalir> => {
    try {
      await servicio.salir();
      if (!vivo.current) return { ok: true };
      espejo.olvidar();
      setVista({ fase: 'error', clase: 'salio', restaurante: restaurante.current, reintentarEn: null, detalles: null });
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
      return { ok: false, motivo: clase === 'sin_conexion' || clase === 'limite' ? clase : 'generico' };
    }
  }, [servicio, espejo, fallar, reentrar]);

  /**
   * «Cambiarme a esta mesa» (AC-34.1, T-4.16): `POST /p/mesa/salir` con la cookie de la mesa de antes y luego `entrar` en esta.
   * Si `salir` dice `CARGOS_SIN_PAGAR` (algo cambió entre medias) la pantalla pasa a la variante con deuda y no se entra. Si la
   * otra mesa ya no lo tiene (401, 403 o 410) ya está libre y se entra igual. Si `entrar` falla, sale su pantalla de siempre.
   */
  const cambiarse = useCallback(async (): Promise<ResultadoCambio> => {
    try {
      await servicio.salir();
    } catch (error) {
      if (error instanceof ErrorApi && error.estado === 409 && error.codigo === 'CARGOS_SIN_PAGAR') {
        setVista((v) => (v.fase === 'error' && v.clase === 'ya_en_otra_mesa' && v.detalles ? { ...v, detalles: { ...v.detalles, puedeCambiarse: false } } : v));
        return { ok: false, motivo: 'cargos' };
      }
      const clase = claseDeError(error);
      if (clase !== 'cerrada' && clase !== 'fuera_de_la_mesa' && clase !== 'credencial') {
        return { ok: false, motivo: clase === 'sin_conexion' || clase === 'limite' ? clase : 'generico' };
      }
    }
    if (!vivo.current) return { ok: true };
    espejo.olvidar();
    await entrar();
    return { ok: true };
  }, [servicio, espejo, entrar]);

  /**
   * Unirse a la mesa con una llave (Spec 004, AC-42.6): `cifras` (con el código de la mesa que se escaneó), el secreto del QR de
   * la llave o, en la variante cómoda, nada. Lo armado sube con la persona. `Idempotency-Key` por intento (I1): se conserva sólo
   * al repetir el mismo intento tras un fallo transitorio. Lo que sólo importa a la hoja de unirse vuelve en el resultado
   * (código equivocado, llave vencida…); mesa llena, cuenta cerrando, otra mesa o mesa cerrada cambian la vista.
   */
  const unirse = useCallback(
    async (como: ComoUnirse, armado: ArmadoAlUnirse): Promise<ResultadoUnirse> => {
      if (cambiando.current) return { ok: false, motivo: 'ocupado' };
      cambiando.current = true;
      const huella = `${como.llave !== undefined ? 'l' : como.cifras !== undefined ? 'c' : 'n'}:${como.llave ?? como.cifras ?? ''}:${JSON.stringify(armado.orden)}`;
      const clave = claveUnirse.para(huella);
      try {
        const r = await servicio.unirse({ codigo: codigo ?? undefined, cifras: como.cifras, llave: como.llave, minutosMenu: armado.minutosMenu, orden: armado.orden }, clave);
        claveUnirse.soltar();
        if (vivo.current) aplicar(r);
        return { ok: true, noSubieron: r.no_subieron ?? [] };
      } catch (error) {
        const clase = claseDeError(error);
        const transitorio = clase === 'sin_conexion' || clase === 'limite' || (error instanceof ErrorApi && error.estado >= 500);
        if (!transitorio) claveUnirse.soltar();
        if (clase === 'codigo_incorrecto' || clase === 'llave_vencida' || clase === 'llave_necesaria' || clase === 'entrada_cerrada' || clase === 'sin_conexion' || clase === 'limite') return { ok: false, motivo: clase };
        // Mesa llena, cuenta cerrando, ya en otra mesa, mesa cerrada: cada una con su pantalla.
        if (vivo.current && (clase === 'llena' || clase === 'mesa_cerrando' || clase === 'ya_en_otra_mesa' || clase === 'mesa_invalida' || clase === 'cerrada')) fallar(error);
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

  return { vista, reintentar: entrar, cambiarAlias, cerrarMesa, fueraDeLaMesa, pedirNombre, unirse, salir, cambiarse };
}
