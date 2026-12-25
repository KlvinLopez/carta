import type { PlatilloPublico } from './servicioMenu';

/** Lo que el comensal descarta o exige. Vive sólo en su teléfono: nunca viaja al servidor. */
export interface Filtros {
  /** Se ocultan los platillos que contengan alguno. */
  alergenos: string[];
  /** Se muestran sólo los que tengan todas. */
  etiquetas: string[];
}

export const FILTROS_VACIOS: Filtros = { alergenos: [], etiquetas: [] };

/** Mínimo de AC-05.1 (nueces, lácteos, gluten, huevo, mariscos) más los del editor del operador. */
export const ALERGENOS_COMUNES = ['gluten', 'lacteos', 'huevo', 'frutos_secos', 'cacahuate', 'mariscos', 'pescado', 'soya'];
export const ETIQUETAS_COMUNES = ['vegetariano', 'vegano', 'picante', 'sin_gluten'];

const NOMBRES: Record<string, string> = {
  gluten: 'Gluten',
  lacteos: 'Lácteos',
  huevo: 'Huevo',
  frutos_secos: 'Nueces y frutos secos',
  nueces: 'Nueces',
  cacahuate: 'Cacahuate',
  mariscos: 'Mariscos',
  pescado: 'Pescado',
  soya: 'Soya',
  ajonjoli: 'Ajonjolí',
  vegetariano: 'Vegetariano',
  vegano: 'Vegano',
  picante: 'Picante',
  sin_gluten: 'Sin gluten',
};

// ── Qué claves caen en cada opción del filtro de alérgenos (T-4.76) ───────────────────────────────────
// El lector del PDF sugiere «nueces» y el filtro ofrece «frutos_secos»: comparar claves exactas dejaba el platillo a la
// vista. Entra lo que es ese alérgeno o lo lleva siempre, nunca un nombre de platillo («mole», «milanesa»). El grupo es
// sólo del filtro: la tarjeta y el detalle enseñan lo que declaró el restaurante. Una palabra nueva en la lista de
// `app/services/importacion_menu.py` se decide aquí (`alergenos.test.tsx` falla hasta entonces).
const GRUPOS: Record<string, string> = {
  frutos_secos:
    'frutos_secos fruto_seco frutos_de_cascara fruto_de_cascara nueces nuez almendra almendras pistache pistaches ' +
    'pistacho pistachos avellana avellanas macadamia macadamias pecana pecanas pinon pinones anacardo anacardos ' +
    'maranon maranones castana castanas',
  lacteos:
    'lacteos lacteo lactosa leche leches queso quesos quesillo quesillos panela requeson mozzarella parmesano crema ' +
    'cremas mantequilla mantequillas nata natas requesones yogur yogures yogurt yogurts yoghurt jocoque cajeta cajetas',
  gluten: 'gluten trigo cebada centeno avena espelta kamut semola cuscus couscous seitan bulgur malta',
  huevo: 'huevo huevos yema yemas clara claras albumina mayonesa mayonesas',
  cacahuate: 'cacahuate cacahuates cacahuete cacahuetes cacahuet mani manies manis',
  mariscos:
    'mariscos marisco camaron camarones gamba gambas langosta langostas langostino langostinos cangrejo cangrejos ' +
    'jaiba jaibas acocil acociles pulpo pulpos calamar calamares sepia sepias chipiron chipirones ostion ostiones ' +
    'ostra ostras almeja almejas mejillon mejillones vieira vieiras callo_de_hacha callos_de_hacha caracol caracoles ' +
    'abulon abulones crustaceo crustaceos molusco moluscos surimi',
  pescado:
    'pescado pescados pez peces atun atunes salmon salmones robalo robalos huachinango huachinangos bacalao bacalaos ' +
    'sardina sardinas anchoa anchoas boqueron boquerones trucha truchas mojarra mojarras tilapia tilapias marlin surimi',
  soya: 'soya soja tofu edamame edamames miso tempeh',
  ajonjoli: 'ajonjoli ajonjolis sesamo sesamos tahini tahina',
  mostaza: 'mostaza mostazas',
  apio: 'apio apios',
  sulfitos: 'sulfitos sulfito',
};

