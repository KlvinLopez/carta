// Robots de carga (T-4.4, capa 1 de los usuarios simulados, registro B10): el personal y los
// comensales hacen lo que hace la app real, con sus mismas lecturas y su misma línea (`canal.mjs`).
//
// - `Personal`: una pantalla del piso (aparato autorizado + PIN). Lee `GET /op/mesas` y después
//   `GET /op/comandas` con su ETag en cada aviso (como `usePiso`), 5 s en modo degradado. La que es
//   `actora` además atiende y sirve comandas, atiende llamadas, valida pagos, limpia mesas y da la
//   llave («Dar entrada»).
// - `Comensal`: escanea (`/p/mesa/ver` y el menú), entra con la llave, lee `GET /p/sesion` con su
//   ETag en cada aviso, pide, confirma (con `Idempotency-Key`), llama al mesero, cierra su cuenta y
//   avisa «Ya pagué». El menú se vuelve a pedir cada 25 s mientras arma su orden (ADR-016) y la
//   analítica sale en lotes.
// - `Mesa`: el ciclo de una mesa, de la llave a la mesa limpia, una y otra vez.
//
// Los tiempos del ciclo están **comprimidos** (`ciclo_s`, 300 s por omisión frente a los 25–110 min
// reales del simulador de uso): la carga por mesa es una cota alta [supuesto, informe de T-4.4].
// **Cambio visible** (AC-40.10), con el criterio del informe de T-3.20 (`local/eventos/lineas.mjs`):
// desde que termina la escritura de un robot hasta que otra pantalla de la mesa (o del piso) termina
// una lectura (200 o 304) que empezó después, o recibe un aviso cuya versión ya es la suya ≥ 1 s
// después (entonces se cuenta hasta ese aviso: cota alta). Eso dice cuándo **leyó**, no qué trajo la
// lectura: una que trae lo viejo cuenta, y una que ya trae lo nuevo pero salió antes de que el robot
// recibiera la respuesta de su escritura, no. `contenido:…` (T-4.87) mira lo que se ve.
import { Canal, mismaVersion } from "./canal.mjs";
import { azar, espera } from "./red.mjs";

export const PLAZO_VISIBLE_MS = 60_000;

/** Lo que agrega piezas a una orden: de eso se sabe mirando si los demás ya lo tienen. */
const CLASES_QUE_SUMAN = new Set(["p_item", "p_item_cambiar"]);
const piezas = (items) => (items ?? []).reduce((n, i) => n + i.cantidad, 0);

/** `CARGA_TELEFONO_DE_ANTES=1`: teléfonos anteriores a T-4.87, que no dicen qué versión esperan. */
const TELEFONO_DE_ANTES = process.env.CARGA_TELEFONO_DE_ANTES === "1";

/** Las cabeceras de una lectura: la versión que se tiene y, si nace de un aviso, la que se espera. */
const condiciones = (etag, esperada) => ({
  ...(etag ? { "if-none-match": etag } : {}),
  ...(esperada && !TELEFONO_DE_ANTES ? { "x-carta-version": esperada } : {}),
});

/** Si no cuadran, cuál de las dos salió de la foto más vieja (`X-Carga-Foto`, `instrumentada.py`). */
function cualEsMasVieja(mesas, comandas) {
  const [m, c] = [mesas, comandas].map((r) => Number(r.cabeceras["x-carga-foto"] ?? 0));
  return !m || !c || m === c ? "sin_saber" : c < m ? "comandas_viejas" : "mesas_viejas";
}

let siguienteClave = 1;
const clave = () => `carga-${process.pid}-${Date.now().toString(36)}-${(siguienteClave++).toString(36)}`;

