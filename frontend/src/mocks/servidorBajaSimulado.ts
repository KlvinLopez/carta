import type { components } from '../compartido/api';
import type { Restaurante } from '../admin/armazon/RestauranteActivo';
import { erroresDePeticion, validador } from '../admin/gestion/utilesContrato';
import { resumenSemilla } from './servicioResumenSimulado';
import { restauranteSemilla } from './servicioAjustesSimulado';

/**
 * El servidor de la baja (T-4.47) como un `fetch` falso, para que las pruebas de T-4.48 pasen por el cliente HTTP y los
 * servicios de verdad: la URL, el método, el token en la cabecera y el cuerpo que viajan. Sólo para pruebas.
 * Lo que responde de la baja se valida contra `openapi.json`.
 */
export type Baja = components['schemas']['BajaRespuesta'];
type MesasOp = components['schemas']['MesasOp'];

export const LA_CEIBA: Restaurante = {
  ...restauranteSemilla,
  id: '00000000-0000-4000-8000-0000000000c1',
  nombre: 'La Ceiba',
  slug: 'la-ceiba',
  email: 'ana@ejemplo.mx',
};
export const BAR_NORTE: Restaurante = {
  ...restauranteSemilla,
  id: '00000000-0000-4000-8000-0000000000b2',
  nombre: 'Bar Norte',
  slug: 'bar-norte',
  email: 'ana@ejemplo.mx',
};

/** El token con el que el servidor considera que la persona acaba de entrar (`auth_time` de menos de 5 min). */
export const TOKEN_RECIENTE = 'token-reciente';

export interface Peticion {
  metodo: string;
  ruta: string;
  consulta: string;
  token: string | null;
  cuerpo: unknown;
}

export type Clave = 'restaurantes' | 'bajas' | 'baja' | 'reabrir' | 'carta' | 'mesas' | 'correo';

/**
 * Cómo falla la siguiente petición de una clave: `sin-red` (no llega), `perdida` (se aplica y la respuesta no vuelve),
 * `colgada` (nunca contesta) o una envoltura de error.
 */
export type Fallo =
  | 'sin-red'
  | 'perdida'
  | 'colgada'
  | { estado: number; codigo: string; mensaje?: string; detalles?: Record<string, unknown>; espera?: number };

/** Una mesa viva: su número y, si no es `abierta`, en qué estado va. */
export type MesaViva = number | { numero: number; estado: 'abierta' | 'cuenta_cerrada' | 'pagada' };

export interface OpcionesBajaSimulada {
  restaurantes?: Restaurante[];
  bajas?: Baja[];
  /** Las mesas vivas de cada restaurante. */
  mesasAbiertas?: Record<string, MesaViva[]>;
  /** `false`: quien entra es gerente (AC-44.2). */
  dueno?: boolean;
}

export const bajaDe = (restaurante: Restaurante, n = 1): Baja => ({
  id: `00000000-0000-4000-8000-00000000ba${String(n).padStart(2, '0')}`,
  restaurante_id: restaurante.id,
  nombre: restaurante.nombre,
  pedida_en: '2026-12-24T18:00:00Z',
  deshecha_en: null,
});

const json = (cuerpo: unknown, estado = 200, cabeceras: Record<string, string> = {}) =>
  new Response(JSON.stringify(cuerpo), { status: estado, headers: { 'Content-Type': 'application/json', ...cabeceras } });

const error = (estado: number, codigo: string, mensaje: string, detalles: Record<string, unknown> = {}, espera?: number) =>
  json({ error: { codigo, mensaje, detalles, request_id: null } }, estado, espera ? { 'Retry-After': String(espera) } : {});

const NO_EXISTE = () => error(404, 'RECURSO_NO_ENCONTRADO', 'No encontramos lo que buscas.');

function cumple<T>(esquema: string, valor: T): T {
  const r = validador(esquema)(valor);
  if (!r.valido) throw new Error(`El simulado responde fuera del contrato (${esquema}): ${r.errores}`);
  return valor;
}

