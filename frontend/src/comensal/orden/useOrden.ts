import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { REPETIR_LECTURA_MS } from "../../compartido/eventos/canal";
import { iniciarSondeo, type Sondeo } from "../../compartido/eventos/sondeo";
import { ErrorApi } from "../../compartido/http";
import { nuevaClave } from "../entrada/claveDeIntento";
import { claseDeError, dijoQueNo, esTransitorio } from "../entrada/errores";
import type { EnEspera } from "../entrada/mesaQueSeVe";
import { PLAZO_MS, type Relectura, type SesionEstado } from "../entrada/servicio";
import { AZAR_DEL_REINTENTO_SOLO } from "../menu/useReintentoSolo";
import { almacenOrdenLocal, type AlmacenOrden } from "./almacenOrden";
import { crearClavesDeAgregar } from "./clavesDeAgregar";
import { claveDeLlamada, ESPERA_LLAMADA_MS, faltaDeLaLlamada, useCuentaAtras, type ClaveDeLlamada } from "./espera";
import type { Escrituras } from "./escrituras";
import { notaALaVista, sobranEnLaNota, type NotasEscritas, limpiarNota, notaParaEnviar } from "./nota";
import type {
  CambiosItem,
  ItemDeOrden,
  MiOrden,
  ServicioOrden,
} from "./servicioOrden";

/** Lo dejó un «+» o un «−» en duda: se quita con la primera lectura de la mesa, que ya pone el número (AC-50.5). */
type SeQuitaAlLeer = { seQuitaAlLeer?: true };

export type AvisoOrden =
  | ({ tipo: "sin_conexion" } & SeQuitaAlLeer)
  | { tipo: "limite" }
  | { tipo: "bloqueada" }
  | { tipo: "cuenta_cerrada" }
  | { tipo: "no_disponible" }
  /** Confirmar con un platillo recién agotado o dado de baja: cuáles, según la orden de este teléfono (T-4.69). */
  | { tipo: "fuera_del_menu"; renglones: { id: string; nombre: string }[] }
  | { tipo: "credencial" }
  | { tipo: "vacia" }
  /** Se iba a confirmar con un cambio en duda y la mesa traía otra cosa que la que se veía (AC-50.5). */
  | { tipo: "no_al_dia" }
  /** «−» desde el menú cuando lo que queda del platillo lleva nota: quitarlo ahí la perdería (Spec 012, lectura 15). */
  | { tipo: "con_nota" }
  /** Un «+» o un «−» del menú que no se sabe si quedó, sin que haya sido la red (AC-50.5): no dice que no se hizo. */
  | ({ tipo: "sin_saber_numero" } & SeQuitaAlLeer)
  /** AC-42.22: más piezas de las que una persona puede tener en su orden (409 `TOPE_DE_PIEZAS`). */
  | { tipo: "tope_de_piezas" }
  /** «No voy a pedir» con platillos en la orden (409 `ORDEN_CON_PLATILLOS`): se confirman o se quitan. */
  | { tipo: "con_platillos" }
  | { tipo: "generico" }
  /**
   * La respuesta no llegó y pudo quedar hecho (T-4.142): ni «no pudimos» ni «listo». Se quita solo cuando la mesa lo enseña o
   * cuando otro toque ya no sería el mismo intento. `ordenId`: la que se confirmaba (`null`: no había, o fue una llamada).
   */
  | { tipo: "sin_saber"; que: Cierre | "llamar"; sinRed: boolean; ordenId: string | null }
  /** Lo que se había hecho y, al leer la mesa, ya no está así: se deshizo en otra pestaña (T-4.142). */
  | { tipo: "deshecha"; que: Cierre; ordenId: string | null }
  /** Platillos que ya no están en la orden; `conNota`: lo escrito en su nota se tiró con ellos (AC-10.6). */
  | { tipo: "ya_no_esta"; renglones: { id: string; nombre: string }[]; conNota: boolean }
  /** AC-10.4: el precio de lo que ya estaba en la orden cambió. */
  | {
      tipo: "precio";
      cambios: { nombre: string; antes: number; ahora: number }[];
      /** El cambio llegó en la respuesta de confirmar: la orden ya salió con el precio nuevo. */
      confirmada?: boolean;
    };

/** Por qué no se dice «mesero avisado». `sin_red` y `sin_saber`: el aviso pudo llegarle. */
export type FalloDeLlamada = 'sin_red' | 'sin_saber' | 'limite' | 'credencial' | 'generico';

export function falloDeLaLlamada(error: unknown): FalloDeLlamada {
  const clase = claseDeError(error);
  if (clase === 'limite' || clase === 'credencial') return clase;
  if (dijoQueNo(error)) return 'generico';
  return clase === 'sin_conexion' ? 'sin_red' : 'sin_saber';
}

/** Lo que se ve de una orden, con lo escrito en sus notas: si dos dan la misma, confirmar una es confirmar la otra. */
const huellaDeOrden = (o: MiOrden | null, notas: NotasEscritas) =>
  JSON.stringify(o && [o.id, o.estado, o.items.map((i) => [i.id, i.cantidad, notaParaEnviar(notaALaVista(i, notas)), i.precio_unitario])]);
/** Lo que no atiende «Confirmar» después de pintarse otra orden bajo el dedo. */
const ESPERA_TRAS_PINTAR_OTRA_MS = 600;
/** La acción pudo quedar hecha: no llegó respuesta, o llegó una que no dice ni que sí ni que no. */
const pudoQuedar = (error: unknown): boolean => ["sin_conexion", "generico"].includes(claseDeError(error)) && !dijoQueNo(error);

/** Lo que cierra mi orden en la ronda. */
type Cierre = "confirmar" | "no_voy";

/**
 * Un «Confirmar» o un «No voy a pedir» hasta que se sepa qué pasó: su `Idempotency-Key`, que repite cada toque. `enDuda`: se
 * perdió alguna respuesta, así que un 200 puede ser el de entonces, y no dice cómo está la orden ahora. `ordenId`: cuál era.
 */
type Intento = { que: Cierre; clave: string; enDuda: boolean; ordenId: string | null };
type PorConfirmar = Extract<AvisoOrden, { tipo: "sin_saber" | "deshecha" }> & { que: Cierre };

/** Un platillo cuyo cambio dio 404, por aclarar con la mesa. */
type PorAclarar = { id: string; nombre: string | null };

const YA_NO_PIDEN: (string | undefined)[] = ["cuenta_cerrada", "pagada", "flotante", "retirado"];
const miEstadoEn = (estado: SesionEstado | null) => estado?.miembros?.find((m) => m.id === estado.yo)?.estado;
/** Todavía estoy pidiendo y la mesa no ha mandado ninguna comanda: es cuando «No voy a pedir» quiere decir algo. */
const enPrimeraRonda = (estado: SesionEstado | null) => (estado?.comandas?.length ?? 0) === 0 && !YA_NO_PIDEN.includes(miEstadoEn(estado));

/** Si mi orden está como antes de tocar: esa misma, por confirmar; o ninguna, sin decir que no voy a pedir. */
function sigueSinHacerse({ que, ordenId }: { que: Cierre; ordenId: string | null }, orden: MiOrden | null, primeraRonda: boolean): boolean {
  if (que === "confirmar") return orden?.estado === "armando" && orden.id === ordenId && orden.items.length > 0;
  return primeraRonda && (orden === null || (orden.estado === "armando" && orden.items.length === 0));
}

/** Un «+» o un «−» del menú, desde que se toca hasta que la orden pintada ya lo trae. */
type Toque = { platilloId: string; delta: 1 | -1; centavos: number; hecho: boolean; anulado: boolean };

/** Lo que va en camino desde el menú: se suma a `orden` para el número de la tarjeta y la barra, nunca a sus renglones. */
export interface Adelanto {
  porPlatillo: ReadonlyMap<string, number>;
  piezas: number;
  centavos: number;
}

/** Lo que un toque del menú pide al servidor, decidido cuando le llega su turno. */
type Plan = { tipo: "agregar" } | { tipo: "cambiar"; item: ItemDeOrden } | { tipo: "quitar"; item: ItemDeOrden };

/**
 * Con una cuenta corriendo, la de otra llamada acaba mucho después: menos es la misma, contada con la ida y la vuelta. Lo peor
 * de una sola es el plazo de una petición (`PLAZO_MS`) más los 2 s de la cabecera `Date` (segundos enteros, puesta al día una
 * vez por segundo), con margen. El caso legítimo sigue: un primer toque que nunca llegó y se repite mucho después.
 */
const MARGEN_DE_LA_MISMA_LLAMADA_MS = PLAZO_MS + 5_000;

/** El mismo tope por renglón que el servidor. */
const MAX_POR_RENGLON = 99;

export interface PropsUseOrden {
  sesionId: string | null;
  /** El estado que entrega el canal (`useEntrada`): nunca se sondea aparte. */
  estado: SesionEstado | null;
  /** El reloj del servidor menos el del teléfono al leer `estado`: con él se cuenta la llamada de la mesa (AC-50.15). */
  desfaseMs?: number | null;
  servicio: ServicioOrden;
  almacen?: AlmacenOrden;
  /** El servidor dijo 410: la mesa se cerró. */
  alCerrarse?: () => void;
  /** El servidor dijo 403 `FUERA_DE_LA_MESA`: el personal ya no lo tiene en la mesa (retirado o flotante). */
  alSalirDeLaMesa?: () => void;
  /** La mesa ya no vale (cerrada o inexistente, por el canal o por una acción): se borra la copia local. */
  mesaCerrada?: boolean;
  /** Las escrituras de la orden, que `useEntrada` mira para no pintar una lectura vieja. Sin mesa, no hace falta. */
  escrituras?: Escrituras;
  /**
   * Pide la mesa otra vez y dice qué trajo: un 404 al quitar dice que lo que se ve ya es viejo (T-4.140), y un 200 a una clave
   * en duda no dice cómo está la orden ahora (T-4.142). Sin mesa, no hace falta.
   */
  releer?: () => Promise<Relectura>;
  /** Algo que se tocó no llegó a salir: la pantalla pasó a otra mesa con ello en la cola (AC-34.7). */
  alQuedarSinSalir?: (espera: EnEspera) => void;
}

