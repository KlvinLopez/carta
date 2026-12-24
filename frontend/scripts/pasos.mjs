/**
 * La cuenta de pasos de los `verificar-*` (T-4.51): cada guion dice cuántos espera, y uno que corre menos (o más) está en
 * rojo aunque ninguna comprobación haya fallado. Sin efectos: lo usan `comun.mjs`, `verificar-todo.mjs` y su prueba.
 */
export const lineaDePasos = ({ corridos, saltados, esperados, motor }) =>
  `${corridos} pasos, ${saltados} saltados en ${motor}; se esperaban ${esperados}.`;

const LINEA = /^(\d+) pasos, (\d+) saltados en (chromium|webkit); se esperaban (\d+)\.$/gm;

/** Lo que dice el registro de un guion (su última línea de pasos y lo que explicó que saltó), o `null` si no lo dijo. */
export function resumenDePasos(texto) {
  const ultima = [...texto.matchAll(LINEA)].at(-1);
  if (!ultima) return null;
  const [, corridos, saltados, motor, esperados] = ultima;
  return { corridos: Number(corridos), saltados: Number(saltados), motor, esperados: Number(esperados), saltos: texto.split('\n').filter((l) => l.startsWith('⊘ ')) };
}

/** Por qué la cuenta está mal, o `null` si cuadra. */
export function faltaDePasos(resumen) {
  if (!resumen) return 'no dijo cuántos pasos corrió';
  const { corridos, saltados, esperados, saltos } = resumen;
  if (saltos && saltos.length !== saltados) return `contó ${saltados} saltados y explicó ${saltos.length}`;
  if (corridos + saltados === esperados) return null;
  return `se esperaban ${esperados} pasos y hubo ${corridos + saltados} (${corridos} corridos, ${saltados} saltados)`;
}
