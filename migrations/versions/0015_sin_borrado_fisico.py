"""El candado de la base contra el borrado físico (T-4.38, INV-4, regla dura 9).

Hasta aquí la regla dura 9 vivía sólo en el código: un `DELETE FROM mesa` o un `TRUNCATE` escritos
a mano, o un descuido en un servicio, borraban la historia de un restaurante y la cascada hacía el
resto. Desde aquí la base se niega.

- **`fn_sin_borrado_fisico`**, con dos disparadores por tabla protegida: `tr_borrado_<tabla>`
  (`BEFORE DELETE`, por fila) y `tr_vaciado_<tabla>` (`BEFORE TRUNCATE`, por sentencia). El error
  dice la tabla y qué se hace en su lugar («las filas de "mesa" no se borran: se dan de baja»).
- **`item_orden` y `reparto_cargo` llevan sólo el del vaciado**: la aplicación les quita filas al
  trabajar (el comensal que quita lo que arma, la cuenta que se pasa), pero nunca la tabla entera.
- **Qué tablas** y por qué unas sí y otras no: `docs/plan/03_Datos_v1.md` §5.1. La lista cerrada
  que obliga a clasificar una tabla nueva está en `tests/borrado_pruebas.py`.
- **La cascada también se detiene.** Una FK con `ON DELETE CASCADE` borra a los hijos con un
  `DELETE` de verdad, así que sus disparadores saltan; un `TRUNCATE … CASCADE` llama al de cada
  tabla que alcanza. Al borrar un padre protegido salta primero el del padre, y de los `BEFORE`
  de una misma tabla, el primero por orden alfabético: por eso `tr_borrado_…` se lee antes que
  `tr_marca_ciclo_inmutable` y `tr_orden_bloqueada_no_se_borra`.
- **El `SQLSTATE` es propio (`R9001`), fuera de la clase 23**: con el de una restricción
  (`check_violation`), `manejar_integridad` respondería 422 y sólo lo anotaría; un servicio que
  intenta borrar historial es un error del programa y tiene que salir como 500 y llegar a Sentry.

**La puerta** (`fn_puerta_de_borrado`). `SET LOCAL carta.borrado_fisico = 'si'` deja borrar hasta el
final de la transacción. La abren la semilla de desarrollo y las pruebas que limpian; ningún módulo
de `app/`. No es una barrera contra quien tiene la contraseña de la base (puede abrirla, quitar el
disparador o usar `DROP TABLE`): es contra los descuidos.

- `SET LOCAL` fuera de una transacción no hace nada (PostgreSQL avisa y la ignora).
- `SET` a secas se quedaría en la conexión, y con un pool en la de otra petición. Por eso, al
  dejar pasar un borrado, la función cierra el valor de la **sesión** y deja abierto sólo el de la
  **transacción**: al confirmar, la conexión queda cerrada aunque se haya abierto mal. Lo que no
  puede ver es un `SET` a secas que no borra nada, o que borra y se deshace: sigue abierta hasta
  la primera transacción que borre y confirme.

**INV-3 y la puerta.** Una sesión con una orden confirmada no se podía borrar de ninguna manera
(`0001`), y así no hay purga de 24 meses ni baja de un restaurante. Con la puerta abierta pasan los
`DELETE` de `fn_orden_bloqueada_no_se_borra` y de `fn_item_orden_inmutable`; sus `INSERT` y sus
`UPDATE` rechazan lo mismo que antes, esté como esté la puerta. Y sin ella se rechaza un `DELETE`
más: el de un ítem que **ya fue en una comanda**, aunque alguien haya devuelto su orden a
`armando`. La aplicación nunca lo hace (sólo vuelve a `armando` una orden `confirmada`, que todavía
no tiene comanda). Quitar un ítem de la orden que se arma cuesta una lectura más, por el índice
único `uq_comanda_orden_orden_id`.

**Los candados de tabla.** `CREATE TRIGGER` toma `SHARE ROW EXCLUSIVE`: se sigue leyendo, y toda
escritura espera hasta el `commit`. Pedirlos tabla por tabla, con la API trabajando, tiene dos
riesgos: retener las primeras mientras se espera la última, y un abrazo mortal con una petición
que ya escribió en `comanda` y va por `sesion_grupal` (PostgreSQL mata a una de las dos). Por eso
`SQL_CANDADOS` los pide todos antes de crear nada, en intentos cortos: si en 200 ms no los tiene,
suelta los que lleva, deja pasar a quien esperaba y vuelve a probar **empezando por la tabla que no
consiguió**, para esperarla sin tener tomada ninguna otra (con el orden fijo, una petición lenta
tras otra en `comanda` agotaba el plazo). Con algo tomado nunca espera el segundo
(`deadlock_timeout`) al que PostgreSQL buscaría a quién matar. Si se acaba el
`lock_timeout` de `migrations/env.py` (10 s), falla sin haber cambiado nada y el despliegue se
detiene con la versión anterior sirviendo: se repite. Las cifras medidas están en 04 §11.

**Y un autovacuum.** PostgreSQL cancela al que estorba, pero sólo cuando quien espera lleva ese
mismo segundo esperando: con intentos de 800 ms como mucho, un autovacuum largo en una sola tabla
agotaba el plazo sin nadie pidiendo. Por eso, si la tabla que faltó la tiene uno, se espera hasta
1.5 s por ella sola, sin nada tomado, y **se suelta en cuanto llega**: quien se formó detrás ya
lleva casi su segundo, y seguir con las demás lo mataría si tiene una de ellas (medido: nueve 500
en una bajada). A una petición no se le espera así; sólo haría esperar más a las de atrás.

`migrations/env.py` sube todas las revisiones pendientes en **una** transacción: si ésta sube junto
con otras (producción pasa de `0004` a aquí), los candados de aquéllas siguen tomados y estos
intentos no los sueltan. Un salto así se hace con los restaurantes cerrados (04 §11).

**Sólo expansión** (T-3.0). El código de `v0.1.0` y de `v0.2.0` no lo nota: ninguno de los dos
borra en `app/` una fila de una tabla protegida ni un ítem que ya fue en una comanda (sólo su
semilla de desarrollo). Ningún CHECK, tipo ni estado cambia, y `deploy/rollback/v0.1.0.sql` no
borra filas: tampoco cambia.

`downgrade()` quita los disparadores y las funciones, con los mismos intentos cortos, y devuelve a
las dos de INV-3 el cuerpo exacto que tenían (`0001` y `0004`).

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
SE_QUITAN = "se quitan una a una"  # sólo contra el vaciado: no llevan `tr_borrado_`

# Tabla → qué se hace en lugar de borrar. El orden es el de los candados de la aplicación
# (restaurante, mesa, sesión, miembro, orden, comanda), para cruzarse lo menos posible con ella.
PROTEGIDAS: dict[str, str] = {
    "usuario": SON_HISTORIAL,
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
    "item_orden": SE_QUITAN,
    "reparto_cargo": SE_QUITAN,
    "comanda": SON_HISTORIAL,
    "comanda_orden": SON_HISTORIAL,
    "marca_ciclo": SON_HISTORIAL,
    "movimiento_cargo": SON_HISTORIAL,
    "llamada_mesero": SON_HISTORIAL,
    "duda_mesa": SON_HISTORIAL,
}

# Si la puerta está abierta, y de paso la deja valiendo sólo para esta transacción: se cierra el
# valor de la sesión (por si se abrió con SET a secas) y se deja abierto el de la transacción.
SQL_FN_PUERTA = """
CREATE OR REPLACE FUNCTION fn_puerta_de_borrado()
RETURNS BOOLEAN
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
    IF current_setting('carta.borrado_fisico', true) IS DISTINCT FROM 'si' THEN
        RETURN false;
    END IF;
    PERFORM set_config('carta.borrado_fisico', '', false);
    PERFORM set_config('carta.borrado_fisico', 'si', true);
    RETURN true;
