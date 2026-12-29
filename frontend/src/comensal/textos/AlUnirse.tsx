import { useCallback, useLayoutEffect, useRef, type ReactNode } from 'react';

import { Trozos } from '../../compartido/textos/TextoLegal';
import { analiticaDelComensal, type Analitica } from '../analitica/cola';
import { AvisoCorto } from './AvisoCorto';
import estilos from './Textos.module.css';
import { useEstadoTextos, useTextosDelComensal } from './textosDelComensal';

/** Lo que tarda en responder el botón cuando los renglones acaban de aparecer junto a él [supuesto, el mismo de T-4.31]. */
export const ESPERA_TRAS_LLEGAR_MS = 600;

/**
 * Lo que toda forma de unirse pregunta al tocar su botón. `false`: no se une, porque los renglones acaban de llegar y lo
 * movieron bajo el dedo. `true`: sigue, y si los textos estaban en pantalla queda anotado que se le enseñaron, **antes** de
 * que salga la petición (de ahí sale `X-Carta-Conteo`). Si llegan con la petición en camino no cuentan como enseñados: se
 * enseñan en la mesa. Sin textos, siempre `true`: unirse nunca los espera (AC-49.11).
 */
export function useAlUnirse(aLaVista = true): () => boolean {
  const textos = useTextosDelComensal();
  const sePintan = useEstadoTextos().publicados !== null && aLaVista;
  const desde = useRef<number | null>(null);
  useLayoutEffect(() => {
    desde.current = sePintan ? performance.now() : null;
  }, [sePintan]);
  return useCallback(() => {
    if (desde.current === null) return true;
    if (performance.now() - desde.current < ESPERA_TRAS_LLEGAR_MS) return false;
    textos.ensenado();
    return true;
  }, [textos]);
}

export interface PropsAlUnirse {
  /** El botón con el que se une y lo que se lee pegado a él (su fallo). */
  children: ReactNode;
  /** `false` si esta pantalla no deja unirse ahora. */
  activo?: boolean;
  analitica?: Analitica;
  nivel?: 2 | 3;
}

/**
 * Lo que se dice junto a un botón con el que alguien se une a una mesa (AC-49.8): los renglones antes de él y, debajo, el
 * aviso corto con su interruptor. **Toda forma de unirse lo lleva**, con `useAlUnirse`. Sin textos publicados queda sólo el
 * botón, en su sitio: no se vuelve a montar cuando llegan, ni pierde el foco.
 */
export function AlUnirse({ children, activo = true, analitica = analiticaDelComensal(), nivel }: PropsAlUnirse) {
  const { publicados } = useEstadoTextos();
  const textos = activo ? publicados : null;
  return (
    <>
      {textos && (
        <p className={estilos.renglones} data-junto-al-campo="">
          <Trozos trozos={textos.alUnirse} />
        </p>
      )}
      {children}
      {textos && <AvisoCorto bloques={textos.aviso} enRevision={textos.enRevision} analitica={analitica} nivel={nivel} />}
    </>
  );
}
