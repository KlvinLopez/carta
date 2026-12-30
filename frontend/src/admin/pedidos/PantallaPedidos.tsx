import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Route, Routes, useMatch } from 'react-router-dom';

import { crearServicioAvisos } from '../../avisos/servicio';
import type { components } from '../../compartido/api';
import type { MotivoFin } from '../../compartido/eventos/canal';
import { estilosPantalla as e } from '../../compartido/pantalla/Pantalla';
import { Cargando } from '../../compartido/pantalla/Cargando';
import { NoEncontrada } from '../../compartido/pantalla/NoEncontrada';
import { crearAlerta, type Alerta } from '../../personal/alerta';
import { useDeOtrasMesas } from '../../personal/deOtrasMesas';
import { DetalleMesa } from '../../personal/DetalleMesa';
import { LoDeOtrasMesas } from '../../personal/LoDeOtrasMesas';
import { Mesas } from '../../personal/Mesas';
import { QueMesaLlama } from '../../personal/QueMesaLlama';
import { usePagosSinRegistrar } from '../../personal/pagosSinRegistrar';
import { RutasPisoProvider, type RutasPiso } from '../../personal/rutasPiso';
import type { ServicioPiso } from '../../personal/servicio';
import { MOTIVO_FIN } from '../../personal/textos';
import { useSonidoSinMovimiento } from '../../personal/sinMovimiento';
import { useAhora } from '../../personal/useAhora';
import { usePiso } from '../../personal/usePiso';
import { useSesion } from '../acceso/Sesion';
import { crearServicioAjustes } from '../ajustes/servicio';
import { useRestauranteActivo } from '../armazon/RestauranteActivo';
import { NadieVaARecibir } from './NadieVaARecibir';
import estilos from './Pedidos.module.css';
import { crearServicioPedidos } from './servicio';
import { useAltoDeLaBarra } from './useAltoDeLaBarra';

const RUTAS: RutasPiso = { mesas: '/admin/pedidos', mesa: (id) => `/admin/pedidos/mesa/${id}` };

/** `/admin/pedidos` (T-3.7, AC-36.6, AC-39.2): la vista del personal para ver y actuar, con el token del dueño. */
export default function PantallaPedidos() {
  const { api } = useSesion();
  const { activo } = useRestauranteActivo();
  const servicio = useMemo(() => (activo ? crearServicioPedidos(api, activo.id) : null), [api, activo]);
  const ajustes = useMemo(() => crearServicioAjustes(api), [api]);
  const avisos = useMemo(() => crearServicioAvisos(api), [api]);
  if (!activo || !servicio) return null;
  // Otro restaurante, otra vista: nada de lo leído del anterior se queda.
  const nadie = (personalRecibe: boolean | null) => <NadieVaARecibir rid={activo.id} ajustes={ajustes} avisos={avisos} personalRecibe={personalRecibe} />;
  return <VistaPedidos key={activo.id} servicio={servicio} nombre={activo.nombre} arriba={nadie} />;
}

type Acceso = 'si' | 'no' | { fin: string };

interface PropsVista {
  servicio: ServicioPiso;
  nombre: string;
  alerta?: Alerta;
  /** Lo que va siempre bajo el título (AC-45.18), sabiendo si el personal recibe (`null` mientras no se sepa). */
  arriba?: (personalRecibe: boolean | null) => ReactNode;
}

