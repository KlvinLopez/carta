import type { components } from '../../compartido/api';

type Esquemas = components['schemas'];
export type Horario = Esquemas['Horario'];
export type Tramo = Esquemas['Tramo'];
export type HorarioRestaurante = Esquemas['HorarioRestaurante'];
export type HorarioCambios = Esquemas['HorarioCambios'];
export type DiaSemana = keyof Horario['dias'] & string;

/** Orden y nombre de los días (la semana empieza en lunes, como `DiaSemana` del servidor). */
export const DIAS: readonly { clave: DiaSemana; nombre: string }[] = [
  { clave: 'lun', nombre: 'Lunes' },
  { clave: 'mar', nombre: 'Martes' },
  { clave: 'mie', nombre: 'Miércoles' },
  { clave: 'jue', nombre: 'Jueves' },
  { clave: 'vie', nombre: 'Viernes' },
  { clave: 'sab', nombre: 'Sábado' },
  { clave: 'dom', nombre: 'Domingo' },
];

/** Tope del servidor por día (`MAX_TRAMOS_POR_DIA`); la v1 sólo edita el primero y conserva el resto. */
export const MAX_TRAMOS_POR_DIA = 4;
export const TRAMO_NUEVO: Tramo = { abre: '13:00', cierra: '23:00' };
export const ZONA_POR_DEFECTO = 'America/Mexico_City';

/**
 * Zonas de la lista corta del editor; la zona que ya tenga el restaurante se añade si no está. La frontera norte
 * sigue el horario de verano de EE. UU. y el resto del país no: medido con `zoneinfo`, el desfase respecto de UTC
 * (1 de julio y 13 de diciembre de 2026) es −6/−6 en Chihuahua, −6/−7 en Ciudad Juárez, −5/−6 en Ojinaga y
 * Matamoros y −6/−6 en la Ciudad de México.
 */
export const ZONAS: readonly { id: string; nombre: string }[] = [
  { id: 'America/Mexico_City', nombre: 'Centro de México (CDMX)' },
  { id: 'America/Cancun', nombre: 'Quintana Roo (Cancún)' },
  { id: 'America/Chihuahua', nombre: 'Chihuahua (resto del estado)' },
  { id: 'America/Ciudad_Juarez', nombre: 'Cd. Juárez (frontera)' },
  { id: 'America/Ojinaga', nombre: 'Ojinaga (frontera)' },
  { id: 'America/Matamoros', nombre: 'Frontera noreste (Reynosa)' },
  { id: 'America/Mazatlan', nombre: 'Pacífico (Mazatlán)' },
  { id: 'America/Hermosillo', nombre: 'Sonora (Hermosillo)' },
  { id: 'America/Tijuana', nombre: 'Baja California (Tijuana)' },
];

/** Un día en el editor: `abierto` es el interruptor; `extra` son los tramos que el editor no toca. */
export interface DiaEditable {
  abierto: boolean;
  abre: string;
  cierra: string;
  extra: Tramo[];
}

export interface BorradorHorario {
  /** `false` = sin horario: el QR admite siempre (AC-38.4). */
  conHorario: boolean;
  dias: Record<DiaSemana, DiaEditable>;
  zona: string;
}

export function borradorDe(r: HorarioRestaurante): BorradorHorario {
  const dias = {} as Record<DiaSemana, DiaEditable>;
  for (const { clave } of DIAS) {
    const [primero, ...extra] = r.horario?.dias[clave] ?? [];
    dias[clave] = primero
      ? { abierto: true, abre: primero.abre, cierra: primero.cierra, extra }
      : { abierto: false, abre: TRAMO_NUEVO.abre, cierra: TRAMO_NUEVO.cierra, extra: [] };
  }
  return { conHorario: r.horario !== null, dias, zona: r.zona_horaria };
}

