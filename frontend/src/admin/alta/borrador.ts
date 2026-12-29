import { fraseDeSobran, letrasQueSobran } from '../../compartido/letras';
import { nombreGuardado, textoGuardado } from '../menu/comoLoGuarda';
import {
  cambiarAlergenos,
  claveDelTrozo,
  esDelDueno,
  loEscrito,
  quedaElAlergeno,
  quedaLaEtiqueta,
  respuestasPorGuardar,
  revisar,
  siDiceLoMismo,
  sinLugar,
  type Contradiccion,
  type Marcas,
  type Textos,
} from '../menu/loEscrito';
import { normalizarClave } from './claves';
import { encendida, fichasPara, ponerEnElRenglon, propuestasPorLugar, quitarDelRenglon, type Propuestas } from './propuestas';
import { descripcionPublicada } from './publicada';
import { TOPES, type Confianza, type Resultado } from './tipos';

/**
 * El borrador que el operador edita en el paso «Revisa». Cada fila lleva una `clave` local para
 * que React no confunda filas al reordenar o quitar; la clave no viaja a la API. El precio vive
 * como texto (lo que se teclea) y se valida al confirmar.
 */
export interface VarianteBorrador {
  clave: string;
  nombre: string;
  /** Texto tecleado, como el precio del platillo. */
  precio: string;
}

/** Los alérgenos, los que marcó el panel, los «No lo lleva» y «¿Qué lleva?» son sus `Marcas` (Spec 009). */
export interface PlatilloBorrador extends Marcas {
  clave: string;
  queLleva: string;
  /** Por qué se le pregunta (AC-47.16): palabras de la lista, nunca lo que escribió el modelo. No cambian al editar. */
  fichas: string[];
  /** Todo lo escrito la última vez que se leyó: de ahí salen las palabras de sus avisos (`siDiceLoMismo`). */
  leido: Textos;
  nombre: string;
  descripcion: string;
  precio: string;
  precioConfianza: Confianza;
  /** El operador tocó «Está bien» o corrigió el precio: ya no se resalta. */
  precioRevisado: boolean;
  variantes: VarianteBorrador[];
  etiquetas: string[];
  pagina: number | null;
}

export interface CategoriaBorrador {
  clave: string;
  nombre: string;
  platillos: PlatilloBorrador[];
}

export interface Borrador {
  moneda: string;
  /** Avisos de la lectura: viajan de vuelta al servidor tal cual. */
  avisos: string[];
  /** Notas sólo para el operador (recortes, claves repetidas): no viajan. */
  notas: string[];
  /** En cuántos platillos marcó el panel algo al leer la carta (AC-47.8). No cambia al editar. */
  marcados: number;
  categorias: CategoriaBorrador[];
}

type ResultadoLeido = {
  moneda: string;
  avisos?: string[];
  categorias: {
    nombre: string;
    orden: number;
    platillos: {
      nombre: string;
      descripcion?: string | null;
      precio?: number | string | null;
      precio_confianza: Confianza;
      variantes?: { nombre: string; precio: number | string }[];
      alergenos_sugeridos?: string[];
      etiquetas_sugeridas?: string[];
      pagina?: number | null;
    }[];
  }[];
};

let contador = 0;
export const nuevaClave = (): string => `f${++contador}`;

/** Largo en puntos de código, como cuenta el servidor (un emoji es 1, no 2). */
export const largo = (texto: string): number => [...texto].length;

export function platilloVacio(): PlatilloBorrador {
  return {
    clave: nuevaClave(),
    nombre: '',
    descripcion: '',
    precio: '',
    precioConfianza: 'alta',
    precioRevisado: true,
    variantes: [],
    alergenos: [],
    puestas: [],
    noLoLleva: [],
    queLleva: '',
    fichas: [],
    leido: ['', '', ''],
    etiquetas: [],
    pagina: null,
  };
}

