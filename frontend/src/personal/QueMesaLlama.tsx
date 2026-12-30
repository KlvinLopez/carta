import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useMatch, useNavigate } from 'react-router-dom';

import { useEnfriamientoTrasCambio } from '../compartido/componentes';
import { useConservarVista, useNoTocarDondeEstaba } from './conservarVista';
import { minutosDesde } from './estado';
import { ESPERA_TRAS_MOVERSE_MS } from './Mesas';
import { pedirLaMesa } from './releerMesa';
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
    lista.push({ clave: `quieta|${z.mesaId}|${z.desde}|${z.zona}`, mesaId: z.mesaId, numero: mesa.numero, desde: Date.parse(z.desde), tipo: 'quieta', ancla: 'estatus', minutos: minutosDesde(z.desde, ahora) ?? 0 });
  }
  return lista.sort((a, b) => Number(a.tipo === 'quieta') - Number(b.tipo === 'quieta') || a.desde - b.desde || a.numero - b.numero);
}

/**
 * Dónde se busca lo que se ve: el detalle de una mesa (el panel cambia de mesa sin volver a montarlo, así que se busca
 * por su id) o la lista de «Pedidos».
 */
const detalleDe = (mesaId: string) => `[data-detalle="${mesaId}"]`;
const PEDIDOS = '[data-pedidos]';
const enEl = (donde: string, ancla: string) => document.querySelector(donde)?.querySelector<HTMLElement>(`[data-aviso="${ancla}"]`) ?? null;

/**
 * De lo que espera en lo que se está viendo, lo que se ve y lo que no. Lo que no se trae, esté pintado o no, cuenta como
 * tapado pasados `ESPERA_DEL_DETALLE_MS`. `pendiente` es a lo que se tocó ir: en cuanto aparece se le da el foco.
 */
function useALaVista(abierta: string | null, donde: string | null, anclas: readonly string[], pendiente: { current: { mesaId: string; ancla: string } | null }) {
  const [estado, setEstado] = useState<{ visibles: ReadonlySet<string>; tapadas: ReadonlySet<string> }>({ visibles: new Set(), tapadas: new Set() });
  const llave = anclas.join('|');
  const revisar = useRef<() => void>(() => undefined);
  const pedidas = useRef(anclas);
  pedidas.current = anclas;

  useEffect(() => {
    // Lo que se tocó para ir a otra mesa ya no aplica si la pantalla terminó en una distinta.
    if (pendiente.current && pendiente.current.mesaId !== abierta) pendiente.current = null;
    if (!donde) return;
    const seVe = new Map<Element, boolean>();
    /** Desde cuándo falta cada ancla en el detalle pintado. */
    const falta = new Map<string, number>();
    let despues: ReturnType<typeof setTimeout> | undefined;
    const publicar = () => {
      const visibles = new Set<string>();
      const tapadas = new Set<string>();
      let proximo = Infinity;
      for (const ancla of pedidas.current) {
        const nodo = enEl(donde, ancla);
        if (!nodo) {
          const desde = falta.get(ancla) ?? Date.now();
          falta.set(ancla, desde);
          const queda = desde + ESPERA_DEL_DETALLE_MS - Date.now();
          if (queda <= 0) tapadas.add(ancla);
          else proximo = Math.min(proximo, queda);
          continue;
        }
        falta.delete(ancla);
        if (typeof IntersectionObserver === 'undefined' || seVe.get(nodo) === true) visibles.add(ancla);
        else if (seVe.get(nodo) === false) tapadas.add(ancla);
      }
      clearTimeout(despues);
      if (proximo !== Infinity) despues = setTimeout(publicar, proximo);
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
        const nodo = enEl(donde, ancla);
        if (nodo && !observados.has(nodo)) {
          observados.add(nodo);
          observador?.observe(nodo);
        }
      }
      const meta = pendiente.current;
      const destino = meta && meta.mesaId === abierta ? enEl(donde, meta.ancla) : null;
      if (destino) {
        pendiente.current = null;
        destino.focus({ preventScroll: true });
      }
      publicar();
    };
    revisar.current = mirar;
    mirar();
    const cambios = new MutationObserver(mirar);
    cambios.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-detalle', 'data-atendido', 'data-desde'] });
    return () => {
      revisar.current = () => undefined;
      clearTimeout(despues);
      cambios.disconnect();
      observador?.disconnect();
      setEstado({ visibles: new Set(), tapadas: new Set() });
    };
  }, [abierta, donde, pendiente]);

  // Algo nuevo que esperar puede no tocar el documento (la mesa todavía no se relee).
  useEffect(() => revisar.current(), [llave]);

  return estado;
}

