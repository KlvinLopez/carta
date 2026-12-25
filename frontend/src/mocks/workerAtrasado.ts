import type { ComandasOp, Leida, MesasOp } from '../personal/servicio';
import type { OpSimulado } from './servicioOpSimulado';

/** Lo que el servidor da por buena una copia que no es la versión esperada (`PUERTA_VERSION_S`, `app/services/sesion.py`). */
export const PUERTA_VERSION_MS = 250;

export interface WorkerAtrasado {
  /** Cuántas veces leyó la base porque no tenía la versión que le pidieron. */
  forzadas: number;
  /** La versión que esperaba cada lectura que le tocó. */
  pedidas: { ruta: 'mesas' | 'comandas'; esperada: string | null }[];
  /** Ya procesó los avisos: su copia es la vigente. */
  ponerseAlDia(): Promise<void>;
}

/**
 * Desde ahora las lecturas del piso que se digan las contesta «el otro worker»: tiene en memoria la foto de este momento y
 * no se entera de ningún aviso (T-4.87). Con `X-Carta-Version` hace lo que el servidor (`sesion.Vuelo`); sin ella,
 * contesta con su copia. La línea sigue en el worker al día.
 */
export async function atrasarLecturas(op: OpSimulado, rutas: ('mesas' | 'comandas')[]): Promise<WorkerAtrasado> {
  const { mesas, comandas } = op.servicio;
  const leer = async () => {
    const [m, c] = [await mesas(null), await comandas(null)];
    if (m.sinCambios || c.sinCambios) throw new Error('sin copia');
    return { m, c, empezo: Date.now() };
  };
  let copia = await leer();
  const worker: WorkerAtrasado = {
    forzadas: 0,
    pedidas: [],
    ponerseAlDia: async () => {
      copia = await leer();
    },
  };
  const contestar = async <T extends MesasOp | ComandasOp>(ruta: 'mesas' | 'comandas', etag: string | null, esperada: string | null): Promise<Leida<T>> => {
    worker.pedidas.push({ ruta, esperada });
    if (esperada !== null && esperada !== copia.m.etag && Date.now() - copia.empezo >= PUERTA_VERSION_MS) {
      worker.forzadas += 1;
      copia = await leer();
    }
    const r = ruta === 'mesas' ? copia.m : copia.c;
    if (etag === r.etag) return { sinCambios: true, fecha: null, version: r.version };
    return structuredClone(r) as Leida<T>;
  };
  if (rutas.includes('mesas')) op.servicio.mesas = (etag, _signal, esperada = null) => contestar<MesasOp>('mesas', etag, esperada);
  if (rutas.includes('comandas')) op.servicio.comandas = (etag, _signal, esperada = null) => contestar<ComandasOp>('comandas', etag, esperada);
  return worker;
}
