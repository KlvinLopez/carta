#!/usr/bin/env node
/**
 * Deslizar lo que hay encima del menú en el iPhone (T-4.100): ¿el dedo mueve lo de encima o lo de atrás?
 *
 * `PASOS=carta`: «Mi mesa» y «Mi cuenta», que son páginas (T-4.147), y «Agregar a alguien», una hoja encima de una página. El
 * dedo empieza en cada parte, recién abierta, y se mide cuánto se movió cada cosa. `PASOS=teclado`: sólo lo que mueve el menú
 * sin deslizar (escribir una nota y volver, «Filtros» y volver de un platillo). `PASOS=resto`: lo que va después de los sitios
 * (una hoja que cabe entera, la nota que no cabe y ampliar).
 * `PASOS=paginas`: el control, dos páginas que no son de Carta con una hoja igual, una con el fondo suelto y otra con el
 * fondo quieto. Con los mismos gestos, en la primera lo de atrás se tiene que mover y en la segunda no: así se sabe que el
 * guion distingue.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { comun, decir, esperar, esperarA, levantar, SALIDA } from './entorno.mjs';
import { abrirLaNota, abrirMiMesa, abrirTelefono, escanear, pasosDe, traerALaVista, unirseConElQr } from './telefono.mjs';

const PASOS = (process.env.PASOS || 'carta').split(',');
const VUELTAS = Number(process.env.VUELTAS ?? '5');
const PLATILLO = 'Guacamole de la casa';
const NOTA = { campo: 'Nota para la cocina' };
/** Lo que deja un solo platillo de la semilla. */
const FILTRO = ['Temporada'];
/** Dónde está el menú cuando se abre lo de encima. */
const ARRIBA = 300;
const { frente, servidor, apagar } = await levantar();
let telefono;
const { paso, foto, pasos } = pasosDe(() => telefono, SALIDA);
const resultados = [];
const medidas = [];
const comprobar = (nombre, bien, detalle = '') => {
  resultados.push({ nombre, bien, detalle });
  decir(`  ${bien ? '✓' : '✗'} ${nombre}${detalle ? `: ${detalle}` : ''}`);
};

/**
 * Lo que hay encima del menú, en la medida de la página: la hoja o, sin ella, «Mi mesa» o «Mi cuenta». El botón de su
 * encabezado sirve de referencia para pasarlo a la pantalla.
 */
const mide = () =>
  telefono.mirar(() => {
    const pagina = document.querySelector('main[data-pagina]');
    const dialogo = document.querySelector('[role="dialog"]') ?? pagina;
    const loQueSeDesliza = (e) => (e ? [...e.querySelectorAll('*')].find((x) => getComputedStyle(x).overflowY === 'auto') : null);
    const contenido = loQueSeDesliza(dialogo);
    const caja = (e) => (e ? (({ top, bottom }) => ({ top, bottom }))(e.getBoundingClientRect()) : null);
    const boton = (texto) => caja([...dialogo.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(texto)));
    return {
      hoja: contenido.scrollTop,
      sobra: contenido.scrollHeight - contenido.clientHeight,
      // Con el cuerpo fijo la página no se desplaza: se mueve si cambia dónde está lo de atrás.
      // Detrás de una hoja puede haber además una página, con lo suyo.
      menu: -(document.getElementById('app') ?? document.body).getBoundingClientRect().top + (pagina && pagina !== dialogo ? loQueSeDesliza(pagina).scrollTop : 0),
      vista: window.visualViewport.offsetTop,
      dialogo: caja(dialogo),
      contenido: caja(contenido),
      cerrar: caja(dialogo.querySelector('header button, [aria-label^="Cerrar"]')),
      nota: caja(dialogo.querySelector('input[data-nota], input')),
      gente: caja(dialogo.querySelector('[aria-label="Comensales en la mesa"]')),
      confirmar: boton('Confirmar'),
      pie: caja(dialogo.querySelector('[data-pie]')),
    };
  });
const medio = (c) => (c.top + c.bottom) / 2;
const enElFinal = () =>
  telefono.mirar(() => {
    const encima = document.querySelector('[role="dialog"]') ?? document.querySelector('main[data-pagina]');
    const c = [...encima.querySelectorAll('*')].find((e) => getComputedStyle(e).overflowY === 'auto');
    c.scrollTop = c.scrollHeight;
  });

