// El worker de avisos (ADR-025 §3). Hace dos cosas: enseñar lo que llega y atender el toque. **No escucha `fetch` ni
// guarda cachés**: ninguna página sale de él, así que una versión nueva del panel se ve en la primera recarga.
//
// El mismo archivo sirve a los dos sitios (`/admin/avisos/` y `/staff/_avisos/`): cambian a dónde lleva el toque, que lo
// decide sólo `destinoDelToque` por el alcance con que se registró, y a qué dirección va el acuse.
import { almacenDeAvisos, type AlmacenDeAvisos } from '../almacen';
import { esUuid, HAY_AVISO, PARAMETRO_DEL_AVISO, rutaDelPersonal, type AbrirEnElPanel, type AbrirEnElPersonal } from '../mensajes';

/** Lo que se usa de una ventana abierta. */
export interface Ventana {
  url: string;
  focus(): Promise<unknown>;
  postMessage(mensaje: unknown): void;
}

/** Lo que se usa de `self`. No se usa el tipo del navegador: la biblioteca `webworker` choca con la de `dom`. */
export interface Ambito {
  registration: { scope: string; showNotification(titulo: string, opciones: Record<string, unknown>): Promise<void> };
  clients: {
    matchAll(opciones: { type: 'window'; includeUncontrolled: true }): Promise<readonly Ventana[]>;
    openWindow(direccion: string): Promise<unknown>;
  };
  addEventListener(tipo: string, manejador: (evento: never) => void): void;
  skipWaiting(): Promise<void>;
  fetch(direccion: string, opciones: RequestInit): Promise<unknown>;
}

export const ACUSE = '/api/v1/admin/avisos/acuse';
/** En la carta, `/api/v1/admin` no existe: el acuse del personal va por lo suyo. */
export const ACUSE_DEL_PERSONAL = '/api/v1/op/avisos/acuse';

const esDelPersonal = (alcance: string): boolean => new URL(alcance).pathname.startsWith('/staff/');

type Tipo = 'comandas' | 'prueba' | 'cuenta';

/** Lo que viaja con la notificación hasta que se toca. */
interface Datos {
  tipo: Tipo | null;
  restauranteId: string | null;
  abre: string | null;
  titulo: string;
  cuerpo: string;
  llego: number;
}

export interface Aviso {
  titulo: string;
  cuerpo: string;
  etiqueta: string;
  tipo: Tipo | null;
  restauranteId: string | null;
  abre: string | null;
  acuse: string | null;
}

/** Con lo que no se entiende: el navegador exige enseñar algo por cada envío, y callar le quita el permiso. */
export const GENERICO: Aviso = {
  titulo: 'Carta',
  cuerpo: 'Tienes un aviso. Ábrelo para verlo.',
  etiqueta: 'carta-aviso',
  tipo: null,
  restauranteId: null,
  abre: null,
  acuse: null,
};

const objeto = (valor: unknown): Record<string, unknown> => (typeof valor === 'object' && valor !== null ? (valor as Record<string, unknown>) : {});
const texto = (valor: unknown): string | null => (typeof valor === 'string' && valor !== '' ? valor : null);

/**
 * El aviso en sus dos formas: Safari lo entrega ya armado en `event.notification`, con `event.data` vacío; los demás,
 * como el JSON declarativo (`web_push: 8030`) en `event.data`.
 */
export function leerAviso(evento: { data?: { json(): unknown } | null; notification?: unknown }): Aviso {
  try {
    const declarado = evento.notification ? objeto(evento.notification) : objeto(objeto(evento.data?.json()).notification);
    const titulo = texto(declarado.title);
    if (!titulo) return GENERICO;
    const datos = objeto(declarado.data);
    const tipo = datos.tipo === 'comandas' || datos.tipo === 'prueba' || datos.tipo === 'cuenta' ? datos.tipo : null;
    return {
      titulo,
      cuerpo: texto(declarado.body) ?? '',
      etiqueta: texto(declarado.tag) ?? GENERICO.etiqueta,
      tipo,
      restauranteId: esUuid(datos.restaurante_id) ? datos.restaurante_id : null,
      abre: texto(declarado.navigate),
      acuse: texto(datos.acuse),
    };
  } catch {
    return GENERICO;
  }
}