/**
 * Lo que el detalle de una mesa ya sabe y el piso puede tardar en decir (con la lectura fallando, mucho): lo atendido y
 * desde cuándo corre su reloj. Se recuerda al salir de la mesa: nada atendido vuelve a estar sin atender.
 */
function useLoSabidoPorElDetalle() {
  const [sabido, setSabido] = useState<{ atendidas: ReadonlySet<string>; desde: ReadonlyMap<string, number> }>({ atendidas: new Set(), desde: new Map() });
  useEffect(() => {
    const leer = () => {
      for (const nodo of document.querySelectorAll('[data-atendido]')) {
        // En «Pedidos» sólo lo atendido: su `desde` es de las mesas sin movimiento, que las dice el detalle.
        const mesaId = nodo.getAttribute('data-detalle') ?? '';
        const ids = (nodo.getAttribute('data-atendido') ?? '').split(' ').filter(Boolean);
        const desde = Date.parse(nodo.getAttribute('data-desde') ?? '') || 0;
        setSabido((s) => {
          const nuevas = ids.filter((id) => !s.atendidas.has(id));
          if (nuevas.length === 0 && desde <= (s.desde.get(mesaId) ?? 0)) return s;
          return { atendidas: new Set([...s.atendidas, ...nuevas]), desde: new Map([...s.desde, [mesaId, Math.max(desde, s.desde.get(mesaId) ?? 0)]]) };
        });
      }
    };
    leer();
    const cambios = new MutationObserver(leer);
    cambios.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-detalle', 'data-atendido', 'data-desde'] });
    return () => cambios.disconnect();
  }, []);
  return sabido;
}

const igual = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((x) => b.has(x));

interface Props {
  piso: Piso;
  ahora: number;
  /** Las zonas sin movimiento que ya sonaron (`useSonidoSinMovimiento`). */
  sonaron: ReadonlyMap<string, ZonaSonada>;
  /** Sin mesa abierta se ve la lista de mesas, que ya dice todo esto. */
  enLista: boolean;
  /** En «Pedidos» el pedido que se ve no se nombra (AC-14.2); el que quede fuera de la vista y las llamadas, sí. */
  enPedidos?: boolean;
  className?: string;
}

/**
 * La franja que dice qué mesa llama, mandó su pedido o sonó por no moverse, cuando la pantalla no lo enseña (AC-14.2,
 * AC-14.3). Sale sólo de lo que `usePiso` ya tiene: se va cuando se atiende, la atienda quien la atienda, y con la
 * lectura fallando se queda como la lista.
 */
