import { useId, useState, type KeyboardEvent } from 'react';

import c from './Alta.module.css';
import { etiquetaLegible, largo, normalizarClave } from './borrador';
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
 * Parte lo escrito y lo suma a `valores`. Con `recortar` (Enter o «Agregar», donde la persona ve el chip que quedó) una
 * parte muy larga se acorta; al guardar no, porque lo cortado podía ser justo el alérgeno.
 */
function incorporar(valores: string[], crudo: string, recortar: boolean) {
  // «Lácteos, huevo» pegado de una vez se parte en dos chips.
  const partes = crudo.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);
  const nuevos = [...valores];
  const avisos: string[] = [];
  const fuera: string[] = [];
  for (const parte of partes) {
    const clave = normalizarClave(parte);
    if (!clave) {
      avisos.push(`No pudimos usar «${parte}»: escribe con letras (a–z) o números.`);
      fuera.push(parte);
    } else if (nuevos.includes(clave)) {
      // repetida: se ignora en silencio
    } else if (nuevos.length >= TOPES.sugeridos) {
      avisos.push(`Máximo ${TOPES.sugeridos} por platillo: «${parte}» no se agregó.`);
      fuera.push(parte);
    } else if (largo(parte) > TOPES.claveLargo && !recortar) {
      avisos.push(`«${parte.slice(0, 20)}…» es muy largo (máximo ${TOPES.claveLargo} letras): acórtalo o sepáralo con comas.`);
      fuera.push(parte);
    } else {
      if (largo(parte) > TOPES.claveLargo) avisos.push(`«${parte.slice(0, 20)}…» se acortó a ${TOPES.claveLargo} letras.`);
      nuevos.push(clave);
    }
  }
  return {
    valores: nuevos.length === valores.length ? valores : nuevos,
    fuera,
    aviso: avisos.join(' ') || null,
  };
}

/**
 * Al guardar o pasar de paso: lo que se puede usar se vuelve chip; lo demás se queda escrito, con su aviso, y quien
 * guarda no debe seguir (`pendiente.rechazado`).
 */
export function confirmarPendiente(valores: string[], pendiente: Pendiente): { valores: string[]; pendiente: Pendiente } {
  const r = incorporar(valores, pendiente.texto, false);
  return {
    valores: r.valores,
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
}: {
  etiqueta: string;
  valores: string[];
  sugerencias: string[];
  alCambiar: (valores: string[]) => void;
  pendiente: Pendiente;
  alEscribir: (pendiente: Pendiente) => void;
  tono: 'alergeno' | 'etiqueta';
}) {
  const id = useId();
  const idAviso = useId();
  const { texto, aviso, rechazado } = pendiente;
  // Las sugerencias sólo aparecen al trabajar en este campo: repetidas en cada platillo alargarían la tabla.
  const [enfocado, setEnfocado] = useState(false);
  const lleno = valores.length >= TOPES.sugeridos;
  const faltantes = sugerencias.filter((s) => !valores.includes(s));

  function agregar() {
    const r = incorporar(valores, texto, true);
    if (r.valores !== valores) alCambiar(r.valores);
    alEscribir({ texto: '', aviso: r.aviso, rechazado: false });
  }

  function sugerir(clave: string) {
    const r = incorporar(valores, clave, true);
    if (r.valores !== valores) alCambiar(r.valores);
    // Lo escrito sólo se borra si la sugerencia lo completa («caca» → Cacahuate); lo demás se queda.
    const escrito = normalizarClave(texto);
    if (escrito && clave.startsWith(escrito)) alEscribir(SIN_PENDIENTE);
  }

  function alTeclear(evento: KeyboardEvent<HTMLInputElement>) {
    if (evento.key === 'Enter' || evento.key === ',') {
      evento.preventDefault();
      agregar();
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
            <span>{etiquetaLegible(valor)}</span>
            <button
              type="button"
              className={c.quitarChip}
              aria-label={`Quitar ${etiquetaLegible(valor)} de ${etiqueta.toLowerCase()}`}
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
          onChange={(ev) => alEscribir({ texto: ev.target.value, aviso: rechazado ? null : aviso, rechazado: false })}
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
          onClick={agregar}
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
                + {etiquetaLegible(s)}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
