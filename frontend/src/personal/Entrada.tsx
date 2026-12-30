import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

import { Avatar, Boton, Sacudida, Tarjeta } from '../compartido/componentes';
import { ErrorApi, ESTADO_SIN_RED } from '../compartido/http';
import { Cargando } from '../compartido/pantalla/Cargando';
import { Pantalla, estilosPantalla as e } from '../compartido/pantalla/Pantalla';
import { AvisoDelPin } from './AvisoDelPin';
import estilos from './Personal.module.css';
import type { PersonalDelRestaurante, PersonaParaEntrar, ServicioOp, SesionPersonal } from './servicio';

export const PIN_MIN = 4;
export const PIN_MAX = 6;

interface Props {
  servicio: ServicioOp;
  slug: string;
  /** Por qué se volvió aquí (baja, PIN cambiado, cookie vencida). */
  motivo?: string | null;
  /** Lo que falta por mandar y se repite solo (un «Salir» sin red). Se ve en los tres momentos de la entrada. */
  pendiente?: string | null;
  onEntrar: (sesion: SesionPersonal) => void;
}

type Lista = { fase: 'cargando' } | { fase: 'lista'; datos: PersonalDelRestaurante } | { fase: 'error'; mensaje: string };

/** `/staff/:slug`: los nombres activos y el teclado de PIN de 4 a 6 dígitos (AC-26.1). */
export function Entrada({ servicio, slug, motivo = null, pendiente = null, onEntrar }: Props) {
  const notaPendiente = pendiente && (
    <p className={estilos.aviso} role="status">
      {pendiente}
    </p>
  );
  const [lista, setLista] = useState<Lista>({ fase: 'cargando' });
  const [persona, setPersona] = useState<PersonaParaEntrar | null>(null);
  const [intento, setIntento] = useState(0);

  useEffect(() => {
    const control = new AbortController();
    setLista({ fase: 'cargando' });
    servicio
      .personal(slug, control.signal)
      .then((datos) => setLista({ fase: 'lista', datos }))
      .catch((error: unknown) => {
        if (control.signal.aborted) return;
        const sinRed = error instanceof ErrorApi && error.estado === ESTADO_SIN_RED;
        setLista({
          fase: 'error',
          mensaje:
            error instanceof ErrorApi && error.estado === 404
              ? 'No encontramos este restaurante. Revisa el enlace que te dio tu capitán.'
              : sinRed
                ? 'Sin conexión. Revisa tu red e inténtalo de nuevo.'
                : 'No pudimos cargar al personal. Inténtalo de nuevo en un momento.',
        });
      });
    return () => control.abort();
  }, [servicio, slug, intento]);

  if (lista.fase === 'cargando') return <Cargando texto="Buscando al personal…" />;
  if (lista.fase === 'error') {
    return (
      <Pantalla>
        <header className={e.encabezado}>
          <span className={e.marca}>Carta</span>
          <h1 className={e.titulo}>No pudimos abrir la lista</h1>
          <p className={e.texto} role="alert">
            {lista.mensaje}
          </p>
        </header>
        {notaPendiente}
        <Boton ancho onClick={() => setIntento((n) => n + 1)}>
          Volver a intentar
        </Boton>
      </Pantalla>
    );
  }

  /** Los nombres y el teclado empiezan arriba: con muchos nombres, el desplazamiento de uno dejaba fuera al otro. */
  const elegir = (quien: PersonaParaEntrar | null) => {
    setPersona(quien);
    window.scrollTo?.(0, 0);
  };

  if (persona) {
    return (
      <TecladoPin
        servicio={servicio}
        slug={slug}
        persona={persona}
        restaurante={lista.datos.restaurante_nombre}
        aviso={lista.datos.aviso}
        nota={notaPendiente}
        onVolver={() => elegir(null)}
        onEntrar={onEntrar}
      />
    );
  }

  return (
    <Pantalla>
      <header className={e.encabezado}>
        <span className={e.marca}>Carta</span>
        <p className={e.sobretitulo}>Personal · {lista.datos.restaurante_nombre}</p>
        <h1 className={e.titulo}>¿Quién eres?</h1>
        <p className={e.texto}>Elige tu nombre y teclea tu PIN para ver las mesas.</p>
      </header>
      {motivo && (
        <p className={estilos.aviso} role="status">
          {motivo}
        </p>
      )}
      {notaPendiente}
      {lista.datos.personas.length === 0 ? (
        <p className={estilos.vacio}>Todavía no hay personal registrado. Pídele al dueño que te dé de alta.</p>
      ) : (
        <div className={e.lista}>
          {lista.datos.personas.map((p) => (
            <Tarjeta key={p.id} accion={{ nombre: `Entrar como ${p.nombre}`, alTocar: () => elegir(p) }}>
              <div className={e.fila}>
                <Avatar nombre={p.nombre} />
                <h3>{p.nombre}</h3>
              </div>
            </Tarjeta>
          ))}
        </div>
      )}
      {lista.datos.aviso && <AvisoDelPin servicio={servicio} slug={slug} aviso={lista.datos.aviso} />}
    </Pantalla>
  );
}

interface PropsPin {
  servicio: ServicioOp;
  slug: string;
  persona: PersonaParaEntrar;
  restaurante: string;
  aviso: PersonalDelRestaurante['aviso'];
  nota: ReactNode;
  onVolver: () => void;
  onEntrar: (sesion: SesionPersonal) => void;
}

