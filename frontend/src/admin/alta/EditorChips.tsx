import { useId, useState, type KeyboardEvent } from 'react';

import c from './Alta.module.css';
import { nombreDeClave } from '../../comensal/menu/filtros';
import { largo } from './borrador';
import { normalizarClave } from './claves';
import { TOPES } from './tipos';

/**
 * Lo escrito que todavía no es un chip. Vive en quien usa el editor, no aquí: así sigue ahí al ocultar la fila o al ir
 * a la foto y volver, y cuenta al guardar (T-4.76).
 */
export interface Pendiente {
  texto: string;
  aviso: string | null;
  /** Se quiso guardar y esto no se pudo agregar. */
  rechazado: boolean;
}

export const SIN_PENDIENTE: Pendiente = { texto: '', aviso: null, rechazado: false };

/**
 * Parte lo escrito y lo suma a `valores`. Nada se recorta: lo que no cabe sale en `fuera`, con su aviso. `escritas` son las que
 * tecleó y quedaron, también las que ya estaban: la persona dijo que van.
 */
function incorporar(valores: string[], crudo: string) {
  // «Lácteos, huevo» pegado de una vez se parte en dos chips.
  const partes = crudo.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);
  const nuevos = [...valores];
  const avisos: string[] = [];
  const fuera: string[] = [];
  const escritas: string[] = [];
  for (const parte of partes) {
    const clave = normalizarClave(parte);
    if (!clave) {
      avisos.push(`No pudimos usar «${parte}»: escribe con letras (a–z) o números.`);
      fuera.push(parte);
    } else if (largo(parte) > TOPES.claveLargo) {
      // Antes que «repetida»: cortada coincidiría con un chip que no dice lo que se perdería.
      avisos.push(`«${parte.slice(0, 20)}…» es muy largo (máximo ${TOPES.claveLargo} letras): acórtalo o sepáralo con comas.`);
      fuera.push(parte);
    } else if (nuevos.includes(clave)) {
      escritas.push(clave);
    } else if (nuevos.length >= TOPES.sugeridos) {
      avisos.push(`Máximo ${TOPES.sugeridos} por platillo: «${parte}» no se agregó.`);
      fuera.push(parte);
    } else {
      nuevos.push(clave);
      escritas.push(clave);
    }
  }
  return {
    valores: nuevos.length === valores.length ? valores : nuevos,
    escritas,
    fuera,
    aviso: avisos.join(' ') || null,
  };
}

/** Lo escrito sin lo que la sugerencia completa («nue» → Frutos secos), o `null` si no es un comienzo suyo. */
function sinElComienzoDe(texto: string, clave: string): string | null {
  // Sólo el último trozo: lo de antes de la coma es otra cosa.
  const ultimo = texto.split(/[,;\n]/).pop()!;
  const escrito = normalizarClave(ultimo);
  const nombres = [clave, ...clave.split('_'), ...(clave === 'frutos_secos' ? ['nuez', 'nueces'] : [])];
  if (!escrito || !nombres.some((nombre) => nombre.startsWith(escrito))) return null;
  return texto.slice(0, texto.length - ultimo.length).replace(/[\s,;]+$/, '');
}

/**
 * Al guardar o pasar de paso: lo que se puede usar se vuelve chip; lo demás se queda escrito, con su aviso, y quien
 * guarda no debe seguir (`pendiente.rechazado`).
 */
export function confirmarPendiente(
  valores: string[],
  pendiente: Pendiente,
): { valores: string[]; escritas: string[]; pendiente: Pendiente } {
  const r = incorporar(valores, pendiente.texto);
  return {
    valores: r.valores,
    escritas: r.escritas,
    pendiente: r.fuera.length === 0 ? SIN_PENDIENTE : { texto: r.fuera.join(', '), aviso: r.aviso, rechazado: true },
  };
}

