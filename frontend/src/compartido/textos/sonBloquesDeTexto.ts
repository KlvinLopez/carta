import type { BloqueTexto, TrozoTexto } from './TextoLegal';

type Objeto = Record<string, unknown>;

const esObjeto = (v: unknown): v is Objeto => typeof v === 'object' && v !== null && !Array.isArray(v);
const sonTodos = (v: unknown, cumple: (x: unknown) => boolean): boolean => Array.isArray(v) && v.every(cumple);

const esTrozo = (v: unknown): v is TrozoTexto =>
  esObjeto(v) && typeof v.texto === 'string' && typeof v.negrita === 'boolean' && (v.enlace === null || typeof v.enlace === 'string');
const sonTrozos = (v: unknown) => sonTodos(v, esTrozo);
const sonRenglones = (v: unknown) => sonTodos(v, sonTrozos);

function esBloque(v: unknown): boolean {
  if (!esObjeto(v)) return false;
  switch (v.tipo) {
    case 'titulo':
      return typeof v.nivel === 'number' && sonTrozos(v.trozos);
    case 'parrafo':
    case 'cita':
      return sonTrozos(v.trozos);
    case 'lista':
      return typeof v.ordenada === 'boolean' && sonRenglones(v.elementos);
    case 'tabla':
      return sonRenglones(v.encabezado) && sonTodos(v.filas, sonRenglones);
    default:
      // Un tipo que esta versión no conoce no se pinta: un texto legal a medias es peor que ninguno.
      return false;
  }
}

/**
 * Si eso que llegó de la API se puede pintar entero con `TextoLegal`. Quien reciba bloques pregunta aquí antes: un bloque
 * mal formado tumbaría la pantalla donde se pinta (T-4.115).
 */
export function sonBloquesDeTexto(v: unknown): v is BloqueTexto[] {
  return sonTodos(v, esBloque);
}