/** Si lo que el servidor enseña de mi orden trae el cambio que se intentó (T-4.69). `null`: no tengo orden. */
type YaQuedo = (ahora: MiOrden | null) => boolean;

/** Cuántas veces seguidas guarda «Confirmar» lo que se sigue escribiendo, antes de decir que no pudo. */
const MAX_VUELTAS = 3;

const piezasDe = (o: MiOrden | null, platilloId: string): number =>
  (o?.items ?? []).reduce((t, i) => (i.platillo_id === platilloId ? t + i.cantidad : t), 0);
// Sin los caracteres invisibles (`Cf`) que el servidor quita al guardar: comparar con ellos daría por perdido lo guardado.
const comparable = (nota: string | null | undefined): string => (nota ?? "").replace(/\p{Cf}/gu, "").replace(/\s+/g, " ").trim();
const mismaNota = (a: string | null | undefined, b: string | null | undefined): boolean => comparable(a) === comparable(b);

const centavos = (pesos: number) => Math.round(pesos * 100);
const sinItem = (o: MiOrden | null, itemId: string): MiOrden | null => o && recalcular(o, o.items.filter((i) => i.id !== itemId));

/** Recalcula en el teléfono para que el subtotal se mueva al instante (AC-10.2); el servidor tiene la última palabra. */
export function recalcular(orden: MiOrden, items: ItemDeOrden[]): MiOrden {
  const conSubtotal = items.map((i) => ({
    ...i,
    subtotal: (centavos(i.precio_unitario) * i.cantidad) / 100,
  }));
  return {
    ...orden,
    items: conSubtotal,
    subtotal: conSubtotal.reduce((t, i) => t + centavos(i.subtotal), 0) / 100,
  };
}

function preciosCambiados(antes: MiOrden | null, ahora: MiOrden | null) {
  if (!antes || !ahora) return [];
  const previos = new Map(antes.items.map((i) => [i.id, i]));
  return ahora.items.flatMap((i) => {
    const p = previos.get(i.id);
    return p && p.precio_unitario !== i.precio_unitario
      ? [
          {
            nombre: i.nombre,
            antes: p.precio_unitario,
            ahora: i.precio_unitario,
          },
        ]
      : [];
  });
}

/**
 * La orden del comensal. La verdad está en el servidor: llega con el estado de la mesa (`mi_orden`, por el canal) y
 * con la respuesta de cada acción. La copia en `localStorage` sólo cubre recargar o perder la red (AC-10.3), por sesión.
 */
