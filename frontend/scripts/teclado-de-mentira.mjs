/**
 * El teclado del teléfono, de mentira (corre en la página antes que la app). Sube un momento después de que un campo de
 * texto tome el foco y baja **en el acto** al perderlo: el peor caso, porque ocurre dentro del `mousedown` de un toque.
 */
export function tecladoDeMentira({ tapa, desplazada }) {
  const vista = new EventTarget();
  let arriba = false;
  Object.defineProperties(vista, {
    height: { get: () => (arriba ? window.innerHeight - tapa : window.innerHeight) },
    offsetTop: { get: () => (arriba ? desplazada : 0) },
    scale: { get: () => 1 },
  });
  Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => vista });
  const esDeTexto = (e) => e instanceof HTMLTextAreaElement || (e instanceof HTMLInputElement && e.type === 'text');
  const poner = (nuevo) => {
    if (arriba === nuevo) return;
    arriba = nuevo;
    vista.dispatchEvent(new Event('resize'));
  };
  window.__teclado = { bajadoAntesDelClick: null, arriba: () => arriba };
  document.addEventListener('focusin', (e) => void (esDeTexto(e.target) && setTimeout(() => poner(esDeTexto(document.activeElement)), 30)), true);
  document.addEventListener('focusout', (e) => void (esDeTexto(e.target) && poner(false)), true);
  window.addEventListener('click', () => void (window.__teclado.bajadoAntesDelClick = !arriba), true);
}
