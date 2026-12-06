-- Paso previo al rollback a v0.1.0 (T-3.22, deploy/README.md §4).
--
-- Qué hace: deja los DATOS en estados que v0.1.0 entiende, sin bajar el esquema. Es el
-- equivalente del `downgrade` de la migración 0004 sólo para los estados:
--   * sesiones de mesa en `cuenta_cerrada` o `pagada` (o cualquier otro estado que v0.1.0 no
--     conozca)          -> `activa`  (siguen vivas para v0.1.0)
--   * comensales en `cuenta_cerrada`, `pagada`, `flotante` o `retirado` (o cualquier otro
--     estado que v0.1.0 no conozca) -> `activo`
-- Las marcas de hora, la propina declarada y las tablas nuevas se quedan como están: v0.1.0
-- no las lee. No borra ninguna fila (regla dura 9).
--
-- Por qué no toca `ultima_actividad_en`: v0.1.0 cierra sola una mesa con 3 h sin actividad
-- (como mucho 5 min después, en su siguiente pasada). Moverla a ahora mantendría vivas 3 h
-- más las mesas pagadas que ya se vaciaron, y v0.1.0 no tiene «mesa limpia»: el siguiente
-- grupo que escanee entraría a esa sesión y vería lo del grupo anterior.
--
-- Cuándo: DESPUÉS de volver a v0.1.0 (Rollback en Railway o etiqueta anterior), con v0.1.0
-- ya sirviendo. v0.1.0 nunca escribe estos estados, así que, corrido después, nada vuelve a
-- crearlos. Corrido antes, el código nuevo podría escribir otro `retirado` o `cuenta_cerrada`
-- entre este paso y el rollback.
--
-- Cómo es: UNA sola sentencia, así corre en una sola transacción (o se aplica entera o no
-- se aplica nada) en cualquier editor de SQL. El único punto y coma del archivo es el final.
-- Se puede correr las veces que haga falta: la segunda vez las dos primeras columnas salen
-- en 0 (los dos avisos repiten lo que sigue igual).
--
-- Qué responde (una fila, sólo números, ningún dato de un comensal):
--   sesiones_reabiertas          sesiones que pasaron a `activa` en esta corrida.
--   comensales_a_activo          comensales que pasaron a `activo` en esta corrida.
--   mesas_que_v010_vera_llenas   mesas vivas con 12 comensales o más contando a los que ya se
--                                habían ido: v0.1.0 cuenta a todos y no deja entrar a nadie
--                                nuevo hasta que la mesa se cierre sola (3 h sin actividad).
--   platillos_cancelados_que_v010_cuenta
--                                platillos que el personal canceló en una mesa viva: v0.1.0
--                                no conoce la cancelación y vuelve a mostrarlos en la orden.
-- Las dos últimas no se arreglan con datos sin borrar filas: son avisos.
--
-- Si un día otra tarea escribe un estado nuevo, amplía este archivo y su prueba
-- (tests/integration/test_rollback_v010.py), que lee de las migraciones qué estados admite
-- v0.1.0.

WITH sesiones AS (
    UPDATE sesion_grupal
    SET estado = 'activa'
    WHERE estado NOT IN ('activa', 'lista_para_enviar', 'cerrada', 'cancelada')
    RETURNING id
),
comensales AS (
    UPDATE miembro_sesion
    SET estado = 'activo'
    WHERE estado NOT IN ('activo', 'desconectado')
    RETURNING id
),
-- Mesas vivas para v0.1.0 al terminar: las que ya lo eran y las que esta corrida reabre (la
-- sentencia lee la foto de antes del cambio).
vivas AS (
    SELECT id FROM sesion_grupal WHERE estado IN ('activa', 'lista_para_enviar')
    UNION
    SELECT id FROM sesiones
)
SELECT
    (SELECT count(*) FROM sesiones) AS sesiones_reabiertas,
    (SELECT count(*) FROM comensales) AS comensales_a_activo,
    (
        SELECT count(*)
        FROM vivas v
        WHERE (SELECT count(*) FROM miembro_sesion m WHERE m.sesion_id = v.id) >= 12
    ) AS mesas_que_v010_vera_llenas,
    (
        SELECT count(*)
        FROM item_orden i
        JOIN orden_personal o ON o.id = i.orden_id
        JOIN vivas v ON v.id = o.sesion_id
        WHERE i.estado = 'cancelado_personal'
    ) AS platillos_cancelados_que_v010_cuenta;
