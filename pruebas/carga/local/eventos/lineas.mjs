// Generador de líneas de avisos contra la ruta REAL `GET /api/v1/p/sesion/eventos` (T-3.20, ADR-018).
// Sin dependencias: Node 22. Dos usos:
//
// 1. Medición de la decisión 4.2 del ADR-018 (sólo contra una API LOCAL):
//      node lineas.mjs --codigos ../codigos.txt --padre <pid uvicorn> --variante a --miembros 5000 \
//           --por-mesa 3 --eventos-min-mesa 1 --duracion 600 --matar-escucha-en 300 --matar-escucha-s 30
//    (a) latido con versión y sin respaldo: el teléfono pide su estado sólo si el `cambio` o el latido
//        traen una versión que no es la suya; (b) latido sin versión y respaldo de una lectura cada 60 s.
//    La API debe arrancar con LINEA_LATIDO_CON_VERSION=true para (a) y false para (b).
//    `--matar-escucha-en T` mata la escucha de UN worker a los T s y la mantiene caída `--matar-escucha-s`
//    (pg_terminate_backend cada 0.3 s de la conexión `carta-escucha-<pid>`; necesita `psql` y PGURL).
//    Imprime una línea JSON con la CPU de los workers y el atraso por escritura: para cada escritura, el
//    máximo sobre los teléfonos de su mesa de (momento en que el teléfono tiene el estado nuevo − momento
//    de la escritura). «Tiene el estado nuevo» = una lectura (200 o 304) que empezó después de que la
//    escritura terminó, o un aviso cuya versión ya es la suya recibido ≥ 1 s después.
//
// 2. Verificación en staging (skill `/carga`, «Líneas de avisos en staging»): --base https://staging…
//    con `--verif 1|2|6b|6c`. Nunca contra producción: se niega si la base es carta.cooking.
import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import { execFile } from "node:child_process";

const a = Object.fromEntries(
  process.argv.slice(2).reduce((acc, v, i, arr) => {
    if (v.startsWith("--")) acc.push([v.slice(2), arr[i + 1] && !arr[i + 1].startsWith("--") ? arr[i + 1] : "1"]);
    return acc;
  }, []),
);
const BASE = new URL(a.base ?? "http://127.0.0.1:8000");
// Lista blanca (revisión de T-3.20, C2): una lista negra dejaba pasar `carta-produccion.up.railway.app`.
const PERMITIDOS = new Set(["staging.carta.cooking", "127.0.0.1", "localhost"]);
if (!PERMITIDOS.has(BASE.hostname)) {
  console.error(`Sólo contra ${[...PERMITIDOS].join(", ")}; nunca contra producción (ADR-018).`);
  process.exit(2);
}
const LOCAL = ["127.0.0.1", "localhost"].includes(BASE.hostname);
const H = BASE.protocol === "https:" ? https : http;
const VARIANTE = a.variante ?? "a";
const VERIF = a.verif ?? null;
const MIEMBROS = Number(a.miembros ?? 300);
const POR_MESA = Number(a["por-mesa"] ?? 3);
const EV_MIN_MESA = Number(a["eventos-min-mesa"] ?? 1);
const DURACION = Number(a.duracion ?? 600);
const RESPALDO = VARIANTE === "b" ? 60 : 0;
const RAMPA = Number(a.rampa ?? 400); // líneas nuevas por segundo al abrir
const MATAR_EN = a["matar-escucha-en"] ? Number(a["matar-escucha-en"]) : null;
const MATAR_S = Number(a["matar-escucha-s"] ?? 30);
const codigos = fs.readFileSync(a.codigos, "utf8").split("\n").filter(Boolean);
const agente = new H.Agent({ keepAlive: true, maxSockets: 256 });
const ahora = () => performance.now();
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
// En local, IPs públicas al azar (la API cuenta los topes por IP: 300 líneas, 600 entradas por minuto).
const ipAleatoria = () => `${45 + Math.floor(Math.random() * 150)}.${Math.floor(Math.random() * 256)}.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 253)}`;
const cabIp = () => (LOCAL ? { "x-forwarded-for": ipAleatoria() } : {});

