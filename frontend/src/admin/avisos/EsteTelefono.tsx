// Cómo está este teléfono para quien tiene la sesión (AC-45.21 y AC-45.24). Se revisa al entrar cada cuenta y al volver a
// la pestaña: si entró otra persona, aquí es donde el teléfono deja de recibir lo de la anterior.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

import { revisarEsteTelefono, type ComoEsta } from '../../avisos/esteTelefono';
import { crearServicioAvisos, crearServicioSinSesion } from '../../avisos/servicio';
import { useSesion } from '../acceso/Sesion';

export interface ContextoEsteTelefono {
  /** `null` mientras se revisa. */
  como: ComoEsta | null;
  revisar(): Promise<void>;
}

const Contexto = createContext<ContextoEsteTelefono>({ como: null, revisar: () => Promise.resolve() });

export const useEsteTelefono = () => useContext(Contexto);
/** Para las pruebas de las pantallas que leen cómo está este teléfono. */
export const ContextoEsteTelefonoParaPruebas = Contexto;

export function EsteTelefonoProvider({ children }: { children: ReactNode }) {
  const { estado, api } = useSesion();
  const correo = estado.tipo === 'con-sesion' ? (estado.usuario.correo ?? '') : null;
  const [como, setComo] = useState<ComoEsta | null>(null);
  const turno = useRef(0);

  const revisar = useCallback(async () => {
    if (correo === null) return;
    const mio = ++turno.current;
    const nuevo = await revisarEsteTelefono(correo, crearServicioAvisos(api), crearServicioSinSesion(api));
    // Sin poder preguntar no se cambia lo que ya se decía.
    if (mio === turno.current) setComo((antes) => (nuevo.estado === 'sin-saber' && antes ? antes : nuevo));
  }, [correo, api]);

  useEffect(() => {
    setComo(null);
    void revisar();
    const alVolver = () => {
      if (document.visibilityState === 'visible') void revisar();
    };
    document.addEventListener('visibilitychange', alVolver);
    return () => {
      turno.current += 1;
      document.removeEventListener('visibilitychange', alVolver);
    };
  }, [revisar]);

  return <Contexto.Provider value={{ como, revisar }}>{children}</Contexto.Provider>;
}