/**
 * Un gesto: `desde` dice dónde empieza el dedo según lo medido, `hacia` cuánto recorre (negativo, sube). `antes` deja lo de
 * encima como haga falta. Devuelve cuánto se movió cada cosa.
 */
async function unGesto({ referencia, desde, hacia = -220, antes, conTeclado = false }) {
  await antes?.();
  const primero = await mide();
  const donde = desde(primero);
  if (donde === null || Number.isNaN(donde)) throw new Error('No hay desde dónde deslizar.');
  const y = (await telefono.aPantalla(referencia, primero.cerrar.top))(donde);
  await telefono.deslizar(y, Math.max(75, y + hacia));
  await esperar(1200);
  const luego = await mide();
  // En iOS 18 el teclado se guarda al deslizar, y lo visible vuelve a su sitio: eso no es lo de atrás moviéndose.
  const seGuardo = Boolean(conTeclado && !(await telefono.tecladoALaVista()));
  const visible = seGuardo ? 0 : luego.vista - primero.vista;
  return { y, primero, luego, seGuardo, hoja: Math.round(luego.hoja - primero.hoja), menu: Math.round(luego.menu - primero.menu + visible) };
}
const cuenta = (lista, cual) => `${lista.filter(cual).length} de ${lista.length}`;
/** Repite un caso y dice si lo de atrás se quedó quieto; con `baja`, también si lo de encima se movió. */
const alCerrar = [];
const dondeEstaElMenu = () => telefono.mirar(() => Math.round(-document.getElementById('app').getBoundingClientRect().top));
async function caso(cual, { baja = false, vueltas = VUELTAS, abrir, cerrar, ...gesto }) {
  const suyos = [];
  for (let vez = 1; vez <= vueltas; vez += 1) {
    await abrir?.();
    const g = await unGesto(gesto);
    if (g.menu !== 0 && !suyos.some((s) => s.menu !== 0)) await foto(`se-movio-${cual}`.replace(/[^a-záéíóúñ0-9]+/gi, '-').toLowerCase());
    suyos.push(g);
    medidas.push({ cual, vez, ...g });
    if (!cerrar) continue;
    await cerrar();
    alCerrar.push({ cual, vez, queda: await dondeEstaElMenu() });
  }
  decir(`    ${cual}: lo de encima ${suyos.map((g) => g.hoja).join(', ')} (le sobraban ${Math.round(suyos[0].primero.sobra - suyos[0].primero.hoja)}); atrás ${suyos.map((g) => g.menu).join(', ')}${suyos.some((g) => g.seGuardo) ? `; el teclado se guardó solo ${cuenta(suyos, (g) => g.seGuardo)}` : ''}`);
  comprobar(`${cual}: lo de atrás no se mueve`, suyos.every((g) => g.menu === 0), `${cuenta(suyos, (g) => g.menu === 0)}${suyos.some((g) => g.menu) ? ` (se movió ${suyos.map((g) => g.menu).join(', ')})` : ''}`);
  if (baja) comprobar(`${cual}: lo de encima sí`, suyos.every((g) => g.hoja !== 0), cuenta(suyos, (g) => g.hoja !== 0));
}

/**
 * Toca la nota y espera a que la página ya se haya enterado del teclado, y un poco más. Con sólo una espera fija, en una
 * máquina ahogada el teclado llegaba después de la primera medida y lo que movía al abrirse se le cargaba al gesto.
 */
async function abrirElTeclado() {
  await telefono.tocar(NOTA);
  await esperarA(() => telefono.mirar(() => document.documentElement.clientHeight - window.visualViewport.height > 100), { plazo: 10_000 });
  await esperar(1800);
}

