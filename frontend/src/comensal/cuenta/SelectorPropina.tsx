import { useId, useState, type MutableRefObject } from 'react';

import { Boton } from '../../compartido/componentes';
import estilos from './Cuenta.module.css';
import { pesosDeCentavos } from './formato';
import { calcularPropina, errorDeMonto, montoACentavos, PORCENTAJES_RAPIDOS, porcentajeValido, type EleccionPropina } from './propina';

export interface PropsSelectorPropina {
  /** Sobre qué se calcula (AC-37.4): el consumo, nunca otra propina. */
  consumoCentavos: number;
  eleccion: EleccionPropina | null;
  onElegir: (eleccion: EleccionPropina) => void;
  deshabilitado?: boolean;
  /** Nombre accesible del grupo: la propina de la cuenta o la de los ajustes. */
  etiqueta?: string;
  /** En los ajustes sólo hay porcentajes (la propina por defecto no es un monto). */
  soloPorcentaje?: boolean;
  /**
   * Lo escrito en «Otra» y todavía sin «Aplicar»: quien cierra la cuenta lo lee aquí. Devuelve la elección si el texto es
   * válido, `'invalida'` (y muestra su mensaje) si no, o `null` si «Otra» no está abierta o está vacía.
   */
  pendienteRef?: MutableRefObject<(() => EleccionPropina | 'invalida' | null) | null>;
}

const MENSAJE_MONTO = 'Escribe un monto en pesos, como 50 o 50.50.';
const MENSAJE_MAXIMO = 'La propina máxima es de $1,000,000.';
const MENSAJE_PORCENTAJE = 'Escribe un porcentaje entero de 0 a 100.';

/** 10 %, 15 %, 20 %, «sin propina» u «otra» (monto o porcentaje a medida): la propina es un dato declarado, no un cobro. */
export function SelectorPropina({ consumoCentavos, eleccion, onElegir, deshabilitado = false, etiqueta = 'Propina', soloPorcentaje = false, pendienteRef }: PropsSelectorPropina) {
  const [otra, setOtra] = useState(false);
  const [modo, setModo] = useState<'monto' | 'porcentaje'>(soloPorcentaje ? 'porcentaje' : 'monto');
  const [texto, setTexto] = useState('');
  const [error, setError] = useState<string | null>(null);
  const idCampo = useId();
  const idError = useId();

  const esRapido = (p: number) => eleccion?.tipo === 'porcentaje' && eleccion.porcentaje === p;
  const esNinguna = eleccion?.tipo === 'ninguna';
  // «Otra» queda marcada mientras se escribe o cuando lo elegido no es ninguno de los botones rápidos.
  const esOtra = otra || (eleccion !== null && !esNinguna && !(eleccion.tipo === 'porcentaje' && (PORCENTAJES_RAPIDOS as readonly number[]).includes(eleccion.porcentaje)));

  function elegir(e: EleccionPropina) {
    setOtra(false);
    setError(null);
    onElegir(e);
  }

  /** Lo escrito en «Otra», interpretado; si no vale, deja su mensaje a la vista. */
  function interpretar(): EleccionPropina | 'invalida' {
    if (modo === 'monto') {
      const centavos = montoACentavos(texto);
      if (centavos === null) {
        setError(errorDeMonto(texto) === 'maximo' ? MENSAJE_MAXIMO : MENSAJE_MONTO);
        return 'invalida';
      }
      return { tipo: 'monto', centavos };
    }
    const p = porcentajeValido(texto);
    if (p === null) {
      setError(MENSAJE_PORCENTAJE);
      return 'invalida';
    }
    return { tipo: 'porcentaje', porcentaje: p };
  }

  function aplicar() {
    const e = interpretar();
    if (e === 'invalida') return;
    setError(null);
    onElegir(e);
    setOtra(false);
    setTexto('');
  }

  if (pendienteRef) pendienteRef.current = () => (otra && texto.trim() !== '' ? interpretar() : null);

  return (
    <div className={estilos.seccion} role="group" aria-label={etiqueta}>
      <div className={estilos.chips}>
        {PORCENTAJES_RAPIDOS.map((p) => (
          <button key={p} type="button" className={estilos.chip} aria-pressed={esRapido(p) && !otra} disabled={deshabilitado} onClick={() => elegir({ tipo: 'porcentaje', porcentaje: p })}>
            {p} %
          </button>
        ))}
        <button type="button" className={estilos.chip} aria-pressed={esNinguna && !otra} disabled={deshabilitado} onClick={() => elegir({ tipo: 'ninguna' })}>
          Sin propina
        </button>
        <button type="button" className={estilos.chip} aria-pressed={esOtra} disabled={deshabilitado} onClick={() => setOtra(true)}>
          Otra
        </button>
      </div>
      {otra && (
        <div className={estilos.otra}>
          {!soloPorcentaje && (
            <div className={estilos.chips} role="group" aria-label="Tipo de propina">
              <button type="button" className={estilos.chip} aria-pressed={modo === 'monto'} onClick={() => setModo('monto')}>
                Monto en pesos
              </button>
              <button type="button" className={estilos.chip} aria-pressed={modo === 'porcentaje'} onClick={() => setModo('porcentaje')}>
                Porcentaje
              </button>
            </div>
          )}
          <label className={estilos.etiqueta} htmlFor={idCampo}>
            {modo === 'monto' ? 'Monto de propina (MXN)' : 'Porcentaje de propina'}
          </label>
          <input
            id={idCampo}
            className={estilos.campo}
            inputMode={modo === 'monto' ? 'decimal' : 'numeric'}
            value={texto}
            onChange={(ev) => setTexto(ev.target.value)}
            autoComplete="off"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? idError : undefined}
          />
          {error && (
            <p id={idError} className={estilos.error} role="alert">
              {error}
            </p>
          )}
          <Boton type="button" ancho disabled={deshabilitado || texto.trim() === ''} onClick={aplicar}>
            Aplicar propina
          </Boton>
        </div>
      )}
      {!soloPorcentaje && (
        <p className={estilos.monto} aria-live="polite">
          Propina:{' '}
          <strong data-testid="monto-propina">{calcularPropina(consumoCentavos, eleccion) === null ? 'sin elegir' : pesosDeCentavos(calcularPropina(consumoCentavos, eleccion)!)}</strong>
        </p>
      )}
    </div>
  );
}
