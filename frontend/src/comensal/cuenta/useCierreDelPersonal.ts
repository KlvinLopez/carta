import { useCallback, useEffect, useRef } from 'react';

import { almacenCierreLocal, type AlmacenCierre } from './almacenCierre';
import { laCerroElPersonal } from './HojaCuenta';
import type { ControladorCuenta } from './useCuenta';

export interface PropsCierreDelPersonal {
  sesionId: string | null;
  cuenta: ControladorCuenta;
  /** De `useOrden`: los ítems de lo último que se armaba y cuántos «agregar» chocaron con el cierre. */
  porPedir: string[];
  perdidos: number;
  olvidarPorPedir: () => void;
  /** La mesa ya no vale: su marca se va con ella. */
  mesaCerrada: boolean;
  /** Cierra lo que haya encima y abre «Mi cuenta». */
  abrir: () => void;
  almacen?: AlmacenCierre;
}

/**
 * La cuenta que cierra el personal se abre sola (AC-29.19): al momento o la primera vez que la persona mira la app, y una
 * vez por cierre. **Quién la cerró lo dice el servidor** (`cerrada.por`), nunca la memoria del teléfono: así la que cerró
 * uno mismo no salta aunque la respuesta se haya perdido. Se da por vista cuando la persona cierra la hoja, no cuando se
 * abre: si el teléfono descarta la pestaña antes, al volver se abre otra vez.
 */
export function useCierreDelPersonal({ sesionId, cuenta: controlador, porPedir, perdidos, olvidarPorPedir, mesaCerrada, abrir, almacen = almacenCierreLocal }: PropsCierreDelPersonal) {
  const { cuenta, miCuenta } = controlador;
  const cerrada = miCuenta === 'cuenta_cerrada' && cuenta !== null && cuenta.estado === 'cuenta_cerrada' && laCerroElPersonal(cuenta) ? cuenta : null;
  const cierre = cerrada?.cerrada?.en ?? null;

  /** Cuántos «agregar» perdidos había antes de la última reapertura: ésos ya no son de este cierre. */
  const perdidosAntes = useRef(0);
  const estabaCerrada = useRef(false);
  /** Cerró la hoja con la cuenta cerrada y sin haberla visto llegar: no se le vuelve a echar encima. */
  const dejadaSinLeer = useRef(false);
  useEffect(() => {
    if (miCuenta === 'pidiendo') {
      dejadaSinLeer.current = false;
      if (estabaCerrada.current) {
        perdidosAntes.current = perdidos;
        olvidarPorPedir();
      }
    }
    estabaCerrada.current = miCuenta !== 'pidiendo';
  }, [miCuenta, perdidos, olvidarPorPedir]);

  const marca = cierre !== null && sesionId !== null ? almacen.leer(sesionId) : null;
  const previa = marca?.en === cierre ? marca : null;
  const sinPedir =
    cerrada !== null &&
    (previa?.sinPedir === true || perdidos > perdidosAntes.current || porPedir.some((id) => !cerrada.partidas.some((p) => p.item_id === id)));

  const abrirRef = useRef(abrir);
  abrirRef.current = abrir;
  /** El cierre que ya se abrió en esta carga: aunque no haya dónde guardar la marca, no se abre dos veces. */
  const abierto = useRef<string | null>(null);
  useEffect(() => {
    if (cierre === null || sesionId === null) return;
    const guardada = almacen.leer(sesionId);
    const visto = (guardada?.en === cierre && guardada.visto) || dejadaSinLeer.current;
    dejadaSinLeer.current = false;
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

  // Lo que se sabe de la cuenta es de este cierre; si todavía dice que se pedía (o no ha llegado), la persona no lo vio.
  const laVio = cuenta?.estado === 'cuenta_cerrada';
  /** La persona cerró la hoja (o se fue de ella): este cierre ya lo vio. */
  const alCerrarLaHoja = useCallback(() => {
    if (cierre !== null && sesionId !== null) almacen.guardar(sesionId, { en: cierre, visto: true, sinPedir });
    else if (miCuenta === 'cuenta_cerrada' && !laVio) dejadaSinLeer.current = true;
  }, [cierre, sesionId, miCuenta, laVio, sinPedir, almacen]);

  return { sinPedir, alCerrarLaHoja };
}
