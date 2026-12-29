#!/usr/bin/env node
// Cuánto pasa entre dos mensajes de una línea de un servidor de verdad (T-4.89), con la base sana y con la base parada. Dos
// workers, trescientos comensales en veinticinco mesas. El teléfono da la línea por caída a los 40 s; el servidor promete
// hablar cada 25.
//
//   node docs/plan/perf/2026-12-25-linea-callada/latidos.mjs <antes|commit-SHA|ahora|soltando|plazo-N|plazo-si-contesta> <segundos de base parada|mueren> <lineas|telefonos> [estrenada]
//
// - `antes` arranca la API de `master` sin T-4.89 (el commit `ANTES`, sacado con `git archive`) sobre la misma base; `commit-SHA`, la de
//   ese commit (lo usa T-4.94, con `SALIDAS=<carpeta>` para dejar sus corridas en la suya). Las otras son
//   variantes que no entraron, y su código es el parche de `variantes/` sobre el de ahora. `soltando`: el latido siguiente suelta la
//   lectura colgada y pide otra. `plazo-N`: toda lectura de una línea vence a los N segundos (`con-plazo.patch`).
//   `plazo-si-contesta`: a los 20, y sólo si la base contesta a la escucha; sus pruebas van en `plazo-si-contesta.pruebas.patch`.
// - `lineas`: quien escucha nunca cuelga; se mide cuánto calla cada línea. `telefonos`: trescientos `canal.ts` de verdad, los
//   de esta rama, que cierran, leen y vuelven a abrir; se cuenta lo que piden y cuándo ven un cambio que pasó con la base
//   parada.
// - Base parada: entre la API y PostgreSQL hay un intermediario que retiene los bytes de los dos lados sin cerrar nada, y los
//   entrega al volver. También los de una conexión que la API ya soltó: PostgreSQL se la encuentra igual.
//   Con 0 s no hay intermediario: lo que tarda cada lectura es lo que tarda el servidor.
// - `mueren`: las conexiones que la API tenía abiertas dejan de llevar nada, sin que nadie se lo diga (el equipo de la base se cayó y
//   otro ocupa su lugar). Las que abra desde entonces funcionan. Diez segundos después cambia algo en cada mesa.
// - `estrenada`: la base se queda como nace, con todos sus comensales en el mismo estado. Sin decirlo, PostgreSQL sabe que hay
//   cuatro, como en una base con historial. Importa: sin eso, la consulta de las dudas de la mesa (`sesion.dudas_pendientes`)
//   cruza a todos con todos, y lo que se mide es esa consulta. Se anota lo que tarda sola (`dudas_ms`).
//
// Escribe un JSON en `salidas/` (con `CORRIDA=2`, en otro archivo: para ver cuánto cambia de una vez a otra). Tarda 90 s más lo que la base esté parada. Pide lo mismo que un guion de navegador.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { connect, createServer } from "node:net";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { ComensalHttp, esperar, PersonalDeGuion, prepararServidor } from "../../../../frontend/scripts/comun.mjs";
import { iniciarCanal, PLAZO_SILENCIO_MS } from "../../../../frontend/src/compartido/eventos/canal.ts";

const ANTES = "76ac03b7";
const [CODIGO, PARADA, QUIEN, BASE = "con-historial"] = process.argv.slice(2);
const MUEREN = PARADA === "mueren";
const PARADA_S = MUEREN ? 0 : Number(PARADA);
const PLAZO_N = Number(/^plazo-(\d+)$/.exec(CODIGO)?.[1] ?? 0);
const COMMIT = CODIGO === "antes" ? ANTES : /^commit-([0-9a-f]{7,40})$/.exec(CODIGO)?.[1];
if (!(COMMIT || ["ahora", "soltando", "plazo-si-contesta"].includes(CODIGO) || PLAZO_N > 0) || !Number.isFinite(PARADA_S) || !["lineas", "telefonos"].includes(QUIEN) || !["con-historial", "estrenada"].includes(BASE)) {
  console.error("Uso: latidos.mjs <antes|commit-SHA|ahora|soltando|plazo-N|plazo-si-contesta> <segundos de base parada|mueren> <lineas|telefonos> [estrenada]");
  process.exit(2);
}
const MESAS = 25;
const POR_MESA = 12;
const TOTAL = MESAS * POR_MESA;
const ANTES_DE_PARAR_S = 15;
const DESPUES_S = MUEREN ? 120 : 75;
const CAMBIO_TRAS_MORIR_S = 10; // la escucha ya reconectó: nota una conexión muerta en 8 s
const RUTA = "/api/v1/p/sesion";
const ALIAS = "Cambio de prueba";
const RAIZ = join(import.meta.dirname, "../../../..");

