import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { leerMarca, quitarEsteTelefono, recordarPorQuitar } from '../../avisos/esteTelefono';
import { puedeAvisar } from '../../avisos/navegador';
import { crearServicioAvisos } from '../../avisos/servicio';
import { crearCliente, type ClienteHttp } from '../../compartido/http';
import { borrarAlmacenDelPanel, marcarEntrada, olvidarAltaAMedias, olvidarTerminosVistos } from '../almacen';
import { olvidarLoQueEstaEnDuda } from '../gestion/memoriaDeAjustes';
import { intentosDe, olvidarIntentos } from '../gestion/intentos';
import {
  crearProveedorFirebase,
  ErrorAcceso,
  leerConfiguracion,
  mensajeDeAcceso,
  TOPE_CARGA_MS,
  type ProveedorAcceso,
  type UsuarioAcceso,
} from './proveedor';

/** Pruebas y otras áreas pueden entregar su propio proveedor (el SDK simulado). */
export type FabricaProveedor = () => Promise<ProveedorAcceso>;

export type EstadoSesion =
  | { tipo: 'cargando' }
  | { tipo: 'sin-configurar' }
  | { tipo: 'sin-sesion' }
  | { tipo: 'con-sesion'; usuario: UsuarioAcceso };

export interface ContextoSesion {
  estado: EstadoSesion;
  /** Último error de acceso (cancelado, enlace vencido…) para mostrarlo en la pantalla de acceso. */
  error: ErrorAcceso | null;
  /** Hubo un 401 que no se pudo renovar: la pantalla de acceso lo explica una vez. */
  expirada: boolean;
  /**
   * El SDK no cargó (red móvil mala) o Firebase tardó más del tope: no hay proveedor con el que
   * entrar. Los botones de acceso se bloquean y `reintentarCarga` vuelve a pedirlo.
   */
  fallaCarga: boolean;
  reintentarCarga(): void;
  /** El botón de Google ya se puede tocar. Mientras no, espera, y el correo ya sirve. */
  googleListo: boolean;
  /** Google falló o no contestó a tiempo: su botón se suelta igual, y la pantalla ofrece el enlace (`GOOGLE_TARDA`). */
  googleTarda: boolean;
  /** Cliente HTTP con `Authorization: Bearer` y manejo de 401. */
  api: ClienteHttp;
  proveedor: ProveedorAcceso | null;
  entrarConGoogle(): Promise<void>;
  enviarEnlace(correo: string, vuelta?: string): Promise<void>;
  completarEnlace(url: string, correo: string): Promise<void>;
  /** Volver a autenticarse con la misma cuenta. Lanzan `ErrorAcceso`; la sesión sigue en pie (AC-44.3). */
  entrarOtraVezConGoogle(): Promise<void>;
  completarEnlaceOtraVez(url: string): Promise<void>;
  salir(): Promise<void>;
  /** «Salir» en camino. */
  saliendo: boolean;
  /** Se salió y este teléfono quizá sigue recibiendo avisos. */
  avisosSinQuitar: boolean;
  reintentarQuitarAvisos(): Promise<void>;
  limpiarError(): void;
}

const Contexto = createContext<ContextoSesion | null>(null);

export function useSesion(): ContextoSesion {
  const contexto = useContext(Contexto);
  if (!contexto) throw new Error('useSesion debe usarse dentro de <SesionProvider>');
  return contexto;
}

const porDefecto: FabricaProveedor = () => {
  const config = leerConfiguracion();
  if (!config) return Promise.reject(new ErrorAcceso('sin-configurar', 'sin configuración'));
  return crearProveedorFirebase(config);
};

