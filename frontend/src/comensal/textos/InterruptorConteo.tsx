import { createElement, useId, useState } from 'react';

import type { Analitica } from '../analitica/cola';
import estilos from './InterruptorConteo.module.css';
import { useEstadoTextos } from './textosDelComensal';

const SOLO_EL_MENU = {
  nombre: 'Contar cómo uso el menú',
  linea: 'Para mejorar el menú: qué abres y cuántas veces, si buscas o filtras y cuánto lo miras antes de unirte. Nunca qué buscaste ni tus alérgenos.',
};
/**
 * Con los textos publicados, apagado tampoco se cuenta la llegada con la red del local (AC-49.32). Sin publicar el
 * servidor la cuenta igual, así que ahí no se promete.
 */
const Y_LA_LLEGADA = {
  nombre: 'Contar cómo uso el menú y si entro con el wifi',
  linea:
    'Para mejorar el menú: qué abres y cuántas veces, si buscas o filtras y cuánto lo miras antes de unirte. Al unirte a una mesa también se cuenta, sin decir quién eres, si lo haces con el wifi del restaurante. Nunca qué buscaste ni tus alérgenos.',
};

/**
 * «Contar cómo uso el menú» (AC-48.8), el mismo en «Mis ajustes» y bajo el aviso corto (AC-49.8). Quien guarda y decide es la
 * cola; aquí sólo se enseña. `nivel` es el del encabezado que lo envuelve, según dónde se ponga.
 */
export function InterruptorConteo({ analitica, nivel = 3 }: { analitica: Analitica; nivel?: 2 | 3 }) {
  const idConteo = useId();
  const [contar, setContar] = useState(() => analitica.seCuenta());
  const { publicados } = useEstadoTextos();
  // Se decide al aparecer: si se sabe con la hoja abierta, el texto no mueve bajo el dedo lo que hay debajo.
  const [texto] = useState(() => (publicados === null ? SOLO_EL_MENU : Y_LA_LLEGADA));
  return (
    <>
      {createElement(
        `h${nivel}`,
        { className: estilos.subtitulo },
        <button
          type="button"
          role="switch"
          aria-checked={contar}
          aria-describedby={idConteo}
          className={estilos.interruptor}
          onClick={() => {
            analitica.contar(!contar);
            setContar(analitica.seCuenta());
          }}
        >
          <span>{texto.nombre}</span>
          <span className={estilos.riel} aria-hidden="true">
            <span className={estilos.perilla} />
          </span>
        </button>,
      )}
      <p id={idConteo} className={estilos.nota}>
        {texto.linea}
      </p>
    </>
  );
}