/** Una nota de más de 140 letras, con el teclado abierto: ¿se ve «Máximo 140 letras: sobran N.» mientras se escribe? */
async function laNotaLarga(orden) {
  decir('▶ Una nota que no cabe');
  await orden.abrir();
  await abrirElTeclado();
  await telefono.escribirDeGolpe(NOTA, 'sin cebolla y sin chile '.repeat(7).trim());
  await esperar(1200);
  const { letras, aviso, campo } = await telefono.mirar(() => {
    const campo = document.querySelector('main[data-pagina] input[data-nota]');
    const aviso = [...document.querySelectorAll('main[data-pagina] *')].find((e) => !e.children.length && /sobran? \d+/.test(e.textContent));
    const caja = (e) => (e ? (({ top, bottom }) => ({ top, bottom }))(e.getBoundingClientRect()) : null);
    return { letras: campo.value.length, aviso: aviso ? { dice: aviso.textContent.trim(), ...caja(aviso) } : null, campo: caja(campo) };
  });
  const conTeclado = await telefono.tecladoALaVista();
  const tapa = Math.min(...Object.values(await telefono.loQueTapa()).filter((y) => y !== null), Infinity);
  const a = await telefono.aPantalla(NOTA, campo.top);
  await foto('nota-larga');
  const donde = aviso ? [a(aviso.top), a(aviso.bottom)] : null;
  comprobar('con el teclado abierto, el aviso de las letras que sobran se ve al escribir', Boolean(donde && conTeclado && donde[0] > 70 && donde[1] <= tapa), aviso ? `«${aviso.dice}» con ${letras} letras, de ${donde[0]} a ${donde[1]}; lo que tapa empieza en ${tapa}${conTeclado ? '' : ', y sin teclado'}` : `${letras} letras y ningún aviso`);
  if (conTeclado) await telefono.cerrarTeclado();
  await esperar(900);
  await orden.cerrar();
}

/**
 * Anota cada cambio de sitio del menú, cuadro por cuadro, hasta que se le pide: `[ms, menú, desfase de lo visible]`. Un menú que
 * vuelve a su sitio y se mueve otra vez al bajar el teclado no se ve midiendo sólo al final.
 */
const vigilarElMenu = () =>
  telefono.mirar(() => {
    const traza = (window.traza = []);
    const desde = performance.now();
    const ver = () => {
      if (window.traza !== traza) return;
      const [menu, vista] = [Math.round(-document.getElementById('app').getBoundingClientRect().top), Math.round(window.visualViewport.offsetTop)];
      const ultima = traza.at(-1);
      if (!ultima || ultima[1] !== menu || ultima[2] !== vista) traza.push([Math.round(performance.now() - desde), menu, vista]);
      requestAnimationFrame(ver);
    };
    ver();
  });
const loQueHizoElMenu = () => telefono.mirar(() => [window.traza, (window.traza = null)][0]);

/**
 * Escribir una nota y volver al menú, sin deslizar nada: ¿dónde queda tras cada paso, y sigue ahí dos segundos después? Unos
 * guardan el teclado antes de volver y otros vuelven con él todavía abierto.
 */
async function elTecladoYCerrar(orden) {
  for (const [nombre, guardarlo] of [
    ['tras escribir una nota y volver, el menú sigue donde estaba', true],
    ['al volver con el teclado todavía abierto, el menú sigue donde estaba', false],
  ]) {
    decir(guardarlo ? '▶ Abrir el teclado, guardarlo y volver al menú' : '▶ Abrir el teclado y volver al menú con él abierto');
    const vueltas = [];
    for (let vez = 1; vez <= VUELTAS; vez += 1) {
      await orden.abrir();
      const donde = { alAbrir: await dondeEstaElMenu() };
      await abrirElTeclado();
      donde.conTeclado = await dondeEstaElMenu();
      donde.vista = await telefono.mirar(() => Math.round(window.visualViewport.offsetTop));
      if (vez === 1 && guardarlo) await foto('con-teclado');
      if (guardarlo) {
        if (await telefono.tecladoALaVista()) await telefono.cerrarTeclado();
        await esperar(900);
        donde.sinTeclado = await dondeEstaElMenu();
      } else donde.abierto = await telefono.tecladoALaVista();
      await vigilarElMenu();
      await orden.cerrar();
      donde.alCerrar = await dondeEstaElMenu();
      await esperar(2000);
      donde.despues = await dondeEstaElMenu();
      donde.vistaDespues = await telefono.mirar(() => Math.round(window.visualViewport.offsetTop));
      donde.traza = await loQueHizoElMenu();
      if (vez === 1) await foto(guardarlo ? 'cerrada' : 'cerrada-con-teclado');
      vueltas.push(donde);
      medidas.push({ cual: nombre, vez, ...donde });
      decir(`    ${JSON.stringify(donde)}`);
    }
    const bien = (v) => v.alCerrar === ARRIBA && v.despues === ARRIBA && v.vistaDespues === 0 && v.abierto !== false;
    comprobar(nombre, vueltas.every(bien), `${cuenta(vueltas, bien)} (quedó en ${vueltas.map((v) => (v.alCerrar === v.despues ? v.alCerrar : `${v.alCerrar} y luego ${v.despues}`)).join(', ')} y estaba en ${ARRIBA}${vueltas.some((v) => v.abierto === false) ? '; alguna vez el teclado no estaba abierto' : ''})`);
  }
}

