import { useEffect } from 'react';

import { sonBloquesDeTexto } from '../../compartido/textos/sonBloquesDeTexto';
import { crearPeticion, esObjetoJson } from '../entrada/servicio';
import { useTextosDelComensal, type PedirTextos, type RespuestaTextos } from './textosDelComensal';

/** Una frase suelta se mira como un párrafo, con la misma regla que el aviso. */
const esFrase = (trozos: unknown) => Array.isArray(trozos) && trozos.length > 0 && sonBloquesDeTexto([{ tipo: 'parrafo', trozos }]);

/**
 * Un 200 que no es de Carta (el portal del wifi), publicado a medias o con un bloque roto no dice nada: se vuelve a pedir. Uno
 * roto tumbaría la hoja para unirse, y ningún aviso puede dejar a alguien fuera de su mesa.
 */
export function esTextosComensal(v: unknown): v is RespuestaTextos {
  if (!esObjetoJson(v) || typeof v.publicados !== 'boolean') return false;
  if (!v.publicados) return true;
  const { aviso } = v;
  return esObjetoJson(aviso) && Number.isInteger(aviso.version) && sonBloquesDeTexto(aviso.bloques) && aviso.bloques.some((b) => b.tipo !== 'titulo') && esFrase(v.al_unirse) && esFrase(v.bajo_la_nota);
}

/** `GET /p/textos`: pública, sin nada de quien la pide. */
export const crearPedirTextos =
  (buscar?: typeof fetch): PedirTextos =>
  async (signal) =>
    (await crearPeticion(buscar)('GET', '/textos', esTextosComensal, { signal }))!.datos;

const pedirTextosReal = crearPedirTextos();

/** Los pide cuando `ya`: después de pintar lo principal de la pantalla, que no los espera. */
export function usePedirTextos(ya = true): void {
  const textos = useTextosDelComensal();
  useEffect(() => {
    if (ya) textos.pedir(pedirTextosReal);
  }, [ya, textos]);
}
