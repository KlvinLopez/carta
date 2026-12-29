/**
 * Lo poco que el panel recuerda en el navegador. El ID token propio NUNCA va aquí (vive en
 * memoria, ver `acceso/Sesion.tsx`); Firebase guarda su sesión en IndexedDB por su cuenta.
 * Todo se borra al cerrar sesión: el siguiente usuario del dispositivo no hereda nada. Sólo se quedan `CLAVE_ENTRO` y
 * `CLAVE_LEIDOS`, que no dicen quién entró ni qué leyó.
 */

export const CLAVE_CORREO = 'carta.acceso.correo';
export const CLAVE_RESTAURANTE = 'carta.admin.restaurante';
/** Avance del asistente de alta (T-1.11): ids y paso, nunca el PIN ni el borrador. */
export const CLAVE_ALTA = 'carta.alta.progreso';

/**
 * «Ya entró alguna vez en esta dirección», para el aviso de que el panel estrena dirección (AC-43.13). No dice quién
 * ni sobrevive a otra cosa que el propio navegador. **Aviso de una versión:** se retira junto con `yaEntroAqui`,
 * `marcarEntrada` y el aviso de `PantallaAcceso` en la versión siguiente a v0.3.0 (04 §11, fila T-4.40).
 */
export const CLAVE_ENTRO = 'carta.panel.entro';

export function yaEntroAqui(): boolean {
  try {
    return window.localStorage.getItem(CLAVE_ENTRO) !== null;
  } catch {
    return false;
  }
}

export function marcarEntrada(): void {
  try {
    window.localStorage.setItem(CLAVE_ENTRO, '1');
  } catch {
    // sin almacenamiento, el aviso vuelve a salir la próxima vez
  }
}

/** El correo a medio camino «envié el enlace» → «abrí el enlace» caduca a los 15 minutos. */
export const VIGENCIA_CORREO_MS = 15 * 60 * 1000;

/** Correo guardado para completar el enlace; vive en `sessionStorage` (sólo esta pestaña). */
export function leerCorreoPendiente(ahora: number = Date.now()): string {
  try {
    const crudo = window.sessionStorage.getItem(CLAVE_CORREO);
    if (!crudo) return '';
    const { correo, hasta } = JSON.parse(crudo) as { correo?: unknown; hasta?: unknown };
    if (typeof correo === 'string' && typeof hasta === 'number' && hasta > ahora) return correo;
    window.sessionStorage.removeItem(CLAVE_CORREO);
  } catch {
    // Almacenamiento bloqueado o valor corrupto: se vuelve a pedir el correo.
  }
  return '';
}

export function guardarCorreoPendiente(correo: string | null, ahora: number = Date.now()): void {
  try {
    if (correo) {
      window.sessionStorage.setItem(
        CLAVE_CORREO,
        JSON.stringify({ correo, hasta: ahora + VIGENCIA_CORREO_MS }),
      );
    } else {
      window.sessionStorage.removeItem(CLAVE_CORREO);
    }
  } catch {
    // Ventana privada: se vuelve a pedir el correo.
  }
}

/** Restaurante que se miraba (comodidad por dispositivo; el servidor decide el acceso, AC-15.2). */
export function leerRestauranteElegido(): string | null {
  try {
    return window.localStorage.getItem(CLAVE_RESTAURANTE);
  } catch {
    return null;
  }
}

export function guardarRestauranteElegido(id: string): void {
  try {
    window.localStorage.setItem(CLAVE_RESTAURANTE, id);
  } catch {
    // sin almacenamiento: se vuelve al primero al recargar
  }
}

/** Para que el panel elija de nuevo (p. ej. antes de crear otro restaurante desde la pantalla del dado de baja). */
export function olvidarRestauranteElegido(): void {
  try {
    window.localStorage.removeItem(CLAVE_RESTAURANTE);
  } catch {
    // sin almacenamiento no había nada recordado
  }
}

/** El asistente de alta a medias es de quien lo empezó. */
export function olvidarAltaAMedias(): void {
  try {
    window.sessionStorage.removeItem(CLAVE_ALTA);
  } catch {
    // sin almacenamiento no había nada guardado
  }
}

/**
 * Los cambios de los textos legales que ya se dieron por leídos aquí (T-4.117): las claves que manda el servidor, que no
 * dicen quién ni qué. Cada una es de una persona, así que no se borran al salir: otra cuenta no las hereda, y a quien
 * vuelve no se le repite lo que ya leyó.
 */
export const CLAVE_LEIDOS = 'carta.panel.leidos';
const MAX_LEIDOS = 50;
/** Lo que no se pudo guardar: vale mientras dure la página. */
let leidosAqui: string[] = [];

export function leerLeidos(): string[] {
  try {
    const guardado: unknown = JSON.parse(window.localStorage.getItem(CLAVE_LEIDOS) ?? '[]');
    if (Array.isArray(guardado)) return [...new Set([...guardado.filter((c): c is string => typeof c === 'string'), ...leidosAqui])];
  } catch {
    // bloqueado o corrupto: queda lo de esta página
  }
  return leidosAqui;
}

export function anotarLeido(clave: string): void {
  try {
    window.localStorage.setItem(CLAVE_LEIDOS, JSON.stringify([...new Set([...leerLeidos(), clave])].slice(-MAX_LEIDOS)));
  } catch {
    leidosAqui = [...leidosAqui, clave]; // vuelve a salir en la próxima visita
  }
}

/**
 * La versión de los términos que esta pestaña ya le puso delante a quien entró (T-4.117): si se le pide otra, se le dice
 * que cambiaron (AC-49.20). Sólo el número, y se olvida al salir o al entrar otra cuenta.
 */
export const CLAVE_TERMINOS_VISTOS = 'carta.panel.terminos';
/** La que no se pudo guardar: vale mientras dure la página. */
let terminosVistosAqui: number | null = null;

export function leerTerminosVistos(): number | null {
  if (terminosVistosAqui !== null) return terminosVistosAqui;
  try {
    const version = Number(window.sessionStorage.getItem(CLAVE_TERMINOS_VISTOS));
    return Number.isInteger(version) && version >= 1 ? version : null;
  } catch {
    return null;
  }
}

export function anotarTerminosVistos(version: number): void {
  try {
    window.sessionStorage.setItem(CLAVE_TERMINOS_VISTOS, String(version));
    terminosVistosAqui = null;
  } catch {
    terminosVistosAqui = version;
  }
}

export function olvidarTerminosVistos(): void {
  terminosVistosAqui = null;
  try {
    window.sessionStorage.removeItem(CLAVE_TERMINOS_VISTOS);
  } catch {
    // sin almacenamiento sólo estaba en la página
  }
}

/** Cierre de sesión: no sobrevive nada de la cuenta anterior. */
export function borrarAlmacenDelPanel(): void {
  olvidarTerminosVistos();
  try {
    window.sessionStorage.removeItem(CLAVE_CORREO);
    window.sessionStorage.removeItem(CLAVE_ALTA);
    window.localStorage.removeItem(CLAVE_CORREO); // versión anterior guardaba aquí
    window.localStorage.removeItem(CLAVE_RESTAURANTE);
  } catch {
    // nada que borrar si el almacenamiento está bloqueado
  }
}
