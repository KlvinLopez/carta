import { useEffect, useRef, useState } from 'react';
import { useMatch, useNavigate } from 'react-router-dom';

import { useEnfriamientoTrasCambio } from '../compartido/componentes';
import { useConservarVista } from './conservarVista';
import { minutosDesde } from './estado';
import { ESPERA_TRAS_MOVERSE_MS } from './Mesas';
import { useRutasPiso } from './rutasPiso';
import { desdeUltimaAccion, type ZonaSonada } from './sinMovimiento';
import estilos from './QueMesaLlama.module.css';
import type { Piso } from './usePiso';

/** Algo que espera a alguien: una llamada, una comanda sin atender o una mesa que sonó por no moverse. */
interface Espera {
  clave: string;
  mesaId: string;
  numero: number;
  desde: number;
  tipo: 'llama' | 'pedido' | 'quieta';
  /** El `data-aviso` de lo que, en el detalle de su mesa, lo enseña. */
  ancla: string;
  minutos?: number;
}

/** El margen con que algo cuenta como visto: arriba lo tapa esta franja y abajo una orilla no se lee. */
const MARGEN_A_LA_VISTA = '-64px 0px -24px 0px';

/**
 * [supuesto] Lo que se le da al detalle de la mesa abierta para traer lo que el piso ya trae (se vuelve a pedir después):
 * antes de eso, que no esté pintado no quiere decir que no se vea. **Dato por conseguir:** cuánto tarda esa lectura en el
 * piloto (T-4.7).
 */
export const ESPERA_DEL_DETALLE_MS = 2000;

const frase = (e: Espera) =>
  e.tipo === 'llama' ? `La mesa ${e.numero} llama` : e.tipo === 'pedido' ? `La mesa ${e.numero} mandó su pedido` : `La mesa ${e.numero} lleva ${e.minutos} min sin moverse`;

/** Lo que espera en todo el piso: primero llamadas y comandas, de la más vieja a la más nueva; después las quietas. */
function loQueEspera(piso: Piso, sonaron: ReadonlyMap<string, ZonaSonada>, ahora: number): Espera[] {
  const lista: Espera[] = [];
  for (const l of piso.comandas?.llamadas ?? []) {
    if (!l.atendida_en) lista.push({ clave: l.id, mesaId: l.mesa_id, numero: l.mesa_numero, desde: Date.parse(l.creada_en), tipo: 'llama', ancla: l.id });
  }
  for (const c of piso.comandas?.comandas ?? []) {
    if (c.estado === 'abierta') lista.push({ clave: c.id, mesaId: c.mesa_id, numero: c.mesa_numero, desde: Date.parse(c.creada_en), tipo: 'pedido', ancla: c.id });
  }
  for (const z of sonaron.values()) {
    const mesa = piso.mesas?.mesas.find((m) => m.id === z.mesaId);
    // Liberada, con otra gente o con alguna acción desde que sonó, ya se movió.
    if (!mesa || mesa.sesion_id !== z.sesionId || desdeUltimaAccion(mesa) !== z.desde) continue;
    lista.push({ clave: `quieta|${z.mesaId}|${z.desde}`, mesaId: z.mesaId, numero: mesa.numero, desde: Date.parse(z.desde), tipo: 'quieta', ancla: 'estatus', minutos: minutosDesde(z.desde, ahora) ?? 0 });
  }
  return lista.sort((a, b) => Number(a.tipo === 'quieta') - Number(b.tipo === 'quieta') || a.desde - b.desde || a.numero - b.numero);
}

/** El detalle pintado de una mesa; el panel cambia de mesa sin volver a montarlo, así que se busca por su id. */
const detalleDe = (mesaId: string) => document.querySelector(`[data-detalle="${mesaId}"]`);
const enElDetalle = (mesaId: string, ancla: string) => detalleDe(mesaId)?.querySelector<HTMLElement>(`[data-aviso="${ancla}"]`) ?? null;

/**
 * De lo que espera en la mesa abierta, lo que se ve y lo que no. Sin detalle pintado (cargando) no se sabe nada; con el
 * detalle pintado, lo que todavía no está en él no se ve. `pendiente` es a lo que se tocó ir desde otra pantalla: en
 * cuanto aparece se le da el foco.
 */
