import { ErrorApi } from '../compartido/http';
import type { FaseMesa } from '../comensal/canal/fase';
import { erroresDePeticion, validador } from '../admin/gestion/utilesContrato';
import { crearServidorDeLineas, type OpcionesLineas } from './lineaSimulada';
import { comoCompara, type Salida } from './mesaQueSeVe';
import type {
  DatosUnirse,
  DudaDeLaMesa,
  EntrarRespuesta,
  LlaveDada,
  MesaVista,
  MiembroDeSesion,
  MiembroRespuesta,
  RespuestaEstado,
  ServicioEntrada,
  SesionEstado,
} from '../comensal/entrada/servicio';

export const CODIGO_SEMILLA = 'Jx3k9QwLmN2pR7sT4vY8zA';
export const MAX_MIEMBROS = 12;
/** Los 12 de `app/services/sesion.py::COLORES`: `#RRGGBB` en mayúsculas, uno por miembro. */
export const COLORES = [
  '#4F1728',
  '#B8860B',
  '#2F5D50',
  '#C2562E',
  '#3B4A7A',
  '#8A5A83',
  '#5E7D3A',
  '#A63D40',
  '#2D6E8E',
  '#7A5230',
  '#6B2D3E',
  '#4E5D6C',
];
const PALABRAS_BLOQUEADAS = ['tonto', 'caca'];
/** Como `app/schemas/sesion.py`: el «●» con que Carta numera a dos con el mismo nombre no se puede escribir. */
const PUNTO_DE_NUMERACION = /[●•⬤⚫][\uFE0E\uFE0F]*/g;
let comprobarEstado: ReturnType<typeof validador> | null = null;

/** Quién es este teléfono en la otra mesa (AC-34.6) y qué sesión es ésa. */
export const SESION_DE_LA_OTRA = '00000000-0000-4000-8000-000000770000';
export const MIEMBRO_EN_LA_OTRA = '00000000-0000-4000-8000-000000770001';

type Metodo = Exclude<keyof ServicioEntrada, 'abrirLinea'>;

export interface OpcionesEntradaSimulado {
  /** Cuánto adelanta el reloj del servidor al del teléfono. */
  desfaseDelServidorMs?: number;
  /** Código de la mesa que existe; cualquier otro da 404 `MESA_NO_ENCONTRADA`. */
  codigo?: string;
  numeroMesa?: number;
  restaurante?: { nombre: string; slug?: string; logo_url?: string | null };
  /** Comensales ya sentados antes de entrar. */
  ocupados?: number;
  /** AC-34.6: el pase de este teléfono es de **otra** mesa, donde sigue sentado con su orden confirmada, y escanea ésta. */
  otraMesa?: { numero: number; restaurante?: { nombre: string; slug: string } };
  /** Falla siempre ese método. */
  errores?: Partial<Record<Metodo, ErrorApi>>;
  /**
   * La línea de avisos (`GET /p/sesion/eventos`). Por omisión `no_existe` (404): es una elección de estas pruebas
   * para ejercitar el modo degradado (sondeo de 3 s armando), no lo que hace el servidor, que ya tiene la ruta real
   * (T-3.20). Las pruebas del canal piden `{ modo: 'normal' }`.
   */
  linea?: OpcionesLineas;
  /**
   * `legado` (por omisión): el teléfono ya es comensal en cuanto escanea (`ver` dice `soy_comensal: true` y `entrar` sienta a
   * quien llegue), como antes de la Spec 004: las pruebas de lo que sigue igual no cambian. `llave`: el servidor de la Spec 004
   * (T-4.22): `ver` no escribe nada, `entrar` sin llave sólo reanuda y a la mesa se une con `unirse`.
   */
  modo?: 'legado' | 'llave';
  variante?: 'segura' | 'comoda';
  /** `abierto` de `ver` (AC-42.26): `false` fuera del horario. */
  abierto?: boolean;
  /** Llena `unido_en` de cada comensal (AC-42.15): sólo lo hace el servidor de T-4.23; el modo `llave` lo trae. */
  conUnidoEn?: boolean;
  /**
   * `estado` dice de qué restaurante es la mesa, como el servidor desde T-4.145. Con `false` responde como una API de antes
   * (durante un despliegue o tras volver de versión): así corre `recargar-en-la-mesa.test.tsx`.
   */
  conRestaurante?: boolean;
  /**
   * Compara la mesa que se veía con la del pase y dice de qué sesión hablan «Ya estás en otra mesa» y el «ya no estás» de
   * `estado`, como el servidor desde T-4.146 (AC-34.7). `false`: una API de antes.
   */
  comparaLaMesa?: boolean;
  /** Con qué número empieza su sesión: dos mesas simuladas a la vez no pueden ser la misma. */
  primeraSesion?: number;
  /** Desde qué número cuentan sus comensales: con varias mesas, para que ninguno tenga el id de otro, como en la base. */
  primerMiembro?: number;
}

/** La llave en curso del servidor simulado: sus cifras y su secreto (lo que lleva el QR tras el `#`). */
export interface LlaveSimulada {
  cifras: string;
  secreto: string;
  cupo: number;
}

