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

/** Hasta cuándo no cuentan los toques y en qué documento (en las pruebas, cada una trae el suyo). */
let destapado: { hasta: number; app: Element | null } | null = null;
function noTocarLoDestapado(e: MouseEvent) {
  // Lo que falta, con tope: si el reloj del teléfono retrocede, la pantalla no se queda sin atender.
  const falta = destapado === null ? 0 : destapado.hasta - Date.now();
  if (falta <= 0 || falta > ESPERA_DEL_AVISO_MS || !destapado?.app?.isConnected) {
    destapado = null;
    window.removeEventListener('click', noTocarLoDestapado, true);
    return;
  }
  if (e.detail === 0 || (e.target instanceof Element && e.target.closest('[data-salida]'))) return;
  e.preventDefault();
  e.stopPropagation();
}
/**
 * Una tarjeta se fue, o la pila cambió de sitio, y donde estaba quedó algo de la pantalla: el segundo toque de un doble toque en
 * «Está bien» pagaba la cuenta de otra persona. Durante un momento no cuenta ningún toque, menos en la salida, que nunca estuvo
 * tapada; con el teclado o un lector sí. En `window` y fuera de React: al irse la última tarjeta la pila ya no existe.
 */
function frenarLaPantalla(app: Element | null) {
  destapado = { hasta: Date.now() + ESPERA_DEL_AVISO_MS, app };
  window.addEventListener('click', noTocarLoDestapado, true);
}

/**
 * Los avisos de la mesa: arriba, pero **debajo de la salida** de la pantalla, que nunca tapan (T-4.156). Se mide y no se fija
 * en el CSS porque el encabezado del menú se parte en dos renglones con la letra grande. Una tarjeta que aparece o que sube al quitar
 * otra, o la pila que cambia de sitio, no recibe toques durante un momento; con el teclado o un lector sí. Lo que destapa al
 * irse o al encogerse, tampoco (`frenarLaPantalla`).
 */
export function PilaDeAvisos({ children, ...resto }: HTMLAttributes<HTMLDivElement>) {
  const caja = useRef<HTMLDivElement>(null);
  const hasta = useRef(0);
  const sitio = useRef<string | null>(null);
  const alto = useRef(0);
  const app = useRef<Element | null>(null);
  const frenar = () => {
    hasta.current = Date.now() + ESPERA_DEL_AVISO_MS;
  };

  const colocar = useRef(() => {
    const mide = caja.current?.offsetHeight ?? 0;
    if (mide < alto.current) frenarLaPantalla(app.current);
    alto.current = mide;
    const ahora = hastaDondeLlegaLaSalida();
    if (ahora === sitio.current) return;
    if (sitio.current !== null) frenarLaPantalla(app.current);
    sitio.current = ahora;
    if (ahora) document.documentElement.style.setProperty(BAJO_LA_SALIDA, ahora);
    else document.documentElement.style.removeProperty(BAJO_LA_SALIDA);
    frenar();
  });

  // En cada pintado, antes de que se vea; y con lo que cambie la pantalla sin que esto se vuelva a pintar.
  useLayoutEffect(() => colocar.current());
  useLayoutEffect(() => {
    const medir = () => colocar.current();
    app.current = caja.current!.parentElement;
    frenar();
    const tarjetas = new MutationObserver((cambios) => {
      if (cambios.some((c) => c.addedNodes.length > 0 || c.removedNodes.length > 0)) frenar();
      if (cambios.some((c) => c.removedNodes.length > 0)) frenarLaPantalla(app.current);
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
      frenarLaPantalla(app.current);
    };
  }, []);

  return (
    <div {...resto} ref={caja} className={estilos.avisos} onClickCapture={frenarToques(() => Date.now() < hasta.current)}>
      {children}
    </div>
  );
}
