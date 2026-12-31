import estilos from './Cuenta.module.css';
import { pesosDeCentavos } from './formato';
import type { CuentaComensal, Partida } from './servicioCuenta';

/** Lo que le toca a este comensal de una partida: la suma de sus filas del reparto (`consumo_centavos` suma esas partes). */
export const miParteDe = (p: Partida, miembroId: string): number =>
  p.responde.filter((r) => r.miembro_id === miembroId).reduce((t, r) => t + r.importe_centavos, 0);

/** Lo que consumí, platillo por platillo, con mi parte y lo que canceló el personal. `subtitulo`: de quién es, junto a otra cuenta. */
export function Consumo({ cuenta, subtitulo }: { cuenta: CuentaComensal; subtitulo?: string }) {
  return (
    <section aria-label="Desglose" className={estilos.seccion}>
      {subtitulo && <h2 className={estilos.subtitulo}>{subtitulo}</h2>}
      <Partidas partidas={cuenta.partidas} miembroId={cuenta.miembro_id} />
    </section>
  );
}

function Partidas({ partidas, miembroId }: { partidas: Partida[]; miembroId: string }) {
  const vigentes = partidas.filter((p) => p.estado === 'vigente');
  const canceladas = partidas.filter((p) => p.estado !== 'vigente');
  if (vigentes.length === 0 && canceladas.length === 0) return <p className={estilos.estado}>Todavía no hay platillos en tu cuenta.</p>;
  return (
    <ul className={estilos.partidas} aria-label="Lo que consumiste">
      {vigentes.map((p) => (
        <li key={p.item_id} className={estilos.fila}>
          <span>
            {p.cantidad} × {p.nombre}
            {p.notas ? <span className={estilos.nota}> · {p.notas}</span> : null}
          </span>
          <span className={estilos.importe}>
            {pesosDeCentavos(miParteDe(p, miembroId))}
            {miParteDe(p, miembroId) !== p.subtotal_centavos && <span className={estilos.nota}> · tu parte de {pesosDeCentavos(p.subtotal_centavos)}</span>}
          </span>
        </li>
      ))}
      {canceladas.map((p) => (
        <li key={p.item_id} className={`${estilos.fila} ${estilos.cancelada}`}>
          <span>
            {p.cantidad} × {p.nombre} <span className={estilos.nota}>(cancelado por el personal)</span>
          </span>
          <span className={estilos.importe}>no se cobra</span>
        </li>
      ))}
    </ul>
  );
}
