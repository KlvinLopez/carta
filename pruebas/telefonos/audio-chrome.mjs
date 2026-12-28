/**
 * Lo que Chrome dice de su propio sonido (DevTools, dominio `WebAudio`), sin cambiar lo que hace la página (T-4.100). Sirve
 * para cuando el oído no grabó una campana: dice si la página la pidió (un `Oscillator` nuevo), en qué estado estaba su
 * audio, si su reloj avanzaba y qué pasó con cada `resume()`. Con el reloj parado y los tonos pedidos, el callado es el
 * teléfono; sin tonos, o con un `resume()` que no se cumple, es la página.
 */

/** Envuelve `resume()` para contar: llama al de siempre y devuelve su misma promesa. */
const CONTAR_RESUME = `(() => {
  const de = window.AudioContext?.prototype;
  if (!de || window.__resume) return;
  const cuenta = (window.__resume = { llamadas: 0, cumplidas: 0, rechazadas: 0 });
  const original = de.resume;
  de.resume = function () {
    cuenta.llamadas += 1;
    const promesa = original.apply(this, arguments);
    promesa.then(() => (cuenta.cumplidas += 1), () => (cuenta.rechazadas += 1));
    return promesa;
  };
})()`;

export async function escucharAudio(telefono) {
  const [pagina] = await telefono.paginas();
  const ws = new WebSocket(pagina.webSocketDebuggerUrl);
  await new Promise((listo, falla) => {
    ws.onopen = listo;
    ws.onerror = () => falla(new Error('Chrome no dejó mirar el audio.'));
  });
  const sucesos = [];
  const contextos = new Map();
  const pendientes = new Map();
  let numero = 0;
  ws.onmessage = ({ data }) => {
    const { id, result, method, params } = JSON.parse(data);
    if (id) return pendientes.get(id)?.(result ?? null);
    if (!method?.startsWith('WebAudio.')) return;
    const que = method.slice('WebAudio.'.length);
    const { context, node, contextId } = params;
    if (context) contextos.set(context.contextId, context.contextState);
    if (que === 'contextWillBeDestroyed') contextos.delete(contextId);
    if (context || node?.nodeType === 'Oscillator' || que === 'contextWillBeDestroyed') sucesos.push({ t: Date.now(), que, estado: context?.contextState, nodo: node?.nodeType });
  };
  const pedir = (method, params = {}) =>
    new Promise((listo) => {
      const id = ++numero;
      pendientes.set(id, listo);
      ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => listo(null), 5000).unref();
    });
  await pedir('WebAudio.enable');
  // En la página de ahora y en las que cargue después, mientras esta conexión siga abierta.
  await pedir('Page.enable');
  await pedir('Page.addScriptToEvaluateOnNewDocument', { source: CONTAR_RESUME });
  await pedir('Runtime.evaluate', { expression: CONTAR_RESUME });
  const enLaPagina = async () => {
    const r = await pedir('Runtime.evaluate', { expression: 'JSON.stringify({ resume: window.__resume ?? null, vista: document.visibilityState })', returnByValue: true });
    return r?.result?.value ? JSON.parse(r.result.value) : null;
  };
  return {
    sucesos,
    /** Cuándo pidió la página cada campana desde `desde` (sus dos tonos nacen juntos). */
    pedidas(desde) {
      const tonos = sucesos.filter((s) => s.t >= desde && s.nodo === 'Oscillator').map((s) => s.t);
      return tonos.filter((t, i) => i === 0 || t - tonos[i - 1] >= 600);
    },
    /** En una línea: los tonos pedidos desde `desde`; el estado y el reloj de cada audio ahora; y los `resume()` de la página. */
    async resumen(desde) {
      const tonos = sucesos.filter((s) => s.t >= desde && s.nodo === 'Oscillator').length;
      const ahora = [];
      for (const [contextId, estado] of contextos) {
        const reloj = (await pedir('WebAudio.getRealtimeData', { contextId }))?.realtimeData?.currentTime;
        ahora.push(`«${estado}», reloj en ${typeof reloj === 'number' ? reloj.toFixed(2) : '?'} s`);
      }
      const pagina = await enLaPagina();
      const r = pagina?.resume;
      const resumes = r ? `resume(): ${r.llamadas} llamadas, ${r.cumplidas} cumplidas, ${r.rechazadas} rechazadas` : 'resume() sin contar';
      return `${tonos} tonos pedidos; ${ahora.join(' · ') || 'la página no tiene audio'}; ${resumes}; la página, ${pagina?.vista ?? 'sin contestar'}`;
    },
    cerrar: () => ws.close(),
  };
}
