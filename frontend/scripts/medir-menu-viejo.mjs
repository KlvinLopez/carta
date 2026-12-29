#!/usr/bin/env node
/**
 * ¿Puede un teléfono volver a ver un menú más viejo que el que ya enseñaba? (T-4.125). Provoca el atraso contra uvicorn con DOS
 * workers y lo mide en el motor que diga `MOTOR` (Chromium si falta).
 *
 *   npm --prefix frontend run build
 *   node frontend/scripts/medir-menu-viejo.mjs [informe.md [registro…]]     unos 4 min
 *
 * `registro`: un archivo con la línea `RESULTADO …` de un motor ya medido, que no se vuelve a medir. WebKit no está en el contenedor de
 * nube: sale de la CI, donde `verificar-pwa.mjs` corre una vuelta y `verificar-todo.mjs` copia esa línea.
 *
 * Cada vuelta: un worker arma su copia del menú y el otro la arma 14 s después; el dueño agota un platillo en el primero, que olvida la
 * suya; la del segundo sigue diciendo «disponible» hasta cumplir 30 s. Mientras, cada teléfono vuelve a la pestaña una y otra vez. A qué
 * worker le pregunta lo decide el guion, y siempre es el peor caso: al que ya lo sabe hasta que lee «Agotado», y desde ahí al atrasado.
 * Los de perfil en disco no deben ver regresar nada. Los de memoria sólo se miden: en WebKit no reúsan el menú y sí lo ven. El último
 * grupo es el control: un navegador que no guarda nada.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { Agent, createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { abrirNavegador, abrirPerfil, decir, esperar, MOTOR, prepararServidor, RAIZ, SLUG, WEBKIT } from './comun.mjs';

const ESTE = fileURLToPath(import.meta.url);
const VUELTAS = 4;
/** Un poco más que lo mínimo entre dos lecturas del menú (`ESPERA_MINIMA_MENU_MS`, 5 s). */
const PASO_MS = 5_300;
/** Lo que se lleva la copia de un worker a la del otro. */
const DESFASE_MS = 14_000;
/** Desde que se agota: las dos copias viejas ya cumplieron sus 30 s. */
const DURA_MS = 34_000;
const GRUPOS = [
  { clave: 'disco', nombre: 'Perfil en disco, sin service worker', perfil: true, worker: false, telefonos: 4 },
  { clave: 'disco-worker', nombre: 'Perfil en disco, segunda visita, con el service worker al mando', perfil: true, worker: true, telefonos: 4 },
  { clave: 'memoria', nombre: 'Sesión sólo en memoria, sin service worker', perfil: false, worker: false, telefonos: 3 },
  { clave: 'control', nombre: 'Control: el navegador no guarda nada', perfil: false, worker: false, telefonos: 3, control: true },
];
const EN_MEMORIA = 2;
const RUTA_MENU = `/api/v1/p/menu/${SLUG}`;
const esElMenu = (url) => (url ?? '').startsWith(RUTA_MENU);

/**
 * Una conexión por worker, que se queda con él: así se sabe a cuál se le pregunta. Uvicorn cierra la que calla 5 s, y por eso `latido`.
 */
