/**
 * Los textos legales en el panel, en un navegador de verdad (T-4.117; AC-49.16 a .20).
 *
 * - `altaConTextos` (en `verificar-panel.mjs`): crear un restaurante con los textos publicados, apagados y caídos, contra
 *   la base; y la franja, que se va también de la otra pestaña.
 * - `nadaSeMueve` (en `verificar-textos.mjs`, en los dos motores: Safari no ancla el desplazamiento): lo que llega tarde no
 *   mueve lo que la persona iba a tocar, y si lo mueve, ese toque no cuenta; y el renglón de Pedidos.
 * - `dosAvisos` (en `verificar-letra.mjs`): la franja más larga, con dos cosas que decir.
 */
import { esperar, esperarA, pedir } from './comun.mjs';

/** Lo que tarda en atender un toque lo que acaba de cambiar (600 ms), con margen. */
const QUIETO_MS = 800;
const ACEPTO = 'Acepto y sigo';
const TEXTOS = '**/api/v1/admin/textos';
const AVISOS = '**/api/v1/admin/restaurantes/*/avisos-legales';

/** La dueña acepta la versión de hoy sin pasar por el panel. */
export async function aceptarPorLaApi({ origenPanel, puerto, token, admin }, rid) {
  const { datos } = await admin('GET', '/textos');
  const r = await pedir(`${origenPanel}/api/v1/admin/restaurantes/${rid}/aceptacion`, {
    metodo: 'POST',
    puerto,
    cabeceras: { Authorization: `Bearer ${token}`, 'X-Carta-Acepto': `terminos/${datos.version_terminos}` },
  });
  if (r.estado !== 200) throw new Error(`No se pudieron aceptar los términos (HTTP ${r.estado}).`);
}

const parrafo = (...trozos) => ({ tipo: 'parrafo', trozos: trozos.map((t) => ({ negrita: false, enlace: null, ...(typeof t === 'string' ? { texto: t } : t) })) });
/** Frases inventadas, tan largas como las de verdad y con sus enlaces. */
export const dosAvisos = {
  en_revision: true,
  avisos: [
    {
      tipo: 'nuevos_piden_aceptarse',
      clave: 'terminos/2',
      acepta: 2,
      pagina: '/terminos/restaurantes/2',
      pagina_aceptada: '/terminos/restaurantes/1',
      bloques: [
        parrafo('Texto de prueba: esto cambió el 1 de diciembre de 2026 para La Ceiba de Coyoacán. ', { texto: 'Una cosa importante', negrita: true }, ' es distinta de la que decía antes, y aquí se explica con un renglón o dos.'),
        parrafo('Texto de prueba: lo de antes está en ', { texto: 'los términos del servicio', enlace: '/terminos#restaurantes' }, ', y lo demás en el ', { texto: 'aviso de privacidad', enlace: '/privacidad' }, '. Nada se detiene.'),
      ],
    },
    {
      tipo: 'cambia_un_proveedor',
      clave: '0123456789abcdef',
      acepta: null,
      pagina: '/privacidad/personal/2',
      pagina_aceptada: null,
      bloques: [parrafo('Texto de prueba: el 28 de enero de 2027 cambia algo de lo que usa Carta por dentro, y éste es el renglón que dice qué es lo que cambia y por qué.')],
    },
  ],
};

const sigue = (pagina) => pagina.getByRole('button', { name: /^(Continuar|Acepto y sigo)$/ });
const altura = async (elemento) => Math.round((await elemento.boundingBox()).y);

/** El alta avisa antes de salir de ella; aquí se sale. */
export const salir = (dialogo) => void dialogo.accept();

/**
 * El alta, desde cero. Se pasa por el menú y no por `/health`: WebKit pinta un documento de texto con un `style` suyo, y la
 * política avisa. Se espera su título, no la barra: con su trozo todavía bajando, irse lo cancela, el panel lo toma por un
 * despliegue y se recarga (`recarga.ts`), y esa recarga interrumpe el salto al alta.
 */
export async function abrirAlta(pagina, panel) {
  await pagina.goto(`${panel}/admin/menu`);
  await pagina.getByRole('heading', { level: 1 }).waitFor();
  await pagina.evaluate(() => sessionStorage.removeItem('carta.alta.progreso'));
  await pagina.goto(`${panel}/admin/alta`);
  await pagina.getByLabel('Nombre del restaurante').waitFor();
}

