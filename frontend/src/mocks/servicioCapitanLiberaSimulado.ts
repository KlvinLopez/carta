import { erroresDePeticion } from '../admin/gestion/utilesContrato';
import type { ServicioCapitanLibera } from '../admin/personal/capitanLibera';
import { ErrorApi } from '../compartido/http';

type Metodo = keyof ServicioCapitanLibera;

export interface OpcionesCapitanLiberaSimulado {
  /** Lo que hay guardado al empezar; apagado, como nace un restaurante. */
  activo?: boolean;
  /** `false` imita a un gerente: las dos rutas responden 404. */
  propietario?: boolean;
}

/** Servicio en memoria con las reglas de `app/services/permisos.py`: valida lo que recibe y responde lo guardado. */
export function crearServicioCapitanLiberaSimulado(opciones: OpcionesCapitanLiberaSimulado = {}) {
  let activo = opciones.activo ?? false;
  let propietario = opciones.propietario ?? true;
  const llamadas: { metodo: Metodo; argumentos: unknown[] }[] = [];
  const fallos: Partial<Record<Metodo, { error: unknown; aplicado: boolean }[]>> = {};

  function entrar(metodo: Metodo, ...argumentos: unknown[]) {
    llamadas.push({ metodo, argumentos });
    if (!propietario) throw new ErrorApi(404, 'RECURSO_NO_ENCONTRADO', 'No encontramos lo que buscas.');
    return fallos[metodo]?.shift();
  }

  const servicio: ServicioCapitanLibera = {
    async leer() {
      const fallo = entrar('leer');
      if (fallo) throw fallo.error;
      return { activo };
    },
    async guardar(_rid, valor) {
      const fallo = entrar('guardar', valor);
      const errores = erroresDePeticion('CapitanLiberaConCargosCambio', { activo: valor });
      if (errores) throw new ErrorApi(422, 'PAYLOAD_INVALIDO', 'Dato inválido.', { errores });
      if (!fallo || fallo.aplicado) activo = valor;
      if (fallo) throw fallo.error;
      return { activo };
    },
  };

  return {
    servicio,
    llamadas,
    guardado: () => activo,
    veces: (metodo: Metodo) => llamadas.filter((l) => l.metodo === metodo).length,
    /** Otra pestaña u otro aparato del dueño lo cambió. */
    cambiarPorFuera: (valor: boolean) => void (activo = valor),
    /** Quien mira deja de ser el dueño. */
    dejarDeSerDueno: () => void (propietario = false),
    /** El siguiente llamado falla; `aplicado`: el servidor sí guardó y se perdió la respuesta. */
    fallarUnaVez(metodo: Metodo, error: unknown, { aplicado = false } = {}) {
      fallos[metodo] = [...(fallos[metodo] ?? []), { error, aplicado }];
    },
  };
}
