const MXN = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });

/** La cuenta viaja en centavos enteros (Spec 001 §7); aquí se pinta. */
export const pesosDeCentavos = (centavos: number): string => MXN.format(centavos / 100);
