import { useCallback, useEffect, useRef, useState } from 'react';

import { Boton } from '../compartido/componentes';
import type { Lectura } from '../compartido/eventos/canal';
import { iniciarSondeo } from '../compartido/eventos/sondeo';
import { ErrorApi, ESTADO_SIN_RED } from '../compartido/http';
import { Pantalla, estilosPantalla as e } from '../compartido/pantalla/Pantalla';
import { consultaCadaMs } from './aparato';
import { CodigoQr } from '../compartido/qr/CodigoQr';
import estilos from './Personal.module.css';
import type { ServicioOp } from './servicio';

interface Props {
  /** El servicio **sin** envolver: las dos rutas del código sirven sin aparato autorizado (con las dos del enlace, las únicas). */
  servicio: ServicioOp;
  slug: string;
  /** El dueño aprobó: el aparato ya tiene su credencial (cookie) y pasa a la lista de nombres. */
  onAutorizado: () => void;
  /** El enlace de «Usar este teléfono» con el que se llegó no sirvió (T-4.64): se dice y se ofrece el código de siempre. */
  enlaceSinUso?: boolean;
}

export const ENLACE_SIN_USO = 'Ese enlace ya no sirve. Vuelve a tu panel y toca otra vez «Usar este teléfono».';

type Fase =
  | { fase: 'pidiendo' }
  | { fase: 'codigo'; codigo: string; venceEn: string; cadaMs: number; aviso: 'red' | 'servidor' | null }
  | { fase: 'vencido' }
  | { fase: 'error'; mensaje: string };

/** La hora de un `vence_en` raro (o ausente) se pinta «—»: nunca tumba la pantalla. */
export function horaDe(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '—';
  try {
    return new Intl.DateTimeFormat('es-MX', { hour: '2-digit', minute: '2-digit' }).format(new Date(t));
  } catch {
    return '—';
  }
}

function mensajeDeError(error: unknown): string {
  if (error instanceof ErrorApi) {
    if (error.estado === ESTADO_SIN_RED) return 'Sin conexión. Revisa tu red e inténtalo de nuevo.';
    // Tope de códigos esperando (AC-41.8): no es un error de este aparato; el servidor dice a quién acudir.
    if (error.estado === 409 && error.codigo === 'DEMASIADOS_CODIGOS' && error.message) return error.message;
    if (error.estado === 429) return 'Demasiados intentos seguidos. Espera un momento y vuelve a intentar.';
  }
  return 'No pudimos pedir el código. Revisa el enlace que te dieron e inténtalo de nuevo.';
}

/**
 * `/staff/:slug` en un aparato que el dueño no ha autorizado (US-41, AC-41.1): un aviso neutro con un código y su QR
 * que vence a los 10 minutos, **sin** nombres, teclado ni el nombre del restaurante (AC-41.3: no dice si existe). Al
 * aprobarlo el dueño, la espera lo detecta y pasa sola a la lista de nombres (AC-41.2). La espera pregunta con
 * `iniciarSondeo`: nada con la página oculta, y sin red, 429 o 5xx no la sacan.
 */
