// Lo que el worker de avisos le deja a la página de avisos (ADR-025 §3). Un worker no tiene `localStorage`, así que va
// en IndexedDB, que comparten los dos. Sólo se guardan avisos de comandas: ni el número de una prueba ni nada más.

export interface AvisoGuardado {
  titulo: string;
  cuerpo: string;
  restauranteId: string | null;
  /** Cuándo lo enseñó este teléfono, en milisegundos. */
  llego: number;
  /** Cuándo se tocó; sólo lo lleva el tocado. */
  tocadoEn?: number;
}

/** El último que llegó y el último que se tocó. */
export type CualAviso = 'ultimo' | 'tocado';

export interface AlmacenDeAvisos {
  guardar(cual: CualAviso, aviso: AvisoGuardado): Promise<void>;
  leer(cual: CualAviso): Promise<AvisoGuardado | null>;
  /** Al quitar el teléfono no queda nada que enseñar. */
  borrar(): Promise<void>;
}

const BASE = 'carta-avisos';
const CAJON = 'avisos';

export function almacenDeAvisos(fabrica: () => IDBFactory = () => indexedDB): AlmacenDeAvisos {
  function conElCajon<T>(modo: IDBTransactionMode, pedir: (cajon: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    return new Promise((resolver, rechazar) => {
      const apertura = fabrica().open(BASE, 1);
      apertura.onupgradeneeded = () => apertura.result.createObjectStore(CAJON);
      apertura.onerror = () => rechazar(apertura.error);
      apertura.onsuccess = () => {
        const base = apertura.result;
        const transaccion = base.transaction(CAJON, modo);
        const peticion = pedir(transaccion.objectStore(CAJON));
        transaccion.oncomplete = () => {
          base.close();
          resolver(peticion.result);
        };
        transaccion.onerror = transaccion.onabort = () => {
          base.close();
          rechazar(transaccion.error);
        };
      };
    });
  }
  return {
    guardar: async (cual, aviso) => void (await conElCajon('readwrite', (cajon) => cajon.put(aviso, cual))),
    leer: async (cual) => ((await conElCajon('readonly', (cajon) => cajon.get(cual))) as AvisoGuardado | undefined) ?? null,
    borrar: async () => void (await conElCajon('readwrite', (cajon) => cajon.clear())),
  };
}
