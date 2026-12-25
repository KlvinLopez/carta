import { useCallback, useEffect, useRef, useState } from 'react';

import { ErrorApi } from '../../compartido/http';
import { fueAbortado, mensajeDe } from '../gestion/mensajes';
import { conPlazo } from '../gestion/plazo';
import type { Aparato, AparatosLista, ServicioAparatos } from './aparatos';

export type EstadoAparatos =
  /** `primera`: aún no se sabe si quien mira es el propietario; la sección no pinta nada (AC-41.10). */
  | { tipo: 'cargando'; primera: boolean }
  /** 404: quien mira no es el propietario. No se pinta nada y no se reintenta (AC-41.10). */
  | { tipo: 'oculto' }
  | { tipo: 'error'; mensaje: string }
  | { tipo: 'listo' };

const porNombre = (a: Aparato, b: Aparato) => a.nombre.localeCompare(b.nombre, 'es');
const ordenada = (l: AparatosLista): AparatosLista => ({ ...l, aparatos: [...l.aparatos].sort(porNombre) });
const esLista = (l: unknown): l is AparatosLista => !!l && Array.isArray((l as AparatosLista).aparatos);

/**
 * Estado de la sección «Aparatos». El contrato no publica el rol del operador: la sección existe sólo
 * si la lista responde 200. Tras aprobar o descartar se vuelve a leer la lista (el servidor sabe cuántos
 * códigos siguen esperando); renombrar y dar de baja esperan al servidor.
 *
 * Regla de lecturas (la de `DetalleMesa.ejecutar`, T-3.16): cada escritura aplicada sube un contador; una
 * lectura que salió antes de la última escritura no se pinta y se vuelve a pedir; hay una sola relectura en
 * vuelo y, si llegan escrituras mientras tanto, la que vuelve tarde relanza. Nada se pinta tras desmontar ni
 * con la respuesta de otro restaurante.
 */
