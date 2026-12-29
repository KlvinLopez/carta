// T-4.82: cada palabra del anexo, en diminutivo y en femenino. Las formas van **escritas a mano**: con la función que las
// arma (`conSusFormas`) la prueba se daría la razón a sí misma. Una palabra nueva en la lista falla aquí hasta decir cuáles
// son las suyas; lo que no deba avisar va en `NO_AVISAN` con su motivo.
import { describe, expect, it } from 'vitest';

import { PALABRAS } from './lista';
import { opcionesDe, palabrasDe } from './opciones';
import { alergenosDelTexto } from './texto';

/** Palabra: su diminutivo, o los que se usan. */
const DIMINUTIVOS: Record<string, string> = {
  'frutos secos': 'frutitos secos', 'fruto seco': 'frutito seco', 'frutos de cáscara': 'frutitos de cáscara', 'fruto de cáscara': 'frutito de cáscara',
  'frutas secas': 'frutitas secas', 'fruta seca': 'frutita seca', oleaginosa: 'oleaginosita', nuez: 'nuececita, nuecita', almendra: 'almendrita',
  almendrado: 'almendradito', almendrada: 'almendradita', pistache: 'pistachito', pistacho: 'pistachito', avellana: 'avellanita', macadamia: 'macadamita',
  pecana: 'pecanita', piñón: 'piñoncito', anacardo: 'anacardito', marañón: 'marañoncito', castaña: 'castañita', praliné: 'pralinecito', mazapán: 'mazapancito',
  lácteo: 'lacteíto', láctea: 'lacteíta', lactosa: 'lactosita', leche: 'lechita, lechecita', lechera: 'lecherita', queso: 'quesito', quesito: 'quesitito',
  quesillo: 'quesillito', panela: 'panelita', requesón: 'requesoncito', mozzarella: 'mozzarellita', mozarella: 'mozarellita', mozzarela: 'mozzarelita',
  mozarela: 'mozarelita', parmesano: 'parmesanito', manchego: 'mancheguito', manchega: 'mancheguita', cotija: 'cotijita', asadero: 'asaderito', cheddar: 'cheddarcito',
  gouda: 'goudita', ricotta: 'ricottita', mascarpone: 'mascarponcito, mascarponito', feta: 'fetita', brie: 'briecito', provolone: 'provolonito',
  burrata: 'burratita', roquefort: 'roquefortcito', gorgonzola: 'gorgonzolita', crema: 'cremita', chantilly: 'chantillycito', mantequilla: 'mantequillita',
  ghee: 'gheecito', nata: 'natita', yogur: 'yogurcito', yogurt: 'yogurtcito, yogurtito', yoghurt: 'yoghurtcito', yogourt: 'yogourtcito', yogurth: 'yogurthcito',
  jocoque: 'jocoquito', kéfir: 'kefircito', cuajada: 'cuajadita', helado: 'heladito', cajeta: 'cajetita', suero: 'suerito', lactosuero: 'lactosuerito',
  caseína: 'caseinita', caseinato: 'caseinatito',
  gluten: 'glutencito', trigo: 'triguito', cebada: 'cebadita', centeno: 'centenito', avena: 'avenita', espelta: 'espeltita', kamut: 'kamutcito',
  sémola: 'semolita', semolina: 'semolinita', cuscús: 'cuscusito', couscous: 'couscousito', seitán: 'seitancito', bulgur: 'bulgurcito', malta: 'maltita',
  triticale: 'triticalito', farro: 'farrito', salvado: 'salvadito', harina: 'harinita', pan: 'panecito, pancito, panito', panecillo: 'panecillito', pasta: 'pastita',
  galleta: 'galletita', cerveza: 'cervecita', empanizado: 'empanizadito', empanizada: 'empanizadita', panko: 'pankito', fideo: 'fideíto, fideito',
  hojaldre: 'hojaldrita, hojaldrito', cereal: 'cerealito',
  huevo: 'huevito', huevito: 'huevitito', blanquillo: 'blanquillito', yema: 'yemita', claras: 'claritas', clara: 'clarita',
  albúmina: 'albuminita', ovoalbúmina: 'ovoalbuminita', mayonesa: 'mayonesita', mahonesa: 'mahonesita', alioli: 'aliolicito', aioli: 'aiolicito',
  merengue: 'merenguito',
  cacahuate: 'cacahuatito', cacaguate: 'cacaguatito', cacahuete: 'cacahuetito', cacahuet: 'cacahuetito', maní: 'manicito', maníes: 'manicitos',
  marisco: 'marisquito', 'frutos de mar': 'frutitos de mar', 'fruto de mar': 'frutito de mar', 'frutos del mar': 'frutitos del mar', camarón: 'camaroncito',
  camaroncito: 'camaroncitito', gamba: 'gambita', langosta: 'langostita', langostino: 'langostinito', cangrejo: 'cangrejito', jaiba: 'jaibita',
  centolla: 'centollita', bogavante: 'bogavantito', cigala: 'cigalita', acocil: 'acocilito', krill: 'krillcito', pulpo: 'pulpito', calamar: 'calamarcito, calamarito',
  sepia: 'sepita', chipirón: 'chipironcito', ostión: 'ostioncito', ostra: 'ostrita', almeja: 'almejita', mejillón: 'mejilloncito', vieira: 'vieirita',
  callo: 'callito', 'callo de hacha': 'callito de hacha', 'callos de hacha': 'callitos de hacha', percebe: 'percebito', erizo: 'ericito', caracol: 'caracolito',
  abulón: 'abuloncito', crustáceo: 'crustaceíto', molusco: 'molusquito', surimi: 'surimicito', kanikama: 'kanikamita',
  pescado: 'pescadito', pescadito: 'pescaditito', pez: 'pececito, pecito', atún: 'atuncito', salmón: 'salmoncito', robalo: 'robalito',
  huachinango: 'huachinanguito', guachinango: 'guachinanguito', bacalao: 'bacalaíto', sardina: 'sardinita', anchoa: 'anchoíta', boquerón: 'boqueroncito',
  trucha: 'truchita', mojarra: 'mojarrita', tilapia: 'tilapita', marlin: 'marlincito', lenguado: 'lenguadito', pargo: 'parguito', merluza: 'merlucita',
  cazón: 'cazoncito', tiburón: 'tiburoncito', bagre: 'bagrecito', charal: 'charalito', corvina: 'corvinita', curvina: 'curvinita', jurel: 'jurelito',
  anguila: 'anguilita', arenque: 'arenquito', caballa: 'caballita', macarela: 'macarelita', esmedregal: 'esmedregalito', mantarraya: 'mantarrayita',
  'mahi mahi': 'mahicito mahi', hueva: 'huevita', caviar: 'caviarcito',
  soya: 'soyita', soja: 'sojita', tofu: 'tofucito', edamame: 'edamamito', miso: 'misito', tempeh: 'tempehcito', tamari: 'tamaricito', shoyu: 'shoyucito',
  teriyaki: 'teriyakicito', ponzu: 'ponzucito', natto: 'nattito',
  ajonjolí: 'ajonjolicito', sésamo: 'sesamito', tahini: 'tahinicito', tahina: 'tahinita', tahín: 'tahincito', tahine: 'tahinecito', gomasio: 'gomasito',
  mostaza: 'mostacita', apio: 'apito', coco: 'coquito', lupino: 'lupinito', altramuz: 'altramucito, altramucecito',
  sulfito: 'sulfitito', bisulfito: 'bisulfitito', metabisulfito: 'metabisulfitito', vino: 'vinito',
}; // prettier-ignore

