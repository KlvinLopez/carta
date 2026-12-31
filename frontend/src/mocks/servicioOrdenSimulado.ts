import { erroresDePeticion } from '../admin/gestion/utilesContrato';
import type { ErrorApi } from '../compartido/http';
import type { ItemDeOrden, LlamadaRespuesta, MiOrden, ServicioOrden } from '../comensal/orden/servicioOrden';
import { comoCompara, type Salida } from './mesaQueSeVe';
import { errorSimulado } from './servicioEntradaSimulado';

type Metodo = keyof ServicioOrden;

export interface PlatilloSimulado {
  nombre: string;
  precio: number;
}

export interface OpcionesOrdenSimulado {
  /** Lo que el servidor lee de la base: el precio nunca viene del teléfono. */
  catalogo?: Record<string, PlatilloSimulado>;
  /** Cada vez que el servidor cambia la orden (lo que luego entrega el canal como `mi_orden`). */
  /** Se anotó una llamada nueva: la mesa la enseña en `llamada_en`. */
  alLlamar?: () => void;
  alCambiar?: (orden: MiOrden | null) => void;
}

/** Los dos primeros platillos del menú simulado de `servicioMenuComensalSimulado` (mismos ids y precios). */
export const PLATILLO_A = '00000000-0000-4000-8000-000000001001';
export const PLATILLO_B = '00000000-0000-4000-8000-000000001002';
export const CATALOGO_SIMULADO: Record<string, PlatilloSimulado> = {
  [PLATILLO_A]: { nombre: 'Guacamole de la casa', precio: 145 },
  [PLATILLO_B]: { nombre: 'Tostadas de atún', precio: 185 },
};

const centavos = (n: number) => Math.round(n * 100);
/** `llamadas.ENFRIAMIENTO` del servidor (AC-12.3). */
const ENFRIAMIENTO_MS = 180_000;

/**
 * Servicio en memoria con la forma del contrato de la orden (`app/schemas/orden.py`) y las reglas de
 * `app/services/orden.py` (T-3.1): el precio sale del catálogo, sólo se edita una orden `armando` (403
 * `ORDEN_BLOQUEADA`), confirmar una orden vacía es 409. Las rutas reales las pone T-3.2.
 */
