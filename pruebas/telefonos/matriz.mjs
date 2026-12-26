#!/usr/bin/env node
/**
 * Qué trabajos corre «Teléfonos simulados» (T-4.100). Sin nada, una vuelta: todos menos los `aparte`; con `SOLO` (lo que se escribe al lanzarlo a mano) o
 * con una línea `Teléfonos: ios-nota, android-camara` en el mensaje del commit, sólo ésos.
 *
 * `ventana`: el simulador con su ventana abierta y una tarjeta de sonido virtual, para oírlo. `dos`: dos Android a la vez.
 * `maquina`, `xcode`, `ios` y `modelo`: otra máquina de GitHub, otro Xcode, otro iOS u otro iPhone que los de siempre.
 * `aparte`: sólo si se pide por su nombre (la rama de otra tarea, o tres cuartos de hora de espera).
 * `roto`: el mismo guion con Carta rota a propósito. `cae`: es un control, y pasa sólo si sale en rojo lo que dice.
 * `rama`: el código de Carta que se prueba (una rama o un SHA), en vez del de aquí.
 */
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** T-4.97: su punta definitiva (PR 243) y el código justo antes de su último arreglo, que es el control. */
const LA_NOTA_ARREGLADA = '103c341c8fc7ab12400737026b83d24d36cf96ac';
const LA_NOTA_DE_ANTES = '00a0ea83180b4a1d0ae215457f22bef34e413d17';
const EL_TECLADO_ARREGLADO = '36dd0dcbf7389fbf4f495807f9d663fa61df295e';
/** iOS 26 en la máquina de macOS 15: el mismo iPhone que en la de macOS 26, que se ahoga y tarda casi el doble. */
const IOS_26 = { maquina: 'macos-15', xcode: '26.3', ios: '26', modelo: 'iPhone 17' };
/** El iPhone de hace un año, el que menos pesa: para lo que necesita la máquina suelta (el sonido, los relojes). */
const IOS_18 = { maquina: 'macos-15', ios: '18', modelo: 'iPhone 16' };
export const TRABAJOS = {
  'ios-teclado': { que: 'el teclado y las seis cifras', corta: '1', guion: 'teclado', ...IOS_26 },
  'ios-teclado-18': { que: 'el teclado y las seis cifras, en iOS 18', guion: 'teclado', ...IOS_18 },
  'ios-teclado-arreglado': { que: 'el teclado y las seis cifras, con el arreglo de T-4.104', aparte: '1', guion: 'teclado', rama: EL_TECLADO_ARREGLADO, ...IOS_26 },
  'ios-teclado-arreglado-18': { que: 'el teclado y las seis cifras, con el arreglo de T-4.104, en iOS 18', aparte: '1', guion: 'teclado', rama: EL_TECLADO_ARREGLADO, ...IOS_18 },
  'ios-nota': { que: 'la nota', corta: '1', guion: 'nota', ...IOS_26 },
  'ios-nota-arreglada': { que: 'la nota, con el arreglo de T-4.97', aparte: '1', guion: 'nota', rama: LA_NOTA_ARREGLADA, ...IOS_26 },
  'ios-nota-arreglada-18': { que: 'la nota, con el arreglo de T-4.97, en iOS 18', aparte: '1', guion: 'nota', rama: LA_NOTA_ARREGLADA, ...IOS_18 },
  'ios-vaiven': { que: 'la nota corregida con la red lenta, con el arreglo de T-4.97', aparte: '1', guion: 'nota', pasos: 'vaiven', rama: LA_NOTA_ARREGLADA, ...IOS_26 },
  'ios-vaiven-18': { que: 'la nota corregida con la red lenta, con el arreglo de T-4.97, en iOS 18', aparte: '1', guion: 'nota', pasos: 'vaiven', rama: LA_NOTA_ARREGLADA, ...IOS_18 },
  'ios-vaiven-antes': { que: 'control: la nota corregida con la red lenta, antes del último arreglo de T-4.97', aparte: '1', guion: 'nota', pasos: 'vaiven', rama: LA_NOTA_DE_ANTES, cae: 'corregida después de tocar «Confirmar»', ...IOS_18 },
  'ios-nota-rota': { que: 'control: la nota, sin guardarla', guion: 'nota', roto: '1', cae: 'sin cerrar el teclado, la nota llega', ...IOS_26 },
  'ios-nota-18': { que: 'la nota, en iOS 18', guion: 'nota', ...IOS_18 },
  'ios-hoja': { que: 'deslizar una hoja abierta', corta: '1', guion: 'hoja', ...IOS_26 },
  'ios-hoja-18': { que: 'deslizar una hoja abierta, en iOS 18', guion: 'hoja', ...IOS_18 },
  'ios-hoja-teclado': { que: 'deslizar una hoja abierta, con el arreglo de T-4.104', aparte: '1', guion: 'hoja', rama: EL_TECLADO_ARREGLADO, ...IOS_26 },
  'ios-hoja-detenida': { que: 'deslizar una hoja abierta, con html también sin desborde', aparte: '1', guion: 'hoja', detener: 'html', ...IOS_26 },
  'ios-hoja-detenida-18': { que: 'deslizar una hoja abierta, con html también sin desborde, en iOS 18', aparte: '1', guion: 'hoja', detener: 'html', ...IOS_18 },
  'ios-hoja-paginas': { que: 'deslizar una hoja que no es de Carta, con el fondo detenido de seis maneras', aparte: '1', guion: 'hoja', pasos: 'paginas', ...IOS_26 },
  'ios-hoja-paginas-18': { que: 'deslizar una hoja que no es de Carta, en iOS 18', aparte: '1', guion: 'hoja', pasos: 'paginas', ...IOS_18 },
  'ios-personal': { que: 'el ícono del personal y «Usar este teléfono»', guion: 'iphone-personal', ...IOS_26 },
  'ios-mesa': { que: 'una mesa, y el mesero en un navegador', corta: '1', guion: 'mesa', ...IOS_26 },
  'ios-mesa-rota': { que: 'control: la mesa, sin avisos', guion: 'mesa', roto: '1', cae: 'en 1 segundo o menos', ...IOS_26 },
  'ios-panel': { que: 'el panel del dueño', guion: 'panel', ...IOS_26 },
  'ios-panel-roto': { que: 'control: el panel, sin avisos', guion: 'panel', roto: '1', cae: 'la comanda aparece sola', ...IOS_26 },
  'ios-cambio': { que: 'cambiarse de mesa', guion: 'cambio', ...IOS_18 },
  'ios-cambio-roto': { que: 'control: cambiarse, sin pedir el cambio', guion: 'cambio', roto: '1', cae: '«Cambiarme a esta mesa»', ...IOS_18 },
  'ios-mesero': { que: 'el teléfono del mesero', guion: 'mesero', ventana: '1', ...IOS_18 },
  'ios-mesero-roto': { que: 'control: el mesero, sin avisos ni sonido', guion: 'mesero', ventana: '1', roto: '1', cae: 'la comanda se ve en 1 segundo', pasos: 'comandas', ...IOS_18 },
  'ios-quieta': { que: 'una mesa sin movimiento', guion: 'mesero', ventana: '1', pasos: 'quieta', ...IOS_18 },
  'ios-avisos': { que: 'Carta Avisos y su ícono', guion: 'iphone-avisos', ...IOS_26 },
  'android-teclado': { que: 'el teclado y las seis cifras', guion: 'teclado' },
  'android-teclado-arreglado': { que: 'el teclado y las seis cifras, con el arreglo de T-4.104', aparte: '1', guion: 'teclado', rama: EL_TECLADO_ARREGLADO },
  'android-nota': { que: 'la nota', guion: 'nota' },
  'android-nota-rota': { que: 'control: la nota, sin guardarla', guion: 'nota', roto: '1', cae: 'sin cerrar el teclado, la nota llega' },
  'android-mesero': { que: 'el teléfono del mesero', guion: 'mesero' },
  'android-mesero-roto': { que: 'control: el mesero, sin avisos ni sonido', guion: 'mesero', roto: '1', cae: 'la comanda se ve en 1 segundo', pasos: 'comandas' },
  'android-quieta': { que: 'una mesa sin movimiento', guion: 'mesero', pasos: 'quieta' },
  'android-mesa': { que: 'una mesa con dos teléfonos a la vez', guion: 'mesa', dos: '1' },
  'android-mesa-rota': { que: 'control: la mesa, sin avisos', guion: 'mesa', dos: '1', roto: '1', cae: 'en 1 segundo o menos' },
  'android-cambio': { que: 'cambiarse de mesa', guion: 'cambio' },
  'android-cambio-roto': { que: 'control: cambiarse, sin pedir el cambio', guion: 'cambio', roto: '1', cae: '«Cambiarme a esta mesa»' },
  'android-panel': { que: 'el panel del dueño', guion: 'panel' },
  'android-panel-roto': { que: 'control: el panel, sin avisos', guion: 'panel', roto: '1', cae: 'la comanda aparece sola' },
  'android-avisos': { que: 'los avisos de la dueña', guion: 'android-avisos' },
  'android-avisos-rotos': { que: 'control: los avisos, con el worker mudo', guion: 'android-avisos', roto: '1', cae: 'el panel dice «Activado»' },
  'android-reposo': { que: 'los avisos con el teléfono quieto 42 minutos', aparte: '1', guion: 'android-avisos', pasos: 'reposo', minutos: 65 },
  'android-reposo-sin-limite': { que: 'los avisos con el teléfono quieto 42 minutos y Chrome sin restricciones', aparte: '1', guion: 'android-avisos', pasos: 'sin-restricciones,reposo', minutos: 65 },
  'android-camara': { que: 'la cámara lee el QR', guion: 'android-camara' },
};

