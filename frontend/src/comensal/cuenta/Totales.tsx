import estilos from './Cuenta.module.css';
import { pesosDeCentavos } from './formato';

/** Consumo, propina y total. `null`: todavía no elige propina. */
export function Totales({ consumo, propina }: { consumo: number; propina: number | null }) {
  const total = consumo + (propina ?? 0);
  return (
    <dl className={estilos.totales}>
      <div className={estilos.fila}>
        <dt>Consumo</dt>
        <dd data-testid="consumo">{pesosDeCentavos(consumo)}</dd>
      </div>
      <div className={estilos.fila}>
        <dt>Propina</dt>
        <dd data-testid="propina">{propina === null ? 'sin elegir' : pesosDeCentavos(propina)}</dd>
      </div>
      <div className={`${estilos.fila} ${estilos.granTotal}`}>
        <dt>Total</dt>
        <dd data-testid="total">{pesosDeCentavos(total)}</dd>
      </div>
    </dl>
  );
}
