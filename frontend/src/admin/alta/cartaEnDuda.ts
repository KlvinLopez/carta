import type { ErrorApi } from '../../compartido/http';
import { tipoDeError } from '../gestion/mensajes';
import type { Aclara, Duda } from '../gestion/useCrearUnaVez';

/** Lo que se pide al subir la carta (T-4.141). Al recargar sólo queda cómo reconocer el archivo: con eso ya no se sube, se pregunta. */
export interface CartaPedida {
  archivo: File | null;
  /** Para saber si es el mismo. Nunca su nombre, que lo escribe la persona y puede ser el de alguien. */
  peso: number;
  fecha: number;
}

export const lugarDeLaCarta = (rid: string) => `importacion/${rid}`;

export const pedir = (archivo: File): CartaPedida => ({ archivo, peso: archivo.size, fecha: archivo.lastModified });

/** Lo que se recuerda de un archivo basta para reconocerlo; el archivo ya no está después de recargar. */
export const esElMismo = (a: CartaPedida, b: CartaPedida) => a.peso === b.peso && a.fecha === b.fecha;

export const recordar = ({ peso, fecha }: CartaPedida) => ({ peso, fecha });

export function recuperar(datos: unknown): CartaPedida | null {
  const { peso, fecha } = (datos ?? {}) as Partial<Record<'peso' | 'fecha', unknown>>;
  return typeof peso === 'number' && typeof fecha === 'number' ? { archivo: null, peso, fecha } : null;
}

/**
 * Lo que se espera a que termine una subida: todo lo que el servidor puede tardar, que son 60 s de subida, 15 de fila, 25 del almacén y 5 del
 * candado (lo ata `tests/unit/test_plazo_de_la_subida.py`). Con menos, se daría por perdida una que va bien.
 */
export const PLAZO_SUBIR_MS = 110_000;

/** Los que contesta la subida después de buscar la clave y no son un 4xx definitivo por su número. */
const TAMBIEN_ES_NO = ['CUOTA_DE_IMPORTACIONES', 'IMPORTACION_NO_DISPONIBLE', 'ALMACEN_NO_DISPONIBLE', 'SUBIDA_INCOMPLETA'];
export const tambienEsNo = (error: ErrorApi) => TAMBIEN_ES_NO.includes(error.codigo);

/** Se preguntó sin el archivo y ninguna quedó. La clave se conserva: con ella, ni la más tardía se leería dos veces. */
export const noHaLlegado = (error: ErrorApi) => tipoDeError(error) === 'archivo_requerido';

/**
 * «No ha llegado» es un no sólo cuando la última que se mandó ya no puede quedar. Antes puede seguir en la fila o guardándose, aunque la
 * conexión se haya cortado: decir que no se subió sería falso, y la carta se leería, y se pagaría, sin que nadie la espere.
 */
export const todaviaNo = (error: ErrorApi, enviado: number) => noHaLlegado(error) && Date.now() - enviado < PLAZO_SUBIR_MS;

/** Un archivo que no sirve tampoco sirvió antes. El cupo, la cuota o el almacén no dicen nada de la que se quedó sin respuesta. */
export const aclaraLaCarta = (error: ErrorApi): Aclara =>
  error.estado === 413 || error.estado === 415 || error.codigo === 'ARCHIVO_NO_VALIDO' ? 'lo_mismo' : 'nada';

export const textoDeDuda = ({ sola }: Duda<CartaPedida>) =>
  sola
    ? 'No nos llegó la respuesta y no sabemos si tu carta quedó subida. Lo seguimos comprobando; no se lee dos veces.'
    : 'No sabemos si tu carta quedó subida. Revisa tu conexión y toca «Comprobar»: si ya está, no se lee otra vez.';

/** Se mandaron dos con la misma clave y quedó una: **desde aquí no se sabe cuál**, así que ningún texto lo afirma. */
const PUEDE_SER = 'ya nos había llegado: puede ser la última que elegiste o una que subiste antes.';
export const YA_NOS_HABIA_LLEGADO = `Esta carta ${PUEDE_SER} Revísala, y si no es la que querías, toca «Subir otro archivo».`;
export const LA_QUE_FALLO_YA_ESTABA = `La que no pudimos leer ${PUEDE_SER} Para leer la que quieres, toca «Subir otro archivo» y elígela otra vez.`;
