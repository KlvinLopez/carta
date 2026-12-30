/**
 * El teclado del teléfono no tapa lo que se escribe en una hoja (T-4.104). Safari de iOS, y Chrome de Android desde la
 * 108, no encogen la página al abrirlo, sólo el área visible (`window.visualViewport`): una hoja pegada al fondo queda
 * debajo. Aquí, y sólo aquí, se mide y se le dice a la hoja con `data-teclado` y dos propiedades CSS; lo demás lo hace
 * `HojaInferior.module.css` o, en una página del comensal, `Pagina.module.css` (T-4.147). Sin teclado no se escribe nada.
 */

/** Lo que falta por verse tiene que pasar de esto para ser un teclado: por debajo, redondeos y desfases [supuesto]. */
export const MINIMO_DEL_TECLADO_PX = 32;
/** Con menos de esto a la vista (un teléfono girado) se desplaza la hoja entera, con su encabezado [supuesto]. */
export const ALTO_BAJO_PX = 300;
/** Lo mismo si bajo el encabezado queda menos que esto (letra grande, título largo) [supuesto]. */
export const CONTENIDO_MINIMO_PX = 200;
/** El aire alrededor del campo: el anillo de las casillas mide 3 px y no se corta. */
const AIRE_PX = 8;

/** Lo que abre un teclado. Una casilla, un interruptor o un botón no. */
export const CAMPO_DE_TEXTO =
  'textarea, [contenteditable="true"], input:not([type="button"], [type="submit"], [type="reset"], [type="checkbox"], [type="radio"], [type="range"], [type="file"], [type="color"], [type="image"])';

/** De dónde a dónde van las piezas, con su aire. */
function franja(piezas: Element[]) {
  const medidas = piezas.map((pieza) => pieza.getBoundingClientRect());
  return { arriba: Math.min(...medidas.map((m) => m.top)) - AIRE_PX, abajo: Math.max(...medidas.map((m) => m.bottom)) + AIRE_PX };
}

/**
 * Deja el campo a la vista dentro de `caja`, con su etiqueta y con lo marcado `data-junto-al-campo` (el botón que se toca
 * después de escribir), moviendo lo menos posible. Si no cabe todo, cede la etiqueta y, después, manda el campo sobre el
 * botón. No usa `scrollIntoView`, que puede desplazar más que esa caja. «Mi mesa» sí lo usa para sus avisos: lo que
 * llegara a mover en la ventana, con un campo de por medio, lo regresa `detenerLaPagina` al cerrar (T-4.107).
 */
function dejarALaVista(campo: HTMLElement, caja: HTMLElement) {
  const juntos = [campo, ...caja.querySelectorAll('[data-junto-al-campo]')];
  const visible = caja.getBoundingClientRect();
  let { arriba, abajo } = franja([...juntos, ...((campo as HTMLInputElement).labels ?? [])]);
  if (abajo - arriba > visible.height) ({ arriba, abajo } = franja(juntos));
  const falta = Math.max(0, abajo - visible.bottom);
  caja.scrollTop += Math.min(falta, arriba - visible.top);
}

/**
 * Sigue al teclado mientras la hoja está abierta. Devuelve con qué soltarlo: no queda oyente ni temporizador.
 *
 * - **Empieza** sólo con un campo de texto de la hoja enfocado; después sigue a `visualViewport` hasta que todo se vuelve a
 *   ver, así que perder el foco no mueve nada por sí solo.
 * - **Con zoom** (`scale` ≠ 1) no se recoloca: lo que encoge el área visible no es el teclado.
 * - **Con el dedo o el ratón apretado** no se mueve nada: al tocar un botón el campo pierde el foco y el teclado baja
 *   entre el `mousedown` y el `click`; si la hoja bajara ahí, el toque se perdería. Se suelta después del `click`.
 */
