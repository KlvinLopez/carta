import { useEffect, useRef } from 'react';

import { CLAVE_DEL_ESPEJO, type Espejo, type HuellaInvitado } from './espejo';

/**
 * AC-34.7: otra pestaña guardó otra mesa que la que ésta enseña, así que la cookie, que es una para todas, ya es de aquélla. Se
 * sabe al momento con ésta a la vista y, si no, al volver a ella; con la página oculta no se hace nada. `null`: no hay mesa a la
 * vista.
 */
export function useOtraPestana(seVe: string | null, espejo: Espejo, alGuardarOtra: (guardada: HuellaInvitado) => void) {
  const ultima = useRef(alGuardarOtra);
  ultima.current = alGuardarOtra;
  useEffect(() => {
    if (seVe === null) return;
    const mirar = () => {
      if (document.visibilityState === 'hidden') return;
      const guardada = espejo.leer();
      if (guardada !== null && guardada.sesion !== seVe) ultima.current(guardada);
    };
    const alGuardar = (e: StorageEvent) => {
      if (e.key === CLAVE_DEL_ESPEJO) mirar();
    };
    document.addEventListener('visibilitychange', mirar);
    window.addEventListener('pageshow', mirar);
    window.addEventListener('storage', alGuardar);
    return () => {
      document.removeEventListener('visibilitychange', mirar);
      window.removeEventListener('pageshow', mirar);
      window.removeEventListener('storage', alGuardar);
    };
  }, [seVe, espejo]);
}
