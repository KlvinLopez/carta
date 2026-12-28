import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { ErrorApi } from '../../compartido/http';
import { claseDeError, type ClaseError } from '../entrada/errores';
import { tranquiliza } from '../menu/filtros';
import type { PlatilloPublico } from '../menu/servicioMenu';
import { esPasajero, regresosDeLaRed, useReintentoSolo } from '../menu/useReintentoSolo';
import { sumarLoQueLleva } from './queLleva';
import { ID_PLATILLO, type PlatilloDetalle, type ServicioPlatillo } from './servicioPlatillo';

export type EstadoPlatillo =
  /** Sin nada que pintar todavía (enlace directo o recarga). */
  | { fase: 'cargando' }
  /**
   * El platillo, del servidor (`detalle`) o, mientras llega o si falla la red, el que el menú ya tenía. `dicho` es todo lo
   * que se ha dicho de él desde la última respuesta del servidor, cada vez con las marcas que ya había: se pregunta por
   * todos esos textos, no sólo por el que se ve.
   */
  | { fase: 'listo'; platillo: Visto; dicho: Visto[]; confirmado: boolean; aviso: AvisoDetalle | null }
  /** 404: no existe, está de baja o es de otro restaurante. */
  | { fase: 'no_existe' }
  | { fase: 'error'; clase: ClaseError; reintentarEn: number | null };

type Visto = PlatilloPublico & { categoria_nombre?: string | null };

export interface AvisoDetalle {
  clase: ClaseError;
  reintentarEn: number | null;
}

export interface OpcionesPlatillo {
  id: string;
  servicio: ServicioPlatillo;
  /** Lo que el menú ya trae de este platillo: se pinta al instante mientras llega el detalle. */
  enMemoria?: Visto | null;
  /** Avisa de cada lectura del menú, también de la que viene igual. Devuelve cómo dejar de escuchar. */
  alLeerElMenu?: (oyente: () => void) => () => void;
}

/**
 * Lo que dice un platillo, para comparar el del menú con el del detalle. Sin `disponible`, que siempre sale del menú, y un dato
 * que falta es lo mismo que uno nulo: la copia que guardó la versión anterior no trae los nuevos.
 */
function loQueDice({ disponible: _, ...platillo }: Visto): string {
  return JSON.stringify(Object.entries(platillo).filter(([, valor]) => valor != null).sort(([a], [b]) => (a < b ? -1 : 1)));
}

const noExiste = (error: unknown) => error instanceof ErrorApi && error.estado === 404;

/** Cada versión con lo que ya decían las de antes: sus alérgenos y lo que lleva suman, no quitan. */
function acumular(versiones: Visto[]): Visto[] {
  const dicho: Visto[] = [];
  for (const version of versiones) {
    const antes = dicho.at(-1);
    dicho.push(
      antes
        ? {
            ...version,
            alergenos: [...new Set([...antes.alergenos, ...version.alergenos])],
            que_lleva: sumarLoQueLleva(antes.que_lleva, version.que_lleva),
          }
        : version,
    );
  }
  return dicho;
}

/**
 * El detalle de un platillo. Con el platillo en memoria se pinta de inmediato y el servidor sólo lo
 * completa o lo corrige; sin él (enlace directo) hay un esqueleto. Un 404 es definitivo (nada de
 * «reintentar»); un fallo de red o un 429 con datos en memoria se avisa sin tapar el platillo.
 *
 * Con el platillo abierto el menú se vuelve a leer (AC-04.4). Si trae de este platillo algo que el detalle no decía, se
 * pinta y se le pregunta otra vez al servidor. **Mientras no conteste, lo que trae el menú suma y no quita**: cada worker
 * guarda el menú hasta 30 s, así que después de uno nuevo puede llegar uno viejo, y quitaría de la pantalla un alérgeno
 * que ya se había dicho (T-4.91), o algo de lo que lleva (T-4.82). Sólo la respuesta del servidor quita algo. Una etiqueta que
 * tranquiliza («Sin gluten») va al revés: sale sólo si la traen todas las versiones dichas, y la que se añade espera a que el
 * servidor la confirme.
 *
 * **Quién vuelve a preguntar: uno solo a la vez.**
 * - Tras un fallo pasajero, el reintento (`useReintentoSolo`, T-4.105), en silencio y cada vez más espaciado. El menú que llegue
 *   entretanto suma lo que traiga y no pregunta, ni aunque cambie: si lo hiciera, cada 25 s la espera empezaría de cero y un
 *   servidor caído, o que pidió esperar con `Retry-After`, recibiría más peticiones y no menos.
 * - Si no, cada lectura del menú, aunque venga igual: mientras el menú y el servidor no digan lo mismo (el restaurante pudo quitar
 *   algo y volverlo a poner, y el menú que llega entonces no se distingue del que ya estaba) o si el fallo no es pasajero, que el
 *   reintento no repite.
 *
 * **Una respuesta que salió antes del último cambio del menú no lo quita**: se suma a lo dicho y se pregunta otra vez. Un 404 de
 * antes tampoco: no quita el platillo, y se pregunta otra vez. El que salió después es definitivo.
 */
