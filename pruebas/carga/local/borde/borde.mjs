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
// Antes de medir pide /health por el borde: si la respuesta trae X-Carta-Borde, la regla de
// Cloudflare es de respuesta (el secreto está expuesto) y sale con 1 sin imprimir el valor.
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
if (!["directo", "borde"].includes(PRUEBA)) negarse("--prueba directo | borde");
const CONECTAR = a.conectar ?? null;
if (PRUEBA === "directo" && !LOCAL && !/^[a-z0-9-]+\.up\.railway\.app$/.test(CONECTAR ?? "")) {
  negarse("--prueba directo contra staging necesita --conectar <x>.up.railway.app (el CNAME de staging).");
}
if (CONECTAR && LOCAL) negarse("--conectar sólo tiene sentido contra staging.");
const SECRETO = process.env.SECRETO_DEL_BORDE ?? "";
if (LOCAL && PRUEBA === "borde" && !SECRETO) negarse("En local, «borde» necesita SECRETO_DEL_BORDE en el entorno (el mismo que la API).");
if (!LOCAL && SECRETO) negarse("Contra staging el secreto no se usa: la cabecera la pone Cloudflare. Quita SECRETO_DEL_BORDE del entorno.");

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

// Antes de medir (revisión de T-2.8, ronda 2, B6): la regla de Cloudflare debe ser de PETICIÓN.
// Si es de respuesta, el origen nunca recibe la cabecera y cada respuesta entrega el secreto a
// cualquiera. Sólo se mira si la cabecera está; nunca se imprime su valor ni su largo.
async function comprobarRegla() {
  const r = await pedir("GET", "/health");
  if (r.estado === 0) negarse(`No se pudo pedir /health por ${BASE.host}: ${r.error}`);
  if (Object.prototype.hasOwnProperty.call(r.cabeceras ?? {}, "x-carta-borde")) {
    console.error(
      "la regla de Cloudflare es de respuesta: el secreto está expuesto; rehazla como Request Header Transform y genera valores nuevos",
    );
    process.exit(1);
  }
}

await comprobarRegla();
const resultado = PRUEBA === "directo" ? await directo() : await borde();
console.log(JSON.stringify(resultado));
process.exit(resultado.cumple ? 0 : 1);