export function categoriaVacia(nombre = ''): CategoriaBorrador {
  return { clave: nuevaClave(), nombre, platillos: [] };
}

/** «12.5» → «12,5», 12 → «12»: el texto que se muestra en el campo de precio. */
function textoDePrecio(precio: number | string | null | undefined): string {
  if (precio === null || precio === undefined) return '';
  return String(precio).replace('.', ',');
}

/** Claves normalizadas, sin repetidas ni vacías y con el tope del contrato; `recortadas` = las que sobraron. */
export function normalizarLista(claves: string[]): { claves: string[]; recortadas: number } {
  const unicas = [...new Set(claves.map(normalizarClave).filter(Boolean))];
  return {
    claves: unicas.slice(0, TOPES.sugeridos),
    recortadas: Math.max(0, unicas.length - TOPES.sugeridos),
  };
}

/**
 * Lo que publica cada platillo, tal como lo leerá Menú: «Sin mayonesa $50» no dice lo mismo que «Sin mayonesa», y la revisión no
 * puede callar lo que Menú preguntará después (AC-47.8).
 */
const textosDe = (p: Pick<PlatilloBorrador, 'nombre' | 'descripcion' | 'variantes'>): Textos => [
  p.nombre,
  descripcionPublicada(
    p.descripcion,
    p.variantes.map((v) => ({ nombre: v.nombre, precio: leerPrecio(v.precio) })),
  ),
];

/** Las palabras de sus avisos ya son las de lo escrito ahora. El mismo platillo si ya lo eran. */
function yaLeido(p: PlatilloBorrador): PlatilloBorrador {
  const leido = loEscrito(textosDe(p), p);
  return leido.every((texto, i) => texto === p.leido[i]) ? p : { ...p, leido };
}

export function aBorrador(resultado: ResultadoLeido, propuestas?: Propuestas): Borrador {
  const propuesto = propuestasPorLugar(propuestas);
  // El lugar de cada propuesta es el que tiene su categoría en `resultado`: se casa antes de ordenar.
  const ordenadas = resultado.categorias.map((c, lugar) => ({ ...c, lugar })).sort((a, b) => a.orden - b.orden);
  const notas: string[] = [];
  const categorias = ordenadas.map((c) => ({
    clave: nuevaClave(),
    nombre: c.nombre,
    platillos: c.platillos.map((p, i) => {
      const alergenos = normalizarLista(p.alergenos_sugeridos ?? []);
      const etiquetas = normalizarLista(p.etiquetas_sugeridas ?? []);
      if (alergenos.recortadas > 0 || etiquetas.recortadas > 0) {
        notas.push(
          `«${p.nombre}» traía más de ${TOPES.sugeridos} alérgenos o etiquetas: conservamos las primeras ${TOPES.sugeridos}.`,
        );
      }
      const dudoso =
        p.precio === null || p.precio === undefined || p.precio_confianza === 'baja' || Number(p.precio) === 0;
      const variantes = (p.variantes ?? []).map((v) => ({
        clave: nuevaClave(),
        nombre: v.nombre,
        precio: textoDePrecio(v.precio),
      }));
      const descripcion = p.descripcion ?? '';
      const textos = textosDe({ nombre: p.nombre, descripcion, variantes });
      const marcas = revisar({ alergenos: alergenos.claves, puestas: [], noLoLleva: [] }, textos);
      return {
        clave: nuevaClave(),
        nombre: p.nombre,
        descripcion,
        precio: textoDePrecio(p.precio),
        // Un precio de $0 se trata como confianza media: probablemente no es gratis.
        precioConfianza: Number(p.precio) === 0 && p.precio_confianza === 'alta' ? ('media' as const) : p.precio_confianza,
        // Sin precio, con confianza baja o en $0, el operador debe mirarlo: nace sin revisar.
        precioRevisado: !dudoso,
        variantes,
        ...marcas,
        puestas: marcas.puestas.map((x) => ({ ...x, deLaCarta: true })),
        queLleva: '',
        fichas: fichasPara(propuesto(c.lugar, i), { textos, alergenos: marcas.alergenos, etiquetas: etiquetas.claves }),
        leido: loEscrito(textos, { queLleva: '' }),
        etiquetas: etiquetas.claves,
        pagina: p.pagina ?? null,
      };
    }),
  }));
  const marcados = categorias.flatMap((c) => c.platillos).filter((p) => p.puestas.length > 0).length;
  return { moneda: resultado.moneda, avisos: resultado.avisos ?? [], notas, marcados, categorias };
}

