import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

/** Lo que puede quedarse quieto: los bloques marcados de la mesa y las tarjetas de sus comensales. */
const ANCLAS = '[data-ancla], [data-miembro]';
/** El encabezado de la pantalla: no se sigue al desplazar, pero si la franja lo empuja un toque que iba ahí ya no cae donde iba. */
const BAJO_LA_FRANJA = '[data-bajo-franja]';
/** Lo que no se mueve con la página: las hojas (van en un portal) y la barra fija del panel. */
const FIJO = '[data-hoja], nav[aria-label="Secciones del panel"]';

/** Un toque de dedo o de ratón apunta a un lugar; el clic del teclado o de un lector de pantalla llega con `detail` en 0. */
export const apunta = (e: { detail: number }) => e.detail !== 0;

/** Lo que va antes que la franja en el documento (el selector del panel) queda arriba de ella: nada lo empuja. */
const arribaDeLaFranja = (donde: Element) => {
  const franja = document.querySelector('[data-envoltura-franja]');
  return franja !== null && Boolean(franja.compareDocumentPosition(donde) & Node.DOCUMENT_POSITION_PRECEDING);
};

/** En la captura del documento: antes que cualquier botón o enlace de la página. Las hojas y la barra fija no se frenan. */
function useFrenarToques(frenado: (e: MouseEvent) => boolean): void {
  const ultimo = useRef(frenado);
  ultimo.current = frenado;
  useEffect(() => {
    const frenar = (e: MouseEvent) => {
      if (!apunta(e) || (e.target as Element).closest(FIJO) || !ultimo.current(e)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    document.addEventListener('click', frenar, true);
    return () => document.removeEventListener('click', frenar, true);
  }, []);
}

/**
 * Donde estaba la franja no se toca durante `ms` desde que se toca, se va o se encoge: el toque que iba a ella (el segundo
 * de dos seguidos, o uno que ya venía) caería en lo que tapaba, aunque nada se haya corrido y aunque la pantalla sea
 * otra. Sólo ese rectángulo. Devuelve cómo anotarlo al tocarla.
 */
export function useNoTocarDondeEstaba(franja: RefObject<Element | null>, ms: number): () => void {
  const huecos = useRef<{ caja: DOMRect; hasta: number }[]>([]);
  const anotar = useCallback(
    (caja: DOMRect) => {
      if (caja.height > 0) huecos.current = [...huecos.current.filter((h) => h.hasta > Date.now()), { caja, hasta: Date.now() + ms }];
    },
    [ms],
  );
  // Durante el render la franja todavía es la de antes del cambio.
  const antes = franja.current?.getBoundingClientRect();
  useLayoutEffect(() => {
    if (antes && (franja.current?.getBoundingClientRect().height ?? 0) < antes.height) anotar(antes);
  });
  useFrenarToques((e) =>
    huecos.current.some(({ caja, hasta }) => Date.now() < hasta && e.clientX >= caja.left && e.clientX <= caja.right && e.clientY >= caja.top && e.clientY <= caja.bottom),
  );
  return useCallback(() => {
    if (franja.current) anotar(franja.current.getBoundingClientRect());
  }, [franja, anotar]);
}

/**
 * Lo que estaba a la vista se queda donde estaba aunque algo aparezca, se vaya o cambie de lugar encima (AC-14.2,
 * T-4.128): un pedido que entra no le mueve a nadie lo que está por tocar. Safari no ancla el desplazamiento solo, así
 * que se hace a mano; donde el navegador ya lo hizo, la diferencia es cero.
 *
 * Se toma el bloque que está bajo el dedo. Sin dedo, primero los que tienen los botones de la mesa y de las personas
 * (ahí se está por tocar) mientras no asomen apenas por abajo, y entre iguales el más cercano a media pantalla: lo que
 * llega se pinta encima de ellos, así que dos pedidos seguidos tampoco los mueven. Uno que cambió de `data-ancla` se movió a
 * propósito (la comanda atendida baja a su lugar) y no se sigue.
 *
 * Con la página hasta arriba, o que cabe entera, no hay qué desplazar: si **la franja** (o el aviso de la red,
 * `data-empuja`) aparece, se va o cambia de alto y después de intentarlo el bloque o el encabezado siguen corridos,
 * **nada de la página atiende un toque** durante `ms`.
 * Lo que se mueve por el detalle de la mesa lo cubre `useRecienMovido`: aquí no, o la acción propia apagaría la página.
 *
 * `pantalla` dice qué se está viendo: la franja que entra junto con una pantalla nueva no movió nada a nadie.
 */
export function useConservarVista(ms: number, pantalla: string): void {
  const dedo = useRef<number | null>(null);
  const quietoHasta = useRef(0);
  useFrenarToques((e) => Date.now() < quietoHasta.current && !arribaDeLaFranja(e.target as Element));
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
  const encabezado = typeof document === 'undefined' ? null : document.querySelector(BAJO_LA_FRANJA);
  const encabezadoEn = encabezado?.getBoundingClientRect().top ?? 0;
  const empujeAntes = altoDeLoQueEmpuja();
  const pintada = useRef<string | null>(null);
  /**
   * Safari desplaza píxeles enteros y corta la fracción: tres pedidos seguidos corrían 2.7 px el botón que se iba a tocar.
   * Se pide entero, y lo que falte (medio píxel como mucho) se suma a la siguiente: si no, se acumularía siempre al mismo lado.
   */
  const resto = useRef(0);
  useLayoutEffect(() => {
    const otraPantalla = pintada.current !== pantalla;
    pintada.current = pantalla;
    const quieto = antes.find((a) => a.nodo.isConnected && a.nodo.getAttribute('data-ancla') === a.marca);
    const corrido = () => (quieto ? quieto.nodo.getBoundingClientRect().top - quieto.arriba : 0);
    const falta = quieto ? Math.round(corrido() + resto.current) : 0;
    if (falta !== 0) window.scrollBy(0, falta);
    const quedo = corrido() + resto.current;
    // Más de medio píxel no es un resto: la página no podía desplazarse, y ese hueco no se repone después de golpe.
    resto.current = Math.abs(quedo) <= 0.5 ? quedo : 0;
    if (otraPantalla || altoDeLoQueEmpuja() === empujeAntes) return;
    // El encabezado es lo que se mira en una pantalla sin bloques que seguir («Turno»).
    const subio = encabezado?.isConnected ? encabezado.getBoundingClientRect().top - encabezadoEn : 0;
    if (Math.abs(corrido()) >= 1 || Math.abs(subio) >= 1) quietoHasta.current = Date.now() + ms;
  });
}

/** El alto de la franja y del aviso de la red, contando uno por cada uno: aparecer o irse también es cambiar. */
const altoDeLoQueEmpuja = () =>
  typeof document === 'undefined' ? 0 : [...document.querySelectorAll('[data-franja], [data-empuja]')].reduce((total, n) => total + 1 + n.getBoundingClientRect().height, 0);

/** Los bloques a la vista, primero el que está más cerca del punto que se mira. */
function medir(dedo: number | null): { nodo: Element; marca: string | null; arriba: number }[] {
  if (typeof document === 'undefined') return [];
  const alto = window.innerHeight;
  const punto = dedo ?? alto / 2;
  const vistos: { nodo: Element; marca: string | null; arriba: number; turno: number; lejos: number }[] = [];
  for (const nodo of document.querySelectorAll(ANCLAS)) {
    if (nodo.closest(FIJO)) continue;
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
 * espera (una llamada, un pedido) no atiende nada durante `ms`; cuando algo **se va**, lo que sube tampoco, salvo la
 * comanda que se acaba de atender, que ya tiene su propia guarda en su botón. Las demás no: la siguiente queda justo
 * bajo el dedo. Cambiar de mesa o terminar de cargarla no es moverse.
 */
export function useRecienMovido(mesaId: string, esperan: readonly string[] | null, ms: number): (donde: Element) => boolean {
  const previas = useRef<{ mesaId: string; ids: readonly string[] } | null>(null);
  const hasta = useRef({ todo: 0, lasDemas: 0, idos: [] as readonly string[] });
  if (esperan !== null) {
    const antes = previas.current;
    if (antes?.mesaId === mesaId) {
      if (esperan.some((id) => !antes.ids.includes(id))) hasta.current.todo = Date.now() + ms;
      else if (esperan.length < antes.ids.length) {
        hasta.current.lasDemas = Date.now() + ms;
        hasta.current.idos = antes.ids.filter((id) => !esperan.includes(id));
      }
    }
    previas.current = { mesaId, ids: esperan };
  }
  return (donde) => {
    // Aquí sólo los bloques de la mesa; si lo de arriba cambió de lugar lo dice `useConservarVista`.
    const bloque = donde.closest('[data-ancla], [data-miembro]');
    if (!bloque) return false;
    const ahora = Date.now();
    const marca = bloque.getAttribute('data-ancla');
    return ahora < hasta.current.todo || (ahora < hasta.current.lasDemas && !hasta.current.idos.some((id) => marca?.startsWith(`comanda:${id}:`)));
  };
}
