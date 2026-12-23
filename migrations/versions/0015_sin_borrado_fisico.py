"""El candado de la base contra el borrado físico (T-4.38, INV-4, regla dura 9).

Hasta aquí la regla dura 9 vivía sólo en el código: un `DELETE FROM mesa` o un `TRUNCATE` escritos
a mano, o un descuido en un servicio, borraban la historia de un restaurante y la cascada hacía el
resto. Desde aquí la base se niega.

- **`fn_sin_borrado_fisico`**, con dos disparadores por tabla protegida: `tr_borrado_<tabla>`
  (`BEFORE DELETE`, por fila) y `tr_vaciado_<tabla>` (`BEFORE TRUNCATE`, por sentencia). El error
  dice la tabla y qué se hace en su lugar («las filas de "mesa" no se borran: se dan de baja»).
- **Qué tablas** y por qué unas sí y otras no: `docs/plan/03_Datos_v1.md` §5. La lista cerrada que
  obliga a clasificar una tabla nueva está en `tests/borrado_pruebas.py`.
- **La cascada también se detiene.** Una FK con `ON DELETE CASCADE` borra a los hijos con un
  `DELETE` de verdad, así que sus disparadores saltan; un `TRUNCATE … CASCADE` llama al de cada
  tabla que alcanza. Al borrar un padre protegido salta primero el del padre, y de los `BEFORE`
  de una misma tabla, el primero por orden alfabético: por eso `tr_borrado_…` se lee antes que
  `tr_marca_ciclo_inmutable` y `tr_orden_bloqueada_no_se_borra`.
- **El `SQLSTATE` es propio (`R9001`), fuera de la clase 23**: con el de una restricción
  (`check_violation`), `manejar_integridad` respondería 422 y sólo lo anotaría; un servicio que
  intenta borrar historial es un error del programa y tiene que salir como 500 y llegar a Sentry.

**La puerta.** `SET LOCAL carta.borrado_fisico = 'si'` deja borrar hasta el final de la
transacción. La abren la semilla de desarrollo y las pruebas que limpian; ningún módulo de `app/`.
No es una barrera contra quien tiene la contraseña de la base (puede abrirla, quitar el disparador
o usar `DROP TABLE`): es contra los descuidos.

- `SET LOCAL` fuera de una transacción no hace nada (PostgreSQL avisa y la ignora).
- `SET` a secas se quedaría en la conexión, y con un pool en la de otra petición. Por eso, al
  dejar pasar un borrado, la función cierra el valor de la **sesión** y deja abierto sólo el de la
  **transacción**: al confirmar, la conexión queda cerrada aunque se haya abierto mal. Lo que no
  puede ver es un `SET` a secas que no borra nada, o que borra y se deshace: sigue abierta hasta
  la primera transacción que borre y confirme.

**Los candados de tabla.** `CREATE TRIGGER` toma `SHARE ROW EXCLUSIVE`: se sigue leyendo, y toda
escritura espera hasta el `commit`. Pedirlos tabla por tabla, con la API trabajando, tiene dos
riesgos: retener las primeras mientras se espera la última, y un abrazo mortal con una petición
que ya escribió en `comanda` y va por `sesion_grupal` (PostgreSQL mata a una de las dos). Por eso
`SQL_CANDADOS` los pide todos antes de crear nada, en intentos cortos: si en 200 ms no los tiene,
suelta los que lleva, deja pasar a quien esperaba y vuelve a probar **empezando por la tabla que no
consiguió**, para esperarla sin tener tomada ninguna otra (con el orden fijo, una petición lenta
tras otra en `comanda` agotaba el plazo). Cada intento dura menos del segundo
(`deadlock_timeout`) al que PostgreSQL buscaría a quién matar. Si se acaba el
`lock_timeout` de `migrations/env.py` (10 s), falla sin haber cambiado nada y el despliegue se
detiene con la versión anterior sirviendo: se repite. Las cifras medidas están en 04 §11.

`migrations/env.py` sube todas las revisiones pendientes en **una** transacción: si ésta sube junto
con otras (producción pasa de `0004` a aquí), los candados de aquéllas siguen tomados y estos
intentos no los sueltan. Un salto así se hace con los restaurantes cerrados (04 §11).

**Sólo expansión** (T-3.0). El código de `v0.1.0` y de `v0.2.0` no lo nota: ninguno de los dos
borra filas de una tabla protegida en `app/` (sólo su semilla de desarrollo). Ningún CHECK, tipo ni
estado cambia, y `deploy/rollback/v0.1.0.sql` no borra filas: tampoco cambia.

`downgrade()` quita los disparadores y la función, con los mismos intentos cortos.

Revision ID: 0015_sin_borrado_fisico
Revises: 0014_analitica_en_dos_tablas
Create Date: 2026-12-22
"""

from collections.abc import Sequence

from alembic import op

revision = "0015_sin_borrado_fisico"
down_revision: str | None = "0014_analitica_en_dos_tablas"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

SE_DAN_DE_BAJA = "se dan de baja"
SON_HISTORIAL = "son historial"