export function SesionProvider({
  children,
  fabrica = porDefecto,
}: {
  children: ReactNode;
  fabrica?: FabricaProveedor;
}) {
  const [estado, setEstado] = useState<EstadoSesion>({ tipo: 'cargando' });
  const [error, setError] = useState<ErrorAcceso | null>(null);
  const [expirada, setExpirada] = useState(false);
  const [proveedor, setProveedor] = useState<ProveedorAcceso | null>(null);
  const [fallaCarga, setFallaCarga] = useState(false);
  const [google, setGoogle] = useState<'preparando' | 'listo' | 'tarda'>('preparando');
  const [intento, setIntento] = useState(0);
  // El ID token propio vive sólo aquí, en memoria: nuestro código jamás lo escribe en el
  // almacenamiento. (El SDK de Firebase sí guarda su sesión —con el refresh token— en IndexedDB
  // para sobrevivir a una recarga; ver 04 §11, fila T-1.10.)
  const token = useRef<string | null>(null);
  const proveedorRef = useRef<ProveedorAcceso | null>(null);
  // ¿Hay una sesión que cerrar? Un 401 en vuelo que llega después de cerrar no la «expira».
  const activa = useRef(false);
  // Cuál sesión: cambia al cerrarse o al entrar otra persona, no al renovar su token.
  const sesion = useRef(0);
  const quien = useRef<string | null>(null);
  // La última cuenta que entró; a diferencia de `quien`, no se olvida al quedarse sin sesión.
  const ultimaCuenta = useRef<string | null>(null);

  useEffect(() => {
    let vivo = true;
    let baja: (() => void) | undefined;
    let temporizador: ReturnType<typeof setTimeout> | undefined;
    let emitido = false;
    let googlePedido = false;
    setEstado({ tipo: 'cargando' });
    setFallaCarga(false);
    setGoogle('preparando');
    /** Con la sesión ya leída, nunca antes: el panel no espera a Google (T-4.42). */
    const prepararGoogle = (p: ProveedorAcceso) => {
      if (googlePedido) return;
      googlePedido = true;
      if (!p.prepararGoogle) return setGoogle('listo');
      void p.prepararGoogle().then((listo) => vivo && setGoogle(listo ? 'listo' : 'tarda'));
    };
    fabrica().then(
      (p) => {
        if (!vivo) return;
        proveedorRef.current = p;
        setProveedor(p);
        temporizador = setTimeout(() => {
          if (!vivo || emitido) return;
          emitido = true;
          setFallaCarga(true);
          setError(new ErrorAcceso('sin-red', mensajeDeAcceso('sin-red')));
          setEstado((actual) => (actual.tipo === 'cargando' ? { tipo: 'sin-sesion' } : actual));
        }, TOPE_CARGA_MS);
        baja = p.suscribir(
          (usuario, nuevoToken) => {
            emitido = true;
            clearTimeout(temporizador);
            token.current = nuevoToken;
            activa.current = usuario !== null;
            if (usuario === null || (quien.current !== null && usuario.correo !== quien.current)) sesion.current += 1;
            quien.current = usuario?.correo ?? null;
            setFallaCarga(false);
            if (usuario) {
              if (ultimaCuenta.current !== null && usuario.correo !== ultimaCuenta.current) {
                olvidarLoQueEstaEnDuda();
                olvidarAltaAMedias();
                olvidarTerminosVistos();
              }
              intentosDe(usuario.correo); // también si la página se recargó y `ultimaCuenta` empezó de cero
              ultimaCuenta.current = usuario.correo;
              marcarEntrada();
              // Entrar limpia los avisos viejos («Tu sesión terminó», «Cancelaste el acceso»).
              setExpirada(false);
              setError(null);
              // Lo que quedó sin quitar era de antes de entrar: quien entra lo revisa y, si sigue así, lo dice su panel.
              setAvisosSinQuitar(false);
            } else {
              olvidarTerminosVistos(); // también si la sesión se cerró en otra pestaña
            }
            setEstado(usuario ? { tipo: 'con-sesion', usuario } : { tipo: 'sin-sesion' });
            prepararGoogle(p);
          },
          (e) => {
            emitido = true;
            clearTimeout(temporizador);
            setError(e);
            setEstado((actual) => (actual.tipo === 'cargando' ? { tipo: 'sin-sesion' } : actual));
            // Quizá no llegue otro aviso (sesión guardada, token vencido y mala red): sin esto su botón esperaría siempre.
            prepararGoogle(p);
          },
        );
      },
      (e: unknown) => {
        if (!vivo) return;
        proveedorRef.current = null;
        setProveedor(null);
        if (e instanceof ErrorAcceso && e.codigo === 'sin-configurar') {
          setEstado({ tipo: 'sin-configurar' });
        } else {
          // El trozo del SDK no llegó: sin proveedor no se puede entrar, y la pantalla lo dice.
          setFallaCarga(true);
          setError(new ErrorAcceso('sin-red', mensajeDeAcceso('sin-red')));
          setEstado({ tipo: 'sin-sesion' });
        }
      },
    );
    return () => {
      vivo = false;
      clearTimeout(temporizador);
      baja?.();
    };
  }, [fabrica, intento]);

  const reintentarCarga = useCallback(() => {
    setError(null);
    setIntento((n) => n + 1);
  }, []);

  /** El token de entrar otra vez sólo se guarda si sigue la sesión que lo pidió. */
  const guardarDeNuevo = useCallback(async (pedir: () => Promise<string>) => {
    const era = sesion.current;
    const nuevo = await pedir(); // `pedir` corre ya, sin `await` delante
    if (!activa.current || sesion.current !== era) throw new ErrorAcceso('otro', mensajeDeAcceso('otro'));
    token.current = nuevo;
  }, []);

  const api = useMemo(
    () =>
      crearCliente({
        token: () => token.current,
        renovar: async () => {
          // Si `renovar` lanza (red caída) la sesión se conserva: el cliente falla con SIN_RED.
          const fresco = (await proveedorRef.current?.renovar()) ?? null;
          if (fresco) token.current = fresco;
          return fresco;
        },
        alNoAutorizado: () => {
          // 401 tras renovar (o sin usuario): la sesión no vale. Se cierra y `onIdTokenChanged(null)`
          // manda a /admin/acceso con el aviso. Si ya no había sesión (cierre voluntario), se ignora.
          if (!activa.current) return;
          activa.current = false;
          token.current = null;
          setExpirada(true);
          (proveedorRef.current?.salir() ?? Promise.resolve()).catch(() => {
            setEstado({ tipo: 'sin-sesion' });
          });
        },
      }),
    [],
  );

  const [saliendo, setSaliendo] = useState(false);
  const saliendoYa = useRef(false);
  const [avisosSinQuitar, setAvisosSinQuitar] = useState(() => leerMarca()?.porQuitar === true);
  /** Sin sesión sólo se puede dar de baja el navegador, y con eso basta. */
  const reintentarQuitarAvisos = useCallback(async () => {
    setAvisosSinQuitar(!(await quitarEsteTelefono(null)));
  }, []);

  /** Cierre voluntario: limpia todo lo de la cuenta y los avisos. Nunca rechaza. */
  const salir = useCallback(async () => {
    if (saliendoYa.current) return;
    saliendoYa.current = true;
    setSaliendo(true);
    activa.current = false;
    // Con el token todavía puesto: este teléfono deja de recibir antes de cerrar la sesión (AC-45.21). No rechaza.
    if (puedeAvisar()) {
      const quitado = await quitarEsteTelefono(crearServicioAvisos(api));
      if (!quitado) await recordarPorQuitar(quien.current ?? '').catch(() => undefined);
      setAvisosSinQuitar(!quitado);
    }
    token.current = null;
    borrarAlmacenDelPanel();
    olvidarLoQueEstaEnDuda();
    olvidarIntentos();
    setExpirada(false);
    setError(null);
    try {
      await proveedorRef.current?.salir();
    } catch {
      // `signOut` falló (IndexedDB bloqueado): la sesión sigue en pie, que vuelva a intentarlo.
      activa.current = true;
    } finally {
      saliendoYa.current = false;
      setSaliendo(false);
    }
  }, [api]);

  const sinProveedor = () => new ErrorAcceso('sin-red', mensajeDeAcceso('sin-red'));

  const valor = useMemo<ContextoSesion>(
    () => ({
      estado,
      error,
      expirada,
      api,
      proveedor,
      fallaCarga,
      reintentarCarga,
      googleListo: google !== 'preparando',
      googleTarda: google === 'tarda',
      limpiarError: () => setError(null),
      salir,
      saliendo,
      avisosSinQuitar,
      reintentarQuitarAvisos,
      entrarConGoogle: async () => {
        setError(null);
        try {
          if (!proveedorRef.current) throw sinProveedor();
          await proveedorRef.current.entrarConGoogle();
        } catch (e) {
          setError(e as ErrorAcceso);
        }
      },
      enviarEnlace: async (correo, vuelta) => {
        setError(null);
        if (!proveedorRef.current) throw sinProveedor();
        await proveedorRef.current.enviarEnlace(correo, ...(vuelta ? [vuelta] : []));
      },
      entrarOtraVezConGoogle: async () => {
        // Sin ningún `await` antes de pedirlo: la ventana de Google sólo abre dentro del toque.
        const p = proveedorRef.current;
        if (!p) throw sinProveedor();
        await guardarDeNuevo(() => p.entrarOtraVezConGoogle());
      },
      completarEnlaceOtraVez: async (url) => {
        const p = proveedorRef.current;
        if (!p) throw sinProveedor();
        await guardarDeNuevo(() => p.completarEnlaceOtraVez(url));
      },
      completarEnlace: async (url, correo) => {
        setError(null);
        if (!proveedorRef.current) throw sinProveedor();
        await proveedorRef.current.completarEnlace(url, correo);
      },
    }),
    [estado, error, expirada, fallaCarga, reintentarCarga, google, api, proveedor, salir, saliendo, avisosSinQuitar, reintentarQuitarAvisos],
  );

  return <Contexto.Provider value={valor}>{children}</Contexto.Provider>;
}
