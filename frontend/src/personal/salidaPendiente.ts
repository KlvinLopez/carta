// «Salir» que Carta no llegó a oír (T-4.71, AC-45.32). La cookie sigue viva y para el servidor la persona sigue en su
// turno: le seguiría avisando hasta 12 h. Se apunta y se repite solo al volver la red, al volver la pestaña y al cargar,
// hasta que Carta conteste. **Se olvida en cuanto entra alguien**, también la misma persona: repetirlo después cerraría su
// sesión nueva. La suscripción del aparato no se toca: quien entre después recibe sin activar otra vez.
import { useCallback, useEffect, useRef, useState } from 'react';

import { ErrorApi } from '../compartido/http';
import type { ServicioOp } from './servicio';
import { sinRespuesta } from './textos';

const CLAVE = 'carta:salida:v1';
/** Lo que dura una sesión del personal: pasado, Carta ya no le avisa a nadie y no hay nada que repetir. */
export const VIDA_DE_UNA_SESION_MS = 12 * 3600_000;
/** Lo que se espera cada intento. «Entrar» espera a que acabe el que vaya en camino. */
export const PLAZO_DEL_INTENTO_MS = 8000;
export const FALTA_AVISAR_QUE_SALISTE = 'Falta avisar a Carta que saliste. Se manda solo cuando vuelva la red.';

/** Con esto no contestó: sin red, un 5xx, o que lo intente después. Un 401 o un 403 del aparato ya son una respuesta. */
export const faltaPorAvisar = (error: unknown): boolean => sinRespuesta(error) || (error instanceof ErrorApi && (error.estado === 408 || error.estado === 429));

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
    if (vence > ahora && vence <= ahora + VIDA_DE_UNA_SESION_MS) return true;
    localStorage.removeItem(CLAVE);
  } catch {
    // Sin almacenamiento no hay nada pendiente que leer.
  }
  return false;
}

export function useSalidaPendiente(servicio: Pick<ServicioOp, 'salir'>) {
  const [pendiente, setPendiente] = useState(hayPendiente);
  const enCamino = useRef<Promise<void> | null>(null);
  const entrando = useRef(false);

  const darPorHecho = useCallback(() => {
    olvidar();
    setPendiente(false);
  }, []);

  const repetir = useCallback(() => {
    if (entrando.current || enCamino.current) return;
    // Otra pestaña pudo darlo por hecho o alguien pudo entrar en ella: manda lo guardado.
    if (!hayPendiente()) return setPendiente(false);
    const control = new AbortController();
    const reloj = setTimeout(() => control.abort(), PLAZO_DEL_INTENTO_MS);
    enCamino.current = servicio
      .salir(control.signal)
      .then(darPorHecho, (error: unknown) => {
        if (!faltaPorAvisar(error)) darPorHecho();
      })
      .finally(() => {
        clearTimeout(reloj);
        enCamino.current = null;
      });
  }, [servicio, darPorHecho]);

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

  const anotar = useCallback(() => {
    try {
      localStorage.setItem(CLAVE, String(Date.now() + VIDA_DE_UNA_SESION_MS));
      setPendiente(true);
    } catch {
      // Sin almacenamiento no se puede recordar: la sesión vence sola a las 12 h.
    }
  }, []);

  /**
   * Envuelve «Entrar». Espera al «Salir» que vaya en camino, porque su respuesta borraría la cookie nueva; no manda otro
   * mientras tanto; y, si entra, lo olvida.
   */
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

  return { pendiente, anotar, alEntrar };
}
