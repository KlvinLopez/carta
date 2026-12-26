import { useEffect, useId, useState } from 'react';

import { Boton, HojaInferior } from '../../compartido/componentes';
import estilos from './Cuenta.module.css';
import { eleccionInicial, type AlmacenPropina, type EleccionPropina } from './propina';
import { SelectorPropina } from './SelectorPropina';
import type { Analitica } from '../analitica/cola';
import type { ResultadoSalir } from '../entrada/useEntrada';

export interface PropsHojaAjustes {
  abierta: boolean;
  onCerrar: () => void;
  almacenPropina: AlmacenPropina;
  /** La cola, que es quien guarda y decide «Contar cómo uso el menú». */
  analitica: Analitica;
  /** `null` si todavía no hay mesa donde salir. */
  onSalir: (() => Promise<ResultadoSalir>) | null;
}

const MENSAJES_SALIR: Record<string, string> = {
  sin_conexion: 'Sin conexión. Sigues en la mesa; inténtalo de nuevo cuando vuelva la red.',
  limite: 'Vamos un poco rápido. Espera unos segundos e inténtalo de nuevo.',
  credencial: 'Tu lugar en la mesa venció. Vuelve a escanear el código de la mesa.',
  generico: 'No pudimos sacarte de la mesa. Inténtalo de nuevo.',
};

/**
 * Los ajustes del comensal: la propina por defecto y si se cuenta cómo usa el menú (las dos sólo en este teléfono), y
 * «Salir de la mesa» (AC-37.1, AC-48.8, AC-34.4).
 */
export function HojaAjustes({ abierta, onCerrar, almacenPropina, analitica, onSalir }: PropsHojaAjustes) {
  const idConteo = useId();
  const [porcentaje, setPorcentaje] = useState<number | null>(() => almacenPropina.leer());
  const [contar, setContar] = useState(() => analitica.seCuenta());
  const [confirmando, setConfirmando] = useState(false);
  const [saliendo, setSaliendo] = useState(false);
  const [problema, setProblema] = useState<string | null>(null);
  useEffect(() => {
    if (abierta) {
      setPorcentaje(almacenPropina.leer());
      setContar(analitica.seCuenta());
      setConfirmando(false);
      setProblema(null);
    }
  }, [abierta, almacenPropina, analitica]);

  function elegir(e: EleccionPropina) {
    const p = e.tipo === 'ninguna' ? 0 : e.tipo === 'porcentaje' ? e.porcentaje : null;
    if (p === null) return;
    almacenPropina.guardar(p);
    setPorcentaje(p);
  }

  async function salir() {
    if (!onSalir || saliendo) return;
    setSaliendo(true);
    setProblema(null);
    const r = await onSalir();
    setSaliendo(false);
    if (r.ok) return;
    if (r.motivo === 'cargos') setProblema(r.mensaje);
    else if (r.motivo !== 'ocupado' && r.motivo !== 'cerrada') setProblema(MENSAJES_SALIR[r.motivo] ?? null);
    setConfirmando(false);
  }

  return (
    <HojaInferior abierta={abierta} onCerrar={() => !saliendo && onCerrar()} titulo="Mis ajustes" etiquetaCerrar="Cerrar mis ajustes">
      <div className={estilos.hoja}>
        <section aria-label="Propina por defecto" className={estilos.seccion}>
          <h3 className={estilos.subtitulo}>Mi propina por defecto</h3>
          <p className={estilos.nota}>
            Se guarda sólo en este teléfono y arranca por ti al cerrar tu cuenta; la puedes cambiar ahí. Mientras no elijas una, no hay ninguna preseleccionada.
          </p>
          <SelectorPropina consumoCentavos={0} eleccion={eleccionInicial(porcentaje)} onElegir={elegir} etiqueta="Propina por defecto" soloPorcentaje />
          {porcentaje !== null && (
            <p className={estilos.estado} role="status">
              {porcentaje === 0 ? 'Por defecto: sin propina.' : `Por defecto: ${porcentaje} %.`}
            </p>
          )}
          {porcentaje !== null && (
            <Boton
              variante="fantasma"
              onClick={() => {
                almacenPropina.olvidar();
                setPorcentaje(null);
              }}
            >
              Quitar mi propina por defecto
            </Boton>
          )}
        </section>
        <section aria-label="Cómo uso el menú" className={estilos.seccion}>
          <h3 className={estilos.subtitulo}>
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
            </button>
          </h3>
          <p id={idConteo} className={estilos.nota}>
            Para mejorar el menú: cuántas veces lo abres, qué platillos abres, si buscas o filtras y cuánto lo miras antes de unirte. Nunca qué buscas ni tus alérgenos.
          </p>
        </section>
        {onSalir && (
          <section aria-label="Salir de la mesa" className={estilos.seccion}>
            <h3 className={estilos.subtitulo}>Salir de la mesa</h3>
            <p className={estilos.nota}>Sueltas tu lugar para sentarte en otra mesa. Si tienes consumo por pagar o platillos por servir, habla con tu mesero.</p>
            {problema && (
              <p className={estilos.aviso} role="alert">
                {problema}
              </p>
            )}
            {confirmando ? (
              <>
                <Boton ancho cargando={saliendo} onClick={() => void salir()}>
                  Sí, salir de la mesa
                </Boton>
                <Boton ancho variante="fantasma" disabled={saliendo} onClick={() => setConfirmando(false)}>
                  Cancelar
                </Boton>
              </>
            ) : (
              <Boton ancho variante="secundario" onClick={() => setConfirmando(true)}>
                Salir de la mesa
              </Boton>
            )}
          </section>
        )}
      </div>
    </HojaInferior>
  );
}