function pedir(metodo, ruta, { cabeceras = {}, cuerpo = null } = {}) {
  return new Promise((resolve) => {
    const req = H.request({ host: BASE.hostname, port: BASE.port || undefined, path: ruta, method: metodo, agent: agente, headers: cabeceras }, (res) => {
      const trozos = [];
      res.on("data", (t) => trozos.push(t));
      res.on("end", () => resolve({ estado: res.statusCode, cabeceras: res.headers, cuerpo: Buffer.concat(trozos) }));
    });
    req.on("error", () => resolve({ estado: 0, cabeceras: {}, cuerpo: Buffer.alloc(0) }));
    req.setTimeout(30000, () => req.destroy());
    if (cuerpo) req.write(cuerpo);
    req.end();
  });
}

async function preparar(n = MIEMBROS) {
  const archivo = `${a.codigos}.lineas.${n}x${POR_MESA}.${BASE.hostname}.json`;
  if (fs.existsSync(archivo)) return JSON.parse(fs.readFileSync(archivo, "utf8"));
  const miembros = [];
  const cola = Array.from({ length: n }, (_, i) => ({ i, codigo: codigos[Math.floor(i / POR_MESA)] }));
  if (!cola.at(-1).codigo) throw new Error("faltan mesas: corre sembrar_mesas.sh con más");
  let sig = 0;
  await Promise.all(Array.from({ length: LOCAL ? 32 : 4 }, async () => {
    for (;;) {
      const t = cola[sig++];
      if (!t) return;
      const r = await pedir("POST", "/api/v1/p/sesion/entrar", { cabeceras: { "content-type": "application/json", ...cabIp() }, cuerpo: JSON.stringify({ codigo_mesa: t.codigo }) });
      if (r.estado !== 200) throw new Error(`entrar ${r.estado} ${r.cuerpo}`);
      miembros[t.i] = { cookie: r.cabeceras["set-cookie"].find((c) => c.startsWith("carta_invitado=")).split(";")[0], codigo: t.codigo, ip: LOCAL ? ipAleatoria() : null };
      if (!LOCAL) await espera(250); // en staging, sin pasar el límite de tasa de Cloudflare
    }
  }));
  fs.writeFileSync(archivo, JSON.stringify(miembros));
  return miembros;
}

// ---- CPU de los workers por /proc (sólo local) ----
function stat(pid) {
  try { const s = fs.readFileSync(`/proc/${pid}/stat`, "utf8"); return s.slice(s.lastIndexOf(")") + 2).split(" "); } catch { return null; }
}
const cpuDe = (pid) => { const f = stat(pid); return f ? (Number(f[11]) + Number(f[12])) / 100 : 0; };
function workers() {
  if (!a.padre) return [];
  return fs.readdirSync("/proc").filter((p) => /^\d+$/.test(p)).filter((p) => {
    const f = stat(p);
    try { return f && f[1] === String(a.padre) && fs.readFileSync(`/proc/${p}/cmdline`, "utf8").includes("spawn_main"); } catch { return false; }
  });
}
const pct = (v, p) => (v.length ? +v[Math.min(v.length - 1, Math.floor((p / 100) * v.length))].toFixed(1) : null);

// ---- Estado ----
const m = { get: {}, cambios: 0, latidos: 0, latidos_con_version: 0, holas: 0, fines: {}, reconexiones: 0, fallos: {}, escrituras: 0, escrituras_err: 0, repeticiones: 0, entrega: [] };
const mesas = new Map(); // codigo -> { miembros, escrituras: [{t0, tc, pendientes:Set, max}] }
let abiertas = 0;
let detener = false;

