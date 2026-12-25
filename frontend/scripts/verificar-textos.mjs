#!/usr/bin/env node
/**
 * Que un texto de una persona o de un PDF se lea tal cual en toda pantalla y nunca se vuelva código (T-4.42, AC-43.16),
 * contra uvicorn con DOS workers y `TRUSTED_TYPES=exigir`. Google y Firebase se simulan: nada sale a internet.
 *
 *   npm --prefix frontend ci
 *   node frontend/scripts/verificar-textos.mjs             # comprueba
 *   node frontend/scripts/verificar-textos.mjs --tabla     # además imprime cada texto con las pantallas que lo enseñan
 *
 * El dueño, dos comensales y un PDF guardan textos con marcado. El personal no escribe ninguno (el contrato no le da
 * dónde): lo suyo es su nombre, que pone el dueño. Cada pantalla de `mirar` **demuestra que tenía el texto a la vista**
 * antes de contar, y en ella ningún elemento nació del texto. Al final, nada se ejecutó y la política no avisó de nada.
 *
 * Los campos salen de `src/mocks/openapi.json`: uno de texto que nadie clasificó en `CAMPOS`, o que ninguna pantalla
 * enseñó, es rojo. Los que no se guardan se prueban al revés: la API rechaza el texto. Los que se guardan y ninguna
 * pantalla enseña (`CALLADO`), también: vuelven tal cual al panel, no están escritos en su página y no salen en la carta.
 *
 * También **mide** que lo que hay que preguntar («Dice "sin queso": pregunta», T-4.91) se vea con cinco alérgenos filtrados,
 * en la tarjeta y al abrir el platillo, a 320 y 390 px y con la letra al 100 % y al 200 %, y que no saque el botón de agregar.
 *
 * Control: con la nota pintada como marcado (`dangerouslySetInnerHTML`), estas mismas comprobaciones la ven.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { abrirNavegador, ComensalHttp, decir, esperar, esperarA, limpio, pedir, PersonalDeGuion, PIN_DESARROLLO, prepararServidor, RAIZ, resumirMotor, secreto, SLUG, WEBKIT } from './comun.mjs';
import { construir, sustituir } from './construccion.mjs';
import { CORREO_DE_LA_DUENA, POLITICA_DE_ACCESO, proveedor, PROVEEDOR_FALSO, tokenDeDuena } from './frente.mjs';
import { DE_GOOGLE_CODIGO } from './google.mjs';

const fallos = [];
let corridos = 0;
/** Cuántos pasos corre este guion, corridos más saltados: si no salen éstos, está en rojo. Quien añade uno, cambia el número. */
const PASOS = 69;
function comprobar(nombre, condicion, detalle = '') {
  corridos += 1;
  decir(`  ${condicion ? '✓' : '✗'} ${nombre}${!condicion && detalle ? ` — ${detalle}` : ''}`);
  if (!condicion) fallos.push(nombre);
}

// ── Los textos ───────────────────────────────────────────────────────────────────────────────────────────────────

/** Una imagen que no carga y llama a `z()`, el marcador (no `x()`: ahí dentro `x` es la coordenada de la imagen). `id` la distingue. */
const imagen = (id) => `<img src=${id} onerror=z()>`;
const GUION = '<script>z()</script>';
const TEXTOS = {
  restaurante: `Casa ${imagen('re')}${GUION}`,
  direccion: `Calle 1 ${imagen('di')}${GUION}`,
  telefono: '<svg onload=z()>55',
  correo: `"${imagen('co')}"@casa.example`,
  logo: 'https://logo.example/l.png?"><img src=lo onerror=z()>',
  otroRestaurante: `Dos ${imagen('ot')}${GUION}`,
  persona: `Eva ${imagen('pe')}`,
  aparato: `Barra ${imagen('ap')}`,
  categoria: `Moles ${imagen('ca')}${GUION}`,
  platillo: `Mole ${imagen('pl')}${GUION}`,
  descripcion: `Con ajonjolí ${imagen('ds')}${GUION}`,
  alergeno: imagen('ag'),
  etiqueta: imagen('et'),
  alias: imagen('al'), // 24 caracteres, el tope
  aliasDeOtro: imagen('a2'),
  nota: `Sin cebolla ${imagen('no')}${GUION}`,
  notaArmada: `Sin sal ${imagen('na')}${GUION}`,
  notaDeOtro: `Sin chile ${imagen('n2')}${GUION}`,
  aviso: `Página 2 ${imagen('av')}${GUION}`,
  categoriaDelPdf: `Postres ${imagen('cp')}${GUION}`,
  platilloDelPdf: `Flan ${imagen('pp')}${GUION}`,
  descripcionDelPdf: `De cajeta ${imagen('dp')}${GUION}`,
  alergenoDelPdf: imagen('gp'),
  etiquetaDelPdf: imagen('ep'),
  varianteDelPdf: `Grande ${imagen('vp')}${GUION}`,
  // Una frase que Carta corta de la descripción y enseña aparte (AC-47.3): también se lee tal cual.
  loQueDice: `Dice "sin ${imagen('ng')} ni pescado": pregunta`,
};

const R = '/api/v1/admin/restaurantes';
const DEL_RESTAURANTE = { nombre: 'restaurante', direccion: 'direccion', telefono: 'telefono', email: 'correo' };
/** Los que no se guardan ni se pintan: qué son. La API los compara con lo que ya tiene; `rechazos` lo comprueba. */
const NO_SE_GUARDA = { precio: 'un precio', pase: 'el pase de un correo', enlace: 'el secreto del enlace de un teléfono', codigo: 'el código de un aparato', slug: 'la dirección de un restaurante', mesa: 'el código de una mesa', cifras: 'las cifras de una llave', llave: 'el secreto de una llave', zona: 'una zona horaria de la lista IANA', repetir: 'el nombre, repetido para confirmar', suscripcion: 'la suscripción de un navegador a los avisos', acuse: 'el acuse de un aviso', codigoDeAvisos: 'el código de un iPhone', numero: 'el número que llega a un iPhone' };
/** Lo que se contesta igual valga o no, a propósito: el acuse de un teléfono, que no tiene cuenta (ADR-025 §5). */
const CONTESTA_IGUAL = { acuse: 204 };
const no = (que) => ({ no: que });
const SUSCRIPCION = { destino: no('suscripcion'), p256dh: no('suscripcion'), auth: no('suscripcion') };
const PRECIO = no('precio');
/** Lo que el dueño contestó «No lo lleva» (T-4.84): se guarda para no volver a preguntarle y es sólo del panel (AC-47.7). */
const CALLADO = imagen('nl');
const RESPUESTAS = { 'no_lo_lleva[].alergeno': { callado: true }, 'no_lo_lleva[].trozo': { callado: true } };
const PLATILLO = { nombre: 'platillo', descripcion: 'descripcion', 'alergenos[]': 'alergeno', 'etiquetas[]': 'etiqueta', precio: PRECIO, ...RESPUESTAS };

