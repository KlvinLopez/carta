#!/usr/bin/env node
/**
 * Qué trabajos corre «Teléfonos simulados» (T-4.100). Sin nada, una vuelta: todos menos los `aparte`; con `SOLO` (lo que se escribe al lanzarlo a mano) o
 * con una línea `Teléfonos: ios-nota, android-camara` en el mensaje del commit, sólo ésos.
 *
 * `ventana`: el simulador con su ventana abierta y una tarjeta de sonido virtual, para oírlo. `dos`: dos Android a la vez.
 * `maquina`, `xcode`, `ios` y `modelo`: otra máquina de GitHub, otro Xcode, otro iOS u otro iPhone que los de siempre.
 * `aparte`: sólo si se pide por su nombre (la rama de otra tarea, algo que sólo importa al cambiar esa parte, o tres cuartos de hora de espera).
 * `roto`: el mismo guion con Carta rota a propósito. `cae`: es un control, y pasa sólo si sale en rojo lo que dice.
 * `rama`: el código de Carta que se prueba (una rama o un SHA), en vez del de aquí.
 */
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** iOS 26 en la máquina de macOS 15: el mismo iPhone que en la de macOS 26, que se ahoga y tarda casi el doble. */
const IOS_26 = { maquina: 'macos-15', xcode: '26.3', ios: '26', modelo: 'iPhone 17' };
/** El iPhone de hace un año, el que menos pesa: para lo que necesita la máquina suelta (el sonido, los relojes). */
const IOS_18 = { maquina: 'macos-15', ios: '18', modelo: 'iPhone 16' };
export const TRABAJOS = {
  'ios-teclado': { que: 'el teclado y las seis cifras', corta: '1', guion: 'teclado', ...IOS_26 },
  'ios-teclado-18': { que: 'el teclado y las seis cifras, en iOS 18', guion: 'teclado', ...IOS_18 },
  'ios-nota': { que: 'la nota', corta: '1', guion: 'nota', ...IOS_26 },
  'ios-vaiven': { que: 'la nota corregida con la red lenta', aparte: '1', guion: 'nota', pasos: 'vaiven', ...IOS_26 },
  'ios-nota-rota': { que: 'control: la nota, sin guardarla', guion: 'nota', roto: '1', cae: 'sin cerrar el teclado, la nota llega', ...IOS_26 },
  'ios-nota-18': { que: 'la nota, en iOS 18', guion: 'nota', ...IOS_18 },
  'ios-hoja': { que: 'deslizar una hoja abierta', corta: '1', guion: 'hoja', ...IOS_26 },
  'ios-hoja-18': { que: 'deslizar una hoja abierta, en iOS 18', guion: 'hoja', ...IOS_18 },
  'ios-hoja-suelta': { que: 'control: deslizar una hoja, con el fondo suelto', guion: 'hoja', pasos: 'paginas', cae: 'el fondo suelto · el encabezado: lo de atrás no se mueve', ...IOS_26 },
  'ios-unirme': { que: 'el toque en «Unirme a la mesa», veinte veces', aparte: '1', guion: 'unirme', ...IOS_26 },
  'ios-unirme-18': { que: 'el toque en «Unirme a la mesa», veinte veces, en iOS 18', aparte: '1', guion: 'unirme', ...IOS_18 },
  'ios-unirme-ajena': { que: 'control: veinte toques en una página que no es de Carta', aparte: '1', guion: 'unirme', pasos: 'pagina', ...IOS_26 },
  'ios-unirme-ajena-18': { que: 'control: veinte toques en una página que no es de Carta, en iOS 18', aparte: '1', guion: 'unirme', pasos: 'pagina', ...IOS_18 },
  // Si el corte a los 6 s del servidor de prueba es lo que deja un «Sin conexión»: con él y con 400 s.
  'ios-corte': { que: 'el toque cuando el servidor está por cerrar la conexión', aparte: '1', guion: 'unirme', pasos: 'corte', ...IOS_26 },
  'ios-corte-18': { que: 'el toque cuando el servidor está por cerrar la conexión, en iOS 18', aparte: '1', guion: 'unirme', pasos: 'corte', ...IOS_18 },
  'ios-corte-largo': { que: 'lo mismo, sin cortar la conexión en 400 s', aparte: '1', guion: 'unirme', pasos: 'corte,largo', ...IOS_26 },
  'ios-corte-largo-18': { que: 'lo mismo, sin cortar la conexión en 400 s, en iOS 18', aparte: '1', guion: 'unirme', pasos: 'corte,largo', ...IOS_18 },
  // Cien toques con registro en los dos sitios donde uno se perdió sin aviso.
  'ios-barra': { que: 'el «Unirme a la mesa» de la barra del menú, 25 veces', aparte: '1', guion: 'unirme', pasos: 'barra', ...IOS_26 },
  'ios-barra-18': { que: 'el «Unirme a la mesa» de la barra del menú, 25 veces, en iOS 18', aparte: '1', guion: 'unirme', pasos: 'barra', ...IOS_18 },
  'ios-pedir': { que: '«Pedir otra vez» con la hoja abierta, 26 veces', aparte: '1', guion: 'nota', pasos: 'notas,largo', ...IOS_26 },
  'ios-pedir-18': { que: '«Pedir otra vez» con la hoja abierta, 26 veces, en iOS 18', aparte: '1', guion: 'nota', pasos: 'notas,largo', ...IOS_18 },
  // Por qué el navegador cancela un toque: cuatro páginas que cambian una sola cosa, alternadas en el mismo iPhone.
  'ios-cancela': { que: 'por qué se cancela un toque, cuatro páginas', aparte: '1', guion: 'cancela', minutos: 75, ...IOS_26 },
  'ios-cancela-18': { que: 'por qué se cancela un toque, cuatro páginas, en iOS 18', aparte: '1', guion: 'cancela', minutos: 75, ...IOS_18 },
  'ios-personal': { que: 'el ícono del personal y «Usar este teléfono»', guion: 'iphone-personal', ...IOS_26 },
  'ios-mesa-prueba-1': { que: 'una mesa, con la rama de prueba 440df260 (1 de 3)', aparte: '1', guion: 'mesa', rama: '440df260adc6b2ccf76b9c11a6431d06bde252f5', ...IOS_26 },
  'ios-mesa-prueba-2': { que: 'una mesa, con la rama de prueba 440df260 (2 de 3)', aparte: '1', guion: 'mesa', rama: '440df260adc6b2ccf76b9c11a6431d06bde252f5', ...IOS_26 },
  'ios-mesa-prueba-3': { que: 'una mesa, con la rama de prueba 440df260 (3 de 3)', aparte: '1', guion: 'mesa', rama: '440df260adc6b2ccf76b9c11a6431d06bde252f5', ...IOS_26 },
  'ios-mesa-master-1': { que: 'una mesa, con el producto de master (1 de 3)', aparte: '1', corta: '1', guion: 'mesa', rama: '447fd395b1cf7d7e5c2f7d7b3c648680e7984a14', ...IOS_26 },
  'ios-mesa-rota-master-1': { que: 'control: la mesa sin avisos, con master (1 de 3)', aparte: '1', guion: 'mesa', roto: '1', cae: 'en 1 segundo o menos', rama: '447fd395b1cf7d7e5c2f7d7b3c648680e7984a14', ...IOS_26 },
  'ios-mesa-master-2': { que: 'una mesa, con el producto de master (2 de 3)', aparte: '1', corta: '1', guion: 'mesa', rama: '447fd395b1cf7d7e5c2f7d7b3c648680e7984a14', ...IOS_26 },
  'ios-mesa-rota-master-2': { que: 'control: la mesa sin avisos, con master (2 de 3)', aparte: '1', guion: 'mesa', roto: '1', cae: 'en 1 segundo o menos', rama: '447fd395b1cf7d7e5c2f7d7b3c648680e7984a14', ...IOS_26 },
  'ios-mesa-master-3': { que: 'una mesa, con el producto de master (3 de 3)', aparte: '1', corta: '1', guion: 'mesa', rama: '447fd395b1cf7d7e5c2f7d7b3c648680e7984a14', ...IOS_26 },
  'ios-mesa-rota-master-3': { que: 'control: la mesa sin avisos, con master (3 de 3)', aparte: '1', guion: 'mesa', roto: '1', cae: 'en 1 segundo o menos', rama: '447fd395b1cf7d7e5c2f7d7b3c648680e7984a14', ...IOS_26 },
  'ios-icono-a': { que: 'temporal: el ícono, como hoy', aparte: '1', guion: 'icono', pasos: 'forma-A', ...IOS_26 },
  'ios-icono-a-18': { que: 'temporal: iOS 18: el ícono, como hoy', aparte: '1', guion: 'icono', pasos: 'forma-A', ...IOS_18 },
  'ios-icono-b': { que: 'temporal: el ícono, ya en el HTML, y en la segunda visita', aparte: '1', guion: 'icono', pasos: 'forma-B', ...IOS_26 },
  'ios-icono-b-18': { que: 'temporal: iOS 18: el ícono, ya en el HTML, y en la segunda visita', aparte: '1', guion: 'icono', pasos: 'forma-B', ...IOS_18 },
  'ios-icono-c': { que: 'temporal: el ícono, lo pone el JS en un HTML sin manifiesto, y desde una mesa', aparte: '1', guion: 'icono', pasos: 'forma-C', ...IOS_26 },
  'ios-icono-c-18': { que: 'temporal: iOS 18: el ícono, lo pone el JS en un HTML sin manifiesto, y desde una mesa', aparte: '1', guion: 'icono', pasos: 'forma-C', ...IOS_18 },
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
  // T-4.139, para T-4.131: lo que se pidió llega con «Mi orden» abierta y la hoja crece bajo el dedo.
  'ios-pegado': { que: 'el toque pegado en «Mi orden»', corta: '1', guion: 'pegado', ...IOS_26 },
  'ios-pegado-roto': { que: 'control: el toque pegado, sin la guarda', guion: 'pegado', roto: '1', cae: 'un toque pegado a lo que se pidió', ...IOS_26 },
  'android-pegado': { que: 'el toque pegado en «Mi orden»', guion: 'pegado' },
  'android-pegado-roto': { que: 'control: el toque pegado, sin la guarda', guion: 'pegado', roto: '1', cae: 'un toque pegado a lo que se pidió' },
  // T-4.139, para T-4.114: los textos legales llegan con el teclado abierto y empujan «Entrar a la mesa».
  'ios-teclado-textos': { que: 'el teclado, con los renglones legales que llegan tarde', corta: '1', guion: 'teclado', pasos: 'textos', ...IOS_26 },
  'ios-teclado-textos-18': { que: 'iOS 18: el teclado, con los renglones legales', guion: 'teclado', pasos: 'textos', ...IOS_18 },
  // En una pantalla alta la hoja crece hacia arriba y el botón no se mueve: volver a medir sólo cuenta con la hoja ya llena.
  'ios-teclado-textos-chico': { que: 'iPhone chico: el teclado, con los renglones legales', guion: 'teclado', pasos: 'textos', ...IOS_18, modelo: 'iPhone SE (3rd generation)' },
  'ios-teclado-textos-roto': { que: 'control: en el iPhone chico, los renglones llegan y nadie vuelve a medir', guion: 'teclado', pasos: 'textos', roto: '1', cae: 'y «Entrar a la mesa»', ...IOS_18, modelo: 'iPhone SE (3rd generation)' },
  // T-4.139, para T-4.128: tres pedidos entran mientras la mesa se desliza.
  'ios-deslice': { que: 'el pedido que entra mientras el dedo desliza', corta: '1', guion: 'mesero', pasos: 'deslice,atender', ...IOS_26 },
  'ios-deslice-18': { que: 'iOS 18: el pedido que entra mientras el dedo desliza', guion: 'mesero', pasos: 'deslice,atender', ...IOS_18 },
  'ios-deslice-roto': { que: 'control: el desliz, sin compensar', guion: 'mesero', pasos: 'deslice', roto: '1', cae: 'con la lista quieta', ...IOS_26 },
  'android-deslice': { que: 'el pedido que entra mientras el dedo desliza', guion: 'mesero', pasos: 'deslice,atender' },
  'android-deslice-roto': { que: 'control: el desliz, sin compensar', guion: 'mesero', pasos: 'deslice', roto: '1', cae: 'con la lista quieta' },
  // T-4.139: el control del toque sobre «Atender» recién movido, que corre en los tres de arriba.
  'ios-atender-roto': { que: 'control: «Atender» recién movido, sin la guarda', guion: 'mesero', pasos: 'atender', roto: '1', cae: 'un toque donde estaba «Atender»', ...IOS_26 },
  'android-atender-roto': { que: 'control: «Atender» recién movido, sin la guarda', guion: 'mesero', pasos: 'atender', roto: '1', cae: 'un toque donde estaba «Atender»' },
  // T-4.139: quien se unió con el QR del mesero vuelve a cargar la página. Su control es el propio fallo de Carta.
  'ios-recarga': { que: 'recargar tras unirse con el QR del mesero', corta: '1', guion: 'recarga', ...IOS_26 },
  'android-recarga': { que: 'recargar tras unirse con el QR del mesero', corta: '1', guion: 'recarga' },
  // T-4.139, para T-4.128: mediciones de la inercia con y sin la compensación. No juzgan a Carta.
  'ios-inercia': { que: 'medición: la inercia cuando entran pedidos', aparte: '1', guion: 'mesero', pasos: 'inercia', ...IOS_26 },
  'ios-inercia-sin': { que: 'medición: lo mismo, sin la compensación', aparte: '1', guion: 'mesero', pasos: 'inercia', roto: '1', ...IOS_26 },
  'ios-inercia-18': { que: 'iOS 18: medición de la inercia cuando entran pedidos', aparte: '1', guion: 'mesero', pasos: 'inercia', ...IOS_18 },
  'ios-inercia-18-sin': { que: 'iOS 18: medición, sin la compensación', aparte: '1', guion: 'mesero', pasos: 'inercia', roto: '1', ...IOS_18 },
  'android-inercia': { que: 'medición: la inercia cuando entran pedidos', aparte: '1', guion: 'mesero', pasos: 'inercia' },
  'android-inercia-sin': { que: 'medición: lo mismo, sin la compensación', aparte: '1', guion: 'mesero', pasos: 'inercia', roto: '1' },
  // T-4.144: la misma recarga contra la rama del arreglo, antes de que entre a `master` y sin unirla aquí.
  // T-4.145: la misma recarga contra su rama, antes de unirla.
  'ios-recarga-145': { que: 'recargar tras unirse con el QR, con T-4.145', aparte: '1', guion: 'recarga', rama: 'c46bfd17e213f824764373f9a13e70ad9ffa9e6d', ...IOS_26 },
  'ios-recarga-145-18': { que: 'iOS 18: recargar tras unirse con el QR, con T-4.145', aparte: '1', guion: 'recarga', rama: 'c46bfd17e213f824764373f9a13e70ad9ffa9e6d', ...IOS_18 },
  'android-recarga-145': { que: 'recargar tras unirse con el QR, con T-4.145', aparte: '1', guion: 'recarga', rama: 'c46bfd17e213f824764373f9a13e70ad9ffa9e6d' },
  'ios-recarga-144': { que: 'recargar tras unirse con el QR, con el arreglo de T-4.144', aparte: '1', guion: 'recarga', rama: '7d489a74427084ebf18dde992be4d85b366c64eb', ...IOS_26 },
  'android-recarga-144': { que: 'recargar tras unirse con el QR, con el arreglo de T-4.144', aparte: '1', guion: 'recarga', rama: '7d489a74427084ebf18dde992be4d85b366c64eb' },
  // T-4.139, para T-4.83: un nombre en «Agotado» con el teclado abierto.
  'android-agotado': { que: 'un nombre en «Agotado» con el teclado abierto', guion: 'mesero', pasos: 'agotado' },
  'android-agotado-roto': { que: 'control: «Agotado», con la hoja corriéndose al soltar el campo', guion: 'mesero', pasos: 'agotado', roto: '1', cae: 'con el teclado abierto' },
  // T-4.139, para T-4.71: la tarjeta de los avisos llega a «Mesas».
  'ios-tarjeta': { que: 'la tarjeta de los avisos en «Mesas»', corta: '1', guion: 'mesero', pasos: 'tarjeta', ...IOS_26 },
  'ios-tarjeta-roto': { que: 'control: la tarjeta, sin compensar', guion: 'mesero', pasos: 'tarjeta', roto: '1', cae: 'un toque en una mesa justo cuando llega', ...IOS_26 },
  'android-tarjeta': { que: 'la tarjeta de los avisos en «Mesas»', guion: 'mesero', pasos: 'tarjeta' },
  'android-tarjeta-roto': { que: 'control: la tarjeta, sin compensar', guion: 'mesero', pasos: 'tarjeta', roto: '1', cae: 'un toque en una mesa justo cuando llega' },
  // T-4.130, una medición: cuánto crece cada texto de Carta con la letra grande del teléfono y del navegador.
  'ios-letra': { que: 'la letra grande del iPhone', aparte: '1', guion: 'letra', minutos: 60, ...IOS_26 },
  'ios-letra-18': { que: 'la letra grande del iPhone, en iOS 18', aparte: '1', guion: 'letra', minutos: 60, ...IOS_18 },
  'android-letra': { que: 'la letra grande del Android', aparte: '1', guion: 'letra', minutos: 60 },
  'android-teclado': { que: 'el teclado y las seis cifras', guion: 'teclado' },
  'android-nota': { que: 'la nota', guion: 'nota' },
  'android-nota-rota': { que: 'control: la nota, sin guardarla', guion: 'nota', roto: '1', cae: 'sin cerrar el teclado, la nota llega' },
  'android-mesero': { que: 'el teléfono del mesero', guion: 'mesero' },
  'android-mesero-bis': { que: 'el teléfono del mesero, otra vez', aparte: '1', guion: 'mesero' },
  // Ocho emuladores recién arrancados, sólo con las comandas: si una campana no se graba, para saber si la página la pidió.
  ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((n) => [`android-campana-${n}`, { que: `cada comanda se ve y suena, emulador ${n} de 8`, aparte: '1', guion: 'mesero', pasos: 'comandas' }])),
  'android-mesero-roto': { que: 'control: el mesero, sin avisos ni sonido', guion: 'mesero', roto: '1', cae: 'la comanda se ve en 1 segundo', pasos: 'comandas' },
  'android-quieta': { que: 'una mesa sin movimiento', guion: 'mesero', pasos: 'quieta' },
  'android-quieta-rota': { que: 'control: una mesa sin movimiento, sin sonido', guion: 'mesero', roto: '1', cae: 'la mesa quieta suena una sola vez', pasos: 'quieta' },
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
  // T-4.111, una medición: qué pasa con lo que iba en camino cuando cambia la red. Unos 40 minutos cada uno.
  'android-red-avion': { que: 'la red cambia a media petición: modo avión', aparte: '1', guion: 'red', pasos: 'sin-cambio,avion-1,avion-5', minutos: 75 },
  'android-red-cambio': { que: 'la red cambia a media petición: WiFi y datos', aparte: '1', guion: 'red', pasos: 'wifi-a-datos,datos-a-wifi,wifi-apagado', minutos: 75 },
  'android-red-callada': { que: 'la red se queda callada a media petición', aparte: '1', guion: 'red', pasos: 'callada-5,callada-20', minutos: 75 },
  // Parte 2: cuánto tarda en verse el menú si el cambio cae con el reintento en camino. La segunda, con el frontend del PR 248.
  'android-red-persona': { que: 'el menú con el reintento en camino', aparte: '1', guion: 'red', pasos: 'persona,avion-1,wifi-a-datos,datos-a-wifi,callada-5', minutos: 75 },
  'android-red-persona-248': { que: 'el menú con el reintento en camino, con el PR 248', aparte: '1', guion: 'red', pasos: 'persona,rama=d791621793309edd72e8372f3f8a41770588bfa0,avion-1,wifi-a-datos,datos-a-wifi,callada-5', minutos: 75 },
};

/** Cada código que se prueba, con su build. */
const distDe = (rama) => (rama ? `dist-${rama.replace(/\W+/g, '-').slice(-24)}` : 'dist');

/** La vuelta corta: lo que más se rompe en un iPhone, y todo lo de Android. */
export const enLaCorta = (id) => Boolean(TRABAJOS[id]?.corta) || (id.startsWith('android') && !TRABAJOS[id]?.aparte);

function elegir() {
  // Una rama recién salida de `master` trae el mensaje de un PR fusionado, con los de todos sus commits: ésos no piden nada.
  const mensaje = /^.*\(#\d+\)$/.test((process.env.MENSAJE ?? '').split('\n')[0].trim()) ? '' : (process.env.MENSAJE ?? '');
  const pedidos = (process.env.SOLO || /^Teléfonos: (.+)$/m.exec(mensaje)?.[1] || '')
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
