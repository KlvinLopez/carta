-- Paso posterior al rollback a v0.2.0 (T-4.62, deploy/README.md §4).
--
-- SÓLO para v0.2.0. Para v0.1.0 es otro archivo, v0.1.0.sql, y no se pueden cambiar uno por el
-- otro: el de v0.1.0 devuelve a la mesa a quien ya se fue y borra los pagos validados.
-- Todas las columnas de la respuesta de éste empiezan con `v020_`.
--
-- Qué hace: destraba las MESAS que v0.2.0 no sabe sacar adelante, sin bajar el esquema. v0.2.0 ya
-- conoce la migración 0004 y lee todos los estados, pero no tiene app del personal: nadie puede
-- validar un pago, reabrir una cuenta ni limpiar una mesa. Una mesa con la cuenta cerrada o
-- pagada se quedaría así para siempre: su QR no deja entrar a nadie, y quien está sentado ve
-- «mesa cerrada».
--   * mesa `pagada` -> `cerrada`, con su hora de cierre (`fin`) y la marca `mesa_limpia` del
--     sistema en `marca_ciclo`, lo mismo que «mesa limpia»: todos pagaron y sólo faltaba limpiar.
--   * mesa `cuenta_cerrada` -> `activa`, sin su hora de cuenta cerrada, como «reabrir mesa»:
--     todavía hay al menos una cuenta sin pagar, así que no se cierra.
--
-- Qué NO toca, y por qué:
--   * a ningún comensal. v0.2.0 entiende los seis estados:
--       - `cuenta_cerrada` y `pagada`: no los espera para mandar la ronda y no los deja pedir más.
--         Reabrirlos borraría cuándo y quién cerró o validó: al subir otra vez la versión nueva, a
--         quien ya pagó se le cobraría dos veces, y quien cerró sin pedir nada y ya no mira el
--         teléfono detendría la primera ronda de su mesa.
--       - `retirado` y `flotante`: ya no están en la mesa, y v0.2.0 tampoco los espera.
--   * mesas abiertas, cerradas o canceladas.
--   * comandas, platillos, cargos, repartos y movimientos: ninguno.
--   * `ultima_actividad_en`: v0.2.0 cierra sola una mesa con 3 h sin actividad. Moverla a ahora
--     mantendría 3 h más las mesas que ya se vaciaron, y sin app del personal ese reloj es lo
--     único que las libera. También cierra las que este paso reabre, aunque nadie las haya
--     cobrado: el restaurante las cobra por su cuenta (deploy/README.md §4).
-- No borra ninguna fila (regla dura 9).
--
-- Cuándo: DESPUÉS de volver a v0.2.0, con v0.2.0 ya sirviendo. v0.2.0 nunca escribe estos estados,
-- así que nada vuelve a crearlos. Corrido antes, la versión nueva podría cerrar otra mesa entre
-- este paso y el rollback. Se puede correr tarde y con gente en las mesas: lo que se haya pedido
-- con v0.2.0 no cambia.
--
-- Cómo es: UNA sola sentencia, así corre en una sola transacción (o se aplica entera o no se
-- aplica nada) en cualquier editor de SQL. El único punto y coma del archivo es el final. Se puede
-- correr las veces que haga falta: la segunda vez las dos primeras columnas salen en 0 y no cambia
-- ninguna fila.
--
-- Qué responde (una fila, sólo números, ningún dato de un comensal):
--   v020_mesas_reabiertas        mesas con la cuenta cerrada que pasaron a `activa`: casi
--                                siempre tienen una cuenta por cobrar.
--   v020_mesas_pagadas_cerradas  mesas `pagada` que pasaron a `cerrada`, como «mesa limpia».
--   v020_comandas_sin_servir     comandas `abierta` o `atendida` de las mesas que siguen vivas y
--                                de las que esta corrida cerró: con v0.2.0 el personal no las ve.
--   v020_archivo_equivocado      comensales que ya habían salido y vuelven a contar como «en la
--                                mesa». Este archivo no los crea: si no es 0, alguien corrió
--                                v0.1.0.sql sobre esta base.
--
-- Si un día otra tarea escribe un estado nuevo, amplía este archivo, el de v0.1.0 y sus pruebas
-- (tests/integration/test_rollback_v020.py y test_rollback_v010.py).

WITH reabiertas AS (
    UPDATE sesion_grupal
    SET estado = 'activa', cuenta_cerrada_en = NULL
    WHERE estado = 'cuenta_cerrada'
    RETURNING id
),
cerradas AS (
    UPDATE sesion_grupal
    SET estado = 'cerrada', fin = now()
    WHERE estado = 'pagada'
    RETURNING id, restaurante_id
),
marcas AS (
    INSERT INTO marca_ciclo (restaurante_id, sesion_id, paso, autor)
    SELECT restaurante_id, id, 'mesa_limpia', 'sistema' FROM cerradas
    RETURNING id
)
-- Las dos últimas cuentas leen la foto de antes del cambio: ahí las mesas que esta corrida reabre
-- o cierra siguen en `cuenta_cerrada` o `pagada`.
SELECT
    (SELECT count(*) FROM reabiertas) AS v020_mesas_reabiertas,
    (SELECT count(*) FROM cerradas) AS v020_mesas_pagadas_cerradas,
    (
        SELECT count(*)
        FROM comanda c
        JOIN sesion_grupal s ON s.id = c.sesion_id
        WHERE c.estado IN ('abierta', 'atendida')
            AND s.estado IN ('activa', 'lista_para_enviar', 'cuenta_cerrada', 'pagada')
    ) AS v020_comandas_sin_servir,
    (
        SELECT count(*)
        FROM miembro_sesion m
        JOIN sesion_grupal s ON s.id = m.sesion_id
        WHERE m.retirado_en IS NOT NULL
            AND m.estado <> 'retirado'
            AND s.estado IN ('activa', 'lista_para_enviar', 'cuenta_cerrada', 'pagada')
    ) AS v020_archivo_equivocado;