/** Cada campo de texto libre que la API recibe: el texto que lo prueba, o por qué no hay nada que pintar. */
const CAMPOS = {
  'POST /api/v1/admin/avisos/acuse': { acuse: no('acuse') },
  'POST /api/v1/admin/avisos/codigo': SUSCRIPCION,
  'POST /api/v1/admin/avisos/este': { destino: no('suscripcion') },
  'POST /api/v1/admin/avisos/salir': { destino: no('suscripcion') },
  'POST /api/v1/admin/avisos/sigo': { destino: no('suscripcion') },
  'POST /api/v1/admin/avisos/{rid}/telefonos': SUSCRIPCION,
  'POST /api/v1/admin/avisos/{rid}/telefonos/codigo': { codigo: no('codigoDeAvisos') },
  'POST /api/v1/admin/avisos/{rid}/telefonos/{telefono_id}/numero': { numero: no('numero') },
  'PATCH /api/v1/admin/categorias/{categoria_id}': { nombre: 'categoria' },
  'POST /api/v1/admin/correo/aceptar': { pase: no('pase') },
  'POST /api/v1/admin/correo/rechazar': { pase: no('pase') },
  'POST /api/v1/admin/correo/ver': { pase: no('pase') },
  'PATCH /api/v1/admin/personal/{personal_id}': { nombre: 'persona' },
  'PATCH /api/v1/admin/platillos/{platillo_id}': PLATILLO,
  [`POST ${R}`]: DEL_RESTAURANTE,
  [`PATCH ${R}/{rid}`]: { ...DEL_RESTAURANTE, logo_url: 'logo', 'horario.zona_horaria': no('zona') },
  [`POST ${R}/{rid}/aparatos`]: { nombre: 'aparato', codigo: no('codigo') },
  [`PATCH ${R}/{rid}/aparatos/{aparato_id}`]: { nombre: 'aparato' },
  [`POST ${R}/{rid}/baja`]: { nombre: no('repetir') },
  [`POST ${R}/{rid}/categorias`]: { nombre: 'categoria' },
  [`POST ${R}/{rid}/importaciones/{importacion_id}/confirmar`]: {
    'avisos[]': 'aviso',
    'categorias[].nombre': 'categoriaDelPdf',
    'categorias[].platillos[].nombre': 'platilloDelPdf',
    'categorias[].platillos[].descripcion': 'descripcionDelPdf',
    'categorias[].platillos[].alergenos_sugeridos[]': 'alergenoDelPdf',
    'categorias[].platillos[].etiquetas_sugeridas[]': 'etiquetaDelPdf',
    'categorias[].platillos[].variantes[].nombre': 'varianteDelPdf',
    'categorias[].platillos[].precio': PRECIO,
    'categorias[].platillos[].variantes[].precio': PRECIO,
    ...RESPUESTAS,
  },
  [`POST ${R}/{rid}/personal`]: { nombre: 'persona' },
  [`POST ${R}/{rid}/platillos`]: PLATILLO,
  'POST /api/v1/op/aparatos/codigo': { slug: no('slug') },
  'POST /api/v1/op/aparatos/pase/canjear': { pase: no('enlace'), slug: no('slug') },
  'POST /api/v1/op/aparatos/pase/mirar': { pase: no('enlace'), slug: no('slug') },
  'POST /api/v1/op/avisos/activar': { destino: no('suscripcion'), p256dh: no('suscripcion'), auth: no('suscripcion') },
  'POST /api/v1/op/avisos/acuse': { acuse: no('acuse') },
  'POST /api/v1/op/avisos/este': { destino: no('suscripcion') },
  'POST /api/v1/op/entrar': { slug: no('slug') },
  'POST /api/v1/p/mesa/ver': { codigo_mesa: no('mesa') },
  'PATCH /api/v1/p/miembro': { alias: 'alias' },
  'POST /api/v1/p/orden/items': { notas: 'nota' },
  'PATCH /api/v1/p/orden/items/{item_id}': { notas: 'nota' },
  'POST /api/v1/p/sesion/entrar': { codigo_mesa: no('mesa'), cifras: no('cifras'), llave: no('llave'), 'orden[].notas': 'notaArmada' },
};

/**
 * Los formatos y patrones en los que no cabe un marcado. Lista cerrada: un campo con otro sale como texto libre y pide
 * que alguien lo clasifique, en vez de quedar fuera en silencio.
 */
const NO_CABE_UN_MARCADO = {
  format: new Set(['uuid', 'binary', 'date-time']),
  pattern: new Set(['^[0-9]{4,6}$', '^[a-z0-9]+(?:-[a-z0-9]+)*$', '^([01][0-9]|2[0-3]):[0-5][0-9]$', '^(MXN|USD)$']),
};
const esTextoLibre = (esquema) =>
  esquema.type === 'string' && !('enum' in esquema) && !('const' in esquema) && !Object.entries(NO_CABE_UN_MARCADO).some(([clave, conocidos]) => conocidos.has(esquema[clave]));

/** Los campos de texto libre de los cuerpos del contrato. `METODO ruta` → campos. */
function camposDelContrato() {
  const contrato = JSON.parse(readFileSync(join(RAIZ, 'frontend', 'src', 'mocks', 'openapi.json'), 'utf8'));
  const andar = (esquema, camino, campos, vistos) => {
    if (esquema.$ref) {
      const nombre = esquema.$ref.split('/').at(-1);
      if (!vistos.includes(nombre)) andar(contrato.components.schemas[nombre], camino, campos, [...vistos, nombre]);
      return;
    }
    for (const parte of [...(esquema.anyOf ?? []), ...(esquema.oneOf ?? []), ...(esquema.allOf ?? [])]) andar(parte, camino, campos, vistos);
    for (const [clave, valor] of Object.entries(esquema.properties ?? {})) andar(valor, camino ? `${camino}.${clave}` : clave, campos, vistos);
    if (typeof esquema.additionalProperties === 'object') andar(esquema.additionalProperties, `${camino}.*`, campos, vistos);
    if (esquema.items) andar(esquema.items, `${camino}[]`, campos, vistos);
    if (esTextoLibre(esquema)) campos.add(camino);
  };
  const salida = new Map();
  for (const [ruta, metodos] of Object.entries(contrato.paths)) {
    for (const [metodo, operacion] of Object.entries(metodos)) {
      const campos = new Set();
      for (const { schema } of Object.values(operacion.requestBody?.content ?? {})) andar(schema, '', campos, []);
      if (campos.size > 0) salida.set(`${metodo.toUpperCase()} ${ruta}`, campos);
    }
  }
  return salida;
}