export function seguirElTeclado(capa: HTMLElement, hoja: HTMLElement, contenido: HTMLElement): () => void {
  const vista = window.visualViewport;
  if (!vista) return () => undefined;

  let apretado = false;
  let suelta: number | undefined;
  // Con qué alto y para qué campo se desplazó por última vez: sólo se vuelve a desplazar si cambia uno o si el campo
  // toma el foco otra vez, o se pelearía con quien desplaza la hoja a mano mientras `visualViewport` avisa que se movió.
  let altoVisto = 0;
  let campoVisto: HTMLElement | null = null;

  const campoConFoco = () => {
    const activo = document.activeElement;
    return activo instanceof HTMLElement && hoja.contains(activo) && activo.matches(CAMPO_DE_TEXTO) ? activo : null;
  };

  const quitar = () => {
    delete capa.dataset.teclado;
    capa.style.removeProperty('--alto-visible');
    capa.style.removeProperty('--tapado-abajo');
    altoVisto = 0;
    campoVisto = null;
  };

  const ajustar = () => {
    if (apretado || Math.abs(vista.scale - 1) > 0.01) return;
    const campo = campoConFoco();
    if (!campo && capa.dataset.teclado === undefined) return;
    // La capa es `fixed` de arriba abajo: su alto es el de la página, lo que el teclado no encoge.
    const alto = capa.clientHeight;
    if (alto - vista.height < MINIMO_DEL_TECLADO_PX) return quitar();
    capa.style.setProperty('--alto-visible', `${vista.height}px`);
    // En iOS el área visible puede además estar desplazada hacia abajo (`offsetTop`).
    capa.style.setProperty('--tapado-abajo', `${Math.max(0, alto - vista.offsetTop - vista.height)}px`);
    // Lo que hay encima del contenido (asa y encabezado) y su pie, si es una página con uno, miden lo mismo en los dos modos,
    // así que no oscila.
    const pie = hoja.querySelector<HTMLElement>(':scope > [data-pie]')?.offsetHeight ?? 0;
    capa.dataset.teclado ??= 'abierto';
    capa.dataset.teclado = vista.height < ALTO_BAJO_PX || vista.height - contenido.offsetTop - pie < CONTENIDO_MINIMO_PX ? 'bajo' : 'abierto';
    if (campo && (campo !== campoVisto || vista.height !== altoVisto)) {
      campoVisto = campo;
      altoVisto = vista.height;
      dejarALaVista(campo, capa.dataset.teclado === 'bajo' ? hoja : contenido);
    }
  };

  // Al volver al campo puede haber algo nuevo entre él y su botón (la frase de error) sin que el área visible cambie.
  const alEnfocar = () => {
    campoVisto = null;
    ajustar();
  };

  const apretar = () => {
    window.clearTimeout(suelta);
    apretado = true;
  };
  // El `click` sale en la misma tarea que el `mouseup`: un temporizador de 0 ms ya va después.
  const soltar = () => {
    if (!apretado) return;
    window.clearTimeout(suelta);
    suelta = window.setTimeout(() => {
      apretado = false;
      ajustar();
    }, 0);
  };
  const SUELTAN = ['mouseup', 'pointercancel', 'dragend'] as const;

  vista.addEventListener('resize', ajustar);
  vista.addEventListener('scroll', ajustar);
  hoja.addEventListener('focusin', alEnfocar);
  capa.addEventListener('mousedown', apretar, true);
  for (const evento of SUELTAN) document.addEventListener(evento, soltar, true);
  ajustar(); // la hoja puede abrirse con su campo ya enfocado (`autoFocus`)

  return () => {
    window.clearTimeout(suelta);
    vista.removeEventListener('resize', ajustar);
    vista.removeEventListener('scroll', ajustar);
    hoja.removeEventListener('focusin', alEnfocar);
    capa.removeEventListener('mousedown', apretar, true);
    for (const evento of SUELTAN) document.removeEventListener(evento, soltar, true);
    quitar();
  };
}
