import { useEffect, useRef, useState } from 'react';

import { Boton } from '../../compartido/componentes';
import { iniciarSondeo } from '../../compartido/eventos/sondeo';
import { ErrorApi } from '../../compartido/http';
import { Pantalla, estilosPantalla as e } from '../../compartido/pantalla/Pantalla';
import { claveDeLlamada, enMinutos, useCuentaAtras, type ClaveDeLlamada } from '../orden/espera';
import { Reloj } from '../orden/Reloj';
import { servicioOrdenReal, type ServicioOrden } from '../orden/servicioOrden';
import estilos from './Entrada.module.css';
import type { Cambio, MotivoDeRechazo, ResultadoCambio } from './cambio';
import { claseDeError, esTransitorio, type DetallesRechazo } from './errores';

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

/**
 * Cada cuánto se repite el cambio que no tuvo respuesta; se espacia hasta `REPETIR_MAX_MS` [supuesto: quien espera esto no tiene
 * nada más que hacer en la pantalla] y al volver la red se repite enseguida. La primera espera deja terminar un cambio que
 * siguiera su camino en el servidor: allí cada espera por una mesa ocupada dura como mucho 3 s (`PLAZO_CANDADO_COMENSAL_MS`).
 */
export const REPETIR_CADA_MS = 3_000;
export const REPETIR_MAX_MS = 10_000;

/** En qué va: pregunta qué hacer, no sabe todavía si se cambió, o ya sabe que sigue en la suya y por qué. */
type Paso =
  | { tipo: 'pregunta'; aviso?: string }
  | { tipo: 'con_deuda' }
  | { tipo: 'sin_confirmar' }
  | { tipo: 'sigue'; motivo: MotivoDeRechazo; mesaNueva: number | null };

/** Por qué no se cambió, con el número de la mesa nueva si se sabe. */
function porQue(motivo: MotivoDeRechazo, mesaNueva: number | null): string {
  const La = mesaNueva != null ? `La mesa ${mesaNueva}` : 'La otra mesa';
  const la = mesaNueva != null ? `la mesa ${mesaNueva}` : 'la otra mesa';
  switch (motivo) {
    case 'llena':
      return `${La} ya está completa: no queda lugar para ti.`;
    case 'mesa_cerrando':
      return `${La} está cerrando su cuenta y ya no recibe a nadie.`;
    case 'llave_vencida':
      return `La entrada que te dieron para ${la} ya no vale. Pide que te den otra.`;
    case 'codigo_incorrecto':
      return `Ese código no es, así que no pudiste entrar a ${la}.`; // AC-42.3: siempre igual, sin decir por qué
    case 'llave_necesaria':
      return `Para entrar a ${la}, tu mesero te da la entrada.`;
    case 'mesa_no_disponible':
      return `${La} ya no está disponible. Pide al personal su QR y vuelve a escanearlo.`;
    default:
      return `No pudimos cambiarte a ${la}.`;
  }
}

