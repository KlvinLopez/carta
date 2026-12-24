import type { CambiosRestaurante, Correo, ServicioAjustes } from '../admin/ajustes/servicio';
import type { Restaurante } from '../admin/alta/tipos';
import { erroresDePeticion } from '../admin/gestion/utilesContrato';
import { ErrorApi } from '../compartido/http';
import { aplicarSinMovimiento, SIN_MOVIMIENTO_DE_FABRICA } from './sinMovimientoSimulado';

export const restauranteSemilla: Restaurante = {
  id: '11111111-1111-4111-8111-111111111111',
  nombre: 'Taquería El Paso',
  slug: 'taqueria-el-paso',
  direccion: 'Av. Juárez 120, Centro',
  telefono: '55 1234 5678',
  email: 'hola@elpaso.mx',
  logo_url: null,
  tema: 'vino',
  activo: true,
  creado_en: '2026-11-01T12:00:00Z',
  horario: { horario: null, zona_horaria: 'America/Mexico_City' },
  variante_entrada: 'segura',
  mesas_sin_movimiento: SIN_MOVIMIENTO_DE_FABRICA,
  enlace_personal: 'https://carta.cooking/staff/taqueria-el-paso',
};

type Metodo = keyof ServicioAjustes;

function zonaValida(zona: string): boolean {
  try {
    new Intl.DateTimeFormat('es', { timeZone: zona });
    return true;
  } catch {
    return false;
  }
}

export interface OpcionesAjustesSimulado {
  restaurante?: Restaurante;
  errores?: Partial<Record<Metodo, ErrorApi>>;
  /** Quién es el operador: sólo el propietario cambia la variante de entrada (AC-42.14); a otro, el 404 de siempre. */
  rol?: 'propietario' | 'otro';
  /** Cómo está el correo guardado (T-4.58); por omisión, es el de la cuenta con la que entró. */
  correo?: Partial<Correo>;
}

/** El correo con el que entra el dueño simulado: guardarlo lo comprueba solo. */
export const CORREO_DE_LA_CUENTA = restauranteSemilla.email ?? '';

/** Recién mandado uno, cuánto falta para que pedir otro mande algo (`correo_comprobado.EN_CURSO`). */
const EN_CURSO_S = 20;

function invalido(campo: string, mensaje: string): ErrorApi {
  return new ErrorApi(422, 'PAYLOAD_INVALIDO', mensaje, { errores: [{ campo: `body.${campo}`, mensaje, tipo: 'value_error' }] });
}

/**
 * Los textos como los guarda el servidor (`app/schemas/comun.py`): sin formato invisible (salvo ZWNJ, ZWJ y las
 * etiquetas de bandera) ni espacios en las orillas y, en el nombre, con un solo espacio. Escrito aparte de
 * `restauranteDatos.comoLoGuarda` a propósito: si el panel compara mal, una prueba lo ve.
 */
function comoElServidor<T extends object>(cambios: T): T {
  const seQueda = (c: string) => {
    const punto = c.codePointAt(0)!;
    return !/\p{Cf}/u.test(c) || punto === 0x200c || punto === 0x200d || (punto >= 0xe0020 && punto <= 0xe007f);
  };
  return Object.fromEntries(
    Object.entries(cambios).map(([campo, valor]) => {
      if (typeof valor !== 'string' || !['nombre', 'direccion', 'telefono', 'email', 'logo_url'].includes(campo)) return [campo, valor];
      let texto = Array.from(valor).filter(seQueda).join('').trim();
      for (let previo = ''; previo !== texto; ) {
        previo = texto;
        texto = texto.trim().replace(/^[\u200c\u200d]+|[\u200c\u200d]+$/g, '');
      }
      return [campo, campo === 'nombre' ? texto.split(/\s+/).join(' ') : texto];
    }),
  ) as T;
}

