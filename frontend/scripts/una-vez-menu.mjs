/**
 * Agregar un platillo, una categoría o subir la carta cuando se corta la conexión (T-4.141; AC-16.1 y AC-25.1), en un
 * navegador de verdad y contra la base. Como en `una-vez.mjs`, el frente deja que la API confirme y corta después; cada
 * paso de un solo toque lleva su control sin la clave, donde Chromium crea dos.
 *
 * La API tiene que correr con `CARTA_GUION_LECTURA=1`: la carta se «lee» con una respuesta grabada. Aquí se cuentan filas,
 * que es lo que se paga y gasta cuota, y no lecturas: las otras APIs de `verificar-panel.mjs` están sobre la misma base,
 * sin llave, y también las toman.
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { esperarA } from './comun.mjs';
import { abrirAlta, salir } from './textos-del-panel.mjs';

const CARTA = fileURLToPath(new URL('../../tests/fixtures/menus/la-ceiba.pdf', import.meta.url));
const NO_SE_SUBIO = 'No pudimos subir tu carta';

/** `rid`: un restaurante de la dueña. `datos`: la carpeta del almacén. */
export async function crearUnaVezEnElMenu({ pagina, panel, frente, sql, comprobar, token, rid, datos }) {
  const numero = (consulta) => Number(sql(consulta));
  const es = (cosa) => (p) => p.method === 'POST' && p.url.endsWith(`/${cosa}`);
  /** Corta la respuesta de la primera que cumpla `cual`, ya creada. Sin `clave`, además le quita la suya: el control. */
  function cortarUna(cual, { clave = true } = {}) {
    let salieron = 0;
    frente.estado.alMandar = (p) => {
      if (!cual(p)) return undefined;
      if (!clave) delete p.headers['idempotency-key'];
      return salieron++ < 1 ? 'despues' : undefined;
    };
    return () => salieron;
  }
  const seVe = (que, plazo = 20_000) => que.waitFor({ timeout: plazo }).then(() => true, () => false);
  const aviso = (texto) => seVe(pagina.getByRole('alert').filter({ hasText: texto }));

  // ── Un platillo ──
  await pagina.evaluate((id) => (sessionStorage.removeItem('carta.alta.progreso'), localStorage.setItem('carta.admin.restaurante', id)), rid);
  await pagina.goto(`${panel}/admin/menu`);
  const platillos = (nombre) => numero(`select count(*) from platillo where nombre = '${nombre}'`);
  async function agregarPlatillo(nombre) {
    await pagina.getByRole('button', { name: /^Agregar (un )?platillo$/ }).first().click();
    const hoja = pagina.getByRole('dialog');
    await hoja.getByRole('textbox', { name: 'Nombre' }).fill(nombre);
    await hoja.getByRole('textbox', { name: 'Precio' }).fill('60');
    await hoja.getByRole('button', { name: 'Agregar platillo' }).click();
    return hoja.waitFor({ state: 'hidden', timeout: 20_000 }).then(() => true, () => false);
  }
  cortarUna(es('platillos'), { clave: false });
  await agregarPlatillo('Gringa Sin Clave');
  comprobar('una vez: control, sin la clave un toque en «Agregar platillo» crea dos', platillos('Gringa Sin Clave') === 2, `${platillos('Gringa Sin Clave')}`);
  let salieron = cortarUna(es('platillos'));
  const cerro = await agregarPlatillo('Gringa');
  const enLaLista = await pagina.getByRole('button', { name: 'Editar Gringa', exact: true }).count();
  // @ac AC-16.1
  comprobar('una vez: con ella, uno en la base y uno en la lista', cerro && salieron() > 1 && platillos('Gringa') === 1 && enLaLista === 1, `${salieron()} peticiones, ${platillos('Gringa')} y ${enLaLista}`);

  // ── Una categoría: ninguna pantalla la crea todavía, así que la pide la página ──
  const crearCategoria = (nombre) =>
    pagina.evaluate(
      async ([id, credencial, cual]) => {
        const r = await fetch(`/api/v1/admin/restaurantes/${id}/categorias`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${credencial}`, 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
          body: JSON.stringify({ nombre: cual }),
        });
        return r.status;
      },
      [rid, token, nombre],
    );
  const categorias = (nombre) => numero(`select count(*) from categoria_menu where nombre = '${nombre}'`);
  cortarUna(es('categorias'), { clave: false });
  const sinClave = await crearCategoria('Postres Sin Clave');
  comprobar('una vez: control, sin la clave la categoría queda y contesta 409', sinClave === 409 && categorias('Postres Sin Clave') === 1, `${sinClave}`);
  salieron = cortarUna(es('categorias'));
  const conClave = await crearCategoria('Postres Con Clave');
  // @ac AC-16.1
  comprobar('una vez: con ella contesta la que quedó', conClave === 201 && salieron() > 1 && categorias('Postres Con Clave') === 1, `${conClave}, ${salieron()} peticiones`);

  // ── La carta ──
  const deEse = (nombre) => sql(`select id from restaurante where nombre = '${nombre}'`);
  const cartas = (nombre) => numero(`select count(*) from importacion_menu where restaurante_id = '${deEse(nombre)}'`);
  const archivos = (nombre) => {
    const carpeta = join(datos, 'privado', 'importaciones', deEse(nombre));
    return existsSync(carpeta) ? readdirSync(carpeta).length : 0;
  };
  const unaSola = (nombre) => cartas(nombre) === 1 && archivos(nombre) === 1;
  const cuantas = (nombre) => `${cartas(nombre)} filas y ${archivos(nombre)} archivos`;
  const subir = pagina.getByRole('button', { name: 'Subir y leer mi carta' });
  const yaLlego = () => seVe(pagina.getByRole('heading', { name: /^(Estamos leyendo tu carta|¡Ya leímos tu carta!|No pudimos leer tu carta)$/ }));
  async function subirLaCarta(nombre, antesDeTocar) {
    frente.estado.alMandar = null;
    await abrirAlta(pagina, panel);
    await pagina.getByLabel('Nombre del restaurante').fill(nombre);
    await pagina.waitForTimeout(800); // lo que acaba de aparecer no atiende un toque pegado
    await pagina.getByRole('button', { name: /^(Continuar|Acepto y sigo)$/ }).click();
    await pagina.getByRole('heading', { name: 'Sube tu carta' }).waitFor({ timeout: 20_000 });
    await pagina.locator('#archivo-carta').setInputFiles(CARTA);
    antesDeTocar();
    await subir.click();
  }
  pagina.on('dialog', salir);

  await subirLaCarta('Carta Sin Clave', () => cortarUna(es('importaciones'), { clave: false }));
  await yaLlego();
  comprobar('una vez: control, sin la clave un toque en «Subir y leer mi carta» la lee, y la paga, dos veces', cartas('Carta Sin Clave') === 2, cuantas('Carta Sin Clave'));
  await subirLaCarta('Carta Un Toque', () => void (salieron = cortarUna(es('importaciones'))));
  // @ac AC-25.1
  comprobar('una vez: con ella, una, con su archivo', (await yaLlego()) && salieron() > 1 && unaSola('Carta Un Toque'), `${salieron()} peticiones, ${cuantas('Carta Un Toque')}`);

  // Ninguna respuesta llega hasta que vuelve la red.
  const todas = () => void (frente.estado.alMandar = (p) => (es('importaciones')(p) ? 'despues' : undefined));
  await subirLaCarta('Carta Perdida', todas);
  const loDice = await aviso('no sabemos si tu carta quedó subida');
  const mintio = (await pagina.getByText(NO_SE_SUBIO).count()) > 0;
  const desde = frente.peticiones.length;
  frente.estado.alMandar = null;
  const siguio = await yaLlego();
  const pesan = frente.peticiones.slice(desde).filter((p) => es('importaciones')({ method: p.metodo, url: p.url })).map((p) => Number(p.cabeceras['content-length']));
  // @ac AC-25.1
  comprobar(
    'una vez: sin respuesta dice que no lo sabe; al volver la red pregunta sola, sin mandar otra vez el archivo, y sigue con ésa',
    loDice && !mintio && siguio && unaSola('Carta Perdida') && pesan.length > 0 && pesan.every((n) => n < 1_000),
    `${loDice}, ${mintio}, ${siguio}; ${cuantas('Carta Perdida')}; ${pesan.join()} bytes`,
  );

  await subirLaCarta('Carta Recargada', todas);
  await aviso('no sabemos si tu carta quedó subida');
  const guardado = await pagina.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
  frente.estado.alMandar = null;
  await pagina.reload();
  // @ac AC-25.1
  comprobar('una vez: al recargar aparece la que quedó; el nombre del archivo no se guardó', (await yaLlego()) && unaSola('Carta Recargada') && !guardado.includes('la-ceiba.pdf'), cuantas('Carta Recargada'));

  // La conexión se corta y el servidor la termina después de que el panel ya preguntó dos veces.
  const conArchivo = (p) => es('importaciones')(p) && Number(p.headers['content-length']) > 1_000;
  let terminarla = null;
  let tomada = false;
  await subirLaCarta('Carta En Camino', () => {
    frente.estado.alMandar = (p) => {
      if (!conArchivo(p)) return undefined;
      if (tomada) return 'antes'; // el reenvío del navegador
      tomada = true;
      return (como) => void (terminarla = como);
    };
  });
  const alPreguntar = frente.peticiones.length;
  const noHabiaLlegado = () => frente.peticiones.slice(alPreguntar).filter((p) => p.estado === 422 && p.url.endsWith('/importaciones')).length;
  await esperarA(() => noHabiaLlegado() >= 2, { plazo: 25_000 });
  await pagina.waitForTimeout(300);
  const sigueSinSaber = await aviso('no sabemos si tu carta quedó subida');
  const loNego = (await pagina.getByText(NO_SE_SUBIO).count()) > 0 || cartas('Carta En Camino') !== 0;
  const llegoTarde = await terminarla?.();
  // @ac AC-25.1
  comprobar(
    'una vez: con la conexión cortada y el servidor todavía en ello no dice que no se subió, y aparece sola cuando queda',
    sigueSinSaber && !loNego && llegoTarde === 202 && (await yaLlego()) && unaSola('Carta En Camino'),
    `${sigueSinSaber}, ${loNego}, ${llegoTarde}; ${cuantas('Carta En Camino')}`,
  );

  await subirLaCarta('Carta Que No Llegó', () => void (frente.estado.alMandar = (p) => (es('importaciones')(p) ? 'antes' : undefined)));
  await aviso('no sabemos si tu carta quedó subida');
  // Como si la hubiera mandado hace dos minutos, más de lo que el servidor puede tardar.
  await pagina.evaluate((lugar) => {
    const intento = JSON.parse(localStorage.getItem(lugar));
    localStorage.setItem(lugar, JSON.stringify({ ...intento, desde: intento.desde - 120_000 }));
  }, `carta.panel.intento.importacion/${deEse('Carta Que No Llegó')}`);
  frente.estado.alMandar = null;
  await pagina.reload();
  const dijoQueNo = await aviso(NO_SE_SUBIO);
  const ninguna = cartas('Carta Que No Llegó') === 0;
  await pagina.locator('#archivo-carta').setInputFiles(CARTA);
  await subir.click();
  // @ac AC-25.1
  comprobar('una vez: si ya no puede llegar lo dice, no la manda sola, y otro toque la sube', dijoQueNo && ninguna && (await yaLlego()) && unaSola('Carta Que No Llegó'), `${dijoQueNo}, ${ninguna}; ${cuantas('Carta Que No Llegó')}`);
  await esperarA(() => numero(`select count(*) from importacion_menu where estado in ('pendiente', 'procesando')`) === 0, { plazo: 20_000 });
  pagina.off('dialog', salir);
}