function mensajeDeError(error: unknown): string {
  if (error instanceof ErrorApi) {
    if (error.estado === 401 || error.estado === 422) return 'PIN incorrecto. Revísalo e inténtalo de nuevo.';
    if (error.estado === 429) {
      return error.reintentarEn
        ? `Demasiados intentos. Espera ${error.reintentarEn} s antes de volver a intentar.`
        : 'Demasiados intentos. Espera un momento antes de volver a intentar.';
    }
    if (error.estado === 404) return 'Este restaurante no existe o no está activo. Revisa el enlace que te dio tu capitán.';
    if (error.estado === ESTADO_SIN_RED) return 'Sin conexión. Revisa tu red e inténtalo de nuevo.';
  }
  return 'No pudimos entrar. Inténtalo de nuevo en un momento.';
}

function TecladoPin({ servicio, slug, persona, restaurante, aviso, nota, onVolver, onEntrar }: PropsPin) {
  // El PIN vive sólo en este estado: nunca en el almacenamiento, la URL ni un log.
  const [pin, setPin] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fallos, setFallos] = useState(0);
  const vivo = useRef(true);
  useEffect(() => {
    vivo.current = true;
    return () => {
      vivo.current = false;
    };
  }, []);

  const agregar = (d: string) => {
    setError(null);
    setPin((p) => (p.length < PIN_MAX ? p + d : p));
  };
  const borrar = () => setPin((p) => p.slice(0, -1));

  const enviar = useCallback(async () => {
    if (pin.length < PIN_MIN || enviando) return;
    setEnviando(true);
    setError(null);
    try {
      const sesion = await servicio.entrar(slug, persona.id, pin);
      if (vivo.current) onEntrar(sesion);
    } catch (falla) {
      if (!vivo.current) return;
      setError(mensajeDeError(falla));
      setFallos((n) => n + 1);
      // Un PIN equivocado no se conserva; sin red, sí (nada se aplicó y teclearlo otra vez cuesta).
      if (!(falla instanceof ErrorApi && falla.estado === ESTADO_SIN_RED)) setPin('');
      setEnviando(false);
    }
  }, [pin, enviando, servicio, slug, persona.id, onEntrar]);

  // Teclado físico (tablet con teclado, computadora): se escucha en el documento, sin depender de qué botón tiene el foco.
  const teclas = useRef({ agregar, borrar, enviar });
  teclas.current = { agregar, borrar, enviar };
  useEffect(() => {
    const alTeclear = (ev: globalThis.KeyboardEvent) => {
      if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
      // Con una hoja abierta (el aviso de privacidad) lo que se teclea no es el PIN, venga de donde venga la tecla: si el
      // botón que tenía el foco desaparece, la siguiente llega desde `body`.
      if (document.querySelector('[role="dialog"]')) return;
      const sobreBoton = ev.target instanceof HTMLButtonElement;
      if (/^[0-9]$/.test(ev.key)) teclas.current.agregar(ev.key);
      else if (ev.key === 'Backspace') teclas.current.borrar();
      // Enter sobre un botón ya lo activa el navegador: aquí sólo cuenta fuera de ellos.
      else if (ev.key === 'Enter' && !sobreBoton) void teclas.current.enviar();
    };
    document.addEventListener('keydown', alTeclear);
    return () => document.removeEventListener('keydown', alTeclear);
  }, []);

  return (
    <Pantalla>
      <div className={e.lista}>
        <header className={e.encabezado}>
          <span className={e.marca}>Carta</span>
          <p className={e.sobretitulo}>{restaurante}</p>
          <h1 className={e.titulo}>Hola, {persona.nombre}</h1>
          <p className={e.texto}>Teclea tu PIN de 4 a 6 dígitos.</p>
        </header>
        {nota}
        {/* PIN equivocado: los puntos se sacuden; el mensaje en rojo es lo que lo dice (también con movimiento reducido). */}
        <Sacudida intentos={fallos}>
          <div className={estilos.puntos} role="img" aria-label={`${pin.length} dígitos tecleados`}>
            {Array.from({ length: Math.max(PIN_MIN, pin.length) }, (_, i) => (
              <span key={i} className={estilos.punto} data-lleno={i < pin.length} />
            ))}
          </div>
        </Sacudida>
        {error && (
          <p className={estilos.error} role="alert">
            {error}
          </p>
        )}
        <div className={estilos.teclado}>
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
            <button key={d} type="button" className={estilos.tecla} onClick={() => agregar(d)} disabled={enviando}>
              {d}
            </button>
          ))}
          <button type="button" className={`${estilos.tecla} ${estilos.teclaTexto}`} onClick={onVolver} disabled={enviando}>
            Atrás
          </button>
          <button type="button" className={estilos.tecla} onClick={() => agregar('0')} disabled={enviando}>
            0
          </button>
          <button type="button" className={`${estilos.tecla} ${estilos.teclaTexto}`} onClick={borrar} disabled={enviando} aria-label="Borrar un dígito">
            Borrar
          </button>
        </div>
        <Boton ancho cargando={enviando} disabled={pin.length < PIN_MIN} onClick={() => void enviar()}>
          Entrar
        </Boton>
      </div>
      {aviso && <AvisoDelPin servicio={servicio} slug={slug} aviso={aviso} />}
    </Pantalla>
  );
}
