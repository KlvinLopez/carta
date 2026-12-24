// La carta vacía lo que el panel dejó en su origen cuando vivía en `carta.cooking/admin` (AC-43.12, ADR-023 §6.3).
// jsdom no trae IndexedDB: el de aquí imita lo que importa (abrir sin versión, `upgradeneeded` sólo si la base no
// existe, `abort`, `clear`). Con un IndexedDB de verdad se comprueba en el navegador.
import { describe, expect, it, vi } from 'vitest';

import { CLAVE_ALTA, CLAVE_CORREO, CLAVE_RESTAURANTE } from '../admin/almacen';
import { vaciarSesionDelPanel, vigilarSesionDelPanel } from './sesionVieja';

const BASE = 'firebaseLocalStorageDb';
const ALMACEN = 'firebaseLocalStorage';

/** Un IndexedDB con las bases que se le den: nombre → almacenes → registros. */
function indexedDbFalso(bases: Record<string, Record<string, unknown[]>> = {}) {
  const datos = new Map(Object.entries(bases).map(([n, almacenes]) => [n, new Map(Object.entries(almacenes))]));
  const aperturas: { nombre: string; version: number | undefined }[] = [];
  let abiertas = 0;
  const borrar = vi.fn();
  const indexedDB = {
    deleteDatabase: borrar,
    open(nombre: string, version?: number) {
      aperturas.push({ nombre, version });
      const peticion: Record<string, unknown> = {};
      queueMicrotask(() => {
        let base = datos.get(nombre);
        if (!base) {
          let abortada = false;
          peticion.transaction = { abort: () => (abortada = true) };
          (peticion.onupgradeneeded as (() => void) | undefined)?.();
          if (abortada) {
            (peticion.onerror as ((e: unknown) => void) | undefined)?.({ preventDefault: () => undefined });
            return;
          }
          base = new Map();
          datos.set(nombre, base);
        }
        abiertas += 1;
        const almacenes = base;
        peticion.result = {
          objectStoreNames: { contains: (a: string) => almacenes.has(a) },
          // Como en el navegador: sin pedir `readwrite` la transacción es de sólo lectura y `clear` lanza.
          transaction: (almacen: string, modo: IDBTransactionMode = 'readonly') => ({
            objectStore: () => ({
              clear: () => {
                if (modo !== 'readwrite') throw new DOMException('sólo lectura', 'ReadOnlyError');
                almacenes.set(almacen, []);
              },
            }),
          }),
          close: () => void (abiertas -= 1),
        };
        (peticion.onsuccess as (() => void) | undefined)?.();
      });
      return peticion;
    },
  };
  return { indexedDB: indexedDB as unknown as IDBFactory, datos, aperturas, borrar, abiertas: () => abiertas };
}

function almacenFalso(inicial: Record<string, string> = {}): Storage {
  const datos = new Map(Object.entries(inicial));
  return {
    get length() {
      return datos.size;
    },
    key: (i: number) => [...datos.keys()][i] ?? null,
    getItem: (k: string) => datos.get(k) ?? null,
    setItem: (k: string, v: string) => void datos.set(k, v),
    removeItem: (k: string) => void datos.delete(k),
    clear: () => datos.clear(),
  };
}

const sesionDeFirebase = () => ({ [BASE]: { [ALMACEN]: [{ fbase_key: 'firebase:authUser:k:[DEFAULT]', value: { refreshToken: 'r' } }] } });
const soltar = () => new Promise((r) => setTimeout(r, 0));

const DEL_COMENSAL = {
  'carta:invitado:v1': '{}',
  'carta:orden:v1:abc': '{}',
  'carta:filtros:v1': '{}',
  'carta:propina:v1': '{}',
  'carta:armado:v1': '{}',
  'carta:recargado:x': '1',
  'otra.cosa': '1',
};

