#!/usr/bin/env node
/**
 * Cruce 1b. El teléfono del comensal con una versión y el servidor con la otra, en Chromium y detrás de un frente HTTPS.
 *
 *   sh preparar.sh frontend            # los dos builds
 *   node c1_navegador.mjs abierta      # la pestaña de v0.2.0 abierta en la mesa cuando llega v0.3.0
 *   node c1_navegador.mjs lenta        # el service worker de v0.2.0 con el HTML lento, ya con v0.3.0
 *   node c1_navegador.mjs lentisima    # lo mismo con toda la red lenta
 *   node c1_navegador.mjs llave        # el QR de un compañero, con ese mismo worker: red rápida y HTML lento
 *   node c1_navegador.mjs atras        # el JS de hoy contra el servidor de v0.2.0 (el Rollback)
 *   node c1_navegador.mjs panel        # el panel de hoy, abierto, contra el servidor de v0.2.0 (el Rollback)
 *
 * Usa las piezas de `frontend/scripts` (frente, servidor con la semilla, personal). Imprime lo que se lee en la pantalla en
 * cada paso (`▸`) y las peticiones que hizo; es lo que cita el informe.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const AQUI = dirname(fileURLToPath(import.meta.url));
const RAIZ = join(AQUI, '..', '..', '..', '..');
const TRABAJO = process.env.CRUCE_TRABAJO ?? '/tmp/carta-t473';
const { abrirNavegador, esperar, esperarA, limpio, PersonalDeGuion, prepararServidor, unirseEnPantalla } = await import(join(RAIZ, 'frontend/scripts/comun.mjs'));
const { abrirFrente, CORREO_DE_LA_DUENA, POLITICA_DE_ACCESO, PROVEEDOR_FALSO, tokenDeDuena } = await import(join(RAIZ, 'frontend/scripts/frente.mjs'));

const parte = process.argv[2];
const token = tokenDeDuena();
const frente = await abrirFrente({ token, uid: 'duena' });
const servidor = await prepararServidor({
  dist: join(TRABAJO, 'hoy', 'dist'),
  token,
  entorno: { DOMINIO: new URL(frente.carta).host, DOMINIO_PANEL: new URL(frente.panel).host, ...POLITICA_DE_ACCESO },
});
const antes = await servidor.arrancarOtra({ arbol: join(TRABAJO, 'v020'), dist: join(TRABAJO, 'v020', 'frontend', 'dist'), nombre: 'antes' });
const puertos = { antes: antes.puerto, hoy: servidor.puerto };
const publicar = (v) => {
  frente.estado.destino = puertos[v];
  frente.cortarLoAbierto();
  decir(`— desde aquí contesta ${v === 'antes' ? 'v0.2.0' : 'v0.3.0'}`);
};
const navegador = await abrirNavegador(frente.opciones);
const mesas = servidor.mesas();
const direccion = (mesa) => `${frente.carta}/m/${encodeURIComponent(mesa.codigo)}`;

function decir(texto) {
  console.log(limpio(texto));
}
const contexto = async () => {
  const c = await navegador.newContext({ locale: 'es-MX', viewport: { width: 390, height: 844 } });
  c.setDefaultTimeout(12_000);
  return c;
};
/** Lo que se lee en la pantalla, en una línea. */
async function leer(pagina, que) {
  const t = await pagina.evaluate(() => {
    const alerta = [...document.querySelectorAll('[role=alert],[role=status],dialog,[role=dialog]')].map((e) => e.innerText).join(' ¦ ');
    return { titulo: document.querySelector('h1')?.innerText ?? '(sin h1)', cuerpo: document.body.innerText, alerta };
  });
  const corto = (s, n) => s.replace(/\s+/g, ' ').trim().slice(0, n);
  decir(`▸ ${que}: h1 «${corto(t.titulo, 80)}» · avisos «${corto(t.alerta, 260)}» · «${corto(t.cuerpo, 200)}»`);
  return `${t.titulo}\n${t.cuerpo}`;
}
/** Las peticiones a la API desde la última vez, sin códigos ni ids. */
function peticiones() {
  const hechas = frente.peticiones.splice(0).filter((p) => p.url.startsWith('/api/'));
  const cuenta = new Map();
  for (const p of hechas) {
    const ruta = `${p.metodo} ${p.url.split('?')[0].replace('/api/v1', '').replace(/[0-9a-f-]{36}/g, '{id}')} ${p.estado ?? 'cortada'}`;
    cuenta.set(ruta, (cuenta.get(ruta) ?? 0) + 1);
  }
  decir(`  pidió: ${[...cuenta].map(([r, n]) => `${r}${n > 1 ? ` ×${n}` : ''}`).join(', ') || 'nada'}`);
}
const boton = (pagina, nombre) => pagina.getByRole('button', { name: nombre }).first();
/** Toca un platillo del menú y lo agrega; deja la pantalla otra vez en el menú. `alTocar` lee lo que salió antes de volver. */
async function agregarPlatillo(pagina, n = 0, alTocar = async () => {}) {
  await pagina.locator('[data-platillo][aria-label^="Ver "]').nth(n).click();
  await boton(pagina, /^Agregar a mi orden/).click();
  await esperar(800);
  await alTocar();
  if (/\/platillo\//.test(pagina.url())) await pagina.goBack();
  await esperar(300);
}
const abrirOrden = async (pagina) => {
  await pagina.getByRole('button', { name: /orden/i }).last().click();
  await esperar(500);
};
const intentar = async (que, hacer) => {
  try {
    await hacer();
    return true;
  } catch (error) {
    decir(`  (no se pudo ${que}: ${String(error.message).split('\n')[0]})`);
    return false;
  }
};
const enLaBase = (mesa) =>
  decir(
    `  en la base: ${servidor.sql(`select s.estado || ', ' || (select string_agg(m.estado::text, '+' order by m.unido_en) from miembro_sesion m where m.sesion_id = s.id) || ', comandas ' || coalesce((select string_agg(c.estado::text, '+' order by c.secuencia) from comanda c where c.sesion_id = s.id), 'ninguna') from sesion_grupal s join mesa x on x.id = s.mesa_id where x.numero = ${mesa.numero} order by s.inicio desc limit 1`)}`,
  );

/** Un teléfono que ayer cenó en esa mesa con v0.2.0: le queda su service worker. El reloj cerró la mesa y su cookie de 6 h venció. */
async function telefonoDeAyer(mesa) {
  const c = await contexto();
  const ayer = await c.newPage();
  await ayer.goto(direccion(mesa));
  await ayer.getByRole('heading', { name: /^Estás en la mesa/ }).waitFor();
  await ayer.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await esperar(1500);
  await ayer.close();
  servidor.sql(`update sesion_grupal set estado = 'cerrada', fin = now() where mesa_id = (select id from mesa where codigo_publico = '${mesa.codigo}') and estado in ('activa', 'lista_para_enviar')`);
  await c.clearCookies();
  return c;
}

async function conRedLenta(nombre, poner) {
  publicar('antes');
  const mesa = mesas[3];
  const c = await telefonoDeAyer(mesa);
  publicar('hoy');
  poner();
  frente.peticiones.length = 0;
  for (const visita of ['primera', 'segunda']) {
    const p = await c.newPage();
    const inicio = Date.now();
    await p.goto(direccion(mesa));
    const listo = () => p.evaluate(() => Boolean(document.querySelector('h1')) && !document.querySelector('[aria-busy=true]') && !/Cargando|Preparando|Abriendo/i.test(document.body.innerText));
    await esperarA(listo, { plazo: 25_000 });
    await leer(p, `con ${nombre}, ${visita} visita tras el despliegue (${((Date.now() - inicio) / 1000).toFixed(1)} s)`);
    decir(`  guiones: ${await p.evaluate(() => [...document.scripts].map((g) => g.src.split('/').pop()).join(' '))}`);
    peticiones();
    if (visita === 'primera' && (await p.getByRole('button', { name: 'Reintentar' }).count())) {
      await boton(p, 'Reintentar').click();
      await esperar(5500);
      await leer(p, 'toca «Reintentar»');
      peticiones();
      await p.reload();
      await esperarA(listo, { plazo: 25_000 });
      await leer(p, 'y recarga la página');
      peticiones();
    }
    await p.close();
    await esperar(12_000); // el worker nuevo termina de bajar y toma el lugar del viejo, ya sin pestañas
  }
  await c.close();
}

const PARTES = {
  async abierta() {
    publicar('antes');
    const mesa = mesas[2];
    const [ana, beto] = [await (await contexto()).newPage(), await (await contexto()).newPage()];
    for (const p of [ana, beto]) {
      await p.goto(direccion(mesa));
      await p.getByRole('heading', { name: /^Estás en la mesa/ }).waitFor();
      await p.waitForLoadState('networkidle').catch(() => {});
      await boton(p, 'Ver el menú').click();
    }
    await agregarPlatillo(ana);
    await leer(ana, 'Ana, sentada con v0.2.0, ya agregó un platillo');
    peticiones();

    publicar('hoy');
    await esperar(4000);
    await leer(ana, 'Ana, 4 s después del cambio, sin tocar nada');
    peticiones();
    await agregarPlatillo(ana, 1);
    await agregarPlatillo(beto, 2);
    await abrirOrden(ana);
    await leer(ana, 'Ana agrega otro y abre su orden, con v0.3.0 detrás');
    await boton(ana, 'Confirmar mi orden').click();
    await abrirOrden(beto);
    await boton(beto, 'Confirmar mi orden').click();
    await esperar(1500);
    await leer(ana, 'Los dos confirmaron');
    peticiones();
    enLaBase(mesa);

    const marisol = await PersonalDeGuion.entrar(servidor);
    const op = async (metodo, ruta, cuerpo) => {
      const r = await marisol.http.pedir(metodo, ruta, cuerpo);
      if (r.estado >= 400) decir(`  personal ${metodo} ${ruta.replace(/[0-9a-f-]{36}/g, '{id}')}: ${r.estado} ${r.datos?.error?.codigo}`);
      return r.datos;
    };
    const { comandas } = await op('GET', '/comandas');
    const mia = comandas.find((c) => c.mesa_numero === mesa.numero || c.mesa?.numero === mesa.numero) ?? comandas.at(-1);
    await op('POST', `/comandas/${mia.id}/atender`);
    await esperar(1200);
    await leer(ana, 'El mesero la atiende en su teléfono');
    await op('POST', `/comandas/${mia.id}/servir`);
    await esperar(1200);
    await leer(ana, 'Y la marca servida');
    const enPiso = await marisol.mesa(mesa.numero);
    const sesion_id = enPiso.sesion_id;
    await op('POST', `/mesas/${enPiso.id}/cuentas/cerrar`, { sesion_id });
    await esperar(1200);
    peticiones();
    await leer(ana, 'El mesero cierra las cuentas de la mesa');
    await ana.keyboard.press('Escape');
    await esperar(500);
    await intentar('agregar un platillo con la cuenta cerrada', () => agregarPlatillo(ana, 3, () => leer(ana, 'Ana intenta pedir algo más')));
    await leer(ana, 'y vuelve al menú');
    const detalle = await op('GET', `/mesas/${enPiso.id}`);
    for (const m of detalle.miembros ?? detalle.sesion?.miembros ?? []) {
      await op('POST', `/miembros/${m.id}/pago/validar`, { sesion_id, total_visto_centavos: m.cuenta?.total_a_cobrar_centavos });
    }
    enLaBase(mesa);
    await op('POST', `/mesas/${enPiso.id}/limpia`, { sesion_id });
    await esperar(1500);
    enLaBase(mesa);
    await leer(ana, 'La mesa queda pagada y limpia');
    peticiones();
    if (await intentar('tocar «Abrir la mesa de nuevo»', () => boton(ana, 'Abrir la mesa de nuevo').click())) {
      await esperar(1500);
      await leer(ana, 'Ana toca «Abrir la mesa de nuevo» en su pestaña vieja');
      peticiones();
      await intentar('tocar «Reintentar»', () => boton(ana, 'Reintentar').click());
      await esperar(1500);
      await leer(ana, 'y «Reintentar»');
      peticiones();
    }
    await ana.reload();
    await esperar(2500);
    await leer(ana, 'Ana recarga la página');
    peticiones();
  },

  lenta: () => conRedLenta('el HTML a 4.5 s', () => (frente.estado.retrasoDeDocumentos = 4500)),
  lentisima: () => conRedLenta('toda la red a 4.5 s', () => (frente.estado.retraso = 4500)),

  async llave() {
    publicar('antes');
    const telefonos = { 'la red rápida': await telefonoDeAyer(mesas[3]), 'el HTML a 4.5 s': await telefonoDeAyer(mesas[4]) };
    publicar('hoy');
    const marisol = await PersonalDeGuion.entrar(servidor);
    const ana = await (await contexto()).newPage();
    await ana.goto(direccion(mesas[5]));
    await unirseEnPantalla(ana, (await marisol.darEntrada(mesas[5].numero)).cifras);
    // Lo que enseña el teléfono de Ana al tocar «Agregar a alguien»: el QR es este enlace, y vale mientras nadie se una.
    const r = await ana.evaluate(async () => {
      const d = await fetch('/api/v1/p/mesa/agregar', { method: 'POST' });
      return { estado: d.status, fecha: d.headers.get('date'), ...(await d.json()) };
    });
    decir(`— Ana enseña el QR de su mesa: ${r.estado}, vence en ${Math.round((new Date(r.vence_en) - new Date(r.fecha)) / 1000)} s`);
    for (const [red, c] of Object.entries(telefonos)) {
      const p = await c.newPage();
      frente.peticiones.length = 0;
      frente.estado.retrasoDeDocumentos = red === 'la red rápida' ? 0 : 4500;
      await p.goto(`${frente.carta}/m/llave${new URL(r.enlace).hash}`);
      await esperar(4000);
      await leer(p, `Beto lo abre con ${red}`);
      peticiones();
      const cdp = await c.newCDPSession(p);
      const { entries } = await cdp.send('Page.getNavigationHistory');
      decir(`  el secreto: ${new URL(p.url()).hash ? 'sigue' : 'ya no está'} en la barra, y en ${entries.filter((e) => /#./.test(e.url)).length} de ${entries.length} entradas del historial de la pestaña`);
      if (red !== 'la red rápida') {
        await p.close();
        await esperar(12_000);
        const otra = await c.newPage();
        await otra.goto(`${frente.carta}/m/llave${new URL(r.enlace).hash}`);
        await esperar(4000);
        await leer(otra, 'Cierra la pestaña y lo escanea otra vez, con la red igual de lenta');
        peticiones();
        decir(`  el secreto: ${new URL(otra.url()).hash ? 'sigue' : 'ya no está'} en la barra`);
      }
      frente.estado.retrasoDeDocumentos = 0;
    }
  },

  async atras() {
    publicar('hoy');
    const [libre, ocupada] = [mesas[5], mesas[6]];
    const marisol = await PersonalDeGuion.entrar(servidor);
    const cMira = await contexto();
    const mira = await cMira.newPage();
    await mira.goto(direccion(libre));
    await mira.getByRole('button', { name: /^Unirme a la mesa/ }).waitFor();
    await mira.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    const cAna = await contexto();
    const ana = await cAna.newPage();
    await ana.goto(direccion(ocupada));
    const { cifras } = await marisol.darEntrada(ocupada.numero);
    await unirseEnPantalla(ana, cifras);
    await agregarPlatillo(ana);
    await leer(ana, 'Ana, sentada con v0.3.0, ya agregó un platillo');
    enLaBase(ocupada);
    peticiones();

    publicar('antes');
    await esperar(5000);
    await leer(ana, 'Ana, 5 s después del Rollback, sin tocar nada');
    peticiones();
    await intentar('agregar un platillo', () => agregarPlatillo(ana, 1));
    await leer(ana, 'Ana agrega otro platillo contra v0.2.0');
    await intentar('abrir la orden', () => abrirOrden(ana));
    await intentar('confirmar', () => boton(ana, 'Confirmar mi orden').click());
    await esperar(1500);
    await leer(ana, 'y confirma');
    peticiones();
    enLaBase(ocupada);
    await intentar('cerrar su cuenta', async () => {
      await boton(ana, /Cerrar mi cuenta|Pedir la cuenta|cuenta/i).click();
      await esperar(1500);
    });
    await leer(ana, 'Ana abre su cuenta');
    peticiones();

    await leer(mira, 'Quien sólo miraba el menú, sin tocar nada');
    await boton(mira, /^Unirme a la mesa/).click();
    await intentar('escribir seis cifras', async () => {
      await mira.getByRole('dialog').getByLabel('Las seis cifras de la entrada').fill('123456');
      await boton(mira, 'Entrar a la mesa').click();
      await esperar(1500);
    });
    await leer(mira, 'y escribe unas cifras para unirse');
    peticiones();
    await mira.close();
    frente.estado.retrasoDeDocumentos = 4500;
    const lenta = await cMira.newPage();
    await lenta.goto(direccion(libre));
    await esperar(3000);
    await leer(lenta, 'Vuelve a escanear con el HTML a 4.5 s: el worker de v0.3.0 da su propio documento');
    peticiones();
    frente.estado.retrasoDeDocumentos = 0;
    await lenta.reload();
    await esperar(2500);
    await leer(lenta, 'Recarga con la red rápida');
    peticiones();
  },

  async panel() {
    publicar('hoy');
    const p = await (await contexto()).newPage();
    await p.goto(`${frente.panel}/admin`);
    await p.locator('#correo-acceso').fill(CORREO_DE_LA_DUENA);
    await boton(p, 'Enviar enlace').click();
    await p.getByText('Te enviamos un enlace a').waitFor();
    await p.goto(`${frente.google.enlaces.at(-1)}?apiKey=${PROVEEDOR_FALSO.VITE_FIREBASE_API_KEY}&oobCode=codigo-1&mode=signIn&lang=es`);
    await boton(p, /^Editar /).waitFor();
    // Cada sección ya se abrió una vez: sus trozos están en el navegador, como en un panel que lleva abierto toda la mañana.
    const secciones = ['Mesas', 'Personal', 'Pedidos', 'Ajustes', 'Menú'];
    const ir = (nombre) => p.getByRole('link', { name: nombre, exact: true }).first().click();
    for (const nombre of secciones) {
      await ir(nombre);
      await esperar(1200);
    }
    await leer(p, 'El panel de v0.3.0, con la dueña dentro');
    frente.peticiones.length = 0;
    publicar('antes');
    for (const nombre of secciones) {
      await ir(nombre);
      await esperar(2500);
      await leer(p, `Rollback: ${nombre}, sin recargar`);
      peticiones();
    }
    await intentar('apagar un platillo', async () => {
      await p.getByRole('switch', { name: /Disponible/ }).first().click();
      await esperar(1000);
    });
    peticiones();
  },
};

try {
  if (!PARTES[parte]) throw new Error('di qué parte: abierta, lenta, lentisima, llave, atras o panel');
  await PARTES[parte]();
} catch (error) {
  decir(`✗ ${error.stack ?? error}`);
  process.exitCode = 1;
} finally {
  await navegador.close();
  await servidor.detener();
  frente.cerrar();
}
