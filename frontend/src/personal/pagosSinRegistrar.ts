import { useCallback, useEffect, useState } from 'react';

import type { MesaOp } from './servicio';

/** Un pago mandado desde una hoja que ya no está a la vista y que no consta. `cambio`: la cuenta ya no es la que se vio. */
export interface PagoSinRegistrar {
  mesaId: string;
  miembroId: string;
  /** El nombre al cobrar: con la mesa liberada ya no hay de dónde leerlo. */
  nombre: string;
  /** La sesión en la que se cobró: con otra gente en la mesa, el aviso ya no es de nadie. */
  sesionId: string;
  clase: 'cambio' | 'sin_respuesta' | 'rechazado';
  motivo?: string;
}

/**
 * Los pagos que no consta que quedaron (AC-29.16). Viven por encima de las rutas, así que siguen ahí al salir de la mesa y
 * al volver, y sólo en memoria: al volver al PIN se vacían y el navegador no guarda nada.
 */
export interface PagosSinRegistrar {
  lista: readonly PagoSinRegistrar[];
  anotar(pago: PagoSinRegistrar): void;
  quitar(cumple: (pago: PagoSinRegistrar) => boolean): void;
}

/** ¿La mesa ya es de otro grupo? Una mesa libre no lo es: ahí el aviso se queda, dicho de otra manera. */
export const deOtroGrupo = (pago: PagoSinRegistrar, mesa: Pick<MesaOp, 'sesion_id'> | undefined): boolean =>
  mesa?.sesion_id != null && mesa.sesion_id !== pago.sesionId;

export function usePagosSinRegistrar(mesas: readonly MesaOp[] | undefined): PagosSinRegistrar {
  const [lista, setLista] = useState<readonly PagoSinRegistrar[]>([]);
  const quitar = useCallback((cumple: (p: PagoSinRegistrar) => boolean) => setLista((l) => (l.some(cumple) ? l.filter((p) => !cumple(p)) : l)), []);
  const anotar = useCallback((nuevo: PagoSinRegistrar) => setLista((l) => [...l.filter((p) => p.miembroId !== nuevo.miembroId), nuevo]), []);
  // Sólo juzga una lectura nueva del piso: la que ya estaba puede ser más vieja que la mesa sobre la que se cobró.
  useEffect(() => {
    if (mesas) quitar((p) => deOtroGrupo(p, mesas.find((m) => m.id === p.mesaId)));
  }, [mesas, quitar]);
  return { lista, anotar, quitar };
}

const enOracion = (nombres: readonly string[]) => (nombres.length < 2 ? (nombres[0] ?? '') : `${nombres.slice(0, -1).join(', ')} y ${nombres.at(-1)}`);

/**
 * La línea de la lista de mesas, una por mesa, o `null`. No afirma cómo quedó el pago (eso se lee en la mesa) y con la mesa
 * liberada no manda a revisar una cuenta que ya no está.
 */
export function lineaDePagosPorRevisar(mesa: Pick<MesaOp, 'id' | 'numero' | 'sesion_id'>, pagos: readonly PagoSinRegistrar[]): string | null {
  const suyos = pagos.filter((p) => p.mesaId === mesa.id && !deOtroGrupo(p, mesa));
  if (suyos.length === 0) return null;
  const cuales = `${suyos.length === 1 ? 'el pago' : 'los pagos'} de ${enOracion(suyos.map((p) => p.nombre))}`;
  return mesa.sesion_id ? `Mesa ${mesa.numero}: revisa ${cuales}.` : `Mesa ${mesa.numero} ya se liberó: confirma con tu equipo ${cuales}.`;
}
