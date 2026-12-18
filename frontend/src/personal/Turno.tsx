import { useEffect, useState } from 'react';

import { Tarjeta } from '../compartido/componentes';
import { ErrorApi } from '../compartido/http';
import estilos from './Personal.module.css';
import type { ResumenTurno, ServicioOp } from './servicio';
import { textoDeFallo } from './textos';

interface Props {
  servicio: ServicioOp;
  /** Cambia con cada lectura del piso: el resumen se vuelve a pedir, no se sondea. */
  version: number;
  alNoAutorizado: (error?: unknown) => void;
}

/** Pestaña *Turno* del capitán (AC-26.4, US-26). Un mesero no la ve ni puede pedirla (404). */
export function Turno({ servicio, version, alNoAutorizado }: Props) {
  const [resumen, setResumen] = useState<ResumenTurno | null>(null);
  const [fallo, setFallo] = useState<string | null>(null);

  useEffect(() => {
    const control = new AbortController();
    servicio
      .resumen(control.signal)
      .then((r) => {
        setResumen(r);
        setFallo(null);
      })
      .catch((error: unknown) => {
        if (control.signal.aborted) return;
        if (error instanceof ErrorApi && error.estado === 401) return alNoAutorizado(error);
        setFallo(textoDeFallo(error));
      });
    return () => control.abort();
  }, [servicio, version, alNoAutorizado]);

  const media = resumen?.atencion_media_s;
  return (
    <section className={estilos.seccion} aria-label="Turno">
      <h2>Turno de hoy</h2>
      {fallo && (
        <p className={estilos.error} role="alert">
          {fallo}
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
