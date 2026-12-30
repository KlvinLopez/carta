import { Boton, Rotulo, useEnfriamientoTrasCambio } from '../../compartido/componentes';
import { PieDePagina, useSeMueveSola } from '../mesa/Pagina';
import type { ControladorOrden } from './useOrden';

export interface PropsPieDeLaOrden {
  controlador: ControladorOrden;
  /** Sin mesa todavía (AC-42.1): la orden sólo vive en este teléfono y el botón es «Unirme a la mesa». */
  previa?: { numeroMesa: number; onUnirme: () => void };
  /** Una nota no cabe: no se confirma, se va a su campo (AC-10.1). */
  onNotaLarga: (itemId: string) => void;
}

/** El botón de mi orden, siempre a la vista: confirmar, deshacer o unirme. Sin orden que confirmar no hay pie. */
export function PieDeLaOrden({ controlador, previa, onNotaLarga }: PropsPieDeLaOrden) {
  const { orden } = controlador;
  const armando = orden?.estado === 'armando';
  // «Confirmar» y «Deshacer» comparten botón y lugar: un toque que llega justo después del cambio no ejecuta el contrario.
  const enfriando = useEnfriamientoTrasCambio(orden ? armando : undefined);
  // Una orden confirmada y vacía es «No voy a pedir»: su «Deshacer» va junto a lo que dice (`MisPlatillos`).
  const hayPie = armando || (orden?.estado === 'confirmada' && orden.items.length > 0);
  useSeMueveSola(hayPie); // al llegar tapa lo que había ahí abajo
  if (!orden || !hayPie) return null;
  return (
    <PieDePagina>
      {previa ? (
        <Boton ancho onClick={previa.onUnirme} disabled={orden.items.length === 0}>
          Unirme a la mesa {previa.numeroMesa}
        </Boton>
      ) : (
        // El mismo botón con otro rótulo: «Confirmar mi orden» ↔ «Deshacer confirmación» (AC-11.3, mientras no salga la comanda).
        <Boton
          ancho
          variante={armando ? 'primario' : 'secundario'}
          onClick={() => {
            if (enfriando()) return;
            if (!armando) return void controlador.deshacer();
            const larga = controlador.notaQueNoCabe();
            if (larga !== null) onNotaLarga(larga);
            else void controlador.confirmar();
          }}
          disabled={controlador.enCierre}
          data-alterna="confirmar"
        >
          <Rotulo>{armando ? 'Confirmar mi orden' : 'Deshacer confirmación'}</Rotulo>
        </Boton>
      )}
    </PieDePagina>
  );
}