function resolver(mb, hasta, r) {
  const mesa = mesas.get(mb.codigo);
  for (const w of mesa.escrituras) {
    if (w.tc !== null && w.tc <= hasta && w.pendientes.has(mb)) {
      w.pendientes.delete(mb);
      w.max = Math.max(w.max, r - w.t0);
    }
  }
}

async function leerEstado(mb, anunciada = null, repetida = false) {
  if (mb.enVuelo) { mb.otra = true; return; }
  mb.enVuelo = true;
  do {
    mb.otra = false;
    const s = ahora();
    const r = await pedir("GET", "/api/v1/p/sesion", { cabeceras: { cookie: mb.cookie, ...(mb.ip ? { "x-forwarded-for": mb.ip } : {}), ...(mb.etag ? { "if-none-match": mb.etag } : {}) } });
    m.get[r.estado] = (m.get[r.estado] ?? 0) + 1;
    if (r.estado === 200) mb.etag = r.cabeceras.etag;
    if (r.estado === 200 || r.estado === 304) resolver(mb, s, ahora());
  } while (mb.otra);
  mb.enVuelo = false;
  // AC-40.2: si la respuesta no trae la versión anunciada, una repetición a los ≈ 300 ms.
  if (anunciada && mb.etag !== anunciada && !repetida) {
    m.repeticiones++;
    setTimeout(() => leerEstado(mb, anunciada, true), 300);
  }
}

function alAnunciar(mb, etag) {
  if (etag === mb.etag) resolver(mb, ahora() - 1000, ahora());
  else leerEstado(mb, etag);
}

function abrir(mb, alAbrir = null) {
  if (detener) return;
  const req = H.request({ host: BASE.hostname, port: BASE.port || undefined, path: "/api/v1/p/sesion/eventos", method: "GET", agent: false, headers: { cookie: mb.cookie, accept: "text/event-stream", ...(mb.ip ? { "x-forwarded-for": mb.ip } : {}) } }, (res) => {
    if (alAbrir) alAbrir(res.statusCode);
    if (res.statusCode !== 200) {
      m.fallos[res.statusCode] = (m.fallos[res.statusCode] ?? 0) + 1;
      res.resume();
      // La app lee su estado antes de recrear la línea y reintenta con azar (T-3.21).
      if (!detener && !mb.sinReabrir) setTimeout(() => abrir(mb), 3000 + Math.random() * 5000);
      return;
    }
    abiertas++;
    mb.abierta = true;
    mb.abiertaEn = ahora();
    let bufer = "";
    res.setEncoding("utf8");
    res.on("data", (t) => {
      bufer += t;
      let i;
      while ((i = bufer.indexOf("\n\n")) >= 0) {
        const bloque = bufer.slice(0, i);
        bufer = bufer.slice(i + 2);
        let evento = null, datos = null;
        for (const linea of bloque.split("\n")) {
          if (linea.startsWith("retry:")) mb.retry = Number(linea.slice(6));
          else if (linea.startsWith("event:")) evento = linea.slice(6).trim();
          else if (linea.startsWith("data:")) datos = JSON.parse(linea.slice(5).trim());
        }
        if (mb.alMensaje) mb.alMensaje(evento, datos);
        if (evento === "hola") { m.holas++; alAnunciar(mb, datos.etag); }
        else if (evento === "cambio") { m.cambios++; const w = mesas.get(mb.codigo).ultima; if (w) m.entrega.push(ahora() - w.t0); alAnunciar(mb, datos.etag); }
        else if (evento === "latido") { m.latidos++; if (datos.etag) { m.latidos_con_version++; alAnunciar(mb, datos.etag); } }
        else if (evento === "fin") { m.fines[datos.motivo] = (m.fines[datos.motivo] ?? 0) + 1; mb.sinReabrir = true; }
      }
    });
    res.on("close", () => {
      if (mb.abierta) { abiertas--; mb.abierta = false; }
      if (mb.alCerrar) mb.alCerrar(ahora() - mb.abiertaEn, res.complete);
      if (!detener && !mb.sinReabrir) { m.reconexiones++; setTimeout(() => { abrir(mb); }, mb.retry); }
    });
  });
  req.on("error", (e) => {
    m.fallos[e.code ?? "error"] = (m.fallos[e.code ?? "error"] ?? 0) + 1;
    if (mb.abierta) { abiertas--; mb.abierta = false; }
    if (!detener && !mb.sinReabrir) setTimeout(() => abrir(mb), mb.retry + Math.random() * 5000);
  });
  req.end();
}

