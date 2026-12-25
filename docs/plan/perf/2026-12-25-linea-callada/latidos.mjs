#!/usr/bin/env node
// Cuánto pasa entre dos mensajes de una línea de un servidor de verdad (T-4.89): el teléfono la da por caída a los 40 s, y
// el servidor promete uno cada 25 s. Dos workers, trescientas líneas de comensales y nadie que escriba nada.
//
//   node docs/plan/perf/2026-12-25-linea-callada/latidos.mjs [sana|parada] > …/salidas/latidos-<caso>.json   (≈ 90 s)
//
// `parada`: entre la API y la base hay un intermediario que deja de pasar bytes durante `PARADA_S`, sin cerrar nada, para
// saber cuánto se retrasa el latido cuando la base no contesta. Pide lo mismo que un guion de navegador (`comun.mjs`).
import { request } from "node:http";
import { connect, createServer } from "node:net";
import { ComensalHttp, esperar, PersonalDeGuion, prepararServidor } from "../../../../frontend/scripts/comun.mjs";

const CASO = process.argv[2] ?? "sana";
const MESAS = 25;
const POR_MESA = 12;
const PARADA_S = 30;
const MIRAR_S = 75;
const PLAZO_S = 40;

const base = new URL(process.env.DATABASE_URL_SYNC);
const cortes = { parado: false, tuberias: new Set() };
const intermediario = createServer((deLaApi) => {
  const aLaBase = connect(Number(base.port || 5432), base.hostname);
  for (const [de, a] of [[deLaApi, aLaBase], [aLaBase, deLaApi]]) {
    de.pipe(a);
    de.on("error", () => a.destroy());
    de.on("close", () => a.destroy());
  }
  const par = [deLaApi, aLaBase];
  cortes.tuberias.add(par);
  deLaApi.on("close", () => cortes.tuberias.delete(par));
  if (cortes.parado) par.forEach((s) => s.pause());
});
await new Promise((listo) => intermediario.listen(0, "127.0.0.1", listo));
const parar = (si) => {
  cortes.parado = si;
  for (const par of cortes.tuberias) par.forEach((s) => (si ? s.pause() : s.resume()));
};

const servidor = await prepararServidor();
let salida;
try {
  const porElIntermediario = new URL(process.env.DATABASE_URL_SYNC);
  porElIntermediario.hostname = "127.0.0.1";
  porElIntermediario.port = String(intermediario.address().port);
  porElIntermediario.pathname = `/${servidor.sql("select current_database()")}`;
  const api = await servidor.arrancarOtra({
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
      comensales.push(c);
    }
  }

  const huecos = [];
  const cuenta = {};
  let cerradas = 0;
  const lineas = comensales.map(
    (c) =>
      new Promise((abierta, mal) => {
        const cookies = [...c.http.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
        const linea = { ultimo: null, mayor: 0, peticion: null };
        const alMensaje = (trozo) => {
          const ahora = performance.now();
          if (linea.ultimo !== null) {
            huecos.push(ahora - linea.ultimo);
            linea.mayor = Math.max(linea.mayor, ahora - linea.ultimo);
          }
          linea.ultimo = ahora;
          const evento = /event: ?(\w+)/.exec(trozo)?.[1] ?? "otro";
          const nombre = evento === "latido" && /"etag": ?null/.test(trozo) ? "latido sin versión" : evento;
          cuenta[nombre] = (cuenta[nombre] ?? 0) + 1;
          abierta(linea);
        };
        linea.peticion = request(
          { host: "127.0.0.1", port: api.puerto, path: "/api/v1/p/sesion/eventos", agent: false, headers: { Host: `localhost:${api.puerto}`, Cookie: cookies, Accept: "text/event-stream" } },
          (r) => {
            if (r.statusCode !== 200) return mal(new Error(`La línea contestó ${r.statusCode}.`));
            r.setEncoding("utf8").on("data", alMensaje).on("close", () => (cerradas += 1));
          },
        );
        linea.peticion.on("error", () => undefined).end();
      }),
  );
  const abiertas = await Promise.all(lineas);
  // Sin tiempo para que la foto de la memoria venza sola (60 s): el segundo latido ya sale de una leída otra vez.
  if (CASO === "parada") {
    await esperar(15_000);
    parar(true);
    await esperar(PARADA_S * 1000);
    parar(false);
    await esperar((MIRAR_S - 15 - PARADA_S) * 1000);
  } else {
    await esperar(MIRAR_S * 1000);
  }
  const alFinal = performance.now();
  const callan = abiertas.map((l) => Math.max(l.mayor, alFinal - l.ultimo)).sort((a, b) => a - b);
  salida = {
    caso: CASO,
    workers: 2,
    lineas: abiertas.length,
    mirando_s: MIRAR_S,
    ...(CASO === "parada" && { base_parada_s: PARADA_S }),
    mensajes: cuenta,
    huecos: huecos.length,
    mayor_silencio_ms: Math.round(callan.at(-1)),
    mediana_del_mayor_silencio_ms: Math.round(callan[Math.floor(callan.length / 2)]),
    lineas_que_callan_mas_del_plazo: callan.filter((ms) => ms > PLAZO_S * 1000).length,
    cerradas_por_el_servidor: cerradas,
  };
  abiertas.forEach((l) => l.peticion.destroy());
} finally {
  await servidor.detener();
  intermediario.close();
}
console.log(JSON.stringify(salida));
process.exit(0);
