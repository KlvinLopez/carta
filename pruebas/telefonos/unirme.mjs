#!/usr/bin/env node
/**
 * Cuántas veces cuenta el toque en «Unirme a la mesa» (T-4.100). En una vuelta, dos iPhone lo tocaron unos 3 s después de
 * abrir `/m/llave` y no salió ninguna petición. Aquí se abre y se toca veinte veces, la mitad a los 3 s de pedida la
 * página y la mitad a los 10, y de cada toque se anota qué le llegó a la página y si salió la petición.
 *
 * `PASOS=pagina` es el control: lo mismo contra una página que no es de Carta y sólo tiene un botón, en el mismo sitio. Si
 * también ahí se pierden toques, es el simulador.
 *
 * `PASOS=corte` toca con la conexión 5.5, 6 y 6.5 s sin uso, alrededor de cuando el servidor de prueba la cierra: una vez
 * salió «Sin conexión» justo ahí y el `POST` no llegó. `PASOS=corte,largo` es lo mismo sin ese corte (400 s, los de
 * Cloudflare). Si sale con uno y no con el otro, la causa es el corte.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { comun, decir, esperar, esperarA, levantar, SALIDA } from './entorno.mjs';
import { abrirTelefono, pasosDe, tocarUnirme } from './telefono.mjs';

const CORTE = (process.env.PASOS ?? '').includes('corte');
if ((process.env.PASOS ?? '').includes('largo')) process.env.CORTE_OCIOSO_S = '400';
const VUELTAS = Number(process.env.VUELTAS ?? (CORTE ? '30' : '20'));
/** Segundos desde que se pidió la página; con `corte`, desde que terminó la última petición. */
const ESPERAS = CORTE ? [5.5, 6, 6.5] : [3, 10];
const AJENA = (process.env.PASOS ?? '').includes('pagina');
const BOTON_SOLO = '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><button style="position:fixed;left:24px;right:24px;top:525px;height:48px;font-size:16px">Unirme a la mesa</button>';
const { frente, servidor, apagar } = await levantar();
let telefono;
const { paso, foto, pasos } = pasosDe(() => telefono, SALIDA);
const resultados = [];
const vueltas = [];
const comprobar = (nombre, bien, detalle = '') => {
  resultados.push({ nombre, bien, detalle });
  decir(`  ${bien ? '✓' : '✗'} ${nombre}${detalle ? `: ${detalle}` : ''}`);
};
const cargas = () => frente.peticiones.filter((p) => p.metodo === 'GET' && p.ruta.startsWith('/m/llave'));
/** Las que el servidor ya contestó: la siguiente vuelta da entrada según cómo quedó la mesa. */
const entradas = () => frente.peticiones.filter((p) => p.metodo === 'POST' && p.ruta.endsWith('/sesion/entrar') && p.estado !== null).length;

/** Cuándo terminó la última petición anterior a `hasta` (sin contar el `POST` del propio toque). */
const ultima = (hasta = Infinity) =>
  Math.max(0, ...frente.peticiones.filter((p) => !p.ruta.endsWith('/sesion/entrar')).map((p) => p.t + (p.ms ?? 0)).filter((fin) => fin < hasta));
/** Cuándo llegó el `click` a la página, en el reloj de esta máquina (el simulador usa el mismo). */
const clickEn = (toques) => {
  const { instalado, sucesos } = toques[0]?.rastro ?? {};
  const click = sucesos?.find((s) => s.startsWith('click '));
  return click ? instalado + Number(click.split(' ')[1]) : null;
};
/** Lo que pasa entre pedir el toque y que el dedo llegue, medido en la vuelta anterior. */
let tarda = 0.9;

