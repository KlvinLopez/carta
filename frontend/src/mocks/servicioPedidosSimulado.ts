import { validador } from '../admin/gestion/utilesContrato';
import { CABECERA_VERSION, ErrorApi } from '../compartido/http';
import type { MesasOp } from '../personal/servicio';
import permisosSembrados from './permisos.json';
import type { OpSimulado } from './servicioOpSimulado';

/** Los permisos del dueño: todos (AC-36.6), en el orden del servidor (`permisos.json`, atado por prueba). */
export const PERMISOS_DUENO = permisosSembrados.dueno as MesasOp['yo']['permisos'];

export interface PeticionPedidos {
  metodo: string;
  ruta: string;
  cuerpo: unknown;
  autorizacion: string | null;
  etag: string | null;
}

export interface OpcionesPedidosSimulado {
  /** El restaurante del token; otro `rid` en la ruta da 404 (regla dura 6). */
  rid: string;
  /** `no_dueno`: el token no es del dueño (un gerente): todo da 404, como en el servidor. */
  acceso?: 'dueno' | 'no_dueno';
  /** El canje del pase falla con este estado (p. ej. 503) mientras sea verdadero. */
  canjeFalla?: () => number | null;
}

const ACCIONES: [RegExp, string, (m: RegExpMatchArray, cuerpo: Record<string, unknown>) => unknown[]][] = [
  [/^\/comandas\/([^/]+)\/atender$/, 'atenderComanda', (m) => [m[1]]],
  [/^\/comandas\/([^/]+)\/servir$/, 'servirComanda', (m) => [m[1]]],
  [/^\/llamadas\/([^/]+)\/atender$/, 'atenderLlamada', (m) => [m[1]]],
  [/^\/mesas\/([^/]+)\/cuentas\/cerrar$/, 'cerrarCuentasMesa', (m, c) => [m[1], c.sesion_id]],
  [/^\/mesas\/([^/]+)\/limpia$/, 'mesaLimpia', (m, c) => [m[1], c.sesion_id]],
  [/^\/mesas\/([^/]+)\/reabrir$/, 'reabrirMesa', (m, c) => [m[1], c.sesion_id]],
  [/^\/mesas\/([^/]+)\/liberar$/, 'liberar', (m, c) => [m[1], c.sesion_id, c.con_cargos, c.motivo]],
  [/^\/mesas\/([^/]+)\/dar-entrada$/, 'darEntrada', (m, c) => [m[1], c.sesion_id ?? null, c.cupo]],
  [/^\/mesas\/([^/]+)\/todo-bien$/, 'todoBien', (m, c) => [m[1], c.sesion_id]],
  [/^\/mesas\/([^/]+)\/mandar-ronda$/, 'mandarRonda', (m, c) => [m[1], c.sesion_id]],
  [/^\/mesas\/([^/]+)\/entrada$/, 'cambiarEntrada', (m, c) => [m[1], c.sesion_id, c.cerrada]],
  [/^\/miembros\/([^/]+)\/cuenta\/cerrar$/, 'cerrarCuenta', (m, c) => [m[1], c.sesion_id]],
  [/^\/miembros\/([^/]+)\/cuenta\/reabrir$/, 'reabrirCuenta', (m, c) => [m[1], c.sesion_id]],
  [/^\/miembros\/([^/]+)\/pago\/validar$/, 'validarPago', (m, c) => [m[1], c.sesion_id, c.total_visto_centavos]],
  [/^\/miembros\/([^/]+)\/quitar$/, 'quitar', (m, c) => [m[1], c.sesion_id]],
  [/^\/miembros\/([^/]+)\/flotante$/, 'perdioSuLugar', (m, c) => [m[1], c.sesion_id]],
  [/^\/miembros\/([^/]+)\/pasar-cuenta$/, 'pasarCuenta', (m, c) => [m[1], c.sesion_id, c.destino_miembro_id]],
  [/^\/items\/([^/]+)\/cancelar$/, 'cancelarItem', (m, c) => [m[1], c.sesion_id]],
];

const ESQUEMA_DE: Record<string, string> = { atenderComanda: 'ComandaOp', servirComanda: 'ComandaOp', atenderLlamada: 'LlamadaOp', darEntrada: 'LlaveDada' };

/**
 * `/api/v1/admin/restaurantes/{rid}/...` de los pedidos en vivo (T-3.7) sobre el servidor simulado del personal: la
 * misma vista con `yo.persona = null` y todos los permisos. Cada respuesta se valida con Ajv contra
 * `mocks/openapi.json` (si no cumple, la prueba falla con el error de esquema).
 */
