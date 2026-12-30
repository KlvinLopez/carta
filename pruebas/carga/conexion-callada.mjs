// La conexión que el servidor cierra justo cuando el proxy la vuelve a usar (T-4.136).
//
//   node pruebas/carga/conexion-callada.mjs                       # medición y apagado; sólo imprime
//   node pruebas/carga/conexion-callada.mjs --informe docs/plan/perf/2026-12-30-conexion-callada.md
//
// Termina en 0 **sólo si** con lo de fábrica fallan peticiones a los 5 s, con el valor del `Dockerfile` no falla
// ninguna, a los 3 s no falla ninguna con ninguno de los dos, y el apagado no tarda más. En 2, si se midió y lo único
// que pasa es que con lo de fábrica no falla ninguna a los 5 s (no hay hallazgo). En 1, cualquier otra cosa, incluido
// no haber podido medir. El informe sólo se escribe si termina en 0.
//
// **Qué corre.** La orden del `CMD` del `Dockerfile`, tal cual (`sh -c …`), con dos workers, sobre una base nueva
// (`carta_conexion_…`, nunca se borra) con la semilla «La Ceiba». «De fábrica» es esa orden **sin**
// `--timeout-keep-alive`; «el nuevo», con el valor del `Dockerfile` (o el de `--valor`).
//
// **El proxy.** Como el borde: guarda una conexión hacia la API por cada cliente, la vuelve a usar en su siguiente
// petición y **no repite** nada: si la petición falla, contesta 502. Cada cliente manda un `POST /p/mesa/ver`
// (escanear el QR: pasa por la base y no escribe nada, así que se puede repetir sin gastar la mesa), espera
// `espera ± 20 ms` y manda otro. El cliente abre una conexión nueva contra el proxy en cada petición: la única
// carrera que se mide es la del lado proxy → API.
//
// Sólo en local: `DATABASE_URL_SYNC` de esta máquina (la deja el hook de sesión).
import { spawn, execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { closeSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { decir, entornoDelServidor, limpio, psqlEn, RAIZ, secreto, urlDeLaBase } from "../../frontend/scripts/comun.mjs";
import { lanzarEn, reservarPuerto } from "../../frontend/scripts/puerto.mjs";
import { ipAlAzar } from "./lib/red.mjs";

const a = Object.fromEntries(
  process.argv.slice(2).reduce((acc, v, i, arr) => {
    if (v.startsWith("--")) acc.push([v.slice(2), arr[i + 1] && !arr[i + 1].startsWith("--") ? arr[i + 1] : "1"]);
    return acc;
  }, []),
);
const num = (k, d) => (a[k] === undefined ? d : Number(a[k]));

const CLIENTES = num("clientes", 1600);
const CADA_MS = num("cada-ms", 7);
const JITTER_MS = num("jitter-ms", 20);
const ESPERAS_MS = [3000, 5000];
const DE_FABRICA_S = 5; // `timeout_keep_alive` de uvicorn; se comprueba abajo contra la versión instalada
const WORKERS = 2; // los de fábrica del `CMD`; se cuentan los procesos al arrancar
// El control de que se midió: en «de fábrica, 5 s» unas segundas peticiones tienen que encontrar la conexión abierta y
// otras ya cerrada. Si caen todas de un lado, ninguna pasó por el instante del cierre y un 0 no dice nada.
const REUTILIZADAS_ENTRE = [0.1, 0.9];
// La fila «de fábrica, 5 s», repetida por la revisión de la maestra B el 30 de diciembre de 2026 (con este guion).
const DE_LA_REVISION = { veces: 20, minimo: 3, maximo: 20, media: 9.7, segundas: 1600 };
const CONEXIONES_CALLADAS = 50;
const VECES_APAGADO = num("apagado-veces", 3);
const PIN = "1234"; // el PIN de desarrollo de la semilla (`scripts/seed.py`)
const DRENAJE_RAILWAY_S = 5; // `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` (deploy/railway/README.md)
const HOLGURA_APAGADO_MS = 1000; // [supuesto] diferencia entre corridas que se toma por ruido

const espera = (ms) => new Promise((r) => setTimeout(r, ms));

// ── La orden del Dockerfile ──────────────────────────────────────────────────────────────────────────────────────

const RE_KEEP_ALIVE = / --timeout-keep-alive[ =](\d+)/; // las dos formas que admite uvicorn (y la prueba)

function ordenDelDockerfile() {
  const linea = readFileSync(join(RAIZ, "Dockerfile"), "utf8")
    .split("\n")
    .find((l) => l.startsWith("CMD ["));
  if (!linea) throw new Error("El Dockerfile no tiene un CMD en forma de lista.");
  const [sh, c, guion] = JSON.parse(linea.slice(4));
  if (sh !== "sh" || c !== "-c" || !guion.includes("exec uvicorn app.main:app")) throw new Error("El CMD no es el esperado.");
  const casa = guion.match(RE_KEEP_ALIVE);
  const sinArgumento = guion.replace(RE_KEEP_ALIVE, "");
  if (sinArgumento.includes("--timeout-keep-alive")) throw new Error("No pude quitar --timeout-keep-alive del CMD: «de fábrica» no lo sería.");
  return { sinArgumento, valorActual: casa ? Number(casa[1]) : null };
}

const conValor = (guion, valor) => guion.replace("exec uvicorn app.main:app", `exec uvicorn app.main:app --timeout-keep-alive ${valor}`);

// ── La base y el servidor ────────────────────────────────────────────────────────────────────────────────────────

function prepararBase(carpeta) {
  const origen = urlDeLaBase();
  const nombre = `carta_conexion_${Date.now()}_${process.pid}`;
  psqlEn(origen, `create database ${nombre} template template0`);
  const base = new URL(origen);
  base.pathname = `/${nombre}`;
  const borde = secreto(randomBytes(32).toString("hex"), "borde");
  const env = {
    ...entornoDelServidor(base, carpeta, randomBytes(16).toString("hex"), 80),
    DB_POOL_SIZE: "10", // los de fábrica de la aplicación, no los chicos de los guiones
    DB_MAX_OVERFLOW: "10",
    DOMINIO_PANEL: "panel.localhost",
    SECRETO_DEL_BORDE: borde,
    WORKERS: String(WORKERS),
    PATH: `${join(RAIZ, ".venv", "bin")}:${process.env.PATH}`,
  };
  for (const args of [["alembic", "upgrade", "head"], ["python", "scripts/seed.py"]]) {
    execFileSync("uv", ["run", ...args], { cwd: RAIZ, env, stdio: ["ignore", "ignore", "ignore"], timeout: 300_000 });
  }
  return { base, env, borde };
}

/** Los workers de un uvicorn: sus hijos de `multiprocessing` (el rastreador de recursos no cuenta). */
function workersDe(pid) {
  return readdirSync("/proc").filter((d) => {
    if (!/^\d+$/.test(d)) return false;
    try {
      const estado = readFileSync(`/proc/${d}/stat`, "utf8");
      const padre = Number(estado.slice(estado.lastIndexOf(")") + 2).split(" ")[1]);
      return padre === pid && readFileSync(`/proc/${d}/cmdline`, "utf8").includes("spawn_main");
    } catch {
      return false; // el proceso terminó mientras se miraba
    }
  }).length;
}

/** Arranca la orden del Dockerfile en un puerto libre y espera a `/ready`. */
async function arrancar(guion, env, registro) {
  const reserva = await reservarPuerto();
  const puerto = reserva.puerto;
  const salida = openSync(registro, "a");
  const proceso = await lanzarEn(reserva, () =>
    spawn("sh", ["-c", guion], { cwd: RAIZ, env: { ...env, PORT: String(puerto) }, detached: true, stdio: ["ignore", salida, salida] }),
  );
  closeSync(salida);
  const muerto = () => proceso.exitCode !== null || proceso.signalCode !== null;
  const matar = () => {
    try {
      process.kill(-proceso.pid, "SIGKILL"); // sólo el grupo que este guion lanzó
    } catch {
      // ya no hay grupo
    }
  };
  process.on("exit", matar);
  const api = {
    puerto,
    proceso,
    muerto,
    async detener() {
      if (!muerto()) proceso.kill("SIGTERM");
      for (let i = 0; i < 160 && !muerto(); i++) await espera(50);
      matar();
      process.off("exit", matar);
    },
  };
  for (let i = 0; i < 400; i++) {
    if (muerto()) break;
    const r = await pedir(puerto, "GET", "/ready").catch(() => null);
    if (r?.estado === 200) {
      // Los dos workers: el segundo puede tardar un instante más que el primero.
      await espera(1500);
      const hay = workersDe(proceso.pid) || 1; // con uno solo, uvicorn atiende en el propio proceso
      if (hay !== WORKERS) {
        await api.detener();
        throw new Error(`Se esperaban ${WORKERS} workers y hay ${hay}.`);
      }
      return api;
    }
    await espera(150);
  }
  await api.detener();
  throw new Error(`El servidor no arrancó:\n${limpio(readFileSync(registro, "utf8").split("\n").slice(-20).join("\n"))}`);
}

/** Una petición suelta, con conexión propia. */
function pedir(puerto, metodo, ruta, { cabeceras = {}, cuerpo = null, agente = false } = {}) {
  return new Promise((listo, falla) => {
    const datos = cuerpo === null ? null : Buffer.from(JSON.stringify(cuerpo));
    const h = { host: `localhost:${puerto}`, ...cabeceras };
    if (datos) Object.assign(h, { "content-type": "application/json", "content-length": String(datos.length) });
    const req = http.request({ host: "127.0.0.1", port: puerto, method: metodo, path: ruta, headers: h, agent: agente }, (res) => {
      const trozos = [];
      res.on("data", (t) => trozos.push(t));
      res.on("end", () => listo({ estado: res.statusCode, cabeceras: res.headers, texto: Buffer.concat(trozos).toString("utf8") }));
      res.on("error", falla);
    });
    req.on("error", falla);
    req.setTimeout(30_000, () => req.destroy(new Error("sin respuesta en 30 s")));
    req.end(datos ?? undefined);
  });
}

// ── El proxy ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** El borde de mentira: una conexión hacia la API por cliente, reutilizada, y 502 si algo falla. */
async function abrirProxy(puertoApi, borde) {
  const agentes = new Map();
  const ips = new Map();
  const cuenta = { reutilizadas: 0, cabeceraKeepAlive: 0, errores: {} };
  const proxy = http.createServer((entra, sale) => {
    const cliente = entra.headers["x-cliente"];
    const trozos = [];
    entra.on("data", (t) => trozos.push(t));
    entra.on("end", () => {
      let agente = agentes.get(cliente);
      if (!agente) agentes.set(cliente, (agente = new http.Agent({ keepAlive: true, maxSockets: 1 })));
      let ip = ips.get(cliente);
      if (!ip) ips.set(cliente, (ip = ipAlAzar()));
      const cuerpo = Buffer.concat(trozos);
      const cabeceras = { ...entra.headers, "x-carta-borde": borde, "cf-connecting-ip": ip, "content-length": String(cuerpo.length) };
      for (const de_salto of ["connection", "keep-alive", "transfer-encoding", "x-cliente", "x-turno"]) delete cabeceras[de_salto];
      const turno = entra.headers["x-turno"];
      const fallar = (error) => {
        const causa = error.code ?? error.message;
        cuenta.errores[causa] = (cuenta.errores[causa] ?? 0) + 1;
        if (sale.headersSent) return sale.destroy();
        sale.writeHead(502, { "content-type": "text/html" });
        sale.end("<html><body><h1>502 Bad Gateway</h1></body></html>");
      };
      const hacia = http.request({ host: "127.0.0.1", port: puertoApi, method: entra.method, path: entra.url, headers: cabeceras, agent: agente }, (res) => {
        if (res.headers["keep-alive"]) cuenta.cabeceraKeepAlive++;
        const partes = [];
        res.on("data", (t) => partes.push(t));
        res.on("error", fallar);
        res.on("end", () => {
          sale.writeHead(res.statusCode, res.headers);
          sale.end(Buffer.concat(partes));
        });
      });
      hacia.on("socket", () => {
        if (turno === "2" && hacia.reusedSocket) cuenta.reutilizadas++;
      });
      hacia.on("error", fallar);
      hacia.end(cuerpo);
    });
  });
  await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
  return {
    puerto: proxy.address().port,
    cuenta,
    cerrar() {
      proxy.close();
      proxy.closeAllConnections();
      for (const agente of agentes.values()) agente.destroy();
    },
  };
}

// ── La medición ──────────────────────────────────────────────────────────────────────────────────────────────────

/** Cuántos `POST /p/mesa/ver` anotó la API (su línea de acceso) desde `desde` bytes del registro. */
function llegaron(registro, desde) {
  return readFileSync(registro)
    .subarray(desde)
    .toString("utf8")
    .split("\n")
    .filter((l) => l.includes('"plantilla": "/api/v1/p/mesa/ver"') && l.includes('"metodo": "POST"')).length;
}

async function medir(api, borde, codigo, esperaMs, registro) {
  const desde = readFileSync(registro).length;
  const proxy = await abrirProxy(api.puerto, borde);
  const estados = { 1: {}, 2: {} };
  const enviar = async (cliente, turno) => {
    const r = await pedir(proxy.puerto, "POST", "/api/v1/p/mesa/ver", {
      cabeceras: { "x-cliente": String(cliente), "x-turno": String(turno) },
      cuerpo: { codigo_mesa: codigo },
    }).catch(() => ({ estado: 0 }));
    estados[turno][r.estado] = (estados[turno][r.estado] ?? 0) + 1;
  };
  await Promise.all(
    Array.from({ length: CLIENTES }, async (_, i) => {
      await espera(i * CADA_MS);
      await enviar(i, 1);
      await espera(esperaMs + (Math.random() * 2 - 1) * JITTER_MS);
      await enviar(i, 2);
    }),
  );
  proxy.cerrar();
  await espera(500); // que la API termine de escribir sus líneas
  const suma = (codigoEstado) => (estados[1][codigoEstado] ?? 0) + (estados[2][codigoEstado] ?? 0);
  const fallos = suma(502);
  return {
    esperaMs,
    posts: CLIENTES * 2,
    segundas: CLIENTES,
    reutilizadas: proxy.cuenta.reutilizadas,
    fallos502: fallos,
    fallosDeLaPrimera: estados[1][502] ?? 0,
    otros: CLIENTES * 2 - fallos - suma(200),
    llegaronALaApi: llegaron(registro, desde),
    errores: proxy.cuenta.errores,
    cabeceraKeepAlive: proxy.cuenta.cabeceraKeepAlive,
  };
}

// ── El apagado ───────────────────────────────────────────────────────────────────────────────────────────────────

/** Entra con el PIN en un aparato recién autorizado y devuelve las cookies para abrir la línea. */
async function sesionDePersonal(api, base, borde) {
  const rid = psqlEn(base, "select id from restaurante where slug = 'la-ceiba'");
  const persona = psqlEn(base, "select id from personal_restaurante where nombre = 'Marisol'");
  const id = randomUUID();
  const clave = secreto(randomBytes(32).toString("base64url"), "aparato");
  const huella = createHash("sha256").update(clave).digest("hex");
  psqlEn(base, `insert into aparato_personal (id, restaurante_id, nombre, secreto_hash) values ('${id}', '${rid}', 'Medición ${id.slice(0, 6)}', '${huella}')`);
  const galletaAparato = `carta_aparato=${id}.${clave}`;
  const delBorde = { "x-carta-borde": borde, "cf-connecting-ip": ipAlAzar() };
  const r = await pedir(api.puerto, "POST", "/api/v1/op/entrar", {
    cabeceras: { ...delBorde, cookie: galletaAparato },
    cuerpo: { slug: "la-ceiba", personal_id: persona, pin: PIN },
  });
  if (r.estado !== 200) throw new Error(`No se pudo entrar con el PIN: ${r.estado}`);
  const galletaPersona = secreto(r.cabeceras["set-cookie"].find((c) => c.startsWith("carta_personal=")).split(";")[0], "cookie");
  return { ...delBorde, cookie: `${galletaAparato}; ${galletaPersona}` };
}

/** Una línea de avisos abierta: resuelve tras el `hola`. */
function abrirLinea(puerto, cabeceras) {
  return new Promise((listo, falla) => {
    const linea = { cerrada: false };
    const req = http.request(
      { host: "127.0.0.1", port: puerto, path: "/api/v1/op/eventos", agent: false, headers: { host: `localhost:${puerto}`, accept: "text/event-stream", "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors", ...cabeceras } },
      (res) => {
        if (res.statusCode !== 200) return falla(new Error(`La línea contestó ${res.statusCode}`));
        res.setEncoding("utf8");
        res.on("data", (t) => {
          if (t.includes("event: hola")) listo(linea);
        });
        const fin = () => (linea.cerrada = true);
        res.on("end", fin);
        res.on("close", fin);
        res.on("error", fin);
      },
    );
    req.on("error", falla);
    req.end();
  });
}

/** Una conexión que ya pidió algo y se queda callada. */
function abrirCallada(puerto) {
  return new Promise((listo, falla) => {
    const conexion = { cerrada: false };
    const socket = net.connect(puerto, "127.0.0.1", () => socket.write(`GET /health HTTP/1.1\r\nHost: localhost:${puerto}\r\n\r\n`));
    let recibido = "";
    socket.on("data", (t) => {
      recibido += t;
      if (recibido.includes("\r\n\r\n") && !conexion.lista) {
        conexion.lista = true;
        listo(conexion);
      }
    });
    socket.on("close", () => (conexion.cerrada = true));
    socket.on("error", (e) => (conexion.lista ? (conexion.cerrada = true) : falla(e)));
    conexion.socket = socket;
  });
}

async function apagar(guion, env, base, borde, registro) {
  const api = await arrancar(guion, env, registro);
  const cabeceras = await sesionDePersonal(api, base, borde);
  const linea = await abrirLinea(api.puerto, cabeceras);
  const calladas = await Promise.all(Array.from({ length: CONEXIONES_CALLADAS }, () => abrirCallada(api.puerto)));
  const abiertasAlApagar = calladas.filter((c) => !c.cerrada).length;
  const inicio = performance.now();
  api.proceso.kill("SIGTERM");
  while (!api.muerto() && performance.now() - inicio < 30_000) await espera(10);
  const ms = performance.now() - inicio;
  await espera(100);
  const resultado = { ms, abiertasAlApagar, calladasCerradas: calladas.filter((c) => c.cerrada).length, lineaCerrada: linea.cerrada };
  for (const c of calladas) c.socket.destroy();
  await api.detener();
  return resultado;
}

// ── Las cuentas y el informe ─────────────────────────────────────────────────────────────────────────────────────

const porMil = (fallos, total) => (total ? (1000 * fallos) / total : 0);
const dec = (x, d = 2) => x.toFixed(d);
const mediana = (xs) => [...xs].sort((x, y) => x - y)[Math.floor(xs.length / 2)];

/** El peor caso de «1 de cada N»: λ = 1/T maximiza λ·e^(−λT)·W, y queda W/(e·T). */
const unoDeCada = (wMs, tS) => Math.round((Math.E * tS * 1000) / wMs);

function informe({ fecha, valor, filas, apagados, version, maquina }) {
  const fila = (f) =>
    `| ${f.variante} | ${f.m.esperaMs / 1000} s | ${f.m.posts} | ${f.m.reutilizadas} de ${f.m.segundas} | ${f.m.fallos502} | ${dec(porMil(f.m.fallos502, f.m.posts))} | ${dec(porMil(f.m.fallos502, f.m.segundas))} | ${f.m.llegaronALaApi} |`;
  const hoy5 = filas.find((f) => f.clave === "hoy" && f.m.esperaMs === 5000).m;
  // Un solo conteo no da una cifra: el instante sale de los extremos entre esta corrida y las de la revisión.
  const fracciones = [hoy5.fallos502 / hoy5.segundas, DE_LA_REVISION.minimo / DE_LA_REVISION.segundas, DE_LA_REVISION.maximo / DE_LA_REVISION.segundas];
  const [corto, largo] = [Math.min(...fracciones), Math.max(...fracciones)].map((f) => f * 2 * JITTER_MS);
  const redes = [
    ["la medida aquí (misma máquina)", 0],
    ["la medida más 1 ms de ida y vuelta entre el proxy y la API [supuesto]", 1],
    ["la medida más 10 ms de ida y vuelta entre el proxy y la API [supuesto]", 10],
  ];
  const unos = (ms) => Number(unoDeCada(ms, DE_FABRICA_S).toPrecision(2)).toLocaleString("es-MX");
  const cuantos = (red) => (unos(largo + red) === unos(corto + red) ? `unos ${unos(corto + red)}` : `de unos ${unos(largo + red)} a unos ${unos(corto + red)}`);
  const loteMs = constanteDelCliente("comensal/analitica/cola.ts", "INTERVALO_ENVIO_MS");
  const degradadoMs = constanteDelCliente("personal/usePiso.ts", "INTERVALO_DEGRADADO_PERSONAL_MS");
  const lineasApagado = apagados.map(
    (p) => `| ${p.variante} | ${p.corridas.map((c) => `${Math.round(c.ms)}`).join(" · ")} | ${Math.round(mediana(p.corridas.map((c) => c.ms)))} | ${p.corridas.map((c) => `${c.abiertasAlApagar}→${c.calladasCerradas}`).join(" · ")} | ${p.corridas.every((c) => c.lineaCerrada) ? "sí" : "no"} |`,
  );
  return `# La conexión que el servidor cierra mientras el proxy la vuelve a usar (T-4.136)

Informe generado por \`pruebas/carga/conexion-callada.mjs\` el ${fecha}. Las cifras de sus tablas las saca el guion;
lo que viene de otra parte dice de dónde. Se rehace con
\`node pruebas/carga/conexion-callada.mjs --informe <este archivo>\`.

**Qué se midió.** La orden del \`CMD\` del \`Dockerfile\` (uvicorn ${version}, dos workers) sobre una base con la semilla, en ${maquina}.
Delante, un proxy que guarda una conexión por cliente, la reutiliza y contesta 502 sin repetir. ${CLIENTES} clientes,
uno cada ${CADA_MS} ms: cada uno manda \`POST /p/mesa/ver\`, espera *espera* ± ${JITTER_MS} ms y manda otro. Esa ruta pasa por la
base y no escribe nada, así que se puede repetir sin gastar la mesa. «De fábrica» es la misma orden sin
\`--timeout-keep-alive\` (uvicorn: ${DE_FABRICA_S} s); «el nuevo», con \`--timeout-keep-alive ${valor}\`.

Los clientes y el proxy son de Node, que no repite un \`POST\`. No se midió con un navegador hablando directo con
uvicorn a propósito: Chromium vuelve a mandar solo el \`POST\` cuya conexión reutilizada se cierra sin contestar
(comprobado aparte con el Chromium 159 de Playwright contra un servidor de juguete; este guion no lo repite), y
eso taparía el corte. Con un proxy en medio el navegador recibe un 502, que es una respuesta, y no reenvía.

## Los cuatro números

| uvicorn | Espera | \`POST\` | Segundas por la misma conexión | 502 | por cada mil \`POST\` | por cada mil segundas | \`POST\` que llegaron a la API |
|---|---|---|---|---|---|---|---|
${filas.map(fila).join("\n")}

Los 502 son segundas peticiones que salieron por una conexión que uvicorn estaba cerrando; la última columna muestra
que la API **no los recibió** (llegaron = \`POST\` − 502). uvicorn no manda la cabecera \`Keep-Alive\`
(vistas: ${filas.reduce((s, f) => s + f.m.cabeceraKeepAlive, 0)}), así que el proxy no se entera del plazo y no quita la conexión a tiempo.

## Cada cuánto pasaría de verdad

Sólo falla la petición que sale en el instante del cierre. En esta corrida, la fila «de fábrica, 5 s» dio ${hoy5.fallos502} fallos de
${hoy5.segundas} segundas (reutilizaron la conexión ${hoy5.reutilizadas}: el cierre cae dentro de los ${2 * JITTER_MS} ms en que se reparten). La
revisión de la maestra B la repitió ${DE_LA_REVISION.veces} veces y salieron entre ${DE_LA_REVISION.minimo} y ${DE_LA_REVISION.maximo} de ${DE_LA_REVISION.segundas.toLocaleString("es-MX")} (media ${DE_LA_REVISION.media}). Con eso, el instante
dura **entre ${dec(corto)} y ${dec(largo)} ms** en esta máquina. Con peticiones al azar (Poisson, λ por segundo y por conexión)
**[supuesto]**, la probabilidad de que un \`POST\` caiga en él es λ·e^(−λ·${DE_FABRICA_S})·instante; el peor caso es λ = 1/${DE_FABRICA_S} (una
petición cada ${DE_FABRICA_S} s por esa conexión):

| Instante | Dura | Peor caso con llegadas al azar: un \`POST\` de cada |
|---|---|---|
${redes.map(([que, red]) => `| ${que} | ${dec(corto + red)} a ${dec(largo + red)} ms | ${cuantos(red)} |`).join("\n")}

Con llegadas al azar, fuera de ese λ es más raro. **No lo es para quien pide a intervalos fijos cerca de
${DE_FABRICA_S} s**, que cae siempre cerca del cierre: la fila «de fábrica, 5 s», con peticiones a 5 s ± ${JITTER_MS} ms, da ${hoy5.fallos502}
de ${hoy5.segundas}. En Carta hay cadencias así: el lote de la analítica del comensal (\`INTERVALO_ENVIO_MS\`, ${loteMs} ms: un
\`POST\` que sale ese tiempo después del primer evento nuevo) y el modo degradado del personal
(\`INTERVALO_DEGRADADO_PERSONAL_MS\`, ${degradadoMs} ms: lecturas). Les toca si por esa conexión no pasa nada más en medio.

La red importa: el proxy no sabe que la API cerró hasta que le llega el aviso, así que el instante crece con el tiempo
de ida y vuelta entre los dos.

**Datos por conseguir:** (1) si el borde de Railway reutiliza sus conexiones con la aplicación y cuánto las guarda
(preguntar a su soporte; los 60 s que publica son de la conexión del cliente con el borde; si con la aplicación
guardara más de ${valor} s, el corte seguiría existiendo, más raro, y nada empeora); (2) cuántos 502 hay sobre los
\`POST\` de staging y producción en un periodo con tráfico (registros HTTP del despliegue en el panel de Railway); (3) el
tiempo de ida y vuelta entre el borde y la aplicación.

## El apagado

De \`SIGTERM\` a que termina el proceso, con ${CONEXIONES_CALLADAS} conexiones calladas abiertas y una línea de avisos del personal
(\`/op/eventos\`), ${VECES_APAGADO} veces cada una. Railway da ${DRENAJE_RAILWAY_S} s.

| uvicorn | Milisegundos | Mediana | Calladas abiertas → cerradas | La línea se cerró |
|---|---|---|---|---|
${lineasApagado.join("\n")}

## Lo que cuesta guardarlas (medido por la revisión, fuera de este guion)

La revisión de la maestra B, el 30 de diciembre: 2,000 conexiones calladas suman unos 8.5 MB por worker, igual con 5
que con 130 s, y ninguna conexión de la base; con 2,000 calladas y una línea, el apagado tarda 3.7 s con 5 y 3.4 s con
130.

## Qué ve quien pide cuando el borde contesta 502 (leído en el código, sin medir)

Es un HTML sin la envoltura de la API: \`aErrorApi\` (\`comensal/entrada/servicio.ts\`) lo vuelve un error genérico de
estado 502. En el fallo medido arriba la API **no recibió** la petición. Un 502 por otra causa (la aplicación muere
después de guardar) puede llegar con lo pedido ya hecho, y el teléfono no distingue los dos casos.

| Acción | Si no llegó | Si sí se hizo | Lo que dice hoy |
|---|---|---|---|
| Confirmar mi orden | La orden sigue armándose; al tocar otra vez va la misma \`Idempotency-Key\` | La misma clave devuelve la respuesta guardada; la lectura que trae la orden confirmada quita el aviso | «No pudimos completar la acción. Inténtalo de nuevo.» |
| Agregar un platillo | No se agregó; tocar otra vez es correcto | Sin clave: tocar antes de que la lectura lo enseñe lo agrega dos veces (la clave al agregar es T-4.140; en el panel, T-4.141) | El mismo |
| Llamar al mesero, desde «Mi orden» | No sonó | La clave se conserva 3 minutos: el segundo toque no llama dos veces | «No pudimos completar la acción. Inténtalo de nuevo.» |
| Llamar al mesero, desde las hojas de la cuenta | No sonó | Lo mismo | «No pudimos avisar al mesero. Inténtalo de nuevo.» |
| Llamar, desde la pantalla de otra mesa | No sonó | Lo mismo | «No pudimos avisar. Revisa tu señal e inténtalo de nuevo.» |
| «Atender», en el detalle de la mesa (personal) | Sigue sin atender | Repetir no da error | «No sabemos si se aplicó. Revisa la mesa antes de repetirlo.» |
| Atender una llamada o «Todo bien», en la lista de mesas (personal) | Sigue como estaba | La lista se vuelve a leer y enseña lo que quedó | «No pudimos hacerlo. Inténtalo de nuevo en un momento.» |

Ninguna se repite sola. Salvo el detalle de la mesa, que dice que no se sabe, todas dicen «no pudimos» de algo que
quizá sí quedó. Eso no se cambia en esta tarea.

## Antecedentes en el repositorio

Guiones de Node que hablan directo con uvicorn ya caían por esto mismo: 15 de 250 peticiones antes y 0 después de
dejar de reutilizar conexiones (skill \`/pruebas\`), y 56 de 250 antes en \`frontend/scripts/comun.mjs\`. Son
mediciones de guiones, sin proxy en medio: no sustituyen la de arriba.
`;
}

/** Una constante de tiempo del cliente, leída de su archivo: el informe no la copia a mano. */
function constanteDelCliente(archivo, nombre) {
  const fuente = readFileSync(join(RAIZ, "frontend/src", archivo), "utf8");
  const valor = fuente.match(new RegExp(`const ${nombre} = (\\d+);`))?.[1];
  if (!valor) throw new Error(`no encontré ${nombre} en frontend/src/${archivo}`);
  return Number(valor);
}

// ── El programa ──────────────────────────────────────────────────────────────────────────────────────────────────

async function principal() {
  // Sin esto, una interrupción deja el grupo de uvicorn vivo: `exit` no corre con una señal.
  for (const senal of ["SIGINT", "SIGTERM"]) process.on(senal, () => process.exit(130));
  const orden = ordenDelDockerfile();
  const valor = a.valor === undefined ? orden.valorActual : Number(a.valor);
  const version = execFileSync("uv", ["run", "python", "-c", "import uvicorn; print(uvicorn.__version__)"], { cwd: RAIZ, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const fabrica = execFileSync("uv", ["run", "python", "-c", "import uvicorn; print(uvicorn.Config('x:y').timeout_keep_alive)"], { cwd: RAIZ, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  if (Number(fabrica) !== DE_FABRICA_S) throw new Error(`uvicorn ${version} trae ${fabrica} s de fábrica, no ${DE_FABRICA_S}: revisa este guion.`);

  const carpeta = mkdtempSync(join(tmpdir(), "carta-conexion-"));
  process.on("exit", () => rmSync(carpeta, { recursive: true, force: true }));
  decir("Preparando la base (alembic y la semilla)…");
  const { base, env, borde } = prepararBase(carpeta);
  const codigo = secreto(psqlEn(base, "select codigo_publico from mesa where activa order by numero limit 1"), "codigo");

  const variantes = [{ clave: "hoy", nombre: `de fábrica (${DE_FABRICA_S} s)`, guion: orden.sinArgumento }];
  if (valor !== null) variantes.push({ clave: "nuevo", nombre: `el nuevo (${valor} s)`, guion: conValor(orden.sinArgumento, valor) });

  const filas = [];
  for (const v of variantes) {
    const registro = join(carpeta, `uvicorn-${v.clave}.log`);
    const api = await arrancar(v.guion, env, registro);
    for (const esperaMs of ESPERAS_MS) {
      const m = await medir(api, borde, codigo, esperaMs, registro);
      filas.push({ clave: v.clave, variante: v.nombre, m });
      decir(`${v.nombre}, espera ${esperaMs / 1000} s: ${m.fallos502} de ${m.posts} POST con 502 (${m.reutilizadas}/${m.segundas} segundas por la misma conexión; llegaron ${m.llegaronALaApi}; otros ${m.otros}) ${JSON.stringify(m.errores)}`);
    }
    await api.detener();
  }

  const apagados = [];
  if (a["sin-apagado"] === undefined) {
    for (const v of variantes) {
      const corridas = [];
      for (let i = 0; i < VECES_APAGADO; i++) {
        const r = await apagar(v.guion, env, base, borde, join(carpeta, `apagado-${v.clave}.log`));
        corridas.push(r);
        decir(`Apagado ${v.nombre} (${i + 1}): ${Math.round(r.ms)} ms; calladas abiertas ${r.abiertasAlApagar}, cerradas ${r.calladasCerradas}; línea cerrada ${r.lineaCerrada}`);
      }
      apagados.push({ clave: v.clave, variante: v.nombre, corridas });
    }
  }

  const problemas = [];
  const de = (clave, ms) => filas.find((f) => f.clave === clave && f.m.esperaMs === ms)?.m;
  for (const f of filas) {
    const donde = `${f.variante}, ${f.m.esperaMs / 1000} s`;
    if (f.m.fallosDeLaPrimera > 0) problemas.push(`${donde}: ${f.m.fallosDeLaPrimera} fallos en la primera petición, que no reutiliza nada`);
    if (f.m.otros > 0) problemas.push(`${donde}: ${f.m.otros} respuestas que no son 200 ni 502`);
    if (f.m.llegaronALaApi !== f.m.posts - f.m.fallos502) problemas.push(`${donde}: a la API llegaron ${f.m.llegaronALaApi} y se esperaban ${f.m.posts - f.m.fallos502}`);
    if (f.m.esperaMs === 3000 && f.m.fallos502 > 0) problemas.push(`${donde}: ${f.m.fallos502} fallos en el control de 3 s`);
    if (f.m.esperaMs === 3000 && f.m.reutilizadas < f.m.segundas * 0.9) problemas.push(`${donde}: sólo ${f.m.reutilizadas} reutilizaron la conexión: el control no vale`);
  }
  const sinHallazgo = "con lo de fábrica no falló ninguno a los 5 s: no hay hallazgo";
  const control = de("hoy", 5000);
  const [minimo, maximo] = REUTILIZADAS_ENTRE.map((f) => f * control.segundas);
  if (control.reutilizadas < minimo || control.reutilizadas > maximo) {
    problemas.push(`no se midió: ninguna o casi todas cayeron del mismo lado del cierre (reutilizaron ${control.reutilizadas} de ${control.segundas})`);
  } else if (control.fallos502 === 0) problemas.push(sinHallazgo);
  const conCabecera = filas.reduce((s, f) => s + f.m.cabeceraKeepAlive, 0);
  if (conCabecera > 0) problemas.push(`${conCabecera} respuestas con la cabecera Keep-Alive: el informe afirma que uvicorn no la manda`);
  if (valor === null) problemas.push("el Dockerfile no tiene --timeout-keep-alive (o pasa --valor)");
  else if (de("nuevo", 5000).fallos502 > 0) problemas.push(`el nuevo, 5 s: ${de("nuevo", 5000).fallos502} fallos`);
  if (valor !== null && de("nuevo", 5000).reutilizadas < CLIENTES * 0.9) problemas.push("el nuevo, 5 s: casi nadie reutilizó la conexión, no se probó nada");
  for (const p of apagados) {
    if (p.corridas.some((c) => !c.lineaCerrada || c.calladasCerradas !== CONEXIONES_CALLADAS)) problemas.push(`apagado ${p.variante}: quedaron conexiones abiertas`);
    if (p.corridas.some((c) => c.abiertasAlApagar !== CONEXIONES_CALLADAS)) problemas.push(`apagado ${p.variante}: las calladas se cerraron antes de apagar`);
    if (p.clave === "nuevo") {
      const antes = mediana(apagados.find((x) => x.clave === "hoy").corridas.map((c) => c.ms));
      const despues = mediana(p.corridas.map((c) => c.ms));
      if (despues > antes + HOLGURA_APAGADO_MS || despues > DRENAJE_RAILWAY_S * 1000) problemas.push(`apagado: ${Math.round(despues)} ms frente a ${Math.round(antes)} ms`);
    }
  }

  // El informe afirma cosas que las comprobaciones de arriba sostienen: con una en falso no se escribe.
  if (a.informe !== undefined && problemas.length === 0) {
    const destino = resolve(RAIZ, a.informe);
    const maquina = `una sesión de nube (Node ${process.version}), todo en la misma máquina`;
    writeFileSync(destino, informe({ fecha: new Date().toISOString().slice(0, 10), valor, filas, apagados, version, maquina }));
    decir(`Informe: ${relative(RAIZ, destino)}`);
  }

  for (const p of problemas) decir(`✗ ${p}`);
  if (problemas.length === 0) decir("✓ Con lo de fábrica fallan a los 5 s; con el valor nuevo, ninguno; a los 3 s, ninguno; el apagado no tarda más.");
  process.exit(problemas.length === 0 ? 0 : problemas.length === 1 && problemas[0] === sinHallazgo ? 2 : 1);
}

await principal();
