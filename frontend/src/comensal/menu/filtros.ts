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
// vista. Entra lo que es ese alérgeno o suele llevarlo, nunca un nombre de platillo («mole», «milanesa», «sushi») ni una
// palabra ambigua («mero», «dorado», «concha»). Ante la duda, de más: «harina_de_maiz» cae en gluten. El grupo es sólo
// del filtro: la tarjeta y el detalle enseñan lo que declaró el restaurante. Una palabra nueva en la lista de
// `app/services/importacion_menu.py` se decide aquí (`alergenos.test.tsx` falla hasta entonces). Las palabras sueltas van
// en singular (el plural sale solo); las frases, como se escriban.
const GRUPOS: Record<string, string> = {
  frutos_secos:
    'frutos_secos fruto_seco frutos_de_cascara fruto_de_cascara frutas_secas fruta_seca oleaginosa nuez almendra ' +
    'almendrado pistache pistacho avellana macadamia pecana pinon anacardo maranon castana praline mazapan',
  lacteos:
    'lacteo lactea lactosa leche lechera queso quesito quesillo panela requeson mozzarella mozarella mozzarela ' +
    'mozarela parmesano manchego cotija asadero cheddar gouda ricotta mascarpone feta brie provolone burrata ' +
    'roquefort gorgonzola crema chantilly mantequilla ghee nata yogur yogurt yoghurt yogourt yogurth jocoque kefir ' +
    'cuajada helado cajeta suero lactosuero caseina caseinato',
  gluten:
    'gluten trigo cebada centeno avena espelta kamut semola semolina cuscus couscous seitan bulgur malta triticale ' +
    'farro salvado harina pan pasta galleta cerveza empanizado empanizada panko fideo hojaldre cereal',
  huevo: 'huevo huevito blanquillo yema clara albumina ovoalbumina mayonesa mahonesa alioli aioli merengue',
  cacahuate: 'cacahuate cacaguate cacahuete cacahuet mani manies oleaginosa mazapan',
  mariscos:
    'marisco frutos_de_mar fruto_de_mar frutos_del_mar camaron camaroncito gamba langosta langostino cangrejo jaiba ' +
    'centolla bogavante cigala acocil krill pulpo calamar sepia chipiron ostion ostra almeja mejillon vieira callo ' +
    'callo_de_hacha callos_de_hacha percebe erizo caracol abulon crustaceo molusco surimi kanikama',
  pescado:
    'pescado pescadito pez atun salmon robalo huachinango guachinango bacalao sardina anchoa boqueron trucha mojarra ' +
    'tilapia marlin lenguado pargo merluza cazon tiburon bagre charal corvina curvina jurel anguila arenque caballa ' +
    'macarela esmedregal mantarraya mahi_mahi hueva caviar surimi kanikama',
  soya: 'soya soja tofu edamame miso tempeh tamari shoyu teriyaki ponzu natto',
  ajonjoli: 'ajonjoli sesamo tahini tahina tahin tahine gomasio',
  mostaza: 'mostaza',
  apio: 'apio',
  coco: 'coco',
  lupino: 'lupino altramuz',
  sulfitos: 'sulfito bisulfito metabisulfito vino',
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

/** Una palabra y su plural: «coco» y «cocos» no son dos opciones. Tras consonante, los dos («yogurts», «panes»). */
function conPlural(clave: string): string[] {
  if (clave.includes('_')) return [clave];
  if (/[aeiou]$/.test(clave)) return [clave, `${clave}s`];
  return [clave, `${clave}s`, clave.endsWith('z') ? `${clave.slice(0, -1)}ces` : `${clave}es`];
}

// Por las palabras pegadas, así «frutos secos», «frutos_secos» y «frutossecos» son lo mismo.
const OPCIONES_DE_LA_TABLA = new Map<string, string[]>();
let MAXIMO_DE_PALABRAS = 1;
for (const [opcion, claves] of Object.entries(GRUPOS)) {
  for (const clave of claves.split(' ').flatMap(conPlural)) {
    const palabras = palabrasDe(clave);
    const junta = palabras.join('');
    MAXIMO_DE_PALABRAS = Math.max(MAXIMO_DE_PALABRAS, palabras.length);
    OPCIONES_DE_LA_TABLA.set(junta, [...(OPCIONES_DE_LA_TABLA.get(junta) ?? []), opcion]);
  }
}

// «Huevo y kiwi» nombra dos: cada lado de un conector se decide aparte, y el que no está en la tabla no se pierde dentro
// del que sí.
const CONECTOR = /(?:^|[^\p{L}\p{M}\p{N}])(?:y|e|o|u|con)(?=[^\p{L}\p{M}\p{N}]|$)/iu;
const BORDES = /^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu;

function partesDe(clave: string): string[] {
  const partes = clave.split(CONECTOR).map((p) => p.replace(BORDES, '')).filter(Boolean);
  return partes.length > 1 ? partes : [clave];
}

/** Las opciones de la tabla que nombran las palabras de un texto, solas o juntas. */
function deLaTabla(texto: string): string[] {
  const palabras = palabrasDe(texto);
  return palabras.flatMap((_, i) =>
    Array.from({ length: Math.min(MAXIMO_DE_PALABRAS, palabras.length - i) }, (__, n) =>
      OPCIONES_DE_LA_TABLA.get(palabras.slice(i, i + n + 1).join('')) ?? [],
    ).flat(),
  );
}

/**
 * Las opciones del filtro en las que cae la clave de un alérgeno. Ante la duda se oculta de más: una clave de varias
 * palabras cae en la opción de cualquiera de ellas («crema_de_cacahuate»: lácteos y cacahuate). Lo que no está en la
 * tabla es su propia opción, con el texto que escribió el restaurante.
 */
export function opcionesDe(clave: string): string[] {
  const opciones = partesDe(clave).flatMap((parte) => {
    const conocidas = deLaTabla(parte);
    return conocidas.length > 0 ? conocidas : [parte];
  });
  return [...new Set(opciones)];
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
