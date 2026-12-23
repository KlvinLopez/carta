import type { CambiosRestaurante, ServicioAjustes } from '../admin/ajustes/servicio';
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
}

function invalido(campo: string, mensaje: string): ErrorApi {
  return new ErrorApi(422, 'PAYLOAD_INVALIDO', mensaje, { errores: [{ campo: `body.${campo}`, mensaje, tipo: 'value_error' }] });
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

  async function contestar(metodo: Metodo): Promise<Restaurante> {
    const respuesta = { ...restaurante }; // lo de este momento, aunque tarde en llegar
    const cambiada = await alContestar[metodo]?.shift()?.();
    return (cambiada ?? respuesta) as Restaurante;
  }

  const servicio: ServicioAjustes = {
    async cambiar(_rid, cambios: CambiosRestaurante) {
      registrar('cambiar', cambios);
      const malos = erroresDePeticion('RestauranteCambios', cambios);
      if (malos) throw new ErrorApi(422, 'PAYLOAD_INVALIDO', 'Dato inválido.', { errores: malos });
      if ('variante_entrada' in cambios && opciones.rol === 'otro') throw new ErrorApi(404, 'RECURSO_NO_ENCONTRADO', 'No encontramos lo que buscas.');
      if ('nombre' in cambios && !cambios.nombre?.trim()) throw invalido('nombre', 'El nombre no puede quedar vacío.');
      if (cambios.logo_url && !/^https:\/\/[^/@\s]+/.test(cambios.logo_url)) throw invalido('logo_url', 'el logo debe ser una URL https');
      const { horario, mesas_sin_movimiento: tiempos, ...planos } = cambios;
      const sinMovimiento = tiempos ? aplicarSinMovimiento(restaurante.mesas_sin_movimiento ?? SIN_MOVIMIENTO_DE_FABRICA, tiempos) : restaurante.mesas_sin_movimiento;
      restaurante = { ...restaurante, ...planos, mesas_sin_movimiento: sinMovimiento } as Restaurante;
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
