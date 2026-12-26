// T-4.84: dos pantallas y la lista de Menú sobre el mismo platillo, en miles de secuencias al azar. La propiedad:
// **nunca se publica un platillo cuyo texto nombra un alérgeno sin marca ni un «No lo lleva» que dio el dueño por ese trozo, y
// una marca guardada o puesta por él sólo la quita él.** Qué dijo el dueño lo sabe el juez por su cuenta (`DICE`).
// Y de «¿Qué lleva?» (T-4.82): **sólo se va lo que es exactamente la palabra que el dueño dijo que no lleva, y lo demás sigue ahí,
// letra por letra** (Calvin, B43). Cuáles lo son lo sabe el juez por su cuenta (`EXACTAS`).
// Y de guardar (T-4.82): **al tocar «Guardar cambios», o queda en la base lo que la hoja enseña, o la hoja se queda abierta y lo
// dice**, también si la respuesta del guardado de antes se perdió: se aplicó, no se aplicó, o se aplica cuando ya se leyó. Lo único
// que puede verse distinto es lo que otra pantalla cambió y ésta no tocó. Qué tocó cada una lo apunta el juez (`tocadas`). Y
// «alguien cambió este platillo en otra pantalla» sólo se dice si alguien lo cambió (`cambioLaOtra`).
// **El juez lee los textos con el lector de Carta** (`alergenosDelTexto`): un error del lector lo comete también él y aquí no se
// ve. Al lector lo vigila `compartido/alergenos/textos-de-carta.txt`, con las respuestas escritas a mano. La excepción es `NIEGA`:
// de «sin azúcar añadida ni harina» el juez sabe por su cuenta que a quien filtra Gluten hay que decirle algo.
// Más secuencias: `SECUENCIAS=40000 npx vitest run src/admin/menu/alergenos-al-azar.test.ts`.
import { expect, it } from 'vitest';

import { opcionesDe } from '../../compartido/alergenos/opciones';
import { alergenosDelTexto, sinMarcar } from '../../compartido/alergenos/texto';
import { platilloDe } from '../../mocks/servicioMenuSimulado';
import { confirmarPendiente, SIN_PENDIENTE } from '../alta/EditorChips';
import { normalizarClave } from '../alta/claves';
import {
  cambiarAlergenos,
  cambiosPorRespuesta,
  contradicciones,
  esDelDueno,
  loDistinto,
  loQueCambio,
  preguntasDe,
  quedaElAlergeno,
  quedaLaEtiqueta,
  respuestasPorGuardar,
  revisar,
  sinLugar,
  type Completo,
  type Marcas,
} from './loEscrito';
import { hayQueLeer, loQueSeManda, type Envio } from './loQueSeManda';
import type { CambiosPlatillo, Platillo } from './tipos';

const SECUENCIAS = Number(process.env.SECUENCIAS ?? 2000);

/** Cada uno es un trozo: van unidos con comas. */
const TROZOS = [
  'mayonesa', 'mayonesa vegana', 'huevo de rancho', 'queso panela', 'crema', 'crema de cacahuate', 'mantequilla', 'sin queso',
  'camarón', 'leche de coco', 'pan con queso', 'sal', 'aderezo de la casa', 'mazapán', 'chocolate',
  // Al irse el queso o el pan cambia el trozo de lo que se queda, y su respuesta va con él.
  'crema de kiwi con queso', 'mayonesa vegana con pan', 'pan con huevo de rancho',
]; // prettier-ignore
/** De los trozos de arriba, los que no dicen nada más que la palabra. */
const EXACTAS = ['mayonesa', 'queso panela', 'crema', 'mantequilla', 'camarón', 'pan', 'queso', 'mazapán', 'huevo', 'nuez', 'harina', 'trigo'];
/** «Sin <algo que no está en la lista> <lo que lo recorta> ni <esto>»: lo último sigue negado, y el teléfono lo dice. */
const NIEGA: Record<string, string> = { harina: 'gluten', trigo: 'gluten', pan: 'gluten', queso: 'lacteos', huevo: 'huevo', nuez: 'frutos_secos', camarón: 'mariscos' };
const RECORTADO = ['azúcar añadida', 'chile picante', 'sal refinada', 'grasa vegetal'];
const NEGADO = new RegExp(`^sin (?:${RECORTADO.join('|')}) ni (.+)$`);

