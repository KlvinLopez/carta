import { Boton, Tarjeta } from '../../compartido/componentes';
import { mensajeDe } from '../gestion/mensajes';
import { ListaLiberadas } from './Liberadas';
import r from './Resumen.module.css';
import type { Cuentas, ServicioResumen } from './servicio';
import { useLiberadas } from './useLiberadas';
import { useResumen } from './useResumen';

const ERROR = 'No pudimos cargar las cuentas de hoy.';
const ERROR_LIBERADAS = 'No pudimos cargar las mesas que se liberaron sin cobrar.';

const numero = (n: number) => n.toLocaleString('es-MX');

/** `2026-11-18` → «18 nov». Es un día suelto, ya en la zona del restaurante: se lee y se escribe en UTC. */
const dia = (fecha: string) =>
  new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${fecha}T00:00:00Z`));

function Fila({ titulo, cuentas, fecha }: { titulo: string; cuentas: Cuentas | null; fecha?: string }) {
  const valores = cuentas ? [cuentas.mesas, cuentas.comensales, cuentas.comandas].map(numero) : ['–', '–', '–'];
  return (
    <tr>
      <th scope="row" className={r.periodo}>
        {titulo} {fecha && <span className={r.fecha}>{dia(fecha)}</span>}
      </th>
      {valores.map((valor, i) => (
        <td key={i} className={r.cifra}>
          {valor}
        </td>
      ))}
    </tr>
  );
}

function Fallo({ mensaje, rol, reintentar }: { mensaje: string; rol: 'alert' | 'status'; reintentar: () => void }) {
  return (
    <div className={r.fallo} role={rol}>
      <p>{mensaje}</p>
      <Boton variante="secundario" compacto onClick={reintentar}>
        Reintentar
      </Boton>
    </div>
  );
}

type Props = { servicio: ServicioResumen; rid: string };

/**
 * La tarjeta de encima del menú: las tres cuentas de hoy y de la semana en curso (AC-24.3; las métricas del piloto
 * van en el reporte) y, al dueño, las mesas que se liberaron sin cobrar (AC-29.18). Son dos lecturas: ninguna espera a
 * la otra ni se la lleva al fallar. Una por restaurante (`key`): al cambiar no queda a la vista nada del anterior.
 */
export function TarjetaResumen(props: Props) {
  return <DeUnRestaurante key={props.rid} {...props} />;
}

function DeUnRestaurante({ servicio, rid }: Props) {
  const { estado, reintentar } = useResumen(servicio, rid);
  const liberadas = useLiberadas(servicio, rid);
  const mesas = liberadas.estado.tipo === 'listo' ? liberadas.estado.dato : null;
  const fallaron = liberadas.estado.tipo === 'error';

  if (estado.tipo === 'ausente' && !fallaron && !mesas?.mesas.length) return null;

  const resumen = estado.tipo === 'listo' ? estado.dato : null;
  return (
    <Tarjeta className={r.tarjeta}>
      {estado.tipo === 'error' && <Fallo rol="alert" mensaje={mensajeDe(estado.error, ERROR)} reintentar={reintentar} />}
      {(estado.tipo === 'cargando' || estado.tipo === 'listo') && (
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
            <Fila titulo="Hoy" cuentas={resumen?.hoy ?? null} fecha={resumen?.hoy.desde} />
            <Fila titulo="Esta semana" cuentas={resumen?.semana ?? null} />
          </tbody>
        </table>
      )}
      {fallaron && <Fallo rol="status" mensaje={ERROR_LIBERADAS} reintentar={liberadas.reintentar} />}
      {mesas && <ListaLiberadas datos={mesas} />}
    </Tarjeta>
  );
}
