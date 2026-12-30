/**
 * Qué le llegó a la página en cada toque (T-4.100), para que un toque perdido de cualquier trabajo se pueda juzgar. Se pone
 * antes de tocar y después no se mira nada, para no cambiar los tiempos: lo de un toque se lee al preparar el siguiente, al
 * fallar un paso y al cerrar. Sin ningún suceso, el toque no le llegó a la página; con el dedo y sin `click`, o con el
 * `click` en otro lado, lo descartó el navegador o se movió la pantalla; con `click` en su control y sin efecto, es de Carta.
 */
import { decir } from './entorno.mjs';

/** Corre dentro de la página. Devuelve lo del toque anterior y deja escuchando para el siguiente. */
export function anotarToques(etiqueta, modo) {
  const previo = window.__toques?.ver() ?? null;
  window.__toques?.quitar();
  // Desde el primer rastro de la página: cuándo llegan y se van la franja y el aviso de la red, que mueven lo de abajo.
  if (!window.__empujes) {
    const historia = (window.__empujes = []);
    const mirar = () => {
      const hay = [...document.querySelectorAll('[data-franja], [data-empuja]')].map((n) => (n.hasAttribute('data-franja') ? 'franja' : 'aviso de red')).join(' + ') || 'nada';
      if (hay !== historia.at(-1)?.[1] && historia.push([Date.now(), hay]) > 20) historia.shift();
    };
    new MutationObserver(mirar).observe(document.documentElement, { subtree: true, childList: true });
    mirar();
  }
  const desde = performance.now();
  const instalado = Date.now();
  const CONTROLES = 'button, a, [role="button"], [role="switch"], input, textarea';
  const dice = (e) => (e.getAttribute('aria-label') ?? e.labels?.[0]?.textContent ?? e.textContent ?? '').replace(/\s+/g, ' ').trim();
  const es = (e) => Boolean(e) && (modo === 'boton' ? dice(e) === etiqueta : modo === 'empieza' ? dice(e).startsWith(etiqueta) : dice(e).includes(etiqueta));
  const control = () => [...document.querySelectorAll(CONTROLES)].find((e) => e.getClientRects().length && es(e));
  const nombre = (e) => {
    const suyo = e?.closest?.(CONTROLES);
    return (suyo ? dice(suyo) : (e?.nodeName ?? 'nada')).slice(0, 30);
  };
  const caja = () => {
    const r = control()?.getBoundingClientRect();
    return r ? [Math.round(r.top), Math.round(r.bottom)] : null;
  };
  /** Lo que se ha deslizado lo que se desliza de la hoja abierta, o `null` sin hoja. */
  const hoja = () => {
    const dialogo = document.querySelector('[role="dialog"]');
    const rodillo = dialogo && [dialogo, ...dialogo.querySelectorAll('*')].find((e) => e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY));
    return rodillo ? Math.round(rodillo.scrollTop) : null;
  };
  const pagina = () => Math.round(document.scrollingElement.scrollTop);
  const ventana = () => `${Math.round(visualViewport.height)}+${Math.round(visualViewport.offsetTop)}`;
  const estado = () => ({ boton: caja(), pagina: pagina(), hoja: hoja(), ventana: ventana() });
  const antes = estado();
  const estaba = Boolean(control());
  const sucesos = [];
  const cambiosDeVentana = [];
  let suClick = false;
  const ahora = () => Math.round(performance.now() - desde);
  /** Lo que se está moviendo por CSS en este instante (`pantalla-entra`, una hoja que sube). */
  const animando = () => [...(document.getAnimations?.() ?? [])].filter((a) => a.playState === 'running').map((a) => a.animationName ?? a.transitionProperty ?? '?');
  const alPoner = animando();
  const animaciones = [];
  const anima = (e) => animaciones.length < 30 && animaciones.push(`${e.type} ${ahora()} ms «${e.animationName}» en ${e.target.nodeName}.${String(e.target.className).split(' ')[0]}`);
  const oir = (e) => {
    const dedo = e.changedTouches?.[0] ?? e;
    const punto = [Math.round(dedo.clientX), Math.round(dedo.clientY)];
    if (e.type === 'click' && es(e.target.closest?.(CONTROLES))) suClick = true;
    if (sucesos.length < 40)
      sucesos.push(`${e.type} ${ahora()} ms, en «${nombre(e.target)}», bajo el dedo «${nombre(document.elementFromPoint(...punto))}» ${punto}, botón ${caja()}, página ${pagina()}, hoja ${hoja()}, ventana ${ventana()}, animando [${animando()}]`);
  };
  const movio = (e) => cambiosDeVentana.length < 20 && cambiosDeVentana.push(`${e.type} ${ahora()} ms: ${ventana()}`);
  const tipos = ['pointerdown', 'touchstart', 'touchend', 'touchcancel', 'pointerup', 'pointercancel', 'click'];
  const como = { capture: true, passive: true };
  for (const tipo of tipos) document.addEventListener(tipo, oir, como);
  for (const tipo of ['resize', 'scroll']) visualViewport.addEventListener(tipo, movio);
  const DE_ANIMACION = ['animationstart', 'animationend', 'animationcancel'];
  for (const tipo of DE_ANIMACION) document.addEventListener(tipo, anima, como);
  window.__toques = {
    quitar: () => {
      for (const tipo of tipos) document.removeEventListener(tipo, oir, como);
      for (const tipo of ['resize', 'scroll']) visualViewport.removeEventListener(tipo, movio);
      for (const tipo of DE_ANIMACION) document.removeEventListener(tipo, anima, como);
    },
    ver: () => ({
      etiqueta,
      instalado,
      empujes: window.__empujes,
      /** Milisegundos desde que la página empezó a cargar hasta que se puso el rastro. */
      edad: Math.round(desde),
      estaba,
      apagado: Boolean(control()?.disabled),
      suClick,
      dicho: Boolean(window.__toques?.dicho),
      antes,
      ahora: estado(),
      cambiosDeVentana,
      alPoner,
      animaciones,
      sucesos,
    }),
  };
  return { previo };
}

/** El control estaba en la página y prendido, y no le llegó su `click`. */
export const perdido = (r) => Boolean(r?.estaba && !r.apagado && !r.suClick);

const avisar = (r) => {
  if (perdido(r) && !r.dicho) decir(`    (el toque en «${r.etiqueta}» no le llegó como click a su control) ${JSON.stringify(r)}`);
};

/** Antes de tocar `{ boton }`, `{ empieza }` o `{ campo }`. Lo que no es de la página (un permiso, la barra) no se anota. */
export async function prepararRastro(telefono, que) {
  const modo = ['boton', 'empieza', 'campo'].find((m) => que?.[m]);
  if (!modo) return;
  avisar((await telefono.mirar(anotarToques, que[modo], modo).catch(() => null))?.previo);
}

export const rastroDelUltimoToque = (telefono) => telefono.mirar(() => window.__toques?.ver() ?? null).catch(() => null);

/** Que no se vuelva a decir: quien llama ya lo dijo. */
export const rastroDicho = (telefono) => telefono.mirar(() => void (window.__toques && (window.__toques.dicho = true))).catch(() => undefined);

export const revisarUltimoToque = async (telefono) => avisar(await rastroDelUltimoToque(telefono));
