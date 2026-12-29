import { useEffect, useRef, useState } from 'react';

import type { Alerta } from './alerta';
import { minutosDesde } from './estado';
import type { MesaDetalleOp, MesaOp, MesasOp, MiembroOp } from './servicio';
import type { Piso } from './usePiso';

/**
 * Una mesa sin movimiento (AC-30.13, AC-30.14 y AC-42.18). Los minutos de cada zona y cuál suena **vienen del piso**
 * (`ajustes`): aquí no hay ninguna cifra del dueño, y todo se calcula en el teléfono con la hora del servidor, sin
 * peticiones (AC-30.8). Un servidor anterior no manda `revisar_min` ni `sonidos`: sin ellos no hay aviso ni sonido.
 */
export type AjustesDelPiso = MesasOp['ajustes'];
type Zona = 'amarillo' | 'rojo' | 'revisar' | 'cerrar_primero';
const ZONAS: readonly Zona[] = ['amarillo', 'rojo', 'revisar', 'cerrar_primero'];

/** Desde cuándo corre la cuenta: la última acción y, sin ninguna, cuando se abrió la mesa (como `estatusDe`). */
export const desdeUltimaAccion = (mesa: MesaOp) => mesa.ultima_accion_en ?? mesa.abierta_en;

const llegoA = (mesa: MesaOp, minutos: number | null | undefined, ahora: number): number | null => {
  if (mesa.estado === 'libre' || minutos == null) return null;
  const lleva = minutosDesde(desdeUltimaAccion(mesa), ahora);
  return lleva !== null && lleva >= minutos ? lleva : null;
};

/** Los minutos sin moverse de una mesa que ya pide que alguien la revise (AC-30.14); `null` si todavía no. */
export const minutosPorRevisar = (mesa: MesaOp, ajustes: AjustesDelPiso, ahora: number) => llegoA(mesa, ajustes.revisar_min, ahora);

/** Al dar la entrada, ¿se ofrece antes cerrar la cuenta (AC-30.9, AC-42.18)? Con la cuenta cerrada o pagada manda su estado. */
export const enCerrarPrimero = (mesa: MesaOp, ajustes: AjustesDelPiso, ahora: number) =>
  mesa.estado === 'abierta' && llegoA(mesa, ajustes.cerrar_primero_min, ahora) !== null;

export const avisoSinMoverse = (numero: number, minutos: number) => `Mesa ${numero}: ${minutos} min sin moverse`;

/** La primera cuenta que quedó en la mesa (AC-31.8): mientras exista no se puede cerrar, así que se va a ella. */
export const cuentaEnLaMesa = (d: MesaDetalleOp): MiembroOp | undefined => d.miembros.find((m) => m.cuenta.estado === 'flotante');

/**
 * ¿Alguien de la mesa consumió algo, pagado o no? Sin eso no hay nada que cerrar y la mesa se puede liberar. El detalle del
 * personal no trae a quien se retiró (`comanda` lo filtra), así que aquí no hay que apartarlo.
 */
export const alguienConsumio = (d: MesaDetalleOp) => d.miembros.some((m) => m.cuenta.consumo_centavos > 0);

/** Lo que falta por cobrar de las cuentas que se ven, con su propina declarada. */
export const porCobrarCentavos = (d: MesaDetalleOp) =>
  d.miembros.reduce((suma, m) => (m.cuenta.estado === 'pagada' ? suma : suma + m.cuenta.total_a_cobrar_centavos), 0);

/** Una zona que sonó: la franja dice de qué mesa fue (AC-14.3) mientras siga la misma sesión y no haya otra acción. */
export interface ZonaSonada {
  mesaId: string;
  sesionId: string | null;
  /** Desde cuándo corría la cuenta al sonar (`desdeUltimaAccion`). */
  desde: string;
  zona: (typeof ZONAS)[number];
}

/**
 * Las zonas con sonido que las mesas con gente alcanzaron en `(desde, hasta]`, cada una con su llave: mesa, sesión,
 * última acción y zona. Otra acción en la mesa es otra llave, así que la cuenta vuelve a empezar (AC-30.13).
 */