export interface PropsPantallaOtraMesa extends Cambio {
  restaurante: string | null;
  detalles: DetallesRechazo | null;
  /** Escribir las cifras otra vez: sólo donde se escriben (el QR de una llave no las pide). */
  onOtroCodigo?: () => void;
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
 *
 * AC-34.6: si la mesa nueva no lo acepta, dice cuál, por qué y que sigue en la suya. Si no llega la respuesta no afirma ni una
 * cosa ni la otra: repite el mismo cambio hasta que el servidor conteste, y entonces lo dice o pinta la mesa nueva.
 */
export function PantallaOtraMesa({ restaurante, detalles, cambiarse: pedirCambio, onOtroCodigo, onSeguir = irAMesaPorOmision, onVolverAEntrar, servicioOrden = servicioOrdenReal }: PropsPantallaOtraMesa) {
  const [paso, setPaso] = useState<Paso>({ tipo: 'pregunta' });
  const titulo = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    // Cada paso es otra pantalla y el lector oye su título; un aviso junto a los botones ya se anuncia solo.
    if (paso.tipo !== 'pregunta' || !paso.aviso) titulo.current?.focus({ preventScroll: true });
  }, [paso]);
  const numero = detalles?.mesaNumero ?? null;
  const donde = numero != null ? `la mesa ${numero}` : 'otra mesa';
  const de = detalles?.restauranteNombre ?? restaurante;
  const puedeCambiarse = detalles?.puedeCambiarse === true && paso.tipo !== 'con_deuda';
  // Si el servidor dice que desde aquí no se puede llamar a esa mesa (`puede_llamar` falso), sólo queda «Seguir».
  const puedeLlamar = !puedeCambiarse && detalles?.puedeLlamar !== false;
  const [cambiando, setCambiando] = useState(false);
  const [vuelta, setVuelta] = useState(0);
  const [repitiendo, setRepitiendo] = useState(false);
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

  /** Lo que respondió el cambio, en pantalla. `ok`: la mesa nueva ya la pinta quien llama. */
  const mostrar = (r: ResultadoCambio) => {
    if (r.ok) return;
    if (r.motivo === 'cargos') setPaso({ tipo: 'con_deuda' });
    else if (r.motivo === 'limite') setPaso({ tipo: 'pregunta', aviso: `Hubo muchos intentos seguidos. Sigues en ${donde}; espera unos segundos.` });
    else if (r.motivo === 'sin_respuesta') {
      setVuelta(0);
      setPaso({ tipo: 'sin_confirmar' });
    } else if (r.motivo === 'otra_pantalla') setPaso({ tipo: 'pregunta' });
    else setPaso({ tipo: 'sigue', motivo: r.motivo, mesaNueva: r.mesaNueva });
  };

  const cambiarse = async () => {
    if (cambiandoYa.current) return; // un segundo toque no lanza otro cambio
    cambiandoYa.current = true;
    setCambiando(true);
    setAviso(null);
    try {
      mostrar(await pedirCambio());
    } finally {
      cambiandoYa.current = false;
      setCambiando(false);
    }
  };

  // Sin respuesta se repite el mismo cambio, espaciando. «Intentarlo ahora» y la vuelta de la red empiezan otra vuelta sin
  // esperar (el sondeo, solo, respetaría lo que lleva espaciado).
  const sinConfirmar = paso.tipo === 'sin_confirmar';
  const alRepetir = useRef({ pedirCambio, mostrar });
  alRepetir.current = { pedirCambio, mostrar };
  useEffect(() => {
    if (!sinConfirmar) return;
    const sondeo = iniciarSondeo({
      cada: REPETIR_CADA_MS,
      retrocesoMax: REPETIR_MAX_MS,
      primeraLecturaTrasCada: vuelta === 0,
      azar: 0.2,
      retryAfterComoMinimo: true,
      leer: async (_etag, signal) => {
        setRepitiendo(true);
        const r = await alRepetir.current.pedirCambio(signal);
        setRepitiendo(false);
        if (signal.aborted) return { tipo: 'fallo', reintentarEnS: null };
        // Un 429 tampoco contesta por el intento de antes: se sigue sin afirmar nada.
        if (!r.ok && (r.motivo === 'sin_respuesta' || r.motivo === 'limite')) return { tipo: 'fallo', reintentarEnS: r.reintentarEn };
        alRepetir.current.mostrar(r);
        return { tipo: 'detenida' };
      },
    });
    const alVolverLaRed = () => setVuelta((v) => v + 1);
    window.addEventListener('online', alVolverLaRed);
    return () => {
      window.removeEventListener('online', alVolverLaRed);
      sondeo.detener();
      setRepitiendo(false);
    };
  }, [sinConfirmar, vuelta]);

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
    if (cambiandoYa.current) return; // con el cambio en vuelo, seguir llevaría a una mesa que quizá ya dejó
    onSeguir();
  };

  if (paso.tipo === 'sin_confirmar') {
    return (
      <Pantalla>
        <div className={e.centrado}>
          <div className={e.ilustracion} aria-hidden="true">
            …
          </div>
          <h1 ref={titulo} tabIndex={-1} className={`${e.titulo} ${estilos.titulo}`}>
            Estamos confirmando tu cambio de mesa
          </h1>
          <p className={e.texto}>Todavía no nos confirman el cambio. Lo seguimos intentando; no tienes que hacer nada más.</p>
          <Boton variante="secundario" cargando={repitiendo} conservarFoco onClick={() => setVuelta((v) => v + 1)}>
            Intentarlo ahora
          </Boton>
        </div>
      </Pantalla>
    );
  }

  const seguirEn = numero != null ? `Seguir en la mesa ${numero}` : 'Seguir en mi mesa';
  if (paso.tipo === 'sigue') {
    const conOtroCodigo = onOtroCodigo && (paso.motivo === 'codigo_incorrecto' || paso.motivo === 'llave_vencida' || paso.motivo === 'llave_necesaria');
    return (
      <Pantalla>
        <div className={e.centrado}>
          <div className={e.ilustracion} aria-hidden="true">
            ↩
          </div>
          <h1 ref={titulo} tabIndex={-1} className={`${e.titulo} ${estilos.titulo}`}>
            {`Sigues en ${numero != null ? `la mesa ${numero}` : 'tu mesa'}`}
          </h1>
          <p className={e.texto}>{`${porQue(paso.motivo, paso.mesaNueva)} Tu lugar y lo que pediste en ${numero != null ? `la mesa ${numero}` : 'tu mesa'} siguen como estaban.`}</p>
          <Boton disabled={cambiando} onClick={seguir}>
            {seguirEn}
          </Boton>
          {conOtroCodigo && (
            <Boton variante="secundario" onClick={onOtroCodigo}>
              {paso.motivo === 'llave_necesaria' ? 'Escribir el código' : 'Escribir el código otra vez'}
            </Boton>
          )}
          {paso.motivo === 'generico' && (
            <Boton variante="secundario" cargando={cambiando} onClick={() => void cambiarse()}>
              Cambiarme a esta mesa
            </Boton>
          )}
        </div>
      </Pantalla>
    );
  }

  // «Pediste algo mientras tanto» y el 429 se dicen aquí mismo, junto a los botones que siguen valiendo.
  const avisoDelPaso = paso.tipo === 'con_deuda' ? `Mientras tanto pediste algo en ${donde}: ya no puedes cambiarte por tu cuenta.` : paso.aviso;
  const alerta = aviso ?? (llamado || reciente ? null : (avisoDelPaso ?? null));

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
          {seguirEn}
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
        {alerta && (
          <p className={estilos.error} role="alert">
            {alerta}
          </p>
        )}
      </div>
    </Pantalla>
  );
}
