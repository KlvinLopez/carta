import type { ServicioAlta } from '../admin/alta/servicio';
import { lasDe } from '../admin/mesas/pedido';
import type { Importacion, Mesa, Personal, Resultado, Restaurante } from '../admin/alta/tipos';
import { ErrorApi } from '../compartido/http';
import { menuSemilla } from './menuSemilla';
import { crearUnaVezSimulado } from './unaVez';

export interface OpcionesSimulado {
  /** Cuántas consultas devuelven `procesando` antes del estado final. 0 = ya sale `listo`. */
  consultasAntesDeTerminar?: number;
  /** Estado final de la importación. */
  final?: 'listo' | 'fallido' | 'listo-sin-resultado' | 'cancelado' | 'confirmado';
  /** Mensaje de `error_mensaje` cuando termina en `fallido`. */
  errorMensaje?: string;
  /** Si es `true`, la importación nunca termina (para el aviso de 3 minutos). */
  sinTerminar?: boolean;
  /** Borrador que «extrae» el servicio simulado. */
  resultado?: Importacion['resultado'];
  /** Lo que el modelo «supone» que lleva cada platillo (Spec 009, parte 2). */
  propuestas?: Importacion['propuestas'];
  /** Errores por método para ejercitar los estados de fallo. */
  errores?: Partial<Record<keyof ServicioAlta, ErrorApi>>;
}

const AHORA = '2026-11-06T12:00:00Z';

/** El mismo texto que `importaciones.MENSAJE_YA_NO_ESTA`: el servidor lo da en su 404. */
export const YA_NO_ESTA =
  'Ya no tenemos esta carta: las que nadie confirma se borran a los 30 días de subirlas. Sube tu archivo otra vez.';
const yaNoEsta = () => new ErrorApi(404, 'RECURSO_NO_ENCONTRADO', YA_NO_ESTA, { motivo: 'carta_borrada' });
const MAX_CORRIDAS = 3; // como `importaciones.MAX_CORRIDAS`
/** Como `subidas.campo_invalido`: preguntaron con una clave que no creó ninguna. */
const SIN_ARCHIVO = new ErrorApi(422, 'PAYLOAD_INVALIDO', 'Falta el archivo.', {
  errores: [{ campo: 'body.archivo', tipo: 'archivo_requerido', mensaje: 'Falta el archivo.' }],
});

/**
 * Servicio en memoria con la forma exacta del contrato (`app/schemas/*`): lo usan las pruebas y las
 * capturas mientras T-1.9/T-1.5/T-1.6 no están integradas. No duerme: el sondeo lo controla el reloj.
 */
