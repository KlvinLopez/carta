// Lo que la tarjeta «Activar avisos» sabe de este aparato y lo que hace con él (T-4.71, AC-45.35). Vive por encima de las
// rutas del personal: si viviera en la tarjeta, volver de una mesa la preguntaría otra vez y movería la rejilla.
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';

import { datosDe, enDosPasadas, pedirPermiso, puedeAvisar } from '../../avisos/navegador';
import { ErrorApi } from '../../compartido/http';
import { esRechazoDeAparato } from '../aparato';
import { faltaPorAvisar } from '../salidaPendiente';
import { sinRespuesta, textoDeFallo } from '../textos';
import { cerrarNotificacionesDelPersonal, conOtraLlave, faltaInstalar, suscribirAlPersonal, suscripcionDelPersonal } from './navegador';
import type { AvisosDelAparato, PruebaDelAparato, ServicioAvisosPersonal } from './servicio';

export type EstadoAvisos =
  /** `oculta`: Carta no manda avisos ahora, o no se pudo preguntar. No se pinta nada.
   *  `quitados`: se acaban de quitar y no hay nada que ofrecer; queda dicho. */
  | { a: 'cargando' | 'oculta' | 'instalar' | 'sin_soporte' | 'bloqueada' | 'pide_pin' | 'recibe' | 'quitados' }
  | { a: 'apagada'; llave: string }
  /** Carta no manda avisos ahora, pero este navegador tiene una suscripción: se puede quitar. */
  | { a: 'suspendidos' };

export type Haciendo = 'activar' | 'prueba' | 'quitar' | null;

export const SIN_PERMISO = 'Sin el permiso este aparato no te puede avisar. Puedes activarlo cuando quieras.';
export const NO_QUEDO = 'No quedaron activados. Toca «Activar avisos» otra vez.';
export const DIRECCION_QUE_NO_SIRVE = 'El navegador dio una dirección que Carta no puede usar. Toca «Activar avisos» otra vez.';
export const NAVEGADOR_NO_PUDO = 'El navegador no pudo activar los avisos. Inténtalo de nuevo.';
export const NO_SE_SABE = 'No supimos si quedó. Revisa lo que dice aquí.';
export const YA_NO_RECIBE = 'Este aparato ya no recibe avisos.';
export const QUITADOS = 'Listo: este aparato ya no te va a avisar.';
export const NO_SE_SABE_SI_SE_QUITARON = 'No supimos si se quitaron. Inténtalo de nuevo.';
export const DEMASIADAS_PRUEBAS = 'Ya mandaste muchas de prueba. Espera un rato.';
export const COMO_SALIO: Record<PruebaDelAparato['salio'], string> = {
  si: 'Listo: te debe llegar en unos segundos.',
  quiza: 'La mandamos, pero no supimos si salió. Espera un momento.',
  no: 'El servicio de avisos no la aceptó. Inténtalo de nuevo en un rato.',
  ya_no_existe: YA_NO_RECIBE,
};

const codigoDe = (error: unknown): string | null => (error instanceof ErrorApi ? error.codigo : null);

/**
 * Un «Quitar» que el navegador cumplió y Carta no oyó. Mientras Carta crea que este aparato recibe, se lo dice al dueño en
 * Pedidos y le deja el aviso a él para más tarde; se repite hasta que conteste. En memoria: con la app cerrada se pierde.
 */
export interface BajaPendiente {
  falta: boolean;
  enCamino: Promise<void> | null;
}

/** No contestó, o pidió el PIN antes de hacerlo. */
const sigueFaltando = (error: unknown): boolean => faltaPorAvisar(error) || (error instanceof ErrorApi && error.estado === 401);

function segun(respuesta: AvisosDelAparato): EstadoAvisos {
  if (Notification.permission === 'denied') return { a: 'bloqueada' };
  // Con el permiso otra vez en «preguntar» no enseña nada, aunque Carta le mande.
  if (respuesta.recibe && Notification.permission === 'granted') return { a: 'recibe' };
  return respuesta.llave_publica ? { a: 'apagada', llave: respuesta.llave_publica } : { a: 'oculta' };
}

interface Opciones {
  servicio: ServicioAvisosPersonal;
  alNoAutorizado: (error?: unknown) => void;
  onSinAparato: () => void;
  /** Una llave nueva que no se llegó a guardar. Vive por encima del panel: la puerta del PIN lo vuelve a montar. */
  porRenovar: MutableRefObject<boolean>;
  /** Por encima del panel, igual que `porRenovar`. */
  porQuitar: MutableRefObject<BajaPendiente>;
}

