import { useState } from 'react';

import type { ErrorApi } from '../../compartido/http';
import type { Restaurante } from '../armazon/RestauranteActivo';
import { errorDeCampo, mensajeDe } from '../gestion/mensajes';
import { sinSaber, useGuardadoConDuda } from '../gestion/useGuardadoConDuda';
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

export { COMPROBANDO, olvidarLoQueEstaEnDuda, SIN_CONFIRMAR } from '../gestion/useGuardadoConDuda';
const BOTON = 'Guardar tiempos y sonidos';
export const SIN_SABER = sinSaber(BOTON);
export const OTRO_LO_CAMBIO = 'Alguien más cambió estos tiempos mientras los editabas. Vuelve a cargar la página para verlos.';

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
 * El estado de «Mesas sin movimiento» (T-4.55). Qué se dice cuando guardar se queda sin respuesta lo decide
 * `useGuardadoConDuda`, como en las otras secciones de Ajustes; aquí sólo queda lo propio de los tiempos: **antes de
 * rechazar un orden contra un tiempo que el dueño no cambió aquí, se lee otra vez**, porque con el panel abierto desde
 * hace horas el que se ve puede ser viejo.
 */
export function useSinMovimiento({ servicio, restaurante, guardado, alGuardar }: Opciones) {
  const rid = restaurante.id;
  const g = useGuardadoConDuda<Restaurante, CambiosSinMovimiento>({
    rid,
    seccion: 'sin-movimiento',
    boton: BOTON,
    restaurante,
    alGuardar,
    leer: (signal) => servicio.leer(rid, signal),
    mandar: (cuerpo, signal) => servicio.cambiar(rid, { mesas_sin_movimiento: cuerpo }, signal),
    deLaSeccion: (r) => {
      const tiempos = legibles(r);
      return tiempos ? { mesas_sin_movimiento: tiempos } : null;
    },
    yaQuedo: (r, cuerpo) => yaQuedo(r.mesas_sin_movimiento!, cuerpo),
    alQuedar: () => {
      setE(SIN_EDICIONES);
      setRevisado(SIN_EDICIONES);
    },
  });
  const [e, setE] = useState<Ediciones>(() => (g.duda ? edicionesDe(g.duda) : SIN_EDICIONES));
  // Lo que había al salir de un campo o al tocar «Guardar»: a medio escribir («1» de «100») no se regaña a nadie.
  const [revisado, setRevisado] = useState<Ediciones>(SIN_EDICIONES);
  const [delServidor, setDelServidor] = useState<Partial<Record<ClaveZona, string>>>({});
  /** Se está leyendo si un choque de orden sigue siendo cierto: mientras, no se dice. */
  const [comprobando, setComprobando] = useState(false);
  const [enfocar, setEnfocar] = useState<{ clave: ClaveZona } | null>(null);

  async function mandar() {
    const pantalla = g.epoca();
    let base = guardado;
    if (chocaConLoGuardado(base, e)) base = (await g.leer())?.mesas_sin_movimiento ?? base;
    if (pantalla !== g.epoca()) return; // ya salió de Ajustes: no se manda nada
    const mala = primeraCon(erroresSinMovimiento(base, e));
    if (mala) return setEnfocar({ clave: mala });
    const { hay, cuerpo } = cambiosSinMovimiento(base, e, g.duda);
    if (!hay) return g.quedo(); // la lectura trajo justo lo que se iba a mandar
    await g.mandar(cuerpo, rechazado);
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
    return conRenglon ? OTRO_LO_CAMBIO : mensajeDe(error, 'No pudimos guardar los tiempos. Inténtalo de nuevo.');
  }

  const { hay } = cambiosSinMovimiento(guardado, e, g.duda);
  const deAhora = erroresSinMovimiento(guardado, e);
  const alRevisar = erroresSinMovimiento(guardado, revisado);
  /** Al dar algo por escrito. Un choque que ya se comprobó y se está diciendo no se vuelve a ocultar. */
  function darPorEscrito() {
    setRevisado(e);
    const nuevo = ZONAS_SIN_MOVIMIENTO.some(({ clave }) => deAhora[clave]?.conLoGuardado && deAhora[clave].mensaje !== alRevisar[clave]?.mensaje);
    if (!nuevo) return;
    setComprobando(true);
    void g.leer().finally(() => setComprobando(false));
  }

  return {
    e,
    hay,
    listo: g.listo,
    ocupado: g.ocupado,
    enfocar,
    aviso: g.aviso,
    errorDe(clave: ClaveZona): string | undefined {
      if (delServidor[clave]) return delServidor[clave];
      const error = alRevisar[clave] ? deAhora[clave] : undefined;
      return error && !(error.conLoGuardado && comprobando) ? error.mensaje : undefined;
    },
    editar(parte: Partial<Ediciones>) {
      setE((previo) => editado(guardado, previo, parte, g.duda));
      setDelServidor({});
      g.soltarAviso();
      g.tocar();
    },
    /** Al salir de un campo. */
    revisar() {
      if (!g.enCamino()) darPorEscrito();
    },
    guardar() {
      if (g.enCamino() || !hay) return;
      darPorEscrito();
      setEnfocar(null);
      setDelServidor({});
      g.enviar(mandar);
    },
  };
}
