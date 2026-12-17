import { useId, useState, type FormEvent } from 'react';

import { Boton } from '../../compartido/componentes';
import { Pantalla, estilosPantalla as e } from '../../compartido/pantalla/Pantalla';
import estilos from '../entrada/Entrada.module.css';
import { MAX_ALIAS, type DetallesRechazo } from '../entrada/errores';
import { largoAlias } from '../entrada/HojaAlias';
import { useFocoEnTitulo } from '../entrada/useFocoEnTitulo';
import type { ResultadoPedirNombre } from '../entrada/useEntrada';

const MENSAJES: Record<Extract<ResultadoPedirNombre, { ok: false }>['motivo'], string> = {
  alias_no_permitido: 'Ese nombre no está disponible. Prueba con otro.',
  invalido: `Usa entre 1 y ${MAX_ALIAS} caracteres.`,
  sin_conexion: 'Sin conexión. Inténtalo de nuevo cuando vuelva la señal.',
  limite: 'Vamos un poco rápido. Espera unos segundos e inténtalo de nuevo.',
  generico: 'No pudimos enviar tu solicitud. Inténtalo de nuevo.',
  ocupado: '',
};

export interface PropsPantallaNombre {
  detalles: DetallesRechazo;
  onEnviar: (alias: string) => Promise<ResultadoPedirNombre>;
  /** El menú queda a la vista mientras tanto (F3-4); sin `slug` no hay a dónde llevar. */
  onVerMenu?: () => void;
}

/** La mesa pide pasar por el personal (entrada cerrada, mesa en rojo, fuera de horario o muchas entradas desde la misma red, AC-33.9): se escribe el nombre que verá el mesero (AC-33.2). Sólo fuera de horario tiene texto propio; los demás motivos, y uno desconocido, usan el genérico. */
export function PantallaNombre({ detalles, onEnviar, onVerMenu }: PropsPantallaNombre) {
  const titulo = useFocoEnTitulo();
  const [texto, setTexto] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const idCampo = useId();
  const idError = useId();
  const limpio = texto.trim();
  const largo = largoAlias(limpio);
  const valido = largo >= 1 && largo <= MAX_ALIAS;
  const fueraDeHorario = detalles.motivo === 'fuera_de_horario';

  async function enviar(evento: FormEvent) {
    evento.preventDefault();
    if (enviando || !valido) return;
    setEnviando(true);
    setError(null);
    const r = await onEnviar(limpio);
    setEnviando(false);
    if (!r.ok && r.motivo !== 'ocupado') setError(MENSAJES[r.motivo]);
  }

  return (
    <Pantalla>
      <div className={e.centrado}>
        <h1 ref={titulo} tabIndex={-1} className={`${e.titulo} ${estilos.titulo}`}>
          {fueraDeHorario ? 'Ahora estamos fuera de horario' : 'Pide entrar a esta mesa'}
        </h1>
        <p className={e.texto}>
          {fueraDeHorario
            ? `${detalles.restauranteNombre ?? 'El restaurante'} no está recibiendo mesas por ahora. Escribe tu nombre y le avisamos al personal.`
            : 'Para entrar a esta mesa, escribe tu nombre y le avisamos a tu mesero.'}
        </p>
        <form className={estilos.formulario} onSubmit={(ev) => void enviar(ev)} noValidate>
          <div className={estilos.campo}>
            <label className={e.texto} htmlFor={idCampo}>
              Tu nombre
            </label>
            <input
              id={idCampo}
              className={estilos.entrada}
              value={texto}
              onChange={(ev) => setTexto(ev.target.value)}
              autoComplete="off"
              autoCapitalize="words"
              enterKeyHint="send"
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? idError : undefined}
            />
            <span className={estilos.contador} aria-hidden="true">
              {largo}/{MAX_ALIAS}
            </span>
            {error && (
              <p id={idError} className={estilos.error} role="alert">
                {error}
              </p>
            )}
          </div>
          <Boton type="submit" ancho cargando={enviando} disabled={!valido}>
            Avisar a mi mesero
          </Boton>
          {onVerMenu && (
            <Boton type="button" variante="fantasma" ancho onClick={onVerMenu} disabled={enviando}>
              Ver el menú
            </Boton>
          )}
        </form>
      </div>
    </Pantalla>
  );
}
