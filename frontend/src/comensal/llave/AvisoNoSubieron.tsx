import estilos from './Llave.module.css';

/**
 * Lo armado antes de unirse que no subió a la orden (AC-42.6, `no_subieron`): el platillo ya no está en el menú, se agotó o
 * pasa del tope de piezas. Se dice una vez, con el nombre de cada uno; el teléfono ya lo quitó de lo armado.
 */
export function AvisoNoSubieron({ nombres, onCerrar }: { nombres: string[]; onCerrar: () => void }) {
  if (nombres.length === 0) return null;
  return (
    <div className={estilos.avisos}>
      <div className={estilos.tarjeta} role="status">
        <p className={estilos.tarjetaTexto}>
          {nombres.length === 1 ? 'No pudimos subir a tu orden:' : 'No pudimos subir a tu orden:'} {nombres.join(', ')}. Ya no se puede pedir o pasa del límite de piezas; si lo quieres, habla con tu mesero.
        </p>
        <div className={estilos.acciones}>
          <button type="button" className={estilos.accion} onClick={onCerrar}>
            Entendido
          </button>
        </div>
      </div>
    </div>
  );
}
