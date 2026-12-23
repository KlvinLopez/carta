-- Cómo estaba la carta de UN restaurante a la hora del respaldo (T-4.37, deploy/README.md §8.4).
--
-- Es una sola lectura: no cambia nada. Se corre sobre la copia restaurada al lado, para volver a
-- capturar a mano en el panel lo que se cambió por error:
--
--   psql -v restaurante=la-ceiba -f carta_de_antes.sql
--
-- `restaurante` es el `slug`: el final del enlace de su personal (`/staff/<slug>`).
SELECT coalesce(c.nombre, '(sin categoría)') AS "categoría",
       p.nombre AS platillo,
       p.precio,
       -- El menú sólo enseña los platillos de una categoría activa (app/services/menu_publico.py).
       CASE WHEN NOT p.activo THEN 'dado de baja' WHEN c.id IS NULL THEN 'no salía en el menú'
            WHEN NOT c.activa THEN 'categoría dada de baja' WHEN NOT p.disponible THEN 'agotado' ELSE '' END AS estado,
       coalesce(p.descripcion, '') AS "descripción"
  FROM platillo p
  JOIN restaurante r ON r.id = p.restaurante_id
  LEFT JOIN categoria_menu c ON c.id = p.categoria_id
 WHERE r.slug = :'restaurante'
 ORDER BY c.orden, c.nombre, p.orden, p.nombre;
