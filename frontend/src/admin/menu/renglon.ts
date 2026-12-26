// «¿Qué lleva?», cosa por cosa (T-4.82, Spec 009, regla 7): decir que un platillo no lleva algo lo saca también de aquí.
import { separar } from '../../compartido/alergenos/palabras';
import { alergenosDelTexto } from '../../compartido/alergenos/texto';

export interface Cosa {
  /** Como se escribió, sin lo que la separa de la que sigue. */
  texto: string;
  /** El trozo que la contiene, que es por el que se guarda un «No lo lleva». */
  trozo: string;
  /** Los alérgenos que nombra ella sola. */
  nombra: string[];
}

/** Una cosa con lo que trae entre paréntesis, que son otras cosas: en «pan (trigo y huevo), sal» hay cuatro. */
interface Nodo {
  /** Vacío: un paréntesis que no es de ninguna cosa. */
  texto: string;
  inicio: number;
  abre: string;
  dentro: Nodo[];
  cierra: string;
  /** Lo que la separa de la que sigue. */
  sigue: string;
}

/** Una cifra con su punto, su coma o su raya («2,5», «1/2») va entera; en «chocolate,3 leches» la coma sí separa. */
const PIEZAS = /\p{N}+(?:[.,/]\p{N}+)+|[\p{L}\p{M}\p{N}\u00ad\u200c\u200d]+|[^\p{L}\p{M}\p{N}\u00ad\u200c\u200d]/gu;
/**
 * Lo que separa dos cosas. Más fino que un trozo: en «almendra, cacahuate y ajonjolí» son tres, y al decir que no lleva
 * cacahuate se quedan las otras dos. «Y/o» son tres de éstos seguidos.
 */
const SEPARA = /^(?:[.,;·/)\r\n]|y|e|o|u|con)$/i;
const separa = (hueco: string[]): boolean => hueco.some((pieza) => SEPARA.test(pieza));

function partir(renglon: string): { antes: string; nodos: Nodo[] } {
  const raiz: Nodo = { texto: '', inicio: -1, abre: '', dentro: [], cierra: '', sigue: '' };
  const abiertos = [raiz];
  /** Lo que se ha leído desde la última cosa. */
  let hueco: string[] = [];
  const lista = () => abiertos.at(-1)!.dentro;
  const guardarElHueco = () => {
    const ultima = lista().at(-1);
    if (ultima) ultima.sigue = hueco.join('');
    else abiertos.at(-1)!.abre += hueco.join('');
    hueco = [];
  };
  for (const { 0: pieza, index } of renglon.matchAll(PIEZAS)) {
    const ultima = lista().at(-1);
    // Lo que sigue a un paréntesis ya es otra cosa.
    const sigueLaMisma = ultima !== undefined && !ultima.abre && !separa(hueco);
    if (pieza === ')' && abiertos.length > 1) {
      guardarElHueco();
      abiertos.pop()!.cierra = pieza;
    } else if (SEPARA.test(pieza) || /^\s$/.test(pieza)) {
      hueco.push(pieza);
    } else if (sigueLaMisma && pieza !== '(') {
      ultima.texto += hueco.join('') + pieza;
      hueco = [];
    } else {
      const esDeLaMisma = sigueLaMisma && pieza === '(';
      if (!esDeLaMisma) {
        guardarElHueco();
        lista().push({ texto: pieza === '(' ? '' : pieza, inicio: index, abre: '', dentro: [], cierra: '', sigue: '' });
      }
      if (pieza === '(') {
        const suya = lista().at(-1)!;
        suya.abre = hueco.join('') + pieza;
        hueco = [];
        abiertos.push(suya);
      }
    }
  }
  while (abiertos.length > 1) {
    guardarElHueco();
    abiertos.pop();
  }
  guardarElHueco();
  return { antes: raiz.abre, nodos: raiz.dentro };
}

/** Lee cada cosa una vez. */
function lector(renglon: string): (nodo: Nodo) => Cosa {
  const { palabras, trozos } = separar(renglon);
  return ({ texto, inicio }) => {
    const primera = palabras.find((p) => p.inicio >= inicio && p.inicio < inicio + texto.length);
    return { texto, trozo: primera ? trozos[primera.trozo]! : '', nombra: alergenosDelTexto([texto]).nombra.map((x) => x.alergeno) };
  };
}

const todas = (nodos: Nodo[]): Nodo[] => nodos.flatMap((x) => [...(x.texto ? [x] : []), ...todas(x.dentro)]);

export const cosasDe = (renglon: string | undefined): Cosa[] => (renglon ? todas(partir(renglon).nodos).map(lector(renglon)) : []);

/** Sin las que se van. Lo que una traía entre paréntesis se queda en su lugar, y un paréntesis vacío se va. */
const quitar = (nodos: Nodo[], seVan: Set<Nodo>): Nodo[] =>
  nodos.flatMap((x) => {
    const dentro = quitar(x.dentro, seVan);
    if (!seVan.has(x)) return x.texto || dentro.length > 0 ? [{ ...x, dentro }] : [];
    return dentro.map((y, i) => (i === dentro.length - 1 ? { ...y, sigue: x.sigue } : y));
  });

/** Entre dos que no tenían nada en medio va una coma: «leche (soya) de coco» no puede quedar en «leche de coco». */
const escribir = (nodos: Nodo[]): string =>
  nodos
    .map((x, i) => {
      const conLoSuyo = x.texto + (x.dentro.length > 0 ? x.abre + escribir(x.dentro) + x.cierra : '');
      if (i === nodos.length - 1) return conLoSuyo;
      return conLoSuyo + (x.dentro.length > 0 || separa(x.sigue.match(PIEZAS) ?? []) ? x.sigue : ', ');
    })
    .join('');

/** El renglón sin las cosas que cumplen; lo demás, tal como se escribió. */
export function sinLasCosas(renglon: string, seVa: (cosa: Cosa) => boolean): string {
  const { antes, nodos } = partir(renglon);
  const leer = lector(renglon);
  const seVan = new Set(todas(nodos).filter((x) => seVa(leer(x))));
  if (seVan.size === 0) return renglon;
  const quedan = quitar(nodos, seVan);
  // De lo que cuelga al final sólo se queda el punto.
  const punto = quedan.at(-1)?.sigue.includes('.') ? '.' : '';
  return ((quedan[0]?.inicio === nodos[0]!.inicio ? antes : '') + escribir(quedan) + punto).trim();
}