// ── La base, con un intermediario delante ──────────────────────────────────────────────────────────────────────────

const base = new URL(process.env.DATABASE_URL_SYNC);
const tubos = new Set();
let parada = false;
const intermediario = createServer((deLaApi) => {
  const aLaBase = connect(Number(base.port || 5432), base.hostname);
  /** `espera`: lo último que pasó fue algo que la API mandó, y sigue sin respuesta. `api`: la API no la ha soltado. */
  const tubo = { espera: false, api: true, muerto: false, soltar: () => undefined, matar: () => undefined };
  const retenido = [];
  const pasar = (hacia, trozo) => (tubo.muerto ? undefined : parada ? retenido.push([hacia, trozo]) : hacia.write(trozo));
  tubo.matar = () => {
    tubo.muerto = true;
    aLaBase.destroy(); // PostgreSQL se queda sin ella; la API no se entera
  };
  tubo.soltar = () => {
    for (const [hacia, trozo] of retenido.splice(0)) if (!hacia.destroyed) hacia.write(trozo);
    if (!tubo.api) aLaBase.end();
  };
  deLaApi.on("data", (t) => void ((tubo.espera = true), pasar(aLaBase, t)));
  aLaBase.on("data", (t) => void ((tubo.espera = parada || tubo.muerto), pasar(deLaApi, t)));
  deLaApi.on("close", () => void ((tubo.api = false), tubo.muerto && tubos.delete(tubo), parada || aLaBase.end()));
  aLaBase.on("close", () => void (tubo.muerto || (tubos.delete(tubo), deLaApi.destroy())));
  for (const s of [deLaApi, aLaBase]) {
    s.setNoDelay(true); // si no, cada ida y vuelta a la base tarda 40 ms más y lo que se mide es el intermediario
    s.on("error", () => undefined);
  }
  tubos.add(tubo);
});
await new Promise((listo) => intermediario.listen(0, "127.0.0.1", listo));
const pico = { esperando: 0, abiertas: 0, en_la_base: 0 };
const contarTubos = () => {
  const todos = [...tubos];
  const ahora = { esperando: todos.filter((t) => t.api && t.espera).length, abiertas: todos.filter((t) => t.api).length, en_la_base: todos.filter((t) => !t.muerto).length };
  for (const k of Object.keys(pico)) pico[k] = Math.max(pico[k], ahora[k]);
  return ahora;
};

// ── Un `EventSource` sobre `http`, con lo que `canal.ts` usa ───────────────────────────────────────────────────────

class Linea {
  readyState = 0;
  oyentes = {};
  constructor({ puerto, cookies, alMensaje = () => undefined, alCerrar = () => undefined }) {
    this.ultimoEn = performance.now();
    this.alCerrar = alCerrar;
    const headers = { Host: `localhost:${puerto}`, Cookie: cookies, Accept: "text/event-stream" };
    this.peticion = request({ host: "127.0.0.1", port: puerto, path: `${RUTA}/eventos`, agent: false, headers }, (r) => {
      if (r.statusCode !== 200) return void (r.resume(), this.fallar(2));
      this.readyState = 1;
      let resto = "";
      r.setEncoding("utf8").on("data", (trozo) => {
        const partes = (resto + trozo).split("\n\n");
        resto = partes.pop();
        for (const parte of partes) {
          const evento = /^event: ?(\w+)/m.exec(parte)?.[1];
          const data = /^data: ?(.*)/m.exec(parte)?.[1];
          alMensaje(evento, data);
          this.ultimoEn = performance.now();
          for (const f of this.oyentes[evento] ?? []) f({ data });
        }
      });
      r.on("close", () => this.fallar(0));
    });
    this.peticion.on("error", () => this.fallar(2)).end();
  }
  fallar(estado) {
    if (this.cerrada) return;
    this.readyState = estado;
    for (const f of this.oyentes.error ?? []) f({});
  }
  addEventListener(tipo, f) {
    (this.oyentes[tipo] ??= []).push(f);
  }
  close() {
    if (this.cerrada) return;
    this.cerrada = true;
    this.readyState = 2;
    this.alCerrar(performance.now() - this.ultimoEn);
    this.peticion.destroy();
  }
}

