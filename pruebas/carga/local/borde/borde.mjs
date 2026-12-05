// Verificación de T-2.8 (el límite por IP sólo cree al borde). Sin dependencias: Node 22.
//
// Dos pruebas, las del brief de T-2.8 (docs/plan/04_Fases_y_Tareas.md §6):
//
//   --prueba directo   N peticiones sin cookie a /api/v1/p/menu/no-existe entrando SIN Cloudflare,
//                      rotando X-Forwarded-For, CF-Connecting-IP y valores inventados de X-Carta-Borde.
//                      Pasa si aparece el 429 de la app antes de la petición 600 × WORKERS + 1.
//   --prueba borde     COMENSALES teléfonos detrás de UNA IP, a través de Cloudflare: cada uno entra a
//                      una mesa (códigos en --codigos, uno por línea, fuera del repositorio), pide el menú
//                      y su estado cada 3 s durante --duracion s. Pasa si nadie recibe un 429.
//   --prueba regla     Sólo la comprobación de antes de medir (abajo), sin carga: la de la rotación.
//
// Destinos (lista blanca; producción nunca):
//   staging   --base https://staging.carta.cooking. Para «directo», además --conectar <x>.up.railway.app:
//             el CNAME que Railway dio para staging (Settings → Networking del servicio `api` de staging).
//             Se conecta ahí y se manda Host y SNI de staging, como hizo la maestra el 11 de noviembre.
//   local     --base http://127.0.0.1:8000 (o localhost) contra uvicorn arrancado con SECRETO_DEL_BORDE
//             en su entorno; para «borde» el guion añade la cabecera que pondría Cloudflare leyendo la
//             MISMA variable de su propio entorno. El secreto nunca se imprime ni va en un argumento.
//
// Ejemplos:
//   node borde.mjs --base https://staging.carta.cooking --prueba directo --conectar abc.up.railway.app --workers 2
//   node borde.mjs --base https://staging.carta.cooking --prueba borde --codigos $CODIGOS --comensales 52
//   SECRETO_DEL_BORDE=… node borde.mjs --base http://127.0.0.1:8000 --prueba directo --workers 2
// Antes de medir pide /health por el borde y exige (revisión de T-2.8, ronda 3, B1):
//   - que la respuesta NO traiga X-Carta-Borde (si la trae, la regla es de respuesta: secreto expuesto);
//   - que su cuerpo diga "borde": "vigente" (o "nuevo" con --esperar nuevo, en la rotación): sin regla o
//     con un valor mal tecleado diría null y todo producción caería en el cubo DIRECTO;
//   - con --conectar (entrando directo a Railway, sin Cloudflare), "borde": null.
// Sale con 1 si algo no cuadra, sin imprimir nunca el valor ni su largo. En local la cabecera la pone
// el guion con SECRETO_DEL_BORDE (o SECRETO_DEL_BORDE_NUEVO con --esperar nuevo) de su entorno.
// Imprime una línea JSON con el resultado y `cumple`; sale con 0 si cumple, 1 si no, 2 si se niega.
import http from "node:http";
import https from "node:https";
import fs from "node:fs";

const a = Object.fromEntries(
  process.argv.slice(2).reduce((acc, v, i, arr) => {
    if (v.startsWith("--")) acc.push([v.slice(2), arr[i + 1] && !arr[i + 1].startsWith("--") ? arr[i + 1] : "1"]);
    return acc;
  }, []),
);
const negarse = (motivo) => {
  console.error(motivo);
  process.exit(2);
};

