// Casos de bloques bien y mal formados, para las pruebas de quien los recibe (T-4.115).
const trozo = { texto: 'hola', negrita: false, enlace: null };
export const BIEN = [
  { tipo: 'titulo', nivel: 1, trozos: [trozo] },
  { tipo: 'parrafo', trozos: [trozo, { ...trozo, enlace: '/privacidad' }] },
  { tipo: 'cita', trozos: [] },
  { tipo: 'lista', ordenada: false, elementos: [[trozo]] },
  { tipo: 'tabla', encabezado: [[trozo]], filas: [[[trozo]]] },
];

/** Cada uno tumbaría la pantalla, o pintaría el texto a medias. */
export const BLOQUES_ROTOS: [string, unknown][] = [
  ['no es una lista', { tipo: 'parrafo' }],
  ['un bloque nulo', [null]],
  ['un bloque que es texto', ['hola']],
  ['un tipo desconocido', [{ tipo: 'video' }]],
  ['párrafo sin trozos', [{ tipo: 'parrafo' }]],
  ['cita sin trozos', [{ tipo: 'cita', trozos: null }]],
  ['título sin nivel', [{ tipo: 'titulo', trozos: [trozo] }]],
  ['lista sin elementos', [{ tipo: 'lista', ordenada: false }]],
  ['lista con un elemento que no es lista', [{ tipo: 'lista', ordenada: false, elementos: [trozo] }]],
  ['tabla sin filas', [{ tipo: 'tabla', encabezado: [[trozo]] }]],
  ['tabla sin encabezado', [{ tipo: 'tabla', filas: [[[trozo]]] }]],
  ['fila que no es lista', [{ tipo: 'tabla', encabezado: [[trozo]], filas: [null] }]],
  ['trozo nulo', [{ tipo: 'parrafo', trozos: [null] }]],
  ['texto que es un objeto', [{ tipo: 'parrafo', trozos: [{ ...trozo, texto: {} }] }]],
  ['negrita que falta', [{ tipo: 'parrafo', trozos: [{ texto: 'a', enlace: null }] }]],
  ['enlace que es un número', [{ tipo: 'parrafo', trozos: [{ ...trozo, enlace: 4 }] }]],
  ['uno bueno y uno roto', [BIEN[0], null]],
];
