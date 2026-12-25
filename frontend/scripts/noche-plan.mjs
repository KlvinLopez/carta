/**
 * El plan de la noche simulada (T-4.67, AC-46.5 y AC-46.9): quién se sienta dónde, qué pide, qué propina deja y a quién
 * le toca cada tropiezo. Es **puro**: la misma semilla y la misma carta dan el mismo plan, sin reloj y sin red, y por
 * eso dos corridas se comparan por la huella de sus acciones pedidas.
 */
import { createHash } from 'node:crypto';

/** Las mesas de la semilla «La Ceiba» (`scripts/seed.py`): la noche usa cuatro y llena una quinta. */
export const MESAS_DE_LA_SEMILLA = 8;
/** Los doce comensales van en cuatro mesas de tres. */
export const POR_MESA = 3;
export const MESEROS = ['Lupita', 'Chema'];
export const CAPITANA = 'Marisol';
const NOMBRES = ['Ana', 'Beto', 'Caro', 'Dani', 'Elena', 'Fabio', 'Gina', 'Hugo', 'Iris', 'Javi', 'Karla', 'Leo', 'Mara', 'Nico', 'Olga', 'Paco'];
const PROPINAS = ['10 %', '15 %', '20 %', 'Sin propina', 'Otra'];

/** mulberry32: un generador de 32 bits, suficiente para repartir papeles y siempre igual en cualquier máquina. */
export function azar(semilla) {
  let estado = semilla >>> 0;
  return () => {
    estado = (estado + 0x6d2b79f5) >>> 0;
    let t = estado;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ES_DE_ESTA_MAQUINA = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|[a-z0-9-]+\.localhost)$/i;

/**
 * AC-46.9: la noche no empieza contra una dirección que no sea la de esta máquina. La noche levanta su propio servidor,
 * así que tampoco recibe una local: cualquier dirección es un error, y una de fuera se dice como lo que es.
 */
export function negarDireccion(texto) {
  let anfitrion;
  try {
    anfitrion = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(texto) ? texto : `http://${texto}`).hostname;
  } catch {
    return `«${texto}» no es una dirección. La noche no recibe ninguna: levanta su propio servidor en esta máquina.`;
  }
  if (!ES_DE_ESTA_MAQUINA.test(anfitrion)) {
    return `${anfitrion} no es esta máquina. La noche escribe en la base y abre mesas: sólo corre contra el servidor que ella misma levanta aquí, nunca contra staging ni producción.`;
  }
  return 'La noche no recibe ninguna dirección, tampoco una local: levanta su propio servidor con su propia base. Quita la dirección.';
}

/** `--semilla N` y `--salida CARPETA`. Cualquier otra cosa detiene el guion antes de crear nada. */
export function leerArgumentos(argumentos) {
  const opciones = { semilla: null, salida: null };
  for (let i = 0; i < argumentos.length; i += 1) {
    const [nombre, pegado] = argumentos[i].split(/=(.*)/s);
    const valor = () => pegado ?? argumentos[(i += 1)];
    if (nombre === '--semilla') {
      const texto = String(valor() ?? '');
      const numero = Number(texto);
      if (!/^\d+$/.test(texto) || numero > 0xffffffff) throw new Error(`--semilla quiere un entero de 0 a ${0xffffffff}, no «${texto}».`);
      opciones.semilla = numero;
    } else if (nombre === '--salida') {
      opciones.salida = valor() || null;
      if (!opciones.salida) throw new Error('--salida quiere una carpeta.');
    } else if (nombre === '--direccion' || /^[a-z][a-z0-9+.-]*:\/\//i.test(nombre)) {
      throw new Error(negarDireccion(nombre === '--direccion' ? String(valor() ?? '') : nombre));
    } else {
      throw new Error(`No conozco «${nombre}». Uso: node frontend/scripts/noche.mjs [--semilla N] [--salida CARPETA]`);
    }
  }
  return opciones;
}

/**
 * La noche entera para una semilla. `platillos` es cuántos platillos disponibles tiene la carta (en orden de nombre):
 * las órdenes guardan índices en esa lista.
 */