const BASE = new URL(a.base ?? "http://127.0.0.1:8000");
const PERMITIDOS = new Set(["staging.carta.cooking", "127.0.0.1", "localhost"]);
if (!PERMITIDOS.has(BASE.hostname)) negarse(`Sólo contra ${[...PERMITIDOS].join(", ")}; nunca contra producción.`);
const LOCAL = BASE.hostname !== "staging.carta.cooking";
const PRUEBA = a.prueba;
if (!["directo", "borde", "regla"].includes(PRUEBA)) negarse("--prueba directo | borde | regla");
const ESPERAR = a.esperar ?? "vigente";
if (!["vigente", "nuevo"].includes(ESPERAR)) negarse("--esperar vigente | nuevo");
const CONECTAR = a.conectar ?? null;
if (PRUEBA === "directo" && !LOCAL && !/^[a-z0-9-]+\.up\.railway\.app$/.test(CONECTAR ?? "")) {
  negarse("--prueba directo contra staging necesita --conectar <x>.up.railway.app (el CNAME de staging).");
}
if (CONECTAR && LOCAL) negarse("--conectar sólo tiene sentido contra staging.");
const VARIABLE = ESPERAR === "nuevo" ? "SECRETO_DEL_BORDE_NUEVO" : "SECRETO_DEL_BORDE";
const SECRETO = process.env[VARIABLE] ?? "";
if (LOCAL && !SECRETO) negarse(`En local el guion hace de Cloudflare: necesita ${VARIABLE} en el entorno (el mismo que la API).`);
if (!LOCAL && (process.env.SECRETO_DEL_BORDE || process.env.SECRETO_DEL_BORDE_NUEVO)) {
  negarse("Contra staging el secreto no se usa: la cabecera la pone Cloudflare. Quita SECRETO_DEL_BORDE y SECRETO_DEL_BORDE_NUEVO del entorno.");
}

const WORKERS = Number(a.workers ?? 2);
const LIMITE_IP = 600; // 04_API_Spec §1.5, por worker
const N = Number(a.n ?? 1400);
const COMENSALES = Number(a.comensales ?? 52);
const DURACION = Number(a.duracion ?? 60);
const H = BASE.protocol === "https:" ? https : http;
const agente = new H.Agent({ keepAlive: true, maxSockets: 64 });
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

function pedir(metodo, ruta, { cabeceras = {}, cuerpo = null, directo = false } = {}) {
  const opciones = {
    host: directo && CONECTAR ? CONECTAR : BASE.hostname,
    port: BASE.port || undefined,
    path: ruta,
    method: metodo,
    agent: agente,
    headers: { host: BASE.host, "user-agent": "carta-verificacion-t-2.8", ...cabeceras },
  };
  if (BASE.protocol === "https:") opciones.servername = BASE.hostname;
  return new Promise((resolve) => {
    const req = H.request(opciones, (res) => {
      const trozos = [];
      res.on("data", (t) => trozos.push(t));
      res.on("end", () => resolve({ estado: res.statusCode, cabeceras: res.headers, cuerpo: Buffer.concat(trozos).toString() }));
    });
    req.on("error", (e) => resolve({ estado: 0, error: e.code ?? e.message }));
    req.setTimeout(15000, () => req.destroy(new Error("plazo")));
    if (cuerpo) req.write(cuerpo);
    req.end();
  });
}

async function directo() {
  const estados = {};
  let primer429 = null;
  let siguiente = 0;
  const una = async (i) => {
    const falsas = {
      "x-forwarded-for": `${(i % 200) + 11}.${i % 250}.${(i >> 8) % 250}.7, 203.0.113.${i % 250}`,
      "cf-connecting-ip": `198.51.100.${i % 250}`,
    };
    if (i % 3 === 0) falsas["x-carta-borde"] = `adivinanza-${String(i).padStart(40, "0")}`;
    const r = await pedir("GET", "/api/v1/p/menu/no-existe", { cabeceras: falsas, directo: true });
    estados[r.estado] = (estados[r.estado] ?? 0) + 1;
    if (r.estado === 429 && (primer429 === null || i + 1 < primer429)) primer429 = i + 1;
  };
  // 8 a la vez: rápido (≈ 7 s como la medición del 11 de noviembre) sin que el orden importe mucho.
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (siguiente < N) await una(siguiente++);
  }));
  const tope = LIMITE_IP * WORKERS;
  return { prueba: "directo", base: BASE.host, conectar: CONECTAR, n: N, workers: WORKERS, estados, primer_429: primer429, tope, cumple: primer429 !== null && primer429 <= tope + 1 && !estados[0] };
}

