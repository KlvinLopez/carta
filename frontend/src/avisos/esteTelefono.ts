// Este teléfono: quién activó aquí los avisos, si sigue recibiendo y cómo dejar de hacerlo (AC-45.21 y AC-45.24).
//
// La marca local dice **qué cuenta** activó (su huella, no el correo). No se borra si no se pudo quitar la suscripción: es
// lo que hace que la siguiente cuenta que entre la quite, y que la pantalla de acceso lo diga.
import { conPlazo } from '../compartido/plazo';
import { almacenDeAvisos, type AlmacenDeAvisos } from './almacen';
import { aparato, cerrarNotificaciones, enDosPasadas, permisoDado, puedeAvisar, suscripcionActual } from './navegador';
import type { ServicioAvisos, ServicioSinSesion } from './servicio';

const CLAVE = 'carta.avisos.cuenta';
/** Lo más que se hace esperar, por quitar el teléfono, a quien se va o a quien entra [supuesto]. */
export const PLAZO_PARA_QUITAR_MS = 3_000;

export interface Marca {
  cuenta: string;
  /** Este teléfono llegó a confirmar: sólo entonces «ya no recibe» quiere decir algo. */
  activado: boolean;
  /** Se tocó «Salir» y no se pudo quitar. */
  porQuitar?: boolean;
}

export function leerMarca(): Marca | null {
  try {
    const dato = JSON.parse(localStorage.getItem(CLAVE) ?? 'null') as Partial<Marca> | null;
    if (typeof dato?.cuenta !== 'string') return null;
    return { cuenta: dato.cuenta, activado: dato.activado === true, ...(dato.porQuitar === true && { porQuitar: true }) };
  } catch {
    return null;
  }
}

export function ponerMarca(marca: Marca): void {
  try {
    localStorage.setItem(CLAVE, JSON.stringify(marca));
  } catch {
    // Sin almacenamiento no hay marca: la siguiente cuenta lo revisa con el servidor.
  }
}

export function quitarMarca(): void {
  try {
    localStorage.removeItem(CLAVE);
  } catch {
    // Nada que quitar.
  }
}

export async function huellaDeCuenta(correo: string): Promise<string> {
  const resumen = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(correo.trim().toLowerCase()));
  return Array.from(new Uint8Array(resumen), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Para que la pantalla de acceso lo siga diciendo aunque se recargue. */
export async function recordarPorQuitar(correo: string): Promise<void> {
  const marca = leerMarca() ?? { cuenta: await huellaDeCuenta(correo), activado: false };
  ponerMarca({ ...marca, porQuitar: true });
}

/** `true` en cuanto uno salga bien; `false` si ninguno, o si se acaba el plazo. */
function algunoSale(intentos: Promise<boolean>[]): Promise<boolean> {
  return new Promise((resolver) => {
    let faltan = intentos.length;
    const uno = (salio: boolean) => {
      if (salio || --faltan === 0) resolver(salio);
    };
    for (const intento of intentos) intento.then(uno, () => uno(false));
  });
}

const conTope = (trabajo: Promise<boolean>, ms: number) =>
  Promise.race([trabajo, new Promise<boolean>((resolver) => setTimeout(() => resolver(false), ms))]);

/** El último aviso guardado y los que sigan puestos: dicen restaurante, mesa y hora, y ya no hay sesión que los cuide. */
async function borrarLoQueQuedo(almacen: AlmacenDeAvisos): Promise<void> {
  await enDosPasadas(() => Promise.all([cerrarNotificaciones().catch(() => undefined), almacen.borrar().catch(() => undefined)]));
}

/**
 * Deja este navegador sin avisos y dice si quedó. Basta con que una de las dos salga bien: el navegador se da de baja sin
 * red, y entonces el servicio de avisos le dice a Carta que ya no existe; o Carta lo quita y lo que quede en el navegador
 * no recibe nada. Sin `servicio` (sin sesión) sólo se puede lo primero. Con las dos fallidas la marca se queda, para que
 * la siguiente cuenta lo intente. Nunca lanza ni hace esperar más de `PLAZO_PARA_QUITAR_MS`.
 */
export async function quitarEsteTelefono(
  servicio: Pick<ServicioAvisos, 'salir'> | null,
  almacen: AlmacenDeAvisos = almacenDeAvisos(),
): Promise<boolean> {
  const limpieza = borrarLoQueQuedo(almacen).then(() => true);
  const baja = (async () => {
    const suscripcion = await suscripcionActual();
    if (!suscripcion) return true;
    const destino = suscripcion.endpoint;
    return algunoSale([
      ...(servicio ? [conPlazo((signal) => servicio.salir(destino, signal)).then(() => true)] : []),
      suscripcion.unsubscribe(),
    ]);
  })().catch(() => false);
  // Si sale tarde, borra lo que se anotó como pendiente. Nada más: quien volvió a entrar tiene una marca nueva, y sin ella
  // no se le diría «ya no recibe».
  void baja.then((salio) => salio && leerMarca()?.porQuitar && quitarMarca());
  const [quitado] = await Promise.all([conTope(baja, PLAZO_PARA_QUITAR_MS), conTope(limpieza, PLAZO_PARA_QUITAR_MS)]);
  if (quitado) quitarMarca();
  return quitado;
}

/**
 * Qué decir de este teléfono al abrir el panel. `sin-saber`: no se pudo preguntar y no se cambia nada. `sin-quitar`:
 * sigue recibiendo lo de otra cuenta y no se pudo quitar.
 */
export type ComoEsta =
  | { estado: 'nada' | 'sin-saber' | 'ya-no-recibe' | 'sin-quitar' }
  | { estado: 'te-avisa'; telefonoId: string | null };

const NADA: ComoEsta = { estado: 'nada' };
const YA_NO: ComoEsta = { estado: 'ya-no-recibe' };

/**
 * La limpieza de lo de otra cuenta no depende de qué aparato parezca ser (un Android con «Sitio de escritorio» no lo
 * parece): basta con que el navegador pueda avisar. El aparato sólo decide lo que se dice.
 */
export async function revisarEsteTelefono(
  correo: string,
  servicio: ServicioAvisos,
  sinSesion: Pick<ServicioSinSesion, 'sigo'>,
): Promise<ComoEsta> {
  try {
    if (!puedeAvisar()) return NADA;
    const quitar = async (): Promise<ComoEsta> => ((await quitarEsteTelefono(servicio)) ? NADA : { estado: 'sin-quitar' });
    const marca = leerMarca();
    const cuenta = await huellaDeCuenta(correo);
    // Entró otra cuenta: se quita sin preguntar (AC-45.21).
    if (marca && marca.cuenta !== cuenta) return await quitar();
    const seDice = aparato() === 'android';
    const yaNo = seDice && marca?.activado ? YA_NO : NADA;
    const suscripcion = await suscripcionActual();
    if (!suscripcion) return yaNo;
    if (marca?.activado && !permisoDado()) return seDice ? YA_NO : NADA;
    const { conectado, telefono_id } = await servicio.este(suscripcion.endpoint);
    if (conectado) {
      // Sin permiso no suena: no se dice que avisa ni se anota como activado.
      if (!permisoDado()) return NADA;
      ponerMarca({ cuenta, activado: true });
      return seDice ? { estado: 'te-avisa', telefonoId: telefono_id } : NADA;
    }
    if (marca) return yaNo;
    // Sin marca y no es mío: si es de alguien, es de quien usó antes este teléfono.
    return (await sinSesion.sigo(suscripcion.endpoint)).conectado ? await quitar() : NADA;
  } catch {
    return { estado: 'sin-saber' };
  }
}
