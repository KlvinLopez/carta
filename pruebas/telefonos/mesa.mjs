#!/usr/bin/env node
/**
 * Una mesa de tres con dos teléfonos a la vez (T-4.100; P1 parte B): el comensal y el mesero, cada uno en su Android; o el
 * comensal en el iPhone y el mesero en el Chrome de la Mac, porque dos iPhones a la vez no caben en ella. Otros dos
 * comensales van por la API. De sentarse a liberar la mesa, con lo que tarda cada pantalla en enterarse de lo que hizo la
 * otra. Cambiarse de mesa va aparte, en `cambio.mjs`.
 *
 * `ROTO=1` es el control: el mismo guion con un build cuyas líneas de avisos no existen. Tiene que salir en rojo.
 */
import { loadavg } from 'node:os';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { comun, decir, esperar, esperarA, levantar, SALIDA, secreto } from './entorno.mjs';
import { distRoto } from './roto.mjs';
import { A_MI_MESA, abrirMiMesa, abrirTelefono, escanear, pasosDe, quietoUnRato, tocarHasta, traerALaVista, unirse } from './telefono.mjs';
import { Vigia } from './vigia.mjs';

const ROTO = process.env.ROTO === '1';
const RONDAS = Number(process.env.VUELTAS ?? '5');
const PLATILLO = 'Guacamole de la casa';
const { frente, servidor, apagar } = await levantar({ dist: ROTO ? distRoto(['/api/v1/op/eventos', '/api/v1/p/sesion/eventos']) : undefined });
let comensal;
let mesero;
const enComensal = pasosDe(() => comensal, SALIDA);
const enMesero = pasosDe(() => mesero, SALIDA);
const resultados = [];
const comprobar = (nombre, bien, detalle = '') => {
  resultados.push({ nombre, bien, detalle });
  decir(`  ${bien ? '✓' : '✗'} ${nombre}${detalle ? `: ${detalle}` : ''}`);
};
let perdidos = 0;
/** Confirmar, hasta que el servidor lo reciba. */
const guardarArbol = async (telefono, nombre) => {
  const arbol = await telefono?.fuente?.().catch((e) => e.message);
  if (arbol) writeFileSync(join(SALIDA, `arbol-${nombre}.xml`), comun.limpio(arbol));
};
const confirma = async () => {
  const salieron = () => frente.peticiones.filter((p) => p.metodo === 'POST' && p.ruta.endsWith('/orden/confirmar')).length;
  const antes = salieron();
  perdidos += (await tocarHasta(comensal, { empieza: 'Confirmar' }, () => salieron() > antes)) - 1;
};
const lista = (tiempos) => tiempos.map((t) => (t === null ? 'no' : `${(t / 1000).toFixed(2)} s`)).join(' · ');
const enMenosDe = (tiempos, ms) => tiempos.length > 0 && tiempos.every((t) => t !== null && t <= ms);
const nb = '\\s';

const [veElPlatillo, veLaComanda, veLaCocina, fases] = [[], [], [], []];