describe('lo que el panel dejó en la carta', () => {
  // @ac AC-43.12
  it('vacía el almacén de la sesión de Firebase sin borrar la base, y cierra su conexión', async () => {
    const falso = indexedDbFalso(sesionDeFirebase());
    vaciarSesionDelPanel({ indexedDB: falso.indexedDB, localStorage: almacenFalso(), sessionStorage: almacenFalso() });
    await soltar();
    expect([...falso.datos.keys()]).toEqual([BASE]);
    expect(falso.datos.get(BASE)!.get(ALMACEN)).toEqual([]);
    expect(falso.abiertas()).toBe(0);
    // Sin versión: pedir una versión nueva esperaría a que la pestaña vieja suelte la base.
    expect(falso.aperturas).toEqual([{ nombre: BASE, version: undefined }]);
    expect(falso.borrar).not.toHaveBeenCalled();
  });

  // @ac AC-43.12
  it('donde la base no existe, no la crea', async () => {
    const falso = indexedDbFalso();
    vaciarSesionDelPanel({ indexedDB: falso.indexedDB, localStorage: almacenFalso(), sessionStorage: almacenFalso() });
    await soltar();
    expect([...falso.datos.keys()]).toEqual([]);
  });

  // @ac AC-43.12
  it('una base sin ese almacén se deja como está y se cierra', async () => {
    const falso = indexedDbFalso({ [BASE]: { otro: [1] } });
    vaciarSesionDelPanel({ indexedDB: falso.indexedDB, localStorage: almacenFalso(), sessionStorage: almacenFalso() });
    await soltar();
    expect(falso.datos.get(BASE)!.get('otro')).toEqual([1]);
    expect(falso.abiertas()).toBe(0);
  });

  // @ac AC-43.12
  it('quita las claves del panel de los dos almacenamientos y no toca las del comensal', () => {
    const delPanel = { [CLAVE_CORREO]: 'c', [CLAVE_RESTAURANTE]: 'r', [CLAVE_ALTA]: 'a' };
    const local = almacenFalso({ ...delPanel, ...DEL_COMENSAL });
    const sesion = almacenFalso({ ...delPanel, ...DEL_COMENSAL });
    vaciarSesionDelPanel({ localStorage: local, sessionStorage: sesion });
    for (const almacen of [local, sesion]) {
      for (const clave of Object.keys(delPanel)) expect(almacen.getItem(clave)).toBeNull();
      for (const clave of Object.keys(DEL_COMENSAL)) expect(almacen.getItem(clave)).not.toBeNull();
      expect(almacen.length).toBe(Object.keys(DEL_COMENSAL).length);
    }
  });

  // @ac AC-43.12
  it('sin IndexedDB, con open que lanza o con el almacenamiento bloqueado no lanza nada', async () => {
    const bloqueada = {
      get indexedDB(): IDBFactory {
        throw new DOMException('bloqueado', 'SecurityError');
      },
      get localStorage(): Storage {
        throw new DOMException('bloqueado', 'SecurityError');
      },
      get sessionStorage(): Storage {
        throw new DOMException('bloqueado', 'SecurityError');
      },
    };
    expect(() => vaciarSesionDelPanel(bloqueada)).not.toThrow();
    expect(() => vaciarSesionDelPanel({})).not.toThrow();
    const rota = { open: () => { throw new DOMException('no', 'InvalidStateError'); } } as unknown as IDBFactory;
    expect(() => vaciarSesionDelPanel({ indexedDB: rota })).not.toThrow();
    await soltar();
  });

  // @ac AC-43.12
  it('con el almacenamiento bloqueado igual vacía la base', async () => {
    const falso = indexedDbFalso(sesionDeFirebase());
    vaciarSesionDelPanel({
      indexedDB: falso.indexedDB,
      get localStorage(): Storage {
        throw new DOMException('bloqueado', 'SecurityError');
      },
    });
    await soltar();
    expect(falso.datos.get(BASE)!.get(ALMACEN)).toEqual([]);
  });

  // @ac AC-43.12
  it('no espera nada: si IndexedDB nunca contesta, la llamada vuelve igual', () => {
    const colgada = { open: () => ({}) } as unknown as IDBFactory;
    expect(vaciarSesionDelPanel({ indexedDB: colgada })).toBeUndefined();
  });

  // @ac AC-43.12
  it('vacía al arrancar y cada vez que se vuelve a la pestaña, también si una pestaña vieja volvió a entrar', async () => {
    const falso = indexedDbFalso(sesionDeFirebase());
    let visibilidad: DocumentVisibilityState = 'visible';
    const documento = Object.assign(new EventTarget(), {});
    Object.defineProperty(documento, 'visibilityState', { get: () => visibilidad });
    const local = almacenFalso({ [CLAVE_RESTAURANTE]: 'r' });
    vigilarSesionDelPanel({ document: documento as unknown as Document, indexedDB: falso.indexedDB, localStorage: local, sessionStorage: almacenFalso() });
    await soltar();
    expect(falso.datos.get(BASE)!.get(ALMACEN)).toEqual([]);
    expect(local.getItem(CLAVE_RESTAURANTE)).toBeNull();

    const volver = async (a: DocumentVisibilityState) => {
      visibilidad = a;
      documento.dispatchEvent(new Event('visibilitychange'));
      await soltar();
    };
    // Se va a la pestaña vieja del panel (la carta queda oculta), entra ahí y vuelve.
    await volver('hidden');
    falso.datos.get(BASE)!.set(ALMACEN, [{ fbase_key: 'otra vez' }]);
    local.setItem(CLAVE_RESTAURANTE, 'r');
    expect(falso.datos.get(BASE)!.get(ALMACEN)).toHaveLength(1);
    await volver('visible');
    expect(falso.datos.get(BASE)!.get(ALMACEN)).toEqual([]);
    expect(local.getItem(CLAVE_RESTAURANTE)).toBeNull();
    expect(falso.aperturas).toHaveLength(2); // al arrancar y al volver; al ocultarse, no
  });

  // @ac AC-43.12
  it('por omisión usa la ventana real y no lanza en un navegador sin IndexedDB (jsdom)', () => {
    window.localStorage.setItem(CLAVE_RESTAURANTE, 'r');
    window.localStorage.setItem('carta:filtros:v1', '{}');
    const escucha = vi.spyOn(document, 'addEventListener');
    expect(() => vigilarSesionDelPanel()).not.toThrow();
    expect(window.localStorage.getItem(CLAVE_RESTAURANTE)).toBeNull();
    expect(window.localStorage.getItem('carta:filtros:v1')).toBe('{}');
    expect(escucha).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
    escucha.mockRestore();
    window.localStorage.clear();
  });
});
