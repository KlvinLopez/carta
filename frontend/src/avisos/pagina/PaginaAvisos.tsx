// «Carta Avisos»: la página del iPhone (AC-45.9, AC-45.20 y AC-45.24). No tiene sesión ni puede abrir el panel: enseña
// cómo instalarse, da un código para que el dueño lo escriba en su panel y, ya conectada, el aviso que llegó.
//
// El código vive sólo en la pantalla: ni en la dirección, ni en un almacén, ni en un registro.
import { useCallback, useEffect, useRef, useState } from 'react';

import { conPlazo } from '../../compartido/plazo';
import { Boton, Tarjeta } from '../../compartido/componentes';
import { ErrorApi } from '../../compartido/http';
import { estilosPantalla as e, Pantalla } from '../../compartido/pantalla/Pantalla';
import type { AlmacenDeAvisos, AvisoGuardado } from '../almacen';
import { HAY_AVISO } from '../mensajes';
import { aparato, datosDe, instalada, pedirPermiso, puedeAvisar, suscribirDeNuevo, suscripcionActual } from '../navegador';
import type { Codigo, ServicioSinSesion } from '../servicio';
import { CAMBIALO_EN_LOS_AJUSTES, NO_SE_PUDO_ACTIVAR, NO_TE_VA_A_AVISAR, YA_NO_RECIBE } from '../textos';
import estilos from './PaginaAvisos.module.css';

/** Este iPhone llegó a estar conectado: sólo entonces «ya no recibe» quiere decir algo. */
const CLAVE_CONECTADO = 'carta.avisos.conectado';
export const CADA_CUANTO_PREGUNTA_MS = 3_000;
const VENCIO = 'El código venció. Pide otro.';

type Vista =
  | { a: 'cargando' | 'no-es-iphone' | 'instalar' | 'sin-soporte' | 'negado' | 'conectado' | 'sin-saber' }
  | { a: 'activar'; aviso: string | null }
  | { a: 'codigo'; codigo: string; vence: number };

const marca = {
  leer: () => {
    try {
      return localStorage.getItem(CLAVE_CONECTADO) === '1';
    } catch {
      return false;
    }
  },
  poner: (conectado: boolean) => {
    try {
      if (conectado) localStorage.setItem(CLAVE_CONECTADO, '1');
      else localStorage.removeItem(CLAVE_CONECTADO);
    } catch {
      // Sin almacenamiento sólo se pierde el «ya no recibe».
    }
  },
};

const hora = (fecha: Date) => `${fecha.getHours()}:${String(fecha.getMinutes()).padStart(2, '0')}`;

export function cuandoLlego(llego: number, ahora: Date): string {
  const fecha = new Date(llego);
  const hoy = fecha.toDateString() === ahora.toDateString();
  return hoy ? `Llegó a las ${hora(fecha)}` : `Llegó el ${fecha.toLocaleDateString('es-MX', { day: 'numeric', month: 'short' })} a las ${hora(fecha)}`;
}

/** El que se enseña: el que se tocó, salvo que después de tocarlo haya llegado otro. */
async function elAviso(almacen: AlmacenDeAvisos): Promise<AvisoGuardado | null> {
  const [tocado, ultimo] = await Promise.all([almacen.leer('tocado').catch(() => null), almacen.leer('ultimo').catch(() => null)]);
  if (!tocado) return ultimo;
  return ultimo && ultimo.llego > (tocado.tocadoEn ?? tocado.llego) ? ultimo : tocado;
}

