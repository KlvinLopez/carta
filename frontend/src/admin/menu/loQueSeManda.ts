// Guardar un platillo sin mentir (la regla de Ajustes, `gestion/useGuardadoConDuda.ts`, T-4.55 y T-4.63): **al tocar «Guardar cambios»,
// o queda en la base lo que la hoja enseña, o la hoja se queda abierta y lo dice.** Lo que se mandó sin respuesta no se da ni por
// hecho ni por perdido. Aquí, qué se manda después; quién guarda las dudas y cuándo se lee, en `useMenu.ts`.
import {
  CAMPOS,
  constaQueSi,
  cosasDeLista,
  ESCRITOS,
  LISTAS,
  loQueCambio,
  loQueTieneDeMas,
  quedaIgual,
  seMezcla,
  sobreLoDeHoy,
  type Completo,
  type Cosas,
  type Lista,
} from './loEscrito';
import { conLoVisto } from './marchaAtras';
import type { CambiosPlatillo, Platillo } from './tipos';

/** El código con que el editor sabe que lo que mandó quizá se guardó. */
export const SIN_SABER = 'SIN_SABER';
/** Y el código con que sabe que en la carta ya hay uno que se llama como el que mandó, y no es igual a lo que enseña la hoja. */
export const YA_ESTA = 'YA_ESTA_EN_LA_CARTA';

/** Un guardado cuya respuesta no llegó. */
export interface Envio {
  /** El platillo como lo abrió la hoja que lo mandó: el mismo objeto, si es la misma hoja. */
  abierto: Platillo;
  cambios: CambiosPlatillo;
  /** De las listas, lo que puso o quitó esa hoja: `cambios` lleva también lo que otra persona había puesto. */
  suyo: Cosas;
}

/** Lo que la persona puso a mano y sigue ahí, también lo que ya estaba al abrirse: lo quitó y lo volvió a poner, o lo escribió otra vez. */
const loPuesto = (completo: Completo, puesto: Cosas): string[] =>
  LISTAS.flatMap((lista) => cosasDeLista(completo, lista).filter((x) => puesto.has(x)));

/** Si hay que saber cómo está hoy antes de mandar, también cuando la hoja se ve igual que al abrirse. */
export const hayQueLeer = (completo: Completo, abierto: Platillo, puesto: Cosas, enDuda: Envio[]): boolean =>
  seMezcla(loQueCambio(completo, abierto)) || loPuesto(completo, puesto).length > 0 || enDuda.length > 0;

/** Una respuesta de la lista de lo ya publicado que se mandó y no contestó (T-4.125). */
export interface RespuestaEnDuda {
  siLoLleva: boolean;
  mandado: CambiosPlatillo;
}

/** Lo que se contestó de un alérgeno de un platillo y no quedó, o no se sabe. **Manda lo último que se dijo.** */
export interface SinConstar {
  /** Lo último que se contestó. Si es que sí, su pregunta sigue a la vista con el mensaje (AC-47.9). */
  siLoLleva: boolean;
  /** Por qué no quedó. */
  mensaje: string;
  /** Cuántas veces no quedó: el lector de pantalla lo vuelve a decir aunque el mensaje sea el mismo. */
  veces: number;
  enDuda: RespuestaEnDuda[];
}
/** Lo de un platillo, por alérgeno. */
export type SinConstarDe = ReadonlyMap<string, SinConstar>;

/** Si el platillo de hoy ya dice lo que se contestó. */
export const yaConsta = (alergeno: string, { siLoLleva, mandado }: RespuestaEnDuda, hoy: Platillo): boolean =>
  siLoLleva ? constaQueSi(hoy, alergeno) : quedoEntero(mandado, hoy);

/**
 * Lo que se manda con una respuesta de la lista (`cambios`) si otras del mismo platillo quedaron en duda: pueden entrar después de esta
 * lectura, y cada lista viaja entera. Lo que llevaba una de la **misma pregunta** sale otra vez, como está `hoy`: sin eso, «Es vegano»
 * entraba tarde detrás de «Lleva huevo» y dejaba el platillo sin la marca. Y la marca de un «sí» a **otro** alérgeno va en la lista que
 * se mande, que si no se la llevaría; no, si después se dijo que no. Con «No lo lleva» nunca sale `alergenos` por una duda: la marca que
 * entre tarde se queda.
 */