try {
  telefono = await paso('el navegador abierto', () => abrirTelefono(frente));
  const mesero = await comun.PersonalDeGuion.entrar(servidor);
  const mesa = servidor.mesas()[0];
  for (let vez = 1; vez <= VUELTAS; vez += 1) {
    const espera = ESPERAS[vez % ESPERAS.length];
    // Con `?vez=` cada vuelta carga la página de nuevo: con la misma dirección, el `#` solo no la recarga.
    const ruta = AJENA ? `/pagina-ajena?vez=${vez}` : (await mesero.darEntrada(mesa.numero)).rutaLlave.replace('#', `?vez=${vez}#`);
    if (AJENA) frente.paginas.set(ruta, BOTON_SOLO);
    const habia = cargas().length;
    const antes = entradas();
    await telefono.abrir(`${frente.carta}${ruta}`);
    // La página ajena no la sirve Carta: no queda entre las peticiones y se cuenta desde que se abre.
    if (!AJENA && !(await esperarA(() => cargas().length > habia, { plazo: 60_000 }))) throw new Error(`En la vuelta ${vez} no se pidió la página.`);
    const pedida = AJENA ? Date.now() : cargas().at(-1).t;
    await telefono.buscar({ boton: 'Unirme a la mesa' }, { plazo: 60_000 });
    let toco;
    let pedido;
    const toques = await tocarUnirme(telefono, {
      antes: async () => {
        if (CORTE) {
          // Pueden llegar más peticiones mientras se espera: la cuenta vuelve a empezar.
          for (let faltan; (faltan = ultima() + (espera - tarda) * 1000 - Date.now()) > 0; ) await esperar(Math.min(faltan, 200));
        } else await esperar(Math.max(0, pedida + espera * 1000 - Date.now()));
        pedido ??= Date.now();
        toco ??= (Date.now() - pedida) / 1000;
      },
    });
    const salio = AJENA ? toques.some((t) => t.conClick) : await esperarA(() => entradas() > antes, { plazo: 15_000 });
    const vuelta = { vez, espera, toco, salio, toques };
    const click = clickEn(toques);
    if (CORTE && click) {
      vuelta.sinUso = (click - ultima(click - 20)) / 1000;
      tarda = (click - pedido) / 1000;
    }
    vueltas.push(vuelta);
    decir(`  · ${vez}: ${CORTE ? `sin uso ${vuelta.sinUso?.toFixed(2) ?? '?'} s` : `a los ${toco.toFixed(1)} s`}, ${toques.length === 1 ? 'un toque' : `${toques.length} toques`}, ${salio ? 'salió la petición' : 'SIN petición'}`);
    if (vez === 1 || !salio) await foto(`vuelta${vez}`);
    if (CORTE && !salio) {
      // Lo que vive quien le pase: qué dice la pantalla y si el segundo toque entra sin más.
      vuelta.sinConexion = await telefono.mirar(() => document.body.innerText.includes('Sin conexión'));
      await esperar(1000);
      await tocarUnirme(telefono, { toques: 1 });
      vuelta.segundoEntra = await esperarA(() => entradas() > antes, { plazo: 15_000 });
      decir(`      la pantalla ${vuelta.sinConexion ? 'dice' : 'no dice'} «Sin conexión»; el segundo toque ${vuelta.segundoEntra ? 'entra' : 'NO entra'}`);
    }
  }
  if (CORTE) {
    for (const espera of ESPERAS) {
      const suyas = vueltas.filter((v) => v.espera === espera);
      const usos = suyas.map((v) => v.sinUso).filter((s) => s !== undefined);
      comprobar(`con la conexión ${espera} s sin uso, el toque entra`, suyas.every((v) => v.salio), `${suyas.filter((v) => v.salio).length} de ${suyas.length}${usos.length ? ` (sin uso de ${Math.min(...usos).toFixed(2)} a ${Math.max(...usos).toFixed(2)} s)` : ''}`);
    }
    const falladas = vueltas.filter((v) => !v.salio);
    if (falladas.length) {
      comprobar('el toque que no entra dice «Sin conexión»', falladas.every((v) => v.sinConexion), `${falladas.filter((v) => v.sinConexion).length} de ${falladas.length}`);
      comprobar('y el segundo toque entra', falladas.every((v) => v.segundoEntra), `${falladas.filter((v) => v.segundoEntra).length} de ${falladas.length}`);
    }
  }
  for (const espera of CORTE ? [] : ESPERAS) {
    const suyas = vueltas.filter((v) => v.espera === espera);
    const bien = suyas.filter((v) => v.salio && v.toques.length === 1).length;
    comprobar(`al unirse a los ${espera} s de pedida la página, cuenta el primer toque`, bien === suyas.length, `${bien} de ${suyas.length}`);
  }
  const otra = vueltas.filter((v) => v.toques.length > 1);
  if (otra.length && !CORTE) comprobar('cuando el primer toque no cuenta, cuenta el segundo', otra.every((v) => v.salio), `${otra.filter((v) => v.salio).length} de ${otra.length}`);
  const conClick = vueltas.filter((v) => v.toques.some((t) => t.conClick));
  if (!AJENA && !CORTE) comprobar('cada `click` que llega a la página saca su petición', conClick.every((v) => v.salio), `${conClick.filter((v) => v.salio).length} de ${conClick.length}`);
} catch (error) {
  comprobar('el guion llegó al final', false, error.message);
  decir(error.stack);
} finally {
  writeFileSync(join(SALIDA, 'unirme.json'), comun.limpio(JSON.stringify({ resultados, vueltas, pasos }, null, 1)));
  await telefono?.cerrar().catch(() => undefined);
  await apagar();
}
const mal = resultados.filter((r) => !r.bien);
decir(`\n${resultados.length - mal.length} de ${resultados.length} comprobaciones bien.`);
process.exit(mal.length ? 1 : 0);
