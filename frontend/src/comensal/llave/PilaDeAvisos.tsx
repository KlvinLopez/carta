import { useLayoutEffect, useRef, type HTMLAttributes } from 'react';

import { frenarToques } from '../../compartido/componentes/movimiento';
import estilos from './Llave.module.css';

/** Cuánto no responde a un toque lo que acaba de aparecer o de moverse: el dedo iba a lo que había antes ahí. */
export const ESPERA_DEL_AVISO_MS = 600;
/** Hasta dónde llega la salida de la pantalla; la usa `.avisos` para quedar debajo de ella. */
export const BAJO_LA_SALIDA = '--bajo-la-salida';

/** Sin contar transformaciones ni cuánto se ha desplazado: dónde está en su pantalla, no en la ventana. */
function arriba(elemento: HTMLElement): number {
  let y = 0;
  for (let e: Element | null = elemento; e instanceof HTMLElement; e = e.offsetParent) y += e.offsetTop;
  return y;
}

/**
 * Lo que mide la salida (`data-salida`: la flecha del platillo, «Mi mesa») desde el borde de arriba de su pantalla. Se busca sólo
 * en la pantalla de encima, el último `<main>` del documento (el detalle va sobre el menú): la del menú que quedó debajo de un
 * detalle sin salida no se ve, y bajar por ella tapaba su «Volver al menú». `''` si la de encima no tiene.
 */
function hastaDondeLlegaLaSalida(): string {
  const pantallas = document.querySelectorAll<HTMLElement>('main');
  const pantalla = pantallas[pantallas.length - 1];
  const salida = pantalla?.querySelector<HTMLElement>('[data-salida]');
  if (!pantalla || !salida) return '';
  return `${Math.ceil(arriba(salida) + salida.offsetHeight - arriba(pantalla))}px`;
}

/** Los huecos que los avisos acaban de dejar, y en qué documento (en las pruebas, cada una trae el suyo). */
let huecos: { caja: DOMRect; hasta: number; app: Element | null }[] = [];
function noTocarLoDestapado(e: MouseEvent) {
  // Lo que falta, con tope: si el reloj del teléfono retrocede, la pantalla no se queda sin atender.
  huecos = huecos.filter(({ hasta, app }) => {
    const falta = hasta - Date.now();
    return falta > 0 && falta <= ESPERA_DEL_AVISO_MS && app?.isConnected;
  });
  if (huecos.length === 0) return window.removeEventListener('click', noTocarLoDestapado, true);
  if (e.detail === 0 || (e.target instanceof Element && e.target.closest('[data-salida]'))) return;
  const { clientX: x, clientY: y } = e;
  if (!huecos.some(({ caja: c }) => x >= c.left && x <= c.right && y >= c.top && y <= c.bottom)) return;
  e.preventDefault();
  e.stopPropagation();
}
/**
 * Una tarjeta se fue, o la pila cambió de sitio, y donde estaba quedó algo de la pantalla: el segundo toque de un doble toque en
 * «Está bien» pagaba la cuenta de otra persona. Durante un momento no cuenta ningún toque en ese hueco, menos en la salida, que
 * nunca estuvo tapada; con el teclado o un lector sí. Sólo en el hueco: quien abre un platillo con un aviso a la vista toca
 * «Agregar», abajo, y ese toque es suyo. En `window` y fuera de React: al irse la última tarjeta la pila ya no existe.
 */
function dejarHueco(caja: DOMRect | null, app: Element | null) {
  if (!caja) return;
  huecos = [...huecos.filter((h) => h.hasta > Date.now()), { caja, hasta: Date.now() + ESPERA_DEL_AVISO_MS, app }];
  window.addEventListener('click', noTocarLoDestapado, true);
}

/**
 * Los avisos de la mesa: arriba, pero **debajo de la salida** de la pantalla, que nunca tapan (T-4.156). Se mide y no se fija
 * en el CSS porque el encabezado del menú se parte en dos renglones con la letra grande. Una tarjeta que aparece o que sube al quitar
 * otra, o la pila que cambia de sitio, no recibe toques durante un momento; con el teclado o un lector sí. El hueco que
 * deja al irse, al encogerse o al cambiar de sitio, tampoco (`dejarHueco`).
 */
export function PilaDeAvisos({ children, ...resto }: HTMLAttributes<HTMLDivElement>) {
  const caja = useRef<HTMLDivElement>(null);
  const hasta = useRef(0);
  const sitio = useRef<string | null>(null);
  /** Dónde estaba la pila la última vez que se miró: el hueco que deja. */
  const estaba = useRef<DOMRect | null>(null);
  const app = useRef<Element | null>(null);
  const frenar = () => {
    hasta.current = Date.now() + ESPERA_DEL_AVISO_MS;
  };

  const colocar = useRef(() => {
    const salida = hastaDondeLlegaLaSalida();
    const otroSitio = salida !== sitio.current;
    if (otroSitio) {
      sitio.current = salida;
      if (salida) document.documentElement.style.setProperty(BAJO_LA_SALIDA, salida);
      else document.documentElement.style.removeProperty(BAJO_LA_SALIDA);
      frenar();
    }
    const antes = estaba.current;
    estaba.current = caja.current?.getBoundingClientRect() ?? antes;
    if (antes && (otroSitio || estaba.current!.height < antes.height)) dejarHueco(antes, app.current);
  });

  // En cada pintado, antes de que se vea; y con lo que cambie la pantalla sin que esto se vuelva a pintar.
  useLayoutEffect(() => colocar.current());
  useLayoutEffect(() => {
    const medir = () => colocar.current();
    app.current = caja.current!.parentElement;
    frenar();
    const tarjetas = new MutationObserver((cambios) => {
      if (cambios.some((c) => c.addedNodes.length > 0 || c.removedNodes.length > 0)) frenar();
    });
    tarjetas.observe(caja.current!, { childList: true });
    const pantalla = new MutationObserver(medir);
    pantalla.observe(document.body, { childList: true, subtree: true });
    const tamano = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(medir);
    tamano?.observe(document.body);
    tamano?.observe(caja.current!);
    window.addEventListener('resize', medir);
    return () => {
      tarjetas.disconnect();
      pantalla.disconnect();
      tamano?.disconnect();
      window.removeEventListener('resize', medir);
      dejarHueco(estaba.current, app.current);
    };
  }, []);

  return (
    <div {...resto} ref={caja} className={estilos.avisos} onClickCapture={frenarToques(() => Date.now() < hasta.current)}>
      {children}
    </div>
  );
}