export function crearFetchPedidos(op: OpSimulado, opciones: OpcionesPedidosSimulado) {
  const peticiones: PeticionPedidos[] = [];
  const validadores = new Map<string, ReturnType<typeof validador>>();
  const comprobar = (esquema: string, valor: unknown) => {
    if (!validadores.has(esquema)) validadores.set(esquema, validador(esquema));
    const r = validadores.get(esquema)!(valor);
    if (!r.valido) throw new Error(`respuesta simulada fuera del contrato (${esquema}): ${r.errores}`);
    return valor;
  };
  const json = (estado: number, cuerpo: unknown, cabeceras: Record<string, string> = {}) =>
    new Response(cuerpo === undefined ? null : JSON.stringify(cuerpo), {
      status: estado,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store', Date: new Date().toUTCString(), ...cabeceras },
    });
  const error = (estado: number, codigo: string, mensaje = 'x', detalles: Record<string, unknown> = {}) =>
    json(estado, comprobar('ErrorRespuesta', { error: { codigo, mensaje, detalles, request_id: null } }));
  const noEncontrado = () => error(404, 'RECURSO_NO_ENCONTRADO', 'No encontramos lo que buscas.');

  const buscar: typeof fetch = async (entrada, init) => {
    const url = new URL(String(entrada), 'http://localhost');
    const cabeceras = new Headers(init?.headers);
    const metodo = (init?.method ?? 'GET').toUpperCase();
    const cuerpo = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    const etag = cabeceras.get('If-None-Match');
    const esperada = cabeceras.get(CABECERA_VERSION);
    peticiones.push({ metodo, ruta: url.pathname, cuerpo: init?.body ? cuerpo : undefined, autorizacion: cabeceras.get('Authorization'), etag });
    if (!cabeceras.get('Authorization')) return error(401, 'SIN_CREDENCIAL', 'Necesitas identificarte.');
    const m = url.pathname.match(/^\/api\/v1\/admin\/restaurantes\/([^/]+)(\/.*)$/);
    if (!m || m[1] !== opciones.rid || opciones.acceso === 'no_dueno') return noEncontrado();
    const resto = m[2]!;
    try {
      if (metodo === 'GET' && resto === '/mesas-vivo') {
        const r = await op.servicio.mesas(etag, undefined, esperada);
        if (r.sinCambios) return new Response(null, { status: 304, headers: { ETag: etag ?? '', Date: new Date().toUTCString() } });
        const datos = { ...r.datos, yo: { persona: null, restaurante: r.datos.yo.restaurante, permisos: PERMISOS_DUENO } };
        return json(200, comprobar('MesasDueno', { ...datos, personal_recibe: false }), { ETag: r.etag ?? '' });
      }
      if (metodo === 'GET' && resto === '/comandas') {
        const r = await op.servicio.comandas(etag, undefined, esperada);
        const delPiso: Record<string, string> = r.version === undefined ? {} : { [CABECERA_VERSION]: r.version };
        if (r.sinCambios) return new Response(null, { status: 304, headers: { ETag: etag ?? '', ...delPiso } });
        return json(200, comprobar('ComandasOp', r.datos), { ETag: r.etag ?? '', ...delPiso });
      }
      const detalle = resto.match(/^\/mesas-vivo\/([^/]+)$/);
      if (metodo === 'GET' && detalle) return json(200, comprobar('MesaDetalleOp', await op.servicio.mesa(detalle[1]!)));
      if (metodo === 'POST' && resto === '/linea') {
        const falla = opciones.canjeFalla?.() ?? null;
        if (falla !== null) return error(falla, 'SERVICIO_OCUPADO');
        return new Response(null, { status: 204 });
      }
      if (metodo === 'POST' && resto.startsWith('/pedidos/')) {
        const accion = resto.slice('/pedidos'.length);
        const regresar = accion.match(/^\/mesas\/([^/]+)\/regresar$/);
        if (regresar) return json(200, comprobar('MesaDetalleOp', op.regresar(regresar[1]!)));
        for (const [patron, nombre, argumentos] of ACCIONES) {
          const a = accion.match(patron);
          if (!a) continue;
          const hacer = (op.servicio as unknown as Record<string, (...x: unknown[]) => Promise<unknown>>)[nombre]!;
          return json(nombre === 'darEntrada' ? 201 : 200, comprobar(ESQUEMA_DE[nombre] ?? 'MesaDetalleOp', await op.comoDueno(() => hacer(...argumentos(a, cuerpo)))));
        }
      }
      return noEncontrado();
    } catch (e) {
      if (e instanceof ErrorApi) {
        const respuesta = error(e.estado, e.codigo, e.message, e.detalles as Record<string, unknown>);
        if (e.reintentarEn !== null) respuesta.headers.set('Retry-After', String(e.reintentarEn));
        return respuesta;
      }
      throw e;
    }
  };
  return { buscar, peticiones };
}