async function unaPorWorker(servidor) {
  const mandar = (agente, metodo, ruta, { host = 'localhost', cabeceras = {}, cuerpo } = {}) =>
    new Promise((listo, mal) => {
      const salida = request(
        { host: '127.0.0.1', port: servidor.puerto, agent: agente, method: metodo, path: ruta, headers: { ...cabeceras, host: `${host}:${servidor.puerto}` } },
        (r) => {
          let texto = '';
          r.setEncoding('utf8');
          r.on('data', (trozo) => (texto += trozo));
          r.on('end', () => listo({ estado: r.statusCode, worker: r.headers['x-carta-worker'], datos: /json/.test(r.headers['content-type'] ?? '') ? JSON.parse(texto) : null }));
        },
      );
      salida.on('error', mal);
      salida.end(cuerpo);
    });
  const porWorker = new Map();
  for (let i = 0; porWorker.size < 2 && i < 60; i++) {
    const agente = new Agent({ keepAlive: true, maxSockets: 1 });
    const { worker } = await mandar(agente, 'GET', '/health');
    if (porWorker.has(worker)) agente.destroy();
    else porWorker.set(worker, agente);
  }
  if (porWorker.size < 2) throw new Error('Los dos workers no contestaron: sin ellos no hay atraso que provocar.');
  return [...porWorker].map(([worker, agente]) => {
    const pedir = async (...que) => {
      const r = await mandar(agente, ...que);
      if (r.worker !== worker) throw new Error('La conexión cambió de worker.');
      return r;
    };
    const latido = setInterval(() => void pedir('GET', '/health').catch(() => undefined), 1_500);
    return {
      worker,
      agente,
      menu: async () => (await pedir('GET', RUTA_MENU)).datos,
      /** Lo que hace el dueño en su panel, atendido por este worker: guarda y olvida su copia del menú. */
      guardar: async (id, cambios) => {
        const cabeceras = { 'content-type': 'application/json', authorization: `Bearer ${servidor.token}` };
        const { estado } = await pedir('PATCH', `/api/v1/admin/platillos/${id}`, { host: 'panel.localhost', cabeceras, cuerpo: JSON.stringify(cambios) });
        if (estado !== 200) throw new Error(`El dueño no pudo cambiar el platillo (HTTP ${estado}).`);
      },
      cerrar: () => (clearInterval(latido), agente.destroy()),
    };
  });
}

/**
 * Delante de la API: pasa cada petición del menú al worker que diga `reparto.elegir(telefono)` (al que toque, si no dice), y a los del
 * control les quita la caché. Los teléfonos se conocen por su `User-Agent`.
 */
async function abrirFrente(servidor) {
  const pedidos = new Map();
  const reparto = { elegir: null, seCambio: false };
  const pasar = (peticion, salida, { elegido = null, control = false } = {}) => {
    const proto = WEBKIT ? { 'x-forwarded-proto': 'https' } : {};
    const adentro = request(
      { host: '127.0.0.1', port: servidor.puerto, path: peticion.url, method: peticion.method, headers: { ...peticion.headers, ...proto }, agent: elegido?.agente ?? false },
      (r) => {
        if (elegido && r.headers['x-carta-worker'] !== elegido.worker) reparto.seCambio = true;
        // El teléfono se fue antes de la respuesta: se lee igual, o la única conexión de ese worker se queda ocupada.
        if (salida.destroyed) return void r.resume();
        salida.writeHead(r.statusCode, control ? { ...r.headers, 'cache-control': 'no-cache' } : r.headers);
        r.pipe(salida);
        if (elegido) salida.on('close', () => r.resume());
      },
    );
    adentro.on('error', () => salida.destroy());
    // La conexión de un worker no se corta aunque el teléfono se vaya: la siguiente podría caer en el otro.
    if (!elegido) salida.on('close', () => adentro.destroy());
    peticion.pipe(adentro);
  };
  /** `true` si la petición es de uno de los teléfonos de la medición y por el menú: la contesta esto. */
  const elMenu = (peticion, salida) => {
    const [telefono, grupo, control] = /guion-(\d+)-\d+(-control)?/.exec(peticion.headers['user-agent'] ?? '') ?? [];
    if (!telefono || !esElMenu(peticion.url)) return false;
    pedidos.set(Number(grupo), (pedidos.get(Number(grupo)) ?? 0) + 1);
    pasar(peticion, salida, { elegido: reparto.elegir?.(telefono), control: Boolean(control) });
    return true;
  };
  if (WEBKIT) {
    const antes = servidor.frente.estado.interceptar;
    servidor.frente.estado.interceptar = elMenu;
    return { origen: servidor.origen, pedidos, reparto, cerrar: () => void (servidor.frente.estado.interceptar = antes) };
  }
  const frente = createServer((peticion, salida) => void (elMenu(peticion, salida) || pasar(peticion, salida)));
  await new Promise((listo) => frente.listen(0, '127.0.0.1', listo));
  return { origen: `http://localhost:${frente.address().port}`, pedidos, reparto, cerrar: () => (frente.closeAllConnections(), frente.close()) };
}

