import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useMatch, useNavigate } from 'react-router-dom';

import { ErrorApi } from '../compartido/http';
import { Boton, Chip, Tarjeta, useEnfriamientoTrasCambio, type TonoChip } from '../compartido/componentes';
import { yaSobra, type DeOtrasMesas, type Dicho } from './deOtrasMesas';
import { estatusDe, faseDe, minutosDesde, rotulosDeFase, textoMinutos, type EstadoVisual } from './estado';
import { lineaDePagosPorRevisar, type PagosSinRegistrar } from './pagosSinRegistrar';
import estilos from './Personal.module.css';
import { useRutasPiso } from './rutasPiso';
import type { LlamadaOp, MesaOp, ServicioPiso } from './servicio';
import { avisoSinMoverse, desdeUltimaAccion, minutosPorRevisar } from './sinMovimiento';
import type { Piso } from './usePiso';
import { ESPERA_ANTES_DE_DECIRLO_MS, falloDeLaLista, sinRespuesta, type AccionDeLaLista } from './textos';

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

/**
 * [supuesto] 600 ms, como al validar un pago: cuánto ignoran los toques las filas sin movimiento justo después de moverse.
 * **Dato por conseguir:** los intervalos entre toques del piloto (T-4.7).
 */
export const ESPERA_TRAS_MOVERSE_MS = 600;

interface Props {
  servicio: ServicioPiso;
  piso: Piso;
  pagos: PagosSinRegistrar;
  /** Lo que contesta una acción cuando la lista ya no se ve. */
  deOtras: DeOtrasMesas;
  ahora: number;
  alNoAutorizado: (error?: unknown) => void;
  /** Lo que la app del personal pone entre lo urgente y la rejilla (los avisos); el panel del dueño no pone nada. */
  antesDeLasMesas?: ReactNode;
}

