// Qué se le pregunta al dueño de lo que el modelo supone que lleva un platillo (T-4.85, Spec 009, AC-47.16, .22 y .24).
//
// Lo que contestó el modelo es **texto de un desconocido**: el PDF pudo traer una frase plantada. Aquí sólo sirve para elegir
// palabras de la lista de alérgenos, y lo que sale es la palabra de la lista: nada suyo se pinta, se guarda ni marca nada.
import { PALABRAS } from '../../compartido/alergenos/lista';
import { conPlural, conSusFormas, opcionesDe, palabrasDe } from '../../compartido/alergenos/opciones';
import { alergenosDelTexto, type AlergenoEscrito } from '../../compartido/alergenos/texto';
import { textoGuardado } from '../menu/comoLoGuarda';
import { contradicciones, type Textos } from '../menu/loEscrito';
import { cosasDe, sinLasCosas, type Cosa } from '../menu/renglon';
import type { Importacion } from './tipos';

export type Propuestas = Importacion['propuestas'];

/** Las cosas por platillo que admite el contrato (`MAX_COSAS`): una sola puede traer varias palabras. */
export const MAXIMO_DE_FICHAS = 6;

/** Lo que nombra y lo que niega: «nada de cacahuate» también habla del cacahuate. */
function deLoQueHabla(textos: Textos): AlergenoEscrito[] {
  const { nombra, niega } = alergenosDelTexto(textos);
  return [...nombra, ...niega];
}

/** Como está en la lista: «NUECES» → «nuez». */
function comoEnLaLista(alergeno: string, escrita: string): string | undefined {
  const dicha = palabrasDe(escrita);
  const busca = (formas: (palabra: string, i: number) => string[]) =>
    PALABRAS[alergeno]?.split(', ').find((frase) => {
      const suyas = palabrasDe(frase);
      return suyas.length === dicha.length && suyas.every((p, i) => formas(p, i).includes(dicha[i]!));
    });
  return busca((p) => [p]) ?? busca((p, i) => (i === 0 ? conSusFormas(p) : conPlural(p)));
}

/**
 * Las fichas de un platillo, en el orden en que se propusieron. No se pregunta por un alérgeno del que la carta ya habla, o que ya
 * viene marcado, ni por uno que contradiga una etiqueta. `leido`: el platillo **como se leyó** la carta.
 */
export function fichasPara(cosas: string[], leido: { textos: Textos; alergenos: string[]; etiquetas: string[] }): string[] {
  const yaSeSabe = new Set([...leido.alergenos.flatMap(opcionesDe), ...deLoQueHabla(leido.textos).map((x) => x.alergeno)]);
  const sePregunta = (palabra: string): boolean => {
    const suyos = alergenosDelTexto([palabra]).nombra.map((x) => x.alergeno);
    return suyos.length > 0 && !suyos.some((a) => yaSeSabe.has(a)) && contradicciones(suyos, leido.etiquetas).length === 0;
  };
  const dichas = cosas.flatMap((cosa) =>
    deLoQueHabla([cosa])
      .flatMap(({ alergeno, palabras }) => palabras.map(({ palabra }) => ({ palabra: comoEnLaLista(alergeno, palabra), donde: cosa.indexOf(palabra) })))
      .sort((a, b) => a.donde - b.donde)
      .map((x) => x.palabra),
  );
  return [...new Set(dichas)].filter((palabra): palabra is string => palabra !== undefined && sePregunta(palabra)).slice(0, MAXIMO_DE_FICHAS);
}

/** Las de cada platillo, por el lugar que ocupa en `resultado`. */
export function propuestasPorLugar(propuestas: Propuestas | undefined): (categoria: number, platillo: number) => string[] {
  const porLugar = new Map((propuestas ?? []).map((p) => [`${p.categoria} ${p.platillo}`, p.cosas]));
  return (categoria, platillo) => porLugar.get(`${categoria} ${platillo}`) ?? [];
}

// ── En el renglón ─────────────────────────────────────────────────────────────────────────────────────

/** Esa palabra tal cual y sola entre sus comas: «pan con almendra» dice otra cosa. */
const esSola =
  (palabra: string) =>
  ({ texto, trozo }: Cosa): boolean =>
    [texto, trozo].every((x) => textoGuardado(x).toLowerCase() === palabra);

export const encendida = (renglon: string, palabra: string): boolean => cosasDe(renglon).some(esSola(palabra));

export function ponerEnElRenglon(renglon: string, palabra: string): string {
  const antes = renglon.replace(/[\s,.;]+$/, '');
  return antes ? `${antes}, ${palabra}` : palabra;
}

export const quitarDelRenglon = (renglon: string, palabra: string): string => sinLasCosas(renglon, esSola(palabra)).queda;
