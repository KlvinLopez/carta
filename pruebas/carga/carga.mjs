// Pruebas de carga de Carta (T-4.4): los escenarios de 02 §10.3 con robots que hacen lo que hace
// la app (`lib/robots.mjs`). Sin dependencias: Node 22. k6 no corre en la sesión de nube (04 §11,
// fila de T-4.4) y no tiene SSE: este generador sustituye a `pruebas/carga/*.js`.
//
//   node pruebas/carga/carga.mjs --escenario sabado --manifiesto <manifiesto.json> \
//        --padre <pid del maestro de uvicorn> --restaurantes 50 --duracion 300
//
// Imprime **una línea JSON** por corrida (parámetros, latencias por clase y por ruta, cambio
// visible, CPU y memoria, ráfagas por IP); `informe.mjs` arma el informe con esas líneas.
// El manifiesto lo escribe `scripts/sembrar_carga.py` (fuera del repositorio: lleva credenciales).
//
// Escenarios (02 §10.3; los parámetros de cada corrida del informe están en su línea JSON):
//   sabado        restaurantes en pico con el ciclo completo de la mesa (mixto realista, «sábado de
//                 quincena», personal); --restaurantes, --mesas, --por-mesa, --pantallas, --ciclo-s
//   rafaga        --comensales entradas repartidas en --ventana-s (100 en 60 s)
//   lineas        --comensales líneas sostenidas en mesas de --por-mesa, una escritura por minuto
//                 por mesa (--escrituras-min); con --redesplegar-en T hace un SIGHUP al maestro de
//                 uvicorn (reemplazo de workers uno a uno, como un despliegue) y con
//                 --matar-escucha-en T corta la escucha de un worker --matar-escucha-s segundos
//   degradado     --comensales sin línea, sondeo de 3 s (el sondeo de antes)
//   confirmaciones --comensales solos en su mesa: pedir y confirmar a --confirmaciones-min por
//                 minuto en total, 20 % repetidas con la misma clave
//   abuso         --comensales normales y un abusador detrás de una IP que abre líneas sin parar
//
// Con --ip una, todos los robots salen de la misma IP (para saber si una sola máquina basta contra
// staging); con --ip telefono, cada teléfono tiene la suya; sin nada, una por restaurante.
//
// Con --contadores <carpeta> (la de `CARGA_CONTADORES` de una API arrancada con
// `pruebas/carga/instrumentada.py`, T-4.30), la línea lleva `contadores`: lo que contaron los
// workers durante la ventana de medición (sentencias SQL y peticiones por ruta, fotos del piso
// armadas y de dónde salió cada `GET /op/comandas`); en `costo`, por sonda.
import fs from "node:fs";
import { execFile } from "node:child_process";
import { Red, ipAlAzar, espera, azar } from "./lib/red.mjs";
import { Medidas, Cpu, pidsDe, resumen as resumenDe } from "./lib/medidas.mjs";
import { Personal, Comensal, Mesa } from "./lib/robots.mjs";

const a = Object.fromEntries(
  process.argv.slice(2).reduce((acc, v, i, arr) => {
    if (v.startsWith("--")) acc.push([v.slice(2), arr[i + 1] && !arr[i + 1].startsWith("--") ? arr[i + 1] : "1"]);
    return acc;
  }, []),
);
const num = (k, d) => (a[k] === undefined ? d : Number(a[k]));
const ESC = a.escenario ?? "sabado";
const BASE = a.base ?? "http://localhost:8000";
const manifiesto = JSON.parse(fs.readFileSync(a.manifiesto, "utf8"));
const padre = a.padre ? Number(a.padre) : a["pid-archivo"] ? Number(fs.readFileSync(a["pid-archivo"], "utf8")) : null;

const med = new Medidas();
const red = new Red(BASE, { alPedir: (...x) => med.alPedir(...x) });
const cpu = new Cpu(red.local ? padre : null);

const ctx = {
  red,
  med,
  ciclo: num("ciclo-s", 300),
  porMesa: num("por-mesa", 3),
  reintentos: num("reintentos", 0.2),
  probLlamar: num("prob-llamar", 0.15),
  escalonS: num("escalon-s", 60),
  sinLinea: Boolean(a["sin-linea"]),
  ipPorTelefono: a.ip === "telefono",
  // `--ip una`: todos los robots detrás de la misma IP, como al medir staging desde una sola máquina
  // (con el restaurante por IP, que es lo de siempre, no se ven los topes por IP de la aplicación).
  unaIp: a.ip === "una" ? ipAlAzar() : null,
  ipAlAzar,
  parar: false,
};

