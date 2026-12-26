// T-4.84: dos pantallas y la lista de Menú sobre el mismo platillo, en miles de secuencias al azar. La propiedad:
// **nunca se publica un platillo cuyo texto nombra un alérgeno sin marca ni un «No lo lleva» que dio el dueño por ese trozo, y
// una marca guardada o puesta por él sólo la quita él.** Qué dijo el dueño lo sabe el juez por su cuenta (`DICE`).
// Y de «¿Qué lleva?» (T-4.82): **sólo se va lo que es exactamente la palabra que el dueño dijo que no lleva, y lo demás sigue ahí,
// letra por letra** (Calvin, B43). Cuáles lo son lo sabe el juez por su cuenta (`EXACTAS`).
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
  loQueCambio,
  preguntasDe,
  quedaElAlergeno,
  quedaLaEtiqueta,
  respuestasPorGuardar,
  revisar,
  seMezcla,
  sinLugar,
  sobreLoDeHoy,
  type Marcas,
} from './loEscrito';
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
}

function correr(semilla: number): string[] {
  const { numero, uno, varios } = azar(semilla);
  const texto = () =>
    varios(TROZOS, 3)
      .concat(numero() < 0.15 ? [`sin ${uno(RECORTADO)} ni ${uno(Object.keys(NIEGA))}`] : [])
      .join(', ');
  const pasos: string[] = [];
  let servidor = platilloDe(1, {
    nombre: 'Platillo',
    descripcion: texto() || null,
    que_lleva: texto() || null,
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
    abierto: servidor,
    nombre: servidor.nombre,
    descripcion: servidor.descripcion ?? '',
    precio: Number(servidor.precio),
    marcas: { alergenos: servidor.alergenos, puestas: [], noLoLleva: servidor.no_lo_lleva ?? [], queLleva: servidor.que_lleva ?? '' },
    etiquetas: servidor.etiquetas,
    escrito: '',
    suyas: new Set(servidor.alergenos),
    quitadas: new Set(),
  });
  const pantallas = [abrir(), abrir()];
  const falla = (que: string): never => {
    throw new Error(`semilla ${semilla}: ${que}\n${pasos.join('\n')}\n${JSON.stringify(servidor)}`);
  };

  /** Lo que se publicó, contra lo que dijo el dueño. `quitadas`: las que esta pantalla sí podía quitar. */
  function publicar(cambios: CambiosPlatillo, quitadas: Set<string>, puestas: Set<string>, entero: boolean) {
    const antes = servidor;
    servidor = { ...servidor, ...cambios } as Platillo;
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
    const cual = numero() < 0.7 ? 0 : 1;
    const p = pantallas[cual]!;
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
    const accion = uno(['texto', 'texto', 'renglon', 'renglon', 'nombre', 'chip', 'chip', 'sinAgregar', 'quitar', 'quitar', 'etiqueta', 'escoger', 'precio', 'guardar', 'guardar', 'lista'] as const);
    // Tocar cualquier otra cosa saca el cursor del campo; con Enter se guarda sin salir de él.
    if (!['texto', 'renglon', 'nombre', 'guardar', 'lista'].includes(accion)) p.marcas = revisar(p.marcas, textos());
    if (accion === 'texto') p.descripcion = texto();
    if (accion === 'renglon') p.marcas = { ...p.marcas, queLleva: texto() };
    if (accion === 'nombre') p.nombre = ['Platillo', ...varios(TROZOS, 1)].join(', ');
    if (accion === 'precio') p.precio += 1;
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
    if (accion === 'escoger') {
      const [x] = contradicciones(p.marcas.alergenos, p.etiquetas);
      if (x && numero() < 0.5) {
        p.etiquetas = quedaElAlergeno(p.etiquetas, x);
        p.marcas = esDelDueno(p.marcas, x.alergeno);
        if (p.marcas.alergenos.includes(x.alergeno)) p.suyas.add(x.alergeno);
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
      continue;
    }
    if (accion === 'guardar') {
      agregar(p.escrito);
      p.escrito = '';
      p.marcas = revisar(p.marcas, textos());
    }
    for (const a of p.suyas) if (!p.marcas.alergenos.includes(a)) falla(`en la pantalla se fue ${a}, que es del dueño`);
    if (accion !== 'guardar' || contradicciones(p.marcas.alergenos, p.etiquetas).length > 0 || sinLugar(p.marcas, textos())) continue;
    const completo = {
      nombre: p.nombre,
      descripcion: p.descripcion || null,
      que_lleva: p.marcas.queLleva || null,
      precio: p.precio,
      categoria_id: p.abierto.categoria_id ?? null,
      alergenos: p.marcas.alergenos,
      etiquetas: p.etiquetas,
      no_lo_lleva: respuestasPorGuardar(p.marcas),
    };
    const cambios = loQueCambio(completo, p.abierto);
    const juntos = seMezcla(cambios) ? sobreLoDeHoy(cambios, p.abierto, servidor) : cambios;
    const soloElPrecio = Object.keys(cambios).every((campo) => campo === 'precio');
    pasos.push(`  → ${JSON.stringify(juntos)}`);
    const deHoy = servidor.que_lleva ?? null;
    if (juntos?.que_lleva !== undefined && deHoy !== (p.abierto.que_lleva ?? null) && juntos.que_lleva !== deHoy)
      falla(`se borró «${deHoy}», que escribió la otra pantalla en el renglón`);
    if (juntos) publicar(juntos, p.quitadas, new Set([...p.suyas].filter((a) => !p.abierto.alergenos.includes(a))), !soloElPrecio);
    // Guardado o no («Vuelve a cargar esta página»), se vuelve a abrir como está hoy.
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
}, 300_000);