export async function altaConTextos({ contexto, pagina, panel, sql, publicar, comprobar }) {
  /** Las aceptaciones de un restaurante, o `null` si no se creó. */
  const aceptaciones = (nombre) => {
    const n = sql(`select count(a.restaurante_id) from restaurante r left join aceptacion_terminos a on a.restaurante_id = r.id where r.nombre = '${nombre}' group by r.id`);
    return n === '' ? null : Number(n);
  };
  const seCreo = (nombre) => esperarA(() => pagina.getByRole('heading', { name: 'Sube tu carta' }).isVisible().then((si) => si && aceptaciones(nombre) !== null));
  const escribir = (nombre) => pagina.getByLabel('Nombre del restaurante').fill(nombre);

  pagina.on('dialog', salir);
  // Aquí se cambia de versión en segundos, y el navegador guarda la respuesta 5 minutos: con una ruta puesta no la guarda.
  await contexto.route(TEXTOS, (r) => r.continue());
  publicar('textos');
  await abrirAlta(pagina, panel);
  await pagina.getByRole('button', { name: ACEPTO }).waitFor();
  const enlaces = await pagina.locator('form a[target="_blank"]').evaluateAll((as) => as.map((a) => a.getAttribute('href')));
  // @ac AC-49.17
  comprobar('el alta, textos publicados: junto al botón, los términos y el aviso, en otra pestaña', enlaces.some((e) => e.startsWith('/terminos')) && enlaces.includes('/privacidad'), enlaces.join(' '));
  const mudos = await pagina.locator('form p a[target="_blank"]').evaluateAll((as) => {
    const mal = [];
    for (const a of as) {
      a.scrollIntoView({ block: 'center', behavior: 'instant' });
      for (const c of a.getClientRects()) {
        for (const x of [0.1, 0.5, 0.9]) for (const y of [0.15, 0.5, 0.85]) if (document.elementFromPoint(c.x + c.width * x, c.y + c.height * y)?.closest('a') !== a) mal.push(a.textContent);
      }
    }
    return mal;
  });
  // @ac AC-49.17
  comprobar('y cada enlace responde en todo su texto: ninguno queda debajo del área del otro', mudos.length === 0, mudos.join(' '));
  await escribir('Con Textos');
  await esperar(QUIETO_MS);
  for (const campo of await pagina.locator('form input').all()) await campo.press('Enter');
  await esperar(500);
  // @ac AC-49.17
  comprobar('Intro en cualquier campo no crea ni acepta nada', aceptaciones('Con Textos') === null);
  await sigue(pagina).dblclick();
  // @ac AC-49.17
  comprobar('un doble toque en «Acepto y sigo» crea uno solo y lo acepta', (await seCreo('Con Textos')) && aceptaciones('Con Textos') === 1);

  for (const [caso, preparar] of [
    ['apagados', () => publicar('hoy')],
    ['caídos', () => pagina.route(TEXTOS, (r) => r.fulfill({ status: 503, body: '' }))],
    ['que no contestan', () => pagina.route(TEXTOS, () => {})],
  ]) {
    publicar('textos');
    await preparar();
    await abrirAlta(pagina, panel);
    const nombre = `Con Textos ${caso}`;
    await escribir(nombre);
    const dice = await sigue(pagina).innerText();
    await pagina.getByLabel('Nombre del restaurante').press('Enter');
    // @ac AC-49.18
    comprobar(`el alta, textos ${caso}: «Continuar» crea como siempre y no acepta nada`, (await seCreo(nombre)) && dice === 'Continuar' && aceptaciones(nombre) === 0, dice);
    await pagina.unroute(TEXTOS);
  }

  // La franja, en dos pestañas del mismo dueño.
  publicar('textos');
  const rid = sql(`select id from restaurante where nombre = 'Con Textos apagados'`);
  await pagina.goto(`${panel}/health`);
  await pagina.evaluate((id) => (sessionStorage.removeItem('carta.alta.progreso'), localStorage.setItem('carta.admin.restaurante', id)), rid);
  const otra = await contexto.newPage();
  const franja = (p) => p.getByRole('region', { name: 'Términos por aceptar' });
  for (const p of [otra, pagina]) {
    await p.goto(`${panel}/admin/ajustes`);
    await franja(p).waitFor();
  }
  // Los del alta, los de la franja y los del pie: cada uno abre una página, y su parte si la nombra.
  const aqui = await pagina.locator('a[target="_blank"][href^="/"]').evaluateAll((as) => as.map((a) => a.getAttribute('href')));
  const sinPagina = [];
  const hoja = await contexto.newPage();
  for (const ruta of new Set([...enlaces, ...aqui])) {
    const estado = (await hoja.goto(`${panel}${ruta}`))?.status();
    const parte = ruta.split('#')[1];
    if (estado !== 200 || !(await hoja.locator('h1').count()) || (parte && !(await hoja.locator(`[id="${parte}"]`).count()))) sinPagina.push(`${ruta} (${estado})`);
  }
  await hoja.close();
  // @ac AC-49.4
  comprobar('todo enlace del panel a un texto legal abre su página', ['/privacidad', '/terminos#restaurantes', '/acerca', '/derechos-de-autor'].every((r) => aqui.includes(r)) && sinPagina.length === 0, sinPagina.join(' ') || aqui.join(' '));
  await esperar(QUIETO_MS);
  await franja(pagina).getByRole('button', { name: 'Acepto' }).dblclick();
  await pagina.getByText('los términos ya constan como aceptados').waitFor();
  // @ac AC-49.19
  comprobar('la franja: «Acepto» queda guardado una vez, para ese restaurante', aceptaciones('Con Textos apagados') === 1 && (await franja(pagina).count()) === 0);
  await otra.bringToFront();
  await otra.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  // @ac AC-49.19
  comprobar('y se va de la otra pestaña en su siguiente lectura', await esperarA(async () => (await franja(otra).count()) === 0, { plazo: 5_000 }));
  await otra.close();
  pagina.off('dialog', salir);
}

