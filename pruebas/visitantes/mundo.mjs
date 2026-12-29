/**
 * Lo que rodea al visitante (T-4.68): una copia local de Carta con la semilla «La Ceiba» y base propia, su teléfono
 * puesto donde esa persona empezaría, y la gente de alrededor **con guion y sin modelo**, que habla como la gente y
 * reacciona a lo que pasa. Lo que dice le llega al visitante como una frase que oye, sin palabras de la aplicación.
 *
 * El servidor, la dueña sin Google y las guardas son los de la noche (`comun.mjs`, `frente.mjs`, `construccion.mjs`):
 * nada de fuera de esta máquina. La gente con guion usa la API, como un teléfono sin pantalla.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { abrirNavegador, ClienteHttp, ComensalHttp, esperarA, PersonalDeGuion, PIN_DESARROLLO, prepararServidor, secreto, SLUG } from '../../frontend/scripts/comun.mjs';
import { construir } from '../../frontend/scripts/construccion.mjs';
import { abrirFrente, POLITICA_DE_ACCESO, PROVEEDOR_FALSO, tokenDeDuena } from '../../frontend/scripts/frente.mjs';

import { Telefono } from './telefono.mjs';

/** La mesa del visitante y la de la gente que cena cuando quien visita es la dueña. */
export const MESA = 5;
const MESA_DE_LA_CENA = 3;

/** Cuánto tarda la gente en cada cosa, en segundos; `ritmo` los encoge para el robot. [supuestos] */
export const TIEMPOS = {
  saluda: 3,
  insiste: 40,
  pide: 18,
  llama: 25,
  sinAtender: 50,
  llamadaSinAtender: 45,
  comidaTarda: 75,
  termina: 30,
  paga: 12,
  sinCobrar: 60,
  seVa: 6,
  meseroAtiende: 10,
  meseroSirve: 30,
  meseroCobra: 15,
};

/** Sólo nombres que se ven en el menú de la semilla; el guion pide los primeros disponibles. */
export const PLATILLOS_POR_PERSONA = 2;

