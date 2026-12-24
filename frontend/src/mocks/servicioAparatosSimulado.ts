import { erroresDePeticion } from '../admin/gestion/utilesContrato';
import type { Aparato, AparatosLista, ServicioAparatos } from '../admin/personal/aparatos';
import { ErrorApi } from '../compartido/http';

const AHORA = '2026-12-13T12:00:00Z';
const NO_ENCONTRADO = () => new ErrorApi(404, 'RECURSO_NO_ENCONTRADO', 'No encontramos lo que buscas.');

export function uuidAparato(n: number): string {
  return `00000000-0000-4000-8000-0000000a${String(n).padStart(4, '0')}`;
}

export function aparatoDe(n: number, parche: Partial<Aparato> = {}): Aparato {
  return {
    id: uuidAparato(n),
    nombre: `Aparato ${n}`,
    autorizado_en: '2026-12-01T15:00:00Z',
    ultimo_uso_en: '2026-12-13T11:57:00Z',
    vence_en: '2026-12-16T11:57:00Z',
    ultima_persona: null,
    ...parche,
  };
}

export const aparatosSemilla: Aparato[] = [
  aparatoDe(1, {
    nombre: 'Tablet de la barra',
    ultima_persona: { id: '00000000-0000-4000-8000-0000000e0002', nombre: 'Ernesto' },
  }),
  aparatoDe(2, { nombre: 'Teléfono de Marisol', ultimo_uso_en: '2026-12-12T20:00:00Z', vence_en: '2026-12-15T20:00:00Z' }),
];

/** El enlace de «Usar este teléfono» que daría el servidor la vez `n`, con la dirección de la carta. */
export const enlaceDe = (n: number) => `https://carta.example/staff/la-ceiba#pase=${'Zx9_'.repeat(10)}${String(n).padStart(3, '0')}`;

type Metodo = keyof ServicioAparatos;

export interface OpcionesAparatosSimulado {
  aparatos?: Aparato[];
  pendientes?: number;
  /** Tope de aparatos que dice el servidor (20 en la v1). */
  maximo?: number;
  /** Códigos que el servidor acepta (sin guion y en mayúsculas); cualquier otro da 409 `CODIGO_NO_VALIDO`. */
  codigosValidos?: string[];
  /** `false` imita a un gerente: toda ruta responde 404 (AC-41.10). */
  propietario?: boolean;
  errores?: Partial<Record<Metodo, ErrorApi>>;
}

const normalizar = (codigo: string) => codigo.replace(/[\s-]/g, '').toUpperCase();

/**
 * Servicio en memoria con la forma de `app/schemas/aparato.py` y las reglas de `app/services/aparatos.py`:
 * el código se normaliza, uno no válido da 409 `CODIGO_NO_VALIDO` sin decir por qué, con 20 aparatos 409
 * `DEMASIADOS_APARATOS`, y un gerente recibe 404 en todo. Cada respuesta se valida contra el esquema.
 */
export function crearServicioAparatosSimulado(opciones: OpcionesAparatosSimulado = {}) {
  let aparatos = (opciones.aparatos ?? aparatosSemilla).map((a) => ({ ...a }));
  let pendientes = opciones.pendientes ?? 0;
  const MAX_APARATOS = opciones.maximo ?? 20;
  const validos = new Set((opciones.codigosValidos ?? ['K7QM3XRA']).map(normalizar));
  const llamadas: { metodo: Metodo; argumentos: unknown[] }[] = [];
  const pendientesDeFallo: Partial<Record<Metodo, ErrorApi[]>> = {};
  let siguiente = aparatos.length + 1;
  let enlaces = 0;

  function registrar(metodo: Metodo, ...argumentos: unknown[]) {
    llamadas.push({ metodo, argumentos });
    if (opciones.propietario === false) throw NO_ENCONTRADO();
    const fallo = pendientesDeFallo[metodo]?.shift() ?? opciones.errores?.[metodo];
    if (fallo) throw fallo;
  }
  function contrato(nombre: string, valor: unknown) {
    const malos = erroresDePeticion(nombre, valor);
    if (malos) throw new ErrorApi(422, 'PAYLOAD_INVALIDO', 'Dato inválido.', { errores: malos });
  }
  const lista = (): AparatosLista => ({ aparatos: aparatos.map((a) => ({ ...a })), maximo: MAX_APARATOS, pendientes });

  const servicio: ServicioAparatos = {
    async listar() {
      registrar('listar');
      return lista();
    },
    async aprobar(_rid, datos) {
      registrar('aprobar', datos);
      contrato('AprobarAparato', datos);
      const codigo = normalizar(datos.codigo);
      if (!validos.has(codigo)) {
        throw new ErrorApi(409, 'CODIGO_NO_VALIDO', 'Ese código ya no sirve; pide uno nuevo en el aparato.');
      }
      if (aparatos.length >= MAX_APARATOS) {
        throw new ErrorApi(409, 'DEMASIADOS_APARATOS', `Ya tienes ${MAX_APARATOS} aparatos autorizados. Da de baja uno antes de autorizar otro.`);
      }
      validos.delete(codigo);
      pendientes = Math.max(0, pendientes - 1);
      const nuevo = aparatoDe(siguiente++, { nombre: datos.nombre.trim(), autorizado_en: AHORA, ultimo_uso_en: AHORA, vence_en: '2026-12-16T12:00:00Z' });
      aparatos = [...aparatos, nuevo];
      return { ...nuevo };
    },
    async renombrar(_rid, id, nombre) {
      registrar('renombrar', id, nombre);
      contrato('RenombrarAparato', { nombre });
      const actual = aparatos.find((a) => a.id === id);
      if (!actual) throw NO_ENCONTRADO();
      const nuevo = { ...actual, nombre: nombre.trim() };
      aparatos = aparatos.map((a) => (a.id === id ? nuevo : a));
      return { ...nuevo };
    },
    async darDeBaja(_rid, id) {
      registrar('darDeBaja', id);
      if (!aparatos.some((a) => a.id === id)) throw NO_ENCONTRADO();
      aparatos = aparatos.filter((a) => a.id !== id);
    },
    async descartarPendientes() {
      registrar('descartarPendientes');
      pendientes = 0;
    },
    async usarEsteTelefono() {
      registrar('usarEsteTelefono');
      return { enlace: enlaceDe(++enlaces), vence_en: '2026-12-13T12:02:00Z' };
    },
  };

  return {
    servicio,
    llamadas,
    aparatos: () => aparatos.map((a) => ({ ...a })),
    pendientes: () => pendientes,
    veces: (metodo: Metodo) => llamadas.filter((l) => l.metodo === metodo).length,
    fallarUnaVez(metodo: Metodo, error: ErrorApi) {
      pendientesDeFallo[metodo] = [...(pendientesDeFallo[metodo] ?? []), error];
    },
  };
}

export type AparatosSimulado = ReturnType<typeof crearServicioAparatosSimulado>;
