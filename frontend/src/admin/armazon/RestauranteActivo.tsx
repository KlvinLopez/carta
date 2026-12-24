import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useSearchParams } from 'react-router-dom';

import type { components } from '../../compartido/api';
import { ErrorApi } from '../../compartido/http';
import { useSesion } from '../acceso/Sesion';
import { borrarProgreso, leerProgreso } from '../alta/progreso';
import { guardarRestauranteElegido, leerRestauranteElegido } from '../almacen';
import { conPlazo } from '../gestion/plazo';
import { crearServicioBaja, type Baja } from './bajas';

export type Restaurante = components['schemas']['RestauranteRespuesta'];

/** Pasado este rato desde la petición, que una lectura diga que no hay baja ya se da por cierto [supuesto]. */
export const BAJA_SIN_CONSTAR_MS = 30_000;

/** Lo que se espera de un restaurante: que su baja conste, pedida desde otra pestaña o sin respuesta. */
interface Vigilada {
  enlace: boolean;
  /** Cuándo salió la petición que quedó sin respuesta; `null` si no hay ninguna pendiente. */
  pedidaEn: number | null;
}

export type EstadoRestaurantes =
  | { tipo: 'cargando' }
  | { tipo: 'error'; mensaje: string }
  | { tipo: 'listo'; restaurantes: Restaurante[]; bajas: Baja[] };

interface Contexto {
  estado: EstadoRestaurantes;
  activo: Restaurante | null;
  /** El que se mira está dado de baja: no hay `activo` y el panel enseña su pantalla (AC-44.9). */
  cerrado: Baja | null;
  /** `id` de restaurante, abierto o dado de baja. */
  elegir(id: string): void;
  /** Ya consta la baja: sale de la lista sin volver a pedirla, y es lo que se mira. */
  darDeBaja(baja: Baja): void;
  /**
   * Vuelve a pedir las dos listas sin pasar por «cargando»: la pantalla cambia una sola vez. Con `reabierto`, si ese
   * restaurante ya está abierto se mira y se anuncia.
   */
  recargar(reabierto: string): Promise<void>;
  /** El que se acaba de volver a abrir, mientras haya que decirlo. */
  reabierto: string | null;
  olvidarReapertura(): void;
  /**
   * La baja de este restaurante puede confirmarse sin que esta pantalla se entere: se pidió el enlace para entrar otra
   * vez (otra pestaña) o, con `pedidaEn`, una petición quedó sin respuesta. Se vuelve a preguntar al volver a la
   * pestaña, al volver la red y con `comprobarBajas`, para no dejar a la vista un restaurante que ya está apagado.
   */
  vigilarBajas(rid: string, pedidaEn?: number): void;
  comprobarBajas(): void;
  /** Hay una petición de baja que no se sabe si quedó. */
  sinConstar(rid: string): boolean;
  /** Sustituye un restaurante por su versión nueva (tras un `PATCH`) sin volver a pedir la lista. */
  reemplazar(restaurante: Restaurante): void;
  reintentar(): void;
}

const Ctx = createContext<Contexto | null>(null);

export function useRestauranteActivo(): Contexto {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useRestauranteActivo debe usarse dentro de <RestauranteProvider>');
  return ctx;
}

