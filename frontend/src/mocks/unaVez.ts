import { ErrorApi, type UnaVez } from '../compartido/http';
import { tipoDeError } from '../admin/gestion/mensajes';

export const SIN_RESPUESTA = new ErrorApi(0, 'SIN_RED', 'No pudimos conectar con Carta.');

/** Los que da la operación después de buscar la clave (`operadores.dar_de_alta`, `mesas.dar_de_alta`, subir la carta); los demás, antes. */
const TRAS_BUSCAR = [
  'TERMINOS_CAMBIADOS',
  'TOPE_DE_RESTAURANTES',
  'CONFLICTO',
  'RESTAURANTE_YA_NO_ESTA',
  'IMPORTACION_EN_CURSO',
  'CUOTA_DE_IMPORTACIONES',
  'IMPORTACION_NO_DISPONIBLE',
  'ALMACEN_NO_DISPONIBLE',
  'SUBIDA_INCOMPLETA',
  'ARCHIVO_EXCEDE_LIMITE',
  'TIPO_NO_SOPORTADO',
];
const trasBuscar = (e: ErrorApi) => TRAS_BUSCAR.includes(e.codigo) || tipoDeError(e) === 'limite_de_mesas';

const RECORDADAS = 3; // como `idempotencia.MAX_CLAVES_POR_AMBITO`

/** Un alta con `Idempotency-Key`, como el servidor: guarda ids y al repetir los vuelve a leer. Lo que `crear` lanza es un rechazo. */
export function crearUnaVezSimulado<R>(releer: (ids: string[]) => R) {
  const hechas = new Map<string, string[]>();
  let perdidas = 0;
  return {
    /** La próxima crea, pero su respuesta no llega. */
    perderRespuesta: (veces = 1) => void (perdidas += veces),
    atender(unaVez: UnaVez | undefined, fallo: ErrorApi | undefined, crear: () => string[]): R {
      if (fallo && !trasBuscar(fallo)) throw fallo;
      const ids = unaVez && hechas.get(unaVez.clave);
      let salida: R;
      if (ids) salida = releer(ids);
      else {
        if (fallo) throw fallo;
        const nuevas = crear();
        if (unaVez) hechas.set(unaVez.clave, nuevas);
        if (hechas.size > RECORDADAS) hechas.delete([...hechas.keys()][0]!);
        salida = releer(nuevas);
      }
      if (perdidas > 0) {
        perdidas -= 1;
        throw SIN_RESPUESTA;
      }
      if (ids) unaVez!.alRepetir();
      return salida;
    },
  };
}