const sinProxy = () => Object.fromEntries(Object.entries(process.env).filter(([nombre]) => !/proxy/i.test(nombre)));
/** El navegador del visitante sólo resuelve nombres de esta máquina (AC-46.9). */
export const OPCIONES_LOCALES = () => ({ env: sinProxy(), args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE *.localhost', '--no-proxy-server'] });

function exigir(que, r, ...estados) {
  if (!estados.includes(r.estado)) throw new Error(`${que}: HTTP ${r.estado} ${r.datos?.error?.codigo ?? ''}`.trim());
  return r.datos;
}

/** Los relojes de la gente: `tras('clave', segundos)` es verdad cuando pasó ese tiempo desde la primera vez que se preguntó. */
function relojes(ritmo) {
  const desde = new Map();
  return {
    tras(clave, segundos) {
      if (!desde.has(clave)) desde.set(clave, Date.now());
      return Date.now() - desde.get(clave) >= segundos * ritmo * 1000;
    },
    olvidar: (clave) => desde.delete(clave),
  };
}

export const consultas = (servidor) => ({
  mesa: (numero) => servidor.sql(`select m.id from mesa m join restaurante r on r.id = m.restaurante_id where r.slug = '${SLUG}' and m.numero = ${Number(numero)}`),
  sesion: (mesaId) => servidor.sql(`select id from sesion_grupal where mesa_id = '${mesaId}' and fin is null`),
  terminada: (sesion) => servidor.sql(`select fin is not null from sesion_grupal where id = '${sesion}'`) === 't',
  comandas: (sesion) => filas(servidor.sql(`select id, estado from comanda where sesion_id = '${sesion}' order by secuencia`)).map(([id, estado]) => ({ id, estado })),
  llamadas: (sesion) => filas(servidor.sql(`select id, atendida_en is not null from llamada_mesero where sesion_id = '${sesion}' order by creada_en`)).map(([id, atendida]) => ({ id, atendida: atendida === 't' })),
  miembros: (sesion) =>
    filas(servidor.sql(`select id, cuenta_cerrada_en is not null, pago_validado_en is not null from miembro_sesion where sesion_id = '${sesion}' and estado <> 'retirado' order by unido_en`)).map(([id, cerrada, pagada]) => ({ id, cerrada: cerrada === 't', pagada: pagada === 't' })),
  platillos: () =>
    servidor
      .sql(`select p.id from platillo p join restaurante r on r.id = p.restaurante_id join categoria_menu c on c.id = p.categoria_id where r.slug = '${SLUG}' and p.activo and p.disponible and c.activa order by p.nombre collate "C"`)
      .split('\n')
      .filter(Boolean),
});
const filas = (texto) => texto.split('\n').filter(Boolean).map((f) => f.split('|'));

/** Los platillos del restaurante como están ahora: lo que la dueña puede cambiar desde su teléfono. */
const leerMenu = (servidor) =>
  filas(servidor.sql(`select p.id, p.nombre, p.precio, p.disponible, p.activo from platillo p join restaurante r on r.id = p.restaurante_id where r.slug = '${SLUG}' order by p.nombre collate "C"`)).map(([id, nombre, precio, disponible, activo]) => ({ id, nombre, precio, disponible: disponible === 't', activo: activo === 't' }));

/** Lo que cambió en el menú entre dos lecturas, en palabras: nombre, precio, agotado, alta y baja. */
function cambiosDelMenu(antes, ahora) {
  const de = new Map(antes.map((p) => [p.id, p]));
  return ahora.flatMap((p) => {
    const a = de.get(p.id);
    if (!a) return [`«${p.nombre}»: nuevo`];
    if (a.activo !== p.activo) return [`«${p.nombre}»: ${p.activo ? 'de vuelta en la carta' : 'dado de baja'}`];
    return [
      ...(a.nombre === p.nombre ? [] : [`«${a.nombre}»: ahora se llama «${p.nombre}»`]),
      ...(a.precio === p.precio ? [] : [`«${p.nombre}»: de $${a.precio} a $${p.precio}`]),
      ...(a.disponible === p.disponible ? [] : [`«${p.nombre}»: ${p.disponible ? 'disponible otra vez' : 'agotado'}`]),
    ];
  });
}

/**
 * Lo que quedó en la base de la última sesión de la mesa. Son **los mismos campos en todos los mundos**: así el informe
 * no confunde «no se leyó» con «ninguna». Una mesa que nunca se abrió está libre.
 */
function loQueQuedo(servidor, mesaId, menuAntes) {
  const c = consultas(servidor);
  const sesiones = filas(servidor.sql(`select id from sesion_grupal where mesa_id = '${mesaId}' order by inicio`));
  const ultima = sesiones.at(-1)?.[0];
  const miembros = ultima ? c.miembros(ultima) : [];
  return {
    sesiones: sesiones.length,
    mesaLibre: !ultima || c.terminada(ultima),
    entraron: miembros.length,
    comandas: ultima ? c.comandas(ultima).map((x) => x.estado) : [],
    llamadas: ultima ? c.llamadas(ultima).map((l) => (l.atendida ? 'atendida' : 'sin atender')) : [],
    cuentasCerradas: miembros.filter((m) => m.cerrada).length,
    pagosValidados: miembros.filter((m) => m.pagada).length,
    menu: cambiosDelMenu(menuAntes, leerMenu(servidor)),
  };
}

const comensalDe = (servidor) => new ComensalHttp(new ClienteHttp(`${servidor.origen}/api/v1/p`, servidor.puerto));

export async function pedirLoSuyo(comensal, platillos, desde) {
  for (let i = 0; i < PLATILLOS_POR_PERSONA; i += 1) await comensal.agregar(platillos[(desde + i * 3) % platillos.length]);
  await comensal.confirmar();
}

/**
 * La mesa 5 cuando el visitante es del personal: dos comensales que ya leyeron el QR, ven el menú y necesitan que les
 * den entrada; piden, llaman una vez, esperan la comida, piden la cuenta, pagan y se van.
 */
export function mesaConGuion({ servidor, codigo, decir, ritmo }) {
  const c = consultas(servidor);
  const mesaId = c.mesa(MESA);
  const menuAntes = leerMenu(servidor);
  const reloj = relojes(ritmo);
  const comensales = [comensalDe(servidor), comensalDe(servidor)];
  let fase = 'esperan-entrada';
  let sesion = null;
  let insistencias = 0;
  const dichas = new Set();
  const unaVez = (clave, frase) => {
    if (dichas.has(clave)) return;
    dichas.add(clave);
    decir(frase);
  };
  const hitos = [];
  const hito = (que) => hitos.push({ t: Date.now(), que });

  async function entrar(cifras) {
    for (const [i, comensal] of comensales.entries()) {
      exigir('unirse', await comensal.http.pedir('POST', '/sesion/entrar', { codigo_mesa: codigo, cifras }), 200, 201);
      exigir('su nombre', await comensal.http.pedir('PATCH', '/miembro', { alias: ['Ana', 'Beto'][i] }), 200);
    }
    sesion = c.sesion(mesaId);
    fase = 'piden';
    hito('entraron los dos');
  }

  return {
    hitos,
    async ensenar(pagina) {
      const texto = await pagina
        .evaluate(() => {
          const grupo = [...document.querySelectorAll('[aria-label^="Cifras de la llave"]')].find((e) => e.getClientRects().length > 0);
          return grupo?.getAttribute('aria-label') ?? '';
        })
        .catch(() => '');
      const cifras = texto.replace(/\D/g, '');
      if (fase !== 'esperan-entrada') return decir('«¿Qué nos enseña? Nosotros ya estamos, gracias.»');
      if (cifras.length !== 6) return decir('«Mmm, ahí no vemos ningún número. ¿Cuál es el nuestro?»');
      secreto(cifras, 'cifras');
      try {
        await entrar(cifras);
        decir('«¡Ya! Con ese número ya entramos.»');
      } catch {
        decir('«Lo pusimos, pero no nos dejó entrar.»');
      }
    },
    async tick() {
      if (fase === 'se-fueron') return;
      if (sesion && c.terminada(sesion)) {
        const miembros = c.miembros(sesion);
        decir(miembros.every((m) => m.pagada) ? '«Muchas gracias, ¡hasta luego!»' : '«Oiga, el celular dice que la mesa ya se cerró… Bueno, ya nos vamos.»');
        fase = 'se-fueron';
        return hito('se fueron (la mesa se cerró)');
      }
      if (fase === 'esperan-entrada') {
        if (!reloj.tras('saluda', TIEMPOS.saluda)) return;
        unaVez('hola', '«Joven, ya vimos la carta en el celular, pero para pedir nos dice que usted nos tiene que dar un número.»');
        if (insistencias < 2 && reloj.tras('insiste', TIEMPOS.insiste)) {
          insistencias += 1;
          reloj.olvidar('insiste');
          decir('«Disculpe, seguimos esperando para pedir.»');
        }
        return;
      }
      if (fase === 'piden') {
        if (!reloj.tras('pide', TIEMPOS.pide)) return;
        const platillos = c.platillos();
        for (const [i, comensal] of comensales.entries()) await pedirLoSuyo(comensal, platillos, i);
        fase = 'comen';
        return hito('pidieron');
      }
      const comandas = c.comandas(sesion).filter((x) => x.estado !== 'cancelada');
      const llamadas = c.llamadas(sesion);
      if (fase === 'comen') {
        if (llamadas.length === 0 && reloj.tras('llama', TIEMPOS.llama)) {
          exigir('llamar', await comensales[0].http.pedir('POST', '/llamar-mesero'), 200, 201);
          return hito('llamaron desde el teléfono');
        }
        if (llamadas.some((l) => !l.atendida) && reloj.tras('llamada-sin', TIEMPOS.llamadaSinAtender)) unaVez('servilletas', '«¡Joven! Le hablamos hace rato, ¿nos trae más servilletas?»');
        if (comandas.some((x) => x.estado === 'abierta') && reloj.tras('sin-atender', TIEMPOS.sinAtender)) unaVez('llego', '«¿Sí les llegó nuestro pedido?»');
        if (comandas.some((x) => x.estado === 'atendida') && reloj.tras('tarda', TIEMPOS.comidaTarda)) unaVez('tarda', '«¿Cuánto le falta a la comida?»');
        if (comandas.length > 0 && comandas.every((x) => x.estado === 'servida')) {
          unaVez('rico', '«Qué rico se ve, gracias.»');
          if (!reloj.tras('termina', TIEMPOS.termina)) return;
          for (const comensal of comensales) {
            const cuenta = exigir('su cuenta', await comensal.http.pedir('GET', '/cuenta'), 200);
            // Sólo si el mesero no la cerró ya por ellos.
            if (cuenta.estado !== 'pagada' && cuenta.estado !== 'cuenta_cerrada') await comensal.http.pedir('POST', '/cuenta/cerrar', {});
          }
          decir('«Ya terminamos, ¿nos cobra, por favor? Vamos a pagar cada quien lo suyo, en efectivo.»');
          fase = 'pagan';
          return hito('pidieron la cuenta');
        }
        return;
      }
      if (fase === 'pagan') {
        const miembros = c.miembros(sesion);
        if (miembros.length > 0 && miembros.every((m) => m.pagada)) {
          if (!reloj.tras('se-va', TIEMPOS.seVa)) return;
          decir('«Muchas gracias, ¡hasta luego!»');
          fase = 'se-fueron';
          return hito('pagaron y se fueron');
        }
        if (reloj.tras('paga', TIEMPOS.paga)) {
          if (!dichas.has('efectivo')) for (const comensal of comensales) await comensal.http.pedir('POST', '/cuenta/ya-pague');
          unaVez('efectivo', '«Aquí le dejo el dinero de los dos.»');
          if (reloj.tras('sin-cobrar', TIEMPOS.sinCobrar)) unaVez('quedo', '«¿Ya quedó lo del pago? Se nos hace tarde.»');
        }
      }
    },
    resumen: () => ({ ...loQueQuedo(servidor, mesaId, menuAntes), faseDeLaGente: fase, hitos }),
  };
}

/** Un mesero con guion, para cuando el visitante come: se acerca, da el número, atiende, sirve y cobra. */
export async function meseroConGuion({ servidor, decir, ritmo, mesa = MESA, entrar = () => PersonalDeGuion.entrar(servidor, { persona: 'Chema', aparato: 'El del mesero' }) }) {
  const c = consultas(servidor);
  const mesaId = c.mesa(mesa);
  const menuAntes = leerMenu(servidor);
  const reloj = relojes(ritmo);
  const mesero = await entrar();
  let visitas = 0;
  let sirvio = 0;
  let yaHubo = false;
  const hitos = [];
  const hito = (que) => hitos.push({ t: Date.now(), que });
  const actuar = async (ruta, cuerpo) => exigir(ruta, await mesero.http.pedir('POST', ruta, cuerpo), 200, 201);

  return {
    hitos,
    async ensenar() {},
    async tick() {
      const sesion = c.sesion(mesaId) || null;
      const miembros = sesion ? c.miembros(sesion) : [];
      if (yaHubo && !sesion) return; // la mesa ya se limpió: no vuelve a ofrecer
      if (miembros.length > 0) yaHubo = true;
      if (miembros.length === 0) {
        if (visitas < 3 && reloj.tras('viene', visitas === 0 ? TIEMPOS.saluda * 3 : TIEMPOS.insiste * 2)) {
          visitas += 1;
          reloj.olvidar('viene');
          const { cifras } = await mesero.darEntrada(mesa);
          decir(`«${visitas === 1 ? 'Buenas, bienvenido.' : '¿Todo bien?'} Si quiere pedir desde el celular, su número es ${[...cifras].join(' ')}.»`);
          hito('el mesero le dijo el número');
        }
        return;
      }
      for (const llamada of c.llamadas(sesion)) {
        if (!llamada.atendida && reloj.tras(`llamada-${llamada.id}`, TIEMPOS.meseroAtiende * 2)) {
          await actuar(`/llamadas/${llamada.id}/atender`);
          decir('«¿Me llamó? Dígame, ¿qué se le ofrece?»');
          hito('el mesero contestó la llamada');
        }
      }
      for (const comanda of c.comandas(sesion)) {
        if (comanda.estado === 'abierta' && reloj.tras(`atiende-${comanda.id}`, TIEMPOS.meseroAtiende)) {
          await actuar(`/comandas/${comanda.id}/atender`);
          hito('el mesero vio el pedido');
        }
        if (comanda.estado === 'atendida' && reloj.tras(`sirve-${comanda.id}`, TIEMPOS.meseroSirve)) {
          await actuar(`/comandas/${comanda.id}/servir`);
          sirvio += 1;
          decir('«Aquí tiene, buen provecho.»');
          hito('el mesero sirvió');
        }
      }
      if (sirvio > 0 && miembros.some((m) => m.cerrada && !m.pagada) && reloj.tras('cobra', TIEMPOS.meseroCobra)) {
        for (const miembro of miembros.filter((m) => m.cerrada && !m.pagada)) await actuar(`/miembros/${miembro.id}/pago/validar`, { sesion_id: sesion });
        decir('«Listo, ya quedó su pago. Muchas gracias.»');
        hito('el mesero cobró');
      }
      if (miembros.every((m) => m.pagada) && !c.terminada(sesion) && reloj.tras('limpia', TIEMPOS.meseroCobra)) {
        const mesaAhora = await mesero.mesa(mesa);
        await actuar(`/mesas/${mesaAhora.id}/limpia`, { sesion_id: sesion });
        hito('el mesero limpió la mesa');
      }
    },
    resumen: () => ({ ...loQueQuedo(servidor, mesaId, menuAntes), hitos }),
  };
}

/** La cena cuando quien visita es la dueña: dos personas en la mesa 3 con su pedido ya hecho. */
async function cenaEnCurso({ servidor }) {
  const c = consultas(servidor);
  const mesero = await PersonalDeGuion.entrar(servidor, { persona: 'Chema', aparato: 'El que abrió la mesa' });
  const codigo = servidor.mesas().find((m) => m.numero === MESA_DE_LA_CENA).codigo;
  const platillos = c.platillos();
  const comensales = [comensalDe(servidor), comensalDe(servidor)];
  for (const [i, comensal] of comensales.entries()) {
    const { cifras } = await mesero.darEntrada(MESA_DE_LA_CENA);
    exigir('unirse', await comensal.http.pedir('POST', '/sesion/entrar', { codigo_mesa: codigo, cifras }), 200, 201);
    await comensal.agregar(platillos[i * 4]);
  }
  // La ronda sale cuando confirman los dos.
  for (const comensal of comensales) await comensal.confirmar();
}

/** La gente de cada mundo. */
export async function genteDe(tipo, { servidor, codigo, decir, ritmo, entrar }) {
  if (tipo === 'atiende') return mesaConGuion({ servidor, codigo, decir, ritmo });
  return meseroConGuion({ servidor, decir, ritmo, entrar, mesa: tipo === 'cena' ? MESA : MESA_DE_LA_CENA });
}

/**
 * Prepara todo para un visitante: servidor, navegador, su teléfono puesto donde empezaría y la gente. Devuelve
 * `{ telefono, resumen(), detener() }`. `ritmo` encoge los tiempos de la gente (el robot).
 */
export async function prepararMundo(personaje, { carpeta, tope, ritmo = 1 }) {
  const voces = [];
  const decir = (frase) => voces.push(frase);
  const cosas = [];
  const detener = async () => {
    for (const cerrar of cosas.reverse()) await cerrar().catch(() => {});
  };
  try {
    let frente = null;
    let servidor;
    if (personaje.mundo === 'panel') {
      const trabajo = mkdtempSync(join(tmpdir(), 'visitante-build-'));
      cosas.push(async () => rmSync(trabajo, { recursive: true, force: true }));
      const dist = await construir(trabajo, 'panel');
      const token = tokenDeDuena();
      frente = await abrirFrente({ token, uid: 'duena' });
      cosas.push(async () => frente.cerrar());
      servidor = await prepararServidor({ dist, token, entorno: { DOMINIO: new URL(frente.carta).host, DOMINIO_PANEL: new URL(frente.panel).host, ...POLITICA_DE_ACCESO } });
      frente.estado.destino = servidor.puerto;
    } else {
      servidor = await prepararServidor();
    }
    cosas.push(() => servidor.detener());
    secreto(PIN_DESARROLLO, 'pin');
    const codigo = servidor.mesas().find((m) => m.numero === MESA).codigo;

    const navegador = await abrirNavegador(frente ? frente.opciones : OPCIONES_LOCALES());
    cosas.push(() => navegador.close());

    let gente;
    const mundo = {
      oir: async () => voces.splice(0),
      ensenar: (pagina) => gente.ensenar(pagina),
    };
    const telefono = await Telefono.abrir({ navegador, carpeta, mundo, letra: personaje.letra, tope, puedeEnsenar: personaje.puedeEnsenar });
    cosas.push(() => telefono.cerrar());
    const pagina = telefono.principal;

    if (personaje.mundo === 'atiende') {
      gente = await genteDe(personaje.mundo, { servidor, codigo, decir, ritmo });
      await autorizarAparato(servidor, pagina, `Teléfono de ${personaje.personal}`);
    } else if (personaje.mundo === 'cena') {
      gente = await genteDe(personaje.mundo, { servidor, codigo, decir, ritmo });
      await pagina.goto(`${servidor.origen}/m/${codigo}`);
      await pagina.getByRole('button', { name: /^Unirme a la mesa \d+$/ }).waitFor({ timeout: 30_000 });
    } else {
      await cenaEnCurso({ servidor });
      gente = await genteDe(personaje.mundo, { servidor, codigo, decir, ritmo });
      await pagina.goto(`${frente.panel}/admin`);
      await pagina.locator('#correo-acceso').waitFor({ timeout: 30_000 });
    }
    await telefono.asentar();

    // La gente vive por su cuenta: un latido por segundo, nunca dos a la vez.
    let ocupada = false;
    let vistos = frente?.google.enlaces.length ?? 0;
    const fallosDelGuion = [];
    const latido = setInterval(async () => {
      if (ocupada || telefono.fin) return;
      ocupada = true;
      try {
        // La dueña no tiene una aplicación de correo en este teléfono: si pide el enlace, se le abre como si lo tocara.
        if (frente && frente.google.enlaces.length > vistos) {
          vistos = frente.google.enlaces.length;
          const enlace = frente.google.enlaces.at(-1);
          setTimeout(async () => {
            await telefono.principal.goto(`${enlace}?apiKey=${PROVEEDOR_FALSO.VITE_FIREBASE_API_KEY}&oobCode=codigo-${vistos}&mode=signIn&lang=es`).catch(() => {});
            decir('Te llegó el correo, lo abriste y tocaste su enlace.');
          }, 6000 * ritmo);
        }
        await gente.tick();
      } catch (error) {
        fallosDelGuion.push(String(error.message));
      } finally {
        ocupada = false;
      }
    }, 1000 * Math.max(ritmo, 0.25));
    cosas.push(async () => clearInterval(latido));

    return { telefono, servidor, gente, voces, fallosDelGuion, resumen: () => ({ ...gente.resumen(), fallosDelGuion }), detener };
  } catch (error) {
    await detener();
    throw error;
  }
}

/** El aparato ya autorizado, como lo dejaría el dueño: la app del personal enseña su código y el dueño lo aprueba. */
export async function autorizarAparato(servidor, pagina, nombre) {
  await pagina.goto(`${servidor.origen}/staff/${SLUG}`);
  const qr = pagina.getByRole('img', { name: /^Código QR de / });
  await qr.waitFor({ timeout: 30_000 });
  const codigo = /[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}/.exec(await qr.getAttribute('aria-label'))[0];
  await servidor.aprobarAparato(codigo, nombre);
  const listo = await esperarA(async () => (await pagina.getByRole('button', { name: /Lupita/ }).count()) > 0, { plazo: 30_000, paso: 500 });
  if (!listo) throw new Error('El teléfono no llegó a la lista de nombres después de autorizarlo.');
}
