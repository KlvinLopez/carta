/**
 * Crear el restaurante y las mesas cuando se pierde la respuesta (T-4.134; AC-21.1 y AC-49.17), en un navegador de verdad
 * y contra la base. El frente deja que la API conteste, y por lo tanto confirme, y corta la conexión con el navegador.
 */
import { esperarA } from './comun.mjs';
import { abrirAlta, salir } from './textos-del-panel.mjs';

const ALTA = '/api/v1/admin/restaurantes';
const esAlta = (p) => p.method === 'POST' && p.url === ALTA;
const esDeMesas = (p) => p.method === 'POST' && p.url.endsWith('/mesas');

export async function crearUnaVez({ contexto, pagina, panel, frente, sql, comprobar }) {
  const numero = (consulta) => Number(sql(consulta));
  const restaurantes = (nombre) => numero(`select count(*) from restaurante where nombre = '${nombre}'`);
  const aceptaciones = (nombre) => numero(`select count(*) from aceptacion_terminos a join restaurante r on r.id = a.restaurante_id where r.nombre = '${nombre}'`);
  const mesas = (nombre) => numero(`select count(*) from mesa m join restaurante r on r.id = m.restaurante_id where r.nombre = '${nombre}'`);
  const boton = (p) => p.getByRole('button', { name: 'Acepto y sigo' });
  const enLaCarta = (p) => p.getByRole('heading', { name: 'Sube tu carta' }).waitFor({ timeout: 20_000 }).then(() => true, () => false);
  const aviso = (p, texto) => p.getByRole('alert').filter({ hasText: texto }).waitFor({ timeout: 20_000 }).then(() => true, () => false);
  const EN_DUDA = 'no sabemos si tu restaurante quedó creado';
  const NO_ES_VERDAD = /No pudimos crear|Inténtalo de nuevo/;
  /** Las claves con que salió cada petición que cumple `cual` desde la número `desde`. */
  const claves = (desde, cual) => frente.peticiones.slice(desde).filter((p) => cual({ method: p.metodo, url: p.url })).map((p) => p.cabeceras['idempotency-key']);

  async function pedirRestaurante(nombre) {
    await abrirAlta(pagina, panel);
    await boton(pagina).waitFor();
    await pagina.getByLabel('Nombre del restaurante').fill(nombre);
    await pagina.getByLabel('Domicilio').fill('Calle de Ejemplo 134');
    await pagina.waitForTimeout(800); // lo que acaba de aparecer no atiende un toque pegado
    await boton(pagina).click();
  }

  pagina.on('dialog', salir);

  // Un solo toque y un solo corte: Chromium reenvía el POST por su cuenta. El control va sin la clave y crea dos.
  let perdidas = 0;
  frente.estado.alMandar = (p) => {
    if (!esAlta(p)) return undefined;
    delete p.headers['idempotency-key'];
    return perdidas++ < 1 ? 'despues' : undefined;
  };
  await pedirRestaurante('Sin Clave');
  await enLaCarta(pagina);
  comprobar('una vez: control, sin la clave un solo toque crea dos: el navegador reenvía el que se cortó', restaurantes('Sin Clave') === 2, `${restaurantes('Sin Clave')}`);
  let salieron = 0;
  frente.estado.alMandar = (p) => (esAlta(p) && salieron++ < 1 ? 'despues' : undefined);
  await pedirRestaurante('Un Toque');
  const avanzo = await enLaCarta(pagina);
  // @ac AC-49.17
  comprobar('una vez: con ella, uno', avanzo && salieron > 1 && restaurantes('Un Toque') === 1 && aceptaciones('Un Toque') === 1, `${salieron} peticiones, ${restaurantes('Un Toque')}`);

  // ── La respuesta se pierde después de crear ──
  let desde = frente.peticiones.length;
  frente.estado.alMandar = (p) => (esAlta(p) ? 'despues' : undefined);
  await pedirRestaurante('Una Vez');
  const loDice = await aviso(pagina, EN_DUDA);
  const dice = await pagina.locator('form').innerText();
  // @ac AC-49.17
  comprobar('una vez: el restaurante quedó y la respuesta no llegó: dice que no lo sabe, no que no se creó', loDice && !NO_ES_VERDAD.test(dice) && restaurantes('Una Vez') === 1, dice.slice(-300));
  frente.estado.alMandar = null;
  const llego = await enLaCarta(pagina);
  const usadas = claves(desde, esAlta);
  // @ac AC-49.17
  comprobar(
    'una vez: al volver la red sigue solo con ése, con una sola aceptación y la misma clave en cada intento',
    llego && restaurantes('Una Vez') === 1 && aceptaciones('Una Vez') === 1 && usadas.length > 1 && new Set(usadas).size === 1 && Boolean(usadas[0]),
    `${restaurantes('Una Vez')} y ${aceptaciones('Una Vez')}; ${usadas.length} peticiones con ${new Set(usadas).size} claves`,
  );

  // ── Ni siquiera llegó a la API ──
  frente.estado.alMandar = (p) => (esAlta(p) ? 'antes' : undefined);
  await pedirRestaurante('Nunca Llegó');
  const sinCrear = (await aviso(pagina, EN_DUDA)) && restaurantes('Nunca Llegó') === 0;
  frente.estado.alMandar = null;
  await boton(pagina).dblclick();
  // @ac AC-49.17
  comprobar('una vez: si no había llegado, tocar otra vez (dos veces seguidas) crea uno', sinCrear && (await enLaCarta(pagina)) && restaurantes('Nunca Llegó') === 1, `${restaurantes('Nunca Llegó')}`);

  // ── Recargar en duda, y dos pestañas ──
  frente.estado.alMandar = (p) => (esAlta(p) ? 'despues' : undefined);
  await pedirRestaurante('Dos Pestañas');
  await aviso(pagina, EN_DUDA);
  desde = frente.peticiones.length;
  await pagina.reload();
  const otra = await contexto.newPage();
  await otra.goto(`${panel}/admin/alta`);
  const avisadas = await Promise.all([pagina, otra].map((p) => aviso(p, 'Pediste crear «Dos Pestañas» y no sabemos si quedó')));
  await pagina.waitForTimeout(4_000); // más de lo que espera la primera repetición
  const solas = claves(desde, esAlta).length;
  const guardado = await pagina.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
  frente.estado.alMandar = null;
  // La que toque después puede haberse enterado ya por la otra y no tener botón.
  const tocadas = await Promise.all([pagina, otra].map((p) => boton(p).click({ timeout: 5_000 }).then(() => true, () => false)));
  const llegaron = await Promise.all([pagina, otra].map(enLaCarta));
  // @ac AC-49.17
  comprobar('una vez: al recargar lo dice y no manda nada sin un toque; no guarda el domicilio', avisadas.every(Boolean) && solas === 0 && !guardado.includes('Ejemplo 134'), `${avisadas.join()}; ${solas}`);
  // @ac AC-49.17
  comprobar('una vez: dos pestañas que tocan a la vez siguen con el mismo restaurante', tocadas.some(Boolean) && llegaron.every(Boolean) && restaurantes('Dos Pestañas') === 1 && aceptaciones('Dos Pestañas') === 1, `${tocadas.join()}; ${llegaron.join()}; ${restaurantes('Dos Pestañas')}`);
  await otra.close();

  // ── Las mesas, en su pantalla ──
  const rid = sql(`select id from restaurante where nombre = 'Una Vez'`);
  await pagina.evaluate((id) => (sessionStorage.removeItem('carta.alta.progreso'), localStorage.setItem('carta.admin.restaurante', id)), rid);
  await pagina.goto(`${panel}/admin/mesas`);
  await pagina.getByRole('button', { name: 'Agregar mesas' }).click();
  const hoja = pagina.getByRole('dialog', { name: 'Agregar mesas' });
  await hoja.getByLabel('Cuántas mesas').fill('3');
  frente.estado.alMandar = (p) => (esDeMesas(p) ? 'despues' : undefined);
  await hoja.getByRole('button', { name: 'Crear mesas' }).click();
  const enLaHoja = await aviso(hoja, 'no sabemos si tus 3 mesas quedaron creadas');
  await hoja.getByRole('button', { name: 'Cerrar', exact: true }).last().click();
  const enLaLista = await aviso(pagina, 'no sabemos si tus 3 mesas quedaron creadas');
  // @ac AC-21.1
  comprobar('una vez: las mesas quedaron y la respuesta no llegó: lo dice, también al cerrar la hoja', enLaHoja && enLaLista && mesas('Una Vez') === 3, `${enLaHoja}, ${enLaLista}, ${mesas('Una Vez')}`);
  await pagina.reload(); // la lista ya las trae
  await aviso(pagina, 'Pediste 3 mesas y no sabemos si quedaron creadas');
  const vecina = await contexto.newPage(); // otra pestaña con la misma duda a la vista
  await vecina.goto(`${panel}/admin/mesas`);
  const enLasDos = await aviso(vecina, 'Pediste 3 mesas y no sabemos si quedaron creadas');
  frente.estado.alMandar = null;
  desde = frente.peticiones.length;
  await pagina.getByRole('button', { name: 'Comprobar' }).click();
  const filas = () => pagina.getByRole('heading', { name: /^Mesa \d+$/ }).count();
  const termino = await esperarA(async () => (await pagina.getByRole('alert').count()) === 0 && (await filas()) === 3, { plazo: 10_000 });
  // @ac AC-21.1
  comprobar('una vez: tras recargar, «Comprobar» las encuentra: tres en la base y tres en la lista', termino && mesas('Una Vez') === 3, `${mesas('Una Vez')} y ${await filas()}`);
  const seEntero = await vecina.getByText('ya estaban creadas').waitFor({ timeout: 10_000 }).then(() => true, () => false);
  // @ac AC-21.1
  comprobar(
    'una vez: la otra pestaña se entera sin un toque ni otra petición, y ya no pregunta por ellas',
    enLasDos && seEntero && (await vecina.getByRole('alert').count()) === 0 && claves(desde, esDeMesas).length === 1,
    `${enLasDos}, ${seEntero}; ${claves(desde, esDeMesas).length} peticiones`,
  );
  await vecina.close();
  pagina.off('dialog', salir);
}