/** Lo que mueve el menú sin ningún campo de por medio: cerrar «Filtros», aplicar uno que acorta la lista y volver de un platillo. */
async function sinTeclado() {
  const VECES = Math.min(VUELTAS, 3);
  decir('▶ «Filtros» y volver de un platillo');
  // Dónde estaba el menú en el toque: para llegar al botón puede que haya que deslizar.
  await telefono.mirar(() => {
    window.enElToque ??= document.addEventListener('click', () => (window.enElToque = Math.round(-document.getElementById('app').getBoundingClientRect().top)), true) ?? 0;
  });
  const enElToque = () => telefono.mirar(() => window.enElToque);
  const irA = (y) => telefono.mirar((a) => window.scrollTo(0, a), y);
  const vueltas = async (cual, hacer) => {
    const suyas = [];
    for (let vez = 1; vez <= VECES; vez += 1) {
      const una = await hacer();
      await esperar(2000);
      una.despues = await dondeEstaElMenu();
      suyas.push(una);
      medidas.push({ cual, vez, ...una });
    }
    decir(`    ${cual}: ${suyas.map((u) => JSON.stringify(u)).join(' ')}`);
    return suyas;
  };
  const abrirFiltros = async (nombre) => {
    await telefono.tocar(nombre);
    const estaba = await enElToque();
    await telefono.buscar({ boton: 'Cerrar' });
    await esperar(1200);
    return estaba;
  };
  const cerrar = async () => {
    await telefono.tocarBarra('type == "XCUIElementTypeButton" AND label == "Cerrar"');
    await esperar(900);
  };
  const igual = (u) => u.estaba > 0 && u.queda === u.estaba && u.despues === u.estaba;
  const dicho = (lista) => `${cuenta(lista, igual)} (${lista.map((u) => `${u.estaba} → ${u.queda === u.despues ? u.queda : `${u.queda} y luego ${u.despues}`}`).join(', ')})`;

  const sinTocar = await vueltas('cerrar «Filtros» sin cambiar nada', async () => {
    await irA(120);
    const estaba = await abrirFiltros({ boton: 'Filtros' });
    await cerrar();
    return { estaba, queda: await dondeEstaElMenu() };
  });
  comprobar('cerrar «Filtros» sin cambiar nada deja el menú donde estaba', sinTocar.every(igual), dicho(sinTocar));

  // Con la lista más corta que la pantalla, el menú sólo puede quedar hasta donde llega: se compara con la versión de antes.
  await vueltas('aplicar un filtro que deja un platillo', async () => {
    await irA(120);
    const estaba = await abrirFiltros({ boton: 'Filtros' });
    for (const uno of FILTRO) await telefono.tocar({ boton: uno });
    const ver = await telefono.mirar(() => [...document.querySelectorAll('[role="dialog"] button')].map((b) => b.textContent.trim()).find((t) => /^Ver \d+ platillos?$/.test(t)));
    await telefono.tocar({ boton: ver });
    await esperar(900);
    const una = { estaba, ver, queda: await dondeEstaElMenu(), hastaDonde: await telefono.mirar(() => Math.round(document.documentElement.scrollHeight - window.innerHeight)) };
    await telefono.tocar({ empieza: 'Filtros, ' });
    await telefono.tocar({ boton: 'Quitar filtros' });
    const todos = await telefono.mirar(() => [...document.querySelectorAll('[role="dialog"] button')].map((b) => b.textContent.trim()).find((t) => /^Ver \d+ platillos?$/.test(t)));
    await telefono.tocar({ boton: todos });
    await esperar(900);
    return una;
  });

  const deVuelta = await vueltas('volver de un platillo', async () => {
    await irA(900);
    await telefono.tocar({ boton: await telefono.mirar(() => {
      const enMedio = [...document.querySelectorAll('#app button, #app a')].filter((e) => /^Ver /.test(e.getAttribute('aria-label') ?? e.textContent.trim()));
      const lejos = (e) => Math.abs((e.getBoundingClientRect().top + e.getBoundingClientRect().bottom) / 2 - window.innerHeight / 2);
      const uno = enMedio.sort((a, b) => lejos(a) - lejos(b))[0];
      return (uno.getAttribute('aria-label') ?? uno.textContent).trim();
    }) });
    const estaba = await enElToque();
    await telefono.buscar({ boton: 'Volver al menú' });
    await esperar(1200);
    await telefono.tocar({ boton: 'Volver al menú' });
    await esperar(900);
    return { estaba, queda: await dondeEstaElMenu() };
  });
  comprobar('al volver de un platillo, el menú sigue donde estaba', deVuelta.every(igual), dicho(deVuelta));
}