/** Lo que una pantalla espera ver: se resuelve con su primera lectura 200 que empezó después. */
class Pendientes {
  constructor(med) {
    this.med = med;
    this.lista = [];
  }
  esperar(tipo, t) {
    this.lista.push({ tipo, t });
  }
  /** Lo que se espera **ver**: cuenta cuando `loTrae()` es cierto, no cuando se lee (T-4.87). */
  esperarContenido(tipo, t, loTrae) {
    if (loTrae()) this.med.vio(tipo, 0);
    else this.lista.push({ tipo, t, loTrae });
  }
  /** Una lectura (200 o 304) que empezó después de la escritura: el teléfono ya la tiene. */
  alLeer(inicio, fin) {
    if (!this.lista.length) return;
    const quedan = [];
    for (const p of this.lista) {
      if (p.loTrae ? p.loTrae() : inicio >= p.t) this.med.vio(p.tipo, fin - p.t);
      else if (fin - p.t > PLAZO_VISIBLE_MS) this.med.atrasado(p.tipo);
      else quedan.push(p);
    }
    this.lista = quedan;
  }

  /** Un aviso cuya versión ya es la del teléfono: tiene lo escrito hace ≥ 1 s (criterio de
   * `pruebas/carga/local/eventos/lineas.mjs`, informe de T-3.20); se cuenta hasta este momento. */
  alAnuncioIgual(ahora) {
    if (!this.lista.length) return;
    this.lista = this.lista.filter((p) => {
      if (p.loTrae || ahora - p.t < 1000) return true;
      this.med.vio(p.tipo, ahora - p.t);
      return false;
    });
  }
  barrer(ahora) {
    this.lista = this.lista.filter((p) => {
      if (ahora - p.t > PLAZO_VISIBLE_MS) {
        this.med.atrasado(p.tipo);
        return false;
      }
      return true;
    });
  }
}

class Pantalla {
  constructor(ctx, ip) {
    this.ctx = ctx;
    this.red = ctx.red;
    this.med = ctx.med;
    this.ip = ip;
    this.cookies = new Map();
    this.pendientes = new Pendientes(ctx.med);
    this.vivo = true;
  }
  barrer() {
    this.pendientes.barrer(performance.now());
  }
}

// ---------------------------------------------------------------------------
// Personal
// ---------------------------------------------------------------------------

export class Personal extends Pantalla {
  constructor(ctx, restaurante, persona, ip, { actora = false } = {}) {
    super(ctx, ip);
    this.restaurante = restaurante;
    this.persona = persona;
    this.actora = actora;
    this.cookies.set("carta_aparato", restaurante.aparato);
    this.piso = null;
    this.comandas = null;
    this.etagComandas = null;
    this.hechas = new Set(); // acciones ya lanzadas (id:acción)
  }

  async entrar() {
    for (let i = 0; i < 5; i++) {
      const r = await this.red.pedir(this, "POST", "/api/v1/op/entrar", {
        cuerpo: { slug: this.restaurante.slug, personal_id: this.persona.id, pin: this.persona.pin },
        clase: "op_entrar",
      });
      if (r.estado === 200) return true;
      await espera(1000 + Math.random() * 2000);
    }
    this.med.contar("personal_sin_entrar");
    return false;
  }

  async leer(etag, esperada = null) {
    const h = condiciones(etag, esperada);
    const r = await this.red.pedir(this, "GET", "/api/v1/op/mesas", { cabeceras: h, clase: "op_mesas" });
    if (r.estado === 401 || r.estado === 403) return { tipo: "detenida" };
    if (r.estado !== 200 && r.estado !== 304) return { tipo: "fallo" };
    if (r.estado === 200) this.piso = r.json;
    // Como `usePiso`: las comandas esperan la versión que trajeron las mesas y dicen de cuál son.
    const delPiso = r.cabeceras.etag ?? etag;
    const hc = condiciones(this.etagComandas, delPiso);
    const c = await this.red.pedir(this, "GET", "/api/v1/op/comandas", { cabeceras: hc, clase: "op_comandas" });
    if (c.estado === 200) {
      this.comandas = c.json;
      this.etagComandas = c.cabeceras.etag ?? null;
    }
    this.pendientes.alLeer(r.inicio, performance.now());
    // Un servidor de antes no lo dice (`undefined`): no cuadran, y no se cuenta. Sí se cuenta con el
    // teléfono de antes, que no lo mira: ésas son las que él habría dado por buenas.
    const deQueVersion = c.cabeceras["x-carta-version"];
    const mismoPiso = deQueVersion !== undefined && mismaVersion(deQueVersion, delPiso);
    if (deQueVersion !== undefined) this.med.contar("piso_leido");
    if (deQueVersion !== undefined && !mismoPiso) this.med.contar(`piso_sin_cuadrar_${cualEsMasVieja(r, c)}`);
    const cuadran = TELEFONO_DE_ANTES || mismoPiso;
    return { tipo: "ok", etag: cuadran ? delPiso : null };
  }