/** `textos` y `avisos` son lo que contesta la API con los textos publicados: aquí llegan cuando se dice. */
export async function nadaSeMueve({ pagina, panel, textos, avisos, comprobar }) {
  const retener = async (direccion, json) => {
    let soltar;
    const cuando = new Promise((r) => (soltar = r));
    await pagina.route(direccion, async (r) => {
      await cuando;
      await r.fulfill({ json }).catch(() => {});
    });
    return soltar;
  };

  pagina.on('dialog', salir);
  // ── El alta: llegan con el botón a la vista ──
  let soltar = await retener(TEXTOS, textos);
  await abrirAlta(pagina, panel);
  await sigue(pagina).scrollIntoViewIfNeeded();
  const boton = await altura(sigue(pagina));
  soltar();
  await pagina.getByRole('button', { name: ACEPTO }).waitFor();
  const luego = await altura(sigue(pagina));
  // @ac AC-49.18
  comprobar('el alta: los textos llegan y el botón se queda donde estaba', Math.abs(luego - boton) <= 1, `de ${boton} a ${luego} px`);
  await pagina.unroute(TEXTOS);

  // ── La franja llega arriba, con la página a medio leer ──
  const enAjustes = async () => {
    soltar = await retener(AVISOS, avisos);
    await pagina.goto(`${panel}/admin/ajustes`);
    await pagina.getByRole('button', { name: /^Dar de baja/ }).last().waitFor();
    await esperar(500); // lo que llega tarde a Ajustes (el horario, los avisos) ya está
  };
  const franja = pagina.locator('[data-franja-legal] section').first();
  await enAjustes();
  await pagina.evaluate(() => scrollTo(0, 500));
  await pagina.evaluate(() => {
    // Sólo lo que va después de la franja: lo de antes sube con la página, y es lo que debe pasar.
    const lugar = document.querySelector('[data-franja-legal]');
    const debajo = (n) => !lugar.contains(n) && lugar.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING;
    const bloques = [...document.querySelectorAll('main h2, main h3, main label, main button')].filter((n) => debajo(n) && n.getClientRects().length);
    const donde = () => bloques.map((n) => n.getBoundingClientRect().top);
    const antes = donde();
    window.__corridos = () =>
      donde().map((y, i) => ({ que: bloques[i].textContent.slice(0, 30), aLaVista: antes[i] >= 0 && antes[i] < innerHeight, px: Math.round((y - antes[i]) * 10) / 10 }));
  });
  soltar();
  await franja.waitFor();
  const corridos = await pagina.evaluate(() => window.__corridos());
  const seMovieron = corridos.filter((c) => Math.abs(c.px) >= 1);
  const alto = await franja.evaluate((n) => n.getBoundingClientRect().height);
  // @ac AC-49.19
  comprobar(
    'la franja: llega fuera de la vista y lo que se leía no se mueve',
    corridos.some((c) => c.aLaVista) && seMovieron.length === 0,
    `la franja mide ${alto.toFixed(1)} px; ${seMovieron.length} de ${corridos.length} se corrieron: ${seMovieron.slice(0, 3).map((c) => `«${c.que}» ${c.px} px${c.aLaVista ? ', a la vista' : ''}`).join('; ')}`,
  );
  await pagina.unroute(AVISOS);

  // ── La franja llega a la vista: el toque que ya venía no cuenta ──
  await enAjustes();
  const tocados = () => pagina.evaluate(() => window.__tocados);
  /** Desde cero. `main` es el mismo en todas las secciones: se escucha una sola vez. */
  const contarToques = () =>
    pagina.evaluate(() => {
      if (window.__tocados === undefined) document.querySelector('main').addEventListener('click', () => (window.__tocados += 1));
      window.__tocados = 0;
    });
  await contarToques();
  const primero = pagina.locator('main input').first();
  const sitio = await primero.boundingBox();
  // Uno cae donde ahora está la franja y otro, 150 px más abajo, en lo que ella corrió: cada uno tiene su guarda.
  const x = sitio.x + sitio.width / 2;
  const enLaFranja = sitio.y + sitio.height / 2;
  const debajo = enLaFranja + 150;
  soltar();
  await franja.waitFor();
  await pagina.mouse.click(x, debajo);
  await pagina.mouse.click(x, enLaFranja);
  const enSeguida = await tocados();
  const dondeCayeron = await pagina.evaluate((puntos) => puntos.map((p) => Boolean(document.elementFromPoint(...p)?.closest('[data-franja-legal]'))).join(), [[x, debajo], [x, enLaFranja]]);
  await esperar(QUIETO_MS);
  await primero.click();
  // @ac AC-49.19
  comprobar(
    'la franja: llega a la vista, los toques que ya venían (en ella y debajo) no tocan otra cosa y el siguiente sí',
    enSeguida === 0 && dondeCayeron === 'false,true' && (await tocados()) === 1,
    `${enSeguida} y ${await tocados()}; ${dondeCayeron}`,
  );

  // ── En Pedidos, un renglón ──
  const aceptadas = [];
  const alPedir = (r) => r.method() === 'POST' && r.url().endsWith('/aceptacion') && aceptadas.push(r.url());
  pagina.on('request', alPedir);
  const irA = (seccion) => pagina.getByRole('navigation', { name: 'Secciones del panel' }).getByRole('link', { name: seccion }).click();
  const caja = pagina.locator('[data-franja-legal]');
  const mesa = pagina.getByRole('button', { name: /^Mesa \d+/ }).first();
  await irA('Pedidos');
  await mesa.waitFor();
  const alEntrar = await caja.boundingBox();
  const dice = await caja.innerText();
  // @ac AC-49.19
  comprobar('en Pedidos: la franja es un renglón que dice qué falta, sin nada que aceptar', alEntrar.height <= 60 && /^Términos por aceptar\s+Ver$/.test(dice), `${alEntrar.height} px: ${dice}`);
  await esperar(QUIETO_MS);
  await pagina.getByRole('button', { name: 'Ver', exact: true }).dblclick();
  await esperar(QUIETO_MS);
  const ocultar = pagina.getByRole('button', { name: 'Ocultar', exact: true });
  // @ac AC-49.19
  comprobar('en Pedidos: un doble toque en «Ver» la abre entera, y ni la cierra ni acepta', (await franja.isVisible()) && (await ocultar.getAttribute('aria-expanded')) === 'true' && aceptadas.length === 0, aceptadas.join());
  await ocultar.click();
  await contarToques();
  const yaArriba = await mesa.boundingBox();
  const enLaMesa = [yaArriba.x + yaArriba.width / 2, yaArriba.y + yaArriba.height / 2];
  await pagina.mouse.click(...enLaMesa);
  const alCerrar = await tocados();
  const cayoEnElla = await pagina.evaluate((p) => /^Mesa \d/.test(document.elementFromPoint(...p)?.closest('button')?.ariaLabel ?? ''), enLaMesa);
  await esperar(QUIETO_MS);
  await mesa.click();
  // @ac AC-49.19
  comprobar('en Pedidos: al cerrarla, lo de abajo no atiende el toque que ya venía y sí el siguiente', cayoEnElla && alCerrar === 0 && (await tocados()) === 1, `${cayoEnElla}, ${alCerrar} y ${await tocados()}`);
  // Cambia de tamaño al cambiar de sección: eso no puede costarle un toque a quien va a atender.
  await irA('Mesas');
  await pagina.getByRole('button', { name: 'Agregar mesas' }).first().waitFor();
  await irA('Pedidos');
  await mesa.click();
  // @ac AC-49.19
  comprobar('en Pedidos: al llegar de otra sección, el primer toque abre la mesa', await esperarA(async () => /\/admin\/pedidos\/mesa\//.test(pagina.url()), { plazo: 3_000 }), pagina.url());
  pagina.off('request', alPedir);
  await pagina.unroute(AVISOS);
  pagina.off('dialog', salir);
}
