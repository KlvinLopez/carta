/**
 * El HTTPS que va delante de uvicorn para los teléfonos simulados (T-4.100).
 *
 * Un teléfono no acepta una opción de línea de órdenes para confiar en un certificado, así que aquí hay una autoridad
 * desechable (`raiz.pem`, que se instala en el simulador) y un certificado firmado por ella, con lo que iOS exige (nombre
 * alternativo, uso `serverAuth` y vida corta). Se crean en cada corrida, en una carpeta temporal, y se borran al salir.
 *
 * - Los dos nombres son del mismo sitio, como en producción: `carta.test` y `panel.carta.test`.
 * - Anota cada petición (`peticiones`), con el cuerpo de las escrituras de la orden: es lo que el teléfono **mandó**, que
 *   no siempre es lo que se ve en su pantalla.
 * - Con `google` (el proveedor simulado de `frontend/scripts/frente.mjs`) contesta también por las direcciones de Google
 *   que usa el SDK de acceso. En un Mac el teléfono las busca por su nombre, en el 443 (`/etc/hosts`); Chrome de Android
 *   recibe en `opciones` a dónde ir y la huella del certificado, sin apagar la verificación.
 * - `estado.cortado` corta la red, `estado.callado` se traga todo sin cerrar nada (el módem que se quedó sin internet).
 * - `retener(cual)` deja en camino las peticiones que cumplan `cual` (la red lenta) hasta que se llame a lo que devuelve.
 * - `estado.sinCache(anotada)` manda `no-store` en lo que cumpla: para que el teléfono lo vuelva a pedir la próxima vez.
 */
import { execFileSync } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const HOST_CARTA = 'carta.test';
export const HOST_PANEL = 'panel.carta.test';
/** Fijo, porque entra en `DOMINIO` antes de que el frente exista. Fuera del rango de `puerto.mjs`. */
export const PUERTO_FRENTE = Number(process.env.PUERTO_FRENTE ?? '8443');
export const DE_GOOGLE = ['identitytoolkit.googleapis.com', 'securetoken.googleapis.com', 'apis.google.com'];

const openssl = (...args) => execFileSync('openssl', args, { stdio: 'ignore', timeout: 60_000, killSignal: 'SIGKILL' });

function autoridadDesechable(carpeta) {
  const en = (nombre) => join(carpeta, nombre);
  writeFileSync(
    en('ca.cnf'),
    '[req]\ndistinguished_name=dn\nx509_extensions=ca\nprompt=no\n[dn]\nCN=Carta (prueba desechable)\n[ca]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\n',
  );
  writeFileSync(
    en('hoja.cnf'),
    `basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=${[HOST_CARTA, HOST_PANEL, ...DE_GOOGLE].map((n) => `DNS:${n}`).join(',')}\n`,
  );
  openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '3', '-config', en('ca.cnf'), '-keyout', en('ca.key'), '-out', en('raiz.pem'));
  openssl('req', '-new', '-newkey', 'rsa:2048', '-nodes', '-subj', `/CN=${HOST_CARTA}`, '-keyout', en('hoja.key'), '-out', en('hoja.csr'));
  openssl('x509', '-req', '-in', en('hoja.csr'), '-CA', en('raiz.pem'), '-CAkey', en('ca.key'), '-CAcreateserial', '-days', '3', '-sha256', '-extfile', en('hoja.cnf'), '-out', en('hoja.pem'));
  const cert = readFileSync(en('hoja.pem'));
  const huella = createHash('sha256').update(new X509Certificate(cert).publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
  return { raiz: en('raiz.pem'), key: readFileSync(en('hoja.key')), cert, huella };
}

