import type { AvisoDelEquipo, ServicioAvisoEquipo } from '../admin/personal/servicioAviso';
import { ErrorApi } from '../compartido/http';
import { AVISO_SIMULADO } from './servicioOpSimulado';

interface Opciones {
  publicados?: boolean;
  falta?: AvisoDelEquipo['falta'];
}

/** Lo que contesta `GET /admin/restaurantes/{rid}/aviso-del-equipo`, con datos inventados (T-4.115). */
export function avisoDelEquipoSimulado({ publicados = true, falta = [] }: Opciones = {}): AvisoDelEquipo {
  if (!publicados) return { publicados: false, en_revision: false, corto: null, completo: null, falta: [] };
  return {
    publicados: true,
    en_revision: true,
    corto: structuredClone(AVISO_SIMULADO.corto.bloques),
    completo: structuredClone(AVISO_SIMULADO.completo.bloques),
    falta,
  };
}

export function crearServicioAvisoEquipoSimulado(opciones: Opciones = {}) {
  // Sin decir qué falta, lo que manda el servidor cuando nada falta; las pruebas de Ajustes lo cambian.
  let falta = opciones.falta ?? null;
  let pedidos = 0;
  const fallos: ErrorApi[] = [];
  const servicio: ServicioAvisoEquipo = {
    async leer() {
      pedidos += 1;
      const fallo = fallos.shift();
      if (fallo) throw fallo;
      return avisoDelEquipoSimulado({ publicados: opciones.publicados, falta: falta ?? ['domicilio', 'correo'] });
    },
  };
  return {
    servicio,
    cuantas: () => pedidos,
    faltan: (nuevas: AvisoDelEquipo['falta']) => {
      falta = nuevas;
    },
    fallarSiguiente: (error: ErrorApi) => {
      fallos.push(error);
    },
  };
}
