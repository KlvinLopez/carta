import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';

import { Boton } from '../../compartido/componentes';
import { TextoLegal } from '../../compartido/textos/TextoLegal';
import type { Restaurante } from '../armazon/RestauranteActivo';
import c from '../gestion/Gestion.module.css';
import { EN_REVISION } from './AvisoDelDueno';
import type { AvisoDeTextos } from './servicioAvisos';
import estilos from './Textos.module.css';
import { useAvisosLegales, type Dicho } from './useAvisosLegales';
import { useSinMoverLoDeAbajo } from './useSinMoverLoDeAbajo';

/** Cómo se llama cada aviso para quien usa un lector de pantalla, y su enlace al texto del que habla. */
const ROTULOS: Record<AvisoDeTextos['tipo'], { nombre: string; enlace: string }> = {
  falta_aceptar: { nombre: 'Términos por aceptar', enlace: 'Leer los términos' },
  nuevos_piden_aceptarse: { nombre: 'Términos nuevos por aceptar', enlace: 'Leer los términos nuevos' },
  antes_de_que_cambien: { nombre: 'Los términos van a cambiar', enlace: 'Leer los términos nuevos' },
  cambia_un_proveedor: { nombre: 'Va a cambiar un servicio', enlace: 'Leer el aviso nuevo' },
  cambio_un_proveedor: { nombre: 'Cambió un servicio', enlace: 'Leer el aviso nuevo' },
  uso_nuevo: { nombre: 'Un uso nuevo de tus datos', enlace: 'Leer el aviso nuevo' },
};

const LO_DICHO: Record<Exclude<Dicho['tipo'], 'rechazada'>, string> = {
  aceptado: 'Listo: los términos ya constan como aceptados.',
  sin_saber: 'No sabemos si tu aceptación quedó guardada. Lo estamos revisando.',
  no_consta: 'Tu aceptación todavía no consta. Toca «Acepto» otra vez.',
};

/** En otra pestaña, para no perder lo que se estaba haciendo. */
function Enlace({ a, children }: { a: string; children: string }) {
  return (
    <a className={estilos.enlace} href={a} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

/**
 * La franja del panel (AC-49.19, .24 a .27; ADR-027 §7), el único sitio que le dice al dueño algo de los textos legales. Va
 * en el flujo: no tapa ni detiene nada. Si hay dos cosas que decir, dice las dos. La de aceptar no se puede cerrar; las
 * demás se van con «Entendido» y el aparato lo recuerda.
 */
export function FranjaLegal({ restaurante, alCambiar }: { restaurante: Restaurante; alCambiar: (restaurante: Restaurante) => void }) {
  const { avisos, enRevision, dicho, aceptando, entendido, aceptar, olvidarLoDicho } = useAvisosLegales(restaurante, alCambiar);
  const { pathname } = useLocation();
  const caja = useRef<HTMLDivElement>(null);
  const estado = useRef<HTMLParagraphElement>(null);
  const tocada = useRef(false);
  const aviso = dicho === null ? '' : dicho.tipo === 'rechazada' ? dicho.texto : LO_DICHO[dicho.tipo];
  const clave = [...avisos.map((a) => a.clave), aviso].join('|');
  useSinMoverLoDeAbajo(caja, clave);

  // «Ya constan» se dice una vez: se va al cambiar de sección.
  const seccion = useRef(pathname);
  useEffect(() => {
    if (seccion.current === pathname) return;
    seccion.current = pathname;
    if (dicho?.tipo === 'aceptado') olvidarLoDicho();
  }, [pathname, dicho, olvidarLoDicho]);

  // El botón que se tocó ya no está: el teclado y el lector siguen en lo que quedó, no al principio de la página.
  useLayoutEffect(() => {
    if (!tocada.current || aceptando) return;
    tocada.current = false;
    if (document.activeElement !== document.body) return;
    const titulo = caja.current?.parentElement?.querySelector<HTMLElement>('h1');
    const destino = aviso ? estado.current : (caja.current?.querySelector('section') ?? titulo);
    if (destino === titulo) titulo?.setAttribute('tabindex', '-1');
    destino?.focus({ preventScroll: true });
  }, [clave, aceptando]);

  return (
    <div ref={caja} className={`${estilos.franja} ${clave === '' ? estilos.vacia : ''}`} data-franja-legal>
      <p ref={estado} role="status" tabIndex={-1} className={`${estilos.dicho} ${dicho === null ? '' : dicho.tipo === 'aceptado' ? estilos.exito : c.aviso}`}>
        {aviso}
      </p>
      {avisos.map((a) => (
        <section key={a.clave} className={c.seccion} aria-label={ROTULOS[a.tipo].nombre} tabIndex={-1}>
          {enRevision && <p className={estilos.enRevision}>{EN_REVISION}</p>}
          <TextoLegal bloques={a.bloques} nivel={2} />
          {(a.pagina || a.pagina_aceptada) && (
            <div className={estilos.paginas}>
              {a.pagina && <Enlace a={a.pagina}>{ROTULOS[a.tipo].enlace}</Enlace>}
              {a.pagina_aceptada && <Enlace a={a.pagina_aceptada}>Leer los que ya aceptaste</Enlace>}
            </div>
          )}
          {a.acepta === null ? (
            <Boton
              variante="secundario"
              ancho
              onClick={() => {
                tocada.current = true;
                entendido(a.clave);
              }}
            >
              Entendido
            </Boton>
          ) : (
            <Boton
              ancho
              conservarFoco
              cargando={aceptando}
              onClick={() => {
                tocada.current = true;
                void aceptar(a.acepta!);
              }}
            >
              Acepto
            </Boton>
          )}
        </section>
      ))}
    </div>
  );
}
