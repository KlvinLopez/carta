/**
 * El teléfono de una corrida: el iPhone simulado (`UDID`) o el Android del emulador (T-4.100). Los dos entienden lo mismo
 * (`abrir`, `tocar({ boton | empieza | campo })`, `teclear`, `mirar`, `captura`…), así que un guion sirve para los dos.
 */
import { Android } from './android.mjs';
import { Ensayo } from './ensayo.mjs';
import { decir, esperar, esperarA } from './entorno.mjs';
import { Iphone } from './ios.mjs';
import { PUERTO_FRENTE } from './frente.mjs';
import { rastroDelUltimoToque, rastroDicho } from './rastro.mjs';
import { confiarEn } from './simulador.mjs';

export const EN_IPHONE = Boolean(process.env.UDID);

/** Con el navegador abierto y confiando en el certificado de la corrida. `udid: null`, el segundo aparato del iPhone: el Chrome de la Mac. */
export async function abrirTelefono(frente, { udid = process.env.UDID, ...opciones } = {}) {
  if (udid) {
    confiarEn(udid, frente.raiz);
    return Iphone.abrir({ udid, wda: process.env.WDA, ...opciones });
  }
  if (EN_IPHONE) return Ensayo.abrir({ opciones: frente.opciones, channel: 'chrome', ...opciones }); // el segundo aparato
  if (process.env.ENSAYO) return Ensayo.abrir({ opciones: frente.opciones, ...opciones });
  const android = await Android.conectar(opciones.nombre === 'mesero' ? { nombre: 'mesero', serie: 'emulator-5556', puertoCdp: 9334 } : {});
  await android.adb('reverse', `tcp:${PUERTO_FRENTE}`, `tcp:${PUERTO_FRENTE}`);
  decir(`  Chrome ${await android.prepararChrome({ opciones: frente.opciones })}`);
  return android;
}

/**
 * Espera a que el botón lleve 700 ms quieto. Cuando el aviso de la red o la franja llegan, se van y mueven la pantalla,
 * Carta no cuenta ningún toque durante 600 ms (T-4.128): una persona no toca un botón que acaba de saltar.
 */
export async function quietoUnRato(telefono, que) {
  let y = null;
  let desde = 0;
  await esperarA(async () => {
    const r = await telefono.buscar(que);
    if (y === null || Math.abs(r.y - y) >= 1) [y, desde] = [r.y, Date.now()];
    return Date.now() - desde >= 700;
  }, { plazo: 15_000, paso: 100 });
}

/**
 * Escanear el QR de una mesa: su dirección en el navegador, hasta que se ve «Unirme a la mesa N». Un simulador recién
 * encendido puede tardar más de los 15 s que Carta espera; entonces se toca «Reintentar», como una persona, y se dice.
 */
export async function escanear(telefono, url, numero, { plazo = 90_000 } = {}) {
  await telefono.abrir(url);
  const limite = Date.now() + plazo;
  let reintentos = 0;
  while (!(await telefono.hay({ boton: `Unirme a la mesa ${numero}` }).catch(() => false))) {
    if (Date.now() > limite) return telefono.buscar({ boton: `Unirme a la mesa ${numero}` }, { plazo: 0 });
    if (await telefono.hay({ boton: 'Reintentar' }).catch(() => false)) {
      decir(`    (${(reintentos += 1)}.ª vez que dice «Sin conexión»: se toca «Reintentar»)`);
      await telefono.tocar({ boton: 'Reintentar' }, { plazo: 5000 }).catch(() => undefined); // Carta también reintenta sola: puede quitarse antes
      await esperar(1500);
    }
    await esperar(500);
  }
  await telefono.cerrarConsejo?.();
  return reintentos;
}

/** Quien está en una mesa tiene la campana arriba, en el menú y en sus páginas (T-4.147); quien sólo escaneó, no. */
export const CAMPANA = { empieza: 'Pedir algo al mesero' };
/** La flecha de «Mi mesa». «Mi cuenta» abierta regresa a «Mi mesa» y, cerrada, al menú. */
export const AL_MENU = { boton: 'Volver al menú' };
export const A_MI_MESA = { boton: 'Volver a mi mesa' };
/** Recién abierta, una página no atiende ningún toque durante 600 ms. */
export const ABRE_LA_PAGINA_MS = 800;