export function useAvisosDelAparato({ servicio, alNoAutorizado, onSinAparato, porRenovar, porQuitar }: Opciones) {
  const [estado, setEstado] = useState<EstadoAvisos>({ a: 'cargando' });
  const [haciendo, setHaciendo] = useState<Haciendo>(null);
  const [nota, setNota] = useState<string | null>(null);
  const turno = useRef(0);
  const ocupado = useRef(false);
  const llaveConocida = useRef<string | null>(null);
  const vivo = useRef(true);

  /** Los rechazos que no son de los avisos: el aparato o la sesión dejaron de valer. */
  const deLaApp = useCallback(
    (error: unknown): boolean => {
      if (esRechazoDeAparato(error)) onSinAparato();
      else if (error instanceof ErrorApi && error.estado === 401) alNoAutorizado(error);
      else return false;
      return true;
    },
    [alNoAutorizado, onSinAparato],
  );

  /** Una acción a la vez: un doble toque no manda dos, y lo que se preguntó antes ya no cuenta. */
  const hacer = useCallback(async (cual: Exclude<Haciendo, null>, accion: () => Promise<void>) => {
    if (ocupado.current) return;
    ocupado.current = true;
    turno.current += 1;
    setHaciendo(cual);
    setNota(null);
    try {
      await accion();
    } finally {
      ocupado.current = false;
      if (vivo.current) setHaciendo(null);
    }
  }, []);

  /**
   * Carta cambió de llave (T-4.71): con el permiso ya dado se estrena suscripción y se guarda, sin preguntar nada. Donde
   * el navegador exige un toque (iPhone) queda el botón. Sin respuesta, o si pide el PIN, se intenta en la siguiente
   * revisión; cerrada la app, queda el botón.
   */
  const renovar = useCallback(
    (llave: string) =>
      hacer('activar', async () => {
        try {
          const respuesta = await servicio.activar(datosDe(await suscribirAlPersonal(llave)));
          porRenovar.current = false;
          setEstado(segun(respuesta));
        } catch (error) {
          porRenovar.current = sinRespuesta(error) || codigoDe(error) === 'AVISOS_PIDEN_TU_PIN';
          if (deLaApp(error)) return;
          setEstado(codigoDe(error) === 'AVISOS_PIDEN_TU_PIN' ? { a: 'pide_pin' } : { a: 'apagada', llave });
        }
      }),
    [servicio, deLaApp, hacer, porRenovar],
  );

  /** Repite el «Quitar» pendiente; uno solo en camino. Lo que no sea de los avisos lo contesta la pregunta que sigue. */
  const mandarLaBaja = useCallback(async () => {
    const baja = porQuitar.current;
    if (!baja.falta) return;
    baja.enCamino ??= servicio
      .quitar()
      .then(
        () => void (baja.falta = false),
        (error: unknown) => void (baja.falta = sigueFaltando(error)),
      )
      .finally(() => void (baja.enCamino = null));
    await baja.enCamino;
  }, [servicio, porQuitar]);

  const revisar = useCallback(async () => {
    // Lo que le falta al navegador sólo se explica si Carta manda avisos ahora: primero se le pregunta.
    const leFalta = faltaInstalar() ? 'instalar' : puedeAvisar() ? null : 'sin_soporte';
    const mio = ++turno.current;
    const vigente = () => vivo.current && mio === turno.current;
    const suscripcion = leFalta ? null : await suscripcionDelPersonal().catch(() => null);
    await mandarLaBaja();
    if (!vigente()) return;
    try {
      const respuesta = await servicio.este(suscripcion?.endpoint ?? null);
      if (!vigente()) return;
      const llave = respuesta.llave_publica;
      llaveConocida.current = llave;
      if (leFalta) return setEstado(llave ? { a: leFalta } : { a: 'oculta' });
      // Si la activación que quedó a medias sí llegó, no hay nada que repetir.
      if (respuesta.recibe) porRenovar.current = false;
      if (llave && suscripcion && !ocupado.current && Notification.permission === 'granted' && (porRenovar.current || conOtraLlave(suscripcion, llave))) return void renovar(llave);
      // Quien tiene que escribir su PIN lo sigue teniendo que hacer: preguntar no cambia eso.
      setEstado((antes) => (antes.a === 'pide_pin' && !respuesta.recibe ? antes : segun(respuesta)));
    } catch (error) {
      if (!vigente() || deLaApp(error)) return;
      if (codigoDe(error) === 'AVISOS_NO_DISPONIBLES') return setEstado({ a: suscripcion ? 'suspendidos' : 'oculta' });
      // Sin respuesta se deja lo que hubiera: al volver a la pestaña o a la red se pregunta otra vez.
      setEstado((antes) => (antes.a === 'cargando' ? { a: 'oculta' } : antes));
    }
  }, [servicio, deLaApp, renovar, porRenovar, mandarLaBaja]);

  useEffect(() => {
    vivo.current = true;
    void revisar();
    const alVolver = () => {
      if (document.visibilityState === 'visible' && !ocupado.current) void revisar();
    };
    document.addEventListener('visibilitychange', alVolver);
    window.addEventListener('online', alVolver);
    return () => {
      vivo.current = false;
      document.removeEventListener('visibilitychange', alVolver);
      window.removeEventListener('online', alVolver);
    };
  }, [revisar]);

  function activar() {
    if (ocupado.current || estado.a !== 'apagada') return;
    const { llave } = estado;
    // Lo primero del toque, antes de cualquier espera: si no, el navegador ya no pregunta.
    const permiso = pedirPermiso();
    void hacer('activar', async () => {
      try {
        if (!(await permiso)) {
          if (Notification.permission === 'denied') setEstado({ a: 'bloqueada' });
          else setNota(SIN_PERMISO);
          return;
        }
        const suscripcion = datosDe(await suscribirAlPersonal(llave));
        // El «Quitar» que vaya en camino llega antes que esto, y desde aquí ya no hay nada pendiente de quitar.
        await porQuitar.current.enCamino;
        porQuitar.current.falta = false;
        const respuesta = await servicio.activar(suscripcion);
        porRenovar.current = false;
        setEstado(segun(respuesta));
        if (!respuesta.recibe) setNota(NO_QUEDO);
      } catch (error) {
        if (deLaApp(error)) return;
        const codigo = codigoDe(error);
        if (codigo === 'AVISOS_PIDEN_TU_PIN') setEstado({ a: 'pide_pin' });
        else if (codigo === 'SUSCRIPCION_NO_VALIDA') setNota(DIRECCION_QUE_NO_SIRVE);
        else if (codigo === 'AVISOS_NO_DISPONIBLES') await revisar();
        else if (!(error instanceof ErrorApi)) setNota(NAVEGADOR_NO_PUDO);
        else if (sinRespuesta(error)) {
          // Pudo haber quedado: se pregunta, y lo que se diga sale de la respuesta.
          setNota(NO_SE_SABE);
          await revisar();
        } else setNota(textoDeFallo(error));
      }
    });
  }

  function probar() {
    void hacer('prueba', async () => {
      try {
        const { salio } = await servicio.prueba();
        setNota(COMO_SALIO[salio]);
        if (salio === 'ya_no_existe') await revisar();
      } catch (error) {
        if (deLaApp(error)) return;
        if (codigoDe(error) === 'AVISOS_SIN_ACTIVAR') {
          setNota(YA_NO_RECIBE);
          await revisar();
        } else if (error instanceof ErrorApi && error.estado === 429) setNota(DEMASIADAS_PRUEBAS);
        else if (codigoDe(error) === 'AVISOS_NO_DISPONIBLES') await revisar();
        // Sin respuesta, o con un 5xx, pudo haber salido.
        else if (sinRespuesta(error)) setNota(COMO_SALIO.quiza);
        else setNota(textoDeFallo(error));
      }
    });
  }

  function quitar() {
    void hacer('quitar', async () => {
      // Basta con que una de las dos salga: sin la suscripción del navegador no llega nada, y sin la de Carta no se envía.
      const [enCarta, enElNavegador] = await Promise.allSettled([
        servicio.quitar(),
        suscripcionDelPersonal().then((s) => (s ? s.unsubscribe() : false)),
      ]);
      const soloElNavegador = enElNavegador.status === 'fulfilled' && enElNavegador.value;
      porQuitar.current.falta = soloElNavegador && enCarta.status === 'rejected' && sigueFaltando(enCarta.reason);
      if (enCarta.status === 'rejected' && deLaApp(enCarta.reason)) return;
      if (enCarta.status === 'fulfilled' || soloElNavegador) {
        porRenovar.current = false;
        // Lo que seguía en la bandeja se va con los avisos, sin hacer esperar a «Quitar». «Salir» no la toca: tocar una
        // comanda olvidada lleva al PIN y a su mesa (AC-45.34).
        void enDosPasadas(cerrarNotificacionesDelPersonal).catch(() => undefined);
        // Deja de decir que recibe ya, sin volver a preguntar: sin red no habría respuesta.
        const llave = enCarta.status === 'fulfilled' ? enCarta.value.llave_publica : llaveConocida.current;
        setEstado(llave ? { a: 'apagada', llave } : { a: 'quitados' });
        setNota(QUITADOS);
      } else setNota(NO_SE_SABE_SI_SE_QUITARON);
    });
  }

  return { estado, haciendo, nota, activar, probar, quitar };
}

export type AvisosDelPersonal = ReturnType<typeof useAvisosDelAparato>;
