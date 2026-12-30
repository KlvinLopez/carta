#!/usr/bin/env node
/**
 * TEMPORAL (T-4.137): repite un solo paso de `verificar-letra` para provocar sus rojos. No se integra.
 *
 * Hace dos copias con parches de `verificar-letra.mjs` y `letra-comensal.mjs` y corre la primera.
 *   QUE=cuenta | resultados   MINUTOS=20   FRENO=1 (Chromium: procesador frenado)
 */
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const aqui = (nombre) => fileURLToPath(new URL(nombre, import.meta.url));
const cambiar = (texto, de, a) => {
  if (!texto.includes(de)) throw new Error(`No está: ${de.slice(0, 60)}`);
  return texto.replace(de, () => a);
};

let guion = readFileSync(aqui('./verificar-letra.mjs'), 'utf8');
guion = cambiar(guion, "'./letra-comensal.mjs'", "'./_temporal-comensal.mjs'");
guion = cambiar(
  guion,
  "return { pagina, titulo, decirTodo, pantalla, medirBarraYTabla, ir, tocar, boton, hoja, esperarUnRato: () => esperar(RATO_MS) };",
  "return { pagina, titulo, decirTodo, pantalla, loQueSeVeia, medirBarraYTabla, ir, tocar, boton, hoja, esperarUnRato: () => esperar(RATO_MS) };",
);
const desde = guion.indexOf('    const delComensal = [...escenariosDelComensal');
const hasta = guion.indexOf('  } finally {\n    await navegador?.close();');
if (desde < 0 || hasta < 0) throw new Error('No está el final de main');
guion = `${guion.slice(0, desde)}    const escenarios = escenariosDelComensal(servidorComensal);
    const grupitos = [];
    for (let i = 0; i < escenarios.length; i++) grupitos.push(await abrirGrupo({ navegador, google, origenPanel, comensal: true }));
    const finales = await Promise.allSettled(escenarios.map((correr, i) => correr(grupitos[i])));
    for (const final of finales) if (final.status === 'rejected') console.error(limpio(final.reason?.stack ?? final.reason).split('\\n').slice(0, 12).join('\\n'));
    if (finales.some((final) => final.status === 'rejected')) process.exitCode = 1;
${guion.slice(hasta)}`;
guion = cambiar(guion, 'if (corridos === PASOS) console.log', 'if (corridos === 0) console.log');
guion = cambiar(guion, 'resumirMotor(corridos, PASOS);', '');

