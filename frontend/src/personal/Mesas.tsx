import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';

import { ErrorApi } from '../compartido/http';
import { Boton, Chip, Tarjeta, type TonoChip } from '../compartido/componentes';
import { comandaEnCurso, ETIQUETA_ESTADO, estadoVisual, minutosDesde, textoMinutos, type EstadoVisual } from './estado';
import estilos from './Personal.module.css';
import type { ServicioOp } from './servicio';
import type { Piso } from './usePiso';
import { textoDeFallo } from './textos';

const TONO: Record<EstadoVisual, TonoChip> = {
  libre: 'neutro',
  armando: 'neutro',
  lista: 'vino',
  atendida: 'dorado',
  cuenta_cerrada: 'exito',
  pagada: 'exito',
};

interface Props {
  servicio: ServicioOp;
  piso: Piso;
  ahora: number;
  alNoAutorizado: () => void;
}

/** Llamadas arriba (con resaltado) y la lista de mesas con su estado por color y el tiempo desde la comanda. */
export function Mesas({ servicio, piso, ahora, alNoAutorizado }: Props) {
  const navegar = useNavigate();
  const { slug = '' } = useParams<{ slug: string }>();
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
      if (error instanceof ErrorApi && error.estado === 401) return alNoAutorizado();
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
              <div>
                <strong>Mesa {l.mesa_numero} llama</strong>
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
                const estado = estadoVisual(m, piso.comandas?.comandas);
                const comanda = comandaEnCurso(m, piso.comandas?.comandas);
                const resaltada = piso.resaltadas.has(m.id);
                return (
                  <Tarjeta
                    key={m.id}
                    className={`${estilos.mesa} ${resaltada ? estilos.resaltada : ''}`}
                    data-estado={estado}
                    data-resaltada={resaltada || undefined}
                    onClick={() => navegar(`/staff/${encodeURIComponent(slug)}/mesa/${m.id}`)}
                    aria-label={`Mesa ${m.numero}, ${ETIQUETA_ESTADO[estado]}`}
                  >
                    <span className={estilos.mesaNumero}>{m.numero}</span>
                    <Chip tono={TONO[estado]}>{ETIQUETA_ESTADO[estado]}</Chip>
                    {m.comensales > 0 && (
                      <span className={estilos.mesaDatos}>
                        {m.comensales} {m.comensales === 1 ? 'comensal' : 'comensales'}
                        {estado === 'armando' ? ` · ${m.listos} listos` : ''}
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
