import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';

import { Avatar, Boton, Chip, Tarjeta } from '../compartido/componentes';
import { ErrorApi } from '../compartido/http';
import { Cargando } from '../compartido/pantalla/Cargando';
import { ETIQUETA_ESTADO, estadoVisual, minutosDesde, textoMinutos } from './estado';
import estilos from './Personal.module.css';
import type { ComandaOp, LlamadaOp, MesaDetalleOp, ServicioOp } from './servicio';
import { dinero, textoDeFallo } from './textos';
import type { Piso } from './usePiso';

interface Props {
  servicio: ServicioOp;
  piso: Piso;
  ahora: number;
  alNoAutorizado: () => void;
}

type Vista = { fase: 'cargando' } | { fase: 'lista'; detalle: MesaDetalleOp } | { fase: 'no_existe' } | { fase: 'error'; mensaje: string };

/** `/staff/:slug/mesa/:mesaId`: la comanda por comensal con *Atender* y *Servida*. Se vuelve a leer con cada aviso. */
export function DetalleMesa({ servicio, piso, ahora, alNoAutorizado }: Props) {
  const { mesaId = '', slug = '' } = useParams<{ mesaId: string; slug: string }>();
  const navegar = useNavigate();
  const [vista, setVista] = useState<Vista>({ fase: 'cargando' });
  const [haciendo, setHaciendo] = useState<string | null>(null);
  const [fallo, setFallo] = useState<string | null>(null);
  const pedida = useRef(0);

  const cargar = useCallback(
    async (signal?: AbortSignal) => {
      const mio = ++pedida.current;
      try {
        const detalle = await servicio.mesa(mesaId, signal);
        if (mio === pedida.current && !signal?.aborted) setVista({ fase: 'lista', detalle });
      } catch (error) {
        if (signal?.aborted || mio !== pedida.current) return;
        if (error instanceof ErrorApi && error.estado === 401) return alNoAutorizado();
        if (error instanceof ErrorApi && error.estado === 404) return setVista({ fase: 'no_existe' });
        // Con una lectura previa se conserva lo pintado: el aviso de «sin conexión» ya lo da el piso.
        setVista((v) => (v.fase === 'lista' ? v : { fase: 'error', mensaje: textoDeFallo(error) }));
      }
    },
    [servicio, mesaId, alNoAutorizado],
  );

  // Una lectura al abrir y otra con cada lectura que aplicó el piso (por aviso del canal o por su respaldo).
  useEffect(() => {
    const control = new AbortController();
    void cargar(control.signal);
    return () => control.abort();
  }, [cargar, piso.version]);

  /**
   * Una acción de la mesa. Con la línea sana, el servidor avisa y el piso y el detalle se releen **una vez** por ese
   * aviso; mientras, la respuesta de la acción se aplica aquí mismo para que el botón cambie sin esperarlo. Con la
   * línea caída (o si la acción falló) se relee a mano, una vez cada cosa.
   */
  async function accion(clave: string, hacer: () => Promise<ComandaOp | LlamadaOp>) {
    setHaciendo(clave);
    setFallo(null);
    let resultado: ComandaOp | LlamadaOp | null = null;
    try {
      resultado = await hacer();
    } catch (error) {
      if (error instanceof ErrorApi && error.estado === 401) return alNoAutorizado();
      setFallo(textoDeFallo(error));
    } finally {
      setHaciendo(null);
    }
    if (resultado) {
      const hecho = resultado;
      setVista((v) =>
        v.fase !== 'lista'
          ? v
          : {
              fase: 'lista',
              detalle: {
                ...v.detalle,
                comandas: v.detalle.comandas.map((c) => (c.id === hecho.id && 'secuencia' in hecho ? hecho : c)),
                llamadas: v.detalle.llamadas.map((l) => (l.id === hecho.id && !('secuencia' in hecho) ? hecho : l)),
              },
            },
      );
      if (!piso.enLinea()) await piso.recargar();
      return;
    }
    await Promise.all([cargar(), piso.recargar()]);
  }

  if (vista.fase === 'cargando') return <Cargando texto="Abriendo la mesa…" />;
  const volver = (
    <Boton variante="fantasma" compacto onClick={() => navegar(`/staff/${encodeURIComponent(slug)}`)}>
      ← Mesas
    </Boton>
  );
  if (vista.fase === 'no_existe' || vista.fase === 'error') {
    return (
      <section className={estilos.seccion}>
        {volver}
        <p className={vista.fase === 'error' ? estilos.error : estilos.vacio} role="alert">
          {vista.fase === 'error' ? vista.mensaje : 'Esta mesa ya no existe.'}
        </p>
      </section>
    );
  }

  const { detalle } = vista;
  const estado = estadoVisual(detalle.mesa, detalle.comandas);
  const pendientes = detalle.llamadas.filter((l) => !l.atendida_en);
  return (
    <section className={estilos.seccion} aria-label={`Mesa ${detalle.mesa.numero}`}>
      {volver}
      <div className={estilos.cabeceraFila}>
        <h2>Mesa {detalle.mesa.numero}</h2>
        <Chip tono={estado === 'lista' ? 'vino' : estado === 'atendida' ? 'dorado' : 'neutro'}>{ETIQUETA_ESTADO[estado]}</Chip>
      </div>
      {fallo && (
        <p className={estilos.error} role="alert">
          {fallo}
        </p>
      )}
      {pendientes.map((l) => (
        <Tarjeta key={l.id} className={estilos.llamada}>
          <div>
            <strong>La mesa llama</strong>
            <span>{textoMinutos(minutosDesde(l.creada_en, ahora))}</span>
          </div>
          <Boton compacto cargando={haciendo === l.id} onClick={() => void accion(l.id, () => servicio.atenderLlamada(l.id))}>
            Atender
          </Boton>
        </Tarjeta>
      ))}
      {detalle.miembros.length > 0 && (
        <p className={estilos.nota}>
          {detalle.miembros.map((m) => (m.numero_alias ? `${m.alias} ●${m.numero_alias}` : m.alias)).join(' · ')}
        </p>
      )}
      {detalle.comandas.length === 0 ? (
        <p className={estilos.vacio}>Sin comandas todavía.</p>
      ) : (
        [...detalle.comandas]
          .sort((a, b) => b.secuencia - a.secuencia)
          .map((c) => <Comanda key={c.id} comanda={c} ahora={ahora} haciendo={haciendo} onAccion={accion} servicio={servicio} />)
      )}
    </section>
  );
}

