import { useCallback, useEffect, useRef, useState } from 'react';

import { iniciarCanal, mismaVersion, type Canal, type Lectura, type MotivoFin } from '../compartido/eventos/canal';
import { ErrorApi, ESTADO_SIN_RED } from '../compartido/http';
import type { Alerta } from './alerta';
import { RUTA_EVENTOS_PERSONAL, type ComandasOp, type MesasOp, type Permiso, type ServicioPiso } from './servicio';

/** El modo degradado del personal pregunta cada 5 s (AC-28.3); sólo corre si la línea falla (ADR-018). */
export const INTERVALO_DEGRADADO_PERSONAL_MS = 5000;
/** Una comanda o llamada nueva se resalta este tiempo (AC-13.2). */
export const RESALTADO_MS = 10_000;

export type AvisoPiso = 'red' | 'servidor' | null;

export interface Piso {
  mesas: MesasOp | null;
  comandas: ComandasOp | null;
  aviso: AvisoPiso;
  /** Ids de mesas y de llamadas que llegaron hace menos de `RESALTADO_MS`. */
  resaltadas: ReadonlySet<string>;
  /** Sube cuando una lectura trajo algo nuevo (200): el detalle abierto se vuelve a pedir; un 304 no lo mueve. */
  version: number;
  /** Cuánto adelanta el servidor al reloj del teléfono (ms), de la cabecera `Date` de `GET /op/mesas`; 0 sin ella. */
  desfaseMs: number;
  /** Cuándo sonó la última comanda o llamada (reloj del teléfono; 0 si ninguna): para no tocar dos veces a la vez. */
  ultimoSonido(): number;
  /** Los permisos de la última lectura aplicada (ya, sin esperar a que se pinte); `null` si todavía no hay ninguna. */
  permisosVigentes(): readonly Permiso[] | null;
  recargar(): Promise<void>;
  /** `true` con la línea de avisos sana: el servidor avisará de lo que acabamos de cambiar, sin leer a mano. */
  enLinea(): boolean;
}

export interface OpcionesPiso {
  servicio: ServicioPiso;
  alerta: Alerta;
  /** 401 o 404 de una lectura: la cookie ya no vale. */
  alNoAutorizado: (error?: unknown) => void;
  /** La línea mandó `fin` por un motivo que cierra el acceso (baja, PIN o rol cambiado, restaurante inactivo). */
  alFin: (motivo: MotivoFin) => void;
}

/**
 * Lo que la lista de mesas y las llamadas leen: `GET /op/mesas` y `GET /op/comandas`, **sólo** cuando el canal
 * (`GET /op/eventos`, T-3.21) avisa de una versión distinta de la propia, con el sondeo de 5 s únicamente como
 * modo degradado. Una comanda o llamada que no se había visto suena y se resalta 10 s.
 */
