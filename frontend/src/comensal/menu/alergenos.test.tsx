// T-4.76: un alérgeno, un nombre. La tabla del filtro, lo guardado en el teléfono y la lista que puede sugerir el
// modelo que lee el PDF.
import { screen, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';

import { crearMenuSemilla } from '../../mocks/servicioMenuComensalSimulado';
import {
  ALERGENOS_COMUNES,
  CLAVE_FILTROS,
  almacenFiltrosLocal,
  cumpleFiltros,
  leerFiltros,
  opcionesDe,
} from './filtros';
import { montarMenu, nombresEnLista } from './utilesPrueba';

const sin = (...alergenos: string[]) => ({ alergenos, etiquetas: [] });
const trae = (...alergenos: string[]) => ({ alergenos, etiquetas: [] });
const visible = (delPlatillo: string, elegido: string) => cumpleFiltros(trae(delPlatillo), sin(elegido));

/** Una copia a mano de la tabla: si alguien quita una clave de `filtros.ts`, su renglón cae aquí. */
const TABLA: Record<string, string[]> = {
  frutos_secos: [
    'frutos_secos', 'fruto_seco', 'frutos_de_cascara', 'fruto_de_cascara', 'nueces', 'nuez', 'almendra', 'almendras',
    'pistache', 'pistaches', 'pistacho', 'pistachos', 'avellana', 'avellanas', 'macadamia', 'macadamias', 'pecana',
    'pecanas', 'pinon', 'pinones', 'anacardo', 'anacardos', 'maranon', 'maranones', 'castana', 'castanas',
    'frutas_secas', 'fruta_seca', 'oleaginosa', 'almendrado', 'praline', 'mazapan',
  ],
  lacteos: [
    'lacteos', 'lacteo', 'lactosa', 'leche', 'leches', 'queso', 'quesos', 'quesillo', 'quesillos', 'panela', 'requeson', 'requesones',
    'mozzarella', 'parmesano', 'crema', 'cremas', 'mantequilla', 'mantequillas', 'nata', 'natas', 'yogur', 'yogures', 'yogurt', 'yogurts',
    'yoghurt', 'jocoque', 'cajeta', 'cajetas',
    'lactea', 'caseina', 'caseinato', 'suero', 'lactosuero', 'mozarella', 'mozzarela', 'mozarela', 'manchego',
    'cotija', 'asadero', 'cheddar', 'gouda', 'ricotta', 'mascarpone', 'feta', 'brie', 'provolone', 'burrata',
    'roquefort', 'gorgonzola', 'quesito', 'yogourt', 'yogurth', 'kefir', 'cuajada', 'ghee', 'chantilly', 'helado',
    'lechera',
  ],
  gluten: [
    'gluten', 'trigo', 'cebada', 'centeno', 'avena', 'espelta', 'kamut', 'semola', 'cuscus', 'couscous', 'seitan',
    'bulgur', 'malta',
    'harina', 'pan', 'pasta', 'galleta', 'cerveza', 'semolina', 'triticale', 'farro', 'salvado', 'empanizado',
    'empanizada', 'panko', 'fideo', 'hojaldre', 'cereal',
  ],
  huevo: [
    'huevo', 'huevos', 'yema', 'yemas', 'clara', 'claras', 'albumina', 'mayonesa', 'mayonesas',
    'huevito', 'blanquillo', 'ovoalbumina', 'alioli', 'aioli', 'mahonesa', 'merengue',
  ],
  cacahuate: [
    'cacahuate', 'cacahuates', 'cacahuete', 'cacahuetes', 'cacahuet', 'mani', 'manies', 'manis',
    'cacaguate', 'oleaginosa', 'mazapan',
  ],
  mariscos: [
    'mariscos', 'marisco', 'camaron', 'camarones', 'gamba', 'gambas', 'langosta', 'langostas', 'langostino',
    'langostinos', 'cangrejo', 'cangrejos', 'jaiba', 'jaibas', 'acocil', 'acociles', 'pulpo', 'pulpos', 'calamar',
    'calamares', 'sepia', 'sepias', 'chipiron', 'chipirones', 'ostion', 'ostiones', 'ostra', 'ostras', 'almeja', 'almejas',
    'mejillon', 'mejillones', 'vieira', 'vieiras', 'callo_de_hacha', 'callos_de_hacha', 'caracol', 'caracoles', 'abulon', 'abulones', 'crustaceo',
    'crustaceos', 'molusco', 'moluscos',
    'frutos_de_mar', 'fruto_de_mar', 'frutos_del_mar', 'camaroncito', 'callo', 'percebe', 'erizo', 'centolla',
    'bogavante', 'cigala', 'krill', 'kanikama',
  ],
  pescado: [
    'pescado', 'pescados', 'pez', 'peces', 'atun', 'atunes', 'salmon', 'salmones', 'robalo', 'robalos', 'huachinango',
    'huachinangos', 'bacalao', 'bacalaos', 'sardina', 'sardinas', 'anchoa', 'anchoas', 'boqueron', 'boquerones',
    'trucha', 'truchas', 'mojarra', 'mojarras', 'tilapia', 'tilapias', 'marlin',
    'guachinango', 'pescadito', 'lenguado', 'pargo', 'merluza', 'cazon', 'tiburon', 'bagre', 'charal', 'corvina',
    'curvina', 'jurel', 'anguila', 'arenque', 'caballa', 'macarela', 'esmedregal', 'mantarraya', 'mahi_mahi',
    'hueva', 'caviar', 'kanikama',
  ],
  soya: [
    'soya', 'soja', 'tofu', 'edamame', 'edamames', 'miso', 'tempeh',
    'tamari', 'shoyu', 'teriyaki', 'ponzu', 'natto',
  ],
  ajonjoli: [
    'ajonjoli', 'ajonjolis', 'sesamo', 'sesamos', 'tahini', 'tahina',
    'tahin', 'tahine', 'gomasio',
  ],
  mostaza: ['mostaza', 'mostazas'],
  apio: ['apio', 'apios'],
  coco: ['coco'],
  lupino: ['lupino', 'altramuz', 'altramuces'],
  sulfitos: [
    'sulfitos', 'sulfito',
    'bisulfito', 'metabisulfito', 'vino',
  ],
};

const RENGLONES = Object.entries(TABLA).flatMap(([opcion, claves]) => claves.map((clave) => [clave, opcion] as const));

describe('T-4.76 · la tabla del filtro', () => {
  // @ac AC-05.2
  it.each(RENGLONES)('«%s» cae en la opción «%s» y se oculta al elegirla', (clave, opcion) => {
    expect(opcionesDe(clave)).toContain(opcion);
    expect(visible(clave, opcion)).toBe(false);
  });

  // @ac AC-05.2
  it('surimi es pescado y puede llevar marisco: se oculta con cualquiera de los dos', () => {
    expect(visible('surimi', 'pescado')).toBe(false);
    expect(visible('surimi', 'mariscos')).toBe(false);
  });

  // @ac AC-05.2
  it('el flan marcado «nueces» se oculta con «Nueces y frutos secos» puesto', () => {
    expect(cumpleFiltros(trae('huevo', 'lacteos', 'nueces'), sin('frutos_secos'))).toBe(false);
  });

  // @ac AC-05.2
  it.each([
    ['queso_fresco', ['lacteos']],
    ['crema_de_cacahuate', ['lacteos', 'cacahuate']],
    ['leche de almendra', ['lacteos', 'frutos_secos']],
    ['nueces_y_cacahuates', ['frutos_secos', 'cacahuate']],
    ['mezcla_de_frutos_secos', ['frutos_secos']],
    ['salsa_de_soya', ['soya']],
    ['harina_de_trigo', ['gluten']],
    ['contiene_trazas_de_nuez', ['frutos_secos']],
  ])('la clave de varias palabras «%s» cae en la opción de cada una', (clave, opciones) => {
    expect([...opcionesDe(clave)].sort()).toEqual([...opciones].sort());
    for (const opcion of opciones) expect(visible(clave, opcion)).toBe(false);
  });

  // @ac AC-05.2
  it.each([
    ['Lácteos', 'lacteos'],
    ['  NUEZ ', 'frutos_secos'],
    ['Camarón', 'mariscos'],
    ['Ajonjolí', 'ajonjoli'],
    ['Frutos   Secos', 'frutos_secos'],
    ['frutossecos', 'frutos_secos'],
    ['Maní', 'cacahuate'],
    ['Piñones', 'frutos_secos'],
    ['queso-crema', 'lacteos'],
  ])('«%s» se compara sin acentos, mayúsculas ni espacios', (clave, opcion) => {
    expect(visible(clave, opcion)).toBe(false);
  });

  // @ac AC-05.2
  it('ajonjolí y cacahuate no son frutos secos: cada alergia oculta lo suyo', () => {
    expect(visible('ajonjoli', 'frutos_secos')).toBe(true);
    expect(visible('cacahuate', 'frutos_secos')).toBe(true);
    expect(visible('nueces', 'cacahuate')).toBe(true);
    expect(visible('nueces', 'ajonjoli')).toBe(true);
  });

  // @ac AC-05.2
  it('entran alérgenos, no nombres de platillos, y una palabra que sólo se parece no cuenta', () => {
    for (const clave of ['mole', 'milanesa', 'mezcal', 'tajin', 'nuevo', 'panqueque']) {
      for (const opcion of Object.keys(TABLA)) expect(visible(clave, opcion), `${clave} en ${opcion}`).toBe(true);
    }
  });

  // @ac AC-05.2
  it('lo que no está en la tabla es su propia opción, y una clave compuesta que lo lleva se oculta con ella', () => {
    expect(opcionesDe('kiwi')).toEqual(['kiwi']);
    expect(opcionesDe('Hoja Santa')).toEqual(['Hoja Santa']);
    expect(opcionesDe('🥜')).toEqual(['🥜']);
    expect(visible('kiwi', 'kiwi')).toBe(false);
    expect(visible('harina_de_kiwi', 'kiwi')).toBe(false);
    expect(visible('queso_de_kiwi', 'kiwi')).toBe(false);
    expect(visible('Hoja Santa', 'hoja_santa')).toBe(false);
    expect(visible('🥜', '🥜')).toBe(false);
    expect(visible('kiwi', 'harina_de_kiwi')).toBe(true);
    expect(visible('🥜', 'kiwi')).toBe(true);
  });

  // @ac AC-05.2
  it.each(['__proto__', 'constructor', 'toString'])('una clave rara («%s») no rompe nada', (clave) => {
    expect(() => cumpleFiltros(trae(clave), sin('lacteos'))).not.toThrow();
    expect(cumpleFiltros(trae(clave), sin('lacteos'))).toBe(true);
    expect(opcionesDe(clave).every((o) => typeof o === 'string')).toBe(true);
  });
});

describe('T-4.76 · plurales, y lo que no se junta', () => {
  // @ac AC-05.2
  it.each([
    ['harinas', 'gluten'], ['panes', 'gluten'], ['cereales', 'gluten'], ['galletas', 'gluten'], ['peces', 'pescado'],
    ['charales', 'pescado'], ['tiburones', 'pescado'], ['huevitos', 'huevo'], ['percebes', 'mariscos'],
    ['lupinos', 'lupino'], ['altramuces', 'lupino'], ['cocos', 'coco'], ['manis', 'cacahuate'],
  ])('el plural «%s» cae en «%s»', (clave, opcion) => {
    expect(opcionesDe(clave)).toContain(opcion);
  });

  // @ac AC-05.2
  it.each([
    'mero', 'sierra', 'dorado', 'tuna', 'concha', 'hummus', 'sushi', 'bechamel', 'rompope', 'pana', 'pane_rallado_no',
    'vinagre', 'huevas_no', 'cocoa', 'cereza', 'res', 'col',
  ])('«%s» no cae en ninguna opción de la tabla', (clave) => {
    const tabla = new Set(Object.keys(TABLA));
    const caidas = opcionesDe(clave).filter((o) => tabla.has(o));
    expect(caidas).toEqual(clave === 'huevas_no' ? ['pescado'] : []);
  });

  // @ac AC-05.2
  it.each(['harina', 'huevo_y_harina', 'cerveza', 'harina_de_maiz'])('«%s» no se ve con «Gluten» puesto', (clave) => {
    expect(visible(clave, 'gluten')).toBe(false);
  });

  // @ac AC-05.2
  it.each([
    ['leche_de_coco', ['lacteos', 'coco']],
    ['oleaginosas', ['frutos_secos', 'cacahuate']],
    ['mazapan', ['frutos_secos', 'cacahuate']],
    ['kanikama', ['mariscos', 'pescado']],
    ['queso_fresco', ['lacteos']],
    ['trazas_de_nuez', ['frutos_secos']],
  ])('«%s» es %j y nada más', (clave, opciones) => {
    expect([...opcionesDe(clave)].sort()).toEqual([...opciones].sort());
  });
});

describe('T-4.76 · una clave que mezcla lo conocido con lo de fuera no pierde lo de fuera', () => {
  // @ac AC-05.2
  it.each([
    ['kiwi_y_nuez', ['kiwi', 'frutos_secos']],
    ['huevo_y_kiwi', ['huevo', 'kiwi']],
    ['nuez_y_o_kiwi', ['frutos_secos', 'kiwi']],
    ['Leche con Mango', ['lacteos', 'Mango']],
    ['arroz_e_higo', ['arroz', 'higo']],
    ['fresa_o_kiwi', ['fresa', 'kiwi']],
    ['higo_u_hoja_santa', ['higo', 'hoja_santa']],
    ['con_nuez', ['frutos_secos']],
    ['vitamina_e', ['vitamina_e']],
    ['yuca', ['yuca']],
    ['jamon_serrano', ['jamon_serrano']],
  ])('«%s» se ofrece como %j', (clave, opciones) => {
    expect([...opcionesDe(clave)].sort()).toEqual([...opciones].sort());
    for (const opcion of opciones) expect(visible(clave, opcion), opcion).toBe(false);
  });

  // @ac AC-05.2
  it('en la pantalla se puede quitar el kiwi, y la tarjeta sigue diciendo lo declarado', async () => {
    const menu = cartaImportada();
    const p = menu.categorias[0]!.platillos[0]!;
    p.alergenos = ['huevo_y_kiwi'];
    const { u } = montarMenu({ menu });
    const hoja = await abrirHoja(u);
    expect(screen.getAllByText('Contiene: Huevo y kiwi').length).toBeGreaterThan(0);
    await u.click(within(hoja).getByRole('button', { name: 'Kiwi' }));
    await u.click(within(hoja).getByRole('button', { name: /^Ver \d+ platillos$/ }));
    expect(nombresEnLista()).not.toContain(p.nombre);
  });
});

describe('T-4.76 · la lista que puede sugerir el modelo cae en el filtro', () => {
  /** La lista se lee del texto que se le manda al modelo: si allá crece, esto falla hasta decidir dónde cae. */
  function sugeribles(): string[] {
    // vitest corre con `frontend/` como directorio de trabajo (npm --prefix frontend).
    const fuente = readFileSync(resolve(process.cwd(), '../app/services/importacion_menu.py'), 'utf8').replace(/\\\r?\n/g, '');
    const lista = /alérgenos: ([^;)]+); etiquetas:/.exec(fuente)?.[1];
    if (!lista) throw new Error('No se encontró la lista de alérgenos en el texto del lector');
    return lista.split(',').map((x) => x.trim()).filter(Boolean);
  }

  // @ac AC-05.2
  it('cada alérgeno del lector está en la tabla y no salen dos opciones que digan lo mismo', () => {
    const lista = sugeribles();
    expect(lista.length).toBeGreaterThanOrEqual(12);
    const enTabla = new Set(RENGLONES.map(([clave]) => clave));
    expect(lista.filter((clave) => !enTabla.has(clave))).toEqual([]);
    // Las opciones de una carta con todo lo que el lector puede sugerir, más las que se ofrecen siempre: una lista
    // cerrada de doce alergias distintas. Un nombre nuevo que abra otra opción tiene que entrar aquí a propósito.
    const opciones = new Set([...ALERGENOS_COMUNES, ...lista].flatMap(opcionesDe));
    // `coco` y `lupino` son de la tabla, pero el lector no los sugiere.
    expect([...opciones].sort()).toEqual(Object.keys(TABLA).filter((o) => o !== 'coco' && o !== 'lupino').sort());
  });
});