export function RestauranteProvider({ children }: { children: ReactNode }) {
  const { api } = useSesion();
  const [estado, setEstado] = useState<EstadoRestaurantes>({ tipo: 'cargando' });
  const [elegido, setElegido] = useState<string | null>(leerRestauranteElegido);
  const [intento, setIntento] = useState(0);
  const [reabierto, setReabierto] = useState<string | null>(null);
  // La vuelta de entrar otra vez (`?baja=`) también cuenta como elegido mientras no se aplica.
  const [consulta] = useSearchParams();
  const pedido = useRef<string | null>(null);
  pedido.current = consulta.get('baja');
  const elegidoAhora = useRef(elegido);
  elegidoAhora.current = elegido;

  /**
   * Cada lectura con su plazo. En cuanto se sabe que lo que se mira está abierto se pinta, y las bajas se suman al
   * llegar: que tarden o fallen no detiene a quien no dio de baja nada. Si lo que se mira no está entre los abiertos, se
   * esperan: sin ellas no se puede decir «no tienes restaurante» ni enseñar otro en su lugar.
   */
  const leer = useCallback(
    async (
      signal: AbortSignal,
      publicar: (cambio: (previo: EstadoRestaurantes) => EstadoRestaurantes) => void,
      alLeerAbiertos?: (restaurantes: Restaurante[]) => void,
    ): Promise<void> => {
      const servicio = crearServicioBaja(api);
      const abiertos = conPlazo((s) => api.obtener<Restaurante[]>('/admin/restaurantes', { signal: s }), signal);
      const pendiente = conPlazo((s) => servicio.bajas(s), signal).then(
        (lista) => ({ lista, fallo: null as unknown }),
        (fallo: unknown) => ({ lista: [] as Baja[], fallo }),
      );
      const restaurantes = await abiertos;
      alLeerAbiertos?.(restaurantes);
      const abierto = (id: string | null) => id === null || restaurantes.some((r) => r.id === id);
      const yaSePinta = restaurantes.length > 0 && abierto(elegidoAhora.current) && abierto(pedido.current);
      if (yaSePinta) {
        publicar((previo) => ({
          tipo: 'listo',
          restaurantes,
          bajas: previo.tipo === 'listo' ? previo.bajas.filter((b) => !abierto(b.restaurante_id)) : [],
        }));
      }
      const { lista, fallo } = await pendiente;
      // Un 404 es una API de antes: no hay bajas.
      const sinSaber = fallo !== null && !(fallo instanceof ErrorApi && fallo.estado === 404);
      if (!yaSePinta) {
        if (sinSaber) throw fallo;
        publicar(() => ({ tipo: 'listo', restaurantes, bajas: lista }));
      } else if (!sinSaber) {
        publicar((previo) => {
          if (previo.tipo !== 'listo') return previo;
          // Las que se dieron mientras esta lectura venía en camino se quedan.
          const nuevas = previo.bajas.filter((b) => abierto(b.restaurante_id));
          return { ...previo, bajas: [...nuevas, ...lista.filter((b) => !nuevas.some((n) => n.id === b.id))] };
        });
      }
    },
    [api],
  );

  useEffect(() => {
    const control = new AbortController();
    setEstado({ tipo: 'cargando' });
    leer(control.signal, (cambio) => {
      if (!control.signal.aborted) setEstado(cambio);
    })
      .catch((error: unknown) => {
        if (control.signal.aborted) return;
        setEstado({
          tipo: 'error',
          mensaje:
            error instanceof ErrorApi ? error.message : 'No pudimos cargar tus restaurantes.',
        });
      });
    return () => control.abort();
  }, [leer, intento]);

  const { activo, cerrado } = useMemo((): { activo: Restaurante | null; cerrado: Baja | null } => {
    if (estado.tipo !== 'listo') return { activo: null, cerrado: null };
    const abierto = estado.restaurantes.find((r) => r.id === elegido);
    if (abierto) return { activo: abierto, cerrado: null };
    const apagado = estado.bajas.find((b) => b.restaurante_id === elegido);
    if (apagado) return { activo: null, cerrado: apagado };
    const primero = estado.restaurantes[0] ?? null;
    return { activo: primero, cerrado: primero ? null : (estado.bajas[0] ?? null) };
  }, [estado, elegido]);

  const elegir = useCallback((id: string) => {
    guardarRestauranteElegido(id);
    elegidoAhora.current = id;
    setElegido(id);
  }, []);

  const reemplazar = useCallback((nuevo: Restaurante) => {
    setEstado((previo) =>
      previo.tipo === 'listo'
        ? { ...previo, restaurantes: previo.restaurantes.map((r) => (r.id === nuevo.id ? nuevo : r)) }
        : previo,
    );
  }, []);

  const [vigiladas, setVigiladas] = useState<ReadonlyMap<string, Vigilada>>(new Map());
  const vigiladasAhora = useRef(vigiladas);
  const cambiarVigilada = useCallback((rid: string, cambio: (previa: Vigilada) => Vigilada | null) => {
    const siguiente = new Map(vigiladasAhora.current);
    const nueva = cambio(siguiente.get(rid) ?? { enlace: false, pedidaEn: null });
    if (nueva) siguiente.set(rid, nueva);
    else siguiente.delete(rid);
    vigiladasAhora.current = siguiente;
    setVigiladas(siguiente);
  }, []);
  const vigilarBajas = useCallback(
    (rid: string, pedidaEn?: number) =>
      cambiarVigilada(rid, (v) => (pedidaEn === undefined ? { ...v, enlace: true } : { ...v, pedidaEn })),
    [cambiarVigilada],
  );
  const sinConstar = useCallback((rid: string) => vigiladas.get(rid)?.pedidaEn != null, [vigiladas]);

  const apagar = useCallback(
    (baja: Baja) => {
      cambiarVigilada(baja.restaurante_id, () => null);
      // El asistente a medias de ese restaurante ya no tiene a dónde volver.
      if (leerProgreso()?.restaurante.id === baja.restaurante_id) borrarProgreso();
      setEstado((previo) =>
        previo.tipo === 'listo'
          ? {
              tipo: 'listo',
              restaurantes: previo.restaurantes.filter((r) => r.id !== baja.restaurante_id),
              bajas: [baja, ...previo.bajas.filter((b) => b.restaurante_id !== baja.restaurante_id)],
            }
          : previo,
      );
    },
    [cambiarVigilada],
  );
  const darDeBaja = useCallback(
    (baja: Baja) => {
      elegir(baja.restaurante_id);
      apagar(baja);
    },
    [elegir, apagar],
  );

  const recargar = useCallback(
    async (rid: string) => {
      try {
        await leer(new AbortController().signal, setEstado, (restaurantes) => {
          if (!restaurantes.some((r) => r.id === rid)) return;
          elegir(rid);
          setReabierto(rid);
        });
      } catch {
        setIntento((n) => n + 1);
      }
    },
    [leer, elegir],
  );
  const olvidarReapertura = useCallback(() => setReabierto(null), []);

  // Lo que se mira, al día para la comprobación (que corre desde un evento del navegador).
  const mirando = useRef({ activo, cerrado });
  mirando.current = { activo, cerrado };
  const comprobar = useCallback(async () => {
    const { cerrado: apagado } = mirando.current;
    if (vigiladasAhora.current.size === 0 && !apagado) return;
    const empezo = Date.now();
    let bajas: Baja[];
    try {
      bajas = await conPlazo((signal) => crearServicioBaja(api).bajas(signal));
    } catch {
      return; // sin respuesta no hay nada que cambiar; se vuelve a preguntar la próxima vez
    }
    for (const [rid, vigilada] of vigiladasAhora.current) {
      const nueva = bajas.find((b) => b.restaurante_id === rid);
      if (nueva) {
        // Sólo cambia de pantalla quien está mirando ese restaurante.
        if (mirando.current.activo?.id === rid) darDeBaja(nueva);
        else apagar(nueva);
      } else if (vigilada.pedidaEn !== null && empezo - vigilada.pedidaEn >= BAJA_SIN_CONSTAR_MS) {
        cambiarVigilada(rid, (v) => (v.enlace ? { ...v, pedidaEn: null } : null));
      }
    }
    // El dado de baja que se está mirando ya no lo está: lo volvieron a abrir en otro lado.
    if (apagado && !bajas.some((b) => b.id === apagado.id)) await recargar(apagado.restaurante_id);
  }, [api, darDeBaja, apagar, cambiarVigilada, recargar]);
  const comprobarBajas = useCallback(() => void comprobar(), [comprobar]);

  useEffect(() => {
    const alVolver = () => {
      if (document.visibilityState === 'visible') comprobarBajas();
    };
    document.addEventListener('visibilitychange', alVolver);
    window.addEventListener('online', alVolver);
    return () => {
      document.removeEventListener('visibilitychange', alVolver);
      window.removeEventListener('online', alVolver);
    };
  }, [comprobarBajas]);

  const valor = useMemo(
    () => ({
      estado,
      activo,
      cerrado,
      elegir,
      reemplazar,
      darDeBaja,
      recargar,
      reabierto,
      olvidarReapertura,
      vigilarBajas,
      comprobarBajas,
      sinConstar,
      reintentar: () => setIntento((n) => n + 1),
    }),
    [estado, activo, cerrado, elegir, reemplazar, darDeBaja, recargar, reabierto, olvidarReapertura, vigilarBajas, comprobarBajas, sinConstar],
  );
  return <Ctx.Provider value={valor}>{children}</Ctx.Provider>;
}