/** Lo que el dueño escribe como chip, y de qué alérgenos habla si lo quita. */
const DICE: Record<string, string[]> = {
  huevo: ['huevo'], lacteos: ['lacteos'], cacahuate: ['cacahuate'], mariscos: ['mariscos'], gluten: ['gluten'], coco: ['coco'],
  pescado: ['pescado'], queso_fresco: ['lacteos'], crema_de_cacahuate: ['cacahuate'], leche_de_coco: ['coco'], huevo_y_kiwi: ['huevo'],
  kiwi: [], camaron: ['mariscos'], picor: [], frutos_secos: ['frutos_secos'],
}; // prettier-ignore
const CHIPS = Object.keys(DICE).filter((x) => x !== 'pescado');
const ETIQUETAS = ['vegano', 'vegetariano', 'sin_gluten', 'picante'];

/** Las cosas de «¿Qué lleva?», separadas aquí a mano: los trozos de arriba sólo llevan comas y «con». */
const cosas = (renglon: string | null | undefined) => (renglon ?? '').split(/, | con /).filter(Boolean);
const nombra = (cosa: string) => alergenosDelTexto([cosa]).nombra.map((x) => x.alergeno);

/** mulberry32: la misma semilla da siempre la misma secuencia. */
function azar(semilla: number) {
  let s = semilla;
  const numero = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const uno = <T>(lista: readonly T[]): T => lista[Math.floor(numero() * lista.length)]!;
  const varios = <T>(lista: readonly T[], n: number): T[] => Array.from({ length: Math.floor(numero() * (n + 1)) }, () => uno(lista));
  return { numero, uno, varios };
}

interface Pantalla {
  abierto: Platillo;
  nombre: string;
  descripcion: string;
  precio: number;
  marcas: Marcas;
  etiquetas: string[];
  /** Escrito sin «Agregar». */
  escrito: string;
  /** Lo que sabe el juez: las marcas que son del dueño y las que quitó aquí. */
  suyas: Set<string>;
  quitadas: Set<string>;
  /** Lo que quitó o puso a mano en las listas, aunque después quede igual: `alergenos huevo`. */
  tocadas: Set<string>;
  /** Lo mismo como lo apunta el editor para guardar: con sus respuestas. */
  decidido: Set<string>;
  /** Lo que mandó sin respuesta desde esta hoja: campos enteros y cosas de las listas. */
  mandadas: Set<string>;
}

const LISTAS = ['alergenos', 'etiquetas'] as const;
/** Las cosas de esas listas que en una están y en la otra no. */
const distintas = (a: Pick<Platillo, 'alergenos' | 'etiquetas'>, b: Pick<Platillo, 'alergenos' | 'etiquetas'>) =>
  LISTAS.flatMap((x) => [...a[x].filter((y) => !b[x].includes(y)), ...b[x].filter((y) => !a[x].includes(y))].map((y) => `${x} ${y}`));
const ENTEROS = ['nombre', 'descripcion', 'que_lleva', 'precio'] as const;

/** Cuántas respuestas se perdieron, en todas las secuencias. */
let perdidas = 0;

