import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { frenarToques } from '../../compartido/componentes';
import { detenerLaPagina } from '../../compartido/componentes/detenerLaPagina';
import { seguirElTeclado } from '../../compartido/teclado';
import { BotonRedondo } from './BotonRedondo';
import { ESPERA_TRAS_CRECER_MS } from './esperas';
import estilos from './Pagina.module.css';

interface DeLaPagina {
  pie: HTMLElement | null;
  frenar: () => void;
  irArriba: () => void;
}
const nada = () => undefined;
const ContextoPagina = createContext<DeLaPagina>({ pie: null, frenar: nada, irArriba: nada });

/**
 * Lo que va abajo de la página, siempre a la vista. Lo pone la pieza a la que le toca, esté donde esté en la página, y sin
 * nadie que lo ponga no hay pie. Con el teclado abierto y poco sitio se desliza con lo demás.
 */
export function PieDePagina({ children }: { children: ReactNode }) {
  const { pie } = useContext(ContextoPagina);
  return pie ? createPortal(children, pie) : null;
}

/**
 * La página no atiende un toque durante un momento después de que `clave` cambió: algo creció o se fue sin que la persona
 * tocara nada, y su dedo iba a otra cosa. Cada pieza dice lo suyo. `undefined` quiere decir «aún sin datos»: el primero que
 * llega no cuenta. Con el teclado o un lector de pantalla sí responde.
 */
export function useSeMueveSola(clave: unknown): void {
  const { frenar } = useContext(ContextoPagina);
  const previa = useRef(clave);
  useLayoutEffect(() => {
    if (Object.is(previa.current, clave)) return;
    if (previa.current !== undefined) frenar();
    previa.current = clave;
  });
}

/** Regresa la página al principio. Con el dedo apretado no se mueve: lo que la persona desliza no se le quita. */
export const useIrArriba = () => useContext(ContextoPagina).irArriba;

export interface PropsPagina {
  /** El `h1`, que nombra la página y recibe el foco al abrirla. */
  titulo: string;
  /** Un renglón debajo del título. */
  bajoElTitulo?: string;
  /** El título (y su renglón) no se ven, pero siguen nombrando la página: cómo va la orden pone los pasos primero. */
  tituloOculto?: boolean;
  /** El título va en el encabezado, entre la flecha y la campana, y no al principio de lo que se desliza. */
  tituloArriba?: boolean;
  /** A dónde lleva la flecha, dicho para el lector de pantalla. */
  volverA: string;
  onVolver: () => void;
  /** Sin ella (quien sólo escaneó) queda su hueco. */
  campana?: ReactNode;
  children: ReactNode;
}

/**
 * Una página del comensal encima del menú, que sigue montado debajo donde estaba (T-4.147). Trae lo que una hoja da y una página
 * no: el foco entra al título, lo de atrás se detiene, el teclado no tapa lo que se escribe (T-4.104) y, recién abierta, un
 * toque que venía de la pantalla de antes no hace nada. No se cierra con Escape ni tocando fuera: con la flecha o con «atrás».
 *
 * El encabezado no se desliza ni se encima: así los avisos de la mesa se colocan debajo de él (`llave/PilaDeAvisos.tsx`) y lo
 * que se desliza nunca queda detrás de un botón.
 */
export function Pagina({ titulo, bajoElTitulo, tituloArriba = false, tituloOculto = false, volverA, onVolver, campana, children }: PropsPagina) {
  const idTitulo = useId();
  const refCapa = useRef<HTMLDivElement>(null);
  const refHoja = useRef<HTMLElement>(null);
  const refContenido = useRef<HTMLDivElement>(null);
  const refTitulo = useRef<HTMLHeadingElement>(null);
  const [pie, setPie] = useState<HTMLElement | null>(null);

  /** Hasta cuándo no cuenta un toque: en toda la página, recién abierta; fuera del encabezado, que no se mueve, en lo demás. */
  const recienAbierta = useRef(Date.now() + ESPERA_TRAS_CRECER_MS);
  const recienMovida = useRef(0);
  const conDedo = useRef(false);
  const deLaPagina = useMemo(
    () => ({
      pie,
      frenar: () => {
        recienMovida.current = Date.now() + ESPERA_TRAS_CRECER_MS;
      },
      irArriba: () => {
        if (conDedo.current) return;
        // Se desliza el contenido o, con muy poco a la vista, la página entera (`teclado.ts`).
        for (const caja of [refContenido.current, refHoja.current]) if (caja) caja.scrollTop = 0;
      },
    }),
    [pie],
  );
  const alTocar = (e: MouseEvent<HTMLElement>) => {
    const donde = e.target as Element;
    if (!e.currentTarget.contains(donde)) return; // una hoja que abrió una pieza: React la ve dentro, y está encima
    const enElEncabezado = donde.closest('[data-salida]') !== null;
    frenarToques(() => Date.now() < (enElEncabezado ? recienAbierta.current : Math.max(recienAbierta.current, recienMovida.current)))(e);
  };
  useEffect(() => {
    const anotar = (e: TouchEvent) => {
      conDedo.current = e.touches.length > 0;
    };
    const tipos = ['touchstart', 'touchend', 'touchcancel'] as const;
    const como = { capture: true, passive: true };
    for (const tipo of tipos) document.addEventListener(tipo, anotar, como);
    return () => {
      for (const tipo of tipos) document.removeEventListener(tipo, anotar, como);
    };
  }, []);

  useEffect(() => detenerLaPagina({ esHoja: false }), []);
  // Los efectos de las piezas corren antes: si una ya puso el foco en lo suyo (una nota, quién cerró la cuenta), ahí se queda.
  useEffect(() => {
    if (!refCapa.current!.contains(document.activeElement)) refTitulo.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => seguirElTeclado(refCapa.current!, refHoja.current!, refContenido.current!), []);

  const encabezado = (
    <h1 id={idTitulo} ref={refTitulo} tabIndex={-1} className={tituloArriba ? estilos.tituloArriba : estilos.titulo}>
      {titulo}
    </h1>
  );
  return (
    <ContextoPagina.Provider value={deLaPagina}>
      <div ref={refCapa} className={estilos.capa} onClickCapture={alTocar}>
        <main ref={refHoja} className={estilos.pagina} data-pagina="" tabIndex={-1} aria-labelledby={idTitulo}>
          <header className={estilos.encabezado} data-salida="">
            <BotonRedondo dibujo="atras" nombre={volverA} onClick={onVolver} />
            {tituloArriba && encabezado}
            {campana ?? <span className={estilos.sinCampana} aria-hidden="true" />}
          </header>
          <div ref={refContenido} className={estilos.contenido}>
            {!tituloArriba && (
              <div className={tituloOculto ? estilos.titularOculto : estilos.titular}>
                {encabezado}
                {bajoElTitulo && <p className={estilos.bajoElTitulo}>{bajoElTitulo}</p>}
              </div>
            )}
            {children}
          </div>
          <div ref={setPie} className={estilos.pie} data-pie="" />
        </main>
      </div>
    </ContextoPagina.Provider>
  );
}
