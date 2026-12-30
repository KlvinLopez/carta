/**
 * Las cuentas que hacen los guiones y que `juntar.mjs` repite desde los artefactos (T-4.139): así una cifra del informe sale
 * del mismo código que la midió. Sin nada de teléfono ni de servidor, para que se pueda importar desde cualquiera.
 */
export const mediana = (l) => (l.length ? [...l].sort((a, b) => a - b)[Math.floor(l.length / 2)] : 0);

/** Lo menos que tiene que faltarle al deslizamiento para que se pueda decir que algo lo paró (supuesto). */
export const QUEDABA_MINIMO = 60;

/**
 * De una traza cuadro por cuadro (`[t, scrollY, …, alto]`): cuánto avanzó la lista en cada cuadro, quitando lo que puso la
 * compensación cuando la página creció.
 */
export const pasosDe = (cuadros) =>
  cuadros.slice(1).map(([t, y, , alto], n) => {
    const [tAntes, yAntes, , altoAntes] = cuadros[n];
    const [dy, crece] = [y - yAntes, alto - altoAntes];
    return { t, tAntes, crece, paso: dy - (crece > 0 && dy >= 0.8 * crece ? crece : 0) };
  });
const arranqueDe = (pasos) => pasos.find((p) => Math.abs(p.paso) >= 1)?.t;
const sumaDe = (pasos) => pasos.reduce((suma, p) => suma + p.paso, 0);

/**
 * `resto`: cuánto siguió la lista desde que entró algo (la franja o la comanda). `quedaba`: cuánto le faltaba a esa misma
 * altura al deslizamiento sin pedidos, en la mediana. Se cuenta desde el cuadro de antes: en Android simulado un solo cuadro
 * trae la comanda y medio recorrido.
 */
export function trasEntrar(pasos, sinPedidos) {
  const i = pasos.findIndex((p) => p.crece === 20 || p.crece >= 200);
  const arranco = arranqueDe(pasos);
  if (i < 0 || arranco === undefined) return {};
  const aLos = Math.max(0, pasos[i].tAntes - arranco);
  const quedaba = mediana(sinPedidos.map((b) => sumaDe(b.filter((p) => p.t - arranqueDe(b) > aLos))));
  return { resto: Math.round(sumaDe(pasos.slice(i))), quedaba: Math.round(quedaba) };
}

/** De `medidas.inercia`: con tres pedidos, lo que siguió la lista en las vueltas en que aún le faltaba tramo; y el dedo puesto. */
export function resumenDeInercia({ casos, trazas }) {
  const de = (caso) => trazas.filter((t) => t.caso === caso).map((t) => pasosDe(t.cuadros.map(([ms, y, alto]) => [ms, y, null, alto])));
  const sin = de('sinPedidos');
  return {
    conTres: de('conTres').map((p) => trasEntrar(p, sin)).filter((v) => v.quedaba >= QUEDABA_MINIMO),
    vueltas: casos.conTres?.length ?? 0,
    dedo: (casos.arrastre ?? []).filter((a) => a.conDato).map((a) => a.seSepara),
  };
}

/** De `letra.json`: cuántos textos de una pantalla crecieron respecto de fábrica, y entre cuánto y cuánto. */
export function compararLetra(antes, ahora) {
  if (!antes?.textos || !ahora?.textos) return null;
  const de = new Map(antes.textos.map((t) => [t.t, t]));
  const razones = ahora.textos.flatMap((t) => {
    const a = de.get(t.t);
    if (!a) return [];
    return [t.alto && a.alto ? t.alto / ahora.ancho / (a.alto / antes.ancho) : t.fs / ahora.ancho / (a.fs / antes.ancho)];
  });
  if (!razones.length) return { comparables: 0, crecieron: 0 };
  return { comparables: razones.length, crecieron: razones.filter((r) => r >= 1.05).length, de: Math.min(...razones), a: Math.max(...razones) };
}

/** Todos los ajustes y pantallas de una corrida de letra, contra los de fábrica. */
export function resumenDeLetra(medidas) {
  return Object.fromEntries(
    Object.entries(medidas)
      .filter(([ajuste]) => ajuste !== 'fabrica')
      .map(([ajuste, pantallas]) => [ajuste, Object.fromEntries(Object.entries(pantallas).map(([p, m]) => [p, { raiz: m.raiz ?? null, ...(compararLetra(medidas.fabrica?.[p], m) ?? { error: true }) }]))]),
  );
}
