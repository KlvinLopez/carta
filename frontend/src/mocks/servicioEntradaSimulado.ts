import { ErrorApi } from '../compartido/http';
import type { FaseMesa } from '../comensal/canal/fase';
import { erroresDePeticion } from '../admin/gestion/utilesContrato';
import { crearServidorDeLineas, type OpcionesLineas } from './lineaSimulada';
import type {
  DatosUnirse,
  DudaDeLaMesa,
  EntrarRespuesta,
  LlaveDada,
  MesaVista,
  MiembroDeSesion,
  MiembroRespuesta,
  RespuestaEstado,
  RespuestaSolicitud,
  ServicioEntrada,
  SesionEstado,
  SolicitudEstado,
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

type Metodo = Exclude<keyof ServicioEntrada, 'abrirLinea'>;

export interface OpcionesEntradaSimulado {
  /** Código de la mesa que existe; cualquier otro da 404 `MESA_NO_ENCONTRADA`. */
  codigo?: string;
  numeroMesa?: number;
  restaurante?: { nombre: string; slug?: string; logo_url?: string | null };
  /** Comensales ya sentados antes de entrar. */
  ocupados?: number;
  /** La mesa pide pasar por el personal desde el primer escaneo (T-3.15, F3-4): el motivo que dice el servidor. */
  solicitud?: SolicitudEstado['motivo'];
  /** T-3.26: la mesa está pagada y sin limpiar desde el primer escaneo (`entrar` da 409 `MESA_POR_LIMPIAR`). */
  mesaPorLimpiar?: 'esperando' | 'vencida';
  /** `preguntar_cada_s` que dice el 409 `MESA_POR_LIMPIAR` (5 por omisión; las pruebas de la cota mandan valores fuera de rango). */
  preguntarCadaS?: number;
  /** T-4.16: `salir` es de **otra** mesa (la de antes de escanear ésta): responde 204 sin retirar a nadie de la simulada. */
  salirEsDeOtraMesa?: boolean;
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
  let sesionN = 1;
  let miembroN = 0;
  let miembros: MiembroDeSesion[] = [];
  let yo: string | null = null; // la «cookie»: id del miembro, o null si no hay
  let cerrada = false;
  let version = 0;
  /** T-3.15: la mesa pide pasar por el personal (`entrada_cerrada`, `rojo`, `fuera_de_horario`); `null` = entra directo. */
  let exigeSolicitud: SolicitudEstado['motivo'] | null = opciones.solicitud ?? null;
  let solicitudActual: SolicitudEstado | null = null;
  let retirado = false;
  /** T-3.26: la mesa está pagada y nadie la marcó limpia; `vencida` = pasaron los 10 min de la espera. */
  let porLimpiar: 'esperando' | 'vencida' | null = opciones.mesaPorLimpiar ?? null;
  let cargosPorPagar: string | null = null;
  const modoLlave = opciones.modo === 'llave';
  let llaveVigente: (LlaveSimulada & { usadas: number }) | null = null;
  let llavesDadas = 0;
  /** Lo que subió a la orden de quien se unió y lo que el servidor dijo que no subía. */
  let subidos: DatosUnirse['orden'] = [];
  let noSubenIds: string[] = [];
  /** `Idempotency-Key` → la respuesta guardada: repetir la clave no gasta otro lugar (I1). */
  const respuestasPorClave = new Map<string, EntrarRespuesta>();
  let dudasFijas: DudaDeLaMesa[] | undefined;
  let resultadoNoLoConozco: 'avisado' | 'ya_avisado' | 'retirado' | 'con_el_personal' = 'avisado';
  const noLoConozcoAvisados = new Set<string>();
  let comodaAbierta = false;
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
  const datosDeMiembro = new Map<string, Partial<Pick<MiembroDeSesion, 'items' | 'estado' | 'unido_en'>>>();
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
  const etagDe = () => `"${sesionN}-${version}-${yo}"`;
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
        soy_comensal: modoLlave ? !cerrada && !retirado && miembros.some((m) => m.id === yo) : true,
      };
      return vista;
    },
    async unirse(datos, clave, signal) {
      await registrar('unirse', datos, clave);
      if (signal?.aborted) throw new DOMException('cancelado', 'AbortError');
      // Lo que el teléfono manda cumple el contrato (`EntrarCuerpo`), también aquí.
      const cuerpo = { codigo_mesa: datos.llave === undefined ? datos.codigo : undefined, cifras: datos.cifras, llave: datos.llave, minutos_menu: datos.minutosMenu, orden: datos.orden };
      const problemas = erroresDePeticion('EntrarCuerpo', JSON.parse(JSON.stringify(cuerpo)));
      if (problemas) throw new ErrorApi(422, 'PAYLOAD_INVALIDO', 'Dato inválido.', { errores: problemas }, 'req-simulado', null);
      const previa = respuestasPorClave.get(clave);
      if (previa) return structuredClone(previa);
      if (datos.llave === undefined && datos.codigo !== codigo) throw errorSimulado(404, 'MESA_NO_ENCONTRADA', 'No encontramos esta mesa.');
      let actual = miembros.find((m) => m.id === yo);
      if (!actual) {
        if (datos.llave !== undefined) {
          if (!llaveVigente || llaveVigente.secreto !== datos.llave || llaveVigente.usadas >= llaveVigente.cupo) throw errorSimulado(409, 'LLAVE_VENCIDA', 'Esta entrada ya no vale. Pide que te den otra.');
        } else if (datos.cifras !== undefined) {
          if (!llaveVigente || llaveVigente.cifras !== datos.cifras.replace(/[\s-]/g, '') || llaveVigente.usadas >= llaveVigente.cupo) throw errorSimulado(409, 'CODIGO_INCORRECTO', 'Ese código no es.');
        } else if (!(opciones.variante === 'comoda' && comodaAbierta)) {
          throw llaveNecesaria();
        }
        if (cerrada) {
          sesionN += 1;
          miembros = [];
          cerrada = false;
          yo = null;
        }
        if (miembros.length >= MAX_MIEMBROS) throw errorSimulado(409, 'SESION_LLENA', 'La mesa está llena.');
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
      return structuredClone(respuesta);
    },
    async agregar() {
      await registrar('agregar');
      if (cerrada) throw errorSimulado(410, 'SESION_CERRADA', 'La mesa se cerró.');
      if (retirado) throw errorSimulado(403, 'FUERA_DE_LA_MESA', 'Ya no estás en la mesa.');
      if (!yo || !miembros.some((m) => m.id === yo)) throw errorSimulado(401, 'TOKEN_EXPIRADO', 'Tu sesión venció.');
      llavesDadas += 1;
      const cifras = String(731900 + llavesDadas).padStart(6, '0');
      const secreto = `secreto-de-la-llave-${llavesDadas}-aaaaaaaa`;
      llaveVigente = { cifras, secreto, cupo: 1, usadas: 0 };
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
      if (!actual && porLimpiar === 'esperando') {
        throw new ErrorApi(409, 'MESA_POR_LIMPIAR', 'Ya le avisamos a tu mesero.', { mesa_numero: opciones.numeroMesa ?? 7, restaurante: { nombre: restaurante.nombre, slug: restaurante.slug }, espera_vence_en: '2026-12-13T23:40:00Z', preguntar_cada_s: opciones.preguntarCadaS ?? 5 }, 'req-simulado', null);
      }
      if (!actual && porLimpiar === 'vencida') {
        throw new ErrorApi(409, 'ESPERA_VENCIDA', 'Tu mesa todavía no está lista; habla con tu mesero.', { mesa_numero: opciones.numeroMesa ?? 7, restaurante: { nombre: restaurante.nombre, slug: restaurante.slug } }, 'req-simulado', null);
      }
      if (!actual && exigeSolicitud && solicitudActual?.estado !== 'aprobada') {
        throw new ErrorApi(409, 'SOLICITUD_NECESARIA', 'Para entrar a esta mesa, escribe tu nombre y le avisamos a tu mesero.', { motivo: exigeSolicitud, restaurante: { nombre: restaurante.nombre, slug: restaurante.slug } }, 'req-simulado', null);
      }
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
      if (cerrada) throw errorSimulado(410, 'SESION_CERRADA', 'La mesa se cerró.');
      if (retirado) throw errorSimulado(403, 'FUERA_DE_LA_MESA', 'Ya no estás en la mesa.');
      if (!yo || !miembros.some((m) => m.id === yo)) throw errorSimulado(401, 'TOKEN_EXPIRADO', 'Tu sesión venció.');
      const actual = etagDe();
      if (etag === actual) return { sinCambios: true };
      const cuerpo: SesionEstado = {
        id: idSesion(),
        estado: 'activa',
        mesa: { numero: opciones.numeroMesa ?? 7, capacidad: 4 },
        yo,
        total_miembros: miembros.length,
        listos: miembros.filter((m) => (datosDeMiembro.get(m.id)?.estado ?? m.estado) === 'listo').length,
        miembros: structuredClone(miembros).map((m) => {
          const propio = { ...m, ...datosDeMiembro.get(m.id) };
          return m.id === yo && (fase === 'cuenta_cerrada' || fase === 'pagada') ? { ...propio, estado: fase } : propio;
        }),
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
      return { sinCambios: false, estado: cuerpo, etag: actual };
    },
    async cambiarAlias(alias) {
      await registrar('cambiarAlias', alias);
      if (cerrada) throw errorSimulado(410, 'SESION_CERRADA', 'La mesa se cerró.');
      const m = miembros.find((x) => x.id === yo);
      if (!m) throw errorSimulado(401, 'TOKEN_EXPIRADO', 'Tu sesión venció.');
      const largo = [...alias.trim()].length;
      if (largo < 1 || largo > 24) throw errorSimulado(422, 'PAYLOAD_INVALIDO', 'Dato inválido.');
      if (PALABRAS_BLOQUEADAS.some((p) => alias.toLowerCase().includes(p))) {
        throw errorSimulado(422, 'ALIAS_NO_PERMITIDO', 'Ese nombre no está permitido.');
      }
      m.alias = alias.trim();
      version += 1;
      avisar();
      return resumenMiembro(m);
    },
    async pedirEntrada(c, alias) {
      await registrar('pedirEntrada', c, alias);
      if (c !== codigo) throw errorSimulado(404, 'MESA_NO_ENCONTRADA', 'No encontramos esta mesa.');
      if (!exigeSolicitud) {
        const r = await servicio.entrar(c);
        return { tipo: 'entro', respuesta: r };
      }
      solicitudActual = {
        estado: 'pendiente',
        motivo: exigeSolicitud,
        alias,
        mesa_numero: opciones.numeroMesa ?? 7,
        restaurante_nombre: restaurante.nombre,
        restaurante_slug: restaurante.slug,
        vence_en: '2026-12-07T21:10:00Z',
      };
      return { tipo: 'solicitud', solicitud: structuredClone(solicitudActual) };
    },
    async solicitud(etag): Promise<RespuestaSolicitud> {
      await registrar('solicitud', etag);
      if (!solicitudActual) throw errorSimulado(404, 'SOLICITUD_NO_ENCONTRADA', 'No encontramos esta solicitud.');
      const actual = `"sol-${solicitudActual.estado}${solicitudActual.cierre ? '-' + solicitudActual.cierre : ''}"`;
      if (etag === actual) return { sinCambios: true };
      return { sinCambios: false, solicitud: structuredClone(solicitudActual), etag: actual };
    },
    async salir() {
      await registrar('salir');
      if (cerrada) throw errorSimulado(410, 'SESION_CERRADA', 'La mesa se cerró.');
      if (cargosPorPagar) {
        throw new ErrorApi(409, 'CARGOS_SIN_PAGAR', cargosPorPagar, { restaurante: { nombre: restaurante.nombre } }, 'req-simulado', null);
      }
      if (opciones.salirEsDeOtraMesa) return;
      retirado = true;
      version += 1;
      lineas.terminar('retirado');
    },
    abrirLinea() {
      return lineas.abrir('/api/v1/p/sesion/eventos');
    },
  };

  return {
    servicio,
    llamadas,
    /** La mesa se cierra (el personal la liberó o pasaron 3 h): `estado` da 410. */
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
    /** El servidor entrega mi orden con el estado (`mi_orden`) y se avisa por la línea. */
    fijarMiOrden(orden: SesionEstado['mi_orden']) {
      miOrdenFija = orden;
      version += 1;
      avisar();
    },
    fijarComandas(comandas: SesionEstado['comandas']) {
      comandasFijas = comandas;
      version += 1;
      avisar();
    },
    /** Lo que los demás ven de un miembro: su estado y su orden en modo consulta (F3-1). */
    fijarMiembro(id: string, datos: Partial<Pick<MiembroDeSesion, 'items' | 'estado' | 'unido_en'>>) {
      datosDeMiembro.set(id, datos);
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
    /** La mesa pide pasar por el personal: `entrar` sin nombre da 409 `SOLICITUD_NECESARIA`; con nombre queda pendiente. */
    exigirSolicitud(motivo: SolicitudEstado['motivo'] | null) {
      exigeSolicitud = motivo;
    },
    /** El personal respondió: aprobada sienta a quien pidió; las demás sólo cambian lo que la espera muestra. */
    responderSolicitud(estado: 'aprobada' | 'rechazada' | 'vencida') {
      if (!solicitudActual) throw new Error('No hay solicitud pendiente.');
      solicitudActual = { ...solicitudActual, estado };
      if (estado === 'aprobada') {
        const m = sentar();
        m.alias = solicitudActual.alias;
        yo = m.id;
      }
    },
    /** El personal cerró la sesión para la que se pidió («Liberar» o «Mesa limpia», AC-33.11): la solicitud termina con
     *  `cierre = mesa_liberada` y la mesa queda libre, así que el siguiente `entrar` entra directo a una sesión nueva. */
    liberarMesa() {
      if (!solicitudActual) throw new Error('No hay solicitud pendiente.');
      solicitudActual = { ...solicitudActual, estado: 'vencida', cierre: 'mesa_liberada' };
      exigeSolicitud = null;
      sesionN += 1;
      miembros = [];
      yo = null;
    },
    /** La mesa está pagada sin limpiar (`entrar` da 409 `MESA_POR_LIMPIAR`), pasó el plazo (`ESPERA_VENCIDA`) o ya está limpia (`null`). */
    ponerMesaPorLimpiar(estado: 'esperando' | 'vencida' | null) {
      porLimpiar = estado;
    },
    /** El personal marcó «mesa limpia»: la siguiente pregunta es un escaneo normal. */
    marcarLimpia() {
      porLimpiar = null;
    },
    /** El personal lo quitó de la mesa: `estado` da 403 y la línea manda `fin` con motivo `retirado`. */
    retirar() {
      retirado = true;
      version += 1;
      lineas.terminar('retirado');
    },
    /** `salir` da 409 `CARGOS_SIN_PAGAR` con ese mensaje (consumo por pagar o platillos por servir). */
    conCargosPorPagar(mensaje: string | null) {
      cargosPorPagar = mensaje;
    },
    /** La llave del personal en curso (modo `llave`): lo que se teclea o lleva el QR para unirse. */
    darLlave(llave: LlaveSimulada) {
      llaveVigente = { ...llave, usadas: 0 };
    },
    /** La llave en curso ya no vale (venció o la sustituyó otra): sus cifras y su QR dan 409. */
    vencerLlave() {
      llaveVigente = null;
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
