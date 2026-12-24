import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

import type { components } from '../../compartido/api';
import { ErrorApi } from '../../compartido/http';
import { useSesion } from '../acceso/Sesion';
import { borrarProgreso, leerProgreso } from '../alta/progreso';
import { guardarRestauranteElegido, leerRestauranteElegido } from '../almacen';
import { conPlazo } from '../gestion/plazo';
import { crearServicioBaja, type Baja } from './bajas';

export type Restaurante = components['schemas']['RestauranteRespuesta'];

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
  /** Vuelve a pedir las dos listas sin pasar por «cargando»: la pantalla cambia una sola vez. */
  recargar(): Promise<void>;
  /**
   * Se pidió el enlace para entrar otra vez: la baja quizá se confirme en la pestaña que abra. Al volver a ésta se
   * pregunta, para no dejar a la vista un restaurante que ya está apagado.
   */
  vigilarBajas(): void;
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

  const leer = useCallback(
    async (signal?: AbortSignal): Promise<EstadoRestaurantes> => {
      const servicio = crearServicioBaja(api);
      const [restaurantes, bajas] = await Promise.all([
        api.obtener<Restaurante[]>('/admin/restaurantes', { signal }),
        conPlazo((s) => servicio.bajas(s), signal).then(
          (lista) => ({ lista, fallo: null as unknown }),
          (fallo: unknown) => ({ lista: [] as Baja[], fallo }),
        ),
      ]);
      // Sin saber las bajas no se puede decir «no tienes restaurante». Un 404 es una API de antes: no hay bajas.
      if (bajas.fallo && restaurantes.length === 0 && !(bajas.fallo instanceof ErrorApi && bajas.fallo.estado === 404)) {
        throw bajas.fallo;
      }
      return { tipo: 'listo', restaurantes, bajas: bajas.lista };
    },
    [api],
  );

  useEffect(() => {
    const control = new AbortController();
    setEstado({ tipo: 'cargando' });
    leer(control.signal)
      .then((listo) => {
        if (!control.signal.aborted) setEstado(listo);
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
    setElegido(id);
  }, []);

  const reemplazar = useCallback((nuevo: Restaurante) => {
    setEstado((previo) =>
      previo.tipo === 'listo'
        ? { ...previo, restaurantes: previo.restaurantes.map((r) => (r.id === nuevo.id ? nuevo : r)) }
        : previo,
    );
  }, []);

  const darDeBaja = useCallback(
    (baja: Baja) => {
      // El asistente a medias de ese restaurante ya no tiene a dónde volver.
      if (leerProgreso()?.restaurante.id === baja.restaurante_id) borrarProgreso();
      elegir(baja.restaurante_id);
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
    [elegir],
  );

  const recargar = useCallback(async () => {
    try {
      setEstado(await conPlazo((signal) => leer(signal)));
    } catch {
      setIntento((n) => n + 1);
    }
  }, [leer]);

  const [vigilando, setVigilando] = useState(false);
  const vigilarBajas = useCallback(() => setVigilando(true), []);
  useEffect(() => {
    if (!vigilando || estado.tipo !== 'listo') return;
    const alVolver = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const bajas = await conPlazo((signal) => crearServicioBaja(api).bajas(signal));
        const nueva = bajas.find((b) => estado.restaurantes.some((r) => r.id === b.restaurante_id));
        if (!nueva) return;
        setVigilando(false);
        darDeBaja(nueva);
      } catch {
        // sin respuesta no hay nada que cambiar; se vuelve a preguntar la próxima vez
      }
    };
    const escucha = () => void alVolver();
    document.addEventListener('visibilitychange', escucha);
    return () => document.removeEventListener('visibilitychange', escucha);
  }, [vigilando, estado, api, darDeBaja]);

  const valor = useMemo(
    () => ({
      estado,
      activo,
      cerrado,
      elegir,
      reemplazar,
      darDeBaja,
      recargar,
      vigilarBajas,
      reintentar: () => setIntento((n) => n + 1),
    }),
    [estado, activo, cerrado, elegir, reemplazar, darDeBaja, recargar, vigilarBajas],
  );
  return <Ctx.Provider value={valor}>{children}</Ctx.Provider>;
}
