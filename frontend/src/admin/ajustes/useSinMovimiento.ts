import { useEffect, useRef, useState } from 'react';

import { ErrorApi } from '../../compartido/http';
import type { Restaurante } from '../armazon/RestauranteActivo';
import { errorDeCampo, mensajeDe } from '../gestion/mensajes';
import { conPlazo, vencio } from '../gestion/plazo';
import type { ServicioAjustes } from './servicio';
import {
  cambiosSinMovimiento,
  campoDe,
  edicionesDe,
  editado,
  erroresSinMovimiento,
  SIN_EDICIONES,
  yaQuedo,
  ZONAS_SIN_MOVIMIENTO,
  type CambiosSinMovimiento,
  type ClaveZona,
  type Ediciones,
  type SinMovimiento,
} from './sinMovimientoDatos';

export const COMPROBANDO = 'No sabemos si se guardó: lo estamos comprobando.';
export const SIN_SABER = 'No sabemos si se guardó. Toca «Guardar tiempos y sonidos» otra vez para asegurarte.';
export const SIN_CONFIRMAR = 'No pudimos confirmar el cambio: por ahora sigue lo de antes. Inténtalo de nuevo.';
export const OTRO_LO_CAMBIO = 'Alguien más cambió estos tiempos mientras los editabas. Vuelve a cargar la página para verlos.';

/**
 * Lo que se mandó y no se sabe si quedó, por restaurante. Vive fuera de la pantalla: quien sale de Ajustes a medio guardar
 * y vuelve encontraría si no los tiempos de antes y el botón apagado, con otros en el servidor. Sólo en memoria.
 */
const enDudaPorRestaurante = new Map<string, CambiosSinMovimiento>();
/** Para las pruebas: cada una empieza sin nada por aclarar. */
export const olvidarLoQueEstaEnDuda = () => enDudaPorRestaurante.clear();

/** Un 4xx: el servidor contestó que no. Con 408 o 429, sin red, con un 5xx o con algo ilegible, no se sabe. */
const dijoQueNo = (error: unknown): error is ErrorApi =>
  error instanceof ErrorApi && error.estado >= 400 && error.estado < 500 && error.estado !== 408 && error.estado !== 429;

/** Los tiempos de una respuesta, o `null` si no los trae como deben ser (el HTML de un borde, un servidor de antes). */
function legibles(r: Restaurante | undefined): SinMovimiento | null {
  const t = r?.mesas_sin_movimiento;
  const completos = t && ZONAS_SIN_MOVIMIENTO.every(({ clave }) => typeof t[campoDe(clave)] === 'number' && typeof t.sonidos?.[clave] === 'boolean');
  return completos ? t : null;
}

const chocaConLoGuardado = (guardado: SinMovimiento, e: Ediciones) =>
  Object.values(erroresSinMovimiento(guardado, e)).some((error) => error.conLoGuardado);
const primeraCon = (errores: Partial<Record<ClaveZona, unknown>>) => ZONAS_SIN_MOVIMIENTO.find((z) => errores[z.clave])?.clave;

interface Opciones {
  servicio: ServicioAjustes;
  restaurante: Restaurante;
  guardado: SinMovimiento;
  alGuardar: (nuevo: Restaurante) => void;
}

/**
 * El estado de «Mesas sin movimiento» (T-4.55):
 *
 * - **Sin una respuesta clara no se dice «no se guardó»**: se lee lo que hay. Si ya es lo que se mandó, «Guardado»; si no
 *   se puede leer, «No sabemos si se guardó». Hasta que el servidor lo aclare, esos campos se vuelven a mandar aunque se
 *   vean igual a lo guardado (el cambio puede entrar después de la lectura) y el botón sigue encendido.
 * - **Antes de rechazar un orden contra un tiempo que el dueño no cambió aquí, se lee otra vez**: con el panel abierto
 *   desde hace horas, el que se ve puede ser viejo.
 * - Una lectura sólo cambia estos ajustes en el panel, y una que salió antes de un guardado nunca lo pisa.
 */
