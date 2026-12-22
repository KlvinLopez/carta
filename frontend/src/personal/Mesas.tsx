import { useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { ErrorApi } from '../compartido/http';
import { Boton, Chip, Tarjeta, type TonoChip } from '../compartido/componentes';
import { ETIQUETA_ESTADO, estatusDe, faseDe, minutosDesde, rotulosDeFase, textoMinutos, type EstadoVisual } from './estado';
import { lineaDePagosPorRevisar, type PagosSinRegistrar } from './pagosSinRegistrar';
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
  pagos: PagosSinRegistrar;
  ahora: number;
  alNoAutorizado: (error?: unknown) => void;
}

/** Llamadas arriba (con resaltado) y la lista de mesas con su fase, su reloj y su estatus por color. */
export function Mesas({ servicio, piso, pagos, ahora, alNoAutorizado }: Props) {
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
  const porRevisar = [...mesas]
    .sort((a, b) => a.numero - b.numero)
    .flatMap((m) => {
      const linea = lineaDePagosPorRevisar(m, pagos.lista);
      return linea === null ? [] : [{ id: m.id, linea }];
    });
  return (
    <>
      {fallo && (
        <p className={estilos.error} role="alert">
          {fallo}
        </p>
      )}
      {porRevisar.length > 0 && (
        <section className={estilos.seccion} aria-label="Pagos por revisar">
          {porRevisar.map(({ id, linea }) => (
            <div key={id} role="alert">
              <Tarjeta className={estilos.error} onClick={() => navegar(rutas.mesa(id))}>
                {linea}
              </Tarjeta>
            </div>
          ))}
        </section>
      )}
      {llamadas.length > 0 && (
        <section className={estilos.seccion} aria-label="Llamadas">
          <h2>Llamadas</h2>
          {llamadas.map((l) => (
            <Tarjeta key={l.id} className={`${estilos.llamada} ${piso.resaltadas.has(l.id) ? estilos.resaltada : ''}`} data-resaltada={piso.resaltadas.has(l.id) || undefined}>
              {piso.resaltadas.has(l.id) && <span className={estilos.alerta} aria-hidden="true" />}
              <div>
                <strong>{`Mesa ${l.mesa_numero} llama`}</strong>
                <span>{textoMinutos(minutosDesde(l.creada_en, ahora))}</span>
              </div>
              <Boton compacto cargando={atendiendo === l.id} onClick={() => void atender(l.id)} aria-label={`Atender la llamada de la mesa ${l.mesa_numero}`}>
                Atender
              </Boton>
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
                const fase = faseDe(m, piso.comandas?.comandas, ahora);
                const estado = fase.estado;
                const { chip, aparte } = rotulosDeFase(fase, m);
                const resaltada = piso.resaltadas.has(m.id);
                const estatus = estatusDe(m, piso.mesas!.ajustes, ahora);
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
                    <Chip tono={TONO[estado]} className={estilos.fase}>
                      {chip}
                    </Chip>
                    {aparte && <span className={estilos.mesaDatos}>{aparte}</span>}
                    {estado !== 'armando' && m.comensales > 0 && (
                      <span className={estilos.mesaDatos}>{`${m.comensales} ${m.comensales === 1 ? 'comensal' : 'comensales'}`}</span>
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
                        {estatus.minutos} min sin acciones
                      </span>
                    )}
                  </Tarjeta>
                );
              })}
          </div>
        )}
      </section>
    </>
  );
}