  iniciar({ sinLinea = false } = {}) {
    this.canal = new Canal({
      red: this.red,
      robot: this,
      alAnuncioIgual: () => this.pendientes.alAnuncioIgual(performance.now()),
      ruta: "/api/v1/op/eventos",
      leer: (etag, esperada) => this.leer(etag, esperada),
      intervaloDegradado: () => 5000,
      alFin: (motivo) => {
        this.med.contar(`personal_fin_${motivo}`);
        this.vivo = false;
      },
      med: this.med,
    });
    this.canal.iniciar({ sinLinea });
    if (this.actora) this.bucle();
  }

  detener() {
    this.vivo = false;
    this.canal?.detener();
  }

  async darEntrada(mesaId) {
    for (let i = 0; i < 10 && this.vivo; i++) {
      const r = await this.red.pedir(this, "POST", `/api/v1/op/mesas/${mesaId}/dar-entrada`, {
        cuerpo: { sesion_id: null },
        clase: "op_dar_entrada",
      });
      if (r.estado === 201) return r.json.enlace.split("#")[1];
      await espera(1000 + Math.random() * 1000);
    }
    return null;
  }

  async accion(id, nombre, ruta, cuerpo = null) {
    const k = `${id}:${nombre}`;
    if (this.hechas.has(k)) return;
    this.hechas.add(k);
    const r = await this.red.pedir(this, "POST", ruta, { cuerpo, clase: `op_${nombre}` });
    if (r.estado >= 400 && r.estado !== 409) {
      this.med.contar(`op_${nombre}_${r.estado}`);
      this.hechas.delete(k); // se reintenta en la siguiente vuelta
    }
    return r;
  }

  /** La actora reacciona a lo que ve, con las pausas de una persona (comprimidas). */
  async bucle() {
    const c = this.ctx.ciclo;
    while (this.vivo && !this.ctx.parar) {
      await espera(1000 + Math.random() * 1000);
      if (!this.piso || !this.comandas) continue;
      for (const cmd of this.comandas.comandas ?? []) {
        if (cmd.estado === "abierta") {
          this.tarde(`${cmd.id}:a`, azar(0.02, 0.05) * c, () =>
            this.accion(cmd.id, "atender", `/api/v1/op/comandas/${cmd.id}/atender`),
          );
        } else if (cmd.estado === "atendida") {
          this.tarde(`${cmd.id}:s`, azar(0.1, 0.2) * c, () =>
            this.accion(cmd.id, "servir", `/api/v1/op/comandas/${cmd.id}/servir`),
          );
        }
      }
      for (const ll of this.comandas.llamadas ?? []) {
        this.tarde(`${ll.id}:l`, azar(0.01, 0.03) * c, () =>
          this.accion(ll.id, "atender_llamada", `/api/v1/op/llamadas/${ll.id}/atender`),
        );
      }
      for (const m of this.piso.mesas ?? []) {
        if (!m.sesion_id) continue;
        if (m.avisos_pagado > 0) this.tarde(`${m.sesion_id}:p:${m.avisos_pagado}`, azar(0.01, 0.03) * c, () => this.validarPagos(m));
        if (m.estado === "pagada") {
          this.tarde(`${m.sesion_id}:l`, azar(0.01, 0.02) * c, () =>
            this.accion(m.sesion_id, "limpia", `/api/v1/op/mesas/${m.id}/limpia`, { sesion_id: m.sesion_id }),
          );
        }
      }
    }
  }

  tarde(k, segundos, fn) {
    this.programadas ??= new Set();
    if (this.programadas.has(k)) return;
    this.programadas.add(k);
    setTimeout(() => {
      if (this.vivo && !this.ctx.parar) fn();
    }, segundos * 1000);
  }

