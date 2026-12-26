/**
 * La comanda que se ve, desaparece y vuelve (T-4.95): una tableta con **la línea abierta en el worker atrasado**, lo que
 * el paso M de `verificar-personal.mjs` no ejerce. Algo la hace leer y le contesta el que va al día: ve la comanda y
 * suena. La repetición pide lo último que anunció su línea, que es lo de antes, y se la contesta el atrasado: la comanda
 * desaparece hasta que ese worker se entera. Al volver no es nueva: no suena otra vez.
 *
 * Lo usan el paso Q de `verificar-personal.mjs` y `docs/plan/perf/2026-12-26-suena-una-vez/desaparicion.mjs`, que mide
 * cuánto dura.
 */
import { abrirIntermediario, enSuMemoria, esperarA, sinEnterarse } from './comun.mjs';

const RUTA_LINEA = '/api/v1/op/eventos';
const LECTURAS = ['/api/v1/op/mesas', '/api/v1/op/comandas'];

/** En la página: a qué hora empezó y dejó de verse la «Comanda lista» de una mesa. No se le escapa un parpadeo. */
function vigilarComanda(numero) {
  window.__vigia?.disconnect();
  const mirar = () => {
    const dice = document.querySelector(`button[aria-label^="Mesa ${numero},"]`)?.getAttribute('aria-label') ?? '';
    return { t: Date.now(), ve: dice.includes('Comanda lista'), dice };
  };
  window.__veces = [mirar()];
  window.__vigia = new MutationObserver(() => {
    const ahora = mirar();
    if (ahora.ve !== window.__veces.at(-1).ve) window.__veces.push(ahora);
  });
  window.__vigia.observe(document.body, { subtree: true, childList: true, attributes: true });
}

/**
 * Abre la tableta. `entrar(pagina, origen)` la deja en las mesas, y su contexto cuenta los tonos en `window.__tonos`;
 * `atrasoMs` es lo que tarda en enterarse la API `atrasada`. `vivir` hace una vuelta; `cerrar` la quita.
 */
export async function abrirTabletaAtrasada({ contexto, servidor, atrasada, atrasoMs, entrar }) {
  let suAparato = null;
  /** Cuántas lecturas de cada ruta contesta todavía el que va al día; las siguientes, el atrasado. */
  let alDia = Infinity;
  let quedan = {};
  let perder = null;
  let cortes = 0;
  const inter = await abrirIntermediario(servidor, RUTA_LINEA, (peticion) => {
    // En WebKit por el frente pasan todas las páginas abiertas: sólo se mueve lo de este aparato.
    if (suAparato === null || !peticion.headers.cookie?.includes(suAparato)) return undefined;
    const ruta = peticion.url.split('?')[0];
    if (perder?.(peticion.method, ruta)) {
      cortes += 1;
      return 'cortar';
    }
    if (ruta === RUTA_LINEA) return atrasada.puerto;
    if (peticion.method !== 'GET' || !LECTURAS.includes(ruta)) return undefined;
    quedan[ruta] = (quedan[ruta] ?? alDia) - 1;
    return quedan[ruta] >= 0 ? undefined : atrasada.puerto;
  });
  const pagina = await contexto.newPage();
  await entrar(pagina, inter.origen);
  suAparato = (await contexto.cookies()).find((c) => c.name === 'carta_aparato').value;
  await pagina.reload(); // ahora sí, con la línea en el atrasado
  await pagina.getByRole('heading', { name: 'Mesas' }).waitFor();
  const conLinea = await esperarA(() => inter.lineas.at(-1)?.dijo.some((m) => m.evento === 'hola') && !inter.lineas.at(-1).cerrada, { plazo: 10_000 });
  if (!conLinea) throw new Error('La tableta no abrió su línea en el worker atrasado.');
  await pagina.mouse.click(5, 5); // sin un toque desde su última carga, el navegador no la deja sonar

  /**
   * `escribir` manda la comanda de la mesa `numero`, que ya no debe tener ninguna lista. `llamada` es la mesa cuya llamada se
   * toca (la petición se pierde, y la pantalla relee por su cuenta); sin ella, vuelve la red. Las horas, desde la escritura.
   * `cortes`: las veces que se perdió esa acción. Con `llamada`, alguna, o lo que la hizo leer fue otra cosa. Puede ser más de
   * una con un solo toque: Chromium repite por su cuenta la petición que se corta en una conexión que ya había usado.
   */
  async function vivir({ numero, escribir, llamada }) {
    [alDia, quedan, cortes] = [Infinity, {}, 0];
    const boton = llamada && pagina.getByRole('button', { name: `Atender la llamada de la mesa ${llamada}` });
    if (boton) await boton.waitFor({ timeout: 10_000 });
    // El atrasado se entera de lo de antes y se queda con su copia, que ya no es reciente (0.25 s) cuando se escribe.
    await pagina.waitForTimeout(atrasoMs + 700);
    for (const ruta of LECTURAS) await enSuMemoria(pagina, atrasada, ruta);
    await pagina.waitForTimeout(400);
    await pagina.evaluate(vigilarComanda, numero);
    if (await pagina.evaluate(() => window.__veces[0].ve)) throw new Error(`La mesa ${numero} ya tenía una comanda lista.`);
    const sonaba = await pagina.evaluate(() => window.__tonos);
    const linea = inter.lineas.at(-1);
    const { atrasada: ibaAtrasada, en } = await sinEnterarse({ pagina, otra: atrasada, ruta: LECTURAS[1], escribir });
    [alDia, quedan] = [1, {}];
    if (boton) {
      perder = (metodo, ruta) => metodo === 'POST' && ruta.includes('/llamadas/');
      await boton.click();
    } else await pagina.evaluate(() => window.dispatchEvent(new Event('online')));
    const veces = () => pagina.evaluate(() => window.__veces);
    await esperarA(async () => (await veces()).length >= 4, { plazo: atrasoMs + 3000, paso: 50 }).catch(() => undefined);
    await pagina.waitForTimeout(1000); // por si suena otra vez
    perder = null;
    const visto = await veces();
    const [, vio, seFue, volvio] = visto.map((v) => v.t - en);
    const avisoEn = linea.dijo.find((m) => m.evento === 'cambio' && m.t >= en)?.t;
    return { ibaAtrasada, cortes, vio, seFue, volvio, seLoDijoLaLinea: avisoEn && avisoEn - en, tonos: (await pagina.evaluate(() => window.__tonos)) - sonaba, dice: visto.map((v) => v.dice) };
  }

  return {
    vivir,
    cerrar: async () => {
      await contexto.close();
      inter.dejar();
    },
  };
}
