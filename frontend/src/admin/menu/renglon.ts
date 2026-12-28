// «¿Qué lleva?», cosa por cosa (T-4.82, Spec 009, regla 7): decir que un platillo no lleva algo saca de aquí lo que es
// exactamente esa palabra, y nada más.
import { separar } from '../../compartido/alergenos/palabras';
import { leerCosa } from '../../compartido/alergenos/texto';

export interface Cosa {
  /** Como se escribió, sin lo que la separa de la que sigue. */
  texto: string;
  /** El trozo que la contiene, que es por el que se guarda un «No lo lleva». */
  trozo: string;
  /** Los alérgenos que nombra ella sola. */
  nombra: string[];
  /** No dice nada más que eso: «crema», y no «crema de kiwi». */
  esLaPalabra: boolean;
}

/** Una cosa con lo que trae entre paréntesis o corchetes, que son otras cosas: en «pan (trigo y huevo), sal» hay cuatro. */
interface Nodo {
  /** Su número en una lista: el «1) » de «1) queso, 2) nuez». */
  numero: string;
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
const SEPARA = /^(?:[.,;·•/)\]\r\n]|y|e|o|u|con)$/i;
const ABRE = /^[([]$/;
const CIERRA = /^[)\]]$/;
/** Separan más que un «y» o un «con»: de los dos lados de lo que se va, se queda éste. */
const SEPARA_MAS = /[.,;·•\r\n]/;
const separa = (hueco: string[]): boolean => hueco.some((pieza) => SEPARA.test(pieza));
/**
 * Fuera de un paréntesis, «2)» o «b)» sólo pueden ser de una lista. «2.» y «2.-», sólo donde empieza una cosa: «salsa 2. Nuez».
 * Lo que sigue puede abrir con unas comillas, un «¿» o un emoji.
 */
const NUMERO = /(?:\p{N}{1,2}|\p{L})\)\s*(?=[^\s.,;·•/)\]])/uy;
const NUMERO_AL_EMPEZAR = /\p{N}{1,2}\.(?:-\s*|\s+)(?=[^\s.,;·•/)\]])/uy;
function numeroEn(renglon: string, donde: number, alEmpezar: boolean): string {
  for (const forma of alEmpezar ? [NUMERO, NUMERO_AL_EMPEZAR] : [NUMERO]) {
    forma.lastIndex = donde;
    const hallado = forma.exec(renglon)?.[0];
    if (hallado) return hallado;
  }
  return '';
}

function partir(renglon: string): { antes: string; nodos: Nodo[] } {
  const nuevo = (texto: string, inicio: number): Nodo => ({ numero: '', texto, inicio, abre: '', dentro: [], cierra: '', sigue: '' });
  const raiz = nuevo('', -1);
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
  let numero = '';
  let hasta = 0;
  for (const { 0: pieza, index } of renglon.matchAll(PIEZAS)) {
    if (index < hasta) continue;
    const ultima = lista().at(-1);
    // Lo que sigue a un paréntesis ya es otra cosa.
    const sigueLaMisma = ultima !== undefined && !ultima.abre && !separa(hueco);
    const suNumero = abiertos.length === 1 ? numeroEn(renglon, index, !sigueLaMisma) : '';
    if (suNumero) {
      guardarElHueco();
      numero = suNumero;
      hasta = index + suNumero.length;
    } else if (CIERRA.test(pieza) && abiertos.length > 1) {
      guardarElHueco();
      abiertos.pop()!.cierra = pieza;
    } else if (SEPARA.test(pieza) || /^\s$/.test(pieza)) {
      hueco.push(pieza);
    } else if (sigueLaMisma && !numero && !ABRE.test(pieza)) {
      ultima.texto += hueco.join('') + pieza;
      hueco = [];
    } else {
      const abre = ABRE.test(pieza);
      if (!sigueLaMisma || !abre || numero) {
        if (numero) numero += hueco.join('');
        else guardarElHueco();
        hueco = [];
        lista().push({ ...nuevo(abre ? '' : pieza, index), numero });
        numero = '';
      }
      if (abre) {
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
    return { texto, trozo: primera ? trozos[primera.trozo]! : '', ...leerCosa(texto) };
  };
}

const todas = (nodos: Nodo[]): Nodo[] => nodos.flatMap((x) => [...(x.texto ? [x] : []), ...todas(x.dentro)]);

export const cosasDe = (renglon: string | undefined): Cosa[] => (renglon ? todas(partir(renglon).nodos).map(lector(renglon)) : []);

/**
 * Sin las que se van. Una que trae algo entre paréntesis dice más que su palabra («crema (de kiwi)») y se queda mientras quede algo
 * dentro, que se mira por su cuenta. `seVacio`: lo que traía acaba de irse entero.
 */
function quitar(nodos: Nodo[], seVa: (nodo: Nodo, seVacio: boolean) => boolean): Nodo[] {
  const quedan: Nodo[] = [];
  for (const x of nodos) {
    const dentro = quitar(x.dentro, seVa);
    const anterior = quedan.at(-1);
    if (dentro.length > 0 || (x.texto && !seVa(x, x.dentro.length > 0))) quedan.push({ ...x, dentro });
    else if (anterior && !SEPARA_MAS.test(anterior.sigue) && SEPARA_MAS.test(x.sigue)) anterior.sigue = x.sigue;
  }
  return quedan;
}

/** Entre dos que no tenían nada en medio va una coma: «leche (soya) de coco» no puede quedar en «leche de coco». */
const escribir = (nodos: Nodo[]): string =>
  nodos
    .map((x, i) => {
      const conLoSuyo = x.numero + x.texto + (x.dentro.length > 0 ? x.abre + escribir(x.dentro) + x.cierra : '');
      if (i === nodos.length - 1) return conLoSuyo;
      return conLoSuyo + (x.dentro.length > 0 || separa(x.sigue.match(PIEZAS) ?? []) ? x.sigue : ', ');
    })
    .join('');

/** El renglón sin las cosas que cumplen; lo demás, tal como se escribió. */
export function sinLasCosas(renglon: string, seVa: (cosa: Cosa, seVacio: boolean) => boolean): { queda: string; quedan: Cosa[]; seFueron: Cosa[] } {
  const { antes, nodos } = partir(renglon);
  const leer = lector(renglon);
  const leidas = new Map(todas(nodos).map((x) => [x.inicio, leer(x)]));
  const siguen = quitar(nodos, (x, seVacio) => seVa(leidas.get(x.inicio)!, seVacio));
  const inicios = new Set(todas(siguen).map((x) => x.inicio));
  const quedan = [...leidas].filter(([inicio]) => inicios.has(inicio)).map(([, cosa]) => cosa);
  const seFueron = [...leidas].filter(([inicio]) => !inicios.has(inicio)).map(([, cosa]) => cosa);
  if (seFueron.length === 0) return { queda: renglon, quedan, seFueron };
  // De lo que cuelga al final sólo se queda el punto.
  const punto = siguen.at(-1)?.sigue.includes('.') ? '.' : '';
  const queda = ((siguen[0]?.inicio === nodos[0]!.inicio ? antes : '') + escribir(siguen) + punto).trim();
  return { queda, quedan, seFueron };
}
