/**
 * Los textos legales en el panel, en un navegador de verdad (T-4.117; AC-49.16 a .20).
 *
 * - `altaConTextos` (en `verificar-panel.mjs`): crear un restaurante con los textos publicados, apagados y caídos, contra
 *   la base; y la franja, que se va también de la otra pestaña.
 * - `nadaSeMueve` (en `verificar-textos.mjs`, en los dos motores: Safari no ancla el desplazamiento): lo que llega tarde no
 *   mueve lo que la persona iba a tocar, y si lo mueve, ese toque no cuenta.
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
const salir = (dialogo) => void dialogo.accept();

/** El alta, desde cero. */
async function abrirAlta(pagina, panel) {
  await pagina.goto(`${panel}/health`);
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
  const abajo = pagina.getByRole('button', { name: /^Dar de baja/ }).last();
  const antes = await altura(abajo);
  soltar();
  await franja.waitFor();
  const despues = await altura(abajo);
  // @ac AC-49.19
  comprobar('la franja: llega fuera de la vista y lo que se leía no se mueve', Math.abs(despues - antes) <= 1, `de ${antes} a ${despues} px`);
  await pagina.unroute(AVISOS);

  // ── La franja llega a la vista: el toque que ya venía no cuenta ──
  await enAjustes();
  const tocados = () => pagina.evaluate(() => window.__tocados);
  await pagina.evaluate(() => {
    window.__tocados = 0;
    document.querySelector('main').addEventListener('click', () => (window.__tocados += 1));
  });
  const primero = pagina.locator('main input').first();
  const sitio = await primero.boundingBox();
  soltar();
  await franja.waitFor();
  await pagina.mouse.click(sitio.x + sitio.width / 2, sitio.y + sitio.height / 2);
  const enSeguida = await tocados();
  await esperar(QUIETO_MS);
  await primero.click();
  // @ac AC-49.19
  comprobar('la franja: llega a la vista, el toque que ya venía no toca otra cosa y el siguiente sí', enSeguida === 0 && (await tocados()) === 1, `${enSeguida} y ${await tocados()}`);
  await pagina.unroute(AVISOS);
  pagina.off('dialog', salir);
}
