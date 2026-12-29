import { useCallback, useRef, useState, type MutableRefObject } from 'react';

import { ErrorApi } from '../../compartido/http';
import { dijoQueNo, mensajeDe } from '../gestion/mensajes';
import { conPlazo } from '../gestion/plazo';
import { SIN_CONFIRMAR } from '../gestion/useGuardadoConDuda';
import type { ServicioMenu } from './servicio';
import type { Platillo } from './tipos';

/** Los dos interruptores de una fila. */
export type Campo = 'disponible' | 'activo';
const CAMPOS: Campo[] = ['disponible', 'activo'];

export const claveDe = (id: string, campo: Campo) => `${id} ${campo}`;

const NO_SE_SABE = 'No sabemos si se guardó. Por ahora se ve lo de antes.';

/** Lo que dice la fila cuando uno de sus interruptores no quedó como se tocó, o no se sabe. */
export interface Nota {
  texto: string;
  /** No se pudo leer cómo quedó: «Reintentar» lo lee. Si no, ya se sabe que sigue como antes, y se puede cerrar. */
  sinLeer: boolean;
}

/** Lo que dice esa fila: antes, lo que todavía no se sabe. */
export function notaDe(notas: ReadonlyMap<string, Nota>, id: string): Nota | undefined {
  const suyas = CAMPOS.flatMap((campo) => notas.get(claveDe(id, campo)) ?? []);
  return suyas.find((nota) => nota.sinLeer) ?? suyas[0];
}

/** Lo que se tocó y todavía no consta. */
interface Toque {
  /** Lo último que se tocó. */
  pedido: boolean;
  /** Lo último que confirmó el servidor. */
  confirmado: boolean;
  /** Sube con cada toque: lo que salió antes ya no pinta ni dice nada. */
  vuelta: number;
  mandando: boolean;
  /** Algo salió sin respuesta desde `confirmado`: ya no se sabe cómo está. */
  enDuda: boolean;
  /** No se pudo leer: se ve `confirmado`, y no hay nada en camino. */
  sinLeer: boolean;
}

/** Lo que se queda como se ve de un platillo que el servidor contestó entero. Se mira **al pintar**: dos respuestas pueden llegar juntas. */
export type Queda = (visto: Platillo, nuevo: Platillo) => Partial<Platillo>;
export const NADA: Queda = () => ({});
/** El lugar. En otra categoría, el que le dieron. */
export const conSuLugar: Queda = (visto, nuevo) => (visto.categoria_id === nuevo.categoria_id ? { orden: visto.orden } : {});

interface Opciones {
  servicio: ServicioMenu;
  /** Los de la lista ahora mismo. */
  platillos: MutableRefObject<Platillo[]>;
  aplicar: (id: string, parche: Partial<Platillo>) => void;
  /** Pone el platillo entero en la lista, menos lo que `queda` deje como se ve. */
  reemplazar: (nuevo: Platillo, queda?: Queda) => void;
  /** Si el lugar que conteste el servidor para uno de esa categoría puede ser el de antes. */
  ordenPorGuardarse: (categoriaId: string | null) => boolean;
  releer: (id: string) => Promise<Platillo | undefined>;
}

/**
 * «Disponible» y «Activo» (T-4.125). La fila cambia al tocar, y **nada detiene otro toque** (AC-47.21): de cada interruptor sale una
 * escritura a la vez, y al contestar sale lo último que se tocó, si es otra cosa. Dos a la vez podrían llegar al revés.
 *
 * Es la regla de `gestion/useGuardadoConDuda.ts`: sólo un 4xx (salvo 408 y 429) es un no, y la fila regresa y dice por qué. Con cualquier
 * otra cosa, o a los 15 s, se lee el platillo. Si ya es lo que se tocó, no se dice nada; si es lo de antes, se dice que no se pudo
 * confirmar; y si no se pudo leer, se ve lo último que confirmó el servidor y la fila dice que no se sabe.
 *
 * Lo que no cubre: una escritura dada por perdida a los 15 s que entre **después** de la siguiente (cuánto puede tardar: 02 §10.4).
 */
