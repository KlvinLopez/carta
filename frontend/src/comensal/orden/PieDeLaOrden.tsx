import { Boton, Rotulo, useEnfriamientoTrasCambio } from '../../compartido/componentes';
import type { SesionEstado } from '../entrada/servicio';
import { aQuienSeEspera } from '../mesa/aQuienSeEspera';
import { ESPERA_TRAS_CRECER_MS } from '../mesa/esperas';
import { PieDePagina, useSeMueveSola } from '../mesa/Pagina';
import estilos from './Orden.module.css';
import { pesos } from './textos';
import { useFocoQueVuelve } from './useFocoQueVuelve';
import type { ControladorOrden } from './useOrden';

export interface PropsPieDeLaOrden {
  controlador: ControladorOrden;
  /** La mesa, para saber a quién se espera. */
  estado: SesionEstado | null;
  /** Sin mesa todavía (AC-42.1): la orden sólo vive en este teléfono y el botón es «Unirme a la mesa». */
  previa?: { numeroMesa: number; onUnirme: () => void };
  /** Una nota no cabe: no se confirma, se va a su campo (AC-10.1). */
  onNotaLarga: (itemId: string) => void;
}

/** El botón de mi orden, siempre a la vista: confirmar, cambiarla o unirme. Sin orden que confirmar no hay pie. */
export function PieDeLaOrden({ controlador, estado, previa, onNotaLarga }: PropsPieDeLaOrden) {
  const { orden } = controlador;
  const armando = orden?.estado === 'armando';
  // «Confirmar» y «Cambiar orden» comparten botón y lugar: un toque que llega justo después del cambio no hace lo contrario (AC-50.26).
  const enfriando = useEnfriamientoTrasCambio(orden ? armando : undefined, ESPERA_TRAS_CRECER_MS);
  // Una orden confirmada y vacía es «No voy a pedir»: su «Deshacer» va junto a lo que dice (`MisPlatillos`). Vacía, sin botón.
  const hayPie = previa ? armando : Boolean(orden?.items.length) && (armando || orden?.estado === 'confirmada');
  useSeMueveSola(hayPie); // al llegar tapa lo que había ahí abajo
  const foco = useFocoQueVuelve(controlador.enCierre);
  const otros = estado ? aQuienSeEspera(estado).otros : null;
  const espera = armando || !hayPie ? '' : otros ? `Esperando a ${otros}…` : 'Tu orden está confirmada. Esperamos a los demás para enviarla al mesero.';
  useSeMueveSola(hayPie && !armando ? espera : undefined); // quien confirma cambia la frase de encima del botón
  if (!orden || !hayPie) return null;
  // Sólo con más gente en la mesa: a solas no hay de quién más esperar.
  const soloFaltoYo = estado !== null && estado.total_miembros > 1 && otros === null;
  const rotulo = armando ? `${soloFaltoYo ? 'Confirmar. Sólo faltas tú' : 'Confirmar mi orden'} ·\u00a0${pesos(orden.subtotal)}` : 'Cambiar orden';
  return (
    <PieDePagina>
      {previa ? (
        <Boton ancho onClick={previa.onUnirme} disabled={orden.items.length === 0}>
          Unirme a la mesa {previa.numeroMesa}
        </Boton>
      ) : (
        <>
          {/* Siempre montado, vacío mientras se arma: así el lector de pantalla oye a quién se espera. */}
          <p className={estilos.espera} role="status">
            {espera}
          </p>
          {/* El mismo botón con otro rótulo (AC-50.11; deshacer, AC-11.3, mientras no salga la comanda). */}
          <Boton
            ancho
            className={estilos.pieBoton}
            variante={armando ? 'primario' : 'secundario'}
            icono={
              armando ? undefined : (
                <svg className={estilos.lapiz} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                  <path d="M4 20h4L19 9l-4-4L4 16zM13.500 6.500l4 4" />
                </svg>
              )
            }
            onClick={() => {
              if (enfriando()) return;
              if (!armando) return void controlador.deshacer();
              const larga = controlador.notaQueNoCabe();
              if (larga !== null) onNotaLarga(larga);
              else void controlador.confirmar();
            }}
            disabled={controlador.enCierre}
            {...foco}
            data-alterna="confirmar"
          >
            <Rotulo>{rotulo}</Rotulo>
          </Boton>
        </>
      )}
    </PieDePagina>
  );
}
