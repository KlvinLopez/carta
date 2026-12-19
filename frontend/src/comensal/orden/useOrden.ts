import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ErrorApi } from "../../compartido/http";
import { claseDeError } from "../entrada/errores";
import type { SesionEstado } from "../entrada/servicio";
import { almacenOrdenLocal, type AlmacenOrden } from "./almacenOrden";
import type {
  CambiosItem,
  ItemDeOrden,
  MiOrden,
  ServicioOrden,
} from "./servicioOrden";

export const ESPERA_LLAMADA_MS = 60_000;

export type AvisoOrden =
  | { tipo: "sin_conexion" }
  | { tipo: "limite" }
  | { tipo: "bloqueada" }
  | { tipo: "cuenta_cerrada" }
  | { tipo: "no_disponible" }
  | { tipo: "credencial" }
  | { tipo: "vacia" }
  /** AC-42.22: más piezas de las que una persona puede tener en su orden (409 `TOPE_DE_PIEZAS`). */
  | { tipo: "tope_de_piezas" }
  /** «No voy a pedir» con platillos en la orden (409 `ORDEN_CON_PLATILLOS`): se confirman o se quitan. */
  | { tipo: "con_platillos" }
  | { tipo: "generico" }
  /** AC-10.4: el precio de lo que ya estaba en la orden cambió. */
  | {
      tipo: "precio";
      cambios: { nombre: string; antes: number; ahora: number }[];
      /** El cambio llegó en la respuesta de confirmar: la orden ya salió con el precio nuevo. */
      confirmada?: boolean;
    };

export interface PropsUseOrden {
  sesionId: string | null;
  /** El estado que entrega el canal (`useEntrada`): nunca se sondea aparte. */
  estado: SesionEstado | null;
  servicio: ServicioOrden;
  almacen?: AlmacenOrden;
  /** El servidor dijo 410: la mesa se cerró. */
  alCerrarse?: () => void;
  /** El servidor dijo 403 `FUERA_DE_LA_MESA`: el personal ya no lo tiene en la mesa (retirado o flotante). */
  alSalirDeLaMesa?: () => void;
  /** La mesa ya no vale (cerrada o inexistente, por el canal o por una acción): se borra la copia local. */
  mesaCerrada?: boolean;
}

const centavos = (pesos: number) => Math.round(pesos * 100);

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

