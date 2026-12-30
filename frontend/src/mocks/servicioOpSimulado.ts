import { ErrorApi } from '../compartido/http';
import type {
  AvisoPersonal,
  ComandaOp,
  ComandasOp,
  LlamadaOp,
  LlaveDada,
  Leida,
  MesaDetalleOp,
  MesaOp,
  MesasOp,
  MiembroOp,
  MotivoLiberar,
  Permiso,
  PersonalDelRestaurante,
  PlatilloOp,
  ResumenTurno,
  ServicioOp,
  SesionPersonal,
} from '../personal/servicio';
import { crearServidorDeLineas, type OpcionesLineas } from './lineaSimulada';
import permisosSembrados from './permisos.json';
import { SIN_MOVIMIENTO_DE_FABRICA } from './sinMovimientoSimulado';

/** PIN de las personas simuladas (sólo de pruebas y capturas; el real sólo existe como hash Argon2id). */
export const PIN_SIMULADO = '1234';
export const SLUG_SIMULADO = 'la-ceiba';

const parrafo = (texto: string): AvisoPersonal['bloques'][number] => ({ tipo: 'parrafo', trozos: [{ texto, negrita: false, enlace: null }] });
const titulo = (nivel: number, texto: string): AvisoPersonal['bloques'][number] => ({
  tipo: 'titulo',
  nivel,
  trozos: [{ texto, negrita: false, enlace: null }],
});
/**
 * La forma de un aviso del personal como lo manda el servidor (T-4.115), con texto y datos inventados: las frases legales
 * viven sólo en `docs/legal/` y ninguna se copia al código.
 */
export const AVISO_SIMULADO: { corto: AvisoPersonal; completo: AvisoPersonal } = {
  corto: {
    version: 1,
    en_revision: true,
    bloques: [
      { tipo: 'parrafo', trozos: [{ texto: 'Aviso corto de mentira', negrita: true, enlace: null }] },
      parrafo('La Ceiba, en Calle Inventada 1: párrafo corto que inventan las pruebas.'),
    ],
  },
  completo: {
    version: 1,
    en_revision: true,
    bloques: [
      titulo(1, 'Aviso completo de mentira'),
      parrafo('Versión 1 de mentira.'),
      titulo(3, '1. Primera sección inventada'),
      parrafo('La Ceiba, en Calle Inventada 1: párrafo largo que inventan las pruebas.'),
      titulo(3, '2. Segunda sección inventada'),
      parrafo('Correo de ejemplo: caja@laceiba.example.'),
    ],
  },
};

/** Un `ETag` corto y siempre igual para lo mismo, como el del servidor de verdad: el canal no admite más de 200 caracteres. */
function huella(texto: string): string {
  let [a, b] = [0x811c9dc5, 0x01000193];
  for (const letra of texto) {
    a = Math.imul(a ^ letra.codePointAt(0)!, 0x01000193) >>> 0;
    b = Math.imul(b ^ a, 0x85ebca6b) >>> 0;
  }
  return `${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`;
}

const uuid = (tipo: string, n: number) => `00000000-0000-4000-8000-${tipo}${String(n).padStart(10, '0')}`;
export const idMesa = (n: number) => uuid('0a', n);
export const idComanda = (n: number) => uuid('0b', n);
export const idLlamada = (n: number) => uuid('0c', n);
export const idPersona = (n: number) => uuid('0d', n);
export const idPlatillo = (n: number) => uuid('0e', n);

export const idMiembro = (n: number) => uuid('11', n);
/**
 * Lo que la siembra le da a cada rol (`permiso_rol`, en el orden de la Spec 001 §5). Vive en `permisos.json` para que
 * `tests/integration/test_permisos_personal.py` lo compare con la base migrada: al capitán no le toca liberar con cargos.
 */
const PERMISOS_MESERO = permisosSembrados.mesero as Permiso[];
const PERMISOS_CAPITAN = permisosSembrados.capitan as Permiso[];

/** Un comensal que ya está en la mesa al sembrarla (centavos en `consumo` y `propina`). */
export interface SemillaMiembro {
  alias: string;
  cuenta?: MiembroOp['cuenta']['estado'];
  orden?: MiembroOp['orden'];
  consumo?: number;
  propina?: number | null;
  avisoPagado?: boolean;
  numeroAlias?: number | null;
}

export type MetodoOp = Exclude<keyof ServicioOp, 'abrirLinea'>;
/** Lo que contesta sin aparato autorizado: el código y «Usar este teléfono». */
const SIN_APARATO: ReadonlySet<MetodoOp> = new Set(['pedirCodigoAparato', 'consultarCodigoAparato', 'mirarPase', 'canjearPase']);

export interface OpcionesOpSimulado {
  rol?: 'mesero' | 'capitan';
  /** Sin cookie: toda lectura da 401 hasta entrar con el PIN. */
  autenticado?: boolean;
  /** El aparato (T-3.29): por omisión autorizado; `sin_autorizar` da 403 `APARATO_NO_AUTORIZADO` en toda ruta salvo `SIN_APARATO` (el código y el enlace). */
  aparato?: 'autorizado' | 'sin_autorizar';
  /** «Usar este teléfono» (T-4.64): el enlace que el dueño pidió, el otro restaurante donde ya sirve y si ya hay 20 aparatos. */
  enlace?: { secreto: string; otro?: string; lleno?: boolean };
  /** `consulta_cada_s` que manda el servidor con el código (por omisión 5). */
  consultaCadaS?: number;
  linea?: OpcionesLineas;
  /** Permisos de la persona (por omisión, los del rol). */
  permisos?: Permiso[];
  /** Lo que ya está en el piso al entrar: una comanda abierta por mesa y una llamada pendiente por mesa. */
  sembrar?: { comandas?: number[]; llamadas?: number[] };
  ahora?: () => number;
  /** La hora del servidor que viaja en la cabecera `Date` de las lecturas; `false` = sin cabecera. Por omisión, `ahora()`. */
  fechaServidor?: false | (() => number);
  /** Un servidor anterior a T-4.55 (durante un despliegue): el piso no trae `revisar_min` ni `sonidos`. */
  servidorDeAntes?: boolean;
  /** Un servidor anterior a T-4.87: las comandas no dicen de qué versión del piso son. */
  comandasSinVersion?: boolean;
  /** Los textos legales publicados (T-4.115): la lista de nombres trae el aviso corto y hay completo. Por omisión, no. */
  avisoDelEquipo?: boolean;
  /** `false`: el aviso es de una versión con fecha, sin «Texto en revisión». */
  avisoEnRevision?: boolean;
}

