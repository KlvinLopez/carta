import { ErrorApi } from '../../compartido/http';

/** Cómo se le explica un fallo a quien está en la mesa; cada clase tiene su pantalla o su aviso. */
export type ClaseError =
  | 'mesa_invalida'
  | 'no_disponible'
  | 'llena'
  | 'cerrada'
  /** Retirado o flotante: el servidor ya no lo tiene en la mesa (403 `FUERA_DE_LA_MESA`). No es una credencial. */
  | 'fuera_de_la_mesa'
  /** Escaneó otra mesa mientras sigue en una abierta (409 `YA_EN_OTRA_MESA`, AC-34.1). */
  | 'ya_en_otra_mesa'
  /** La mesa está cerrando su cuenta y él no es miembro (409 `MESA_CERRANDO_CUENTA`, AC-29.5). */
  | 'mesa_cerrando'
  /** Mesa pagada que nadie marcó limpia (409 `MESA_POR_LIMPIAR`, AC-29.13): no es un fallo, es la espera de `useEntrada`. */
  | 'mesa_por_limpiar'
  /** La espera de la mesa por limpiar pasó de 10 min (409 `ESPERA_VENCIDA`, AC-29.15): «habla con tu mesero», sin volver a preguntar. */
  | 'espera_vencida'
  /** Demasiadas solicitudes pendientes en la mesa (409 `MESA_OCUPADA`, AC-33.4). */
  | 'mesa_ocupada'
  /** Fuera de horario con el ajuste «rechazar» (403 `RESTAURANTE_CERRADO`, AC-38.2): el menú sigue a la vista. */
  | 'restaurante_cerrado'
  /** Acaba de salir de la mesa por su propio pie (`POST /p/mesa/salir`, AC-34.4): no es un fallo. */
  | 'salio'
  /** La mesa pide llave: escanear sólo enseña el menú (409 `LLAVE_NECESARIA`, AC-42.12); `detalles.restauranteSlug` sigue dando el menú. */
  | 'llave_necesaria'
  /** Unas cifras que no meten a nadie (409 `CODIGO_INCORRECTO`, AC-42.3): «Ese código no es», siempre igual. */
  | 'codigo_incorrecto'
  /** El QR de una llave vencida, sin lugares o sustituida (409 `LLAVE_VENCIDA`, AC-42.9). */
  | 'llave_vencida'
  /** El personal cerró la entrada: «Agregar a alguien» no puede (409 `ENTRADA_CERRADA`, lectura 8). */
  | 'entrada_cerrada'
  /** Más piezas de las que una persona puede tener en su orden (409 `TOPE_DE_PIEZAS`, AC-42.22). */
  | 'tope_de_piezas'
  /** «No lo conozco» sobre uno mismo (409 `SOBRE_TI_MISMO`, AC-42.16): el teléfono no ofrece el botón; si llega, es un fallo suave. */
  | 'sobre_ti_mismo'
  /** «No lo conozco» sobre quien entró a la mesa antes o a la vez (409 `ENTRO_ANTES_QUE_TU`, AC-42.27): el teléfono no lo ofrece; si llega, es un fallo suave. */
  | 'entro_antes_que_tu'
  /** `/m/mesa` sin un pase que sirva (A5): el teléfono ya no es comensal; escanear el QR de la mesa lo lleva al menú. */
  | 'sin_pase'
  | 'credencial'
  | 'sin_conexion'
  | 'limite'
  | 'generico';

