import { useCallback, useEffect, useState } from 'react';

import { anotarTerminosVistos, leerTerminosVistos } from '../almacen';

/** Lo mismo que dice el 409 `TERMINOS_CAMBIADOS` (`app/services/aceptaciones.py`; los ata una prueba). */
export const TERMINOS_CAMBIARON = 'Los términos cambiaron. Lee los de ahora y toca otra vez.';

/**
 * La frase que pide aceptar no dice qué versión es: si los términos cambian entre que alguien los lee y toca, el botón es
 * idéntico y aceptaría unos que no leyó (AC-49.20). `pide` es la versión que se pide y `aLaVista`, si ya se la enseñan.
 * La primera que se tuvo delante se recuerda en la pestaña, también al recargar o al cambiar de restaurante; si se pide
 * otra, `cambiaron` hasta que se toque.
 */
export function useTerminosVistos(pide: number | null, aLaVista = true) {
  const [vistos, setVistos] = useState(leerTerminosVistos);
  const alTocar = useCallback((version: number) => {
    anotarTerminosVistos(version);
    setVistos(version);
  }, []);
  useEffect(() => {
    if (aLaVista && pide !== null && vistos === null) alTocar(pide);
  }, [aLaVista, pide, vistos, alTocar]);
  return { cambiaron: pide !== null && vistos !== null && pide !== vistos, alTocar };
}