async function escribir(mesa) {
  const mb = mesa.miembros[Math.floor(Math.random() * mesa.miembros.length)];
  const w = { t0: ahora(), tc: null, pendientes: new Set(mesa.miembros), max: 0 };
  mesa.escrituras.push(w);
  mesa.ultima = w;
  const r = await pedir("PATCH", "/api/v1/p/miembro", { cabeceras: { cookie: mb.cookie, "content-type": "application/json", ...(mb.ip ? { "x-forwarded-for": mb.ip } : {}) }, cuerpo: JSON.stringify({ alias: `Ana ${Math.floor(Math.random() * 1e6)}` }) });
  if (r.estado === 200) { m.escrituras++; w.tc = ahora(); }
  else { m.escrituras_err++; mesa.escrituras.splice(mesa.escrituras.indexOf(w), 1); }
}

function matarEscucha(pid) {
  return new Promise((resolve) => {
    execFile("psql", [process.env.PGURL ?? "postgresql://carta:carta_dev_password@127.0.0.1:5432/carta_db", "-qAtc", `select count(pg_terminate_backend(pid)) from pg_stat_activity where application_name = 'carta-escucha-${pid}'`], (err, out) => resolve(err ? -1 : Number(out.trim())));
  });
}

async function medir() {
  const lista = await preparar();
  for (const mb of lista) {
    Object.assign(mb, { etag: null, retry: 3000, enVuelo: false, otra: false, abierta: false });
    if (!mesas.has(mb.codigo)) mesas.set(mb.codigo, { miembros: [], escrituras: [], ultima: null });
    mesas.get(mb.codigo).miembros.push(mb);
  }
  const pids = workers();
  const t0 = ahora();
  for (let i = 0; i < lista.length; i++) {
    abrir(lista[i]);
    if (i % Math.max(1, Math.floor(RAMPA / 20)) === 0) await espera(50);
  }
  while (abiertas < lista.length && ahora() - t0 < 120000) await espera(100);
  await espera(3000);
  if (RESPALDO > 0) for (const mb of lista) setTimeout(function respaldo() { if (detener) return; leerEstado(mb); setTimeout(respaldo, RESPALDO * 1000); }, Math.random() * RESPALDO * 1000);
  for (const k of Object.keys(m)) if (typeof m[k] === "number") m[k] = 0; else if (Array.isArray(m[k])) m[k] = []; else m[k] = {};
  for (const mesa of mesas.values()) { mesa.escrituras = []; mesa.ultima = null; }
  const cpu0 = pids.map(cpuDe);
  const inicio = ahora();
  const tasa = (mesas.size * EV_MIN_MESA) / 60;
  const mesasArr = [...mesas.values()];
  let proxima = ahora();
  let matando = null;
  const victima = pids[0];
  let matadas = 0;
  while (ahora() - inicio < DURACION * 1000) {
    const t = (ahora() - inicio) / 1000;
    if (MATAR_EN !== null && victima && t >= MATAR_EN && t < MATAR_EN + MATAR_S) {
      if (!matando || ahora() - matando > 300) { matando = ahora(); matarEscucha(victima).then((n) => { if (n > 0) matadas += n; }); }
    }
    if (ahora() >= proxima) {
      escribir(mesasArr[Math.floor(Math.random() * mesasArr.length)]);
      proxima += -Math.log(1 - Math.random()) * (1000 / tasa);
      continue;
    }
    await espera(Math.max(1, Math.min(20, proxima - ahora())));
  }
  const fin = ahora();
  const cpu = pids.map((p, i) => cpuDe(p) - cpu0[i]);
  const seg = (fin - inicio) / 1000;
  // Atraso: escrituras que terminaron ≥ 90 s antes del final (las del final aún no tuvieron su ocasión).
  await espera(5000);
  detener = true;
  const atrasos = [];
  let sinResolver = 0;
  for (const mesa of mesas.values()) for (const w of mesa.escrituras) {
    if (w.tc === null || w.tc > fin - 90000) continue;
    if (w.pendientes.size) { sinResolver++; atrasos.push(Infinity); } else atrasos.push(w.max);
  }
  atrasos.sort((x, y) => x - y);
  m.entrega.sort((x, y) => x - y);
  const gets = Object.values(m.get).reduce((s, x) => s + x, 0);
  console.log(JSON.stringify({
    variante: VARIANTE, miembros: lista.length, mesas: mesas.size, por_mesa: POR_MESA, eventos_min_mesa: EV_MIN_MESA, duracion_s: +seg.toFixed(1),
    escucha_caida: MATAR_EN !== null ? { en_s: MATAR_EN, durante_s: MATAR_S, conexiones_matadas: matadas, worker: victima } : null,
    cpu_api_pct_total: +((cpu.reduce((s, x) => s + x, 0) / seg) * 100).toFixed(1), cpu_api_pct_por_worker: cpu.map((c) => +((c / seg) * 100).toFixed(1)),
    escrituras: m.escrituras, escrituras_err: m.escrituras_err, gets: m.get, gets_por_s: +(gets / seg).toFixed(1), repeticiones: m.repeticiones,
    cambios: m.cambios, latidos: m.latidos, latidos_con_version: m.latidos_con_version, holas: m.holas, reconexiones: m.reconexiones, fines: m.fines, fallos: m.fallos,
    entrega_ms: { p50: pct(m.entrega, 50), p95: pct(m.entrega, 95), p99: pct(m.entrega, 99) },
    atraso_ms: { p50: pct(atrasos, 50), p95: pct(atrasos, 95), p99: pct(atrasos, 99), max: atrasos.length ? atrasos.at(-1) : null, n: atrasos.length, mas_de_60s: atrasos.filter((x) => x > 60000).length, sin_resolver: sinResolver },
  }));
}