# Tabla → qué se hace en lugar de borrar. El orden es el de los candados de la aplicación
# (restaurante, mesa, sesión, miembro, orden, comanda), para cruzarse lo menos posible con ella.
PROTEGIDAS: dict[str, str] = {
    "restaurante": SE_DAN_DE_BAJA,
    "operador_restaurante": SE_DAN_DE_BAJA,
    "personal_restaurante": SE_DAN_DE_BAJA,
    "aparato_personal": SE_DAN_DE_BAJA,
    "categoria_menu": SE_DAN_DE_BAJA,
    "platillo": SE_DAN_DE_BAJA,
    "mesa": SE_DAN_DE_BAJA,
    "sesion_grupal": SON_HISTORIAL,
    "miembro_sesion": SON_HISTORIAL,
    "orden_personal": SON_HISTORIAL,
    "comanda": SON_HISTORIAL,
    "comanda_orden": SON_HISTORIAL,
    "marca_ciclo": SON_HISTORIAL,
    "movimiento_cargo": SON_HISTORIAL,
    "llamada_mesero": SON_HISTORIAL,
    "duda_mesa": SON_HISTORIAL,
}

SQL_FN_SIN_BORRADO = """
CREATE OR REPLACE FUNCTION fn_sin_borrado_fisico()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
    IF current_setting('carta.borrado_fisico', true) IS DISTINCT FROM 'si' THEN
        RAISE EXCEPTION 'las filas de "%" no se borran: %', TG_TABLE_NAME, TG_ARGV[0]
            USING ERRCODE = 'R9001',
                  SCHEMA = TG_TABLE_SCHEMA,
                  TABLE = TG_TABLE_NAME,
                  HINT = 'INV-4: docs/plan/03_Datos_v1.md, sección 5.';
    END IF;
    -- La puerta vale para esta transacción y no se queda en la conexión: se cierra el valor de la
    -- sesión (por si se abrió con SET a secas) y se deja abierto sólo el de la transacción.
    PERFORM set_config('carta.borrado_fisico', '', false);
    PERFORM set_config('carta.borrado_fisico', 'si', true);
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NULL;
END;
$$;
"""

# Todos los candados antes de crear nada, en intentos que se sueltan enteros (el bloque con
# EXCEPTION es una subtransacción: al deshacerse libera los que tomó). Un intento dura lo que diga
# `intento`, sumando la espera de todas sus tablas; todos juntos, el `lock_timeout` de quien migra.
# `tabla` conserva su valor al deshacerse el bloque: es la que faltó, y el siguiente empieza por ella.
SQL_CANDADOS = """
DO $$
DECLARE
    plazo CONSTANT text := current_setting('lock_timeout');
    fin CONSTANT timestamptz := clock_timestamp()
        + CASE WHEN plazo = '0' THEN interval '10 s' ELSE plazo::interval END;
    tablas text[] := ARRAY[{tablas}];
    intento integer := 200;
    corte timestamptz;
    tabla text;
BEGIN
    LOOP
        corte := least(fin, clock_timestamp() + intento * interval '1 ms');
        BEGIN
            FOREACH tabla IN ARRAY tablas LOOP
                PERFORM set_config(
                    'lock_timeout',
                    greatest(1, ceil(extract(epoch FROM corte - clock_timestamp()) * 1000))::text
                        || 'ms',
                    true
                );
                EXECUTE format('LOCK TABLE %I IN {modo} MODE', tabla);
            END LOOP;
            PERFORM set_config('lock_timeout', plazo, true);
            EXIT;
        EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
            IF clock_timestamp() >= fin THEN
                RAISE;
            END IF;
            tablas := array_prepend(tabla, array_remove(tablas, tabla));
        END;
        PERFORM pg_sleep(0.05 + random() * 0.1);
        intento := least(intento * 2, 800);
    END LOOP;
END;
$$;
"""


def _tomar_candados(modo: str) -> None:
    tablas = ", ".join(f"'{tabla}'" for tabla in PROTEGIDAS)
    op.execute(SQL_CANDADOS.format(tablas=tablas, modo=modo))


def upgrade() -> None:
    op.execute(SQL_FN_SIN_BORRADO)
    _tomar_candados("SHARE ROW EXCLUSIVE")
    for tabla, en_su_lugar in PROTEGIDAS.items():
        op.execute(
            f"CREATE TRIGGER tr_borrado_{tabla} BEFORE DELETE ON {tabla} "
            f"FOR EACH ROW EXECUTE FUNCTION fn_sin_borrado_fisico('{en_su_lugar}')"
        )
        op.execute(
            f"CREATE TRIGGER tr_vaciado_{tabla} BEFORE TRUNCATE ON {tabla} "
            f"FOR EACH STATEMENT EXECUTE FUNCTION fn_sin_borrado_fisico('{en_su_lugar}')"
        )


def downgrade() -> None:
    _tomar_candados("ACCESS EXCLUSIVE")  # el que pide `DROP TRIGGER`: tampoco deja leer
    for tabla in reversed(PROTEGIDAS):
        op.execute(f"DROP TRIGGER IF EXISTS tr_vaciado_{tabla} ON {tabla}")
        op.execute(f"DROP TRIGGER IF EXISTS tr_borrado_{tabla} ON {tabla}")
    op.execute("DROP FUNCTION IF EXISTS fn_sin_borrado_fisico()")
