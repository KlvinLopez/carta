/**
 * El enlace del QR de una llave es `https://<dominio>/m/llave#<secreto>`: el secreto va en el fragmento, que el navegador nunca
 * manda al servidor (AC-42.11). Aquí se lee **una vez** y se borra de la barra con `history.replaceState` antes de pintar o
 * pedir nada, para que no quede en el historial, en un enlace copiado ni en una captura de pantalla. Vive sólo en la memoria
 * de la página: nunca en `localStorage`, `sessionStorage`, la copia de la orden ni el espejo del invitado.
 */

/** Forma del secreto (`secrets.token_urlsafe`): lo que no la tenga ni se manda. */
const FORMA_SECRETO = /^[A-Za-z0-9_-]{16,200}$/;

let leido: { secreto: string | null } | null = null;

export function leerLlaveDelEnlace(): string | null {
  const crudo = typeof window === 'undefined' ? '' : window.location.hash;
  if (crudo.length > 1) {
    // El fragmento sale de la barra antes que cualquier otra cosa; si el navegador no deja, igual no se vuelve a leer.
    try {
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    } catch {
      // Sin `history` (un entorno raro): el secreto no se guarda en ningún otro sitio.
    }
    const candidato = decodificar(crudo.slice(1));
    leido = { secreto: FORMA_SECRETO.test(candidato) ? candidato : null };
  }
  return leido?.secreto ?? null;
}

/** La pantalla ya se desmontó: el secreto sólo se recuerda mientras la página lo usa. */
export function soltarLlaveDelEnlace(): void {
  leido = null;
}

function decodificar(texto: string): string {
  try {
    return decodeURIComponent(texto);
  } catch {
    return '';
  }
}
