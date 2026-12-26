/**
 * Lo que Chrome dice de su propio sonido (DevTools, dominio `WebAudio`), sólo mirando (T-4.100). Sirve para cuando el oído
 * no grabó una campana: dice si la página la pidió (un `Oscillator` nuevo), en qué estado estaba su audio y si su reloj
 * avanzaba. Con el reloj parado y los tonos pedidos, el callado es el teléfono; sin tonos, o en `suspended`, es la página.
 */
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
  return {
    sucesos,
    /** En una línea: los tonos pedidos desde `desde`, y el estado y el reloj de cada audio de la página ahora. */
    async resumen(desde) {
      const tonos = sucesos.filter((s) => s.t >= desde && s.nodo === 'Oscillator').length;
      const ahora = [];
      for (const [contextId, estado] of contextos) {
        const reloj = (await pedir('WebAudio.getRealtimeData', { contextId }))?.realtimeData?.currentTime;
        ahora.push(`«${estado}», reloj en ${typeof reloj === 'number' ? reloj.toFixed(2) : '?'} s`);
      }
      return `${tonos} tonos pedidos; ${ahora.join(' · ') || 'la página no tiene audio'}`;
    },
    cerrar: () => ws.close(),
  };
}
