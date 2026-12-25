/**
 * Lo que mira la noche simulada mientras corre (T-4.67, AC-46.3, AC-46.4 y AC-46.10): cada respuesta de error, cada
 * petición que no salió, cada error de consola y de página de cada teléfono; la accesibilidad de cada pantalla; y las
 * capturas, con las cifras, los códigos y los QR tapados.
 *
 * Un error sólo se admite si alguien lo **declaró antes** de provocarlo, con su quién, su tipo, su ruta y cuántas veces.
 * No hay filtros por texto: lo que no está declarado, y lo declarado que no ocurrió, ponen la noche en rojo.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);

/** La ruta sin lo que cambia de una corrida a otra: ids y códigos de mesa. */
export function rutaDe(url) {
  let ruta;
  try {
    ruta = new URL(url).pathname;
  } catch {
    return String(url ?? '');
  }
  return ruta
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':id')
    .replace(/^\/m\/(?!llave$)[^/]+/, '/m/:codigo')
    .replace(/^(\/api\/v1\/p\/menu\/)[^/]+$/, '$1:slug');
}

/** Lo que se tapa en una captura: cifras de entrada, códigos de aparato, QR, cámaras y lo que se escribe. */
export const TAPAR = ['[aria-label*="ifras"]', '[aria-label^="Código "]', '[aria-label*="Código QR"]', 'input', 'video', 'canvas'];

export function crearVigia({ carpetaDeCapturas, decir }) {
  let paso = 'arranque';
  let numero = 0;
  const declarados = [];
  const sobrantes = new Map();
  const capturas = [];
  const pendientes = [];

  /** Guarda una captura con lo delicado tapado y devuelve su nombre. Nunca detiene la noche. */
  function capturar(pagina, motivo) {
    numero += 1;
    const nombre = `${String(numero).padStart(2, '0')}-${motivo.toLowerCase().replace(/[^a-z0-9áéíóúñ]+/g, '-').slice(0, 60)}.png`;
    const hecha = pagina
      // Sin animaciones: una hoja a media subida deja la tapa en un sitio y las cifras en otro. (La opción `style` no sirve:
      // la CSP de Carta la bloquea.)
      .screenshot({ path: join(carpetaDeCapturas, nombre), mask: TAPAR.map((s) => pagina.locator(s)), maskColor: '#4F1728', animations: 'disabled', timeout: 10_000 })
      .then(() => capturas.push(nombre))
      .catch(() => {
        // la página pudo cerrarse
      });
    pendientes.push(hecha);
    return nombre;
  }

  /** `evento`: {quien, tipo, metodo?, ruta, estado?, texto?}. Si nadie lo declaró, se anota con su captura. */
  function recibir(pagina, evento) {
    const espera = declarados.find(
      (d) =>
        d.quien === evento.quien &&
        d.tipo === evento.tipo &&
        d.ruta === evento.ruta &&
        (d.estado === undefined || d.estado === evento.estado) &&
        (d.metodo === undefined || d.metodo === evento.metodo) &&
        (d.pasos === undefined || d.pasos.includes(paso)) &&
        d.vistos < d.maximo,
    );
    if (espera) {
      espera.vistos += 1;
      return;
    }
    // El mismo error de la misma persona se dice una vez, con su primera captura y cuántas veces pasó.
    const clave = [evento.quien, evento.tipo, evento.metodo, evento.ruta, evento.estado].join('|');
    const repetido = sobrantes.get(clave);
    if (repetido) {
      repetido.veces += 1;
      return;
    }
    sobrantes.set(clave, { ...evento, paso, veces: 1, captura: capturar(pagina, `error-${evento.quien}-${paso}`) });
  }

  /** Conecta un teléfono: `quien` es el papel con el que sale en cada rojo. */
  function vigilar(pagina, quien) {
    // Lo que la consola dice de una carga fallida ya llegó como respuesta o como petición caída: se cuentan aparte y
    // sólo sobra lo que la consola diga **de más**.
    const cargas = new Map();
    const sumar = (ruta, n) => cargas.set(ruta, (cargas.get(ruta) ?? 0) + n);
    pagina.on('response', (r) => {
      if (r.status() < 400) return;
      const ruta = rutaDe(r.url());
      sumar(ruta, 1);
      recibir(pagina, { quien, tipo: 'http', metodo: r.request().method(), ruta, estado: r.status() });
    });
    pagina.on('requestfailed', (r) => {
      const fallo = r.failure()?.errorText ?? '';
      // Recargar o salir de una pantalla cancela lo que iba en vuelo: no es un error de nadie.
      if (fallo === 'net::ERR_ABORTED') return;
      const ruta = rutaDe(r.url());
      sumar(ruta, 1);
      recibir(pagina, { quien, tipo: 'red', metodo: r.method(), ruta, texto: fallo });
    });
    pagina.on('console', (m) => {
      if (m.type() !== 'error') return;
      const ruta = rutaDe(m.location().url);
      if (m.text().startsWith('Failed to load resource')) {
        // La respuesta puede llegar después que su línea de consola: se mira un momento más tarde.
        pendientes.push(
          new Promise((listo) =>
            setTimeout(() => {
              if ((cargas.get(ruta) ?? 0) > 0) sumar(ruta, -1);
              else recibir(pagina, { quien, tipo: 'consola', ruta, texto: m.text() });
              listo();
            }, 1500),
          ),
        );
        return;
      }
      recibir(pagina, { quien, tipo: 'consola', ruta, texto: m.text().slice(0, 300) });
    });
    pagina.on('pageerror', (error) => recibir(pagina, { quien, tipo: 'pagina', ruta: rutaDe(pagina.url()), texto: String(error).slice(0, 300) }));
  }

  return {
    vigilar,
    capturar,
    paso(nombre) {
      paso = nombre;
    },
    pasoActual: () => paso,
    /**
     * Declara un error **antes** de provocarlo. `veces` es un número o `[mínimo, máximo]`; `pasos` lo limita a esos
     * momentos de la noche. `motivo` dice de qué tropiezo o de qué comportamiento conocido de Carta viene.
     */
    esperar({ veces = 1, ...resto }) {
      const [minimo, maximo] = Array.isArray(veces) ? veces : [veces, veces];
      const declarado = { ...resto, tipo: resto.tipo ?? 'http', minimo, maximo, vistos: 0 };
      declarados.push(declarado);
      return declarado;
    },
    /** Al final: lo que sobró y lo que faltó, y las líneas de lo declarado que sí ocurrió. */
    async revisar() {
      for (let antes = -1; antes !== pendientes.length; ) {
        antes = pendientes.length;
        await Promise.all(pendientes);
      }
      const nombre = (d) => `${d.quien}: ${d.tipo} ${d.metodo ?? ''} ${d.ruta}${d.estado ? ` ${d.estado}` : ''}`.replace(/\s+/g, ' ');
      return {
        sobran: [...sobrantes.values()].map((s) => `[${s.paso}] ${nombre(s)}${s.texto ? ` «${s.texto}»` : ''}${s.veces > 1 ? ` ×${s.veces}` : ''} · captura ${s.captura}`),
        faltan: declarados.filter((d) => d.vistos < d.minimo).map((d) => `${nombre(d)}: se esperaba ${d.minimo}, hubo ${d.vistos} (${d.motivo})`),
        vistos: declarados.filter((d) => d.vistos > 0).map((d) => `${nombre(d)} ×${d.vistos} — ${d.motivo}`),
        deServidor: [...sobrantes.values()].reduce((n, s) => n + (s.estado >= 500 ? s.veces : 0), 0),
        capturas,
      };
    },
    decir,
  };
}

