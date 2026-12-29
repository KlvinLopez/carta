/**
 * Los textos legales de quien come (Spec 011, ADR-027 §4; T-4.114): lo que contestó `GET /p/textos` se guarda aquí, y sólo
 * aquí, por encima de las pantallas. El menú no lo espera, unirse tampoco.
 *
 * - **No publicados** es `publicados: false` o el 404 de Carta (un servidor de antes): todo se queda como estaba y no se vuelve
 *   a preguntar.
 * - **No se sabe** es que no contestó nadie, o que falló, también con el 404 de un proxy: se repite en silencio, sin
 *   adelantarse a un `Retry-After`. No se toma por «no publicados»: a esa persona nunca se le enseñaría el aviso.
 *
 * Que ya se le enseñó el aviso se recuerda en el teléfono con la versión y nada más (`carta:aviso:v1`). Con ese recuerdo
 * decide `analitica/cola.ts`, que es quien cuenta.
 */
import { createContext, useContext, useSyncExternalStore } from 'react';

import type { components } from '../../compartido/api';
import { iniciarSondeo, type Sondeo } from '../../compartido/eventos/sondeo';
import { ErrorApi } from '../../compartido/http';
import type { BloqueTexto, TrozoTexto } from '../../compartido/textos/TextoLegal';
import type { Aviso, FuenteDelAviso } from '../analitica/cola';
import { claseDeError } from '../entrada/errores';
import { AZAR_DEL_REINTENTO_SOLO, REINTENTO_SOLO_MAX_MS, REINTENTO_SOLO_MS, regresosDeLaRed } from '../menu/useReintentoSolo';

export type RespuestaTextos = components['schemas']['TextosComensal'];

/** Lo que se pinta con los textos publicados. */
export interface TextosPublicados {
  enRevision: boolean;
  version: number;
  aviso: BloqueTexto[];
  /** Los renglones junto al botón de unirse. */
  alUnirse: TrozoTexto[];
  bajoLaNota: TrozoTexto[];
}

export interface EstadoTextos {
  /** `null` mientras no se sepa o si no están publicados. */
  publicados: TextosPublicados | null;
  aviso: Aviso;
}

export const CLAVE_AVISO = 'carta:aviso:v1';

/** Qué versión del aviso ya se enseñó en este teléfono; `null` si ninguna o si lo guardado no se entiende. */
export interface AlmacenAviso {
  leer(): number | null;
  guardar(version: number): void;
}

export function crearAlmacenAviso(almacen: () => Pick<Storage, 'getItem' | 'setItem'> = () => window.localStorage): AlmacenAviso {
  return {
    leer() {
      try {
        const crudo = almacen().getItem(CLAVE_AVISO);
        return crudo !== null && /^[1-9]\d{0,8}$/.test(crudo) ? Number(crudo) : null;
      } catch {
        return null;
      }
    },
    guardar(version) {
      try {
        almacen().setItem(CLAVE_AVISO, String(version));
      } catch {
        // Modo privado: vale lo que dure la página (`EstadoTextos`), y la próxima vez se enseña otra vez.
      }
    },
  };
}

export type PedirTextos = (signal: AbortSignal) => Promise<RespuestaTextos>;

export interface TextosDelComensal extends FuenteDelAviso {
  leer(): EstadoTextos;
  /** Empieza a pedirlos si nadie lo ha hecho; repetirlo no hace nada. `real` es a quién (`servicioTextos.ts`). */
  pedir(real: PedirTextos): void;
  /** Lo tenía delante al tocar el botón con que se une, o «Entendido» en la mesa. Sin textos publicados no hace nada. */
  ensenado(): void;
  /** Para las pruebas: no deja temporizador ni oyente. */
  detener(): void;
}

const NO_SE_SABE: EstadoTextos = { publicados: null, aviso: { estado: 'no_se_sabe' } };
const SIN_PUBLICAR: EstadoTextos = { publicados: null, aviso: { estado: 'no_hace_falta' } };
/** El de una ruta que ese servidor no tiene (`app/core/errores.py`). */
const NO_EXISTE = 'RECURSO_NO_ENCONTRADO';

