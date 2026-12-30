/**
 * El frente de `verificar-panel.mjs` (T-4.41): lo que en producción son Cloudflare y Google, en la máquina. Al final,
 * `abrirFrenteLocal`, el HTTPS que los demás guiones necesitan en WebKit (T-4.51).
 *
 * - **Dos nombres del mismo sitio y con HTTPS**, como en producción: `carta.test` y `panel.carta.test`. Con `localhost`
 *   y `panel.localhost` el navegador vería dos sitios distintos, y las cookies, `Sec-Fetch-Site` y las ventanas
 *   saldrían bien por la razón equivocada. El certificado es desechable, se crea en cada corrida en una carpeta
 *   temporal y el navegador lo acepta sólo por la huella de su llave (no apaga la verificación: con ella apagada no hay
 *   *service worker*).
 * - Reenvía a la API que diga `destino` (la de hoy, la de `v0.2.0` o la del filtro apagado), conservando el `Host`.
 * - Un proveedor de acceso simulado: las direcciones de Google que usa el SDK resuelven aquí. Todo lo demás no resuelve.
 * - Puede ir lento (`retraso`; `retrasoDeDocumentos`, sólo el HTML) o cortarse (`cortado`), y anota cada petición que le llega.
 */
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { secreto } from './comun.mjs';
import { codigoDeGoogle, DE_GOOGLE_CODIGO, DOMINIO_DE_ACCESO } from './google.mjs';

export const HOST_CARTA = 'carta.test';
export const HOST_PANEL = 'panel.carta.test';
const DE_GOOGLE = ['identitytoolkit.googleapis.com', 'securetoken.googleapis.com', ...DE_GOOGLE_CODIGO];

/** Lo que la API necesita para que el panel pueda hablar con el proveedor (como en producción). */
export const POLITICA_DE_ACCESO = {
  FIREBASE_CSP_CONNECT_SRC: 'https://identitytoolkit.googleapis.com https://securetoken.googleapis.com',
  FIREBASE_CSP_SCRIPT_SRC: 'https://apis.google.com',
  FIREBASE_CSP_FRAME_SRC: `https://${DOMINIO_DE_ACCESO}`,
};

/** La configuración pública de un proyecto que no existe, para construir las dos versiones del panel. */
export const PROVEEDOR_FALSO = {
  VITE_FIREBASE_API_KEY: 'clave-falsa-de-guion',
  VITE_FIREBASE_AUTH_DOMAIN: DOMINIO_DE_ACCESO,
  VITE_FIREBASE_PROJECT_ID: 'carta-guion',
  VITE_FIREBASE_APP_ID: '1:1:web:guion',
};

export const CORREO_DE_LA_DUENA = 'duena@ejemplo.com';

/** Con forma de token de sesión, armado al correr: es el que la API de los guiones acepta como dueño. */
export function tokenDeDuena() {
  const parte = (objeto) => Buffer.from(JSON.stringify(objeto)).toString('base64url');
  const ahora = Math.floor(Date.now() / 1000);
  const datos = { sub: 'duena', user_id: 'duena', email: CORREO_DE_LA_DUENA, iat: ahora, auth_time: ahora, exp: ahora + 3600, firebase: { sign_in_provider: 'password' } };
  return secreto([parte({ alg: 'RS256', typ: 'JWT' }), parte(datos), randomBytes(32).toString('base64url')].join('.'), 'token');
}

/** Las variables del navegador sin las del proxy de la máquina: los nombres de aquí no salen a la red. */
const sinProxy = () => Object.fromEntries(Object.entries(process.env).filter(([nombre]) => !/proxy/i.test(nombre)));

function certificado(carpeta, nombres = [HOST_CARTA, HOST_PANEL, ...DE_GOOGLE]) {
  const llave = join(carpeta, 'llave.pem');
  const cert = join(carpeta, 'cert.pem');
  execFileSync(
    'openssl',
    ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', llave, '-out', cert, '-subj', `/CN=${nombres[0]}`,
      '-addext', `subjectAltName=${nombres.map((n) => `DNS:${n}`).join(',')}`],
    { stdio: 'ignore', timeout: 60_000, killSignal: 'SIGKILL' },
  );
  const pem = readFileSync(cert);
  const huella = createHash('sha256').update(new X509Certificate(pem).publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
  return { key: readFileSync(llave), cert: pem, huella };
}

