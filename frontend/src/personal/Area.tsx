import { useCallback, useEffect, useMemo, useState } from 'react';
import { Route, Routes, useParams } from 'react-router-dom';

import { Avatar, Boton, Chip } from '../compartido/componentes';
import { Cargando } from '../compartido/pantalla/Cargando';
import { Pantalla, estilosPantalla as e } from '../compartido/pantalla/Pantalla';
import { Agotado } from './Agotado';
import { crearAlerta, type Alerta } from './alerta';
import { DetalleMesa } from './DetalleMesa';
import { Entrada } from './Entrada';
import { Mesas } from './Mesas';
import estilos from './Personal.module.css';
import { crearServicioOp, type ServicioOp } from './servicio';
import { MOTIVO_FIN } from './textos';
import { Turno } from './Turno';
import { useAhora } from './useAhora';
import { usePiso } from './usePiso';

const servicioPorOmision = crearServicioOp();

/**
 * Área del personal (`/staff/:slug`): entrada con PIN, lista de mesas y llamadas, detalle de mesa, «Agotado» y,
 * para el capitán, la pestaña *Turno* (P06 y P07 simplificadas; el ciclo de la mesa llega con T-3.16).
 */
export default function AreaPersonal() {
  return <AppPersonal servicio={servicioPorOmision} />;
}

interface PropsApp {
  servicio: ServicioOp;
  alerta?: Alerta;
}

export function AppPersonal({ servicio, alerta: alertaDada }: PropsApp) {
  const { slug = '' } = useParams<{ slug: string }>();
  const alerta = useMemo(() => alertaDada ?? crearAlerta(), [alertaDada]);
  useEffect(() => () => alerta.soltar(), [alerta]);
  // Se intenta el panel primero: la cookie de 12 h puede seguir vigente. Un 401 manda a la entrada.
  const [dentro, setDentro] = useState(true);
  const [motivo, setMotivo] = useState<string | null>(null);
  const [ciclo, setCiclo] = useState(0);

  const salir = useCallback((texto: string | null) => {
    setMotivo(texto);
    setDentro(false);
  }, []);

  if (!dentro) {
    return (
      <Entrada
        servicio={servicio}
        slug={slug}
        motivo={motivo}
        onEntrar={() => {
          setMotivo(null);
          setCiclo((c) => c + 1);
          setDentro(true);
        }}
      />
    );
  }
  return <Panel key={ciclo} slug={slug} servicio={servicio} alerta={alerta} onSalir={salir} />;
}

type Pestana = 'mesas' | 'turno';

function Panel({ slug, servicio, alerta, onSalir }: { slug: string; servicio: ServicioOp; alerta: Alerta; onSalir: (motivo: string | null) => void }) {
  const [pestana, setPestana] = useState<Pestana>('mesas');
  const [agotado, setAgotado] = useState(false);
  const alNoAutorizado = useCallback(() => onSalir(null), [onSalir]);
  const alFin = useCallback((m: string) => onSalir(MOTIVO_FIN[m] ?? null), [onSalir]);
  const piso = usePiso({ servicio, alerta, alNoAutorizado, alFin });
  const ahora = useAhora(piso.desfaseMs);
  const yo = piso.mesas?.yo;
  // Una cookie de otro restaurante no abre el panel bajo esta URL: se pide el PIN de aquí (la cookie vieja se sustituye).
  const otroRestaurante = yo !== undefined && yo.restaurante.slug !== slug;
  useEffect(() => {
    if (otroRestaurante) onSalir(null);
  }, [otroRestaurante, onSalir]);
  if (otroRestaurante) return <Cargando texto="Cargando…" />;

  async function cerrarSesion() {
    try {
      await servicio.salir();
    } catch {
      // Sin red la cookie sigue viva: aun así se vuelve a la entrada; vence sola a las 12 h.
    }
    onSalir(null);
  }

  if (!piso.mesas) {
    if (piso.aviso) {
      return (
        <Pantalla>
          <header className={e.encabezado}>
            <span className={e.marca}>Carta</span>
            <h1 className={e.titulo}>Mesas</h1>
          </header>
          <p className={estilos.aviso} role="status">
            {piso.aviso === 'red' ? 'Sin conexión. Reintentando…' : 'No pudimos cargar las mesas. Reintentando…'}
          </p>
        </Pantalla>
      );
    }
    return <Cargando texto="Cargando las mesas…" />;
  }

  const persona = yo?.persona ?? null;
  const esCapitan = persona?.rol === 'capitan';
  const puedeAgotar = yo?.permisos.includes('marcar_agotado') ?? false;
  return (
    <Pantalla>
      <header className={estilos.cabecera}>
        <div className={estilos.cabeceraFila}>
          <div className={estilos.quien}>
            <Avatar nombre={persona?.nombre ?? yo?.restaurante.nombre ?? 'Carta'} tamano="chico" />
            <div>
              <p className={e.sobretitulo}>{yo?.restaurante.nombre}</p>
              <h2>{persona?.nombre ?? 'Dueño'}</h2>
            </div>
          </div>
          {esCapitan && <Chip tono="dorado">Capitán</Chip>}
        </div>
        <div className={estilos.acciones}>
          {puedeAgotar && (
            <Boton compacto variante="secundario" onClick={() => setAgotado(true)}>
              Agotado
            </Boton>
          )}
          <Boton compacto variante="fantasma" onClick={() => onSalir(null)}>
            Cambiar de persona
          </Boton>
          <Boton compacto variante="fantasma" onClick={() => void cerrarSesion()}>
            Salir
          </Boton>
        </div>
        {piso.aviso && (
          <p className={estilos.aviso} role="status">
            {piso.aviso === 'red' ? 'Sin conexión. Reintentando… Lo que ves es lo último que llegó.' : 'El servidor no responde. Reintentando…'}
          </p>
        )}
        {esCapitan && (
          <div className={estilos.pestanas} role="group" aria-label="Secciones">
            <Chip activo={pestana === 'mesas'} onClick={() => setPestana('mesas')}>
              Mesas
            </Chip>
            <Chip activo={pestana === 'turno'} onClick={() => setPestana('turno')}>
              Turno
            </Chip>
          </div>
        )}
      </header>
      <Routes>
        <Route index element={pestana === 'turno' && esCapitan ? <Turno servicio={servicio} version={piso.version} alNoAutorizado={alNoAutorizado} /> : <Mesas servicio={servicio} piso={piso} ahora={ahora} alNoAutorizado={alNoAutorizado} />} />
        <Route path="mesa/:mesaId" element={<DetalleMesa servicio={servicio} piso={piso} ahora={ahora} alNoAutorizado={alNoAutorizado} />} />
      </Routes>
      {puedeAgotar && <Agotado servicio={servicio} abierta={agotado} onCerrar={() => setAgotado(false)} alNoAutorizado={alNoAutorizado} />}
    </Pantalla>
  );
}
