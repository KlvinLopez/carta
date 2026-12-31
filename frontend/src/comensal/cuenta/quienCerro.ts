import type { CuentaComensal } from './servicioCuenta';

/** La cerró alguien que no es esta persona (AC-29.19): se abre sola y dice que ya no se puede pedir. */
export const laCerroElPersonal = (cuenta: CuentaComensal): boolean => cuenta.cerrada?.por != null && cuenta.cerrada.por.tipo !== 'comensal';

export const quienCerro = (cuenta: CuentaComensal): string => {
  const por = cuenta.cerrada?.por;
  if (por && (por.tipo === 'personal' || por.tipo === 'operador') && por.nombre) return `${por.nombre} cerró tu cuenta.`;
  if (por?.tipo === 'comensal') return 'Cerraste tu cuenta.';
  return 'Tu cuenta está cerrada.';
};
