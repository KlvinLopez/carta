import { useEffect, useRef, useState } from 'react';

import type { components } from '../../compartido/api';
import { ErrorApi, type ClienteHttp } from '../../compartido/http';
import { sonBloquesDeTexto } from '../../compartido/textos/sonBloquesDeTexto';
import { useRepetirLectura } from '../../personal/useRepetirLectura';

export type AvisoDelEquipo = components['schemas']['AvisoDelEquipo'];

export interface ServicioAvisoEquipo {
  /** El aviso del personal armado por el servidor con los datos del restaurante: aquí no se sustituye nada en un texto. */
  leer(rid: string, signal?: AbortSignal): Promise<AvisoDelEquipo>;
}

function esAvisoDelEquipo(v: unknown): v is AvisoDelEquipo {
  if (typeof v !== 'object' || v === null) return false;
  const { publicados, corto, completo, falta } = v as Record<string, unknown>;
  const bloques = (x: unknown) => x === null || sonBloquesDeTexto(x);
  return typeof publicados === 'boolean' && bloques(corto) && bloques(completo) && Array.isArray(falta);
}

export function crearServicioAvisoEquipo(api: ClienteHttp): ServicioAvisoEquipo {
  return {
    async leer(rid, signal) {
      const v = await api.obtener<unknown>(`/admin/restaurantes/${encodeURIComponent(rid)}/aviso-del-equipo`, { signal });
      if (!esAvisoDelEquipo(v)) throw new ErrorApi(200, 'RESPUESTA_NO_VALIDA', 'La respuesta no se entiende.');
      return v;
    },
  };
}

/**
 * El aviso que leerá el equipo de `rid`, o `null` mientras no se sepa (y entonces no se pinta nada nuevo). `cambia` es lo
 * que, al cambiar, obliga a pedirlo otra vez (el domicilio y el correo guardados). Un fallo pasajero se repite solo; un
 * 404 es un servidor anterior: igual que sin publicar.
 */
export function useAvisoDelEquipo(servicio: ServicioAvisoEquipo | undefined, rid: string, cambia = ''): AvisoDelEquipo | null {
  const clave = `${rid}\n${cambia}`;
  const [leido, setLeido] = useState<{ clave: string; aviso: AvisoDelEquipo } | null>(null);
  const [, anotar] = useRepetirLectura((signal) => leer(signal));
  const vigente = useRef(clave);
  vigente.current = clave;
  /** El restaurante del que ya se supo que no hay textos: no se vuelve a preguntar mientras siga la pantalla (AC-49.5). */
  const apagado = useRef<string | null>(null);

  async function leer(signal: AbortSignal) {
    if (!servicio || apagado.current === rid) return;
    const suya = vigente.current;
    try {
      const aviso = await servicio.leer(rid, signal);
      // Aunque lo guardado haya cambiado mientras tanto: que no haya textos no depende de eso.
      if (!aviso.publicados) apagado.current = rid;
      if (signal.aborted || suya !== vigente.current) return;
      setLeido({ clave: suya, aviso });
      anotar(null);
    } catch (error) {
      // Un 404 es un servidor anterior: igual que sin publicar.
      if (error instanceof ErrorApi && error.estado === 404) apagado.current = rid;
      if (!signal.aborted && suya === vigente.current) anotar(error);
    }
  }

  useEffect(() => {
    const control = new AbortController();
    void leer(control.signal);
    return () => control.abort();
  }, [servicio, clave]);

  return leido?.clave === clave ? leido.aviso : null;
}
