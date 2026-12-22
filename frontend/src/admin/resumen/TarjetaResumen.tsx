import { Boton, Tarjeta } from '../../compartido/componentes';
import r from './Resumen.module.css';
import type { Cuentas, ServicioResumen } from './servicio';
import { useResumen } from './useResumen';

const numero = (n: number) => n.toLocaleString('es-MX');

function Fila({ titulo, cuentas }: { titulo: string; cuentas: Cuentas | null }) {
  const valores = cuentas ? [cuentas.mesas, cuentas.comensales, cuentas.comandas].map(numero) : ['–', '–', '–'];
  return (
    <tr>
      <th scope="row" className={r.periodo}>
        {titulo}
      </th>
      {valores.map((valor, i) => (
        <td key={i} className={r.cifra}>
          {valor}
        </td>
      ))}
    </tr>
  );
}

/** Las tres cuentas de hoy y de la semana en curso (AC-24.3), y nada más: las métricas del piloto van en el reporte. */
export function TarjetaResumen({ servicio, rid }: { servicio: ServicioResumen; rid: string }) {
  const { estado, reintentar } = useResumen(servicio, rid);

  if (estado.tipo === 'error') {
    return (
      <Tarjeta className={r.tarjeta}>
        <div className={r.fallo} role="alert">
          <p>{estado.mensaje}</p>
          <Boton variante="secundario" compacto onClick={reintentar}>
            Reintentar
          </Boton>
        </div>
      </Tarjeta>
    );
  }

  const resumen = estado.tipo === 'listo' ? estado.resumen : null;
  return (
    <Tarjeta className={r.tarjeta}>
      <table className={r.tabla} aria-label="Tu restaurante hoy y esta semana" aria-busy={!resumen}>
        <thead>
          <tr>
            <td />
            <th scope="col">Mesas</th>
            <th scope="col">Comensales que entraron</th>
            <th scope="col">Comandas</th>
          </tr>
        </thead>
        <tbody>
          <Fila titulo="Hoy" cuentas={resumen?.hoy ?? null} />
          <Fila titulo="Esta semana" cuentas={resumen?.semana ?? null} />
        </tbody>
      </table>
    </Tarjeta>
  );
}