/** Lo que **no** avisa, y por qué. Son dos listas cerradas: lo que se quite de aquí tiene que avisar, y al revés. */
const DIMINUTIVOS_QUE_NO: [motivo: string, palabras: string][] = [
  ['los de las tres que tampoco valen en un texto', 'suerito, clarita, vinito'],
];
const FEMENINOS_QUE_NO: [motivo: string, palabras: string][] = [
  ['es otra cosa: «pulpa de tamarindo», «Coca-Cola», «agua helada», la hueva del pescado, «una centena», «carne salvada», «misa»',
    'pulpa, coca, helada, hueva, huevita, centena, salvada, misa, calla, apia, vina'],
  ['lo decide la lectura de cocina (P21): «pollo a la parmesana»', 'parmesana'],
  ['nadie escribe así una comida: su nombre no tiene femenino',
    'quesa, quesita, quesilla, asadera, panecilla, suera, lactosuera, caseinata, triga, farra, panka, fidea, blanquilla, pistacha, anacarda, marisca, camaroncita, ' +
      'langostina, cangreja, eriza, crustacea, molusca, pescada, pescadita, robala, huachinanga, guachinanga, bacalaa, lenguada, parga, natta, sesama, gomasia, ' +
      'lupina, sulfita, bisulfita, metabisulfita'],
]; // prettier-ignore

const anexo = Object.entries(PALABRAS).flatMap(([opcion, lista]) => lista.split(', ').map((palabra) => [palabra, opcion] as const));
const palabras = [...new Set(anexo.map(([p]) => p))];
const suyas = (palabra: string) => anexo.filter(([p]) => p === palabra).map(([, opcion]) => opcion);
/** «Almendrado» → «almendrada». Sólo las de una palabra: las frases de fruta van con sus dos géneros en el anexo. */
const femenino = (p: string) => (/^[^ ]+[oó]$/.test(p) ? p.replace(/.$/, 'a') : null);
const llana = (p: string) => palabrasDe(p).join(' ');
const nombra = (texto: string) => alergenosDelTexto(['Plato', `Con ${texto}`]).nombra.map((x) => x.alergeno);
const plural = (p: string) => p.replace(/^\S*?(?=s?(?: |$))/, '$&s').replace(/^(\S+?)ss(?= |$)/, '$1s');
const deLaLista = (listas: [string, string][]) => new Set(listas.flatMap(([, lista]) => lista.split(', ')));
const [diminutivosQueNo, femeninosQueNo] = [deLaLista(DIMINUTIVOS_QUE_NO), deLaLista(FEMENINOS_QUE_NO)];

