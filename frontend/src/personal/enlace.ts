/**
 * «Usar este teléfono» (T-4.64, AC-41.15): el panel abre `https://<dominio>/staff/<slug>#pase=<secreto>` en este mismo
 * teléfono. El secreto va en el fragmento, que el navegador nunca manda al servidor. Aquí se lee **una vez** y sale de la
 * barra antes de pintar, de pedir nada y de que cargue Sentry (`main.tsx`), como el de una llave (`comensal/llave/enlace.ts`):
 * no queda en el historial, en un enlace copiado ni en una captura. Vive sólo en la memoria de la página; recargar lo pierde,
 * a propósito.
 */

/** `secreto` nulo: traía un enlace, pero sin la forma del nuestro. Ni se manda: no sirve. */
export interface EnlaceDeEsteTelefono {
  secreto: string | null;
}

const AREA_DEL_PERSONAL = /^\/+staff(?:\/|$)/i;
/** `secrets.token_urlsafe(32)`. */
const FORMA_SECRETO = /^[A-Za-z0-9_-]{43}$/;

let leido: EnlaceDeEsteTelefono | null = null;

export function leerEnlaceDeEsteTelefono(): EnlaceDeEsteTelefono | null {
  // El fragmento de otra área es suyo (`/m/llave#…`): ni se lee ni se quita.
  if (!AREA_DEL_PERSONAL.test(window.location.pathname) || window.location.hash.length < 2) return leido;
  const crudo = window.location.hash.slice(1);
  try {
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
  } catch {
    // Un navegador que no deja cambiar la barra: el secreto no se guarda en ningún otro sitio.
  }
  if (crudo.startsWith('pase=')) {
    const secreto = crudo.slice('pase='.length);
    leido = { secreto: FORMA_SECRETO.test(secreto) ? secreto : null };
  }
  return leido;
}

/** Ya se usó, no sirvió o la persona dijo que no: no se recuerda más. */
export function soltarEnlaceDeEsteTelefono(): void {
  leido = null;
}