export type Destino =
  | { a: 'pagina'; ruta: string }
  | { a: 'panel'; pantalla: 'pedidos' | 'ajustes' | null }
  /** La app del personal: la mesa o la entrada que diga el servidor; sin eso, la que ya esté abierta. */
  | { a: 'personal'; ruta: string | null };

const rutaDe = (direccion: string, base?: URL): string => {
  try {
    return new URL(direccion, base).pathname;
  } catch {
    return '';
  }
};

/**
 * La app del personal de ese restaurante, si ya está abierta, se mueve a la mesa; si no, se abre ahí. Con la sesión
 * terminada, la app pide el PIN y después enseña la mesa (AC-45.34).
 */
async function abrirEnElPersonal(ambito: Ambito, ventanas: readonly Ventana[], ruta: string | null): Promise<void> {
  const entrada = ruta ? ruta.split('/').slice(0, 3).join('/') : null;
  const abierta = ventanas.find((v) => {
    const suya = rutaDe(v.url);
    return entrada ? suya === entrada || suya.startsWith(`${entrada}/`) : suya.startsWith('/staff/');
  });
  if (abierta) {
    if (ruta) abierta.postMessage({ tipo: 'carta-abrir-mesa', ruta } satisfies AbrirEnElPersonal);
    await abierta.focus();
  } else if (ruta) await ambito.clients.openWindow(ruta);
}

/**
 * **El único sitio que decide a dónde lleva el toque.** En el sitio del dueño, el iPhone abre su página de avisos, que no
 * tiene sesión, y el Android el panel; cuál es lo dice el servidor en `navigate`, del que sólo se mira la ruta.
 */
export function destinoDelToque(alcance: string, abre: string | null): Destino {
  const base = new URL(alcance);
  if (esDelPersonal(alcance)) return { a: 'personal', ruta: rutaDelPersonal(abre ? rutaDe(abre, base) : '')?.ruta ?? null };
  if (!abre) return { a: 'pagina', ruta: base.pathname };
  let ruta: string;
  try {
    ruta = new URL(abre, base).pathname;
  } catch {
    return { a: 'pagina', ruta: base.pathname };
  }
  if (ruta.startsWith(base.pathname)) return { a: 'pagina', ruta: base.pathname };
  if (ruta === '/admin/pedidos') return { a: 'panel', pantalla: 'pedidos' };
  if (ruta === '/admin/ajustes') return { a: 'panel', pantalla: 'ajustes' };
  return { a: 'panel', pantalla: null };
}

/** Lo más que la ventana o el acuse esperan a que se guarde un aviso [supuesto]. */
const PLAZO_PARA_GUARDAR_MS = 1_000;
const conTope = (trabajo: Promise<unknown>) =>
  Promise.race([trabajo.catch(() => undefined), new Promise((resolver) => setTimeout(resolver, PLAZO_PARA_GUARDAR_MS))]);

/**
 * Las ventanas del panel a las que sí se les puede pedir que abran algo. Las del enlace de un correo no tienen quién
 * escuche, y la del alta no tiene a dónde ir sin dejar su trabajo a medias: para ésas se abre otra.
 */
const SIN_ATENDER = ['/admin/correo', '/admin/alta'];