export function usePlatillo({ id, servicio, enMemoria = null, alLeerElMenu }: OpcionesPlatillo): { estado: EstadoPlatillo; reintentar: () => void } {
  const idValido = ID_PLATILLO.test(id);
  const [intento, setIntento] = useState(0);
  /** Lo que contestó el servidor a la última pregunta; `null` mientras se espera. */
  const [respuesta, setRespuesta] = useState<{ tipo: 'detalle'; detalle: PlatilloDetalle } | { tipo: 'no_existe' } | { tipo: 'fallo' } | null>(null);
  /** Por qué falló. Se queda mientras se vuelve a preguntar solo: si no, parpadearía. Uno nuevo empieza la espera del reintento de cero. */
  const [aviso, setAviso] = useState<(AvisoDetalle & { pasajero: boolean; salida: number | undefined }) | null>(null);
  /** Lo que se ha leído de él desde la última respuesta del servidor, tal como llegó. */
  const [versiones, setVersiones] = useState<Visto[]>(enMemoria ? [enMemoria] : []);
  const dicho = useMemo(() => acumular(versiones), [versiones]);
  const [huboDetalle, setHuboDetalle] = useState(false);

  // Se decide al pintar y no en un efecto: ni un cuadro sin lo que trae el menú.
  const delMenu = enMemoria && loQueDice(enMemoria);
  const noCoinciden = respuesta?.tipo === 'detalle' && delMenu !== null && delMenu !== loQueDice(respuesta.detalle);
  const sinContestar = respuesta === null || respuesta.tipo === 'fallo';
  const reintentandose = respuesta?.tipo === 'fallo' && aviso?.pasajero === true;
  const [vista, setVista] = useState(delMenu);
  if (delMenu !== vista) {
    setVista(delMenu);
    if (noCoinciden || (sinContestar && !reintentandose)) {
      setRespuesta(null);
      setIntento((n) => n + 1);
    }
  }
  // Se guarda la versión como llegó y no la suma: así se añade una vez y ningún texto puede hacer que esto se pinte sin fin.
  if (enMemoria && sinContestar && !versiones.some((v) => loQueDice(v) === delMenu)) setVersiones([...versiones, enMemoria]);
  // Se decide ya con lo que trajo esa lectura: si con ella coinciden, no hay nada que preguntar. Lo que se había dicho se queda
  // mientras tanto.
  const porConfirmar = noCoinciden || (respuesta?.tipo === 'fallo' && !reintentandose);
  const [lecturas, setLecturas] = useState({ hubo: 0, atendidas: 0 });
  if (lecturas.hubo !== lecturas.atendidas) {
    setLecturas({ ...lecturas, atendidas: lecturas.hubo });
    if (porConfirmar) setIntento((n) => n + 1);
  }

  // Cuántas veces ha cambiado lo que trae el menú, y no qué dice: A, B, A termina igual que empezó. Va antes de la carga, que lo lee.
  // Con `useLayoutEffect`, que corre en el mismo paso en que se pinta. Con `useEffect`, que corre después, una respuesta de antes
  // podía llegar en medio, pasar por nueva y callar el alérgeno que se acababa de pintar.
  const cambios = useRef(0);
  useLayoutEffect(() => void (cambios.current += 1), [delMenu]);

  // La carga y el reintento preguntan, reciben y fallan por el mismo sitio.
  const preguntar = async (signal: AbortSignal): Promise<PlatilloDetalle> => {
    for (;;) {
      const alSalir = cambios.current;
      const deAntes = () => !signal.aborted && alSalir !== cambios.current;
      let detalle: PlatilloDetalle;
      try {
        detalle = await servicio.platillo(id, signal);
      } catch (error) {
        if (noExiste(error) && deAntes()) continue;
        throw error;
      }
      if (!deAntes()) return detalle;
      setVersiones((antes) => [...antes, detalle]);
      setRespuesta((antes) => (antes?.tipo === 'detalle' ? null : antes)); // lo de antes ya no es todo lo dicho
    }
  };
  const recibir = (detalle: PlatilloDetalle) => {
    setRespuesta({ tipo: 'detalle', detalle });
    setVersiones([detalle]);
    setHuboDetalle(true);
    setAviso(null);
  };
  const fallar = (error: unknown, salida?: number) => {
    if (noExiste(error)) return setRespuesta({ tipo: 'no_existe' });
    setRespuesta({ tipo: 'fallo' });
    setAviso({ clase: claseDeError(error), reintentarEn: error instanceof ErrorApi ? error.reintentarEn : null, pasajero: esPasajero(error), salida });
  };

  useEffect(() => {
    if (!idValido) return;
    const control = new AbortController();
    setRespuesta((anterior) => (anterior?.tipo === 'fallo' ? null : anterior));
    // Antes de cada petición de la carga: un cambio del menú cancela este efecto, así que la que falle es la primera. En el
    // reintento la anota el gancho, antes de la primera: si falla la segunda, a lo sumo se repite antes (`useReintentoSolo`).
    const salida = regresosDeLaRed();
    preguntar(control.signal).then(
      (detalle) => {
        if (!control.signal.aborted) recibir(detalle);
      },
      (error: unknown) => {
        if (!control.signal.aborted) fallar(error, salida);
      },
    );
    return () => control.abort();
    // `preguntar`, `recibir` y `fallar` sólo usan lo de estas dependencias, `setState` y la cuenta de cambios.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, idValido, servicio, intento]);

  useReintentoSolo({ fallo: reintentandose ? aviso : null, pedir: preguntar, alLlegar: recibir, alRendirse: fallar });

  const reintentar = useCallback(() => {
    setAviso(null);
    setIntento((n) => n + 1);
  }, []);

  useEffect(
    () => (porConfirmar ? alLeerElMenu?.(() => setLecturas((x) => ({ ...x, hubo: x.hubo + 1 }))) : undefined),
    [porConfirmar, alLeerElMenu],
  );

  let estado: EstadoPlatillo;
  // Un id que no es un UUID no puede ser un platillo: el mismo 404, sin llamar a la API.
  if (!idValido || respuesta?.tipo === 'no_existe') estado = { fase: 'no_existe' };
  // El menú se vuelve a leer mientras se ve (AC-04.4): su `disponible` es más reciente que el del detalle ya pedido.
  else if (respuesta?.tipo === 'detalle') {
    const platillo = enMemoria ? { ...respuesta.detalle, disponible: enMemoria.disponible } : respuesta.detalle;
    estado = { fase: 'listo', platillo, dicho, confirmado: true, aviso: null };
  }
  else if (enMemoria) {
    estado = {
      fase: 'listo',
      platillo: {
        ...enMemoria,
        alergenos: dicho.at(-1)?.alergenos ?? [],
        que_lleva: dicho.at(-1)?.que_lleva,
        etiquetas: enMemoria.etiquetas.filter((etiqueta) => !tranquiliza(etiqueta) || dicho.every((d) => d.etiquetas.includes(etiqueta))),
      },
      dicho,
      confirmado: respuesta?.tipo === 'fallo',
      // Si falla al releer no se avisa: nada de lo que se había dicho se quitó, y se vuelve a preguntar solo.
      aviso: huboDetalle ? null : aviso,
    };
  } else if (aviso) estado = { fase: 'error', ...aviso };
  else estado = { fase: 'cargando' };
  return { estado, reintentar };
}
