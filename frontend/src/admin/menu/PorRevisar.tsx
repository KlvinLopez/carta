import { useEffect, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';

import { Boton } from '../../compartido/componentes';
import { nombreDeClave } from '../../comensal/menu/filtros';
import { TOPES } from '../alta/tipos';
import { Escoger } from './AvisosDeAlergenos';
import c from './AvisosDeAlergenos.module.css';
import { loQuePasa, preguntasConSies, preguntasDe, type Pregunta } from './loEscrito';
import type { Platillo } from './tipos';
import type { SiPendiente } from './useMenu';
import { useToquePegado } from './useToquePegado';

/** Una vez por platillo: marcar uno agotado no vuelve a leer los textos de toda la carta. */
const LEIDOS = new WeakMap<Platillo, Pregunta[]>();
function loQueFalta(p: Platillo): Pregunta[] {
  const leido = LEIDOS.get(p) ?? preguntasDe(p);
  LEIDOS.set(p, leido);
  return leido;
}

const NINGUNO: SiPendiente[] = [];

/** Por qué no quedó una respuesta. `reciente`: todavía no se ha mirado si su fila sigue ahí. */
interface Fallo {
  id: string;
  nombre: string;
  mensaje: string;
  reciente?: boolean;
}

/** Cuántos platillos se enseñan de entrada: con una carta larga, la lista no debe dejar el menú varias pantallas abajo. */
export const PLATILLOS_A_LA_VISTA = 5;

/**
 * Los platillos **ya publicados** que nombran un alérgeno sin marcar, o que se contradicen (AC-47.9). Nada cambia hasta que el
 * dueño toca. Guarda sólo ids y huellas: lo que se pregunta sale siempre de `platillos`.
 */
export function PorRevisar({
  platillos,
  sinQuedar,
  arriba,
  oculta,
  alContestar,
  alMoverse,
}: {
  /** Los activos, en el orden del menú. */
  platillos: Platillo[];
  /** Por platillo, los «sí lo lleva» que no quedaron. */
  sinQuedar: ReadonlyMap<string, SiPendiente[]>;
  /** Lo que se pinta encima: si cambia, esta lista se mueve entera. */
  arriba: string;
  /** Mientras se busca o se ven las bajas: no estorba a quien va a marcar un agotado (AC-47.21). */
  oculta: boolean;
  /** Devuelve por qué no quedó, o `null`. */
  alContestar: (id: string, pregunta: Pregunta, lleva: boolean) => Promise<string | null>;
  /** Esta lista cambió de alto: lo de abajo se movió. */
  alMoverse: () => void;
}) {
  const pendientes = useMemo(
    () =>
      platillos
        .map((p) => {
          const sies = sinQuedar.get(p.id) ?? NINGUNO;
          const preguntas = preguntasConSies(p, sies.map((x) => x.alergeno), loQueFalta(p)).map((x) => ({
            ...x,
            si: sies.find((y) => y.alergeno === x.alergeno) ?? null,
          }));
          return { id: p.id, nombre: p.nombre, llenos: p.alergenos.length >= TOPES.sugeridos, preguntas };
        })
        .filter((p) => p.preguntas.length > 0),
    [platillos, sinQuedar],
  );
  /** Hubo algo por revisar desde que se abrió la pantalla: sólo entonces se dice que ya no queda nada (AC-47.10). */
  const [hubo, setHubo] = useState(false);
  if (pendientes.length > 0 && !hubo) setHubo(true);
  const [todos, setTodos] = useState(false);
  /** «Marcar» en algo que se contradice con una etiqueta: antes hay que escoger (AC-47.11). */
  const [escogiendo, setEscogiendo] = useState<string | null>(null);
  const [ocupados, setOcupados] = useState<ReadonlySet<string>>(new Set());
  const [fallo, setFallo] = useState<Fallo | null>(null);
  /** Los que contestaron cuando su fila ya no estaba: se quedan hasta «Entendido». */
  const [sinLeer, setSinLeer] = useState<Fallo[]>([]);
  if (fallo?.reciente) {
    const seFue = !pendientes.some((p) => p.id === fallo.id);
    if (seFue) setSinLeer((otros) => [...otros.filter((x) => x.id !== fallo.id), fallo]);
    setFallo(seFue ? null : { ...fallo, reciente: false });
  }

  const aLaVista = todos ? pendientes : pendientes.filter((p, i) => i < PLATILLOS_A_LA_VISTA || p.preguntas.some((x) => x.si));
  // Lo que le da su alto, de arriba abajo.
  const contenido = JSON.stringify([
    escogiendo,
    aLaVista.map((p) => [p.id, p.preguntas.map((x) => [x.huella, x.si?.mensaje]), fallo?.id === p.id && fallo.mensaje]),
    sinLeer.map((x) => [x.id, x.mensaje]),
  ]);
  const pegado = useToquePegado(`${arriba} ${contenido}`);
  const visto = useRef({ contenido, oculta });
  useLayoutEffect(() => {
    // Al ocultarla o enseñarla (se busca, se ven las bajas) lo hizo la persona: no se movió sola.
    const seMovio = visto.current.contenido !== contenido && !visto.current.oculta && !oculta;
    visto.current = { contenido, oculta };
    if (seMovio) alMoverse();
  }, [alMoverse, contenido, oculta]);

  // Al contestar, el botón que tenía el foco se va: sin esto, el teclado y el lector vuelven al principio de la página.
  const refTitulo = useRef<HTMLElement | null>(null);
  const [toques, setToques] = useState(0);
  useEffect(() => {
    if (toques > 0 && document.activeElement === document.body) refTitulo.current?.focus({ preventScroll: true });
  }, [toques]);

  async function contestar({ id, nombre }: { id: string; nombre: string }, x: Pregunta, lleva: boolean) {
    setFallo(null);
    setOcupados((s) => new Set(s).add(id));
    const mensaje = await alContestar(id, x, lleva);
    setOcupados((s) => new Set([...s].filter((otro) => otro !== id)));
    setEscogiendo(null);
    if (mensaje) setFallo({ id, nombre, mensaje, reciente: true });
    setToques((n) => n + 1);
  }

  if (oculta) return null;
  const avisos = sinLeer.map((x) => (
    <div key={x.id} className={c.sinLeer} role="alert">
      <p className={c.texto}>
        <strong>{x.nombre}</strong>. {x.mensaje}
      </p>
      <Boton
        type="button"
        variante="secundario"
        compacto
        aria-label={`Entendido: ${x.nombre}`}
        onClick={() => {
          if (pegado()) return; // al irse el de arriba, el siguiente ocupa su lugar: el doble toque lo cerraría sin leer
          setSinLeer((otros) => otros.filter((otro) => otro.id !== x.id));
          setToques((n) => n + 1);
        }}
      >
        Entendido
      </Boton>
    </div>
  ));
  if (pendientes.length === 0) {
    if (!hubo) return null;
    if (avisos.length > 0) {
      return (
        <section ref={refTitulo} tabIndex={-1} className={c.porRevisar} aria-label="Lo que no se guardó">
          {avisos}
        </section>
      );
    }
    return (
      <p ref={refTitulo as Ref<HTMLParagraphElement>} tabIndex={-1} className={c.cerrado} role="status">
        Ya no quedan palabras por revisar. Tu carta no dice todo: pregunta en la cocina por los moles, las salsas y los
        empanizados.
      </p>
    );
  }
  const quedan = pendientes.length - aLaVista.length;
  return (
    <section className={c.porRevisar} aria-labelledby="titulo-por-revisar">
      <h2 id="titulo-por-revisar" ref={refTitulo as Ref<HTMLHeadingElement>} tabIndex={-1} className={c.titulo}>
        {pendientes.length === 1 ? 'Revisa los alérgenos de 1 platillo' : `Revisa los alérgenos de ${pendientes.length} platillos`}
      </h2>
      {avisos}
      <p className={c.ayuda}>Nada cambia en tu menú hasta que contestes.</p>
      <ul className={c.platillos} aria-label="Platillos por revisar">
        {aLaVista.map((p) => {
          const ocupado = ocupados.has(p.id);
          return (
            <li key={p.id} className={c.platillo}>
              <h3 className={c.nombre}>{p.nombre}</h3>
              {p.preguntas.map((x) => {
                const llave = `${p.id} ${x.huella}`;
                const responder = (lleva: boolean) => {
                  if (pegado()) return;
                  if (lleva && !x.marcado && p.llenos) {
                    setFallo({ id: p.id, nombre: p.nombre, mensaje: `Ya tiene ${TOPES.sugeridos} alérgenos: edítalo y quita uno que no lleve.` });
                  } else void contestar(p, x, lleva);
                };
                // Si ya contestó que sí, no hay que preguntarle otra vez si lo marca: sólo qué es cierto.
                const escoger = x.choque && (x.marcado || x.si || escogiendo === llave) ? x.choque : null;
                return (
                  <div key={x.huella} className={c.pregunta}>
                    <p className={c.texto}>
                      {loQuePasa(x, escoger !== null)}
                      {escoger && ' ¿Qué es cierto?'}
                    </p>
                    {escoger ? (
                      <Escoger choque={escoger} de={p.nombre} ocupado={ocupado} alContestar={responder} />
                    ) : (
                      <div className={c.botones}>
                        <Boton
                          type="button"
                          variante="secundario"
                          compacto
                          disabled={ocupado}
                          aria-label={`Marcar ${nombreDeClave(x.alergeno)}: ${p.nombre}`}
                          onClick={() => {
                            if (!x.choque) return responder(true);
                            if (pegado()) return;
                            setEscogiendo(llave);
                            setToques((n) => n + 1);
                          }}
                        >
                          Marcar
                        </Boton>
                        <Boton
                          type="button"
                          variante="fantasma"
                          compacto
                          disabled={ocupado}
                          aria-label={`No lo lleva: ${nombreDeClave(x.alergeno)}, ${p.nombre}`}
                          onClick={() => responder(false)}
                        >
                          No lo lleva
                        </Boton>
                      </div>
                    )}
                    {x.si && (
                      <p key={x.si.veces} className={c.fallo} role="alert">
                        {x.si.mensaje}
                      </p>
                    )}
                  </div>
                );
              })}
              {fallo?.id === p.id && (
                <p className={c.fallo} role="alert">
                  {fallo.mensaje}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      {quedan > 0 && (
        <Boton type="button" variante="fantasma" compacto onClick={() => setTodos(true)}>
          {quedan === 1 ? 'Ver 1 platillo más' : `Ver ${quedan} platillos más`}
        </Boton>
      )}
    </section>
  );
}
