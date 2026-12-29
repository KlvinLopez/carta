import { useEffect } from 'react';

import type { TrozoTexto } from '../../compartido/textos/TextoLegal';
import { crearPeticion, esObjetoJson, esTextoJson } from '../entrada/servicio';
import { useTextosDelComensal, type PedirTextos, type RespuestaTextos } from './textosDelComensal';

const esTrozos = (v: unknown): v is TrozoTexto[] =>
  Array.isArray(v) && v.length > 0 && v.every((t) => esObjetoJson(t) && esTextoJson(t.texto) && (t.enlace === null || esTextoJson(t.enlace)));

/** Un 200 que no es de Carta (el portal del wifi) o publicado a medias no dice nada: se vuelve a pedir. */
export function esTextosComensal(v: unknown): v is RespuestaTextos {
  if (!esObjetoJson(v) || typeof v.publicados !== 'boolean') return false;
  if (!v.publicados) return true;
  const { aviso } = v;
  return esObjetoJson(aviso) && Number.isInteger(aviso.version) && Array.isArray(aviso.bloques) && aviso.bloques.some((b) => esObjetoJson(b) && b.tipo !== 'titulo') && esTrozos(v.al_unirse) && esTrozos(v.bajo_la_nota);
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
