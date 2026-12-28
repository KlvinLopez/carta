import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

import { ErrorApi } from '../../compartido/http';
import { delPanel, enDuda, envios } from './memoriaDeAjustes';
import { mensajeDe } from './mensajes';
import { conPlazo, vencio } from './plazo';

/**
 * Guardar una sección sin mentir (sacada de «Mesas sin movimiento», T-4.55; la usan las cuatro de Ajustes, T-4.63):
 *
 * - **Sin una respuesta clara no se dice «no se guardó»** (sin red, 5xx, 408, 429, algo ilegible o 15 s): se lee lo que
 *   hay. Si ya es lo que se mandó, quedó; si no se puede leer, «No sabemos si se guardó». Hasta que el servidor lo
 *   aclare, lo mandado está **en duda**: la sección lo vuelve a mandar aunque se vea igual a lo guardado (el cambio puede
 *   entrar después de la lectura) y su botón sigue encendido.
 * - La duda es por restaurante y por sección, y sobrevive a salir de Ajustes y volver (sólo en memoria, y de quien la
 *   escribió: `memoriaDeAjustes`).
 * - Una respuesta que llega tarde no suelta lo que se escribió después.
 * - La respuesta de un guardado que se cruzó con otro del mismo restaurante pone sólo lo de su sección.
 * - Un 4xx (salvo 408 y 429) sí es un no.
 * - Una lectura sólo pone en el panel lo de la sección que la pidió, y una que salió antes de un guardado no lo pisa.
 */
export const COMPROBANDO = 'No sabemos si se guardó: lo estamos comprobando.';
export const SIN_CONFIRMAR = 'No pudimos confirmar el cambio: por ahora sigue lo de antes. Inténtalo de nuevo.';
export const sinSaber = (boton: string) => `No sabemos si se guardó. Toca «${boton}» otra vez para asegurarte.`;

/** La pantalla que está a la vista, por si la respuesta a un guardado llega cuando quien lo mandó ya se fue. */
const aLaVista = new Map<string, () => void>();
export { olvidarLoQueEstaEnDuda } from './memoriaDeAjustes';

/** Anota un `PATCH` que sale. `seCruzo`: había otro en camino o salió otro después, y su respuesta puede ser vieja. */
function anotarEnvio(rid: string) {
  const cuenta = envios.get(rid) ?? { salidos: 0, enCamino: 0 };
  envios.set(rid, cuenta);
  const conOtro = cuenta.enCamino > 0;
  const mio = (cuenta.salidos += 1);
  cuenta.enCamino += 1;
  return { seCruzo: () => conOtro || cuenta.salidos !== mio, llego: () => void (cuenta.enCamino -= 1) };
}

/** Un 4xx: el servidor contestó que no. Con 408 o 429, sin red, con un 5xx o con algo ilegible, no se sabe. */
export const dijoQueNo = (error: unknown): error is ErrorApi =>
  error instanceof ErrorApi && error.estado >= 400 && error.estado < 500 && error.estado !== 408 && error.estado !== 429;

interface Opciones<R, C> {
  rid: string;
  seccion: string;
  /** Cómo se llama el botón de la sección, para decir cuál tocar. */
  boton: string;
  /** Lo que el panel tiene ahora. */
  restaurante: R;
  alGuardar: (nuevo: R) => void;
  leer: (signal: AbortSignal) => Promise<R>;
  mandar: (cuerpo: C, signal: AbortSignal) => Promise<R>;
  /** Lo de esta sección en una respuesta, o `null` si no viene como debe (el HTML de un borde, un servidor de antes). */
  deLaSeccion: (r: R) => Partial<R> | null;
  /** ¿Lo guardado ya es lo que se mandó? Sólo se le pregunta por una respuesta que `deLaSeccion` entiende. */
  yaQuedo: (r: R, cuerpo: C) => boolean;
  /** Ya consta que quedó: la sección suelta lo que tenía escrito. */
  alQuedar: () => void;
}

