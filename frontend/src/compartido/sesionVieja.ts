/**
 * Lo que el panel dejó en el origen de la carta cuando vivía en `carta.cooking/admin` (AC-43.12, ADR-023 §6.3): la
 * sesión de Firebase en IndexedDB, que cualquier script de la carta podría leer, y sus claves `carta.*`. Lo corre
 * `main.tsx` (nunca el panel) al arrancar y cada vez que se vuelve a la pestaña, porque una pestaña vieja del panel
 * puede volver a escribirlo.
 *
 * Reglas: nada se espera (la carta se pinta sin mirar esto), nada lanza, y no se toca lo del comensal, cuyas claves
 * son `carta:…` (con dos puntos; las del panel, con punto). Sin importar Firebase: va en la entrada de la carta.
 */

/** Los nombres que usa el SDK de Firebase (`indexedDBLocalPersistence`), iguales en la versión de v0.2.0. */
const BASE = 'firebaseLocalStorageDb';
const ALMACEN = 'firebaseLocalStorage';
/** Las claves de `admin/almacen.ts`; `sesionVieja.test.ts` las ata a estos prefijos. */
const PREFIJOS_DEL_PANEL = ['carta.acceso.', 'carta.admin.', 'carta.alta.'];

type Ventana = Partial<Pick<Window, 'indexedDB' | 'localStorage' | 'sessionStorage'>>;

function borrarClaves(obtener: () => Storage | undefined): void {
  try {
    const almacen = obtener();
    if (!almacen) return;
    // De atrás hacia delante: borrar corre los índices de las que siguen.
    for (let i = almacen.length - 1; i >= 0; i -= 1) {
      const clave = almacen.key(i);
      if (clave !== null && PREFIJOS_DEL_PANEL.some((p) => clave.startsWith(p))) almacen.removeItem(clave);
    }
  } catch {
    // Almacenamiento bloqueado: no hay nada que la carta pueda leer ni borrar.
  }
}

/**
 * Vacía el almacén, **nunca** borra la base: un `deleteDatabase` se queda bloqueado mientras una pestaña vieja la
 * tenga abierta, y de ahí en adelante todo lo que la abra hace cola detrás. Sin número de versión, para no pedir un
 * `versionchange` que esa pestaña pueda frenar.
 */
function vaciarBase(ventana: Ventana): void {
  try {
    const peticion = ventana.indexedDB?.open(BASE);
    if (!peticion) return;
    // Sólo se dispara si la base no existía: se aborta, y no queda creada.
    peticion.onupgradeneeded = () => peticion.transaction?.abort();
    peticion.onerror = (evento) => evento.preventDefault();
    peticion.onsuccess = () => {
      const base = peticion.result;
      try {
        if (base.objectStoreNames.contains(ALMACEN)) base.transaction(ALMACEN, 'readwrite').objectStore(ALMACEN).clear();
      } catch {
        // La base se está cerrando: se intenta otra vez al volver a la pestaña.
      }
      // `close` espera a que termine la transacción ya pedida.
      base.close();
    };
  } catch {
    // Sin IndexedDB o con el almacenamiento bloqueado.
  }
}

export function vaciarSesionDelPanel(ventana: Ventana = window): void {
  borrarClaves(() => ventana.localStorage);
  borrarClaves(() => ventana.sessionStorage);
  vaciarBase(ventana);
}

export function vigilarSesionDelPanel(ventana: Ventana & { document?: Document } = window): void {
  vaciarSesionDelPanel(ventana);
  const documento = ventana.document;
  documento?.addEventListener('visibilitychange', () => {
    if (documento.visibilityState === 'visible') vaciarSesionDelPanel(ventana);
  });
}
