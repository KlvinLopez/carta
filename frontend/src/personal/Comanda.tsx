import { useId } from 'react';

import { Avatar, Boton, Chip, Rotulo, Tarjeta, useEnfriamientoTrasCambio } from '../compartido/componentes';
import { minutosDesde, textoMinutos } from './estado';
import estilos from './Personal.module.css';
import type { ComandaOp, LlamadaOp, MesaDetalleOp, ServicioPiso } from './servicio';
import { dinero } from './textos';

const ETIQUETA_COMANDA = { abierta: 'Nueva', atendida: 'En cocina', servida: 'Servida', cancelada: 'Cancelada' } as const;

interface PropsComanda {
  comanda: ComandaOp;
  /** La más vieja sin atender: su «Atender» se queda al pie mientras se lee. Los demás, al final de su tarjeta. */
  fija: boolean;
  ahora: number;
  haciendo: ReadonlySet<string>;
  servicio: ServicioPiso;
  puedeCancelar: boolean;
  onAccion: (clave: string, hacer: () => Promise<ComandaOp | LlamadaOp | MesaDetalleOp>) => Promise<void>;
  /** En la mesa; en «Pedidos» cancelar un platillo se queda en ella. */
  onCancelar?: (itemId: string) => void;
  /**
   * En «Pedidos», donde se juntan las de todas las mesas y se ven varias a la vez: la suya va delante y tocar la tarjeta
   * lleva a ella. Va apretada: lo de la comanda en una línea, sin total (B70) y sin el círculo de cada persona.
   */
  mesa?: { numero: number; alAbrir: () => void };
  /** Recién llegada (AC-13.2): en la mesa la resaltan sus avisos; en «Pedidos», como en la lista, la tarjeta. */
  resaltada?: boolean;
}