const porSegundo = (horas) => {
  const cuenta = {};
  for (const h of horas) cuenta[Math.floor(h / 1000)] = (cuenta[Math.floor(h / 1000)] ?? 0) + 1;
  return Math.max(0, ...Object.values(cuenta));
};
const ordenar = (xs) => [...xs].sort((a, b) => a - b);
const enElLugar = (xs, p) => (xs.length ? Math.round(ordenar(xs)[Math.min(xs.length - 1, Math.floor(xs.length * p))]) : null);

// ── La medida ──────────────────────────────────────────────────────────────────────────────────────────────────────

const carpeta = mkdtempSync(join(tmpdir(), "carta-latidos-"));
process.on("exit", () => rmSync(carpeta, { recursive: true, force: true }));
let arbol;
if (COMMIT) {
  arbol = join(carpeta, "antes");
  mkdirSync(arbol);
  execFileSync("git", ["archive", "-o", `${arbol}.tar`, COMMIT, "app"], { cwd: RAIZ });
  execFileSync("tar", ["-x", "-f", `${arbol}.tar`, "-C", arbol]);
}
if (!COMMIT && CODIGO !== "ahora") {
  arbol = join(carpeta, "variante");
  cpSync(join(RAIZ, "app"), join(arbol, "app"), { recursive: true, filter: (de) => !de.endsWith("__pycache__") });
  const parche = join(import.meta.dirname, "variantes", `${PLAZO_N ? "con-plazo" : CODIGO}.patch`);
  execFileSync("patch", ["-p1", "--fuzz=0", "-i", parche], { cwd: arbol }); // falla si el código de ahora ya no es el del parche
  if (PLAZO_N) {
    const avisos = join(arbol, "app/services/avisos.py");
    writeFileSync(avisos, readFileSync(avisos, "utf8").replace("PLAZO_LECTURA_S = 20.0", `PLAZO_LECTURA_S = ${PLAZO_N}.0`));
  }
}

