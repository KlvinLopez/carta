import { useEffect, useRef, useState } from 'react';

import { Boton } from '../compartido/componentes';
import { ErrorApi, ESTADO_SIN_RED } from '../compartido/http';
import { Pantalla, estilosPantalla as e } from '../compartido/pantalla/Pantalla';
import estilos from './Personal.module.css';
import type { ServicioOp } from './servicio';

interface Props {
  /** El servicio **sin** envolver: un 403 del aparato aquí es una respuesta, no una caída. */
  servicio: ServicioOp;
  slug: string;
  secreto: string;
  /** Este teléfono ya está autorizado en este restaurante (quizá ya lo estaba): a la lista de nombres. */
  onAutorizado: () => void;
  /** La persona dijo que no: lo que esta entrada enseñaría sin el enlace. */
  onSeguir: () => void;
  /** El enlace no sirve: lo mismo, y se dice. */
  onNoSirve: () => void;
}

type Fase =
  | { fase: 'mirando' }
  | { fase: 'sin_revisar'; mensaje: string }
  | { fase: 'pregunta'; restaurante: string; otro: string | null }
  | { fase: 'comprobando' }
  | { fase: 'sin_saber'; mensaje: string }
  | { fase: 'falta_un_paso' }
  | { fase: 'lleno'; mensaje: string };

const TITULOS = {
  sin_revisar: 'No pudimos revisar el enlace',
  sin_saber: 'No sabemos si quedó',
  falta_un_paso: 'Falta un paso',
  lleno: 'Ya no caben más aparatos',
} as const;

/** Un 4xx es la respuesta del servidor, salvo el que pide esperar (408, 429). Lo demás no dice si se hizo. */
const esDefinitivo = (error: unknown): error is ErrorApi =>
  error instanceof ErrorApi && error.estado >= 400 && error.estado < 500 && error.estado !== 408 && error.estado !== 429;
const esDeEspera = (error: unknown): boolean => error instanceof ErrorApi && error.estado === 429;

function mensajeDeEspera(error: unknown): string {
  if (esDeEspera(error)) return 'Demasiados intentos seguidos. Espera un momento y vuelve a intentar.';
  if (error instanceof ErrorApi && error.estado === ESTADO_SIN_RED) return 'Sin conexión. Revisa tu red e inténtalo de nuevo.';
  return 'Algo falló de nuestro lado. Inténtalo de nuevo en un momento.';
}

/**
 * La pregunta de «Usar este teléfono» (AC-41.15, AC-41.17). Abrir el enlace no cambia nada: mirarlo sólo lee, y lo único que
 * autoriza es tocar «Sí, usarlo». Si la respuesta de ese toque se pierde, el permiso quizá ya se gastó y no se entrega dos
 * veces: se pregunta por la lista de nombres, que contesta si este teléfono quedó, y nunca se dice «no se pudo».
 */