async function abrir(ambito: Ambito, destino: Destino, restauranteId: string | null): Promise<void> {
  const ventanas = await ambito.clients.matchAll({ type: 'window', includeUncontrolled: true });
  if (destino.a === 'personal') return abrirEnElPersonal(ambito, ventanas, destino.ruta);
  const pagina = destino.a === 'pagina';
  const paginaDeAvisos = new URL(ambito.registration.scope).pathname;
  const sirven = ventanas.filter((v) => {
    const ruta = rutaDe(v.url);
    if (pagina) return ruta.startsWith(paginaDeAvisos);
    if (SIN_ATENDER.some((otra) => ruta === otra || ruta.startsWith(`${otra}/`))) return false;
    return (ruta === '/admin' || ruta.startsWith('/admin/')) && !ruta.startsWith(paginaDeAvisos);
  });
  // Antes una con sesión que la del acceso, que sólo puede guardar el pedido.
  const abierta = sirven.find((v) => rutaDe(v.url) !== '/admin/acceso') ?? sirven[0];
  if (abierta) {
    const mensaje: AbrirEnElPanel | { tipo: typeof HAY_AVISO } = destino.a === 'pagina' ? { tipo: HAY_AVISO } : { tipo: 'carta-abrir', pantalla: destino.pantalla, restauranteId };
    abierta.postMessage(mensaje);
    await abierta.focus();
    return;
  }
  if (destino.a === 'pagina') {
    await ambito.clients.openWindow(destino.ruta);
    return;
  }
  const ruta = destino.pantalla ? `/admin/${destino.pantalla}` : '/admin';
  await ambito.clients.openWindow(restauranteId ? `${ruta}?${PARAMETRO_DEL_AVISO}=${restauranteId}` : ruta);
}

export function instalarWorker(ambito: Ambito, almacen: AlmacenDeAvisos = almacenDeAvisos(), ahora: () => number = Date.now): void {
  // Sin páginas controladas no hay nada a medias que cuidar: una corrección llega al teléfono en cuanto se publica.
  ambito.addEventListener('install', () => void ambito.skipWaiting());

  ambito.addEventListener('push', (evento: { data?: { json(): unknown } | null; notification?: unknown; waitUntil(p: Promise<unknown>): void }) => {
    const aviso = leerAviso(evento);
    const llego = ahora();
    const datos: Datos = { tipo: aviso.tipo, restauranteId: aviso.restauranteId, abre: aviso.abre, titulo: aviso.titulo, cuerpo: aviso.cuerpo, llego };
    evento.waitUntil(
      (async () => {
        await ambito.registration.showNotification(aviso.titulo, {
          body: aviso.cuerpo,
          // La del servidor: la de comandas sustituye a la anterior y la de prueba no la pisa (AC-45.19).
          tag: aviso.etiqueta,
          renotify: true,
          lang: 'es-MX',
          dir: 'ltr',
          icon: '/icono-192.png',
          data: datos,
        });
        // A la vez, ya enseñada: el acuse dice que este teléfono sí la mostró y no tiene plazo, así que ninguno espera al otro.
        await Promise.all([
          aviso.acuse &&
            ambito
              .fetch(esDelPersonal(ambito.registration.scope) ? ACUSE_DEL_PERSONAL : ACUSE, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ acuse: aviso.acuse }), credentials: 'omit' })
              .catch(() => undefined),
          // Sólo lo que la página de avisos va a enseñar: en un Android no hay página, y lo guardado se vería sin sesión.
          aviso.tipo === 'comandas' &&
            destinoDelToque(ambito.registration.scope, aviso.abre).a === 'pagina' &&
            conTope(almacen.guardar('ultimo', { titulo: aviso.titulo, cuerpo: aviso.cuerpo, restauranteId: aviso.restauranteId, llego })),
        ]);
      })(),
    );
  });

  ambito.addEventListener('notificationclick', (evento: { notification: { data?: unknown; close(): void }; waitUntil(p: Promise<unknown>): void }) => {
    const datos = objeto(evento.notification.data) as Partial<Datos>;
    evento.notification.close();
    const restauranteId = esUuid(datos.restauranteId) ? datos.restauranteId : null;
    const destino = destinoDelToque(ambito.registration.scope, texto(datos.abre));
    evento.waitUntil(
      (async () => {
        if (destino.a === 'pagina' && datos.tipo === 'comandas' && texto(datos.titulo)) {
          const tocado = { titulo: String(datos.titulo), cuerpo: texto(datos.cuerpo) ?? '', restauranteId, llego: Number(datos.llego) || ahora(), tocadoEn: ahora() };
          await conTope(almacen.guardar('tocado', tocado));
        }
        await abrir(ambito, destino, restauranteId);
      })(),
    );
  });
}