export function QueMesaLlama({ piso, ahora, sonaron, enLista, enPedidos = false, className }: Props) {
  const rutas = useRutasPiso();
  const navegar = useNavigate();
  const abierta = useMatch(rutas.mesa(':mesaId'))?.params.mesaId ?? null;
  useConservarVista(ESPERA_TRAS_MOVERSE_MS, `${abierta}|${enLista}|${enPedidos}`);
  const pendiente = useRef<{ mesaId: string; ancla: string } | null>(null);

  const sabido = useLoSabidoPorElDetalle();
  // «La mesa lleva N min sin moverse» se va también si su detalle ya tiene una acción posterior.
  const todas = loQueEspera(piso, sonaron, ahora).filter((e) => !sabido.atendidas.has(e.clave) && !(e.tipo === 'quieta' && (sabido.desde.get(e.mesaId) ?? 0) > e.desde));
  /** ¿Lo que espera tiene su sitio en lo que se está viendo? Entonces sólo se nombra si quedó fuera de la vista. */
  const tieneSitio = (e: Espera) => (enPedidos ? e.tipo === 'pedido' : e.mesaId === abierta);
  const donde = enPedidos ? PEDIDOS : abierta ? detalleDe(abierta) : null;
  const { visibles, tapadas } = useALaVista(abierta, donde, todas.filter(tieneSitio).map((e) => e.ancla), pendiente);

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
    : todas.filter((e) => (e.tipo !== 'quieta' || !quietasVistas.has(e.clave)) && (!tieneSitio(e) || tapadas.has(e.ancla)));
  const primera = mostradas[0];
  const otras = primera ? new Set(mostradas.filter((e) => e.mesaId !== primera.mesaId).map((e) => e.mesaId)).size : 0;

  // Se anuncia una vez cada aviso, no en cada lectura ni cuando corren los minutos: lo que llega y, si llegó junto con
  // otro, cuando pasa a ser el que se ve. Lo que ya se vio en la lista o en su mesa no se anuncia después.
  const llegadas = useRef(new Set<string>());
  const anunciadas = useRef(new Set<string>());
  const [anuncio, setAnuncio] = useState<{ n: number; texto: string } | null>(null);
  useEffect(() => {
    const enPantalla = oculta ? todas : todas.filter((e) => tieneSitio(e) && visibles.has(e.ancla));
    for (const e of enPantalla) anunciadas.current.add(e.clave);
    const porDecir = mostradas.find((e) => !llegadas.current.has(e.clave)) ?? (primera && !anunciadas.current.has(primera.clave) ? primera : undefined);
    for (const e of [...enPantalla, ...mostradas]) llegadas.current.add(e.clave);
    if (!porDecir) return;
    anunciadas.current.add(porDecir.clave);
    setAnuncio((previo) => ({ n: (previo?.n ?? 0) + 1, texto: frase(porDecir) }));
  });

  // Si el foco estaba en la franja y ésta se va (la atendió otra persona), pasa al título de la pantalla.
  const boton = useRef<HTMLButtonElement>(null);
  const teniaFoco = boton.current !== null && document.activeElement === boton.current;
  useLayoutEffect(() => {
    if (!teniaFoco || primera || document.activeElement !== document.body) return;
    const titulo = document.querySelector<HTMLElement>('[data-detalle] h2') ?? document.querySelector<HTMLElement>('[data-bajo-franja]');
    titulo?.setAttribute('tabindex', '-1');
    titulo?.focus({ preventScroll: true });
  });

  // Recién aparecida o ya de otra mesa no atiende el toque: el segundo de dos seguidos no salta a la que sigue.
  const recienCambiada = useEnfriamientoTrasCambio(primera?.mesaId ?? null, ESPERA_TRAS_MOVERSE_MS);
  const caja = useRef<HTMLDivElement>(null);
  const tocada = useNoTocarDondeEstaba(caja, ESPERA_TRAS_MOVERSE_MS);

  const ir = (e: Espera) => {
    if (recienCambiada()) return;
    tocada();
    if (tieneSitio(e)) {
      const destino = donde ? enEl(donde, e.ancla) : null;
      if (destino) {
        destino.scrollIntoView?.({ block: 'start' });
        destino.focus({ preventScroll: true });
        return;
      }
      // El detalle no lo trae: arriba, a pedir la mesa otra vez y el foco en cuanto aparezca.
      pendiente.current = { mesaId: e.mesaId, ancla: e.ancla };
      window.scrollTo?.(0, 0);
      pedirLaMesa(e.mesaId);
      return;
    }
    pendiente.current = { mesaId: e.mesaId, ancla: e.ancla };
    navegar(rutas.mesa(e.mesaId));
    window.scrollTo?.(0, 0);
  };

  return (
    <div className={`${estilos.envoltura} ${className ?? ''}`} data-envoltura-franja="">
      {/* Fuera de la aplicación: con una hoja abierta queda `inert` y lo de dentro no se oye. */}
      {createPortal(
        <span className={estilos.soloLectores} aria-live="polite" data-testid="anuncio-franja">
          {anuncio && <span key={anuncio.n}>{anuncio.texto}</span>}
        </span>,
        document.body,
      )}
      {primera && (
        <div ref={caja} className={estilos.franja} data-franja="">
          <button ref={boton} type="button" className={estilos.boton} onClick={() => ir(primera)}>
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