const CALENTAR = num("calentar", 60);
const DURACION = num("duracion", 300);

// ---- Contadores de los workers (`instrumentada.py`): cada worker los vuelca cada segundo ----
const CONTADORES = a.contadores ?? null;
function leerContadores() {
  if (!CONTADORES) return null;
  const suma = {};
  for (const nombre of fs.readdirSync(CONTADORES)) {
    if (!nombre.endsWith(".json") || nombre.startsWith(".")) continue;
    try {
      const datos = JSON.parse(fs.readFileSync(`${CONTADORES}/${nombre}`, "utf8"));
      for (const [k, v] of Object.entries(datos.c)) suma[k] = k.startsWith("max ") ? Math.max(suma[k] ?? 0, v) : (suma[k] ?? 0) + v;
    } catch {
      // un volcado a medio escribir no existe: se escribe aparte y se renombra
    }
  }
  return suma;
}
function restarContadores(despues, antes) {
  if (!despues || !antes) return null;
  const r = {};
  for (const [k, v] of Object.entries(despues)) {
    if (k.startsWith("max ")) r[k] = v; // un máximo desde que arrancó el worker, no de la ventana
    else if (v - (antes[k] ?? 0) !== 0) r[k] = v - (antes[k] ?? 0);
  }
  return r;
}
let contadoresVentana = null;

function restaurantes(n, desde = num("desde", 0)) {
  const lista = manifiesto.restaurantes.slice(desde, desde + n);
  if (lista.length < n) throw new Error(`el manifiesto tiene ${manifiesto.restaurantes.length - desde} restaurantes desde ${desde}; faltan`);
  return lista.map((r) => ({ ...r, ip: ctx.unaIp ?? ipAlAzar(), pantallas: [], actora: null }));
}

/** Pantallas del personal: entran (con un tope de 8 a la vez: Argon2) y abren su línea. */
async function abrirPiso(rs, pantallas, { sinLinea = false } = {}) {
  const todas = [];
  for (const r of rs) {
    const n = Math.min(pantallas, r.personal.length);
    for (let i = 0; i < n; i++) {
      const p = new Personal(ctx, r, r.personal[i], r.ip, { actora: i === 0 });
      r.pantallas.push(p);
      if (i === 0) r.actora = p;
      todas.push(p);
    }
  }
  let sig = 0;
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (;;) {
        const p = todas[sig++];
        if (!p) return;
        if (!(await p.entrar())) continue;
        await p.leer(null);
        p.iniciar({ sinLinea });
      }
    }),
  );
  return todas;
}

async function medirDurante(segundos, alMedio = null) {
  const contadoresAntes = leerContadores();
  med.empezar();
  const t0 = performance.now();
  const barrido = setInterval(() => {
    for (const p of todasLasPantallas()) p.barrer();
  }, 5000);
  if (alMedio) alMedio(t0);
  await espera(segundos * 1000);
  clearInterval(barrido);
  med.terminar();
  const t1 = performance.now();
  if (CONTADORES) {
    await espera(1100);
    contadoresVentana = restarContadores(leerContadores(), contadoresAntes);
  }
  return [t0, t1];
}

let piso = [];
let mesas = [];
let sueltos = [];
const todasLasPantallas = () => [...piso, ...mesas.flatMap((m) => m.comensales), ...sueltos];

function apagar() {
  ctx.parar = true;
  for (const p of todasLasPantallas()) p.detener();
}

// ---------------------------------------------------------------------------

async function sabado() {
  const rs = restaurantes(num("restaurantes", 10));
  const mesasPor = num("mesas", 6);
  piso = await abrirPiso(rs, num("pantallas", 3), { sinLinea: Boolean(a["sin-linea-personal"]) });
  for (const r of rs) for (const m of r.mesas.slice(0, mesasPor)) mesas.push(new Mesa(ctx, r, m));
  const corriendo = mesas.map((m) => m.correr());
  await espera(CALENTAR * 1000);
  const [t0, t1] = await medirDurante(DURACION);
  apagar();
  await Promise.race([Promise.all(corriendo), espera(5000)]);
  return {
    params: { restaurantes: rs.length, mesas: mesasPor, por_mesa: ctx.porMesa, pantallas: num("pantallas", 3), ciclo_s: ctx.ciclo, ip: ctx.unaIp ? "una" : ctx.ipPorTelefono ? "telefono" : "restaurante" },
    t0,
    t1,
  };
}

