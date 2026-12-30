import { useEffect, useRef, useState } from 'react';

import { Boton } from '../../compartido/componentes';
import { ErrorApi } from '../../compartido/http';
import { Pantalla, estilosPantalla as e } from '../../compartido/pantalla/Pantalla';
import { claveDeLlamada, enMinutos, ESPERA_LLAMADA_MS, useCuentaAtras, type ClaveDeLlamada } from '../orden/espera';
import { Reloj } from '../orden/Reloj';
import { servicioOrdenReal, type ServicioOrden } from '../orden/servicioOrden';
import { textoDeFalloDeLlamada } from '../orden/textos';
import { falloDeLaLlamada } from '../orden/useOrden';
import type { Analitica } from '../analitica/cola';
import { AlUnirse, useAlUnirse } from '../textos/AlUnirse';
import estilos from './Entrada.module.css';
import { NO_SE_HIZO, useCallarAlSeguir } from './CambioDeMesa';
import { PIDEN_OTRO_CODIGO, type Cambio, type MotivoDeRechazo, type ResultadoCambio } from './cambio';
import { claseDeError, dijoQueNo, type DetallesRechazo } from './errores';
import { iniciarRepeticion } from './repetirCambio';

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
const nada = () => undefined;

/** En qué va: pregunta qué hacer, no sabe todavía si se cambió (y lo repite, o ya dejó de repetirlo), o sigue en la suya y por qué. */
type Paso =
  | { tipo: 'pregunta'; aviso?: string }
  | { tipo: 'con_deuda'; sigueEn: number }
  | { tipo: 'sin_confirmar' }
  | { tipo: 'sin_saber' }
  | { tipo: 'sigue'; motivo: MotivoDeRechazo; sigueEn: number; mesaNueva: number | null };

/**
 * Qué encontró «Ver mi mesa». `listo`: quien llama ya la pinta. `otra`: la de su pase, a la que lleva «Seguir». `escanea`: hace
 * falta el QR de una mesa (con el de una llave no se sabe cuál es). `sin_respuesta`: no se pudo preguntar.
 */
export type ResultadoVerMiMesa = 'listo' | 'otra' | 'escanea' | 'sin_respuesta';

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
  /** Cuando no se supo si se cambió: la lleva a la mesa en la que esté, sea cual sea. */
  onVerMiMesa: () => Promise<ResultadoVerMiMesa>;
  /** Vuelve a correr `entrar` en la mesa nueva: la otra mesa ya no es suya (401, 403 o 410 al llamar). */
  onVolverAEntrar?: () => void;
  servicioOrden?: ServicioOrden;
  analitica?: Analitica;
  /** Lo que tocó en la mesa que se veía no se hizo (AC-34.7): se dice antes que nada, hasta que haga otra cosa. */
  noSeHizo?: boolean;
  callarNoSeHizo?: () => void;
}

/**
 * AC-34.1 (enmienda del 16 de diciembre): escaneó otra mesa estando en una abierta. No lo movimos y tiene tres salidas:
 * siempre «Seguir en la mesa N»; sin nada que le impida salir, «Cambiarme a esta mesa»; con algo que se lo impide,
 * «Llamar a mi mesero» (avisa al personal de la mesa N, con el enfriamiento de la llamada).
 *
 * AC-34.6: si la mesa nueva no lo acepta y el servidor dice que sigue en la suya, dice cuál no lo aceptó, por qué y dónde sigue.
 * Si no llega la respuesta no afirma ni una cosa ni la otra: repite el mismo cambio durante unos minutos (`repetirCambio.ts`) y,
 * si nadie contesta, lo dice y deja de insistir: «Intentarlo ahora» o «Ver mi mesa».
 */