let comensal = readFileSync(aqui('./letra-comensal.mjs'), 'utf8');
comensal = cambiar(
  comensal,
  '  return [visitante, laMesa, laCuenta, laCaja, conLosTextos];',
  `  const QUE = process.env.QUE ?? 'cuenta';
  const fin = () => Date.now() + Number(process.env.MINUTOS ?? 20) * 60_000;
  const primera = (e) => String(e.message).replace(/\\x1b\\[[\\d;]*m/g, '').split('\\n').map((l) => l.trim()).filter(Boolean).slice(0, 4).join(' | ');
  const azar = (hasta) => new Promise((r) => setTimeout(r, Math.random() * hasta));
  const frenar = async (g) => {
    if (!process.env.FRENO) return;
    const cdp = await g.pagina.context().newCDPSession(g.pagina);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.FRENO) });
  };

  /** Cada teléfono, en su mesa y con su demora en lo que pide a la API: así cada uno junta las respuestas en otro orden. */
  const repetirLaCuenta = (numero, como, ruta, demora) => async (g) => {
    const { pagina, boton, hoja } = g;
    const personal = await entrarElPersonal(\`Caja \${numero}\`);
    const { ver, menu } = carta(g, numero);
    await sentarse(g, personal, numero);
    const ana = await acompanante(personal, numero, 'Ana Sofía de la Garza');
    await ana.agregar(platilloId('Mole negro de Oaxaca'), 1);
    await ana.agregar(platilloId('Esquites con tuétano'), 2);
    await ana.confirmar();
    await menu();
    await sinAvisos(g, 1);
    await ver('Chile en nogada').click();
    await boton(/^Agregar a mi orden/).click();
    await pagina.getByText('Agregado a tu orden').waitFor();
    await menu();
    await boton(/^Mi orden/).click();
    await boton('Confirmar mi orden').click();
    await hoja.getByText('Ronda 1:').waitFor();
    await atenderComandas(personal, numero, true);
    const d = await detalle(personal, numero);
    const deAna = d.miembros.find((m) => m.alias === 'Ana Sofía de la Garza');
    await delPersonal(personal, \`/miembros/\${deAna.id}/flotante\`, { sesion_id: d.mesa.sesion_id });
    if (demora) {
      await pagina.route(ruta, async (r) => {
        await azar(demora);
        await r.continue().catch(() => {});
      });
    }
    await frenar(g);
    const hasta = fin();
    let veces = 0;
    let rojos = 0;
    while (Date.now() < hasta) {
      const empezo = Date.now();
      for (const [donde, abrir] of [
        ['en mi orden', async () => {
          await menu();
          await sinAvisos(g, 1);
          await boton(/^Mi orden/).click();
          await hoja.getByRole('button', { name: /^Yo pago la de / }).waitFor();
        }],
        ['en mi cuenta', async () => {
          await abrirElCierre(g, numero);
          await hoja.getByRole('button', { name: /^Yo pago la de / }).waitFor();
        }],
      ]) {
        veces += 1;
        const t = Date.now();
        try {
          await abrir();
          if (Date.now() - t > 10_000) console.log(\`[\${como}] LENTO \${donde}, intento \${veces}: \${Date.now() - t} ms\`);
        } catch (e) {
          rojos += 1;
          console.log(\`[\${como}] ✗ \${donde}, intento \${veces}: \${primera(e)} · Se veía: \${await g.loQueSeVeia()}\`.replace(/\\/m\\/[A-Za-z0-9_-]{16,}/g, '/m/<codigo>'));
        }
      }
      if (veces % 20 === 0) console.log(\`[\${como}] \${veces} aperturas, \${rojos} rojos\`);
      // El límite es de 120 peticiones por minuto y persona: sin esto, a partir de la segunda vuelta todo es 429.
      await new Promise((r) => setTimeout(r, Math.max(0, 12_000 - (Date.now() - empezo))));
    }
    console.log(\`[\${como}] TOTAL \${veces} aperturas, \${rojos} rojos\`);
  };

  /** La forma de antes de quitar los filtros (\`localStorage.clear()\` y volver a abrir), leyendo lo guardado después. */
  const repetirElVacio = (numero) => async (g) => {
    const { pagina, boton, hoja } = g;
    const { codigo, ver, menu } = carta(g, numero);
    const leer = () => pagina.evaluate(() => localStorage.getItem('carta:filtros:v1'));
    const ponerLacteos = async () => {
      await boton(/^Filtros/).click();
      await hoja.getByRole('button', { name: /Lácteos/ }).click();
      await hoja.getByRole('button', { name: /^Ver \\d+ platillos$/ }).click();
      await pagina.getByText(/^Dice "/).first().waitFor();
    };
    const sinFiltros = async () => {
      await menu();
      await boton(/^Filtros/).waitFor();
      if ((await boton(/^Filtros, \\d+ activos$/).count()) > 0) {
        await boton(/^Filtros/).click();
        await hoja.getByRole('button', { name: 'Quitar filtros' }).click();
        await hoja.getByRole('button', { name: /^Ver \\d+ platillos$/ }).click();
      }
      await boton(/^Filtros$/).waitFor();
    };
    const buscarNada = async () => {
      await pagina.getByRole('searchbox', { name: 'Buscar en el menú' }).fill('zzzzzz');
      await pagina.getByText(/^No encontramos platillos con/).waitFor({ timeout: 8000 });
    };
    const cuenta = {};
    const anotar = (clave) => (cuenta[clave] = (cuenta[clave] ?? 0) + 1);
    await frenar(g);
    const hasta = fin();
    for (let i = 1; Date.now() < hasta; i += 1) {
      // Como queda la pantalla anterior a «sin resultados»: el detalle de un platillo, con «Lácteos» puesto. O, una de cada
      // dos, el menú filtrado, que es como queda antes de la otra pantalla que limpiaba igual.
      const enDetalle = i % 2 === 0;
      try {
        await sinFiltros();
        await ponerLacteos();
        if (enDetalle) {
          await ver('Sopa de tortilla').click();
          await boton(/^Agregar a mi orden/).waitFor();
        }
        await menu();
        const antes = await leer();
        await pagina.evaluate(() => localStorage.clear());
        const borrado = await leer();
        await menu();
        const despues = await leer();
        const rotulo = await boton(/^Filtros/).getAttribute('aria-label').catch(() => null);
        anotar(\`\${enDetalle ? 'desde el detalle' : 'desde el menú'}: vueltas\`);
        if (despues !== null) {
          anotar(\`\${enDetalle ? 'desde el detalle' : 'desde el menú'}: sobrevivió al borrado\`);
          console.log(\`[vacío] vuelta \${i} (\${enDetalle ? 'detalle' : 'menú'}): antes \${antes}, tras borrar \${borrado}, tras recargar \${despues}, botón «\${rotulo}»\`);
        }
        await buscarNada().catch(async (e) => {
          anotar(\`\${enDetalle ? 'desde el detalle' : 'desde el menú'}: sin el texto esperado\`);
          console.log(\`[vacío] ✗ vuelta \${i}: \${primera(e)} · Se veía: \${await g.loQueSeVeia()}\`.replace(/\\/m\\/[A-Za-z0-9_-]{16,}/g, '/m/<codigo>'));
        });
        // El control: la forma de ahora.
        await sinFiltros();
        await buscarNada().catch(async (e) => {
          anotar('control: sin el texto esperado');
          console.log(\`[vacío] ✗ control \${i}: \${primera(e)} · Se veía: \${await g.loQueSeVeia()}\`.replace(/\\/m\\/[A-Za-z0-9_-]{16,}/g, '/m/<codigo>'));
        });
        anotar('control: vueltas');
      } catch (e) {
        anotar('otro fallo');
        console.log(\`[vacío] otro fallo en la vuelta \${i}: \${primera(e)} · Se veía: \${await g.loQueSeVeia()}\`.replace(/\\/m\\/[A-Za-z0-9_-]{16,}/g, '/m/<codigo>'));
      }
      if (i % 10 === 0) console.log(\`[vacío] \${JSON.stringify(cuenta)}\`);
    }
    console.log(\`[vacío] TOTAL \${JSON.stringify(cuenta)}\`);
  };

  /** ¿Quién tenía el foco cuando se escribió? Una traza dentro de la página, y la forma más expuesta: abrir y escribir sin más. */
  const repetirElFoco = (numero) => async (g) => {
    const { pagina } = g;
    const { menu } = carta(g, numero);
    await pagina.addInitScript(() => {
      const traza = (window.__traza = []);
      const nombre = (n) => (n && n.tagName ? n.tagName.toLowerCase() + (n.type === 'search' ? '[buscar]' : '') : String(n));
      const anotar = (que, de) => traza.push(Math.round(performance.now()) + ' ' + que + (de === undefined ? '' : ' ' + de));
      document.addEventListener('focusin', (e) => anotar('foco', nombre(e.target)), true);
      document.addEventListener('input', (e) => anotar('input', JSON.stringify(e.target.value)), true);
      let campo = null;
      new MutationObserver(() => {
        const ahora = document.querySelector('input[type="search"]');
        if (ahora !== campo) anotar(campo ? (ahora ? 'buscador OTRO' : 'buscador quitado') : 'buscador puesto');
        campo = ahora;
      }).observe(document, { childList: true, subtree: true });
    });
    await frenar(g);
    const hasta = fin();
    const cuenta = { sinEsperar: 0, sinEsperarPerdido: 0, sinEsperarFocoTarde: 0, esperandoElTitulo: 0, esperandoPerdido: 0 };
    let dichos = 0;
    for (let i = 1; Date.now() < hasta; i += 1) {
      const espera = i % 2 === 0;
      try {
        await menu();
        if (espera) await pagina.locator('main h1:focus').waitFor();
        const campo = pagina.getByRole('searchbox', { name: 'Buscar en el menú' });
        await campo.fill('zzzzzz');
        await new Promise((r) => setTimeout(r, 150));
        const valor = await campo.inputValue();
        const traza = await pagina.evaluate(() => window.__traza);
        const escrito = traza.findIndex((t) => / foco input\\[buscar\\]/.test(t));
        const tarde = traza.slice(escrito + 1).some((t) => / foco h1$/.test(t));
        if (espera) {
          cuenta.esperandoElTitulo += 1;
          if (valor !== 'zzzzzz') cuenta.esperandoPerdido += 1;
        } else {
          cuenta.sinEsperar += 1;
          if (valor !== 'zzzzzz') cuenta.sinEsperarPerdido += 1;
          if (tarde) cuenta.sinEsperarFocoTarde += 1;
        }
        if ((valor !== 'zzzzzz' || tarde) && dichos < 12) {
          dichos += 1;
          console.log('[foco] vuelta ' + i + (espera ? ' (esperando el título)' : ' (sin esperar)') + ': valor=' + JSON.stringify(valor) + ' traza: ' + traza.join(' · '));
        }
      } catch (e) {
        console.log('[foco] otro fallo en la vuelta ' + i + ': ' + primera(e));
      }
      if (i % 200 === 0) console.log('[foco] ' + JSON.stringify(cuenta));
    }
    console.log('[foco] TOTAL ' + JSON.stringify(cuenta));
  };

  if (QUE === 'foco') return [repetirElFoco(2)];
  if (QUE === 'resultados') return [repetirElVacio(2)];
  return [
    repetirLaCuenta(5, 'tal cual', '**/api/v1/p/**', 0),
    repetirLaCuenta(4, 'todo tarda', '**/api/v1/p/**', 2500),
    repetirLaCuenta(6, 'la cuenta tarda', '**/api/v1/p/cuenta', 6000),
    repetirLaCuenta(7, 'la mesa tarda', '**/api/v1/p/sesion', 6000),
  ];`,
);

writeFileSync(aqui('./_temporal-guion.mjs'), guion);
writeFileSync(aqui('./_temporal-comensal.mjs'), comensal);
const r = spawnSync(process.execPath, [aqui('./_temporal-guion.mjs')], { stdio: 'inherit' });
if (!process.env.DEJAR) for (const nombre of ['./_temporal-guion.mjs', './_temporal-comensal.mjs']) rmSync(aqui(nombre), { force: true });
process.exit(r.status ?? 1);
