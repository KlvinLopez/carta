/**
 * Las cuentas de la noche simulada (T-4.67, AC-46.2 y AC-46.10), puras para probarlas sin navegador ni base.
 *
 * Las dos comparaciones exigen **cuánto** esperaban encontrar: dos listas vacías son iguales entre sí, y una noche en la
 * que nadie pidió ni pagó no puede salir en verde.
 */

/**
 * `confirmados` y `enComandas` son `Map<clave, piezas>` con la misma clave (persona y platillo). `esperadas` son las
 * piezas que el plan mandaba pedir.
 */
export function compararPlatillos({ confirmados, enComandas, esperadas }) {
  const distintos = [...new Set([...confirmados.keys(), ...enComandas.keys()])]
    .filter((clave) => confirmados.get(clave) !== enComandas.get(clave))
    .map((clave) => ({ clave, telefono: confirmados.get(clave) ?? 0, comandas: enComandas.get(clave) ?? 0 }));
  const piezas = [...confirmados.values()].reduce((a, b) => a + b, 0);
  return { distintos, piezas, bien: distintos.length === 0 && esperadas > 0 && piezas === esperadas };
}

/** `vistos` y `cobrados` son `Map<persona, centavos>`; `cuentas`, cuántas tenían que cobrarse. */
export function compararCobros({ vistos, cobrados, cuentas }) {
  const distintos = [...new Set([...vistos.keys(), ...cobrados.keys()])]
    .filter((persona) => vistos.get(persona) !== cobrados.get(persona))
    .map((persona) => ({ persona, visto: vistos.get(persona) ?? null, cobrado: cobrados.get(persona) ?? null }));
  return { distintos, bien: distintos.length === 0 && cuentas > 0 && vistos.size === cuentas && cobrados.size === cuentas };
}

/** Lo que `limpio` no conoce por su forma: los códigos con que se autoriza un aparato y un PIN escrito junto a su nombre. */
export function aparatosYPinesEnClaro(texto, codigosDeAparato) {
  const hallado = [];
  if (codigosDeAparato.some((codigo) => texto.includes(codigo) || texto.includes(codigo.replace('-', '')))) hallado.push('un código de aparato');
  if (/PIN\D{0,6}\d{4}/i.test(texto)) hallado.push('un PIN');
  return hallado;
}