function useALaVista(abierta: string | null, anclas: readonly string[], pendiente: { current: { mesaId: string; ancla: string } | null }) {
  const [estado, setEstado] = useState<{ visibles: ReadonlySet<string>; tapadas: ReadonlySet<string> }>({ visibles: new Set(), tapadas: new Set() });
  const llave = anclas.join('|');
  const revisar = useRef<() => void>(() => undefined);
  const pedidas = useRef(anclas);
  pedidas.current = anclas;

  useEffect(() => {
    // Lo que se tocó para ir a otra mesa ya no aplica si la pantalla terminó en una distinta.
    if (pendiente.current && pendiente.current.mesaId !== abierta) pendiente.current = null;
    if (!abierta) return;
    const seVe = new Map<Element, boolean>();
    /** Desde cuándo falta cada ancla en el detalle pintado. */
    const falta = new Map<string, number>();
    let despues: ReturnType<typeof setTimeout> | undefined;
    const publicar = () => {
      const visibles = new Set<string>();
      const tapadas = new Set<string>();
      if (detalleDe(abierta)) {
        for (const ancla of pedidas.current) {
          const nodo = enElDetalle(abierta, ancla);
          if (nodo) falta.delete(ancla);
          if (!nodo) {
            const desde = falta.get(ancla) ?? Date.now();
            falta.set(ancla, desde);
            const queda = desde + ESPERA_DEL_DETALLE_MS - Date.now();
            if (queda <= 0) tapadas.add(ancla);
            else {
              clearTimeout(despues);
              despues = setTimeout(publicar, queda);
            }
          } else if (typeof IntersectionObserver === 'undefined' || seVe.get(nodo) === true) visibles.add(ancla);
          else if (seVe.get(nodo) === false) tapadas.add(ancla);
        }
      }
      setEstado((previo) => (igual(previo.visibles, visibles) && igual(previo.tapadas, tapadas) ? previo : { visibles, tapadas }));
    };
    const observador =
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver(
            (entradas) => {
              for (const e of entradas) seVe.set(e.target, e.isIntersecting);
              publicar();
            },
            { rootMargin: MARGEN_A_LA_VISTA },
          );
    const observados = new Set<Element>();
    const mirar = () => {
      for (const ancla of pedidas.current) {
        const nodo = enElDetalle(abierta, ancla);
        if (nodo && !observados.has(nodo)) {
          observados.add(nodo);
          observador?.observe(nodo);
        }
      }
      const meta = pendiente.current;
      const destino = meta && meta.mesaId === abierta ? enElDetalle(abierta, meta.ancla) : null;
      if (destino) {
        pendiente.current = null;
        destino.focus({ preventScroll: true });
      }
      publicar();
    };
    revisar.current = mirar;
    mirar();
    const cambios = new MutationObserver(mirar);
    cambios.observe(document.body, { childList: true, subtree: true });
    return () => {
      revisar.current = () => undefined;
      clearTimeout(despues);
      cambios.disconnect();
      observador?.disconnect();
      setEstado({ visibles: new Set(), tapadas: new Set() });
    };
  }, [abierta, pendiente]);

  // Algo nuevo que esperar puede no tocar el documento (la mesa todavía no se relee).
  useEffect(() => revisar.current(), [llave]);

  return estado;
}

const igual = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((x) => b.has(x));

interface Props {
  piso: Piso;
  ahora: number;
  /** Las zonas sin movimiento que ya sonaron (`useSonidoSinMovimiento`). */
  sonaron: ReadonlyMap<string, ZonaSonada>;
  /** Sin mesa abierta se ve la lista de mesas, que ya dice todo esto. */
  enLista: boolean;
  /** Antes de ir a otra mesa (el capitán sale de «Turno»). */
  alIr?: () => void;
  className?: string;
}

/**
 * La franja que dice qué mesa llama, mandó su pedido o sonó por no moverse, cuando la pantalla no lo enseña (AC-14.2,
 * AC-14.3). Sale sólo de lo que `usePiso` ya tiene: se va cuando se atiende, la atienda quien la atienda, y con la
 * lectura fallando se queda como la lista.
 */