/** Comensales en mesas de `porMesa`: el personal da la llave a cada mesa y entran todos. */
async function sentar(total, { rs, abrirLinea = true, sinLinea = false, ipDe = null }) {
  const porMesa = ctx.porMesa;
  const nMesas = Math.ceil(total / porMesa);
  const lista = [];
  for (const r of rs) for (const m of r.mesas) lista.push(new Mesa(ctx, r, m));
  if (lista.length < nMesas) throw new Error(`hacen falta ${nMesas} mesas y el manifiesto da ${lista.length}`);
  const usadas = lista.slice(0, nMesas);
  let sig = 0;
  let sentados = 0;
  await Promise.all(
    Array.from({ length: 16 }, async () => {
      for (;;) {
        const mesa = usadas[sig++];
        if (!mesa) return;
        const llave = await mesa.restaurante.actora.darEntrada(mesa.datos.id);
        if (!llave) continue;
        const n = Math.min(porMesa, total - sentados);
        sentados += n;
        mesa.comensales = Array.from({ length: n }, () => new Comensal(ctx, mesa, ipDe ? ipDe(mesa) : mesa.restaurante.ip));
        for (const cm of mesa.comensales) {
          if (!(await cm.entrar(llave))) {
            cm.vivo = false;
            continue;
          }
          const r = await cm.leer(null);
          if (abrirLinea) {
            cm.iniciar({ sinLinea });
            if (r?.etag) cm.canal.etag = r.etag;
          }
        }
      }
    }),
  );
  return usadas;
}

/** Restaurantes con su actora (una pantalla del personal por restaurante, sin línea si no hace falta). */
async function conActoras(n, { pantallas = 1, sinLinea = false } = {}) {
  const rs = restaurantes(n);
  piso = await abrirPiso(rs, pantallas, { sinLinea });
  return rs;
}

async function lineas() {
  const total = num("comensales", 2000);
  const porRestaurante = num("mesas-por-restaurante", 20) * ctx.porMesa;
  const rs = await conActoras(Math.ceil(total / porRestaurante), { pantallas: num("pantallas", 1) });
  mesas = await sentar(total, { rs });
  if (a["sin-personal"]) {
    // Para atribuir el costo del piso: el personal sólo dio las llaves y cierra su línea.
    for (const p of piso) p.detener();
    piso = [];
  }
  const escriturasMin = num("escrituras-min", 1);
  // Una escritura por minuto por mesa (02 §10.3): un comensal cambia su alias (lo ven los demás).
  const escribir = (async () => {
    await espera(Math.random() * 5000);
    while (!ctx.parar) {
      const ms = 60_000 / (escriturasMin * mesas.length);
      const mesa = mesas[Math.floor(Math.random() * mesas.length)];
      const cm = mesa.comensales.find((x) => x.vivo);
      if (cm) cm.escribir("PATCH", "/api/v1/p/miembro", { cuerpo: { alias: `Robot ${Math.floor(Math.random() * 1000)}` }, clase: "p_alias" });
      await espera(-Math.log(1 - Math.random()) * ms);
    }
  })();
  await espera(CALENTAR * 1000);
  const extra = {};
  const [t0, t1] = await medirDurante(DURACION, (inicio) => {
    if (a["redesplegar-en"]) programarRedespliegue(inicio, num("redesplegar-en", 60), extra);
    if (a["matar-escucha-en"]) programarCorteDeEscucha(num("matar-escucha-en", 60), num("matar-escucha-s", 30), extra);
  });
  apagar();
  await Promise.race([escribir, espera(2000)]);
  return { params: { comensales: total, por_mesa: ctx.porMesa, mesas: mesas.length, escrituras_min_mesa: escriturasMin, personal: !a["sin-personal"] }, t0, t1, extra };
}