export function conLoEnDuda(
  cambios: CambiosPlatillo,
  { alergeno, siLoLleva }: { alergeno: string; siLoLleva: boolean },
  sinConstar: SinConstarDe,
  hoy: Platillo,
): CambiosPlatillo {
  const campos = (sinConstar.get(alergeno)?.enDuda ?? [])
    .filter((x) => !yaConsta(alergeno, x, hoy))
    .flatMap((x) => Object.keys(x.mandado) as (keyof CambiosPlatillo & keyof Platillo)[])
    .filter((x) => siLoLleva || x !== 'alergenos');
  const todo: CambiosPlatillo = { ...Object.fromEntries(campos.map((x) => [x, hoy[x]])), ...cambios };
  if (!todo.alergenos) return todo;
  const marcas = [...sinConstar].filter(([otro, x]) => otro !== alergeno && x.siLoLleva && x.enDuda.some((y) => y.siLoLleva)).map(([otro]) => otro);
  return { ...todo, alergenos: [...new Set([...todo.alergenos, ...marcas])] };
}

/** Si todo lo que se mandó está hoy tal cual. Lo que el servidor de hoy no conoce (una versión anterior) no cuenta. */
export function quedoEntero(mandado: CambiosPlatillo, hoy: Platillo): boolean {
  const seCompara = (x: keyof CambiosPlatillo & keyof Platillo) => mandado[x] !== undefined && hoy[x] !== undefined;
  return (
    CAMPOS.filter(seCompara).every((campo) => quedaIgual(campo, mandado[campo], hoy[campo])) &&
    LISTAS.filter(seCompara).every(
      (lista) => cosasDeLista(mandado, lista).sort().join('\n') === cosasDeLista(hoy, lista).sort().join('\n'),
    )
  );
}

/**
 * Lo que se manda, sobre lo que hay hoy. `null` si se perdería algo que nadie vio (`sobreLoDeHoy`).
 *
 * **Lo que está en duda sale otra vez aunque hoy se vea igual:** el primer envío puede entrar después de esta lectura. De una hoja que
 * se cerró sin saber, sólo cuenta lo que nadie más ha cambiado desde entonces.
 *
 * **Ante la duda, lo que hay hoy y esta hoja no enseñó se queda** (`T-4.82`): sólo sale si lo puso ella y su envío entero está hoy en
 * la base. Si lo puso, pero su envío no está entero, quizá lo puso otra persona: no se guarda y se dice. **Límite aceptado:** si lo que hay
 * hoy es, letra por letra, lo que mandó esta hoja, se toma por suyo aunque lo haya puesto otra persona: desde aquí no se distinguen.
 */
