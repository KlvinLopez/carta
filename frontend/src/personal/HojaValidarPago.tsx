import { useEffect, useState } from 'react';

import { Confirmar } from './Confirmar';
import estilos from './Personal.module.css';
import type { MiembroOp } from './servicio';
import { nombreDe } from './TarjetaComensal';
import { pesos } from './textos';

/** Lo que guarda la hoja de validar un pago: a quién, el total que se vio y, si el servidor lo rechazó, por qué. */
export interface HojaValidar {
  tipo: 'validar';
  miembroId: string;
  /** La mesa y la sesión que se vieron al abrir la hoja: la sesión es la que se manda, nunca la vigente. */
  mesaId: string;
  sesionId: string;
  /** El total que se mostró al tocar: viaja con la petición (AC-29.16) y, si cambia, se pide tocar de nuevo. */
  visto: number;
  /** Lo que respondió el servidor si ese total ya no era el de la cuenta (409 `TOTAL_CAMBIADO`): el pago no se validó. */
  rechazo?: string;
}

/**
 * Cuánto tarda en responder «Sí, cobré …» desde que aparece con otro total (AC-29.16). «Ver el total nuevo» y «Sí, cobré»
 * son el mismo botón en el mismo sitio: el segundo toque de un doble toque cobraría un total que nadie leyó.
 * [supuesto] 600 ms: más que los 400 ms de `ENFRIAMIENTO_TRAS_CAMBIO_MS` porque aquí se registra dinero.
 * **Dato por conseguir:** los intervalos entre toques en el ensayo del piloto (T-4.7).
 */
export const ESPERA_TOTAL_NUEVO_MS = 600;

/**
 * `reciente` es `true` desde el mismo render en que `clave` cambia y durante `ms`; nunca al montarse. `alargar` vuelve a
 * contar desde cero: con varios toques seguidos (o Enter sostenido) cada uno viene pegado al anterior.
 */
function useRecienCambiado(clave: string, ms: number): { reciente: boolean; alargar: () => void } {
  const [previa, setPrevia] = useState(clave);
  const [reciente, setReciente] = useState(false);
  const [toques, setToques] = useState(0);
  if (previa !== clave) {
    setPrevia(clave);
    setReciente(true);
  }
  useEffect(() => {
    if (!reciente) return;
    const t = setTimeout(() => setReciente(false), ms);
    return () => clearTimeout(t);
  }, [reciente, clave, toques, ms]);
  return { reciente, alargar: () => setToques((n) => n + 1) };
}

interface Props {
  hoja: HojaValidar;
  miembro: MiembroOp;
  /** La petición o la relectura que sigue a un 409 están en camino: el botón no responde. */
  ocupada: boolean;
  /** El pago ya salió y falta la respuesta: cerrar la hoja no lo cancela. */
  enviado: boolean;
  alValidar: (h: HojaValidar) => void;
  /** El total nuevo ya se enseñó: la hoja sigue con él como «visto». */
  alVerTotal: (h: HojaValidar) => void;
  alCerrar: () => void;
}

/** «Sí, cobré $528»: confirma el pago de un comensal con el total que se está viendo, nunca con otro (AC-29.8, AC-29.16). */
export function HojaValidarPago({ hoja, miembro: m, ocupada, enviado, alValidar, alVerTotal, alCerrar }: Props) {
  const c = m.cuenta;
  const total = c.total_a_cobrar_centavos;
  // El comensal puede cambiar su propina hasta que el personal valide: si el total cambió con la hoja abierta, no se
  // confirma con el toque que venía en camino; se muestra el total nuevo y se pide tocar de nuevo.
  const cambio = hoja.visto !== total;
  const etiqueta = cambio ? `Ver el total nuevo (${pesos(total)})` : `Sí, cobré ${pesos(total)}`;
  const { reciente, alargar } = useRecienCambiado(etiqueta, ESPERA_TOTAL_NUEVO_MS);
  const enPausa = reciente && !cambio; // «Ver el total nuevo» no confirma nada: responde siempre
  const alTocar = () => {
    if (cambio) alVerTotal({ ...hoja, visto: total, rechazo: undefined });
    else if (enPausa) alargar();
    else alValidar(hoja);
  };
  return (
    <Confirmar
      abierta
      onCerrar={alCerrar}
      titulo={`Validar el pago de ${nombreDe(m)}`}
      descripcion={`consumo ${pesos(c.consumo_centavos)} · propina ${pesos(c.propina_centavos ?? 0)} · cobrar ${pesos(total)}`}
      etiqueta={etiqueta}
      etiquetaCerrar={enviado ? 'Cerrar: el pago ya se envió' : undefined}
      cargando={ocupada}
      enPausa={enPausa}
      onConfirmar={alTocar}
    >
      {hoja.rechazo && (
        <p className={estilos.error} role="alert">
          {hoja.rechazo}
        </p>
      )}
      {cambio && (
        <p className={estilos.estado} role="status">
          {hoja.rechazo ? 'Ahora' : 'La cuenta cambió mientras confirmabas: ahora'} son {pesos(total)}.
        </p>
      )}
      <p className={estilos.nota}>Carta no cobra: sólo registra que ya cobraste. La propina se anota a tu nombre.</p>
    </Confirmar>
  );
}