export function useOrden({
  sesionId,
  estado,
  desfaseMs,
  servicio,
  almacen = almacenOrdenLocal,
  alCerrarse,
  alSalirDeLaMesa,
  mesaCerrada = false,
  escrituras,
  releer,
  alQuedarSinSalir,
}: PropsUseOrden) {
  const [orden, setOrden] = useState<MiOrden | null>(() =>
    sesionId ? almacen.leer(sesionId) : null,
  );
  const [aviso, setAviso] = useState<AvisoOrden | null>(null);
  /**
   * Lo que falta por saber, o por repetir, de mi último «Confirmar» o «No voy a pedir». Aparte de `aviso`: el de otra acción se
   * enseña encima, pero no lo contesta ni lo borra.
   */
  const [porConfirmar, setPorConfirmar] = useState<PorConfirmar | null>(null);
  const porConfirmarRef = useRef(porConfirmar);
  const decirPorConfirmar = useCallback((a: PorConfirmar | null) => {
    porConfirmarRef.current = a;
    setPorConfirmar(a);
  }, []);
  /** Cuántas veces se quitó sola una duda: lo de abajo sube y otro botón ocupa el lugar del que se iba a tocar. */
  const [dudasResueltas, setDudasResueltas] = useState(0);
  const [ocupado, setOcupado] = useState(false);
  /** T-4.97: lo escrito en las notas y aún sin guardar. Aquí, y no en la fila, para que cerrar la hoja no lo pierda. */
  const [notas, setNotas] = useState<NotasEscritas>(() => (sesionId ? almacen.leerNotas(sesionId) : {}));
  /** La verdad de `notas` al momento: se lee entre una respuesta y el siguiente pintado. */
  const notasRef = useRef(notas);
  /** El guardado de nota que va en camino por cada ítem: quien pida lo mismo lo espera, no manda otro. */
  const notasEnCamino = useRef(new Map<string, { texto: string; turno: Promise<boolean> }>());
  /**
   * La última nota que se mandó de cada ítem desde que empezó el «Confirmar» en curso, saliera del campo o del botón: esa
   * misma no se repite (el servidor puede guardarla distinta); volver a un texto de antes sí se manda.
   */
  const ultima = useRef(new Map<string, string>());
  /** Ítems cuyo último guardado de nota falló sin respuesta: pudo quedar o no, así que «Confirmar» manda lo que se ve. */
  const notasEnDuda = useRef(new Set<string>());
  /** Los ítems cuya nota escrita se tiró sin haber llegado, porque la orden dejó de armarse; salen si después se guarda. */
  const [notasPerdidas, setNotasPerdidas] = useState<{ id: string; nombre: string }[]>([]);
  /**
   * Algo que congela la orden va en camino (confirmar, o «Confirmarlos y cerrar mi cuenta»): lo que se cambiara ya no
   * llegaría, así que no se deja escribir ni tocar «+», «−» o «Quitar».
   */
  const congeladaRef = useRef(0);
  const [congelada, setCongelada] = useState(0);
  const congelar = useCallback(() => {
    congeladaRef.current += 1;
    setCongelada((n) => n + 1);
    return () => {
      congeladaRef.current -= 1;
      setCongelada((n) => n - 1);
    };
  }, []);
  /** Lo que va en la cola y cambia la orden (todo menos confirmar), para que «Confirmar» lo espere. */
  const cambiosEnVuelo = useRef(0);
  const fallosDeCambio = useRef(0);
  const ultimoCambio = useRef<Promise<unknown>>(Promise.resolve());
  const miEstadoRef = useRef<string | undefined>(undefined);
  miEstadoRef.current = miEstadoEn(estado);
  const dejarNotas = useCallback((n: NotasEscritas) => {
    notasRef.current = n;
    setNotas(n);
  }, []);
  /**
   * T-4.57: los ítems de lo último que se armaba, y cuántos «agregar» chocaron con la cuenta cerrada desde la última
   * acción que salió bien. Si el personal la cierra, lo que no salga en la cuenta no se pidió. Que la orden desaparezca (`null`) no los borra: es lo que pasa
   * justo entonces.
   */
  const [porPedir, setPorPedir] = useState<string[]>([]);
  const [perdidos, setPerdidos] = useState(0);
  const anotarPorPedir = useCallback((o: MiOrden | null) => {
    if (o) setPorPedir(o.estado === 'armando' ? o.items.map((i) => i.id) : []);
  }, []);
  const olvidarPorPedir = useCallback(() => {
    setPorPedir([]);
    setPerdidos(0);
  }, []);
  /** Por qué no salió la última llamada al mesero, para quien la hizo fuera de la orden (la hoja de la cuenta). */
  const [falloDeLlamada, setFalloDeLlamada] = useState<FalloDeLlamada | null>(null);
  /** El aviso que puso una llamada que no salió: la campana lo dice donde se llamó, así que la barra del menú no lo repite. */
  const [avisoDeLlamada, setAvisoDeLlamada] = useState<AvisoOrden | null>(null);
  /** Hasta cuándo otro toque es la misma llamada, si no se supo si le llegó: después, «no le llega dos veces» sería falso. */
  const [dudaDeLlamadaHasta, setDudaDeLlamadaHasta] = useState<number | null>(null);
  /** Hay una confirmación o un deshacer en vuelo (B3: guardar una nota no deshabilita «Confirmar»). */
  const [enCierre, setEnCierre] = useState(0);
  // C5: el enfriamiento de la llamada sobrevive a recargar (el servidor sigue limitando); `sessionStorage`, por sesión.
  const claveLlamadaGuardada = sesionId ? `carta:llamada:v1:${sesionId}` : null;
  const [llamadaHasta, setLlamadaHastaCrudo] = useState<number | null>(null);
  // La sesión llega con la entrada (no al montar): al conocerla se recupera el enfriamiento que quedara guardado.
  useEffect(() => {
    try {
      const v = claveLlamadaGuardada ? Number(sessionStorage.getItem(claveLlamadaGuardada)) : 0;
      setLlamadaHastaCrudo(v > Date.now() ? v : null);
    } catch {
      setLlamadaHastaCrudo(null);
    }
  }, [claveLlamadaGuardada]);
  const guardarLlamada = useCallback(
    (hasta: number | null) => {
      try {
        if (claveLlamadaGuardada) {
          if (hasta === null) sessionStorage.removeItem(claveLlamadaGuardada);
          else sessionStorage.setItem(claveLlamadaGuardada, String(hasta));
        }
      } catch {
        // Sin almacenamiento: la cuenta atrás sólo vive en memoria.
      }
    },
    [claveLlamadaGuardada],
  );
  const setLlamadaHasta = useCallback(
    (hasta: number | null) => {
      setLlamadaHastaCrudo(hasta);
      guardarLlamada(hasta);
    },
    [guardarLlamada],
  );
  /** La cuenta es una sola, del toque propio o de la mesa: corriendo, sólo la alarga una que acabe claramente después. */
  const alargarLlamada = useCallback(
    (hasta: number) =>
      setLlamadaHastaCrudo((antes) => {
        const queda = antes !== null && antes > Date.now() && hasta <= antes + MARGEN_DE_LA_MISMA_LLAMADA_MS ? antes : hasta;
        guardarLlamada(queda);
        return queda;
      }),
    [guardarLlamada],
  );
  // La llamada de la mesa (AC-50.15). `undefined`: todavía no se ha leído la mesa.
  const llamadaEn = estado && estado.id === sesionId ? (estado.llamada_en ?? null) : undefined;
  const llamadaALaVista = useRef(llamadaEn);
  llamadaALaVista.current = llamadaEn;
  const llamadaContada = useRef<string | null>(null);
  /** La que se veía al tocar «Llamar al mesero»: otra distinta dice que quedó. */
  const llamadaAlTocar = useRef<string | null | undefined>(undefined);
  // Después de recuperar la guardada. Una vez por llamada: rehacerla en cada lectura haría brincar la cifra un segundo.
  useEffect(() => {
    if (!llamadaEn || llamadaContada.current === llamadaEn || desfaseMs == null) return;
    llamadaContada.current = llamadaEn;
    const falta = faltaDeLaLlamada(llamadaEn, desfaseMs);
    if (falta > 0) alargarLlamada(Date.now() + falta);
  }, [llamadaEn, desfaseMs, alargarLlamada]);
  /** Cuántos 404 esperan a que la mesa los aclare: mientras, nadie pone otro aviso en su lugar. */
  const aclarando = useRef(0);
  /** Lo que esta persona quiso quitar: si se va con una nota a medio escribir, no hay nada que decirle. */
  const quitados = useRef(new Set<string>());
  const enVuelo = useRef(0);
  /** De lo que va en la cola, cuánto es del menú: ésas no pintan nada por adelantado en `orden`. */
  const menuEnVuelo = useRef(0);
  const toquesRef = useRef<Toque[]>([]);
  const [toques, setToques] = useState<Toque[]>([]);
  const dejarToques = useCallback((t: Toque[]) => {
    toquesRef.current = t;
    setToques(t);
  }, []);
  /** Lo ya contestado deja de ir adelantado en el mismo pintado en que `orden` lo trae. */
  const soltarHechos = useCallback(() => {
    if (toquesRef.current.some((t) => t.hecho)) dejarToques(toquesRef.current.filter((t) => !t.hecho));
  }, [dejarToques]);
  const ordenRef = useRef(orden);
  ordenRef.current = orden;
  /** Puesto sólo mientras se ve un «inténtalo de nuevo» por una acción que quizá sí llegó (T-4.69). */
  const porComprobar = useRef<YaQuedo | null>(null);
  /** Un cambio en duda que la relectura tiene que confirmar: cómo queda la orden si se hizo, y en qué orden era (AC-50.5). */
  const dejado = useRef<{ quedo: YaQuedo; orden: string | undefined } | null>(null);
  /** Lo último que confirmó el servidor: a eso se vuelve si una acción falla (nunca al optimista de otra). */
  const servidorRef = useRef<MiOrden | null>(orden);
  /** Las acciones sobre la orden salen una tras otra: la respuesta más lenta no pisa a la más nueva. */
  const cola = useRef<Promise<unknown>>(Promise.resolve());
  const ultimaSesion = useRef<string | null>(sesionId);
  if (sesionId) ultimaSesion.current = sesionId;
  const clavesDeAgregar = useRef(crearClavesDeAgregar());
  const intento = useRef<Intento | null>(null);
  /** Ya se sabe qué pasó, o la orden cambió: el siguiente toque es otro intento. */
  const soltarIntento = useCallback(() => {
    intento.current = null;
    if (porConfirmarRef.current === null) return;
    decirPorConfirmar(null);
    setDudasResueltas((n) => n + 1);
  }, [decirPorConfirmar]);
  /** El servidor dijo 409 `RONDA_YA_ENVIADA`: la mesa ya mandó una comanda y «No voy a pedir» ya no va. */
  const [rondaYaEnviada, setRondaYaEnviada] = useState(false);
  const claveLlamada = useRef<ClaveDeLlamada | null>(null);
  const alCerrarseRef = useRef(alCerrarse);
  alCerrarseRef.current = alCerrarse;
  /**
   * La orden ya no es de esta persona (403 `FUERA_DE_LA_MESA` o 410): se enciende con el primero de los dos y se apaga sólo
   * con una sesión nueva. Encendida, las acciones encoladas no salen, nada se vuelve a pintar ni a guardar en el teléfono y
   * no se llama a otro callback (el primero en llegar gana).
   */
  const terminada = useRef(false);
  /** La pantalla se montó otra vez con otra mesa: lo que se tocó y esperaba turno ya no sale, y hay que decirlo (AC-34.7). */
  const seFue = useRef(false);
  const alQuedarSinSalirRef = useRef(alQuedarSinSalir);
  alQuedarSinSalirRef.current = alQuedarSinSalir;
  const alSalirDeLaMesaRef = useRef(alSalirDeLaMesa);
  alSalirDeLaMesaRef.current = alSalirDeLaMesa;

  // Lo guardado de otras mesas se borra cuando el servidor ya contestó por ésta: una pestaña vieja se pinta con la suya antes de
  // saberlo, y se llevaría la orden y las notas sin mandar de la mesa buena (T-4.145).
  const yaContesto = estado !== null && estado.id === sesionId;
  useEffect(() => {
    if (yaContesto && sesionId) almacen.purgarOtras(sesionId);
  }, [yaContesto, sesionId, almacen]);

  // Otra sesión: lo guardado de la anterior no se carga.
  // Antes de pintar: un pintado sin lo guardado deja la barra sin lo armado, y quien toque «Unirme» ahí se une sin ello.
  useLayoutEffect(() => {
    if (!sesionId) return;
    const guardada = almacen.leer(sesionId);
    servidorRef.current = guardada;
    clavesDeAgregar.current = crearClavesDeAgregar();
    clavesDeAgregar.current.ver(guardada);
    setOrden(guardada);
    dejarNotas(almacen.leerNotas(sesionId));
    setPorPedir([]);
    anotarPorPedir(guardada);
    setPerdidos(0);
    setFalloDeLlamada(null);
    setDudaDeLlamadaHasta(null);
    setAviso(null);
    setRondaYaEnviada(false);
    setNotasPerdidas([]);
    notasEnDuda.current.clear();
    dejarToques([]);
    terminada.current = false;
    intento.current = null;
    decirPorConfirmar(null);
    claveLlamada.current = null;
    llamadaContada.current = null;
    llamadaAlTocar.current = undefined;
  }, [sesionId, almacen, anotarPorPedir, dejarNotas, decirPorConfirmar, dejarToques]);

  // La pantalla se fue (T-4.145: `/m/mesa` se monta otra vez al pasar de mesa): lo que quedó en la cola era de su orden y la
  // cookie puede ser ya de otra. El efecto de arriba la enciende de nuevo si React la vuelve a montar (StrictMode).
  useEffect(() => {
    seFue.current = false;
    return () => {
      terminada.current = true;
      seFue.current = true;
    };
  }, []);

  // La mesa se cerró (por el canal o por una acción): la copia local, con notas libres, no se queda en el teléfono.
  useEffect(() => {
    if (!mesaCerrada || !ultimaSesion.current) return;
    // El aviso del canal (o la lectura) ya dijo que no es de esta persona: lo en vuelo y lo encolado no la reviven.
    terminada.current = true;
    almacen.borrar(ultimaSesion.current);
    servidorRef.current = null;
    setOrden(null);
    dejarNotas({});
    dejarToques([]);
  }, [mesaCerrada, almacen, dejarNotas, dejarToques]);

  /**
   * La orden deja de armarse (confirmada, o ya sin orden porque la ronda salió) y lo escrito que no llegó se va con ella:
   * se dice, con el nombre de cada platillo. No con mi cuenta cerrada o pagada, que descarta lo no confirmado a sabiendas.
   */
  const anotarNotasPerdidas = useCallback((nueva: MiOrden | null) => {
    const previa = servidorRef.current;
    if (previa?.estado !== "armando" || (nueva?.estado === "armando" && nueva.id === previa.id)) return;
    const enDuda = new Set(notasEnDuda.current);
    notasEnDuda.current.clear();
    if (miEstadoRef.current === "cuenta_cerrada" || miEstadoRef.current === "pagada") return;
    // Las de un platillo que la persona ya quitó de la pantalla no cuentan.
    const aLaVista = new Set(ordenRef.current?.items.map((i) => i.id));
    const perdidas = previa.items.filter((i) => {
      if (!aLaVista.has(i.id) || (notasRef.current[i.id] === undefined && !enDuda.has(i.id))) return false;
      const quedo = nueva?.items.find((n) => n.id === i.id) ?? i;
      return !mismaNota(notaParaEnviar(notaALaVista(i, notasRef.current)), quedo.notas);
    });
    if (perdidas.length > 0)
      setNotasPerdidas((antes) => [...antes.filter((p) => !perdidas.some((i) => i.id === p.id)), ...perdidas.map((i) => ({ id: i.id, nombre: i.nombre }))]);
  }, []);

  /** Platillos que ya no están en mi orden: se suman a los que se estuvieran diciendo, y una nota perdida no se deja de decir. */
  const decirQueNoEstan = useCallback((cuales: { id: string; nombre: string }[], conNota: boolean) => {
    if (cuales.length === 0) return;
    setAviso((a) => {
      const ya = a?.tipo === "ya_no_esta" ? a : null;
      const nuevos = cuales.filter((c) => !ya?.renglones.some((r) => r.id === c.id));
      return { tipo: "ya_no_esta", renglones: [...(ya?.renglones ?? []), ...nuevos], conNota: conNota || ya?.conNota === true };
    });
  }, []);

  /**
   * Los que se quitaron en otra pestaña con algo escrito en su nota, que se va con ellos (AC-10.6). Se mira cada vez que cambia
   * lo que confirmó el servidor, antes de cambiarlo: lo trae el canal o la respuesta de cualquier otra acción. Si la orden dejó
   * de armarse lo dice `anotarNotasPerdidas`.
   */
  const seFueronConNota = useCallback((nueva: MiOrden | null) => {
    const previa = servidorRef.current;
    if (!previa || nueva?.estado !== "armando" || nueva.id !== previa.id) return [];
    return previa.items
      .filter((i) => !nueva.items.some((n) => n.id === i.id) && !quitados.current.has(i.id) && notaParaEnviar(notasRef.current[i.id] ?? "") !== "")
      .map((i) => ({ id: i.id, nombre: i.nombre }));
  }, []);

  /** Hay un cambio en duda que ninguna lectura ha resuelto: antes de confirmar se lee la mesa. */
  const sinLeer = useRef(false);
  /** Tras pintarse otra orden que la que se veía, un toque pegado al cambio no la confirma. */
  const confirmarDesde = useRef(0);

  const poner = useCallback(
    (nueva: MiOrden | null) => {
      if (terminada.current) return;
      // Lo que aclare la duda (una lectura, la respuesta de otra acción) puede cambiar lo que se ve bajo el dedo.
      if (sinLeer.current && huellaDeOrden(ordenRef.current, notasRef.current) !== huellaDeOrden(nueva, notasRef.current))
        confirmarDesde.current = performance.now() + ESPERA_TRAS_PINTAR_OTRA_MS;
      anotarNotasPerdidas(nueva);
      servidorRef.current = nueva;
      clavesDeAgregar.current.ver(nueva);
      ordenRef.current = nueva; // lo que se compare antes del siguiente pintado es con esto
      setOrden(nueva);
      soltarHechos();
      anotarPorPedir(nueva);
      // Lo escrito se va con su platillo, con la orden confirmada o cuando el servidor ya lo tiene tal cual.
      const siguen: NotasEscritas = {};
      for (const i of nueva?.estado === "armando" ? nueva.items : []) {
        const escrita = notasRef.current[i.id];
        if (escrita !== undefined && escrita !== (i.notas ?? "")) siguen[i.id] = escrita;
      }
      dejarNotas(siguen);
      if (!sesionId) return;
      if (nueva && nueva.estado === "armando" && nueva.items.length > 0)
        almacen.guardar(sesionId, nueva, siguen);
      else almacen.borrar(sesionId);
    },
    [sesionId, almacen, anotarPorPedir, dejarNotas, anotarNotasPerdidas, soltarHechos],
  );

  /** Guarda lo escrito junto a la copia de la orden, si la hay (una orden que se arma). */
  const guardarCopiaDeNotas = useCallback(
    (escritas: NotasEscritas) => {
      const o = servidorRef.current;
      if (sesionId && !terminada.current && o?.estado === "armando" && o.items.length > 0) almacen.guardar(sesionId, o, escritas);
    },
    [sesionId, almacen],
  );

  /** Lo que la persona escribe en la nota de un ítem, entero: no se corta aunque no quepa. */
  const escribirNota = useCallback(
    (itemId: string, texto: string) => {
      if (terminada.current || congeladaRef.current > 0) return;
      quitados.current.delete(itemId); // la quiso quitar, no se quitó y ahora escribe en ella
      texto = limpiarNota(texto);
      const { [itemId]: _antes, ...demas } = notasRef.current;
      const guardada = servidorRef.current?.items.find((i) => i.id === itemId)?.notas ?? "";
      // Con otra nota en camino, o sin saber si la última quedó, volver a lo que el teléfono cree guardado es algo por guardar.
      const nadaQueGuardar = texto === guardada && !notasEnCamino.current.has(itemId) && !notasEnDuda.current.has(itemId);
      const siguen = nadaQueGuardar ? demas : { ...demas, [itemId]: texto };
      dejarNotas(siguen);
      guardarCopiaDeNotas(siguen);
    },
    [dejarNotas, guardarCopiaDeNotas],
  );

  // Lo que dice el canal. Con una acción en vuelo se espera su respuesta, que es más nueva.
  // `mi_orden` ausente (`undefined`: el servidor aún no la llena) no toca nada; `null` es «no tengo orden» y sí la borra.
  // Una lectura que salió antes de que terminara una escritura propia ya no llega aquí: `useEntrada` la tira (`escrituras`).
  const deLaMesa = estado?.mi_orden ?? null;
  const huellaMesa = estado && estado.mi_orden !== undefined ? JSON.stringify(estado.mi_orden) : null;
  /** Lo último que dijo el canal mientras había una acción en vuelo: se aplica cuando la última termina. */
  const canalPendiente = useRef<{ orden: MiOrden | null } | null>(null);
  const aplicarCanal = useCallback(
    (nueva: MiOrden | null) => {
      if (terminada.current) return;
      const cambios = preciosCambiados(ordenRef.current, nueva);
      const seFueron = seFueronConNota(nueva);
      const antes = servidorRef.current;
      const otra = nueva?.id !== antes?.id || nueva?.estado !== antes?.estado;
      poner(nueva);
      // Con un cambio en duda, una lectura que aún no lo trae puede ser de antes: lo juzga la repetida (`volverALeer`).
      const esperado = dejado.current;
      const yaEsta = esperado?.quedo(nueva) === true;
      if (yaEsta) dejado.current = null;
      setAviso((a) => {
        if ((a?.tipo === "sin_conexion" || a?.tipo === "sin_saber_numero") && a.seQuitaAlLeer && (!esperado || yaEsta)) return null;
        // «Ya no se puede cambiar» deja de ser verdad cuando se puede pedir otra vez: ronda nueva o «Deshacer».
        return a?.tipo === "bloqueada" && otra && nueva?.estado !== "confirmada" ? null : a;
      });
      // El servidor enseña que lo que se dio por fallido sí quedó: el aviso ya no es verdad (T-4.69).
      if (porComprobar.current?.(nueva)) {
        porComprobar.current = null;
        setAviso((a) => (a?.tipo === "sin_conexion" || a?.tipo === "generico" || a?.tipo === "sin_saber_numero" ? null : a));
      }
      if (cambios.length > 0) setAviso({ tipo: "precio", cambios, confirmada: nueva?.estado === "confirmada" });
      decirQueNoEstan(seFueron, true);
    },
    [poner, seFueronConNota, decirQueNoEstan],
  );
  // B1: con una acción en vuelo el aviso no se descarta (no vuelve a llegar hasta el siguiente cambio de la mesa): se
  // guarda y se aplica cuando la última acción termina. El canal gana a la respuesta: un aviso se emite después de un
  // `commit` y su lectura es posterior a él, así que como mínimo es tan nuevo como la escritura que acaba de responder.
  const recibir = useCallback(
    (nueva: MiOrden | null) => {
      if (enVuelo.current > 0) canalPendiente.current = { orden: nueva };
      else aplicarCanal(nueva);
    },
    [aplicarCanal],
  );
  useEffect(() => {
    if (huellaMesa !== null) recibir(deLaMesa);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `huellaMesa` es la huella de `deLaMesa`
  }, [huellaMesa]);

  /**
   * Lo que la mesa dice de una acción que el servidor ya contestó, con mi orden pintada; `null`, no se pudo leer. Se pinta
   * aunque sea la misma que la mesa dio la última vez: el efecto de arriba no la repetiría.
   *
   * Si la mesa está como si nada hubiera pasado (`sinCambio`), se lee otra vez a los 300 ms: la primera pudo salir de una copia
   * de hace menos de 0.25 s, de antes de la acción (`PUERTA_VERSION_S`; es la cuenta con la que el canal repite las suyas).
   */
  const leerMiOrden = useCallback(
    async (sinCambio: (leida: SesionEstado) => boolean): Promise<SesionEstado | null> => {
      for (let repetida = false; ; repetida = true) {
        const leida = (await releer?.())?.estado;
        if (leida?.mi_orden === undefined || terminada.current) return null;
        recibir(leida.mi_orden);
        if (repetida || !sinCambio(leida)) return leida;
        await new Promise((r) => setTimeout(r, REPETIR_LECTURA_MS));
      }
    },
    [releer, recibir],
  );

  /**
   * Tras una acción que no se sabe si quedó, lo que se ve puede no ser lo del servidor, y la mesa puede no decirlo nunca: un
   * cambio que anula al anterior (−1 y +1) la deja como la última vez que se aplicó, o contesta 304 (T-4.149). Se lee sin
   * versión, también si falla, hasta que conteste; y se pinta sea o no la de antes. Con `conDuda` (ya queda dicho que no se sabe,
   * «Confirmar» y «No voy a pedir») la primera espera: la línea suele resolverlo antes.
   */
  const porLeer = useRef<Sondeo | null>(null);
  const relecturas = useRef(0);
  /** La lectura ya es de fiar y el cambio no está: se dice. Si después aparece, el aviso se quita solo (`porComprobar`). */
  const juzgar = useCallback((leida: MiOrden | null) => {
    const esperado = dejado.current;
    if (!esperado) return;
    dejado.current = null;
    // Si la orden ya es otra (salió la ronda), no se sabe qué fue del cambio: la pantalla dice lo que hay.
    // Sin orden de antes (el primer toque de la ronda) no hay «otra»: si no se creó, el cambio no quedó.
    const otra = esperado.orden !== undefined && leida?.id !== esperado.orden;
    if (!otra) porComprobar.current = esperado.quedo;
    setAviso((a) => ((a?.tipo === "sin_conexion" || a?.tipo === "sin_saber_numero") && a.seQuitaAlLeer ? (otra ? null : { tipo: "generico" }) : a));
  }, []);
  const volverALeer = useCallback((conDuda: boolean, pedidoS: number | null) => {
    if (!releer || terminada.current) return;
    if (!conDuda) sinLeer.current = true;
    porLeer.current?.detener();
    const sesion = ultimaSesion.current;
    const turno = ++relecturas.current; // la de antes puede seguir en camino: no juzga ni cierra la duda de ahora
    porLeer.current = iniciarSondeo({
      azar: AZAR_DEL_REINTENTO_SOLO,
      retryAfterComoMinimo: true,
      primeraLecturaTrasCada: conDuda || pedidoS !== null,
      pedidoAlEmpezarS: pedidoS,
      leer: async () => {
        // Dos veces: la primera puede salir de una copia de hasta 0.25 s, de antes de la acción (`PUERTA_VERSION_S`).
        for (let repetida = false; ; repetida = true) {
          const { estado, reintentarEnS } = await releer();
          if (turno !== relecturas.current) return { tipo: "detenida" };
          if (terminada.current || sesion !== ultimaSesion.current) break;
          if (!estado) return { tipo: "fallo", reintentarEnS };
          if (estado.mi_orden === undefined) break;
          recibir(estado.mi_orden);
          if (repetida) {
            juzgar(estado.mi_orden);
            break;
          }
          await new Promise((r) => setTimeout(r, REPETIR_LECTURA_MS));
        }
        sinLeer.current = false;
        return { tipo: "detenida" };
      },
    });
  }, [releer, recibir, juzgar]);
  useEffect(() => () => porLeer.current?.detener(), []);

  const fallar = useCallback(
    (error: unknown, { sobrePlatillo = false, llamada = false }: { sobrePlatillo?: boolean; llamada?: boolean } = {}) => {
      const clase = claseDeError(error);
      porComprobar.current = null; // el aviso que venga es de este fallo, no de uno anterior
      if ((clase === "cerrada" || clase === "fuera_de_la_mesa") && terminada.current) return;
      // El pase ya es de otra mesa (AC-34.7): lo dice y lo resuelve la entrada. Lo encolado era de ésta y no sale.
      if (clase === "mesa_cambiada") {
        terminada.current = true;
        dejarToques([]);
        return;
      }
      if (clase === "cerrada") {
        terminada.current = true;
        if (sesionId) almacen.borrar(sesionId);
        dejarNotas({});
        dejarToques([]);
        setOrden(null);
        alCerrarseRef.current?.();
        return;
      }
      const codigo = error instanceof ErrorApi ? error.codigo : "";
      const decir = (a: AvisoOrden) => {
        setAviso(a);
        if (llamada) setAvisoDeLlamada(a);
      };
      // Retirado o flotante: no es una credencial vencida ni un aviso; la pantalla «ya no estás en la mesa» se encarga.
      if (clase === "fuera_de_la_mesa") {
        terminada.current = true;
        if (sesionId) almacen.borrar(sesionId);
        dejarNotas({});
        dejarToques([]);
        servidorRef.current = null;
        setOrden(null);
        alSalirDeLaMesaRef.current?.();
        return;
      }
      // La mesa ya mandó su primera comanda: «No voy a pedir» desaparece, sin mostrarlo como error (AC-11.5).
      if (codigo === "RONDA_YA_ENVIADA") {
        setRondaYaEnviada(true);
        setAviso(null);
        return;
      }
      // La orden ya salió en una comanda (se perdió la respuesta de confirmar y se reintentó): no es un error. Se
      // borra la copia local y el canal pinta el estado de la ronda.
      if (codigo === "SESION_YA_ENVIADA") {
        anotarNotasPerdidas(null);
        if (sesionId) almacen.borrar(sesionId);
        dejarNotas({});
        servidorRef.current = null;
        setOrden(null);
        setAviso(null);
        return;
      }
      // Sólo confirmar trae cuáles son (`detalles.item_ids`); el nombre sale de la orden que tiene el teléfono.
      const fuera = codigo === "PLATILLO_NO_DISPONIBLE" && error instanceof ErrorApi ? error.detalles.item_ids : undefined;
      if (Array.isArray(fuera)) {
        const renglones = (servidorRef.current?.items ?? []).filter((i) => fuera.includes(i.id)).map((i) => ({ id: i.id, nombre: i.nombre }));
        decir({ tipo: "fuera_del_menu", renglones });
      } else if (llamada && pudoQuedar(error)) decir({ tipo: "sin_saber", que: "llamar", sinRed: clase === "sin_conexion", ordenId: null });
      else if (clase === "sin_conexion") decir({ tipo: "sin_conexion" });
      else if (clase === "limite") decir({ tipo: "limite" });
      else if (clase === "credencial") decir({ tipo: "credencial" });
      else if (clase === "tope_de_piezas") decir({ tipo: "tope_de_piezas" });
      else if (codigo === "ORDEN_CON_PLATILLOS") decir({ tipo: "con_platillos" });
      else if (codigo === "ORDEN_BLOQUEADA") decir({ tipo: "bloqueada" });
      else if (codigo === "CUENTA_CERRADA")
        decir({ tipo: "cuenta_cerrada" });
      // «Ya no está disponible» vale sólo para acciones sobre un platillo o un ítem; un 404 de confirmar, deshacer o
      // llamar al mesero es otra cosa (p. ej. una ruta que aún no existe) y da el aviso genérico.
      else if (
        sobrePlatillo &&
        (codigo === "PLATILLO_NO_DISPONIBLE" ||
          (error instanceof ErrorApi && error.estado === 404))
      )
        decir({ tipo: "no_disponible" });
      else decir({ tipo: "generico" });
    },
    [sesionId, almacen, dejarNotas, anotarNotasPerdidas, dejarToques],
  );

  /**
   * Una acción sobre la orden: `optimista` se pinta al instante. Las acciones se encolan; sólo la última en responder
   * pinta la respuesta, y un fallo vuelve a lo último que confirmó el servidor. `reinicia` suelta el intento de confirmar
   * (cualquier cambio de la orden lo vuelve otra confirmación). `espera` dice qué es, por si no llega a salir. Con `seComprueba` la respuesta no se pinta: lo dirá la mesa.
   */
  const accion = useCallback(
    (espera: EnEspera, llamar: () => Promise<MiOrden | null>, optimista?: MiOrden, { reinicia = true, alFallar, sobrePlatillo = false, confirmando = false, quedo, alTocar, seComprueba, delMenu = false, omitir, alQuedar }: { reinicia?: boolean; /** `true`: ya se encarga de decirlo. */ alFallar?: (error: unknown) => boolean | void; sobrePlatillo?: boolean; confirmando?: boolean; quedo?: (antes: MiOrden | null) => YaQuedo; alTocar?: MiOrden; seComprueba?: () => boolean; delMenu?: boolean; /** Al llegar su turno: `true`, no hay nada que pedir. */ omitir?: () => boolean; /** Salió bien y aún no se pinta. */ alQuedar?: () => void } = {}): Promise<boolean> => {
      // Con otra en cola, lo que enseñe una lectura puede ser de la otra: no prueba que ésta quedara (T-4.69).
      const sola = enVuelo.current === 0;
      const sesion = ultimaSesion.current;
      const sinSalir = alQuedarSinSalirRef.current; // el de la mesa en que se tocó
      enVuelo.current += 1;
      if (delMenu) menuEnVuelo.current += 1;
      if (!confirmando) cambiosEnVuelo.current += 1;
      const terminar = escrituras?.empezar();
      setOcupado(true);
      porComprobar.current = null;
      dejado.current = null;
      // Los agotados que nombró confirmar siguen a la vista mientras se quitan uno por uno (T-4.69).
      setAviso((a) => (a?.tipo === "fuera_del_menu" && a.renglones.length > 0 && !confirmando ? a : null));
      if (optimista) setOrden(optimista);
      const turno = cola.current.then(async () => {
        const comprobar = quedo?.(servidorRef.current);
        let salio = false;
        let enDuda = false;
        let pedidoS: number | null = null;
        try {
          if (terminada.current) {
            if (seFue.current) sinSalir?.(espera);
            return false; // ya no es de esta persona: nada sale al servidor
          }
          if (omitir?.()) {
            if (enVuelo.current === 1) {
              setOrden(servidorRef.current);
              soltarHechos();
            }
            return false;
          }
          const nueva = await llamar();
          if (terminada.current || sesion !== ultimaSesion.current) return false; // se enteró mientras esperaba: ni se pinta ni se guarda
          if (seComprueba?.()) return true;
          if (reinicia) soltarIntento();
          const cambios = preciosCambiados(alTocar ?? servidorRef.current, nueva);
          anotarNotasPerdidas(nueva); // antes de cambiar `servidorRef`: se compara con lo que había
          const seFueron = seFueronConNota(nueva);
          servidorRef.current = nueva;
          dejado.current = null;
          setAviso((a) => ((a?.tipo === "sin_conexion" || a?.tipo === "sin_saber_numero") && a.seQuitaAlLeer ? null : a));
          clavesDeAgregar.current.ver(nueva);
          anotarPorPedir(nueva);
          setPerdidos(0); // pedir volvió a salir: lo que chocó antes ya no es de un cierre que venga
          alQuedar?.();
          // Detrás sólo hay toques del menú, que no pintaron nada por adelantado: se pinta cada respuesta.
          if (enVuelo.current === 1 || enVuelo.current === menuEnVuelo.current) {
            poner(nueva);
            sinLeer.current = false; // la respuesta trae la orden entera
            if (cambios.length > 0) setAviso({ tipo: 'precio', cambios, confirmada: confirmando });
          }
          decirQueNoEstan(seFueron, true);
          salio = true;
          return true;
        } catch (error) {
          if (terminada.current || sesion !== ultimaSesion.current) return false;
          enDuda = pudoQuedar(error);
          if (error instanceof ErrorApi) pedidoS = error.reintentarEn;
          if (!confirmando) fallosDeCambio.current += 1;
          const yaDicho = alFallar?.(error) === true;
          if (enVuelo.current === 1) {
            // Desde ya es «lo que se ve»: una lectura puede llegar antes de que se pinte.
            ordenRef.current = servidorRef.current;
            setOrden(servidorRef.current);
            soltarHechos();
          }
          if (!yaDicho) fallar(error, { sobrePlatillo });
          const clase = claseDeError(error);
          if (sola && enVuelo.current === 1 && (clase === "sin_conexion" || clase === "generico")) porComprobar.current = comprobar ?? null;
          return false;
        } finally {
          enVuelo.current -= 1;
          if (delMenu) menuEnVuelo.current -= 1;
          if (!confirmando) cambiosEnVuelo.current -= 1;
          if (enVuelo.current === 0) {
            setOcupado(false);
            const pendiente = canalPendiente.current;
            canalPendiente.current = null;
            // Con `escrituras` sólo llega aquí una lectura de antes que la pantalla aplicó tarde: la respuesta es más nueva.
            if (pendiente && !(escrituras && salio)) aplicarCanal(pendiente.orden);
          }
          terminar?.();
          if (enDuda) volverALeer(seComprueba !== undefined, pedidoS); // ya sin ésta en curso: `releer` espera a que no quede ninguna
        }
      });
      cola.current = turno;
      if (!confirmando) ultimoCambio.current = turno;
      return turno;
    },
    [poner, fallar, aplicarCanal, anotarPorPedir, anotarNotasPerdidas, seFueronConNota, decirQueNoEstan, escrituras, soltarIntento, soltarHechos, volverALeer],
  );

  /** Un cambio de cantidad sin saberse si quedó: se dice así, y la relectura dirá si hay que decir que no se hizo. */
  const decirDuda = useCallback(
    (error: unknown, quedo: YaQuedo) => {
      if (releer) dejado.current = { quedo, orden: servidorRef.current?.id };
      setAviso({ tipo: claseDeError(error) === "sin_conexion" ? "sin_conexion" : "sin_saber_numero", seQuitaAlLeer: true });
    },
    [releer],
  );

  const agregar = useCallback(
    (platilloId: string, cantidad = 1, notas: string | null = null) => {
      const intento = clavesDeAgregar.current.para(platilloId, cantidad, notas);
      return accion(["agregar", platilloId, cantidad, notas, intento.clave], () => servicio.agregar(platilloId, cantidad, notas, intento.clave), undefined, {
        sobrePlatillo: true,
        alFallar: (error) => {
          clavesDeAgregar.current.fallo(intento, error);
          if (error instanceof ErrorApi && error.codigo === 'CUENTA_CERRADA') setPerdidos((n) => n + 1);
        },
        quedo: (antes) => (ahora) => piezasDe(ahora, platilloId) >= piezasDe(antes, platilloId) + cantidad,
      });
    },
    [accion, servicio],
  );

  /**
   * El servidor da el mismo 404 por un platillo que ya no está en mi orden y por subir uno que salió del menú: cuál de los dos
   * fue lo dice la mesa, leída después (T-4.142): con lo que trajo esa lectura, nunca con lo que se ve, que puede ser de una de
   * antes. Hasta entonces no se dice nada, que sería adivinar.
   */
  const aclarar = useCallback(
    async ({ id, nombre }: PorAclarar) => {
      const sesion = ultimaSesion.current;
      const sigueEnMiOrden = (e: SesionEstado) => e.mi_orden?.items.some((i) => i.id === id) === true;
      const leida = await leerMiOrden(sigueEnMiOrden);
      aclarando.current -= 1;
      if (terminada.current || sesion !== ultimaSesion.current) return;
      if (leida === null || nombre === null) setAviso((a) => a ?? { tipo: "generico" }); // no se guardó; cuál de los dos, no se sabe
      else if (!leida.mi_orden) setAviso(null); // la ronda ya salió, o ya no hay orden: lo dice la pantalla
      else if (sigueEnMiOrden(leida)) setAviso({ tipo: "no_disponible" });
      // Su nota, si se perdió, ya quedó dicha al saberse que no está.
      else decirQueNoEstan([{ id, nombre }], false);
    },
    [leerMiOrden, decirQueNoEstan],
  );

  const cambiar = useCallback(
    (itemId: string, pedidos: CambiosItem) => {
      if (congeladaRef.current > 0) return Promise.resolve(false);
      // Aquí, el único paso al servidor de una nota ya escrita: sin caracteres de control ni invisibles sueltos.
      const nota = pedidos.notas === undefined ? undefined : notaParaEnviar(pedidos.notas ?? "");
      const cambios = nota === undefined ? pedidos : { ...pedidos, notas: nota };
      const previa = ordenRef.current;
      const optimista = previa
        ? recalcular(
            previa,
            previa.items.map((i) =>
              i.id === itemId
                ? {
                    ...i,
                    ...(cambios.cantidad !== undefined
                      ? { cantidad: cambios.cantidad }
                      : {}),
                    ...(cambios.notas !== undefined
                      ? { notas: cambios.notas }
                      : {}),
                  }
                : i,
            ),
          )
        : undefined;
      // Nunca dos veces: la misma nota que ya va en camino (por el `blur`, o por «Confirmar») no sale otra vez.
      const enCamino = nota === undefined ? undefined : notasEnCamino.current.get(itemId);
      if (enCamino && enCamino.texto === nota && cambios.cantidad === undefined) return enCamino.turno;
      const alEnviar = nota === undefined ? undefined : notasRef.current[itemId];
      if (nota !== undefined) ultima.current.set(itemId, nota);
      let sinAclarar: PorAclarar | null = null;
      const salida = accion(["cambiar", itemId], () => servicio.cambiar(itemId, cambios), optimista, {
        sobrePlatillo: true,
        alFallar: (error) => {
          if (nota !== undefined && esTransitorio(error)) notasEnDuda.current.add(itemId);
          if (cambios.cantidad !== undefined && pudoQuedar(error)) {
            decirDuda(error, (o) => o?.items.find((i) => i.id === itemId)?.cantidad === cambios.cantidad);
            return true;
          }
          if (!(error instanceof ErrorApi) || error.estado !== 404) return false;
          sinAclarar = { id: itemId, nombre: previa?.items.find((i) => i.id === itemId)?.nombre ?? null };
          aclarando.current += 1;
          return true;
        },
        quedo: () => (ahora) => {
          const suyo = ahora?.items.find((i) => i.id === itemId);
          return (
            suyo !== undefined &&
            (cambios.cantidad === undefined || suyo.cantidad === cambios.cantidad) &&
            (cambios.notas === undefined || mismaNota(suyo.notas, cambios.notas))
          );
        },
      });
      // Fuera de la acción: `releer` espera a que no quede ninguna escritura en curso.
      void salida.then(() => sinAclarar && aclarar(sinAclarar));
      if (nota === undefined) return salida;
      const turno: Promise<boolean> = salida.then((ok) => {
        if (notasEnCamino.current.get(itemId)?.turno === turno) notasEnCamino.current.delete(itemId);
        if (ok) {
          notasEnDuda.current.delete(itemId);
          setNotasPerdidas((antes) => (antes.some((p) => p.id === itemId) ? antes.filter((p) => p.id !== itemId) : antes));
        }
        // Si mientras tanto se escribió más, o detrás va otro guardado de este campo, eso sigue sin guardar.
        if (ok && !notasEnCamino.current.has(itemId) && alEnviar !== undefined && notasRef.current[itemId] === alEnviar) {
          const { [itemId]: _guardada, ...siguen } = notasRef.current;
          dejarNotas(siguen);
          guardarCopiaDeNotas(siguen);
        }
        return ok;
      });
      notasEnCamino.current.set(itemId, { texto: nota, turno });
      return turno;
    },
    [accion, servicio, dejarNotas, guardarCopiaDeNotas, aclarar, decirDuda],
  );

  /** El primer ítem de la orden cuya nota no cabe: con uno así no se confirma, ni se cierra, ni se sube (AC-10.1). */
  const notaQueNoCabe = useCallback(
    (): string | null => ordenRef.current?.items.find((i) => sobranEnLaNota(notaALaVista(i, notasRef.current)) > 0)?.id ?? null,
    [],
  );
  /** Los ítems cuyo campo dice algo que el servidor todavía no tiene: sin guardar, en camino o en duda. */
  const porGuardar = useCallback(
    () =>
      (servidorRef.current?.estado === "armando" ? servidorRef.current.items : []).flatMap((i) => {
        const enCamino = notasEnCamino.current.get(i.id);
        const enDuda = notasEnDuda.current.has(i.id);
        const escrita = notasRef.current[i.id];
        const texto = escrita !== undefined ? notaParaEnviar(escrita) : (enCamino?.texto ?? (enDuda ? (i.notas ?? "") : undefined));
        return texto !== undefined && (enCamino !== undefined || enDuda || texto !== (i.notas ?? "")) ? [{ id: i.id, texto }] : [];
      }),
    [],
  );
  const pedirQuitar = useCallback(
    async (itemId: string, yaNoEstaba: () => void) => {
      try {
        return await servicio.quitar(itemId);
      } catch (error) {
        // Ya no está, que es lo que se quería: el navegador mandó dos veces el `DELETE`, o se quitó en otra pestaña (T-4.140).
        if (!(error instanceof ErrorApi) || error.estado !== 404) throw error;
        yaNoEstaba();
        return sinItem(servidorRef.current, itemId);
      }
    },
    [servicio],
  );

  const quitar = useCallback(
    (itemId: string) => {
      if (congeladaRef.current > 0) return Promise.resolve(false);
      quitados.current.add(itemId);
      let yaNoEstaba = false;
      const llamar = () => pedirQuitar(itemId, () => (yaNoEstaba = true));
      return accion(["quitar", itemId], llamar, sinItem(ordenRef.current, itemId) ?? undefined, {
        sobrePlatillo: true,
        alFallar: (error) => {
          if (!pudoQuedar(error)) return void quitados.current.delete(itemId); // sigue en la orden, con su nota
          decirDuda(error, (o) => !o?.items.some((i) => i.id === itemId));
          return true;
        },
        // Sin orden viva tampoco está: quitar lo último puede hacer salir la ronda de los demás.
        quedo: () => (ahora) => !ahora?.items.some((i) => i.id === itemId),
      }).then((ok) => {
        // Lo demás que cambió sin que este teléfono se enterara lo dice la mesa.
        if (yaNoEstaba && !terminada.current) void releer?.();
        return ok;
      });
    },
    [accion, pedirQuitar, releer, decirDuda],
  );

  /** Mis renglones de un platillo sin nota, guardada o a medio escribir: los únicos que el menú sube, baja o quita. */
  const sinNota = useCallback((platilloId: string): ItemDeOrden[] => {
    const o = servidorRef.current;
    if (o?.estado !== "armando" && o?.estado !== "confirmada") return [];
    return o.items.filter((i) => i.platillo_id === platilloId && !i.notas && !notaParaEnviar(notaALaVista(i, notasRef.current)));
  }, []);

  /**
   * Un «+» o un «−» de la tarjeta (AC-50.1). Sale en la misma cola y **decide en su turno** con lo último que confirmó el
   * servidor: «+» sube el renglón sin nota o, si no hay, lo crea; «−» baja del último sin nota o lo quita. Mientras, el número
   * va adelantado (`adelanto`) sin crear renglones. Si uno no sale, los de detrás que partían de él tampoco.
   */
  const tocarEnElMenu = useCallback(
    (platilloId: string, delta: 1 | -1, precio: number): Promise<boolean> => {
      if (terminada.current || congeladaRef.current > 0) return Promise.resolve(false);
      if (delta < 0) {
        const enCamino = toquesRef.current.reduce((t, x) => (x.platilloId === platilloId && !x.hecho ? t + x.delta : t), 0);
        if (sinNota(platilloId).reduce((t, i) => t + i.cantidad, 0) + enCamino <= 0) {
          if (piezasDe(servidorRef.current, platilloId) + enCamino > 0) setAviso({ tipo: "con_nota" });
          return Promise.resolve(false);
        }
      }
      const toque: Toque = { platilloId, delta, centavos: centavos(precio), hecho: false, anulado: false };
      dejarToques([...toquesRef.current, toque]);
      const soltar = () => dejarToques(toquesRef.current.filter((t) => t !== toque));
      let plan: Plan = { tipo: "agregar" };
      let clave: ReturnType<ReturnType<typeof crearClavesDeAgregar>["para"]> | null = null;
      let yaNoEstaba = false;
      let sinAclarar: PorAclarar | null = null;
      /** Cuántas había al salir: con eso se sabe si una lectura trae el cambio. */
      let habia = 0;
      const omitir = () => {
        if (toque.anulado) return true;
        habia = piezasDe(servidorRef.current, platilloId);
        const suyos = [...sinNota(platilloId)].reverse();
        const item = delta > 0 ? suyos.find((i) => i.cantidad < MAX_POR_RENGLON) : suyos[0];
        if (!item) {
          if (delta > 0) return false; // `plan` ya dice «agregar»
          if (habia > 0) setAviso({ tipo: "con_nota" });
          soltar();
          return true;
        }
        plan = delta < 0 && item.cantidad === 1 ? { tipo: "quitar", item } : { tipo: "cambiar", item };
        return false;
      };
      const llamar = () => {
        if (plan.tipo === "cambiar") return servicio.cambiar(plan.item.id, { cantidad: plan.item.cantidad + delta });
        if (plan.tipo === "quitar") {
          quitados.current.add(plan.item.id);
          return pedirQuitar(plan.item.id, () => (yaNoEstaba = true));
        }
        clave = clavesDeAgregar.current.para(platilloId, 1, null);
        return servicio.agregar(platilloId, 1, null, clave.clave);
      };
      const salida = accion(delta > 0 ? ["agregar", platilloId, 1, null] : ["quitar", platilloId], llamar, undefined, {
        sobrePlatillo: true,
        delMenu: true,
        omitir,
        alQuedar: () => (toque.hecho = true),
        quedo: (antes) => (ahora) => (piezasDe(ahora, platilloId) - piezasDe(antes, platilloId)) * delta >= 1,
        alFallar: (error) => {
          if (clave) clavesDeAgregar.current.fallo(clave, error);
          if (delta > 0 && error instanceof ErrorApi && error.codigo === "CUENTA_CERRADA") setPerdidos((n) => n + 1);
          if (plan.tipo === "quitar" && !pudoQuedar(error)) quitados.current.delete(plan.item.id);
          // Cuántas dejó la persona de cada platillo, antes de soltar los toques que ya no van a salir.
          const dejadas = new Map<string, number>();
          for (const t of toquesRef.current) if (!t.hecho) dejadas.set(t.platilloId, (dejadas.get(t.platilloId) ?? piezasDe(servidorRef.current, t.platilloId)) + t.delta);
          // Lo de detrás partía de éste. Si el «no» es de este platillo, lo de los demás sigue.
          const soloSuyo = error instanceof ErrorApi && (error.estado === 404 || error.codigo === "PLATILLO_NO_DISPONIBLE" || error.codigo === "TOPE_DE_PIEZAS");
          dejarToques(
            toquesRef.current.filter((t) => {
              if (t.hecho || (soloSuyo && t.platilloId !== platilloId)) return true;
              t.anulado = true;
              return false;
            }),
          );
          if (plan.tipo === "cambiar" && error instanceof ErrorApi && error.estado === 404) {
            sinAclarar = { id: plan.item.id, nombre: plan.item.nombre };
            aclarando.current += 1;
            return true;
          }
          if (pudoQuedar(error)) {
            decirDuda(error, (o) => [...dejadas].every(([id, n]) => piezasDe(o, id) === n));
            return true;
          }
          return false;
        },
      });
      // Fuera de la acción: `releer` espera a que no quede ninguna escritura en curso.
      void salida.then(() => {
        if (terminada.current) return;
        if (yaNoEstaba) void releer?.();
        if (sinAclarar) void aclarar(sinAclarar);
      });
      return salida;
    },
    [accion, servicio, sinNota, dejarToques, pedirQuitar, releer, aclarar, decirDuda],
  );
  const agregarUno = useCallback((platilloId: string, precio: number) => tocarEnElMenu(platilloId, 1, precio), [tocarEnElMenu]);
  const quitarUno = useCallback((platilloId: string, precio: number) => tocarEnElMenu(platilloId, -1, precio), [tocarEnElMenu]);

  /** Lo que la mesa dice de un intento en duda que el servidor acaba de contestar: hecho, o deshecho desde entonces. */
  const comprobar = useCallback(
    async ({ que, ordenId }: Intento): Promise<boolean> => {
      const sesion = ultimaSesion.current;
      const sinHacerse = (e: SesionEstado) => sigueSinHacerse({ que, ordenId }, e.mi_orden ?? null, enPrimeraRonda(e));
      const leida = await leerMiOrden(sinHacerse);
      if (terminada.current || sesion !== ultimaSesion.current) return false;
      if (leida === null) {
        // Sigue la duda, y otro toque es el mismo intento. El servidor contestó: «Sin conexión» ya no es cierto.
        if (porConfirmarRef.current?.tipo === "sin_saber") decirPorConfirmar({ ...porConfirmarRef.current, sinRed: false });
        return false;
      }
      const deshecha = sinHacerse(leida);
      soltarIntento();
      if (deshecha) decirPorConfirmar({ tipo: "deshecha", que, ordenId });
      return !deshecha;
    },
    [leerMiOrden, soltarIntento, decirPorConfirmar],
  );

  /** «Confirmar» o «No voy a pedir»: el mismo camino, con la misma clave en cada toque mientras no se sepa qué pasó. */
  const cerrarOrden = useCallback(
    async (que: Cierre, alTocar?: MiOrden): Promise<boolean> => {
      if (intento.current?.que !== que) intento.current = { que, clave: nuevaClave(), enDuda: false, ordenId: null };
      const suyo = intento.current;
      const confirmando = que === "confirmar";
      setEnCierre((n) => n + 1);
      const soltar = confirmando ? congelar() : undefined;
      try {
        const ok = await accion([confirmando ? "confirmar" : "noVoyAPedir", suyo.clave], () => (confirmando ? servicio.confirmar(suyo.clave) : servicio.noVoyAPedir(suyo.clave)), undefined, {
          reinicia: false,
          confirmando,
          alTocar,
          // Sólo un «no» suelta la clave: con cualquier otra respuesta pudo quedar, y repetirla es el mismo intento.
          alFallar: (error) => {
            if (dijoQueNo(error)) soltarIntento();
            if (!pudoQuedar(error)) return false;
            suyo.enDuda = true;
            suyo.ordenId = servidorRef.current?.id ?? null;
            decirPorConfirmar({ tipo: "sin_saber", que, sinRed: claseDeError(error) === "sin_conexion", ordenId: suyo.ordenId });
            return true;
          },
          seComprueba: () => suyo.enDuda,
        });
        if (!ok) return false;
        if (suyo.enDuda) return await comprobar(suyo);
        soltarIntento();
        return true;
      } finally {
        soltar?.();
        setEnCierre((n) => n - 1);
      }
    },
    [accion, servicio, congelar, comprobar, soltarIntento, decirPorConfirmar],
  );

  /** Hasta que no quede ningún cambio en la cola, también los que entren mientras se espera. */
  const esperarCambios = useCallback(async () => {
    for (;;) {
      const turno = ultimoCambio.current;
      await turno;
      if (turno === ultimoCambio.current) return;
    }
  }, []);

  /**
   * Lo que hace falta antes de confirmar la orden, con «Confirmar mi orden» y con «Confirmarlos y cerrar mi cuenta»: que lo
   * que ya va en camino responda (si algo falla no se sigue), que ninguna nota pase del tope y que lo escrito esté guardado,
   * también lo que se escriba mientras tanto, hasta `MAX_VUELTAS` (AC-10.6). `notaLarga` es el ítem que hay que corregir.
   *
   * Quien no tiene los platillos a la vista pasa en `vista` lo que decía `comoSeVe` al taparlos: si ya es otra, `noAlDia`.
   * Si no se pudo, queda dicho, y ninguna lectura posterior lo borra: la orden no se confirmó. `espera`: lo que se tocó y sale
   * después de esto, por si la pantalla pasa antes a otra mesa.
   */
  const prepararConfirmacion = useCallback(async (espera: EnEspera, vista?: string): Promise<{ lista: boolean; notaLarga?: string; noAlDia?: true }> => {
    if (vista !== undefined && servidorRef.current?.estado === "armando" && vista !== huellaDeOrden(ordenRef.current, notasRef.current)) {
      // Si lo que cambió fue un precio, ya está dicho cuál (AC-10.4).
      setAviso((a) => (a?.tipo === "precio" ? a : { tipo: "no_al_dia" }));
      return { lista: false, noAlDia: true };
    }
    if (performance.now() < confirmarDesde.current) return { lista: false };
    const antes = fallosDeCambio.current;
    const sinSalir = alQuedarSinSalirRef.current;
    const fallo = () => terminada.current || fallosDeCambio.current !== antes;
    // Con un cambio en duda, lo primero es que lo que se ve sea lo que hay: guardar una nota antes ya lo cambiaría.
    const dudaAlTocar = sinLeer.current;
    const visto = huellaDeOrden(ordenRef.current, notasRef.current);
    const noLista = () => {
      // «Confirmar» esperaba a que respondiera otro cambio y la pantalla pasó a otra mesa.
      if (seFue.current) sinSalir?.(espera);
      if (!terminada.current && aclarando.current === 0 && servidorRef.current?.estado === "armando") {
        porComprobar.current = null;
        setAviso((a) => a ?? { tipo: "generico" });
      }
      return { lista: false };
    };
    ultima.current.clear();
    // Lo de un platillo que ya se quitó de la pantalla no se manda.
    const porMandar = () => porGuardar().filter((p) => ultima.current.get(p.id) !== p.texto && ordenRef.current?.items.some((i) => i.id === p.id));
    setEnCierre((n) => n + 1);
    try {
      if (dudaAlTocar) {
        const esLaVista = (e: SesionEstado) => huellaDeOrden(e.mi_orden ?? null, notasRef.current) === visto;
        const leida = await leerMiOrden(esLaVista);
        if (leida === null) {
          // No contestó: no se intentó nada, así que se queda el aviso que hay, y sin él, el de la duda.
          if (seFue.current) sinSalir?.(espera);
          if (!terminada.current) setAviso((a) => a ?? { tipo: "sin_saber_numero", seQuitaAlLeer: true });
          return { lista: false };
        }
        sinLeer.current = false;
        porLeer.current?.detener();
        if (!esLaVista(leida)) {
          confirmarDesde.current = performance.now() + ESPERA_TRAS_PINTAR_OTRA_MS;
          dejado.current = null;
          setAviso({ tipo: "no_al_dia" });
          return { lista: false, noAlDia: true };
        }
        juzgar(leida.mi_orden ?? null); // la relectura de fondo ya no corre: lo dice ésta, que leyó dos veces
      }
      for (let vuelta = 0; ; vuelta++) {
        await esperarCambios();
        if (fallo()) return noLista();
        const larga = notaQueNoCabe();
        if (larga !== null) return { lista: false, notaLarga: larga };
        if (porMandar().length === 0) return { lista: true };
        if (vuelta === MAX_VUELTAS) return noLista();
        const mandados = new Set<string>();
        for (;;) {
          const p = porMandar().find((x) => !mandados.has(x.id));
          if (!p || sobranEnLaNota(p.texto) > 0) break;
          mandados.add(p.id);
          if (!(await cambiar(p.id, { notas: p.texto }))) return noLista();
        }
      }
    } finally {
      setEnCierre((n) => n - 1);
    }
  }, [esperarCambios, notaQueNoCabe, porGuardar, cambiar, leerMiOrden, juzgar]);

  const confirmar = useCallback(async () => {
    // Con un «+» o un «−» en camino la página aún enseña otra cantidad: nadie confirma la que no vio (AC-50.5).
    if (toquesRef.current.length > 0) return false;
    if (performance.now() < confirmarDesde.current) return false;
    const actual = ordenRef.current;
    if (!actual || actual.items.length === 0) {
      setAviso({ tipo: "vacia" }); // AC-11.2: sin tocar el servidor
      return false;
    }
    if (notaQueNoCabe() !== null) return false;
    // Sin nada pendiente sale al instante (un doble toque lleva la misma clave).
    if (cambiosEnVuelo.current > 0 || porGuardar().length > 0 || sinLeer.current) {
      if (!(await prepararConfirmacion(["confirmar", intento.current?.que === "confirmar" ? intento.current.clave : null])).lista) return false;
      // Con lo que quedó: quitar lo último pudo dejarla vacía, o hacer salir la ronda.
      const quedo = servidorRef.current;
      if (quedo === null) return false;
      if (quedo.items.length === 0) {
        setAviso({ tipo: "vacia" });
        return false;
      }
    }
    return cerrarOrden("confirmar", actual);
  }, [notaQueNoCabe, porGuardar, prepararConfirmacion, cerrarOrden]);

  /** «No voy a pedir» (AC-11.5): confirma una orden vacía; cuenta como lista en la ronda 1. */
  const noVoyAPedir = useCallback(() => (toquesRef.current.length > 0 ? Promise.resolve(false) : cerrarOrden("no_voy")), [cerrarOrden]);

  const deshacer = useCallback(async () => {
    setEnCierre((n) => n + 1);
    try {
      return await accion(["deshacer"], () => servicio.deshacer(), undefined, { quedo: () => (ahora) => ahora?.estado === "armando" });
    } finally {
      setEnCierre((n) => n - 1);
    }
  }, [accion, servicio]);

  // Llamar al mesero: una cada 3 minutos, con la cuenta atrás a la vista (AC-12.3).
  const segundosDeLlamada = useCuentaAtras(llamadaHasta);
  useEffect(() => {
    if (llamadaHasta === null || segundosDeLlamada !== 0) return;
    // Vencida o imposible: se olvida. Sólo ésa: la mesa pudo poner otra en este mismo pintado.
    setLlamadaHastaCrudo((actual) => {
      if (actual !== llamadaHasta) return actual;
      guardarLlamada(null);
      return null;
    });
  }, [segundosDeLlamada, llamadaHasta, guardarLlamada]);

  const llamarMesero = useCallback(async () => {
    if (terminada.current) return false; // ya no es de esta persona: nada sale al servidor
    setFalloDeLlamada(null);
    setDudaDeLlamadaHasta(null);
    const intento = claveDeLlamada(claveLlamada.current, nuevaClave);
    claveLlamada.current = intento;
    llamadaAlTocar.current = llamadaALaVista.current;
    const deQuien = ultimaSesion.current;
    try {
      await servicio.llamarMesero(intento.clave);
      if (ultimaSesion.current !== deQuien) return false; // la respuesta es de otra sesión: no bloquea a ésta
      claveLlamada.current = null;
      // Desde que nació la clave: en un reintento, el servidor cuenta desde la llamada que ya tenía.
      alargarLlamada(intento.desde + ESPERA_LLAMADA_MS);
      setAviso(null);
      return true;
    } catch (error) {
      if (ultimaSesion.current !== deQuien) return false;
      // Sólo el enfriamiento de la llamada arranca la cuenta atrás. Otro 429 (el límite general
      // `DEMASIADAS_PETICIONES` o el de un borde, sin envoltura) no quiere decir que el mesero esté avisado: avisa y ya.
      if (error instanceof ErrorApi && error.codigo === "LLAMADA_RECIENTE") {
        const espera = error.reintentarEn ? error.reintentarEn * 1000 : ESPERA_LLAMADA_MS;
        claveLlamada.current = null;
        setLlamadaHasta(Date.now() + espera);
        setAviso(null); // si quedaba un «Sin conexión» del intento anterior, ya no dice nada
      } else if (claseDeError(error) === "mesa_cambiada") fallar(error);
      else {
        setFalloDeLlamada(falloDeLaLlamada(error));
        if (!dijoQueNo(error)) setDudaDeLlamadaHasta(intento.desde + ESPERA_LLAMADA_MS);
        fallar(error, { llamada: true });
      }
      return false;
    }
  }, [servicio, fallar, setLlamadaHasta, alargarLlamada]);

  // La duda se acaba sola (T-4.142) en cuanto la mesa enseña que quedó, se vea o no su aviso. Antes de pintar: si lo enseñó a
  // la vez que se perdía la respuesta, no llega a verse.
  const primeraRonda = !rondaYaEnviada && enPrimeraRonda(estado);
  useLayoutEffect(() => {
    if (porConfirmar && !sigueSinHacerse(porConfirmar, orden, primeraRonda)) soltarIntento();
  }, [porConfirmar, orden, primeraRonda, soltarIntento]);
  // La de la llamada acaba cuando la mesa enseña una que no se veía al tocar, o a los 3 minutos, cuando otro toque ya es otra
  // llamada. Otro aviso puesto encima mientras tanto no es suyo y se queda.
  const acabarDudaDeLlamada = useCallback(() => {
    setDudaDeLlamadaHasta(null);
    setFalloDeLlamada(null);
    setDudasResueltas((n) => n + 1);
    setAviso((a) => (a?.tipo === "sin_saber" && a.que === "llamar" ? null : a));
  }, []);
  // Se compara con la que se veía al tocar, nunca con el reloj del teléfono. Si al tocar la mesa no se había leído
  // (`undefined`), cualquier llamada vigente la aclara: el mesero está avisado, sea por quien sea.
  useLayoutEffect(() => {
    if (dudaDeLlamadaHasta === null) return;
    if (llamadaEn === llamadaAlTocar.current || faltaDeLaLlamada(llamadaEn, desfaseMs) <= 0) return;
    claveLlamada.current = null;
    acabarDudaDeLlamada();
  }, [dudaDeLlamadaHasta, llamadaEn, desfaseMs, acabarDudaDeLlamada]);
  const quedaDeLaLlamada = useCuentaAtras(dudaDeLlamadaHasta);
  useEffect(() => {
    if (dudaDeLlamadaHasta !== null && quedaDeLaLlamada === 0) acabarDudaDeLlamada();
  }, [dudaDeLlamadaHasta, quedaDeLaLlamada, acabarDudaDeLlamada]);

  // De los agotados que se nombraron quedan los que siguen en la orden; sin ninguno, el aviso sobra (T-4.69).
  useEffect(() => {
    setAviso((a) => {
      if (a?.tipo !== "fuera_del_menu" || a.renglones.length === 0) return a;
      const siguen = a.renglones.filter((r) => orden?.items.some((i) => i.id === r.id));
      if (siguen.length === a.renglones.length) return a;
      return siguen.length > 0 ? { ...a, renglones: siguen } : null;
    });
  }, [orden]);

  const cantidad = useMemo(
    () =>
      orden?.estado === "armando" || orden?.estado === "confirmada"
        ? orden.items.reduce((t, i) => t + i.cantidad, 0)
        : 0,
    [orden],
  );

  const adelanto = useMemo<Adelanto>(() => {
    const porPlatillo = new Map<string, number>();
    for (const t of toques) porPlatillo.set(t.platilloId, (porPlatillo.get(t.platilloId) ?? 0) + t.delta);
    return { porPlatillo, piezas: toques.reduce((s, t) => s + t.delta, 0), centavos: toques.reduce((s, t) => s + t.delta * t.centavos, 0) };
  }, [toques]);

  return {
    orden,
    cantidad,
    adelanto,
    agregarUno,
    quitarUno,
    ocupado,
    // También con un toque del menú en camino, que apaga «Confirmar mi orden» y «No voy a pedir».
    enCierre: enCierre > 0 || toques.length > 0,
    // El de la nota es sólo de la barra del menú: dentro de «Mi mesa» la nota está a la vista.
    aviso: (aviso?.tipo === "con_nota" ? null : aviso) ?? porConfirmar,
    /** Lo que dice la barra del menú: lo de la orden, no lo de una llamada al mesero. */
    avisoDeLaOrden: aviso !== null && aviso !== avisoDeLlamada ? aviso : porConfirmar,
    dudasResueltas,
    descartarAviso: () => setAviso(null),
    porPedir,
    perdidos,
    olvidarPorPedir,
    agregar,
    cambiar,
    quitar,
    notas,
    escribirNota,
    notaQueNoCabe,
    confirmando: congelada > 0,
    congelar,
    prepararConfirmacion,
    /** Lo que se ve de la orden ahora, para quien la tapa («Mi cuenta»). */
    comoSeVe: () => huellaDeOrden(ordenRef.current, notasRef.current),
    notasPerdidas: notasPerdidas.map((p) => p.nombre),
    olvidarNotasPerdidas: () => setNotasPerdidas([]),
    confirmar,
    noVoyAPedir,
    rondaYaEnviada,
    deshacer,
    llamarMesero,
    segundosDeLlamada,
    falloDeLlamada,
  };
}

export type ControladorOrden = ReturnType<typeof useOrden>;