try {
  const mesas = servidor.mesas();
  const mesa = mesas[0];
  const platillo = servidor.sql(`select p.id from platillo p join restaurante r on r.id = p.restaurante_id where r.slug = '${comun.SLUG}' and p.nombre = '${PLATILLO}'`);
  // Cinco distintos: cada uno que agrega otro es un renglón nuevo en su orden, y así se sabe cuál se vio llegar.
  const cinco = servidor
    .sql(`select p.id || '|' || p.nombre from platillo p join categoria_menu c on c.id = p.categoria_id join restaurante r on r.id = p.restaurante_id where r.slug = '${comun.SLUG}' and p.activo and p.disponible and c.activa and p.nombre <> '${PLATILLO}' order by p.nombre limit 5`)
    .split('\n')
    .map((l) => l.split('|'));

  // Los dos a la vez: cada uno con su sesión de Appium.
  [comensal, mesero] = await enComensal.paso('los dos teléfonos con el navegador abierto', () =>
    Promise.all([abrirTelefono(frente), abrirTelefono(frente, { udid: process.env.UDID2 ?? null, nombre: 'mesero', extra: { 'appium:wdaLocalPort': 8101 } })]),
  );
  const veComensal = new Vigia(comensal);
  const veMesero = new Vigia(mesero);

  await enMesero.paso('el mesero entra en su teléfono', async () => {
    await mesero.abrir(`${frente.carta}/staff/${comun.SLUG}`);
    const leer = () => mesero.mirar(() => /[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}/.exec(document.querySelector('[aria-label^="Código QR de "]')?.getAttribute('aria-label') ?? '')?.[0] ?? null).catch(() => null);
    let codigo = null;
    await esperarA(async () => Boolean((codigo = await leer())), { plazo: 60_000 });
    await mesero.cerrarConsejo?.();
    await servidor.aprobarAparato(secreto(codigo, 'codigo-de-aparato'), 'El del mesero');
    await mesero.buscar({ boton: 'Entrar como Marisol' }, { plazo: 30_000 });
    await tocarHasta(mesero, { boton: 'Entrar como Marisol' }, () => mesero.hay({ boton: comun.PIN_DESARROLLO[0] }));
    for (const d of comun.PIN_DESARROLLO) await mesero.tocar({ boton: d });
    await mesero.tocar({ boton: 'Entrar' });
    await mesero.buscar({ empieza: 'Mesa 1, ' });
  });

  /** Por dónde pasó el aviso de una comanda, en milisegundos desde que se mandó confirmar. */
  const recorrido = (en, contesto, pinto) => {
    const hasta = en + (pinto ?? 5000);
    const op = frente.peticiones.filter((p) => p.ruta.startsWith('/api/v1/op/'));
    const avisos = op.flatMap((p) => p.lineas ?? []).filter(([t, m]) => t >= en && t <= hasta && m.includes('event: cambio')).map(([t]) => `+${t - en}`);
    const lecturas = (ruta) => op.filter((p) => p.metodo === 'GET' && p.ruta === ruta && p.t >= en && p.t <= hasta).map((p) => `+${p.t - en} (${p.estado ?? 'sin respuesta'} en ${p.ms ?? '?'} ms)`).join(', ') || 'ninguna';
    // Para que un rojo diga solo si la máquina iba saturada: lo que tardó el servidor en esos segundos y la carga.
    const tardanzas = frente.peticiones.filter((p) => p.ms !== undefined && p.t >= en - 2000 && p.t <= hasta + 2000 && !p.ruta.endsWith('/eventos')).map((p) => p.ms).sort((a, b) => a - b);
    const maquina = `mediana del servidor ${tardanzas[Math.floor(tardanzas.length / 2)] ?? '?'} ms en ${tardanzas.length} respuestas, carga ${loadavg()[0].toFixed(0)}`;
    return `[tocó a las ${new Date(en).toISOString().slice(11, 23)}; ${maquina}] el servidor contestó al confirmar a +${contesto} ms; avisos por la línea: ${avisos.sort().join(', ') || 'ninguno'}; lecturas de las mesas: ${lecturas('/api/v1/op/mesas')}; de las comandas: ${lecturas('/api/v1/op/comandas')}; la pantalla lo dijo ${pinto === null ? 'nunca' : `a +${pinto}`}`;
  };

  decir('▶ Dar entrada y sentarse los tres');
  await enComensal.paso('el comensal escanea', () => escanear(comensal, `${frente.carta}/m/${mesa.codigo}`, mesa.numero));
  const cifras = await enMesero.paso('el mesero toca «Dar entrada»', async () => {
    await mesero.tocar({ empieza: 'Mesa 1, ' });
    await quietoUnRato(mesero, { boton: 'Dar entrada' });
    const toque = Date.now();
    await mesero.tocar({ boton: 'Dar entrada' });
    const grupo = () => mesero.mirar(() => /(\d\D*){6}/.exec(document.querySelector('[aria-label^="Cifras de la llave: "]')?.getAttribute('aria-label') ?? '')?.[0]?.replace(/\D/g, '') ?? null).catch(() => null);
    let seis = null;
    await esperarA(async () => Boolean((seis = await grupo())), { plazo: 20_000 });
    if (!seis) {
      const salieron = frente.peticiones.filter((p) => p.t >= toque && p.metodo === 'POST' && p.ruta.startsWith('/api/v1/op/'));
      const que = salieron.map((p) => `POST ${p.ruta.replace(/[0-9a-f-]{36}/g, '<id>')} a +${p.t - toque} ms → ${p.estado ?? 'sin respuesta'}${p.ms ? ` en ${p.ms} ms` : ''}`).join('; ');
      decir(`  ▪ «Dar entrada» se tocó a las ${new Date(toque).toISOString()}; ${que || 'no salió ninguna petición'}; se miró hasta las ${new Date().toISOString()}`);
      throw new Error('El teléfono del mesero no enseña las seis cifras.');
    }
    return secreto(seis, 'cifras');
  });
  await enMesero.foto('mesero-cifras');
  await enComensal.paso('el comensal escribe las cifras', () => unirse(comensal, mesa.numero, async () => cifras, enComensal.foto));
  const lupita = await comun.PersonalDeGuion.entrar(servidor, { persona: 'Lupita', aparato: 'El del guion' });
  const otros = [await comun.ComensalHttp.sentar(servidor, lupita, mesa), await comun.ComensalHttp.sentar(servidor, lupita, mesa)];
  await enComensal.paso('el comensal contesta «Está bien» por cada uno que entró', async () => {
    // Un aviso recién puesto no recibe toques (T-4.156): como una persona, se le da un momento.
    await esperar(800);
    await comensal.tocar({ boton: 'Está bien' });
    await esperar(800);
    await comensal.tocar({ boton: 'Está bien' });
  });
  await enMesero.paso('el mesero vuelve a la lista', async () => {
    // Con la entrada ya usada la hoja puede haberse cerrado sola.
    if (await mesero.hay({ boton: 'Listo' })) await mesero.tocar({ boton: 'Listo' });
    await mesero.tocar({ boton: '← Mesas' });
  });

  decir('▶ Tres personas piden juntas');
  for (let ronda = 1; ronda <= RONDAS; ronda += 1) {
    await enComensal.paso(`ronda ${ronda}: el comensal pide`, async () => {
      await comensal.tocar({ boton: `Ver ${PLATILLO}` });
      await comensal.tocar({ empieza: 'Agregar · ' });
      await comensal.tocar({ boton: 'Volver al menú' });
    });
    if (ronda === 1) {
      await abrirMiMesa(comensal);
      await enComensal.foto('mi-mesa');
      const alias = (await otros[0].http.pedir('GET', '/sesion')).datos;
      const quien = alias.miembros.find((m) => m.id === alias.yo).alias;
      await comensal.tocar({ boton: `Ver la orden de ${quien}` });
      await veComensal.mirar();
      for (const [id, nombre] of cinco) {
        const en = Date.now();
        await otros[0].agregar(id);
        veElPlatillo.push(await veComensal.tardo(`1 × ${nombre.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, en));
        await esperar(700);
      }
      await enComensal.foto('comensal-orden-del-otro');
      await confirma();
      await otros[1].agregar(platillo);
      await veMesero.mirar();
      const uno = Date.now();
      fases.push(['Ordenando · 1 de 3 listos', await veMesero.tardo(`Mesa 1, Ordenando${nb}·${nb}1${nb}de${nb}3${nb}listos`, uno)]);
      await otros[0].confirmar();
    } else {
      // El otro agrega antes: desde la segunda ronda sólo se espera a quien ya tiene algo pedido.
      await otros[1].agregar(platillo);
      await abrirMiMesa(comensal);
      await confirma();
    }
    if (ronda > 1 && (await veMesero.tardo('Mesa 1, Ordenando', Date.now(), { plazo: 8000 })) === null) fases.push([`ronda ${ronda}: Ordenando`, null]);
    await veMesero.mirar();
    await veComensal.mirar();
    const en = Date.now();
    await otros[1].confirmar();
    const contesto = Date.now() - en;
    veLaComanda.push(await veMesero.tardo('Mesa 1, Comanda lista', en));
    decir(`  ▪ comanda ${ronda}: ${recorrido(en, contesto, veLaComanda.at(-1))}`);
    if (ronda === 1) await enMesero.foto('mesero-comanda');
    await mesero.tocar({ empieza: 'Mesa 1, ' });
    await mesero.buscar({ boton: 'Atender' });
    await quietoUnRato(mesero, { boton: 'Atender' });
    await veComensal.mirar();
    const toco = Date.now();
    await mesero.tocar({ boton: 'Atender' });
    const cocina = await veComensal.tardo('[Ee]n preparación|[Ee]n la cocina|[Ee]n cocina', toco);
    // El toque mismo tarda: se resta lo que tardó en llegar al servidor, que es cuando empieza a contar.
    const llego = frente.peticiones.filter((p) => p.t >= toco && p.ruta.endsWith('/atender')).at(-1);
    veLaCocina.push(cocina === null || !llego ? null : Math.max(0, cocina - (llego.t - toco)));
    if (ronda === 1) await enComensal.foto('comensal-en-cocina');
    await esperar(800);
    await quietoUnRato(mesero, { boton: 'Servida' });
    await mesero.tocar({ boton: 'Servida' });
    await esperar(800);
    await mesero.tocar({ boton: '← Mesas' });
    await veMesero.mirar();
    if ((await veMesero.tardo('Mesa 1, Atendida', Date.now(), { plazo: 8000 })) === null) fases.push([`ronda ${ronda}: Atendida`, null]);
    // «Mi mesa» pasa sola a «cómo va» al atender y a «Comida entregada» al servir (T-4.152), y lo que cambia no atiende 600 ms.
    await comensal.textoEnLaPagina('Comida entregada');
    // El árbol de accesibilidad de «cómo va», para leer lo que VoiceOver alcanza.
    if (ronda === 1) await guardarArbol(comensal, 'servida');
    await esperar(800);
    await traerALaVista(comensal, 'Pedir algo más');
    perdidos += (await tocarHasta(comensal, { boton: 'Pedir algo más' }, async () => !(await comensal.hay({ boton: 'Pedir algo más' })))) - 1;
  }
  decir('▶ Las cuentas, los pagos y la mesa libre');
  await enComensal.paso('el comensal cierra su cuenta', async () => {
    await abrirMiMesa(comensal);
    await traerALaVista(comensal, 'Cerrar mi cuenta');
    perdidos += (await tocarHasta(comensal, { boton: 'Cerrar mi cuenta' }, () => comensal.hay(A_MI_MESA))) - 1;
    await esperar(1500); // «Mi mesa» se va y entra la cuenta, con un botón que se llama igual
    await traerALaVista(comensal, 'Cerrar mi cuenta');
    perdidos += (await tocarHasta(comensal, { boton: 'Cerrar mi cuenta' }, () => comensal.hay({ boton: 'Ya pagué' }))) - 1;
  });
  await enComensal.foto('mi-cuenta');
  for (const otro of otros) {
    const r = await otro.http.pedir('POST', '/cuenta/cerrar', { propina_centavos: 0 });
    if (r.estado >= 300) throw new Error(`Cerrar la cuenta: HTTP ${r.estado} ${r.datos?.error?.codigo ?? ''}`);
  }
  await veMesero.mirar();
  fases.push(['Pagando', await veMesero.tardo('Mesa 1, Pagando', Date.now(), { plazo: 8000 })]);
  await enMesero.foto('mesero-pagando');
  await enMesero.paso('el mesero valida los tres pagos', async () => {
    await mesero.tocar({ empieza: 'Mesa 1, ' });
    for (let i = 0; i < 3; i += 1) {
      await mesero.tocar({ empieza: 'Validar el pago de ' });
      await esperar(1200); // el botón que cobra ignora el toque pegado al que lo enseñó
      await mesero.tocar({ empieza: 'Sí, cobré ' });
      await esperar(1200);
    }
    await mesero.tocar({ boton: '← Mesas' });
  });
  fases.push(['Por limpiar', await veMesero.tardo('Mesa 1, Por limpiar', Date.now(), { plazo: 8000 })]);
  await enMesero.paso('y la deja libre: «Mesa limpia»', async () => {
    await mesero.tocar({ empieza: 'Mesa 1, ' });
    await mesero.tocar({ boton: 'Mesa limpia' });
    await mesero.tocar({ boton: 'Sí, está limpia' });
    await mesero.tocar({ boton: '← Mesas' });
  });
  const libre = await esperarA(() => servidor.sql(`select count(*) from sesion_grupal s join mesa m on m.id = s.mesa_id where m.numero = 1 and s.fin is null`) === '0', { plazo: 10_000 });
  comprobar('las tres cuentas quedaron pagadas y la mesa, libre', libre && servidor.sql(`select count(*) from miembro_sesion where pago_validado_en is not null`) === '3');
  fases.push(['Libre', await veMesero.tardo('Mesa 1, Libre', Date.now(), { plazo: 8000 })]);
} catch (error) {
  comprobar('el guion llegó al final', false, error.message);
  decir(error.stack);
  await comensal?.captura(SALIDA, 'fallo-comensal').catch(() => undefined);
  await guardarArbol(comensal, 'fallo-comensal');
  await mesero?.captura(SALIDA, 'fallo-mesero').catch(() => undefined);
} finally {
  // Van aquí para que se digan también si el guion se atoró: en el control, son lo que tiene que salir en rojo.
  const midio = [
    ['lo que agrega otro se ve en 1 segundo o menos', veElPlatillo],
    ['el mesero ve la comanda en 1 segundo o menos', veLaComanda],
    ['el comensal ve que su ronda está en cocina en 1 segundo o menos', veLaCocina],
  ];
  for (const [nombre, tiempos] of midio) if (tiempos.length) comprobar(nombre, enMenosDe(tiempos, 1000), lista(tiempos));
  if (perdidos) decir(`  ⚠ ${perdidos} toques del comensal no contaron a la primera`);
  if (fases.length) comprobar('la tarjeta de la mesa dijo cada fase', fases.every(([, t]) => t !== null), fases.map(([f, t]) => `${f}: ${t === null ? 'no' : `${t} ms`}`).join(' · '));
  writeFileSync(join(SALIDA, 'mesa.json'), comun.limpio(JSON.stringify({ roto: ROTO, resultados, toquesPerdidos: perdidos, pasos: [...enComensal.pasos, ...enMesero.pasos] }, null, 1)));
  await Promise.all([comensal, mesero].map((t) => t?.cerrar().catch(() => undefined)));
  await apagar();
}
const mal = resultados.filter((r) => !r.bien);
decir(`\n${resultados.length - mal.length} de ${resultados.length} comprobaciones bien.`);
process.exit(mal.length ? 1 : 0);
