const RAIZ = process.env.ARBOL;
const { abrirNavegador, prepararServidor, PersonalDeGuion, unirseEnPantalla, BARRA, decir } = await import(`${RAIZ}/frontend/scripts/comun.mjs`);
const servidor = await prepararServidor();
let navegador;
try {
  const personal = await PersonalDeGuion.entrar(servidor);
  navegador = await abrirNavegador();
  const enBase = (n) => servidor.sql(`select coalesce(string_agg(p.nombre||' x'||i.cantidad, ', '), 'nada') from item_orden i join orden_personal o on o.id=i.orden_id join sesion_grupal s on s.id=o.sesion_id join mesa t on t.id=s.mesa_id join platillo p on p.id=i.platillo_id where t.numero=${n} and i.estado='vigente'`).trim();
  const contexto = () => navegador.newContext({ viewport: { width: 390, height: 844 }, locale: 'es-MX', serviceWorkers: 'block' });

  // A1: primer «+» de la ronda, sin red (la petición no llega).
  for (const [i, sinRedMs] of [0, 4000].entries()) {
    const mesa = servidor.mesas()[i];
    const c = await contexto();
    const p = await c.newPage();
    await p.goto(`${servidor.origen}/m/${mesa.codigo}`);
    await unirseEnPantalla(p, (await personal.darEntrada(mesa.numero)).cifras);
    const mas = p.getByRole('button', { name: /^Agregar / }).first();
    await mas.waitFor();
    await p.waitForTimeout(1500);
    let corte = 0; let n = 0;
    await p.route('**/api/v1/p/**', async (ruta) => {
      const r = ruta.request();
      if (r.method() === 'POST' && r.url().includes('/orden/items') && ++n === 1) { corte = Date.now() + sinRedMs; return ruta.abort('internetdisconnected'); }
      if (Date.now() < corte) return ruta.abort('internetdisconnected');
      return ruta.fallback();
    });
    await mas.click();
    const textos = [];
    for (let t = 0; t < 24; t++) {
      await p.waitForTimeout(t < 8 ? 100 : 1000);
      const a = (await p.locator('[role=alert], [role=status]').allInnerTexts()).map((x) => x.trim()).filter(Boolean).join(' / ');
      if (a !== textos.at(-1)?.[1]) textos.push([t, a]);
    }
    decir(`A1 (sin red ${sinRedMs} ms): POSTs ${n}; base: ${enBase(mesa.numero)}; avisos en el tiempo: ${JSON.stringify(textos)}; «Quitar uno»: ${await p.getByRole('button', { name: /^Quitar uno/ }).count()}`);
    await c.close();
  }

  // B1: variante cómoda, dos toques en «Unirme» con la red lenta.
  servidor.sql(`update restaurante set variante_entrada='comoda'`);
  {
    const mesa = servidor.mesas()[3];
    const c = await contexto();
    const p = await c.newPage();
    await p.goto(`${servidor.origen}/m/${mesa.codigo}`);
    const mas = p.getByRole('button', { name: /^Agregar / });
    await mas.first().waitFor();
    const nombres = await mas.evaluateAll((l) => l.slice(0, 3).map((b) => b.getAttribute('aria-label')));
    await p.getByRole('button', { name: nombres[0] }).first().click();
    let posts = 0;
    await p.route('**/api/v1/p/sesion/entrar', async (ruta) => { posts++; await new Promise((x) => setTimeout(x, 6000)); return ruta.fallback(); });
    const unirme = p.getByRole('button', { name: /^Unirme a la mesa \d+$/ });
    await unirme.click();
    decir(`B1 tras el 1er toque, «+» a la vista: ${await mas.count()}`);
    await p.waitForTimeout(700);
    await unirme.click({ timeout: 3000 });
    await p.waitForTimeout(700);
    const hoja = p.getByRole('dialog');
    decir(`B1 tras el 2º toque: POSTs ${posts}; hoja: ${(await hoja.count()) ? (await hoja.innerText()).replace(/\s+/g, ' ').slice(0, 120) : 'ninguna'}`);
    if (await hoja.count()) { await hoja.getByRole('button', { name: 'Cerrar' }).click(); await hoja.waitFor({ state: 'hidden' }); }
    decir(`B1 con «Unirme» aún en camino, «+» a la vista: ${await mas.count()}`);
    await p.getByRole('button', { name: nombres[1] }).first().click({ timeout: 3000 });
    await p.waitForTimeout(600);
    decir(`B1 barra antes de entrar: ${(await p.getByRole('button', { name: /platillo/ }).allInnerTexts()).join(' | ').replace(/\s+/g, ' ')}`);
    await p.waitForTimeout(8000);
    decir(`B1 tocados: ${nombres[0]} y ${nombres[1]}; base: ${enBase(mesa.numero)}; barra: ${(await p.getByRole('button', { name: BARRA }).allInnerTexts()).join(' | ').replace(/\s+/g, ' ')}; avisos: ${(await p.locator('[role=alert]').allInnerTexts()).join(' / ')}`);
    await c.close();
  }
} finally { await navegador?.close(); await servidor.detener(); }