function correr(semilla: number): string[] {
  const { numero, uno, varios } = azar(semilla);
  const texto = () =>
    varios(TROZOS, 3)
      .concat(numero() < 0.15 ? [`sin ${uno(RECORTADO)} ni ${uno(Object.keys(NIEGA))}`] : [])
      .join(', ');
  const pasos: string[] = [];
  /** A veces no hay nada que revisar: así también se guarda sólo un campo entero. */
  const alEmpezar = () => (sinPalabras ? 'sal' : texto() || null);
  const sinPalabras = numero() < 0.4;
  let servidor = platilloDe(1, {
    nombre: 'Platillo',
    descripcion: alEmpezar(),
    que_lleva: alEmpezar(),
    alergenos: [...new Set(varios(CHIPS, 2))],
    etiquetas: [...new Set(varios(ETIQUETAS, 1))],
  });
  /** Los «No lo lleva» que dio el dueño: alérgeno y trozo. */
  const dadas = new Set<string>();
  const loNombran = (textos: (string | null | undefined)[], alergeno: string) =>
    alergenosDelTexto(textos).nombra.filter((x) => x.alergeno === alergeno).flatMap((x) => x.palabras.map((p) => `${alergeno}|${p.trozo}`));
  const dijoQueNo = (textos: (string | null | undefined)[], alergenos: string[]) =>
    alergenos.forEach((a) => loNombran(textos, a).forEach((x) => dadas.add(x)));

  /** Lo que se dijo de un trozo entero del renglón vale para lo que queda de él. */
  const sigueDicho = (antes: string | null | undefined, queda: string | null | undefined) => {
    for (const trozo of (queda ?? '').split(', '))
      for (const deAntes of (antes ?? '').split(', ').filter((x) => cosas(trozo).every((cosa) => cosas(x).includes(cosa))))
        for (const dada of [...dadas].filter((x) => x.endsWith(`|${deAntes}`))) dadas.add(`${dada.split('|')[0]}|${trozo}`);
  };

  const abrir = (): Pantalla => ({
    abierto: { ...servidor },
    nombre: servidor.nombre,
    descripcion: servidor.descripcion ?? '',
    precio: Number(servidor.precio),
    marcas: { alergenos: servidor.alergenos, puestas: [], noLoLleva: servidor.no_lo_lleva ?? [], queLleva: servidor.que_lleva ?? '' },
    etiquetas: servidor.etiquetas,
    escrito: '',
    suyas: new Set(servidor.alergenos),
    quitadas: new Set(),
    tocadas: new Set(),
    decidido: new Set(),
    mandadas: new Set(),
  });
  /** Lo que mandó cada pantalla y no se sabe si quedó, y lo que todavía puede llegarle al servidor. */
  const enDuda: Envio[][] = [[], []];
  const enCamino: (CambiosPlatillo | null)[] = [null, null];
  /** Las cosas de las listas que mandó cada pantalla sin respuesta, también desde una hoja que ya cerró: las puede quitar. */
  const mandoCada = [new Set<string>(), new Set<string>()];
  /** Lo mismo de los campos enteros, con su valor: si la base lo tiene, es de esta persona y no de otra pantalla. */
  const valores = [new Set<string>(), new Set<string>()];
  /** Si desde que cada pantalla lo abrió se publicó algo desde otro sitio. */
  const cambioLaOtra = [false, false];
  const deLoQueTenia = (abierto: Platillo): Partial<Pantalla> => ({
    abierto: { ...abierto },
    nombre: abierto.nombre,
    descripcion: abierto.descripcion ?? '',
    precio: Number(abierto.precio),
    marcas: { alergenos: abierto.alergenos, puestas: [], noLoLleva: abierto.no_lo_lleva ?? [], queLleva: abierto.que_lleva ?? '' },
    etiquetas: abierto.etiquetas,
    suyas: new Set(abierto.alergenos),
  });
  const pantallas = [abrir(), abrir()];
  const falla = (que: string): never => {
    throw new Error(`semilla ${semilla}: ${que}\n${pasos.join('\n')}\n${JSON.stringify(servidor)}`);
  };

  /**
   * Lo que se publicó, contra lo que dijo el dueño. `quitadas`: las que esta pantalla sí podía quitar. `tarde`: un envío suyo de antes
   * que entra justo antes que éste. Se compara con lo que había sin él, que es lo que se leyó.
   */
  function publicar(cambios: CambiosPlatillo, quitadas: Set<string>, puestas: Set<string>, entero: boolean, tarde: CambiosPlatillo | null = null) {
    const antes = servidor;
    servidor = { ...servidor, ...tarde, ...cambios } as Platillo;
    for (const a of antes.alergenos) if (!servidor.alergenos.includes(a) && !quitadas.has(a)) falla(`se borró ${a}, que nadie quitó`);
    for (const a of puestas) if (!servidor.alergenos.includes(a)) falla(`se perdió ${a}, que puso el dueño`);
    for (const r of servidor.no_lo_lleva ?? []) if (!dadas.has(`${r.alergeno}|${r.trozo}`)) falla(`«No lo lleva» que nadie dio: ${r.alergeno} por «${r.trozo}»`);
    const lee = alergenosDelTexto([servidor.nombre, servidor.descripcion, servidor.que_lleva]).dice.map((x) => x.alergeno);
    for (const trozo of [servidor.descripcion, servidor.que_lleva].flatMap((x) => x?.split(', ') ?? [])) {
      const negado = NEGADO.exec(trozo)?.[1];
      if (negado && !lee.includes(NIEGA[negado]!)) falla(`«${trozo}» no le dice nada a quien filtra ${NIEGA[negado]}`);
    }
    if (!entero) return;
    // Como cuenta el filtro del comensal: «leche_de_coco» también oculta por Lácteos.
    const marcados = servidor.alergenos.flatMap(opcionesDe);
    for (const cosa of cosas(servidor.que_lleva))
      if (EXACTAS.includes(cosa) && !nombra(cosa).some((a) => marcados.includes(a))) falla(`«¿Qué lleva?» dice «${cosa}» y nada lo marca`);
    const textos = [servidor.nombre, servidor.descripcion, servidor.que_lleva];
    for (const x of sinMarcar(alergenosDelTexto(textos).nombra, servidor.alergenos))
      for (const p of x.palabras) if (!dadas.has(`${x.alergeno}|${p.trozo}`)) falla(`publicado «${p.trozo}» sin ${x.alergeno}`);
    if (contradicciones(servidor.alergenos, servidor.etiquetas).length > 0) falla('publicado algo que se contradice');
  }

  for (let paso = 0; paso < 14; paso += 1) {
    // Quien no supo si se guardó suele seguir en esa hoja: la toca otra vez y vuelve a guardar.
    const sinSaber = pantallas.findIndex((x) => x.mandadas.size > 0);
    const cual = sinSaber >= 0 && numero() < 0.7 ? sinSaber : numero() < 0.7 ? 0 : 1;
    const p = pantallas[cual]!;
    const enListas = () => ({ alergenos: p.marcas.alergenos, etiquetas: p.etiquetas, no_lo_lleva: respuestasPorGuardar(p.marcas) });
    let listasDeAntes = enListas();
    /** Lo que hizo la persona con su mano, no el panel. `dichas`: las que dijo que van, también si ya estaban. */
    const apuntar = (dichas: string[] = []) => {
      for (const x of [...distintas(listasDeAntes, enListas()), ...dichas]) p.tocadas.add(x);
      for (const x of [...loDistinto(listasDeAntes, enListas()), ...dichas]) p.decidido.add(x);
    };
    const textos = () => [p.nombre, p.descripcion];
    const loEscrito = () => [...textos(), p.marcas.queLleva];
    /** Sólo se va del renglón lo que nombra lo que se acaba de negar, y nada de lo que se queda lo nombra sin otra marca. */
    const revisarElRenglon = (antes: string, negado: string) => {
      const quedan = cosas(p.marcas.queLleva);
      const seFueron = [...cosas(antes)];
      for (const cosa of quedan) seFueron.splice(seFueron.indexOf(cosa) >>> 0, 1);
      if (seFueron.length + quedan.length !== cosas(antes).length) falla(`el renglón cambió de más: «${antes}» → «${p.marcas.queLleva}»`);
      const marcados = p.marcas.alergenos.flatMap(opcionesDe);
      for (const cosa of seFueron) {
        if (!EXACTAS.includes(cosa)) falla(`se fue «${cosa}», que dice algo más`);
        if (!nombra(cosa).includes(negado)) falla(`se fue «${cosa}» al negar ${negado}`);
        if (nombra(cosa).some((a) => marcados.includes(a))) falla(`se fue «${cosa}», que nombra algo que sí lleva`);
      }
      const niegaEso = (cosa: string) => negado !== '' && EXACTAS.includes(cosa) && nombra(cosa).join() === negado && !marcados.includes(negado);
      if (quedan.some(niegaEso)) falla(`el renglón sigue diciendo «${quedan.find(niegaEso)}» sin ${negado}`);
      sigueDicho(antes, p.marcas.queLleva);
    };
    const DE_SIEMPRE = ['texto', 'texto', 'renglon', 'renglon', 'nombre', 'chip', 'chip', 'sinAgregar', 'quitar', 'quitar', 'etiqueta', 'escoger', 'precio', 'guardar', 'guardar', 'lista', 'quitaYPone', 'reabrir', 'regresa'] as const;
    const TRAS_PERDERSE = ['renglon', 'regresa', 'regresa', 'quitaYPone', 'quitar', 'guardar', 'guardar', 'guardar'] as const;
    // Y si otra pantalla estuvo aquí, que a veces se quite y se vuelva a poner algo que ella tocó.
    const accion = p.mandadas.size > 0 && numero() < 0.6 ? uno(TRAS_PERDERSE) : cambioLaOtra[cual] && numero() < 0.15 ? 'quitaYPone' : uno(DE_SIEMPRE);
    // Tocar cualquier otra cosa saca el cursor del campo; con Enter se guarda sin salir de él.
    if (!['texto', 'renglon', 'nombre', 'guardar', 'lista', 'reabrir'].includes(accion)) {
      p.marcas = revisar(p.marcas, textos());
      listasDeAntes = enListas();
    }
    if (accion === 'texto') p.descripcion = texto();
    if (accion === 'renglon') p.marcas = { ...p.marcas, queLleva: texto() };
    if (accion === 'nombre') p.nombre = ['Platillo', ...varios(TROZOS, 1)].join(', ');
    if (accion === 'precio') p.precio += cual === 0 ? 1 : 10;
    if (accion === 'regresa') {
      // Vuelve a escribir un campo como estaba al abrir la hoja.
      const mandados = ENTEROS.filter((x) => p.mandadas.has(x));
      const campo = uno(mandados.length > 0 ? mandados : ENTEROS);
      if (campo === 'nombre') p.nombre = p.abierto.nombre;
      if (campo === 'descripcion') p.descripcion = p.abierto.descripcion ?? '';
      if (campo === 'precio') p.precio = Number(p.abierto.precio);
      if (campo === 'que_lleva') p.marcas = { ...p.marcas, queLleva: p.abierto.que_lleva ?? '' };
    }
    if (accion === 'sinAgregar') p.escrito = uno(CHIPS).replace(/_/g, ' ');
    if (accion === 'etiqueta') {
      const e = uno(ETIQUETAS);
      p.etiquetas = p.etiquetas.includes(e) ? p.etiquetas.filter((x) => x !== e) : [...p.etiquetas, e];
    }
    const agregar = (escrito: string) => {
      const r = confirmarPendiente(p.marcas.alergenos, { ...SIN_PENDIENTE, texto: escrito });
      p.marcas = cambiarAlergenos(p.marcas, r.valores, textos(), r.escritas);
      for (const a of escrito ? [normalizarClave(escrito)] : []) {
        p.suyas.add(a);
        p.quitadas.delete(a);
        // Escribirlo es decir que va, también si ya estaba.
        if (p.marcas.alergenos.includes(a)) apuntar([`alergenos ${a}`]);
      }
    };
    if (accion === 'chip') agregar(uno(CHIPS).replace(/_/g, ' '));
    if (accion === 'quitar' && p.marcas.alergenos.length > 0) {
      const a = uno(p.marcas.alergenos);
      const quedan = p.marcas.alergenos.filter((x) => x !== a);
      dijoQueNo(loEscrito(), DICE[a]!);
      const antes = p.marcas.queLleva ?? '';
      p.marcas = cambiarAlergenos(p.marcas, quedan, textos());
      revisarElRenglon(antes, DICE[a]![0] ?? '');
      p.suyas.delete(a);
      p.quitadas.add(a);
      pasos.push(`quita ${a}`);
    }
    if (accion === 'quitaYPone') {
      // Al final queda como estaba, y es una decisión suya. Sólo con lo que no nombra ningún texto: si no, quitarlo es un «No lo lleva».
      const nombradas = alergenosDelTexto(loEscrito()).nombra.map((x) => x.alergeno);
      const sueltas = p.marcas.alergenos.filter((a) => !p.marcas.puestas.some((x) => x.alergeno === a) && !DICE[a]!.some((x) => nombradas.includes(x)));
      const e = p.etiquetas.length > 0 && numero() < 0.4 ? uno(p.etiquetas) : null;
      // La última vuelve a su sitio: la lista queda idéntica a como estaba.
      const a = !e && sueltas.length > 0 ? (numero() < 0.5 ? sueltas.at(-1)! : uno(sueltas)) : null;
      if (e) {
        p.etiquetas = [...p.etiquetas.filter((x) => x !== e), e];
        apuntar([`etiquetas ${e}`]);
      }
      if (a) {
        p.marcas = cambiarAlergenos(p.marcas, p.marcas.alergenos.filter((x) => x !== a), textos());
        p.marcas = cambiarAlergenos(p.marcas, [...p.marcas.alergenos, a], textos(), [a]);
        p.suyas.add(a);
        apuntar([`alergenos ${a}`]);
      }
    }
    if (accion === 'reabrir') {
      // La cierra sin guardar. A veces no hubo red para ver cómo quedó, y la abre como la tenía.
      const sinVerlo = numero() < 0.3;
      pantallas[cual] = sinVerlo ? { ...abrir(), ...deLoQueTenia(p.abierto) } : abrir();
      cambioLaOtra[cual] &&= sinVerlo;
      pasos.push(`${cual} reabrir${sinVerlo ? ' sin red' : ''}`);
      continue;
    }
    if (accion === 'escoger') {
      const [x] = contradicciones(p.marcas.alergenos, p.etiquetas);
      if (x && numero() < 0.5) {
        p.etiquetas = quedaElAlergeno(p.etiquetas, x);
        p.marcas = esDelDueno(p.marcas, x.alergeno);
        if (p.marcas.alergenos.includes(x.alergeno)) p.suyas.add(x.alergeno);
        apuntar(p.marcas.alergenos.filter((y) => DICE[y]!.includes(x.alergeno)).map((y) => `alergenos ${y}`));
      } else if (x) {
        for (const a of p.marcas.alergenos.filter((y) => DICE[y]!.includes(x.alergeno))) {
          p.suyas.delete(a);
          p.quitadas.add(a);
        }
        dijoQueNo(loEscrito(), [x.alergeno]);
        const antes = p.marcas.queLleva ?? '';
        p.marcas = quedaLaEtiqueta(p.marcas, x.alergeno, textos());
        revisarElRenglon(antes, x.alergeno);
      }
    }
    if (['chip', 'quitar', 'etiqueta', 'escoger'].includes(accion)) apuntar();
    pasos.push(`${cual} ${accion}: ${JSON.stringify([p.nombre, p.descripcion, p.marcas.queLleva, p.marcas.alergenos, p.etiquetas, p.escrito])}`);

    if (accion === 'lista') {
      const x = preguntasDe(servidor)[0];
      if (!x) continue;
      const lleva = numero() < 0.5;
      const seVan = lleva ? [] : servidor.alergenos.filter((a) => DICE[a]!.includes(x.alergeno));
      if (!lleva) dijoQueNo([servidor.nombre, servidor.descripcion, servidor.que_lleva], [x.alergeno]);
      const cambios = cambiosPorRespuesta(servidor, x, lleva);
      if (cambios.que_lleva !== undefined) sigueDicho(servidor.que_lleva, cambios.que_lleva);
      publicar(cambios, new Set(seVan), new Set(), false);
      cambioLaOtra.fill(true);
      continue;
    }
    if (accion === 'guardar') {
      agregar(p.escrito);
      p.escrito = '';
      apuntar();
      p.marcas = revisar(p.marcas, textos());
    }
    for (const a of p.suyas) if (!p.marcas.alergenos.includes(a)) falla(`en la pantalla se fue ${a}, que es del dueño`);
    if (accion !== 'guardar' || contradicciones(p.marcas.alergenos, p.etiquetas).length > 0 || sinLugar(p.marcas, textos())) continue;
    const completo: Completo = {
      nombre: p.nombre,
      descripcion: p.descripcion || null,
      que_lleva: p.marcas.queLleva || null,
      precio: p.precio,
      categoria_id: p.abierto.categoria_id ?? null,
      alergenos: p.marcas.alergenos,
      etiquetas: p.etiquetas,
      no_lo_lleva: respuestasPorGuardar(p.marcas),
    };
    // Como el editor y `useMenu`: si hace falta, lee y junta; y manda.
    const suyos = loQueCambio(completo, p.abierto);
    const loQueVa = hayQueLeer(suyos, p.decidido, enDuda[cual]!)
      ? loQueSeManda(completo, p.abierto, p.decidido, enDuda[cual]!, servidor)
      : { cambios: suyos, decidido: p.decidido };
    pasos.push(`  → ${JSON.stringify(loQueVa && loQueVa.cambios)}`);
    if (!loQueVa && !cambioLaOtra[cual]) falla('dice que alguien cambió el platillo, y nadie más lo cambió');
    if (loQueVa) {
      const { cambios } = loQueVa;
      const deHoy = servidor.que_lleva ?? null;
      const esSuyo = deHoy === (p.abierto.que_lleva ?? null) || enDuda[cual]!.some((x) => (x.cambios.que_lleva ?? null) === deHoy);
      if (cambios.que_lleva !== undefined && !esSuyo && cambios.que_lleva !== deHoy)
        falla(`se borró «${deHoy}», que escribió la otra pantalla en el renglón`);
      const soloElPrecio = Object.keys(cambios).every((campo) => campo === 'precio');
      // Lo que marcó el panel y ya se mandó lo puede quitar el panel, si el texto ya no lo dice.
      const quitables = new Set([...p.quitadas, ...[...mandoCada[cual]!].flatMap((x) => (x.startsWith('alergenos ') ? [x.slice(10)] : []))]);
      for (const a of p.suyas) if (p.marcas.alergenos.includes(a)) quitables.delete(a);
      const puestas = new Set([...p.suyas].filter((a) => p.marcas.alergenos.includes(a) && (!p.abierto.alergenos.includes(a) || p.tocadas.has(`alergenos ${a}`))));
      const publicarlo = () => {
        // Lo de antes puede entrar cuando éste ya leyó: por eso lo que está en duda sale siempre otra vez.
        const tarde = enCamino[cual];
        enCamino[cual] = null;
        if (!tarde && Object.keys(cambios).length === 0) return;
        publicar(cambios, quitables, puestas, !soloElPrecio, tarde);
        cambioLaOtra[1 - cual] = true;
      };
      const [leido, tarde] = [servidor, enCamino[cual]];
      const suerte = Object.keys(cambios).length > 0 ? numero() : 1;
      if (suerte < 0.35) {
        // La respuesta se pierde: la hoja sigue abierta y lo dice.
        const [seAplica, llegaTarde] = [suerte < 0.15, suerte >= 0.27];
        if (seAplica) publicarlo();
        else if (llegaTarde) enCamino[cual] = { ...enCamino[cual], ...cambios };
        enDuda[cual]!.push({ abierto: p.abierto, ...loQueVa });
        for (const campo of ENTEROS.filter((x) => cambios[x] !== undefined)) {
          p.mandadas.add(campo);
          valores[cual]!.add(`${campo} ${cambios[campo] ?? ''}`);
        }
        // Sólo las listas que salieron: lo que la otra pantalla ya había puesto igual no se manda.
        for (const x of distintas(completo, p.abierto).filter((y) => LISTAS.some((l) => cambios[l] && y.startsWith(`${l} `)))) {
          p.mandadas.add(x);
          mandoCada[cual]!.add(x);
        }
        pasos.push(`  → sin respuesta: ${seAplica ? 'se aplicó' : llegaTarde ? 'en camino' : 'no se aplicó'}`);
        perdidas += 1;
        continue;
      }
      publicarlo();
      enDuda[cual] = [];
      // La propiedad: lo que se ve es lo que hay, salvo lo que cambió otra pantalla y aquí nadie tocó.
      for (const campo of ENTEROS) {
        const [visto, hay, alAbrir, habia] = [completo[campo], servidor[campo], p.abierto[campo], leido[campo]].map((x) => String(x ?? '')) as [string, string, string, string];
        const loSuyo = visto !== alAbrir || p.mandadas.has(campo);
        if (visto !== hay && (loSuyo || valores[cual]!.has(`${campo} ${hay}`))) falla(`la hoja dice «${visto}» en ${campo} y quedó «${hay}»`);
        // Y al revés: lo que cambió otra pantalla y aquí nadie tocó se queda como ella lo dejó.
        const deOtra = !loSuyo && habia !== alAbrir && !valores[cual]!.has(`${campo} ${habia}`);
        if (deOtra && hay !== habia && tarde?.[campo] === undefined) falla(`se regresó ${campo} de «${habia}» a «${hay}», y aquí nadie lo tocó`);
      }
      const suyo = new Set([...p.tocadas, ...p.mandadas, ...distintas(completo, p.abierto)]);
      for (const x of distintas(completo, servidor)) if (suyo.has(x)) falla(`la hoja y la base no coinciden en ${x}, que tocó esta persona`);
      for (const x of distintas(leido, servidor)) if (!suyo.has(x) && !mandoCada[cual]!.has(x)) falla(`cambió ${x}, que aquí nadie tocó`);
    }
    // Guardado o no («Vuelve a cargar esta página»), se vuelve a abrir como está hoy, y sin memoria de lo que mandó.
    enDuda[cual] = [];
    enCamino[cual] = null;
    mandoCada[cual] = new Set();
    valores[cual] = new Set();
    cambioLaOtra[cual] = false;
    pantallas[cual] = abrir();
  }
  return pasos;
}

// @ac AC-47.5 AC-47.6 AC-47.11
it('nada se publica sin marca ni respuesta del dueño, y sus marcas sólo las quita él', () => {
  let guardados = 0;
  let detenidos = 0;
  for (let semilla = 1; semilla <= SECUENCIAS; semilla += 1) {
    const pasos = correr(semilla);
    guardados += pasos.filter((x) => x.startsWith('  → {"')).length;
    detenidos += pasos.filter((x) => x === '  → null').length;
  }
  // Que de verdad se guardó, y que a veces la otra pantalla estorbó: sin eso no probaría nada.
  expect(guardados).toBeGreaterThan(SECUENCIAS / 2);
  expect(detenidos).toBeGreaterThan(SECUENCIAS / 100);
  expect(perdidas).toBeGreaterThan(SECUENCIAS / 4);
}, 300_000);
