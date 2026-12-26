import type { Ref } from 'react';

import { Boton } from '../../compartido/componentes';
import { nombreDeClave } from '../../comensal/menu/filtros';
import c from './AvisosDeAlergenos.module.css';
import { noLoLleva, porQue, porQueChoca, siLoLleva, type Contradiccion, type Puesta } from './loEscrito';

/** Las dos salidas de una contradicción (AC-47.11): el dueño escoge y ninguna viene escogida. */
export function Escoger({
  choque,
  de,
  ocupado = false,
  alContestar,
}: {
  choque: Contradiccion;
  /** El platillo, para el lector de pantalla, donde hay más de uno. */
  de?: string;
  ocupado?: boolean;
  alContestar: (lleva: boolean) => void;
}) {
  const boton = (texto: string, lleva: boolean) => (
    <Boton
      type="button"
      variante="secundario"
      compacto
      disabled={ocupado}
      aria-label={de && `${texto}: ${de}`}
      onClick={() => alContestar(lleva)}
    >
      {texto}
    </Boton>
  );
  return (
    <div className={c.botones} role="group" aria-label="¿Qué es cierto?">
      {boton(siLoLleva(choque), true)}
      {boton(noLoLleva(choque), false)}
    </div>
  );
}

/**
 * Lo que el panel marcó por lo que dice el texto (AC-47.5) y lo que se contradice (AC-47.11), en el editor y en la revisión del
 * PDF. Lo que se marcó al leer la carta no sale aquí: ya lo dice el aviso de arriba (AC-47.8). La lista está siempre montada: así
 * un lector de pantalla anuncia lo que entra. `pegado` dice si el toque viene pegado al cambio que movió estos botones.
 */
export function AvisosDeAlergenos({
  puestas,
  choques,
  palabras,
  de,
  pegado,
  alNoLoLleva,
  alEscoger,
  refLista,
}: {
  puestas: Puesta[];
  choques: Contradiccion[];
  /** Las del texto que nombran un alérgeno que marcó el dueño y que se contradice. */
  palabras?: (alergeno: string) => string[];
  /** El platillo, donde hay más de uno en la pantalla. */
  de?: string;
  pegado: () => boolean;
  alNoLoLleva: (alergeno: string) => void;
  alEscoger: (choque: Contradiccion, lleva: boolean) => void;
  /** Para llevar el foco hasta aquí cuando se intentó guardar con el teclado. */
  refLista?: Ref<HTMLUListElement>;
}) {
  const conChoque = new Set(choques.map((x) => x.alergeno));
  return (
    <ul ref={refLista} tabIndex={-1} className={c.avisos} aria-live="polite" aria-label={de ? `Avisos de los alérgenos de ${de}` : 'Avisos de los alérgenos'}>
      {puestas
        .filter((p) => !p.deLaCarta && !conChoque.has(p.alergeno))
        .map((p) => (
          <li key={p.alergeno} className={c.aviso}>
            <p className={c.texto}>{porQue(p)}</p>
            <Boton
              type="button"
              variante="secundario"
              compacto
              aria-label={`No lo lleva: ${nombreDeClave(p.alergeno)}${de ? `, ${de}` : ''}`}
              onClick={() => {
                if (!pegado()) alNoLoLleva(p.alergeno);
              }}
            >
              No lo lleva
            </Boton>
          </li>
        ))}
      {choques.map((x) => {
        const puesta = puestas.find((p) => p.alergeno === x.alergeno);
        return (
          <li key={x.alergeno} className={`${c.aviso} ${c.choque}`}>
            <p className={c.texto}>
              {porQueChoca(x, puesta, palabras?.(x.alergeno))} ¿Qué es cierto?
            </p>
            <Escoger
              choque={x}
              de={de}
              alContestar={(lleva) => {
                if (!pegado()) alEscoger(x, lleva);
              }}
            />
          </li>
        );
      })}
    </ul>
  );
}
