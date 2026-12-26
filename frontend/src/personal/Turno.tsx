import { useCallback, useEffect, useRef, useState } from 'react';

import { Tarjeta } from '../compartido/componentes';
import { ErrorApi } from '../compartido/http';
import estilos from './Personal.module.css';
import type { ResumenTurno, ServicioOp } from './servicio';
import { textoDeFallo } from './textos';
import { useRepetirLectura } from './useRepetirLectura';

interface Props {
  servicio: ServicioOp;
  /** Cambia con cada lectura del piso: el resumen se vuelve a pedir, no se sondea. */
  version: number;
  alNoAutorizado: (error?: unknown) => void;
}

/** Pestaña *Turno* del capitán (AC-26.4, US-26). Un mesero no la ve ni puede pedirla (404). */
export function Turno({ servicio, version, alNoAutorizado }: Props) {
  const [resumen, setResumen] = useState<ResumenTurno | null>(null);
  const pedida = useRef(0);
  const enCamino = useRef(0);
  // La lectura que falla se repite sola (T-4.96): el piso no cambia sólo porque el servidor volvió. Con otra en camino no.
  const [fallo, anotar] = useRepetirLectura((signal) => (enCamino.current === 0 ? leer(signal) : undefined));
  const leer = useCallback(
    async (signal: AbortSignal) => {
      const mia = ++pedida.current;
      enCamino.current++;
      try {
        const r = await servicio.resumen(signal);
        if (mia !== pedida.current || signal.aborted) return;
        setResumen(r);
        anotar(null);
      } catch (error) {
        if (mia !== pedida.current || signal.aborted) return;
        if (error instanceof ErrorApi && error.estado === 401) return alNoAutorizado(error);
        anotar(error);
      } finally {
        enCamino.current--;
      }
    },
    [servicio, alNoAutorizado, anotar],
  );

  useEffect(() => {
    const control = new AbortController();
    void leer(control.signal);
    return () => control.abort();
  }, [leer, version]);

  const media = resumen?.atencion_media_s;
  return (
    <section className={estilos.seccion} aria-label="Turno">
      <h2>Turno de hoy</h2>
      {fallo !== null && (
        <p className={estilos.error} role="alert">
          {textoDeFallo(fallo)}
        </p>
      )}
      {resumen && (
        <div className={estilos.cifras}>
          <Tarjeta className={estilos.cifra}>
            <strong>{resumen.comandas}</strong>
            <span>Comandas</span>
          </Tarjeta>
          <Tarjeta className={estilos.cifra}>
            <strong>{resumen.comandas_servidas}</strong>
            <span>Servidas</span>
          </Tarjeta>
          <Tarjeta className={estilos.cifra}>
            <strong>{resumen.mesas_atendidas}</strong>
            <span>Mesas atendidas</span>
          </Tarjeta>
          <Tarjeta className={estilos.cifra}>
            <strong>{resumen.llamadas}</strong>
            <span>Llamadas</span>
          </Tarjeta>
          <Tarjeta className={estilos.cifra}>
            <strong>{media === null || media === undefined ? '—' : media < 60 ? `${media} s` : `${Math.round(media / 60)} min`}</strong>
            <span>Atención media</span>
          </Tarjeta>
        </div>
      )}
    </section>
  );
}
