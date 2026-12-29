-- Quién aceptó los términos, para guardarlo antes de borrar la base de antes (T-4.116,
-- docs/plan/05_Operacion.md §12). Es la prueba del contrato, y ahí se explica dónde se guarda.
--
-- Es una sola lectura: no cambia nada, y no hay nada que cambiarle. Salen todas, también las que la copia ya
-- trae: así no depende de escribir bien una hora. Sin nombres ni correos de personas, sólo el número de la
-- cuenta (ADR-027 §6). Cada renglón dice cuántos son, para saber si se copiaron completos.
SELECT concat_ws(' | ',
         row_number() OVER en_orden || ' de ' || count(*) OVER (),
         r.slug, 'restaurante ' || a.restaurante_id, 'cuenta ' || a.usuario_id, 'versión ' || a.version,
         'huella ' || a.huella, to_char(a.aceptada_en AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') || ' UTC'
       ) AS "aceptaciones de los términos"
  FROM aceptacion_terminos a JOIN restaurante r ON r.id = a.restaurante_id
WINDOW en_orden AS (ORDER BY a.aceptada_en, a.restaurante_id, a.usuario_id, a.version)
 ORDER BY a.aceptada_en, a.restaurante_id, a.usuario_id, a.version;
