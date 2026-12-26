import type { components } from '../../compartido/api';
import type { ClienteHttp } from '../../compartido/http';
import type { Restaurante } from '../alta/tipos';
import { numeroParaMarcar, sinInvisibles } from '../../compartido/telefono';
import { largoEnPuntos } from '../gestion/mensajes';

export type CambiosRestaurante = Partial<
  Pick<components['schemas']['RestauranteCambios'], 'nombre' | 'direccion' | 'telefono' | 'email' | 'logo_url' | 'horario' | 'variante_entrada' | 'mesas_sin_movimiento'>
>;

export type Correo = components['schemas']['CorreoRespuesta'];

/** Topes de `RestauranteCambios` (app/schemas/restaurante.py); una prueba los ata al contrato. */
export const TOPES_AJUSTES = { nombre: 200, direccion: 500, telefono: 20, email: 200, logo: 500 } as const;

/** Lo que Ajustes necesita de la API (T-1.2 y T-1.5). */
export interface ServicioAjustes {
  /** `PATCH /admin/restaurantes/{rid}`: sólo los campos enviados cambian; `null` borra los opcionales. */
  cambiar(rid: string, cambios: CambiosRestaurante, signal?: AbortSignal): Promise<Restaurante>;
  /** `GET /admin/restaurantes/{rid}`: lo que hay guardado ahora (el panel trae la lista una vez, al abrir). */
  leer(rid: string, signal?: AbortSignal): Promise<Restaurante>;
  /** `GET …/correo`: si al correo guardado le llegan avisos, y qué falta (T-4.58). */
  correo(rid: string, signal?: AbortSignal): Promise<Correo>;
  /** `POST …/correo/comprobacion`: «Mandar el correo» y «Mandar otra vez». Sólo el dueño. */
  mandarCorreo(rid: string, signal?: AbortSignal): Promise<Correo>;
}

export function crearServicioAjustes(api: ClienteHttp): ServicioAjustes {
  const base = (rid: string) => `/admin/restaurantes/${encodeURIComponent(rid)}`;
  return {
    cambiar: (rid, cambios, signal) => api.solicitar<Restaurante>('PATCH', base(rid), { cuerpo: cambios, signal }),
    leer: (rid, signal) => api.obtener<Restaurante>(base(rid), { signal }),
    correo: (rid, signal) => api.obtener<Correo>(`${base(rid)}/correo`, { signal }),
    mandarCorreo: (rid, signal) => api.solicitar<Correo>('POST', `${base(rid)}/correo/comprobacion`, { signal }),
  };
}

/** Misma regla que `_url_https` del servidor: `https://host/...`, sin credenciales en la dirección. */
export function esUrlHttps(texto: string): boolean {
  try {
    const url = new URL(texto);
    return url.protocol === 'https:' && !!url.hostname && !url.username && !url.password && !texto.includes('@');
  } catch {
    return false;
  }
}

/**
 * **Una** dirección simple, con la misma regla que `una_direccion` (app/services/alertas.py): si aquí pasara
 * algo que allá no (una lista, «Ana <a@x.mx>», letras fuera de ASCII), el dueño vería su correo guardado y los
 * avisos no saldrían nunca. Los casos de las dos pruebas son los mismos.
 */
const CORREO =
  /^(?!.*=\?)(?=[^@]{1,64}@)[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z][A-Za-z0-9-]{0,61}[A-Za-z0-9]$/;
export const esCorreo = (texto: string): boolean => CORREO.test(texto);

/** Para qué es el correo (T-4.29). Los minutos son `G1_UMBRAL_MINUTOS`: los ata `tests/unit/test_cableado_observabilidad.py`. */
export const PARA_QUE_EL_CORREO = 'Aquí te avisamos si una comanda lleva más de 10 minutos sin atender.';

/** Qué le falta al correo que escribió el dueño; `null` si está bien o vacío (es opcional). */
export function problemaDelCorreo(texto: string): string | null {
  const limpio = texto.trim();
  if (!limpio) return null;
  if (largoEnPuntos(limpio) > TOPES_AJUSTES.email) return `Admite hasta ${TOPES_AJUSTES.email} caracteres.`;
  return esCorreo(limpio) ? null : 'Escribe un correo válido, uno solo, como hola@tu-restaurante.com.';
}

/** Quién ve el domicilio y el teléfono: se dice donde se piden, al crear el restaurante y en Ajustes (AC-48.11). */
export const QUIEN_LOS_VE = 'Lo ven tus comensales al pie del menú.';

/** La regla es la del servidor (`compartido/telefono.ts`). Vacío = sin teléfono. */
export function problemaDelTelefono(texto: string): string | null {
  if (!sinInvisibles(texto) || numeroParaMarcar(texto) !== null) return null;
  return 'Escribe un teléfono que se pueda marcar, como 55 1234 5678: sólo el número, sin extensión.';
}
