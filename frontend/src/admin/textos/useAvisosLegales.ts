import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { iniciarSondeo } from '../../compartido/eventos/sondeo';
import { ErrorApi, noEstaEnCarta } from '../../compartido/http';
import { conPlazo } from '../../compartido/plazo';
import { useSesion } from '../acceso/Sesion';
import { anotarLeido, CLAVE_LEIDOS, leerLeidos } from '../almacen';
import type { Restaurante } from '../armazon/RestauranteActivo';
import { dijoQueNo, mensajeDe } from '../gestion/mensajes';
import { crearServicioAvisosLegales, type AvisoDeTextos, type AvisosDeTextos } from './servicioAvisos';

/** Cada cuánto se vuelve a preguntar con el panel a la vista [supuesto]; al volver a la pestaña o a la red, enseguida. */
export const AVISOS_LEGALES_CADA_MS = 5 * 60_000;
const REINTENTO_MAX_MS = 60_000;

/** Qué se sabe de la aceptación que se tocó aquí. */
export type Dicho =
  | { tipo: 'aceptado' }
  | { tipo: 'rechazada'; texto: string }
  /** Salió y no contestó nadie: se pregunta si quedó. */
  | { tipo: 'sin_saber' }
  /** Se preguntó y todavía no consta. Repetir no guarda dos. */
  | { tipo: 'no_consta' };

const pideAceptar = (a: AvisoDeTextos) => a.acepta !== null;

/**
 * Lo que falta leer o aceptar en este restaurante. Qué y a quién lo decide el servidor; aquí sólo se quita lo que esta
 * persona ya dio por leído en este aparato. Nada espera a esta lectura, y si falla se queda lo último que se supo.
 */
export function useAvisosLegales(restaurante: Restaurante, alCambiar: (restaurante: Restaurante) => void) {
  const { api } = useSesion();
  const servicio = useMemo(() => crearServicioAvisosLegales(api), [api]);
  const { id, nombre } = restaurante;
  const [lectura, setLectura] = useState<AvisosDeTextos | null>(null);
  const [leidos, setLeidos] = useState(leerLeidos);
  const [dicho, setDicho] = useState<Dicho | null>(null);
  const [aceptando, setAceptando] = useState(false);
  const enCurso = useRef(false);
  const dichoAhora = useRef(dicho);
  const actual = useRef({ restaurante, alCambiar });
  actual.current = { restaurante, alCambiar };
  const [vuelta, setVuelta] = useState(0);

  const decir = useCallback((nuevo: Dicho | null) => {
    dichoAhora.current = nuevo;
    setDicho(nuevo);
  }, []);

  // Con otro nombre se vuelve a leer: las frases lo llevan.
  useEffect(() => {
    const sondeo = iniciarSondeo({
      cada: AVISOS_LEGALES_CADA_MS,
      retrocesoMax: REINTENTO_MAX_MS,
      azar: 0.2,
      retryAfterComoMinimo: true,
      leer: async (_etag, signal) => {
        try {
          const enDuda = dichoAhora.current?.tipo === 'sin_saber' || dichoAhora.current?.tipo === 'no_consta';
          // Que ya no se pida no dice que se haya aceptado: lo dice el restaurante.
          let suyo = enDuda ? await conPlazo((s) => servicio.restaurante(id, s), signal) : null;
          const avisos = await conPlazo((s) => servicio.leer(id, s), signal);
          if (signal.aborted) return { tipo: 'detenida' };
          setLectura(avisos);
          // Aceptó el otro dueño, o cambiaron: Ajustes también lo dice.
          const falta = avisos.avisos.some(pideAceptar);
          if (!suyo && falta !== (actual.current.restaurante.terminos?.falta ?? false)) {
            suyo = await conPlazo((s) => servicio.restaurante(id, s), signal);
            if (signal.aborted) return { tipo: 'detenida' };
          }
          if (suyo) {
            // Sólo lo suyo: lo demás puede ser más viejo que lo que se acaba de guardar en Ajustes.
            actual.current.alCambiar({ ...actual.current.restaurante, terminos: suyo.terminos });
          }
          if (suyo && enDuda) {
            if (suyo.terminos?.falta === false) decir({ tipo: 'aceptado' });
            else decir(falta ? { tipo: 'no_consta' } : null);
          }
        } catch (error) {
          // Dado de baja, ya no es suyo o un servidor de antes: no hay nada que decirle.
          if (!signal.aborted && noEstaEnCarta(error)) {
            setLectura(null);
            return { tipo: 'ok', etag: null };
          }
          return { tipo: 'fallo', reintentarEnS: error instanceof ErrorApi ? error.reintentarEn : null };
        }
        return { tipo: 'ok', etag: null };
      },
    });
    return () => sondeo.detener();
  }, [servicio, id, nombre, vuelta, decir]);

  // Lo que se dio por leído en otra pestaña.
  useEffect(() => {
    const alCambiarElAlmacen = (e: StorageEvent) => {
      if (e.key === CLAVE_LEIDOS || e.key === null) setLeidos(leerLeidos());
    };
    window.addEventListener('storage', alCambiarElAlmacen);
    return () => window.removeEventListener('storage', alCambiarElAlmacen);
  }, []);

  const entendido = useCallback((clave: string) => {
    anotarLeido(clave);
    setLeidos(leerLeidos());
  }, []);

  /** Sólo desde el toque del botón, con la versión que estaba en pantalla. Nada la repite. */
  const aceptar = useCallback(
    async (version: number) => {
      if (enCurso.current) return;
      enCurso.current = true;
      setAceptando(true);
      try {
        const aceptada = await conPlazo((s) => servicio.aceptar(id, version, s));
        setLectura((l) => l && { ...l, avisos: l.avisos.filter((a) => !pideAceptar(a)) });
        decir({ tipo: 'aceptado' });
        const { restaurante: suyo, alCambiar: cambiar } = actual.current;
        cambiar({ ...suyo, terminos: { falta: false, version, aceptada } });
      } catch (error) {
        const respondio = dijoQueNo(error) || (error instanceof ErrorApi && error.estado === 429);
        decir(respondio ? { tipo: 'rechazada', texto: mensajeDe(error, 'No se guardó. Inténtalo de nuevo.') } : { tipo: 'sin_saber' });
      }
      enCurso.current = false;
      setAceptando(false);
      setVuelta((n) => n + 1); // y la lectura que venía en camino, de antes de aceptar, no se pinta
    },
    [servicio, id, decir],
  );

  const avisos = useMemo(() => (lectura?.avisos ?? []).filter((a) => pideAceptar(a) || !leidos.includes(a.clave)), [lectura, leidos]);
  // «Aceptados» no se dice junto a unos por aceptar, ni «toca otra vez» cuando ya no hay qué tocar.
  const faltan = avisos.some(pideAceptar);
  const vale = dicho?.tipo === 'aceptado' ? !faltan : dicho?.tipo === 'sin_saber' || faltan;
  return { avisos, enRevision: lectura?.en_revision ?? false, dicho: vale ? dicho : null, aceptando, entendido, aceptar, olvidarLoDicho: useCallback(() => decir(null), [decir]) };
}
