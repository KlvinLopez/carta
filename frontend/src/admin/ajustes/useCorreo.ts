import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

import { ErrorApi } from '../../compartido/http';
import type { Restaurante } from '../armazon/RestauranteActivo';
import { mensajeDe } from '../gestion/mensajes';
import { conPlazo } from '../gestion/plazo';
import { CUENTA_SIN_COMPROBAR } from './correoTextos';
import type { Correo, ServicioAjustes } from './servicio';

export interface ControlCorreo {
  /** Cómo está el correo guardado; `null` mientras no se sabe. */
  visto: Correo | null;
  /** Quien no es el dueño lo ve y no lo cambia (AC-45.6). */
  soloVer: boolean;
  /** Hoy ya no caben más, y desde cuándo (AC-45.7). */
  desde: Date | null;
  /** Hay uno recién mandado: pedir otro todavía no mandaría nada. */
  recien: boolean;
  enviando: boolean;
  /** No se pudo leer cómo está. */
  sinLeer: boolean;
  error: string | null;
  /** Cuántas veces terminó «Mandar»: para anunciar el resultado aunque diga lo mismo que antes. */
  resultados: number;
  mandar: () => Promise<void>;
  /** Lo que contestó el servidor, o `null` si no se supo (o ya se pidió otra vez). */
  releer: () => Promise<Correo | null>;
}

const mismo = (a: string | null | undefined, b: string | null | undefined) => (a ?? '') === (b ?? '');

/**
 * El correo comprobado de Ajustes (T-4.58). Se lee al entrar, cuando cambia lo guardado y al volver a la pestaña, que es
 * como se vuelve de tocar el botón del correo. Sólo cuenta la última respuesta pedida, y una que habla de otro correo que el
 * guardado aquí no se pinta: otra persona lo cambió y se relee el restaurante.
 */
export function useCorreo(servicio: ServicioAjustes, restaurante: Restaurante, alGuardar: (nuevo: Restaurante) => void): ControlCorreo {
  const rid = restaurante.id;
  const [respuesta, setRespuesta] = useState<Correo | null>(null);
  const [sinLeer, setSinLeer] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resultados, setResultados] = useState(0);
  const [recien, setRecien] = useState(false);
  // Un tope que depende de otros sólo se sabe al pedir: el `GET` no lo dice (sería contar lo que hacen los demás).
  const [tope, setTope] = useState<{ correo: Restaurante['email']; desde: Date } | null>(null);
  const turno = useRef(0);
  const ocupado = useRef(false);
  const vivo = useRef(true);
  const ultimo = useRef(restaurante);
  ultimo.current = restaurante;
  const guardado = useRef(restaurante.email);
  guardado.current = restaurante.email;
  const avisar = useRef(alGuardar);
  avisar.current = alGuardar;

  useEffect(() => {
    vivo.current = true;
    return () => void (vivo.current = false);
  }, []);

  const aplicar = useCallback((nueva: Correo) => {
    setRespuesta(nueva);
    setSinLeer(false);
    setRecien(nueva.reintentar_en_s > 0);
  }, []);

  const releer = useCallback(async () => {
    if (ocupado.current) return null; // la respuesta de «Mandar» es más nueva
    const mio = ++turno.current;
    const vigente = () => vivo.current && mio === turno.current;
    try {
      const nueva = await conPlazo((signal) => servicio.correo(rid, signal));
      if (!vigente()) return null;
      aplicar(nueva);
      if (!mismo(nueva.correo, guardado.current)) {
        const actual = await conPlazo((signal) => servicio.leer(rid, signal));
        // Sólo el correo: es lo que esta lectura vino a buscar. Lo demás es de sus secciones (T-4.63).
        const email = actual?.email;
        if (vigente() && (email === null || typeof email === 'string')) flushSync(() => avisar.current({ ...ultimo.current, email }));
      }
      return nueva;
    } catch (fallo) {
      if (!vigente()) return null;
      // Con un 404 no hay nada que decir: es una API de antes, o el restaurante ya no es de esta persona.
      setSinLeer(!(fallo instanceof ErrorApi && fallo.estado === 404));
      return null;
    }
  }, [servicio, rid, aplicar]);

  useEffect(() => {
    setError(null);
    void releer();
  }, [releer, restaurante.email]);

  useEffect(() => {
    const alVolver = () => {
      if (document.visibilityState === 'visible') void releer();
    };
    document.addEventListener('visibilitychange', alVolver);
    return () => document.removeEventListener('visibilitychange', alVolver);
  }, [releer]);

  useEffect(() => {
    if (!recien || !respuesta) return;
    const reloj = setTimeout(() => setRecien(false), respuesta.reintentar_en_s * 1000);
    return () => clearTimeout(reloj);
  }, [recien, respuesta]);

  const mandar = useCallback(async () => {
    if (ocupado.current) return;
    ocupado.current = true;
    ++turno.current;
    setEnviando(true);
    setError(null);
    const correo = guardado.current;
    let fallo: unknown = null;
    let alDia = false;
    try {
      const nueva = await conPlazo((signal) => servicio.mandarCorreo(rid, signal));
      if (vivo.current) aplicar(nueva);
      alDia = mismo(nueva.correo, guardado.current);
    } catch (e) {
      fallo = e;
    }
    ocupado.current = false;
    if (!vivo.current) return;
    // Sin respuesta quizá salió; con un error, puede haber cambiado por qué no se puede; y si el correo cambió mientras se
    // mandaba, la respuesta habla de otro y las lecturas de ese rato no salieron (`ocupado`).
    if (!alDia) await releer();
    if (!vivo.current) return;
    if (fallo) {
      const codigo = fallo instanceof ErrorApi ? fallo.codigo : '';
      const desde = fallo instanceof ErrorApi ? fallo.detalles['puede_desde'] : null;
      if (codigo === 'YA_NO_CABEN_CORREOS' && typeof desde === 'string') setTope({ correo, desde: new Date(desde) });
      else if (codigo !== 'SIN_CORREO') setError(textoDelFallo(fallo));
    }
    setEnviando(false);
    setResultados((n) => n + 1);
  }, [servicio, rid, aplicar, releer]);

  const visto = respuesta && mismo(respuesta.correo, restaurante.email) ? respuesta : null;
  const propio = visto?.puede_desde ? new Date(visto.puede_desde) : null;
  const ajeno = tope && mismo(tope.correo, restaurante.email) && tope.desde.getTime() > Date.now() ? tope.desde : null;
  return {
    visto,
    soloVer: respuesta?.puede_cambiarlo === false,
    desde: propio ?? ajeno,
    recien,
    enviando,
    sinLeer,
    error,
    resultados,
    mandar,
    releer,
  };
}

function textoDelFallo(fallo: unknown): string {
  if (fallo instanceof ErrorApi && fallo.codigo === 'CUENTA_SIN_COMPROBAR') return CUENTA_SIN_COMPROBAR;
  // Sin respuesta, o con un 5xx que no es nuestro, quizá sí salió: nunca «no se mandó».
  const contesto = fallo instanceof ErrorApi && fallo.estado > 0 && fallo.codigo !== 'ERROR_INTERNO' && fallo.codigo !== 'RESPUESTA_INVALIDA';
  return contesto ? mensajeDe(fallo, 'No pudimos mandar el correo.') : 'No sabemos si el correo salió. Mira si te llegó antes de pedir otro.';
}