const servidor = await prepararServidor();
let salida;
let entorno;
try {
  const porElIntermediario = new URL(process.env.DATABASE_URL_SYNC);
  if (PARADA_S > 0 || MUEREN) {
    porElIntermediario.hostname = "127.0.0.1";
    porElIntermediario.port = String(intermediario.address().port);
  }
  porElIntermediario.pathname = `/${servidor.sql("select current_database()")}`;
  const { puerto } = await servidor.arrancarOtra({
    arbol,
    dist: servidor.dist,
    nombre: "latidos",
    workers: 2,
    entorno: { DATABASE_URL: porElIntermediario.href.replace(/^postgres(?:ql)?(?:\+\w+)?:/, "postgresql+asyncpg:") },
  });

  const personal = await PersonalDeGuion.entrar(servidor);
  const rid = servidor.sql("select id from restaurante where slug = 'la-ceiba'");
  await servidor.admin("POST", `/restaurantes/${rid}/mesas`, { cantidad: MESAS });
  const comensales = [];
  for (const mesa of servidor.mesas().slice(-MESAS)) {
    const { id, sesion_id } = await personal.mesa(mesa.numero);
    const llave = await personal.http.pedir("POST", `/mesas/${id}/dar-entrada`, { sesion_id, cupo: POR_MESA });
    for (let i = 0; i < POR_MESA; i++) {
      const c = new ComensalHttp(new personal.http.constructor(`${servidor.origen}/api/v1/p`, servidor.puerto));
      const r = await c.http.pedir("POST", "/sesion/entrar", { codigo_mesa: mesa.codigo, cifras: llave.datos.cifras });
      if (r.estado >= 300) throw new Error(`No entró a la mesa: HTTP ${r.estado}.`);
      comensales.push([...c.http.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    }
  }
  if (BASE !== "estrenada") servidor.sql("alter table miembro_sesion alter column estado set (n_distinct = 4)");
  servidor.sql("analyze miembro_sesion");
  /** Lo que tarda la consulta de las dudas con el plan que usa la API: el que PostgreSQL guarda sin mirar los valores. */
  const dudasMs = () =>
    Number(
      /Execution Time: ([\d.]+)/.exec(
        servidor.sql(`set plan_cache_mode = force_generic_plan;
          prepare dudas(uuid, varchar, varchar, varchar, varchar) as
            select d.id from duda_mesa d join miembro_sesion sobre on sobre.id = d.sobre_miembro_id join miembro_sesion por on por.id = d.por_miembro_id
            where d.sesion_id in ($1) and d.resuelta_en is null and sobre.estado not in ($2, $3) and por.estado not in ($4, $5)
              and por.unido_en < sobre.unido_en order by d.creada_en, d.id;
          explain analyze execute dudas('${servidor.sql("select sesion_id from miembro_sesion limit 1")}', 'retirado', 'flotante', 'retirado', 'flotante')`),
      )[1],
    );
  /** Cambia algo que ve cada mesa, directo en PostgreSQL: el aviso se queda del otro lado del intermediario. */
  const cambiar = () =>
    servidor.sql(
      `update miembro_sesion set alias = '${ALIAS}' where id in (select distinct on (sesion_id) id from miembro_sesion order by sesion_id, id)`,
    );
  const transacciones = () => Number(servidor.sql("select xact_commit + xact_rollback from pg_stat_database where datname = current_database()"));

  entorno = { nucleos: cpus().length, postgresql: servidor.sql("show server_version").trim().split(" ")[0] };

  const mensajes = {};
  const mayores = [];
  const colgaron = []; // cuánto llevaba callada cada línea que cerró un teléfono
  const aperturas = [];
  const lecturas = [];
  const vieronEn = [];
  const avisadaEn = []; // el primer `cambio` de cada línea desde que cambió algo
  const canales = [];
  let fallidas = 0;
  let vuelveEn = Infinity;

  const nuevaLinea = (cookies, i) => {
    aperturas.push(performance.now());
    let previo = performance.now();
    return new Linea({
      puerto,
      cookies,
      alMensaje(evento, data) {
        const nombre = evento === "latido" && JSON.parse(data).etag === null ? "latido_sin_version" : evento;
        mensajes[nombre] = (mensajes[nombre] ?? 0) + 1;
        if (nombre !== "hola") mayores[i] = Math.max(mayores[i] ?? 0, performance.now() - previo);
        previo = performance.now();
        if (evento === "cambio" && previo >= vuelveEn) avisadaEn[i] ??= previo;
      },
      alCerrar: (callada) => colgaron.push(callada),
    });
  };
  const leer = (cookies, i) => (etag, signal, anunciado) =>
    new Promise((contestar) => {
      lecturas.push(performance.now());
      const fallo = (s = null) => void ((fallidas += 1), contestar({ tipo: "fallo", reintentarEnS: s }));
      const headers = { Host: `localhost:${puerto}`, Cookie: cookies, ...(etag && { "If-None-Match": etag }), ...(anunciado && { "X-Carta-Version": anunciado }) };
      const plazo = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
      request({ host: "127.0.0.1", port: puerto, path: RUTA, agent: false, headers, signal: plazo }, (r) => {
        let cuerpo = "";
        r.setEncoding("utf8").on("data", (t) => (cuerpo += t));
        r.on("error", () => fallo());
        r.on("end", () => {
          if (r.statusCode === 304) return contestar({ tipo: "ok", etag });
          if (r.statusCode !== 200) return fallo(Number(r.headers["retry-after"]) || null);
          if (cuerpo.includes(ALIAS)) vieronEn[i] ??= performance.now();
          contestar({ tipo: "ok", etag: r.headers.etag });
        });
      })
        .on("error", () => fallo())
        .end();
    });

  const lineas = [];
  const abrir = (cookies, i) => {
    if (QUIEN === "lineas") return void lineas.push(nuevaLinea(cookies, i));
    const pantalla = () => Object.assign(new EventTarget(), { visibilityState: "visible", hidden: false });
    canales.push(iniciarCanal({ ruta: RUTA, documento: pantalla(), ventana: pantalla(), abrir: () => nuevaLinea(cookies, i), leer: leer(cookies, i), intervaloDegradado: () => 3000 }));
  };
  // Por tandas: abrir todas en el mismo instante agota el pool antes de empezar a medir.
  for (let i = 0; i < TOTAL; i += 20) {
    comensales.slice(i, i + 20).forEach((cookies, j) => abrir(cookies, i + j));
    for (let v = 0; v < 100 && (mensajes.hola ?? 0) < i + 20; v++) await esperar(50);
  }
  if (mensajes.hola !== TOTAL) throw new Error(`Abrieron ${mensajes.hola} líneas de ${TOTAL}.`);

  await esperar(ANTES_DE_PARAR_S * 1000);
  const muestreo = setInterval(contarTubos, 100);
  const [aperturasAntes, lecturasAntes, trasAbrir] = [aperturas.length, lecturas.length, transacciones()];
  for (const k of Object.keys(pico)) pico[k] = 0;
  parada = PARADA_S > 0;
  if (parada) {
    await esperar(PARADA_S * 1000 - 5000);
    cambiar();
    await esperar(5000);
  }
  const conLaBaseParada = { ...pico };
  for (const k of Object.keys(pico)) pico[k] = 0;
  parada = false;
  for (const t of tubos) t.soltar();
  if (MUEREN) {
    for (const t of tubos) t.matar();
    await esperar(CAMBIO_TRAS_MORIR_S * 1000);
  }
  vuelveEn = performance.now();
  if (MUEREN) cambiar();
  await esperar(DESPUES_S * 1000);
  clearInterval(muestreo);
  const hechas = transacciones() - trasAbrir;

  const alFinal = performance.now();
  if (QUIEN === "lineas") lineas.forEach((l, i) => (mayores[i] = Math.max(mayores[i] ?? 0, alFinal - l.ultimoEn)));
  const { hola, ...habladas } = mensajes;
  /** Lo que tardó cada uno desde que cambió algo (o desde que volvió la base). */
  const tardan = (horas) => {
    const ms = horas.filter(Boolean).map((h) => h - vuelveEn);
    return { mediana: enElLugar(ms, 0.5), p95: enElLugar(ms, 0.95), ultimo: enElLugar(ms, 1) };
  };
  const deDespues = (xs) => xs.filter((h) => h >= vuelveEn);
  salida = {
    codigo: CODIGO,
    base: BASE,
    dudas_ms: dudasMs(),
    base_parada_s: MUEREN ? "mueren" : PARADA_S,
    quien: QUIEN,
    workers: 2,
    lineas: TOTAL,
    plazo_s: PLAZO_SILENCIO_MS / 1000,
    mirando_s: ANTES_DE_PARAR_S + PARADA_S + (MUEREN ? CAMBIO_TRAS_MORIR_S : 0) + DESPUES_S,
    mensajes: habladas,
    ...(QUIEN === "lineas"
      ? { mayor_silencio_ms: enElLugar(mayores, 1), mediana_del_mayor_silencio_ms: enElLugar(mayores, 0.5), callan_mas_del_plazo: mayores.filter((ms) => ms > PLAZO_SILENCIO_MS).length }
      : {
          lineas_dadas_por_caidas: colgaron.filter((ms) => ms > PLAZO_SILENCIO_MS - 500).length,
          aperturas: aperturas.length - aperturasAntes,
          lecturas: lecturas.length - lecturasAntes,
          lecturas_fallidas: fallidas,
          lecturas_en_el_peor_segundo: porSegundo(lecturas.slice(lecturasAntes)),
          tras_volver: { aperturas: deDespues(aperturas).length, lecturas: deDespues(lecturas).length },
          ...((PARADA_S > 0 || MUEREN) && {
            ven_el_cambio: vieronEn.filter(Boolean).length,
            tardan_ms: tardan(vieronEn),
          }),
        }),
    ...(MUEREN && { cambio_por_la_linea: { lineas: avisadaEn.filter(Boolean).length, tardan_ms: tardan(avisadaEn) } }),
    ...((PARADA_S > 0 || MUEREN) && { conexiones: { con_la_base_parada: conLaBaseParada, despues: { ...pico } } }),
    transacciones: hechas,
  };
  canales.forEach((c) => c.detener());
  lineas.forEach((l) => l.close());
} finally {
  await servidor.detener();
  intermediario.close();
}
const SALIDAS = process.env.SALIDAS ?? join(import.meta.dirname, "salidas");
const archivo = join(SALIDAS, `latidos-${CODIGO}-${PARADA}-${QUIEN}${BASE === "estrenada" ? "-estrenada" : ""}${process.env.CORRIDA ? `-corrida-${process.env.CORRIDA}` : ""}.json`);
writeFileSync(archivo, `${JSON.stringify(salida, null, 1)}\n`);
writeFileSync(join(SALIDAS, "entorno.json"), `${JSON.stringify(entorno, null, 1)}\n`);
console.log(JSON.stringify(salida));
process.exit(0);