export function claseDeError(error: unknown): ClaseError {
  if (!(error instanceof ErrorApi)) return 'generico';
  if (error.estado === 0 || error.codigo === 'SIN_RED') return 'sin_conexion';
  if (error.estado === 404 && error.codigo === 'MESA_NO_ENCONTRADA') return 'mesa_invalida';
  // Otro 404 (el menú de un restaurante que dejó de estar activo): reintentar no lo arregla.
  if (error.estado === 404) return 'no_disponible';
  if (error.estado === 409 && error.codigo === 'SESION_LLENA') return 'llena';
  if (error.estado === 409 && error.codigo === 'YA_EN_OTRA_MESA') return 'ya_en_otra_mesa';
  if (error.estado === 409 && error.codigo === 'MESA_CERRANDO_CUENTA') return 'mesa_cerrando';
  if (error.estado === 409 && error.codigo === 'MESA_POR_LIMPIAR') return 'mesa_por_limpiar';
  if (error.estado === 409 && error.codigo === 'ESPERA_VENCIDA') return 'espera_vencida';
  if (error.estado === 409 && error.codigo === 'MESA_OCUPADA') return 'mesa_ocupada';
  if (error.estado === 409 && error.codigo === 'LLAVE_NECESARIA') return 'llave_necesaria';
  if (error.estado === 409 && error.codigo === 'CODIGO_INCORRECTO') return 'codigo_incorrecto';
  if (error.estado === 409 && error.codigo === 'LLAVE_VENCIDA') return 'llave_vencida';
  if (error.estado === 409 && error.codigo === 'ENTRADA_CERRADA') return 'entrada_cerrada';
  if (error.estado === 409 && error.codigo === 'TOPE_DE_PIEZAS') return 'tope_de_piezas';
  if (error.estado === 409 && error.codigo === 'SOBRE_TI_MISMO') return 'sobre_ti_mismo';
  if (error.estado === 409 && error.codigo === 'ENTRO_ANTES_QUE_TU') return 'entro_antes_que_tu';
  if (error.estado === 403 && error.codigo === 'RESTAURANTE_CERRADO') return 'restaurante_cerrado';
  if (error.estado === 403 && error.codigo === 'FUERA_DE_LA_MESA') return 'fuera_de_la_mesa';
  // Escritura desde otro sitio u origen (T-4.1): el teléfono, que llama a su propio origen, no la
  // recibe. Si llegara (un proxy o extensión que reescribe cabeceras), es un fallo genérico: nunca
  // «ya no estás en la mesa», que apagaría la orden y el canal.
  if (error.estado === 403 && error.codigo === 'ORIGEN_NO_PERMITIDO') return 'generico';
  if (error.estado === 410) return 'cerrada';
  if (error.estado === 401) return 'credencial';
  if (error.estado === 429) return 'limite';
  // 408: la petición no terminó a tiempo (red lenta), se explica como conexión.
  if (error.estado === 408) return 'sin_conexion';
  return 'generico';
}

/**
 * Fallos que se reintentan con la misma `Idempotency-Key`: sin red, 408, 429 y 5xx (la respuesta pudo perderse con la acción ya
 * hecha). Todo lo demás es una respuesta definitiva y el siguiente intento lleva otra clave.
 */
export function esTransitorio(error: unknown): boolean {
  const clase = claseDeError(error);
  return clase === 'sin_conexion' || clase === 'limite' || (error instanceof ErrorApi && error.estado >= 500);
}

export const MAX_ALIAS = 24;

const esObjeto = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** Lo que el servidor adjunta a un rechazo de entrada: el restaurante (nombre y `slug`, para mostrar su menú) y la mesa. */
export interface DetallesRechazo {
  restauranteNombre: string | null;
  restauranteSlug: string | null;
  mesaNumero: number | null;
  motivo: string | null;
  /** Sólo en `MESA_POR_LIMPIAR`: hasta cuándo espera este teléfono (ISO 8601) y cada cuántos segundos pregunta. */
  esperaVenceEn: string | null;
  preguntarCadaS: number | null;
  /**
   * Sólo en `YA_EN_OTRA_MESA` (AC-34.1, T-4.16): `salir` no se negaría hoy por cargos, así que se ofrece «Cambiarme a esta mesa».
   * `null` si el servidor no lo dijo (se trata como «no»: lo prudente es llamar al mesero).
   */
  puedeCambiarse: boolean | null;
  /** Sólo en `YA_EN_OTRA_MESA`: `false` si el servidor sólo trae el pase de una solicitud (sin cookie de invitado, `salir` y llamar darían 401). `null` = no lo dijo: se supone que sí. */
  puedeLlamar: boolean | null;
}

export function detallesDeRechazo(error: unknown): DetallesRechazo {
  const d = error instanceof ErrorApi && esObjeto(error.detalles) ? error.detalles : {};
  const r = esObjeto(d.restaurante) ? d.restaurante : {};
  return {
    restauranteNombre: typeof r.nombre === 'string' ? r.nombre : null,
    restauranteSlug: typeof r.slug === 'string' ? r.slug : null,
    mesaNumero: typeof d.mesa_numero === 'number' ? d.mesa_numero : null,
    motivo: typeof d.motivo === 'string' ? d.motivo : null,
    esperaVenceEn: typeof d.espera_vence_en === 'string' ? d.espera_vence_en : null,
    // Lo que llega y se usa se acota: fuera de [2, 60] s cuenta como ausente (un valor diminuto o enorme dejaría al teléfono preguntando sin pausa).
    preguntarCadaS: typeof d.preguntar_cada_s === 'number' && Number.isFinite(d.preguntar_cada_s) && d.preguntar_cada_s >= 2 && d.preguntar_cada_s <= 60 ? d.preguntar_cada_s : null,
    puedeCambiarse: typeof d.puede_cambiarse === 'boolean' ? d.puede_cambiarse : null,
    puedeLlamar: typeof d.puede_llamar === 'boolean' ? d.puede_llamar : null,
  };
}
