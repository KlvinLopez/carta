// Guardar un platillo sin mentir (la regla de Ajustes, `gestion/useGuardadoConDuda.ts`, T-4.55 y T-4.63): **al tocar «Guardar cambios»,
// o queda en la base lo que la hoja enseña, o la hoja se queda abierta y lo dice.** Lo que se mandó sin respuesta no se da ni por
// hecho ni por perdido. Aquí, qué se manda después; quién guarda las dudas y cuándo se lee, en `useMenu.ts`.
import {
  CAMPOS,
  cosasDeLista,
  LISTAS,
  loDistinto,
  loQueCambio,
  quedaIgual,
  seMezcla,
  sobreLoDeHoy,
  type Completo,
  type Decidido,
} from './loEscrito';
import { conLoVisto } from './marchaAtras';
import type { CambiosPlatillo, Platillo } from './tipos';

/** El código con que el editor sabe que lo que mandó quizá se guardó. */
export const SIN_SABER = 'SIN_SABER';

/** Un guardado cuya respuesta no llegó. */
export interface Envio {
  /** El platillo como lo abrió la hoja que lo mandó: el mismo objeto, si es la misma hoja. */
  abierto: Platillo;
  cambios: CambiosPlatillo;
  /** De las listas, lo que era de esa hoja: `cambios` lleva también lo que otra pantalla había puesto. */
  decidido: Decidido;
}

/** Si hay que saber cómo está hoy antes de mandar, también cuando la hoja se ve igual que al abrirse. */
export const hayQueLeer = (cambios: CambiosPlatillo, decidido: Decidido, enDuda: Envio[]): boolean =>
  seMezcla(cambios) || decidido.size > 0 || enDuda.length > 0;

/**
 * Lo que se manda, sobre lo que hay hoy. `null` si se perdería algo que nadie vio (`sobreLoDeHoy`).
 *
 * **Lo que está en duda sale otra vez aunque hoy se vea igual:** el primer envío puede entrar después de esta lectura. Y si hoy ya
 * tiene lo que se mandó, eso es de esta persona y no de otra pantalla. De una hoja que se cerró sin saber, sólo cuenta lo que
 * nadie más ha cambiado desde entonces.
 */
export function loQueSeManda(
  completo: Completo,
  abierto: Platillo,
  decidido: Decidido,
  enDuda: Envio[],
  deHoy: Platillo,
): Pick<Envio, 'cambios' | 'decidido'> | null {
  const hoy = conLoVisto(deHoy, abierto);
  const mio = new Set(decidido);
  const campos = CAMPOS.filter((campo) => {
    const veces = enDuda.filter(({ cambios }) => cambios[campo] !== undefined);
    // La versión anterior no conoce el renglón (marcha atrás): sin otro cambio, mandarlo sólo haría que rechace lo demás.
    if (veces.length === 0 || (campo === 'que_lleva' && deHoy.que_lleva === undefined)) return false;
    const quedo = veces.some(({ cambios }) => quedaIgual(campo, cambios[campo], hoy[campo]));
    if (quedo) mio.add(campo);
    return quedo || veces.some((x) => x.abierto === abierto) || quedaIgual(campo, hoy[campo], abierto[campo]);
  });
  const enDudaLa = (lista: (typeof LISTAS)[number]) => enDuda.some(({ cambios }) => cambios[lista] !== undefined);
  const listas = LISTAS.filter((lista) => {
    if (!abierto[lista]) return false; // no la conoce el servidor (marcha atrás)
    const tenia = cosasDeLista(abierto, lista);
    for (const envio of enDuda) {
      if (!envio.cambios[lista]) continue;
      const mandadas = cosasDeLista(envio.cambios, lista);
      for (const x of envio.decidido) if (x.startsWith(`${lista} `) && mandadas.includes(x) !== tenia.includes(x)) mio.add(x);
    }
    return [...mio].some((x) => x.startsWith(`${lista} `));
  });
  const cambios: CambiosPlatillo = {
    ...loQueCambio(completo, abierto),
    ...Object.fromEntries([...campos, ...listas].map((x) => [x, completo[x]])),
  };
  const juntos = seMezcla(cambios) ? sobreLoDeHoy(cambios, abierto, deHoy, mio) : cambios;
  if (!juntos) return null;
  // Lo que se quitó y se volvió a poner, si nadie más lo tocó, ya está como debe.
  const sobran = LISTAS.filter(
    (lista) => juntos[lista] && !enDudaLa(lista) && cosasDeLista(juntos, lista).join() === cosasDeLista(hoy, lista).join(),
  );
  return {
    cambios: Object.fromEntries(Object.entries(juntos).filter(([x]) => !sobran.some((lista) => lista === x))),
    decidido: new Set([...mio, ...loDistinto(completo, abierto)]),
  };
}
