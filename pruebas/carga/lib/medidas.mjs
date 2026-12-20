// Medidas de una corrida de carga (T-4.4): latencias por clase y por ruta, códigos, el cambio
// visible, la CPU y la memoria de cada worker y de PostgreSQL (por /proc, sólo en local) y las
// peticiones por IP en ventanas de 10 s (la regla de Cloudflare: 300 por 10 s por IP).
import fs from "node:fs";

export const pct = (ordenados, p) =>
  ordenados.length ? ordenados[Math.min(ordenados.length - 1, Math.floor((p / 100) * ordenados.length))] : null;

const redondear = (x, d = 2) => (x === null || x === undefined || Number.isNaN(x) ? null : +x.toFixed(d));

export function resumen(valores) {
  const v = [...valores].sort((a, b) => a - b);
  return {
    n: v.length,
    p50: redondear(pct(v, 50)),
    p95: redondear(pct(v, 95)),
    p99: redondear(pct(v, 99)),
    max: redondear(v.at(-1) ?? null, 1),
  };
}

/** Clase de SLO de 02 §10.2 para una petición terminada. */
export function claseDe(metodo, ruta, estado) {
  if (ruta === "linea") return "linea";
  if (ruta === "eventos_analitica") return "analitica";
  if (metodo === "GET") return estado === 304 ? "condicional_304" : "lectura";
  return "escritura";
}

export class Medidas {
  constructor() {
    this.midiendo = false;
    this.porClase = new Map();
    this.porRuta = new Map();
    this.por304 = new Map(); // ruta → [ms] de sus 304
    this.estados = new Map();
    this.contadores = new Map();
    this.visible = new Map(); // tipo → [ms]
    this.atrasados = new Map(); // tipo → n (sin verse en el plazo)
    this.porIp = new Map(); // ip → [t ms] (todas las peticiones, también fuera de la medición)
    this.t0 = performance.now();
    this.errores5xx = 0;
    this.peticiones = 0;
  }

  empezar() {
    this.midiendo = true;
    this.tMedir = performance.now();
  }

  terminar() {
    this.midiendo = false;
    this.tFin = performance.now();
  }

  contar(nombre, n = 1) {
    if (!this.midiendo) return;
    this.contadores.set(nombre, (this.contadores.get(nombre) ?? 0) + n);
  }

  /** Lo llama `Red` al terminar cada petición. */
  alPedir(robot, metodo, ruta, ms, estado, inicio) {
    if (robot?.ip) {
      let l = this.porIp.get(robot.ip);
      if (!l) this.porIp.set(robot.ip, (l = []));
      l.push(inicio);
    }
    if (!this.midiendo) return;
    this.peticiones++;
    const clase = claseDe(metodo, ruta, estado);
    if (estado >= 500 || estado === 0) this.errores5xx++;
    const k = `${clase}`;
    if (!this.porClase.has(k)) this.porClase.set(k, []);
    if (estado > 0 && estado < 500) this.porClase.get(k).push(ms);
    if (clase === "condicional_304") {
      // Qué ruta pesa en el p95 del 304 (la del piso arma la foto si un aviso la invalidó).
      const k304 = `GET ${ruta}`;
      if (!this.por304.has(k304)) this.por304.set(k304, []);
      this.por304.get(k304).push(ms);
    }
    const kr = `${metodo} ${ruta}`;
    if (!this.porRuta.has(kr)) this.porRuta.set(kr, []);
    this.porRuta.get(kr).push(ms);
    const ke = `${kr} → ${estado}`;
    this.estados.set(ke, (this.estados.get(ke) ?? 0) + 1);
  }

  vio(tipo, ms) {
    if (!this.midiendo) return;
    if (!this.visible.has(tipo)) this.visible.set(tipo, []);
    this.visible.get(tipo).push(ms);
  }

  atrasado(tipo) {
    if (!this.midiendo) return;
    this.atrasados.set(tipo, (this.atrasados.get(tipo) ?? 0) + 1);
  }

  /** Máximo de peticiones en cualquier ventana de `ventanaMs` por grupo de IP. */
  rafagasPorIp(ventanaMs = 10_000, desde = this.tMedir ?? 0, hasta = this.tFin ?? Infinity) {
    const maximos = [];
    for (const [, l] of this.porIp) {
      const t = l.filter((x) => x >= desde && x <= hasta).sort((a, b) => a - b);
      let j = 0;
      let max = 0;
      for (let i = 0; i < t.length; i++) {
        while (t[i] - t[j] > ventanaMs) j++;
        max = Math.max(max, i - j + 1);
      }
      maximos.push(max);
    }
    return resumen(maximos);
  }