/** Precio tecleado → número con ≤ 2 decimales dentro del tope de la base; `null` si no vale. */
export function leerPrecio(texto: string): number | null {
  const limpio = texto.trim().replace(/^\$\s*/, '').replace(',', '.');
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(limpio)) return null;
  const valor = Number(limpio);
  return valor <= TOPES.precioMaximo ? valor : null;
}

export interface Problema {
  /** `clave` de la categoría o del platillo con el problema; `''` si es del borrador entero. */
  clave: string;
  campo: 'nombre' | 'precio' | 'descripcion' | 'queLleva' | 'categoria' | 'variante' | 'alergenos';
  mensaje: string;
}

/** Lo que impide confirmar: el servidor rechazaría estos casos con 422, o se publicaría un alérgeno sin decirlo. */
export function validar(borrador: Borrador): Problema[] {
  const problemas: Problema[] = [];
  // Una categoría sin nombre y sin platillos se descarta al confirmar: no estorba.
  const efectivas = borrador.categorias.filter((c) => c.platillos.length > 0 || c.nombre.trim() !== '');
  if (efectivas.length === 0) {
    problemas.push({ clave: '', campo: 'categoria', mensaje: 'Agrega al menos una categoría.' });
  }
  if (borrador.categorias.length > TOPES.categorias) {
    problemas.push({
      clave: '',
      campo: 'categoria',
      mensaje: `Una carta admite hasta ${TOPES.categorias} categorías. Junta algunas.`,
    });
  }
  let platillos = 0;
  for (const categoria of efectivas) {
    const nombre = nombreGuardado(categoria.nombre);
    if (!nombre) {
      problemas.push({ clave: categoria.clave, campo: 'nombre', mensaje: 'Ponle nombre a la categoría.' });
    } else if (largo(nombre) > TOPES.nombreCategoria) {
      problemas.push({ clave: categoria.clave, campo: 'nombre', mensaje: 'El nombre de la categoría es muy largo (máximo 100 letras).' });
    }
    if (categoria.platillos.length > TOPES.platillosPorCategoria) {
      problemas.push({
        clave: categoria.clave,
        campo: 'categoria',
        mensaje: `Una categoría admite hasta ${TOPES.platillosPorCategoria} platillos.`,
      });
    }
    for (const p of categoria.platillos) {
      platillos += 1;
      const nombrePlatillo = nombreGuardado(p.nombre);
      if (!nombrePlatillo) {
        problemas.push({ clave: p.clave, campo: 'nombre', mensaje: 'Ponle nombre al platillo.' });
      } else if (largo(nombrePlatillo) > TOPES.nombrePlatillo) {
        problemas.push({ clave: p.clave, campo: 'nombre', mensaje: 'El nombre es muy largo (máximo 200 letras).' });
      }
      if (largo(textoGuardado(p.descripcion)) > TOPES.descripcion) {
        problemas.push({ clave: p.clave, campo: 'descripcion', mensaje: 'La descripción es muy larga (máximo 1000 letras).' });
      }
      const sobran = letrasQueSobran(textoGuardado(p.queLleva), TOPES.queLleva);
      if (sobran > 0) problemas.push({ clave: p.clave, campo: 'queLleva', mensaje: fraseDeSobran(TOPES.queLleva, sobran) });
      if (leerPrecio(p.precio) === null) {
        problemas.push({
          clave: p.clave,
          campo: 'precio',
          mensaje: p.precio.trim() ? 'Escribe un precio válido, por ejemplo 145 o 89,50.' : 'Falta el precio.',
        });
      }
      for (const v of p.variantes) {
        const nombreVariante = nombreGuardado(v.nombre);
        if (!nombreVariante || largo(nombreVariante) > TOPES.nombreVariante || leerPrecio(v.precio) === null) {
          problemas.push({
            clave: p.clave,
            campo: 'variante',
            mensaje: 'Revisa las variantes: cada una lleva nombre (máximo 100 letras) y un precio válido.',
          });
          break;
        }
      }
      const falta = sinLugar(p, textosDe(p));
      if (falta) problemas.push({ clave: p.clave, campo: 'alergenos', mensaje: falta });
    }
  }
  if (platillos === 0 && efectivas.length > 0) {
    problemas.push({ clave: '', campo: 'categoria', mensaje: 'Agrega al menos un platillo.' });
  }
  return problemas;
}

