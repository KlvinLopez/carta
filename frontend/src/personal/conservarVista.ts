import { useEffect, useLayoutEffect, useRef } from 'react';

/** Lo que puede quedarse quieto: los bloques marcados de la mesa y las tarjetas de sus comensales. */
const ANCLAS = '[data-ancla], [data-miembro]';

/**
 * Lo que estaba a la vista se queda donde estaba aunque algo aparezca, se vaya o cambie de lugar encima (AC-14.2,
 * T-4.128): un pedido que entra no le mueve a nadie lo que está por tocar. Safari no ancla el desplazamiento solo, así
 * que se hace a mano; donde el navegador ya lo hizo, la diferencia es cero.
 *
 * Se toma el bloque que está bajo el dedo. Sin dedo, primero los que tienen los botones de la mesa y de las personas
 * (ahí se está por tocar) mientras no asomen apenas por abajo, y entre iguales el más cercano a media pantalla: lo que
 * llega se pinta encima de ellos, así que dos pedidos seguidos tampoco los mueven. Uno que cambió de `data-ancla` se movió a
 * propósito (la comanda atendida baja a su lugar) y no se sigue. Con la página hasta arriba y sin más qué desplazar
 * no hay cómo: ahí lo cubre ignorar los toques (`ESPERA_TRAS_MOVERSE_MS`).
 */
export function useConservarVista(): void {
  const dedo = useRef<number | null>(null);
  useEffect(() => {
    const poner = (e: PointerEvent) => (dedo.current = e.clientY);
    const quitar = () => (dedo.current = null);
    document.addEventListener('pointerdown', poner, { capture: true, passive: true });
    document.addEventListener('pointerup', quitar, { capture: true, passive: true });
    document.addEventListener('pointercancel', quitar, { capture: true, passive: true });
    return () => {
      document.removeEventListener('pointerdown', poner, { capture: true });
      document.removeEventListener('pointerup', quitar, { capture: true });
      document.removeEventListener('pointercancel', quitar, { capture: true });
    };
  }, []);

  // Durante el render el documento todavía es el de antes del cambio: aquí se mide, y después de aplicarlo se repone.
  const antes = medir(dedo.current);
  useLayoutEffect(() => {
    const quieto = antes.find((a) => a.nodo.isConnected && a.nodo.getAttribute('data-ancla') === a.marca);
    if (!quieto) return;
    const corrido = quieto.nodo.getBoundingClientRect().top - quieto.arriba;
    if (Math.abs(corrido) >= 1) window.scrollBy(0, corrido);
  });
}

/** Los bloques a la vista, primero el que está más cerca del punto que se mira. */
function medir(dedo: number | null): { nodo: Element; marca: string | null; arriba: number }[] {
  if (typeof document === 'undefined') return [];
  const alto = window.innerHeight;
  const punto = dedo ?? alto / 2;
  const vistos: { nodo: Element; marca: string | null; arriba: number; turno: number; lejos: number }[] = [];
  for (const nodo of document.querySelectorAll(ANCLAS)) {
    const r = nodo.getBoundingClientRect();
    if (r.height <= 0 || r.bottom <= 0 || r.top >= alto) continue;
    const lejos = punto < r.top ? r.top - punto : punto > r.bottom ? punto - r.bottom : 0;
    const marca = nodo.getAttribute('data-ancla');
    // Lo que espera (llamadas, pedidos sin atender) es donde entra lo nuevo: sólo se sigue si no hay otra cosa a la vista.
    const espera = marca === 'llamada' || marca?.endsWith(':pendiente') === true;
    const turno = dedo === null && (espera || r.top > alto * 0.75) ? 1 : 0;
    vistos.push({ nodo, marca, arriba: r.top, turno, lejos });
  }
  return vistos.sort((a, b) => a.turno - b.turno || a.lejos - b.lejos);
}

/**
 * ¿Acaba de moverse algo bajo el dedo? Devuelve si un toque en `donde` se ignora (T-4.128). Cuando **llega** algo que
 * espera (una llamada, un pedido) no atiende nada durante `ms`; cuando algo **se va**, lo que sube tampoco, salvo las
 * comandas, que ya tienen su propia guarda en su botón. Cambiar de mesa o terminar de cargarla no es moverse.
 */
export function useRecienMovido(mesaId: string, esperan: readonly string[] | null, ms: number): (donde: Element) => boolean {
  const previas = useRef<{ mesaId: string; ids: readonly string[] } | null>(null);
  const hasta = useRef({ todo: 0, lasDemas: 0 });
  if (esperan !== null) {
    const antes = previas.current;
    if (antes?.mesaId === mesaId) {
      if (esperan.some((id) => !antes.ids.includes(id))) hasta.current.todo = Date.now() + ms;
      else if (esperan.length < antes.ids.length) hasta.current.lasDemas = Date.now() + ms;
    }
    previas.current = { mesaId, ids: esperan };
  }
  return (donde) => {
    // Lo de arriba (el «← Mesas», el encabezado) no se mueve: sólo cuentan los bloques que sí.
    const bloque = donde.closest('[data-ancla], [data-miembro]');
    if (!bloque) return false;
    const ahora = Date.now();
    return ahora < hasta.current.todo || (ahora < hasta.current.lasDemas && !bloque.getAttribute('data-ancla')?.startsWith('comanda:'));
  };
}
