import { useCallback, useEffect, useRef, useState } from 'react';

import { ErrorApi } from '../../compartido/http';
import { fueAbortado, mensajeDe } from '../gestion/mensajes';
import type { Aparato, AparatosLista, ServicioAparatos } from './aparatos';

export type EstadoAparatos =
  | { tipo: 'cargando' }
  /** 404: quien mira no es el propietario. No se pinta nada y no se reintenta (AC-41.10). */
  | { tipo: 'oculto' }
  | { tipo: 'error'; mensaje: string }
  | { tipo: 'listo' };

const porNombre = (a: Aparato, b: Aparato) => a.nombre.localeCompare(b.nombre, 'es');

/**
 * Estado de la sección «Aparatos». El contrato no publica el rol del operador: la sección existe sólo
 * si la lista responde 200. Tras aprobar o descartar se vuelve a leer la lista (el servidor sabe cuántos
 * códigos siguen esperando); renombrar y dar de baja esperan al servidor.
 */
export function useAparatos(servicio: ServicioAparatos, rid: string) {
  const [estado, setEstado] = useState<EstadoAparatos>({ tipo: 'cargando' });
  const [datos, setDatos] = useState<AparatosLista>({ aparatos: [], maximo: 20, pendientes: 0 });
  const [intento, setIntento] = useState(0);
  const [aviso, setAviso] = useState<string | null>(null);
  const [ocupados, setOcupados] = useState<ReadonlySet<string>>(new Set());
  const enVuelo = useRef(new Set<string>());

  useEffect(() => {
    const control = new AbortController();
    setEstado({ tipo: 'cargando' });
    servicio
      .listar(rid, control.signal)
      .then((lista) => {
        if (control.signal.aborted) return;
        if (!lista || !Array.isArray(lista.aparatos)) {
          setEstado({ tipo: 'error', mensaje: 'No pudimos cargar los aparatos. Inténtalo de nuevo.' });
          return;
        }
        setDatos({ ...lista, aparatos: [...lista.aparatos].sort(porNombre) });
        setEstado({ tipo: 'listo' });
      })
      .catch((error: unknown) => {
        if (control.signal.aborted || fueAbortado(error)) return;
        if (error instanceof ErrorApi && error.estado === 404) setEstado({ tipo: 'oculto' });
        else setEstado({ tipo: 'error', mensaje: mensajeDe(error, 'No pudimos cargar los aparatos. Inténtalo de nuevo.') });
      });
    return () => control.abort();
  }, [servicio, rid, intento]);

  const marcar = useCallback((id: string, ocupado: boolean) => {
    if (ocupado) enVuelo.current.add(id);
    else enVuelo.current.delete(id);
    setOcupados(new Set(enVuelo.current));
  }, []);

  /** Relectura silenciosa: si falla se queda lo que había (el cambio ya se aplicó en el servidor). */
  const releer = useCallback(async () => {
    try {
      const lista = await servicio.listar(rid);
      setDatos({ ...lista, aparatos: [...lista.aparatos].sort(porNombre) });
    } catch {
      /* la lista se corrige sola en la siguiente carga */
    }
  }, [servicio, rid]);

  const aprobar = useCallback(
    async (datosAlta: { codigo: string; nombre: string }) => {
      const nuevo = await servicio.aprobar(rid, datosAlta);
      setDatos((d) => ({ ...d, aparatos: [...d.aparatos, nuevo].sort(porNombre), pendientes: Math.max(0, d.pendientes - 1) }));
      void releer();
      return nuevo;
    },
    [servicio, rid, releer],
  );

  const renombrar = useCallback(
    async (id: string, nombre: string) => {
      if (enVuelo.current.has(id)) return null;
      marcar(id, true);
      try {
        const nuevo = await servicio.renombrar(rid, id, nombre);
        setDatos((d) => ({ ...d, aparatos: d.aparatos.map((a) => (a.id === id ? nuevo : a)).sort(porNombre) }));
        return nuevo;
      } finally {
        marcar(id, false);
      }
    },
    [servicio, rid, marcar],
  );

  /** La baja espera al servidor (es definitiva); un error queda como aviso y el aparato sigue en la lista. */
  const darDeBaja = useCallback(
    async (id: string) => {
      if (enVuelo.current.has(id)) return false;
      marcar(id, true);
      setAviso(null);
      try {
        await servicio.darDeBaja(rid, id);
        setDatos((d) => ({ ...d, aparatos: d.aparatos.filter((a) => a.id !== id) }));
        return true;
      } catch (error) {
        if (error instanceof ErrorApi && error.estado === 404) {
          // Ya no estaba autorizado (venció o lo dio de baja otra pestaña): la lista se corrige.
          setDatos((d) => ({ ...d, aparatos: d.aparatos.filter((a) => a.id !== id) }));
        } else {
          setAviso(mensajeDe(error, 'No pudimos dar de baja este aparato. Inténtalo de nuevo.'));
        }
        return false;
      } finally {
        marcar(id, false);
      }
    },
    [servicio, rid, marcar],
  );

  const descartarPendientes = useCallback(async () => {
    await servicio.descartarPendientes(rid);
    setDatos((d) => ({ ...d, pendientes: 0 }));
    void releer();
  }, [servicio, rid, releer]);

  return {
    estado,
    aparatos: datos.aparatos,
    maximo: datos.maximo,
    pendientes: datos.pendientes,
    ocupados,
    aviso,
    descartarAviso: () => setAviso(null),
    reintentar: () => setIntento((n) => n + 1),
    aprobar,
    renombrar,
    darDeBaja,
    descartarPendientes,
  };
}
