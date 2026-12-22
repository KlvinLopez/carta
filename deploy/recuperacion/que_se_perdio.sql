-- Qué pasó en cada restaurante DESPUÉS de la hora del respaldo (T-4.37, deploy/README.md §8.8).
--
-- Es una sola lectura: no cambia nada. Se corre sobre la base DE ANTES, si todavía abre, con la hora
-- del archivo del respaldo (la de su nombre, en UTC):
--
--   psql -v corte=2026-12-19T04:00:15Z -f que_se_perdio.sql
--
-- Sólo da cuentas por restaurante: ni nombres de personas, ni códigos, ni importes. Una mesa nueva no
-- sale (la tabla no guarda cuándo se creó) y un cambio en los ajustes del restaurante tampoco se
-- distingue de otros: eso se le pregunta al dueño.
--
-- `sesiones_desde` se adelanta al dar de baja, reactivar, cambiar el rol o reasignar el PIN; el
-- `actualizado_en` del personal no sirve: también lo mueve cada PIN que alguien escribe.
WITH corte AS (SELECT CAST(:'corte' AS timestamptz) AS hora),
cuentas AS (
  SELECT 1 AS n, 'restaurante nuevo: ya no existe, hay que darlo de alta' AS que, r.id AS restaurante_id
    FROM restaurante r, corte WHERE r.creado_en > hora
  UNION ALL
  SELECT 2, 'comandas que ya no están', c.restaurante_id
    FROM comanda c, corte WHERE c.creada_en > hora
  UNION ALL
  SELECT 3, 'pagos validados que ya no constan', s.restaurante_id
    FROM miembro_sesion m JOIN sesion_grupal s ON s.id = m.sesion_id, corte WHERE m.pago_validado_en > hora
  UNION ALL
  SELECT 4, 'mesas que ya se habían cerrado y vuelven abiertas', s.restaurante_id
    FROM sesion_grupal s, corte WHERE s.inicio <= hora AND s.fin > hora
  UNION ALL
  SELECT 5, 'platillos nuevos o cambiados: hay que volver a cambiarlos', p.restaurante_id
    FROM platillo p, corte WHERE p.creado_en > hora OR p.actualizado_en > hora
  UNION ALL
  SELECT 6, 'QR regenerados: el impreso nuevo no abre', t.restaurante_id
    FROM mesa t, corte WHERE t.codigo_revocado_en > hora
  UNION ALL
  SELECT 7, 'personas dadas de alta: ya no existen', q.restaurante_id
    FROM personal_restaurante q, corte WHERE q.creado_en > hora
  UNION ALL
  SELECT 8, 'personas dadas de baja, o con otro PIN o rol: VUELVEN COMO ANTES', q.restaurante_id
    FROM personal_restaurante q, corte WHERE q.creado_en <= hora AND q.sesiones_desde > hora
  UNION ALL
  SELECT 9, 'aparatos autorizados: hay que autorizarlos otra vez', a.restaurante_id
    FROM aparato_personal a, corte WHERE a.autorizado_en > hora AND a.activo
  UNION ALL
  SELECT 10, 'aparatos dados de baja: VUELVEN A ENTRAR', a.restaurante_id
    FROM aparato_personal a, corte WHERE a.autorizado_en <= hora AND a.baja_en > hora
)
SELECT r.nombre AS restaurante, c.que AS "después del respaldo", count(*) AS cuántos
  FROM cuentas c JOIN restaurante r ON r.id = c.restaurante_id
 GROUP BY r.nombre, r.id, c.n, c.que
 ORDER BY r.nombre, r.id, c.n;