/**
 * La franja de abajo de la hoja. Desde T-4.92 el relleno de abajo va dentro de lo que se desplaza, que llega al borde: 14 px
 * por debajo de él ya es la barra de Safari, y un dedo que sube desde ahí abre las pestañas (T-4.139).
 */
const abajoDeLaHoja = (m) => Math.min(m.contenido.bottom + 14, m.dialogo.bottom - 14);

/** Dónde empieza el dedo, en «Mi mesa» y en la cuenta. */
async function losSitios(orden, cerrarla) {
  decir('▶ «Mi mesa», con el dedo hacia arriba');
  await caso('el encabezado', { ...orden, desde: (m) => medio(m.cerrar) });
  await caso('la lista', { ...orden, baja: true, desde: (m) => medio(m.contenido) - 40 });
  await caso('el campo de la nota', { ...orden, baja: true, desde: (m) => medio(m.nota) });
  await caso('la fila de personas', { ...orden, baja: true, desde: (m) => medio(m.gente) }); // se desliza hacia los lados: hacia arriba, sube la página
  await caso('el botón «Confirmar»', { ...orden, desde: (m) => medio(m.confirmar) });
  await caso('junto al botón de abajo', { ...orden, desde: (m) => m.pie.top + 6 });
  decir('▶ En los topes');
  await caso('la lista, ya en su final', { ...orden, desde: (m) => medio(m.contenido) - 40, antes: async () => (await enElFinal(), esperar(500)) });
  await caso('la lista, en su principio y con el dedo hacia abajo', { ...orden, desde: (m) => medio(m.contenido) - 60, hacia: 200 });
  decir('▶ Dos gestos seguidos, como quien insiste');
  await caso('la lista, justo después de uno en el botón de abajo', {
    ...orden,
    baja: true,
    desde: (m) => medio(m.contenido) - 40,
    antes: async () => {
      const m = await mide();
      const y = (await telefono.aPantalla(orden.referencia, m.cerrar.top))(medio(m.confirmar));
      await telefono.deslizar(y, y - 220);
      await telefono.mirar(() => {
        const c = [...document.querySelectorAll('main[data-pagina] *')].find((e) => getComputedStyle(e).overflowY === 'auto');
        c.scrollTop = 0;
      });
      await esperar(300);
    },
  });
  decir('▶ Con el teclado abierto');
  await caso('la lista, con el teclado abierto', {
    ...orden,
    conTeclado: true,
    desde: (m) => m.contenido.top + 60,
    hacia: -160,
    antes: abrirElTeclado,
    cerrar: async () => {
      if (await telefono.tecladoALaVista()) await telefono.cerrarTeclado();
      await esperar(900);
      await orden.cerrar();
    },
  });
  await elTecladoYCerrar(orden);
  await sinTeclado();
  decir('▶ La cuenta');
  const laCuenta = {
    referencia: { boton: 'Volver a mi mesa' },
    abrir: async () => {
      await orden.abrir();
      await traerALaVista(telefono, 'Cerrar mi cuenta');
      await telefono.tocar({ boton: 'Cerrar mi cuenta' });
      await telefono.buscar({ boton: 'Volver a mi mesa' });
      await esperar(1500);
    },
    cerrar: async () => {
      await cerrarla('Volver a mi mesa')();
      await telefono.buscar(orden.referencia);
      await orden.cerrar();
    },
  };
  await caso('la cuenta, su lista', { ...laCuenta, desde: (m) => medio(m.contenido) });
  await caso('la cuenta, su encabezado', { ...laCuenta, desde: (m) => medio(m.cerrar) });
  await caso('la cuenta, su orilla de abajo', { ...laCuenta, desde: (m) => m.contenido.bottom - 14 });
}

