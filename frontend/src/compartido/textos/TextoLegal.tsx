import { createElement, Fragment } from 'react';

import type { components } from '../api';
import estilos from './TextoLegal.module.css';

export type TrozoTexto = components['schemas']['TrozoTexto'];
export type BloqueTexto = components['schemas']['AvisoCorto']['bloques'][number];

/**
 * Un tramo de un texto legal: como texto, con su negrita y su enlace. El enlace abre en otra pestaña
 * para no perder lo que se estaba haciendo (la orden, el alta).
 */
export function Trozos({ trozos }: { trozos: TrozoTexto[] }) {
  // Con un solo enlace, su área de toque crece; con dos o más se pisarían y cada uno responde en su texto.
  const enlace = trozos.filter((t) => t.enlace !== null).length === 1 ? `${estilos.enlace} ${estilos.amplio}` : estilos.enlace;
  return trozos.map((trozo, i) => {
    const dentro = trozo.negrita ? <strong>{trozo.texto}</strong> : trozo.texto;
    return trozo.enlace === null ? (
      <Fragment key={i}>{dentro}</Fragment>
    ) : (
      <a key={i} className={enlace} href={trozo.enlace} target="_blank" rel="noopener noreferrer">
        {dentro}
      </a>
    );
  });
}

/** Sin su negrita ni sus enlaces: para un título o una etiqueta. */
export function textoPlano(trozos: TrozoTexto[]): string {
  return trozos.map((t) => t.texto).join('');
}

/** En pantallas angostas cada fila se apila y cada dato lleva delante el nombre de su columna. Los `role` conservan
 *  la tabla para quien usa lector de pantalla aunque el CSS la pinte de otra forma. */
function Tabla({ encabezado, filas }: { encabezado: TrozoTexto[][]; filas: TrozoTexto[][][] }) {
  return (
    <table className={estilos.tabla} role="table">
      <thead role="rowgroup">
        <tr role="row">
          {encabezado.map((celda, i) => (
            <th key={i} scope="col" role="columnheader">
              <Trozos trozos={celda} />
            </th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup">
        {filas.map((fila, i) => (
          <tr key={i} role="row">
            {fila.map((celda, j) => (
              <td key={j} role="cell">
                <span className={estilos.columna} aria-hidden="true">
                  {textoPlano(encabezado[j] ?? [])}
                </span>
                <Trozos trozos={celda} />
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * Un texto legal que manda la API en bloques (ADR-027 §2): nada de `innerHTML`, todo es texto. `nivel` es el del
 * encabezado más alto, según dónde se ponga (una hoja ya tiene su título).
 */
export function TextoLegal({ bloques, nivel = 2 }: { bloques: BloqueTexto[]; nivel?: 1 | 2 | 3 | 4 }) {
  return (
    <div className={estilos.texto}>
      {bloques.map((bloque, i) => {
        switch (bloque.tipo) {
          case 'titulo':
            return createElement(
              `h${Math.min(6, nivel + bloque.nivel - 1)}`,
              { key: i, className: estilos.titulo },
              <Trozos trozos={bloque.trozos} />,
            );
          case 'parrafo':
            return (
              <p key={i}>
                <Trozos trozos={bloque.trozos} />
              </p>
            );
          case 'cita':
            return (
              <blockquote key={i} className={estilos.cita}>
                <p>
                  <Trozos trozos={bloque.trozos} />
                </p>
              </blockquote>
            );
          case 'lista':
            return createElement(
              bloque.ordenada ? 'ol' : 'ul',
              { key: i, className: estilos.lista },
              bloque.elementos.map((elemento, j) => (
                <li key={j}>
                  <Trozos trozos={elemento} />
                </li>
              )),
            );
          case 'tabla':
            return <Tabla key={i} encabezado={bloque.encabezado} filas={bloque.filas} />;
        }
      })}
    </div>
  );
}