export function VistaPedidos({ servicio, nombre, alerta: alertaDada, arriba }: PropsVista) {
  const alerta = useMemo(() => alertaDada ?? crearAlerta(), [alertaDada]);
  useEffect(() => () => alerta.soltar(), [alerta]);
  const [acceso, setAcceso] = useState<Acceso>('si');
  // 404 (no es el dueño: decisión pendiente de Calvin sobre qué roles cuentan) o 401 tras renovar el token: sin error ni
  // reintento; quien llega por la URL ve lo mismo que en una sección que no existe en el panel (el enlace ya no se pinta).
  // El 401 ya lo lleva la sesión al acceso.
  const alNoAutorizado = useCallback(() => setAcceso('no'), []);
  const alFin = useCallback((motivo: MotivoFin) => setAcceso({ fin: MOTIVO_FIN[motivo] ?? 'Ya no tienes acceso a los pedidos de este restaurante.' }), []);
  const piso = usePiso({ servicio, alerta, alNoAutorizado, alFin });
  const ahora = useAhora(piso.desfaseMs);
  // Sin acceso (no es el dueño, o se lo quitaron con la app abierta) lo que quedó en memoria no suena.
  const sonaron = useSonidoSinMovimiento(piso, alerta, ahora, acceso === 'si');
  const pagos = usePagosSinRegistrar(piso.mesas?.mesas);
  const deOtras = useDeOtrasMesas();
  const conMesa = useMatch('/admin/pedidos/mesa/:mesaId') !== null;
  const sobreLaBarra = useAltoDeLaBarra();

  if (acceso === 'no') {
    return <NoEncontrada texto="Esta sección no existe en tu panel. Vuelve al menú para seguir." destino="/admin/menu" enlace="Ir a mi panel" />;
  }
  // Sólo `mesas-vivo`, la lectura del dueño, lo dice.
  const personalRecibe = piso.mesas ? (piso.mesas as Partial<components['schemas']['MesasDueno']>).personal_recibe === true : null;
  const encabezado = (
    <>
      <header className={e.encabezado} data-bajo-franja="">
        <p className={e.sobretitulo}>{nombre}</p>
        <h1 className={e.titulo}>Pedidos</h1>
      </header>
      {arriba?.(personalRecibe)}
    </>
  );
  if (typeof acceso === 'object') {
    return (
      <>
        {encabezado}
        <p className={estilos.aviso} role="alert">
          {acceso.fin}
        </p>
      </>
    );
  }
  if (!piso.mesas) {
    return (
      <>
        {encabezado}
        {piso.aviso ? (
          <p className={estilos.aviso} role="status">
            {piso.aviso === 'red' ? 'Sin conexión. Reintentando…' : 'No pudimos cargar las mesas. Reintentando…'}
          </p>
        ) : (
          <Cargando texto="Cargando las mesas…" />
        )}
      </>
    );
  }
  return (
    <RutasPisoProvider rutas={RUTAS}>
      {/* En una computadora la lista va al lado y ya lo dice. */}
      <QueMesaLlama piso={piso} ahora={ahora} sonaron={sonaron} enLista={!conMesa} className={estilos.soloAngosto} />
      {encabezado}
      {piso.aviso && (
        <p className={estilos.aviso} role="status" data-empuja="">
          {piso.aviso === 'red' ? 'Sin conexión. Reintentando… Lo que ves es lo último que llegó.' : 'El servidor no responde. Reintentando…'}
        </p>
      )}
      <LoDeOtrasMesas deOtras={deOtras} pagos={pagos} mesas={piso.mesas.mesas} comandas={piso.comandas?.comandas ?? []} enLista={!conMesa} clasePagos={estilos.soloAngosto} />
      <div ref={sobreLaBarra} className={estilos.columnas} data-con-mesa={conMesa || undefined}>
        <div className={estilos.lista}>
          <Mesas servicio={servicio} piso={piso} pagos={pagos} deOtras={deOtras} ahora={ahora} alNoAutorizado={alNoAutorizado} />
        </div>
        <div className={estilos.detalle}>
          <Routes>
            <Route index element={<p className={estilos.elige}>Elige una mesa para ver sus comandas, sus cuentas y lo que puedes hacer.</p>} />
            <Route path="mesa/:mesaId" element={<DetalleMesa servicio={servicio} piso={piso} pagos={pagos} deOtras={deOtras} ahora={ahora} alNoAutorizado={alNoAutorizado} />} />
          </Routes>
        </div>
      </div>
    </RutasPisoProvider>
  );
}