// ---- Verificaciones en staging (ADR-018: 1, 2, 6b, 6c) ----
async function verificar() {
  const lista = await preparar(Math.max(2, MIEMBROS));
  const [uno, dos] = lista;
  for (const mb of lista) Object.assign(mb, { etag: null, retry: 3000, enVuelo: false, otra: false, abierta: false });
  // Cada mesa de la lista (6c usa varias): sin esto, el `hola` de una línea de otra mesa no
  // encuentra su mesa al resolver la lectura.
  for (const mb of lista) {
    if (!mesas.has(mb.codigo)) mesas.set(mb.codigo, { miembros: lista.filter((x) => x.codigo === mb.codigo), escrituras: [], ultima: null });
  }
  const res = { verif: VERIF, base: BASE.origin };
  if (VERIF === "1" || VERIF === "2") {
    // 1: el `cambio` llega en ≤ 1 s a través del borde y la línea aguanta 12 min con latidos sin 524.
    // 2: la línea se cierra sola a los 10 min ± 20 % (480–720 s) y nunca la corta el proxy.
    const mensajes = [];
    let cierre = null;
    uno.sinReabrir = true;
    uno.alMensaje = (evento, datos) => mensajes.push({ t: ahora(), evento, datos });
    uno.alCerrar = (ms) => { cierre = ms; };
    abrir(uno, (estado) => { res.estado_apertura = estado; });
    await espera(3000);
    const entregas = [];
    const limite = ahora() + (VERIF === "1" ? 12 : 13) * 60000;
    let proxima = ahora() + 20000;
    while (cierre === null && ahora() < limite) {
      if (VERIF === "1" && ahora() >= proxima) {
        proxima = ahora() + 60000;
        const n = mensajes.length;
        const t0 = ahora();
        await pedir("PATCH", "/api/v1/p/miembro", { cabeceras: { cookie: dos.cookie, "content-type": "application/json" }, cuerpo: JSON.stringify({ alias: `Bea ${Math.floor(Math.random() * 1e6)}` }) });
        while (ahora() - t0 < 5000 && !mensajes.slice(n).some((x) => x.evento === "cambio")) await espera(20);
        const llegada = mensajes.slice(n).find((x) => x.evento === "cambio");
        entregas.push(llegada ? +(llegada.t - t0).toFixed(0) : null);
      }
      await espera(200);
    }
    const latidos = mensajes.filter((x) => x.evento === "latido").map((x) => x.t);
    const huecos = latidos.slice(1).map((t, i) => +((t - latidos[i]) / 1000).toFixed(1));
    Object.assign(res, {
      cambio_ms: entregas, cambio_max_ms: entregas.length ? Math.max(...entregas.map((x) => x ?? Infinity)) : null,
      latidos: latidos.length, hueco_max_s: huecos.length ? Math.max(...huecos) : null,
      vida_s: cierre === null ? "sigue abierta" : +(cierre / 1000).toFixed(1), fallos: m.fallos,
      cumple: VERIF === "1" ? entregas.every((x) => x !== null && x <= 1000) && !m.fallos[524] : cierre !== null && cierre >= 480000 && cierre <= 720000,
    });
  } else if (VERIF === "6b") {
    // Un cliente abre líneas sin parar (mismo comensal y otros de su mesa): recibe 429 al pasar los topes
    // (la cuarta del mismo comensal cierra la más antigua con `fin`) y no degrada a los demás.
    const estados = {};
    const fines = {};
    uno.alMensaje = (evento, datos) => { if (evento === "fin") fines[datos.motivo] = (fines[datos.motivo] ?? 0) + 1; };
    for (let i = 0; i < Number(a.intentos ?? 50); i++) {
      const copia = { ...uno, sinReabrir: true, alMensaje: uno.alMensaje };
      abrir(copia, (estado) => { estados[estado] = (estados[estado] ?? 0) + 1; });
      await espera(100);
    }
    await espera(3000);
    Object.assign(res, { estados_apertura: estados, fines, fallos: m.fallos, cumple: (fines.reemplazada ?? 0) > 0 });
  } else if (VERIF === "6c") {
    // Con líneas abiertas, lanza tú el despliegue (scripts/railway.py redesplegar api --esperar) y
    // deja esto corriendo: cuenta cómo se cerró cada línea (fin del flujo en orden o error de red).
    const cierres = { ordenados: 0, cortadas: 0, errores: 0 };
    for (const mb of lista) {
      mb.alCerrar = (_ms, completa) => { if (completa) cierres.ordenados++; else cierres.cortadas++; };
      abrir(mb);
      await espera(LOCAL ? 5 : 100);
    }
    const t0 = ahora();
    while (ahora() - t0 < Number(a.duracion ?? 300) * 1000) await espera(1000);
    detener = true;
    cierres.errores = Object.values(m.fallos).reduce((s, x) => s + x, 0);
    Object.assign(res, { lineas: lista.length, cierres, reconexiones: m.reconexiones, fallos: m.fallos });
  } else {
    throw new Error("--verif 1, 2, 6b o 6c");
  }
  console.log(JSON.stringify(res));
}

(VERIF ? verificar() : medir()).then(() => { agente.destroy(); process.exit(0); }).catch((e) => { console.error(e); process.exit(1); });
