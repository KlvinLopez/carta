import { formatoEspera } from './espera';
import estilos from './Reloj.module.css';

/**
 * «2:35» con cada cifra en una caja del mismo ancho, para que el texto no salte cada segundo. DM Sans no trae cifras tabulares
 * (`font-variant-numeric: tabular-nums` no hace nada: medido en Chromium, «1:11» medía 20 px y «0:00», 37). Es sólo lo que se
 * ve: quien lo use lo marca `aria-hidden` y le da al lector de pantalla los minutos.
 */
export function Reloj({ segundos }: { segundos: number }) {
  return (
    <span className={estilos.reloj}>
      {Array.from(formatoEspera(segundos), (c, i) => (
        <span key={i} className={c === ':' ? undefined : estilos.cifra}>
          {c}
        </span>
      ))}
    </span>
  );
}
