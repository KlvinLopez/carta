import type { ErrorApi } from '../../compartido/http';
import { tipoDeError } from '../gestion/mensajes';
import type { Aclara, Duda } from '../gestion/useCrearUnaVez';
import { TOPES_MESAS, type Mesa } from './servicio';

/** Las mesas que se piden de una vez, en el asistente y en Mesas (T-4.134). */
export interface PedidoDeMesas {
  cantidad: number;
  capacidad: number;
}

/** El mismo en las dos pantallas: lo que quedó en duda en el asistente se comprueba en Mesas. */
export const lugarDeMesas = (rid: string) => `mesas/${rid}`;

const entre = (n: unknown, tope: number): n is number => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= tope;

export function recuperarPedido(datos: unknown): PedidoDeMesas | null {
  const { cantidad, capacidad } = (datos ?? {}) as Partial<Record<keyof PedidoDeMesas, unknown>>;
  return entre(cantidad, TOPES_MESAS.porLlamada) && entre(capacidad, TOPES_MESAS.capacidad) ? { cantidad, capacidad } : null;
}

/** Los que contesta el servidor después de buscar el intento (`mesas.dar_de_alta`). Que no quepan 100 no dice nada de las 3 de antes. */
export const aclaraLasMesas = (error: ErrorApi): Aclara =>
  error.codigo === 'CONFLICTO' || tipoDeError(error) === 'limite_de_mesas' ? 'lo_mismo' : 'nada';

/** Las creadas, como están ahora; `null` si falta alguna: la lista no es de fiar. */
export function lasDe(todas: Mesa[], ids: string[]): Mesa[] | null {
  const suyas = todas.filter((m) => ids.includes(m.id));
  return ids.length > 0 && suyas.length === ids.length ? suyas : null;
}

export const mismoPedido = (a: PedidoDeMesas | null | undefined, b: PedidoDeMesas) =>
  a != null && a.cantidad === b.cantidad && a.capacidad === b.capacidad;

const mesas = (n: number) => (n === 1 ? '1 mesa' : `${n} mesas`);
const lasQuePediste = (datos: unknown, antes = '') => {
  const n = recuperarPedido(datos)?.cantidad;
  return n === 1 ? `la mesa que pediste${antes}` : `las ${n ? mesas(n) : 'mesas'} que pediste${antes}`;
};

/** `boton`, el que lo averigua si lo de ahora ya no es lo que se pidió; sin él, «Comprobar». */
export function textoDeDuda(duda: Duda<PedidoDeMesas>, boton?: string): string {
  const n = duda.pedido?.cantidad ?? 0;
  const una = n === 1;
  if (duda.sola && !boton) {
    return `No nos llegó la respuesta y no sabemos si ${una ? 'tu mesa quedó creada' : `tus ${n} mesas quedaron creadas`}. Lo seguimos comprobando; no se crean de más.`;
  }
  const como = boton ? `Al tocar «${boton}» lo comprobamos` : 'Revisa tu conexión y toca «Comprobar»';
  return `Pediste ${n ? mesas(n) : 'unas mesas'} y no sabemos si ${una ? 'quedó creada' : 'quedaron creadas'}. ${como}: si ya ${una ? 'está' : 'están'}, no se crean otras.`;
}

export function yaEstaban(creadas: Mesa[]): string {
  return creadas.length === 1
    ? 'La mesa que pediste antes ya estaba creada, así que no creamos otra.'
    : `Las ${mesas(creadas.length)} que pediste antes ya estaban creadas, así que no creamos otras.`;
}

/** La duda se quitó sin que contestaran a esta pantalla (`Opciones.alQuitarLaDuda`). */
export function sinLaDuda(porque: 'no_quedo' | 'caduco', datos: unknown): string {
  const una = recuperarPedido(datos)?.cantidad === 1;
  if (porque === 'no_quedo') {
    const cuales = lasQuePediste(datos, ' antes');
    return `${cuales[0]!.toUpperCase()}${cuales.slice(1)} no se ${una ? 'creó. Puedes pedirla' : 'crearon. Puedes pedirlas'} otra vez.`;
  }
  return `Pasó demasiado tiempo y ya no podemos comprobar si ${lasQuePediste(datos)} ${una ? 'quedó creada. Búscala' : 'quedaron creadas. Búscalas'} en Mesas antes de pedir${una ? 'la' : 'las'} otra vez.`;
}

export const yaQuedaron = (creadas: Mesa[]) => (creadas.length === 1 ? 'Listo: tu mesa quedó creada.' : `Listo: tus ${mesas(creadas.length)} quedaron creadas.`);