export function PantallaOtraMesa({ restaurante, detalles, cambiarse: pedirCambio, onOtroCodigo, onSeguir = irAMesaPorOmision, onVerMiMesa, onVolverAEntrar, servicioOrden = servicioOrdenReal, analitica, noSeHizo = false, callarNoSeHizo = nada }: PropsPantallaOtraMesa) {
  const [paso, setPaso] = useState<Paso>({ tipo: 'pregunta' });
  const titulo = useRef<HTMLHeadingElement>(null);
  const refNoSeHizo = useRef<HTMLParagraphElement>(null);
  useCallarAlSeguir(noSeHizo, callarNoSeHizo, refNoSeHizo);
  useEffect(() => {
    // Cada paso es otra pantalla y el lector oye su título; un aviso junto a los botones ya se anuncia solo.
    if (paso.tipo !== 'pregunta' || !paso.aviso) titulo.current?.focus({ preventScroll: true });
  }, [paso]);
  // Dónde está: lo que acaba de decir el servidor o, mientras pregunta, lo que dijo al escanear.
  const numero = 'sigueEn' in paso ? paso.sigueEn : (detalles?.mesaNumero ?? null);
  const donde = numero != null ? `la mesa ${numero}` : 'otra mesa';
  const de = detalles?.restauranteNombre ?? restaurante;
  const puedeCambiarse = detalles?.puedeCambiarse === true && paso.tipo !== 'con_deuda';
  // Si el servidor dice que desde aquí no se puede llamar a esa mesa (`puede_llamar` falso), sólo queda «Seguir».
  const puedeLlamar = !puedeCambiarse && detalles?.puedeLlamar !== false;
  const [cambiando, setCambiando] = useState(false);
  /** Desde qué toque se repite el cambio que no tuvo respuesta. */
  const [repeticion, setRepeticion] = useState<{ desde: number; alInstante: boolean; pedidaS: number | null } | null>(null);
  const [repitiendo, setRepitiendo] = useState(false);
  const [buscando, setBuscando] = useState(false);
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
  /** Hasta cuándo otro toque es la misma llamada, si no se supo si le llegó: hasta entonces lo dice `aviso` (T-4.142). */
  const [sinSaberHasta, setSinSaberHasta] = useState<number | null>(null);
  const quedaDeLaDuda = useCuentaAtras(sinSaberHasta);
  useEffect(() => {
    if (sinSaberHasta === null || quedaDeLaDuda > 0) return;
    setSinSaberHasta(null);
    setAviso(null);
  }, [sinSaberHasta, quedaDeLaDuda]);
  // Guardas síncronas: dos toques en el mismo instante no lanzan dos salidas ni dos llamadas (el estado se actualiza después).
  const cambiandoYa = useRef(false);
  const llamandoYa = useRef(false);
  const buscandoYa = useRef(false);

  /** Lo que respondió el cambio que se tocó en `toque`, en pantalla. `ok`: la mesa nueva ya la pinta quien llama. */
  const mostrar = (r: ResultadoCambio, toque: number) => {
    if (r.ok) return;
    if (r.motivo === 'cargos') setPaso({ tipo: 'con_deuda', sigueEn: r.sigueEn });
    // El límite responde antes de mirar en qué mesa está: no dice nada de eso.
    else if (r.motivo === 'limite') setPaso({ tipo: 'pregunta', aviso: 'Hubo muchos intentos seguidos y no te cambiamos. Espera unos segundos y vuelve a intentarlo.' });
    else if (r.motivo === 'sin_respuesta') {
      setRepeticion({ desde: toque, alInstante: false, pedidaS: r.reintentarEn });
      setPaso({ tipo: 'sin_confirmar' });
    } else if (r.motivo === 'otra_pantalla') setPaso({ tipo: 'pregunta' });
    else setPaso({ tipo: 'sigue', motivo: r.motivo, sigueEn: r.sigueEn, mesaNueva: r.mesaNueva });
  };

  // Las dos pantallas con «Cambiarme a esta mesa»: la que pregunta y la que dice que no se pudo por algo pasajero.
  const conCambiarme = paso.tipo === 'sigue' ? paso.motivo === 'generico' : puedeCambiarse && paso.tipo === 'pregunta';
  const alTocar = useAlUnirse(conCambiarme);
  const cambiarse = async () => {
    if (cambiandoYa.current || !alTocar()) return; // un segundo toque no lanza otro cambio
    cambiandoYa.current = true;
    setCambiando(true);
    setAviso(null);
    const toque = Date.now();
    try {
      mostrar(await pedirCambio(), toque);
    } finally {
      cambiandoYa.current = false;
      setCambiando(false);
    }
  };

  // Sin respuesta se repite el mismo cambio unos minutos; «Intentarlo ahora» abre otro plazo y no espera.
  const sinConfirmar = paso.tipo === 'sin_confirmar';
  const alRepetir = useRef({ pedirCambio, mostrar });
  alRepetir.current = { pedirCambio, mostrar };
  useEffect(() => {
    if (!sinConfirmar || !repeticion) return;
    const { detener } = iniciarRepeticion({
      ...repeticion,
      repetir: (signal) => alRepetir.current.pedirCambio(signal),
      alEnviar: setRepitiendo,
      alContestar: (r) => alRepetir.current.mostrar(r, repeticion.desde),
      alVencer: () => setPaso({ tipo: 'sin_saber' }),
    });
    return () => {
      detener();
      setRepitiendo(false);
    };
  }, [sinConfirmar, repeticion]);
  const intentarAhora = () => {
    if (buscandoYa.current) return;
    setAviso(null);
    setRepeticion({ desde: Date.now(), alInstante: true, pedidaS: null });
    setPaso((p) => (p.tipo === 'sin_confirmar' ? p : { tipo: 'sin_confirmar' }));
  };

  const verMiMesa = async () => {
    if (buscandoYa.current) return;
    buscandoYa.current = true;
    setBuscando(true);
    setAviso(null);
    try {
      const r = await onVerMiMesa();
      if (r === 'otra') onSeguir();
      else if (r === 'escanea') setAviso('Escanea el QR de la mesa en la que estás: si ahí está tu lugar, entras directo.');
      else if (r === 'sin_respuesta') setAviso('No pudimos abrir tu mesa. Espera un momento y vuelve a intentarlo.');
    } finally {
      buscandoYa.current = false;
      setBuscando(false);
    }
  };

  const llamar = async () => {
    if (llamandoYa.current) return;
    llamandoYa.current = true;
    setLlamando(true);
    setAviso(null);
    setSinSaberHasta(null);
    setReciente(null);
    setConfirmado(false); // «va para allá» es de la llamada que salió bien, no de ésta
    const intento = claveDeLlamada(clave.current, nuevaClave);
    clave.current = intento;
    try {
      await servicioOrden.llamarMesero(intento.clave);
      clave.current = null;
      setLlamado(true);
      setConfirmado(true);
    } catch (error) {
      const clase = claseDeError(error);
      if (clase === 'limite' && error instanceof ErrorApi && error.codigo === 'LLAMADA_RECIENTE') {
        clave.current = null;
        setLlamado(true);
        const espera = error.reintentarEn;
        setReciente(espera ? { hasta: Date.now() + espera * 1000, minutos: enMinutos(espera) } : { hasta: null, minutos: null });
      } else if (clase === 'cerrada' || clase === 'fuera_de_la_mesa' || clase === 'credencial') {
        // La otra mesa ya no es suya: se vuelve a la entrada de ésta (la vista que toque, con las pantallas de siempre).
        clave.current = null;
        if (onVolverAEntrar) onVolverAEntrar();
        else setAviso('Esa mesa ya no está abierta para ti. Vuelve a escanear el QR.');
      } else if (clase === 'mesa_cambiada') {
        clave.current = null; // ya está en otra (AC-34.7): quien pinta esta pantalla dice en cuál
      } else {
        if (dijoQueNo(error)) clave.current = null;
        else setSinSaberHasta(intento.desde + ESPERA_LLAMADA_MS); // otro toque es el mismo intento
        setAviso(textoDeFalloDeLlamada(falloDeLaLlamada(error)));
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
        <div className={`${e.centrado} ${estilos.caja}`}>
          <div className={e.ilustracion} aria-hidden="true">
            …
          </div>
          <h1 ref={titulo} tabIndex={-1} className={`${e.titulo} ${estilos.titulo}`}>
            Estamos confirmando tu cambio de mesa
          </h1>
          <p className={e.texto}>Todavía no nos confirman el cambio. Lo seguimos intentando; no tienes que hacer nada más.</p>
          <Boton variante="secundario" cargando={repitiendo} conservarFoco onClick={intentarAhora}>
            Intentarlo ahora
          </Boton>
        </div>
      </Pantalla>
    );
  }
  if (paso.tipo === 'sin_saber') {
    return (
      <Pantalla>
        <div className={`${e.centrado} ${estilos.caja}`}>
          <div className={e.ilustracion} aria-hidden="true">
            ?
          </div>
          <h1 ref={titulo} tabIndex={-1} className={`${e.titulo} ${estilos.titulo}`}>
            No pudimos confirmar tu cambio de mesa
          </h1>
          <p className={e.texto}>No nos llegó la respuesta, así que no sabemos si te cambiaste. Puedes intentarlo otra vez o abrir la mesa en la que estás.</p>
          <Boton disabled={buscando} onClick={intentarAhora}>
            Intentarlo ahora
          </Boton>
          <Boton variante="secundario" cargando={buscando} conservarFoco onClick={() => void verMiMesa()}>
            Ver mi mesa
          </Boton>
          {aviso && (
            <p className={estilos.error} role="alert">
              {aviso}
            </p>
          )}
        </div>
      </Pantalla>
    );
  }

  const seguirEn = numero != null ? `Seguir en la mesa ${numero}` : 'Seguir en mi mesa';
  if (paso.tipo === 'sigue') {
    const conOtroCodigo = onOtroCodigo && (PIDEN_OTRO_CODIGO as readonly string[]).includes(paso.motivo);
    return (
      <Pantalla>
        <div className={`${e.centrado} ${estilos.caja}`}>
          <div className={e.ilustracion} aria-hidden="true">
            ↩
          </div>
          <h1 ref={titulo} tabIndex={-1} className={`${e.titulo} ${estilos.titulo}`}>
            {`Sigues en ${donde}`}
          </h1>
          <p className={e.texto}>{`${porQue(paso.motivo, paso.mesaNueva)} Tu lugar y lo que pediste en ${donde} siguen como estaban.`}</p>
          <Boton disabled={cambiando} onClick={seguir}>
            {seguirEn}
          </Boton>
          {conOtroCodigo && (
            <Boton variante="secundario" onClick={onOtroCodigo}>
              {paso.motivo === 'llave_necesaria' ? 'Escribir el código' : 'Escribir el código otra vez'}
            </Boton>
          )}
          {conCambiarme && (
            <AlUnirse analitica={analitica} nivel={2}>
              <Boton variante="secundario" cargando={cambiando} onClick={() => void cambiarse()}>
                Cambiarme a esta mesa
              </Boton>
            </AlUnirse>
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
      <div className={`${e.centrado} ${estilos.caja}`}>
        <div className={e.ilustracion} aria-hidden="true">
          ↩
        </div>
        {noSeHizo && (
          <p ref={refNoSeHizo} className={estilos.error} role="alert">
            {NO_SE_HIZO}
          </p>
        )}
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
        <AlUnirse activo={conCambiarme} analitica={analitica} nivel={2}>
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
        </AlUnirse>
      </div>
    </Pantalla>
  );
}
