// Cómo está este teléfono para quien tiene la sesión (AC-45.21 y AC-45.24), y el aviso que se tocó y todavía no se ha
// podido abrir (AC-45.20). Se revisa al entrar cada cuenta y al volver a la pestaña: si entró otra persona, aquí es donde
// el teléfono deja de recibir lo de la anterior.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

import { revisarEsteTelefono, type ComoEsta } from '../../avisos/esteTelefono';
import { esAbrirEnElPanel, type AbrirEnElPanel } from '../../avisos/mensajes';
import { crearServicioAvisos, crearServicioSinSesion } from '../../avisos/servicio';
import { useSesion } from '../acceso/Sesion';

/** Cuánto se guarda un toque mientras no hay sesión o lista con qué abrirlo [supuesto]. */
export const PARA_ABRIR_EL_TOQUE_MS = 5 * 60_000;

/** El toque de un aviso, tal como lo mandó el worker. */
export interface Toque extends AbrirEnElPanel {
  /** Pasado esto ya no se abre. */
  vence: number;
  /** La última cuenta que había entrado cuando se tocó: con otra no vale. */
  de: string | null;
}

export interface ContextoEsteTelefono {
  /** `null` mientras se revisa. */
  como: ComoEsta | null;
  revisar(): Promise<void>;
  toque: Toque | null;
  olvidarToque(): void;
}

const Contexto = createContext<ContextoEsteTelefono>({ como: null, revisar: () => Promise.resolve(), toque: null, olvidarToque: () => undefined });

export const useEsteTelefono = () => useContext(Contexto);
/** Para las pruebas de las pantallas que leen cómo está este teléfono. */
export const ContextoEsteTelefonoParaPruebas = Contexto;

export function EsteTelefonoProvider({ children }: { children: ReactNode }) {
  const { estado, api } = useSesion();
  const correo = estado.tipo === 'con-sesion' ? (estado.usuario.correo ?? '') : null;
  const [como, setComo] = useState<ComoEsta | null>(null);
  const [toque, setToque] = useState<Toque | null>(null);
  const turno = useRef(0);
  const ultimaCuenta = useRef<string | null>(null);

  const revisar = useCallback(async () => {
    if (correo === null) return;
    const mio = ++turno.current;
    const nuevo = await revisarEsteTelefono(correo, crearServicioAvisos(api), crearServicioSinSesion(api));
    // Sin poder preguntar no se cambia lo que ya se decía. Lo demás es un objeto nuevo: cada respuesta se nota.
    if (mio === turno.current) setComo((antes) => (nuevo.estado === 'sin-saber' && antes ? antes : { ...nuevo }));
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

  // Por encima de las rutas: la ventana abierta puede estar en el acceso, sin armazón que escuche.
  useEffect(() => {
    const workers = navigator.serviceWorker;
    if (!workers) return;
    const alMensaje = (evento: MessageEvent) => {
      if (esAbrirEnElPanel(evento.data)) setToque({ ...evento.data, vence: Date.now() + PARA_ABRIR_EL_TOQUE_MS, de: ultimaCuenta.current });
    };
    workers.addEventListener('message', alMensaje);
    workers.startMessages?.();
    return () => workers.removeEventListener('message', alMensaje);
  }, []);

  const deOtraCuenta = toque !== null && toque.de !== null && correo !== null && toque.de !== correo;
  useEffect(() => {
    if (correo !== null) ultimaCuenta.current = correo;
    if (deOtraCuenta) setToque(null);
  }, [correo, deOtraCuenta]);
  const olvidarToque = useCallback(() => setToque(null), []);

  return <Contexto.Provider value={{ como, revisar, toque: deOtraCuenta ? null : toque, olvidarToque }}>{children}</Contexto.Provider>;
}
