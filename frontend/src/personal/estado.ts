import type { ComandaOp, MesaOp } from './servicio';

/**
 * Las fases que el personal ve en la lista y en el detalle (AC-28.1, AC-30.10; decisiones B1 y C3 de Calvin):
 * «Ocupada» → «Ordenando» → «Comanda lista» → «En cocina» → «Atendida» → «Pagando» → «Por limpiar». Una comanda
 * pendiente manda sobre «Pagando» y «Por limpiar». `abierta` es la mesa con gente y sin nada que decir todavía.
 */
export type EstadoVisual = 'libre' | 'abierta' | 'armando' | 'lista' | 'en_cocina' | 'atendida' | 'cuenta_cerrada' | 'pagada';

export const ETIQUETA_ESTADO: Record<EstadoVisual, string> = {
  libre: 'Libre',
  abierta: 'Ocupada',
  armando: 'Ordenando',
  lista: 'Comanda lista',
  en_cocina: 'En cocina',
  atendida: 'Atendida',
  cuenta_cerrada: 'Pagando',
  pagada: 'Por limpiar',
};

/** Lo mínimo de una comanda para pintar la mesa. */
type ResumenComanda = Pick<ComandaOp, 'estado' | 'creada_en'>;

/**
 * Las comandas pendientes de la **sesión viva** de la mesa. Con `comandas` (la lectura de `GET /op/comandas`, que
 * trae las abiertas y atendidas de las sesiones vivas, T-4.78) una ronda anterior sin atender no se esconde detrás de
 * una posterior ya servida; sin ellas (todavía no llegaron) se usa `ultima_comanda`, la de mayor `secuencia`.
 */
function pendientesDe(mesa: MesaOp, comandas?: readonly ComandaOp[] | null): { abierta: ResumenComanda | null; atendida: ResumenComanda | null } {
  const mas_reciente = (lista: readonly ResumenComanda[]) =>
    lista.reduce<ResumenComanda | null>((a, c) => (a === null || Date.parse(c.creada_en) > Date.parse(a.creada_en) ? c : a), null);
  if (!comandas) {
    const c = mesa.ultima_comanda;
    return { abierta: c?.estado === 'abierta' ? c : null, atendida: c?.estado === 'atendida' ? c : null };
  }
  const propias = mesa.sesion_id ? comandas.filter((c) => c.sesion_id === mesa.sesion_id && c.mesa_id === mesa.id) : [];
  return {
    abierta: mas_reciente(propias.filter((c) => c.estado === 'abierta')),
    atendida: mas_reciente(propias.filter((c) => c.estado === 'atendida')),
  };
}

/**
 * Una comanda abierta es «Comanda lista»; una atendida, «En cocina»; sin pendientes manda el ciclo, luego la ronda
 * que se arma (alguien con platillos sin confirmar o ya listo sin que haya salido) y, ya servido algo, «Atendida».
 * Se mira la última hora servida y no la última comanda: una segunda ronda cancelada no borra la primera.
 */
export function estadoVisual(mesa: MesaOp, comandas?: readonly ComandaOp[] | null): EstadoVisual {
  if (mesa.estado === 'libre') return 'libre';
  const { abierta, atendida } = pendientesDe(mesa, comandas);
  if (abierta) return 'lista';
  if (atendida) return 'en_cocina';
  if (mesa.estado === 'cuenta_cerrada' || mesa.estado === 'pagada') return mesa.estado;
  if (mesa.platillos_sin_confirmar || mesa.listos > 0) return 'armando';
  // Sin el campo (se volvió al servidor de antes) queda su regla, sin reloj; `null` ya es respuesta del de ahora.
  const servida = mesa.ultima_servida_en === undefined ? mesa.ultima_comanda?.estado === 'servida' : mesa.ultima_servida_en !== null;
  return servida ? 'atendida' : 'abierta';
}

export interface Fase {
  estado: EstadoVisual;
  /** Minutos que lleva el reloj de la fase (AC-30.11); `null` si la fase no tiene reloj o falta su hora. */
  minutos: number | null;
}

/** La fase de la mesa y lo que lleva en ella. Sólo lee horas del servidor: no escribe ni pide nada (AC-30.8). */
export function faseDe(mesa: MesaOp, comandas: readonly ComandaOp[] | null | undefined, ahora: number): Fase {
  const estado = estadoVisual(mesa, comandas);
  const desde =
    estado === 'lista' || estado === 'en_cocina'
      ? comandaEnCurso(mesa, comandas)?.creada_en
      : estado === 'atendida'
        ? mesa.ultima_servida_en
        : estado === 'cuenta_cerrada'
          ? mesa.cuenta_cerrada_en
          : estado === 'pagada'
            ? mesa.pagada_en
            : null;
  return { estado, minutos: minutosDesde(desde, ahora) };
}