  async validarPagos(m) {
    const d = await this.red.pedir(this, "GET", `/api/v1/op/mesas/${m.id}`, { clase: "op_detalle" });
    if (d.estado !== 200) return;
    for (const mi of d.json.miembros ?? []) {
      if (mi.cuenta?.aviso_pagado_en && !mi.cuenta?.pago_validado) {
        await this.accion(`${mi.id}`, "validar_pago", `/api/v1/op/miembros/${mi.id}/pago/validar`, { sesion_id: m.sesion_id });
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Comensal
// ---------------------------------------------------------------------------

export class Comensal extends Pantalla {
  constructor(ctx, mesa, ip) {
    super(ctx, ip);
    this.mesa = mesa;
    this.estado = null;
    this.miOrden = null;
    this.fase = "armando";
  }

  async escanear() {
    const slug = this.mesa.restaurante.slug;
    await this.red.pedir(this, "POST", "/api/v1/p/mesa/ver", { cuerpo: { codigo_mesa: this.mesa.datos.codigo }, clase: "p_ver" });
    await this.leerMenu(slug);
  }

  async leerMenu(slug) {
    const h = this.etagMenu ? { "if-none-match": this.etagMenu } : {};
    const r = await this.red.pedir(this, "GET", `/api/v1/p/menu/${slug}`, { cabeceras: h, clase: "p_menu" });
    if (r.estado === 200) {
      this.etagMenu = r.cabeceras.etag ?? null;
      this.menu = r.json;
    }
  }

  async entrar(llave) {
    const r = await this.red.pedir(this, "POST", "/api/v1/p/sesion/entrar", { cuerpo: { llave }, clase: "p_entrar" });
    if (r.estado !== 200) {
      this.med.contar(`p_entrar_${r.estado}`);
      return false;
    }
    this.miembroId = r.json.miembro.id;
    return true;
  }

  async leer(etag, esperada = null) {
    const h = condiciones(etag, esperada);
    const r = await this.red.pedir(this, "GET", "/api/v1/p/sesion", { cabeceras: h, clase: "p_sesion" });
    if ([401, 403, 410].includes(r.estado)) return { tipo: "detenida" };
    if (r.estado !== 200 && r.estado !== 304) return { tipo: "fallo" };
    if (r.estado === 200) {
      this.estado = r.json;
      this.miOrden = r.json.mi_orden ?? null;
    }
    this.pendientes.alLeer(r.inicio, performance.now());
    return { tipo: "ok", etag: r.cabeceras.etag ?? etag };
  }

  intervaloDegradado() {
    // Por fase (comensal/canal/fase.ts): 3 s armando o con la cuenta cerrada, 12 s esperando,
    // 45 s servida, nada con la cuenta pagada.
    return { armando: 3000, esperando: 12000, servida: 45000, cuenta: 3000, pagada: null }[this.fase] ?? 3000;
  }

  iniciar({ sinLinea = false } = {}) {
    this.canal = new Canal({
      red: this.red,
      robot: this,
      alAnuncioIgual: () => this.pendientes.alAnuncioIgual(performance.now()),
      ruta: "/api/v1/p/sesion/eventos",
      leer: (etag, esperada) => this.leer(etag, esperada),
      intervaloDegradado: () => this.intervaloDegradado(),
      alFin: () => {
        this.vivo = false;
      },
      med: this.med,
    });
    this.canal.iniciar({ sinLinea });
  }

  detener() {
    this.vivo = false;
    this.canal?.detener();
  }

  /** Una escritura que ven los demás de la mesa (y, si `piso`, el personal). */
  async escribir(metodo, ruta, { cuerpo = null, cabeceras = {}, clase, visible = "comensal", piso = false } = {}) {
    const r = await this.red.pedir(this, metodo, ruta, { cuerpo, cabeceras, clase });
    if (r.estado >= 200 && r.estado < 300) {
      const t = performance.now();
      // Por tipo de escritura (`comensal:p_item`, `piso:p_confirmar`): el informe los junta.
      if (visible) for (const otro of this.mesa.comensales) if (otro !== this && otro.vivo) otro.pendientes.esperar(`${visible}:${clase}`, t);
      if (piso) for (const p of this.mesa.restaurante.pantallas) if (p.vivo) p.pendientes.esperar(`piso:${clase}`, t);
      // Al armar, lo que lleva una persona sólo crece: los demás ya lo ven cuando ven esas piezas o más.
      if (CLASES_QUE_SUMAN.has(clase)) {
        const lleva = piezas(r.json?.items);
        for (const otro of this.mesa.comensales) {
          if (otro !== this && otro.vivo) otro.pendientes.esperarContenido(`contenido:${clase}`, t, () => piezas(otro.estado?.miembros.find((m) => m.id === this.miembroId)?.items) >= lleva);
        }
      }
    } else {
      this.med.contar(`${clase}_${r.estado}`);
    }
    return r;
  }

  platilloAlAzar() {
    const todos = (this.menu?.categorias ?? []).flatMap((c) => c.platillos ?? []).filter((p) => p.disponible);
    return todos.length ? todos[Math.floor(Math.random() * todos.length)] : null;
  }

  async armar(segundos) {
    const fin = performance.now() + segundos * 1000;
    const slug = this.mesa.restaurante.slug;
    const piezas = 2 + Math.floor(Math.random() * 3);
    const momentos = Array.from({ length: piezas }, () => Math.random() * segundos * 0.8).sort((a, b) => a - b);
    let proximoMenu = performance.now() + 25_000;
    let proximoLote = performance.now() + azar(5, 20) * 1000;
    const t0 = performance.now();
    let i = 0;
    let editado = false;
    while (performance.now() < fin && this.vivo && !this.ctx.parar) {
      const ahora = performance.now();
      if (i < momentos.length && ahora - t0 >= momentos[i] * 1000) {
        const p = this.platilloAlAzar();
        if (p) {
          await this.escribir("POST", "/api/v1/p/orden/items", {
            cuerpo: { platillo_id: p.id, cantidad: 1 + Math.floor(Math.random() * 2) },
            clase: "p_item",
            piso: false,
          });
        }
        i++;
      } else if (!editado && i >= 2) {
        const item = (this.miOrden?.items ?? [])[0];
        if (item) {
          await this.escribir("PATCH", `/api/v1/p/orden/items/${item.id}`, { cuerpo: { cantidad: item.cantidad + 1 }, clase: "p_item_cambiar" });
        }
        editado = true;
      } else if (ahora >= proximoMenu) {
        await this.leerMenu(slug);
        proximoMenu = ahora + 25_000;
      } else if (ahora >= proximoLote) {
        await this.red.pedir(this, "POST", "/api/v1/p/eventos", {
          cuerpo: { eventos: [{ tipo: "menu_view" }] },
          clase: "eventos_analitica",
        });
        proximoLote = ahora + azar(15, 30) * 1000;
      } else {
        await espera(250);
      }
    }
  }

  async confirmar() {
    const k = clave();
    const repetir = Math.random() < this.ctx.reintentos;
    const r = await this.escribir("POST", "/api/v1/p/orden/confirmar", {
      cabeceras: { "idempotency-key": k },
      clase: "p_confirmar",
      piso: true,
    });
    if (repetir) {
      // El teléfono que no recibió la respuesta repite con la misma clave (20 %, 02 §10.3).
      const r2 = await this.red.pedir(this, "POST", "/api/v1/p/orden/confirmar", { cabeceras: { "idempotency-key": k }, clase: "p_confirmar_repetido" });
      this.med.contar(r2.estado === r.estado ? "idempotencia_igual" : `idempotencia_distinta_${r.estado}_${r2.estado}`);
    }
    this.fase = "esperando";
    return r;
  }

  async llamar() {
    await this.escribir("POST", "/api/v1/p/llamar-mesero", { cabeceras: { "idempotency-key": clave() }, clase: "p_llamar", visible: null, piso: true });
  }

  async pagar() {
    this.fase = "cuenta";
    const r = await this.escribir("POST", "/api/v1/p/cuenta/cerrar", {
      cuerpo: { propina_centavos: 1000 * Math.floor(Math.random() * 5), pendientes: "descartar" },
      clase: "p_cuenta_cerrar",
      visible: "comensal",
      piso: true,
    });
    if (r.estado >= 300) return;
    await espera(azar(1, 4) * 1000);
    await this.escribir("POST", "/api/v1/p/cuenta/ya-pague", { clase: "p_ya_pague", visible: null, piso: true });
    this.fase = "pagada";
  }

  servida() {
    const c = this.estado?.comandas ?? [];
    return c.length > 0 && c.every((x) => x.estado === "servida" || x.estado === "cancelada");
  }
}

// ---------------------------------------------------------------------------
// El ciclo de una mesa
// ---------------------------------------------------------------------------

export class Mesa {
  constructor(ctx, restaurante, datos) {
    this.ctx = ctx;
    this.restaurante = restaurante;
    this.datos = datos;
    this.comensales = [];
    this.ciclos = 0;
  }

  ipDeComensal() {
    return this.ctx.ipPorTelefono ? this.ctx.ipAlAzar() : this.restaurante.ip;
  }

  async correr() {
    const ctx = this.ctx;
    const c = ctx.ciclo;
    await espera(Math.random() * ctx.escalonS * 1000);
    while (!ctx.parar) {
      const actora = this.restaurante.actora;
      if (!actora?.vivo) return;
      const llave = await actora.darEntrada(this.datos.id);
      if (!llave) {
        ctx.med.contar("mesa_sin_llave");
        await espera(5000);
        continue;
      }
      const n = ctx.porMesa;
      this.comensales = Array.from({ length: n }, () => new Comensal(ctx, this, this.ipDeComensal()));
      await Promise.all(
        this.comensales.map(async (cm) => {
          await espera(Math.random() * 0.05 * c * 1000);
          await cm.escanear();
          if (!(await cm.entrar(llave))) {
            cm.vivo = false;
            return;
          }
          await cm.leer(null).then((r) => {
            if (cm.canal) return;
            cm.iniciar({ sinLinea: ctx.sinLinea });
            if (r?.etag) cm.canal.etag = r.etag;
          });
        }),
      );
      const vivos = this.comensales.filter((x) => x.vivo);
      if (!vivos.length) {
        await espera(5000);
        continue;
      }
      // Armando (40 % del ciclo), confirmar al final.
      await Promise.all(
        vivos.map(async (cm) => {
          await cm.armar(azar(0.3, 0.4) * c);
          if (ctx.parar) return;
          await cm.confirmar();
          if (Math.random() < ctx.probLlamar) await cm.llamar();
        }),
      );
      // Esperar a que el personal atienda y sirva la comanda.
      const limite = performance.now() + Math.max(120, 0.8 * c) * 1000;
      while (!ctx.parar && performance.now() < limite && !vivos.every((x) => !x.vivo || x.servida())) await espera(1000);
      if (ctx.parar) break;
      if (!vivos.every((x) => !x.vivo || x.servida())) ctx.med.contar("mesa_sin_servir_a_tiempo");
      for (const x of vivos) x.fase = "servida";
      await espera(azar(0.1, 0.15) * c * 1000);
      await Promise.all(vivos.map(async (cm) => {
        await espera(Math.random() * 0.05 * c * 1000);
        if (cm.vivo && !ctx.parar) await cm.pagar();
      }));
      // El personal valida los pagos y limpia la mesa: los comensales reciben `fin`.
      const hasta = performance.now() + Math.max(120, 0.5 * c) * 1000;
      while (!ctx.parar && performance.now() < hasta && vivos.some((x) => x.vivo)) await espera(1000);
      if (ctx.parar) break;
      if (vivos.some((x) => x.vivo)) {
        ctx.med.contar("mesa_sin_limpiar_a_tiempo");
        for (const x of vivos) x.detener();
      }
      this.ciclos++;
      ctx.med.contar("ciclos_completos");
      await espera(azar(5, 15) * 1000);
    }
    for (const x of this.comensales) x.detener();
  }
}