async function borde() {
  if (!a.codigos) negarse("--prueba borde necesita --codigos <archivo con un código de mesa por línea>.");
  const codigos = fs.readFileSync(a.codigos, "utf8").split("\n").map((l) => l.trim()).filter(Boolean);
  if (!codigos.length) negarse("El archivo de códigos está vacío.");
  // En local la «IP» detrás de la que están todos es una sola, la que pondría Cloudflare.
  const delBorde = LOCAL ? { "x-carta-borde": SECRETO, "cf-connecting-ip": "203.0.113.52" } : {};
  const estados = {};
  const anotar = (r) => (estados[r.estado] = (estados[r.estado] ?? 0) + 1);
  const fin = Date.now() + DURACION * 1000;
  const comensal = async (i) => {
    await espera(Math.random() * 3000);
    const r = await pedir("POST", "/api/v1/p/sesion/entrar", {
      cabeceras: { "content-type": "application/json", ...delBorde },
      cuerpo: JSON.stringify({ codigo_mesa: codigos[i % codigos.length] }),
    });
    anotar(r);
    if (r.estado !== 200) return;
    const galleta = (r.cabeceras["set-cookie"] ?? []).map((c) => c.split(";")[0]).join("; ");
    const slug = JSON.parse(r.cuerpo).sesion.restaurante.slug;
    const conCookie = { cookie: galleta, ...delBorde };
    anotar(await pedir("GET", `/api/v1/p/menu/${slug}`, { cabeceras: conCookie }));
    let etag = null;
    while (Date.now() < fin) {
      const e = await pedir("GET", "/api/v1/p/sesion", { cabeceras: etag ? { ...conCookie, "if-none-match": etag } : conCookie });
      anotar(e);
      if (e.cabeceras?.etag) etag = e.cabeceras.etag;
      await espera(3000);
    }
  };
  await Promise.all(Array.from({ length: COMENSALES }, (_, i) => comensal(i)));
  return { prueba: "borde", base: BASE.host, comensales: COMENSALES, mesas: codigos.length, duracion_s: DURACION, estados, cumple: !estados[429] && !estados[0] && (estados[200] ?? 0) > 0 };
}

// Antes de medir. Ronda 2, B6: la regla de Cloudflare debe ser de PETICIÓN (si es de respuesta, el
// origen nunca recibe la cabecera y cada respuesta entrega el secreto a cualquiera). Ronda 3, B1:
// comprobación POSITIVA: /health dice qué secreto casó, así que una regla ausente o un valor mal
// tecleado no pasan por buenos. Nunca se imprime el valor ni su largo.
function bordeDe(r) {
  try {
    const cuerpo = JSON.parse(r.cuerpo);
    return Object.prototype.hasOwnProperty.call(cuerpo, "borde") ? cuerpo.borde : undefined;
  } catch {
    return undefined;
  }
}

async function comprobarRegla() {
  const r = await pedir("GET", "/health", { cabeceras: LOCAL ? { "x-carta-borde": SECRETO } : {} });
  if (r.estado !== 200) negarse(`/health por ${BASE.host} no respondió 200: ${r.estado || r.error}`);
  if (r.cabeceras["cache-control"] !== "no-store") {
    console.error("/health no sale con Cache-Control: no-store: el borde podría dar la respuesta de otra petición");
    process.exit(1);
  }
  if (Object.prototype.hasOwnProperty.call(r.cabeceras, "x-carta-borde")) {
    console.error(
      "la regla de Cloudflare es de respuesta: el secreto está expuesto; rehazla como Request Header Transform y genera valores nuevos",
    );
    process.exit(1);
  }
  const casado = bordeDe(r);
  if (casado !== ESPERAR) {
    console.error(
      casado === undefined
        ? "/health no dice qué secreto del borde casó: la API desplegada no trae la ronda 3 de T-2.8"
        : `por el borde /health dice "borde": ${JSON.stringify(casado)} y se esperaba "${ESPERAR}": ` +
            "la regla de Cloudflare no llega o su valor no es el de Railway (repite el paso K con un valor nuevo)",
    );
    process.exit(1);
  }
  if (PRUEBA === "directo") {
    // Entrando directo (sin Cloudflare) nada debe casar, ni con una cabecera inventada.
    const d = await pedir("GET", "/health", { cabeceras: { "x-carta-borde": "a".repeat(64) }, directo: true });
    if (d.estado !== 200) negarse(`/health directo no respondió 200: ${d.estado || d.error}`);
    if (bordeDe(d) !== null) {
      console.error(`entrando directo /health dice "borde": ${JSON.stringify(bordeDe(d))} y se esperaba null`);
      process.exit(1);
    }
  }
  return casado;
}

const regla = await comprobarRegla();
if (PRUEBA === "regla") {
  console.log(JSON.stringify({ prueba: "regla", base: BASE.host, borde: regla, cumple: true }));
  process.exit(0);
}
const resultado = PRUEBA === "directo" ? await directo() : await borde();
console.log(JSON.stringify(resultado));
process.exit(resultado.cumple ? 0 : 1);