/** «Mi mesa», desde la barra de abajo del menú. */
export async function abrirMiMesa(telefono) {
  await telefono.tocar({ barra: true });
  await telefono.buscar(AL_MENU);
  await esperar(ABRE_LA_PAGINA_MS);
}
/** «Cantidad y nota» del primer platillo de «Mi mesa», si no está abierta: ahí vive la nota (T-4.148). */
export async function abrirLaNota(telefono) {
  if (await telefono.mirar(() => Boolean(document.querySelector('main[data-pagina] input[data-nota]')))) return;
  await traerALaVista(telefono, 'Cantidad y nota');
  await telefono.tocar({ empieza: 'Cantidad y nota' });
  await esperar(600);
}
/**
 * Sube o baja la página hasta dejar en medio el botón de «Mi mesa» o «Mi cuenta» que empieza así. `tocar` mide contra la
 * pantalla y no contra la página: uno que asoma detrás del botón de abajo recibiría el toque ese otro.
 */
export async function traerALaVista(telefono, empieza) {
  await telefono.mirar((t) => {
    // Sin lo que va `aria-hidden`, como lo lee un lector de pantalla (T-4.151).
    const nombre = (b) => {
      const copia = b.cloneNode(true);
      for (const n of copia.querySelectorAll('[aria-hidden="true"]')) n.remove();
      return (b.getAttribute('aria-label') ?? copia.textContent).trim();
    };
    [...document.querySelectorAll('main[data-pagina] button')].find((b) => nombre(b).startsWith(t))?.scrollIntoView({ block: 'center' });
  }, empieza);
  await esperar(600);
}

/**
 * Deja «Cerrar mi cuenta» a mano estando en «Mi mesa» (B67): al final de la página si ahí está y, con algo mío ya enviado, en
 * la campana, que queda abierta. Quien llama lo toca.
 */
export async function irACerrar(telefono) {
  if (await telefono.hay({ boton: 'Cerrar mi cuenta' })) return traerALaVista(telefono, 'Cerrar mi cuenta');
  await tocarHasta(telefono, { empieza: 'Pedir algo al mesero' }, () => telefono.hay({ boton: 'Cerrar mi cuenta' }));
  await esperar(600);
}

/**
 * «Unirme a la mesa» con las seis cifras, como una persona: las escribe en el teclado y toca «Entrar a la mesa». Si el
 * teclado tapa el botón y no hay forma de traerlo a la vista, lo cierra antes. Termina al ver `llega`: la carta de la mesa o,
 * en quien ya estaba en otra, los botones para cambiarse. Devuelve qué se veía al terminar de escribir.
 */
export async function unirse(telefono, numero, darCifras, foto, llega = CAMPANA) {
  await tocarHasta(telefono, { boton: `Unirme a la mesa ${numero}` }, () => telefono.hay({ campo: 'seis cifras' }));
  const cifras = await darCifras();
  // La hoja abre el teclado sola. En una máquina lenta tarda; y ya abierto tapa el campo, que entonces no se puede tocar.
  const solo = await esperarA(() => telefono.tecladoALaVista(), { plazo: 10_000 });
  if (!solo) {
    await telefono.tocar({ campo: 'seis cifras' });
    await esperarA(() => telefono.tecladoALaVista(), { plazo: 5000 });
  }
  await telefono.teclear(cifras);
  await foto?.('cifras-escritas');
  const alcanza = await telefono.tocar({ boton: 'Entrar a la mesa' }).then(
    (deslices) => ({ sinCerrar: true, deslices }),
    () => ({ sinCerrar: false }),
  );
  if (!alcanza.sinCerrar) {
    await telefono.cerrarTeclado();
    await esperar(600);
    await telefono.tocar({ boton: 'Entrar a la mesa' });
  }
  decir(`    el teclado ${solo ? 'salió solo' : 'salió al tocar el campo'}; «Entrar a la mesa» ${alcanza.sinCerrar ? `se alcanza con él abierto (${alcanza.deslices} deslices)` : 'queda tapado: hubo que cerrarlo'}`);
  // Ya sentado puede decir «Sin conexión»: pasa si la carta no llegó la única vez que la pidió. Se toca «Reintentar» y se dice.
  let reintentos = 0;
  for (const limite = Date.now() + 90_000; Date.now() < limite && !(await telefono.hay(llega).catch(() => false)); await esperar(500))
    if (await telefono.hay({ boton: 'Reintentar' }).catch(() => false)) {
      decir(`    (ya sentado dice «Sin conexión», ${(reintentos += 1)}.ª vez: se toca «Reintentar»)`);
      await telefono.tocar({ boton: 'Reintentar' }).catch(() => undefined); // puede quitarse solo mientras se busca
      await esperar(1500);
    }
  await telefono.buscar(llega);
  return { solo, reintentos, ...alcanza };
}

/**
 * Toca y comprueba que pasó algo. Si a los 4 s no pasó y el control sigue ahí, toca otra vez, como cualquiera, y lo dice:
 * un toque perdido es de la máquina ahogada o de Carta, y no se esconde. Devuelve cuántos toques hicieron falta.
 */