export function crearServicioOrdenSimulado(opciones: OpcionesOrdenSimulado = {}) {
  const catalogo = { ...(opciones.catalogo ?? CATALOGO_SIMULADO) };
  let orden: MiOrden | null = null;
  let n = 0;
  const llamadas: { metodo: Metodo; argumentos: unknown[] }[] = [];
  const pendientes: Partial<Record<Metodo, ErrorApi[]>> = {};
  const retenidas: Partial<Record<Metodo, Promise<void>>> = {};
  /** Cada `Idempotency-Key` que ya agregó, con la orden que recibió el platillo (T-4.140). */
  const agregadas = new Map<string, MiOrden>();
  const perdidas: Partial<Record<Metodo, ErrorApi[]>> = {};
  /** Lo que contestó cada `Idempotency-Key`: repetirla lo devuelve sin hacer nada, aunque se haya deshecho o se cerrara la cuenta. */
  const confirmadas = new Map<string, MiOrden>();
  const sinPedir = new Map<string, MiOrden>();
  const avisosAlMesero: { clave: string; hora: number; respuesta: LlamadaRespuesta }[] = [];
  /** La mesa ya mandó una comanda (ronda ≥ 2 para quien pida ahora): «No voy a pedir» da 409. */
  let rondaEnviada = false;
  /** Mi cuenta está cerrada: ya no se agrega ni se confirma nada (llamar al mesero sí). */
  let cuentaCerrada = false;
  /** La sesión del pase, para comparar la mesa que se veía (AC-34.7); sin ella responde como una API de antes. */
  let sesionDelPase: () => string | null = () => null;
  const salidas: Salida[] = [];

  const claves = () => llamadas.filter((l) => l.metodo === 'confirmar').map((l) => l.argumentos[0] as string);
  const total = (items: ItemDeOrden[]) => items.reduce((t, i) => t + centavos(i.subtotal), 0) / 100;
  const publicar = () => opciones.alCambiar?.(orden ? structuredClone(orden) : null);
  async function llega(metodo: Metodo, ...argumentos: unknown[]) {
    llamadas.push({ metodo, argumentos });
    await retenidas[metodo];
    const fallo = pendientes[metodo]?.shift();
    if (fallo) throw fallo;
  }
  /** Como `orden.bloquear_para_pedir`: manda el estado al responder, no al pedir. */
  function exigirCuentaAbierta() {
    if (cuentaCerrada) throw errorSimulado(409, 'CUENTA_CERRADA', 'Tu cuenta ya está cerrada; pídele al mesero si quieres algo más.');
  }
  async function entrar(metodo: Metodo, ...argumentos: unknown[]) {
    await llega(metodo, ...argumentos);
    exigirCuentaAbierta();
  }
  /** `orden._no_encontrado`: uno solo, sin decir qué falta. */
  const noEncontrado = () => errorSimulado(404, 'RECURSO_NO_ENCONTRADO', 'No encontramos lo que buscas.');
  function armada(): MiOrden {
    if (!orden) orden = { id: `00000000-0000-4000-8000-0000000d${String(++n).padStart(4, '0')}`, estado: 'armando', items: [], subtotal: 0 };
    return orden;
  }
  function editable(): MiOrden {
    const o = armada();
    if (o.estado !== 'armando') throw errorSimulado(403, 'ORDEN_BLOQUEADA', 'Tu orden ya no se puede cambiar.');
    return o;
  }
  /** Cada lectura del servidor trae los precios vigentes de lo que sigue armándose (AC-10.4). */
  function repreciar(o: MiOrden) {
    if (o.estado !== 'armando') return;
    o.items = o.items.map((i) => {
      const precio = catalogo[i.platillo_id]?.precio ?? i.precio_unitario;
      return { ...i, precio_unitario: precio, subtotal: (centavos(precio) * i.cantidad) / 100 };
    });
    o.subtotal = total(o.items);
  }
  const respuesta = () => {
    repreciar(orden!);
    publicar();
    return structuredClone(orden!);
  };
  const validar = (esquema: string, cuerpo: unknown) => {
    const errores = erroresDePeticion(esquema, cuerpo);
    if (errores) throw errorSimulado(422, 'PAYLOAD_INVALIDO', 'Dato inválido.');
  };

  /** La clave es opcional, como en el servidor: sin ella (una prueba que sólo prepara la orden) cada llamada agrega. */
  const servicio: ServicioOrden & { agregar(platilloId: string, cantidad: number, notas: string | null, clave?: string): Promise<MiOrden> } = {
    async agregar(platilloId, cantidad, notas, clave?: string) {
      await entrar('agregar', platilloId, cantidad, notas, clave);
      if (clave && agregadas.has(clave)) return orden ? respuesta() : structuredClone(agregadas.get(clave)!);
      validar('ItemCrear', notas ? { platillo_id: platilloId, cantidad, notas } : { platillo_id: platilloId, cantidad });
      const platillo = catalogo[platilloId];
      if (!platillo) throw noEncontrado();
      const o = editable();
      o.items.push({
        id: `00000000-0000-4000-8000-0000000e${String(++n).padStart(4, '0')}`,
        platillo_id: platilloId,
        nombre: platillo.nombre,
        cantidad,
        notas: notas ?? null,
        precio_unitario: platillo.precio,
        subtotal: 0,
      });
      o.items = o.items.map((i) => ({ ...i, subtotal: (centavos(i.precio_unitario) * i.cantidad) / 100 }));
      o.subtotal = total(o.items);
      if (clave) agregadas.set(clave, o);
      return respuesta();
    },
    async cambiar(itemId, cambios) {
      await entrar('cambiar', itemId, cambios);
      // Como el servidor, que recorta las orillas antes de medir (`Nota`, `strip_whitespace`).
      const nota = cambios.notas?.trim();
      validar('ItemCambios', nota === undefined ? cambios : { ...cambios, notas: nota });
      const o = editable();
      const i = o.items.find((x) => x.id === itemId);
      if (!i) throw noEncontrado();
      // Subir la cantidad es pedir más: un platillo de baja da el mismo 404 que uno que ya no está en la orden.
      if (cambios.cantidad !== undefined && cambios.cantidad > i.cantidad && !catalogo[i.platillo_id]) throw noEncontrado();
      if (cambios.cantidad !== undefined) i.cantidad = cambios.cantidad;
      if (cambios.notas !== undefined) i.notas = nota || null;
      i.subtotal = (centavos(i.precio_unitario) * i.cantidad) / 100;
      o.subtotal = total(o.items);
      return respuesta();
    },
    async quitar(itemId) {
      await entrar('quitar', itemId);
      const o = editable();
      if (!o.items.some((x) => x.id === itemId)) throw noEncontrado();
      o.items = o.items.filter((x) => x.id !== itemId);
      o.subtotal = total(o.items);
      return respuesta();
    },
    async confirmar(clave) {
      await llega('confirmar', clave);
      const guardada = confirmadas.get(clave);
      if (guardada) return structuredClone(guardada);
      exigirCuentaAbierta();
      const o = armada();
      // Ya confirmada, también con «No voy a pedir» (T-3.23) y con otra clave: 200 sin cambios.
      if (o.estado === 'confirmada') return respuesta();
      if (o.estado !== 'armando') throw errorSimulado(403, 'ORDEN_BLOQUEADA', 'Tu orden ya no se puede cambiar.');
      if (o.items.length === 0) throw errorSimulado(409, 'ORDEN_VACIA', 'Tu orden está vacía.');
      repreciar(o); // se congela el precio vigente al confirmar
      o.estado = 'confirmada';
      confirmadas.set(clave, structuredClone(o));
      return respuesta();
    },
    async noVoyAPedir(clave) {
      await llega('noVoyAPedir', clave);
      const guardada = sinPedir.get(clave);
      if (guardada) return structuredClone(guardada);
      exigirCuentaAbierta();
      if (rondaEnviada) throw errorSimulado(409, 'RONDA_YA_ENVIADA', 'La mesa ya mandó su primera ronda.');
      const o = armada();
      if (o.estado === 'confirmada' && o.items.length === 0) return respuesta(); // idempotente
      if (o.estado !== 'armando') throw errorSimulado(403, 'ORDEN_BLOQUEADA', 'Tu orden ya no se puede cambiar.');
      if (o.items.length > 0) throw errorSimulado(409, 'ORDEN_CON_PLATILLOS', 'Tu orden tiene platillos: quítalos o confírmala.');
      o.estado = 'confirmada';
      sinPedir.set(clave, structuredClone(o));
      return respuesta();
    },
    async deshacer() {
      await entrar('deshacer');
      const o = armada();
      if (o.estado !== 'confirmada') throw errorSimulado(409, 'COMANDA_ENVIADA', 'Tu orden ya salió al mesero.');
      o.estado = 'armando';
      return respuesta();
    },
    async llamarMesero(clave): Promise<LlamadaRespuesta> {
      await llega('llamarMesero', clave);
      const previo = avisosAlMesero.find((a) => a.clave === clave);
      if (previo) return previo.respuesta;
      const ultimo = avisosAlMesero.at(-1);
      const falta = ultimo ? Math.ceil((ultimo.hora + ENFRIAMIENTO_MS - Date.now()) / 1000) : 0;
      if (falta > 0) throw errorSimulado(429, 'LLAMADA_RECIENTE', 'Ya avisamos al mesero.', falta);
      const contesta = { id: `00000000-0000-4000-8000-0000000a${String(avisosAlMesero.length + 1).padStart(4, '0')}`, creada_en: '2026-11-30T20:15:00Z' };
      avisosAlMesero.push({ clave, hora: Date.now(), respuesta: contesta });
      opciones.alLlamar?.();
      return contesta;
    },
  };
  for (const metodo of Object.keys(servicio) as Metodo[]) {
    const escribir = servicio[metodo] as (...argumentos: unknown[]) => Promise<unknown>;
    const conPerdida = async (...argumentos: unknown[]) => {
      const contesta = await escribir(...argumentos);
      const perdida = perdidas[metodo]?.shift();
      if (perdida) throw perdida;
      return contesta;
    };
    Object.assign(servicio, { [metodo]: conPerdida });
  }
  comoCompara(servicio, { agregar: 4, cambiar: 2, quitar: 1, confirmar: 1, deshacer: 0, noVoyAPedir: 1, llamarMesero: 1 }, () => sesionDelPase(), salidas);

  return {
    servicio,
    llamadas,
    /** Toda escritura que salió del teléfono, también las que el servidor rechazó por ser de otra mesa. */
    salidas,
    compararCon(sesion: () => string | null) {
      sesionDelPase = sesion;
    },
    /** Las `Idempotency-Key` de cada intento de confirmar, incluso los que fallaron. */
    clavesConfirmar: claves,
    orden: () => (orden ? structuredClone(orden) : null),
    /** El restaurante cambió el precio de un platillo: lo que se arma lo refleja en la siguiente respuesta. */
    cambiarPrecio(platilloId: string, precio: number) {
      catalogo[platilloId] = { ...catalogo[platilloId]!, precio };
    },
    /** El restaurante dio de baja un platillo: lo que ya está en la orden se queda, y pedir más es 404. */
    darDeBaja(platilloId: string) {
      delete catalogo[platilloId];
    },
    /** La comanda salió: la orden se cierra y la siguiente acción abre otra ronda (AC-29.2). */
    cerrarRonda() {
      orden = null;
      publicar();
    },
    /**
     * Se cerró mi cuenta (`ciclo._resolver_pendientes`): lo que se armaba se descarta y una confirmada sin platillos
     * («No voy a pedir») se cierra; lo confirmado con platillos se queda. Desde aquí, pedir es 409 `CUENTA_CERRADA`.
     */
    cerrarCuenta() {
      cuentaCerrada = true;
      if (orden && (orden.estado === 'armando' || orden.items.length === 0)) {
        orden = null;
        publicar();
      }
    },
    reabrirCuenta() {
      cuentaCerrada = false;
    },
    /** La mesa ya mandó una comanda: «No voy a pedir» da 409 `RONDA_YA_ENVIADA`. */
    fijarRondaEnviada(enviada: boolean) {
      rondaEnviada = enviada;
    },
    /** Fija la orden tal cual la tiene el servidor (otra pestaña, otra sesión). */
    fijar(o: MiOrden | null) {
      orden = o ? structuredClone(o) : null;
      publicar();
    },
    /** El siguiente `metodo` se hace en el servidor, pero su respuesta no llega (T-4.140 y T-4.142). */
    perderRespuesta(metodo: Metodo, error: ErrorApi = errorSimulado(0, 'SIN_RED', 'Sin conexión.')) {
      (perdidas[metodo] ??= []).push(error);
    },
    /** Cuántas llamadas le llegaron al mesero de verdad. */
    avisosAlMesero: () => avisosAlMesero.length,
    fallarUnaVez(metodo: Metodo, error: ErrorApi) {
      (pendientes[metodo] ??= []).push(error);
    },
    retener(metodo: Metodo) {
      let soltar!: () => void;
      retenidas[metodo] = new Promise<void>((r) => (soltar = r));
      return () => {
        soltar();
        delete retenidas[metodo];
      };
    },
  };
}