async function enCarta() {
  const mesero = await comun.PersonalDeGuion.entrar(servidor);
  const mesa = servidor.mesas()[0];
  await paso('escanear la mesa', () => escanear(telefono, `${frente.carta}/m/${mesa.codigo}`, mesa.numero));
  const toques = await paso('unirse con el QR que enseña el mesero', async () => unirseConElQr(telefono, `${frente.carta}${(await mesero.darEntrada(mesa.numero)).rutaLlave}`));
  comprobar('al unirse con el QR, cuenta el primer toque', toques.length === 1, `${toques.length} ${toques.length === 1 ? 'toque' : 'toques'}`);
  await paso('agregar un platillo', async () => {
    await telefono.tocar({ boton: `Ver ${PLATILLO}` });
    await telefono.tocar({ empieza: 'Agregar · ' });
    await telefono.textoEnLaPagina('Agregado a tu orden');
    await telefono.tocar({ boton: 'Volver al menú' });
  });
  const cerrarla = (etiqueta) => async () => {
    await telefono.tocarBarra(`type == "XCUIElementTypeButton" AND label == "${etiqueta}"`);
    await esperar(900);
  };
  const orden = {
    referencia: { boton: 'Volver al menú' },
    abrir: async () => {
      await telefono.mirar(() => window.scrollTo(0, 300)); // `ARRIBA`: a medio camino, lo de atrás puede irse para los dos lados
      await abrirMiMesa(telefono);
      await abrirLaNota(telefono);
      await esperar(400);
    },
    cerrar: cerrarla('Volver al menú'),
  };
  if (PASOS.includes('teclado')) {
    await elTecladoYCerrar(orden);
    return sinTeclado();
  }
  if (!PASOS.includes('resto')) await losSitios(orden, cerrarla);
  const corta = {
    referencia: { boton: 'Cerrar' },
    abrir: async () => {
      await orden.abrir();
      await telefono.tocar({ boton: 'Agregar a alguien' });
      await telefono.buscar({ boton: 'Cerrar' });
      await esperar(1500);
    },
    cerrar: async () => {
      await cerrarla('Cerrar')();
      await orden.cerrar();
    },
  };
  decir('▶ Una hoja que cabe entera, encima de «Mi mesa»');
  await caso('una hoja sin nada que desplazar', { ...corta, desde: (m) => medio(m.contenido) });
  await caso('la hoja, su asa', { ...corta, desde: (m) => m.dialogo.top + 12 });
  await caso('la hoja, su espacio de abajo', { ...corta, desde: abajoDeLaHoja });
  await caso('la hoja, el fondo oscuro', { ...corta, desde: (m) => m.dialogo.top - 30, hacia: 200 });
  // Con el teclado va aparte, en `elTecladoYCerrar`: ahí la página la mueve iOS.
  const deslizando = alCerrar.filter((c) => !/teclado/.test(c.cual));
  const saltos = deslizando.filter((c) => c.queda !== ARRIBA);
  comprobar('al volver al menú, sigue donde estaba', saltos.length === 0, `${deslizando.length - saltos.length} de ${deslizando.length}${saltos.length ? ` (quedó en ${saltos.map((c) => c.queda).join(', ')} y estaba en ${ARRIBA}: ${[...new Set(saltos.map((c) => c.cual))].join('; ')})` : ''}`);
  await laNotaLarga(orden);
  if (telefono.pellizcar) {
    await orden.abrir();
    await telefono.pellizcar();
    const escala = await telefono.mirar(() => window.visualViewport.scale);
    await foto('ampliada');
    comprobar('con «Mi mesa» abierta se puede ampliar con dos dedos', escala > 1.1, `de 1 a ${escala.toFixed(2)}`);
  }
}

