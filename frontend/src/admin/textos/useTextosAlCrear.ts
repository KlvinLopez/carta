import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { useTextosDelPanel, type TextosDelDueno } from './textosDelPanel';

/** Cuánto se esperan los textos al crear un restaurante antes de seguir sin ellos [supuesto]. */
export const ESPERA_TEXTOS_MS = 3_000;
/** El clic de un dedo llega un poco después de levantarlo. */
const TRAS_LEVANTAR_MS = 100;

/**
 * Los textos que se enseñan al crear un restaurante; `null` es «Continuar», sin aceptar nada (AC-49.18). Nada se detiene
 * por ellos: si no llegan en `ESPERA_TEXTOS_MS`, o llegan mal, se sigue sin ellos y ya no aparecen.
 *
 * Lo que se ve no cambia con el dedo apretado ni mientras se está creando: lo que se tocó es lo que se manda.
 */
export function useTextosAlCrear(enviando: boolean) {
  const fuente = useTextosDelPanel();
  const [textos, setTextos] = useState<TextosDelDueno | null>(() => {
    const estado = fuente.leer();
    return estado.tipo === 'publicados' ? estado.textos : null;
  });
  const llegaron = useRef(textos);
  const dedo = useRef(false);
  const creando = useRef(enviando);
  creando.current = enviando;

  const ensenar = useCallback(() => {
    if (!dedo.current && !creando.current) setTextos(llegaron.current);
  }, []);

  useEffect(() => {
    const recibir = () => {
      const estado = fuente.leer();
      if (estado.tipo === 'no_se_sabe') return;
      llegaron.current = estado.tipo === 'publicados' ? estado.textos : null;
      ensenar();
    };
    const dejarDeOir = fuente.suscribir(recibir);
    const reloj = setTimeout(dejarDeOir, ESPERA_TEXTOS_MS);
    fuente.pedir();
    recibir(); // lo que haya llegado entre pintar y suscribirse
    return () => {
      clearTimeout(reloj);
      dejarDeOir();
    };
  }, [fuente, ensenar]);

  useEffect(() => {
    let reloj: ReturnType<typeof setTimeout> | undefined;
    const apretar = () => {
      clearTimeout(reloj);
      dedo.current = true;
    };
    const levantar = () => {
      reloj = setTimeout(() => {
        dedo.current = false;
        ensenar();
      }, TRAS_LEVANTAR_MS);
    };
    window.addEventListener('pointerdown', apretar, true);
    window.addEventListener('pointerup', levantar, true);
    window.addEventListener('pointercancel', levantar, true);
    return () => {
      clearTimeout(reloj);
      window.removeEventListener('pointerdown', apretar, true);
      window.removeEventListener('pointerup', levantar, true);
      window.removeEventListener('pointercancel', levantar, true);
    };
  }, [ensenar]);

  // Llegaron mientras se creaba y no se creó. Al pintar, no después: que no se vean un instante los de antes.
  useLayoutEffect(() => {
    if (!enviando) ensenar();
  }, [enviando, ensenar]);

  /** Tras un 409: deja en pantalla los de la versión `vigente` y dice si se pudo. Si no, se sigue sin aceptar nada. */
  const traerLosDeAhora = useCallback(
    async (vigente: unknown): Promise<boolean> => {
      const control = new AbortController();
      const reloj = setTimeout(() => control.abort(), ESPERA_TEXTOS_MS);
      let nuevos: TextosDelDueno | null = null;
      try {
        nuevos = await fuente.traerLosDeAhora(control.signal);
      } catch {
        // sin ellos se sigue con «Continuar»
      }
      clearTimeout(reloj);
      llegaron.current = nuevos?.version === vigente ? nuevos : null;
      ensenar(); // si el 409 llegó repitiendo solo, el botón pudo no pasar por «ocupado»
      return llegaron.current !== null;
    },
    [fuente, ensenar],
  );

  return { textos, traerLosDeAhora };
}