const estaAgotado = (menu, id) => menu.categorias.flatMap((c) => c.platillos).find((p) => p.id === id)?.disponible === false;

/**
 * Devuelve, por grupo de `GRUPOS`, cuántos vieron «Agotado», cuántos volvieron a mirar con lo viejo vivo y cuántos lo vieron regresar. Si en
 * las `vueltas` pedidas el control no regresó, o alguno de los de perfil en disco no tuvo ocasión, da hasta dos más. Y si ni así, falla:
 * un cero sin ocasión no prueba nada.
 */
export async function medirMenuViejo(servidor, { vueltas = VUELTAS } = {}) {
  const carpeta = mkdtempSync(join(tmpdir(), 'carta-menu-viejo-'));
  const frente = await abrirFrente(servidor);
  const navegador = await abrirNavegador();
  const contextos = [];
  let workers = [];
  try {
    const { codigo } = servidor.mesas()[0];
    const suelto = await navegador.newContext();
    const agenteBase = await (await suelto.newPage()).evaluate(() => navigator.userAgent);
    await suelto.close();
    const abrirTelefono = async (g, i) => {
      const grupo = GRUPOS[g];
      const opciones = {
        locale: 'es-MX',
        userAgent: `${agenteBase} guion-${g}-${i}${grupo.control ? '-control' : ''}`,
        serviceWorkers: grupo.worker ? 'allow' : 'block',
        viewport: { width: 390, height: 844 },
      };
      const contexto = grupo.perfil ? await abrirPerfil(join(carpeta, `${g}-${i}`), opciones) : await navegador.newContext(opciones);
      contextos.push(contexto);
      const pagina = await contexto.newPage();
      const abrir = async () => {
        await pagina.goto(`${frente.origen}/m/${codigo}/menu`, { waitUntil: 'load' });
        await pagina.getByRole('heading', { name: 'La Ceiba', level: 1 }).waitFor({ timeout: 30_000 });
      };
      await abrir();
      if (grupo.worker) {
        await pagina.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 30_000 });
        await abrir(); // la segunda visita: el worker contesta también la navegación
      }
      const mandado = await pagina.evaluate(() => Boolean(navigator.serviceWorker?.controller));
      if (mandado !== grupo.worker) throw new Error(`«${grupo.nombre}»: el service worker ${mandado ? 'sí' : 'no'} está al mando.`);
      return { g, pagina };
    };
    const telefonos = [];
    for (const [g, grupo] of GRUPOS.entries()) {
      telefonos.push(...(await Promise.all(Array.from({ length: grupo.telefonos }, (_, i) => abrirTelefono(g, i)))));
    }
    workers = await unaPorWorker(servidor);
    const [uno, otro] = workers;
    const disponibles = servidor
      .sql(`select p.id from platillo p join restaurante r on r.id = p.restaurante_id where r.slug = '${SLUG}' and p.disponible and p.activo order by p.nombre`)
      .split('\n');
    const cuentas = GRUPOS.map(({ clave }) => ({ clave, vieron: 0, conLoViejoVivo: 0, regresaron: 0, pedidos: 0 }));
    const viejoS = [];
    const inicio = Date.now();
    frente.pedidos.clear();
    const huboOcasion = () => GRUPOS.every((g, i) => (g.control ? cuentas[i].regresaron : g.perfil ? cuentas[i].conLoViejoVivo : 1) > 0);
    for (let vuelta = 0; vuelta < vueltas || (vuelta < vueltas + 2 && !huboOcasion()); vuelta++) {
      const id = disponibles[vuelta];
      for (const w of workers) await w.guardar(id, { disponible: true }); // no cambia nada: los dos olvidan su copia
      await uno.menu();
      await esperar(DESFASE_MS);
      await otro.menu();
      const vistas = telefonos.map(() => []);
      /** Los que ya preguntaron después de que se agotó: leyeron «Agotado», y desde ahí les contesta el atrasado. */
      const loSaben = new Set();
      let salio = 0;
      frente.reparto.elegir = (telefono) => {
        if (loSaben.has(telefono)) return otro;
        if (salio) loSaben.add(telefono);
        return uno;
      };
      /** Vuelven a la pestaña todos a la vez, y se anota qué ven. */
      const volver = async () => {
        const hora = Date.now();
        await Promise.all(
          telefonos.map(async ({ pagina }, i) => {
            await pagina.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')));
            await esperar(1_500);
            const agotado = await pagina.locator(`[data-platillo="${id}"] [data-agotado]`).first().getAttribute('data-agotado');
            vistas[i].push({ hora, agotado: agotado === 'si' });
          }),
        );
        await esperar(Math.max(0, PASO_MS - (Date.now() - hora)));
      };
      await volver();
      await uno.guardar(id, { disponible: false });
      salio = Date.now();
      let ultimaVieja = 0;
      const vigilar = setInterval(() => {
        const pedida = Date.now();
        void otro.menu().then((menu) => void (!estaAgotado(menu, id) && (ultimaVieja = pedida)), () => undefined);
      }, 500);
      while (Date.now() - salio < DURA_MS) await volver();
      clearInterval(vigilar);
      if (frente.reparto.seCambio) throw new Error('Una conexión cambió de worker: ya no se sabe quién le contestó a cada teléfono.');
      telefonos.forEach(({ g }, i) => {
        const primera = vistas[i].findIndex((v) => v.agotado);
        if (primera < 0) return;
        cuentas[g].vieron += 1;
        const despues = vistas[i].slice(primera + 1);
        if (despues[0] && despues[0].hora < ultimaVieja) cuentas[g].conLoViejoVivo += 1;
        if (despues.some((v) => !v.agotado)) cuentas[g].regresaron += 1;
      });
      viejoS.push(ultimaVieja ? (ultimaVieja - salio) / 1000 : 0);
      decir(`  ${MOTOR}, vuelta ${vuelta + 1}: el otro worker siguió con lo de antes ${viejoS.at(-1).toFixed(1)} s`);
    }
    const minutos = (Date.now() - inicio) / 60_000;
    GRUPOS.forEach((grupo, g) => (cuentas[g].pedidos = Number(((frente.pedidos.get(g) ?? 0) / minutos / grupo.telefonos).toFixed(2))));
    const resultado = { motor: MOTOR, version: navegador.version(), vueltas: viejoS.length, viejoS, cuentas };
    decir(`RESULTADO ${JSON.stringify(resultado)}`);
    if (!huboOcasion()) throw new Error('Sin ocasión de regresar en algún grupo: esta medición no prueba nada.');
    return resultado;
  } finally {
    workers.forEach((w) => w.cerrar());
    for (const contexto of contextos) await contexto.close().catch(() => undefined);
    await navegador.close();
    frente.cerrar();
    rmSync(carpeta, { recursive: true, force: true });
  }
}