END;
$$;
"""

SQL_FN_SIN_BORRADO = """
CREATE OR REPLACE FUNCTION fn_sin_borrado_fisico()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
    IF NOT fn_puerta_de_borrado() THEN
        RAISE EXCEPTION '%', format(
            CASE TG_OP
                WHEN 'DELETE' THEN 'las filas de "%s" no se borran: %s'
                ELSE 'la tabla "%s" no se vacía: sus filas %s'
            END, TG_TABLE_NAME, TG_ARGV[0])
            USING ERRCODE = 'R9001',
                  SCHEMA = TG_TABLE_SCHEMA,
                  TABLE = TG_TABLE_NAME,
                  HINT = 'INV-4: docs/plan/03_Datos_v1.md, sección 5.1.';
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NULL;
END;
$$;
"""

# INV-3: una orden confirmada no se borra (`0001`), salvo con la puerta abierta.
_FN_ORDEN_BLOQUEADA_NO_SE_BORRA = """
CREATE OR REPLACE FUNCTION fn_orden_bloqueada_no_se_borra()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
    IF OLD.bloqueada{salvo} THEN
        RAISE EXCEPTION 'La orden está confirmada y no se puede borrar (INV-3)'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
END;
$$;
"""
SQL_FN_ORDEN_BLOQUEADA_NO_SE_BORRA = _FN_ORDEN_BLOQUEADA_NO_SE_BORRA.format(
    salvo=" AND NOT fn_puerta_de_borrado()"
)
SQL_FN_ORDEN_BLOQUEADA_NO_SE_BORRA_0001 = _FN_ORDEN_BLOQUEADA_NO_SE_BORRA.format(salvo="")

# INV-3 en los ítems: el cuerpo de `0004` con dos añadidos que sólo miran el `DELETE`. Va entero
# (una migración no importa a otra) y como plantilla, para que `downgrade()` devuelva el de antes
# letra por letra: lo compara `tests/unit/test_modelos.py`.
_FN_ITEM_ORDEN_INMUTABLE = """
CREATE OR REPLACE FUNCTION fn_item_orden_inmutable()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_bloqueada BOOLEAN;
    v_estado_comanda estado_comanda;
