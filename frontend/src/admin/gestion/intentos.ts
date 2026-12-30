/**
 * Lo que se pidió crear y no se sabe si quedó (T-4.134): la clave del intento y lo mínimo para nombrarlo, nunca un
 * domicilio, un teléfono, un correo ni un código de mesa. Va en `localStorage`, así que lo comparten las pestañas del
 * panel y sobrevive a recargar: con la misma clave el servidor devuelve lo que ya creó y no crea otro.
 *
 * Es de quien lo pidió: lleva la huella de su cuenta y a otra no se le lee, se le borra. También se olvida al salir.
 */
const PREFIJO = 'carta.panel.intento.';
/** Menos que las 24 h que el servidor recuerda la clave (`idempotencia.VIGENCIA`): después, con ella crearía otro. */
export const VIGENCIA_INTENTO_MS = 23 * 60 * 60 * 1000;

export interface Intento {
  clave: string;
  /** `Date.now()` de la primera vez que se mandó. */
  desde: number;
  /** Lo mismo de la última vez que lo mandó un toque, si no fue la primera. */
  enviado?: number;
  datos: unknown;
  /** Con esta clave se mandaron cosas distintas; `datos` es sólo la última. */
  varios?: true;
  /** Cuándo se supo que quedó. Sirve a otra pestaña que ya tenía el formulario abierto y no se enteró. */
  quedo?: number;
  /** Lo que quedó, para volver a leerlo. */
  ids?: string[];
}

/** `no`: el servidor dijo que no y nada de lo mandado con esa clave quedó. Sólo se ve pasar; no se queda guardado. */
type Guardado = Intento & { de: string; no?: true };
type AlSaber = (como: 'quedo' | 'no', intento: Intento) => void;

/** Lo que no se pudo guardar: vale mientras dure la página. */
const aqui = new Map<string, string>();
const oyentes = new Map<string, Set<AlSaber>>();
/** La huella de la cuenta que está dentro. */
let cuenta = '';

/**
 * FNV-1a de 64 bits. No es la `huellaDeCuenta` de los avisos porque ésa espera al navegador (`crypto.subtle`) y esto se
 * lee al pintar por primera vez. Sólo compara: quien ya sabe el correo puede reconocerlo, como con aquélla.
 */
function huella(correo: string): string {
  let h = 0xcbf29ce484222325n;
  for (const b of new TextEncoder().encode(correo.trim().toLowerCase())) h = BigInt.asUintN(64, (h ^ BigInt(b)) * 0x100000001b3n);
  return h.toString(16);
}

/** Quién está dentro. Lo que dejó otra cuenta se borra aquí, aunque entre las dos se haya recargado la página. */
export function intentosDe(correo: string | null): void {
  cuenta = huella(correo ?? '');
  for (const lugar of lugares()) leerIntento(lugar);
}

function lugares(): string[] {
  try {
    return [...aqui.keys(), ...Object.keys(window.localStorage).flatMap((c) => (c.startsWith(PREFIJO) ? c.slice(PREFIJO.length) : []))];
  } catch {
    return [...aqui.keys()];
  }
}

function leer(lugar: string): string | null {
  try {
    return window.localStorage.getItem(PREFIJO + lugar) ?? aqui.get(lugar) ?? null;
  } catch {
    return aqui.get(lugar) ?? null;
  }
}

function escribir(lugar: string, guardado: Guardado): void {
  const crudo = JSON.stringify(guardado);
  try {
    window.localStorage.setItem(PREFIJO + lugar, crudo);
    aqui.delete(lugar);
  } catch {
    aqui.set(lugar, crudo);
  }
}

function borrar(lugar: string): void {
  aqui.delete(lugar);
  try {
    window.localStorage.removeItem(PREFIJO + lugar);
  } catch {
    // sin almacenamiento sólo estaba en la página
  }
}

function interpretar(crudo: string | null): Guardado | null {
  try {
    const v = JSON.parse(crudo ?? 'null') as Partial<Guardado> | null;
    if (!v || typeof v.clave !== 'string' || !v.clave || typeof v.desde !== 'number') return null;
    return {
      clave: v.clave,
      desde: v.desde,
      datos: v.datos,
      de: String(v.de),
      ...(typeof v.enviado === 'number' && { enviado: v.enviado }),
      ...(v.varios === true && { varios: true }),
      ...(typeof v.quedo === 'number' && { quedo: v.quedo }),
      ...(Array.isArray(v.ids) && { ids: v.ids.filter((id): id is string => typeof id === 'string') }),
      ...(v.no === true && { no: true }),
    };
  } catch {
    return null;
  }
}

const sinDueno = ({ de: _de, no: _no, ...intento }: Guardado): Intento => intento;

/** Lo de otra cuenta y lo vencido (o con el reloj movido) no se lee: se borra aquí. */
export function leerIntento(lugar: string): Intento | null {
  const g = interpretar(leer(lugar));
  if (!g) return null;
  const edad = Date.now() - g.desde;
  if (g.de !== cuenta || g.no || edad < 0 || edad >= VIGENCIA_INTENTO_MS) {
    borrar(lugar);
    return null;
  }
  return sinDueno(g);
}

function contar(g: Guardado | null, alSaber: AlSaber): void {
  if (!g || g.de !== cuenta) return;
  if (g.no) alSaber('no', sinDueno(g));
  else if (g.quedo !== undefined) alSaber('quedo', sinDueno(g));
}
const avisar = (lugar: string, g: Guardado) => oyentes.get(lugar)?.forEach((alSaber) => contar(g, alSaber));

export function guardarIntento(lugar: string, intento: Intento): void {
  const g = { ...intento, de: cuenta };
  escribir(lugar, g);
  avisar(lugar, g);
}

/** Sólo si sigue siendo el de esa clave: otra pestaña pudo empezar otro. */
export function olvidarIntento(lugar: string, clave: string): void {
  if (leerIntento(lugar)?.clave === clave) borrar(lugar);
}

/** El servidor dijo que no a todo lo que se mandó con esa clave: se dice a quien lo tenga en duda y se olvida. */
export function negarIntento(lugar: string, clave: string): void {
  const intento = leerIntento(lugar);
  if (intento?.clave !== clave) return;
  const g: Guardado = { ...intento, de: cuenta, no: true };
  escribir(lugar, g); // las otras pestañas lo oyen: olvidarlo a secas no les diría por qué
  borrar(lugar);
  avisar(lugar, g);
}

/** Se supo cómo terminó un intento en otra pestaña, o en una pantalla de ésta que ya se cerró. */
export function escucharIntento(lugar: string, alSaber: AlSaber): () => void {
  const deOtraPestana = (e: StorageEvent) => {
    if (e.key === PREFIJO + lugar) contar(interpretar(e.newValue), alSaber);
  };
  const suyos = oyentes.get(lugar) ?? new Set();
  oyentes.set(lugar, suyos.add(alSaber));
  window.addEventListener('storage', deOtraPestana);
  return () => {
    suyos.delete(alSaber);
    window.removeEventListener('storage', deOtraPestana);
  };
}

export function olvidarIntentos(): void {
  for (const lugar of lugares()) borrar(lugar);
}