/** Las palabras de una clave, sin acentos ni mayúsculas. */
function palabrasDe(clave: string): string[] {
  return clave
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Una clave como se compara: sin acentos, mayúsculas ni separadores distintos. */
const textoLlano = (clave: string): string => palabrasDe(clave).join('_') || clave;

/** Una por texto llano. Entre dos grafías queda la última: puesta al final, la elegida conserva su ficha marcada. */
export function sinRepetir(claves: string[]): string[] {
  return [...new Map(claves.map((clave) => [textoLlano(clave), clave])).values()];
}

// Por las palabras pegadas, así «frutos secos», «frutos_secos» y «frutossecos» son lo mismo.
const OPCIONES_DE_LA_TABLA = new Map<string, string[]>();
let MAXIMO_DE_PALABRAS = 1;
for (const [opcion, claves] of Object.entries(GRUPOS)) {
  for (const clave of claves.split(' ')) {
    const palabras = palabrasDe(clave);
    const junta = palabras.join('');
    MAXIMO_DE_PALABRAS = Math.max(MAXIMO_DE_PALABRAS, palabras.length);
    OPCIONES_DE_LA_TABLA.set(junta, [...(OPCIONES_DE_LA_TABLA.get(junta) ?? []), opcion]);
  }
}

/**
 * Las opciones del filtro en las que cae la clave de un alérgeno. Ante la duda se oculta de más: una clave de varias
 * palabras cae en la opción de cualquiera de ellas («crema_de_cacahuate»: lácteos y cacahuate). Lo que no está en la
 * tabla es su propia opción, con el texto que escribió el restaurante.
 */
export function opcionesDe(clave: string): string[] {
  const palabras = palabrasDe(clave);
  const opciones = new Set<string>();
  for (let i = 0; i < palabras.length; i += 1) {
    for (let n = 1; n <= MAXIMO_DE_PALABRAS && i + n <= palabras.length; n += 1) {
      OPCIONES_DE_LA_TABLA.get(palabras.slice(i, i + n).join(''))?.forEach((o) => opciones.add(o));
    }
  }
  return opciones.size > 0 ? [...opciones] : [clave];
}

/** El nombre de una clave para la persona; una clave que no conocemos se lee igual, sin guiones bajos. */
export function nombreDeClave(clave: string): string {
  if (Object.hasOwn(NOMBRES, clave)) return NOMBRES[clave]!;
  const texto = clave.replace(/_/g, ' ').trim();
  return texto ? texto.charAt(0).toLocaleUpperCase('es') + texto.slice(1) : clave;
}

export function hayFiltros(f: Filtros): boolean {
  return f.alergenos.length + f.etiquetas.length > 0;
}

export function totalFiltros(f: Filtros): number {
  return f.alergenos.length + f.etiquetas.length;
}

export function mismosFiltros(a: Filtros, b: Filtros): boolean {
  const igual = (x: string[], y: string[]) => x.length === y.length && x.every((c) => y.includes(c));
  return igual(a.alergenos, b.alergenos) && igual(a.etiquetas, b.etiquetas);
}

/** AC-05.2: un platillo con un alérgeno descartado se oculta; uno sin las etiquetas pedidas, también. */
export function cumpleFiltros(p: Pick<PlatilloPublico, 'alergenos' | 'etiquetas'>, f: Filtros): boolean {
  const descartadas = f.alergenos.flatMap(opcionesDe).map(textoLlano);
  const loLleva =
    descartadas.length > 0 &&
    p.alergenos.some((alergeno) => {
      const suyas = opcionesDe(alergeno).map(textoLlano);
      // Una opción que no está en la tabla («lupino») también oculta «harina_de_lupino».
      const texto = `_${textoLlano(alergeno)}_`;
      return descartadas.some((opcion) => suyas.includes(opcion) || texto.includes(`_${opcion}_`));
    });
  return !loLleva && f.etiquetas.every((e) => p.etiquetas.includes(e));
}

// ── Persistencia: `localStorage` del teléfono, nada más ───────────────────────────────────────────────

export const CLAVE_FILTROS = 'carta:filtros:v1';
const CLAVE_VALIDA = /^[a-z0-9_]{1,40}$/;
const MAXIMO_POR_LISTA = 30;

export interface AlmacenFiltros {
  leer(): Filtros;
  guardar(filtros: Filtros): void;
}

function listaValida(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const claves = v.filter((c): c is string => typeof c === 'string' && CLAVE_VALIDA.test(c));
  return [...new Set(claves)].slice(0, MAXIMO_POR_LISTA);
}

/** Lo guardado se revisa siempre: el almacenamiento lo puede tocar cualquiera (o estar roto o bloqueado). */
export function leerFiltros(texto: string | null): Filtros {
  if (!texto) return FILTROS_VACIOS;
  try {
    const v: unknown = JSON.parse(texto);
    if (typeof v !== 'object' || v === null) return FILTROS_VACIOS;
    const o = v as Record<string, unknown>;
    // Un filtro guardado antes de agrupar («nueces») queda puesto en su opción, una sola vez.
    return { alergenos: [...new Set(listaValida(o.alergenos).flatMap(opcionesDe))], etiquetas: listaValida(o.etiquetas) };
  } catch {
    return FILTROS_VACIOS;
  }
}

export const almacenFiltrosLocal: AlmacenFiltros = {
  leer() {
    try {
      return leerFiltros(window.localStorage.getItem(CLAVE_FILTROS));
    } catch {
      return FILTROS_VACIOS;
    }
  },
  guardar(filtros) {
    try {
      if (hayFiltros(filtros)) window.localStorage.setItem(CLAVE_FILTROS, JSON.stringify(filtros));
      else window.localStorage.removeItem(CLAVE_FILTROS);
    } catch {
      // Modo privado o almacenamiento lleno: los filtros valen esta visita y ya.
    }
  },
};