/** Una carta como la que deja el lector del PDF: claves distintas para la misma alergia. */
function cartaImportada() {
  const menu = crearMenuSemilla();
  const platillos = menu.categorias.flatMap((c) => c.platillos);
  for (const p of platillos) p.alergenos = [];
  const marcar = (nombre: string, alergenos: string[]) => {
    platillos.find((p) => p.nombre === nombre)!.alergenos = alergenos;
  };
  marcar('Flan de cajeta', ['huevo', 'lacteos', 'nueces']);
  marcar('Sopa de tortilla', ['frutos_secos']);
  marcar('Guacamole de la casa', ['almendra', 'queso_fresco']);
  return menu;
}

async function abrirHoja(u: ReturnType<typeof montarMenu>['u']) {
  await screen.findByRole('heading', { name: 'La Ceiba', level: 1 });
  await u.click(screen.getByRole('button', { name: /^Filtros/ }));
  return screen.getByRole('dialog', { name: 'Filtrar el menú' });
}

describe('T-4.76 · en la pantalla', () => {
  beforeEach(() => window.localStorage.clear());

  // @ac AC-05.2
  it('una sola opción de frutos secos quita todo lo que los lleva', async () => {
    const { u } = montarMenu({ menu: cartaImportada() });
    const hoja = await abrirHoja(u);
    expect(within(hoja).queryByRole('button', { name: 'Nueces' })).toBeNull();
    expect(within(hoja).queryByRole('button', { name: 'Almendra' })).toBeNull();
    expect(within(hoja).queryByRole('button', { name: 'Queso fresco' })).toBeNull();
    await u.click(within(hoja).getByRole('button', { name: 'Nueces y frutos secos' }));
    await u.click(within(hoja).getByRole('button', { name: /^Ver \d+ platillos$/ }));
    for (const nombre of ['Flan de cajeta', 'Sopa de tortilla', 'Guacamole de la casa']) {
      expect(nombresEnLista()).not.toContain(nombre);
    }
    expect(nombresEnLista().length).toBeGreaterThan(10);
  });

  // @ac AC-05.2
  it('el grupo es sólo del filtro: la tarjeta dice lo que declaró el restaurante', async () => {
    const { u } = montarMenu({ menu: cartaImportada() });
    const hoja = await abrirHoja(u);
    expect(within(hoja).queryByRole('button', { name: 'Almendra' })).toBeNull();
    expect(screen.getAllByText('Contiene: Almendra, Queso fresco').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Contiene: Huevo, Lácteos, Nueces').length).toBeGreaterThan(0);
  });

  // @ac AC-05.2
  it.each([
    [['nueces']],
    [['nueces', 'frutos_secos', 'almendra']],
  ])('un filtro ya guardado (%j) queda puesto como «Nueces y frutos secos», contado una vez', async (guardado) => {
    window.localStorage.setItem(CLAVE_FILTROS, JSON.stringify({ alergenos: guardado, etiquetas: [] }));
    const { u } = montarMenu({ menu: cartaImportada(), props: { almacen: almacenFiltrosLocal } });
    await screen.findByRole('heading', { name: 'La Ceiba', level: 1 });
    expect(screen.getByRole('button', { name: 'Filtros, 1 activos' })).toBeInTheDocument();
    for (const nombre of ['Flan de cajeta', 'Sopa de tortilla', 'Guacamole de la casa']) {
      expect(nombresEnLista()).not.toContain(nombre);
    }
    const hoja = await abrirHoja(u);
    expect(within(hoja).getAllByRole('button', { pressed: true }).map((b) => b.textContent)).toEqual([
      'Nueces y frutos secos',
    ]);
    // Se puede quitar de un toque: no queda una segunda clave escondida.
    await u.click(within(hoja).getByRole('button', { name: 'Nueces y frutos secos' }));
    await u.click(within(hoja).getByRole('button', { name: /^Ver \d+ platillos$/ }));
    expect(nombresEnLista()).toContain('Flan de cajeta');
    expect(window.localStorage.getItem(CLAVE_FILTROS)).toBeNull();
  });

  // @ac AC-05.2
  it('lo que no está en la tabla se ofrece con el texto que escribió el restaurante', async () => {
    const menu = cartaImportada();
    menu.categorias[0]!.platillos[0]!.alergenos = ['<kiwi> (flor)'];
    const { u } = montarMenu({ menu });
    const hoja = await abrirHoja(u);
    expect(within(hoja).getByRole('button', { name: '<kiwi> (flor)' })).toBeInTheDocument();
  });

  // @ac AC-05.2
  it('dos grafías de lo que no está en la tabla son una sola opción, marcada con la que se había guardado', async () => {
    const menu = cartaImportada();
    const [uno, otro] = menu.categorias.flatMap((c) => c.platillos);
    uno!.alergenos = ['Kiwi'];
    otro!.alergenos = ['KIWI'];
    window.localStorage.setItem(CLAVE_FILTROS, JSON.stringify({ alergenos: ['kiwi'], etiquetas: [] }));
    const { u } = montarMenu({ menu, props: { almacen: almacenFiltrosLocal } });
    await screen.findByRole('heading', { name: 'La Ceiba', level: 1 });
    expect(screen.getByRole('button', { name: 'Filtros, 1 activos' })).toBeInTheDocument();
    for (const p of [uno!, otro!]) expect(nombresEnLista()).not.toContain(p.nombre);
    const hoja = await abrirHoja(u);
    const fichas = within(hoja).getAllByRole('button', { name: /^kiwi$/i });
    expect(fichas).toHaveLength(1);
    expect(fichas[0]).toHaveAttribute('aria-pressed', 'true');
  });

  // @ac AC-05.2
  it('lo guardado con una clave compuesta queda en todas sus opciones, sin perder ninguna', () => {
    expect(leerFiltros(JSON.stringify({ alergenos: ['crema_de_cacahuate', 'lacteos'], etiquetas: ['vegano'] }))).toEqual({
      alergenos: ['lacteos', 'cacahuate'],
      etiquetas: ['vegano'],
    });
  });
});