export async function abrirFrente({ puerto = PUERTO_FRENTE, google = null } = {}) {
  const carpeta = mkdtempSync(join(tmpdir(), 'carta-frente-telefonos-'));
  const borrar = () => rmSync(carpeta, { recursive: true, force: true });
  process.on('exit', borrar);
  const { raiz, key, cert, huella } = autoridadDesechable(carpeta);

  const estado = { destino: null, cortado: false, callado: false, sinCache: null };
  const peticiones = [];
  const abiertas = new Set();
  let retencion = null;
  /** Lo que ponen los guiones y no es de Carta: ruta → HTML, `{ tipo, cuerpo }`, o una función `(petición, salida)`. */
  const paginas = new Map();
  /** Páginas de Carta que un guion cambia: si la dirección trae la marca, su HTML pasa por la función `(html, ruta)`. */
  const reescrituras = new Map();

  const atender = (peticion, salida) => {
    if (DE_GOOGLE.includes(String(peticion.headers.host))) {
      if (!google) return salida.writeHead(503).end();
      const partes = [];
      peticion.on('data', (trozo) => partes.push(trozo));
      return peticion.on('end', () => google.atender(peticion, salida, Buffer.concat(partes).toString('utf8')));
    }
    if (paginas.has(peticion.url)) {
      const pagina = paginas.get(peticion.url);
      if (typeof pagina === 'function') return pagina(peticion, salida);
      const { tipo = 'text/html; charset=utf-8', cuerpo = pagina } = typeof pagina === 'string' ? {} : pagina;
      return salida.writeHead(200, { 'content-type': tipo }).end(cuerpo);
    }
    if (estado.cortado) return peticion.socket.destroy();
    const anotada = {
      t: Date.now(),
      host: String(peticion.headers.host ?? ''),
      metodo: peticion.method,
      ruta: peticion.url.split('?')[0],
      navegador: peticion.headers['user-agent'] ?? '',
      sitio: peticion.headers['sec-fetch-site'] ?? null,
      conCookie: Boolean(peticion.headers.cookie),
      estado: null,
      cuerpo: null,
    };
    peticiones.push(anotada);
    // Con `estado.anotarCierres` (T-4.111): por qué conexión llegó y cuándo se cerró su respuesta, entera o cortada.
    if (estado.anotarCierres) {
      anotada.conexion = peticion.socket.remotePort;
      salida.once('close', () => Object.assign(anotada, { cerrada: Date.now(), completa: salida.writableFinished }));
    }
    if (estado.callado) return undefined;
    if (retencion?.cual(anotada)) {
      anotada.retenida = true;
      return retencion.esperan.push(() => peticion.destroyed || pasar(peticion, salida, anotada));
    }
    // Con `estado.demorar` (T-4.111): cada una tarda lo suyo desde que llegó, como con una red lenta.
    const demora = estado.demorar?.(anotada) ?? 0;
    // Si al tocarle contestar la red está callada, su respuesta se pierde entera, también las cabeceras.
    if (demora > 0) return setTimeout(() => peticion.destroyed || estado.callado || pasar(peticion, salida, anotada), demora);
    return pasar(peticion, salida, anotada);
  };
  const pasar = (peticion, salida, anotada) => {
    const trozos = [];
    const cambia = [...reescrituras].find(([marca]) => peticion.url.includes(marca))?.[1];
    const cabeceras = { ...peticion.headers, 'x-forwarded-proto': 'https' };
    if (cambia) for (const c of ['accept-encoding', 'if-none-match', 'if-modified-since']) delete cabeceras[c];
    const adentro = request(
      { host: '127.0.0.1', port: estado.destino, method: peticion.method, path: peticion.url, headers: cabeceras, agent: false },
      (respuesta) => {
        anotada.estado = respuesta.statusCode;
        anotada.ms = Date.now() - anotada.t;
        if (cambia && String(respuesta.headers['content-type']).startsWith('text/html')) {
          const partes = [];
          respuesta.on('data', (trozo) => partes.push(trozo));
          return respuesta.on('end', () => {
            const cuerpo = cambia(Buffer.concat(partes).toString('utf8'), peticion.url);
            const suyas = { ...respuesta.headers, 'content-length': Buffer.byteLength(cuerpo) };
            delete suyas['transfer-encoding'];
            delete suyas.etag;
            salida.writeHead(respuesta.statusCode, suyas).end(cuerpo);
          });
        }
        salida.writeHead(respuesta.statusCode, { ...respuesta.headers, ...(estado.sinCache?.(anotada) && { 'cache-control': 'no-store' }) });
        salida.flushHeaders();
        // Cuándo salió cada mensaje de una línea en vivo: sirve para saber si tardó Carta o el teléfono.
        if (anotada.ruta.endsWith('/eventos') && anotada.metodo === 'GET') respuesta.on('data', (trozo) => (anotada.lineas ??= []).push([Date.now(), String(trozo)]));
        respuesta.on('data', (trozo) => estado.callado || salida.write(trozo));
        respuesta.on('close', () => estado.callado || (respuesta.complete ? salida.end() : salida.destroy()));
      },
    );
    adentro.on('error', () => estado.callado || salida.destroy());
    abiertas.add(salida);
    salida.on('close', () => {
      abiertas.delete(salida);
      adentro.destroy();
    });
    peticion.on('data', (trozo) => trozos.push(trozo));
    peticion.on('end', () => {
      const texto = Buffer.concat(trozos).toString('utf8');
      if (/\/orden\//.test(anotada.ruta)) anotada.cuerpo = texto || null;
    });
    return peticion.pipe(adentro);
  };
  const servidores = [];
  const escuchar = (en, donde) =>
    new Promise((listo, falla) => {
      const uno = createServer({ key, cert }, atender);
      // Una conexión sin uso dura lo que entre el teléfono y Cloudflare, 400 s (developers.cloudflare.com/fundamentals/
      // reference/connection-limits, 26 de diciembre de 2026). Con los 5 s de Node (y 1 de margen), un toque que caía justo al
      // cerrarse daba «Sin conexión», que un teléfono de verdad no ve. `CORTE_OCIOSO_S` lo cambia para reproducirlo.
      uno.keepAliveTimeout = Number(process.env.CORTE_OCIOSO_S ?? 400) * 1000;
      uno.once('error', falla);
      uno.listen(en, donde, () => listo(servidores.push(uno)));
    });
  await escuchar(puerto, '127.0.0.1');
  // macOS deja abrir el 443 sin ser administrador, pero sólo en todas las direcciones.
  if (google && process.platform === 'darwin') await escuchar(443);

  return {
    raiz,
    estado,
    paginas,
    reescrituras,
    peticiones,
    carta: `https://${HOST_CARTA}:${puerto}`,
    panel: `https://${HOST_PANEL}:${puerto}`,
    dominio: `${HOST_CARTA}:${puerto}`,
    dominioPanel: `${HOST_PANEL}:${puerto}`,
    google,
    /** Para Chrome de Android: los nombres de aquí van al frente y el certificado se acepta sólo por su huella. */
    opciones: [
      `--host-resolver-rules=${[...[HOST_CARTA, HOST_PANEL].map((n) => `MAP ${n} 127.0.0.1`), ...DE_GOOGLE.map((n) => `MAP ${n} 127.0.0.1:${puerto}`)].join(',')}`,
      `--ignore-certificate-errors-spki-list=${huella}`,
    ],
    retener: (cual) => {
      const esta = (retencion = { cual, esperan: [] });
      return () => {
        if (retencion === esta) retencion = null;
        return esta.esperan.splice(0).map((seguir) => seguir()).length;
      };
    },
    cortarLoAbierto: () => abiertas.forEach((salida) => salida.destroy()),
    cerrar: () => {
      for (const uno of servidores) {
        uno.closeAllConnections();
        uno.close();
      }
      process.off('exit', borrar);
      borrar();
    },
  };
}
