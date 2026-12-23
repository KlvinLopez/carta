-- Paso previo al rollback a v0.1.0 (T-3.22, deploy/README.md §4).
--
-- Qué hace: deja los DATOS en estados que v0.1.0 entiende, sin bajar el esquema. Es el
-- equivalente del `downgrade` de la migración 0004 sólo para los estados:
--   * sesiones de mesa en `pagada` -> `cerrada`, con su hora de cierre (`fin`) y la marca
--     `mesa_limpia` del sistema en `marca_ciclo`: lo mismo que «mesa limpia» (T-3.8). Todos
--     pagaron y sólo faltaba limpiar: así el siguiente grupo abre una mesa nueva y no ve lo del
--     anterior (enmienda del 6 de diciembre en la ronda de T-3.8).
--   * sesiones de mesa en `cuenta_cerrada` (o cualquier otro estado que v0.1.0 no conozca)
--     -> `activa`  (siguen vivas para v0.1.0)
--   * comensales en `cuenta_cerrada`, `pagada`, `flotante` o `retirado` (o cualquier otro
--     estado que v0.1.0 no conozca) -> `activo`
-- Quién escribe cada estado: `retirado` (salir, T-3.10), `cuenta_cerrada` y `pagada` (T-3.8),
-- `flotante` y `retirado` (un pase caducado que vuelve a su mesa, T-3.12). Todos pasan por la
-- misma regla de arriba.
-- La propina declarada, `retirado_en` y las tablas nuevas se quedan como están: v0.1.0 no las
-- lee.
-- Tampoco los tiempos y los sonidos de una mesa sin movimiento (`ajuste_restaurante`, 0017,
-- T-4.55): v0.1.0 no lee esa tabla, y un restaurante que se cree con ella nace con los de
-- fábrica, porque la fila la siembra la base.
-- Tampoco `sesion_grupal.ultima_accion_en` (0006, T-3.12): v0.1.0 no la lee y su trigger la
-- llena solo. No borra ninguna fila (regla dura 9).
--
-- En las mesas que quedan vivas para v0.1.0, las marcas de la cuenta de cada comensal que
-- vuelve a `activo` (cuándo y quién cerró su cuenta, el aviso «ya pagué», cuándo y quién validó
-- su pago) se vacían, y las de la mesa que vuelve a `activa` (cuándo cerró su cuenta) también:
-- es lo mismo que hace «reabrir cuenta» en la versión nueva (T-3.8). En las mesas ya cerradas
-- (y en las pagadas que este paso cierra) el comensal pasa a `activo` porque el CHECK de 0003
-- lo exige, pero conserva sus marcas: son el historial de una mesa que ya terminó, y lo que la
-- versión nueva lea de ellas (quién cobró qué) sigue siendo cierto. Así, si después se vuelve a subir la
-- versión nueva, ese comensal sigue pidiendo (con las marcas, la versión nueva le respondería
-- «tu cuenta ya está cerrada», y con v0.1.0 pudo haber pedido más) y el personal vuelve a
-- cerrar y a validar su cuenta. La historia no se pierde: cada paso, con su hora y quién lo
-- hizo (también a quién se anotó la propina), sigue en `marca_ciclo`, que este archivo no toca.
--
-- Por qué no cierra las órdenes que se arman de una mesa pagada (como hace «mesa limpia», que
-- además borra sus platillos nunca confirmados): sería borrar filas, y no hace falta. v0.1.0 sólo
-- lee las órdenes de las mesas vivas, y en la versión nueva la cuenta sólo se calcula sobre una
-- mesa viva, y una orden que se armaba en una mesa ya cerrada no la ve nadie.
--
-- Por qué no toca `ultima_actividad_en`: v0.1.0 cierra sola una mesa con 3 h sin actividad
-- (como mucho 5 min después, en su siguiente pasada). Moverla a ahora mantendría vivas 3 h
-- más las mesas que ya se vaciaron.
--
-- Cuándo: DESPUÉS de volver a v0.1.0 (Rollback en Railway o etiqueta anterior), con v0.1.0
-- ya sirviendo. v0.1.0 nunca escribe estos estados, así que, corrido después, nada vuelve a
-- crearlos. Corrido antes, el código nuevo podría escribir otro `retirado` o `cuenta_cerrada`
-- entre este paso y el rollback.
--
-- Cómo es: UNA sola sentencia, así corre en una sola transacción (o se aplica entera o no
-- se aplica nada) en cualquier editor de SQL. El único punto y coma del archivo es el final.
-- Se puede correr las veces que haga falta: la segunda vez `sesiones_reabiertas`,
-- `mesas_pagadas_cerradas` y `comensales_a_activo` salen en 0 (los dos avisos repiten lo que
-- sigue igual).
--
-- Qué responde (una fila, sólo números, ningún dato de un comensal):
--   sesiones_reabiertas          sesiones con la cuenta cerrada que pasaron a `activa`.
--   mesas_pagadas_cerradas       sesiones `pagada` que pasaron a `cerrada`, como «mesa limpia».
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

