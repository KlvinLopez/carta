// Red de los robots de carga (T-4.4): peticiones HTTP con cookies, líneas SSE y la IP de cada robot.
// Sin dependencias: Node 22. Lo usan `pruebas/carga/carga.mjs` y sus escenarios.
//
// **Destinos permitidos** (skill `/carga`, regla 1): sólo una API local (127.0.0.1, localhost) o
// staging (`staging.carta.cooking`). Producción, nunca: el guion sale con 2 antes de mandar nada.
// En local se le llama por `localhost`: la API sabe por el `Host` si le habla la carta o el panel
// (ADR-023), y por `127.0.0.1` sólo responde `/health` y `/ready`, salvo que corra con ese `DOMINIO`.
//
// **La IP del robot.** En local la API no tiene Cloudflare delante: el robot hace de borde.
// - Sin `SECRETO_DEL_BORDE` en el entorno del generador, manda `X-Forwarded-For` con su IP y la API
//   (arrancada sin el secreto) la toma como el par de la conexión (uvicorn confía en 127.0.0.1).
// - Con `SECRETO_DEL_BORDE` (la API arrancada con el mismo), manda `X-Carta-Borde` y
//   `CF-Connecting-IP`, como la regla de petición de Cloudflare (T-2.8). Contra staging se niega a
//   mandarlo: allí la cabecera la pone Cloudflare, nunca el guion.
import http from "node:http";
import https from "node:https";

export const PERMITIDOS = new Set(["staging.carta.cooking", "127.0.0.1", "localhost"]);

export function exigirDestino(base) {
  const url = new URL(base);
  if (!PERMITIDOS.has(url.hostname)) {
    console.error(`Sólo contra ${[...PERMITIDOS].join(", ")}; nunca contra producción (skill /carga).`);
    process.exit(2);
  }
  const local = url.hostname !== "staging.carta.cooking";
  if (!local && process.env.SECRETO_DEL_BORDE) {
    console.error("Contra staging la cabecera del borde la pone Cloudflare: quita SECRETO_DEL_BORDE del entorno.");
    process.exit(2);
  }
  return { url, local };
}

/** Una IP pública al azar para un robot (o un grupo de robots detrás del mismo wifi). */
export function ipAlAzar() {
  const b = () => Math.floor(Math.random() * 256);
  return `${45 + Math.floor(Math.random() * 150)}.${b()}.${b()}.${1 + Math.floor(Math.random() * 253)}`;
}

export class Red {
  /**
   * @param {string} base URL de la API.
   * @param {object} op `alPedir(robot, metodo, ruta, ms, estado, inicio)` se llama al terminar cada petición.
   */
  constructor(base, { alPedir = () => {}, maxSockets = 2048 } = {}) {
    const { url, local } = exigirDestino(base);
    this.url = url;
    this.local = local;
    this.H = url.protocol === "https:" ? https : http;
    this.agente = new this.H.Agent({ keepAlive: true, maxSockets, maxFreeSockets: 256 });
    this.agenteLineas = new this.H.Agent({ keepAlive: false, maxSockets: Infinity });
    this.alPedir = alPedir;
    this.secretoBorde = local ? process.env.SECRETO_DEL_BORDE ?? null : null;
    this.enVuelo = 0;
  }

  cabecerasDeIp(ip) {
    if (!this.local || !ip) return {};
    if (this.secretoBorde) return { "x-carta-borde": this.secretoBorde, "cf-connecting-ip": ip };
    return { "x-forwarded-for": ip };
  }