/** `cuales`: `perfil`, los que guardan en disco; `control`. */
export const sumar = ({ cuentas }, cuales, que) => cuentas.reduce((n, x, g) => n + (GRUPOS[g][cuales] ? x[que] : 0), 0);

const NOMBRES = { chromium: 'Chromium', webkit: 'WebKit de Playwright' };

function informe(motores, ruta) {
  const filas = motores.flatMap(({ motor, cuentas }) =>
    cuentas.map((x, g) => `| ${NOMBRES[motor]} | ${GRUPOS[g].nombre} | ${x.vieron} | ${x.conLoViejoVivo} | ${x.regresaron} | ${x.pedidos.toFixed(1)} |`),
  );
  const suma = (cuales, que) => motores.reduce((n, m) => n + sumar(m, cuales, que), 0);
  const viejo = motores.flatMap((m) => m.viejoS.map((x) => x.toFixed(1))).sort((a, b) => a - b);
  const cuanto = viejo[0] === viejo.at(-1) ? viejo[0] : `entre ${viejo[0]} y ${viejo.at(-1)}`;
  writeFileSync(
    ruta,
    `# ¿Puede regresar un menú viejo? — medición del ${new Date().toISOString().slice(0, 10)}

*Lo escribe \`frontend/scripts/${relative(resolve(ESTE, '..'), ESTE)}\` (T-4.125): ninguna cifra está a mano. Cómo se repite: su primer comentario.*

**Contesta:** si un teléfono que ya vio un platillo agotado puede volver a verlo disponible, porque el otro worker le contesta con su copia de antes.

**Resultado:** en un navegador con su perfil en disco, que es lo normal, regresó **${suma('perfil', 'regresaron')} de ${suma('perfil', 'vieron')}** veces, y en ${suma('perfil', 'conLoViejoVivo')} de ellas el otro worker seguía contestando con lo de antes cuando el teléfono volvió a mirar. En el control, que no guarda nada, regresó **${suma('control', 'regresaron')} de ${suma('control', 'vieron')}**. En una sesión que sólo vive en memoria depende del motor: ${motores.map((m) => `${NOMBRES[m.motor]}, ${m.cuentas[EN_MEMORIA].regresaron} de ${m.cuentas[EN_MEMORIA].vieron}`).join('; ')}.

| Motor | Teléfono | Vieron «Agotado» | Volvieron a mirar con lo viejo vivo | Regresaron | Peticiones por minuto y teléfono |
|---|---|---|---|---|---|
${filas.join('\n')}

- **Por qué no regresa con el perfil en disco:** la copia del navegador vive lo que le quedaba a la del servidor (\`max-age\` descuenta su edad). Lo que se leyó después caduca después: cuando el teléfono vuelve a pedir, lo de antes ya no existe en ningún worker.
- **Cómo se provoca:** API local con dos workers y la semilla. Uno arma su copia ${DESFASE_MS / 1000} s después que el otro, y el dueño agota un platillo en el primero: el segundo siguió con lo de antes ${cuanto} s. A cada teléfono le contesta el que ya lo sabe hasta que lee «Agotado», y desde ahí siempre el atrasado: es el peor caso. Vuelve a la pestaña cada ${PASO_MS / 1000} s; uno de verdad pide el menú cada 25 s: aquí se pide mucho más seguido, para dar ocasión.
- **La sesión en memoria** es la de \`newContext\` de Playwright. Donde regresó, las peticiones por minuto son las del control: ese navegador no reusó el menú. Apple dice que un almacén así es el de la navegación privada ([documentación](https://developer.apple.com/documentation/webkit/wkwebsitedatastore/nonpersistent%28%29.md), consultada el 29 de diciembre de 2026); que una pestaña privada de Safari haga lo mismo es deducción, no está visto.
- **La primera versión de esta medición no valía:** daba 0 regresos sin que ningún teléfono hubiera tenido ocasión. Por eso las ocasiones se cuentan y, si a un grupo le faltan, el guion falla.
- **Lo que no dice:** no es un iPhone ni Safari, y delante no está Cloudflare.
- **Versiones:** ${motores.map((m) => `${NOMBRES[m.motor]} ${m.version}, ${m.vueltas} ${m.vueltas === 1 ? 'vuelta' : 'vueltas'}`).join(' · ')}.
`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === ESTE) {
  const [destino, ...registros] = process.argv.slice(2);
  const motores = registros.map((registro) => {
    const medido = JSON.parse(/RESULTADO (\{.*\})/.exec(readFileSync(registro, 'utf8'))[1]);
    if (GRUPOS.some(({ clave }, g) => medido.cuentas[g]?.clave !== clave)) throw new Error(`${registro}: es de otra versión del guion, con otros grupos.`);
    return medido;
  });
  if (motores.every(({ motor }) => motor !== MOTOR)) {
    const servidor = await prepararServidor();
    try {
      motores.unshift(await medirMenuViejo(servidor));
    } finally {
      await servidor.detener();
    }
  }
  if (destino) {
    informe(motores, resolve(destino));
    decir(`Informe: ${relative(RAIZ, resolve(destino))}`);
  }
  process.exit(0);
}