// ── Mirar una pantalla ───────────────────────────────────────────────────────────────────────────────────────────

/** Qué textos **no** se leen, tal cual y a la vista, en la página (en un párrafo o dentro de un campo). */
const losQueFaltan = (pagina, textos) =>
  pagina.evaluate((buscados) => {
    // Con tamaño, sin estar escondido y sin nada encima: lo que queda detrás de una hoja abierta no cuenta.
    const aLaVista = (el) => {
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      if (el.checkVisibility && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
      // Un texto partido en renglones tiene un rectángulo por cada uno, y el primero puede quedar en nada.
      return [...el.getClientRects()].some((caja) => {
        if (caja.width <= 1 || caja.height <= 1) return false;
        // El botón que cubre una tarjeta para tocarla es transparente (T-4.69): no tapa lo que se lee.
        const encima = document.elementsFromPoint(caja.x + caja.width / 2, caja.y + caja.height / 2).find((n) => !n.matches('[data-cubre]')) ?? null;
        return encima !== null && (el.contains(encima) || (encima !== document.body && encima !== document.documentElement && encima.contains(el)));
      });
    };
    const todos = [...document.body.querySelectorAll('*')];
    const seLee = (texto) =>
      todos.some((el) => {
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return el.value.includes(texto) && aLaVista(el);
        return el.textContent.includes(texto) && ![...el.children].some((hijo) => hijo.textContent.includes(texto)) && aLaVista(el);
      });
    return buscados.filter((texto) => !seLee(texto));
  }, textos);

// ── «Dice "…": pregunta», a la vista (AC-47.3) ───────────────────────────────────────────────────────

/** Un platillo de `textos-de-carta.txt` que habla de cinco alérgenos: los que más nombra uno en esas cartas. */
const CINCO = { nombre: 'Pad thai vegano', descripcion: 'Fideo de arroz, tofu y cacahuate; sin huevo ni salsa de pescado' };
const SUS_FILTROS = ['gluten', 'soya', 'cacahuate', 'huevo', 'pescado'];

/** Ancho, alto y letra del navegador (por el DOM: la política veta un `<style>`), y se espera a que nada se mueva. */
async function acomodar(pagina, ancho, alto, letra) {
  await pagina.setViewportSize({ width: ancho, height: alto });
  await pagina.evaluate(async (pct) => {
    document.documentElement.style.setProperty('font-size', `${pct}%`, 'important');
    await document.fonts.ready;
    const cuadro = () => new Promise((listo) => requestAnimationFrame(listo));
    const enMarcha = () => document.getAnimations().some((a) => a.playState !== 'finished' && a.effect.getComputedTiming().iterations !== Infinity);
    for (let i = 0; i < 120; i++) {
      await cuadro();
      await cuadro();
      if (!enMarcha()) break;
    }
  }, letra);
}

/** En la tarjeta: cada frase, entera y dentro de su tarjeta y de la pantalla. */
const faltasEnLaTarjeta = (pagina, nombre) =>
  pagina.evaluate((buscado) => {
    const tarjeta = [...document.querySelectorAll('[data-platillo]')].find((t) => t.querySelector('h3')?.textContent === buscado);
    const lineas = [...(tarjeta?.querySelectorAll('p') ?? [])].filter((p) => p.textContent.startsWith('Dice "'));
    const borde = tarjeta?.getBoundingClientRect();
    return [
      ...(lineas.length === 5 ? [] : [`${lineas.length} frases`]),
      ...lineas.flatMap((p) => {
        const c = p.getBoundingClientRect();
        const sale = c.left < borde.left || c.right > Math.min(borde.right, innerWidth) || c.top < borde.top || c.bottom > borde.bottom || p.scrollWidth > p.clientWidth;
        return sale ? [`se sale: ${p.textContent}`] : [];
      }),
      ...(document.documentElement.scrollWidth > innerWidth ? ['la página se desborda'] : []),
    ];
  }, nombre);

/**
 * Al abrir el platillo y sin bajar: el pie entero en la ventana, sus botones a la vista y sin nada encima, y cada frase
 * completa. `recorrer`: en una ventana donde no caben, se llega a la última dentro de su caja.
 */
const faltasEnElPlatillo = (pagina, recorrer) =>
  pagina.evaluate((conRecorrido) => {
    const zona = document.getElementById('por-preguntar');
    const pie = zona?.parentElement;
    const lineas = [...(zona?.children ?? [])];
    if (lineas.length !== 5) return [`${lineas.length} frases`];
    const caja = (el) => el.getBoundingClientRect();
    const faltas = [];
    if (caja(pie).top < 0 || caja(pie).bottom > innerHeight + 1) faltas.push(`el pie va de ${Math.round(caja(pie).top)} a ${Math.round(caja(pie).bottom)} en ${innerHeight} px`);
    const botones = [...pie.querySelectorAll('button')];
    if (!botones.some((b) => b.textContent.startsWith('Agregar a mi orden'))) faltas.push('no está el botón de agregar');
    for (const b of botones) {
      const c = caja(b);
      const encima = document.elementFromPoint(c.left + c.width / 2, c.top + c.height / 2);
      if (c.top < 0 || c.bottom > innerHeight + 1 || !b.contains(encima)) faltas.push(`no se alcanza «${b.textContent}»`);
    }
    const aLaVista = (p) => caja(p).top >= caja(zona).top - 1 && caja(p).bottom <= caja(zona).bottom + 1;
    if (!conRecorrido) for (const p of lineas) if (!aLaVista(p)) faltas.push(`no se ve: ${p.textContent}`);
    zona.scrollTop = zona.scrollHeight;
    if (!aLaVista(lineas.at(-1))) faltas.push('no se llega a la última');
    zona.scrollTop = 0;
    for (const el of [zona, ...lineas, document.documentElement]) if (el.scrollWidth > el.clientWidth) faltas.push(`se sale a lo ancho: ${el.localName}`);
    return faltas;
  }, recorrer);

/** Elementos que nacieron de un texto: nuestras páginas no llevan ningún atributo `on…` ni un script en línea. */
const nacidosDeUnTexto = (pagina) =>
  pagina.evaluate(() => [...document.querySelectorAll('*')].filter((el) => el.getAttributeNames().some((a) => a.startsWith('on')) || (el.localName === 'script' && !el.src)).map((el) => el.localName));

async function main() {
  const carpeta = mkdtempSync(join(tmpdir(), 'carta-textos-'));
  const limpiar = () => rmSync(carpeta, { recursive: true, force: true });
  process.on('exit', limpiar);
  let servidor;
  let navegador;
  try {
    const [hoy, comoMarcado] = await Promise.all([
      construir(carpeta, 'hoy'),
      construir(carpeta, 'como-marcado', {
        ajustar: (f) =>
          sustituir(join(f, 'src', 'personal', 'DetalleMesa.tsx'), '<span className={estilos.nota}> — {i.notas}</span>', '<span className={estilos.nota} dangerouslySetInnerHTML={{ __html: i.notas }} />'),
      }),
    ]);
    const token = tokenDeDuena();
    const google = proveedor({ token, uid: 'duena', dominios: ['panel.localhost'] });
    servidor = await prepararServidor({ dist: hoy, token, entorno: { TRUSTED_TYPES: 'exigir', ...POLITICA_DE_ACCESO } });
    const conElFallo = await servidor.arrancarOtra({ dist: comoMarcado, nombre: 'como-marcado' });
    const { origen, origenPanel, sql } = servidor;
    const rid = sql(`select id from restaurante where slug = '${SLUG}'`);
    const admin = async (metodo, ruta, cuerpo, ...estados) => {
      const r = await servidor.admin(metodo, ruta, cuerpo);
      if (!(estados.length ? estados : [200, 201]).includes(r.estado)) throw new Error(`${metodo} ${ruta.replace(/[0-9a-f-]{36}/g, '…')}: HTTP ${r.estado} ${r.datos?.error?.codigo ?? ''}`);
      return r.datos;
    };

    navegador = await abrirNavegador();
    const ejecuciones = [];
    const avisos = [];
    const contexto = async (opciones = {}, apuntes = { ejecuciones, avisos }) => {
      const nuevo = await navegador.newContext({ locale: 'es-MX', reducedMotion: 'reduce', viewport: { width: 390, height: 844 }, ...(WEBKIT && { serviceWorkers: 'block' }), ...opciones });
      nuevo.setDefaultTimeout(20_000);
      await nuevo.exposeBinding('__ejecutado', ({ page }) => void apuntes.ejecuciones.push(new URL(page.url()).pathname.split('/')[1]));
      await nuevo.exposeBinding('__aviso', (_, regla) => void apuntes.avisos.push(regla));
      await nuevo.addInitScript(() => {
        window.z = () => window.__ejecutado();
        // El logo de otra página no se carga: `img-src` no lo deja y sale la inicial. Es lo de siempre (`observabilidad/politica.ts`).
        addEventListener('securitypolicyviolation', (e) => e.effectiveDirective !== 'img-src' && window.__aviso(e.effectiveDirective));
      });
      // Nada sale a internet: Google y Firebase, simulados; lo demás no contesta.
      await nuevo.route(
        (url) => !/^(?:.+\.)?localhost$/.test(url.hostname),
        async (ruta) => {
          const url = new URL(ruta.request().url());
          if (!['identitytoolkit.googleapis.com', 'securetoken.googleapis.com', ...DE_GOOGLE_CODIGO].includes(url.hostname)) return ruta.abort();
          const salida = {
            writeHead(estado, cabeceras = {}) {
              Object.assign(this, { status: estado, headers: cabeceras });
              return this;
            },
            end(cuerpo = '') {
              void ruta.fulfill({ status: this.status, headers: this.headers, body: cuerpo }).catch(() => {});
            },
          };
          return google.atender({ method: ruta.request().method(), url: url.pathname + url.search, headers: { host: url.hostname } }, salida, ruta.request().postData() ?? '');
        },
      );
      return nuevo;
    };

    /** De cada texto, las pantallas que lo enseñaron. */
    const vistos = new Map();
    let pantallas = 0;
    async function mirar(nombre, pagina, claves) {
      pantallas += 1;
      let faltan = claves;
      await esperarA(
        async () => {
          const textos = await losQueFaltan(pagina, claves.map((c) => TEXTOS[c]));
          faltan = claves.filter((c) => textos.includes(TEXTOS[c]));
          return faltan.length === 0;
        },
        { plazo: 10_000 },
      );
      const nacidos = await nacidosDeUnTexto(pagina);
      for (const clave of claves) if (!faltan.includes(clave)) vistos.set(clave, [...(vistos.get(clave) ?? []), nombre]);
      const escritos = faltan.length ? await pagina.evaluate((textos) => textos.map((t) => document.body.textContent.includes(t)), faltan.map((c) => TEXTOS[c])) : [];
      const queDice = faltan.length ? `no se lee: ${faltan.map((c, i) => `${c}${escritos[i] ? ' (está en la página, pero no a la vista)' : ''}`).join(', ')}; la página dice «${(await pagina.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 300)}»` : '';
      // @ac AC-43.16
      comprobar(`${nombre}: se lee tal cual ${claves.join(', ')}`, faltan.length === 0 && nacidos.length === 0, [queDice, nacidos.length && `nacieron: ${nacidos.join(', ')}`].filter(Boolean).join('; '));
    }

    // ── Lo que cada quien escribe ──
    await admin('PATCH', `/restaurantes/${rid}`, { nombre: TEXTOS.restaurante, direccion: TEXTOS.direccion, telefono: TEXTOS.telefono, email: TEXTOS.correo, logo_url: TEXTOS.logo });
    const personaId = sql(`select id from personal_restaurante where nombre = 'Marisol' and restaurante_id = '${rid}'`);
    await admin('PATCH', `/personal/${personaId}`, { nombre: TEXTOS.persona });
    const categoria = await admin('POST', `/restaurantes/${rid}/categorias`, { nombre: TEXTOS.categoria });
    const platillo = await admin('POST', `/restaurantes/${rid}/platillos`, { categoria_id: categoria.id, nombre: TEXTOS.platillo, descripcion: TEXTOS.descripcion, precio: 145, alergenos: [TEXTOS.alergeno], etiquetas: [TEXTOS.etiqueta], no_lo_lleva: [{ alergeno: CALLADO, trozo: CALLADO }] });
    const conCinco = await admin('POST', `/restaurantes/${rid}/platillos`, { categoria_id: categoria.id, ...CINCO, precio: 145 });
    const conMarcado = await admin('POST', `/restaurantes/${rid}/platillos`, { categoria_id: categoria.id, nombre: 'Tostada', descripcion: `Frijol, sin ${imagen('ng')} ni pescado`, precio: 90 });
    const otro = await admin('POST', '/restaurantes', { nombre: TEXTOS.otroRestaurante, direccion: TEXTOS.direccion, telefono: TEXTOS.telefono });
    // El PDF: lo que el modelo devolvería, ya guardado como borrador en la importación de la semilla.
    const importacion = sql(`select id from importacion_menu where restaurante_id = '${rid}' order by creado_en desc limit 1`);
    const borrador = {
      moneda: 'MXN',
      avisos: [TEXTOS.aviso],
      categorias: [
        {
          nombre: TEXTOS.categoriaDelPdf,
          orden: 0,
          platillos: [
            {
              nombre: TEXTOS.platilloDelPdf,
              descripcion: TEXTOS.descripcionDelPdf,
              precio: 90,
              precio_confianza: 'alta',
              variantes: [{ nombre: TEXTOS.varianteDelPdf, precio: 120 }],
              alergenos_sugeridos: [TEXTOS.alergenoDelPdf],
              etiquetas_sugeridas: [TEXTOS.etiquetaDelPdf],
            },
          ],
        },
      ],
    };
    sql(`update importacion_menu set resultado = $txt$${JSON.stringify(borrador)}$txt$::jsonb where id = '${importacion}'`);
    // Se confirma antes de que nadie lea la carta (cada worker guarda el menú hasta 30 s) y vuelve a quedar por revisar,
    // para mirar también esa pantalla.
    await admin('POST', `/restaurantes/${rid}/importaciones/${importacion}/confirmar`, { ...borrador, no_lo_lleva: [{ categoria: 0, platillo: 0, alergeno: CALLADO, trozo: CALLADO }] });
    sql(`update importacion_menu set estado = 'listo', confirmado_en = null where id = '${importacion}'`);

    const sala = await PersonalDeGuion.entrar(servidor, { persona: TEXTOS.persona, aparato: TEXTOS.aparato });
    const [mesa] = servidor.mesas();

    console.log('1. El comensal');
    const deLaMesa = await contexto();
    const comensal = await deLaMesa.newPage();
    await comensal.goto(`${origen}/m/${mesa.codigo}`);
    // Que este motor sí aplica la política: sin esto, «no avisó de nada» no diría nada.
    for (const [donde, direccion] of [['la carta', `${origen}/m/mesa`], ['el panel', `${origenPanel}/admin`]]) {
      const apuntes = { ejecuciones: [], avisos: [] };
      const pagina = await (await contexto({}, apuntes)).newPage();
      await pagina.goto(direccion);
      const lanzo = await pagina.evaluate(() => {
        try {
          document.createElement('p').innerHTML = '<b>x</b>';
          return null;
        } catch (error) {
          return error.name;
        }
      });
      const aviso = await esperarA(() => apuntes.avisos.includes('require-trusted-types-for'), { plazo: 5000 });
      // @ac AC-43.15
      comprobar(`${donde}: el navegador rechaza el marcado y lo avisa`, lanzo === 'TypeError' && aviso, `${lanzo} ${JSON.stringify(apuntes.avisos)}`);
      await pagina.context().close();
    }
    await mirar('la carta, al escanear', comensal, ['restaurante', 'categoria', 'platillo', 'descripcion', 'categoriaDelPdf', 'platilloDelPdf', 'descripcionDelPdf', 'varianteDelPdf']);
    await comensal.getByRole('button', { name: /^Filtros/ }).click();
    await mirar('los filtros', comensal, ['alergeno', 'etiqueta', 'alergenoDelPdf', 'etiquetaDelPdf']);
    await comensal.goto(`${origen}/m/${mesa.codigo}/platillo/${platillo.id}`);
    await mirar('el platillo', comensal, ['platillo', 'descripcion', 'alergeno', 'etiqueta']);

    // Con sus filtros puestos, lo que hay que preguntar (T-4.91). Son de otro teléfono: a éste no se le queda ninguno.
    const conFiltros = await contexto();
    await conFiltros.addInitScript((alergenos) => localStorage.setItem('carta:filtros:v1', JSON.stringify({ alergenos, etiquetas: [] })), SUS_FILTROS);
    const alergico = await conFiltros.newPage();
    await alergico.goto(`${origen}/m/${mesa.codigo}`);
    await mirar('la carta con filtros', alergico, ['loQueDice']);
    for (const [ancho, letra] of [[320, 100], [320, 200], [390, 100], [390, 200]]) {
      await acomodar(alergico, ancho, 844, letra);
      const faltas = await faltasEnLaTarjeta(alergico, CINCO.nombre);
      // @ac AC-47.3
      comprobar(`la tarjeta a ${ancho} px y al ${letra} %: cada frase, entera y dentro de su tarjeta`, faltas.length === 0, faltas.join('; '));
    }
    await alergico.goto(`${origen}/m/${mesa.codigo}/platillo/${conMarcado.id}`);
    await mirar('el platillo con filtros', alergico, ['loQueDice']);
    await alergico.goto(`${origen}/m/${mesa.codigo}/platillo/${conCinco.id}`);
    await alergico.locator('#por-preguntar p').nth(4).waitFor();
    for (const [ancho, alto, letra] of [[320, 844, 100], [320, 844, 200], [390, 844, 100], [390, 844, 200], [320, 568, 200]]) {
      await acomodar(alergico, ancho, alto, letra);
      const faltas = await faltasEnElPlatillo(alergico, alto === 568);
      // @ac AC-47.3
      comprobar(`el platillo a ${ancho} × ${alto} px y al ${letra} %: ${alto === 568 ? 'se llega a la última frase' : 'las cinco frases'} sin perder el botón de agregar`, faltas.length === 0, faltas.join('; '));
    }
    await conFiltros.close();

    /** Desde la página del comensal, con sus cookies: lo mismo que mandan sus botones. */
    const enSuTelefono = async (metodo, ruta, cuerpo) => {
      const r = await comensal.evaluate(
        async (p) => {
          const respuesta = await fetch(`/api/v1/p${p.ruta}`, { method: p.metodo, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p.cuerpo) });
          return { estado: respuesta.status, datos: await respuesta.json().catch(() => null) };
        },
        { metodo, ruta, cuerpo },
      );
      if (r.estado !== 200 && r.estado !== 201) throw new Error(`${metodo} ${ruta}: HTTP ${r.estado} ${r.datos?.error?.codigo ?? ''}`);
      return r.datos;
    };
    const { cifras } = await sala.darEntrada(mesa.numero);
    await enSuTelefono('POST', '/sesion/entrar', { codigo_mesa: mesa.codigo, cifras, orden: [{ platillo_id: platillo.id, cantidad: 1, notas: TEXTOS.notaArmada }] });
    await enSuTelefono('PATCH', '/miembro', { alias: TEXTOS.alias });
    await enSuTelefono('POST', '/orden/items', { platillo_id: platillo.id, cantidad: 1, notas: TEXTOS.nota });
    await comensal.goto(`${origen}/m/${mesa.codigo}`);
    await comensal.getByRole('heading', { name: `Estás en la mesa ${mesa.numero}` }).waitFor();
    await mirar('la bienvenida', comensal, ['restaurante', 'alias']);
    await comensal.getByRole('button', { name: /^Cambiar mi nombre/ }).click();
    await mirar('cambiar mi nombre', comensal, ['alias']);
    await comensal.keyboard.press('Escape');

    const vecino = await ComensalHttp.sentar(servidor, sala, mesa);
    const exigir = async (que, promesa) => {
      const r = await promesa;
      if (r.estado !== 200 && r.estado !== 201) throw new Error(`${que}: HTTP ${r.estado} ${r.datos?.error?.codigo ?? ''}`);
      return r.datos;
    };
    await exigir('el alias del vecino', vecino.http.pedir('PATCH', '/miembro', { alias: TEXTOS.aliasDeOtro }));
    await exigir('la nota del vecino', vecino.http.pedir('POST', '/orden/items', { platillo_id: platillo.id, cantidad: 2, notas: TEXTOS.notaDeOtro }));
    await mirar('«Entró…»', comensal, ['aliasDeOtro']);

    await comensal.goto(`${origen}/m/${mesa.codigo}/menu`);
    await comensal.getByRole('button', { name: /^Mi orden/ }).click();
    const suHoja = comensal.getByRole('dialog');
    await mirar('mi orden', comensal, ['platillo', 'nota', 'notaArmada']);
    await suHoja.getByRole('group', { name: 'Comensales en la mesa' }).getByRole('button').nth(1).click();
    await mirar('la orden de otra persona', comensal, ['aliasDeOtro', 'platillo', 'notaDeOtro']);

    console.log('2. El personal');
    await vecino.confirmar();
    await suHoja.getByRole('button', { name: /^Confirmar mi orden/ }).click();
    const delPersonal = await contexto({ viewport: { width: 820, height: 1180 } });
    const mesero = await delPersonal.newPage();
    await mesero.goto(`${origen}/staff/${SLUG}`);
    await mesero.getByRole('img', { name: /^Código QR de / }).waitFor();
    const codigo = (await mesero.locator('body').innerText()).match(/[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}/)[0];
    await servidor.aprobarAparato(codigo, 'Tableta de la barra');
    await mesero.getByRole('heading', { name: '¿Quién eres?' }).waitFor();
    await mirar('¿quién eres?', mesero, ['persona']);
    await mesero.getByRole('button', { name: /^Entrar como Eva/ }).click();
    await mirar('el PIN', mesero, ['persona']);
    for (const digito of PIN_DESARROLLO) await mesero.getByRole('button', { name: digito, exact: true }).click();
    await mesero.getByRole('button', { name: 'Entrar', exact: true }).click();
    await mesero.getByRole('heading', { name: 'Mesas' }).waitFor();
    await mirar('las mesas', mesero, ['persona', 'restaurante']);

    const { id: mesaId } = await sala.mesa(mesa.numero);
    await mesero.goto(`${origen}/staff/${SLUG}/mesa/${mesaId}`);
    const loDeLaMesa = ['alias', 'aliasDeOtro', 'platillo', 'nota', 'notaArmada', 'notaDeOtro'];
    await mirar('una mesa con su comanda', mesero, loDeLaMesa);

    // El control va aquí, con la misma mesa y la misma sesión del personal.
    const guardada = await delPersonal.storageState();
    // En WebKit las cookies `Secure` sólo viajan por el frente: contesta la otra API mientras dura el control.
    const suMesa = `${WEBKIT ? origen : `http://localhost:${conElFallo.puerto}`}/staff/${SLUG}/mesa/${mesaId}`;
    if (WEBKIT) servidor.frente.estado.destino = conElFallo.puerto;
    // Otro puerto es otro origen: la marca de «alguien entró aquí» (T-4.69) va con la cookie, o saldrían los nombres.
    if (!WEBKIT) guardada.origins.push(...guardada.origins.map((o) => ({ ...o, origin: `http://localhost:${conElFallo.puerto}` })));
    {
      const apuntes = { ejecuciones: [], avisos: [] };
      const pagina = await (await contexto({ storageState: guardada }, apuntes)).newPage();
      await pagina.goto(suMesa);
      const avisado = await esperarA(() => apuntes.avisos.includes('require-trusted-types-for'), { plazo: 10_000 });
      comprobar('control: con la nota pintada como marcado, la política la detiene y avisa', avisado && (await losQueFaltan(pagina, [TEXTOS.nota])).length === 1, JSON.stringify(apuntes));
      await pagina.context().close();
    }
    {
      const apuntes = { ejecuciones: [], avisos: [] };
      // La política se quita de la respuesta: `bypassCSP` de Playwright no apaga Trusted Types en WebKit.
      const sinPolitica = await contexto({ storageState: guardada, serviceWorkers: 'block' }, apuntes);
      let quitada = 0;
      await sinPolitica.route(suMesa, async (ruta) => {
        const respuesta = await ruta.fetch();
        const { 'content-security-policy': politica, ...cabeceras } = respuesta.headers();
        if (politica) quitada += 1;
        await ruta.fulfill({ response: respuesta, headers: cabeceras });
      });
      const pagina = await sinPolitica.newPage();
      await pagina.goto(suMesa);
      const corrio = await esperarA(() => apuntes.ejecuciones.length > 0, { plazo: 10_000 });
      const nacidos = await nacidosDeUnTexto(pagina);
      comprobar('control: y sin política, el código de la nota corre y se ve que nació de un texto', quitada === 1 && corrio && nacidos.includes('img') && (await losQueFaltan(pagina, [TEXTOS.nota])).length === 1, `${quitada} ${JSON.stringify(apuntes)} ${nacidos.join()}`);
      await pagina.context().close();
    }

    if (WEBKIT) servidor.frente.estado.destino = servidor.puerto;

    await mesero.getByRole('button', { name: 'Atender', exact: true }).click();
    await mirar('la comanda atendida', mesero, ['persona', ...loDeLaMesa]);
    await mesero.getByRole('button', { name: /^Correcciones de / }).first().click();
    await mirar('las correcciones', mesero, ['alias']);
    await mesero.keyboard.press('Escape');
    await mesero.getByRole('button', { name: /^Cerrar la cuenta de / }).first().click();
    await mesero.getByRole('button', { name: /^Validar el pago de / }).click();
    await mirar('validar un pago', mesero, ['alias']);
    await mesero.keyboard.press('Escape');

    await mirar('la cuenta que cerró el personal, en el teléfono', comensal, ['persona', 'platillo', 'nota']);
    const { sesion_id: suSesion } = await sala.mesa(mesa.numero);
    const vecinoId = sql(`select id from miembro_sesion where sesion_id = '${suSesion}' order by unido_en desc limit 1`);
    await exigir('dejar una cuenta en la mesa', sala.http.pedir('POST', `/miembros/${vecinoId}/flotante`, { sesion_id: suSesion }));
    await mirar('la cuenta de otra persona que quedó en la mesa', comensal, ['aliasDeOtro', 'platillo']);

    await mesero.goto(`${origen}/staff/${SLUG}`);
    await mesero.getByRole('button', { name: 'Agotado', exact: true }).click();
    await mesero.getByLabel('Buscar platillo').fill('Mole <img');
    const agotar = mesero.getByRole('switch', { name: /^Mole </ });
    await agotar.click();
    await mirar('agotado', mesero, ['platillo', 'categoria', 'persona']);
    await agotar.click();

    console.log('3. El dueño');
    const delPanel = await contexto({ viewport: { width: 1100, height: 900 } });
    const duena = await delPanel.newPage();
    await duena.goto(`${origenPanel}/admin`);
    await duena.locator('#correo-acceso').fill(CORREO_DE_LA_DUENA);
    await duena.getByRole('button', { name: 'Enviar enlace' }).click();
    await duena.getByText('Te enviamos un enlace a').waitFor();
    await duena.goto(`${google.enlaces.at(-1)}?apiKey=${PROVEEDOR_FALSO.VITE_FIREBASE_API_KEY}&oobCode=uno&mode=signIn&lang=es`);
    await duena.getByRole('heading', { name: 'Menú', exact: true }).waitFor();
    /** El selector enseña el primero: se elige el de la semilla. */
    await duena.getByRole('button', { name: /▾|Casa|Dos/ }).first().click();
    await mirar('tus restaurantes', duena, ['restaurante', 'otroRestaurante']);
    await duena.getByRole('dialog').getByRole('button', { name: /^Casa / }).click();
    await mirar('el menú', duena, ['restaurante', 'categoria', 'platillo', 'categoriaDelPdf', 'platilloDelPdf']);
    await duena.getByRole('button', { name: /^Editar Mole </ }).click();
    await mirar('editar un platillo', duena, ['platillo', 'descripcion', 'alergeno', 'etiqueta']);
    {
      const contestados = (await admin('GET', `/restaurantes/${rid}/platillos?limit=100`)).filter((p) => p.no_lo_lleva.some((x) => x.alergeno === CALLADO && x.trozo === CALLADO)).map((p) => p.nombre);
      const escrito = await duena.evaluate((texto) => document.documentElement.innerHTML.includes(texto) || document.body.textContent.includes(texto), CALLADO);
      const deLaCarta = await comensal.evaluate(async (rutas) => (await Promise.all(rutas.map(async (ruta) => (await fetch(`/api/v1/p${ruta}`)).text()))).join(' '), [`/menu/${SLUG}`, `/platillos/${platillo.id}`]);
      // @ac AC-47.7
      comprobar(
        'lo que el dueño contestó «No lo lleva» vuelve tal cual al panel, no se pinta y no sale en la carta',
        contestados.length === 2 && !escrito && deLaCarta.includes('Mole <img') && !/no_lo_lleva|src=nl/.test(deLaCarta),
        `${contestados.length} platillos${escrito ? '; está escrito en la página del panel' : ''}`,
      );
    }
    await duena.keyboard.press('Escape');

    await duena.goto(`${origenPanel}/admin/personal`);
    await mirar('el personal y sus aparatos', duena, ['persona', 'aparato']);
    await duena.getByRole('button', { name: /^Editar a Eva </ }).click();
    await mirar('editar a una persona', duena, ['persona']);
    await duena.keyboard.press('Escape');
    await duena.getByRole('button', { name: /^Renombrar Barra </ }).click();
    await mirar('renombrar un aparato', duena, ['aparato']);
    await duena.goto(`${origenPanel}/admin/pedidos/mesa/${mesaId}`);
    await mirar('los pedidos: una mesa', duena, ['persona', ...loDeLaMesa]);
    await duena.goto(`${origenPanel}/admin/ajustes`);
    await mirar('los ajustes', duena, ['restaurante', 'direccion', 'telefono', 'correo', 'logo']);
    await duena.getByRole('button', { name: 'Conectar un iPhone' }).click();
    await mirar('la hoja para conectar un iPhone', duena, ['restaurante']);
    await duena.keyboard.press('Escape');
    await duena.getByRole('button', { name: /^Dar de baja / }).click();
    await mirar('la hoja de la baja', duena, ['restaurante']);

    await duena.evaluate(
      (progreso) => window.sessionStorage.setItem('carta.alta.progreso', JSON.stringify(progreso)),
      { paso: 'revisa', restaurante: { id: rid, nombre: TEXTOS.restaurante, slug: SLUG }, importacionId: importacion, menuCreado: false, mesas: [], equipo: [] },
    );
    await duena.goto(`${origenPanel}/admin/alta`);
    // Los alérgenos y las etiquetas no: esta pantalla los deja en minúsculas y guiones bajos (`normalizarClave`).
    await mirar('la carta leída de un PDF', duena, ['aviso', 'categoriaDelPdf', 'platilloDelPdf', 'descripcionDelPdf', 'varianteDelPdf']);

    // Liberar con consumo sin cobrar deja escrito quién lo hizo.
    await admin('PUT', `/restaurantes/${rid}/capitan-libera-con-cargos`, { activo: true });
    await exigir('servir', sala.http.pedir('POST', `/comandas/${sql('select id from comanda limit 1')}/servir`));
    await exigir('liberar', sala.http.pedir('POST', `/mesas/${mesaId}/liberar`, { sesion_id: suSesion, con_cargos: true }));
    await duena.goto(`${origenPanel}/admin/menu`);
    await mirar('las mesas liberadas sin cobrar', duena, ['persona']);

    await admin('PATCH', `/restaurantes/${rid}`, { email: 'caja@laceiba.example' });
    const correos = join(dirname(servidor.dist), 'correos');
    await esperarA(() => readdirSync(correos).length > 0);
    const pase = secreto(/\/admin\/correo#(\S+)/.exec(readFileSync(join(correos, readdirSync(correos).sort().at(-1)), 'utf8'))[1], 'pase');
    const delCorreo = await (await contexto()).newPage();
    await delCorreo.goto(`${origenPanel}/admin/correo#${pase}`);
    await mirar('el enlace de un correo', delCorreo, ['restaurante']);

    // «Usar este teléfono» (T-4.64): quien ya servía en el otro restaurante lee los dos nombres al preguntarle.
    const telefonoDelDueno = await (await contexto()).newPage();
    const abrirSuEnlace = async (id) => {
      const dado = new URL((await admin('POST', `/restaurantes/${id}/aparatos/pase`)).enlace);
      secreto(dado.hash.replace('#pase=', ''), 'enlace');
      await telefonoDelDueno.goto(`${origen}${dado.pathname}${dado.hash}`);
    };
    await abrirSuEnlace(otro.id);
    const siUsarlo = telefonoDelDueno.getByRole('button', { name: 'Sí, usarlo' });
    await siUsarlo.waitFor();
    await esperar(800); // la pregunta no contesta a un toque pegado
    await siUsarlo.click();
    await telefonoDelDueno.getByRole('heading', { name: '¿Quién eres?' }).waitFor();
    await telefonoDelDueno.goto('about:blank'); // con sólo el `#` distinto, la página no se volvería a cargar
    await abrirSuEnlace(rid);
    await mirar('¿usar este teléfono?', telefonoDelDueno, ['restaurante', 'otroRestaurante']);

    const conElToken = (ruta, cuerpo) =>
      pedir(`${origenPanel}/api/v1/admin${ruta}`, { metodo: 'POST', puerto: servidor.puerto, cabeceras: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}.ahora` }, cuerpo: JSON.stringify(cuerpo) });
    await exigir('dar de baja el otro restaurante', conElToken(`/restaurantes/${otro.id}/baja`, { nombre: TEXTOS.otroRestaurante }));
    await duena.reload();
    await duena.getByRole('button', { name: /^Casa / }).first().click();
    await duena.getByRole('dialog').getByRole('button', { name: /^Dos / }).click();
    await mirar('un restaurante dado de baja', duena, ['otroRestaurante']);

    console.log('4. Lo que no se guarda');
    const codigoMalo = TEXTOS.alias;
    const rechazos = {
      precio: () => servidor.admin('PATCH', `/platillos/${platillo.id}`, { precio: codigoMalo }),
      pase: () => conElToken('/correo/ver', { pase: codigoMalo }),
      enlace: () => sala.http.pedir('POST', '/aparatos/pase/mirar', { pase: codigoMalo, slug: SLUG }),
      codigo: () => servidor.admin('POST', `/restaurantes/${rid}/aparatos`, { codigo: 'ABCD-<b>', nombre: 'Otra' }),
      slug: () => sala.http.pedir('POST', '/aparatos/codigo', { slug: codigoMalo }),
      mesa: () => vecino.http.pedir('POST', '/mesa/ver', { codigo_mesa: codigoMalo }),
      cifras: () => vecino.http.pedir('POST', '/sesion/entrar', { codigo_mesa: mesa.codigo, cifras: '<b>1</b>' }),
      llave: () => vecino.http.pedir('POST', '/sesion/entrar', { llave: codigoMalo }),
      zona: () => servidor.admin('PATCH', `/restaurantes/${rid}`, { horario: { zona_horaria: codigoMalo } }),
      repetir: () => conElToken(`/restaurantes/${rid}/baja`, { nombre: codigoMalo }),
      suscripcion: () => conElToken(`/avisos/${rid}/telefonos`, { destino: codigoMalo, p256dh: codigoMalo, auth: codigoMalo }),
      acuse: () => conElToken('/avisos/acuse', { acuse: codigoMalo }),
      codigoDeAvisos: () => conElToken(`/avisos/${rid}/telefonos/codigo`, { codigo: codigoMalo }),
      numero: () => conElToken(`/avisos/${rid}/telefonos/${rid}/numero`, { numero: codigoMalo }),
    };
    for (const [clave, que] of Object.entries(NO_SE_GUARDA)) {
      const { estado } = await rechazos[clave]();
      const igual = CONTESTA_IGUAL[clave];
      comprobar(`${que}: ${igual ? 'la API contesta lo de siempre' : 'la API no lo acepta'} (${estado})`, igual ? estado === igual : estado >= 400 && estado < 500);
    }
    comprobar('un logo con otro esquema que https tampoco', (await servidor.admin('PATCH', `/restaurantes/${rid}`, { logo_url: 'javascript:z()' })).estado === 422);

    console.log('5. Todos los campos, y nada corrió');
    const delContrato = camposDelContrato();
    const sinClasificar = [...delContrato].flatMap(([ruta, campos]) => [...campos].filter((campo) => !CAMPOS[ruta]?.[campo]).map((campo) => `${ruta} ${campo}`));
    // @ac AC-43.16
    comprobar(`los ${[...delContrato.values()].reduce((n, c) => n + c.size, 0)} campos de texto del contrato están clasificados`, sinClasificar.length === 0, sinClasificar.join(' · '));
    const deMas = Object.entries(CAMPOS).flatMap(([ruta, campos]) => Object.keys(campos).filter((campo) => !delContrato.get(ruta)?.has(campo)).map((campo) => `${ruta} ${campo}`));
    comprobar('y no queda ninguno que el contrato ya no tenga', deMas.length === 0, deMas.join(' · '));
    const sinVer = [...new Set(Object.values(CAMPOS).flatMap((campos) => Object.values(campos)))].filter((texto) => typeof texto === 'string' && !vistos.has(texto));
    // @ac AC-43.16
    comprobar(`cada texto que se guarda se leyó en alguna de las ${pantallas} pantallas`, sinVer.length === 0, sinVer.join(', '));
    if (process.argv.includes('--tabla')) {
      console.log('\n| Texto | Entra por | Lo enseñan |\n|---|---|---|');
      for (const clave of Object.keys(TEXTOS).filter((c) => vistos.has(c))) {
        const entra = Object.entries(CAMPOS).flatMap(([ruta, campos]) => Object.entries(campos).filter(([, texto]) => texto === clave).map(([campo]) => `\`${ruta}\` · \`${campo}\``));
        console.log(`| ${clave} | ${entra.join('<br>') || 'igual que otro de esta tabla, de otra persona u otro restaurante'} | ${vistos.get(clave).join('; ')} |`);
      }
      console.log('');
    }
    await esperar(500);
    // @ac AC-43.16
    comprobar('nada se ejecutó', ejecuciones.length === 0, ejecuciones.join(', '));
    // @ac AC-43.16
    comprobar('y la política no detuvo ni avisó de nada', avisos.length === 0, [...new Set(avisos)].join(', '));
  } finally {
    await navegador?.close();
    await servidor?.detener();
    process.off('exit', limpiar);
    limpiar();
  }

  if (fallos.length) {
    console.log(`\n${fallos.length} comprobación(es) fallaron.`);
    process.exitCode = 1;
    return;
  }
  if (corridos === PASOS) console.log('\nTodo en verde.');
}

await main().catch((error) => {
  console.error(limpio(error?.stack ?? error).split('\n').slice(0, 12).join('\n'));
  process.exitCode = 1;
});
resumirMotor(corridos, PASOS);
