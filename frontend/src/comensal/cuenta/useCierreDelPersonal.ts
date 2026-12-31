import { useCallback, useEffect, useRef } from 'react';

import { ESPERA_TRAS_CRECER_MS } from '../mesa/esperas';
import { almacenCierreLocal, type AlmacenCierre } from './almacenCierre';
import { laCerroElPersonal } from './quienCerro';
import type { ControladorCuenta } from './useCuenta';

export interface PropsCierreDelPersonal {
  sesionId: string | null;
  cuenta: ControladorCuenta;
  /** De `useOrden`: los ítems de lo último que se armaba y cuántos «agregar» chocaron con un cierre. */
  porPedir: string[];
  perdidos: number;
  olvidarPorPedir: () => void;
  /** La mesa ya no vale: su marca se va con ella. */
  mesaCerrada: boolean;
  /** «Mi cuenta» es lo que se ve. */
  aLaVista: boolean;
  /** Cierra lo que haya encima y abre «Mi cuenta». */
  abrir: () => void;
  almacen?: AlmacenCierre;
}

/**
 * La cuenta que cierra el personal se abre sola (AC-29.19): al momento o la primera vez que la persona mira la app, y una
 * vez por cierre. **Quién la cerró lo dice el servidor** (`cerrada.por`), nunca la memoria del teléfono: así la que cerró
 * uno mismo no salta aunque la respuesta se haya perdido. Se da por vista cuando la persona sale de una página que **ya lo
 * decía**, no cuando se abre: si el teléfono descarta la pestaña antes, o la cuenta todavía no había llegado, se abre. Si iba
 * saliendo justo cuando llegó, y la página lo dijo menos de lo que tarda en atender un toque, nadie lo leyó: vuelve a salir.
 */
export function useCierreDelPersonal({ sesionId, cuenta: controlador, porPedir, perdidos, olvidarPorPedir, mesaCerrada, aLaVista, abrir, almacen = almacenCierreLocal }: PropsCierreDelPersonal) {
  const { cuenta, miCuenta } = controlador;
  const cerrada = miCuenta === 'cuenta_cerrada' && cuenta !== null && cuenta.estado === 'cuenta_cerrada' && laCerroElPersonal(cuenta) ? cuenta : null;
  const cierre = cerrada?.cerrada?.en ?? null;

  // Reabierta, lo que se armaba y lo que chocó ya no son del siguiente cierre.
  const estabaCerrada = useRef(false);
  useEffect(() => {
    if (miCuenta === 'pidiendo' && estabaCerrada.current) olvidarPorPedir();
    estabaCerrada.current = miCuenta !== 'pidiendo';
  }, [miCuenta, olvidarPorPedir]);

  useEffect(() => {
    if (sesionId !== null) almacen.purgarOtras(sesionId);
  }, [sesionId, almacen]);

  const marca = cierre !== null && sesionId !== null ? almacen.leer(sesionId) : null;
  const previa = marca?.en === cierre ? marca : null;
  const sinPedir =
    cerrada !== null &&
    (previa?.sinPedir === true || perdidos > 0 || porPedir.some((id) => !cerrada.partidas.some((p) => p.item_id === id)));

  const abrirRef = useRef(abrir);
  abrirRef.current = abrir;
  /** El cierre que ya se abrió en esta carga: aunque no haya dónde guardar la marca, no se abre dos veces. */
  const abierto = useRef<string | null>(null);
  useEffect(() => {
    if (cierre === null || sesionId === null) return;
    const guardada = almacen.leer(sesionId);
    const visto = guardada?.en === cierre && guardada.visto;
    almacen.guardar(sesionId, { en: cierre, visto, sinPedir });
    if (visto || abierto.current === cierre) return;
    abierto.current = cierre;
    abrirRef.current();
  }, [cierre, sesionId, sinPedir, almacen]);

  const ultimaSesion = useRef(sesionId);
  if (sesionId !== null) ultimaSesion.current = sesionId;
  useEffect(() => {
    if (mesaCerrada && ultimaSesion.current !== null) almacen.borrar(ultimaSesion.current);
  }, [mesaCerrada, almacen]);

  /** Desde cuándo dice la página quién la cerró. */
  const dicho = useRef<{ cierre: string; desde: number } | null>(null);
  useEffect(() => {
    if (aLaVista && cierre !== null) dicho.current = { cierre, desde: Date.now() };
  }, [aLaVista, cierre]);
  /** El que ya se leyó en esta carga, aunque no haya dónde guardar la marca. */
  const leido = useRef<string | null>(null);

  /** La persona salió de la página. */
  const alSalirDeLaPagina = useCallback(() => {
    if (cierre === null || sesionId === null) return;
    const guardada = almacen.leer(sesionId);
    if (leido.current === cierre || (guardada?.en === cierre && guardada.visto)) return;
    if (dicho.current?.cierre === cierre && Date.now() - dicho.current.desde >= ESPERA_TRAS_CRECER_MS) {
      leido.current = cierre;
      almacen.guardar(sesionId, { en: cierre, visto: true, sinPedir });
      return;
    }
    abierto.current = cierre;
    abrirRef.current();
  }, [cierre, sesionId, sinPedir, almacen]);

  return { sinPedir, alSalirDeLaPagina };
}
