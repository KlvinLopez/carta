// Los avisos de la política de seguridad de la página (T-4.42, ADR-023 §8). Cuando el navegador detiene algo, o sólo
// informa, despacha `securitypolicyviolation`. De ese evento salen tres cosas y nada más: la regla, si lo detuvo, y el
// archivo con su línea. Nunca `documentURI`, `referrer`, `blockedURI` ni `sample`: llevan la dirección de la página, que
// en la mesa incluye su código, y el texto detenido. Un evento que no despachó el navegador (`isTrusted`) no cuenta: lo
// armó un script de la página. Va en la entrada de las dos páginas: sin dependencias.

export interface AvisoDePolitica {
  readonly regla: string;
  readonly detuvo: boolean;
  /** La ruta de un archivo nuestro, u `otro`. */
  readonly archivo: string;
  readonly linea: number;
}

export type EventoDePolitica = Pick<SecurityPolicyViolationEvent, 'effectiveDirective' | 'disposition' | 'sourceFile' | 'lineNumber' | 'isTrusted'>;

export const OTRO = 'otro';
// Lo que construye Vite y el worker. Todo lo demás es `otro`: en un script en línea el navegador pone aquí la dirección
// del documento.
const NUESTRO = /^\/(?:(?:panel-)?assets\/[\w.-]+|sw\.js)$/;
// El navegador recorta la dirección de una extensión a su esquema, sin `://`.
const DE_UNA_EXTENSION = /^(?:(?:chrome|moz|safari|safari-web)-extension|webkit-masked-url)(?::|$)/i;
// El logo que el dueño puso en otra página: la política no deja cargarlo y la bienvenida enseña la inicial. Es lo normal en
// ese restaurante, no un ataque, y mandaría un aviso por cada comensal que entra. Una imagen no ejecuta nada.
const SIN_AVISO = 'img-src';
const FORMA_DE_REGLA = /^[a-z-]{1,40}$/;

function archivoDe(direccion: string, origen: string): string {
  try {
    const url = new URL(direccion);
    if (url.origin === origen && NUESTRO.test(url.pathname)) return url.pathname;
  } catch {
    // Vacía o recortada: no es un archivo nuestro.
  }
  return OTRO;
}

/** Lo que sale de una violación, o `null` si no la despachó el navegador, la causó una extensión suya o es una imagen. */
export function avisoDePolitica(evento: EventoDePolitica, origen: string): AvisoDePolitica | null {
  if (!evento.isTrusted || evento.effectiveDirective === SIN_AVISO || DE_UNA_EXTENSION.test(evento.sourceFile)) return null;
  const archivo = archivoDe(evento.sourceFile, origen);
  return {
    regla: FORMA_DE_REGLA.test(evento.effectiveDirective) ? evento.effectiveDirective : 'otra',
    detuvo: evento.disposition !== 'report',
    archivo,
    // La línea de un documento no dice nada de un archivo nuestro.
    linea: archivo === OTRO ? 0 : evento.lineNumber,
  };
}
