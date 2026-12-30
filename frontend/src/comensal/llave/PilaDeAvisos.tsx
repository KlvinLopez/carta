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
 * Lo que mide la salida desde el borde de arriba de su pantalla. La salida (`data-salida`: la flecha del platillo, «Mi mesa»)
 * es la última del documento: el detalle va encima del menú. `''` si esta pantalla no tiene.
 */
function hastaDondeLlegaLaSalida(): string {
  const salidas = document.querySelectorAll<HTMLElement>('[data-salida]');
  const salida = salidas[salidas.length - 1];
  const pantalla = salida?.closest('main');
  if (!salida || !pantalla) return '';
  return `${Math.ceil(arriba(salida) + salida.offsetHeight - arriba(pantalla))}px`;
}

/**
 * Los avisos de la mesa: arriba, pero **debajo de la salida** de la pantalla, que nunca tapan (T-4.156). Se mide y no se fija
 * en el CSS porque el encabezado del menú se parte en dos renglones con la letra grande. Una tarjeta que aparece, o la pila que
 * cambia de sitio, no recibe toques durante un momento; con el teclado o un lector sí.
 */
export function PilaDeAvisos({ children, ...resto }: HTMLAttributes<HTMLDivElement>) {
  const caja = useRef<HTMLDivElement>(null);
  const hasta = useRef(0);
  const sitio = useRef<string | null>(null);
  const frenar = () => {
    hasta.current = Date.now() + ESPERA_DEL_AVISO_MS;
  };

  const colocar = useRef(() => {
    const ahora = hastaDondeLlegaLaSalida();
    if (ahora === sitio.current) return;
    sitio.current = ahora;
    if (ahora) document.documentElement.style.setProperty(BAJO_LA_SALIDA, ahora);
    else document.documentElement.style.removeProperty(BAJO_LA_SALIDA);
    frenar();
  });

  // En cada pintado, antes de que se vea; y con lo que cambie la pantalla sin que esto se vuelva a pintar.
  useLayoutEffect(() => colocar.current());
  useLayoutEffect(() => {
    const medir = () => colocar.current();
    frenar();
    const tarjetas = new MutationObserver((cambios) => {
      if (cambios.some((c) => c.addedNodes.length > 0)) frenar();
    });
    tarjetas.observe(caja.current!, { childList: true });
    const pantalla = new MutationObserver(medir);
    pantalla.observe(document.body, { childList: true, subtree: true });
    const tamano = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(medir);
    tamano?.observe(document.body);
    window.addEventListener('resize', medir);
    return () => {
      tarjetas.disconnect();
      pantalla.disconnect();
      tamano?.disconnect();
      window.removeEventListener('resize', medir);
    };
  }, []);

  return (
    <div {...resto} ref={caja} className={estilos.avisos} onClickCapture={frenarToques(() => Date.now() < hasta.current)}>
      {children}
    </div>
  );
}
