#!/usr/bin/env node
/**
 * Lo que dicen las pantallas cuando la respuesta de una acción se pierde (T-4.142), contra uvicorn con dos workers y la base.
 * No es parte de la CI: las reglas las cuidan las pruebas de vitest; esto las mira con el servidor de verdad.
 *
 *   npm --prefix frontend run build
 *   node frontend/scripts/capturas-sin-saber.mjs <carpeta> [ruta-de-otro-dist]
 *
 * La petición llega entera a la API, que confirma, y lo que se pierde es la respuesta: un 500, o la red. Mientras tanto no se
 * puede leer cómo quedó. Cada paso retrata la pantalla a 390 px y mira en la base qué quedó y cuántas veces. Con otro `dist`
 * (la versión de antes) sólo retrata lo que decía y no comprueba nada. Sale con 1 si algo no es como debe.
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { abrirCampana, abrirCantidadYNota, abrirMiMesa, abrirNavegador, ComensalHttp, CONFIRMAR, confirmarMiOrden, contestarAvisos, decir, ESPERA_DE_LA_PAGINA_MS, esperar, esperarA, limpio, pedir, PersonalDeGuion, PIN_DESARROLLO as PIN, prepararServidor, secreto, SLUG, unirseEnPantalla, BARRA } from './comun.mjs';

const salida = resolve(process.argv[2] ?? 'capturas-sin-saber');
const deAntes = Boolean(process.argv[3]);
mkdirSync(salida, { recursive: true });
const fallos = [];
let corridos = 0;
const comprobar = (que, bien, detalle = '') => {
  corridos += 1;
  if (deAntes) return;
  if (!bien) fallos.push(que);
  decir(`  ${bien ? 'ok   ' : 'FALLA'} ${que}${bien ? '' : ` (${detalle})`}`);
};

const COMENSAL = /\/api\/v1\/p\/(sesion|cuenta)(\/eventos)?(\?.*)?$/;
const PISO = /\/api\/v1\/op\/(mesas|comandas|platillos|eventos)(\/.*)?(\?.*)?$/;
const con500 = (ruta) => ruta.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { codigo: 'ERROR_INTERNO', mensaje: 'x', detalles: {}, request_id: null } }) });
const sinRed = (ruta) => ruta.abort('internetdisconnected');
const FORMAS = [
  ['respuesta-perdida', con500, false],
  ['sin-red', sinRed, true],
];

let servidor;
let navegador;
try {
  servidor = await prepararServidor(deAntes ? { dist: resolve(process.argv[3]) } : {});
  navegador = await abrirNavegador();
  const personal = await PersonalDeGuion.entrar(servidor, { aparato: 'Teléfono del guion' });
  const mesas = servidor.mesas();
  const numero = (consulta) => Number(servidor.sql(consulta));
  const DE_LA_MESA = (n) => `sesion_id in (select s.id from sesion_grupal s join mesa m on m.id = s.mesa_id join restaurante r on r.id = m.restaurante_id where r.slug = '${SLUG}' and m.numero = ${n})`;
  const platillo = (nombre) => servidor.sql(`select p.id from platillo p join restaurante r on r.id = p.restaurante_id where r.slug = '${SLUG}' and p.nombre = '${nombre}'`);

  /** Las lecturas que cumplen `cuales` fallan con `como` hasta llamar lo que devuelve. */
  const sinLeer = async (pagina, cuales, como) => {
    const cortar = (ruta) => (ruta.request().method() === 'GET' ? como(ruta) : ruta.fallback());
    await pagina.route(cuales, cortar);
    return () => pagina.unroute(cuales, cortar);
  };
  /** La siguiente escritura en `fin` llega al servidor y su respuesta no. Devuelve con qué estado contestó la API. */
  const perder = async (pagina, fin, como) => {
    let contesto;
    const llego = new Promise((listo) => (contesto = listo));
    await pagina.route(
      (url) => url.pathname.endsWith(fin),
      async (ruta) => {
        const cabeceras = await ruta.request().allHeaders();
        delete cabeceras['content-length'];
        const r = await pedir(ruta.request().url(), { metodo: ruta.request().method(), puerto: servidor.puerto, cabeceras, cuerpo: ruta.request().postData() ?? undefined });
        await como(ruta);
        contesto(r.estado);
      },
      { times: 1 },
    );
    return () => Promise.race([llego, esperar(15_000).then(() => 'no salió')]);
  };
  /** Espera lo que tiene que decir (o, con la versión de antes, cualquier aviso) y lo retrata. */
  const retratar = async (pagina, nombre, texto, { role = 'alert' } = {}) => {
    const aviso = pagina.getByRole(role).filter(deAntes ? {} : { hasText: texto }).last();
    const dijo = await aviso.waitFor({ timeout: 8_000 }).then(() => aviso.innerText(), () => null);
    await aviso.scrollIntoViewIfNeeded({ timeout: 1_000 }).catch(() => {});
    await esperar(400);
    await pagina.screenshot({ path: join(salida, `${nombre}.png`) });
    decir(`${nombre}: ${dijo === null ? 'no dice nada' : `«${dijo}»`}`);
    comprobar(`${nombre}: lo dice`, dijo !== null, await pagina.locator('body').innerText().then((t) => t.slice(0, 200)));
    return dijo;
  };
  const seVa = (pagina, texto) => esperarA(async () => (await pagina.getByText(texto).count()) === 0, { plazo: 20_000 });

  // ── El comensal ──
  const telefono = async (n) => {
    const contexto = await navegador.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'es-MX', reducedMotion: 'reduce', serviceWorkers: 'block' });
    const pagina = await contexto.newPage();
    const boton = (name) => pagina.getByRole('button', { name, exact: typeof name === 'string' }).first();
    await pagina.goto(`${servidor.origen}/m/${mesas[n - 1].codigo}/menu`);
    await boton('Ver Guacamole de la casa').waitFor();
    await unirseEnPantalla(pagina, (await personal.darEntrada(n)).cifras);
    await boton(BARRA).waitFor();
    const enSuNombre = (metodo, ruta, cuerpo) =>
      pagina.evaluate(([m, r, c]) => fetch(`/api/v1/p/${r}`, { method: m, headers: { 'Content-Type': 'application/json' }, body: c && JSON.stringify(c) }).then((x) => (x.status === 204 ? null : x.json())), [metodo, ruta, cuerpo]);
    const agregar = (nombre) => enSuNombre('POST', 'orden/items', { platillo_id: platillo(nombre), cantidad: 1 });
    const abrirOrden = async () => {
      await contestarAvisos(pagina);
      await abrirMiMesa(pagina);
      await pagina.locator('main[data-pagina]').getByRole('region', { name: 'La mesa', exact: true }).waitFor();
    };
    return { contexto, pagina, boton, agregar, abrirOrden, enSuNombre, encima: pagina.locator('main[data-pagina]') };
  };
  /** Toca `rotulo` dos veces con la respuesta perdida, una de cada forma, sin poder leer; luego vuelve la red. */
  const dosPerdidas = async (t, prefijo, fin, tocar, dice, lecturas = COMENSAL) => {
    let soltar;
    const estados = [];
    for (const [forma, como] of FORMAS) {
      const antes = soltar;
      soltar = await sinLeer(t.pagina, lecturas, como);
      await antes?.();
      const contesto = await perder(t.pagina, fin, como);
      await esperar(700); // lo recién movido no atiende el toque
      await tocar();
      estados.push(await contesto());
      await retratar(t.pagina, `${prefijo}-${forma}`, dice);
    }
    await soltar();
    comprobar(`${prefijo}: las dos llegaron a la API`, estados.every((e) => e === 200 || e === 201), estados.join());
    return estados;
  };

  const NO_SABEMOS_LA_ORDEN = /no sabemos si tu orden quedó confirmada/i;
  const uno = await telefono(1);
  await uno.agregar('Guacamole de la casa');
  await uno.abrirOrden();
  await dosPerdidas(uno, 'comensal-confirmar', '/orden/confirmar', () => confirmarMiOrden(uno.encima), NO_SABEMOS_LA_ORDEN);
  comprobar('comensal-confirmar: al volver la red se quita solo', await seVa(uno.pagina, NO_SABEMOS_LA_ORDEN));
  comprobar('comensal-confirmar: repetirlo no la mandó dos veces', numero(`select count(*) from comanda where ${DE_LA_MESA(1)}`) === 1);

  const NO_SABEMOS_SI_NO_VAS = /no sabemos si quedó tu «No voy a pedir»/i;
  await ComensalHttp.sentar(servidor, personal, mesas[1]);
  const dos = await telefono(2);
  await dos.abrirOrden();
  await dosPerdidas(dos, 'comensal-no-voy-a-pedir', '/orden/no-voy-a-pedir', () => dos.encima.getByRole('button', { name: 'No voy a pedir' }).click(), NO_SABEMOS_SI_NO_VAS);
  comprobar('comensal-no-voy-a-pedir: al volver la red se quita solo', await seVa(dos.pagina, NO_SABEMOS_SI_NO_VAS));
  comprobar('comensal-no-voy-a-pedir: cuenta una vez', numero(`select count(*) from orden_personal where estado = 'confirmada' and ${DE_LA_MESA(2)}`) === 1);

  const NO_SABEMOS_DEL_AVISO = /no sabemos si tu mesero recibió el aviso/i;
  const llamadas = (n) => numero(`select count(*) from llamada_mesero where ${DE_LA_MESA(n)}`);
  const tres = await telefono(3);
  await abrirCampana(tres.pagina);
  const llamar = tres.pagina.getByRole('dialog').getByRole('button', { name: 'Llamar al mesero' });
  await dosPerdidas(tres, 'comensal-llamar', '/llamar-mesero', () => llamar.click(), NO_SABEMOS_DEL_AVISO);
  comprobar('comensal-llamar: no le llegó dos veces', llamadas(3) === 1, `${llamadas(3)}`);

  const cuatro = await telefono(4);
  await cuatro.agregar('Guacamole de la casa');
  await cuatro.pagina.evaluate(() => fetch('/api/v1/p/orden/confirmar', { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() } }));
  const deLaCuatro = (await personal.http.pedir('GET', '/comandas')).datos.comandas.find((c) => c.mesa_numero === 4);
  for (const paso of ['atender', 'servir']) await personal.http.pedir('POST', `/comandas/${deLaCuatro.id}/${paso}`);
  await cuatro.pagina.reload();
  await cuatro.boton(BARRA).waitFor();
  await cuatro.abrirOrden();
  await cuatro.encima.getByRole('button', { name: 'Cerrar mi cuenta' }).last().click(); // con la comida entregada, el del pie
  await cuatro.encima.getByRole('region', { name: 'Desglose' }).waitFor();
  await esperar(ESPERA_DE_LA_PAGINA_MS);
  await cuatro.encima.getByRole('button', { name: 'Cerrar mi cuenta' }).click();
  await cuatro.encima.getByText('Cerraste tu cuenta.').waitFor();
  await abrirCampana(cuatro.pagina);
  await dosPerdidas(cuatro, 'comensal-llamar-desde-la-cuenta', '/llamar-mesero', () => cuatro.pagina.getByRole('dialog').getByRole('button', { name: 'Llamar al mesero' }).click(), NO_SABEMOS_DEL_AVISO);
  comprobar('comensal-llamar-desde-la-cuenta: no le llegó dos veces', llamadas(4) === 1, `${llamadas(4)}`);

  // En otra mesa y con algo ya pedido: no puede cambiarse, pero sí llamar.
  await uno.pagina.goto(`${servidor.origen}/m/${mesas[4].codigo}`);
  await unirseEnPantalla(uno.pagina, (await personal.darEntrada(5)).cifras);
  await uno.boton('Llamar a mi mesero').waitFor();
  await dosPerdidas(uno, 'comensal-llamar-desde-otra-mesa', '/llamar-mesero', () => uno.boton('Llamar a mi mesero').click(), NO_SABEMOS_DEL_AVISO);
  comprobar('comensal-llamar-desde-otra-mesa: no le llegó dos veces', llamadas(1) === 1, `${llamadas(1)}`);

  // Un platillo que ya se quitó en otra pestaña.
  const seis = await telefono(6);
  for (const conNota of [false, true]) {
    const orden = await seis.agregar('Flan de cajeta');
    const item = orden.items.find((i) => i.nombre === 'Flan de cajeta');
    if ((await seis.encima.count()) === 0) await seis.abrirOrden();
    await abrirCantidadYNota(seis.encima, 'Flan de cajeta');
    const campo = seis.encima.locator(`[data-nota="${item.id}"]`);
    await campo.waitFor();
    if (conNota) await campo.fill('Sin nuez');
    const soltar = await sinLeer(seis.pagina, COMENSAL, sinRed);
    await seis.enSuNombre('DELETE', `orden/items/${item.id}`);
    await esperar(300);
    await soltar();
    if (conNota) await seis.encima.getByRole('heading').first().click(); // sale del campo: la nota se manda
    else await seis.encima.getByRole('button', { name: 'Agregar uno de Flan de cajeta' }).click();
    await retratar(seis.pagina, `comensal-ya-no-esta${conNota ? '-con-nota' : ''}`, conNota ? /ya no está en tu orden, y la nota/ : /ya no está en tu orden\.$/);
  }

  // Los dos con su nota sin guardar.
  {
    const nombres = ['Flan de cajeta', 'Guacamole de la casa'];
    let orden;
    for (const nombre of nombres) orden = await seis.agregar(nombre);
    const items = nombres.map((nombre) => orden.items.find((i) => i.nombre === nombre));
    // La del primero no sale: con un campo abierto a la vez, abrir el segundo la guarda.
    await seis.pagina.route((url) => url.pathname.endsWith(`/orden/items/${items[0].id}`), (ruta) => (ruta.request().method() === 'PATCH' ? sinRed(ruta) : ruta.continue()));
    for (const { id, nombre } of items) {
      await abrirCantidadYNota(seis.encima, nombre);
      await seis.encima.locator(`[data-nota="${id}"]`).fill('Sin nuez');
    }
    for (const { id } of items) await seis.enSuNombre('DELETE', `orden/items/${id}`);
    await retratar(seis.pagina, 'comensal-ya-no-estan-dos-con-nota', /ya no están en tu orden, y las notas/);
  }

  // Quedó, y en otra pestaña se deshizo sin que ésta la viera hecha: el 200 al segundo toque es el de entonces.
  for (const [n, prefijo, fin, rotulo, duda, deshecha, pide] of [
    [7, 'comensal-confirmacion-deshecha', '/orden/confirmar', CONFIRMAR, NO_SABEMOS_LA_ORDEN, 'Tu confirmación se deshizo. Confirma tu orden otra vez.', true],
    [8, 'comensal-no-voy-a-pedir-deshecho', '/orden/no-voy-a-pedir', 'No voy a pedir', NO_SABEMOS_SI_NO_VAS, 'Tu «No voy a pedir» se deshizo. Tócalo otra vez.', false],
  ]) {
    await ComensalHttp.sentar(servidor, personal, mesas[n - 1]); // con otra persona la ronda no sale
    const t = await telefono(n);
    if (pide) await t.agregar('Guacamole de la casa');
    await t.abrirOrden();
    const suEstado = () => servidor.sql(`select estado from orden_personal where ${DE_LA_MESA(n)} and ${pide ? '' : 'not '}exists (select 1 from item_orden i where i.orden_id = orden_personal.id)`);
    const tocar = async () => {
      await esperar(700); // lo recién movido no atiende el toque
      await t.encima.getByRole('button', { name: rotulo }).click();
    };
    const soltar = await sinLeer(t.pagina, COMENSAL, con500);
    const contesto = await perder(t.pagina, fin, con500);
    await tocar();
    await contesto();
    if (deAntes) await t.encima.getByRole('alert').waitFor();
    else await t.pagina.getByText(duda).waitFor();
    comprobar(`${prefijo}: la primera sí quedó`, suEstado() === 'confirmada', suEstado());
    await t.enSuNombre('POST', 'orden/deshacer');
    await soltar();
    await t.encima.getByRole('heading', { name: 'Mi orden' }).waitFor(); // la orden vacía ya se leyó, y su botón aparece abajo: también cuenta como moverse
    await tocar();
    await retratar(t.pagina, prefijo, deshecha);
    comprobar(`${prefijo}: es lo que dice la base`, suEstado() === 'armando', suEstado());
    if (deAntes) continue; // ya decía «confirmada»: no hay qué volver a tocar
    await tocar();
    comprobar(`${prefijo}: el siguiente toque sí queda`, await esperarA(() => suEstado() === 'confirmada'), suEstado());
  }

  // ── El personal ──
  const contexto = await navegador.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'es-MX', reducedMotion: 'reduce', serviceWorkers: 'block' });
  const pagina = await contexto.newPage();
  await pagina.goto(`${servidor.origen}/staff/${SLUG}`);
  await pagina.getByRole('img', { name: /^Código QR de / }).waitFor();
  const codigo = (await pagina.locator('body').innerText()).match(/[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}/)?.[0];
  await servidor.aprobarAparato(secreto(codigo, 'codigo-de-aparato'), 'Teléfono de las capturas');
  await pagina.getByRole('button', { name: 'Entrar como Marisol' }).click({ timeout: 15_000 });
  for (const d of PIN) await pagina.getByRole('button', { name: d, exact: true }).click();
  await pagina.getByRole('button', { name: 'Entrar', exact: true }).click();
  await pagina.getByRole('heading', { name: 'Mesas', exact: true }).first().waitFor();
  const mesero = { pagina };
  const boton = (name) => pagina.getByRole('button', { name, exact: typeof name === 'string' });

  const atender = boton('Atender la llamada de la mesa 3');
  await atender.waitFor();
  await dosPerdidas(mesero, 'personal-atender', '/atender', () => atender.click(), /Mesa 3: .*no sabemos si quedó atendida la llamada/i, PISO);
  comprobar('personal-atender: al volver la red se quita solo, con la llamada', (await seVa(pagina, /no sabemos si quedó atendida/i)) && (await atender.count()) === 0);
  comprobar('personal-atender: quedó atendida', numero(`select count(*) from llamada_mesero where atendida_en is not null and ${DE_LA_MESA(3)}`) === 1);

  // La respuesta se pierde, pero se puede leer: no se dice nada.
  const otraLlamada = boton('Atender la llamada de la mesa 4');
  const contesto = await perder(pagina, '/atender', con500);
  await otraLlamada.click();
  await contesto();
  const dichos = [];
  for (let i = 0; i < 25; i++) {
    dichos.push(...(await pagina.getByText(/no sabemos|no pudimos/i).allInnerTexts()));
    await esperar(100);
  }
  comprobar('personal-atender: si la lista enseña que quedó, no dice nada', dichos.length === 0 && (await otraLlamada.count()) === 0, dichos[0]);

  const quieta = (n) => servidor.sql(`update sesion_grupal set ultima_accion_en = now() - interval '95 minutes' where estado <> 'cerrada' and id in (select s.id from sesion_grupal s join mesa m on m.id = s.mesa_id join restaurante r on r.id = m.restaurante_id where r.slug = '${SLUG}' and m.numero = ${n})`);
  servidor.sql(`update llamada_mesero set atendida_en = now() - interval '94 minutes' where ${DE_LA_MESA(3)}`);
  quieta(3);
  quieta(2);
  await pagina.reload();
  const todoBien = boton('Todo bien en la mesa 3');
  await todoBien.waitFor();
  await dosPerdidas(mesero, 'personal-todo-bien', '/todo-bien', () => todoBien.click(), /Mesa 3: .*no sabemos si quedó «Todo bien»/i, PISO);
  comprobar('personal-todo-bien: al volver la red se quita solo, con la mesa', (await seVa(pagina, /no sabemos si quedó «Todo bien»/i)) && (await todoBien.count()) === 0);

  // Lo mismo con otra mesa ya abierta: se dice de cuál es.
  await esperar(700);
  const soltarPiso = await sinLeer(pagina, /\/api\/v1\/op\/(mesas|comandas|eventos)(\?.*)?$/, con500);
  const llegoDeOtra = await perder(pagina, '/todo-bien', con500);
  await boton('Todo bien en la mesa 2').click();
  await boton(/^Mesa 1,/).click();
  await llegoDeOtra();
  await retratar(pagina, 'personal-de-otra-mesa', /Mesa 2: No sabemos si quedó «Todo bien»/);
  await soltarPiso();
  comprobar('personal-de-otra-mesa: también se quita solo', await seVa(pagina, /No sabemos si quedó «Todo bien»/));

  // La mesa se liberó mientras se veía: es un aviso.
  quieta(2);
  await pagina.goto(`${servidor.origen}/staff/${SLUG}`);
  await boton('Todo bien en la mesa 2').waitFor();
  const soltar2 = await sinLeer(pagina, PISO, con500);
  await personal.liberar(2);
  await pagina.getByText('El servidor no responde').waitFor(); // mueve la lista: hasta que se asiente no atiende el toque
  await esperar(700);
  await boton('Todo bien en la mesa 2').click();
  await retratar(pagina, 'personal-la-mesa-cambio', /Mesa 2: Esta mesa cambió/, { role: deAntes ? 'alert' : 'status' });
  await soltar2();

  // «Agotado».
  await pagina.goto(`${servidor.origen}/staff/${SLUG}`);
  await boton('Agotado').click();
  const hoja = pagina.getByRole('dialog');
  const interruptor = (nombre) => hoja.getByRole('switch', { name: `${nombre}: agotado` });
  const comprobando = (nombre) => hoja.getByRole('button', { name: `${nombre}: comprobando` });
  const disponible = (nombre) => servidor.sql(`select p.disponible from platillo p join restaurante r on r.id = p.restaurante_id where r.slug = '${SLUG}' and p.nombre = '${nombre}'`) === 't';
  const [A, B] = ['Guacamole de la casa', 'Flan de cajeta'];
  await interruptor(A).waitFor();
  await esperar(700);

  // No llegó: se lee que sigue disponible.
  await pagina.route((url) => url.pathname.endsWith('/disponible'), con500, { times: 1 });
  await interruptor(A).click();
  await retratar(pagina, 'agotado-no-quedo', `«${A}» sigue disponible. Si lo querías agotado, tócalo otra vez.`);
  comprobar('agotado-no-quedo: la pantalla y la base dicen lo mismo', disponible(A) && (await interruptor(A).getAttribute('aria-checked')) === 'false');

  for (const [forma, como, corte] of FORMAS) {
    await esperar(700);
    const poder = await sinLeer(pagina, PISO, como);
    const llego = await perder(pagina, '/disponible', como);
    const era = disponible(A);
    await interruptor(A).click();
    await llego();
    const quedo = era ? 'agotado' : 'disponible';
    await retratar(pagina, `agotado-sin-poder-leer-${forma}`, `${corte ? 'Sin conexión: no' : 'No'} sabemos si «${A}» quedó ${quedo}.`);
    comprobar(`agotado-sin-poder-leer-${forma}: el interruptor no afirma nada`, disponible(A) !== era && (await comprobando(A).count()) === 1 && (await interruptor(A).count()) === 0);
    if (corte) {
      const llegoB = await perder(pagina, '/disponible', como);
      await esperar(700);
      await interruptor(B).click();
      await llegoB();
      await retratar(pagina, 'agotado-dos-sin-poder-leer', /no sabemos cómo quedaron «Guacamole de la casa» y «Flan de cajeta»/);
    }
    await poder();
    if (deAntes) await pagina.waitForTimeout(3000);
    comprobar(`agotado-sin-poder-leer-${forma}: al volver la red se ve cómo quedó, sin un toque`, await esperarA(async () => (await interruptor(A).count()) === 1 && (await interruptor(A).getAttribute('aria-checked')) === String(!disponible(A)) && (await hoja.getByRole('alert').count()) === 0, { plazo: 40_000 }));
  }
  decir(`Capturas en ${salida}`);
} catch (error) {
  console.error(limpio(error.stack ?? error.message));
  process.exitCode = 1;
} finally {
  await navegador?.close();
  await servidor?.detener();
}
if (!deAntes) {
  decir(fallos.length ? `\nFALLO: ${fallos.length} de ${corridos}\n- ${fallos.join('\n- ')}` : `\nBien: ${corridos} comprobaciones.`);
  if (fallos.length) process.exitCode = 1;
}
