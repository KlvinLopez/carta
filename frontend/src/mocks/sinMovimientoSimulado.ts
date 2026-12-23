import {
  campoDe,
  erroresSinMovimiento,
  SIN_EDICIONES,
  ZONAS_SIN_MOVIMIENTO,
  type CambiosSinMovimiento,
  type SinMovimiento,
} from '../admin/ajustes/sinMovimientoDatos';
import { ErrorApi } from '../compartido/http';

/** Con lo que nace un restaurante (migraciones `0004` y `0017`; lo ata `tests/unit/test_textos_sin_movimiento.py`). */
export const SIN_MOVIMIENTO_DE_FABRICA: SinMovimiento = {
  amarillo_min: 20,
  rojo_min: 40,
  revisar_min: 80,
  cerrar_primero_min: 120,
  sonidos: { amarillo: false, rojo: false, revisar: true, cerrar_primero: false },
};

/** Como `app/services/sin_movimiento.py`: lo que no viene no cambia, y el orden se mira con lo guardado, todo o nada. */
export function aplicarSinMovimiento(guardado: SinMovimiento, cambios: CambiosSinMovimiento): SinMovimiento {
  const { sonidos, ...minutos } = cambios;
  const nuevo: SinMovimiento = { ...guardado, ...minutos, sonidos: { ...guardado.sonidos, ...sonidos } };
  const malos = erroresSinMovimiento(nuevo, SIN_EDICIONES);
  const errores = ZONAS_SIN_MOVIMIENTO.filter((z) => malos[z.clave]).map((z) => ({
    campo: `body.mesas_sin_movimiento.${campoDe(z.clave)}`,
    mensaje: malos[z.clave]!.mensaje,
    tipo: 'orden_de_tiempos',
  }));
  if (errores.length > 0) throw new ErrorApi(422, 'PAYLOAD_INVALIDO', errores[0]!.mensaje, { errores });
  return nuevo;
}