/** Alérgenos y etiquetas como chips: se quitan con la × y se agregan con Enter o «Agregar». */
export function EditorChips({
  etiqueta,
  valores,
  sugerencias,
  alCambiar,
  pendiente,
  alEscribir,
  tono,
  idCampo,
}: {
  etiqueta: string;
  valores: string[];
  sugerencias: string[];
  /** `escritas`: las que se acaban de teclear, también si ya estaban. */
  alCambiar: (valores: string[], escritas?: string[]) => void;
  pendiente: Pendiente;
  alEscribir: (pendiente: Pendiente) => void;
  tono: 'alergeno' | 'etiqueta';
  /** Para llevar el foco hasta aquí desde quien guarda. */
  idCampo?: string;
}) {
  const idPropio = useId();
  const id = idCampo ?? idPropio;
  const idAviso = useId();
  const { texto, aviso, rechazado } = pendiente;
  // Las sugerencias sólo aparecen al trabajar en este campo: repetidas en cada platillo alargarían la tabla.
  const [enfocado, setEnfocado] = useState(false);
  const lleno = valores.length >= TOPES.sugeridos;
  const faltantes = sugerencias.filter((s) => !valores.includes(s));

  // Enter, coma y «Agregar» hacen lo que al guardar: lo que cabe se vuelve chip y lo demás se queda escrito.
  function agregar(coma = '') {
    const r = incorporar(valores, texto);
    if (r.escritas.length > 0) alCambiar(r.valores, r.escritas);
    // La coma tecleada se conserva: sin ella, lo siguiente se pegaría a lo que no entró.
    alEscribir({ texto: r.fuera.length > 0 ? r.fuera.join(', ') + coma : '', aviso: r.aviso, rechazado: false });
  }

  function sugerir(clave: string) {
    const r = incorporar(valores, clave);
    if (r.valores !== valores) alCambiar(r.valores);
    const queda = sinElComienzoDe(texto, clave);
    if (queda !== null) alEscribir({ ...SIN_PENDIENTE, texto: queda });
  }

  function alTeclear(evento: KeyboardEvent<HTMLInputElement>) {
    // Una coma en medio del texto se escribe como cualquier letra: así se separa una frase que no cupo.
    const coma = evento.key === ',' && evento.currentTarget.selectionStart === texto.length;
    if (evento.key === 'Enter' || coma) {
      evento.preventDefault();
      agregar(coma ? ',' : '');
    }
  }

  return (
    <div
      className={c.chipsBloque}
      onFocus={() => setEnfocado(true)}
      onBlur={(ev) => {
        if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) setEnfocado(false);
      }}
    >
      <label htmlFor={id} className={c.etiqueta}>
        {etiqueta}
      </label>
      <ul className={c.chips} aria-label={etiqueta}>
        {valores.map((valor) => (
          <li key={valor} className={[c.chip, tono === 'alergeno' ? c.chipAlergeno : c.chipEtiqueta].join(' ')}>
            <span>{nombreDeClave(valor)}</span>
            <button
              type="button"
              className={c.quitarChip}
              aria-label={`Quitar ${nombreDeClave(valor)} de ${etiqueta.toLowerCase()}`}
              onClick={() => alCambiar(valores.filter((v) => v !== valor))}
            >
              <span aria-hidden="true">×</span>
            </button>
          </li>
        ))}
      </ul>
      <div className={c.agregarChip}>
        <input
          id={id}
          className={c.entrada}
          value={texto}
          onChange={(ev) => alEscribir({ ...SIN_PENDIENTE, texto: ev.target.value })}
          onKeyDown={alTeclear}
          placeholder="Escribe y presiona Enter"
          // Con algo escrito no se apaga: si no, no habría cómo borrarlo.
          disabled={lleno && !texto}
          autoComplete="off"
          aria-invalid={rechazado || undefined}
          aria-describedby={aviso ? idAviso : undefined}
        />
        <button
          type="button"
          className={c.botonSecundarioChico}
          onClick={() => agregar()}
          disabled={!texto.trim() || lleno}
        >
          Agregar
        </button>
      </div>
      {aviso && (
        <p id={idAviso} className={rechazado ? c.mensajeError : c.ayuda} role={rechazado ? 'alert' : 'status'}>
          {aviso}
        </p>
      )}
      {enfocado && faltantes.length > 0 && !lleno && (
        <ul className={c.sugerencias} aria-label={`Sugerencias de ${etiqueta.toLowerCase()}`}>
          {faltantes.map((s) => (
            <li key={s}>
              <button type="button" className={c.sugerencia} onClick={() => sugerir(s)}>
                + {nombreDeClave(s)}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