  salida() {
    const seg = ((this.tFin ?? performance.now()) - this.tMedir) / 1000;
    const clases = {};
    for (const [k, v] of this.porClase) clases[k] = resumen(v);
    const rutas = {};
    for (const [k, v] of [...this.porRuta].sort()) rutas[k] = resumen(v);
    const rutas304 = {};
    for (const [k, v] of [...this.por304].sort()) rutas304[k] = resumen(v);
    // Por tipo (`comensal:p_item`) y junto por destino (`comensal`, `piso`): la cifra del SLO.
    const juntos = new Map();
    const atrasosJuntos = new Map();
    for (const [k, v] of this.visible) {
      const destino = k.split(":")[0];
      if (!juntos.has(destino)) juntos.set(destino, []);
      juntos.get(destino).push(...v);
    }
    for (const [k, n] of this.atrasados) {
      const destino = k.split(":")[0];
      atrasosJuntos.set(destino, (atrasosJuntos.get(destino) ?? 0) + n);
    }
    const visible = {};
    for (const [k, v] of juntos) visible[k] = { ...resumen(v), atrasados_60s: atrasosJuntos.get(k) ?? 0 };
    for (const [k, n] of atrasosJuntos) if (!visible[k]) visible[k] = { n: 0, atrasados_60s: n };
    const visiblePorTipo = {};
    for (const [k, v] of [...this.visible].sort()) if (k.includes(":")) visiblePorTipo[k] = { ...resumen(v), atrasados_60s: this.atrasados.get(k) ?? 0 };
    return {
      duracion_s: redondear(seg, 1),
      peticiones: this.peticiones,
      rps: redondear(this.peticiones / seg, 1),
      errores_5xx_o_red: this.errores5xx,
      tasa_5xx: redondear(this.peticiones ? this.errores5xx / this.peticiones : 0, 5),
      clases,
      visible,
      visible_por_tipo: visiblePorTipo,
      rutas,
      rutas_304: rutas304,
      estados: Object.fromEntries([...this.estados].sort()),
      contadores: Object.fromEntries([...this.contadores].sort()),
    };
  }
}

// ---- CPU y memoria por /proc (sólo con la API en esta misma máquina) ----

const TICKS = 100;

function leerStat(pid) {
  try {
    const s = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const f = s.slice(s.lastIndexOf(")") + 2).split(" ");
    return { ppid: f[1], cpu: (Number(f[11]) + Number(f[12])) / TICKS };
  } catch {
    return null;
  }
}

function rssMb(pid) {
  try {
    const m = fs.readFileSync(`/proc/${pid}/status`, "utf8").match(/VmRSS:\s+(\d+)/);
    return m ? Number(m[1]) / 1024 : null;
  } catch {
    return null;
  }
}

function procesos() {
  return fs.readdirSync("/proc").filter((p) => /^\d+$/.test(p));
}

/** Los workers de uvicorn (hijos del maestro con `spawn_main`) y los procesos de PostgreSQL. */
export function pidsDe(padre) {
  const workers = [];
  const pg = [];
  for (const p of procesos()) {
    let cmd = "";
    try {
      cmd = fs.readFileSync(`/proc/${p}/cmdline`, "utf8");
    } catch {
      continue;
    }
    if (cmd.startsWith("postgres")) pg.push(p);
    else if (padre && cmd.includes("spawn_main") && leerStat(p)?.ppid === String(padre)) workers.push(p);
  }
  return { workers, pg };
}

/**
 * Muestrea cada segundo la CPU de los workers (aunque cambien de pid, p. ej. tras un SIGHUP) y de
 * PostgreSQL, y la memoria de los workers. `utilizacion()` da el % de un núcleo por worker vivo,
 * la serie por segundo (para el pico) y la memoria máxima.
 */
export class Cpu {
  constructor(padre) {
    this.padre = padre;
    this.ultimo = new Map(); // pid → cpu acumulada
    this.serie = []; // {t, api, pg, workers}
    this.rssMax = 0;
    this.activo = Boolean(padre);
  }

  muestra() {
    if (!this.activo) return;
    const { workers, pg } = pidsDe(this.padre);
    let api = 0;
    let base = 0;
    for (const p of [...workers, ...pg]) {
      const s = leerStat(p);
      if (!s) continue;
      const antes = this.ultimo.get(p);
      this.ultimo.set(p, s.cpu);
      if (antes === undefined) continue;
      if (workers.includes(p)) api += s.cpu - antes;
      else base += s.cpu - antes;
    }
    for (const p of workers) this.rssMax = Math.max(this.rssMax, rssMb(p) ?? 0);
    this.serie.push({ t: performance.now(), api, pg: base, workers: workers.length });
  }

  iniciar() {
    if (!this.activo) return;
    this.muestra();
    this.reloj = setInterval(() => this.muestra(), 1000);
  }

  detener() {
    clearInterval(this.reloj);
  }

  utilizacion(desde, hasta) {
    if (!this.activo) return null;
    const s = this.serie.filter((x) => x.t >= desde && x.t <= hasta);
    if (s.length < 2) return null;
    const seg = (s.at(-1).t - s[0].t) / 1000;
    const api = s.slice(1).reduce((a, x) => a + x.api, 0);
    const pg = s.slice(1).reduce((a, x) => a + x.pg, 0);
    const nucleos = 2; // la API corre en 2 núcleos (taskset -c 0,1), uno por worker
    const porSegundo = s.slice(1).map((x) => (x.api / nucleos) * 100);
    porSegundo.sort((a, b) => a - b);
    return {
      api_pct_de_2_nucleos: redondear((api / seg / nucleos) * 100, 1),
      api_pct_pico_5s: redondear(picoMovil(s.slice(1).map((x) => (x.api / nucleos) * 100), 5), 1),
      api_cpu_s: redondear(api, 1),
      pg_pct_de_1_nucleo: redondear((pg / seg) * 100, 1),
      rss_max_worker_mb: redondear(this.rssMax, 0),
    };
  }
}

function picoMovil(serie, n) {
  let max = 0;
  for (let i = 0; i + n <= serie.length; i++) {
    max = Math.max(max, serie.slice(i, i + n).reduce((a, x) => a + x, 0) / n);
  }
  return max;
}