export function planear(semilla, platillos) {
  if (!Number.isInteger(platillos) || platillos < 8) throw new Error(`La carta necesita al menos 8 platillos disponibles, hay ${platillos}.`);
  const dado = azar(semilla);
  const entero = (n) => Math.floor(dado() * n);
  const barajar = (lista) => {
    const copia = [...lista];
    for (let i = copia.length - 1; i > 0; i -= 1) {
      const j = entero(i + 1);
      [copia[i], copia[j]] = [copia[j], copia[i]];
    }
    return copia;
  };

  const [m1, m2, m3, m4, llena] = barajar([...Array(MESAS_DE_LA_SEMILLA)].map((_, i) => i + 1));
  const mesas = [m1, m2, m3, m4];

  // Once nombres distintos y uno repetido en una de las mesas (AC-46.3, «dos personas con el mismo nombre»).
  const mesaRepetida = entero(mesas.length);
  const nombres = barajar(NOMBRES).slice(0, mesas.length * POR_MESA);
  nombres[mesaRepetida * POR_MESA + 1] = nombres[mesaRepetida * POR_MESA];

  // Todas las propinas salen al menos una vez entre quienes cierran su cuenta.
  const propinas = barajar([...PROPINAS, ...[...Array(mesas.length * POR_MESA - PROPINAS.length)].map(() => PROPINAS[entero(PROPINAS.length)])]);

  // El platillo que se agota no lo pide nadie más que las dos personas del tropiezo.
  const orden = barajar([...Array(platillos)].map((_, i) => i));
  const agotado = orden[0];
  const resto = orden.slice(1);
  const otro = (sin) => {
    let p;
    do p = resto[entero(resto.length)];
    while (sin.includes(p));
    return p;
  };

  const comensales = [...Array(mesas.length * POR_MESA)].map((_, i) => {
    const primero = otro([]);
    return {
      id: `c${i + 1}`,
      mesa: Math.floor(i / POR_MESA),
      nombre: nombres[i],
      ronda1: [primero, otro([primero])],
      ronda2: [],
      propina: propinas[i] === 'Otra' ? { tipo: 'otra', pesos: 10 + entero(90) } : { tipo: 'boton', texto: propinas[i] },
      aviso: dado() < 0.5,
    };
  });
  // Segunda ronda: al menos una persona por mesa, así cada mesa manda dos comandas.
  for (let m = 0; m < mesas.length; m += 1) {
    const deLaMesa = barajar(comensales.filter((c) => c.mesa === m));
    const cuantas = 1 + entero(2);
    for (const c of deLaMesa.slice(0, cuantas)) c.ronda2 = [otro([])];
  }

  // Cada tropiezo de una persona le toca a alguien distinto.
  const turnos = barajar(comensales);
  const [codigoVencido, mesaLlena, recarga, sesionBorrada, dobleToque, sinRed, agotadoA, agotadoB] = turnos;
  for (const c of [agotadoA, agotadoB]) c.ronda1 = [c.ronda1[0], agotado];
  // Quien se lleva su lugar en la mesa sin pagar, y quien le paga: dos de una mesa sin nombres repetidos ni lugar borrado.
  const mesasParaDejar = [...mesas.keys()].filter((m) => m !== mesaRepetida && m !== sesionBorrada.mesa);
  const mesaDeLaCuenta = mesasParaDejar[entero(mesasParaDejar.length)];
  const [deja, toma] = barajar(comensales.filter((c) => c.mesa === mesaDeLaCuenta));
  // Una mesa en la que sólo la primera persona entra con la llave del mesero y las otras dos con la de un compañero.
  const mesasParaCompanero = [...mesas.keys()].filter((m) => m !== codigoVencido.mesa);
  const porCompanero = mesasParaCompanero[entero(mesasParaCompanero.length)];

  return {
    semilla,
    mesas,
    llena,
    mesaRepetida,
    porCompanero,
    /** La mesa cuyos pagos valida la capitana; las otras, su mesero. */
    validaLaCapitana: entero(mesas.length),
    comensales,
    tropiezos: {
      codigoVencido: codigoVencido.id,
      mesaLlena: mesaLlena.id,
      recarga: recarga.id,
      sesionBorrada: sesionBorrada.id,
      dobleToque: dobleToque.id,
      sinRed: sinRed.id,
      agotado: { platillo: agotado, quienes: [agotadoA.id, agotadoB.id], reemplazos: [otro([...agotadoA.ronda1]), otro([...agotadoB.ronda1])] },
    },
    cuenta: { deja: deja.id, toma: toma.id },
  };
}

/** La huella de la lista de acciones pedidas: dos corridas con la misma semilla dan la misma. */
export const huella = (acciones) => createHash('sha256').update(acciones.join('\n')).digest('hex').slice(0, 16);
