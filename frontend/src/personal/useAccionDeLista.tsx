import { useRef, useState } from 'react';

import { ErrorApi } from '../compartido/http';
import { yaSobra, type DeOtrasMesas, type Dicho, type DichoConTexto } from './deOtrasMesas';
import estilos from './Personal.module.css';
import { ESPERA_ANTES_DE_DECIRLO_MS, falloDeLaLista, sinRespuesta, type AccionDeLaLista } from './textos';
import type { Piso } from './usePiso';

type Contestado = Exclude<Dicho, { tipo: 'pago' }>;

interface Opciones {
  piso: Piso;
  /** Lo que contesta una acción cuando la lista ya no se ve. */
  deOtras: DeOtrasMesas;
  alNoAutorizado: (error?: unknown) => void;
  /** ¿Se sigue en la lista? Se mira al contestar, no al tocar. */
  seVe: { readonly current: boolean };
}

/**
 * Las acciones que se tocan en una lista de varias mesas («Mesas» y «Pedidos»): una en vuelo por clave, lo que contesta
 * se dice con su mesa delante y, si esa lista ya no se ve, va a «De otras mesas» (T-4.142). Sin respuesta quizá sí se
 * hizo: se relee antes de hablar, y sólo se dice si la lista no lo enseña o tarda; en cuanto lo enseña, se quita.
 */
export function useAccionDeLista({ piso, deOtras, alNoAutorizado, seVe }: Opciones) {
  const [enCamino, setEnCamino] = useState<ReadonlySet<string>>(new Set());
  /** La guarda de un doble toque: el estado llega tarde. */
  const enVuelo = useRef(new Set<string>());
  /** Lo que contestó la última acción. */
  const [contestado, setContestado] = useState<Contestado | null>(null);

  /** `sobra` dice si con la mesa y sus pedidos así ya no hay nada que repetir. */
  async function hacer(clave: string, mesa: { id: string; numero: number }, que: AccionDeLaLista, accion: () => Promise<unknown>, sobra: NonNullable<DichoConTexto['sobra']>) {
    if (enVuelo.current.has(clave)) return;
    enVuelo.current.add(clave);
    setEnCamino(new Set(enVuelo.current));
    setContestado(null);
    try {
      await accion();
      // Con la línea sana el aviso del servidor trae el cambio; a mano sólo si la línea no está.
      if (!piso.enLinea()) await piso.recargar();
    } catch (error) {
      if (error instanceof ErrorApi && error.estado === 401) return alNoAutorizado(error);
      const { tipo, texto } = falloDeLaLista(error, que);
      const decir = () => {
        const suyo = { mesaId: mesa.id, numero: mesa.numero, texto };
        // «Esta mesa cambió» no sobra al verla cambiada: es lo que explica.
        const dicho = tipo === 'error' ? { ...suyo, tipo, sobra } : { ...suyo, tipo: 'aviso' as const };
        if (seVe.current) setContestado(dicho);
        else deOtras.decir(dicho);
      };
      if (sinRespuesta(error)) {
        await Promise.race([piso.recargar(), new Promise((listo) => setTimeout(listo, ESPERA_ANTES_DE_DECIRLO_MS))]);
        decir();
      } else {
        decir();
        await piso.recargar();
      }
    } finally {
      enVuelo.current.delete(clave);
      setEnCamino(new Set(enVuelo.current));
    }
  }

  // Al pintar, y no en un efecto: ni un momento con lo dicho junto a lo que ya lo desmiente.
  if (contestado && piso.mesas && yaSobra(contestado, piso.mesas.mesas, piso.comandas?.comandas)) setContestado(null);
  return { enCamino, contestado, hacer };
}

/** Lo que contestó una acción de la lista, con su mesa delante: ahí se ven todas. */
export function LoContestado({ contestado }: { contestado: Contestado | null }) {
  if (!contestado) return null;
  return (
    <p className={contestado.tipo === 'error' ? estilos.error : estilos.estado} role={contestado.tipo === 'error' ? 'alert' : 'status'}>
      {`Mesa ${contestado.numero}: ${contestado.texto}`}
    </p>
  );
}
