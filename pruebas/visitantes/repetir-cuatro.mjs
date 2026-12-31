#!/usr/bin/env node
/**
 * Lo que hicieron sospechar los cuatro visitantes del 29 de diciembre, repetido sin modelo y con sus situaciones vecinas
 * (T-4.68, AC-46.8): el contador de «Mi mesa» y qué queda a la vista de lo pedido en cada fase, el aviso «Agregado a tu
 * orden», qué dice la cuenta cerrada, qué crece con la letra del teléfono, la cuenta de «Entraron N de M» y la pestaña
 * «Turno» con una mesa abierta. Imprime lo que mide y, si se le da un archivo, lo deja para los informes.
 *
 *   NODE_PATH="$(npm root -g)" node pruebas/visitantes/repetir-cuatro.mjs [<archivo>.json]
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

import { abrirNavegador, ClienteHttp, ComensalHttp, confirmarMiOrden, decir, esperar, esperarA, MI_MESA, paginaAbierta, PersonalDeGuion, PIN_DESARROLLO, prepararServidor, RAIZ, secreto, unirseEnPantalla } from '../../frontend/scripts/comun.mjs';
import { loQueNoDebeSalir } from '../../frontend/scripts/verificar-todo.mjs';

import { autorizarAparato, consultas, OPCIONES_LOCALES } from './mundo.mjs';
import { ALTO, ANCHO } from './telefono.mjs';

/** La letra agrandada del teléfono, en %. */
const LETRA_GRANDE = 150;

/** Los textos que caen dentro de la ventana, con su tamaño de letra. Lo que tapa una hoja o una página no cuenta. */
const visibles = () => {
  const dentro = (r) => r.width > 1 && r.height > 1 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
  const hoja = [...document.querySelectorAll('[role="dialog"]')].filter((e) => e.getClientRects().length > 0).at(-1);
  const raiz = hoja ?? document.querySelector('main[data-pagina]') ?? document.body;
  const textos = [];
  const nodos = document.createTreeWalker(raiz, NodeFilter.SHOW_TEXT);
  for (let nodo = nodos.nextNode(); nodo; nodo = nodos.nextNode()) {
    const padre = nodo.parentElement;
    const texto = nodo.textContent.trim();
    if (!texto || !padre) continue;
    const estilo = getComputedStyle(padre);
    if (estilo.visibility === 'hidden') continue;
    const caja = padre.getBoundingClientRect();
    if (caja.width <= 1 || caja.height <= 1) continue;
    let opacidad = 1;
    for (let e = padre; e; e = e.parentElement) opacidad *= Number(getComputedStyle(e).opacity);
    if (opacidad < 0.1) continue;
    const rango = document.createRange();
    rango.selectNodeContents(nodo);
    if ([...rango.getClientRects()].some(dentro)) textos.push({ texto, px: Number.parseFloat(estilo.fontSize) });
  }
  return textos;
};
const soloTexto = async (pagina) => (await pagina.evaluate(visibles)).map((t) => t.texto);