export async function tocarHasta(telefono, que, listo, { toques = 3 } = {}) {
  for (let vez = 1; ; vez += 1) {
    await telefono.tocar(que);
    if (await esperarA(listo, { plazo: 4000 })) return vez;
    if (vez === toques || !(await telefono.hay(que))) throw new Error(`Se tocó ${vez} veces y no pasó nada: ${JSON.stringify(que)}`);
    decir(`    (el toque ${vez} en ${JSON.stringify(que)} no contó: se toca otra vez)`);
  }
}

/** El otro camino: apuntar la cámara al QR que enseña el teléfono del mesero. Se abre su dirección y se toca «Unirme a la mesa». */
export async function unirseConElQr(telefono, url) {
  await telefono.abrir(url);
  await telefono.buscar({ boton: 'Unirme a la mesa' }, { plazo: 60_000 });
  const toques = await tocarUnirme(telefono);
  try {
    await telefono.tocar({ boton: 'Ver el menú' }, { plazo: 60_000 });
  } catch (error) {
    throw new Error(`${error.message} · lo que la página recibió al tocar «Unirme»: ${JSON.stringify(toques)}`);
  }
  return toques;
}

/**
 * Toca «Unirme a la mesa» (u otro botón) y mira qué le llegó a la página. Si a los 4 s no hubo `click` en él y sigue ahí,
 * toca otra vez, como cualquiera, y lo dice: la persona habría perdido un toque. Devuelve un renglón por toque, con su
 * rastro (`rastro.mjs`). `antes` corre justo antes de tocar.
 */
export async function tocarUnirme(telefono, { boton = 'Unirme a la mesa', antes = async () => undefined, toques = 2 } = {}) {
  const hechos = [];
  for (let vez = 1; vez <= toques; vez += 1) {
    await antes();
    await telefono.tocar({ boton }, { plazo: 60_000 });
    const conClick = await esperarA(() => telefono.mirar(() => !window.__toques || window.__toques.ver().suClick), { plazo: 4000 });
    const rastro = await rastroDelUltimoToque(telefono);
    hechos.push({ vez, conClick, rastro });
    if (conClick || !(await telefono.hay({ boton }))) break;
    decir(`    (el toque ${vez} en «${boton}» no llegó como click) ${JSON.stringify(rastro)}`);
    await rastroDicho(telefono);
  }
  return hechos;
}

/**
 * El centro de un control en la pantalla, ya quieto, en la medida que entiende el dedo de cada teléfono. Sirve para un toque
 * que no puede esperar a que se busque nada: el que tiene que caer justo después de que algo cambie.
 */
export async function puntoDe(telefono, que) {
  if (telefono.quieto) {
    const r = await telefono.quieto(que);
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }
  let antes = await telefono.buscar(que);
  for (let vez = 0; vez < 30; vez += 1) {
    await esperar(150);
    const r = await telefono.buscar(que);
    if (Math.abs(r.x - antes.x) < 1 && Math.abs(r.y - antes.y) < 1) {
      const inicio = await telefono.inicioDeLaPagina(r.interior);
      return { x: inicio.x + r.x * r.escala, y: inicio.y + r.y * r.escala };
    }
    antes = r;
  }
  throw new Error(`No se queda quieto: ${JSON.stringify(que)}`);
}

/** El dedo en ese punto, sin mirar nada antes. */
export const tocarEnPunto = (telefono, { x, y }) => (telefono.sesion ? telefono.sesion.tocarEn(x, y) : telefono.tocarEn(x, y));

/** Corre un paso, dice cuánto tardó y, si falla, deja la foto de lo que se veía. */
export function pasosDe(telefono, carpeta) {
  const pasos = [];
  let n = 0;
  const foto = (nombre) => telefono().captura(carpeta, `${String((n += 1)).padStart(2, '0')}-${nombre}`);
  async function paso(nombre, hacer) {
    const en = Date.now();
    try {
      const valor = await hacer();
      pasos.push({ nombre, ms: Date.now() - en });
      decir(`  · ${nombre} (${((Date.now() - en) / 1000).toFixed(1)} s)`);
      return valor;
    } catch (error) {
      decir(`  ✗ ${nombre}: ${error.message}`);
      await telefono()?.captura(carpeta, 'fallo').catch(() => undefined);
      const rastro = telefono() && (await rastroDelUltimoToque(telefono()));
      if (rastro) decir(`    el último toque: ${JSON.stringify(rastro)}`);
      throw error;
    }
  }
  return { paso, foto, pasos };
}