/** Platillos con el precio dudoso que el operador todavía no ha mirado (AC-25.5). */
export function preciosPorRevisar(borrador: Borrador): number {
  return borrador.categorias.reduce((n, c) => n + c.platillos.filter((p) => !p.precioRevisado).length, 0);
}

/** Las categorías que llegarán al menú: una sin platillos se descarta al confirmar. */
export function categoriasConPlatillos(borrador: Borrador): CategoriaBorrador[] {
  return borrador.categorias.filter((c) => c.platillos.length > 0);
}

export function contarPlatillos(borrador: Borrador): number {
  return borrador.categorias.reduce((n, c) => n + c.platillos.length, 0);
}

/**
 * Borrador revisado → cuerpo de `POST …/confirmar` (`ResultadoImportacion`). Supone `validar`
 * sin problemas. Manda cada texto como se va a guardar (el servidor rechaza un nombre con un tabulador), descarta chips vacíos o repetidos y categorías sin platillos, y
 * numera las que quedan.
 */
export function aResultado(borrador: Borrador): Resultado {
  const categorias = categoriasConPlatillos(borrador);
  // Cada «No lo lleva» dice su platillo por el lugar que ocupa en este mismo cuerpo.
  const noLoLleva = categorias
    .flatMap((c, categoria) =>
      c.platillos.flatMap((p, platillo) => respuestasPorGuardar(p).map((r) => ({ ...r, categoria, platillo }))),
    )
    .slice(0, TOPES.noLoLlevaPorCarta);
  // Igual con «¿Qué lleva?». `tocadas` es sólo un número, para saber si las propuestas sirven.
  const queLleva = categorias.flatMap((c, categoria) =>
    c.platillos.flatMap((p, platillo) => {
      const suyo = textoGuardado(p.queLleva);
      return suyo ? [{ categoria, platillo, que_lleva: suyo, tocadas: p.fichas.filter((f) => encendida(suyo, f)).length }] : [];
    }),
  );
  return {
    ...(noLoLleva.length > 0 ? { no_lo_lleva: noLoLleva } : {}),
    ...(queLleva.length > 0 ? { que_lleva: queLleva } : {}),
    moneda: borrador.moneda,
    avisos: borrador.avisos,
    categorias: categorias.map((c, i) => ({
      nombre: nombreGuardado(c.nombre),
      orden: i + 1,
      platillos: c.platillos.map((p) => ({
        nombre: nombreGuardado(p.nombre),
        descripcion: textoGuardado(p.descripcion) || null,
        precio: leerPrecio(p.precio),
        precio_confianza: p.precioRevisado ? 'alta' : p.precioConfianza,
        variantes: p.variantes.map((v) => ({ nombre: nombreGuardado(v.nombre), precio: leerPrecio(v.precio) ?? 0 })),
        alergenos_sugeridos: normalizarLista(p.alergenos).claves,
        etiquetas_sugeridas: normalizarLista(p.etiquetas).claves,
        pagina: p.pagina,
      })),
    })),
  };
}