/** Despliegue: SIGHUP al maestro de uvicorn (cada worker se reemplaza cuando el nuevo está listo). */
function programarRedespliegue(inicio, enS, extra) {
  setTimeout(() => {
    extra.redespliegue_t = performance.now();
    const antes = med.contadores.get("hola") ?? 0;
    const abiertas = todasLasPantallas().filter((p) => p.canal?.fuente && p.canal.holaEn !== null).length;
    extra.lineas_abiertas_al_redesplegar = abiertas;
    process.kill(padre, "SIGHUP");
    // Reconectadas: toda pantalla con línea y `hola` posterior al SIGHUP.
    const vigilar = setInterval(() => {
      const t = performance.now() - extra.redespliegue_t;
      const pantallas = todasLasPantallas().filter((p) => p.vivo && p.canal && !p.canal.sinLinea);
      const al = pantallas.filter((p) => p.canal.holaEn !== null && p.canal.holaEn > extra.redespliegue_t).length;
      extra.serie_reconexion ??= [];
      extra.serie_reconexion.push([Math.round(t / 1000), al, pantallas.length]);
      if (al >= pantallas.length * 0.999 && extra.reconexion_s === undefined) {
        extra.reconexion_s = +(t / 1000).toFixed(1);
        extra.hola_desde_redespliegue = (med.contadores.get("hola") ?? 0) - antes;
      }
      if (t > 180_000) clearInterval(vigilar);
    }, 1000);
    void inicio;
  }, enS * 1000);
}

/**
 * La URL de `PGURL` para `psql`, sólo si es una base **local de carga** (la guarda de
 * `explicar.py`, revisión de T-4.4, M5): estos escenarios corren `pg_terminate_backend` y
 * `FOR UPDATE … pg_sleep` contra ella. Se comprueba antes de cualquier SQL.
 */