export function Comanda({ comanda, fija, ahora, haciendo, servicio, puedeCancelar, onAccion, onCancelar, mesa, resaltada }: PropsComanda) {
  // «Atender» y «Servida» comparten botón y lugar: un toque que llega justo después del cambio no ejecuta la acción contraria.
  const enfriando = useEnfriamientoTrasCambio(comanda.estado);
  const pendiente = comanda.estado === 'abierta';
  const enCocina = comanda.estado === 'atendida';
  const idCuando = useId();
  const idMesa = useId();
  /** Cómo se nombra: en «Pedidos» hay una «Comanda 1» por mesa. */
  const nombre = mesa ? `Mesa ${mesa.numero}, comanda ${comanda.secuencia}` : `Comanda ${comanda.secuencia}`;
  const descripcion = [enCocina ? idCuando : null, mesa ? idMesa : null].filter(Boolean).join(' ');
  // Desde que llegó, no desde que la atendieron: por eso no va en el chip, que en «Mesas» cuenta lo otro.
  const hace = textoMinutos(minutosDesde(comanda.creada_en, ahora));
  const atendio = comanda.atendida_por ? `atendió ${comanda.atendida_por}` : null;
  const telefonos =
    comanda.telefonos_en_la_mesa == null ? null : comanda.telefonos_en_la_mesa === 1 ? '1 teléfono en la mesa' : `${comanda.telefonos_en_la_mesa} teléfonos en la mesa`;
  const estado = (
    <>
      <Chip tono={comanda.estado === 'abierta' ? 'vino' : comanda.estado === 'atendida' ? 'dorado' : 'neutro'}>{ETIQUETA_COMANDA[comanda.estado]}</Chip>
      {/* El paso de «Nueva» a «En cocina» a «Servida» se anuncia (un cambio en una región viva; no al montarse). */}
      <span className={estilos.soloLectores} role="status">
        {nombre}: {ETIQUETA_COMANDA[comanda.estado]}
      </span>
    </>
  );
  return (
    <Tarjeta
      className={`${estilos.comanda} ${mesa ? estilos.deLaLista : ''} ${resaltada ? estilos.resaltada : ''}`}
      data-resaltada={resaltada || undefined}
      aria-label={nombre}
      data-ancla={`comanda:${comanda.id}:${pendiente ? 'pendiente' : 'vista'}`}
      data-aviso={pendiente ? comanda.id : undefined}
      tabIndex={-1}
    >
      {resaltada && <span className={estilos.alerta} aria-hidden="true" />}
      {mesa ? (
        <>
          <div className={estilos.comandaCabeza}>
            <button id={idMesa} type="button" className={`${estilos.abrirTarjeta} ${estilos.mesaDelPedido}`} onClick={mesa.alAbrir}>
              Mesa {mesa.numero}
            </button>
            {estado}
          </div>
          {/* Una sola línea que se parte sola: cada número va pegado a lo que cuenta, y el punto, a lo de antes. */}
          <span className={estilos.nota}>{[hace, `Comanda ${comanda.secuencia}`, atendio, telefonos].filter(Boolean).join('\u00a0· ').replace(/(\d) /g, '$1\u00a0')}</span>
        </>
      ) : (
        <>
          <div className={estilos.comandaCabeza}>
            <strong>Comanda {comanda.secuencia}</strong>
            {estado}
          </div>
          <span className={estilos.nota}>
            {hace}
            {atendio ? ` · ${atendio}` : ''}
          </span>
          {telefonos && <span className={estilos.nota}>{telefonos}</span>}
        </>
      )}
      {comanda.confirma_en_la_mesa && (
        <Chip tono="dorado" className={mesa ? estilos.aSuAncho : ''}>
          Confirma en la mesa
        </Chip>
      )}
      {comanda.por_comensal.map((p) => (
        <div key={p.miembro_id} className={estilos.comensal}>
          <h4>
            {!mesa && <Avatar nombre={p.alias} tamano="chico" />} {p.alias}
          </h4>
          <ul>
            {p.items.map((i) => (
              <li key={i.item_id} className={i.estado === 'cancelado_personal' ? estilos.cancelado : undefined}>
                {i.cantidad} × {i.nombre}
                {i.notas && <span className={estilos.nota}> — {i.notas}</span>}
                {i.estado === 'cancelado_personal' && <span className={estilos.nota}> (cancelado)</span>}
                {i.estado === 'vigente' && comanda.estado === 'abierta' && puedeCancelar && (
                  <Boton compacto variante="fantasma" aria-label={`Cancelar ${i.nombre} de ${p.alias}`} onClick={() => onCancelar?.(i.item_id)}>
                    Cancelar
                  </Boton>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {!mesa && <span className={estilos.total}>Total estimado {dinero(comanda.total_estimado)}</span>}
      {/* El mismo botón con otro rótulo («Atender» → «Servida»): el cambio de estado se ve sin que la pantalla se mueva. */}
      {(comanda.estado === 'abierta' || comanda.estado === 'atendida') && (
        <div className={estilos.pieComanda} data-fijo={fija || undefined}>
          <Boton
            ancho
            variante={comanda.estado === 'abierta' ? 'primario' : 'secundario'}
            cargando={haciendo.has(comanda.id)}
            conservarFoco
            aria-describedby={descripcion || undefined}
            onClick={() => {
              if (enfriando()) return;
              void onAccion(comanda.id, () => (comanda.estado === 'abierta' ? servicio.atenderComanda(comanda.id) : servicio.servirComanda(comanda.id)));
            }}
          >
            <Rotulo>{comanda.estado === 'abierta' ? 'Atender' : 'Servida'}</Rotulo>
          </Boton>
          {/* «Servida» se leía como un estado (AC-13.8): va debajo, para que el botón no cambie de lugar. */}
          {enCocina && (
            <p id={idCuando} className={`${estilos.nota} ${estilos.cuandoTocar}`}>
              Tócalo cuando la lleves a la mesa.
            </p>
          )}
        </div>
      )}
    </Tarjeta>
  );
}
