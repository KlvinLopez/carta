import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { seguirElTeclado } from '../teclado';
import estilos from './HojaInferior.module.css';

export interface PropsHojaInferior {
  abierta: boolean;
  onCerrar: () => void;
  titulo?: string;
  descripcion?: string;
  children: ReactNode;
  /** Etiqueta accesible del botón de cierre. */
  etiquetaCerrar?: string;
  /**
   * Para un título con un nombre escrito por alguien: a lo más 3 líneas a la vista (el lector lo oye entero), o a 320 px
   * no queda sitio para el contenido. Quien lo use repite el nombre completo dentro.
   */
  tituloRecortado?: boolean;
}

const SELECTOR_ENFOCABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// Cuántas hojas hay abiertas: la página se suelta al cerrarse la última, en el orden que sea. Cada una con su propio
// «antes», dos que se cierran en el orden en que se abrieron la dejaban sin desplazamiento.
let hojasAbiertas = 0;
let desplazamientoPrevio = '';

/**
 * Detiene la página de atrás y devuelve cómo soltarla. Va en `<html>`: en `body` no hace nada, porque `html` ya fija su
 * `overflow-x` (`base.css`) y entonces el de `body` no llega a la ventana (T-4.107).
 */
function detenerLaPagina(): () => void {
  const raiz = document.documentElement;
  if (hojasAbiertas++ === 0) {
    desplazamientoPrevio = raiz.style.overflow;
    raiz.style.overflow = 'hidden';
  }
  return () => {
    if (--hojasAbiertas === 0) raiz.style.overflow = desplazamientoPrevio;
  };
}

/**
 * Hoja inferior estilo iOS 17: acciones y detalles suben desde abajo; nunca modales centrados.
 * Migrada del patrón `sheet-up` + `Grip` del prototipo (prototipo/js/comensal-flow.jsx, shared.jsx).
 *
 * Foco: al abrir toma el foco (sólo si no está ya dentro), el resto de la página queda `inert`
 * y Tab circula dentro de la hoja; al cerrar el foco vuelve al elemento que la abrió.
 * Se cierra con el fondo, con Escape o con el botón; detiene el desplazamiento de la página.
 * Con el teclado del teléfono abierto descansa sobre él (`compartido/teclado.ts`): ningún uso tiene que hacer nada.
 */
export function HojaInferior({
  abierta,
  onCerrar,
  titulo,
  descripcion,
  children,
  etiquetaCerrar = 'Cerrar',
  tituloRecortado = false,
}: PropsHojaInferior) {
  const idTitulo = useId();
  const idDescripcion = useId();
  const refHoja = useRef<HTMLDivElement>(null);
  const refCapa = useRef<HTMLDivElement>(null);
  const refContenido = useRef<HTMLDivElement>(null);
  // Siempre la última `onCerrar`, sin reejecutar el efecto cuando el padre pasa una lambda nueva.
  const refOnCerrar = useRef(onCerrar);
  refOnCerrar.current = onCerrar;

  useEffect(() => {
    if (!abierta) return;
    const disparador = document.activeElement as HTMLElement | null;
    const raiz = document.getElementById('app');
    const soltarLaPagina = detenerLaPagina();
    raiz?.setAttribute('inert', '');

    const alTeclear = (evento: globalThis.KeyboardEvent) => {
      if (evento.key === 'Escape') refOnCerrar.current();
    };
    document.addEventListener('keydown', alTeclear);

    const hoja = refHoja.current;
    if (hoja && !hoja.contains(document.activeElement)) hoja.focus();

    return () => {
      soltarLaPagina();
      raiz?.removeAttribute('inert');
      document.removeEventListener('keydown', alTeclear);
      if (disparador && disparador.isConnected && typeof disparador.focus === 'function') {
        disparador.focus();
      }
    };
  }, [abierta]);

  // Con el teclado del teléfono abierto la hoja se queda en lo que se ve (T-4.104). Después del efecto del foco.
  useEffect(() => {
    if (!abierta) return;
    return seguirElTeclado(refCapa.current!, refHoja.current!, refContenido.current!);
  }, [abierta]);

  // Tab circula dentro de la hoja (respaldo de `inert` para navegadores que no lo conocen).
  const alTeclearEnHoja = (evento: KeyboardEvent<HTMLDivElement>) => {
    if (evento.key !== 'Tab' || !refHoja.current) return;
    const hoja = refHoja.current;
    // Lo de dentro de un `[hidden]` sigue montado pero no se ve ni se enfoca: no cuenta para dar la vuelta.
    const enfocables = Array.from(hoja.querySelectorAll<HTMLElement>(SELECTOR_ENFOCABLE)).filter((el) => !el.closest('[hidden]'));
    if (enfocables.length === 0) {
      evento.preventDefault();
      return;
    }
    const primero = enfocables[0]!;
    const ultimo = enfocables[enfocables.length - 1]!;
    const activo = document.activeElement;
    if (evento.shiftKey && (activo === primero || activo === hoja)) {
      evento.preventDefault();
      ultimo.focus();
    } else if (!evento.shiftKey && activo === ultimo) {
      evento.preventDefault();
      primero.focus();
    }
  };

  if (!abierta) return null;

  return createPortal(
    <div ref={refCapa} className={estilos.capa}>
      <div className={estilos.fondo} onClick={() => refOnCerrar.current()} data-testid="fondo-hoja" />
      <div
        ref={refHoja}
        className={estilos.hoja}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titulo ? idTitulo : undefined}
        aria-describedby={descripcion ? idDescripcion : undefined}
        tabIndex={-1}
        onKeyDown={alTeclearEnHoja}
      >
        <div className={estilos.asa} aria-hidden="true" />
        {(titulo || descripcion) && (
          <header className={estilos.encabezado}>
            <div>
              {titulo && (
                <h2 id={idTitulo} className={tituloRecortado ? `${estilos.titulo} ${estilos.recortado}` : estilos.titulo}>
                  {titulo}
                </h2>
              )}
              {descripcion && (
                <p id={idDescripcion} className={estilos.descripcion}>
                  {descripcion}
                </p>
              )}
            </div>
            <button
              type="button"
              className={estilos.cerrar}
              onClick={() => refOnCerrar.current()}
              aria-label={etiquetaCerrar}
            >
              <span aria-hidden="true">×</span>
            </button>
          </header>
        )}
        <div ref={refContenido} className={estilos.contenido}>
          {children}
        </div>
      </div>
    </div>,
    document.body,
  );
}