export function useGuardadoConDuda<R, C>(opciones: Opciones<R, C>) {
  const { rid } = opciones;
  const clave = `${rid}/${opciones.seccion}`;
  delPanel.set(rid, opciones.restaurante);
  const duda = enDuda.get(clave) as C | undefined;
  /** `deLaDuda`: se queda al editar y se va cuando el servidor aclara si quedó. */
  const [aviso, setAviso] = useState<{ texto: string; deLaDuda: boolean } | null>(null);
  const [listo, setListo] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [, setCorregida] = useState(0);

  const enCurso = useRef(false);
  /** Se escribió, o se está corrigiendo un «no», después de lo que consta: una respuesta tardía no lo suelta. */
  const tocado = useRef(false);
  /** Cambia al desmontar: lo que venía en camino ya no pinta aquí. */
  const epoca = useRef(0);
  const lectura = useRef<{ control: AbortController; promesa: Promise<R | null> } | null>(null);
  const ultimo = useRef(opciones);
  ultimo.current = opciones;

  /** Pintado en el acto: dos secciones que leen a la vez no parten de un restaurante viejo ni se pisan. */
  const poner = (nuevo: R) => {
    delPanel.set(rid, nuevo);
    flushSync(() => ultimo.current.alGuardar(nuevo));
  };

  /** Lo que hay guardado ahora, con lo de la sección ya puesto en el panel, o `null`. Una a la vez, compartida. */
  function leer(): Promise<R | null> {
    if (lectura.current) return lectura.current.promesa;
    const control = new AbortController();
    const promesa = conPlazo((signal) => ultimo.current.leer(signal), control.signal)
      .then(
        (r) => {
          const parte = control.signal.aborted ? null : ultimo.current.deLaSeccion(r);
          if (!parte) return null;
          poner({ ...ultimo.current.restaurante, ...parte });
          return r;
        },
        () => null,
      )
      .finally(() => {
        if (lectura.current?.control === control) lectura.current = null;
      });
    lectura.current = { control, promesa };
    return promesa;
  }
  function soltarLectura() {
    lectura.current?.control.abort();
    lectura.current = null;
  }

  function quedo() {
    ultimo.current.alQuedar();
    setAviso(null);
    setListo(true);
  }

  /** Lee si lo que está en duda quedó. `error`: por qué quedó en duda, si acaba de pasar. */
  async function aclarar(error?: unknown) {
    const mia = epoca.current;
    const r = await leer();
    // Sin duda ya: quien lo había mandado recibió la respuesta mientras esto leía.
    const mandado = enDuda.get(clave) as C | undefined;
    if (mia !== epoca.current || mandado === undefined) return;
    if (r && ultimo.current.yaQuedo(r, mandado)) {
      enDuda.delete(clave);
      quedo();
    } else if (!r) setAviso({ texto: sinSaber(ultimo.current.boton), deLaDuda: true });
    else {
      const deLimite = error instanceof ErrorApi && error.estado === 429; // éste dice cuánto esperar
      setAviso({ texto: deLimite ? mensajeDe(error, SIN_CONFIRMAR) : SIN_CONFIRMAR, deLaDuda: true });
    }
  }

  /**
   * Manda el cambio. `alRechazar` recibe el «no» del servidor y devuelve lo que se dice (o `null` si ya lo dijo junto a
   * un campo).
   */
  async function mandar(cuerpo: C, alRechazar: (error: ErrorApi) => string | null | Promise<string | null>) {
    soltarLectura(); // lo que estuviera leyendo es de antes de este guardado
    const mia = epoca.current;
    const antes = enDuda.get(clave);
    enDuda.set(clave, cuerpo);
    const envio = anotarEnvio(rid);
    try {
      const nuevo = await conPlazo((signal) => ultimo.current.mandar(cuerpo, signal)).finally(envio.llego);
      const parte = ultimo.current.deLaSeccion(nuevo);
      if (!parte) throw new Error('respuesta ilegible');
      const sigueEnDuda = enDuda.get(clave) === cuerpo;
      if (sigueEnDuda) enDuda.delete(clave);
      const suyo = (sobre: R) => (envio.seCruzo() ? { ...sobre, ...parte } : nuevo);
      if (mia === epoca.current) {
        poner(suyo(ultimo.current.restaurante));
        quedo();
      } else if (sigueEnDuda) {
        // Ya salió de aquí, y el restaurante con el que se quedó es viejo: va sobre lo último que tiene el panel. Se
        // entera la pantalla a la que volvió (si no volvió, basta con eso).
        poner(suyo(delPanel.get(rid) as R));
        aLaVista.get(clave)?.();
      }
    } catch (error) {
      if (dijoQueNo(error)) {
        // No se aplicó nada (el servidor cambia todo o nada): lo escrito queda para corregir, y lo que ya estaba en duda, en duda.
        if (enDuda.get(clave) === cuerpo) {
          if (antes === undefined) enDuda.delete(clave);
          else enDuda.set(clave, antes);
        }
        tocado.current = true;
        const texto = await alRechazar(error);
        setAviso(texto === null ? null : { texto, deLaDuda: false });
        return;
      }
      if (mia !== epoca.current) return; // se aclara al volver a Ajustes
      if (vencio(error)) setAviso({ texto: COMPROBANDO, deLaDuda: true }); // ya esperó sin decir nada
      await aclarar(error);
    }
  }

  async function ocupar(hacer: () => Promise<void>) {
    const mia = epoca.current;
    enCurso.current = true;
    setOcupado(true);
    try {
      await hacer();
    } finally {
      if (mia === epoca.current) {
        enCurso.current = false;
        setOcupado(false);
      }
    }
  }

  useEffect(() => {
    const enterarse = () => {
      soltarLectura(); // pudo salir antes de que entrara el cambio
      if (!tocado.current) quedo(); // con algo escrito después, ni se suelta ni se dice «guardado»
    };
    aLaVista.set(clave, enterarse);
    if (enDuda.has(clave)) void ocupar(() => aclarar());
    return () => {
      if (aLaVista.get(clave) === enterarse) aLaVista.delete(clave);
      epoca.current += 1;
      enCurso.current = false;
      soltarLectura();
    };
    // Sólo al entrar: el restaurante no cambia sin volver a montar (`PantallaAjustes` lleva `key`).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const soltarAviso = () => setAviso((previo) => (previo?.deLaDuda ? previo : null));

  return {
    duda,
    aviso: aviso && (!aviso.deLaDuda || duda !== undefined) ? aviso.texto : null,
    listo,
    ocupado,
    leer,
    mandar,
    quedo,
    soltarAviso,
    /** Se editó la sección. */
    tocar() {
      tocado.current = true;
      setListo(false);
    },
    /** Cambia al desmontar: quien espera una lectura mira si la pantalla sigue siendo ésta. */
    epoca: () => epoca.current,
    /** ¿Hay un guardado en camino? Sin esperar a que se pinte: un doble envío no manda dos. */
    enCamino: () => enCurso.current,
    /** Empieza un intento de guardar; con uno en camino no hace nada. */
    enviar(hacer: () => Promise<void>) {
      if (enCurso.current) return;
      soltarAviso();
      setListo(false);
      void ocupar(hacer);
    },
    /** Quita de la duda lo que ya no tiene sentido volver a mandar. */
    corregirDuda(cambio: (duda: C) => C | undefined) {
      const actual = enDuda.get(clave) as C | undefined;
      if (actual === undefined) return;
      const nueva = cambio(actual);
      if (nueva === undefined) enDuda.delete(clave);
      else enDuda.set(clave, nueva);
      setCorregida((n) => n + 1);
    },
  };
}

/**
 * Cuando lo que se mandó desde aquí queda, el botón se apaga y el foco se caería: pasa a lo que se dice. Si la persona
 * ya está en otra cosa, no se le mueve.
 */
export function useFocoAlGuardar<S extends HTMLElement>(listo: boolean, ocupado: boolean) {
  const seccion = useRef<S>(null);
  const mensaje = useRef<HTMLParagraphElement>(null);
  const esperando = useRef(false);
  useEffect(() => {
    // Mientras va en camino el botón sigue encendido y con el foco: se decide al terminar.
    if (!listo || ocupado || !esperando.current) return;
    esperando.current = false;
    const foco = document.activeElement;
    const suelto =
      foco === null || foco === document.body || (foco instanceof HTMLButtonElement && foco.disabled && !!seccion.current?.contains(foco));
    if (suelto) mensaje.current?.focus({ preventScroll: true });
  }, [listo, ocupado]);
  return { seccion, mensaje, esperar: () => void (esperando.current = true) };
}