/** El `Horario` que el servidor guarda: sólo los días abiertos, en orden de semana. */
function horarioDe(b: BorradorHorario): Horario {
  const dias: Horario['dias'] = {};
  for (const { clave } of DIAS) {
    const d = b.dias[clave];
    if (d.abierto) dias[clave] = [{ abre: d.abre, cierra: d.cierra }, ...d.extra];
  }
  return { version: 1, dias };
}

const normalizado = (h: Horario | null): string =>
  JSON.stringify(h === null ? null : DIAS.flatMap(({ clave }) => (h.dias[clave]?.length ? [[clave, h.dias[clave]]] : [])));

/**
 * `PATCH` parcial: sólo lo que cambió respecto de lo que el servidor tiene (`{}` si nada). Sólo horario y zona: el ajuste
 * «fuera de horario» ya no existe (T-4.26, tarjeta A15) y el servidor lo rechaza con 422. Lo que está en duda (se mandó
 * y no se sabe si quedó) va aunque se vea igual a lo guardado.
 */
export function cambiosDeHorario(original: HorarioRestaurante, b: BorradorHorario, enDuda: HorarioCambios = {}): HorarioCambios {
  const cambios: HorarioCambios = {};
  const nuevo = b.conHorario ? horarioDe(b) : null;
  if (normalizado(nuevo) !== normalizado(original.horario) || 'horario' in enDuda) cambios.horario = nuevo;
  if (b.zona !== original.zona_horaria || 'zona_horaria' in enDuda) cambios.zona_horaria = b.zona;
  return cambios;
}

/** Lo guardado con lo mandado encima: lo que se ve al volver a Ajustes con algo en duda. */
export const conLoMandado = (guardado: HorarioRestaurante, mandado: HorarioCambios): HorarioRestaurante => ({
  horario: 'horario' in mandado ? (mandado.horario ?? null) : guardado.horario,
  zona_horaria: mandado.zona_horaria ?? guardado.zona_horaria,
});

export const yaQuedoHorario = (guardado: HorarioRestaurante, mandado: HorarioCambios): boolean =>
  (!('horario' in mandado) || normalizado(mandado.horario ?? null) === normalizado(guardado.horario)) &&
  (!mandado.zona_horaria || mandado.zona_horaria === guardado.zona_horaria);

/** El horario de una respuesta, o `null` si no viene como debe. */
export function horarioLegible(h: HorarioRestaurante | null | undefined): HorarioRestaurante | null {
  const bien = h && typeof h.zona_horaria === 'string' && (h.horario === null || typeof h.horario?.dias === 'object');
  return bien ? h : null;
}

/** Errores por día antes de mandar nada: un tramo no puede abrir y cerrar a la misma hora. */
export function erroresDeHorario(b: BorradorHorario): Partial<Record<DiaSemana, string>> {
  const errores: Partial<Record<DiaSemana, string>> = {};
  if (!b.conHorario) return errores;
  const hora = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
  for (const { clave } of DIAS) {
    const d = b.dias[clave];
    if (!d.abierto) continue;
    if (!hora.test(d.abre) || !hora.test(d.cierra)) errores[clave] = 'Escribe la hora de apertura y la de cierre.';
    else if (d.abre === d.cierra) errores[clave] = 'La apertura y el cierre no pueden ser la misma hora.';
  }
  return errores;
}

/** Un cierre anterior a la apertura cierra en la madrugada siguiente (AC-38.5): se le dice a la persona. */
export const cierraDeMadrugada = (d: DiaEditable): boolean => {
  const hora = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
  return d.abierto && hora.test(d.abre) && hora.test(d.cierra) && d.cierra < d.abre;
};

/** Un horario activo necesita al menos un día abierto: sin ninguno el QR quedaría cerrado para siempre. */
export const sinDiaAbierto = (b: BorradorHorario): boolean => b.conHorario && !DIAS.some(({ clave }) => b.dias[clave].abierto);
export const AVISO_SIN_DIAS = 'Marca al menos un día abierto, o elige «Abierto siempre».';