/** Servicio en memoria de Ajustes: `PATCH` parcial (sólo cambia lo enviado) y el logo sólo `https`. */
export function crearServicioAjustesSimulado(opciones: OpcionesAjustesSimulado = {}) {
  let restaurante: Restaurante = { ...(opciones.restaurante ?? restauranteSemilla) };
  const llamadas: { metodo: Metodo; argumentos: unknown[] }[] = [];
  let pendientes: Partial<Record<Metodo, ErrorApi[]>> = {};
  const alContestar: Partial<Record<Metodo, (() => unknown)[]>> = {};

  function registrar(metodo: Metodo, ...argumentos: unknown[]) {
    llamadas.push({ metodo, argumentos });
    const fallo = pendientes[metodo]?.shift() ?? opciones.errores?.[metodo];
    if (fallo) throw fallo;
  }

  async function contestar<T = Restaurante>(metodo: Metodo, respuesta = { ...restaurante } as T): Promise<T> {
    // La respuesta es lo de este momento, aunque tarde en llegar.
    const cambiada = await alContestar[metodo]?.shift()?.();
    return (cambiada ?? respuesta) as T;
  }

  // Como el servidor (T-4.58): guardar otro correo manda uno, si se puede, y se espera el botón; el mismo con otras
  // mayúsculas se queda como estaba, salvo que faltara mandarlo; el de la cuenta se comprueba solo; quien no es el dueño sólo
  // ve si está comprobado.
  const normal = (correo: string | null | undefined) => (correo ?? '').trim().toLowerCase();
  const estadoAlGuardar = (correo: string | null | undefined, seMando = true): Correo['estado'] => {
    if (!normal(correo)) return 'vacio';
    if (normal(correo) === CORREO_DE_LA_CUENTA) return 'de_la_cuenta';
    return seMando ? 'esperando' : 'falta';
  };
  function guardarCorreo(correo: string | null | undefined) {
    if (normal(correo) === normal(restaurante.email) && delCorreo.estado !== 'falta') return;
    const estado = estadoAlGuardar(correo, delCorreo.puede_mandar !== false && !delCorreo.puede_desde);
    delCorreo = { ...delCorreo, estado, reintentar_en_s: estado === 'esperando' ? EN_CURSO_S : 0 };
  }
  let delCorreo: Partial<Correo> = { estado: estadoAlGuardar(restaurante.email), ...opciones.correo };
  function verCorreo(): Correo {
    const dueno = opciones.rol !== 'otro';
    const estado = delCorreo.estado!;
    const paraOtros = estado === 'vacio' || estado === 'no_sirve' ? estado : estado === 'comprobado' || estado === 'de_la_cuenta' ? 'comprobado' : 'falta';
    return {
      correo: restaurante.email ?? null,
      estado: dueno ? estado : paraOtros,
      puede_cambiarlo: dueno,
      puede_mandar: delCorreo.puede_mandar ?? true,
      reintentar_en_s: dueno ? (delCorreo.reintentar_en_s ?? 0) : 0,
      puede_desde: dueno ? (delCorreo.puede_desde ?? null) : null,
    };
  }

  const servicio: ServicioAjustes = {
    async cambiar(_rid, cambios: CambiosRestaurante) {
      registrar('cambiar', cambios);
      const malos = erroresDePeticion('RestauranteCambios', cambios);
      if (malos) throw new ErrorApi(422, 'PAYLOAD_INVALIDO', 'Dato inválido.', { errores: malos });
      if (('variante_entrada' in cambios || 'email' in cambios) && opciones.rol === 'otro') throw new ErrorApi(404, 'RECURSO_NO_ENCONTRADO', 'No encontramos lo que buscas.');
      if ('nombre' in cambios && !cambios.nombre?.trim()) throw invalido('nombre', 'El nombre no puede quedar vacío.');
      if (cambios.logo_url && !/^https:\/\/[^/@\s]+/.test(cambios.logo_url)) throw invalido('logo_url', 'el logo debe ser una URL https');
      if ('email' in cambios) guardarCorreo(cambios.email);
      const { horario, mesas_sin_movimiento: tiempos, ...planos } = cambios;
      const sinMovimiento = tiempos ? aplicarSinMovimiento(restaurante.mesas_sin_movimiento ?? SIN_MOVIMIENTO_DE_FABRICA, tiempos) : restaurante.mesas_sin_movimiento;
      restaurante = { ...restaurante, ...comoElServidor(planos), mesas_sin_movimiento: sinMovimiento } as Restaurante;
      if (horario) {
        // `PATCH` parcial anidado: `horario: null` borra el horario; lo que no viene no cambia. El servidor
        // guarda una sola forma: un día sin tramos es lo mismo que un día ausente.
        if (horario.horario && !Object.values(horario.horario.dias).some((tramos) => (tramos ?? []).length > 0)) {
          throw invalido('horario', 'Un horario necesita al menos un día con un tramo; para admitir siempre, quita el horario.');
        }
        if (horario.zona_horaria && (!zonaValida(horario.zona_horaria) || ['localtime', 'Factory'].includes(horario.zona_horaria))) {
          throw invalido('horario.zona_horaria', 'Zona horaria desconocida: usa un nombre IANA, como America/Mexico_City.');
        }
        const dias = (h: NonNullable<typeof horario.horario>) =>
          Object.fromEntries(Object.entries(h.dias).filter(([, tramos]) => (tramos ?? []).length > 0));
        restaurante = {
          ...restaurante,
          horario: {
            horario: 'horario' in horario ? (horario.horario ? { version: 1, dias: dias(horario.horario) } : null) : restaurante.horario.horario,
            zona_horaria: horario.zona_horaria ?? restaurante.horario.zona_horaria,
          },
        };
      }
      return contestar('cambiar');
    },
    async leer(_rid) {
      registrar('leer');
      return contestar('leer');
    },
    async correo(_rid) {
      registrar('correo');
      return contestar('correo', verCorreo());
    },
    async mandarCorreo(_rid) {
      registrar('mandarCorreo');
      if (opciones.rol === 'otro') throw new ErrorApi(404, 'RECURSO_NO_ENCONTRADO', 'No encontramos lo que buscas.');
      if (['falta', 'esperando', 'sin_saber'].includes(delCorreo.estado!) && !delCorreo.reintentar_en_s) {
        if (delCorreo.puede_mandar === false) throw new ErrorApi(503, 'SIN_CORREO', 'Por ahora no podemos mandar correos.');
        delCorreo = { ...delCorreo, estado: 'esperando', reintentar_en_s: EN_CURSO_S };
      }
      return contestar('mandarCorreo', verCorreo());
    },
  };

  return {
    servicio,
    llamadas,
    restaurante: () => ({ ...restaurante }),
    fallarUnaVez(metodo: Metodo, error: ErrorApi) {
      pendientes = { ...pendientes, [metodo]: [...(pendientes[metodo] ?? []), error] };
    },
    /** Otra persona, u otra pestaña, cambió el restaurante. */
    cambiarPorFuera: (parte: Partial<Restaurante>) => void (restaurante = { ...restaurante, ...parte }),
    /** Pasó algo con el correo fuera del panel: tocaron el botón, dijeron que no, venció. */
    cambiarCorreo: (parte: Partial<Correo>) => void (delCorreo = { ...delCorreo, ...parte }),
    /**
     * La siguiente respuesta, ya con lo pedido hecho en el servidor: `hacer` la retiene (una promesa), la pierde (lanza) o
     * la cambia por otra cosa (devuelve algo).
     */
    alContestar: (metodo: Metodo, hacer: () => unknown) => void (alContestar[metodo] ??= []).push(hacer),
    veces: (metodo: Metodo) => llamadas.filter((l) => l.metodo === metodo).length,
    ultima: (metodo: Metodo) => [...llamadas].reverse().find((l) => l.metodo === metodo),
  };
}

export type AjustesSimulado = ReturnType<typeof crearServicioAjustesSimulado>;
