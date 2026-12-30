// «Salir» (T-4.71, AC-45.32). Si Carta no lo oye, la cookie sigue viva y para el servidor la persona sigue en su turno:
// le seguiría avisando hasta 12 h. Por eso se apunta antes de mandarlo y se repite solo hasta que Carta conteste: al
// cargar, al volver la red, al volver la pestaña y por tiempo mientras la página se ve. **Se olvida en cuanto entra
// alguien**, también la misma persona: repetirlo después cerraría su sesión nueva. La suscripción del aparato no se toca:
// quien entre después recibe sin activar otra vez. Tampoco se limpia la bandeja: la comanda olvidada que siga ahí lleva,
// tras el PIN, a su mesa (AC-45.34), y quitarla sería perderla.
//
// **Es el único sitio que manda «Salir».** Uno solo va en camino a la vez y «Entrar» lo espera, también al primero: su
// respuesta borraría la cookie de quien acaba de entrar.
import { useCallback, useEffect, useRef, useState } from 'react';

import { ErrorApi } from '../compartido/http';
import type { ServicioOp } from './servicio';
import { sinRespuesta } from './textos';

const CLAVE = 'carta:salida:v1';
/** Lo que dura una sesión del personal: pasado, Carta ya no le avisa a nadie y no hay nada que repetir. */
export const VIDA_DE_UNA_SESION_MS = 12 * 3600_000;
/** Lo que se le perdona a un reloj que se corrigió hacia atrás después de apuntarlo [supuesto]. */
export const TOLERANCIA_DEL_RELOJ_MS = 5 * 60_000;
/** Lo que se espera cada intento. */
export const PLAZO_DEL_INTENTO_MS = 8000;
/** Con la página a la vista se repite solo: a los 30 s, doblando hasta 5 min [supuesto]. */
export const PRIMERA_REPETICION_MS = 30_000;
export const REPETICION_MAXIMA_MS = 5 * 60_000;
export const FALTA_AVISAR_QUE_SALISTE = 'Falta avisar a Carta que saliste. Se manda solo.';

/** Con esto no contestó: sin red, un 5xx, o que lo intente después. Un 401 o un 403 del aparato ya son una respuesta. */
export const faltaPorAvisar = (error: unknown): boolean => sinRespuesta(error) || (error instanceof ErrorApi && (error.estado === 408 || error.estado === 429));

function apuntar() {
  try {
    localStorage.setItem(CLAVE, String(Date.now() + VIDA_DE_UNA_SESION_MS));
  } catch {
    // Sin almacenamiento no se puede recordar: se manda una vez y la sesión vence sola a las 12 h.
  }
}

function olvidar() {
  try {
    localStorage.removeItem(CLAVE);
  } catch {
    // Sin almacenamiento no se apuntó nada.
  }
}

export function hayPendiente(ahora: number = Date.now()): boolean {
  try {
    const guardado = localStorage.getItem(CLAVE);
    if (guardado === null) return false;
    const vence = Number(guardado);
    // Caducado, ilegible o más lejos que una sesión (un reloj movido): ya no hay a quién avisar.
    if (vence > ahora && vence <= ahora + VIDA_DE_UNA_SESION_MS + TOLERANCIA_DEL_RELOJ_MS) return true;
    localStorage.removeItem(CLAVE);
  } catch {
    // Sin almacenamiento no hay nada pendiente que leer.
  }
  return false;
}

export function useSalidaPendiente(servicio: Pick<ServicioOp, 'salir'>) {
  /** Intentos seguidos sin respuesta de lo que está apuntado: con alguno se dice y se repite por tiempo. */
  const [fallos, setFallos] = useState(0);
  const [vuelta, setVuelta] = useState(0);
  const enCamino = useRef<Promise<void> | null>(null);
  const entrando = useRef(false);

  const darPorHecho = useCallback(() => {
    olvidar();
    setFallos(0);
  }, []);

  const mandar = useCallback(() => {
    if (enCamino.current) return;
    const control = new AbortController();
    const reloj = setTimeout(() => control.abort(), PLAZO_DEL_INTENTO_MS);
    enCamino.current = servicio
      .salir(control.signal)
      .then(darPorHecho, (error: unknown) => {
        if (!faltaPorAvisar(error)) darPorHecho();
        // Sin nada apuntado (no hay almacenamiento) no se repetirá, así que tampoco se promete.
        else if (hayPendiente()) setFallos((n) => n + 1);
      })
      .finally(() => {
        clearTimeout(reloj);
        enCamino.current = null;
      });
  }, [servicio, darPorHecho]);

  const repetir = useCallback(() => {
    if (entrando.current) return;
    // Otra pestaña pudo darlo por hecho o alguien pudo entrar en ella: manda lo guardado.
    if (!hayPendiente()) return setFallos(0);
    mandar();
  }, [mandar]);

  useEffect(() => {
    repetir();
    const alVolver = () => {
      if (!document.hidden) repetir();
    };
    window.addEventListener('online', repetir);
    document.addEventListener('visibilitychange', alVolver);
    return () => {
      window.removeEventListener('online', repetir);
      document.removeEventListener('visibilitychange', alVolver);
    };
  }, [repetir]);

  useEffect(() => {
    if (fallos === 0) return;
    let reloj: ReturnType<typeof setTimeout> | undefined;
    const programar = () => {
      clearTimeout(reloj);
      if (document.hidden) return;
      const espera = Math.min(PRIMERA_REPETICION_MS * 2 ** (fallos - 1), REPETICION_MAXIMA_MS);
      reloj = setTimeout(() => {
        repetir();
        // Se programa la siguiente aunque ésta no haya salido (había alguien tecleando su PIN).
        setVuelta((n) => n + 1);
      }, espera);
    };
    programar();
    document.addEventListener('visibilitychange', programar);
    return () => {
      clearTimeout(reloj);
      document.removeEventListener('visibilitychange', programar);
    };
  }, [fallos, vuelta, repetir]);

  /** Al tocar «Salir»: primero se apunta, para que cerrar la app con la petición en camino no lo pierda. */
  const salir = useCallback(() => {
    apuntar();
    mandar();
  }, [mandar]);

  /** Envuelve «Entrar»: espera al «Salir» que vaya en camino, no manda otro mientras tanto y, si entra, lo olvida. */
  const alEntrar = useCallback(
    async <T>(entrar: () => Promise<T>): Promise<T> => {
      entrando.current = true;
      try {
        await enCamino.current;
        const resultado = await entrar();
        darPorHecho();
        return resultado;
      } finally {
        entrando.current = false;
      }
    },
    [darPorHecho],
  );

  return { fallo: fallos > 0, salir, alEntrar };
}