/**
 * Las dos detienen lo de atrás como lo hacía Carta: el cuerpo sin desborde. En la suelta, además, la regla que lo anulaba: con
 * `overflow-x: clip` en `html`, el `overflow` del cuerpo ya no pasa a la ventana y no detiene nada.
 */
const PAGINAS = {
  'el fondo suelto': 'html{overflow-x:clip}body{overflow-x:clip}',
  'el fondo quieto': '',
};
const pagina = (css) => `<!doctype html><html lang="es"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><title>Una hoja</title><style>
body{margin:0;font:18px system-ui}#app p{padding:14px 20px;margin:0}
.capa{position:fixed;inset:0;z-index:50;display:flex;align-items:flex-end;justify-content:center}
.fondo{position:absolute;inset:0;background:rgba(29,28,23,.45);-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px)}
.hoja{position:relative;width:100%;max-height:88dvh;display:flex;flex-direction:column;background:#fef9f1;border-radius:28px 28px 0 0;padding:0 24px calc(32px + env(safe-area-inset-bottom,0px));box-sizing:border-box}
header{display:flex;justify-content:space-between;padding:20px 0 12px;flex-shrink:0}header button{width:44px;height:44px}
.contenido{overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch}${css}
</style><div id="app">${Array.from({ length: 80 }, (_, i) => `<p>Renglón ${i + 1} de atrás</p>`).join('')}</div>
<div class="capa"><div class="fondo"></div><div class="hoja" role="dialog"><header><b>Una hoja</b><button aria-label="Cerrar una hoja">×</button></header><div class="contenido">${Array.from({ length: 24 }, (_, i) => `<p>Renglón ${i + 1} de la hoja</p>`).join('')}</div></div></div>
<script>window.scrollTo(0,300);document.body.style.overflow='hidden';document.getElementById('app').setAttribute('inert','')</script></html>`;

async function enPaginas() {
  for (const [i, [manera, css]] of Object.entries(PAGINAS).entries()) {
    decir(`▶ Una página que no es de Carta, con ${manera}`);
    const ruta = `/hoja-${i + 1}`;
    frente.paginas.set(ruta, pagina(css));
    const base = {
      referencia: { boton: 'Cerrar una hoja' },
      vueltas: 3,
      abrir: async () => {
        await telefono.abrir(`${frente.carta}${ruta}`);
        await telefono.buscar({ boton: 'Cerrar una hoja' }, { plazo: 60_000 });
        await esperar(1000);
      },
    };
    await caso(`${manera} · la lista`, { ...base, baja: true, desde: (m) => medio(m.contenido) });
    await caso(`${manera} · la lista, ya en su final`, { ...base, desde: (m) => medio(m.contenido), antes: async () => (await enElFinal(), esperar(500)) });
    await caso(`${manera} · el encabezado`, { ...base, desde: (m) => medio(m.cerrar) });
    await caso(`${manera} · el espacio de abajo`, { ...base, desde: (m) => m.contenido.bottom + 14 });
    await caso(`${manera} · el fondo oscuro`, { ...base, desde: (m) => m.dialogo.top - 30, hacia: 200 });
  }
}

try {
  telefono = await paso('el navegador abierto', () => abrirTelefono(frente));
  if (!PASOS.includes('paginas')) await enCarta();
  if (PASOS.includes('paginas')) await enPaginas();
} catch (error) {
  comprobar('el guion llegó al final', false, error.message);
  decir(error.stack);
  await foto('fallo').catch(() => undefined);
} finally {
  writeFileSync(join(SALIDA, 'hoja.json'), comun.limpio(JSON.stringify({ telefono: 'iPhone', resultados, medidas, alCerrar, pasos }, null, 1)));
  await telefono?.cerrar().catch(() => undefined);
  await apagar();
}
const mal = resultados.filter((r) => !r.bien);
decir(`\n${resultados.length - mal.length} de ${resultados.length} comprobaciones bien.`);
process.exit(mal.length ? 1 : 0);
