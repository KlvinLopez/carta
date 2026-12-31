import { CAMPO_DE_TEXTO } from '../teclado';

// Cuántas cosas detienen la página (hojas y páginas del comensal): se suelta al irse la última, en el orden que sea. Cada una
// con su propio «antes», dos que se cierran en el orden en que se abrieron la dejaban sin desplazamiento.
let detenidas = 0;
// De ellas, cuántas son hojas: `#app` queda `inert` mientras haya una. Una página vive dentro de `#app` y no lo toca.
let hojas = 0;
let antes = { overflow: '', paddingRight: '', y: 0, ruta: '', esHoja: true };
// Si en alguna de las abiertas se enfocó un campo de texto: sólo entonces pudo moverse la página sola.
let seEscribio = false;

function anotarCampo(elemento: EventTarget | null) {
  if (elemento instanceof Element && elemento.matches(CAMPO_DE_TEXTO) && elemento.closest('[role="dialog"], [data-pagina]')) seEscribio = true;
}
const alEnfocarCampo = (evento: FocusEvent) => anotarCampo(evento.target);

/**
 * Detiene la página de atrás (no se desplaza y, bajo una hoja, no se toca) y devuelve cómo soltarla. El desplazamiento se corta
 * en `<html>`: en `body` no hace nada, porque `html` ya fija su `overflow-x` (`base.css`) y entonces el de `body` no llega a la
 * ventana (T-4.107).
 *
 * Aun detenida, iOS desplaza la ventana para enseñar el campo que se enfoca y no la regresa al guardar el teclado: al
 * soltar la última se vuelve a donde estaba al abrir la primera. Sólo si hubo un campo (sin él, lo que se movió la página es
 * querido: la lista que se acorta al filtrar) y la posición sigue siendo de esa pantalla: con una hoja, si la ruta es la misma;
 * con una página del comensal siempre, porque debajo está el menú que no se desmontó (T-4.147).
 */
export function detenerLaPagina({ esHoja }: { esHoja: boolean }): () => void {
  const { documentElement: raiz } = document;
  const app = document.getElementById('app');
  if (detenidas++ === 0) {
    antes = { overflow: raiz.style.overflow, paddingRight: raiz.style.paddingRight, y: window.scrollY, ruta: window.location.pathname, esHoja };
    seEscribio = false;
    document.addEventListener('focusin', alEnfocarCampo, true);
    anotarCampo(document.activeElement); // el `autoFocus` de la hoja ya pasó
    // Donde la barra ocupa sitio (una computadora), al esconderla todo saltaba de lado: se le deja su hueco.
    const barra = raiz.clientWidth > 0 ? window.innerWidth - raiz.clientWidth : 0;
    if (barra > 0) raiz.style.paddingRight = `${barra}px`;
    raiz.style.overflow = 'hidden';
  }
  if (esHoja) {
    hojas += 1;
    app?.setAttribute('inert', '');
  }
  return () => {
    if (esHoja && --hojas === 0) app?.removeAttribute('inert');
    if (--detenidas > 0) return;
    raiz.style.overflow = antes.overflow;
    raiz.style.paddingRight = antes.paddingRight;
    document.removeEventListener('focusin', alEnfocarCampo, true);
    if (seEscribio && (!antes.esHoja || window.location.pathname === antes.ruta) && window.scrollY !== antes.y) {
      window.scrollTo({ top: antes.y, behavior: 'instant' });
    }
  };
}