export function useInterruptores({ servicio, platillos, aplicar, reemplazar, ordenPorGuardarse, releer }: Opciones) {
  const toques = useRef(new Map<string, Toque>());
  /** Cuántas veces cambió la fila de cada platillo, por un toque o por algo que se guardó: una respuesta que salió antes puede ser vieja. */
  const cambios = useRef(new Map<string, number>());
  const [enCamino, setEnCamino] = useState<ReadonlySet<string>>(new Set());
  const [notas, setNotas] = useState<ReadonlyMap<string, Nota>>(new Map());

  const cambio = useCallback((id: string) => void cambios.current.set(id, (cambios.current.get(id) ?? 0) + 1), []);
  const marcar = useCallback((clave: string, en: boolean) => {
    setEnCamino((antes) => {
      if (antes.has(clave) === en) return antes;
      return en ? new Set(antes).add(clave) : new Set([...antes].filter((otra) => otra !== clave));
    });
  }, []);
  const anotar = useCallback((clave: string, nota: Nota | null) => {
    setNotas((antes) => {
      if (nota) return new Map(antes).set(clave, nota);
      return antes.has(clave) ? new Map([...antes].filter(([otra]) => otra !== clave)) : antes;
    });
  }, []);

  /** Los toques de ese platillo que cumplen algo. */
  const suyos = useCallback(
    (id: string, que: (t: Toque) => boolean) =>
      CAMPOS.flatMap((campo) => {
        const t = toques.current.get(claveDe(id, campo));
        return t && que(t) ? [{ campo, t }] : [];
      }),
    [],
  );
  const hayEnCamino = useCallback((id: string) => suyos(id, (t) => !t.sinLeer).length > 0, [suyos]);

  /**
   * Se llama al pedir algo de ese platillo. Lo que devuelve dice si desde entonces nada suyo cambió ni tiene un interruptor sin
   * confirmar: sólo así vale entera una respuesta. Si no, puede traerlo como estaba antes.
   */
  const desdeAqui = useCallback(
    (id: string) => {
      const salio = cambios.current.get(id);
      return () => cambios.current.get(id) === salio && suyos(id, () => true).length === 0;
    },
    [suyos],
  );

  /** Ya consta cómo está: se olvida lo que se tocó y lo que decía la fila. */
  const consta = useCallback(
    (id: string, campo: Campo) => {
      const clave = claveDe(id, campo);
      toques.current.delete(clave);
      marcar(clave, false);
      anotar(clave, null);
      cambio(id);
    },
    [anotar, cambio, marcar],
  );

  /** Lee cómo quedó. `error`: por qué no se sabe, o el «no» que contestó el servidor a lo último. */
  const aclarar = useCallback(
    async (id: string, campo: Campo, t: Toque, error?: unknown): Promise<void> => {
      const clave = claveDe(id, campo);
      const vuelta = t.vuelta;
      const salio = cambios.current.get(id);
      const hoy = await conPlazo(() => releer(id)).catch(() => undefined);
      if (t.vuelta !== vuelta || toques.current.get(clave) !== t) return; // se tocó otra vez, o ya consta
      const loDice = dijoQueNo(error) || (error instanceof ErrorApi && error.estado === 429); // éste, cuánto esperar
      if (!hoy) {
        t.sinLeer = true;
        marcar(clave, false);
        aplicar(id, { [campo]: t.confirmado });
        anotar(clave, { texto: loDice ? `${mensajeDe(error, '')} ${NO_SE_SABE}` : NO_SE_SABE, sinLeer: true });
        return;
      }
      // Mientras no se veía, su lugar pudo cambiar. No, si el orden pudo guardarse después de esta lectura.
      const conOrden = cambios.current.get(id) === salio && !ordenPorGuardarse(hoy.categoria_id ?? null);
      consta(id, campo);
      aplicar(id, { [campo]: hoy[campo], ...(conOrden && { orden: hoy.orden }) });
      if (hoy[campo] !== t.pedido) {
        anotar(clave, { texto: loDice ? mensajeDe(error, SIN_CONFIRMAR) : SIN_CONFIRMAR, sinLeer: false });
      }
    },
    [anotar, aplicar, consta, marcar, ordenPorGuardarse, releer],
  );

  /** Manda lo último que se tocó, hasta que conste o ya no se sepa. */
  const mandar = useCallback(
    async (id: string, campo: Campo, t: Toque): Promise<void> => {
      let vuelta: number;
      let porque: unknown;
      let rechazado: boolean;
      let respuesta: Platillo | null = null;
      let salio: number | undefined;
      t.mandando = true;
      do {
        vuelta = t.vuelta;
        rechazado = false;
        const valor = t.pedido;
        salio = cambios.current.get(id);
        try {
          respuesta = await conPlazo(async (signal) => {
            if (campo === 'activo' && !valor) return servicio.darDeBaja(id, signal).then(() => null);
            const r = await servicio.cambiarPlatillo(id, { [campo]: valor }, signal);
            if (r?.id !== id || typeof r[campo] !== 'boolean') throw new Error('respuesta ilegible');
            return r;
          });
          t.confirmado = respuesta ? respuesta[campo] : valor;
          t.enDuda = false;
        } catch (error) {
          porque = error;
          rechazado = dijoQueNo(error);
          if (!rechazado) t.enDuda = true;
        }
      } while (t.vuelta !== vuelta && (t.enDuda || t.pedido !== t.confirmado));
      t.mandando = false;

      if (t.enDuda) return aclarar(id, campo, t, porque);
      // Si entretanto cambió algo más de este platillo, la respuesta puede traerlo como estaba: sólo lo suyo.
      const alDia = !rechazado && cambios.current.get(id) === salio;
      consta(id, campo);
      if (respuesta && alDia && !hayEnCamino(id)) reemplazar(respuesta);
      else aplicar(id, { [campo]: t.confirmado });
      if (rechazado && t.vuelta === vuelta) anotar(claveDe(id, campo), { texto: mensajeDe(porque, SIN_CONFIRMAR), sinLeer: false });
    },
    [aclarar, anotar, aplicar, consta, hayEnCamino, reemplazar, servicio],
  );

  const poner = useCallback(
    async (id: string, campo: Campo, valor: boolean): Promise<void> => {
      const previo = platillos.current.find((p) => p.id === id);
      if (!previo) return;
      const clave = claveDe(id, campo);
      const t = toques.current.get(clave) ?? { pedido: valor, confirmado: previo[campo], vuelta: 0, mandando: false, enDuda: false, sinLeer: false };
      toques.current.set(clave, t);
      t.pedido = valor;
      t.vuelta += 1;
      t.sinLeer = false;
      cambio(id);
      anotar(clave, null);
      marcar(clave, true);
      aplicar(id, { [campo]: valor });
      if (!t.mandando) await mandar(id, campo, t);
    },
    [anotar, aplicar, cambio, mandar, marcar, platillos],
  );

  /** «Reintentar» de la fila: lee otra vez cómo quedó. No vuelve a mandar nada. */
  const reintentar = useCallback(
    (id: string) => Promise.all(suyos(id, (t) => t.sinLeer).map(({ campo, t }) => aclarar(id, campo, t))),
    [aclarar, suyos],
  );

  /**
   * Para la respuesta de otro guardado del mismo platillo (la hoja, la foto). Se llama al mandarlo, y lo que devuelve, al contestar: dice
   * qué se queda como se ve. Si entretanto se tocó un interruptor o se guardó el orden, puede traerlo como estaba antes.
   */
  const alGuardarOtraCosa = useCallback(
    (id: string) => {
      const salio = cambios.current.get(id);
      return (): Queda => {
        const seToco = cambios.current.get(id) !== salio || hayEnCamino(id);
        cambio(id);
        if (seToco) return (visto, nuevo) => ({ disponible: visto.disponible, activo: visto.activo, ...conSuLugar(visto, nuevo) });
        CAMPOS.forEach((campo) => consta(id, campo)); // el servidor acaba de decir cómo están
        return NADA;
      };
    },
    [cambio, consta, hayEnCamino],
  );

  return {
    poner,
    reintentar,
    alGuardarOtraCosa,
    desdeAqui,
    /** Se guardó otra cosa de ese platillo: lo que salió antes puede traerla como estaba. */
    cambio,
    /** ¿Tiene una escritura en camino? Lo demás del platillo espera a que conteste. */
    mandando: useCallback((id: string) => suyos(id, (t) => t.mandando).length > 0, [suyos]),
    /** Los interruptores (`claveDe`) de los que todavía no consta nada. */
    enCamino,
    notas,
    /** Quita lo que dice la fila, y sólo eso: si los dos interruptores dicen algo distinto, el otro todavía no se ha leído. */
    cerrarNota: useCallback((id: string, texto: string) => {
      const suyas = CAMPOS.map((campo) => claveDe(id, campo));
      setNotas((antes) => new Map([...antes].filter(([clave, nota]) => !suyas.includes(clave) || nota.texto !== texto)));
    }, []),
  };
}
