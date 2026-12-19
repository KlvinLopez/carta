import { useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { ErrorApi } from '../compartido/http';
import { Boton, Chip, Tarjeta, type TonoChip } from '../compartido/componentes';
import { comandaEnCurso, ETIQUETA_ESTADO, estadoVisual, estatusDe, hayRecordatorio, minutosDesde, textoMinutos, type EstadoVisual } from './estado';
import estilos from './Personal.module.css';
import { useRutasPiso } from './rutasPiso';
import type { ServicioPiso } from './servicio';
import type { Piso } from './usePiso';
import { textoDeFallo } from './textos';

const TONO: Record<EstadoVisual, TonoChip> = {
  libre: 'neutro',
  abierta: 'neutro',
  armando: 'neutro',
  lista: 'vino',
  en_cocina: 'dorado',
  atendida: 'neutro',
  cuenta_cerrada: 'exito',
  pagada: 'exito',
};

interface Props {
  servicio: ServicioPiso;
  piso: Piso;
  ahora: number;
  alNoAutorizado: (error?: unknown) => void;
}

/** Llamadas arriba (con resaltado) y la lista de mesas con su estado por color y el tiempo desde la comanda. */
export function Mesas({ servicio, piso, ahora, alNoAutorizado }: Props) {
  const navegar = useNavigate();
  const rutas = useRutasPiso();
  const [atendiendo, setAtendiendo] = useState<string | null>(null);
  const [fallo, setFallo] = useState<string | null>(null);
  const llamadas = (piso.comandas?.llamadas ?? []).filter((l) => !l.atendida_en);

  async function atender(id: string) {
    setAtendiendo(id);
    setFallo(null);
    try {
      await servicio.atenderLlamada(id);
      // Con la línea sana el aviso del servidor trae el cambio; a mano sólo si la línea no está.
      if (!piso.enLinea()) await piso.recargar();
    } catch (error) {
      if (error instanceof ErrorApi && error.estado === 401) return alNoAutorizado(error);
      setFallo(textoDeFallo(error));
      await piso.recargar();
    } finally {
      setAtendiendo(null);
    }
  }

  if (!piso.mesas) return null;
  const { mesas } = piso.mesas;
  return (
    <>
      {fallo && (
        <p className={estilos.error} role="alert">
          {fallo}
        </p>
      )}
      {llamadas.length > 0 && (
        <section className={estilos.seccion} aria-label="Llamadas">
          <h2>Llamadas</h2>
          {llamadas.map((l) => (
            <Tarjeta key={l.id} className={`${estilos.llamada} ${piso.resaltadas.has(l.id) ? estilos.resaltada : ''}`} data-resaltada={piso.resaltadas.has(l.id) || undefined}>
              {piso.resaltadas.has(l.id) && <span className={estilos.alerta} aria-hidden="true" />}
              <div>
                <strong>{l.motivo === 'mesa_por_limpiar' ? `Mesa ${l.mesa_numero}: alguien quiere sentarse. Márcala limpia` : `Mesa ${l.mesa_numero} llama`}</strong>
                <span>{textoMinutos(minutosDesde(l.creada_en, ahora))}</span>
              </div>
              {l.motivo === 'mesa_por_limpiar' ? (
                <Boton compacto onClick={() => navegar(rutas.mesa(l.mesa_id))} aria-label={`Ir a la mesa ${l.mesa_numero} para marcarla limpia`}>
                  Ir a la mesa
                </Boton>
              ) : (
                <Boton compacto cargando={atendiendo === l.id} onClick={() => void atender(l.id)} aria-label={`Atender la llamada de la mesa ${l.mesa_numero}`}>
                  Atender
                </Boton>
              )}
            </Tarjeta>
          ))}
        </section>
      )}
      <section className={estilos.seccion} aria-label="Mesas">
        <h2>Mesas</h2>
        {mesas.length === 0 ? (
          <p className={estilos.vacio}>Todavía no hay mesas. El dueño las crea desde su panel.</p>
        ) : (
          <div className={estilos.rejilla}>
            {[...mesas]
              .sort((a, b) => a.numero - b.numero)
              .map((m) => {
                const estado = estadoVisual(m, piso.comandas?.comandas);
                const comanda = comandaEnCurso(m, piso.comandas?.comandas);
                const resaltada = piso.resaltadas.has(m.id);
                const estatus = estatusDe(m, piso.mesas!.ajustes, ahora);
                const recordar = hayRecordatorio(estatus, piso.mesas!.ajustes);
                return (
                  <Tarjeta
                    key={m.id}
                    className={`${estilos.mesa} ${resaltada ? estilos.resaltada : ''}`}
                    data-estado={estado}
                    data-resaltada={resaltada || undefined}
                    onClick={() => navegar(rutas.mesa(m.id))}
                    aria-label={`Mesa ${m.numero}, ${ETIQUETA_ESTADO[estado]}`}
                  >
                    {resaltada && <span className={estilos.alerta} aria-hidden="true" />}
                    <span className={estilos.mesaNumero}>{m.numero}</span>
                    <Chip tono={TONO[estado]}>{ETIQUETA_ESTADO[estado]}</Chip>
                    {m.comensales > 0 && (
                      <span className={estilos.mesaDatos}>
                        {estado === 'cuenta_cerrada' || estado === 'pagada'
                          ? `${m.comensales} ${m.comensales === 1 ? 'comensal' : 'comensales'}`
                          : `${m.listos} de ${m.comensales} listos`}
                      </span>
                    )}
                    {m.solicitudes_pendientes > 0 && (
                      <span className={estilos.mesaDatos}>{m.solicitudes_pendientes === 1 ? '1 solicitud' : `${m.solicitudes_pendientes} solicitudes`}</span>
                    )}
                    {m.avisos_pagado > 0 && <span className={estilos.mesaDatos}>Avisó que pagó</span>}
                    {m.llave_en_curso && Date.parse(m.llave_en_curso.vence_en) > ahora && (
                      <span className={estilos.mesaDatos}>
                        Entraron {m.llave_en_curso.entradas} de {m.llave_en_curso.cupo}
                      </span>
                    )}
                    {m.marcada && <span className={estilos.mesaDatos}>Marcada: no había nadie</span>}
                    {(m.dudas ?? 0) > 0 && <span className={estilos.mesaDatos}>«No lo conozco»</span>}
                    {estatus && (
                      <span className={estilos.estatus} data-estatus={estatus.color}>
                        {estatus.minutos} min sin acciones{recordar ? ' · ¿todo bien?' : ''}
                      </span>
                    )}
                    {comanda && <span className={estilos.mesaDatos}>{textoMinutos(minutosDesde(comanda.creada_en, ahora))}</span>}
                  </Tarjeta>
                );
              })}
          </div>
        )}
      </section>
    </>
  );
}