function zonasAlcanzadas(mesas: readonly MesaOp[], ajustes: AjustesDelPiso, desde: number, hasta: number): (ZonaSonada & { llave: string })[] {
  const alcanzadas: (ZonaSonada & { llave: string })[] = [];
  for (const mesa of mesas) {
    const base = desdeUltimaAccion(mesa);
    const t = base ? Date.parse(base) : NaN;
    if (mesa.estado === 'libre' || !Number.isFinite(t)) continue;
    for (const zona of ZONAS) {
      const minutos = ajustes[`${zona}_min`];
      if (!ajustes.sonidos?.[zona] || minutos == null) continue;
      const cruce = t + minutos * 60_000;
      if (cruce > desde && cruce <= hasta) alcanzadas.push({ llave: `${mesa.id}|${mesa.sesion_id}|${base}|${zona}`, mesaId: mesa.id, sesionId: mesa.sesion_id ?? null, desde: base!, zona });
    }
  }
  return alcanzadas;
}

/** Más que esto entre dos latidos seguidos del reloj de la pantalla (corre cada 30 s) es que el aparato estuvo suspendido. */
const SALTO_MAXIMO_MS = 90_000;
/** Si una comanda o una llamada acaba de sonar, la zona no repite el toque encima: es el mismo. */
const MISMO_TOQUE_MS = 1000;

/**
 * Suena **una vez por mesa y zona desde su última acción** cuando el reloj la alcanza con la app abierta y a la vista;
 * varias a la vez son un solo toque. No suena lo que ya había pasado al abrir la app, al volver de segundo plano o tras una
 * suspensión del aparato: ahí se toma la hora de ese momento como punto de partida. **Un corte de red no borra el punto de
 * partida:** mientras las lecturas fallan no se evalúa (los datos son viejos) y con la primera buena se mira todo lo
 * alcanzado desde entonces, con lo que la mesa dice ahora: un solo toque, dure lo que dure el corte. Si el teléfono se
 * bloquea entre el cruce y el latido siguiente (hasta 30 s), esa zona no suena. Con la app abierta en dos pestañas del
 * teléfono sólo suena la que se ve. `activo` en `false` (el dueño perdió el acceso) deja de mirar.
 */
export function useSonidoSinMovimiento(piso: Piso, alerta: Alerta, ahora: number, activo = true): ReadonlyMap<string, ZonaSonada> {
  /** La última zona que sonó de cada mesa, con la app abierta: lo que la franja puede nombrar. */
  const [sonaron, setSonaron] = useState<ReadonlyMap<string, ZonaSonada>>(new Map());
  const { mesas, aviso, desfaseMs, ultimoSonido } = piso;
  /** Hasta cuándo se miró; `null` mientras no se está mirando. */
  const mirado = useRef<number | null>(null);
  /** El último latido del reloj de la pantalla, en la hora del teléfono (sin el desfase, que cambia con cada lectura). */
  const latido = useRef<number | null>(null);
  const sonadas = useRef(new Set<string>());

  useEffect(() => {
    const alOcultar = () => {
      if (document.hidden) mirado.current = null;
    };
    document.addEventListener('visibilitychange', alOcultar);
    return () => document.removeEventListener('visibilitychange', alOcultar);
  }, []);

  useEffect(() => {
    const reloj = ahora - desfaseMs;
    const suspendido = latido.current !== null && Math.abs(reloj - latido.current) > SALTO_MAXIMO_MS;
    latido.current = reloj;
    if (suspendido || !activo || document.hidden) mirado.current = null;
    // Sin datos al día (cargando o con la lectura fallando) no se evalúa; el punto de partida se conserva.
    if (!activo || document.hidden || !mesas || aviso !== null) return;
    const antes = mirado.current;
    if (antes === null) {
      mirado.current = ahora;
      return;
    }
    if (ahora <= antes) return;
    mirado.current = ahora;
    const nuevas = zonasAlcanzadas(mesas.mesas, mesas.ajustes, antes, ahora).filter((z) => !sonadas.current.has(z.llave));
    if (nuevas.length === 0) return;
    for (const z of nuevas) sonadas.current.add(z.llave);
    setSonaron((previas) => new Map([...previas, ...nuevas.map((z) => [z.mesaId, z] as const)]));
    if (Date.now() - ultimoSonido() >= MISMO_TOQUE_MS) alerta.sonar();
  }, [mesas, aviso, ahora, desfaseMs, activo, alerta, ultimoSonido]);

  return sonaron;
}