/** Las líneas del registro de uvicorn que son un error del servidor. */
export function erroresDelRegistro(texto) {
  return texto.split('\n').filter((linea) => {
    if (/^\s*Traceback|Exception in ASGI application|^ERROR:|^CRITICAL:/.test(linea)) return true;
    if (!linea.startsWith('{')) return false;
    try {
      const { nivel } = JSON.parse(linea);
      return nivel === 'ERROR' || nivel === 'CRITICAL';
    } catch {
      return false;
    }
  });
}

/**
 * Problemas graves de accesibilidad que ya existían cuando nació la noche (24 de diciembre de 2026), uno por regla y
 * pantalla, con su motivo y con cuántos elementos tenía: **uno más, o uno menos, la pone en rojo**. No son un filtro:
 * cada corrida los dice. Quien corrija uno baja su tope o borra su línea; la lista está en manos de la maestra (fila de
 * T-4.67 en 04 §11).
 */
const NOMBRE_SIN_EL_TEXTO = 'el nombre accesible no contiene el texto que se ve (WCAG 2.5.3): quien dicta lo que lee puede no activarlo';
const conocido = (regla, pantalla, hasta, motivo) => ({ regla, pantalla, hasta, motivo });
export const CONOCIDOS = [
  conocido('color-contrast', 'panel: menú', 4, 'un platillo agotado se atenúa al 62 % y su precio no llega a 4.5:1, y la fila se puede tocar'),
  conocido('label-content-name-mismatch', 'panel: menú', 22, `«Editar <platillo>» sobre nombre y precio: ${NOMBRE_SIN_EL_TEXTO}`),
  conocido('label-content-name-mismatch', 'panel: personal', 3, `«Cambiar el PIN de <nombre>»: ${NOMBRE_SIN_EL_TEXTO}`),
  conocido('label-content-name-mismatch', 'panel: pedidos', 8, `«Mesa N, Libre» sobre «N Libre»: ${NOMBRE_SIN_EL_TEXTO}`),
  conocido('label-content-name-mismatch', 'panel: mesa', 3, `«Cerrar la cuenta de <nombre>» sobre «Cerrar su cuenta»: ${NOMBRE_SIN_EL_TEXTO}`),
  conocido('label-content-name-mismatch', 'personal: quién eres', 3, `«Entrar como <nombre>»: ${NOMBRE_SIN_EL_TEXTO}`),
  conocido('label-content-name-mismatch', 'personal: mesas', 8, `«Mesa N, Libre» sobre «N Libre»: ${NOMBRE_SIN_EL_TEXTO}`),
  conocido('label-content-name-mismatch', 'personal: mesa', 3, `«Cerrar la cuenta de <nombre>» sobre «Cerrar su cuenta»: ${NOMBRE_SIN_EL_TEXTO}`),
  conocido('label-content-name-mismatch', 'personal: mesa con cuentas cerradas', 6, `«Validar el pago de <nombre>» sobre «Validar pago» y «Reabrir la cuenta de <nombre>» sobre «Reabrir cuenta»: ${NOMBRE_SIN_EL_TEXTO}`),
  conocido('label-content-name-mismatch', 'comensal: menú', 23, `«Ver <platillo>» sobre nombre, descripción y precio: ${NOMBRE_SIN_EL_TEXTO}`),
];

