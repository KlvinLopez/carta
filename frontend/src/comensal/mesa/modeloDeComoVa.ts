/**
 * Qué enseña «Mi mesa» de lo que ya salió (T-4.152; AC-50.12 y AC-50.16 a AC-50.19). Sólo decide con lo que dijo el servidor:
 * el estado de cada comanda, mis partidas y mi orden. Lo que no se sabe no se afirma: sin mis partidas no hay «Comida entregada».
 */
import { useState } from 'react';

import type { Partida } from '../cuenta/servicioCuenta';
import type { SesionEstado } from '../entrada/servicio';
import type { ControladorOrden } from '../orden/useOrden';

export type Comanda = NonNullable<SesionEstado['comandas']>[number];
export type EstadoDeComanda = Comanda['estado'];

/** `borrador`: estoy armando otra; `avisando`: recién salió; `va`: cómo va. `nada`: aún no sale ninguna. */
export type VistaDeComoVa = 'nada' | 'borrador' | 'avisando' | 'va';

export interface ModeloDeComoVa {
  vista: VistaDeComoVa;
  cerrada: boolean;
  /** La que va en grande: la más reciente en la que pedí (o, si no pedí, de la mesa). */
  principal: Comanda | null;
  /** Las demás, la más reciente primero; armando otra orden, todas. */
  otras: Comanda[];
  /** Lo mío ya enviado en una comanda, cancelado incluido; `null` si mi cuenta aún no se lee. */
  mias: Partida[] | null;
  /** Si en esa comanda pedí algo (con lo cancelado); la que acaba de salir con mi orden cuenta antes de releer. */
  pedi: (c: Comanda) => boolean;
  /** Me sirvieron todo lo que pedí (AC-50.19). */
  entregada: boolean;
  /** Todo lo que pedí se canceló: ni pasos ni «entregada». */
  todoCancelado: boolean;
  /** Lo mío que sigue sin servir, cuando no es la orden que va en grande. */
  porServir: Comanda[];
  verComoVa: () => void;
}

interface Entrada {
  controlador: ControladorOrden;
  estado: SesionEstado | null;
  partidas?: Partida[];
  cuentaCerrada: boolean;
}

interface Mandado {
  /** Las comandas ya vistas; `null` antes de tener la mesa. */
  vistas: ReadonlySet<string> | null;
  /** Mi orden confirmada, que viaja en la próxima comanda. */
  enCamino: string | null;
  /** La que ya salió: la confirmación contesta «enviada» y la mesa puede tardar en borrarla. */
  salio: string | null;
  /** Las comandas que se llevaron mi orden. */
  mias: ReadonlySet<string>;
}

/** La comanda que se lleva lo mío se apunta al aparecer: la cuenta puede tardar en releerse y aún no decirlo. */
function useMandadas(controlador: ControladorOrden, comandas: readonly Comanda[] | undefined): ReadonlySet<string> {
  const [mandado, setMandado] = useState<Mandado>({ vistas: null, enCamino: null, salio: null, mias: new Set() });
  const { orden } = controlador;
  const porSalir = orden && orden.estado !== 'armando' && orden.items.length > 0 && orden.id !== mandado.salio ? orden.id : null;
  const enCamino = orden?.estado === 'armando' ? null : (porSalir ?? mandado.enCamino);
  const nuevas = comandas?.filter((c) => mandado.vistas && !mandado.vistas.has(c.id)) ?? [];
  const primera = comandas !== undefined && mandado.vistas === null;
  if (enCamino !== mandado.enCamino || nuevas.length > 0 || primera) {
    const toca = enCamino !== null && nuevas.length > 0;
    setMandado({
      vistas: comandas ? new Set(comandas.map((c) => c.id)) : mandado.vistas,
      enCamino: toca ? null : enCamino,
      salio: toca ? enCamino : mandado.salio,
      mias: toca ? new Set([...mandado.mias, nuevas.at(-1)!.id]) : mandado.mias,
    });
  }
  return mandado.mias;
}

export function useComoVa({ controlador, estado, partidas, cuentaCerrada }: Entrada): ModeloDeComoVa {
  /** La comanda que pedí ver con «Ver cómo va mi orden»; una nueva vuelve al aviso. */
  const [viendo, setViendo] = useState<string | null>(null);
  const mandadas = useMandadas(controlador, estado?.comandas);
  const comandas = estado?.comandas ?? [];
  const mias = partidas ? partidas.filter((p) => p.pidio === estado?.yo && p.ronda != null) : null;
  const de = (c: Comanda) => (mias ?? []).filter((p) => p.ronda === c.secuencia);
  const pedi = (c: Comanda) => mandadas.has(c.id) || de(c).length > 0;
  // Lo apuntado al salir sólo cuenta mientras la cuenta no diga nada de esa comanda: leída, manda ella (me cancelaron todo).
  const vigentes = (c: Comanda) => (de(c).length === 0 ? mandadas.has(c.id) : de(c).some((p) => p.estado === 'vigente'));

  const conVigentes = comandas.filter(vigentes);
  const conAlgo = comandas.filter(pedi);
  const base = conVigentes.length > 0 ? conVigentes : conAlgo.length > 0 ? conAlgo : comandas;
  const principal = [...base].reverse().find((c) => c.estado !== 'cancelada') ?? base.at(-1) ?? null;

  const porServir = conVigentes.filter((c) => c.estado !== 'servida' && c.estado !== 'cancelada');
  const sinEnviar = partidas?.some((p) => p.pidio === estado?.yo && p.ronda == null && p.estado === 'vigente') ?? false;
  const nadaPendiente = mias !== null && porServir.length === 0 && !sinEnviar;
  const vigentesMias = (mias ?? []).filter((p) => p.estado === 'vigente');
  const entregada = nadaPendiente && vigentesMias.length > 0;
  const todoCancelado = nadaPendiente && mias.length > 0 && vigentesMias.length === 0;

  const conOrden = controlador.orden?.estado === 'armando' || controlador.orden?.estado === 'confirmada';
  const vista: VistaDeComoVa = !principal
    ? 'nada'
    : conOrden && !cuentaCerrada
      ? 'borrador'
      : principal.estado === 'abierta' && viendo !== principal.id && !cuentaCerrada && !entregada
        ? 'avisando'
        : 'va';
  const otras = comandas.filter((c) => vista === 'borrador' || c !== principal).reverse();
  return {
    vista,
    cerrada: cuentaCerrada,
    principal,
    otras,
    mias,
    pedi,
    entregada,
    todoCancelado,
    porServir,
    verComoVa: () => setViendo(principal?.id ?? null),
  };
}
