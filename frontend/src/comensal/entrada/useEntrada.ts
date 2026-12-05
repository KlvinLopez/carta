import { useCallback, useEffect, useRef, useState } from 'react';

import { iniciarCanal, type Lectura } from '../../compartido/eventos/canal';
import { ErrorApi } from '../../compartido/http';
import { intervaloPorFase } from '../canal/fase';
import { claseDeError, type ClaseError } from './errores';
import { espejoLocal, marcaDeMesa, type Espejo } from './espejo';
import { RUTA_EVENTOS_COMENSAL, type EntrarRespuesta, type MiembroRespuesta, type ServicioEntrada, type SesionEstado, type SesionResumen } from './servicio';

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
  | ({ fase: 'lista' } & DatosMesa)
  | { fase: 'error'; clase: ClaseError; restaurante: string | null; reintentarEn: number | null };

export type ResultadoAlias =
  | { ok: true }
  | { ok: false; motivo: 'alias_no_permitido' | 'invalido' | 'credencial' | 'sin_conexion' | 'limite' | 'generico' | 'ocupado' };

// Una sola `entrar` en vuelo por servicio y código: el doble toque, el doble montaje de
// StrictMode y dos pestañas montadas a la vez comparten la misma llamada (si no, sin cookie previa
// cada una crearía un comensal). Se puede cancelar: una entrada lenta de otra mesa no debe dejar su
// cookie por encima de la de la mesa actual.
interface EnVuelo {
  promesa: Promise<EntrarRespuesta>;
  control: AbortController;
}
const enVuelo = new WeakMap<ServicioEntrada, Map<string, EnVuelo>>();

function entrarUnica(servicio: ServicioEntrada, codigo: string): Promise<EntrarRespuesta> {
  let porCodigo = enVuelo.get(servicio);
  if (!porCodigo) enVuelo.set(servicio, (porCodigo = new Map()));
  const actual = porCodigo.get(codigo);
  if (actual) return actual.promesa;
  const control = new AbortController();
  const promesa = servicio.entrar(codigo, control.signal).finally(() => {
    if (porCodigo.get(codigo)?.promesa === promesa) porCodigo.delete(codigo);
  });
  porCodigo.set(codigo, { promesa, control });
  return promesa;
}

function cancelarEntrada(servicio: ServicioEntrada, codigo: string) {
  enVuelo.get(servicio)?.get(codigo)?.control.abort();
}

// Cuántas instancias vivas esperan la entrada de cada código. Sólo cuando la última se va (un
// desmontaje real, un código nuevo) se cancela la `entrar` en vuelo: si otra instancia se monta con el
// mismo código antes de que responda (StrictMode, volver de otra ruta), la comparte en vez de recibir un
// `AbortError` que se pintaría como «Algo salió mal».
const usuarios = new WeakMap<ServicioEntrada, Map<string, number>>();

function sumarUsuario(servicio: ServicioEntrada, codigo: string, delta: 1 | -1): number {
  let porCodigo = usuarios.get(servicio);
  if (!porCodigo) usuarios.set(servicio, (porCodigo = new Map()));
  const n = Math.max(0, (porCodigo.get(codigo) ?? 0) + delta);
  if (n === 0) porCodigo.delete(codigo);
  else porCodigo.set(codigo, n);
  return n;
}

export function useEntrada(codigo: string, servicio: ServicioEntrada, espejo: Espejo = espejoLocal) {
  const [vista, setVista] = useState<VistaEntrada>({ fase: 'cargando' });
  const [ciclo, setCiclo] = useState(0);
  const vivo = useRef(true);
  const intento = useRef(0);
  const restaurante = useRef<string | null>(null);
  const reentradas = useRef(0);
  const cambiando = useRef(false);
  /** Miembro vigente: un PATCH tardío de otro miembro (ya reentramos) no lo toca. */
  const yoActual = useRef<string | null>(null);
  /** Sube con cada cambio de alias: una lectura pedida antes de él trae el alias viejo. */
  const cambiosAlias = useRef(0);

  const fallar = useCallback(
    (error: unknown) => {
      const clase = claseDeError(error);
      // Una mesa que no existe o una sesión cerrada ya no tienen a quién recordar.
      if (clase === 'mesa_invalida' || clase === 'cerrada') espejo.olvidar();
      const espera = error instanceof ErrorApi ? error.reintentarEn : null;
      setVista({ fase: 'error', clase, restaurante: restaurante.current, reintentarEn: espera });
    },
    [espejo],
  );

  const aplicar = useCallback(
    (r: EntrarRespuesta) => {
      const previo = espejo.leer();
      espejo.guardar({ miembro: r.miembro.id, sesion: r.sesion.id, slug: r.sesion.restaurante.slug, mesa: marcaDeMesa(codigo) });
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
      const r = await entrarUnica(servicio, codigo);
      if (vivo.current && mio === intento.current) aplicar(r);
    } catch (error) {
      if (vivo.current && mio === intento.current) fallar(error);
    }
  }, [servicio, codigo, aplicar, fallar]);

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
        if (!usuarios.get(servicio)?.get(codigo)) cancelarEntrada(servicio, codigo);
      }, 0);
    };
  }, [entrar, servicio, codigo]);

  /** El token venció o no llegó: se vuelve a entrar con el código (crea un comensal nuevo si hace falta). */
  const reentrar = useCallback(async () => {
    if (reentradas.current >= REENTRADAS_MAXIMAS) {
      setVista({ fase: 'error', clase: 'credencial', restaurante: restaurante.current, reintentarEn: null });
      return;
    }
    reentradas.current += 1;
    const mio = ++intento.current;
    try {
      const r = await entrarUnica(servicio, codigo);
      if (!vivo.current || mio !== intento.current) return;
      aplicar(r);
      setCiclo((c) => c + 1);
    } catch (error) {
      if (vivo.current && mio === intento.current) fallar(error);
    }
  }, [servicio, codigo, aplicar, fallar]);

  // El estado de la mesa llega por el canal de avisos (ADR-018, T-3.21): una línea por pestaña y la lectura
  // `GET /p/sesion` con su ETag sólo cuando la versión anunciada no es la propia. El sondeo vive dentro del
  // canal, como respaldo y modo degradado por fase de la mesa. `private, no-store`: el 304 es cosa nuestra.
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
        if (clase === 'cerrada' || clase === 'mesa_invalida') {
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
      // Quien escucha ya no vale (mesa limpia, retirado, pase vencido): la línea ya se detuvo, sin reentrada.
      // Hasta que T-3.15 pinte una pantalla por motivo, todas muestran «La mesa se cerró».
      alFin: (motivo) => {
        if (motivo !== 'reemplazada') fallar(new ErrorApi(410, 'SESION_CERRADA', 'La mesa se cerró.'));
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

  /** Otra parte de la pantalla (la orden) supo por un 410 que la mesa se cerró: misma vista que cuando lo dice el canal. */
  const cerrarMesa = useCallback(() => {
    if (vivo.current) fallar(new ErrorApi(410, 'SESION_CERRADA', 'La mesa se cerró.'));
  }, [fallar]);

  return { vista, reintentar: entrar, cambiarAlias, cerrarMesa };
}
