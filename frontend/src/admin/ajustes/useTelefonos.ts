import { useCallback, useEffect, useRef, useState } from 'react';

import type { MisTelefonos, ServicioAvisos } from '../../avisos/servicio';
import { ErrorApi } from '../../compartido/http';
import { conPlazo } from '../gestion/plazo';

export interface ListaDeTelefonos {
  datos: MisTelefonos | null;
  /** El servidor no tiene avisos (una versión de antes, o apagados): no se pinta nada. */
  oculta: boolean;
  /** La última lectura falló; `datos` es lo último que se supo. */
  sinLeer: boolean;
  releer(): Promise<MisTelefonos | null>;
}

/** Mis teléfonos. Se leen al entrar y al volver a la pestaña; sólo cuenta la última respuesta pedida. */
export function useTelefonos(servicio: ServicioAvisos): ListaDeTelefonos {
  const [datos, setDatos] = useState<MisTelefonos | null>(null);
  const [oculta, setOculta] = useState(false);
  const [sinLeer, setSinLeer] = useState(false);
  const turno = useRef(0);
  const vivo = useRef(true);

  const releer = useCallback(async () => {
    const mio = ++turno.current;
    const vigente = () => vivo.current && mio === turno.current;
    try {
      const nuevos = await conPlazo((signal) => servicio.misTelefonos(signal));
      if (!vigente() || !Array.isArray(nuevos?.telefonos)) return null;
      setDatos(nuevos);
      setOculta(false);
      setSinLeer(false);
      return nuevos;
    } catch (fallo) {
      if (!vigente()) return null;
      if (fallo instanceof ErrorApi && (fallo.estado === 404 || fallo.codigo === 'AVISOS_NO_DISPONIBLES')) setOculta(true);
      else setSinLeer(true);
      return null;
    }
  }, [servicio]);

  useEffect(() => {
    vivo.current = true;
    void releer();
    const alVolver = () => {
      if (document.visibilityState === 'visible') void releer();
    };
    document.addEventListener('visibilitychange', alVolver);
    window.addEventListener('online', alVolver);
    return () => {
      vivo.current = false;
      document.removeEventListener('visibilitychange', alVolver);
      window.removeEventListener('online', alVolver);
    };
  }, [releer]);

  return { datos, oculta, sinLeer, releer };
}