/** Cada código que se prueba, con su build. */
const distDe = (rama) => (rama ? `dist-${rama.replace(/\W+/g, '-').slice(-24)}` : 'dist');

/** La vuelta corta: lo que más se rompe en un iPhone, y todo lo de Android. */
export const enLaCorta = (id) => Boolean(TRABAJOS[id]?.corta) || (id.startsWith('android') && !TRABAJOS[id]?.aparte);

function elegir() {
  const pedidos = (process.env.SOLO || /^Teléfonos: (.+)$/m.exec(process.env.MENSAJE ?? '')?.[1] || '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
  const desconocidos = pedidos.filter((p) => p !== 'corta' && !TRABAJOS[p]);
  if (desconocidos.length) throw new Error(`No existe: ${desconocidos.join(', ')}. Hay: ${Object.keys(TRABAJOS).join(', ')}.`);
  const de = (sistema) =>
    Object.entries(TRABAJOS)
      .filter(([id, t]) => id.startsWith(sistema) && (pedidos.length === 0 ? !t.aparte : pedidos.includes(id) || (pedidos.includes('corta') && enLaCorta(id))))
      .map(([id, t]) => ({ id, ...t, dist: distDe(t.rama) }));
  // Los iPhone reciben el build ya hecho: construirlo en la máquina de macOS tardaba cuatro minutos; en Linux, medio.
  const ramas = [...new Set(de('ios').map((t) => t.rama ?? ''))].map((rama) => ({ rama, dist: distDe(rama) }));
  const lineas = [...['ios', 'android'].map((s) => `${s}=${JSON.stringify(de(s))}`), `builds=${JSON.stringify(ramas)}`];
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lineas.join('\n')}\n`);
  console.log(lineas.join('\n'));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) elegir();