export function AparatoNoAutorizado({ servicio, slug, onAutorizado, enlaceSinUso = false }: Props) {
  const avisoDelEnlace = enlaceSinUso && <p className={estilos.aviso}>{ENLACE_SIN_USO}</p>;
  const [vista, setVista] = useState<Fase>({ fase: 'pidiendo' });
  const [intento, setIntento] = useState(0);
  // Cada pantalla nueva (pidiendo, código, vencido, error) lleva el foco a su título: un lector de pantalla la anuncia.
  const titulo = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    titulo.current?.focus({ preventScroll: true });
  }, [vista.fase]);
  const alAutorizar = useRef(onAutorizado);
  alAutorizar.current = onAutorizado;

  // Pedir el código: una sola vez por intento y sólo con la página a la vista (un código pedido en segundo plano gasta cupo).
  useEffect(() => {
    const control = new AbortController();
    let vivo = true;
    let espera: (() => void) | null = null;
    const pedir = () => {
      servicio
        .pedirCodigoAparato(slug, control.signal)
        .then((c) => {
          if (!vivo) return;
          setVista({ fase: 'codigo', codigo: c.codigo, venceEn: c.vence_en, cadaMs: consultaCadaMs(c.consulta_cada_s), aviso: null });
        })
        .catch((error: unknown) => {
          if (!vivo) return;
          // Este aparato ya está autorizado aquí (otra pestaña lo autorizó): a la lista de nombres.
          if (error instanceof ErrorApi && error.estado === 409 && error.codigo === 'APARATO_YA_AUTORIZADO') {
            alAutorizar.current();
            return;
          }
          setVista({ fase: 'error', mensaje: mensajeDeError(error) });
        });
    };
    setVista({ fase: 'pidiendo' });
    if (document.visibilityState === 'hidden') {
      const alVer = () => {
        if (document.visibilityState === 'hidden') return;
        document.removeEventListener('visibilitychange', alVer);
        espera = null;
        pedir();
      };
      document.addEventListener('visibilitychange', alVer);
      espera = () => document.removeEventListener('visibilitychange', alVer);
    } else {
      // Un tic de espera que la limpieza cancela: con `StrictMode` (desarrollo) el efecto corre, se limpia y vuelve a
      // correr, y un POST ya enviado no se puede retirar (gastaría el cupo de códigos de la red).
      const t = setTimeout(pedir, 0);
      espera = () => clearTimeout(t);
    }
    return () => {
      vivo = false;
      espera?.();
      control.abort();
    };
  }, [servicio, slug, intento]);

  const esperando = vista.fase === 'codigo';
  const cadaMs = vista.fase === 'codigo' ? vista.cadaMs : 5000;
  useEffect(() => {
    if (!esperando) return;
    let vivo = true;
    const sondeo = iniciarSondeo({
      cada: cadaMs,
      primeraLecturaTrasCada: true, // el POST que trajo el código acaba de responder
      retryAfterComoMinimo: true, // con la base caída el 503 pide 2 s: solo, daría 298 preguntas en 10 minutos por aparato
      leer: async (_etag, signal): Promise<Lectura> => {
        try {
          const r = await servicio.consultarCodigoAparato(signal);
          if (signal.aborted || !vivo) return { tipo: 'detenida' };
          if (r.estado === 'autorizado') {
            alAutorizar.current();
            return { tipo: 'detenida' };
          }
          setVista((v) => (v.fase === 'codigo' && v.aviso ? { ...v, aviso: null } : v));
          return { tipo: 'ok', etag: null };
        } catch (error) {
          if (signal.aborted || !vivo) return { tipo: 'fallo', reintentarEnS: null };
          // Un 4xx que no sea 408 ni 429 no se cura reintentando: 410 (vencido) y el resto piden un código nuevo.
          if (error instanceof ErrorApi && error.estado >= 400 && error.estado < 500 && error.estado !== 408 && error.estado !== 429) {
            setVista({ fase: 'vencido' });
            return { tipo: 'detenida' };
          }
          const aviso = error instanceof ErrorApi && error.estado === ESTADO_SIN_RED ? 'red' : 'servidor';
          setVista((v) => (v.fase === 'codigo' && v.aviso !== aviso ? { ...v, aviso } : v));
          return { tipo: 'fallo', reintentarEnS: error instanceof ErrorApi ? error.reintentarEn : null };
        }
      },
    });
    return () => {
      vivo = false;
      sondeo.detener();
    };
  }, [esperando, cadaMs, servicio]);

  const otro = useCallback(() => setIntento((n) => n + 1), []);

  if (vista.fase === 'pidiendo') {
    return (
      <Pantalla>
        <div className={e.centrado} role="status" aria-live="polite">
          <div className={e.espera} aria-hidden="true" />
          <h1 ref={titulo} tabIndex={-1} className={e.titulo}>
            Este aparato no está autorizado
          </h1>
          <p className={e.texto}>Preparando tu código…</p>
        </div>
      </Pantalla>
    );
  }

  if (vista.fase === 'error' || vista.fase === 'vencido') {
    return (
      <Pantalla>
        <div className={e.centrado}>
          <h1 ref={titulo} tabIndex={-1} className={e.titulo}>
            {vista.fase === 'vencido' ? 'El código venció' : 'Este aparato no está autorizado'}
          </h1>
          <p className={e.texto} role="alert">
            {vista.fase === 'vencido' ? 'Los códigos valen 10 minutos. Pide uno nuevo para que el dueño pueda autorizar este aparato.' : vista.mensaje}
          </p>
          {avisoDelEnlace}
          <Boton onClick={otro}>{vista.fase === 'vencido' ? 'Pedir un código nuevo' : 'Volver a intentar'}</Boton>
        </div>
      </Pantalla>
    );
  }

  return (
    <Pantalla>
      <div className={`${e.lista} ${estilos.centrar}`}>
        <header className={e.encabezado}>
          <span className={e.marca}>Carta</span>
          <h1 ref={titulo} tabIndex={-1} className={e.titulo}>
            Este aparato no está autorizado
          </h1>
          <p className={e.texto}>Pídele al dueño o gerente del restaurante que lo autorice con este código. Enséñaselo en persona.</p>
        </header>
        {avisoDelEnlace}
        <p className={estilos.codigoAparato} aria-label={`Código ${vista.codigo.split('').join(' ')}`}>
          {vista.codigo}
        </p>
        <CodigoQr texto={vista.codigo} modo="Alphanumeric" etiqueta={`Código QR de ${vista.codigo}`} className={estilos.qr} />
        <p className={e.texto} role="status">
          El código vence a las {horaDe(vista.venceEn)} y esta pantalla avanza sola en cuanto lo autorice.
        </p>
        {vista.aviso && (
          <p className={estilos.aviso} role="status">
            {vista.aviso === 'red' ? 'Sin conexión. Seguimos intentando.' : 'No pudimos revisar la autorización. Seguimos intentando.'}
          </p>
        )}
      </div>
    </Pantalla>
  );
}
