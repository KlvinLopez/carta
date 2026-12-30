import { MAX_NOTA } from '../orden/nota';
import { textoDeNotasPerdidas } from '../orden/textos';
import estilos from './Llave.module.css';
import { PilaDeAvisos } from './PilaDeAvisos';

/**
 * Lo armado antes de unirse que no subió a la orden, con el nombre de cada uno; se dice una vez y el teléfono ya lo quitó de
 * lo armado. Son dos motivos: lo que rechazó el servidor (AC-42.6, `no_subieron`: ya no está en el menú, se agotó o pasa del
 * tope de piezas) y lo que el teléfono no mandó porque su nota no cabe (AC-10.1). En el mismo sitio, para que no se tapen,
 * las notas escritas que no llegaron antes de que la orden dejara de armarse (AC-10.6), con su propio «Entendido».
 */
export function AvisoNoSubieron({ nombres, notaLarga = [], onCerrar, notasPerdidas = [], onEntendidoPerdidas }: { nombres: string[]; notaLarga?: string[]; onCerrar: () => void; notasPerdidas?: string[]; onEntendidoPerdidas?: () => void }) {
  const sinSubir = nombres.length > 0 || notaLarga.length > 0;
  if (!sinSubir && notasPerdidas.length === 0) return null;
  return (
    <PilaDeAvisos>
      {notasPerdidas.length > 0 && (
        <div className={estilos.tarjeta} role="alert">
          <p className={estilos.tarjetaTexto}>{textoDeNotasPerdidas(notasPerdidas)}</p>
          <div className={estilos.acciones}>
            <button type="button" className={estilos.accion} onClick={onEntendidoPerdidas}>
              Entendido
            </button>
          </div>
        </div>
      )}
      {sinSubir && (
        <div className={estilos.tarjeta} role="status">
          {nombres.length > 0 && (
            <p className={estilos.tarjetaTexto}>
              No pudimos subir a tu orden: {nombres.join(', ')}. Ya no se puede pedir o pasa del límite de piezas; si lo quieres, habla con tu mesero.
            </p>
          )}
          {notaLarga.length > 0 && (
            <p className={estilos.tarjetaTexto}>
              {notaLarga.length === 1
                ? `No subimos ${notaLarga[0]} a tu orden: su nota pasa de ${MAX_NOTA} letras. Agrégalo otra vez con una más corta.`
                : `No subimos ${notaLarga.join(', ')} a tu orden: sus notas pasan de ${MAX_NOTA} letras. Agrégalos otra vez con notas más cortas.`}
            </p>
          )}
          <div className={estilos.acciones}>
            <button type="button" className={estilos.accion} onClick={onCerrar}>
              Entendido
            </button>
          </div>
        </div>
      )}
    </PilaDeAvisos>
  );
}
