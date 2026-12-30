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
  onCancelar: (itemId: string) => void;
}

export function Comanda({ comanda, fija, ahora, haciendo, servicio, puedeCancelar, onAccion, onCancelar }: PropsComanda) {
  // «Atender» y «Servida» comparten botón y lugar: un toque que llega justo después del cambio no ejecuta la acción contraria.
  const enfriando = useEnfriamientoTrasCambio(comanda.estado);
  const pendiente = comanda.estado === 'abierta';
  const enCocina = comanda.estado === 'atendida';
  const idCuando = useId();
  return (
    <Tarjeta
      className={estilos.comanda}
      aria-label={`Comanda ${comanda.secuencia}`}
      data-ancla={`comanda:${comanda.id}:${pendiente ? 'pendiente' : 'vista'}`}
      data-aviso={pendiente ? comanda.id : undefined}
      tabIndex={-1}
    >
      <div className={estilos.comandaCabeza}>
        <strong>Comanda {comanda.secuencia}</strong>
        <Chip tono={comanda.estado === 'abierta' ? 'vino' : comanda.estado === 'atendida' ? 'dorado' : 'neutro'}>{ETIQUETA_COMANDA[comanda.estado]}</Chip>
        {/* El paso de «Nueva» a «En cocina» a «Servida» se anuncia (un cambio en una región viva; no al montarse). */}
        <span className={estilos.soloLectores} role="status">
          Comanda {comanda.secuencia}: {ETIQUETA_COMANDA[comanda.estado]}
        </span>
      </div>
      <span className={estilos.nota}>
        {textoMinutos(minutosDesde(comanda.creada_en, ahora))}
        {comanda.atendida_por ? ` · atendió ${comanda.atendida_por}` : ''}
      </span>
      {comanda.telefonos_en_la_mesa != null && (
        <span className={estilos.nota}>{comanda.telefonos_en_la_mesa === 1 ? '1 teléfono en la mesa' : `${comanda.telefonos_en_la_mesa} teléfonos en la mesa`}</span>
      )}
      {comanda.confirma_en_la_mesa && <Chip tono="dorado">Confirma en la mesa</Chip>}
      {comanda.por_comensal.map((p) => (
        <div key={p.miembro_id} className={estilos.comensal}>
          <h4>
            <Avatar nombre={p.alias} tamano="chico" /> {p.alias}
          </h4>
          <ul>
            {p.items.map((i) => (
              <li key={i.item_id} className={i.estado === 'cancelado_personal' ? estilos.cancelado : undefined}>
                {i.cantidad} × {i.nombre}
                {i.notas && <span className={estilos.nota}> — {i.notas}</span>}
                {i.estado === 'cancelado_personal' && <span className={estilos.nota}> (cancelado)</span>}
                {i.estado === 'vigente' && comanda.estado === 'abierta' && puedeCancelar && (
                  <Boton compacto variante="fantasma" aria-label={`Cancelar ${i.nombre} de ${p.alias}`} onClick={() => onCancelar(i.item_id)}>
                    Cancelar
                  </Boton>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
      <span className={estilos.total}>Total estimado {dinero(comanda.total_estimado)}</span>
      {/* El mismo botón con otro rótulo («Atender» → «Servida»): el cambio de estado se ve sin que la pantalla se mueva. */}
      {(comanda.estado === 'abierta' || comanda.estado === 'atendida') && (
        <div className={estilos.pieComanda} data-fijo={fija || undefined}>
          <Boton
            ancho
            variante={comanda.estado === 'abierta' ? 'primario' : 'secundario'}
            cargando={haciendo.has(comanda.id)}
            conservarFoco
            aria-describedby={enCocina ? idCuando : undefined}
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