export function crearServicioSimulado(opciones: OpcionesSimulado = {}) {
  const {
    consultasAntesDeTerminar = 2,
    final = 'listo',
    errorMensaje = 'No pudimos leer esta carta. Prueba con otro archivo o captura tus platillos a mano.',
    sinTerminar = false,
    resultado = menuSemilla,
    propuestas = null,
    errores = {},
  } = opciones;

  let consultas = 0;
  let importacion: Importacion | null = null;
  let confirmaciones = 0;
  const llamadas: { metodo: keyof ServicioAlta; argumentos: unknown[] }[] = [];
  const personal: Personal[] = [];
  let mesas: Mesa[] = [];
  let fallosPendientes: Partial<Record<keyof ServicioAlta, ErrorApi[]>> = {};

  const restaurantes: Restaurante[] = [];
  const altas = crearUnaVezSimulado((ids) => ({ ...restaurantes.find((r) => r.id === ids[0])! }));
  const altasDeMesas = crearUnaVezSimulado((ids) => mesas.filter((m) => ids.includes(m.id)));
  /** Las que se habrían pagado. */
  let lecturas = 0;
  const subidas = crearUnaVezSimulado((ids) => {
    if (importacion?.id !== ids[0]) throw yaNoEsta();
    return importacion;
  });

  function anotar<K extends keyof ServicioAlta>(metodo: K, ...argumentos: unknown[]): ErrorApi | undefined {
    llamadas.push({ metodo, argumentos });
    return fallosPendientes[metodo]?.shift() ?? errores[metodo];
  }
  function registrar<K extends keyof ServicioAlta>(metodo: K, ...argumentos: unknown[]) {
    const fallo = anotar(metodo, ...argumentos);
    if (fallo) throw fallo;
  }

  const servicio: ServicioAlta = {
    async consultarRestaurante(rid) {
      registrar('consultarRestaurante', rid);
      const suyo = restaurantes.find((r) => r.id === rid);
      if (!suyo) throw new ErrorApi(404, 'RECURSO_NO_ENCONTRADO', 'No encontramos este recurso.');
      return { ...suyo };
    },
    async crearRestaurante({ nombre, direccion, telefono, email, logo_url }, _signal, acepta, unaVez) {
      const fallo = anotar('crearRestaurante', { nombre, direccion, telefono, email, logo_url }, acepta, unaVez?.clave);
      return altas.atender(unaVez, fallo, () => {
        const base = nombre
          .normalize('NFD')
          .replace(/[̀-ͯ]/g, '')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '');
        const iguales = restaurantes.filter((r) => r.nombre === nombre).length;
        const slug = iguales ? `${base}-${iguales + 1}` : base;
        const restaurante: Restaurante = {
          id: `00000000-0000-4000-8000-0000000000a${restaurantes.length + 1}`,
          nombre,
          slug,
          enlace_personal: `https://carta.cooking/staff/${slug}`,
          direccion: direccion ?? null,
          telefono: telefono ?? null,
          email: email ?? null,
          logo_url: logo_url ?? null,
          tema: 'vino',
          activo: true,
          horario: { horario: null, zona_horaria: 'America/Mexico_City' },
          variante_entrada: 'segura',
          creado_en: AHORA,
        };
        restaurantes.push(restaurante);
        return [restaurante.id];
      });
    },
    async subirCarta(_rid, archivo, _signal, unaVez) {
      const fallo = anotar('subirCarta', archivo?.name ?? null, archivo?.type, archivo?.size, unaVez?.clave);
      return subidas.atender(unaVez, fallo, () => {
        if (!archivo) throw SIN_ARCHIVO;
        consultas = 0;
        lecturas += 1;
        importacion = {
          id: `00000000-0000-4000-8000-0000000000c${lecturas}`,
          estado: 'pendiente',
          archivo_tipo: archivo.type,
          paginas: 2,
          intentos: 0,
          creado_en: AHORA,
        };
        return [importacion.id];
      });
    },
    async consultarImportacion(_rid, id) {
      registrar('consultarImportacion', id);
      if (!importacion || importacion.id !== id) throw yaNoEsta();
      consultas += 1;
      if (importacion.estado === 'confirmado' || importacion.estado === 'fallido') return importacion;
      if (consultas === 1 && consultasAntesDeTerminar > 0 && !sinTerminar) return importacion;
      // El intento se cuenta al tomarla, no al subirla ni al pedir otro.
      if (importacion.estado === 'pendiente') {
        importacion = { ...importacion, estado: 'procesando', intentos: importacion.intentos + 1, iniciado_en: AHORA };
      }
      if (sinTerminar || consultas <= consultasAntesDeTerminar) return importacion;
      if (final === 'listo') {
        importacion = { ...importacion, estado: 'listo', resultado, propuestas, finalizado_en: AHORA };
      } else if (final === 'listo-sin-resultado') {
        importacion = { ...importacion, estado: 'listo', resultado: null, finalizado_en: AHORA };
      } else if (final === 'confirmado') {
        importacion = { ...importacion, estado: 'confirmado', confirmado_en: AHORA };
      } else if (final === 'cancelado') {
        // Un estado que el contrato de hoy no conoce: el cliente no debe quedarse esperando.
        importacion = { ...importacion, estado: 'cancelado' as Importacion['estado'], finalizado_en: AHORA };
      } else {
        importacion = { ...importacion, estado: 'fallido', error_mensaje: errorMensaje, finalizado_en: AHORA };
      }
      return importacion;
    },
    async reintentarImportacion(_rid, id) {
      registrar('reintentarImportacion', id);
      if (!importacion || importacion.id !== id) throw yaNoEsta();
      if (importacion.estado !== 'fallido') {
        throw new ErrorApi(409, 'IMPORTACION_NO_REINTENTABLE', 'Sólo se puede reintentar una lectura que falló.');
      }
      if (importacion.intentos >= MAX_CORRIDAS) {
        throw new ErrorApi(
          409,
          'IMPORTACION_SIN_REINTENTOS',
          'Ya intentamos leer esta carta 3 veces. Sube otro archivo o captura el menú a mano.',
          { intentos: MAX_CORRIDAS },
        );
      }
      consultas = 0;
      importacion = { ...importacion, estado: 'pendiente', error_mensaje: null, resultado: null, propuestas: null, iniciado_en: null, finalizado_en: null };
      return importacion;
    },
    async confirmarImportacion(_rid, id, cuerpo: Resultado) {
      registrar('confirmarImportacion', id, cuerpo);
      if (!importacion || importacion.id !== id) throw yaNoEsta();
      if (importacion.estado === 'fallido') {
        throw new ErrorApi(409, 'IMPORTACION_NO_LISTA', importacion.error_mensaje ?? '', { estado: 'fallido' });
      }
      if (confirmaciones > 0) {
        throw new ErrorApi(409, 'CONFLICTO', 'Esta carta ya se confirmó.');
      }
      // Como `importaciones.casar_respuestas`: un «No lo lleva» que no dice su platillo no confirma nada.
      const sinPlatillo = (cuerpo.no_lo_lleva ?? []).findIndex((r) => !cuerpo.categorias[r.categoria]?.platillos[r.platillo]);
      if (sinPlatillo >= 0) {
        const mensaje = 'Una respuesta no corresponde a ningún platillo.';
        const errores = [{ campo: `body.no_lo_lleva.${sinPlatillo}`, mensaje, tipo: 'respuesta_sin_platillo' }];
        throw new ErrorApi(422, 'PAYLOAD_INVALIDO', mensaje, { errores });
      }
      // Como `importaciones.casar_que_lleva`: ni el de un platillo que no está, ni dos del mismo.
      const vistos = new Set<string>();
      cuerpo.que_lleva?.forEach((r, n) => {
        const lugar = `${r.categoria} ${r.platillo}`;
        if (cuerpo.categorias[r.categoria]?.platillos[r.platillo] && !vistos.has(lugar)) return void vistos.add(lugar);
        const mensaje = 'Una respuesta no corresponde a ningún platillo.';
        const tipo = vistos.has(lugar) ? 'respuesta_repetida' : 'respuesta_sin_platillo';
        throw new ErrorApi(422, 'PAYLOAD_INVALIDO', mensaje, { errores: [{ campo: `body.que_lleva.${n}`, mensaje, tipo }] });
      });
      confirmaciones += 1;
      importacion = { ...(importacion as Importacion), estado: 'confirmado', propuestas: null, confirmado_en: AHORA };
      return importacion;
    },
    async crearMesas(_rid, datos, _signal, unaVez) {
      const fallo = anotar('crearMesas', datos, unaVez?.clave);
      return altasDeMesas.atender(unaVez, fallo, () => {
        const ya = mesas.length;
        const nuevas = Array.from({ length: datos.cantidad }, (_, i) => ({
          id: `00000000-0000-4000-8000-00000000d${String(ya + i + 1).padStart(3, '0')}`,
          numero: ya + i + 1,
          codigo_publico: `Jx3k9QwLmN2pR7sT4vY8z${ya + i + 1}`,
          url_publica: `https://carta.cooking/m/Jx3k9QwLmN2pR7sT4vY8z${ya + i + 1}`,
          capacidad: datos.capacidad,
          activa: true,
        }));
        mesas = [...mesas, ...nuevas];
        return nuevas.map((m) => m.id);
      });
    },
    async consultarMesas(rid, ids) {
      registrar('consultarMesas', rid, ids);
      return lasDe(mesas, ids);
    },
    async descargarQr(rid) {
      registrar('descargarQr', rid);
      return new Blob(['%PDF-1.4\n%simulado\n'], { type: 'application/pdf' });
    },
    async crearPersonal(_rid, datos) {
      // Se registra el nombre y el rol; el PIN NO queda en el registro de llamadas de la simulación.
      registrar('crearPersonal', { nombre: datos.nombre, rol: datos.rol });
      const creado: Personal = {
        id: `00000000-0000-4000-8000-00000000e${String(personal.length + 1).padStart(3, '0')}`,
        nombre: datos.nombre,
        rol: datos.rol,
        activo: true,
        creado_en: AHORA,
        datos_quitados: false,
      };
      personal.push(creado);
      return creado;
    },
  };

  return {
    servicio,
    llamadas,
    /** Otra pestaña confirmó la importación: la siguiente lectura la devuelve `confirmado`. */
    marcarConfirmada() {
      if (importacion) importacion = { ...importacion, estado: 'confirmado', confirmado_en: AHORA };
    },
    /** La purga la aparta (no se puede confirmar) y después se lleva la fila, como en el servidor. */
    apartar() {
      if (!importacion) return;
      importacion = { ...importacion, estado: 'fallido', intentos: MAX_CORRIDAS, iniciado_en: null, error_mensaje: YA_NO_ESTA };
    },
    borrar() {
      importacion = null;
    },
    /** Encola un fallo para la próxima llamada a `metodo` (después vuelve a funcionar). */
    fallarUnaVez(metodo: keyof ServicioAlta, error: ErrorApi) {
      fallosPendientes = { ...fallosPendientes, [metodo]: [...(fallosPendientes[metodo] ?? []), error] };
    },
    /** Lo que quedó en el «servidor». */
    restaurantes: () => restaurantes.map((r) => ({ ...r })),
    mesas: () => mesas.map((m) => ({ ...m })),
    /** La próxima alta queda, pero su respuesta no llega. */
    perderRespuesta: (metodo: 'crearRestaurante' | 'crearMesas' | 'subirCarta', veces = 1) =>
      ({ crearRestaurante: altas, crearMesas: altasDeMesas, subirCarta: subidas })[metodo].perderRespuesta(veces),
    lecturas: () => lecturas,
    veces: (metodo: keyof ServicioAlta) => llamadas.filter((l) => l.metodo === metodo).length,
    ultima: (metodo: keyof ServicioAlta) => [...llamadas].reverse().find((l) => l.metodo === metodo),
  };
}

export type Simulado = ReturnType<typeof crearServicioSimulado>;