export function UsarEsteTelefono({ servicio, slug, secreto, onAutorizado, onSeguir, onNoSirve }: Props) {
  const [vista, setVista] = useState<Fase>({ fase: 'mirando' });
  const [intento, setIntento] = useState(0);
  const [usando, setUsando] = useState(false);
  const [espera, setEspera] = useState<string | null>(null);
  const enVuelo = useRef(false);
  const vivo = useRef(true);
  useEffect(() => {
    vivo.current = true;
    return () => {
      vivo.current = false;
    };
  }, []);
  const titulo = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    titulo.current?.focus({ preventScroll: true });
  }, [vista.fase]);
  const salidas = useRef({ onAutorizado, onNoSirve });
  salidas.current = { onAutorizado, onNoSirve };

  useEffect(() => {
    const control = new AbortController();
    setVista({ fase: 'mirando' });
    servicio
      .mirarPase(secreto, slug, control.signal)
      .then((m) => {
        if (control.signal.aborted) return;
        if (m.ya_autorizado) salidas.current.onAutorizado();
        else setVista({ fase: 'pregunta', restaurante: m.restaurante.nombre, otro: m.dejara_de_servir_en ?? null });
      })
      .catch((error: unknown) => {
        if (control.signal.aborted) return;
        if (esDefinitivo(error)) salidas.current.onNoSirve();
        else setVista({ fase: 'sin_revisar', mensaje: mensajeDeEspera(error) });
      });
    return () => control.abort();
  }, [servicio, slug, secreto, intento]);

  async function comprobar() {
    setVista({ fase: 'comprobando' });
    try {
      await servicio.personal(slug);
      if (vivo.current) onAutorizado();
    } catch (error) {
      if (!vivo.current) return;
      setVista(esDefinitivo(error) ? { fase: 'falta_un_paso' } : { fase: 'sin_saber', mensaje: mensajeDeEspera(error) });
    }
  }

  async function usarlo() {
    if (enVuelo.current) return;
    enVuelo.current = true;
    setUsando(true);
    setEspera(null);
    try {
      // Sin señal para cortarla: al salir de la pantalla, la credencial viene en esta respuesta.
      await servicio.canjearPase(secreto, slug);
      if (vivo.current) onAutorizado();
    } catch (error) {
      if (!vivo.current) return;
      if (error instanceof ErrorApi && error.estado === 409) setVista({ fase: 'lleno', mensaje: error.message });
      else if (esDefinitivo(error)) onNoSirve();
      else if (esDeEspera(error)) setEspera(mensajeDeEspera(error));
      else await comprobar();
    } finally {
      enVuelo.current = false;
      if (vivo.current) setUsando(false);
    }
  }

  if (vista.fase === 'mirando' || vista.fase === 'comprobando') {
    return (
      <Pantalla>
        <div className={e.centrado} role="status" aria-live="polite">
          <div className={e.espera} aria-hidden="true" />
          <h1 ref={titulo} tabIndex={-1} className={e.titulo}>
            Un momento…
          </h1>
          <p className={e.texto}>{vista.fase === 'mirando' ? 'Revisando el enlace.' : 'Revisando si este teléfono quedó autorizado.'}</p>
        </div>
      </Pantalla>
    );
  }

  if (vista.fase === 'pregunta') {
    return (
      <Pantalla>
        <div className={`${e.lista} ${estilos.centrar} ${estilos.conNombre}`}>
          <header className={e.encabezado}>
            <span className={e.marca}>Carta</span>
            <h1 ref={titulo} tabIndex={-1} className={e.titulo}>
              ¿Usar este teléfono en {vista.restaurante}?
            </h1>
            <p className={e.texto}>Quedará autorizado para tu personal. Para entrar se sigue pidiendo el PIN.</p>
          </header>
          {vista.otro !== null && <p className={estilos.aviso}>Este teléfono dejará de servir en {vista.otro}.</p>}
          {espera && (
            <p className={estilos.error} role="alert">
              {espera}
            </p>
          )}
          <Boton ancho cargando={usando} conservarFoco onClick={() => void usarlo()}>
            Sí, usarlo
          </Boton>
          <Boton ancho variante="fantasma" disabled={usando} onClick={onSeguir}>
            No
          </Boton>
        </div>
      </Pantalla>
    );
  }

  return (
    <Pantalla>
      <div className={e.centrado}>
        <h1 ref={titulo} tabIndex={-1} className={e.titulo}>
          {TITULOS[vista.fase]}
        </h1>
        <p className={e.texto} role="alert">
          {vista.fase === 'falta_un_paso' ? 'Vuelve a tu panel y toca otra vez «Usar este teléfono».' : vista.mensaje}
        </p>
        {vista.fase === 'sin_revisar' && <Boton onClick={() => setIntento((n) => n + 1)}>Volver a intentar</Boton>}
        {vista.fase === 'sin_saber' && <Boton onClick={() => void comprobar()}>Revisar otra vez</Boton>}
        <Boton variante="fantasma" onClick={onSeguir}>
          {vista.fase === 'lleno' ? 'Entendido' : 'Usar un código'}
        </Boton>
      </div>
    </Pantalla>
  );
}