function preciosCambiados(antes: MiOrden | null, ahora: MiOrden) {
  if (!antes) return [];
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

/** `Idempotency-Key`: `randomUUID`, o 128 bits de `getRandomValues` (nunca `Math.random`). */
const nuevaClave = () => {
  const c = globalThis.crypto;
  if (typeof c.randomUUID === 'function') return c.randomUUID();
  const bytes = c.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
};

/** Fallos que se reintentan con la misma clave: red, 408, 429 y 5xx. El resto es una respuesta definitiva. */
const esTransitorio = (error: unknown) => {
  const clase = claseDeError(error);
  return clase === 'sin_conexion' || clase === 'limite' || (error instanceof ErrorApi && error.estado >= 500);
};

/**
 * La orden del comensal. La verdad está en el servidor: llega con el estado de la mesa (`mi_orden`, por el canal) y
 * con la respuesta de cada acción. La copia en `localStorage` sólo cubre recargar o perder la red (AC-10.3), por sesión.
 */
export function useOrden({
  sesionId,
  estado,
  servicio,
  almacen = almacenOrdenLocal,
  alCerrarse,
  alSalirDeLaMesa,
  mesaCerrada = false,
}: PropsUseOrden) {
  const [orden, setOrden] = useState<MiOrden | null>(() =>
    sesionId ? almacen.leer(sesionId) : null,
  );
  const [aviso, setAviso] = useState<AvisoOrden | null>(null);
  const [ocupado, setOcupado] = useState(false);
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
      setAhora(Date.now());
    } catch {
      setLlamadaHastaCrudo(null);
    }
  }, [claveLlamadaGuardada]);
  const setLlamadaHasta = useCallback(
    (hasta: number | null) => {
      setLlamadaHastaCrudo(hasta);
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
  const [ahora, setAhora] = useState(() => Date.now());
  const enVuelo = useRef(0);
  const ordenRef = useRef(orden);
  ordenRef.current = orden;
  /** Lo último que confirmó el servidor: a eso se vuelve si una acción falla (nunca al optimista de otra). */
  const servidorRef = useRef<MiOrden | null>(orden);
  /** Las acciones sobre la orden salen una tras otra: la respuesta más lenta no pisa a la más nueva. */
  const cola = useRef<Promise<unknown>>(Promise.resolve());
  const ultimaSesion = useRef<string | null>(sesionId);
  if (sesionId) ultimaSesion.current = sesionId;
  const claveConfirmar = useRef<string | null>(null);
  /** La clave de «No voy a pedir» es de un intento, como la de confirmar. */
  const claveNoVoy = useRef<string | null>(null);
  /** El servidor dijo 409 `RONDA_YA_ENVIADA`: la mesa ya mandó una comanda y «No voy a pedir» ya no va. */
  const [rondaYaEnviada, setRondaYaEnviada] = useState(false);
  const claveLlamada = useRef<string | null>(null);
  const alCerrarseRef = useRef(alCerrarse);
  alCerrarseRef.current = alCerrarse;
  /**
   * La orden ya no es de esta persona (403 `FUERA_DE_LA_MESA` o 410): se enciende con el primero de los dos y se apaga sólo
   * con una sesión nueva. Encendida, las acciones encoladas no salen, nada se vuelve a pintar ni a guardar en el teléfono y
   * no se llama a otro callback (el primero en llegar gana).
   */
  const terminada = useRef(false);
  const alSalirDeLaMesaRef = useRef(alSalirDeLaMesa);
  alSalirDeLaMesaRef.current = alSalirDeLaMesa;

  // Otra sesión: lo guardado de la anterior no se carga y se borra.
  useEffect(() => {
    if (!sesionId) return;
    almacen.purgarOtras(sesionId);
    const guardada = almacen.leer(sesionId);
    servidorRef.current = guardada;
    setOrden(guardada);
    setAviso(null);
    setRondaYaEnviada(false);
    terminada.current = false;
    claveConfirmar.current = null;
    claveNoVoy.current = null;
  }, [sesionId, almacen]);

  // La mesa se cerró (por el canal o por una acción): la copia local, con notas libres, no se queda en el teléfono.
  useEffect(() => {
    if (!mesaCerrada || !ultimaSesion.current) return;
    // El aviso del canal (o la lectura) ya dijo que no es de esta persona: lo en vuelo y lo encolado no la reviven.
    terminada.current = true;
    almacen.borrar(ultimaSesion.current);
    servidorRef.current = null;
    setOrden(null);
  }, [mesaCerrada, almacen]);

  const poner = useCallback(
    (nueva: MiOrden | null) => {
      if (terminada.current) return;
      servidorRef.current = nueva;
      setOrden(nueva);
      if (!sesionId) return;
      if (nueva && nueva.estado === "armando" && nueva.items.length > 0)
        almacen.guardar(sesionId, nueva);
      else almacen.borrar(sesionId);
    },
    [sesionId, almacen],
  );

  // Lo que dice el canal. Con una acción en vuelo se espera su respuesta, que es más nueva.
  // `mi_orden` ausente (`undefined`: el servidor aún no la llena) no toca nada; `null` es «no tengo orden» y sí la borra.
  // C4: una lectura del canal que empezó antes de una escritura propia y llega después puede pintar un instante datos
  // viejos; la respuesta de la escritura (o el siguiente aviso) lo corrige, y por eso no se descarta aquí.
  const deLaMesa = estado?.mi_orden ?? null;
  const huellaMesa = estado && estado.mi_orden !== undefined ? JSON.stringify(estado.mi_orden) : null;
  /** Lo último que dijo el canal mientras había una acción en vuelo: se aplica cuando la última termina. */
  const canalPendiente = useRef<{ orden: MiOrden | null } | null>(null);
  const aplicarCanal = useCallback(
    (nueva: MiOrden | null) => {
      if (terminada.current) return;
      const cambios = nueva ? preciosCambiados(ordenRef.current, nueva) : [];
      poner(nueva);
      if (cambios.length > 0) setAviso({ tipo: "precio", cambios });
    },
    [poner],
  );
  useEffect(() => {
    if (huellaMesa === null) return;
    // B1: con una acción en vuelo el aviso no se descarta (no vuelve a llegar hasta el siguiente cambio de la mesa): se
    // guarda y se aplica cuando la última acción termina. El canal gana a la respuesta: un aviso se emite después de un
    // `commit` y su lectura es posterior a él, así que como mínimo es tan nuevo como la escritura que acaba de responder.
    if (enVuelo.current > 0) {
      canalPendiente.current = { orden: deLaMesa };
      return;
    }
    aplicarCanal(deLaMesa);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `huellaMesa` es la huella de `deLaMesa`
  }, [huellaMesa]);

  const fallar = useCallback(
    (error: unknown, sobrePlatillo = false) => {
      const clase = claseDeError(error);
      if ((clase === "cerrada" || clase === "fuera_de_la_mesa") && terminada.current) return;
      if (clase === "cerrada") {
        terminada.current = true;
        if (sesionId) almacen.borrar(sesionId);
        setOrden(null);
        alCerrarseRef.current?.();
        return;
      }
      const codigo = error instanceof ErrorApi ? error.codigo : "";
      // Retirado o flotante: no es una credencial vencida ni un aviso; la pantalla «ya no estás en la mesa» se encarga.
      if (clase === "fuera_de_la_mesa") {
        terminada.current = true;
        if (sesionId) almacen.borrar(sesionId);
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
        if (sesionId) almacen.borrar(sesionId);
        servidorRef.current = null;
        setOrden(null);
        setAviso(null);
        return;
      }
      if (clase === "sin_conexion") setAviso({ tipo: "sin_conexion" });
      else if (clase === "limite") setAviso({ tipo: "limite" });
      else if (clase === "credencial") setAviso({ tipo: "credencial" });
      else if (clase === "tope_de_piezas") setAviso({ tipo: "tope_de_piezas" });
      else if (codigo === "ORDEN_CON_PLATILLOS") setAviso({ tipo: "con_platillos" });
      else if (codigo === "ORDEN_BLOQUEADA") setAviso({ tipo: "bloqueada" });
      else if (codigo === "CUENTA_CERRADA")
        setAviso({ tipo: "cuenta_cerrada" });
      // «Ya no está disponible» vale sólo para acciones sobre un platillo o un ítem; un 404 de confirmar, deshacer o
      // llamar al mesero es otra cosa (p. ej. una ruta que aún no existe) y da el aviso genérico.
      else if (
        sobrePlatillo &&
        (codigo === "PLATILLO_NO_DISPONIBLE" ||
          (error instanceof ErrorApi && error.estado === 404))
      )
        setAviso({ tipo: "no_disponible" });
      else setAviso({ tipo: "generico" });
    },
    [sesionId, almacen],
  );

  /**
   * Una acción sobre la orden: `optimista` se pinta al instante. Las acciones se encolan; sólo la última en responder
   * pinta la respuesta, y un fallo vuelve a lo último que confirmó el servidor. `reinicia` anula la clave de confirmar
   * (cualquier cambio de la orden la vuelve otra confirmación).
   */
  const accion = useCallback(
    (llamar: () => Promise<MiOrden>, optimista?: MiOrden, { reinicia = true, alFallar, sobrePlatillo = false, confirmando = false }: { reinicia?: boolean; alFallar?: (error: unknown) => void; sobrePlatillo?: boolean; confirmando?: boolean } = {}): Promise<boolean> => {
      enVuelo.current += 1;
      setOcupado(true);
      setAviso(null);
      if (optimista) setOrden(optimista);
      const turno = cola.current.then(async () => {
        try {
          if (terminada.current) return false; // ya no es de esta persona: nada sale al servidor
          const nueva = await llamar();
          if (terminada.current) return false; // se enteró mientras esperaba: ni se pinta ni se guarda
          if (reinicia) {
            claveConfirmar.current = null;
            claveNoVoy.current = null;
          }
          const cambios = preciosCambiados(servidorRef.current, nueva);
          servidorRef.current = nueva;
          if (enVuelo.current === 1) {
            poner(nueva);
            if (cambios.length > 0) setAviso({ tipo: 'precio', cambios, confirmada: confirmando });
          }
          return true;
        } catch (error) {
          if (terminada.current) return false;
          alFallar?.(error);
          if (enVuelo.current === 1) setOrden(servidorRef.current);
          fallar(error, sobrePlatillo);
          return false;
        } finally {
          enVuelo.current -= 1;
          if (enVuelo.current === 0) {
            setOcupado(false);
            const pendiente = canalPendiente.current;
            canalPendiente.current = null;
            if (pendiente) aplicarCanal(pendiente.orden);
          }
        }
      });
      cola.current = turno;
      return turno;
    },
    [poner, fallar, aplicarCanal],
  );

  const agregar = useCallback(
    (platilloId: string, cantidad = 1, notas: string | null = null) =>
      accion(() => servicio.agregar(platilloId, cantidad, notas), undefined, { sobrePlatillo: true }),
    [accion, servicio],
  );

  const cambiar = useCallback(
    (itemId: string, cambios: CambiosItem) => {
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
      return accion(() => servicio.cambiar(itemId, cambios), optimista, { sobrePlatillo: true });
    },
    [accion, servicio],
  );

  const quitar = useCallback(
    (itemId: string) => {
      const previa = ordenRef.current;
      const optimista = previa
        ? recalcular(
            previa,
            previa.items.filter((i) => i.id !== itemId),
          )
        : undefined;
      return accion(() => servicio.quitar(itemId), optimista, { sobrePlatillo: true });
    },
    [accion, servicio],
  );

  const confirmar = useCallback(async () => {
    const actual = ordenRef.current;
    if (!actual || actual.items.length === 0) {
      setAviso({ tipo: "vacia" }); // AC-11.2: sin tocar el servidor
      return false;
    }
    // La misma clave en cada reintento de esta confirmación: un doble toque o un corte no la duplican.
    claveConfirmar.current ??= nuevaClave();
    const clave = claveConfirmar.current;
    setEnCierre((n) => n + 1);
    const ok = await accion(() => servicio.confirmar(clave), undefined, {
      reinicia: false,
      confirmando: true,
      // Sólo un fallo transitorio conserva la clave: un 4xx definitivo es otra confirmación en el siguiente intento.
      alFallar: (error) => {
        if (!esTransitorio(error)) claveConfirmar.current = null;
      },
    });
    setEnCierre((n) => n - 1);
    if (ok) claveConfirmar.current = null;
    return ok;
  }, [accion, servicio]);

  /** «No voy a pedir» (AC-11.5): confirma una orden vacía; cuenta como lista en la ronda 1. */
  const noVoyAPedir = useCallback(async () => {
    claveNoVoy.current ??= nuevaClave();
    const clave = claveNoVoy.current;
    setEnCierre((n) => n + 1);
    const ok = await accion(() => servicio.noVoyAPedir(clave), undefined, {
      reinicia: false,
      // Sólo un fallo transitorio conserva la clave: un 4xx definitivo es otro intento en el siguiente toque.
      alFallar: (error) => {
        if (!esTransitorio(error)) claveNoVoy.current = null;
      },
    });
    setEnCierre((n) => n - 1);
    if (ok) claveNoVoy.current = null;
    return ok;
  }, [accion, servicio]);

  const deshacer = useCallback(async () => {
    setEnCierre((n) => n + 1);
    try {
      return await accion(() => servicio.deshacer());
    } finally {
      setEnCierre((n) => n - 1);
    }
  }, [accion, servicio]);

  // Llamar al mesero: una por minuto, con la cuenta atrás a la vista (AC-12.3).
  useEffect(() => {
    if (llamadaHasta === null) return;
    const t = setInterval(() => {
      const ya = Date.now();
      setAhora(ya);
      if (ya >= llamadaHasta) setLlamadaHasta(null);
    }, 1000);
    return () => clearInterval(t);
  }, [llamadaHasta, setLlamadaHasta]);

  const llamarMesero = useCallback(async () => {
    if (terminada.current) return false; // ya no es de esta persona: nada sale al servidor
    claveLlamada.current ??= nuevaClave();
    try {
      await servicio.llamarMesero(claveLlamada.current);
      claveLlamada.current = null;
      setAhora(Date.now());
      setLlamadaHasta(Date.now() + ESPERA_LLAMADA_MS);
      setAviso(null);
      return true;
    } catch (error) {
      // El límite general (`DEMASIADAS_PETICIONES`) no es el enfriamiento de la llamada: avisa, sin cuenta atrás.
      if (claseDeError(error) === "limite" && !(error instanceof ErrorApi && error.codigo === "DEMASIADAS_PETICIONES")) {
        const espera =
          error instanceof ErrorApi && error.reintentarEn
            ? error.reintentarEn * 1000
            : ESPERA_LLAMADA_MS;
        claveLlamada.current = null;
        setAhora(Date.now());
        setLlamadaHasta(Date.now() + espera);
      } else fallar(error);
      return false;
    }
  }, [servicio, fallar, setLlamadaHasta]);

  const segundosDeLlamada =
    llamadaHasta === null
      ? 0
      : Math.max(0, Math.ceil((llamadaHasta - ahora) / 1000));
  const cantidad = useMemo(
    () =>
      orden?.estado === "armando" || orden?.estado === "confirmada"
        ? orden.items.reduce((t, i) => t + i.cantidad, 0)
        : 0,
    [orden],
  );

  return {
    orden,
    cantidad,
    ocupado,
    enCierre: enCierre > 0,
    aviso,
    descartarAviso: () => setAviso(null),
    agregar,
    cambiar,
    quitar,
    confirmar,
    noVoyAPedir,
    rondaYaEnviada,
    deshacer,
    llamarMesero,
    segundosDeLlamada,
  };
}

export type ControladorOrden = ReturnType<typeof useOrden>;
