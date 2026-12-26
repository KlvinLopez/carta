-- Cómo estaba la carta de UN restaurante a la hora del respaldo (T-4.37, deploy/README.md §8.4).
--
-- Es una sola lectura: no cambia nada. Se corre sobre la copia restaurada al lado, para volver a
-- capturar a mano en el panel lo que se cambió por error:
--
--   psql -v restaurante=la-ceiba -f carta_de_antes.sql
--
-- `restaurante` es el `slug`: el final del enlace de su personal (`/staff/<slug>`).
--
-- Los alérgenos, las etiquetas y «¿Qué lleva?» se vuelven a capturar también: a quien es alérgico, un platillo
-- que los perdió no le avisa de nada (T-4.82).
SELECT coalesce(c.nombre, '(sin categoría)') AS "categoría",
       p.nombre AS platillo,
       p.precio,
       -- El menú sólo enseña los platillos de una categoría activa (app/services/menu_publico.py).
       CASE WHEN NOT p.activo THEN 'dado de baja' WHEN c.id IS NULL THEN 'no salía en el menú'
            WHEN NOT c.activa THEN 'categoría dada de baja' WHEN NOT p.disponible THEN 'agotado' ELSE '' END AS estado,
       array_to_string(ARRAY(SELECT jsonb_array_elements_text(p.alergenos)), ', ') AS "alérgenos",
       array_to_string(ARRAY(SELECT jsonb_array_elements_text(p.etiquetas)), ', ') AS etiquetas,
       -- Un respaldo de antes de la `0025` no tiene esta columna: así sale vacía, en vez de un error.
       coalesce(to_jsonb(p) ->> 'que_lleva', '') AS "¿qué lleva?",
       coalesce(p.descripcion, '') AS "descripción"
  FROM platillo p
  JOIN restaurante r ON r.id = p.restaurante_id
  LEFT JOIN categoria_menu c ON c.id = p.categoria_id
 WHERE r.slug = :'restaurante'
 ORDER BY c.orden, c.nombre, p.orden, p.nombre;