WITH pagadas AS (
    -- Foto de antes del cambio: todas las partes de la sentencia ven la misma.
    SELECT id FROM sesion_grupal WHERE estado = 'pagada'
),
a_activa AS (
    SELECT id FROM sesion_grupal
    WHERE estado NOT IN ('activa', 'lista_para_enviar', 'cerrada', 'cancelada', 'pagada')
),
-- Mesas vivas para v0.1.0 al terminar: las que ya lo eran y las que esta corrida reabre.
vivas AS (
    SELECT id FROM sesion_grupal WHERE estado IN ('activa', 'lista_para_enviar')
    UNION
    SELECT id FROM a_activa
),
sesiones AS (
    UPDATE sesion_grupal
    SET estado = 'activa', cuenta_cerrada_en = NULL, pagada_en = NULL
    WHERE id IN (SELECT id FROM a_activa)
    RETURNING id
),
cerradas AS (
    UPDATE sesion_grupal
    SET estado = 'cerrada', fin = now()
    WHERE id IN (SELECT id FROM pagadas)
    RETURNING id, restaurante_id
),
marcas AS (
    INSERT INTO marca_ciclo (restaurante_id, sesion_id, paso, autor)
    SELECT restaurante_id, id, 'mesa_limpia', 'sistema' FROM cerradas
    RETURNING id
),
comensales AS (
    UPDATE miembro_sesion
    SET
        estado = 'activo',
        cuenta_cerrada_en = CASE WHEN sesion_id IN (SELECT id FROM vivas)
            THEN NULL ELSE cuenta_cerrada_en END,
        cuenta_cerrada_por_personal_id = CASE WHEN sesion_id IN (SELECT id FROM vivas)
            THEN NULL ELSE cuenta_cerrada_por_personal_id END,
        cuenta_cerrada_por_usuario_id = CASE WHEN sesion_id IN (SELECT id FROM vivas)
            THEN NULL ELSE cuenta_cerrada_por_usuario_id END,
        aviso_pagado_en = CASE WHEN sesion_id IN (SELECT id FROM vivas)
            THEN NULL ELSE aviso_pagado_en END,
        pago_validado_en = CASE WHEN sesion_id IN (SELECT id FROM vivas)
            THEN NULL ELSE pago_validado_en END,
        pago_validado_por_personal_id = CASE WHEN sesion_id IN (SELECT id FROM vivas)
            THEN NULL ELSE pago_validado_por_personal_id END,
        pago_validado_por_usuario_id = CASE WHEN sesion_id IN (SELECT id FROM vivas)
            THEN NULL ELSE pago_validado_por_usuario_id END
    WHERE estado NOT IN ('activo', 'desconectado')
    RETURNING id
)
SELECT
    (SELECT count(*) FROM sesiones) AS sesiones_reabiertas,
    (SELECT count(*) FROM cerradas) AS mesas_pagadas_cerradas,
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
