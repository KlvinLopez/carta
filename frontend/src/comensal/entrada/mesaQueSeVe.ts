import { ErrorApi } from '../../compartido/http';
import type { ServicioCuenta } from '../cuenta/servicioCuenta';
import type { ServicioOrden } from '../orden/servicioOrden';
import { dijoQueNo, esLaMesaCambiada, sinEnvoltura } from './errores';
import { PLAZO_DE_REPETIR_MS } from './repetirCambio';
import type { ComoSale, ServicioEntrada } from './servicio';

/**
 * AC-34.7: el teléfono tiene una cookie para todas sus pestañas. Si en otra pasó a otra mesa, lo que se toque en ésta saldría con
 * el pase de aquélla y lo haría allá. Aquí se pone en cada escritura la mesa que se veía al tocar, y es el único sitio donde se
 * reconoce que el servidor contestó que ya no es ésa: cada pantalla sólo se calla.
 */

/** En qué lugar recibe `ComoSale` y, para reconocer que se repite, sobre qué es (el primer argumento) y dónde va su clave. */
interface Escritura {
  como: number;
  sobreAlgo?: true;
  clave?: number;
}
/** `null`: no escribe en la mesa que se ve. Un método nuevo no compila hasta que se dice cuál de los dos es. */
type Escrituras<S> = { [M in keyof S]: Escritura | null };

export const DE_LA_ORDEN: Escrituras<ServicioOrden> = {
  agregar: { como: 4, sobreAlgo: true, clave: 3 },
  cambiar: { como: 2, sobreAlgo: true },
  quitar: { como: 1, sobreAlgo: true },
  confirmar: { como: 1, clave: 0 },
  deshacer: { como: 0 },
  noVoyAPedir: { como: 1, clave: 0 },
  llamarMesero: { como: 1, clave: 0 },
};
export const DE_LA_CUENTA: Escrituras<ServicioCuenta> = {
  obtener: null,
  cerrar: { como: 2 },
  cambiarPropina: { como: 1 },
  yaPague: { como: 0 },
  tomarCuenta: { como: 2, sobreAlgo: true },
};
export const DE_LA_ENTRADA: Escrituras<ServicioEntrada> = {
  // Ver una mesa, entrar a ella y unirse no son de la que se ve: dicen a cuál van. Al cambiarse, la que se deja la dice `cambio.ts`.
  ver: null,
  entrar: null,
  unirse: null,
  estado: null,
  abrirLinea: null,
  agregar: { como: 0 },
  noLoConozco: { como: 1, sobreAlgo: true },
  cambiarAlias: { como: 1 },
  salir: { como: 0 },
};

/** Lo que se tocó en una mesa que ya no es la del pase. */
export interface MesaCambiada {
  /** La que se veía al tocar. */
  sesion: string;
  /**
   * Se sabe que no se hizo en ninguna. Falso si el mismo toque pudo hacerse antes en la de entonces: era la repetición de algo
   * que se quedó sin respuesta, o salió detrás de lo que sí se hizo.
   */
  noSeHizo: boolean;
}

/** Lo que salió de esta pantalla y no se sabe si quedó, con la hora en que se supo. Vive con ella, sólo en memoria. */
export type EnDuda = Map<string, number>;

const huellaDe = ({ sobreAlgo, clave }: Escritura, sesion: string, metodo: string, argumentos: readonly unknown[]): string =>
  [sesion, metodo, sobreAlgo ? argumentos[0] : '', clave === undefined ? '' : argumentos[clave]].join(':');

/**
 * Lo que se intenta ahora pudo hacerse antes: es el mismo intento que se quedó sin respuesta. La clave dice cuál es; sin clave lo
 * es mientras se está repitiendo, y pasado ese plazo es otro toque.
 */
function pudoQuedarAntes(enDuda: EnDuda, huella: string, { clave }: Escritura): boolean {
  const desde = enDuda.get(huella);
  return desde !== undefined && (clave !== undefined || Math.abs(Date.now() - desde) < PLAZO_DE_REPETIR_MS);
}

/** Lo que se tocó y espera turno para salir: el método y con qué argumentos saldría. */
export type EnEspera = readonly [metodo: keyof typeof DE_LA_ORDEN | Exclude<keyof typeof DE_LA_CUENTA, 'obtener'>, ...argumentos: unknown[]];

/** La pantalla se fue a otra mesa y eso ya no sale. */
export function loQueNoSalio(sesion: string, enDuda: EnDuda, [metodo, ...argumentos]: EnEspera): MesaCambiada {
  const escritura = { ...DE_LA_ORDEN, ...DE_LA_CUENTA }[metodo] as Escritura;
  return { sesion, noSeHizo: !pudoQuedarAntes(enDuda, huellaDe(escritura, sesion, metodo, argumentos), escritura) };
}

/**
 * El mismo servicio, con la mesa que se ve en cada escritura. Quien lo llame desde un manejador lleva la de ese toque aunque la
 * petición salga después, de una cola o repitiéndose. `sesion` nula: no hay mesa a la vista, y va como siempre.
 */
export function conLaMesaQueSeVe<S extends object>(servicio: S, escrituras: Escrituras<S>, sesion: string | null, enDuda: EnDuda, alCambiar: (c: MesaCambiada) => void): S {
  if (sesion === null) return servicio;
  // Lo demás sigue siendo del servicio: leer no dice de qué mesa.
  const con = Object.create(servicio) as S;
  for (const [metodo, escritura] of Object.entries(escrituras) as [keyof S & string, Escritura | null][]) {
    if (!escritura) continue;
    const { como } = escritura;
    const escribir = async (...argumentos: unknown[]) => {
      const propio = argumentos[como] as ComoSale | undefined;
      const completos = Array.from({ length: como + 1 }, (_, i) => argumentos[i]);
      completos[como] = { ...propio, sesion };
      const huella = huellaDe(escritura, sesion, metodo, argumentos);
      try {
        const r = await (servicio[metodo] as (...a: unknown[]) => Promise<unknown>)(...completos);
        enDuda.delete(huella);
        return r;
      } catch (error) {
        if (esLaMesaCambiada(error)) alCambiar({ sesion, noSeHizo: !pudoQuedarAntes(enDuda, huella, escritura) && !propio?.sigueAOtra });
        else if (dijoQueNo(error) && !sinEnvoltura(error)) enDuda.delete(huella);
        // Un 401 y un 429 no la hicieron, pero tampoco dicen nada de la de antes.
        else if (!(error instanceof ErrorApi) || (error.estado !== 401 && error.estado !== 429)) enDuda.set(huella, Date.now());
        throw error;
      }
    };
    con[metodo] = escribir as S[typeof metodo];
  }
  return con;
}