export function loQueSeManda(
  completo: Completo,
  abierto: Platillo,
  /** Lo que la persona puso a mano en las listas, también lo que ya estaba. */
  puesto: Cosas,
  enDuda: Envio[],
  deHoy: Platillo,
): Pick<Envio, 'cambios' | 'suyo'> | null {
  const hoy = conLoVisto(deHoy, abierto);
  const deEstaHoja = enDuda.filter((x) => x.abierto === abierto);
  const mio = new Set(loPuesto(completo, puesto));

  const campos = CAMPOS.filter((campo) => {
    const veces = enDuda.filter(({ cambios }) => cambios[campo] !== undefined);
    // La versión anterior no conoce el renglón (marcha atrás): sin otro cambio, mandarlo sólo haría que rechace lo demás.
    if (veces.length === 0 || (campo === 'que_lleva' && deHoy.que_lleva === undefined)) return false;
    const quedo = veces.some(({ cambios }) => quedaIgual(campo, cambios[campo], hoy[campo]));
    if (quedo) mio.add(campo);
    return quedo || veces.some((x) => x.abierto === abierto) || quedaIgual(campo, hoy[campo], abierto[campo]);
  });

  const lista = (x: string) => x.split(' ', 1)[0] as Lista;
  const laMando = ({ cambios }: Envio, x: string) => cosasDeLista(cambios, lista(x)).includes(x);
  const laPuso = (envio: Envio, x: string) => envio.suyo.has(x) && laMando(envio, x);
  const laQuito = (envio: Envio, x: string) => envio.suyo.has(x) && envio.cambios[lista(x)] !== undefined && !laMando(envio, x);
  const esDeEstaHoja = (x: string) => deEstaHoja.some((envio) => laPuso(envio, x) && quedoEntero(envio.cambios, deHoy));

  // Lo que hay hoy y esta hoja ni enseña ni enseñó.
  const niLoVio = loQueTieneDeMas(hoy, abierto).filter((x) => !cosasDeLista(completo, lista(x)).includes(x));
  for (const x of niLoVio.filter((y) => deEstaHoja.some((envio) => laPuso(envio, y)))) {
    if (!esDeEstaHoja(x)) return null;
    mio.add(x);
  }
  // Lo que enseña desde que se abrió y quizá quitó un envío. Un alérgeno, también el de una hoja cerrada; una etiqueta que tranquiliza o un
  // «No lo lleva» no reviven por una duda vieja.
  for (const x of LISTAS.flatMap((l) => cosasDeLista(completo, l).filter((y) => cosasDeLista(abierto, l).includes(y))))
    if ((lista(x) === 'alergenos' ? enDuda : deEstaHoja).some((envio) => laQuito(envio, x))) mio.add(x);

  const cambiados = loQueCambio(completo, abierto);
  // Sin la lista en `abierto`, el servidor no la conoce (marcha atrás).
  const listas = LISTAS.filter((l) => abierto[l]);
  const conLoMio = listas.filter((l) => [...mio].some((x) => lista(x) === l));
  const cambios: CambiosPlatillo = {
    ...cambiados,
    ...Object.fromEntries([...campos, ...conLoMio].map((x) => [x, completo[x]])),
  };
  const juntos = seMezcla(cambios) ? sobreLoDeHoy(cambios, abierto, deHoy, mio) : cambios;
  if (!juntos) return null;

  const queda = { ...hoy, ...juntos };
  /**
   * Si uno en duda que entre después la dejaría distinta. De una hoja cerrada no importa que añada un alérgeno ni que se lleve una
   * etiqueta: es el lado seguro.
   */
  const enPeligro = (l: Lista) =>
    enDuda.some(({ abierto: suya, cambios: { [l]: mandada } }) => {
      if (!mandada) return false;
      const [quita, pone] = [loQueTieneDeMas({ [l]: queda[l] }, { [l]: mandada }), loQueTieneDeMas({ [l]: mandada }, { [l]: queda[l] })];
      return suya === abierto || (l !== 'etiquetas' && quita.length > 0) || (l !== 'alergenos' && pone.length > 0);
    });
  // Lo que se quitó y se volvió a poner, si nadie más lo tocó, ya está como debe.
  const yaEsta = (l: Lista) => cambiados[l] === undefined && cosasDeLista(queda, l).join() === cosasDeLista(hoy, l).join();
  const van = listas.filter((l) => enPeligro(l) || (juntos[l] && !yaEsta(l)));
  // Y un texto que otra persona cambió después va como ella lo dejó: el de una hoja cerrada, si entrara, traería palabras sin marcar.
  const textos = ESCRITOS.filter(
    (campo) =>
      juntos[campo] === undefined &&
      deHoy[campo] !== undefined &&
      enDuda.some(({ cambios: { [campo]: mandado } }) => mandado !== undefined && !quedaIgual(campo, mandado, hoy[campo])),
  );
  const faltaban = loQueTieneDeMas(completo, hoy);
  const puestas = loQueTieneDeMas(completo, abierto).filter((x) => faltaban.includes(x) || esDeEstaHoja(x));
  return {
    cambios: {
      ...Object.fromEntries(Object.entries(juntos).filter(([x]) => !LISTAS.some((l) => l === x))),
      ...Object.fromEntries([...van, ...textos].map((x) => [x, queda[x]])),
    },
    suyo: new Set([...loQueTieneDeMas(abierto, completo), ...puestas]),
  };
}