export function useAparatos(servicio: ServicioAparatos, rid: string) {
  const [estado, setEstado] = useState<EstadoAparatos>({ tipo: 'cargando', primera: true });
  const [datos, setDatos] = useState<AparatosLista>({ aparatos: [], maximo: 20, pendientes: 0 });
  const [intento, setIntento] = useState(0);
  const [aviso, setAviso] = useState<string | null>(null);
  const [nota, setNota] = useState<string | null>(null);
  const [ocupados, setOcupados] = useState<ReadonlySet<string>>(new Set());
  const enVuelo = useRef(new Set<string>());
  const aparatosRef = useRef<Aparato[]>([]);
  aparatosRef.current = datos.aparatos;
  const escrituras = useRef(0);
  const epoca = useRef(0);
  const relectura = useRef({ enVuelo: false, repetir: false });
  const respondido = useRef<string | null>(null);

  useEffect(() => {
    const control = new AbortController();
    const mia = ++epoca.current;
    escrituras.current = 0;
    relectura.current = { enVuelo: false, repetir: false };
    setEstado({ tipo: 'cargando', primera: respondido.current !== rid });
    servicio
      .listar(rid, control.signal)
      .then((lista) => {
        if (control.signal.aborted || epoca.current !== mia) return;
        respondido.current = rid;
        if (!esLista(lista)) {
          setEstado({ tipo: 'error', mensaje: 'No pudimos cargar los aparatos. Inténtalo de nuevo.' });
          return;
        }
        setDatos(ordenada(lista));
        setEstado({ tipo: 'listo' });
      })
      .catch((error: unknown) => {
        if (control.signal.aborted || epoca.current !== mia || fueAbortado(error)) return;
        respondido.current = rid;
        if (error instanceof ErrorApi && error.estado === 404) setEstado({ tipo: 'oculto' });
        else setEstado({ tipo: 'error', mensaje: mensajeDe(error, 'No pudimos cargar los aparatos. Inténtalo de nuevo.') });
      });
    return () => {
      control.abort();
      epoca.current += 1; // nada de esta carga ni de sus relecturas se pinta después
    };
  }, [servicio, rid, intento]);

  const marcar = useCallback((id: string, ocupado: boolean) => {
    if (ocupado) enVuelo.current.add(id);
    else enVuelo.current.delete(id);
    setOcupados(new Set(enVuelo.current));
  }, []);

  /** Relectura silenciosa y ordenada respecto de las escrituras; si falla se queda lo que había. */
  const releer = useCallback(async () => {
    const r = relectura.current;
    if (r.enVuelo) {
      r.repetir = true;
      return;
    }
    r.enVuelo = true;
    const mia = epoca.current;
    try {
      do {
        r.repetir = false;
        const antes = escrituras.current;
        let lista: AparatosLista;
        try {
          lista = await servicio.listar(rid);
        } catch {
          return; // la lista se corrige sola en la siguiente carga
        }
        if (epoca.current !== mia) return;
        if (antes !== escrituras.current) r.repetir = true;
        else if (esLista(lista)) setDatos(ordenada(lista));
      } while (r.repetir);
    } finally {
      if (epoca.current === mia) r.enVuelo = false;
    }
  }, [servicio, rid]);

  const aprobar = useCallback(
    async (datosAlta: { codigo: string; nombre: string }) => {
      let nuevo: Aparato;
      try {
        nuevo = await servicio.aprobar(rid, datosAlta);
      } catch (error) {
        // «Ya hay 20»: la lista local iba atrasada; se corrige para que el botón lo diga.
        if (error instanceof ErrorApi && error.codigo === 'DEMASIADOS_APARATOS') void releer();
        throw error;
      }
      escrituras.current += 1;
      setDatos((d) => ordenada({ ...d, aparatos: [...d.aparatos, nuevo], pendientes: Math.max(0, d.pendientes - 1) }));
      void releer();
      return nuevo;
    },
    [servicio, rid, releer],
  );

  /** Ya no estaba autorizado (venció o lo dio de baja otra pestaña): sale de la lista y se avisa. */
  const yaNoEstaba = useCallback((id: string) => {
    const nombre = aparatosRef.current.find((a) => a.id === id)?.nombre ?? 'Este aparato';
    escrituras.current += 1;
    setDatos((d) => ({ ...d, aparatos: d.aparatos.filter((a) => a.id !== id) }));
    setNota(`«${nombre}» ya no estaba autorizado: venció o alguien lo dio de baja.`);
  }, []);

  const renombrar = useCallback(
    async (id: string, nombre: string) => {
      if (enVuelo.current.has(id)) return null;
      marcar(id, true);
      setNota(null);
      try {
        const nuevo = await servicio.renombrar(rid, id, nombre);
        escrituras.current += 1;
        setDatos((d) => ordenada({ ...d, aparatos: d.aparatos.map((a) => (a.id === id ? nuevo : a)) }));
        return nuevo;
      } catch (error) {
        if (error instanceof ErrorApi && error.estado === 404) {
          yaNoEstaba(id);
          return null;
        }
        throw error;
      } finally {
        marcar(id, false);
      }
    },
    [servicio, rid, marcar, yaNoEstaba],
  );

  /** La baja espera al servidor (es definitiva); un error queda como aviso y el aparato sigue en la lista. */
  const darDeBaja = useCallback(
    async (id: string) => {
      if (enVuelo.current.has(id)) return false;
      marcar(id, true);
      setAviso(null);
      setNota(null);
      try {
        await servicio.darDeBaja(rid, id);
        escrituras.current += 1;
        setDatos((d) => ({ ...d, aparatos: d.aparatos.filter((a) => a.id !== id) }));
        return true;
      } catch (error) {
        if (error instanceof ErrorApi && error.estado === 404) yaNoEstaba(id);
        else setAviso(mensajeDe(error, 'No pudimos dar de baja este aparato. Inténtalo de nuevo.'));
        return false;
      } finally {
        marcar(id, false);
      }
    },
    [servicio, rid, marcar, yaNoEstaba],
  );

  const descartarPendientes = useCallback(async () => {
    await servicio.descartarPendientes(rid);
    escrituras.current += 1;
    setDatos((d) => ({ ...d, pendientes: 0 }));
    void releer();
  }, [servicio, rid, releer]);

  /** El enlace de «Usar este teléfono», o `null` si no llegó (queda el aviso). No se guarda en ningún estado. */
  const pedirEnlace = useCallback(async (): Promise<string | null> => {
    setAviso(null);
    setNota(null);
    const mia = epoca.current;
    try {
      const { enlace } = await conPlazo((signal) => servicio.usarEsteTelefono(rid, signal));
      if (typeof enlace !== 'string') throw new TypeError('La respuesta no trae el enlace.');
      return epoca.current === mia ? enlace : null;
    } catch (error) {
      if (epoca.current === mia) setAviso(mensajeDe(error, 'No pudimos abrir la entrada del personal. Inténtalo de nuevo.'));
      return null;
    }
  }, [servicio, rid]);

  return {
    estado,
    aparatos: datos.aparatos,
    maximo: datos.maximo,
    pendientes: datos.pendientes,
    ocupados,
    aviso,
    nota,
    descartarAviso: () => setAviso(null),
    descartarNota: () => setNota(null),
    reintentar: () => setIntento((n) => n + 1),
    aprobar,
    renombrar,
    darDeBaja,
    descartarPendientes,
    pedirEnlace,
    releer,
  };
}
