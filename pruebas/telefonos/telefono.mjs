/**
 * El teléfono de una corrida: el iPhone simulado (`UDID`) o el Android del emulador (T-4.100). Los dos entienden lo mismo
 * (`abrir`, `tocar({ boton | empieza | campo })`, `teclear`, `mirar`, `captura`…), así que un guion sirve para los dos.
 */
import { Android } from './android.mjs';
import { Ensayo } from './ensayo.mjs';
import { decir, esperar, esperarA } from './entorno.mjs';
import { Iphone } from './ios.mjs';
import { PUERTO_FRENTE } from './frente.mjs';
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

/**
 * «Unirme a la mesa» con las seis cifras, como una persona: las escribe en el teclado y toca «Entrar a la mesa». Si el
 * teclado tapa el botón y no hay forma de traerlo a la vista, lo cierra antes. Termina al ver `llega`: la carta de la mesa o,
 * en quien ya estaba en otra, los botones para cambiarse. Devuelve qué se veía al terminar de escribir.
 */
export async function unirse(telefono, numero, darCifras, foto, llega = { empieza: 'Mi mesa' }) {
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
 * Toca «Unirme a la mesa» y mira qué le llegó a la página. Si a los 4 s no hubo `click` y el botón sigue ahí, toca otra
 * vez, como cualquiera, y lo dice: la persona habría perdido un toque. Devuelve un renglón por toque. Sin ningún suceso,
 * el toque no le llegó del teléfono; con el dedo y sin `click`, lo descartó el navegador; con `click` en el botón y sin
 * petición, es de Carta. `antes` corre entre empezar a escuchar y tocar.
 */
export async function tocarUnirme(telefono, { boton = 'Unirme a la mesa', antes = async () => undefined, toques = 2 } = {}) {
  const hechos = [];
  for (let vez = 1; vez <= toques; vez += 1) {
    await telefono.mirar(anotarToques, boton);
    await antes();
    await telefono.tocar({ boton }, { plazo: 60_000 });
    const conClick = await esperarA(() => telefono.mirar(() => window.__toques.sucesos.some((s) => s.startsWith('click '))), { plazo: 4000 });
    const rastro = await telefono.mirar(() => window.__toques.ver()).catch(() => null);
    hechos.push({ vez, conClick, rastro });
    if (conClick || !(await telefono.hay({ boton }))) break;
    decir(`    (el toque ${vez} en «${boton}» no llegó como click) ${JSON.stringify(rastro)}`);
  }
  return hechos;
}

/** Sólo escucha: cada toque que llega a la página, qué había bajo el dedo y dónde estaba el botón. */
function anotarToques(etiqueta) {
  window.__toques?.quitar();
  const desde = performance.now();
  const instalado = Date.now();
  const boton = () => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === etiqueta);
  const caja = () => {
    const r = boton()?.getBoundingClientRect();
    return r ? [Math.round(r.top), Math.round(r.bottom)] : null;
  };
  const nombre = (e) => (e?.closest?.('button')?.textContent ?? e?.nodeName ?? 'nada').trim().slice(0, 30);
  const sucesos = [];
  const oir = (e) => {
    const dedo = e.changedTouches?.[0] ?? e;
    const punto = [Math.round(dedo.clientX), Math.round(dedo.clientY)];
    sucesos.push(`${e.type} ${Math.round(performance.now() - desde)} ms, en «${nombre(e.target)}», bajo el dedo «${nombre(document.elementFromPoint(...punto))}» ${punto}, botón ${caja()}`);
  };
  const tipos = ['pointerdown', 'touchstart', 'touchend', 'touchcancel', 'pointerup', 'pointercancel', 'click'];
  const como = { capture: true, passive: true };
  for (const tipo of tipos) document.addEventListener(tipo, oir, como);
  const antes = caja();
  window.__toques = {
    sucesos,
    quitar: () => tipos.forEach((t) => document.removeEventListener(t, oir, como)),
    ver: () => ({ instalado, botonAlEmpezar: antes, botonAhora: caja(), sucesos }),
  };
}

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
      throw error;
    }
  }
  return { paso, foto, pasos };
}
