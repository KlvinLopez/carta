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
 * - `estado.cortado` corta la red, `estado.callado` se traga todo sin cerrar nada (el módem que se quedó sin internet).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const HOST_CARTA = 'carta.test';
export const HOST_PANEL = 'panel.carta.test';
/** Fijo, porque entra en `DOMINIO` antes de que el frente exista. Fuera del rango de `puerto.mjs`. */
export const PUERTO_FRENTE = 8443;

const openssl = (...args) => execFileSync('openssl', args, { stdio: 'ignore', timeout: 60_000, killSignal: 'SIGKILL' });

function autoridadDesechable(carpeta) {
  const en = (nombre) => join(carpeta, nombre);
  writeFileSync(
    en('ca.cnf'),
    '[req]\ndistinguished_name=dn\nx509_extensions=ca\nprompt=no\n[dn]\nCN=Carta (prueba desechable)\n[ca]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\n',
  );
  writeFileSync(
    en('hoja.cnf'),
    `basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:${HOST_CARTA},DNS:${HOST_PANEL},DNS:localhost,DNS:panel.localhost\n`,
  );
  openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '3', '-config', en('ca.cnf'), '-keyout', en('ca.key'), '-out', en('raiz.pem'));
  openssl('req', '-new', '-newkey', 'rsa:2048', '-nodes', '-subj', `/CN=${HOST_CARTA}`, '-keyout', en('hoja.key'), '-out', en('hoja.csr'));
  openssl('x509', '-req', '-in', en('hoja.csr'), '-CA', en('raiz.pem'), '-CAkey', en('ca.key'), '-CAcreateserial', '-days', '3', '-sha256', '-extfile', en('hoja.cnf'), '-out', en('hoja.pem'));
  return { raiz: en('raiz.pem'), key: readFileSync(en('hoja.key')), cert: readFileSync(en('hoja.pem')) };
}

export async function abrirFrente({ puerto = PUERTO_FRENTE } = {}) {
  const carpeta = mkdtempSync(join(tmpdir(), 'carta-frente-telefonos-'));
  const borrar = () => rmSync(carpeta, { recursive: true, force: true });
  process.on('exit', borrar);
  const { raiz, key, cert } = autoridadDesechable(carpeta);

  const estado = { destino: null, cortado: false, callado: false };
  const peticiones = [];
  const abiertas = new Set();

  const servidor = createServer({ key, cert }, (peticion, salida) => {
    if (estado.cortado) return peticion.socket.destroy();
    const trozos = [];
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
    if (estado.callado) return undefined;
    const adentro = request(
      { host: '127.0.0.1', port: estado.destino, method: peticion.method, path: peticion.url, headers: { ...peticion.headers, 'x-forwarded-proto': 'https' }, agent: false },
      (respuesta) => {
        anotada.estado = respuesta.statusCode;
        salida.writeHead(respuesta.statusCode, respuesta.headers);
        salida.flushHeaders();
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
    peticion.pipe(adentro);
  });
  await new Promise((listo, falla) => {
    servidor.once('error', falla);
    servidor.listen(puerto, '127.0.0.1', listo);
  });

  return {
    raiz,
    estado,
    peticiones,
    carta: `https://${HOST_CARTA}:${puerto}`,
    panel: `https://${HOST_PANEL}:${puerto}`,
    dominio: `${HOST_CARTA}:${puerto}`,
    dominioPanel: `${HOST_PANEL}:${puerto}`,
    cortarLoAbierto: () => abiertas.forEach((salida) => salida.destroy()),
    cerrar: () => {
      servidor.closeAllConnections();
      servidor.close();
      process.off('exit', borrar);
      borrar();
    },
  };
}