/**
 * Para las pruebas que arman a mano un `ServicioEntrada` sólo con lo que ejercitan: escanear como antes de la Spec 004
 * (`ver` dice que ya es comensal, así que `entrar` corre) y nada de llaves.
 */
export const sinLlaves: Pick<ServicioEntrada, 'ver' | 'unirse' | 'agregar' | 'noLoConozco'> = {
  async ver() {
    return { mesa_numero: 7, restaurante: { nombre: 'La Ceiba', slug: 'la-ceiba' }, abierto: true, variante: 'segura', soy_comensal: true };
  },
  async unirse() {
    throw errorSimulado(404, 'RUTA_NO_ENCONTRADA', 'No existe.');
  },
  async agregar() {
    throw errorSimulado(404, 'RUTA_NO_ENCONTRADA', 'No existe.');
  },
  async noLoConozco() {
    throw errorSimulado(404, 'RUTA_NO_ENCONTRADA', 'No existe.');
  },
};

/** Cuerpo de error con la envoltura del contrato. */
export function errorSimulado(estado: number, codigo: string, mensaje = 'Mensaje del servidor.', reintentarEn: number | null = null) {
  return new ErrorApi(estado, codigo, mensaje, {}, 'req-simulado', reintentarEn);
}

/** Cuerpo JSON que el servidor mandaría para ese error (la envoltura `ErrorRespuesta` del contrato). */
export function cuerpoDeError(e: ErrorApi) {
  return { error: { codigo: e.codigo, mensaje: e.message, detalles: e.detalles, request_id: e.requestId } };
}

/**
 * Servicio en memoria con la forma del contrato (`app/schemas/sesion.py`) y las reglas de
 * `app/services/sesion.py`: 12 miembros como máximo (409), alias de 1–24 puntos de código con lista
 * de bloqueo (422), una cookie vencida da 401 y volver a entrar crea un comensal nuevo, una sesión
 * cerrada da 410 en `estado` y `entrar` abre una nueva.
 */
