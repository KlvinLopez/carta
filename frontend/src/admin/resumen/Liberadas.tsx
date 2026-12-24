import { useState } from 'react';

import { Boton } from '../../compartido/componentes';
import { formatearPrecio } from '../menu/tipos';
import r from './Resumen.module.css';
import type { Liberadas as Datos } from './servicio';

/** Cuántas se ven sin desplegar: la tarjeta va encima del menú y no puede empujarlo fuera [supuesto]. */
export const A_LA_VISTA = 3;

export const TITULO = 'Se liberaron sin cobrar';

const enUTC = (fecha: string) => new Date(`${fecha}T00:00:00Z`);
const escrito = (fecha: string, formato: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('es-MX', { ...formato, timeZone: 'UTC' }).format(enUTC(fecha));

/**
 * El día de una mesa, visto desde `hoy` (los dos ya en la zona del restaurante): «hoy», el nombre del día en los seis
 * anteriores, y más atrás con la fecha, que un «sábado» a secas se confundiría con el último.
 */
function cuando(dia: string, hoy: string): string {
  const hace = Math.round((enUTC(hoy).getTime() - enUTC(dia).getTime()) / 86_400_000);
  if (hace === 0) return 'hoy';
  if (hace < 7) return escrito(dia, { weekday: 'long' });
  return escrito(dia, { day: 'numeric', month: 'short' });
}

/** Las mesas que se liberaron con consumo sin cobrar (AC-29.18). Sin ninguna, nada. Dice lo que pasó, sin juzgar. */
export function ListaLiberadas({ datos }: { datos: Datos }) {
  const [todas, setTodas] = useState(false);
  const { mesas, hay_mas: hayMas, hoy } = datos;
  if (mesas.length === 0) return null;
  const visibles = todas ? mesas : mesas.slice(0, A_LA_VISTA);

  return (
    <section className={r.liberadas}>
      <h2 className={r.titulo} id="titulo-liberadas">
        {TITULO}
      </h2>
      <p className={r.nota}>Últimos 30 días</p>
      <ul className={r.lista} id="lista-liberadas" aria-labelledby="titulo-liberadas">
        {visibles.map((m, i) => (
          <li key={i} className={r.renglon}>
            Mesa {m.mesa} · {cuando(m.dia, hoy)}, {m.hora} · {m.fuiste_tu ? 'Tú' : (m.quien ?? 'El encargado')} ·{' '}
            <span className={r.monto}>{formatearPrecio(m.sin_pagar_centavos / 100)}</span>
          </li>
        ))}
      </ul>
      {hayMas && <p className={r.nota}>Hubo más de {mesas.length}; aquí van las más recientes.</p>}
      {mesas.length > A_LA_VISTA && (
        <Boton variante="secundario" compacto aria-expanded={todas} aria-controls="lista-liberadas" onClick={() => setTodas(!todas)}>
          {todas ? 'Ver menos' : `Ver las ${mesas.length}`}
        </Boton>
      )}
    </section>
  );
}