describe('T-4.82 · otra forma de una palabra del anexo', () => {
  // @ac AC-47.3
  it('la tabla de diminutivos tiene todas las palabras del anexo, y ninguna de más', () => {
    expect(Object.keys(DIMINUTIVOS).sort()).toEqual([...palabras].sort());
  });

  // @ac AC-47.3 AC-47.5
  it('las cinco de la revisión de T-4.91 avisan', () => {
    const cinco = ['Galletitas', 'panecito', 'lechita', 'cremita', 'pechuga almendrada'].map((x) => [x, nombra(x)]);
    expect(cinco).toEqual([
      ['Galletitas', ['gluten']],
      ['panecito', ['gluten']],
      ['lechita', ['lacteos']],
      ['cremita', ['lacteos']],
      ['pechuga almendrada', ['frutos_secos']],
    ]);
  });

  // @ac AC-47.3 AC-47.5
  it('cada diminutivo avisa de lo mismo que su palabra, solo o en plural, en un texto y escrito como alérgeno', () => {
    const mal = palabras.flatMap((palabra) =>
      DIMINUTIVOS[palabra]!.split(', ')
        .filter((d) => !diminutivosQueNo.has(llana(d)))
        .flatMap((d) => [d, plural(d)])
        .filter((d) => {
          const opciones = suyas(palabra);
          return !opciones.every((o) => nombra(d).includes(o)) || !opciones.every((o) => opcionesDe(d).includes(o));
        }),
    );
    expect(mal).toEqual([]);
  });

  // @ac AC-47.3
  it('cada femenino avisa, o está en la lista cerrada', () => {
    const mal = palabras.flatMap((palabra) => {
      const f = femenino(palabra);
      if (!f || femeninosQueNo.has(llana(f))) return [];
      return suyas(palabra).every((o) => nombra(f).includes(o)) ? [] : [f];
    });
    expect(mal).toEqual([]);
  });

  // @ac AC-47.3
  it.each<[string, Set<string>, (palabra: string) => string[]]>([
    ['diminutivos', diminutivosQueNo, (p) => DIMINUTIVOS[p]!.split(', ')],
    ['femeninos', femeninosQueNo, (p) => [femenino(p) ?? '']],
  ])('la lista cerrada de %s: cada una sale del anexo y no avisa de lo que su palabra', (_, lista, formasDe) => {
    const de = (forma: string) => palabras.filter((p) => formasDe(p).map(llana).includes(forma));
    expect([...lista].filter((forma) => de(forma).length === 0)).toEqual([]);
    expect([...lista].filter((forma) => de(forma).some((p) => suyas(p).some((o) => nombra(forma).includes(o))))).toEqual([]);
  });

  // Un caballito es una medida de tequila; la caballa, un pescado: el diminutivo guarda el género.
  // @ac AC-47.3
  it.each(['Caballito de tequila', 'Mezcal, caballito', 'Papita', 'Cochinita pibil', 'Pancita en caldo', 'Tortita de papa', 'Bolillito', 'Nopalitos', 'Piñita', 'Chilitos toreados', 'Manitas de cerdo', 'Copita de la casa'])(
    '«%s» no avisa de nada',
    (texto) => expect(alergenosDelTexto([texto]).nombra).toEqual([]),
  );

  // @ac AC-47.3
  it('las excepciones valen para la palabra tal cual: «lechita de coco» avisa, ante la duda', () => {
    expect(nombra('leche de coco')).toEqual(['coco']);
    expect(nombra('lechita de coco')).toEqual(['lacteos', 'coco']);
  });

  // @ac AC-47.3
  it('«sin» los niega igual, y una parte sigue sin ser el alimento', () => {
    expect(nombra('ensalada sin quesito ni galletitas')).toEqual([]);
    expect(nombra('omelette sin yemita')).toEqual(nombra('omelette sin yema'));
    expect(nombra('omelette sin yema')).toEqual(['huevo']);
    expect(nombra('panecito sin gluten')).toEqual([]);
    for (const pan of ['panecito', 'panecillo']) {
      expect(nombra(`${pan} sin gluten, blanco o integral`)).toEqual(['gluten']);
    }
  });

  // @ac AC-47.3
  it('un alérgeno escrito con dos palabras cae en su opción también en diminutivo', () => {
    expect(opcionesDe('frutitos_secos')).toEqual(['frutos_secos']);
    expect(opcionesDe('frutitos de mar')).toEqual(['mariscos']);
  });
});
