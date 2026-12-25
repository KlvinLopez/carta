/**
 * El código de Google que carga el SDK de acceso, simulado (T-4.42): el cargador (`api.js`), su segundo archivo y las
 * páginas de `<proyecto>.firebaseapp.com`. Nada sale a internet: la CI no puede depender de Google, y aquí se le puede
 * cambiar el nombre a sus políticas, retrasar o cortar.
 *
 * Imita lo que importa para el arranque del panel y para entrar: los dos archivos en cadena, cada uno con su política de
 * Trusted Types (`gapi#gapi` y `goog#html`, los nombres del 23 de diciembre de 2026, ADR-023 §8), un script y un marco
 * puestos con ellas, y el camino de vuelta de la ventana y de la redirección. **No** imita la página de Google: al llegar
 * a ella, la persona ya entró.
 */

export const DOMINIO_DE_ACCESO = 'carta-guion.firebaseapp.com';
/** Los nombres de los que se ocupa este módulo; los otros dos del acceso son el proveedor de `frente.mjs`. */
export const DE_GOOGLE_CODIGO = ['apis.google.com', DOMINIO_DE_ACCESO];

// Las tres funciones corren en el navegador: se mandan como texto.

function cargador(politica, segundo) {
  window.__codigoDeGoogle = true;
  let regla = { createScriptURL: (texto) => texto };
  try {
    regla = window.trustedTypes?.createPolicy(politica, regla) ?? regla;
  } catch {
    // Con una lista cerrada y otro nombre, el de verdad tampoco avisa: sigue sin política y no llega a cargar nada.
  }
  window.gapi = {
    load(_que, { callback, ontimeout, timeout }) {
      const plazo = setTimeout(ontimeout, timeout);
      window.__gapiCargado = () => {
        clearTimeout(plazo);
        callback();
      };
      const guion = document.createElement('script');
      try {
        guion.src = regla.createScriptURL(segundo);
        document.head.append(guion);
      } catch {
        // Detenido por la política de la página: sólo queda el plazo.
      }
    },
  };
  window[new URL(document.currentScript.src).searchParams.get('onload')]?.();
}

function marcos(politica, origen, pendiente) {
  let regla = { createHTML: (texto) => texto };
  regla = window.trustedTypes?.createPolicy(politica, regla) ?? regla;
  class Iframe {
    constructor(marco) {
      this.listo = new Promise((ok) => marco.addEventListener('load', ok, { once: true }));
    }
    restyle() {
      return Promise.resolve();
    }
    ping(alContestar) {
      return this.listo.then(alContestar);
    }
    register(_tipo, manejar) {
      window.addEventListener('message', (evento) => {
        if (evento.origin === origen && evento.data?.eventId !== undefined) manejar({ authEvent: evento.data });
      });
      if (pendiente) queueMicrotask(() => manejar({ authEvent: pendiente }));
    }
    send(_tipo, _datos, contestar) {
      queueMicrotask(() => {
        try {
          contestar([{ webStorageSupport: true }]);
        } catch {
          // El SDK lanza también después de una buena respuesta.
        }
      });
    }
  }
  window.gapi.iframes = {
    CROSS_ORIGIN_IFRAMES_FILTER: {},
    Iframe,
    getContext: () => ({
      open({ where, url, attributes }, alAbrir) {
        const caja = document.createElement('div');
        caja.innerHTML = regla.createHTML('<iframe></iframe>');
        const marco = caja.firstChild;
        Object.assign(marco.style, attributes.style);
        const iframe = new Iframe(marco);
        marco.src = url;
        where.append(marco);
        return alAbrir(iframe);
      },
    }),
  };
  window.__gapiCargado();
}

const contarAQuienAbrio = (evento) => window.opener?.postMessage(evento, '*');

const llamar = (funcion, ...argumentos) => `(${funcion})(${argumentos.map((a) => JSON.stringify(a ?? null)).join(', ')});`;

export function codigoDeGoogle() {
  const estado = {
    /** Los nombres de sus dos políticas. */
    politicas: { cargador: 'gapi#gapi', marcos: 'goog#html' },
    /** El segundo archivo: `bien` o `cortado` (la petición se queda abierta y no llega nada, como con la red caída). */
    segundo: 'bien',
    /** Lo que tarda el segundo archivo, en ms. */
    demora: 0,
  };
  const peticiones = { cargador: 0, segundo: 0, ventana: 0, redireccion: 0 };
  /** Lo que Google le devolverá a la página cuando vuelva de una redirección. */
  let pendiente = null;

  /** `url` completa. Devuelve `{ estado, cabeceras, cuerpo }`, `null` si no contesta nunca. */
  async function responder(url) {
    const { hostname, pathname, searchParams } = new URL(url);
    const js = (cuerpo) => ({ estado: 200, cabeceras: { 'content-type': 'text/javascript' }, cuerpo });
    const html = (cuerpo) => ({ estado: 200, cabeceras: { 'content-type': 'text/html' }, cuerpo });
    if (hostname === 'apis.google.com') {
      if (pathname === '/js/api.js') {
        peticiones.cargador += 1;
        return js(llamar(cargador, estado.politicas.cargador, 'https://apis.google.com/_/scs/abc-static/_/js/k=gapi.guion/cb=gapi.loaded_0'));
      }
      peticiones.segundo += 1;
      if (estado.segundo === 'cortado') return null;
      if (estado.demora) await new Promise((listo) => setTimeout(listo, estado.demora));
      const evento = pendiente;
      pendiente = null;
      return js(llamar(marcos, estado.politicas.marcos, `https://${DOMINIO_DE_ACCESO}`, evento));
    }
    if (pathname === '/__/auth/handler') {
      const tipo = searchParams.get('authType');
      const evento = { type: tipo, eventId: searchParams.get('eventId'), urlResponse: url.split('?')[0], sessionId: 'sesion-de-guion', postBody: null, tenantId: null };
      if (tipo.endsWith('ViaRedirect')) {
        peticiones.redireccion += 1;
        pendiente = evento;
        return { estado: 302, cabeceras: { location: searchParams.get('redirectUrl') }, cuerpo: '' };
      }
      peticiones.ventana += 1;
      return html(`<!doctype html><title>Google</title><script>${llamar(contarAQuienAbrio, evento)}</script>`);
    }
    return html('<!doctype html><title>marco</title>');
  }

  return { estado, peticiones, responder };
}
