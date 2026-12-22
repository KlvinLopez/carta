import { useEffect, useRef, useState } from 'react';

import { Boton } from '../../compartido/componentes';
import { ErrorApi } from '../../compartido/http';
import { Pantalla, estilosPantalla as e } from '../../compartido/pantalla/Pantalla';
import { claveDeLlamada, enMinutos, useCuentaAtras, type ClaveDeLlamada } from '../orden/espera';
import { Reloj } from '../orden/Reloj';
import { servicioOrdenReal, type ServicioOrden } from '../orden/servicioOrden';
import estilos from './Entrada.module.css';
import { claseDeError, esTransitorio, type DetallesRechazo } from './errores';
import type { ResultadoCambio } from './useEntrada';
import { useFocoEnTitulo } from './useFocoEnTitulo';

/** `Idempotency-Key` de un intento: `randomUUID`, o 128 bits de `getRandomValues` (nunca `Math.random`). */
const nuevaClave = () => {
  const c = globalThis.crypto;
  if (typeof c.randomUUID === 'function') return c.randomUUID();
  const bytes = c.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
};

/**
 * «Seguir en la mesa 7» (A5): una carga completa de `/m/mesa`, que lee **su** mesa con el pase (la cookie que ya tiene) sin
 * código de mesa ni llave. La app la sustituye por una navegación dentro de la SPA que ya lleva el nombre del restaurante.
 */
export const irAMesaPorOmision = () => window.location.assign('/m/mesa');

export interface PropsPantallaOtraMesa {
  restaurante: string | null;
  detalles: DetallesRechazo | null;
  /** `POST /p/mesa/salir` y luego entrar a la mesa nueva; el resultado de la entrada es la vista del padre. */
  onCambiarse: () => Promise<ResultadoCambio>;
  /** Vuelve a su mesa con el pase (A5): no necesita ningún código. */
  onSeguir?: () => void;
  /** Vuelve a correr `entrar` en la mesa nueva: la otra mesa ya no es suya (401, 403 o 410 al llamar). */
  onVolverAEntrar?: () => void;
  servicioOrden?: ServicioOrden;
}

/**
 * AC-34.1 (enmienda del 16 de diciembre): escaneó otra mesa estando en una abierta. No lo movimos y tiene tres salidas:
 * siempre «Seguir en la mesa N»; sin nada que le impida salir, «Cambiarme a esta mesa»; con algo que se lo impide,
 * «Llamar a mi mesero» (avisa al personal de la mesa N, con el enfriamiento de la llamada).
 */
