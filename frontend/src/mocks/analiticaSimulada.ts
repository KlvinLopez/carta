import type { Analitica } from '../comensal/analitica/cola';

/**
 * La analítica que no manda nada, para las páginas de los guiones (`capturas-*`, `posicion-comensal`) y las pruebas. Los
 * guiones no pasan por `tsc`: la suya se toma de aquí, donde una función nueva de `Analitica` sin escribir no compila.
 */
export function analiticaSimulada(): Analitica {
  let cuenta = true;
  return {
    registrar: () => undefined,
    situar: () => undefined,
    vaciar: () => undefined,
    detener: () => undefined,
    seCuenta: () => cuenta,
    contar: (si) => {
      cuenta = si;
    },
    minutos: (vistos) => (cuenta ? vistos : undefined),
    conteo: () => undefined,
  };
}
