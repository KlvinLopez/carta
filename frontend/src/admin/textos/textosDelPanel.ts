/**
 * Los textos legales que el panel enseña antes de que haya sesión y al crear un restaurante (T-4.117, ADR-027 §4): lo que
 * contestó `GET /admin/textos` se guarda aquí, por encima de las pantallas. Ninguna lo espera.
 *
 * - **Sin publicar** es `publicados: false` o un 404 de Carta (un servidor de antes): el panel se queda como estaba.
 * - **No se sabe** es que nadie contestó, que falló (también el 404 de un proxy) o que llegó mal formado: se repite en
 *   silencio.
 * - Se pide sin el token: un 401 de un proxy no puede sacar a nadie de su sesión.
 */
import { createContext, useContext, useEffect, useSyncExternalStore } from 'react';

import type { components } from '../../compartido/api';
import { iniciarSondeo, type Sondeo } from '../../compartido/eventos/sondeo';
import { crearCliente, ErrorApi, noEstaEnCarta } from '../../compartido/http';
import { conPlazo } from '../../compartido/plazo';
import { sonBloquesDeTexto } from '../../compartido/textos/sonBloquesDeTexto';
import type { BloqueTexto, TrozoTexto } from '../../compartido/textos/TextoLegal';

export type RespuestaTextos = components['schemas']['TextosDueno'];

export interface TextosDelDueno {
  enRevision: boolean;
  aviso: BloqueTexto[];
  /** Lo que se acepta y se declara al crear, junto al botón. */
  acepto: TrozoTexto[];
  /** La versión de los términos de esa frase. */
  version: number;
}

export type EstadoTextos = { tipo: 'no_se_sabe' } | { tipo: 'sin_publicar' } | { tipo: 'publicados'; textos: TextosDelDueno };

/** Pasado este rato se vuelven a pedir al abrir otra pantalla: lo mismo que los guarda el navegador. */
export const TEXTOS_VIGENTES_MS = 5 * 60_000;
/** Tras un fallo se repiten a los 8 s, 16, 32… hasta 60 [supuesto, el de los del comensal]. */
const REINTENTO_MS = 4_000;
const REINTENTO_MAX_MS = 60_000;

const esVersion = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1;

/** Lo que llegó de la API, revisado. `null`: no están publicados. Lanza si llegó a medias: cuenta como que no llegó. */
export function leerRespuesta(r: unknown): TextosDelDueno | null {
  const { publicados, en_revision, aviso, acepto_al_crear, version_terminos } = (r ?? {}) as Partial<RespuestaTextos>;
  if (publicados === false) return null;
  const bloques: unknown = aviso?.bloques;
  const acepto = [{ tipo: 'parrafo', trozos: acepto_al_crear }];
  if (publicados !== true || !esVersion(version_terminos) || !sonBloquesDeTexto(bloques) || !bloques.length || !sonBloquesDeTexto(acepto) || !acepto_al_crear?.length) {
    throw new ErrorApi(200, 'RESPUESTA_INVALIDA', 'Los textos llegaron incompletos.');
  }
  // El título del archivo («Aviso corto para quien tiene…») es para quien lo edita.
  const conTitulo = bloques[0]!.tipo === 'titulo' && bloques[0]!.nivel === 1;
  return { enRevision: en_revision === true, aviso: conTitulo ? bloques.slice(1) : bloques, acepto: acepto_al_crear, version: version_terminos };
}

export type PedirTextos = (opciones: { signal: AbortSignal; cache?: RequestCache }) => Promise<unknown>;

export interface TextosDelPanel {
  leer(): EstadoTextos;
  suscribir(alCambiar: () => void): () => void;
  /** Empieza a pedirlos si nadie lo ha hecho o si lo que hay ya es viejo. Repetirlo no hace nada. */
  pedir(): void;
  /** Los de ahora, por encima de la copia del navegador (tras un 409). Lanza si no se pudieron traer. */
  traerLosDeAhora(signal: AbortSignal): Promise<TextosDelDueno | null>;
  /** Para las pruebas: no deja temporizador ni oyente. */
  detener(): void;
}

const pedirAlServidor: PedirTextos = (opciones) => crearCliente({ token: () => null }).obtener('/admin/textos', opciones);

export function crearTextosDelPanel(pedir: PedirTextos = pedirAlServidor): TextosDelPanel {
  let estado: EstadoTextos = { tipo: 'no_se_sabe' };
  let leidoEn = -Infinity;
  let sondeo: Sondeo | null = null;
  const oyentes = new Set<() => void>();

  function poner(textos: TextosDelDueno | null) {
    estado = textos ? { tipo: 'publicados', textos } : { tipo: 'sin_publicar' };
    leidoEn = Date.now();
    for (const avisar of [...oyentes]) avisar();
    return textos;
  }

  async function leerUnaVez(opciones: { signal: AbortSignal; cache?: RequestCache }): Promise<TextosDelDueno | null> {
    let textos: TextosDelDueno | null;
    try {
      textos = leerRespuesta(await pedir(opciones));
    } catch (error) {
      if (!noEstaEnCarta(error)) throw error;
      textos = null;
    }
    // La que se abandonó (otra más nueva ya contestó) no pisa a nadie.
    if (opciones.signal.aborted) throw new DOMException('Abandonada', 'AbortError');
    return poner(textos);
  }

  function detener() {
    sondeo?.detener();
    sondeo = null;
  }

  return {
    leer: () => estado,
    suscribir(alCambiar) {
      oyentes.add(alCambiar);
      return () => void oyentes.delete(alCambiar);
    },
    pedir() {
      const edad = Date.now() - leidoEn;
      if (sondeo || (edad >= 0 && edad < TEXTOS_VIGENTES_MS)) return;
      sondeo = iniciarSondeo({
        cada: REINTENTO_MS,
        retrocesoMax: REINTENTO_MAX_MS,
        azar: 0.2,
        retryAfterComoMinimo: true,
        leer: async (_etag, signal) => {
          try {
            await conPlazo((s) => leerUnaVez({ signal: s }), signal);
          } catch (error) {
            return { tipo: 'fallo', reintentarEnS: error instanceof ErrorApi ? error.reintentarEn : null };
          }
          sondeo = null;
          return { tipo: 'detenida' };
        },
      });
    },
    async traerLosDeAhora(signal) {
      detener(); // una lectura que ya venía podría traer los de antes
      return leerUnaVez({ signal, cache: 'reload' });
    },
    detener,
  };
}

/** Los de esta pestaña. No pide nada hasta el primer `pedir`. Las pruebas y las capturas ponen otros. */
export const ContextoTextos = createContext<TextosDelPanel>(crearTextosDelPanel());

export const useTextosDelPanel = (): TextosDelPanel => useContext(ContextoTextos);

/** Los textos publicados, pidiéndolos si hace falta; `null` mientras no se sepa o si no lo están. */
export function useTextosPublicados(): TextosDelDueno | null {
  const fuente = useTextosDelPanel();
  const estado = useSyncExternalStore(fuente.suscribir, fuente.leer);
  useEffect(() => fuente.pedir(), [fuente]);
  return estado.tipo === 'publicados' ? estado.textos : null;
}