export function QueMesaLlama({ piso, ahora, sonaron, enLista, alIr, className }: Props) {
  useConservarVista();
  const rutas = useRutasPiso();
  const navegar = useNavigate();
  const abierta = useMatch(rutas.mesa(':mesaId'))?.params.mesaId ?? null;
  const pendiente = useRef<{ mesaId: string; ancla: string } | null>(null);

  const todas = loQueEspera(piso, sonaron, ahora);
  const { visibles, tapadas } = useALaVista(abierta, todas.filter((e) => e.mesaId === abierta).map((e) => e.ancla), pendiente);

  /** Las quietas que ya se vieron en su mesa: abrirla basta, y no vuelven. */
  const [quietasVistas, setQuietasVistas] = useState<ReadonlySet<string>>(new Set());
  const porMarcar = todas.filter((e) => e.tipo === 'quieta' && e.mesaId === abierta && visibles.has(e.ancla) && !quietasVistas.has(e.clave)).map((e) => e.clave);
  const abiertaAntes = useRef(abierta);
  useEffect(() => {
    const recien = abiertaAntes.current !== abierta;
    abiertaAntes.current = abierta;
    const vistas = recien ? todas.filter((e) => e.tipo === 'quieta' && e.mesaId === abierta).map((e) => e.clave) : porMarcar;
    if (vistas.some((c) => !quietasVistas.has(c))) setQuietasVistas(new Set([...quietasVistas, ...vistas]));
  });

  const oculta = abierta === null && enLista;
  const mostradas = oculta
    ? []
    : todas.filter((e) => (e.tipo !== 'quieta' || !quietasVistas.has(e.clave)) && (e.mesaId !== abierta || tapadas.has(e.ancla)));
  const primera = mostradas[0];
  const otras = primera ? new Set(mostradas.filter((e) => e.mesaId !== primera.mesaId).map((e) => e.mesaId)).size : 0;

  // Se anuncia una vez cada aviso nuevo, no en cada lectura ni cuando corren los minutos. Lo que ya se vio en la lista
  // o en su mesa no se anuncia después.
  const anunciadas = useRef(new Set<string>());
  const [anuncio, setAnuncio] = useState<{ n: number; texto: string } | null>(null);
  useEffect(() => {
    const nueva = mostradas.find((e) => !anunciadas.current.has(e.clave));
    const conocidas = oculta ? todas : [...mostradas, ...todas.filter((e) => e.mesaId === abierta && visibles.has(e.ancla))];
    for (const e of conocidas) anunciadas.current.add(e.clave);
    if (nueva) setAnuncio((previo) => ({ n: (previo?.n ?? 0) + 1, texto: frase(nueva) }));
  });

  // Recién aparecida o ya de otra mesa no atiende el toque: el segundo de dos seguidos no salta a la que sigue.
  const recienCambiada = useEnfriamientoTrasCambio(primera?.mesaId ?? null, ESPERA_TRAS_MOVERSE_MS);

  const ir = (e: Espera) => {
    if (recienCambiada()) return;
    if (e.mesaId === abierta) {
      const destino = enElDetalle(e.mesaId, e.ancla);
      destino?.scrollIntoView?.({ block: 'start' });
      destino?.focus({ preventScroll: true });
      return;
    }
    pendiente.current = { mesaId: e.mesaId, ancla: e.ancla };
    alIr?.();
    navegar(rutas.mesa(e.mesaId));
    window.scrollTo?.(0, 0);
  };

  return (
    <div className={`${estilos.envoltura} ${className ?? ''}`}>
      <span className={estilos.soloLectores} aria-live="polite" data-testid="anuncio-franja">
        {anuncio && <span key={anuncio.n}>{anuncio.texto}</span>}
      </span>
      {primera && (
        <div className={estilos.franja} data-franja="">
          <button type="button" className={estilos.boton} onClick={() => ir(primera)}>
            {/* «· Ver» va pegado a la última palabra: no queda solo en un renglón. */}
            {frase(primera)}
            {otras > 0 ? ` y hay ${otras} más` : ''}
            {'\u00a0·\u00a0Ver'}
          </button>
        </div>
      )}
    </div>
  );
}