// ── Operaciones del editor (puras: devuelven un borrador nuevo) ─────────────────────────────

function mover<T>(lista: T[], desde: number, hacia: number): T[] {
  if (hacia < 0 || hacia >= lista.length) return lista;
  const copia = [...lista];
  const [elemento] = copia.splice(desde, 1);
  copia.splice(hacia, 0, elemento!);
  return copia;
}

/** Cambia sólo las categorías que `f` devuelve distintas: el resto conserva su identidad (memo de filas). */
function mapearPlatillos(b: Borrador, f: (c: CategoriaBorrador) => CategoriaBorrador): Borrador {
  let cambio = false;
  const categorias = b.categorias.map((c) => {
    const nueva = f(c);
    if (nueva !== c) cambio = true;
    return nueva;
  });
  return cambio ? { ...b, categorias } : b;
}

/** El mismo platillo si no hay nada que marcar, que olvidar ni que leer. */
function conLoQueNombra(p: PlatilloBorrador): PlatilloBorrador {
  const marcas: Marcas = p;
  const revisadas = revisar(marcas, textosDe(p));
  return yaLeido(revisadas === marcas ? p : { ...p, ...revisadas });
}

/** Lo que contesta un toque en un aviso, sólo por las palabras que enseñaba; si ya son otras, las enseña y no contesta. */
function contestando(p: PlatilloBorrador, alergeno: string, responder: (m: Marcas) => Marcas): PlatilloBorrador {
  return yaLeido({ ...p, ...siDiceLoMismo(p, alergeno, textosDe(p), p.leido, responder) });
}

/**
 * Tocar una ficha es escribir esa palabra, o borrarla (AC-47.22). La que entra se dice ahora: un «No lo lleva» de antes por esa misma
 * palabra ya no vale.
 */
function conFichaTocada(p: PlatilloBorrador, palabra: string): PlatilloBorrador {
  if (encendida(p.queLleva, palabra)) return conLoQueNombra({ ...p, queLleva: quitarDelRenglon(p.queLleva, palabra) });
  const esDeElla = (trozo: string) => claveDelTrozo(trozo) === claveDelTrozo(palabra);
  return conLoQueNombra({
    ...p,
    queLleva: ponerEnElRenglon(p.queLleva, palabra),
    noLoLleva: p.noLoLleva.filter((r) => !esDeElla(r.trozo)),
  });
}

/** Cambia un platillo; si `f` devuelve el mismo, también el borrador es el mismo. */
function cambiarUno(b: Borrador, clave: string, f: (p: PlatilloBorrador) => PlatilloBorrador): Borrador {
  return mapearPlatillos(b, (c) => {
    const p = c.platillos.find((x) => x.clave === clave);
    const nuevo = p && f(p);
    return nuevo && nuevo !== p ? { ...c, platillos: c.platillos.map((x) => (x === p ? nuevo : x)) } : c;
  });
}