/** La API ya contestó (y confirmó), pero al navegador no le llega nada. */
const PERDIDA = 'perdida';

/** Pasa una petición a la API de `destino`, conservando el `Host`, como lo hace lo que va delante en producción. */
function pasarA(destino, peticion, salida, abiertas, alResponder = () => undefined) {
  const adentro = request(
    { host: '127.0.0.1', port: destino, method: peticion.method, path: peticion.url, headers: { ...peticion.headers, 'x-forwarded-proto': 'https' } },
    (respuesta) => {
      if (alResponder(respuesta.statusCode) === PERDIDA) return salida.destroy();
      salida.writeHead(respuesta.statusCode, respuesta.headers);
      salida.flushHeaders();
      respuesta.pipe(salida);
      // `pipe` no propaga un corte: sin esto, una respuesta a medias deja al navegador esperando.
      respuesta.on('close', () => respuesta.complete || salida.destroy());
    },
  );
  adentro.on('error', () => salida.destroy());
  abiertas.add(salida);
  salida.on('close', () => {
    abiertas.delete(salida);
    adentro.destroy();
  });
  peticion.pipe(adentro);
}

/**
 * El frente de los demás guiones **en WebKit** (T-4.51): WebKit no guarda una cookie `Secure` en `http://localhost`, y
 * las de Carta lo son, así que delante de uvicorn va un HTTPS con un certificado desechable para `localhost` y
 * `panel.localhost`, que el navegador acepta con `ignoreHTTPSErrors`. `destino` es el puerto de uvicorn; `cortado`
 * corta la red, y si `interceptar(peticion, salida, seguir)` devuelve `true`, contesta él en vez de la API (o la pasa
 * más tarde con `seguir`, o a otra API con `seguir(puerto)`).
 */
export async function abrirFrenteLocal() {
  const carpeta = mkdtempSync(join(tmpdir(), 'carta-frente-'));
  const borrar = () => rmSync(carpeta, { recursive: true, force: true });
  process.on('exit', borrar);
  const { key, cert } = certificado(carpeta, ['localhost', 'panel.localhost']);
  const estado = { destino: null, cortado: false, interceptar: null };
  const abiertas = new Set();
  const servidor = createServer({ key, cert }, (peticion, salida) => {
    if (estado.cortado) return peticion.socket.destroy();
    const seguir = (destino = estado.destino) => pasarA(destino, peticion, salida, abiertas);
    return estado.interceptar?.(peticion, salida, seguir) ? undefined : seguir();
  });
  await new Promise((listo) => servidor.listen(0, '127.0.0.1', listo));
  return {
    puerto: servidor.address().port,
    estado,
    /** Las conexiones que siguen abiertas (la línea de avisos dura minutos) se caen con la red. */
    cortarLoAbierto: () => abiertas.forEach((salida) => salida.destroy()),
    cerrar: () => {
      servidor.closeAllConnections();
      servidor.close();
      process.off('exit', borrar);
      borrar();
    },
  };
}

/**
 * El proveedor simulado. `token` es el que la API de los guiones acepta como dueño (el SDK lo manda tal cual). Lo que
 * un correo de verdad llevaría (el enlace) se queda en `enlaces`. Quien entra por la ventana de Google recibe
 * `<token>.ahora`, que la API de los guiones cuenta como recién entrado. `dominios`, desde dónde deja abrir su ventana.
 */