export function crearServicioEntradaSimulado(opciones: OpcionesEntradaSimulado = {}) {
  const codigo = opciones.codigo ?? CODIGO_SEMILLA;
  let sesionN = opciones.primeraSesion ?? 1;
  let miembroN = opciones.primerMiembro ?? 0;
  let miembros: MiembroDeSesion[] = [];
  let yo: string | null = null; // la «cookie»: id del miembro, o null si no hay
  let cerrada = false;
  let version = 0;
  let retirado = false;
  let cargosPorPagar: string | null = null;
  const modoLlave = opciones.modo === 'llave';
  let llaveVigente: (LlaveSimulada & { usadas: number }) | null = null;
  let llavesDadas = 0;
  /** Las cifras de las llaves que ya no están en curso: el servidor las reconoce y dice `LLAVE_VENCIDA` (I3 de `llaves.por_cifras`). */
  const cifrasDeAntes = new Set<string>();
  const ponerLlave = (llave: LlaveSimulada | null) => {
    if (llaveVigente) cifrasDeAntes.add(llaveVigente.cifras);
    llaveVigente = llave && { ...llave, usadas: 0 };
  };
  const llaveVencida = () => errorSimulado(409, 'LLAVE_VENCIDA', 'Esta entrada ya no vale. Pide que te den otra.');
  /** Lo que subió a la orden de quien se unió y lo que el servidor dijo que no subía. */
  let subidos: DatosUnirse['orden'] = [];
  let noSubenIds: string[] = [];
  /** `Idempotency-Key` → la respuesta guardada: repetir la clave no gasta otro lugar (I1). */
  const respuestasPorClave = new Map<string, EntrarRespuesta>();
  let dudasFijas: DudaDeLaMesa[] | undefined;
  let resultadoNoLoConozco: 'avisado' | 'ya_avisado' | 'retirado' | 'con_el_personal' = 'avisado';
  const noLoConozcoAvisados = new Set<string>();
  let comodaAbierta = false;
  /** La última llamada de la mesa (`llamada_en`, AC-50.15) y lo que el reloj del servidor le lleva al del teléfono. */
  let llamadaEn: string | null = null;
  let desfase = opciones.desfaseDelServidorMs ?? 0;
  /**
   * La otra mesa (AC-34.6). `pase` dice de cuál de las dos es la cookie que tiene el teléfono: tras una respuesta perdida sigue
   * siendo la de antes aunque el servidor ya lo haya cambiado (`cambio` es esa entrada, que el pase de antes vuelve a recoger).
   */
  const otra = opciones.otraMesa
    ? { numero: opciones.otraMesa.numero, restaurante: opciones.otraMesa.restaurante ?? { nombre: opciones.restaurante?.nombre ?? 'La Ceiba', slug: opciones.restaurante?.slug ?? 'la-ceiba' }, estado: 'dentro' as 'dentro' | 'fuera' | 'cerrada' }
    : null;
  let pase: 'otra' | 'esta' = otra ? 'otra' : 'esta';
  let cambio: EntrarRespuesta | null = null;
  let cerrandoCuenta = false;
  /** Cómo se pierde la próxima respuesta de `unirse`: con la acción ya hecha, sin nada o con la cookie nueva y el cuerpo cortado. */
  let perdida: 'entera' | 'sin_cuerpo' | null = null;
  const llamadas: { metodo: Metodo; argumentos: unknown[] }[] = [];
  const pendientes: Partial<Record<Metodo, ErrorApi[]>> = {};
  const retenidas: Partial<Record<Metodo, Promise<void>>> = {};
  const restaurante = {
    id: '00000000-0000-4000-8000-0000000a0001',
    nombre: opciones.restaurante?.nombre ?? 'La Ceiba',
    slug: opciones.restaurante?.slug ?? 'la-ceiba',
    logo_url: opciones.restaurante?.logo_url ?? null,
    tema: 'vino',
  };

  function sentar(): MiembroDeSesion {
    miembroN += 1;
    const m: MiembroDeSesion = {
      id: `00000000-0000-4000-8000-${String(miembroN).padStart(12, '0')}`,
      alias: `Comensal ${miembros.length + 1}`,
      color_avatar: COLORES[(miembroN - 1) % COLORES.length]!,
      rol: miembros.length === 0 ? 'host' : 'miembro',
      estado: 'armando',
      ...(modoLlave || opciones.conUnidoEn ? { unido_en: new Date().toISOString() } : {}),
    };
    miembros = [...miembros, m];
    version += 1;
    return m;
  }
  for (let i = 0; i < (opciones.ocupados ?? 0); i += 1) sentar();

  async function registrar(metodo: Metodo, ...argumentos: unknown[]) {
    llamadas.push({ metodo, argumentos });
    await retenidas[metodo];
    const fallo = pendientes[metodo]?.shift() ?? opciones.errores?.[metodo];
    if (fallo) throw fallo;
  }

  const idSesion = () => `00000000-0000-4000-8000-${String(900000000000 + sesionN)}`;
  const resumenMiembro = (m: MiembroDeSesion): MiembroRespuesta => ({ id: m.id, alias: m.alias, color_avatar: m.color_avatar, rol: m.rol });
  /** Fase de la mesa que el servidor simulado reporta (T-3.2 y T-3.8 llenan las demás en el real). */
  let fase: FaseMesa | 'otra_ronda_con_comanda_atendida' = 'armando';
  /** T-3.5: lo que el servidor real llenará con T-3.2 (mi orden, las rondas y los ítems de los demás). */
  let miOrdenFija: SesionEstado['mi_orden'] | undefined;
  let comandasFijas: SesionEstado['comandas'] | undefined;
  const datosDeMiembro = new Map<string, Partial<Pick<MiembroDeSesion, 'alias' | 'items' | 'estado' | 'unido_en'>>>();
  /** Las cuentas que quedaron en la mesa (T-4.52); quien la dejó sale como `flotante` y, cuando alguien la paga, ya no sale. */
  let cuentasEnLaMesa: NonNullable<SesionEstado['cuentas_en_la_mesa']> = [];
  const yaRetirados = new Set<string>();
  const comandasDeFase = (): NonNullable<SesionEstado['comandas']> => {
    const estado = {
      armando: null,
      esperando_comanda: 'abierta',
      otra_ronda_con_comanda_atendida: 'atendida',
      servida: 'servida',
      cuenta_cerrada: 'servida',
      pagada: 'servida',
    }[fase];
    return estado ? [{ id: '00000000-0000-4000-8000-0000000c0001', secuencia: 1, estado: estado as 'abierta', creada_en: '2026-11-30T20:15:00Z' }] : [];
  };
  const etagDe = () => (pase === 'otra' ? `"otra-${version}-${otra?.estado}"` : `"${sesionN}-${version}-${yo}"`);
  const lineas = crearServidorDeLineas(etagDe, { modo: 'no_existe', ...opciones.linea });
  /** Una escritura confirmada: el disparador de la base avisa a las líneas abiertas (ADR-018). */
  const avisar = () => lineas.avisar();

  const sesionResumen = () => ({
    id: idSesion(),
    estado: 'activa' as const,
    mesa: { numero: opciones.numeroMesa ?? 7, capacidad: 4 },
    restaurante,
  });
  const llaveNecesaria = () =>
    new ErrorApi(409, 'LLAVE_NECESARIA', 'Para pedir desde tu teléfono, tu mesero te da la entrada a tu mesa.', { restaurante: { nombre: restaurante.nombre, slug: restaurante.slug } }, 'req-simulado', null);

  /** Los detalles de `SESION_LLENA` y `MESA_CERRANDO_CUENTA`: en un cambio de mesa dicen también cuál no lo aceptó. */
  const detallesDeEsta = (enCambio: boolean) => ({ restaurante: { nombre: restaurante.nombre, slug: restaurante.slug }, ...(enCambio ? { mesa_numero: opciones.numeroMesa ?? 7 } : {}) });
  const sigueEnLaOtra = () => pase === 'otra' && otra?.estado === 'dentro';
  /** El número de la mesa en la que sigue quien tiene este pase; tras una respuesta perdida, el servidor lo sigue hasta ésta. */
  const dondeSigue = () => (sigueEnLaOtra() ? otra!.numero : pase === 'otra' && cambio ? (opciones.numeroMesa ?? 7) : null);
  /** Todo rechazo del servicio a «Cambiarme» dice dónde sigue (AC-34.6); el límite y la validación responden antes de mirarlo. */
  const conDondeSigue = (error: unknown): unknown => {
    const sigue = dondeSigue();
    if (!(error instanceof ErrorApi) || sigue === null || error.estado < 400 || error.estado >= 500 || error.estado === 408 || error.estado === 429 || error.codigo === 'PAYLOAD_INVALIDO') return error;
    return new ErrorApi(error.estado, error.codigo, error.message, { ...error.detalles, sigue_en_mesa: sigue }, error.requestId, error.reintentarEn);
  };
  /** De qué sesión habla un rechazo; una API de antes no lo dice. */
  const deLaSesion = (id: string) => (opciones.comparaLaMesa === false ? {} : { sesion_id: id });
  /** El 410 y el 403 de `GET /p/sesion`. */
  const yaNoEsta = (porque: 'cerrada' | 'fuera', id: string) =>
    porque === 'cerrada'
      ? new ErrorApi(410, 'SESION_CERRADA', 'La mesa se cerró.', deLaSesion(id), 'req-simulado', null)
      : new ErrorApi(403, 'FUERA_DE_LA_MESA', 'Ya no estás en la mesa.', deLaSesion(id), 'req-simulado', null);
  const yaEnOtraMesa = () =>
    new ErrorApi(409, 'YA_EN_OTRA_MESA', `Ya estás en la mesa ${otra!.numero} de ${otra!.restaurante.nombre}.`, { mesa_numero: otra!.numero, restaurante: otra!.restaurante, puede_cambiarse: cargosPorPagar === null, puede_llamar: true, ...deLaSesion(SESION_DE_LA_OTRA) }, 'req-simulado', null);
  /** `GET /p/sesion` con el pase de la otra mesa: su lugar y su orden confirmada, o que ya no está ahí. */
  function estadoDeLaOtra(etag: string | null): RespuestaEstado {
    if (otra!.estado !== 'dentro') throw yaNoEsta(otra!.estado, SESION_DE_LA_OTRA);
    if (etag === etagDe()) return { sinCambios: true };
    const items = [{ id: '00000000-0000-4000-8000-0000000e0077', platillo_id: '00000000-0000-4000-8000-0000000f0001', nombre: 'Tacos de canasta', cantidad: 2, notas: null, precio_unitario: 45, subtotal: 90 }];
    return {
      sinCambios: false,
      etag: etagDe(),
      estado: {
        id: SESION_DE_LA_OTRA,
        estado: 'activa',
        mesa: { numero: otra!.numero, capacidad: 4 },
        yo: MIEMBRO_EN_LA_OTRA,
        total_miembros: 2,
        listos: 1,
        miembros: [
          { id: MIEMBRO_EN_LA_OTRA, alias: 'Ana', color_avatar: COLORES[1]!, rol: 'host', estado: 'listo' },
          { id: '00000000-0000-4000-8000-000000770002', alias: 'Beto', color_avatar: COLORES[2]!, rol: 'miembro', estado: 'armando' },
        ],
        ...(opciones.conRestaurante !== false ? { restaurante: { id: '00000000-0000-4000-8000-0000000a0077', logo_url: null, tema: 'vino', ...otra!.restaurante } } : {}),
        comandas: [],
        mi_orden: { id: '00000000-0000-4000-8000-0000000d0077', estado: 'confirmada', items, subtotal: 90 },
      },
    };
  }

  /** La respuesta de una entrada llega al teléfono con su cookie, o se pierde por el camino con todo ya hecho. */
  function entregar(respuesta: EntrarRespuesta): EntrarRespuesta {
    const comoSePierde = perdida;
    perdida = null;
    if (comoSePierde !== 'entera') pase = 'esta';
    if (comoSePierde === 'entera') throw errorSimulado(0, 'SIN_RED', 'Sin red.');
    if (comoSePierde === 'sin_cuerpo') throw errorSimulado(200, 'RESPUESTA_INVALIDA', 'Algo salió mal.');
    return structuredClone(respuesta);
  }

  /** Toda escritura que salió del teléfono, con la mesa que se veía. */
  const salidas: Salida[] = [];
  const unirse: ServicioEntrada['unirse'] = async (datos, clave, signal, como) => {
    salidas.push({ metodo: 'unirse', sesion: como?.sesion });
    await registrar('unirse', datos, clave);
    if (signal?.aborted) throw new DOMException('cancelado', 'AbortError');
    // Lo que el teléfono manda cumple el contrato (`EntrarCuerpo`), también aquí.
    const cuerpo = { codigo_mesa: datos.llave === undefined ? datos.codigo : undefined, cifras: datos.cifras, llave: datos.llave, minutos_menu: datos.minutosMenu, orden: datos.orden, cambiarme: datos.cambiarme };
    const problemas = erroresDePeticion('EntrarCuerpo', JSON.parse(JSON.stringify(cuerpo)));
    if (problemas) throw new ErrorApi(422, 'PAYLOAD_INVALIDO', 'Dato inválido.', { errores: problemas }, 'req-simulado', null);
    const previa = respuestasPorClave.get(clave) ?? (pase === 'otra' ? cambio : null);
    if (previa) return entregar(previa); // ya se había hecho: la misma entrada, sin gastar otro lugar
    if (datos.llave === undefined && datos.codigo !== codigo) throw errorSimulado(404, 'MESA_NO_ENCONTRADA', 'No encontramos esta mesa.');
    const seCambia = sigueEnLaOtra();
    // Antes de mirar la llave, como el servidor: no pidió cambiarse, o la que veía no es la que dejaría (AC-34.7).
    const viaOtra = opciones.comparaLaMesa !== false && como?.sesion !== undefined && como.sesion !== SESION_DE_LA_OTRA;
    if (seCambia && (!datos.cambiarme || viaOtra)) throw yaEnOtraMesa();
    let actual = pase === 'otra' ? undefined : miembros.find((m) => m.id === yo);
    if (!actual) {
      if (datos.llave !== undefined) {
        if (!llaveVigente || llaveVigente.secreto !== datos.llave || llaveVigente.usadas >= llaveVigente.cupo) throw llaveVencida();
      } else if (datos.cifras !== undefined) {
        const cifras = datos.cifras.replace(/[\s-]/g, '');
        const esLaVigente = llaveVigente?.cifras === cifras;
        if (esLaVigente ? llaveVigente!.usadas >= llaveVigente!.cupo : cifrasDeAntes.has(cifras)) throw llaveVencida();
        if (!esLaVigente) throw errorSimulado(409, 'CODIGO_INCORRECTO', 'Ese código no es.');
      } else if (!(opciones.variante === 'comoda' && comodaAbierta)) {
        throw llaveNecesaria();
      }
      if (cerrada) {
        sesionN += 1;
        miembros = [];
        cerrada = false;
        yo = null;
      }
      if (cerrandoCuenta) throw new ErrorApi(409, 'MESA_CERRANDO_CUENTA', 'Esta mesa está cerrando su cuenta; habla con tu mesero.', detallesDeEsta(seCambia), 'req-simulado', null);
      if (miembros.length >= MAX_MIEMBROS) throw new ErrorApi(409, 'SESION_LLENA', 'La mesa está llena.', detallesDeEsta(seCambia), 'req-simulado', null);
      if (seCambia) {
        // Esta mesa ya lo aceptó; sólo ahora sale de la otra, y si algo se lo impide no cambió nada en ninguna.
        if (cargosPorPagar) throw new ErrorApi(409, 'CARGOS_SIN_PAGAR', cargosPorPagar, { restaurante: { nombre: otra!.restaurante.nombre } }, 'req-simulado', null);
        otra!.estado = 'fuera';
      }
      if (llaveVigente && (datos.llave !== undefined || datos.cifras !== undefined)) llaveVigente.usadas += 1;
      actual = sentar();
      yo = actual.id;
      avisar();
    }
    subidos = datos.orden.filter((i) => !noSubenIds.includes(i.platillo_id));
    const respuesta: EntrarRespuesta = {
      sesion: sesionResumen(),
      miembro: resumenMiembro(actual),
      no_subieron: datos.orden.filter((i) => noSubenIds.includes(i.platillo_id)).map((i) => i.platillo_id),
    };
    respuestasPorClave.set(clave, structuredClone(respuesta));
    if (seCambia) cambio = structuredClone(respuesta);
    return entregar(respuesta);
  };

  const servicio: ServicioEntrada = {
    async ver(c, signal) {
      await registrar('ver', c);
      if (signal?.aborted) throw new DOMException('cancelado', 'AbortError');
      if (c !== codigo) throw errorSimulado(404, 'MESA_NO_ENCONTRADA', 'No encontramos esta mesa.');
      const vista: MesaVista = {
        mesa_numero: opciones.numeroMesa ?? 7,
        restaurante: { nombre: restaurante.nombre, slug: restaurante.slug },
        abierto: opciones.abierto ?? true,
        variante: opciones.variante ?? 'segura',
        // Antes de la Spec 004 escanear era entrar: el modo `legado` deja a las pruebas de lo que sigue igual como estaban.
        soy_comensal: pase === 'otra' ? cambio !== null : modoLlave ? !cerrada && !retirado && miembros.some((m) => m.id === yo) : true,
      };
      return vista;
    },
    async unirse(datos, clave, signal, como) {
      try {
        return await unirse(datos, clave, signal, como);
      } catch (error) {
        throw datos.cambiarme ? conDondeSigue(error) : error;
      }
    },
    async agregar() {
      await registrar('agregar');
      if (cerrada) throw errorSimulado(410, 'SESION_CERRADA', 'La mesa se cerró.');
      if (retirado) throw errorSimulado(403, 'FUERA_DE_LA_MESA', 'Ya no estás en la mesa.');
      if (!yo || !miembros.some((m) => m.id === yo)) throw errorSimulado(401, 'TOKEN_EXPIRADO', 'Tu sesión venció.');
      llavesDadas += 1;
      const cifras = String(731900 + llavesDadas).padStart(6, '0');
      const secreto = `secreto-de-la-llave-${llavesDadas}-aaaaaaaa`;
      ponerLlave({ cifras, secreto, cupo: 1 });
      const dada: LlaveDada = {
        cifras,
        enlace: `https://carta.example/m/llave#${secreto}`,
        vence_en: new Date(Date.now() + 120_000).toISOString(),
        cupo: 1,
        entradas: 0,
        mesa_numero: opciones.numeroMesa ?? 7,
      };
      return dada;
    },
    async noLoConozco(miembroId) {
      await registrar('noLoConozco', miembroId);
      if (cerrada) throw errorSimulado(410, 'SESION_CERRADA', 'La mesa se cerró.');
      if (!yo || !miembros.some((m) => m.id === yo)) throw errorSimulado(401, 'TOKEN_EXPIRADO', 'Tu sesión venció.');
      if (miembroId === yo) throw errorSimulado(409, 'SOBRE_TI_MISMO', 'No puedes decir eso de ti.');
      if (!miembros.some((m) => m.id === miembroId)) throw errorSimulado(404, 'MIEMBRO_NO_ENCONTRADO', 'No encontramos a esa persona.');
      const ya = noLoConozcoAvisados.has(miembroId);
      noLoConozcoAvisados.add(miembroId);
      return { resultado: resultadoNoLoConozco === 'avisado' && ya ? 'ya_avisado' : resultadoNoLoConozco };
    },
    async entrar(c, signal) {
      await registrar('entrar', c);
      // Como el cliente real: una entrada cancelada nunca llega a crear al comensal.
      if (signal?.aborted) throw new DOMException('cancelado', 'AbortError');
      if (c !== codigo) throw errorSimulado(404, 'MESA_NO_ENCONTRADA', 'No encontramos esta mesa.');
      if (pase === 'otra') {
        if (cambio) return entregar(cambio); // el pase de antes recoge la entrada que no llegó
        if (sigueEnLaOtra()) throw yaEnOtraMesa();
        throw llaveNecesaria();
      }
      if (modoLlave) {
        // Spec 004: sin llave `entrar` sólo reanuda a quien ya es comensal de esta mesa.
        const propio = miembros.find((m) => m.id === yo);
        if (!propio) throw llaveNecesaria();
        return structuredClone({ sesion: sesionResumen(), miembro: resumenMiembro(propio), no_subieron: [] });
      }
      if (cerrada) {
        sesionN += 1;
        miembros = [];
        cerrada = false;
        yo = null;
      }
      let actual = miembros.find((m) => m.id === yo);
      if (!actual) {
        if (miembros.length >= MAX_MIEMBROS) throw errorSimulado(409, 'SESION_LLENA', 'La mesa está llena.');
        actual = sentar();
        yo = actual.id;
        avisar();
      }
      const respuesta: EntrarRespuesta = {
        sesion: {
          id: idSesion(),
          estado: 'activa',
          mesa: { numero: opciones.numeroMesa ?? 7, capacidad: 4 },
          restaurante,
        },
        miembro: resumenMiembro(actual),
      };
      return structuredClone(respuesta);
    },
    async estado(etag): Promise<RespuestaEstado> {
      await registrar('estado', etag);
      if (pase === 'otra') return estadoDeLaOtra(etag);
      if (cerrada || retirado) throw yaNoEsta(cerrada ? 'cerrada' : 'fuera', idSesion());
      if (!yo || !miembros.some((m) => m.id === yo)) throw errorSimulado(401, 'TOKEN_EXPIRADO', 'Tu sesión venció.');
      const actual = etagDe();
      if (etag === actual) return { sinCambios: true };
      const flotantes = new Set(cuentasEnLaMesa.map((c) => c.miembro_id));
      const enLaMesa = miembros.filter((m) => !flotantes.has(m.id) && !yaRetirados.has(m.id));
      const cuerpo: SesionEstado = {
        id: idSesion(),
        estado: 'activa',
        mesa: { numero: opciones.numeroMesa ?? 7, capacidad: 4 },
        ...(opciones.conRestaurante !== false ? { restaurante: { ...restaurante } } : {}),
        yo,
        total_miembros: enLaMesa.length,
        listos: enLaMesa.filter((m) => (datosDeMiembro.get(m.id)?.estado ?? m.estado) === 'listo').length,
        miembros: structuredClone(miembros)
          .filter((m) => !yaRetirados.has(m.id))
          .map((m) => {
            const propio = { ...m, ...datosDeMiembro.get(m.id) };
            if (flotantes.has(m.id)) return { ...propio, estado: 'flotante' as const, items: null };
            return m.id === yo && (fase === 'cuenta_cerrada' || fase === 'pagada') ? { ...propio, estado: fase } : propio;
          }),
        cuentas_en_la_mesa: structuredClone(cuentasEnLaMesa),
        llamada_en: llamadaEn,
        comandas: comandasFijas ?? comandasDeFase(),
        ...(dudasFijas ? { dudas: structuredClone(dudasFijas) } : {}),
        mi_orden:
          miOrdenFija !== undefined
            ? miOrdenFija
            : fase === 'otra_ronda_con_comanda_atendida'
            ? {
                id: '00000000-0000-4000-8000-0000000d0001',
                estado: 'armando',
                items: [
                  {
                    id: '00000000-0000-4000-8000-0000000e0001',
                    platillo_id: '00000000-0000-4000-8000-0000000f0001',
                    nombre: 'Enchiladas suizas',
                    cantidad: 1,
                    notas: null,
                    precio_unitario: 145,
                    subtotal: 145,
                  },
                ],
                subtotal: 145,
              }
            : null,
      };
      // Con cuentas en la mesa, la respuesta también cumple el contrato.
      if (cuentasEnLaMesa.length > 0) {
        comprobarEstado ??= validador('SesionEstado');
        const { valido, errores } = comprobarEstado(cuerpo);
        if (!valido) throw new Error(`El estado simulado no cumple el contrato: ${errores}`);
      }
      return { sinCambios: false, estado: cuerpo, etag: actual, fecha: Date.now() + desfase };
    },
    async cambiarAlias(alias) {
      await registrar('cambiarAlias', alias);
      // El orden del servidor: el esquema, la lista de bloqueo, la sesión y, al final, si sigue en la mesa (T-4.52).
      const nuevo = alias.replace(PUNTO_DE_NUMERACION, '').trim();
      const largo = [...nuevo].length;
      if (largo < 1 || largo > 24) throw errorSimulado(422, 'PAYLOAD_INVALIDO', 'Dato inválido.');
      if (PALABRAS_BLOQUEADAS.some((p) => nuevo.toLowerCase().includes(p))) {
        throw errorSimulado(422, 'ALIAS_NO_PERMITIDO', 'Ese nombre no está permitido.');
      }
      if (cerrada) throw errorSimulado(410, 'SESION_CERRADA', 'La mesa se cerró.');
      const m = miembros.find((x) => x.id === yo);
      if (!m) throw errorSimulado(401, 'TOKEN_EXPIRADO', 'Tu sesión venció.');
      if (retirado || yaRetirados.has(m.id) || cuentasEnLaMesa.some((c) => c.miembro_id === m.id)) {
        throw errorSimulado(403, 'FUERA_DE_LA_MESA', 'Ya no estás en esta mesa; habla con tu mesero si es un error.');
      }
      m.alias = nuevo;
      version += 1;
      avisar();
      return resumenMiembro(m);
    },
    async salir() {
      await registrar('salir');
      if (cerrada) throw errorSimulado(410, 'SESION_CERRADA', 'La mesa se cerró.');
      if (cargosPorPagar) {
        throw new ErrorApi(409, 'CARGOS_SIN_PAGAR', cargosPorPagar, { restaurante: { nombre: restaurante.nombre } }, 'req-simulado', null);
      }
      if (pase === 'otra') {
        otra!.estado = 'fuera';
        return;
      }
      retirado = true;
      version += 1;
      lineas.terminar('retirado');
    },
    abrirLinea() {
      return lineas.abrir('/api/v1/p/sesion/eventos');
    },
  };
  const sesionDelPase = () => (opciones.comparaLaMesa === false ? null : pase === 'otra' ? SESION_DE_LA_OTRA : idSesion());
  comoCompara(servicio, { agregar: 0, noLoConozco: 1, cambiarAlias: 1, salir: 0 }, sesionDelPase, salidas);

  return {
    servicio,
    llamadas,
    /** Toda escritura de la mesa que salió del teléfono, también las que el servidor rechazó por ser de otra. */
    salidas,
    /** De qué sesión es el pase; `null` si este servidor no compara (una API de antes). */
    sesionDelPase,
    sesion: idSesion,
    /** La mesa se cierra (el personal la liberó o la marcó limpia): `estado` da 410. */
    cerrar() {
      cerrada = true;
      lineas.terminar('sesion_cerrada');
    },
    /** El token de 6 h venció con la mesa viva: `estado` da 401 y volver a entrar crea un miembro nuevo. */
    expirarToken() {
      yo = null;
    },
    /** Otro comensal se sienta (cambia el estado de la mesa). */
    sentarOtro() {
      const m = sentar();
      avisar();
      return m;
    },
    /** El lado del servidor de las líneas: cambiar su modo, latir, cortar, mandar `fin`. */
    lineas,
    /** La mesa pasa a otra fase (comanda enviada, servida, su cuenta cerrada o pagada) y se avisa. */
    fijarFase(f: FaseMesa | 'otra_ronda_con_comanda_atendida') {
      fase = f;
      version += 1;
      avisar();
    },
    /** La hora que tiene el servidor (la de la cabecera `Date` y la de las llamadas). */
    horaDelServidor: () => Date.now() + desfase,
    /** El reloj del servidor contra el del teléfono, desde la siguiente lectura. */
    fijarDesfase(ms: number) {
      desfase = ms;
    },
    /** Alguien de la mesa llamó al mesero: cambia `llamada_en` (y el `ETag`) y se avisa. */
    fijarLlamada(cuando: string | null = new Date(Date.now() + desfase).toISOString(), conAviso = true) {
      llamadaEn = cuando;
      version += 1;
      if (conAviso) avisar();
    },
    /** El servidor entrega mi orden con el estado (`mi_orden`) y se avisa por la línea; sin aviso, sólo se sabe leyendo. */
    fijarMiOrden(orden: SesionEstado['mi_orden'], conAviso = true) {
      miOrdenFija = orden;
      version += 1;
      if (conAviso) avisar();
    },
    fijarComandas(comandas: SesionEstado['comandas']) {
      comandasFijas = comandas;
      version += 1;
      avisar();
    },
    /** Lo que los demás ven de un miembro: su estado y su orden en modo consulta (F3-1). */
    fijarMiembro(id: string, datos: Partial<Pick<MiembroDeSesion, 'alias' | 'items' | 'estado' | 'unido_en'>>) {
      datosDeMiembro.set(id, { ...datosDeMiembro.get(id), ...datos });
      version += 1;
      avisar();
    },
    /** Las cuentas que quedaron en la mesa (`cuentas_en_la_mesa`); quien sale de la lista ya no está en la mesa. */
    fijarCuentasEnLaMesa(cuentas: NonNullable<SesionEstado['cuentas_en_la_mesa']>) {
      const quedan = new Set(cuentas.map((c) => c.miembro_id));
      for (const c of cuentasEnLaMesa) if (!quedan.has(c.miembro_id)) yaRetirados.add(c.miembro_id);
      for (const c of cuentas) yaRetirados.delete(c.miembro_id);
      cuentasEnLaMesa = structuredClone(cuentas);
      version += 1;
      avisar();
    },
    /** El dueño cambió el nombre, el logo o la dirección con la mesa abierta: la base avisa a cada mesa viva. */
    cambiarRestaurante(cambios: Partial<Pick<typeof restaurante, 'nombre' | 'slug' | 'logo_url'>>) {
      Object.assign(restaurante, cambios);
      version += 1;
      avisar();
    },
    /** El servidor tiene a esta cookie en otra sesión (la mesa se liberó y se reabrió): `estado` trae otro id. */
    moverASesion() {
      sesionN += 1;
      avisar();
    },
    fallarUnaVez(metodo: Metodo, error: ErrorApi) {
      (pendientes[metodo] ??= []).push(error);
    },
    /** Retiene un método hasta llamar a la función devuelta (respuesta lenta). */
    retener(metodo: Metodo) {
      let soltar!: () => void;
      retenidas[metodo] = new Promise<void>((r) => (soltar = r));
      return () => {
        soltar();
        delete retenidas[metodo];
      };
    },
    /** El personal lo quitó de la mesa: `estado` da 403 y la línea manda `fin` con motivo `retirado`. */
    retirar() {
      retirado = true;
      version += 1;
      lineas.terminar('retirado');
    },
    /** Dónde está sentado este teléfono según el servidor: la otra mesa (`dentro`, `fuera` o `cerrada`) y los comensales de ésta. */
    otraMesa: () => otra?.estado ?? null,
    /** El personal cierra la otra mesa (o lo saca de ella). */
    cerrarLaOtra(como: 'cerrada' | 'fuera' = 'cerrada') {
      if (otra) otra.estado = como;
    },
    /** Esta mesa está cerrando su cuenta: no recibe a nadie (`MESA_CERRANDO_CUENTA`). */
    cerrarCuentaDeLaMesa() {
      cerrandoCuenta = true;
    },
    /** La próxima entrada se hace, pero su respuesta no llega (`entera`) o llega cortada, con la cookie nueva (`sin_cuerpo`). */
    perderRespuesta(como: 'entera' | 'sin_cuerpo' = 'entera') {
      perdida = como;
    },
    /** Los lugares gastados de la llave en curso. */
    lugaresUsados: () => llaveVigente?.usadas ?? 0,
    /** `salir` y el cambio de mesa dan 409 `CARGOS_SIN_PAGAR` con ese mensaje (consumo por pagar o platillos por servir). */
    conCargosPorPagar(mensaje: string | null) {
      cargosPorPagar = mensaje;
    },
    /** La llave del personal en curso (modo `llave`): lo que se teclea o lleva el QR para unirse. */
    darLlave(llave: LlaveSimulada) {
      ponerLlave(llave);
    },
    /** La llave en curso ya no vale (venció o la sustituyó otra): sus cifras y su QR dan 409. */
    vencerLlave() {
      ponerLlave(null);
    },
    /** Variante cómoda: la ventana de la mesa nueva está abierta (`entrar` sin llave une) o ya se cerró. */
    abrirVentanaComoda(abierta: boolean) {
      comodaAbierta = abierta;
    },
    /** Platillos que el servidor no sube a la orden al unirse (de baja, agotados o por el tope de piezas). */
    noSuben(ids: string[]) {
      noSubenIds = ids;
    },
    /** Lo que subió a la orden de quien se unió. */
    subidos: () => structuredClone(subidos),
    /** Los «No lo conozco» pendientes que ve la mesa (AC-42.16): `GET /p/sesion` los trae en `dudas`. */
    fijarDudas(dudas: DudaDeLaMesa[]) {
      dudasFijas = dudas;
      version += 1;
      avisar();
    },
    /** Lo que responde `noLoConozco`: avisado, ya_avisado, retirado o con_el_personal. */
    responderNoLoConozco(r: 'avisado' | 'ya_avisado' | 'retirado' | 'con_el_personal') {
      resultadoNoLoConozco = r;
    },
    miembros: () => miembros.map((m) => ({ ...m })),
    yo: () => yo,
  };
}