BEGIN
    IF TG_OP <> 'DELETE'
        AND NEW.estado = 'cancelado_personal'
        AND (TG_OP = 'INSERT' OR OLD.estado <> 'cancelado_personal')
        AND num_nonnulls(NEW.cancelado_por_personal_id, NEW.cancelado_por_usuario_id) <> 1
    THEN
        RAISE EXCEPTION 'Cancelar un ítem exige quién lo canceló (ADR-017 punto 11)'
            USING ERRCODE = 'check_violation';
    END IF;

    IF TG_OP = 'UPDATE'
        AND pg_trigger_depth() > 1
        AND (to_jsonb(NEW) - ARRAY['pedido_por_miembro_id', 'cancelado_por_personal_id', 'cancelado_por_usuario_id'])
            = (to_jsonb(OLD) - ARRAY['pedido_por_miembro_id', 'cancelado_por_personal_id', 'cancelado_por_usuario_id'])
        AND (NEW.pedido_por_miembro_id IS NULL
             OR NEW.pedido_por_miembro_id = OLD.pedido_por_miembro_id)
        AND (NEW.cancelado_por_personal_id IS NULL
             OR NEW.cancelado_por_personal_id = OLD.cancelado_por_personal_id)
        AND (NEW.cancelado_por_usuario_id IS NULL
             OR NEW.cancelado_por_usuario_id = OLD.cancelado_por_usuario_id)
    THEN
        RETURN NEW;
    END IF;

    -- Una cancelación no se deshace ni se reescribe, se arme o no la orden (AC-35.2, ADR-017
    -- punto 11); sólo una cascada anula su autor (rama de arriba).
    IF TG_OP = 'UPDATE' AND OLD.estado = 'cancelado_personal'
        AND (NEW.estado, NEW.cancelado_en, NEW.cancelado_por_personal_id,
             NEW.cancelado_por_usuario_id)
            IS DISTINCT FROM (OLD.estado, OLD.cancelado_en, OLD.cancelado_por_personal_id,
                              OLD.cancelado_por_usuario_id)
    THEN
        RAISE EXCEPTION 'Una cancelación no se deshace ni se reescribe (INV-3)'
            USING ERRCODE = 'check_violation';
    END IF;
    -- Un ítem nace vigente: sólo se cancela uno confirmado.
    IF TG_OP = 'INSERT' AND NEW.estado = 'cancelado_personal' THEN
        RAISE EXCEPTION 'Un ítem nace vigente; se cancela después de confirmarlo (INV-3)'
            USING ERRCODE = 'check_violation';
    END IF;

    IF TG_OP = 'UPDATE'
        AND NEW.orden_id = OLD.orden_id
        AND OLD.estado = 'vigente'
        AND NEW.estado = 'cancelado_personal'
        AND (to_jsonb(NEW) - ARRAY['estado', 'cancelado_en', 'cancelado_por_personal_id', 'cancelado_por_usuario_id'])
            = (to_jsonb(OLD) - ARRAY['estado', 'cancelado_en', 'cancelado_por_personal_id', 'cancelado_por_usuario_id'])
    THEN
        -- El personal cancela lo que la cocina no empezó, que es lo confirmado (ADR-017); en una
        -- orden que todavía se arma, el comensal quita el ítem él mismo.
        SELECT bloqueada INTO v_bloqueada FROM orden_personal WHERE id = NEW.orden_id FOR SHARE;
        IF NOT v_bloqueada THEN
            RAISE EXCEPTION 'Sólo se cancela un ítem confirmado; en una orden que se arma se quita (INV-3)'
                USING ERRCODE = 'check_violation';
        END IF;
        FOR v_estado_comanda IN
            SELECT c.estado FROM comanda c
            JOIN comanda_orden co ON co.comanda_id = c.id
            WHERE co.orden_id = NEW.orden_id
            FOR SHARE OF c
        LOOP
            IF v_estado_comanda IN ('atendida', 'servida') THEN
                RAISE EXCEPTION 'La cocina ya empezó la comanda de este ítem (INV-3)'
                    USING ERRCODE = 'check_violation';
            END IF;
        END LOOP;
        RETURN NEW;
    END IF;
{puerta}
    FOR v_bloqueada IN
        SELECT bloqueada FROM orden_personal
        WHERE id IN (NEW.orden_id, OLD.orden_id)
        FOR SHARE
    LOOP
        IF v_bloqueada THEN
            RAISE EXCEPTION 'La orden está confirmada y no admite cambios (INV-3)'
                USING ERRCODE = 'check_violation';
        END IF;
    END LOOP;{comanda}
    RETURN COALESCE(NEW, OLD);
