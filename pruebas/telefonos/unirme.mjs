#!/usr/bin/env node
/**
 * Cuántas veces cuenta el toque en «Unirme a la mesa» (T-4.100). En una vuelta, dos iPhone lo tocaron unos 3 s después de
 * abrir `/m/llave` y no salió ninguna petición. Aquí se abre y se toca veinte veces, la mitad a los 3 s de pedida la
 * página y la mitad a los 10, y de cada toque se anota qué le llegó a la página y si salió la petición.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { comun, decir, esperar, esperarA, levantar, SALIDA } from './entorno.mjs';
import { abrirTelefono, pasosDe, tocarUnirme } from './telefono.mjs';

const VUELTAS = Number(process.env.VUELTAS ?? '20');
const ESPERAS = [3, 10];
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
const entradas = () => frente.peticiones.filter((p) => p.metodo === 'POST' && p.ruta.endsWith('/sesion/entrar')).length;

try {
  telefono = await paso('el navegador abierto', () => abrirTelefono(frente));
  const mesero = await comun.PersonalDeGuion.entrar(servidor);
  const mesa = servidor.mesas()[0];
  for (let vez = 1; vez <= VUELTAS; vez += 1) {
    const espera = ESPERAS[vez % ESPERAS.length];
    // Con `?vez=` cada vuelta carga la página de nuevo: con la misma dirección, el `#` solo no la recarga.
    const ruta = (await mesero.darEntrada(mesa.numero)).rutaLlave.replace('#', `?vez=${vez}#`);
    const habia = cargas().length;
    const antes = entradas();
    await telefono.abrir(`${frente.carta}${ruta}`);
    if (!(await esperarA(() => cargas().length > habia, { plazo: 60_000 }))) throw new Error(`En la vuelta ${vez} no se pidió la página.`);
    const pedida = cargas().at(-1).t;
    await telefono.buscar({ boton: 'Unirme a la mesa' }, { plazo: 60_000 });
    let toco;
    const toques = await tocarUnirme(telefono, {
      antes: async () => {
        await esperar(Math.max(0, pedida + espera * 1000 - Date.now()));
        toco ??= (Date.now() - pedida) / 1000;
      },
    });
    const salio = await esperarA(() => entradas() > antes, { plazo: 15_000 });
    vueltas.push({ vez, espera, toco, salio, toques });
    decir(`  · ${vez}: a los ${toco.toFixed(1)} s, ${toques.length === 1 ? 'un toque' : `${toques.length} toques`}, ${salio ? 'salió la petición' : 'SIN petición'}`);
    if (vez === 1 || !salio) await foto(`vuelta${vez}`);
  }
  for (const espera of ESPERAS) {
    const suyas = vueltas.filter((v) => v.espera === espera);
    const bien = suyas.filter((v) => v.salio && v.toques.length === 1).length;
    comprobar(`al unirse a los ${espera} s de pedida la página, cuenta el primer toque`, bien === suyas.length, `${bien} de ${suyas.length}`);
  }
  const otra = vueltas.filter((v) => v.toques.length > 1);
  if (otra.length) comprobar('cuando el primer toque no cuenta, cuenta el segundo', otra.every((v) => v.salio), `${otra.filter((v) => v.salio).length} de ${otra.length}`);
  const conClick = vueltas.filter((v) => v.toques.some((t) => t.conClick));
  comprobar('cada `click` que llega a la página saca su petición', conClick.every((v) => v.salio), `${conClick.filter((v) => v.salio).length} de ${conClick.length}`);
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