const servidor = await prepararServidor();
const navegador = await abrirNavegador(OPCIONES_LOCALES());
const medido = {
  commit: execFileSync('git', ['log', '-1', '--format=%h', '--', 'app', 'frontend/src'], { cwd: RAIZ, encoding: 'utf8' }).trim(),
  fecha: new Date().toISOString().slice(0, 10),
  ancho: ANCHO,
  alto: ALTO,
  letraPct: LETRA_GRANDE,
};
try {
  secreto(PIN_DESARROLLO, 'pin');
  const abrirContexto = () => navegador.newContext({ viewport: { width: ANCHO, height: ALTO }, deviceScaleFactor: 1, hasTouch: true, isMobile: true, locale: 'es-MX', timezoneId: 'America/Mexico_City' });
  const boton = (pagina, nombre) => pagina.getByRole('button', typeof nombre === 'string' ? { name: nombre, exact: true } : { name: nombre });
  const quieta = async (pagina) => {
    await esperar(300);
    await pagina.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity));
  };
  const ponerLetra = async (contexto, pagina, letra) => {
    const sesion = await contexto.newCDPSession(pagina);
    await sesion.send('Page.enable');
    await sesion.send('Page.setFontSizes', { fontSizes: { standard: Math.round((16 * letra) / 100), fixed: Math.round((13 * letra) / 100) } });
    await quieta(pagina);
  };

  const mesero = await PersonalDeGuion.entrar(servidor, { persona: 'Chema', aparato: 'El que da las entradas' });
  const c = consultas(servidor);
  const codigo = (numero) => servidor.mesas().find((m) => m.numero === numero).codigo;
  const actuar = async (ruta, cuerpo) => {
    const r = await mesero.http.pedir('POST', ruta, cuerpo);
    if (r.estado !== 200 && r.estado !== 201) throw new Error(`${ruta.replace(/[0-9a-f-]{36}/g, '…')}: HTTP ${r.estado}.`);
  };
  const comanda = (numero) => c.comandas(c.sesion(c.mesa(numero))).at(-1);

  // ── La orden de quien pide, fase por fase, con uno y con dos en la mesa ─────────────────────────────────────
  const fases = [];
  let letras = null;
  let agregado = null;
  let cuenta = null;
  for (const [numero, cuantos] of [
    [5, 1],
    [6, 2],
  ]) {
    const contexto = await abrirContexto();
    const pagina = await contexto.newPage();
    await pagina.goto(`${servidor.origen}/m/${codigo(numero)}`);
    const { cifras } = await mesero.darEntrada(numero);
    await unirseEnPantalla(pagina, cifras);
    const otros = [];
    for (let i = 1; i < cuantos; i += 1) otros.push(await ComensalHttp.sentar(servidor, mesero, { numero, codigo: codigo(numero) }));

    const plato = pagina.getByRole('button', { name: /Guacamole de la casa/ }).or(pagina.getByRole('link', { name: /Guacamole de la casa/ })).first();
    await plato.click();
    const agregar = boton(pagina, /^Agregar · /);
    await agregar.waitFor();
    await quieta(pagina);
    await agregar.click();
    if (!agregado) {
      const inicio = Date.now();
      const aviso = async () => (await soloTexto(pagina)).includes('Agregado a tu orden');
      const salio = await esperarA(aviso, { plazo: 3000, paso: 50 });
      const visto = Date.now() - inicio;
      await esperarA(async () => !(await aviso()), { plazo: 8000, paso: 50 });
      const seFue = Date.now() - inicio;
      const pie = await pagina.evaluate(() => {
        const p = [...document.querySelectorAll('p[role="status"]')].find((e) => e.textContent.trim() === 'Agregado a tu orden');
        const b = [...document.querySelectorAll('button')].find((e) => e.getAttribute('aria-label')?.startsWith('Ver mi orden'));
        return { huecoPx: p ? Math.round(p.getBoundingClientRect().width) : 0, verMiOrdenX: b ? Math.round(b.getBoundingClientRect().left) : null };
      });
      agregado = { salio, seVioMs: visto, seFueMs: seFue, ...pie, despues: (await soloTexto(pagina)).filter((t) => /orden|\d/i.test(t)) };
      decir(`«Agregado a tu orden»: ${salio ? `se ve y se va a los ${seFue} ms` : 'NO se vio'}; después queda un hueco de ${pie.huecoPx} px y a la vista: ${agregado.despues.join(' / ')}.`);
    }
    await boton(pagina, /^Ver mi orden/).click();
    await paginaAbierta(pagina, MI_MESA);
    const mirar = async (fase) => {
      await quieta(pagina);
      const textos = await soloTexto(pagina);
      const listos = textos.join(' ').match(/\d+ de \d+ listos/)?.[0] ?? null;
      const fila = { comensales: cuantos, fase, listos, veLoQuePidio: textos.some((t) => t.includes('Guacamole de la casa')), vePrecio: textos.some((t) => t.includes('$')), ronda: textos.filter((t) => /ya tiene la orden|preparando|entregada|sirvió/.test(t)).join(' ') };
      fases.push(fila);
      decir(`${cuantos} en la mesa, ${fase}: «${listos ?? 'sin contador'}» · lo que pidió ${fila.veLoQuePidio ? 'a la vista' : 'NO está'} · precio ${fila.vePrecio ? 'a la vista' : 'NO está'} · ${fila.ronda || 'sin ronda'}`);
      return textos;
    };
    await mirar('armando');
    await confirmarMiOrden(pagina);
    if (otros.length > 0) {
      await boton(pagina, 'Cambiar orden').waitFor();
      await mirar('confirmó, falta la otra persona');
      for (const otro of otros) {
        await otro.agregar(c.platillos()[2]);
        await otro.confirmar();
      }
    }
    await pagina.getByText('Tu mesero ya tiene la orden').waitFor({ timeout: 15_000 });
    await mirar('ronda enviada');
    await actuar(`/comandas/${comanda(numero).id}/atender`);
    await pagina.getByRole('heading', { name: /se está preparando/ }).waitFor({ timeout: 15_000 });
    await mirar('en preparación');
    await actuar(`/comandas/${comanda(numero).id}/servir`);
    await pagina.getByRole('heading', { name: /Comida entregada|ya se sirvió/ }).waitFor({ timeout: 15_000 });
    await mirar('servida');

    if (!cuenta) {
      // Con lo pedido ya enviado, «Cerrar mi cuenta» está en la campana (B67).
      await esperar(700); // lo que acaba de cambiar no atiende toques
      if ((await boton(pagina, 'Cerrar mi cuenta').count()) === 0) await boton(pagina, /^Pedir algo al mesero/).click();
      await boton(pagina, 'Cerrar mi cuenta').click();
      await pagina.getByRole('heading', { name: '¿Dejas propina?' }).waitFor();
      await quieta(pagina);

      // Qué crece con la letra del teléfono, en dos pantallas de la misma persona.
      const crecen = async (que) => {
        const tomar = async (letra) => {
          await ponerLetra(contexto, pagina, letra);
          // Lo mismo puede estar dos veces («Cerrar mi cuenta» es título y botón): cada una con la suya, por orden.
          const veces = new Map();
          return (await pagina.evaluate(visibles)).map(({ texto, px }) => {
            veces.set(texto, (veces.get(texto) ?? 0) + 1);
            return { texto, px, cual: `${texto}#${veces.get(texto)}` };
          });
        };
        const chica = await tomar(100);
        const grande = new Map((await tomar(LETRA_GRANDE)).map((t) => [t.cual, t.px]));
        await ponerLetra(contexto, pagina, 100);
        const comparables = chica.filter((t) => grande.has(t.cual));
        const fijos = [...new Set(comparables.filter((t) => grande.get(t.cual) <= t.px).map((t) => t.texto))];
        letras.push({ pantalla: que, comparados: new Set(comparables.map((t) => t.texto)).size, noCrecen: fijos });
        decir(`Letra al ${LETRA_GRANDE} %, ${que}: de ${new Set(comparables.map((t) => t.texto)).size} textos no crecen ${fijos.length}: ${fijos.join(' / ')}`);
      };
      letras = [];
      await crecen('Cerrar mi cuenta');
      await pagina.getByRole('button', { name: '10 %', exact: true }).or(pagina.getByRole('radio', { name: '10 %' })).first().click();
      await boton(pagina, 'Cerrar mi cuenta').last().click();
      await pagina.getByText('Cerraste tu cuenta.').waitFor({ timeout: 15_000 });
      await quieta(pagina);
      const textos = await soloTexto(pagina);
      cuenta = { aLaVista: textos, diceComoSePaga: textos.some((t) => /efectivo|tarjeta|caja|cobrar|se acerc|a tu mesa|en camino/i.test(t)) };
      decir(`Cuenta recién cerrada, a la vista: ${textos.join(' / ')}. ${cuenta.diceComoSePaga ? 'Dice' : 'NO dice'} cómo se paga.`);
      await crecen('Mi cuenta, cerrada');
    }
    await contexto.close();
  }
  Object.assign(medido, { agregado, fases, cuentaCerrada: cuenta, letra: letras });

  // ── «Entraron N de M» junto a «N comensales», en la lista de mesas (desde T-4.129 la lista ya no lo dice) ──────────────────────────────────────────
  const contexto = await abrirContexto();
  const pagina = await contexto.newPage();
  await autorizarAparato(servidor, pagina, 'Teléfono de Marisol');
  await boton(pagina, 'Entrar como Marisol').tap();
  for (const digito of PIN_DESARROLLO) await boton(pagina, digito).tap();
  await boton(pagina, 'Entrar').tap();
  await boton(pagina, /^Mesa 1, /).waitFor();

  let sentados = [];
  const unaLlave = async (numero, cuantos) => {
    const { cifras } = await mesero.darEntrada(numero);
    for (let i = 0; i < cuantos; i += 1) {
      const comensal = new ComensalHttp(new ClienteHttp(`${servidor.origen}/api/v1/p`, servidor.puerto));
      const r = await comensal.http.pedir('POST', '/sesion/entrar', { codigo_mesa: codigo(numero), cifras });
      if (r.estado !== 200 && r.estado !== 201) throw new Error(`unirse a la mesa ${numero}: HTTP ${r.estado}`);
      sentados.push(comensal);
    }
  };
  // La ronda ya enviada, como la vio la dueña.
  const pedirTodos = async () => {
    for (const comensal of sentados) await comensal.agregar(c.platillos()[0]);
    for (const comensal of sentados) await comensal.confirmar();
    sentados = [];
  };
  await unaLlave(1, 2);
  await pedirTodos();
  await unaLlave(3, 1);
  await unaLlave(3, 1);
  await pedirTodos();
  const tarjeta = async (numero) => (await pagina.locator('[data-estado]').filter({ has: boton(pagina, new RegExp(`^Mesa ${numero}, `)) }).first().innerText()).split('\n').map((t) => t.trim()).filter(Boolean).join(' · ');
  const llegaron = await esperarA(async () => (await tarjeta(1)).includes('2\u00a0personas') && (await tarjeta(3)).includes('2\u00a0personas'), { plazo: 15_000 });
  if (!llegaron) throw new Error('La lista de mesas no enseñó a los dos comensales.');
  medido.entradas = [
    { que: 'dos personas con la misma llave', tarjeta: await tarjeta(1) },
    { que: 'dos personas, una llave para cada una', tarjeta: await tarjeta(3) },
  ];
  for (const e of medido.entradas) decir(`${e.que}: «${e.tarjeta}»`);

  // ── La pestaña «Turno» con una mesa abierta ─────────────────────────────────────────────────────────────────
  const seVe = async () => {
    await quieta(pagina);
    const textos = await soloTexto(pagina);
    const activa = await pagina.getByRole('group', { name: 'Secciones' }).locator('[aria-pressed="true"]').innerText();
    return { pestanaMarcada: activa.trim(), pantalla: textos.includes('Turno de hoy') ? 'Turno de hoy' : (await pagina.locator('section[aria-label^="Mesa "]').count()) > 0 ? 'el detalle de la mesa' : 'la lista de mesas' };
  };
  const secciones = pagina.getByRole('group', { name: 'Secciones' });
  const pestana = [];
  const anotar = async (que) => {
    const visto = { que, ...(await seVe()) };
    pestana.push(visto);
    decir(`${que}: marcada «${visto.pestanaMarcada}», se ve ${visto.pantalla}.`);
  };
  await secciones.getByText('Turno', { exact: true }).tap();
  await anotar('control: «Turno» desde la lista');
  await secciones.getByText('Mesas', { exact: true }).tap();
  await anotar('control: «Mesas» desde el turno');
  await boton(pagina, /^Mesa 1, /).tap();
  await pagina.locator('section[aria-label="Mesa 1"]').waitFor();
  await secciones.getByText('Mesas', { exact: true }).tap();
  await anotar('con una mesa abierta, «Mesas»');
  // Desde T-4.129 (B60) eso lleva a la lista: se vuelve a abrir la mesa antes de tocar «Turno».
  await boton(pagina, /^Mesa 1, /).tap();
  await pagina.locator('section[aria-label="Mesa 1"]').waitFor();
  await secciones.getByText('Turno', { exact: true }).tap();
  await anotar('con una mesa abierta, «Turno»');
  // Y eso lleva al turno: se vuelve a la mesa con «atrás» y desde ella «← Mesas».
  await pagina.goBack();
  await anotar('y «atrás»');
  await boton(pagina, '← Mesas').tap();
  await anotar('y después «← Mesas»');
  medido.pestana = pestana;

  // ── Lo que el menú sabe del picante ─────────────────────────────────────────────────────────────────────────
  const [total, conNivel, conEtiqueta] = servidor
    .sql(`select count(*), count(*) filter (where p.nivel_picante > 0), count(*) filter (where p.etiquetas::text ilike '%picante%') from platillo p join restaurante r on r.id = p.restaurante_id where r.slug = 'la-ceiba' and p.activo`)
    .split('|')
    .map(Number);
  medido.picante = { platillos: total, conNivel, conEtiqueta };
  decir(`Picante: de ${total} platillos, ${conNivel} con nivel y ${conEtiqueta} con la etiqueta.`);

  if (process.argv[2]) {
    // AC-46.10: lo que se guarda no lleva códigos, cifras, PIN ni pases.
    const escrito = `${JSON.stringify(medido, null, 2)}\n`;
    const hallado = loQueNoDebeSalir(escrito, servidor.mesas().map((m) => m.codigo));
    if (hallado.length > 0) throw new Error(`Lo medido no se guarda, lleva: ${hallado.join(', ')}.`);
    writeFileSync(process.argv[2], escrito);
  }
} finally {
  await navegador.close();
  await servidor.detener();
}