export function proveedor({ token, uid, dominios = [HOST_PANEL] }) {
  const enlaces = [];
  const desconocidas = [];
  /** `hastaElSegundoCanje`: el primer canje no se contesta hasta que llega otro, tarde lo que tarde la recarga que lo manda. */
  const demora = { ms: 0, hastaElSegundoCanje: false };
  let contestarElPrimero = null;
  /** Cada vez que alguien intenta canjear un código de enlace. Como el de verdad, cada código sirve una vez. */
  const canjes = [];
  const codigo = codigoDeGoogle();
  const correo = CORREO_DE_LA_DUENA;
  const respuesta = (ruta, cuerpo) => {
    if (ruta.endsWith('accounts:sendOobCode')) {
      enlaces.push(JSON.parse(cuerpo).continueUrl);
      return { email: correo };
    }
    if (ruta.endsWith('accounts:signInWithEmailLink')) {
      const { oobCode } = JSON.parse(cuerpo);
      const gastado = canjes.includes(oobCode);
      canjes.push(oobCode);
      if (gastado) return { error: { code: 400, message: 'INVALID_OOB_CODE' } };
      return { localId: uid, email: correo, idToken: token, refreshToken: 'refresco-de-guion', expiresIn: '3600', isNewUser: false };
    }
    if (ruta.endsWith('/v1/projects')) return { projectId: '1', authorizedDomains: dominios };
    if (ruta.endsWith('accounts:signInWithIdp')) {
      // Pasar por la ventana de Google es entrar ahora, la primera vez y al volver a hacerlo (`auth_time`).
      return { providerId: 'google.com', localId: uid, email: correo, emailVerified: true, idToken: `${token}.ahora`, refreshToken: 'refresco-de-guion', expiresIn: '3600', oauthIdToken: 'de-google' };
    }
    if (ruta.endsWith('accounts:lookup')) {
      return { users: [{ localId: uid, email: correo, emailVerified: true, validSince: '0', createdAt: '0', lastLoginAt: '0', providerUserInfo: [{ providerId: 'password', email: correo, federatedId: correo, rawId: correo }] }] };
    }
    if (ruta.endsWith('/token')) {
      return { access_token: token, id_token: token, refresh_token: 'refresco-de-guion', expires_in: '3600', token_type: 'Bearer', user_id: uid, project_id: '1' };
    }
    return null;
  };

  function atender(peticion, salida, cuerpo) {
    const ruta = peticion.url.split('?')[0];
    const abierto = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS' };
    if (peticion.method === 'OPTIONS') return salida.writeHead(204, abierto).end();
    if (DE_GOOGLE_CODIGO.includes(peticion.headers.host)) {
      // Lo que no contesta se queda abierto: así falla una red que se cae a media carga. Con `abierto`, `import()` también
      // puede cargarlo: si no llega, es que la política de la página lo vetó.
      return codigo.responder(`https://${peticion.headers.host}${peticion.url}`).then((r) => r && salida.writeHead(r.estado, { ...abierto, ...r.cabeceras }).end(r.cuerpo));
    }
    const datos = respuesta(ruta, cuerpo);
    if (!datos) desconocidas.push(`${peticion.headers.host}${ruta}`);
    const estado = datos ? (datos.error ? datos.error.code : 200) : 404;
    const contestar = () => salida.writeHead(estado, { ...abierto, 'content-type': 'application/json' }).end(JSON.stringify(datos ?? { error: { message: 'NOT_FOUND' } }));
    // El código ya quedó gastado al llegar la petición: lo que tarda es la respuesta, como con la red lenta.
    if (ruta.endsWith('accounts:signInWithEmailLink') && demora.hastaElSegundoCanje) {
      if (!contestarElPrimero) {
        contestarElPrimero = contestar;
        return;
      }
      contestarElPrimero();
      contestarElPrimero = null;
    }
    if (demora.ms) setTimeout(contestar, demora.ms);
    else contestar();
  }

  return { atender, enlaces, desconocidas, canjes, demora, codigo };
}

/** La regla de borde `la-carta-no-en-el-panel` (deploy/railway/README.md), que Cloudflare aplica antes de la aplicación. */
const niegaElBorde = (host, url) => host === HOST_PANEL && /^\/(?:(?:m|staff)(?:\/|$)|api\/v1\/(?:p|op)\/)/.test(url.split('?', 1)[0].toLowerCase());

