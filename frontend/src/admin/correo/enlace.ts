/**
 * El enlace de un correo de Carta es `https://<dominio>/admin/correo#<pase>` (T-4.58): el pase va en el fragmento, que el
 * navegador nunca manda al servidor ni a otra página. Se lee una vez y sale de la barra, como el secreto de una llave
 * (`comensal/llave/enlace.ts`): no queda en el historial, en un enlace copiado ni en una captura. Vive sólo en la memoria de
 * la página, y ahí se queda: React puede pedirlo más de una vez antes de pintar.
 */
let leido: string | null = null;

export function leerPaseDelEnlace(): string | null {
  const crudo = window.location.hash.slice(1);
  if (!crudo) return leido;
  leido = crudo;
  try {
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
  } catch {
    // Un navegador que no deja cambiar la barra: el pase no se guarda en ningún otro sitio.
  }
  return leido;
}