export function PaginaAvisos({ servicio, almacen, ahora = () => new Date() }: { servicio: ServicioSinSesion; almacen: AlmacenDeAvisos; ahora?: () => Date }) {
  const [vista, setVista] = useState<Vista>({ a: 'cargando' });
  const [aviso, setAviso] = useState<AvisoGuardado | null>(null);
  const [activando, setActivando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [llave, setLlave] = useState<string | null>(null);
  const [suscrito, setSuscrito] = useState(false);
  const vivo = useRef(true);
  const turno = useRef(0);
  const enCamino = useRef(false);

  /** Cómo está este iPhone. Sin respuesta no cambia nada de lo que se veía. */
  const revisar = useCallback(async (codigoVencido = false) => {
    void elAviso(almacen).then((nuevo) => vivo.current && setAviso(nuevo));
    if (aparato() !== 'iphone') return setVista({ a: 'no-es-iphone' });
    if (!instalada()) return setVista({ a: 'instalar' });
    if (!puedeAvisar()) return setVista({ a: 'sin-soporte' });
    if (Notification.permission === 'denied') return setVista({ a: 'negado' });
    // Una a la vez: descartar la que viene en camino para lanzar otra, con señal mala, no llegaba nunca a «Conectado».
    if (enCamino.current) return;
    enCamino.current = true;
    const mio = ++turno.current;
    const vigente = () => vivo.current && mio === turno.current;
    try {
      const suscripcion = await suscripcionActual();
      if (vigente()) setSuscrito(suscripcion !== null);
      const conectado =
        suscripcion !== null &&
        Notification.permission === 'granted' &&
        (await conPlazo((signal) => servicio.sigo(suscripcion.endpoint, signal))).conectado;
      if (!vigente()) return;
      if (conectado) {
        marca.poner(true);
        return setVista({ a: 'conectado' });
      }
      const yaNo = marca.leer() ? YA_NO_RECIBE : null;
      // Con un código en pantalla se sigue esperando a que lo escriban; vencido, ya se preguntó y se ofrece otro.
      setVista((antes) => {
        if (antes.a === 'codigo') return codigoVencido ? { a: 'activar', aviso: VENCIO } : antes;
        return { a: 'activar', aviso: yaNo ?? (antes.a === 'activar' ? antes.aviso : null) };
      });
    } catch {
      if (vigente()) setVista((antes) => (antes.a === 'cargando' ? { a: 'sin-saber' } : antes));
    } finally {
      enCamino.current = false;
    }
  }, [servicio, almacen]);

  useEffect(() => {
    vivo.current = true;
    void revisar();
    const alVolver = () => {
      if (document.visibilityState === 'visible') void revisar();
    };
    const alAvisar = (evento: MessageEvent) => {
      if ((evento.data as { tipo?: unknown } | null)?.tipo === HAY_AVISO) void revisar();
    };
    document.addEventListener('visibilitychange', alVolver);
    const workers = navigator.serviceWorker;
    workers?.addEventListener('message', alAvisar);
    workers?.startMessages?.();
    return () => {
      vivo.current = false;
      document.removeEventListener('visibilitychange', alVolver);
      workers?.removeEventListener('message', alAvisar);
    };
  }, [revisar]);

  // La llave se pide antes del toque: sin ella no hay nada que ofrecer, y así el toque va directo al permiso.
  const sePuedeActivar = vista.a === 'activar';
  useEffect(() => {
    if (!sePuedeActivar || llave) return;
    servicio.llave().then(
      (r) => vivo.current && setLlave(r.llave_publica || null),
      (fallo: unknown) => {
        if (vivo.current && fallo instanceof ErrorApi && fallo.codigo === 'AVISOS_NO_DISPONIBLES') setError(NO_SE_PUDO_ACTIVAR);
      },
    );
  }, [sePuedeActivar, llave, servicio]);

  const esperando = vista.a === 'codigo' ? vista : null;
  const vence = esperando?.vence;
  // Mientras haya suscripción se sigue preguntando: el servidor da otros 10 minutos cuando el dueño escribe el código,
  // así que puede quedar conectado después de que aquí venció.
  const preguntar = vista.a === 'codigo' || (vista.a === 'activar' && suscrito);
  useEffect(() => {
    if (!preguntar) return;
    const reloj = setInterval(() => {
      if (document.visibilityState === 'visible') void revisar(vence !== undefined && ahora().getTime() >= vence);
    }, CADA_CUANTO_PREGUNTA_MS);
    return () => clearInterval(reloj);
  }, [preguntar, vence, revisar, ahora]);

  async function activar() {
    setError(null);
    setActivando(true);
    try {
      // Antes de cualquier espera: es la respuesta al toque.
      if (!(await pedirPermiso())) {
        setVista(Notification.permission === 'denied' ? { a: 'negado' } : { a: 'activar', aviso: 'Sin el permiso no podemos avisarte.' });
        return;
      }
      turno.current += 1; // una revisión en camino ya no habla de lo que viene
      // Activar estrena suscripción: si la de ahora ya está conectada, tocarlo la desconectaba.
      const previa = await suscripcionActual();
      if (previa && (await conPlazo((signal) => servicio.sigo(previa.endpoint, signal))).conectado) {
        marca.poner(true);
        setVista({ a: 'conectado' });
        return;
      }
      const publica = llave ?? (await servicio.llave()).llave_publica;
      const suscripcion = await suscribirDeNuevo(publica);
      const nuevo: Codigo = await servicio.pedirCodigo(datosDe(suscripcion));
      turno.current += 1;
      setSuscrito(true);
      marca.poner(false);
      setVista({ a: 'codigo', codigo: nuevo.codigo, vence: ahora().getTime() + nuevo.vence_en_s * 1000 });
    } catch (fallo) {
      setError(textoDelFallo(fallo));
    } finally {
      setActivando(false);
    }
  }

  return (
    <Pantalla>
      <h1 className={e.titulo}>Carta Avisos</h1>
      {aviso && vista.a !== 'instalar' && (
        <Tarjeta className={estilos.aviso}>
          <p className={estilos.asunto}>{aviso.titulo}</p>
          {aviso.cuerpo && <p>{aviso.cuerpo}</p>}
          <p className={e.texto}>{cuandoLlego(aviso.llego, ahora())}.</p>
          <p className={e.texto}>Llama al restaurante. Para ver las mesas, abre tu panel.</p>
          <a className={estilos.enlace} href="/admin">
            Abrir mi panel
          </a>
        </Tarjeta>
      )}

      {vista.a === 'cargando' && (
        <p className={e.texto} role="status">
          Revisando…
        </p>
      )}
      {vista.a === 'no-es-iphone' && (
        <>
          <p className={e.texto}>Esta página es para los avisos en iPhone. En un Android, entra a tu panel y abre Ajustes → Avisos.</p>
          <a className={estilos.enlace} href="/admin/ajustes">
            Abrir mi panel
          </a>
        </>
      )}
      {vista.a === 'instalar' && (
        <section aria-labelledby="como-instalar">
          <h2 id="como-instalar" className={estilos.asunto}>
            Pon Carta Avisos en tu pantalla de inicio
          </h2>
          <ol className={estilos.pasos}>
            <li>Toca «Compartir».</li>
            <li>Toca «Agregar a Inicio».</li>
            <li>Si aparece, deja encendido «Abrir como app web».</li>
            <li>Toca «Agregar».</li>
          </ol>
          <p className={e.texto}>Después abre «Carta Avisos» desde el ícono.</p>
        </section>
      )}
      {vista.a === 'sin-soporte' && <p className={e.texto}>{NO_TE_VA_A_AVISAR} Actualiza tu iPhone y vuelve a abrir esta página.</p>}
      {vista.a === 'negado' && (
        <p className={e.texto} role="status">
          {NO_TE_VA_A_AVISAR} {CAMBIALO_EN_LOS_AJUSTES}
        </p>
      )}
      {vista.a === 'sin-saber' && (
        <p className={e.texto} role="status">
          No pudimos comprobar si este iPhone recibe avisos. Vuelve a abrirla cuando tengas señal.
        </p>
      )}
      {vista.a === 'activar' && (
        <>
          {vista.aviso && (
            <p className={e.texto} role="status">
              {vista.aviso}
            </p>
          )}
          <p className={e.texto}>Te avisamos cuando una comanda lleve mucho sin atender.</p>
          {error !== NO_SE_PUDO_ACTIVAR && (
            <Boton ancho cargando={activando} conservarFoco onClick={() => void activar()}>
              Activar
            </Boton>
          )}
        </>
      )}
      {esperando && (
        <section aria-labelledby="tu-codigo">
          <h2 id="tu-codigo" className={estilos.asunto}>
            Escribe este código en tu panel
          </h2>
          <p className={estilos.codigo}>{esperando.codigo}</p>
          <p className={e.texto}>En tu panel: Ajustes → Avisos → Conectar un iPhone. Vence a las {hora(new Date(esperando.vence))}.</p>
          <p className={e.texto}>Después te llegará aquí un aviso con un número. Escríbelo también en tu panel.</p>
        </section>
      )}
      {vista.a === 'conectado' && (
        <>
          <p className={estilos.asunto} role="status">
            Conectado. Este iPhone recibe tus avisos.
          </p>
          {/* Con un aviso guardado, el botón ya está en su tarjeta: tocar una de prueba no deja ninguno. */}
          {!aviso && (
            <a className={estilos.enlace} href="/admin">
              Abrir mi panel
            </a>
          )}
        </>
      )}
      {error && (
        <p className={e.texto} role="alert">
          {error}
        </p>
      )}
    </Pantalla>
  );
}

function textoDelFallo(fallo: unknown): string {
  if (fallo instanceof ErrorApi) {
    if (fallo.codigo === 'AVISOS_NO_DISPONIBLES') return NO_SE_PUDO_ACTIVAR;
    // Lo que el servidor rechaza con motivo se dice con sus palabras; lo demás, sin adivinar qué pasó.
    if (fallo.codigo === 'DEMASIADOS_CODIGOS' || fallo.codigo === 'SUSCRIPCION_NO_VALIDA' || fallo.codigo === 'DEMASIADAS_PETICIONES') return fallo.message;
  }
  return 'Algo falló al activar. Revisa tu señal y toca «Activar» otra vez.';
}