export async function abrirFrente({ token, uid }) {
  const carpeta = mkdtempSync(join(tmpdir(), 'carta-frente-'));
  const borrar = () => rmSync(carpeta, { recursive: true, force: true });
  process.on('exit', borrar);
  const { key, cert, huella } = certificado(carpeta);
  const google = proveedor({ token, uid });

  /**
   * `alMandar(peticion)` corta una petición antes de la API (`'antes'`) o su respuesta después de que la API contestó
   * (`'despues'`); también puede cambiarle las cabeceras (T-4.134). Con una función, recibe la petición entera, corta, y le
   * entrega cómo dejarla llegar a la API más tarde: es la que sigue su camino cuando el navegador ya la dio por perdida (T-4.141).
   */
  const estado = { destino: null, retraso: 0, retrasoDeDocumentos: 0, cortado: false, borde: false, alMandar: null };
  /** Cada petición a la carta o al panel: lo que hace falta para saber qué mandó el navegador. */
  const peticiones = [];
  /** Las que siguen abiertas hacia la app: la línea de avisos dura minutos. */
  const abiertas = new Set();

  function retener(peticion, alTenerla) {
    const trozos = [];
    peticion.on('data', (trozo) => trozos.push(trozo));
    peticion.on('end', () => {
      const { method, url: path, headers } = peticion;
      peticion.socket.destroy();
      alTenerla(
        () =>
          new Promise((listo, mal) =>
            request({ host: '127.0.0.1', port: estado.destino, method, path, headers: { ...headers, 'x-forwarded-proto': 'https' } }, (r) => r.resume().on('end', () => listo(r.statusCode)))
              .on('error', mal)
              .end(Buffer.concat(trozos)),
          ),
      );
    });
  }

  function reenviar(peticion, salida) {
    const nombre = peticion.headers.host.replace(/:\d+$/, '');
    const anotada = { host: nombre, metodo: peticion.method, url: peticion.url, cabeceras: peticion.headers, estado: null };
    peticiones.push(anotada);
    if (estado.cortado) return peticion.socket.destroy();
    if (estado.borde && niegaElBorde(nombre, peticion.url)) {
      anotada.estado = 403;
      return salida.writeHead(403, { 'content-type': 'text/plain' }).end('negado por el borde');
    }
    const corte = estado.alMandar?.(peticion);
    if (corte === 'antes') return peticion.socket.destroy();
    if (typeof corte === 'function') return retener(peticion, corte);
    const enviar = () =>
      pasarA(estado.destino, peticion, salida, abiertas, (codigo) => {
        anotada.estado = codigo;
        return corte === 'despues' ? PERDIDA : undefined;
      });
    const esDocumento = String(peticion.headers.accept ?? '').includes('text/html');
    const retraso = Math.max(estado.retraso, esDocumento ? estado.retrasoDeDocumentos : 0);
    if (retraso) setTimeout(enviar, retraso);
    else enviar();
  }

  const servidor = createServer({ key, cert }, (peticion, salida) => {
    if (!DE_GOOGLE.includes(peticion.headers.host)) return reenviar(peticion, salida);
    const trozos = [];
    peticion.on('data', (trozo) => trozos.push(trozo));
    peticion.on('end', () => google.atender(peticion, salida, Buffer.concat(trozos).toString('utf8')));
  });
  await new Promise((listo) => servidor.listen(0, '127.0.0.1', listo));
  const { port: puerto } = servidor.address();

  const reglas = [
    `MAP ${HOST_CARTA} 127.0.0.1`,
    `MAP ${HOST_PANEL} 127.0.0.1`,
    ...DE_GOOGLE.map((nombre) => `MAP ${nombre} 127.0.0.1:${puerto}`),
    'MAP * ~NOTFOUND',
  ];

  return {
    puerto,
    carta: `https://${HOST_CARTA}:${puerto}`,
    panel: `https://${HOST_PANEL}:${puerto}`,
    /** Para `chromium.launch`. */
    opciones: {
      env: sinProxy(),
      args: [`--host-resolver-rules=${reglas.join(',')}`, `--ignore-certificate-errors-spki-list=${huella}`, '--no-proxy-server'],
    },
    google,
    peticiones,
    /** Un despliegue: el contenedor de antes se apaga y se lleva sus conexiones. */
    cortarLoAbierto: () => abiertas.forEach((salida) => salida.destroy()),
    estado,
    cerrar: () => {
      servidor.closeAllConnections();
      servidor.close();
      process.off('exit', borrar);
      borrar();
    },
  };
}