/** Llamadas arriba (con resaltado), las mesas sin movimiento que piden que alguien las revise y la lista de mesas con su fase, su reloj y su estatus por color. */
export function Mesas({ servicio, piso, pagos, deOtras, ahora, alNoAutorizado, antesDeLasMesas }: Props) {
  const navegar = useNavigate();
  const rutas = useRutasPiso();
  /** La llamada o la mesa cuya acción está en camino. */
  const [atendiendo, setAtendiendo] = useState<string | null>(null);
  /** Lo que contestó la última acción, con su mesa delante: aquí se ven todas. */
  const [contestado, setContestado] = useState<Exclude<Dicho, { tipo: 'pago' }> | null>(null);
  const llamadas = (piso.comandas?.llamadas ?? []).filter((l) => !l.atendida_en);
  /** ¿Se sigue en la lista? Con una mesa abierta el panel la esconde, o la deja al lado de otra mesa. */
  const enLista = useMatch(rutas.mesas) !== null;
  const seVe = useRef(enLista);
  useLayoutEffect(() => {
    seVe.current = enLista;
    return () => {
      seVe.current = false;
    };
  }, [enLista]);

  /**
   * Una acción de la lista: atender una llamada o «Todo bien» en una mesa. `sobra` dice si con la mesa así ya no hay nada que
   * repetir. Sin respuesta quizá sí se hizo: se relee antes de hablar, y sólo se dice si la lista no lo enseña o tarda.
   */
  async function hacer(clave: string, mesa: { id: string; numero: number }, que: AccionDeLaLista, accion: () => Promise<unknown>, sobra: (mesa: MesaOp) => boolean) {
    setAtendiendo(clave);
    setContestado(null);
    try {
      await accion();
      // Con la línea sana el aviso del servidor trae el cambio; a mano sólo si la línea no está.
      if (!piso.enLinea()) await piso.recargar();
    } catch (error) {
      if (error instanceof ErrorApi && error.estado === 401) return alNoAutorizado(error);
      const { tipo, texto } = falloDeLaLista(error, que);
      const decir = () => {
        const suyo = { mesaId: mesa.id, numero: mesa.numero, texto };
        // «Esta mesa cambió» no sobra al verla cambiada: es lo que explica.
        const dicho = tipo === 'error' ? { ...suyo, tipo, sobra } : { ...suyo, tipo: 'aviso' as const };
        if (seVe.current) setContestado(dicho);
        else deOtras.decir(dicho);
      };
      if (sinRespuesta(error)) {
        await Promise.race([piso.recargar(), new Promise((listo) => setTimeout(listo, ESPERA_ANTES_DE_DECIRLO_MS))]);
        decir();
      } else {
        decir();
        await piso.recargar();
      }
    } finally {
      setAtendiendo(null);
    }
  }

  const mesas = piso.mesas?.mesas ?? [];
  // Al pintar, y no en un efecto: ni un momento con la llamada ya atendida.
  if (contestado && yaSobra(contestado, mesas)) setContestado(null);
  // La que más lleva va arriba. Se ordena por la hora de su última acción, no por los minutos enteros: con éstos dos mesas
  // con menos de un minuto de diferencia se cambiaban de lugar en cada latido (AC-30.14).
  const sinMoverse = mesas
    .flatMap((m) => {
      const minutos = piso.mesas ? minutosPorRevisar(m, piso.mesas.ajustes, ahora) : null;
      return minutos === null || !m.sesion_id ? [] : [{ mesa: m, sesionId: m.sesion_id, minutos, desde: Date.parse(desdeUltimaAccion(m) ?? '') }];
    })
    .sort((a, b) => a.desde - b.desde || a.mesa.numero - b.mesa.numero);
  const porRevisar = [...mesas]
    .sort((a, b) => a.numero - b.numero)
    .flatMap((m) => {
      const linea = lineaDePagosPorRevisar(m, pagos.lista);
      return linea === null ? [] : [{ id: m.id, linea }];
    });
  // Todo lo que mueve las filas de sitio: lo que se pinta encima y las propias filas. Recién movidas no atienden el toque,
  // para que «Todo bien» no caiga en la mesa de al lado.
  const recienMovidas = useEnfriamientoTrasCambio(
    piso.mesas
      ? JSON.stringify([piso.aviso, contestado?.texto, porRevisar.map((p) => p.linea), llamadas.map((l) => l.id), sinMoverse.map((f) => f.mesa.id)])
      : undefined,
    ESPERA_TRAS_MOVERSE_MS,
  );
  const atender = ({ id, mesa_id, mesa_numero }: LlamadaOp) => {
    const habia = llamadas.filter((l) => l.mesa_id === mesa_id).length;
    void hacer(id, { id: mesa_id, numero: mesa_numero }, 'llamada', () => servicio.atenderLlamada(id), (m) => m.llamadas_pendientes < habia);
  };
  const todoBien = (mesa: MesaOp, sesionId: string) => {
    const desde = desdeUltimaAccion(mesa);
    void hacer(mesa.id, mesa, 'todo_bien', () => servicio.todoBien(mesa.id, sesionId), (m) => m.sesion_id !== sesionId || desdeUltimaAccion(m) !== desde);
  };
  if (!piso.mesas) return null;
  const { ajustes } = piso.mesas;
  return (
    <>
      {contestado && (
        <p className={contestado.tipo === 'error' ? estilos.error : estilos.estado} role={contestado.tipo === 'error' ? 'alert' : 'status'}>
          {`Mesa ${contestado.numero}: ${contestado.texto}`}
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
              <Boton compacto cargando={atendiendo === l.id} onClick={() => atender(l)} aria-label={`Atender la llamada de la mesa ${l.mesa_numero}`}>
                Atender
              </Boton>
            </Tarjeta>
          ))}
        </section>
      )}
      {sinMoverse.length > 0 && (
        <section className={estilos.seccion} aria-label="Sin movimiento">
          <h2>Sin movimiento</h2>
          <div className={estilos.quietas}>
            {sinMoverse.map(({ mesa, sesionId, minutos }) => {
              // «Todo bien» también resuelve los «No lo conozco», y desde aquí nadie los ve: con dudas se va a la mesa.
              const conDudas = (mesa.dudas ?? 0) > 0;
              const abrir = () => {
                if (!recienMovidas()) navegar(rutas.mesa(mesa.id));
              };
              return (
                // Dos botones hermanos: dentro de uno, VoiceOver no dejaría llegar a «Todo bien».
                <Tarjeta key={mesa.id} className={estilos.quieta}>
                  <button type="button" className={estilos.abrirMesa} onClick={abrir} aria-label={conDudas ? `Mesa ${mesa.numero} · ${minutos} min, dijeron «No lo conozco», sin moverse` : avisoSinMoverse(mesa.numero, minutos)}>
                    <span>{`Mesa ${mesa.numero} · ${minutos} min`}</span>
                    {conDudas && <span className={estilos.mesaDatos}>Dijeron «No lo conozco»</span>}
                  </button>
                  {conDudas ? (
                    <Boton compacto variante="secundario" onClick={abrir} aria-label={`Revisar la mesa ${mesa.numero}`}>
                      Revisar
                    </Boton>
                  ) : (
                    <Boton
                      compacto
                      cargando={atendiendo === mesa.id}
                      onClick={() => {
                        if (!recienMovidas()) todoBien(mesa, sesionId);
                      }}
                      aria-label={`Todo bien en la mesa ${mesa.numero}`}
                    >
                      Todo bien
                    </Boton>
                  )}
                </Tarjeta>
              );
            })}
          </div>
        </section>
      )}
      {antesDeLasMesas}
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
                const estatus = estatusDe(m, ajustes, ahora);
                // Lo que acompaña a la fase va fuera del botón, como su descripción: el nombre del botón es lo que se ve en
                // él («Mesa 3, En cocina · 5 min»), y toda la tarjeta se sigue tocando (su `::after`) (T-4.69).
                const datos = [
                  aparte,
                  estado !== 'armando' && m.comensales > 0 ? `${m.comensales} ${m.comensales === 1 ? 'comensal' : 'comensales'}` : null,
                  m.avisos_pagado > 0 ? 'Avisó que pagó' : null,
                  m.marcada ? 'Marcada: no había nadie' : null,
                  (m.dudas ?? 0) > 0 ? '«No lo conozco»' : null,
                ].filter((d): d is string => d !== null);
                const idDatos = datos.length > 0 || estatus ? `datos-mesa-${m.id}` : undefined;
                return (
                  <Tarjeta
                    key={m.id}
                    className={`${estilos.mesa} ${resaltada ? estilos.resaltada : ''}`}
                    data-estado={estado}
                    data-resaltada={resaltada || undefined}
                  >
                    {resaltada && <span className={estilos.alerta} aria-hidden="true" />}
                    <button
                      type="button"
                      className={estilos.abrirTarjeta}
                      onClick={() => navegar(rutas.mesa(m.id))}
                      aria-label={`Mesa ${m.numero}, ${chip}`}
                      aria-describedby={idDatos}
                    >
                      <span className={estilos.mesaTitulo}>
                        <span className={estilos.mesaDatos}>Mesa</span> <span className={estilos.mesaNumero}>{m.numero}</span>
                      </span>{' '}
                      <Chip tono={TONO[estado]} className={estilos.fase}>
                        {chip}
                      </Chip>
                    </button>
                    {idDatos && (
                      <div id={idDatos} className={estilos.mesaExtras}>
                        {datos.map((d) => (
                          <span key={d} className={estilos.mesaDatos}>
                            {d}
                          </span>
                        ))}
                        {estatus && (
                          <span className={estilos.estatus} data-estatus={estatus.color}>
                            {estatus.minutos} min sin acciones
                          </span>
                        )}
                      </div>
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