/** `pedir` lo ponen las pruebas y las capturas: gana a la petición real. */
export function crearTextosDelComensal({ pedir: falso, almacen = crearAlmacenAviso() }: { pedir?: PedirTextos; almacen?: AlmacenAviso } = {}): TextosDelComensal {
  let estado = NO_SE_SABE;
  let sondeo: Sondeo | null = null;
  /** Lo último que falló fue la red, y no hay un `Retry-After` pendiente: `online` puede adelantar la siguiente. */
  let porRed = false;
  let otraVez: (() => void) | null = null;
  const oyentes = new Set<() => void>();

  function poner(nuevo: EstadoTextos) {
    estado = nuevo;
    for (const avisar of [...oyentes]) avisar();
  }

  function recibir(r: RespuestaTextos) {
    if (!r.publicados) return poner(SIN_PUBLICAR);
    const { version } = r.aviso!;
    // El título del archivo es de quien lo edita: el servidor ya lo quita, y aquí no pasa si volviera a venir.
    const [primero, ...resto] = r.aviso!.bloques;
    const bloques = primero?.tipo === 'titulo' && primero.nivel === 1 ? resto : r.aviso!.bloques;
    poner({
      publicados: { enRevision: r.en_revision, version, aviso: bloques, alUnirse: r.al_unirse!, bajoLaNota: r.bajo_la_nota! },
      aviso: almacen.leer() === version ? { estado: 'ensenado', version } : { estado: 'por_ensenar' },
    });
  }

  function arrancar(pedir: PedirTextos) {
    sondeo = iniciarSondeo({
      cada: REINTENTO_SOLO_MS / 2, // el primer fallo ya la dobla: a los 8 s, 16, 32… hasta 60
      retrocesoMax: REINTENTO_SOLO_MAX_MS,
      azar: AZAR_DEL_REINTENTO_SOLO,
      retryAfterComoMinimo: true,
      onlineAdelanta: () => false, // lo hace `alHaberRed`, que además sabe si toca
      leer: async (_etag, signal) => {
        porRed = false;
        const salida = regresosDeLaRed();
        try {
          recibir(await pedir(signal));
        } catch (error) {
          if (signal.aborted) return { tipo: 'detenida' };
          if (error instanceof ErrorApi && error.estado === 404 && error.codigo === NO_EXISTE) poner(SIN_PUBLICAR);
          else {
            const pedidoS = error instanceof ErrorApi ? error.reintentarEn : null;
            porRed = !pedidoS && claseDeError(error) === 'sin_conexion';
            // La red volvió con esta petición en camino: no llegará otro `online` (T-4.111).
            if (porRed && regresosDeLaRed() !== salida) return { tipo: 'otra_vez' };
            return { tipo: 'fallo', reintentarEnS: pedidoS };
          }
        }
        detener();
        return { tipo: 'detenida' };
      },
    });
  }

  // El sondeo, tras un fallo, hace esperar también al `online`. Si lo que faltaba era la red, se pide ya.
  function alHaberRed() {
    if (!porRed || !otraVez) return;
    porRed = false;
    sondeo?.detener();
    otraVez();
  }

  function detener() {
    sondeo?.detener();
    window.removeEventListener('online', alHaberRed);
  }

  return {
    leer: () => estado,
    aviso: () => estado.aviso,
    suscribir(alCambiar) {
      oyentes.add(alCambiar);
      return () => void oyentes.delete(alCambiar);
    },
    pedir(real) {
      if (otraVez) return;
      otraVez = () => arrancar(falso ?? real);
      window.addEventListener('online', alHaberRed);
      otraVez();
    },
    ensenado() {
      if (estado.publicados === null || estado.aviso.estado === 'ensenado') return;
      const { version } = estado.publicados;
      almacen.guardar(version);
      poner({ ...estado, aviso: { estado: 'ensenado', version } });
    },
    detener,
  };
}

/** Los de esta pestaña. No pide nada hasta el primer `pedir`. */
export const textosDelComensal = crearTextosDelComensal();

/** Las pruebas y las capturas ponen otros; la app usa los de la pestaña sin que nadie los pase de mano en mano. */
export const ContextoTextos = createContext<TextosDelComensal>(textosDelComensal);

export const useTextosDelComensal = (): TextosDelComensal => useContext(ContextoTextos);

/** Lo que se sabe ahora; vuelve a pintar cuando cambia. */
export function useEstadoTextos(): EstadoTextos {
  const textos = useTextosDelComensal();
  return useSyncExternalStore(textos.suscribir, textos.leer);
}
