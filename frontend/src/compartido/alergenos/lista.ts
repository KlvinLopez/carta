// La lista de palabras de los alérgenos: una sola para el filtro del comensal, los avisos por lo que dice el texto y el
// panel. Es el anexo de `docs/specs/009-ingredientes-del-platillo/spec.md`, y `lista.test.ts` los compara palabra por
// palabra: una que entra o sale cambia en los dos sitios.
//
// Entra lo que es ese alérgeno o suele llevarlo, nunca un nombre de platillo («mole», «milanesa», «sushi») ni una palabra
// ambigua («mero», «dorado», «concha»). Una palabra nueva en la lista de `app/services/importacion_menu.py` se decide aquí
// (`comensal/menu/alergenos.test.tsx` falla hasta entonces). Van en singular: el plural y el diminutivo salen solos
// (`conSusFormas`); el femenino, no.

/** Por opción del filtro. Valen escritas como alérgeno y, salvo las de abajo, en el texto de un platillo. */
export const PALABRAS: Record<string, string> = {
  frutos_secos:
    'frutos secos, fruto seco, frutos de cáscara, fruto de cáscara, frutas secas, fruta seca, oleaginosa, nuez, almendra, ' +
    'almendrado, almendrada, pistache, pistacho, avellana, macadamia, pecana, piñón, anacardo, marañón, castaña, praliné, mazapán',
  lacteos:
    'lácteo, láctea, lactosa, leche, lechera, queso, quesito, quesillo, panela, requesón, mozzarella, mozarella, mozzarela, ' +
    'mozarela, parmesano, manchego, manchega, cotija, asadero, cheddar, gouda, ricotta, mascarpone, feta, brie, provolone, burrata, ' +
    'roquefort, gorgonzola, crema, chantilly, mantequilla, ghee, nata, yogur, yogurt, yoghurt, yogourt, yogurth, jocoque, ' +
    'kéfir, cuajada, helado, cajeta, suero, lactosuero, caseína, caseinato',
  gluten:
    'gluten, trigo, cebada, centeno, avena, espelta, kamut, sémola, semolina, cuscús, couscous, seitán, bulgur, malta, ' +
    'triticale, farro, salvado, harina, pan, panecillo, pasta, galleta, cerveza, empanizado, empanizada, panko, fideo, hojaldre, cereal',
  huevo: 'huevo, huevito, blanquillo, yema, claras, clara, albúmina, ovoalbúmina, mayonesa, mahonesa, alioli, aioli, merengue',
  cacahuate: 'cacahuate, cacaguate, cacahuete, cacahuet, maní, maníes, oleaginosa, mazapán',
  mariscos:
    'marisco, frutos de mar, fruto de mar, frutos del mar, camarón, camaroncito, gamba, langosta, langostino, cangrejo, ' +
    'jaiba, centolla, bogavante, cigala, acocil, krill, pulpo, calamar, sepia, chipirón, ostión, ostra, almeja, mejillón, ' +
    'vieira, callo, callo de hacha, callos de hacha, percebe, erizo, caracol, abulón, crustáceo, molusco, surimi, kanikama',
  pescado:
    'pescado, pescadito, pez, atún, salmón, robalo, huachinango, guachinango, bacalao, sardina, anchoa, boquerón, trucha, ' +
    'mojarra, tilapia, marlin, lenguado, pargo, merluza, cazón, tiburón, bagre, charal, corvina, curvina, jurel, anguila, ' +
    'arenque, caballa, macarela, esmedregal, mantarraya, mahi mahi, hueva, caviar, surimi, kanikama',
  soya: 'soya, soja, tofu, edamame, miso, tempeh, tamari, shoyu, teriyaki, ponzu, natto',
  ajonjoli: 'ajonjolí, sésamo, tahini, tahina, tahín, tahine, gomasio',
  mostaza: 'mostaza',
  apio: 'apio',
  coco: 'coco',
  lupino: 'lupino, altramuz',
  sulfitos: 'sulfito, bisulfito, metabisulfito, vino',
};

/** En un texto casi siempre son otra cosa («cerveza clara», «suero de limón», «reducción de vino»). «Claras» sí vale. */
export const NO_VALEN_EN_UN_TEXTO = ['clara', 'suero', 'vino'];

/** Lo que no avisa de esa opción aunque lleve la palabra. Sólo en los textos: de otra opción, la frase sí avisa. */
export const EXCEPCIONES: Record<string, string> = {
  lacteos:
    'leche de coco, leche de almendra, leche de soya, leche de avena, leche de arroz, leche de tigre, crema de cacahuate, ' +
    'crema de coco, mantequilla de cacahuate, mantequilla de almendra, queso de puerco, té helado, café helado',
  huevo: 'cerveza clara',
  gluten:
    'harina de arroz, harina de maíz, harina de almendra, harina de coco, harina de garbanzo, ' +
    'pasta de achiote, pasta de tamarindo, pasta de ajonjolí, pasta de almendra',
  frutos_secos: 'nuez moscada',
};