/** Lo que tarda una revisión de axe en una pantalla grande de una máquina llena es de segundos; más, es que no contesta. */
const PLAZO_AXE_MS = 60_000;

function conPlazo(promesa, ms, que) {
  let reloj;
  const vence = new Promise((_, falla) => {
    reloj = setTimeout(() => falla(new Error(`${que} no contestó en ${ms / 1000} s.`)), ms);
  });
  return Promise.race([promesa, vence]).finally(() => clearTimeout(reloj));
}

/**
 * Revisa con axe-core las pantallas que la noche visita, una vez cada nombre. Sólo cuentan `serious` y `critical`. Lo de
 * `CONOCIDOS` se compara exacto: con más elementos es un problema nuevo, y con menos ya se arregló y su tope sobra.
 */
export function crearRevisor({ vigia }) {
  const fuente = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
  const vistas = new Map();
  /** `pantalla` → `{regla: elementos}`, sólo de las que axe llegó a mirar. */
  const contados = new Map();
  const graves = [];
  const yaConocidos = [];

  async function revisar(pagina, pantalla, quien) {
    if (vistas.has(pantalla)) return;
    vistas.set(pantalla, quien);
    // Una hoja a media animación da contrastes que no existen: se espera a que nada se mueva.
    await pagina.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity), undefined, { timeout: 15_000 });
    // La evaluación va por el protocolo del navegador: la CSP de Carta no se toca ni se apaga.
    const revision = async () => {
      if (!(await pagina.evaluate(() => Boolean(window.axe)))) await pagina.evaluate(fuente);
      return pagina.evaluate(async () => {
        const { violations } = await window.axe.run(document, { resultTypes: ['violations'] });
        return violations.map((v) => ({ regla: v.id, impacto: v.impact, nodos: v.nodes.length, ejemplo: v.nodes[0]?.target.join(' ') ?? '' }));
      });
    };
    const problemas = (await conPlazo(revision(), PLAZO_AXE_MS, `axe en «${pantalla}»`)).filter((v) => v.impacto === 'serious' || v.impacto === 'critical');
    contados.set(pantalla, new Map(problemas.map((p) => [p.regla, p.nodos])));
    for (const problema of problemas) {
      const anotado = CONOCIDOS.find((c) => c.regla === problema.regla && c.pantalla === pantalla && problema.nodos <= c.hasta);
      const texto = `${pantalla} (${quien}): ${problema.regla} [${problema.impacto}] en ${problema.nodos} elemento(s), p. ej. ${problema.ejemplo}`;
      if (anotado) yaConocidos.push(`${texto} — conocido: ${anotado.motivo}`);
      else graves.push(`[${vigia.pasoActual()}] ${texto} · captura ${vigia.capturar(pagina, `accesibilidad-${pantalla}`)}`);
    }
  }

  /** Lo anotado en `CONOCIDOS` que ahora sale en menos elementos de su tope: hay que bajarlo (o borrar la línea). */
  function arreglados() {
    return CONOCIDOS.filter((c) => contados.has(c.pantalla) && (contados.get(c.pantalla).get(c.regla) ?? 0) < c.hasta).map((c) => {
      const hay = contados.get(c.pantalla).get(c.regla) ?? 0;
      return `${c.pantalla}: ${c.regla} está en ${hay} elemento(s) y el tope es ${c.hasta}: ya se arregló, ${hay === 0 ? 'borra su línea de CONOCIDOS' : `baja el tope a ${hay}`}`;
    });
  }

  return { revisar, arreglados, pantallas: () => [...vistas.keys()], graves, conocidos: yaConocidos };
}

/** Por qué no se puede guardar en `ruta`, o `null`. Se mira antes de empezar: al final ya no habría veredicto que salvar. */
export function salidaOcupada(ruta) {
  try {
    return readdirSync(ruta).length === 0 ? null : `--salida ${ruta} ya tiene algo dentro: la noche quiere una carpeta vacía o que no exista.`;
  } catch (error) {
    return error.code === 'ENOENT' ? null : `--salida ${ruta} no es una carpeta que se pueda usar (${error.code}).`;
  }
}