const numeroDe = (mesa: MesaViva) => (typeof mesa === 'number' ? mesa : mesa.numero);

/** El archivo de `app/services/carta_csv.py`: BOM, su encabezado y todas las celdas entre comillas. */
export const CARTA_CSV =
  '\ufeff"Categoría","Platillo","Descripción","Precio","Alérgenos","Etiquetas"\r\n"Tacos","Al pastor","","28.00","",""\r\n';

const llaveDelNombre = (texto: string) =>
  texto.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().split(/\s+/).filter(Boolean).join(' ');

export function crearServidorBajaSimulado(opciones: OpcionesBajaSimulada = {}) {
  let restaurantes: Restaurante[] = [...(opciones.restaurantes ?? [LA_CEIBA])];
  /** Las vivas, que son las que el servidor lista (AC-44.9). */
  let bajas: Baja[] = [...(opciones.bajas ?? [])];
  /** Las ya reabiertas: repetir «volver a abrir» contesta con ellas. */
  const deshechas: Baja[] = [];
  /** Los apagados, para devolverlos al reabrir. */
  const apagados = new Map<string, Restaurante>();
  for (const b of bajas) apagados.set(b.restaurante_id, { ...LA_CEIBA, id: b.restaurante_id, nombre: b.nombre });
  const mesasAbiertas: Record<string, MesaViva[]> = { ...opciones.mesasAbiertas };
  let correoGuardado = 'ana@ejemplo.mx';
  const dueno = opciones.dueno ?? true;
  const peticiones: Peticion[] = [];
  const fallos: Partial<Record<Clave, Fallo[]>> = {};
  const retenidas: Partial<Record<Clave, Promise<void>>> = {};
  let n = bajas.length;

  function darDeBaja(rid: string): Baja | null {
    const existente = bajas.find((b) => b.restaurante_id === rid);
    if (existente) return existente;
    const restaurante = restaurantes.find((r) => r.id === rid);
    if (!restaurante) return null;
    const baja = bajaDe(restaurante, ++n);
    bajas = [baja, ...bajas];
    apagados.set(rid, restaurante);
    restaurantes = restaurantes.filter((r) => r.id !== rid);
    return baja;
  }

  const abierto = (rid: string) => restaurantes.some((r) => r.id === rid);

  function reabrir(bajaId: string): Baja | null {
    // Repetirlo contesta lo que ya quedó, mientras el restaurante siga abierto.
    const hecha = deshechas.find((b) => b.id === bajaId);
    if (hecha) return abierto(hecha.restaurante_id) ? hecha : null;
    const baja = bajas.find((b) => b.id === bajaId);
    if (!baja) return null;
    bajas = bajas.filter((b) => b !== baja);
    restaurantes = [...restaurantes, apagados.get(baja.restaurante_id)!];
    const deshecha = { ...baja, deshecha_en: '2026-12-24T19:00:00Z' };
    deshechas.push(deshecha);
    return deshecha;
  }

  function mesas(rid: string): MesasOp {
    const vivas = mesasAbiertas[rid] ?? [];
    const todas = [...new Set([1, 2, ...vivas.map(numeroDe)])].sort((a, b) => a - b);
    const estadoDe = (numero: number) => {
      const viva = vivas.find((v) => numeroDe(v) === numero);
      if (viva === undefined) return 'libre';
      return typeof viva === 'number' ? 'abierta' : viva.estado;
    };
    return {
      yo: { persona: null, restaurante: { id: rid, nombre: 'La Ceiba', slug: 'la-ceiba' }, permisos: [] },
      ajustes: { amarillo_min: 20, rojo_min: 40, recordatorio_min: 30 },
      mesas: todas.map((numero) => ({
        id: `00000000-0000-4000-8000-0000000000${String(numero).padStart(2, '0')}`,
        numero,
        capacidad: 4,
        estado: estadoDe(numero),
        sesion_id: estadoDe(numero) === 'libre' ? null : `00000000-0000-4000-8000-00000000f0${String(numero).padStart(2, '0')}`,
      })) as MesasOp['mesas'], // lo demás de cada mesa tiene valor por omisión; Ajv comprueba la forma
    };
  }

  function clasificar(metodo: string, ruta: string): Clave | null {
    if (ruta === '/admin/restaurantes') return 'restaurantes';
    if (ruta === '/admin/bajas') return 'bajas';
    if (metodo === 'POST' && /\/baja$/.test(ruta)) return 'baja';
    if (/\/reabrir$/.test(ruta)) return 'reabrir';
    if (/\/carta\.csv$/.test(ruta)) return 'carta';
    if (/\/mesas-vivo$/.test(ruta)) return 'mesas';
    if (/\/correo$/.test(ruta)) return 'correo';
    return null;
  }

  function responder(p: Peticion): Response {
    const { metodo, ruta } = p;
    let m: RegExpExecArray | null;
    if (!p.token) return error(401, 'SIN_CREDENCIAL', 'Necesitas iniciar sesión para hacer esto.');
    if (ruta === '/admin/restaurantes' && metodo === 'GET') return json(restaurantes);
    // A un gerente no se le listan, ni se le deja reabrir ni descargar (AC-44.2).
    if (ruta === '/admin/bajas') return json(cumple('BajasRespuesta', { bajas: dueno ? bajas : [] }));
    if ((m = /^\/admin\/restaurantes\/([^/]+)\/baja$/.exec(ruta)) && metodo === 'POST') {
      if (erroresDePeticion('DarDeBaja', p.cuerpo)) return error(422, 'PAYLOAD_INVALIDO', 'Revisa lo que escribiste.');
      const rid = m[1]!;
      if (!dueno) return NO_EXISTE();
      const yaEsta = bajas.find((b) => b.restaurante_id === rid);
      if (yaEsta) return json(cumple('BajaRespuesta', yaEsta));
      const restaurante = restaurantes.find((r) => r.id === rid);
      if (!restaurante) return NO_EXISTE();
      if (p.token !== TOKEN_RECIENTE) {
        return error(403, 'ENTRA_OTRA_VEZ', 'Por seguridad, entra otra vez con tu cuenta para dar de baja tu restaurante.');
      }
      if (llaveDelNombre((p.cuerpo as { nombre: string }).nombre) !== llaveDelNombre(restaurante.nombre)) {
        return error(409, 'NOMBRE_NO_COINCIDE', 'El nombre que escribiste no es el de este restaurante. No cambió nada.');
      }
      const abiertas = (mesasAbiertas[rid] ?? []).map(numeroDe);
      if (abiertas.length) return error(409, 'MESAS_ABIERTAS', `Primero cierra la mesa ${abiertas[0]}.`, { mesas: abiertas });
      return json(cumple('BajaRespuesta', darDeBaja(rid)!));
    }
    if ((m = /^\/admin\/bajas\/([^/]+)\/reabrir$/.exec(ruta)) && metodo === 'POST') {
      const hecha = dueno ? reabrir(m[1]!) : null;
      return hecha ? json(cumple('BajaRespuesta', hecha)) : NO_EXISTE();
    }
    if ((m = /^\/admin\/(restaurantes|bajas)\/([^/]+)\/carta\.csv$/.exec(ruta))) {
      // La del restaurante sólo con él abierto; la de la baja, sólo mientras siga apagado.
      const hay = m[1] === 'restaurantes' ? abierto(m[2]!) : bajas.some((b) => b.id === m![2]);
      if (!dueno || !hay) return NO_EXISTE();
      return new Response(CARTA_CSV, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="carta-la-ceiba.csv"',
        },
      });
    }
    if ((m = /^\/admin\/restaurantes\/([^/]+)\/mesas-vivo$/.exec(ruta))) {
      return dueno && abierto(m[1]!) ? json(cumple('MesasDueno', { ...mesas(m[1]!), personal_recibe: false })) : NO_EXISTE();
    }
    if ((m = /^\/admin\/restaurantes\/([^/]+)\/correo$/.exec(ruta))) {
      if (!abierto(m[1]!)) return NO_EXISTE();
      return json(
        cumple('CorreoRespuesta', {
          correo: correoGuardado,
          estado: 'comprobado',
          puede_cambiarlo: dueno,
          puede_mandar: false,
          puede_desde: null,
          reintentar_en_s: 0,
        }),
      );
    }
    // El resto del panel: listas vacías.
    if (/\/(categorias|platillos|mesas|personal|aparatos)$/.test(ruta)) return json([]);
    if (/\/comandas$/.test(ruta)) return json({ comandas: [], llamadas: [] });
    if (/\/resumen$/.test(ruta)) return json(resumenSemilla);
    if ((m = /^\/admin\/restaurantes\/([^/]+)$/.exec(ruta))) {
      const restaurante = restaurantes.find((r) => r.id === m![1]);
      return restaurante ? json(restaurante) : NO_EXISTE();
    }
    return NO_EXISTE();
  }

  async function fetch(url: URL | string, opciones: RequestInit = {}): Promise<Response> {
    const u = new URL(url, window.location.origin);
    const cabeceras = new Headers(opciones.headers);
    const p: Peticion = {
      metodo: opciones.method ?? 'GET',
      ruta: u.pathname.replace(/^\/api\/v1/, ''),
      consulta: u.search,
      token: cabeceras.get('Authorization')?.replace(/^Bearer /, '') ?? null,
      cuerpo: typeof opciones.body === 'string' ? (JSON.parse(opciones.body) as unknown) : undefined,
    };
    peticiones.push(p);
    const clave = clasificar(p.metodo, p.ruta);
    const fallo = clave ? fallos[clave]?.shift() : undefined;
    const espera = clave ? retenidas[clave] : undefined;
    if (espera) await espera;
    if (fallo === 'sin-red') throw new TypeError('Failed to fetch');
    if (fallo === 'colgada') {
      return new Promise<Response>((_, rechazar) => {
        opciones.signal?.addEventListener('abort', () => rechazar(new DOMException('abortada', 'AbortError')));
      });
    }
    if (fallo === 'perdida') {
      responder(p);
      throw new TypeError('Failed to fetch');
    }
    if (fallo) return error(fallo.estado, fallo.codigo, fallo.mensaje ?? 'Algo pasó.', fallo.detalles, fallo.espera);
    return responder(p);
  }

  return {
    fetch,
    peticiones,
    de: (metodo: string, ruta: RegExp) => peticiones.filter((p) => p.metodo === metodo && ruta.test(p.ruta)),
    fallar: (clave: Clave, ...veces: Fallo[]) => {
      (fallos[clave] ??= []).push(...veces);
    },
    /** Detiene la respuesta de una clave hasta llamar a lo que devuelve. */
    retener: (clave: Clave) => {
      let soltar = () => {};
      retenidas[clave] = new Promise<void>((ok) => (soltar = ok));
      return () => {
        delete retenidas[clave];
        soltar();
      };
    },
    mesas: (rid: string, vivas: MesaViva[]) => {
      mesasAbiertas[rid] = vivas;
    },
    /** Otra persona cambió el correo: lo dice `/correo` y aquí el restaurante todavía no se releyó. */
    correo: (nuevo: string) => {
      correoGuardado = nuevo;
    },
    /** Lo que otra pestaña hizo sin que ésta se entere. */
    darDeBaja,
    reabrir,
    vivos: () => restaurantes.map((r) => r.nombre),
    dadosDeBaja: () => bajas.map((b) => b.nombre),
  };
}