  /**
   * Una petición. `robot` lleva `ip`, `cookies` (Map) y `nombre`; las `Set-Cookie` de la respuesta
   * se guardan en él. Devuelve `{estado, cabeceras, cuerpo, json, ms}`; estado 0 = fallo de red.
   */
  pedir(robot, metodo, ruta, { cuerpo = null, cabeceras = {}, clase = null, plazoMs = 30000 } = {}) {
    const inicio = performance.now();
    const h = { ...this.cabecerasDeIp(robot?.ip), ...cabeceras };
    if (robot?.cookies?.size) h.cookie = [...robot.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    let datos = null;
    if (cuerpo !== null) {
      datos = Buffer.from(typeof cuerpo === "string" ? cuerpo : JSON.stringify(cuerpo));
      h["content-type"] = "application/json";
      h["content-length"] = String(datos.length);
    }
    this.enVuelo++;
    return new Promise((resolve) => {
      const fin = (estado, cab = {}, buf = Buffer.alloc(0)) => {
        this.enVuelo--;
        const ms = performance.now() - inicio;
        if (robot && cab["set-cookie"]) guardarCookies(robot, cab["set-cookie"]);
        let json = null;
        if (buf.length && String(cab["content-type"] ?? "").includes("json")) {
          try {
            json = JSON.parse(buf.toString("utf8"));
          } catch {
            json = null;
          }
        }
        const r = { estado, cabeceras: cab, cuerpo: buf, json, ms, inicio };
        this.alPedir(robot, metodo, clase ?? ruta, ms, estado, inicio, r);
        resolve(r);
      };
      const req = this.H.request(
        { host: this.url.hostname, port: this.url.port || undefined, path: ruta, method: metodo, agent: this.agente, headers: h },
        (res) => {
          const trozos = [];
          res.on("data", (t) => trozos.push(t));
          res.on("end", () => fin(res.statusCode, res.headers, Buffer.concat(trozos)));
          res.on("error", () => fin(0));
        },
      );
      req.on("error", () => fin(0));
      req.setTimeout(plazoMs, () => req.destroy());
      if (datos) req.write(datos);
      req.end();
    });
  }

  /**
   * Abre una línea SSE. `alMensaje(evento, datos)` por cada mensaje; `alCerrar(motivo)` una vez:
   * `"fin_servidor"` (el servidor terminó la respuesta), `"error"`, `"http_<código>"` o `"local"`.
   * Devuelve `{cerrar()}`.
   */
  linea(robot, ruta, { alAbrir = () => {}, alMensaje, alCerrar }) {
    const h = { ...this.cabecerasDeIp(robot?.ip), accept: "text/event-stream", "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors" };
    if (robot?.cookies?.size) h.cookie = [...robot.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    let cerrada = false;
    const cerrarUna = (motivo) => {
      if (cerrada) return;
      cerrada = true;
      alCerrar(motivo);
    };
    const inicio = performance.now();
    const req = this.H.request(
      { host: this.url.hostname, port: this.url.port || undefined, path: ruta, method: "GET", agent: this.agenteLineas, headers: h },
      (res) => {
        this.alPedir(robot, "GET", "linea", performance.now() - inicio, res.statusCode, inicio, null);
        if (res.statusCode !== 200) {
          res.resume();
          cerrarUna(`http_${res.statusCode}`);
          return;
        }
        alAbrir();
        let resto = "";
        res.setEncoding("utf8");
        res.on("data", (t) => {
          resto += t;
          let i;
          while ((i = resto.indexOf("\n\n")) >= 0) {
            const bloque = resto.slice(0, i);
            resto = resto.slice(i + 2);
            let evento = "message";
            const datos = [];
            for (const linea of bloque.split("\n")) {
              if (linea.startsWith("event:")) evento = linea.slice(6).trim();
              else if (linea.startsWith("data:")) datos.push(linea.slice(5).trim());
            }
            if (!datos.length) continue;
            let json = null;
            try {
              json = JSON.parse(datos.join("\n"));
            } catch {
              json = null;
            }
            alMensaje(evento, json);
          }
        });
        res.on("end", () => cerrarUna("fin_servidor"));
        res.on("error", () => cerrarUna("error"));
        res.on("close", () => cerrarUna("error"));
      },
    );
    req.on("error", () => cerrarUna("error"));
    req.end();
    return {
      cerrar() {
        cerrarUna("local");
        req.destroy();
      },
    };
  }

  cerrar() {
    this.agente.destroy();
    this.agenteLineas.destroy();
  }
}

function guardarCookies(robot, lista) {
  for (const c of lista) {
    const [par, ...atributos] = c.split(";");
    const i = par.indexOf("=");
    const nombre = par.slice(0, i).trim();
    const valor = par.slice(i + 1).trim();
    const borrada = !valor || atributos.some((x) => /max-age=0\b/i.test(x.trim()) || /expires=thu, 01 jan 1970/i.test(x.trim()));
    if (borrada) robot.cookies.delete(nombre);
    else robot.cookies.set(nombre, valor);
  }
}

export const espera = (ms) => new Promise((r) => setTimeout(r, ms));
export const azar = (min, max) => min + Math.random() * (max - min);
