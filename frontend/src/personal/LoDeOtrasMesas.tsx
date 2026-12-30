import { useEffect, useRef } from 'react';
import { useMatch, useNavigate } from 'react-router-dom';

import { Boton } from '../compartido/componentes';
import { useSinMoverLoDeAbajo } from '../compartido/useSinMoverLoDeAbajo';
import { yaSobra, type DeOtrasMesas, type Dicho } from './deOtrasMesas';
import { lineaDePagosPorRevisar, type PagosSinRegistrar } from './pagosSinRegistrar';
import estilos from './Personal.module.css';
import { useRutasPiso } from './rutasPiso';
import type { ComandaOp, MesaOp } from './servicio';

interface Props {
  deOtras: DeOtrasMesas;
  pagos: PagosSinRegistrar;
  mesas: readonly MesaOp[];
  /** Lo que falta por servir: con eso se sabe si lo dicho de un pedido ya sobra. */
  comandas: readonly ComandaOp[];
  /** Sin mesa abierta se ve la lista, que ya dice los pagos por revisar. */
  enLista: boolean;
  /** Para los pagos: en una computadora la lista va al lado y ya los dice. */
  clasePagos?: string;
}

/**
 * Encima de cualquier pantalla, lo que contestó una acción de una mesa que ya no se ve, con su mesa delante: escrito en la
 * que se abrió después parecería de ésa (T-4.71).
 */
export function LoDeOtrasMesas({ deOtras, pagos, mesas, comandas, enLista, clasePagos }: Props) {
  const { lista, quitar } = deOtras;
  const rutas = useRutasPiso();
  const navegar = useNavigate();
  const abierta = useMatch(rutas.mesa(':mesaId'))?.params.mesaId ?? null;
  const enLaLista = abierta === null && enLista;
  useEffect(() => {
    if (enLaLista) quitar((d) => d.tipo === 'pago');
  }, [enLaLista, lista, quitar]);
  // Quitado, y no sólo sin pintar: si no, volvería con la siguiente llamada de esa mesa.
  useEffect(() => quitar((d) => yaSobra(d, mesas, comandas)), [lista, mesas, comandas, quitar]);
  const caja = useRef<HTMLDivElement>(null);
  useSinMoverLoDeAbajo(caja, JSON.stringify(lista));

  const lineas = lista.flatMap((dicho): { dicho: Dicho; texto: string }[] => {
    if (dicho.mesaId === abierta || yaSobra(dicho, mesas, comandas)) return [];
    if (dicho.tipo !== 'pago') return [{ dicho, texto: `Mesa ${dicho.numero}: ${dicho.texto}` }];
    const mesa = mesas.find((m) => m.id === dicho.mesaId);
    const texto = mesa && !enLaLista ? lineaDePagosPorRevisar(mesa, pagos.lista) : null;
    return texto === null ? [] : [{ dicho, texto }];
  });
  if (lineas.length === 0) return <div ref={caja} className={estilos.sinNadaQueDecir} />;
  return (
    <div ref={caja} className={lineas.every((l) => l.dicho.tipo === 'pago') ? clasePagos : undefined}>
      <div className={estilos.deOtrasMesas} role="group" aria-label="De otras mesas">
        {lineas.map(({ dicho, texto }) => (
          <div key={`${dicho.mesaId}|${dicho.tipo}`} className={dicho.tipo === 'pago' ? clasePagos : undefined}>
            <div className={`${dicho.tipo === 'aviso' ? estilos.estado : estilos.error} ${estilos.sinRegistrar}`}>
              <p role={dicho.tipo === 'aviso' ? 'status' : 'alert'}>{texto}</p>
              <div className={estilos.barra}>
                <Boton compacto variante="secundario" onClick={() => navegar(rutas.mesa(dicho.mesaId))}>
                  Ir a la mesa {dicho.numero}
                </Boton>
                <Boton compacto variante="fantasma" onClick={() => quitar((d) => d === dicho)} aria-label={`Entendido: mesa ${dicho.numero}`}>
                  Entendido
                </Boton>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
