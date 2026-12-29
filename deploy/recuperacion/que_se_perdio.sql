-- Qué pasó en cada restaurante DESPUÉS de la hora del respaldo (T-4.37, deploy/README.md §8.7 y §8.8).
--
-- Es una sola lectura: no cambia nada. Se corre sobre la base DE ANTES, si todavía abre, con la hora
-- del archivo del respaldo (la de su nombre, en UTC), y ANTES de encender la aplicación sobre la copia:
-- los renglones que empiezan por «LLAMA PRIMERO» son accesos que alguien quitó y que la copia devuelve.
--
--   psql -v corte=2026-12-19T04:00:15Z -f que_se_perdio.sql
--
-- Sólo da cuentas por restaurante: ni nombres de personas, ni códigos, ni importes. Una mesa nueva y un
-- cambio en una categoría (nueva, con otro nombre u orden, dada de baja) no salen, porque sus tablas no
-- guardan cuándo; un cambio en los ajustes del restaurante tampoco se distingue de otros. Eso se le
-- pregunta al dueño.
--
-- `sesiones_desde` se adelanta al dar de baja, reactivar, cambiar el rol o reasignar el PIN; el
-- `actualizado_en` del personal no sirve: también lo mueve cada PIN que alguien escribe.
--
-- Los aparatos nacen en la migración 0007 y las aceptaciones de los términos en la 0032, y producción
-- puede estar en una anterior (v0.2.0 llega a la 0004). Una consulta que nombra una tabla que no existe
-- falla entera, así que ésas se arman como texto y sólo si la tabla está.
WITH corte AS (SELECT CAST(:'corte' AS timestamptz) AS hora),
aparatos AS (
  SELECT x.restaurante_id, x.autorizado_en, x.baja_en, x.activo
    FROM (SELECT CASE WHEN to_regclass('aparato_personal') IS NOT NULL THEN query_to_xml(
            'SELECT restaurante_id, autorizado_en, baja_en, activo FROM aparato_personal', false, false, '')
          END AS doc) leido,
         XMLTABLE('/table/row' PASSING leido.doc COLUMNS restaurante_id uuid, autorizado_en timestamptz,
                  baja_en timestamptz, activo boolean) x
),
aceptaciones AS (
  SELECT x.restaurante_id, x.aceptada_en
    FROM (SELECT CASE WHEN to_regclass('aceptacion_terminos') IS NOT NULL THEN query_to_xml(
            'SELECT restaurante_id, aceptada_en FROM aceptacion_terminos', false, false, '')
          END AS doc) leido,
         XMLTABLE('/table/row' PASSING leido.doc COLUMNS restaurante_id uuid, aceptada_en timestamptz) x
),
cuentas AS (
  SELECT 1 AS n, 'LLAMA PRIMERO: personas dadas de baja, o con otro PIN o rol; vuelven como antes' AS que,
         q.restaurante_id
    FROM personal_restaurante q, corte WHERE q.creado_en <= hora AND q.sesiones_desde > hora
  UNION ALL
  SELECT 2, 'LLAMA PRIMERO: aparatos dados de baja; vuelven a entrar', a.restaurante_id
    FROM aparatos a, corte WHERE a.autorizado_en <= hora AND a.baja_en > hora
  UNION ALL
  SELECT 3, 'restaurante nuevo: ya no existe, hay que darlo de alta', r.id
    FROM restaurante r, corte WHERE r.creado_en > hora
  UNION ALL
  SELECT 4, 'QR regenerados: el impreso nuevo no abre', t.restaurante_id
    FROM mesa t, corte WHERE t.codigo_revocado_en > hora
  UNION ALL
  SELECT 5, 'platillos nuevos o cambiados: hay que volver a cambiarlos', p.restaurante_id
    FROM platillo p, corte WHERE p.creado_en > hora OR p.actualizado_en > hora
  UNION ALL
  SELECT 6, 'personas dadas de alta: ya no existen', q.restaurante_id
    FROM personal_restaurante q, corte WHERE q.creado_en > hora
  UNION ALL
  SELECT 7, 'aparatos autorizados: hay que autorizarlos otra vez', a.restaurante_id
    FROM aparatos a, corte WHERE a.autorizado_en > hora AND a.activo
  UNION ALL
  SELECT 8, 'mesas que ya se habían cerrado y vuelven abiertas', s.restaurante_id
    FROM sesion_grupal s, corte WHERE s.inicio <= hora AND s.fin > hora
  UNION ALL
  SELECT 9, 'comandas que ya no están', c.restaurante_id
    FROM comanda c, corte WHERE c.creada_en > hora
  UNION ALL
  SELECT 10, 'pagos validados que ya no constan', s.restaurante_id
    FROM miembro_sesion m JOIN sesion_grupal s ON s.id = m.sesion_id, corte WHERE m.pago_validado_en > hora
  UNION ALL
  SELECT 11, 'aceptaciones de los términos: guárdalas antes de borrar esta base', a.restaurante_id
    FROM aceptaciones a, corte WHERE a.aceptada_en > hora
)
SELECT r.nombre AS restaurante, c.que AS "después del respaldo", count(*) AS cuántos
  FROM cuentas c JOIN restaurante r ON r.id = c.restaurante_id
 GROUP BY r.nombre, r.id, c.n, c.que
 ORDER BY c.n, r.nombre, r.id;
