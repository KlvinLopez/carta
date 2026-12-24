import type { Restaurante } from '../armazon/RestauranteActivo';
import type { CambiosRestaurante } from './servicio';

/** Lo que edita «Tu restaurante». */
export const CAMPOS = ['nombre', 'direccion', 'telefono', 'email', 'logo_url'] as const;
export type Campos = (typeof CAMPOS)[number];
export type Valores = Record<Campos, string>;

export const valores = (r: Restaurante): Valores => ({
  nombre: r.nombre,
  direccion: r.direccion ?? '',
  telefono: r.telefono ?? '',
  email: r.email ?? '',
  logo_url: r.logo_url ?? '',
});

/**
 * Sólo los campos que cambiaron; vaciar un opcional lo borra (`null`). Lo que está en duda (se mandó y no se sabe si
 * quedó) va aunque se vea igual a lo guardado: el cambio puede entrar todavía.
 */
export function cambiosDe(original: Restaurante, v: Valores, enDuda: CambiosRestaurante = {}): CambiosRestaurante {
  const antes = valores(original);
  const cambios: CambiosRestaurante = {};
  if (v.nombre.trim() !== antes.nombre || 'nombre' in enDuda) cambios.nombre = v.nombre.trim();
  for (const campo of ['direccion', 'telefono', 'email', 'logo_url'] as const) {
    const nuevo = v[campo].trim();
    if (nuevo !== antes[campo] || campo in enDuda) cambios[campo] = nuevo === '' ? null : nuevo;
  }
  return cambios;
}

/** Lo que se ve al volver a Ajustes con algo en duda: lo que se mandó, para poder mandarlo otra vez. */
export function escritoDe(enDuda: CambiosRestaurante = {}): Partial<Valores> {
  const escrito: Partial<Valores> = {};
  for (const campo of CAMPOS) if (campo in enDuda) escrito[campo] = enDuda[campo] ?? '';
  return escrito;
}

const INVISIBLE = /\p{Cf}/gu;
/** Los invisibles que el servidor conserva (ZWNJ, ZWJ y las etiquetas de bandera). */
const SE_CONSERVA = /[\u200c\u200d\u{e0020}-\u{e007f}]/u;
const ORILLAS = /^[\s\u200c\u200d]+|[\s\u200c\u200d]+$/g;

/**
 * Como lo guarda el servidor (`app/schemas/comun.py`): sin formato invisible ni espacios en las orillas y, en el nombre,
 * con un solo espacio entre palabras. Sin esto, un espacio doble haría decir que no quedó algo que sí quedó.
 */
export function comoLoGuarda(campo: Campos, texto: string): string {
  const limpio = texto.replace(INVISIBLE, (c) => (SE_CONSERVA.test(c) ? c : '')).replace(ORILLAS, '');
  return campo === 'nombre' ? limpio.split(/\s+/).join(' ') : limpio;
}

export const yaQuedoDatos = (r: Restaurante, mandado: CambiosRestaurante): boolean =>
  CAMPOS.every((campo) => !(campo in mandado) || (r[campo] ?? '') === comoLoGuarda(campo, mandado[campo] ?? ''));

const textoONada = (x: unknown) => x === null || typeof x === 'string';

/** Lo de «Tu restaurante» en una respuesta, o `null` si no viene como debe. */
export function datosDe(r: Restaurante | null | undefined): Partial<Restaurante> | null {
  if (!r || typeof r.nombre !== 'string' || ![r.direccion, r.telefono, r.email, r.logo_url].every(textoONada)) return null;
  return { nombre: r.nombre, direccion: r.direccion, telefono: r.telefono, email: r.email, logo_url: r.logo_url };
}