export function usePiso({ servicio, alerta, alNoAutorizado, alFin }: OpcionesPiso): Piso {
  const [mesas, setMesas] = useState<MesasOp | null>(null);
  const [comandas, setComandas] = useState<ComandasOp | null>(null);
  const [aviso, setAviso] = useState<AvisoPiso>(null);
  const [resaltadas, setResaltadas] = useState<ReadonlySet<string>>(new Set());
  const [version, setVersion] = useState(0);
  const [desfaseMs, setDesfaseMs] = useState(0);
  const etagMesas = useRef<string | null>(null);
  const permisosRef = useRef<readonly Permiso[] | null>(null);
  const etagComandas = useRef<string | null>(null);
  const vistos = useRef<Set<string> | null>(null);
  const sonoEn = useRef(0);
  const temporizadores = useRef(new Set<ReturnType<typeof setTimeout>>());
  const vivo = useRef(true);
  const canalRef = useRef<Canal | null>(null);
  const enVuelo = useRef<Promise<Lectura> | null>(null);
  const refs = useRef({ servicio, alerta, alNoAutorizado, alFin });
  refs.current = { servicio, alerta, alNoAutorizado, alFin };

  const resaltar = useCallback((ids: string[]) => {
    setResaltadas((previas) => new Set([...previas, ...ids]));
    const t = setTimeout(() => {
      temporizadores.current.delete(t);
      if (!vivo.current) return;
      setResaltadas((previas) => {
        const siguientes = new Set(previas);
        for (const id of ids) siguientes.delete(id);
        return siguientes;
      });
    }, RESALTADO_MS);
    temporizadores.current.add(t);
  }, []);

  const leerAhora = useCallback(
    async (signal: AbortSignal, esperada: string | null): Promise<Lectura> => {
      const { servicio: s, alerta: a } = refs.current;
      // La de las mesas que se ven **ahora**. La del canal no sirve: no la hay si la última lectura no cuadró, y es de antes
      // de esperar turno, cuando `recargar` pudo pintar otra; un 304 a ella no repintaría.
      const enviado = etagMesas.current;
      try {
        let hayNovedad = false;
        // Primero las mesas y **después** las comandas (heredado de T-3.7): así las comandas nunca son más viejas que la
        // versión que se guarda. A la vez, un cambio que confirmara entre las dos lecturas dejaba la versión nueva con
        // las comandas viejas, y el `cambio` de ese evento (con la versión ya guardada) no volvía a leer.
        const m = await s.mesas(enviado, signal, esperada);
        if (signal.aborted || !vivo.current) return { tipo: 'fallo', reintentarEnS: null };
        // Cada una la contesta el worker que toque, y uno puede ir atrasado: las comandas esperan la versión de estas mesas
        // y dicen de cuál son (T-4.87).
        const delPiso = m.sinCambios ? enviado : m.etag;
        const c = await s.comandas(etagComandas.current, signal, delPiso);
        if (signal.aborted || !vivo.current) return { tipo: 'fallo', reintentarEnS: null };
        // La hora del servidor llega con cada lectura de las mesas (200 o 304); al segundo, como el propio `Date`.
        if (m.fecha !== null) setDesfaseMs(Math.round((m.fecha - Date.now()) / 1000) * 1000);
        if (!m.sinCambios) {
          etagMesas.current = m.etag;
          permisosRef.current = m.datos.yo.permisos;
          hayNovedad = true;
          setMesas(m.datos);
        }
        if (!c.sinCambios) {
          etagComandas.current = c.etag;
          hayNovedad = true;
          setComandas(c.datos);
          const actuales = new Map<string, string>();
          for (const x of c.datos.comandas) if (x.estado === 'abierta') actuales.set(x.id, x.mesa_id);
          for (const l of c.datos.llamadas) if (!l.atendida_en) actuales.set(l.id, l.mesa_id);
          const previos = vistos.current;
          vistos.current = new Set(actuales.keys());
          // La primera lectura fija la línea base: lo que ya estaba al entrar no suena.
          if (previos) {
            const nuevos = [...actuales].filter(([id]) => !previos.has(id));
            if (nuevos.length > 0) {
              sonoEn.current = Date.now();
              a.sonar();
              resaltar(nuevos.flatMap(([id, mesa]) => [id, mesa]));
            }
          }
        }
        setAviso(null);
        if (hayNovedad) setVersion((v) => v + 1);
        // Si no son del mismo piso se pinta lo que hay, pero el canal no lo da por leído: con la versión nueva guardada, ni
        // la repetición ni el latido volverían a leer, y una comanda nueva no se vería hasta el siguiente cambio.
        // Tampoco si no dicen de cuál son (un servidor de antes): cuesta una repetición por aviso y una lectura por latido.
        return { tipo: 'ok', etag: c.version !== undefined && mismaVersion(c.version, delPiso) ? delPiso : null };
      } catch (error) {
        if (signal.aborted || !vivo.current) return { tipo: 'fallo', reintentarEnS: null };
        if (error instanceof ErrorApi && (error.estado === 401 || error.estado === 404)) {
          refs.current.alNoAutorizado(error);
          return { tipo: 'detenida' };
        }
        setAviso(error instanceof ErrorApi && error.estado === ESTADO_SIN_RED ? 'red' : 'servidor');
        return { tipo: 'fallo', reintentarEnS: error instanceof ErrorApi ? error.reintentarEn : null };
      }
    },
    [resaltar],
  );

  // Una sola lectura a la vez: si el canal y una acción piden lo mismo al mismo tiempo, comparten la respuesta.
  const lanzar = useCallback(
    (signal: AbortSignal, esperada: string | null): Promise<Lectura> => {
      const p = leerAhora(signal, esperada).finally(() => {
        if (enVuelo.current === p) enVuelo.current = null;
      });
      enVuelo.current = p;
      return p;
    },
    [leerAhora],
  );

  const leer = useCallback(
    async (etag: string | null, signal: AbortSignal, esperada: string | null): Promise<Lectura> => {
      while (enVuelo.current) {
        const r = await enVuelo.current;
        // La que volaba pudo salir antes del aviso, sin decir qué versión se espera: si no la trae, se pide ahora. Si no,
        // la única repetición del canal se podría gastar en una respuesta que nadie pidió por esa versión (T-4.87).
        // La de volver a la app o a la red sólo pide que no sea más vieja que lo que se ve, como la que volaba: se comparte.
        if (esperada === null || mismaVersion(esperada, etag) || r.tipo !== 'ok' || mismaVersion(r.etag, esperada)) return r;
      }
      // Se ocultó, o se fue, mientras esperaba su turno: con la página oculta no sale nada (AC-40.6).
      if (signal.aborted) return { tipo: 'fallo', reintentarEnS: null };
      return lanzar(signal, esperada);
    },
    [lanzar],
  );

  useEffect(() => {
    vivo.current = true;
    const canal = iniciarCanal({
      // Sólo informativa: la línea la abre el servicio (`/op/eventos` el personal, `/admin/eventos/{rid}` el dueño, T-3.7),
      // que es la única fuente de la ruta.
      ruta: RUTA_EVENTOS_PERSONAL,
      abrir: () => refs.current.servicio.abrirLinea(),
      leer,
      intervaloDegradado: () => INTERVALO_DEGRADADO_PERSONAL_MS,
      alFin: (motivo) => refs.current.alFin(motivo),
    });
    canalRef.current = canal;
    const timers = temporizadores.current;
    return () => {
      vivo.current = false;
      canalRef.current = null;
      canal.detener();
      for (const t of timers) clearTimeout(t);
      timers.clear();
    };
  }, [leer]);

  // Tras una acción: una lectura que empiece **después** de ella, no la que ya volaba (podría ser anterior).
  const recargar = useCallback(async () => {
    const previa = enVuelo.current;
    if (previa) await previa.catch(() => undefined);
    // Si el canal empezó otra al terminar ésa, sirve. Si no, la propia, que contesta cualquier worker: se le pide que no
    // sea más vieja que lo pintado, y el canal se entera de con qué versión se quedó la pantalla y la repite si hace falta.
    const r = await (enVuelo.current ?? lanzar(new AbortController().signal, etagMesas.current));
    if (r.tipo === 'ok') canalRef.current?.pintada(r.etag);
  }, [lanzar]);

  const enLinea = useCallback(() => canalRef.current?.modo === 'linea', []);
  const permisosVigentes = useCallback(() => permisosRef.current, []);
  const ultimoSonido = useCallback(() => sonoEn.current, []);

  return { mesas, comandas, aviso, resaltadas, version, desfaseMs, recargar, enLinea, permisosVigentes, ultimoSonido };
}