interface PropsComanda {
  comanda: ComandaOp;
  ahora: number;
  haciendo: string | null;
  servicio: ServicioOp;
  onAccion: (clave: string, hacer: () => Promise<ComandaOp | LlamadaOp>) => Promise<void>;
}

function Comanda({ comanda, ahora, haciendo, servicio, onAccion }: PropsComanda) {
  const etiqueta = { abierta: 'Nueva', atendida: 'Atendida', servida: 'Servida', cancelada: 'Cancelada' }[comanda.estado];
  return (
    <Tarjeta className={estilos.comanda} aria-label={`Comanda ${comanda.secuencia}`}>
      <div className={estilos.comandaCabeza}>
        <strong>Comanda {comanda.secuencia}</strong>
        <Chip tono={comanda.estado === 'abierta' ? 'vino' : comanda.estado === 'atendida' ? 'dorado' : 'neutro'}>{etiqueta}</Chip>
      </div>
      <span className={estilos.nota}>
        {textoMinutos(minutosDesde(comanda.creada_en, ahora))}
        {comanda.atendida_por ? ` · atendió ${comanda.atendida_por}` : ''}
      </span>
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
              </li>
            ))}
          </ul>
        </div>
      ))}
      <span className={estilos.total}>Total estimado {dinero(comanda.total_estimado)}</span>
      {comanda.estado === 'abierta' && (
        <Boton ancho cargando={haciendo === comanda.id} onClick={() => void onAccion(comanda.id, () => servicio.atenderComanda(comanda.id))}>
          Atender
        </Boton>
      )}
      {comanda.estado === 'atendida' && (
        <Boton ancho variante="secundario" cargando={haciendo === comanda.id} onClick={() => void onAccion(comanda.id, () => servicio.servirComanda(comanda.id))}>
          Servida
        </Boton>
      )}
    </Tarjeta>
  );
}