export const operaciones = {
  agregarCategoria(b: Borrador): Borrador {
    if (b.categorias.length >= TOPES.categorias) return b;
    return { ...b, categorias: [...b.categorias, categoriaVacia()] };
  },
  renombrarCategoria(b: Borrador, clave: string, nombre: string): Borrador {
    return mapearPlatillos(b, (c) => (c.clave === clave ? { ...c, nombre } : c));
  },
  quitarCategoria(b: Borrador, clave: string): Borrador {
    return { ...b, categorias: b.categorias.filter((c) => c.clave !== clave) };
  },
  moverCategoria(b: Borrador, clave: string, delta: -1 | 1): Borrador {
    const i = b.categorias.findIndex((c) => c.clave === clave);
    return i < 0 ? b : { ...b, categorias: mover(b.categorias, i, i + delta) };
  },
  agregarPlatillo(b: Borrador, claveCategoria: string): Borrador {
    return mapearPlatillos(b, (c) =>
      c.clave === claveCategoria && c.platillos.length < TOPES.platillosPorCategoria
        ? { ...c, platillos: [...c.platillos, platilloVacio()] }
        : c,
    );
  },
  editarPlatillo(b: Borrador, clave: string, cambios: Partial<PlatilloBorrador>): Borrador {
    return cambiarUno(b, clave, (p) => ({ ...p, ...cambios }));
  },
  /** El dueño cambió los chips: quitar uno que el texto nombra vale como «No lo lleva» (regla 7). */
  cambiarAlergenos(b: Borrador, clave: string, alergenos: string[], escritas?: string[]): Borrador {
    return cambiarUno(b, clave, (p) => yaLeido({ ...p, ...cambiarAlergenos(p, alergenos, textosDe(p), escritas) }));
  },
  /** «No lo lleva», en su aviso (AC-47.6). */
  noLoLleva(b: Borrador, clave: string, alergeno: string): Borrador {
    return cambiarUno(b, clave, (p) =>
      contestando(p, alergeno, (m) => cambiarAlergenos(m, m.alergenos.filter((a) => a !== alergeno), textosDe(p))),
    );
  },
  tocarFicha(b: Borrador, clave: string, palabra: string): Borrador {
    return cambiarUno(b, clave, (p) => conFichaTocada(p, palabra));
  },
  /** «Lleva huevo» o «Es vegano» (AC-47.11). */
  escoger(b: Borrador, clave: string, x: Contradiccion, lleva: boolean): Borrador {
    return cambiarUno(b, clave, (p) =>
      lleva
        ? { ...p, ...esDelDueno(p, x.alergeno), etiquetas: quedaElAlergeno(p.etiquetas, x) }
        : contestando(p, x.alergeno, (m) => quedaLaEtiqueta(m, x.alergeno, textosDe(p))),
    );
  },
  /** Al salir de un campo: marca lo que el texto nombra y olvida lo que ya no está. */
  revisarAlergenos(b: Borrador, clave: string): Borrador {
    return cambiarUno(b, clave, conLoQueNombra);
  },
  /** Lo mismo en toda la carta, antes de seguir: lo último que se escribió pudo no salir de su campo. */
  revisarTodo(b: Borrador): Borrador {
    return mapearPlatillos(b, (c) => {
      const platillos = c.platillos.map(conLoQueNombra);
      return platillos.every((p, i) => p === c.platillos[i]) ? c : { ...c, platillos };
    });
  },
  quitarPlatillo(b: Borrador, clave: string): Borrador {
    return mapearPlatillos(b, (c) =>
      c.platillos.some((p) => p.clave === clave) ? { ...c, platillos: c.platillos.filter((p) => p.clave !== clave) } : c,
    );
  },
  moverPlatillo(b: Borrador, clave: string, delta: -1 | 1): Borrador {
    return mapearPlatillos(b, (c) => {
      const i = c.platillos.findIndex((p) => p.clave === clave);
      return i < 0 ? c : { ...c, platillos: mover(c.platillos, i, i + delta) };
    });
  },
  editarVariante(b: Borrador, clavePlatillo: string, claveVariante: string, cambios: Partial<VarianteBorrador>): Borrador {
    return operaciones.editarPlatillo(b, clavePlatillo, {
      variantes: (buscar(b, clavePlatillo)?.variantes ?? []).map((v) => (v.clave === claveVariante ? { ...v, ...cambios } : v)),
    });
  },
};

function buscar(b: Borrador, clave: string): PlatilloBorrador | undefined {
  for (const c of b.categorias) {
    const p = c.platillos.find((x) => x.clave === clave);
    if (p) return p;
  }
  return undefined;
}