END;
$$;
"""
_BORRAR_CON_LA_PUERTA = """
    -- La purga y la baja de un restaurante sí borran lo confirmado, con la puerta abierta.
    IF TG_OP = 'DELETE' AND fn_puerta_de_borrado() THEN
        RETURN OLD;
    END IF;
"""
_LO_QUE_FUE_EN_UNA_COMANDA = """
    -- Lo que ya fue en una comanda no se borra, esté como esté su orden ahora.
    IF TG_OP = 'DELETE'
        AND EXISTS (SELECT FROM comanda_orden WHERE orden_id = OLD.orden_id)
    THEN
        RAISE EXCEPTION 'El ítem ya fue en una comanda y no se borra (INV-3)'
            USING ERRCODE = 'check_violation';
    END IF;"""
SQL_FN_ITEM_ORDEN_INMUTABLE = _FN_ITEM_ORDEN_INMUTABLE.format(
    puerta=_BORRAR_CON_LA_PUERTA, comanda=_LO_QUE_FUE_EN_UNA_COMANDA
)
SQL_FN_ITEM_ORDEN_INMUTABLE_0004 = _FN_ITEM_ORDEN_INMUTABLE.format(puerta="", comanda="")

# Todos los candados antes de crear nada, en intentos que se sueltan enteros (el bloque con
# EXCEPTION es una subtransacción: al deshacerse libera los que tomó). Un intento dura lo que diga
# `intento`, sumando la espera de todas sus tablas; todos juntos, el `lock_timeout` de quien migra.
# `tabla` conserva su valor al deshacerse el bloque: es la que faltó, y el siguiente empieza por ella.
# `ShareUpdateExclusiveLock` es el candado de un autovacuum (la aplicación no lo pide nunca): a ése
# se le espera más que `deadlock_timeout`, que es cuando PostgreSQL lo cancela, y se suelta la tabla.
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
        IF EXISTS (
            SELECT FROM pg_locks
            WHERE granted AND mode = 'ShareUpdateExclusiveLock'
              AND relation = to_regclass(tabla)
              AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
        ) THEN
            BEGIN
                PERFORM set_config('lock_timeout', '1500ms', true);
                EXECUTE format('LOCK TABLE %I IN {modo} MODE', tabla);
                RAISE EXCEPTION 'conseguida: se suelta' USING ERRCODE = 'R9002';
            EXCEPTION WHEN lock_not_available OR deadlock_detected OR SQLSTATE 'R9002' THEN
                NULL;
            END;
        END IF;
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
    op.execute(SQL_FN_PUERTA)
    op.execute(SQL_FN_SIN_BORRADO)
    op.execute(SQL_FN_ORDEN_BLOQUEADA_NO_SE_BORRA)
    op.execute(SQL_FN_ITEM_ORDEN_INMUTABLE)
    _tomar_candados("SHARE ROW EXCLUSIVE")
    for tabla, en_su_lugar in PROTEGIDAS.items():
        if en_su_lugar != SE_QUITAN:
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
    op.execute(SQL_FN_ITEM_ORDEN_INMUTABLE_0004)
    op.execute(SQL_FN_ORDEN_BLOQUEADA_NO_SE_BORRA_0001)
    op.execute("DROP FUNCTION IF EXISTS fn_sin_borrado_fisico()")
    op.execute("DROP FUNCTION IF EXISTS fn_puerta_de_borrado()")