export function PantallaOtraMesa({ restaurante, detalles, onCambiarse, onSeguir = irAMesaPorOmision, onVolverAEntrar, servicioOrden = servicioOrdenReal }: PropsPantallaOtraMesa) {
  const titulo = useFocoEnTitulo();
  const numero = detalles?.mesaNumero ?? null;
  const donde = numero != null ? `la mesa ${numero}` : 'otra mesa';
  const de = detalles?.restauranteNombre ?? restaurante;
  const puedeCambiarse = detalles?.puedeCambiarse === true;
  // Si el servidor dice que desde aquí no se puede llamar a esa mesa (`puede_llamar` falso), sólo queda «Seguir».
  const puedeLlamar = !puedeCambiarse && detalles?.puedeLlamar !== false;
  const [cambiando, setCambiando] = useState(false);
  const [llamando, setLlamando] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);
  const [llamado, setLlamado] = useState(false);
  /** El último toque avisó de verdad (lo que se anuncia como «va para allá»). */
  const [confirmado, setConfirmado] = useState(false);
  /** El servidor dijo que ya se llamó (AC-12.3): hasta cuándo y los minutos que oye el lector (`null` si no dijo cuánto). */
  const [reciente, setReciente] = useState<{ hasta: number | null; minutos: string | null } | null>(null);
  const segundos = useCuentaAtras(reciente?.hasta ?? null);
  useEffect(() => {
    if (reciente?.hasta != null && segundos === 0) setReciente(null); // vencida o imposible
  }, [segundos, reciente]);
  const clave = useRef<ClaveDeLlamada | null>(null);
  // Guardas síncronas: dos toques en el mismo instante no lanzan dos salidas ni dos llamadas (el estado se actualiza después).
  const cambiandoYa = useRef(false);
  const llamandoYa = useRef(false);

  const cambiarse = async () => {
    if (cambiandoYa.current) return; // un segundo toque no lanza otra salida
    cambiandoYa.current = true;
    setCambiando(true);
    setAviso(null);
    try {
      const r = await onCambiarse();
      // `ok`: la entrada a la mesa nueva ya terminó; si dio otro rechazo esta pantalla se reutiliza con otros detalles.
      if (r.ok) return;
      setAviso(
        r.motivo === 'cargos'
          ? `Mientras tanto pediste algo en ${donde}: ya no puedes cambiarte tú solo.`
          : r.motivo === 'sin_conexion'
            ? 'Sin conexión. Revisa tu señal e inténtalo de nuevo.'
            : r.motivo === 'limite'
              ? 'Hubo muchos intentos seguidos. Espera unos segundos.'
              : 'No pudimos cambiarte de mesa. Inténtalo de nuevo.',
      );
    } catch {
      setAviso('No pudimos cambiarte de mesa. Inténtalo de nuevo.');
    } finally {
      // Siempre se sueltan las guardas (elegido sobre un `key` por error): cuando `cambiarse` vuelve, la entrada ya terminó.
      cambiandoYa.current = false;
      setCambiando(false);
    }
  };

  const llamar = async () => {
    if (llamandoYa.current) return;
    llamandoYa.current = true;
    setLlamando(true);
    setAviso(null);
    setReciente(null);
    clave.current = claveDeLlamada(clave.current, nuevaClave);
    try {
      await servicioOrden.llamarMesero(clave.current.clave);
      clave.current = null;
      setLlamado(true);
      setConfirmado(true);
    } catch (error) {
      const clase = claseDeError(error);
      const transitorio = esTransitorio(error);
      if (clase === 'limite' && error instanceof ErrorApi && error.codigo === 'LLAMADA_RECIENTE') {
        clave.current = null;
        setLlamado(true);
        setConfirmado(false);
        const espera = error.reintentarEn;
        setReciente(espera ? { hasta: Date.now() + espera * 1000, minutos: enMinutos(espera) } : { hasta: null, minutos: null });
      } else if (clase === 'cerrada' || clase === 'fuera_de_la_mesa' || clase === 'credencial') {
        // La otra mesa ya no es suya: se vuelve a la entrada de ésta (la vista que toque, con las pantallas de siempre).
        clave.current = null;
        if (onVolverAEntrar) onVolverAEntrar();
        else setAviso('Esa mesa ya no está abierta para ti. Vuelve a escanear el QR.');
      } else if (transitorio) {
        setAviso('No pudimos avisar. Revisa tu señal e inténtalo de nuevo.'); // la clave se conserva: es el mismo intento
      } else {
        clave.current = null;
        setAviso('No pudimos avisar a tu mesero. Inténtalo de nuevo.');
      }
    } finally {
      llamandoYa.current = false;
      setLlamando(false);
    }
  };

  const seguir = () => {
    if (cambiandoYa.current) return; // mientras `salir` está en vuelo, seguir llevaría a una mesa que ya se está dejando
    onSeguir();
  };

  return (
    <Pantalla>
      <div className={e.centrado}>
        <div className={e.ilustracion} aria-hidden="true">
          ↩
        </div>
        <h1 ref={titulo} tabIndex={-1} className={`${e.titulo} ${estilos.titulo}`}>
          {`Ya estás en ${donde}${de ? ` de ${de}` : ''}`}
        </h1>
        <p className={e.texto}>
          {puedeCambiarse
            ? `No te movimos de ahí. Puedes seguir en ${donde} o cambiarte a esta mesa: sales de ${donde} y entras a esta. Lo que no hayas enviado a la cocina en ${donde} se pierde.`
            : puedeLlamar
              ? `No te movimos de ahí. Tienes pedidos en ${donde}, así que no podemos cambiarte solos: sigue en tu mesa o llama a tu mesero y te ayuda.`
              : `No te movimos de ahí. Sigue en ${donde}: ahí está tu lugar.`}
        </p>
        <Boton disabled={cambiando} onClick={seguir}>
          {numero != null ? `Seguir en la mesa ${numero}` : 'Seguir en mi mesa'}
        </Boton>
        {puedeCambiarse && (
          <Boton variante="secundario" cargando={cambiando} onClick={() => void cambiarse()}>
            Cambiarme a esta mesa
          </Boton>
        )}
        {puedeLlamar && (
          <Boton variante="secundario" cargando={llamando} onClick={() => void llamar()}>
            {llamado ? 'Volver a llamar' : 'Llamar a mi mesero'}
          </Boton>
        )}
        {confirmado && !aviso && (
          <p className={estilos.aviso} role="status">
            {`Avisamos al personal de ${donde}: va para allá.`}
          </p>
        )}
        {reciente && !aviso && (
          <p className={estilos.error} role="alert">
            Ya avisamos a tu mesero hace un momento
            {reciente.minutos !== null && (
              <>
                ; podrás volver a llamar en{' '}
                {/* La cuenta se ve; al lector se le dicen los minutos una vez, al anunciar el aviso (no cada segundo). */}
                <span aria-hidden="true">
                  <Reloj segundos={segundos} />
                </span>
                <span className={estilos['solo-lectores']}>{reciente.minutos}</span>
              </>
            )}
            .
          </p>
        )}
        {aviso && (
          <p className={estilos.error} role="alert">
            {aviso}
          </p>
        )}
      </div>
    </Pantalla>
  );
}