export function pgurlDeCarga(valor = process.env.PGURL) {
  if (!valor) throw new Error("este escenario necesita PGURL (la URL de la base de carga, para psql)");
  let url;
  try {
    url = new URL(valor);
  } catch {
    throw new Error("PGURL no es una URL");
  }
  const base = decodeURIComponent(url.pathname.replace(/^\//, ""));
  const local = ["127.0.0.1", "localhost", "[::1]", "::1"].includes(url.hostname);
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !local || !base.includes("carga")) {
    console.error("carga.mjs: PGURL sólo puede ser una base local cuyo nombre lleve «carga».");
    process.exit(2);
  }
  return valor;
}

/** Pérdida de la escucha: `pg_terminate_backend` de la conexión `carta-escucha-<pid>` de UN worker cada 0.3 s. */
function programarCorteDeEscucha(enS, durante, extra) {
  const pgurl = pgurlDeCarga();
  setTimeout(async () => {
    const sql =
      "select pid, application_name from pg_stat_activity where application_name like 'carta-escucha-%' order by application_name limit 1";
    const victima = await new Promise((res) =>
      execFile("psql", [pgurl, "-Atc", sql], (e, out) => res(e ? null : out.trim().split("|")[1])),
    );
    extra.escucha_cortada = victima ?? null;
    extra.corte_t = performance.now();
    const fin = performance.now() + durante * 1000;
    while (performance.now() < fin) {
      await new Promise((res) =>
        execFile("psql", [pgurl, "-Atc", `select pg_terminate_backend(pid) from pg_stat_activity where application_name = '${victima}'`], () => res()),
      );
      await espera(300);
    }
  }, enS * 1000);
}

async function rafaga() {
  const total = num("comensales", 100);
  const ventana = num("ventana-s", 60);
  const rs = await conActoras(num("restaurantes", 5));
  const lista = [];
  for (const r of rs) for (const m of r.mesas) lista.push(new Mesa(ctx, r, m));
  const usadas = lista.slice(0, Math.ceil(total / ctx.porMesa));
  // Las llaves primero (el personal las enseña antes de que llegue la gente).
  for (const mesa of usadas) mesa.llave = await mesa.restaurante.actora.darEntrada(mesa.datos.id);
  med.empezar();
  const t0 = performance.now();
  const llegadas = [];
  for (let i = 0; i < total; i++) {
    const mesa = usadas[Math.floor(i / ctx.porMesa)];
    const cm = new Comensal(ctx, mesa, mesa.restaurante.ip);
    mesa.comensales.push(cm);
    llegadas.push(
      (async () => {
        await espera(Math.random() * ventana * 1000);
        await cm.escanear();
        const t = performance.now();
        if (await cm.entrar(mesa.llave)) {
          const r = await cm.leer(null);
          med.vio("entrar_hasta_estado", performance.now() - t);
          cm.iniciar();
          if (r?.etag) cm.canal.etag = r.etag;
        }
      })(),
    );
  }
  mesas = usadas;
  await Promise.all(llegadas);
  await espera(5000);
  med.terminar();
  const t1 = performance.now();
  apagar();
  return { params: { comensales: total, ventana_s: ventana, por_mesa: ctx.porMesa }, t0, t1 };
}

async function degradado() {
  const total = num("comensales", 1000);
  const porRestaurante = num("mesas-por-restaurante", 20) * ctx.porMesa;
  const rs = await conActoras(Math.ceil(total / porRestaurante), { sinLinea: true });
  mesas = await sentar(total, { rs, sinLinea: true });
  await espera(CALENTAR * 1000);
  const [t0, t1] = await medirDurante(DURACION);
  apagar();
  return { params: { comensales: total, intervalo_s: 3 }, t0, t1 };
}

async function confirmaciones() {
  const total = num("comensales", 50);
  const porMinuto = num("confirmaciones-min", 50);
  ctx.porMesa = 1;
  const rs = await conActoras(Math.ceil(total / num("mesas-por-restaurante", 20)));
  mesas = await sentar(total, { rs });
  const comensales = mesas.flatMap((m) => m.comensales).filter((c) => c.vivo);
  for (const c of comensales) await c.leerMenu(c.mesa.restaurante.slug);
  const esperadas = new Map();
  med.empezar();
  const t0 = performance.now();
  let n = 0;
  const fin = t0 + DURACION * 1000;
  const vuelo = [];
  while (performance.now() < fin) {
    const cm = comensales[n++ % comensales.length];
    vuelo.push(
      (async () => {
        const p = cm.platilloAlAzar();
        const r1 = await cm.escribir("POST", "/api/v1/p/orden/items", { cuerpo: { platillo_id: p.id, cantidad: 1 }, clase: "p_item" });
        if (r1.estado !== 201) return;
        const r = await cm.confirmar();
        if (r.estado === 200 && r.json?.estado === "enviada") esperadas.set(cm, (esperadas.get(cm) ?? 0) + 1);
      })(),
    );
    await espera(-Math.log(1 - Math.random()) * (60_000 / porMinuto));
  }
  await Promise.all(vuelo);
  med.terminar();
  const t1 = performance.now();
  // Una comanda por confirmación que salió, ninguna de más (idempotencia y FOR UPDATE).
  let comandas = 0;
  let confirmadas = 0;
  for (const cm of comensales) {
    await cm.leer(null);
    comandas += (cm.estado?.comandas ?? []).length;
    confirmadas += esperadas.get(cm) ?? 0;
  }
  apagar();
  return { params: { comensales: total, confirmaciones_min: porMinuto, reintentos: ctx.reintentos }, t0, t1, extra: { comandas_creadas: comandas, confirmaciones_enviadas: confirmadas } };
}

async function abuso() {
  const total = num("comensales", 600);
  const abusadores = num("abusadores", 700);
  const porRestaurante = num("mesas-por-restaurante", 20) * ctx.porMesa;
  const rs = await conActoras(Math.ceil((total + abusadores) / porRestaurante) + 1);
  const ipAbuso = ipAlAzar();
  mesas = await sentar(total, { rs });
  const escribir = (async () => {
    while (!ctx.parar) {
      const mesa = mesas[Math.floor(Math.random() * mesas.length)];
      const cm = mesa.comensales.find((x) => x.vivo);
      if (cm) cm.escribir("PATCH", "/api/v1/p/miembro", { cuerpo: { alias: `Robot ${Math.floor(Math.random() * 1000)}` }, clase: "p_alias" });
      await espera(-Math.log(1 - Math.random()) * (60_000 / mesas.length));
    }
  })();
  await espera(CALENTAR * 1000);
  const extra = { abusadores, ip_abuso: "una" };
  const [t0, t1] = await medirDurante(DURACION, async () => {
    // El abusador: muchas identidades detrás de UNA IP, cada una abre su línea (y la reabre).
    const restantes = rs.flatMap((r) => r.mesas.map((m) => new Mesa(ctx, r, m))).slice(mesas.length);
    const llenas = [];
    let i = 0;
    for (const mesa of restantes) {
      if (i >= abusadores) break;
      const llave = await mesa.restaurante.actora.darEntrada(mesa.datos.id);
      for (let k = 0; k < 12 && i < abusadores; k++, i++) {
        const cm = new Comensal(ctx, mesa, ipAbuso);
        if (!(await cm.entrar(llave))) continue;
        cm.etiqueta = "abuso";
        sueltos.push(cm);
        llenas.push(cm);
        const l = red.linea(cm, "/api/v1/p/sesion/eventos", {
          alMensaje: () => {},
          alCerrar: (motivo) => med.contar(`abuso_${motivo}`),
        });
        cm.canal = { detener: () => l.cerrar(), sinLinea: true };
      }
    }
    extra.abusadores_dentro = llenas.length;
  });
  apagar();
  await Promise.race([escribir, espera(2000)]);
  return { params: { comensales: total, abusadores }, t0, t1, extra };
}

/**
 * Costo de cada ruta caliente (ms de CPU de los workers por petición, en lazo cerrado y sin nada
 * más corriendo): un restaurante con `--mesas` mesas vivas de `--por-mesa` comensales, cada mesa
 * con su comanda. Mide también `GET /op/mesas` con esas mesas (la foto del piso, T-3.4).
 */
async function costo() {
  const nMesas = num("mesas", 6);
  const rs = await conActoras(1, { pantallas: 3, sinLinea: true });
  const r = rs[0];
  if (r.mesas.length < nMesas) throw new Error(`el restaurante tiene ${r.mesas.length} mesas`);
  mesas = await sentar(nMesas * ctx.porMesa, { rs, abrirLinea: false });
  for (const m of mesas) {
    for (const cm of m.comensales) {
      await cm.leerMenu(r.slug);
      const p = cm.platilloAlAzar();
      await cm.escribir("POST", "/api/v1/p/orden/items", { cuerpo: { platillo_id: p.id, cantidad: 1 }, clase: "x" });
      await cm.confirmar();
    }
  }
  const staff = r.actora;
  await staff.leer(null);
  // Se rota entre todos los comensales: el límite de 120 por minuto por miembro (04_API_Spec §1.5)
  // no debe contaminar la sonda.
  const todos = mesas.flatMap((m) => m.comensales).filter((x) => x.vivo);
  const etags = new Map();
  for (const x of todos) etags.set(x, (await red.pedir(x, "GET", "/api/v1/p/sesion")).cabeceras.etag);
  const etagMesas = (await red.pedir(staff, "GET", "/api/v1/op/mesas")).cabeceras.etag;
  const etagComandas = (await red.pedir(staff, "GET", "/api/v1/op/comandas")).cabeceras.etag;
  const etagMenu = (await red.pedir(todos[0], "GET", `/api/v1/p/menu/${r.slug}`)).cabeceras.etag;
  const p = todos[0].platilloAlAzar();
  let turno = 0;
  const uno = () => todos[turno++ % todos.length];
  // Las pantallas del personal también se rotan (600 por minuto por persona).
  let turnoP = 0;
  const pantalla = () => r.pantallas[turnoP++ % r.pantallas.length];
  // El piso primero: las llaves recién dadas vencen a los 3 min y su vencimiento vacía la foto del
  // piso (`caduca_en`), lo que mezclaría lecturas frías en la sonda.
  const sondas = {
    op_mesas_304: () => red.pedir(pantalla(), "GET", "/api/v1/op/mesas", { cabeceras: { "if-none-match": etagMesas }, clase: "op_mesas_304" }),
    op_mesas_200: () => red.pedir(pantalla(), "GET", "/api/v1/op/mesas", { clase: "op_mesas_200" }),
    op_comandas_304: () => red.pedir(pantalla(), "GET", "/api/v1/op/comandas", { cabeceras: { "if-none-match": etagComandas }, clase: "op_comandas_304" }),
    op_comandas_200: () => red.pedir(pantalla(), "GET", "/api/v1/op/comandas", { clase: "op_comandas_200" }),
    p_sesion_304: () => {
      const x = uno();
      return red.pedir(x, "GET", "/api/v1/p/sesion", { cabeceras: { "if-none-match": etags.get(x) }, clase: "p_sesion_304" });
    },
    p_sesion_200: () => red.pedir(uno(), "GET", "/api/v1/p/sesion", { clase: "p_sesion_200" }),
    p_menu_304: () => red.pedir(uno(), "GET", `/api/v1/p/menu/${r.slug}`, { cabeceras: { "if-none-match": etagMenu }, clase: "p_menu_304" }),
    p_menu_200: () => red.pedir(uno(), "GET", `/api/v1/p/menu/${r.slug}`, { clase: "p_menu_200" }),
    // Con la memoria fría (T-4.30): un aviso del restaurante (el `NOTIFY` que manda cualquier
    // escritura) invalida la foto en los dos workers y la pantalla relee con su ETag, como tras
    // cada aviso. El aviso sale por `psql` antes de cada petición (fuera del tiempo medido) y se
    // le dan 20 ms para llegar; la CPU de la sonda incluye atenderlo (trivial).
    op_mesas_304_frio: async () => {
      await avisarRestaurante(r.id);
      return red.pedir(pantalla(), "GET", "/api/v1/op/mesas", { cabeceras: { "if-none-match": etagMesas }, clase: "op_mesas_304_frio" });
    },
    op_vuelta_fria: async () => {
      await avisarRestaurante(r.id);
      const quien = pantalla();
      const m = await red.pedir(quien, "GET", "/api/v1/op/mesas", { cabeceras: { "if-none-match": etagMesas }, clase: "op_vuelta_fria" });
      const c = await red.pedir(quien, "GET", "/api/v1/op/comandas", { cabeceras: { "if-none-match": etagComandas }, clase: "op_vuelta_fria" });
      return { ms: m.ms + c.ms, estado: `${m.estado}+${c.estado}` };
    },
    p_alias: () => red.pedir(uno(), "PATCH", "/api/v1/p/miembro", { cuerpo: { alias: `Robot ${Math.floor(Math.random() * 999)}` }, clase: "p_alias" }),
    p_item: () => red.pedir(uno(), "POST", "/api/v1/p/orden/items", { cuerpo: { platillo_id: p.id, cantidad: 1 }, clase: "p_item" }),
  };
  const n = num("n", 400);
  const conc = num("conc", 4);
  const resultados = {};
  // Las frías no van si no se piden (necesitan PGURL para el aviso), y van en serie: dos avisos a
  // la vez se juntarían en una sola foto.
  const frias = new Set(["op_mesas_304_frio", "op_vuelta_fria"]);
  const nombres = (a.sondas ?? Object.keys(sondas).filter((k) => !frias.has(k)).join(",")).split(",");
  for (const nombre of nombres) {
    const concDe = frias.has(nombre) ? 1 : conc;
    const nDe = frias.has(nombre) ? num("n-frio", 150) : n;
    const contadoresAntes = CONTADORES ? (await espera(1100), leerContadores()) : null;
    const antes = new Medidas();
    const cpuAntes = cpu.activo ? pidsDe(padre).workers.map((w) => [w, cpuDeProc(w)]) : [];
    const lat = [];
    let estados = {};
    let sig = 0;
    const t0 = performance.now();
    await Promise.all(
      Array.from({ length: concDe }, async () => {
        while (sig++ < nDe) {
          const x = await sondas[nombre]();
          lat.push(x.ms);
          estados[x.estado] = (estados[x.estado] ?? 0) + 1;
        }
      }),
    );
    const seg = (performance.now() - t0) / 1000;
    const cpuMs = cpuAntes.reduce((s, [w, c]) => s + (cpuDeProc(w) - c), 0) * 1000;
    resultados[nombre] = { ...resumenDe(lat), estados, cpu_ms_por_peticion: +(cpuMs / lat.length).toFixed(2), rps: +(lat.length / seg).toFixed(0) };
    if (CONTADORES) {
      await espera(1100);
      resultados[nombre].contadores = restarContadores(leerContadores(), contadoresAntes);
    }
    void antes;
    await espera(500);
  }
  apagar();
  return { params: { mesas_vivas: nMesas, por_mesa: ctx.porMesa, n, conc }, t0: 0, t1: 0, extra: { sondas: resultados } };
}

function psql(sql) {
  const pgurl = pgurlDeCarga();
  return new Promise((res, rej) => execFile("psql", [pgurl, "-Atc", sql], (e, out) => (e ? rej(e) : res(out.trim()))));
}

/** El aviso de una escritura del restaurante (`carta_restaurante`), sin escribir nada. */
async function avisarRestaurante(rid) {
  if (!/^[0-9a-f-]{36}$/.test(rid)) throw new Error("id de restaurante sin forma de UUID");
  await psql(`select pg_notify('carta_restaurante', '${rid}')`);
  await espera(20);
}

/**
 * Candado colgado (nota del code-review del PR 61): una transacción retiene la sesión `FOR UPDATE`
 * `--retener-s` segundos y un comensal llama al mesero, pide y confirma. Mide cuánto tardan y qué
 * responden (sin plazo, esperan al candado; con el plazo de T-4.4, 503 al vencerlo).
 */
async function candado() {
  const retener = num("retener-s", 8);
  const rs = await conActoras(1, { pantallas: 1, sinLinea: true });
  mesas = await sentar(1, { rs, abrirLinea: false });
  const cm = mesas[0].comensales[0];
  await cm.leerMenu(rs[0].slug);
  const p = cm.platilloAlAzar();
  const sesionId = cm.estado.id;
  const colgada = psql(`begin; select id from sesion_grupal where id = '${sesionId}' for update; select pg_sleep(${retener}); commit;`);
  await espera(500);
  // Las dos escrituras salen a la vez, con el candado ya tomado.
  const resultados = {};
  await Promise.all(
    [
      ["p_llamar", () => red.pedir(cm, "POST", "/api/v1/p/llamar-mesero", { cabeceras: { "idempotency-key": `c-${Date.now()}` }, clase: "p_llamar" })],
      ["p_item", () => red.pedir(cm, "POST", "/api/v1/p/orden/items", { cuerpo: { platillo_id: p.id, cantidad: 1 }, clase: "p_item" })],
    ].map(async ([nombre, hacer]) => {
      const r = await hacer();
      resultados[nombre] = { estado: r.estado, ms: Math.round(r.ms), retry_after: r.cabeceras["retry-after"] ?? null, codigo: r.json?.error?.codigo ?? null };
    }),
  );
  await colgada;
  apagar();
  return { params: { retener_s: retener }, t0: 0, t1: 0, extra: { escrituras: resultados } };
}

function cpuDeProc(pid) {
  try {
    const s = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const f = s.slice(s.lastIndexOf(")") + 2).split(" ");
    return (Number(f[11]) + Number(f[12])) / 100;
  } catch {
    return 0;
  }
}

// ---------------------------------------------------------------------------

/** Lo que tarda la red sola (`GET /health`, 30 veces, con la API sin carga). Desde otra máquina las
 *  latencias de la corrida la llevan sumada, y los objetivos de 02 §10.2 son del origen. */
async function idaYVuelta() {
  const lat = [];
  for (let i = 0; i < 31; i++) {
    const r = await red.pedir(null, "GET", "/health", { clase: "red" });
    if (i > 0 && r.estado === 200) lat.push(r.ms); // la primera abre la conexión
    await espera(100);
  }
  return resumenDe(lat);
}

const ESCENARIOS = { sabado, rafaga, lineas, degradado, confirmaciones, abuso, costo, candado };

async function main() {
  if (!ESCENARIOS[ESC]) throw new Error(`escenario desconocido: ${ESC}`);
  // Antes de sembrar mesas o abrir líneas: el escenario que va a correr SQL valida su base.
  if (ESC === "candado" || a["matar-escucha-en"] !== undefined || (a.sondas ?? "").includes("frio") || (a.sondas ?? "").includes("fria")) pgurlDeCarga();
  const red_ida_y_vuelta_ms = red.local ? null : await idaYVuelta();
  cpu.iniciar();
  const inicio = new Date().toISOString();
  const r = await ESCENARIOS[ESC]();
  cpu.detener();
  const delRobot = med.salida();
  const salida = {
    escenario: ESC,
    etiqueta: a.etiqueta ?? null,
    inicio,
    base: red.local ? "local" : new URL(BASE).hostname,
    params: r.params,
    calentar_s: CALENTAR,
    ...(red_ida_y_vuelta_ms ? { red_ida_y_vuelta_ms } : {}),
    ...delRobot,
    cpu: cpu.utilizacion(r.t0, r.t1),
    rafagas_10s_por_ip: med.rafagasPorIp(10_000, r.t0, r.t1),
    grupos_ip: med.porIp.size,
    extra: r.extra ?? {},
    // Los de los workers se suman a los de los robots: hasta T-4.87 los tapaban.
    ...(contadoresVentana ? { contadores: { ...delRobot.contadores, ...contadoresVentana } } : {}),
  };
  if (r.extra?.redespliegue_t) {
    const t = r.extra.redespliegue_t;
    salida.rafagas_10s_por_ip_redespliegue = med.rafagasPorIp(10_000, t - 1000, t + 60_000);
    // CPU de los workers 30 s antes y 30 s después: la diferencia entre las líneas reabiertas es
    // el costo de reabrir una (la ventana de reconexión del `hola`, `avisos.COSTO_APERTURA_S`).
    salida.extra.cpu_30s_antes = cpu.utilizacion(t - 30_000, t);
    salida.extra.cpu_30s_despues = cpu.utilizacion(t, t + 30_000);
    delete salida.extra.redespliegue_t;
  }
  if (r.extra?.corte_t) delete salida.extra.corte_t;
  console.log(JSON.stringify(salida));
  red.cerrar();
  setTimeout(() => process.exit(0), 500);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
