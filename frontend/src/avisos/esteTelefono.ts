// Este teléfono: quién activó aquí los avisos, si sigue recibiendo y cómo dejar de hacerlo (AC-45.21 y AC-45.24).
//
// La marca local dice **qué cuenta** activó (su huella, no el correo). No la borra «Salir» si no se pudo quitar la
// suscripción: es lo que hace que la siguiente cuenta que entre la quite.
import { aparato, permisoDado, puedeAvisar, suscripcionActual } from './navegador';
import type { ServicioAvisos, ServicioSinSesion } from './servicio';

const CLAVE = 'carta.avisos.cuenta';
/** Cuánto se espera a la API al salir: sin red no se hace esperar a quien se va. */
const PLAZO_AL_SALIR_MS = 5_000;

export interface Marca {
  cuenta: string;
  /** Este teléfono llegó a confirmar: sólo entonces «ya no recibe» quiere decir algo. */
  activado: boolean;
}

export function leerMarca(): Marca | null {
  try {
    const dato = JSON.parse(localStorage.getItem(CLAVE) ?? 'null') as Partial<Marca> | null;
    return typeof dato?.cuenta === 'string' ? { cuenta: dato.cuenta, activado: dato.activado === true } : null;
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

/**
 * Deja este navegador sin avisos. Basta con que una de las dos salga bien: el navegador se da de baja sin red, y entonces
 * el servicio de avisos le dice a Carta que ya no existe; o Carta lo quita y lo que quede en el navegador no recibe nada.
 * Con las dos fallidas la marca se queda, para que la siguiente cuenta lo intente. Nunca lanza.
 */
export async function quitarEsteTelefono(servicio: Pick<ServicioAvisos, 'salir'>): Promise<void> {
  try {
    const suscripcion = await suscripcionActual();
    if (!suscripcion) return quitarMarca();
    const [enElServidor, enElNavegador] = await Promise.all([
      servicio.salir(suscripcion.endpoint, AbortSignal.timeout(PLAZO_AL_SALIR_MS)).then(
        () => true,
        () => false,
      ),
      suscripcion.unsubscribe().catch(() => false),
    ]);
    if (enElServidor || enElNavegador) quitarMarca();
  } catch {
    // El navegador no dejó ni preguntar: la marca se queda.
  }
}

/** Qué decir de este teléfono al abrir el panel. `sin-saber`: no se pudo preguntar y no se cambia nada. */
export type ComoEsta = { estado: 'nada' | 'sin-saber' | 'ya-no-recibe' } | { estado: 'te-avisa'; telefonoId: string | null };

const NADA: ComoEsta = { estado: 'nada' };

export async function revisarEsteTelefono(
  correo: string,
  servicio: ServicioAvisos,
  sinSesion: Pick<ServicioSinSesion, 'sigo'>,
): Promise<ComoEsta> {
  try {
    if (aparato() !== 'android' || !puedeAvisar()) return NADA;
    const marca = leerMarca();
    const cuenta = await huellaDeCuenta(correo);
    if (marca && marca.cuenta !== cuenta) {
      // Entró otra cuenta: se quita sin preguntar (AC-45.21).
      await quitarEsteTelefono(servicio);
      return NADA;
    }
    const suscripcion = await suscripcionActual();
    if (!suscripcion) return marca?.activado ? { estado: 'ya-no-recibe' } : NADA;
    if (marca?.activado && !permisoDado()) return { estado: 'ya-no-recibe' };
    const { conectado, telefono_id } = await servicio.este(suscripcion.endpoint);
    if (conectado) {
      ponerMarca({ cuenta, activado: true });
      return { estado: 'te-avisa', telefonoId: telefono_id };
    }
    if (marca) return marca.activado ? { estado: 'ya-no-recibe' } : NADA;
    // Sin marca y no es mío: si es de alguien, es de quien usó antes este teléfono.
    if ((await sinSesion.sigo(suscripcion.endpoint)).conectado) await quitarEsteTelefono(servicio);
    return NADA;
  } catch {
    return { estado: 'sin-saber' };
  }
}
