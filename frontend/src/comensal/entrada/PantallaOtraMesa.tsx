import { useRef, useState } from 'react';

import { Boton } from '../../compartido/componentes';
import { ErrorApi } from '../../compartido/http';
import { Pantalla, estilosPantalla as e } from '../../compartido/pantalla/Pantalla';
import { servicioOrdenReal, type ServicioOrden } from '../orden/servicioOrden';
import estilos from './Entrada.module.css';
import { claseDeError, type DetallesRechazo } from './errores';
import type { ResultadoCambio } from './useEntrada';
import { useFocoEnTitulo } from './useFocoEnTitulo';

/** `Idempotency-Key` de un intento: `randomUUID`, o 128 bits de `getRandomValues` (nunca `Math.random`). */
const nuevaClave = () => {
  const c = globalThis.crypto;
  if (typeof c.randomUUID === 'function') return c.randomUUID();
  const bytes = c.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
};

/** «Seguir en la mesa 7»: una carga completa de `/m/<codigo>` de **esa** mesa (estado limpio; la cookie ya es suya). */
export const irAMesaPorOmision = (codigo: string) => window.location.assign(`/m/${encodeURIComponent(codigo)}`);

export interface PropsPantallaOtraMesa {
  restaurante: string | null;
  detalles: DetallesRechazo | null;
  /** `POST /p/mesa/salir` y luego entrar a la mesa nueva; el resultado de la entrada es la vista del padre. */
  onCambiarse: () => Promise<ResultadoCambio>;
  /** Sin el código de su mesa (el servidor no lo mandó) se regresa por el historial, y sólo si lo hay. */
  onSeguir?: (codigo: string) => void;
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
  const codigo = detalles?.codigoMesa ?? null;
  const puedeCambiarse = detalles?.puedeCambiarse === true;
  // Sin cookie de invitado (sólo el pase de una solicitud) `salir` y llamar darían 401: sólo «Seguir», que canjea el pase.
  const puedeLlamar = !puedeCambiarse && detalles?.puedeLlamar !== false;
  const hayDondeVolver = codigo !== null || window.history.length > 1;
  const [cambiando, setCambiando] = useState(false);
  const [llamando, setLlamando] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);
  const [llamado, setLlamado] = useState(false);
  const clave = useRef<string | null>(null);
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
    clave.current ??= nuevaClave();
    try {
      await servicioOrden.llamarMesero(clave.current);
      clave.current = null;
      setLlamado(true);
    } catch (error) {
      const clase = claseDeError(error);
      const transitorio = clase === 'sin_conexion' || clase === 'limite' || (error instanceof ErrorApi && error.estado >= 500);
      if (clase === 'limite' && error instanceof ErrorApi && error.codigo === 'LLAMADA_RECIENTE') {
        clave.current = null;
        setLlamado(true);
        setAviso(`Ya avisamos a tu mesero hace un momento${error.reintentarEn ? `; podrás volver a llamar en ${Math.ceil(error.reintentarEn)} s` : ''}.`);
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
    if (codigo) onSeguir(codigo);
    else window.history.back();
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
          {!hayDondeVolver && ' Escanea el QR de tu mesa para volver.'}
        </p>
        {hayDondeVolver && (
          <Boton disabled={cambiando} onClick={seguir}>
            {numero != null ? `Seguir en la mesa ${numero}` : 'Seguir en mi mesa'}
          </Boton>
        )}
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
        {llamado && !aviso && (
          <p className={estilos.aviso} role="status">
            {`Avisamos al personal de ${donde}: va para allá.`}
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
