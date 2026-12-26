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

/**
 * Lo que separa dos cosas. Más fino que un trozo: en «almendra, cacahuate y ajonjolí» son tres, y al decir que no lleva
 * cacahuate se quedan las otras dos. La coma y el punto de una cifra no cuentan.
 */
const SEPARADOR = /\s*(?:[;·/\r\n]|[.,](?!\p{N}))[\s,;.·/]*(?:(?:y|e|o|u|con)\s+)?|\s+(?:y|e|o|u|con)\s+/giu;
/** Lo que queda colgando al quitar la última. El punto final se queda. */
const COLGANDO = /(?:\s+(?:y|e|o|u|con))?[\s,;·/]*$/iu;

function separarCosas(renglon: string): (Cosa & { sigue: string })[] {
  const { palabras, trozos } = separar(renglon);
  let desde = 0;
  return [...renglon.matchAll(SEPARADOR), null].map((corte) => {
    const hasta = corte?.index ?? renglon.length;
    const texto = renglon.slice(desde, hasta);
    const primera = palabras.find((p) => p.inicio >= desde && p.inicio < hasta);
    const cosa = {
      texto,
      sigue: corte?.[0] ?? '',
      trozo: primera ? trozos[primera.trozo]! : '',
      nombra: alergenosDelTexto([texto]).nombra.map((x) => x.alergeno),
    };
    desde = hasta + cosa.sigue.length;
    return cosa;
  });
}

export const cosasDe = (renglon: string | undefined): Cosa[] => (renglon ? separarCosas(renglon) : []);

/** El renglón sin las cosas que cumplen; lo demás, tal como se escribió. */
export function sinLasCosas(renglon: string, seVa: (cosa: Cosa) => boolean): string {
  const cosas = separarCosas(renglon);
  const quedan = cosas.filter((x) => !seVa(x));
  if (quedan.length === cosas.length) return renglon;
  return quedan.map((x) => x.texto + x.sigue).join('').replace(COLGANDO, '').trim();
}