export function useSinMovimiento({ servicio, restaurante, guardado, alGuardar }: Opciones) {
  const rid = restaurante.id;
  const enDuda = enDudaPorRestaurante.get(rid);
  const [e, setE] = useState<Ediciones>(() => (enDuda ? edicionesDe(enDuda) : SIN_EDICIONES));
  // Lo que había al salir de un campo o al tocar «Guardar»: a medio escribir («1» de «100») no se regaña a nadie.
  const [revisado, setRevisado] = useState<Ediciones>(SIN_EDICIONES);
  const [delServidor, setDelServidor] = useState<Partial<Record<ClaveZona, string>>>({});
  /** `deLaDuda`: se queda al editar y se va cuando el servidor aclara si quedó. */
  const [aviso, setAviso] = useState<{ texto: string; deLaDuda: boolean } | null>(null);
  const [listo, setListo] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  /** Se está leyendo si un choque de orden sigue siendo cierto: mientras, no se dice. */
  const [comprobando, setComprobando] = useState(false);
  const [enfocar, setEnfocar] = useState<{ clave: ClaveZona } | null>(null);

  const enCurso = useRef(false);
  const montado = useRef(true);
  const lectura = useRef<{ control: AbortController; promesa: Promise<SinMovimiento | null> } | null>(null);
  const ultimo = useRef({ restaurante, alGuardar });
  ultimo.current = { restaurante, alGuardar };

  /** Lo que hay guardado ahora, ya puesto en el panel, o `null` si no se pudo leer. Una a la vez, compartida. */
  function leer(): Promise<SinMovimiento | null> {
    if (lectura.current) return lectura.current.promesa;
    const control = new AbortController();
    const promesa = conPlazo((signal) => servicio.leer(rid, signal), control.signal)
      .then(
        (r) => {
          const tiempos = control.signal.aborted ? null : legibles(r);
          if (tiempos) ultimo.current.alGuardar({ ...ultimo.current.restaurante, mesas_sin_movimiento: tiempos });
          return tiempos;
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
    setE(SIN_EDICIONES);
    setRevisado(SIN_EDICIONES);
    setAviso(null);
    setListo(true);
  }

  /** Lee si lo que está en duda quedó. `error`: por qué quedó en duda, si acaba de pasar. */
  async function aclarar(error?: unknown) {
    const tiempos = await leer();
    const mandado = enDudaPorRestaurante.get(rid);
    if (!montado.current || !mandado) return;
    if (tiempos && yaQuedo(tiempos, mandado)) {
      enDudaPorRestaurante.delete(rid);
      quedo();
    } else if (!tiempos) setAviso({ texto: SIN_SABER, deLaDuda: true });
    else {
      const deLimite = error instanceof ErrorApi && error.estado === 429; // éste dice cuánto esperar
      setAviso({ texto: deLimite ? mensajeDe(error, SIN_CONFIRMAR) : SIN_CONFIRMAR, deLaDuda: true });
    }
  }

  async function mandar() {
    let base = guardado;
    if (chocaConLoGuardado(base, e)) base = (await leer()) ?? base;
    if (!montado.current) return;
    const mala = primeraCon(erroresSinMovimiento(base, e));
    if (mala) return setEnfocar({ clave: mala });
    const antes = enDudaPorRestaurante.get(rid);
    const { hay, cuerpo } = cambiosSinMovimiento(base, e, antes);
    if (!hay) return quedo(); // la lectura trajo justo lo que se iba a mandar

    soltarLectura(); // lo que estuviera leyendo es de antes de este guardado
    enDudaPorRestaurante.set(rid, cuerpo);
    try {
      const nuevo = await conPlazo((signal) => servicio.cambiar(rid, { mesas_sin_movimiento: cuerpo }, signal));
      if (!legibles(nuevo)) throw new Error('respuesta ilegible');
      if (enDudaPorRestaurante.get(rid) === cuerpo) enDudaPorRestaurante.delete(rid);
      ultimo.current.alGuardar(nuevo);
      quedo();
    } catch (error) {
      if (dijoQueNo(error)) {
        // No se aplicó nada (el servidor cambia todo o nada): lo escrito queda para corregir, y lo que ya estaba en duda, en duda.
        if (antes) enDudaPorRestaurante.set(rid, antes);
        else enDudaPorRestaurante.delete(rid);
        rechazado(error);
        return;
      }
      enDudaPorRestaurante.set(rid, cuerpo);
      if (!montado.current) return; // se aclara al volver a Ajustes
      if (vencio(error)) setAviso({ texto: COMPROBANDO, deLaDuda: true }); // ya esperó sin decir nada
      await aclarar(error);
    }
  }

  function rechazado(error: ErrorApi) {
    const suyos: typeof delServidor = {};
    for (const { clave } of ZONAS_SIN_MOVIMIENTO) {
      const mensaje = errorDeCampo(error, campoDe(clave));
      if (mensaje) suyos[clave] = mensaje;
    }
    const conRenglon = primeraCon(suyos) !== undefined;
    // Aquí el orden estaba bien: el servidor lo comparó con tiempos que esta pantalla no tiene.
    if (conRenglon) setDelServidor(suyos);
    setAviso({ texto: conRenglon ? OTRO_LO_CAMBIO : mensajeDe(error, 'No pudimos guardar los tiempos. Inténtalo de nuevo.'), deLaDuda: false });
  }

  async function ocupar(hacer: () => Promise<void>) {
    enCurso.current = true;
    setOcupado(true);
    try {
      await hacer();
    } finally {
      enCurso.current = false;
      setOcupado(false);
    }
  }

  useEffect(() => {
    montado.current = true;
    if (enDudaPorRestaurante.has(rid)) void ocupar(() => aclarar());
    return () => {
      montado.current = false;
      soltarLectura();
    };
    // Sólo al entrar: `rid` no cambia sin volver a montar (`PantallaAjustes` lleva `key`).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const { hay } = cambiosSinMovimiento(guardado, e, enDuda);
  const deAhora = erroresSinMovimiento(guardado, e);
  const alRevisar = erroresSinMovimiento(guardado, revisado);
  /** Al dar algo por escrito. Un choque que ya se comprobó y se está diciendo no se vuelve a ocultar. */
  function darPorEscrito() {
    setRevisado(e);
    const nuevo = ZONAS_SIN_MOVIMIENTO.some(({ clave }) => deAhora[clave]?.conLoGuardado && deAhora[clave].mensaje !== alRevisar[clave]?.mensaje);
    if (!nuevo) return;
    setComprobando(true);
    void leer().finally(() => setComprobando(false));
  }
  const soltarAviso = () => setAviso((previo) => (previo?.deLaDuda ? previo : null));

  return {
    e,
    hay,
    listo,
    ocupado,
    enfocar,
    aviso: aviso && (!aviso.deLaDuda || enDuda) ? aviso.texto : null,
    errorDe(clave: ClaveZona): string | undefined {
      if (delServidor[clave]) return delServidor[clave];
      const error = alRevisar[clave] ? deAhora[clave] : undefined;
      return error && !(error.conLoGuardado && comprobando) ? error.mensaje : undefined;
    },
    editar(parte: Partial<Ediciones>) {
      setE((previo) => editado(guardado, previo, parte));
      setDelServidor({});
      soltarAviso();
      setListo(false);
    },
    /** Al salir de un campo. */
    revisar() {
      if (!enCurso.current) darPorEscrito();
    },
    guardar() {
      if (enCurso.current || !hay) return;
      darPorEscrito();
      setEnfocar(null);
      setDelServidor({});
      soltarAviso();
      setListo(false);
      void ocupar(mandar);
    },
  };
}
