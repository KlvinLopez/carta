import { createElement, useId, useState } from 'react';

import type { Analitica } from '../analitica/cola';
import estilos from '../cuenta/Cuenta.module.css';

/**
 * «Contar cómo uso el menú» (AC-48.8), el mismo en «Mis ajustes» y bajo el aviso corto (AC-49.8). Quien guarda y decide es la
 * cola; aquí sólo se enseña. `nivel` es el del encabezado que lo envuelve, según dónde se ponga.
 */
export function InterruptorConteo({ analitica, nivel = 3 }: { analitica: Analitica; nivel?: 2 | 3 }) {
  const idConteo = useId();
  const [contar, setContar] = useState(() => analitica.seCuenta());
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
          <span>Contar cómo uso el menú</span>
          <span className={estilos.riel} aria-hidden="true">
            <span className={estilos.perilla} />
          </span>
        </button>,
      )}
      <p id={idConteo} className={estilos.nota}>
        Para mejorar el menú: qué abres y cuántas veces, si buscas o filtras y cuánto lo miras antes de unirte. Nunca qué buscaste ni tus alérgenos.
      </p>
    </>
  );
}
