// Un navegador falso con lo que usan los avisos (worker, suscripción y permiso), para las pruebas: jsdom no trae nada.
import { vi, type Mock } from 'vitest';

import { AMBITO } from '../avisos/navegador';

export const DESTINO = 'https://push.ejemplo.test/abc';

export const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) Mobile/15E148',
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) Chrome/126.0 Mobile Safari/537.36',
  tablet: 'Mozilla/5.0 (Linux; Android 14; SM-X200) Chrome/126.0 Safari/537.36',
  computadora: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/126.0 Safari/537.36',
};

export interface Opciones {
  agente?: string;
  instalada?: boolean;
  permiso?: NotificationPermission;
  /** Lo que contesta la persona cuando se le pregunta. */
  respuesta?: NotificationPermission;
  /** Ya hay un worker de avisos con suscripción. */
  suscrito?: boolean;
  sinPush?: boolean;
  /** La llave con la que se hizo la suscripción que ya hay; sin decirla, el navegador no la cuenta. */
  llaveDeAntes?: BufferSource;
  /** El alcance del worker de avisos: el del dueño o el del personal. */
  ambito?: string;
}

export interface NavegadorFalso {
  /** En orden: lo que se le pidió al navegador. */
  hechos: string[];
  estado: { permiso: NotificationPermission; suscripcion: null | { endpoint: string }; registrado: boolean };
  registro: { scope: string; getNotifications: Mock; pushManager: { getSubscription: Mock; subscribe: Mock } };
  serviceWorker: { register: Mock; getRegistration: Mock };
  pedirPermiso: Mock;
  /** Las notificaciones puestas en la bandeja. */
  puestas: { close: Mock }[];
  /** Un mensaje del worker a la página. */
  mensaje(data: unknown): void;
  quitar(): void;
}

export function navegadorDeAvisos({ agente = UA.android, instalada = false, permiso = 'default', respuesta = 'granted', suscrito = false, sinPush = false, ambito = AMBITO, llaveDeAntes }: Opciones = {}): NavegadorFalso {
  const hechos: string[] = [];
  const estado = { permiso, suscripcion: null as null | { endpoint: string }, registrado: suscrito };
  const oyentes = new Set<(e: MessageEvent) => void>();
  const puestas: { close: Mock }[] = [];
  let numero = 0;

  function nuevaSuscripcion(llave: BufferSource | null = null, endpoint = numero++ === 0 ? DESTINO : `${DESTINO}-${numero}`) {
    const suscripcion = {
      endpoint,
      // Como el navegador: la llave vuelve en un `ArrayBuffer`.
      options: { applicationServerKey: llave ? new Uint8Array(llave as Uint8Array).buffer : null },
      toJSON: () => ({ endpoint, keys: { p256dh: 'p'.repeat(87), auth: 'a'.repeat(22) } }),
      unsubscribe: vi.fn(async () => {
        hechos.push(`baja:${endpoint}`);
        if (estado.suscripcion === suscripcion) estado.suscripcion = null;
        return true;
      }),
    };
    return suscripcion;
  }
  if (suscrito) estado.suscripcion = nuevaSuscripcion(llaveDeAntes);

  const registro = {
    scope: `http://localhost:3000${ambito}`,
    active: {},
    getNotifications: vi.fn(async () => puestas),
    pushManager: {
      getSubscription: vi.fn(async () => estado.suscripcion),
      subscribe: vi.fn(async (opciones?: PushSubscriptionOptionsInit) => {
        hechos.push('suscribir');
        return (estado.suscripcion = nuevaSuscripcion(opciones?.applicationServerKey as BufferSource | undefined));
      }),
    },
  };
  const serviceWorker = {
    register: vi.fn(async (url: unknown, opciones?: unknown) => {
      hechos.push(`registrar:${String(url)}:${JSON.stringify(opciones)}`);
      estado.registrado = true;
      return registro;
    }),
    getRegistration: vi.fn(async () => (estado.registrado ? registro : undefined)),
    // Nada debe esperarlo: en el panel no se cumple nunca (ADR-025 §2).
    get ready(): Promise<never> {
      throw new Error('serviceWorker.ready no se cumple fuera del alcance del worker');
    },
    addEventListener: vi.fn((_t: string, f: (e: MessageEvent) => void) => void oyentes.add(f)),
    removeEventListener: vi.fn((_t: string, f: (e: MessageEvent) => void) => void oyentes.delete(f)),
    startMessages: vi.fn(),
  };
  const pedirPermiso = vi.fn(async () => {
    hechos.push('permiso');
    estado.permiso = respuesta;
    return respuesta;
  });

  vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(agente);
  Object.defineProperty(window.navigator, 'serviceWorker', { configurable: true, value: serviceWorker });
  Object.defineProperty(window.navigator, 'standalone', { configurable: true, value: instalada });
  vi.stubGlobal('Notification', {
    get permission() {
      return estado.permiso;
    },
    requestPermission: pedirPermiso,
  });
  if (!sinPush) vi.stubGlobal('PushManager', class {});

  return {
    hechos,
    estado,
    registro,
    serviceWorker,
    pedirPermiso,
    puestas,
    mensaje: (data: unknown) => oyentes.forEach((f) => f({ data } as MessageEvent)),
    quitar() {
      Reflect.deleteProperty(window.navigator, 'serviceWorker');
      Reflect.deleteProperty(window.navigator, 'standalone');
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    },
  };
}
