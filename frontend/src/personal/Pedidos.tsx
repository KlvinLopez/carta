import { useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { useEnfriamientoTrasCambio } from '../compartido/componentes';
import { Comanda } from './Comanda';
import type { DeOtrasMesas } from './deOtrasMesas';
import { pedidosPorServir } from './estado';
import { ESPERA_TRAS_MOVERSE_MS } from './Mesas';
import estilos from './Personal.module.css';
import { useRutasPiso } from './rutasPiso';
import type { ComandaOp, ServicioPiso } from './servicio';
import { LoContestado, useAccionDeLista } from './useAccionDeLista';
import type { Piso } from './usePiso';

interface Props {
  servicio: ServicioPiso;
  piso: Piso;
  deOtras: DeOtrasMesas;
  ahora: number;
  alNoAutorizado: (error?: unknown) => void;
}

/** Ningún pedido vuelve atrás: el paso al que ya llegó es el más avanzado que se haya visto. */
const PASO: Record<ComandaOp['estado'], number> = { abierta: 0, atendida: 1, servida: 2, cancelada: 2 };

/**
 * «Pedidos» (AC-50.31): las comandas sin servir de todas las mesas, la que lleva más tiempo primero, con la misma tarjeta
 * que dentro de la mesa. Sale sólo de lo que `usePiso` ya tiene: no pide nada por su cuenta.
 */
export function Pedidos({ servicio, piso, deOtras, ahora, alNoAutorizado }: Props) {
  const navegar = useNavigate();
  const rutas = useRutasPiso();
  /** Lo que contestó «Atender» o «Servida», que se pinta sin esperar a la siguiente lectura del piso. */
  const [hechas, setHechas] = useState<ReadonlyMap<string, ComandaOp>>(new Map());
  const seVe = useRef(true);
  useLayoutEffect(() => {
    seVe.current = true;
    return () => {
      seVe.current = false;
    };
  }, []);
  const { enCamino, contestado, hacer } = useAccionDeLista({ piso, deOtras, alNoAutorizado, seVe });

  const leidas = (piso.comandas?.comandas ?? []).map((c) => {
    const hecha = hechas.get(c.id);
    return hecha && PASO[hecha.estado] > PASO[c.estado] ? { ...c, ...hecha } : c;
  });
  const pedidos = pedidosPorServir(piso.mesas?.mesas ?? [], leidas);
  // Sólo la primera de la lista, si está sin atender, lleva su «Atender» a la vista mientras se lee, como en su mesa
  // (AC-13.7). Más abajo el botón fijo taparía su número de mesa en cuanto la tarjeta asoma.
  const fija = pedidos[0]?.estado === 'abierta' ? pedidos[0].id : undefined;
  // Todo lo que mueve una tarjeta o cambia su botón: entra una, sale otra, pasa a «En cocina» o crece. Recién movidas no
  // atienden el toque, para que no caiga en la de al lado (AC-50.32).
  const recienMovidas = useEnfriamientoTrasCambio(
    piso.comandas
      ? JSON.stringify([
          piso.aviso,
          contestado?.texto,
          pedidos.map((c) => [c.id, c.estado, c.confirma_en_la_mesa, c.por_comensal.map((p) => p.items.map((i) => i.estado))]),
        ])
      : undefined,
    ESPERA_TRAS_MOVERSE_MS,
  );

  const accion = (comanda: ComandaOp, llamar: () => Promise<ComandaOp>) => {
    if (recienMovidas()) return;
    const atender = comanda.estado === 'abierta';
    void hacer(
      comanda.id,
      { id: comanda.mesa_id, numero: comanda.mesa_numero },
      { pedido: atender ? 'atender' : 'servir', secuencia: comanda.secuencia },
      async () => {
        const hecha = await llamar();
        setHechas((antes) => new Map(antes).set(hecha.id, hecha));
      },
      (_mesa, comandas) => !comandas.some((c) => c.id === comanda.id && c.estado === comanda.estado),
    );
  };

  return (
    <>
      <LoContestado contestado={contestado} />
      {/* `data-atendido`: lo que aquí ya se atendió, la franja no lo vuelve a nombrar aunque el piso tarde en saberlo. */}
      <section className={estilos.seccion} aria-label="Pedidos" data-pedidos="" data-atendido={[...hechas.keys()].join(' ')}>
        <h2>Pedidos, el que más espera primero</h2>
        {piso.comandas && pedidos.length === 0 && <p className={estilos.vacio}>Todo servido.</p>}
        {pedidos.map((c) => (
          <Comanda
            key={c.id}
            comanda={c}
            fija={c.id === fija}
            ahora={ahora}
            haciendo={enCamino}
            servicio={servicio}
            puedeCancelar={false}
            resaltada={piso.resaltadas.has(c.id)}
            onAccion={async (_clave, llamar) => accion(c, llamar as () => Promise<ComandaOp>)}
            mesa={{
              numero: c.mesa_numero,
              alAbrir: () => {
                if (recienMovidas()) return;
                navegar(rutas.mesa(c.mesa_id));
                window.scrollTo?.(0, 0);
              },
            }}
          />
        ))}
      </section>
    </>
  );
}
