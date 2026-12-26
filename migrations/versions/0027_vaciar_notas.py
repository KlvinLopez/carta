"""Vaciar la nota de un pedido confirmado (T-4.108, ADR-026, INV-3; AC-48.6 y AC-48.7).

La nota para la cocina es el único texto libre del comensal que llega al servidor y puede traer un dato
de salud. INV-3 la congelaba con el pedido: no se podía quitar aunque la persona lo pidiera.

- **La puerta.** `SET LOCAL carta.vaciar_notas = 'si'` vale hasta el final de la transacción, y con
  ella `fn_item_orden_inmutable` admite un cambio más en un ítem confirmado: `notas` de algo a `NULL`,
  con todas las demás columnas idénticas. Otra nota, el precio, la cantidad, el estado, un ítem nuevo o
  un borrado se rechazan igual. Es aparte de la del borrado (`0015`), y ninguna abre lo de la otra.
- **`fn_puerta_de_las_notas()`** la lee con la lección de `0015`: con `SET` a secas PostgreSQL deja el
  valor en la conexión y, con un pool, en la de otra petición. Al dejar pasar un cambio, la función
  cierra ese valor y deja abierto sólo el de la transacción. Se pregunta al final de la condición, para
  que un cambio que de todos modos no pasa no la toque.
- **`idx_item_con_nota`**, parcial: sólo los ítems que tienen nota. Es lo que recorre el paso de fondo
  que las vacía a los 30 días, sin mirar los 24 meses de pedidos.
- **`fn_avisar_cambio` ya no avisa por un ítem de una sesión `cerrada`.** Ninguna pantalla los enseña, y
  al cerrarse ya avisó `sesion_grupal`: vaciar de golpe las notas de hace meses no despierta a nadie. Con
  cualquier otro estado avisa como siempre. La regla nombra el que calla y no los que avisan: un estado
  nuevo cae del lado de avisar, porque un aviso que falta es una comanda que no suena.

Las dos funciones se editan sobre su texto vivo, como en `0007`, `0008` y `0013`: se comprueba que cada
ancla aparece una sola vez. Así ésta no pisa lo que cambie otra migración que entre antes.

**Sólo expansión** (T-3.0). El código anterior no conoce la puerta y no la abre: para él INV-3 es la de
siempre. Ningún CHECK, tipo ni estado cambia, así que los archivos de `deploy/rollback/` tampoco.

**Candados.** Cambiar una función no toma ninguna tabla. Crear el índice toma `item_orden` en `SHARE`
mientras la lee entera una vez: deja leer y detiene a quien pide, hasta que termina.

`downgrade()` quita el índice, devuelve a las dos funciones su texto letra por letra y quita la puerta.
Lo que ya se vació no vuelve.

Revision ID: 0027_vaciar_notas
Revises: 0022_avisos_del_personal
Create Date: 2026-12-26
"""

from collections.abc import Sequence

from alembic import op

revision = "0027_vaciar_notas"
down_revision: str | None = "0022_avisos_del_personal"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

SQL_FN_PUERTA = """
CREATE FUNCTION fn_puerta_de_las_notas()
RETURNS BOOLEAN
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
    IF current_setting('carta.vaciar_notas', true) IS DISTINCT FROM 'si' THEN
        RETURN false;
    END IF;
    PERFORM set_config('carta.vaciar_notas', '', false);
    PERFORM set_config('carta.vaciar_notas', 'si', true);
    RETURN true;
END;
$$;
"""

# INV-3: justo antes de la rama que deja borrar con la otra puerta (`0015`), sin tomar la orden ni la
# comanda. Lo que no sea exactamente vaciar la nota sigue de largo hasta el rechazo de siempre.
_BORRAR = """    -- La purga y la baja de un restaurante sí borran lo confirmado, con la puerta abierta.
"""
_VACIAR = """    -- La nota de un pedido confirmado se puede vaciar, nunca escribir (ADR-026).
    IF TG_OP = 'UPDATE'
        AND OLD.notas IS NOT NULL
        AND NEW.notas IS NULL
        AND (to_jsonb(NEW) - 'notas') = (to_jsonb(OLD) - 'notas')
        AND fn_puerta_de_las_notas()
    THEN
        RETURN NEW;
    END IF;

"""
# Los avisos: la sesión, su restaurante y su estado salen de una sola lectura por llave, en lugar de las
# dos de antes. Corre con cada platillo que se pide.
_ITEM_DE_CUALQUIER_SESION = """                SELECT o.sesion_id INTO v_sesion
                FROM orden_personal o WHERE o.id = (v_fila ->> 'orden_id')::UUID;
"""
_ITEM_SIN_LAS_CERRADAS = """                SELECT s.id, s.restaurante_id INTO v_sesion, v_restaurante
                FROM orden_personal o JOIN sesion_grupal s ON s.id = o.sesion_id
                WHERE o.id = (v_fila ->> 'orden_id')::UUID AND s.estado <> 'cerrada';
"""
CAMBIOS = (
    ("fn_item_orden_inmutable", _BORRAR, _VACIAR + _BORRAR),
    ("fn_avisar_cambio", _ITEM_DE_CUALQUIER_SESION, _ITEM_SIN_LAS_CERRADAS),
)


def _cambiar(funcion: str, antes: str, despues: str) -> None:
    op.execute(
        f"""
DO $cambio$
DECLARE
    v_definicion TEXT := pg_get_functiondef('{funcion}()'::regprocedure);
BEGIN
    IF (length(v_definicion) - length(replace(v_definicion, $a${antes}$a$, '')))
        <> length($a${antes}$a$) THEN
        RAISE EXCEPTION '{funcion} no tiene el texto esperado; revisa la migración';
    END IF;
    EXECUTE replace(v_definicion, $a${antes}$a$, $d${despues}$d$);
END
$cambio$;
"""
    )


def upgrade() -> None:
    op.execute(SQL_FN_PUERTA)
    for funcion, antes, despues in CAMBIOS:
        _cambiar(funcion, antes, despues)
    op.execute("CREATE INDEX idx_item_con_nota ON item_orden (orden_id) WHERE notas IS NOT NULL")


def downgrade() -> None:
    op.execute("DROP INDEX idx_item_con_nota")
    for funcion, antes, despues in reversed(CAMBIOS):
        _cambiar(funcion, despues, antes)
    op.execute("DROP FUNCTION fn_puerta_de_las_notas()")