export function crearServicioOpSimulado(opciones: OpcionesOpSimulado = {}) {
  const ahora = opciones.ahora ?? (() => Date.now());
  const iso = (haceMin: number) => new Date(ahora() - haceMin * 60_000).toISOString();
  let rol = opciones.rol ?? 'mesero';
  let autenticado = opciones.autenticado ?? true;
  let permisosVigentes = opciones.permisos;
  /** La acción en curso la hace el dueño desde su panel: puede todo (AC-36.6). */
  let actuaElDueno = false;
  let aparatoAutorizado = (opciones.aparato ?? 'autorizado') === 'autorizado';
  /** Estado del código del aparato sin autorizar: `ninguno` (no se pidió), `pendiente`, `aprobado` (el dueño lo aprobó; falta recogerlo) o `vencido`. */
  let codigoAparato: { codigo: string; estado: 'pendiente' | 'aprobado' | 'vencido' } | null = null;
  let nCodigo = 0;
  let enlaceSirve = opciones.enlace !== undefined;
  let nComanda = 10;
  let nLlamada = 10;
  const llamadasHechas: { metodo: MetodoOp; argumentos: unknown[] }[] = [];
  const fallos: Partial<Record<MetodoOp, ErrorApi[]>> = {};
  const retenidas: Partial<Record<MetodoOp, Promise<void>>> = {};
  const perdidas: Partial<Record<MetodoOp, ErrorApi[]>> = {};

  const personas: PersonalDelRestaurante['personas'] = [
    { id: idPersona(1), nombre: 'Valeria Ruiz' },
    { id: idPersona(2), nombre: 'Luis Ortega' },
  ];
  const roles: Record<string, 'mesero' | 'capitan'> = { [idPersona(1)]: 'capitan', [idPersona(2)]: 'mesero' };
  let persona = personas[1]!;

  const mesas: MesaOp[] = [1, 2, 3, 4].map((n) => ({
    id: idMesa(n),
    numero: n,
    capacidad: 4,
    estado: n === 1 ? 'libre' : 'abierta',
    sesion_id: n === 1 ? null : uuid('0f', n),
    abierta_en: n === 1 ? null : iso(30),
    ultima_accion_en: n === 1 ? null : iso(5),
    ultima_servida_en: null,
    cuenta_cerrada_en: null,
    pagada_en: null,
    comensales: n === 1 ? 0 : 2,
    listos: n === 2 ? 1 : 0,
    entrada_cerrada: false,
    avisos_pagado: 0,
    llamadas_pendientes: 0,
    ultima_comanda: null,
    platillos_sin_confirmar: false,
    llave_en_curso: null,
    marcada: null,
    dudas: 0,
  }));
  const miembros: Record<string, MiembroOp[]> = {};
  const historialDe: Record<string, MesaDetalleOp['historial']> = {};
  let version = 0;
  let nMiembro = 100;
  let nLlave = 0;
  const comandas: ComandaOp[] = [];
  const llamadas: LlamadaOp[] = [];
  let sinMovimiento = structuredClone(SIN_MOVIMIENTO_DE_FABRICA);
  function ajustesDelPiso(): MesasOp['ajustes'] {
    const { amarillo_min, rojo_min, revisar_min, cerrar_primero_min, sonidos } = structuredClone(sinMovimiento);
    const de_siempre = { amarillo_min, rojo_min, recordatorio_min: 30, cerrar_primero_min };
    return opciones.servidorDeAntes ? de_siempre : { ...de_siempre, revisar_min, sonidos };
  }
  const platillos: PlatilloOp[] = [
    { id: idPlatillo(1), nombre: 'Cochinita pibil', categoria: 'Platos fuertes', disponible: true, no_disponible_desde: null, no_disponible_por: null, alergenos: ['frutos_secos', 'cacahuate', 'hoja_santa'], que_lleva: 'achiote, naranja agria\ncebolla morada,' },
    { id: idPlatillo(2), nombre: 'Pozole rojo', categoria: 'Platos fuertes', disponible: true, no_disponible_desde: null, no_disponible_por: null, alergenos: [], que_lleva: null },
    { id: idPlatillo(3), nombre: 'Flan de cajeta', categoria: 'Postres', disponible: true, no_disponible_desde: null, no_disponible_por: null, alergenos: ['lacteos', 'huevo'], que_lleva: null },
  ];

  const servidor = crearServidorDeLineas(() => etagMesas(), opciones.linea);
  // Como el servidor real (T-3.4): la versión cambia con el (id, estado) de cada comanda pendiente y con los ids de
  // las llamadas pendientes; un agotado, por ejemplo, no la mueve.
  const firma = () =>
    [
      version,
      ...comandas.filter((c) => c.estado === 'abierta' || c.estado === 'atendida').map((c) => `${c.id}:${c.estado}`),
      ...llamadas.filter((l) => !l.atendida_en).map((l) => l.id),
    ].join('|');
  const etagMesas = () => `"m:${huella(firma())}"`;
  const etagComandas = () => `"c:${huella(firma())}"`;
  let silenciado = false;
  const avisar = () => {
    if (!silenciado) servidor.avisar();
  };

  function sesion(): SesionPersonal {
    return {
      persona: { id: persona.id, nombre: persona.nombre, rol },
      restaurante: { id: uuid('10', 1), nombre: 'La Ceiba', slug: SLUG_SIMULADO },
      permisos: permisosVigentes ?? (rol === 'capitan' ? PERMISOS_CAPITAN : PERMISOS_MESERO),
    };
  }
  function refrescarMesa(m: MesaOp) {
    const propias = comandas.filter((c) => c.mesa_id === m.id).sort((a, b) => b.secuencia - a.secuencia);
    const u = propias[0];
    m.ultima_comanda = u ? { id: u.id, secuencia: u.secuencia, estado: u.estado, creada_en: u.creada_en } : null;
    // La última servida de la sesión (AC-30.11): sin ninguna, lo que la prueba haya puesto a mano.
    const servidas = propias.flatMap((c) => (c.sesion_id === m.sesion_id && c.servida_en ? [c.servida_en] : []));
    if (servidas.length > 0) m.ultima_servida_en = servidas.sort().at(-1)!;
    m.llamadas_pendientes = llamadas.filter((l) => l.mesa_id === m.id && !l.atendida_en).length;
    const gente = miembros[m.id];
    if (gente && gente.length > 0) {
      const enMesa = gente.filter((x) => x.cuenta.estado !== 'retirado' && x.cuenta.estado !== 'flotante');
      m.comensales = enMesa.length;
      m.listos = enMesa.filter((x) => x.orden === 'lista' || x.orden === 'no_va_a_pedir').length;
      m.avisos_pagado = gente.filter((x) => x.cuenta.aviso_pagado_en && x.cuenta.estado !== 'pagada').length;
      m.platillos_sin_confirmar = enMesa.some((x) => x.orden === 'armando' && x.cuenta.partidas.length > 0);
    }
    // «No lo conozco» (AC-42.16): los comensales que siguen en la mesa y de los que alguien dudó.
    if (gente) m.dudas = gente.filter((x) => x.cuenta.estado !== 'retirado' && (x.no_lo_conocen ?? 0) > 0).length;
    // La llave que ya venció no sale (el servidor la deja de dar al vencer).
    if (m.llave_en_curso && Date.parse(m.llave_en_curso.vence_en) <= ahora()) m.llave_en_curso = null;
  }
  function miembroDe(semilla: SemillaMiembro): MiembroOp {
    const n = ++nMiembro;
    const consumo = semilla.consumo ?? 0;
    const propina = semilla.propina ?? null;
    const estadoCuenta = semilla.cuenta ?? 'pidiendo';
    return {
      id: idMiembro(n),
      alias: semilla.alias,
      color_avatar: '#6B2D3E',
      numero_alias: semilla.numeroAlias ?? null,
      orden: semilla.orden ?? (estadoCuenta === 'pidiendo' ? 'armando' : null),
      cuenta: {
        miembro_id: idMiembro(n),
        estado: estadoCuenta,
        partidas:
          consumo > 0
            ? [
                {
                  item_id: uuid('13', n),
                  platillo_id: idPlatillo(1),
                  nombre: 'Cochinita pibil',
                  cantidad: 1,
                  notas: null,
                  precio_unitario: consumo / 100,
                  subtotal_centavos: consumo,
                  pidio: idMiembro(n),
                  origen: 'comensal',
                  estado: 'vigente',
                  cancelada: null,
                  responde: [{ miembro_id: idMiembro(n), parte_pb: 10000, importe_centavos: consumo }],
                },
              ]
            : [],
        consumo_centavos: consumo,
        propina_centavos: propina,
        total_a_cobrar_centavos: consumo + (propina ?? 0),
        cerrada: estadoCuenta === 'cuenta_cerrada' || estadoCuenta === 'pagada' ? { en: iso(5), por: { tipo: 'comensal', nombre: null } } : null,
        aviso_pagado_en: semilla.avisoPagado ? iso(1) : null,
        pago_validado: estadoCuenta === 'pagada' ? { en: iso(1), por: { tipo: 'personal', nombre: persona.nombre } } : null,
      },
    };
  }
  const gente = (m: MesaOp) => (miembros[m.id] ??= []);
  const vivos = (m: MesaOp) => gente(m).filter((x) => x.cuenta.estado !== 'retirado');
  function tocar(m: MesaOp) {
    m.ultima_accion_en = iso(0);
    version += 1;
  }
  const sinSesion = () => new ErrorApi(409, 'SESION_NO_VIGENTE', 'Esa mesa ya cambió; vuelve a abrirla para ver su estado.');
  const conflicto = (codigo: string, mensaje: string) => new ErrorApi(409, codigo, mensaje);
  const mesaDeSesion = (mesaId: string, sesionId: string): MesaOp => {
    const m = encontrar(mesas, mesaId, 'SESION_NO_ENCONTRADA');
    if (m.sesion_id !== sesionId) throw sinSesion();
    return m;
  };
  const miembroDeMesa = (m: MesaOp, miembroId: string) => encontrar(gente(m), miembroId, 'MIEMBRO_NO_ENCONTRADO');
  const mesaDelMiembro = (miembroId: string, sesionId: string): MesaOp => {
    const m = mesas.find((x) => x.sesion_id === sesionId);
    if (!m) throw sinSesion();
    miembroDeMesa(m, miembroId);
    return m;
  };
  function recalcular(x: MiembroOp) {
    const c = x.cuenta;
    c.consumo_centavos = c.partidas.filter((p) => p.estado === 'vigente').reduce((t, p) => t + p.subtotal_centavos, 0);
    c.total_a_cobrar_centavos = c.consumo_centavos + (c.propina_centavos ?? 0);
  }
  function estadoDeLaMesa(m: MesaOp) {
    // Como `estado_mesa.evaluar_mesa`: una cuenta que quedó en la mesa y ya no suma nada sale sola; mientras quede otra, la
    // mesa no pasa a «cuenta cerrada» ni a «pagada» (AC-31.8).
    for (const x of gente(m)) if (x.cuenta.estado === 'flotante' && x.cuenta.consumo_centavos === 0) x.cuenta.estado = 'retirado';
    const g = vivos(m);
    if (g.length > 0 && g.every((x) => x.cuenta.estado === 'pagada')) m.estado = 'pagada';
    else if (g.length > 0 && g.every((x) => x.cuenta.estado === 'cuenta_cerrada' || x.cuenta.estado === 'pagada')) m.estado = 'cuenta_cerrada';
    else m.estado = 'abierta';
    // Como `sesion_grupal`: la hora se pone al pasar a ese estado y «reabrir» la quita.
    if (m.estado === 'abierta') m.cuenta_cerrada_en = null;
    else m.cuenta_cerrada_en ??= iso(0);
    if (m.estado === 'pagada') m.pagada_en ??= iso(0);
    else m.pagada_en = null;
  }
  const cierraLaMesa = (m: MesaOp) => {
    m.estado = 'libre';
    m.sesion_id = null;
    m.abierta_en = null;
    m.ultima_accion_en = null;
    m.ultima_servida_en = null;
    m.cuenta_cerrada_en = null;
    m.pagada_en = null;
    m.llave_en_curso = null;
    m.dudas = 0;
    miembros[m.id] = [];
    for (let i = comandas.length - 1; i >= 0; i--) if (comandas[i]!.mesa_id === m.id) comandas.splice(i, 1);
    version += 1;
  };
  const detalleDe = (m: MesaOp): MesaDetalleOp => {
    refrescarMesa(m);
    const propias = comandas.filter((c) => c.mesa_id === m.id);
    return {
      mesa: structuredClone(m),
      miembros: structuredClone(gente(m)),
      comandas: structuredClone(propias),
      llamadas: structuredClone(llamadas.filter((l) => l.mesa_id === m.id)),
      historial: structuredClone(historialDe[m.id] ?? []),
    };
  };

  async function entrar(metodo: MetodoOp, ...argumentos: unknown[]) {
    llamadasHechas.push({ metodo, argumentos });
    const fallo = fallos[metodo]?.shift();
    if (fallo) throw fallo;
    if (SIN_APARATO.has(metodo)) return;
    // El aparato va antes que la persona (ADR-019): sin él, el mismo 403 en todas las demás rutas.
    if (!aparatoAutorizado) throw new ErrorApi(403, 'APARATO_NO_AUTORIZADO', 'Este aparato no está autorizado.');
    if (metodo !== 'personal' && metodo !== 'entrar' && !autenticado) throw new ErrorApi(401, 'NO_AUTENTICADO', 'Entra con tu PIN.');
  }
  /** Un solo rechazo para todo enlace que no sirve (AC-41.16). */
  const exigirEnlace = (secreto: string, slug: string) => {
    if (!enlaceSirve || secreto !== opciones.enlace?.secreto || slug !== SLUG_SIMULADO)
      throw new ErrorApi(410, 'ENLACE_NO_VALIDO', 'Ese enlace ya no sirve. Vuelve a tu panel y toca otra vez «Usar este teléfono».');
  };
  const encontrar = <T extends { id: string }>(lista: T[], id: string, codigo: string): T => {
    const x = lista.find((e) => e.id === id);
    if (!x) throw new ErrorApi(404, codigo, 'No encontrado.');
    return x;
  };

  const avisoDe = (cual: 'corto' | 'completo'): AvisoPersonal => ({
    ...structuredClone(AVISO_SIMULADO[cual]),
    en_revision: opciones.avisoEnRevision ?? true,
  });

  const servicio: ServicioOp = {
    async personal(slug) {
      await entrar('personal', slug);
      if (slug !== SLUG_SIMULADO) throw new ErrorApi(404, 'RESTAURANTE_NO_ENCONTRADO', 'No encontrado.');
      const aviso = opciones.avisoDelEquipo ? { aviso: avisoDe('corto') } : {};
      return { restaurante_nombre: 'La Ceiba', personas: structuredClone(personas), ...aviso };
    },
    async avisoPersonal(slug) {
      await entrar('avisoPersonal', slug);
      if (slug !== SLUG_SIMULADO || !opciones.avisoDelEquipo) throw new ErrorApi(404, 'RECURSO_NO_ENCONTRADO', 'No existe.');
      return avisoDe('completo');
    },
    async entrar(slug, personalId, pin) {
      await entrar('entrar', slug, personalId, '***');
      const p = personas.find((x) => x.id === personalId);
      if (slug !== SLUG_SIMULADO || !p) throw new ErrorApi(404, 'PERSONA_NO_ENCONTRADA', 'No encontrada.');
      if (pin !== PIN_SIMULADO) throw new ErrorApi(401, 'PIN_INCORRECTO', 'PIN incorrecto.');
      persona = p;
      rol = roles[p.id]!;
      autenticado = true;
      return sesion();
    },
    async salir() {
      await entrar('salir');
      autenticado = false;
    },
    async mesas(etag): Promise<Leida<MesasOp>> {
      await entrar('mesas', etag);
      const fecha = opciones.fechaServidor === false ? null : (opciones.fechaServidor ?? ahora)();
      if (etag === etagMesas()) return { sinCambios: true, fecha };
      mesas.forEach(refrescarMesa);
      return {
        sinCambios: false,
        fecha,
        etag: etagMesas(),
        datos: { yo: sesion(), ajustes: ajustesDelPiso(), mesas: structuredClone(mesas) },
      };
    },
    async comandas(etag): Promise<Leida<ComandasOp>> {
      await entrar('comandas', etag);
      // Como el servidor desde T-4.87: dice de qué versión de `mesas` son, también con 304.
      const version = opciones.comandasSinVersion ? undefined : etagMesas();
      if (etag === etagComandas()) return { sinCambios: true, fecha: null, version };
      return {
        sinCambios: false,
        fecha: null,
        version,
        etag: etagComandas(),
        datos: {
          comandas: structuredClone(comandas.filter((c) => c.estado !== 'servida' && c.estado !== 'cancelada')),
          llamadas: structuredClone(llamadas.filter((l) => !l.atendida_en)),
        },
      };
    },
    async mesa(mesaId) {
      await entrar('mesa', mesaId);
      return detalleDe(encontrar(mesas, mesaId, 'MESA_NO_ENCONTRADA'));
    },
    async atenderComanda(comandaId) {
      await entrar('atenderComanda', comandaId);
      const c = encontrar(comandas, comandaId, 'COMANDA_NO_ENCONTRADA');
      if (c.estado !== 'abierta') throw new ErrorApi(409, 'COMANDA_YA_ATENDIDA', 'Ya estaba atendida.');
      c.estado = 'atendida';
      c.atendida_en = iso(0);
      c.atendida_por = persona.nombre;
      avisar();
      return structuredClone(c);
    },
    async servirComanda(comandaId) {
      await entrar('servirComanda', comandaId);
      const c = encontrar(comandas, comandaId, 'COMANDA_NO_ENCONTRADA');
      if (c.estado !== 'atendida') throw new ErrorApi(409, 'COMANDA_NO_ATENDIDA', 'Primero hay que atenderla.');
      c.estado = 'servida';
      c.servida_en = iso(0);
      avisar();
      return structuredClone(c);
    },
    async atenderLlamada(llamadaId) {
      await entrar('atenderLlamada', llamadaId);
      const l = encontrar(llamadas, llamadaId, 'LLAMADA_NO_ENCONTRADA');
      l.atendida_en = iso(0);
      version += 1;
      avisar();
      return structuredClone(l);
    },
    async platillos(q) {
      await entrar('platillos', q);
      const clave = q.trim().toLocaleLowerCase('es');
      return structuredClone(platillos.filter((p) => p.nombre.toLocaleLowerCase('es').includes(clave)));
    },
    async marcarDisponible(platilloId, disponible) {
      await entrar('marcarDisponible', platilloId, disponible);
      const p = encontrar(platillos, platilloId, 'PLATILLO_NO_ENCONTRADO');
      p.disponible = disponible;
      p.no_disponible_desde = disponible ? null : iso(0);
      p.no_disponible_por = disponible ? null : persona.nombre;
      return structuredClone(p);
    },
    async resumen(): Promise<ResumenTurno> {
      await entrar('resumen');
      if (rol !== 'capitan') throw new ErrorApi(404, 'NO_ENCONTRADO', 'No encontrado.');
      return {
        desde: iso(240),
        comandas: comandas.length,
        comandas_servidas: comandas.filter((c) => c.estado === 'servida').length,
        mesas_atendidas: new Set(comandas.filter((c) => c.estado !== 'abierta').map((c) => c.mesa_id)).size,
        llamadas: llamadas.length,
        atencion_media_s: 95,
      };
    },
    abrirLinea: () => servidor.abrir('/api/v1/op/eventos'),
    async pedirCodigoAparato(slug) {
      await entrar('pedirCodigoAparato', slug);
      if (slug !== SLUG_SIMULADO) throw new ErrorApi(404, 'RESTAURANTE_NO_ENCONTRADO', 'No encontrado.');
      if (aparatoAutorizado) throw new ErrorApi(409, 'APARATO_YA_AUTORIZADO', 'Este aparato ya está autorizado.');
      const letras = 'K7QM3XRAHJNPTVWYZ2456';
      const n = ++nCodigo;
      const parte = (k: number) => Array.from({ length: 4 }, (_, i) => letras[(n * 7 + k + i * 3) % letras.length]).join('');
      codigoAparato = { codigo: `${parte(0)}-${parte(11)}`, estado: 'pendiente' };
      return { codigo: codigoAparato.codigo, vence_en: new Date(ahora() + 600_000).toISOString(), consulta_cada_s: opciones.consultaCadaS ?? 5 };
    },
    async consultarCodigoAparato() {
      await entrar('consultarCodigoAparato');
      if (!codigoAparato || codigoAparato.estado === 'vencido') throw new ErrorApi(410, 'CODIGO_VENCIDO', 'El código venció. Pide uno nuevo.');
      if (codigoAparato.estado === 'aprobado') {
        // La credencial viaja en una cookie `HttpOnly`: el teléfono sólo ve «autorizado» y a qué restaurante.
        aparatoAutorizado = true;
        return { estado: 'autorizado', restaurante: { nombre: 'La Ceiba', slug: SLUG_SIMULADO } };
      }
      return { estado: 'pendiente', vence_en: new Date(ahora() + 300_000).toISOString() };
    },
    async mirarPase(secreto, slug) {
      await entrar('mirarPase', secreto, slug);
      exigirEnlace(secreto, slug);
      return {
        restaurante: { nombre: 'La Ceiba', slug: SLUG_SIMULADO },
        ya_autorizado: aparatoAutorizado,
        dejara_de_servir_en: aparatoAutorizado ? null : (opciones.enlace?.otro ?? null),
      };
    },
    async canjearPase(secreto, slug) {
      await entrar('canjearPase', secreto, slug);
      exigirEnlace(secreto, slug);
      if (!aparatoAutorizado) {
        if (opciones.enlace?.lleno)
          throw new ErrorApi(409, 'DEMASIADOS_APARATOS', 'Ya tienes 20 aparatos autorizados. Da de baja uno antes de autorizar otro.');
        enlaceSirve = false;
        aparatoAutorizado = true;
      }
      return { restaurante: { nombre: 'La Ceiba', slug: SLUG_SIMULADO } };
    },
    async cerrarCuentasMesa(mesaId, sesionId) {
      await entrar('cerrarCuentasMesa', mesaId, sesionId);
      const m = mesaDeSesion(mesaId, sesionId);
      if (gente(m).some((x) => x.cuenta.estado === 'flotante'))
        throw conflicto('MESA_CON_PENDIENTES', 'Hay una cuenta en la mesa: pásala antes de cerrar la mesa.');
      for (const x of gente(m)) if (x.cuenta.estado === 'pidiendo') cerrarCuentaDe(x);
      estadoDeLaMesa(m);
      tocar(m);
      avisar();
      return detalleDe(m);
    },
    async mesaLimpia(mesaId, sesionId) {
      await entrar('mesaLimpia', mesaId, sesionId);
      const m = mesaDeSesion(mesaId, sesionId);
      const sinServir = comandas.filter((c) => c.mesa_id === m.id && (c.estado === 'abierta' || c.estado === 'atendida'));
      if (sinServir.length > 0) throw conflicto('MESA_CON_PENDIENTES', `Falta servir la ronda ${sinServir.map((c) => c.secuencia).join(', ')}.`);
      if (m.estado !== 'pagada') throw conflicto('MESA_CON_PENDIENTES', 'La mesa todavía no está pagada.');
      cierraLaMesa(m);
      avisar();
      return detalleDe(m);
    },
    async reabrirMesa(mesaId, sesionId) {
      await entrar('reabrirMesa', mesaId, sesionId);
      const m = mesaDeSesion(mesaId, sesionId);
      if (m.estado === 'pagada') throw conflicto('MESA_PAGADA', 'La mesa ya está pagada: ya no se reabre; sólo queda marcarla limpia.');
      for (const x of gente(m)) if (x.cuenta.estado === 'cuenta_cerrada') reabrirCuentaDe(x);
      estadoDeLaMesa(m);
      tocar(m);
      avisar();
      return detalleDe(m);
    },
    async liberar(mesaId, sesionId, conCargos, motivo?: MotivoLiberar) {
      const porElDueno = actuaElDueno;
      await (motivo ? entrar('liberar', mesaId, sesionId, conCargos, motivo) : entrar('liberar', mesaId, sesionId, conCargos));
      // Sin el permiso, el 404 de una ruta que no existe, antes de mirar la mesa (`liberar_permitido`, AC-29.12 y AC-36.8).
      if (conCargos && !porElDueno && !sesion().permisos.includes('liberar_con_cargos')) throw new ErrorApi(404, 'RECURSO_NO_ENCONTRADO', 'No encontramos lo que buscas.');
      const m = mesaDeSesion(mesaId, sesionId);
      const hayCargos = vivos(m).some((x) => x.cuenta.estado !== 'pagada' && x.cuenta.consumo_centavos > 0);
      if (hayCargos && !conCargos) throw conflicto('CARGOS_SIN_PAGAR', 'Hay consumo por pagar: confirma el pago o libérala con cargos.');
      cierraLaMesa(m);
      // «No había nadie» (AC-42.20): la mesa queda marcada hasta que el dueño la regrese.
      if (motivo === 'no_habia_nadie') m.marcada = { marcada_en: iso(0), por: 'personal', por_nombre: persona.nombre };
      avisar();
      return detalleDe(m);
    },
    async darEntrada(mesaId, sesionId, cupo) {
      await (cupo === undefined ? entrar('darEntrada', mesaId, sesionId) : entrar('darEntrada', mesaId, sesionId, cupo));
      const m = encontrar(mesas, mesaId, 'MESA_NO_ENCONTRADA');
      if (m.sesion_id !== sesionId) throw sinSesion();
      if (m.estado === 'cuenta_cerrada' || m.estado === 'pagada') {
        throw new ErrorApi(409, 'CERRAR_PRIMERO', 'Esta mesa tiene la cuenta cerrada: ciérrala primero (mesa limpia o liberar).', { estado: m.estado });
      }
      const lugares = cupo ?? Math.min(12, Math.max(1, m.capacidad));
      const n = ++nLlave;
      const vence = new Date(ahora() + 180_000).toISOString();
      // Una llave nueva del personal sustituye a la anterior de la mesa (AC-42.4).
      m.llave_en_curso = { cupo: lugares, entradas: 0, vence_en: vence, dada_por: 'personal' };
      tocar(m);
      avisar();
      const cifras = String(482913 + n * 7).padStart(6, '0').slice(-6);
      return { cifras, enlace: `https://carta.cooking/m/llave#secreto${n}`, vence_en: vence, cupo: lugares, entradas: 0, mesa_numero: m.numero } satisfies LlaveDada;
    },
    async todoBien(mesaId, sesionId) {
      await entrar('todoBien', mesaId, sesionId);
      const m = mesaDeSesion(mesaId, sesionId);
      // Las dudas de «No lo conozco» se quitan al tocar «Todo bien» (lectura de la maestra, T-4.23).
      for (const x of gente(m)) x.no_lo_conocen = 0;
      tocar(m);
      avisar();
      return detalleDe(m);
    },
    async mandarRonda(mesaId, sesionId) {
      await entrar('mandarRonda', mesaId, sesionId);
      const m = mesaDeSesion(mesaId, sesionId);
      const listos = gente(m).filter((x) => x.orden === 'lista');
      if (listos.length === 0) throw conflicto('SIN_ORDENES_CONFIRMADAS', 'Nadie ha confirmado su orden todavía.');
      for (const x of listos) x.orden = 'enviada';
      api.crearComanda(m.numero, undefined, 0, false);
      tocar(m);
      avisar();
      return detalleDe(m);
    },
    async cambiarEntrada(mesaId, sesionId, cerrada) {
      await entrar('cambiarEntrada', mesaId, sesionId, cerrada);
      const m = mesaDeSesion(mesaId, sesionId);
      m.entrada_cerrada = cerrada;
      tocar(m);
      avisar();
      return detalleDe(m);
    },
    async cerrarCuenta(miembroId, sesionId) {
      await entrar('cerrarCuenta', miembroId, sesionId);
      const m = mesaDelMiembro(miembroId, sesionId);
      const x = miembroDeMesa(m, miembroId);
      if (x.cuenta.estado === 'pidiendo') cerrarCuentaDe(x);
      estadoDeLaMesa(m);
      tocar(m);
      avisar();
      return detalleDe(m);
    },
    async reabrirCuenta(miembroId, sesionId) {
      await entrar('reabrirCuenta', miembroId, sesionId);
      const m = mesaDelMiembro(miembroId, sesionId);
      const x = miembroDeMesa(m, miembroId);
      if (x.cuenta.estado === 'pagada') throw conflicto('PAGO_YA_VALIDADO', 'El pago de esta cuenta ya se validó.');
      if (x.cuenta.estado === 'cuenta_cerrada') reabrirCuentaDe(x);
      estadoDeLaMesa(m);
      tocar(m);
      avisar();
      return detalleDe(m);
    },
    async validarPago(miembroId, sesionId, totalVistoCentavos) {
      await entrar('validarPago', miembroId, sesionId, totalVistoCentavos);
      const m = mesaDelMiembro(miembroId, sesionId);
      const x = miembroDeMesa(m, miembroId);
      if (x.cuenta.estado === 'pagada') throw conflicto('PAGO_YA_VALIDADO', 'El pago de esta cuenta ya se validó.');
      if (x.cuenta.estado !== 'cuenta_cerrada') throw conflicto('CUENTA_ABIERTA', 'Primero cierra la cuenta.');
      // Como el servidor (AC-29.16): sólo compara, después de los otros dos 409, y no cambia nada. Sin el campo (el JS de la
      // versión anterior) valida sin comparar.
      if (totalVistoCentavos !== undefined && totalVistoCentavos !== x.cuenta.total_a_cobrar_centavos) throw conflicto('TOTAL_CAMBIADO', 'El pago no se validó: la cuenta cambió. Revisa el total nuevo.');
      x.cuenta.estado = 'pagada';
      x.cuenta.pago_validado = { en: iso(0), por: { tipo: 'personal', nombre: persona.nombre } };
      estadoDeLaMesa(m);
      tocar(m);
      avisar();
      return detalleDe(m);
    },
    async quitar(miembroId, sesionId) {
      await entrar('quitar', miembroId, sesionId);
      const m = mesaDelMiembro(miembroId, sesionId);
      const x = miembroDeMesa(m, miembroId);
      if (x.cuenta.estado === 'retirado') throw conflicto('COMENSAL_FUERA_DE_LA_MESA', 'Ese comensal ya no está en la mesa.');
      if (x.cuenta.partidas.some((p) => p.estado === 'vigente'))
        throw conflicto('CARGOS_POR_CANCELAR', 'Tiene platillos pedidos: cancélalos antes de quitarlo, o pasa su cuenta.');
      x.cuenta.estado = 'retirado';
      x.orden = null;
      estadoDeLaMesa(m);
      tocar(m);
      avisar();
      return detalleDe(m);
    },
    async perdioSuLugar(miembroId, sesionId) {
      await entrar('perdioSuLugar', miembroId, sesionId);
      const m = mesaDelMiembro(miembroId, sesionId);
      const x = miembroDeMesa(m, miembroId);
      if (x.cuenta.consumo_centavos === 0) throw conflicto('SIN_CARGOS', 'No tiene cargos: quítalo de la mesa.');
      x.cuenta.estado = 'flotante';
      x.orden = null;
      estadoDeLaMesa(m);
      tocar(m);
      avisar();
      return detalleDe(m);
    },
    async pasarCuenta(miembroId, sesionId, destinoId) {
      await entrar('pasarCuenta', miembroId, sesionId, destinoId);
      const m = mesaDelMiembro(miembroId, sesionId);
      const x = miembroDeMesa(m, miembroId);
      const d = miembroDeMesa(m, destinoId);
      if (x.cuenta.estado === 'retirado') {
        // Como el servidor: si la tiene otra persona se dice quién; si la tiene la elegida (o nadie), ya estaba hecho.
        let tiene = laTiene.get(x.id);
        while (tiene && laTiene.has(tiene)) tiene = laTiene.get(tiene);
        const otra = gente(m).find((y) => y.id === tiene && y.id !== d.id && y.cuenta.estado !== 'retirado');
        if (otra) throw conflicto('CUENTA_YA_TOMADA', `La cuenta de ${x.alias} la tiene ${otra.alias}.`);
        throw conflicto('COMENSAL_FUERA_DE_LA_MESA', 'Ese comensal ya no está en la mesa.');
      }
      if (x.cuenta.estado === 'pagada') throw conflicto('PAGO_YA_VALIDADO', 'El pago de esta cuenta ya está validado.');
      if (d.cuenta.estado !== 'pidiendo') throw conflicto('DESTINO_NO_DISPONIBLE', 'Esa cuenta ya no admite más cargos: elige a quien siga pidiendo.');
      moverCuenta(x, d);
      estadoDeLaMesa(m);
      tocar(m);
      avisar();
      return detalleDe(m);
    },
    async cancelarItem(itemId, sesionId) {
      await entrar('cancelarItem', itemId, sesionId);
      const m = mesas.find((y) => y.sesion_id === sesionId);
      if (!m) throw sinSesion();
      const c = comandas.find((y) => y.por_comensal.some((p) => p.items.some((i) => i.item_id === itemId)));
      if (!c) throw conflicto('ITEM_SIN_COMANDA', 'Ese platillo todavía no está en una comanda: el comensal puede quitarlo.');
      if (c.estado !== 'abierta') throw conflicto('COCINA_YA_EMPEZO', 'La cocina ya empezó esta comanda: avísale a la cocina.');
      for (const p of c.por_comensal) for (const i of p.items) if (i.item_id === itemId) i.estado = 'cancelado_personal';
      if (c.por_comensal.every((p) => p.items.every((i) => i.estado === 'cancelado_personal'))) c.estado = 'cancelada';
      for (const x of gente(m)) for (const p of x.cuenta.partidas) if (p.item_id === itemId) p.estado = 'cancelado_personal';
      for (const x of gente(m)) recalcular(x);
      estadoDeLaMesa(m);
      tocar(m);
      avisar();
      return detalleDe(m);
    },
  };
  /** A quién pasó cada cuenta que se movió. */
  const laTiene = new Map<string, string>();
  function moverCuenta(x: MiembroOp, d: MiembroOp) {
    d.cuenta.partidas.push(...x.cuenta.partidas);
    x.cuenta.partidas = [];
    x.cuenta.estado = 'retirado';
    x.orden = null;
    laTiene.set(x.id, d.id);
    recalcular(x);
    recalcular(d);
  }
  function cerrarCuentaDe(x: MiembroOp) {
    x.cuenta.estado = 'cuenta_cerrada';
    x.orden = null;
    x.cuenta.cerrada = { en: iso(0), por: { tipo: 'personal', nombre: persona.nombre } };
  }
  function reabrirCuentaDe(x: MiembroOp) {
    x.cuenta.estado = 'pidiendo';
    // Como el servidor: sus órdenes quedaron cerradas y no hay ninguna armándose hasta que vuelva a pedir.
    x.orden = null;
    x.cuenta.cerrada = null;
  }

  const api = {
    servicio,
    miembros,
    linea: servidor,
    llamadas: llamadasHechas,
    cuantas: (metodo: MetodoOp) => llamadasHechas.filter((l) => l.metodo === metodo).length,
    mesas,
    comandas,
    platillos,
    etagMesas,
    /** Un comensal confirma su orden: nace una comanda abierta y el servidor avisa por la línea. */
    crearComanda(numero: number, items: { nombre: string; cantidad: number; notas?: string }[] = [{ nombre: 'Cochinita pibil', cantidad: 2 }], haceMin = 0, avisa = true, extra: Partial<ComandaOp> = {}): ComandaOp {
      const mesa = mesas.find((m) => m.numero === numero)!;
      const secuencia = comandas.filter((c) => c.mesa_id === mesa.id).length + 1;
      const n = ++nComanda;
      const quien = gente(mesa)[0];
      const c: ComandaOp = {
        id: idComanda(n),
        mesa_id: mesa.id,
        mesa_numero: mesa.numero,
        sesion_id: mesa.sesion_id ?? uuid('0f', numero),
        secuencia,
        estado: 'abierta',
        creada_en: iso(haceMin),
        atendida_en: null,
        servida_en: null,
        atendida_por: null,
        total_estimado: items.reduce((t, i) => t + i.cantidad * 145, 0),
        num_comensales: 1,
        por_comensal: [
          {
            miembro_id: quien?.id ?? uuid('11', n),
            alias: quien?.alias ?? 'Ana',
            items: items.map((i, k) => ({ item_id: uuid('12', n * 10 + k), nombre: i.nombre, cantidad: i.cantidad, notas: i.notas ?? null, estado: 'vigente' as const })),
          },
        ],
      };
      Object.assign(c, extra);
      mesa.estado = mesa.estado === 'libre' ? 'abierta' : mesa.estado;
      mesa.sesion_id ??= c.sesion_id;
      comandas.push(c);
      if (quien) {
        for (const i of c.por_comensal[0]!.items) {
          const subtotal = i.cantidad * 14500;
          quien.cuenta.partidas.push({ item_id: i.item_id, platillo_id: idPlatillo(1), nombre: i.nombre, cantidad: i.cantidad, notas: i.notas ?? null, precio_unitario: 145, subtotal_centavos: subtotal, pidio: quien.id, origen: 'comensal', estado: 'vigente', cancelada: null, responde: [{ miembro_id: quien.id, parte_pb: 10000, importe_centavos: subtotal }] });
        }
        recalcular(quien);
      }
      // Como el servidor: con la comanda sale la ronda entera, y lo que iba en ella ya no está «armándose».
      for (const x of gente(mesa)) if (x.orden === 'lista' || x.orden === 'no_va_a_pedir') x.orden = 'enviada';
      if (quien?.orden === 'armando') quien.orden = 'enviada';
      version += 1;
      if (avisa) avisar();
      return structuredClone(c);
    },
    crearLlamada(numero: number, avisa = true): LlamadaOp {
      const mesa = mesas.find((m) => m.numero === numero)!;
      const l: LlamadaOp = { id: idLlamada(++nLlamada), mesa_id: mesa.id, mesa_numero: numero, motivo: 'atencion', creada_en: iso(0), atendida_en: null };
      llamadas.push(l);
      if (avisa) avisar();
      return structuredClone(l);
    },
    /** Abre la mesa con gente: la lista y el detalle la ven al instante (sin aviso: nadie escuchaba). */
    abrirMesa(numero: number, semillas: SemillaMiembro[], parche: Partial<MesaOp> = {}): MiembroOp[] {
      const mesa = mesas.find((m) => m.numero === numero)!;
      mesa.estado = 'abierta';
      mesa.sesion_id ??= uuid('0f', numero);
      mesa.abierta_en ??= iso(30);
      mesa.ultima_accion_en ??= iso(5);
      miembros[mesa.id] = semillas.map((x) => miembroDe(x));
      Object.assign(mesa, parche);
      estadoDeLaMesa(mesa);
      if (parche.estado) mesa.estado = parche.estado;
      version += 1;
      return structuredClone(miembros[mesa.id]!);
    },
    /** El comensal cambia su propina declarada (hasta que el personal valide, AC-37.8): el total a cobrar cambia. */
    cambiarPropina(numero: number, alias: string, centavosDePropina: number) {
      const mesa = mesas.find((m) => m.numero === numero)!;
      const x = gente(mesa).find((y) => y.alias === alias)!;
      x.cuenta.propina_centavos = centavosDePropina;
      recalcular(x);
      version += 1;
    },
    /** «Yo pago la de Ana» desde el teléfono de un comensal (AC-31.14): `quien` se queda con la cuenta de `de`, que quedó en la mesa. */
    tomarCuenta(numero: number, de: string, quien: string, avisa = true) {
      const mesa = mesas.find((m) => m.numero === numero)!;
      const [x, d] = [de, quien].map((alias) => gente(mesa).find((y) => y.alias === alias)!);
      moverCuenta(x!, d!);
      estadoDeLaMesa(mesa);
      tocar(mesa);
      if (avisa) avisar();
    },
    /** Entraron `n` personas con la llave del personal (AC-42.4): «Entraron N de M» sube y la versión cambia. */
    entraron(numero: number, n: number, avisa = true) {
      const mesa = mesas.find((m) => m.numero === numero)!;
      if (mesa.llave_en_curso) mesa.llave_en_curso.entradas = Math.min(mesa.llave_en_curso.cupo, mesa.llave_en_curso.entradas + n);
      version += 1;
      if (avisa) avisar();
    },
    /** Otro aparato dio una llave nueva en la mesa: sustituye a la anterior (AC-42.4). */
    otraLlave(numero: number, cupo = 4, dadaPor: 'personal' | 'operador' = 'personal') {
      const mesa = mesas.find((m) => m.numero === numero)!;
      mesa.llave_en_curso = { cupo, entradas: 0, vence_en: new Date(ahora() + 180_000).toISOString(), dada_por: dadaPor };
      version += 1;
      avisar();
    },
    /** `cuantos` comensales dijeron «No lo conozco» de `alias` (AC-42.16): el piso lo cuenta en `dudas`. */
    dudar(numero: number, alias: string, cuantos = 2) {
      const mesa = mesas.find((m) => m.numero === numero)!;
      gente(mesa).find((x) => x.alias === alias)!.no_lo_conocen = cuantos;
      version += 1;
    },
    /** La mesa marcada con «No había nadie» por `por` (AC-42.20), sin pasar por «liberar». */
    marcar(numero: number, por: 'personal' | 'dueno' = 'personal', nombre: string | null = 'Marisol') {
      const mesa = mesas.find((m) => m.numero === numero)!;
      mesa.marcada = { marcada_en: iso(10), por, por_nombre: nombre };
      version += 1;
    },
    /** Regresar la mesa marcada: sólo el dueño, desde su panel (AC-42.20). */
    regresar(mesaId: string): MesaDetalleOp {
      const mesa = encontrar(mesas, mesaId, 'MESA_NO_ENCONTRADA');
      mesa.marcada = null;
      version += 1;
      avisar();
      return detalleDe(mesa);
    },
    /** Sin avisos por la línea (como una línea caída): lo que cambie sólo se ve si el teléfono vuelve a leer. */
    silenciarAvisos(silenciar = true) {
      silenciado = silenciar;
    },
    /** La respuesta de este método llega tarde: la acción ya se aplicó, pero el teléfono no la recibe hasta soltarla. */
    retener(metodo: MetodoOp): () => void {
      let soltar = () => {};
      retenidas[metodo] = new Promise<void>((r) => {
        soltar = () => {
          delete retenidas[metodo];
          r();
        };
      });
      return soltar;
    },
    /** Cambios de reloj: la última acción de la mesa fue hace `min` minutos. */
    ultimaAccion(numero: number, haceMin: number) {
      mesas.find((m) => m.numero === numero)!.ultima_accion_en = iso(haceMin);
    },
    /** El dueño cambia en sus ajustes los tiempos o los sonidos (AC-30.15): el piso lo trae, con aviso. */
    cambiarSinMovimiento({ sonidos, ...minutos }: Partial<Omit<typeof sinMovimiento, 'sonidos'>> & { sonidos?: Partial<typeof sinMovimiento.sonidos> }) {
      sinMovimiento = { ...sinMovimiento, ...minutos, sonidos: { ...sinMovimiento.sonidos, ...sonidos } };
      version += 1;
      avisar();
    },
    /** Lo que hace el dueño desde su panel, con las mismas acciones y sin que le falte ningún permiso. */
    comoDueno<T>(hacer: () => Promise<T>): Promise<T> {
      actuaElDueno = true;
      try {
        return hacer(); // la acción toma quién la hace al empezar, antes de su primera espera
      } finally {
        actuaElDueno = false;
      }
    },
    /** El dueño le da o le quita permisos a la persona: la versión cambia, sin avisar (el teléfono se entera cuando vuelva a leer). */
    cambiarPermisos(permisos: Permiso[]) {
      permisosVigentes = permisos;
      version += 1;
    },
    /** El dueño cambia el rol de quien tiene la sesión: como en el servidor (AC-26.3), la sesión deja de valer. */
    cambiarRol(nuevo: 'mesero' | 'capitan') {
      roles[persona.id] = nuevo;
      rol = nuevo;
      autenticado = false;
      servidor.terminar('sesion_revocada');
    },
    /** El aparato (T-3.29): lo que hace el dueño desde su panel y el tiempo, desde el punto de vista del teléfono. */
    aparato: {
      /** El dueño aprueba el código que pidió el aparato: la siguiente pregunta lo recoge. */
      aprobar() {
        if (codigoAparato) codigoAparato.estado = 'aprobado';
      },
      /** El aparato queda autorizado sin pasar por el código (otra pestaña, o el dueño lo hizo antes). */
      autorizar() {
        aparatoAutorizado = true;
      },
      /** Pasaron los 10 min (o el dueño descartó los pendientes): la siguiente pregunta da 410. */
      vencerCodigo() {
        if (codigoAparato) codigoAparato.estado = 'vencido';
      },
      /** Baja del aparato (o vencimiento a los 3 días): toda ruta da 403 y la línea abierta termina con su motivo. */
      darDeBaja(avisarPorLinea = true) {
        aparatoAutorizado = false;
        codigoAparato = null;
        if (avisarPorLinea) servidor.terminar('aparato_no_autorizado');
      },
      /** Pasaron los 2 min del enlace, o el dueño pidió otro. */
      vencerEnlace() {
        enlaceSirve = false;
      },
      get autorizado() {
        return aparatoAutorizado;
      },
    },
    /** El servidor ya no reconoce la cookie (venció o la persona cambió de PIN). */
    vencerSesion() {
      autenticado = false;
    },
    fallarSiguiente(metodo: MetodoOp, error: ErrorApi) {
      (fallos[metodo] ??= []).push(error);
    },
    /** El siguiente `metodo` se hace en el servidor, pero en vez de su respuesta llega `error` (T-4.142). */
    perderRespuesta(metodo: MetodoOp, error: ErrorApi) {
      (perdidas[metodo] ??= []).push(error);
    },
  };
  // Una respuesta lenta: el resultado se toma al terminar la acción y se entrega cuando se suelta la compuerta.
  for (const clave of Object.keys(servicio) as (keyof ServicioOp)[]) {
    if (clave === 'abrirLinea') continue;
    const original = servicio[clave] as (...a: unknown[]) => Promise<unknown>;
    (servicio as unknown as Record<string, unknown>)[clave] = async (...a: unknown[]) => {
      let r: unknown;
      let fallo: unknown;
      let fallado = false;
      try {
        r = await original(...a);
        const perdida = perdidas[clave as MetodoOp]?.shift();
        if (perdida) throw perdida;
      } catch (error) {
        fallado = true;
        fallo = error;
      }
      // La respuesta (o el error) llega tarde: también una respuesta vieja que dice 403.
      const compuerta = retenidas[clave as MetodoOp];
      if (compuerta) await compuerta;
      if (fallado) throw fallo;
      return r;
    };
  }
  // Lo que ya estaba al entrar: sin aviso, porque nadie lo estaba escuchando todavía.
  for (const n of opciones.sembrar?.comandas ?? []) api.crearComanda(n, undefined, 3, false);
  for (const n of opciones.sembrar?.llamadas ?? []) api.crearLlamada(n, false);
  return api;
}

export type OpSimulado = ReturnType<typeof crearServicioOpSimulado>;