/**
 * Lo que se lee de una fase. `chip` es su nombre con lo que lo acompaña en el mismo renglón: el reloj, o el conteo
 * «N de M listos» sólo mientras ordenan (AC-30.12; sin `conteo`, sólo el nombre). La sobremesa va en `aparte`,
 * porque su reloj no se llama como la fase.
 * Si no cabe, parte después del «·»: ni el dato se parte ni un renglón empieza con el punto (espacios de no separación).
 */
export function rotulosDeFase(fase: Fase, conteo?: Pick<MesaOp, 'listos' | 'comensales'>): { chip: string; aparte: string | null } {
  const nombre = ETIQUETA_ESTADO[fase.estado];
  const min = fase.minutos === null ? null : `${fase.minutos}\u00a0min`;
  if (fase.estado === 'armando') {
    return { chip: conteo ? `${nombre}\u00a0· ${conteo.listos}\u00a0de\u00a0${conteo.comensales}\u00a0listos` : nombre, aparte: null };
  }
  if (fase.estado === 'atendida') return { chip: nombre, aparte: min === null ? null : `Sobremesa\u00a0· ${min}` };
  return { chip: min === null ? nombre : `${nombre}\u00a0· ${min}`, aparte: null };
}

export type Estatus = 'verde' | 'amarillo' | 'rojo';

/**
 * Verde, amarillo o rojo por los minutos sin acciones (AC-30.6), **calculado aquí** con la hora de la última acción
 * y los umbrales del restaurante: el reloj del teléfono mueve el color sin pedir nada al servidor. Una mesa libre no
 * tiene estatus. Es **aparte** de la alerta de llamada o demora (Spec 001, lectura 10).
 */
export function estatusDe(mesa: MesaOp, ajustes: { amarillo_min: number; rojo_min: number }, ahora: number): { color: Estatus; minutos: number } | null {
  if (mesa.estado === 'libre') return null;
  const minutos = minutosDesde(mesa.ultima_accion_en ?? mesa.abierta_en, ahora);
  if (minutos === null) return null;
  return { color: minutos >= ajustes.rojo_min ? 'rojo' : minutos >= ajustes.amarillo_min ? 'amarillo' : 'verde', minutos };
}

/** El recordatorio de AC-30.7: unos 30 min sin acciones, hasta que alguien toque «todo bien» (cuenta como acción). */
export const hayRecordatorio = (estatus: { minutos: number } | null, ajustes: { recordatorio_min: number }) =>
  estatus !== null && estatus.minutos >= ajustes.recordatorio_min;

/** La comanda cuyo tiempo corre: la abierta más reciente de la sesión (AC-28.1) y, sin ninguna, la atendida más reciente. */
export function comandaEnCurso(mesa: MesaOp, comandas?: readonly ComandaOp[] | null): ResumenComanda | null {
  const { abierta, atendida } = pendientesDe(mesa, comandas);
  return abierta ?? atendida;
}

/** Minutos enteros desde `desde` (nunca negativos: el reloj del teléfono puede ir atrasado). */
export function minutosDesde(desde: string | null | undefined, ahora: number): number | null {
  if (!desde) return null;
  const t = Date.parse(desde);
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.floor((ahora - t) / 60_000));
}

export function textoMinutos(min: number | null): string {
  if (min === null) return '';
  if (min < 1) return 'Hace menos de 1 min';
  if (min < 60) return `Hace ${min} min`;
  return `Hace ${Math.floor(min / 60)} h ${min % 60} min`;
}


/**
 * Lo que falta por servir: las comandas abiertas y atendidas de las sesiones vivas, la que lleva más tiempo primero
 * (AC-50.31). Una de la gente que ya se fue (la lectura de las comandas puede ir atrasada respecto a la de las mesas) no
 * cuenta, como en la tarjeta de su mesa.
 */
export function pedidosPorServir(mesas: readonly MesaOp[], comandas: readonly ComandaOp[]): ComandaOp[] {
  return comandas
    .filter((c) => (c.estado === 'abierta' || c.estado === 'atendida') && mesas.some((m) => m.id === c.mesa_id && m.sesion_id === c.sesion_id))
    .sort((a, b) => Date.parse(a.creada_en) - Date.parse(b.creada_en) || a.mesa_numero - b.mesa_numero || a.secuencia - b.secuencia);
}

/** «3 personas · 41 min» y, pasada la hora, «1 h 5 min» (AC-50.34): quiénes hay y cuánto llevan desde que se sentó la primera. */
export function rotuloDeLaGente(personas: number, minutos: number | null): string {
  const quienes = `${personas}\u00a0${personas === 1 ? 'persona' : 'personas'}`;
  if (minutos === null) return quienes;
  const lleva = minutos < 60 ? `${minutos}\u00a0min` : `${Math.floor(minutos / 60)}\u00a0h\u00a0${minutos % 60}\u00a0min`;
  return `${quienes}\u00a0· ${lleva}`;
}
