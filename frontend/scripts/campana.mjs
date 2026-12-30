/**
 * Qué notas toca el aviso de la app del personal, dicho por ella (T-4.135): se corre `alerta.ts` con un audio de mentira que
 * apunta lo que le piden. Los guiones que cuentan u oyen el aviso las toman de aquí; si cambia el sonido, nadie los toca.
 */
export async function notasDeLaCampana(archivo = new URL('../src/personal/alerta.ts', import.meta.url)) {
  const { crearAlerta } = await import(archivo);
  const notas = [];
  /** Acepta lo que sea que se le pida o se le ponga: sólo importan los osciladores. */
  const loQueSea = (propio = {}) => new Proxy(propio, { get: (o, k) => (k in o ? o[k] : k === 'then' ? undefined : () => loQueSea()) });
  const contexto = loQueSea({
    state: 'running',
    currentTime: 0,
    destination: {},
    createGain: () => loQueSea({ gain: loQueSea() }),
    createOscillator() {
      const nota = {};
      const frequency = loQueSea({ value: 0 });
      notas.push(nota);
      return loQueSea({ frequency, start: (t = 0) => Object.assign(nota, { hz: frequency.value, desde: t }), stop: (t) => void (nota.hasta = t) });
    },
  });
  const toques = [];
  const alerta = crearAlerta({ crearContexto: () => contexto, documento: { visibilityState: 'visible', addEventListener: (_que, hacer) => toques.push(hacer), removeEventListener: () => undefined } });
  toques[0]();
  alerta.sonar();
  alerta.soltar();
  if (notas.length === 0 || !notas.every((n) => n.hz > 0 && n.hasta > n.desde)) throw new Error(`No se supo qué toca \`alerta.ts\`: ${JSON.stringify(notas)}`);
  return notas.sort((a, b) => a.desde - b.desde);
}
