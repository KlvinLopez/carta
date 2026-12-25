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

/** Las claves de varios mapas, cada una una vez. */
const claves = (...mapas) => [...new Set(mapas.flatMap((m) => [...m.keys()]))];

/**
 * `antes` es lo que cada persona vio **antes** de pagar (lo que enseñó al mesero), `vistos` lo que ve ya cobrada y
 * `cobrados` lo que quedó en la base: `Map<persona, centavos>`; `cuentas`, cuántas tenían que cobrarse. Las dos pantallas
 * se comparan con lo cobrado: con la de después sola, un importe que cambia al validar cuadraba consigo mismo.
 */
export function compararCobros({ antes, vistos, cobrados, cuentas }) {
  const distintos = claves(antes, vistos, cobrados)
    .filter((persona) => antes.get(persona) !== cobrados.get(persona) || vistos.get(persona) !== cobrados.get(persona))
    .map((persona) => ({ persona, antes: antes.get(persona) ?? null, visto: vistos.get(persona) ?? null, cobrado: cobrados.get(persona) ?? null }));
  return { distintos, bien: distintos.length === 0 && cuentas > 0 && [antes, vistos, cobrados].every((m) => m.size === cuentas) };
}

/**
 * El consumo de cada mesa: lo cobrado (sin propina) es la suma de los platillos vigentes que están en sus comandas.
 * `mesas` es `[{mesa, enComandas, cobrado}]` en centavos; `cuantas`, cuántas mesas tenían que consumir.
 */
export function compararConsumo({ mesas, cuantas }) {
  const descuadres = mesas.filter((m) => m.enComandas !== m.cobrado).map((m) => ({ ...m, falta: m.enComandas - m.cobrado }));
  return { descuadres, bien: descuadres.length === 0 && cuantas > 0 && mesas.length === cuantas && mesas.every((m) => m.enComandas > 0) };
}

/** La propina que el plan mandaba elegir, en centavos, sobre el consumo de esa cuenta (como la calcula el teléfono). */
export function propinaDelPlan(propina, consumoCentavos) {
  if (propina.tipo === 'otra') return propina.pesos * 100;
  const porcentaje = Number.parseInt(propina.texto, 10);
  return Number.isNaN(porcentaje) ? 0 : Math.round((consumoCentavos * porcentaje) / 100);
}

/** `elegidas` y `cobradas` son `Map<persona, centavos>`: la propina del plan contra la que quedó en la base. */
export function compararPropinas({ elegidas, cobradas, cuentas }) {
  const distintos = claves(elegidas, cobradas)
    .filter((persona) => elegidas.get(persona) !== cobradas.get(persona))
    .map((persona) => ({ persona, elegida: elegidas.get(persona) ?? null, cobrada: cobradas.get(persona) ?? null }));
  return { distintos, bien: distintos.length === 0 && cuentas > 0 && [elegidas, cobradas].every((m) => m.size === cuentas) };
}

/**
 * Lo que se lee de la tarjeta de una comanda en la pantalla del personal (`[{alias, lineas: ['2 × Flan']}]`), como
 * `[{alias, platillos: {Flan: 2}}]`. Una línea que no se entiende se guarda entera: así no cuadra con nada.
 */
export function leerComanda(grupos) {
  return grupos.map(({ alias, lineas }) => {
    const platillos = {};
    for (const linea of lineas) {
      const partes = /^(\d+) × (.+)$/.exec(linea.trim());
      const [nombre, n] = partes ? [partes[2], Number(partes[1])] : [linea.trim(), 1];
      platillos[nombre] = (platillos[nombre] ?? 0) + n;
    }
    return { alias, platillos };
  });
}

/** Un grupo como texto, para compararlo sin que importe el orden (dos personas pueden llamarse igual). */
const comoTexto = ({ alias, platillos }) =>
  `${alias}: ${Object.entries(platillos)
    .map(([nombre, n]) => `${n} × ${nombre}`)
    .sort()
    .join(', ')}`;

/** Los grupos de una comanda que ve el personal contra lo que la mesa confirmó en esa ronda. */
export function compararComanda({ vista, esperada }) {
  const sobran = vista.map(comoTexto);
  const faltan = [];
  for (const grupo of esperada.map(comoTexto)) {
    const i = sobran.indexOf(grupo);
    if (i === -1) faltan.push(grupo);
    else sobran.splice(i, 1);
  }
  return { faltan, sobran, bien: esperada.length > 0 && faltan.length === 0 && sobran.length === 0 };
}

/**
 * Cada teléfono ve sólo su mesa. `lecturas` es lo que contestó `GET /p/sesion` a cada uno
 * (`{quien, sesion, mesa, yo, miembros, comandas}`); `miembros` y `comandas`, de qué sesión es cada id según la base;
 * `telefonos`, `Map<quien, {numero, propios, companeros}>`. Un teléfono que no llegó a ver a sus compañeros no se
 * comprobó, y eso también es un fallo.
 */
export function compararVistas({ lecturas, miembros, comandas, telefonos }) {
  const ajenas = new Map();
  const completos = new Set();
  for (const lectura of lecturas) {
    const suyo = telefonos.get(lectura.quien);
    const fallos = [];
    if (!suyo) fallos.push('no es un teléfono de la noche');
    else {
      if (lectura.mesa !== suyo.numero) fallos.push(`vio la mesa ${lectura.mesa}`);
      if (!suyo.propios.includes(lectura.yo)) fallos.push('el «yo» que recibió no es el suyo');
      const otros = lectura.miembros.filter((id) => miembros.get(id) !== lectura.sesion).length;
      if (otros > 0) fallos.push(`recibió ${otros} comensal(es) de otra mesa`);
      const deOtros = lectura.comandas.filter((id) => comandas.get(id) !== lectura.sesion).length;
      if (deOtros > 0) fallos.push(`recibió ${deOtros} comanda(s) de otra mesa`);
      if (fallos.length === 0 && suyo.companeros.every((id) => lectura.miembros.includes(id))) completos.add(lectura.quien);
    }
    if (fallos.length === 0) continue;
    const ya = ajenas.get(lectura.quien);
    if (ya) ya.veces += 1;
    else ajenas.set(lectura.quien, { quien: lectura.quien, fallos, veces: 1 });
  }
  const sinComprobar = [...telefonos.keys()].filter((quien) => !completos.has(quien) && !ajenas.has(quien));
  return { ajenas: [...ajenas.values()], sinComprobar, bien: telefonos.size > 0 && ajenas.size === 0 && sinComprobar.length === 0 };
}

/** Lo que `limpio` no conoce por su forma: los códigos con que se autoriza un aparato y un PIN escrito junto a su nombre. */
export function aparatosYPinesEnClaro(texto, codigosDeAparato) {
  const hallado = [];
  if (codigosDeAparato.some((codigo) => texto.includes(codigo) || texto.includes(codigo.replace('-', '')))) hallado.push('un código de aparato');
  if (/PIN\D{0,6}\d{4}/i.test(texto)) hallado.push('un PIN');
  return hallado;
}
