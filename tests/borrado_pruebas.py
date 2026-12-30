"""El candado contra el borrado físico, visto desde las pruebas (T-4.38, INV-4, 03 §5): la lista
cerrada de qué tablas lo llevan y el único sitio de `tests/` que abre su puerta.

La base rechaza borrar filas de las tablas con historial (`migrations/versions/0015`). Una prueba
que confirma datos tiene que quitarlos al terminar, y una que comprueba la cascada tiene que poder
llegar a ella: las dos pasan por aquí. Nunca se escribe `carta.borrado_fisico` en otra prueba (lo
vigila `tests/integration/test_borrado_fisico.py`).

    async with fabrica() as s:
        async with borrado_fisico(s):
            await s.execute(text("DELETE FROM restaurante WHERE id = :r"), {"r": rid})
        await s.commit()                      # fuera del bloque: confirmar cierra la puerta

El `commit()` va **fuera** del bloque. Al salir, la puerta se cierra también dentro de la misma
transacción: lo que la prueba haga después vuelve a ver el candado, como lo ve la aplicación. Si
el bloque lanza, no se cierra a mano: la transacción quedó rota y al deshacerla vuelve el valor
que tenía.

Con la puerta abierta también se borra una sesión con órdenes confirmadas y comandas (INV-3 deja
pasar sus `DELETE`, no sus `INSERT` ni sus `UPDATE`): no hace falta desbloquearlas antes.

**Una tabla nueva** entra en una de las cuatro listas de abajo, con su motivo si no lleva los dos
disparadores, y en la tabla de 03 §5.1: si falta, `test_toda_tabla_esta_clasificada` falla. Los que
lleve se crean en la migración que crea la tabla (skill `/migracion`).
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import asyncpg
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

# Con candado, y con baja lógica: `activo` o `activa`.
SE_DAN_DE_BAJA = frozenset(
    {
        "restaurante",
        "operador_restaurante",
        "personal_restaurante",
        "aparato_personal",
        "categoria_menu",
        "platillo",
        "mesa",
    }
)
# Con candado, sin baja: lo que pasó en una mesa, que sale sólo con la purga de 24 meses (03 §7),
# quién lo firmó (`usuario`), cuándo su dueño apagó un restaurante y qué términos aceptó.
SON_HISTORIAL = frozenset(
    {
        "usuario",
        "sesion_grupal",
        "miembro_sesion",
        "orden_personal",
        "comanda",
        "comanda_orden",
        "marca_ciclo",
        "movimiento_cargo",
        "llamada_mesero",
        "duda_mesa",
        "baja_restaurante",  # 0018 (T-4.47): sin llave foránea, no cae con su restaurante
        "aceptacion_terminos",  # 0032 (T-4.116): además, ninguna se cambia
    }
)
# Sólo contra el vaciado: la aplicación les quita filas al trabajar, nunca la tabla entera.
SOLO_EL_VACIADO = {
    "item_orden": "el comensal quita lo que todavía arma; lo confirmado ya lo protege INV-3",
    "reparto_cargo": "se va con su ítem y al pasar la cuenta se rehace (T-3.11)",
}
# Sin candado, y por qué.
SIN_CANDADO = {
    "ajuste_restaurante": "configuración: una fila por restaurante, que se va sólo con él",
    "permiso_rol": "configuración: sin fila no puede, y se vuelve a sembrar",
    "clave_idempotencia": "purga propia a las 24 h (03 §7)",
    "solicitud_entrada": "purga propia a las 24 h de vencer (03 §7)",
    "codigo_aparato": "purga propia un día después de vencer (03 §7)",
    "pase_aparato": "purga propia un día después de vencer (03 §7)",
    "importacion_menu": "caduca a los 90 días de confirmarla o a los 30 de subirla (03 §7)",
    "visita_analitica": "purga propia a los 24 meses (03 §7)",
    "conteo_platillo_dia": "purga propia a los 24 meses (03 §7)",
    "lote_analitica": "purga propia a las 24 h (03 §7)",
    "evento_analitica": "ya no se escribe (ADR-022); la retira una migración de contracción",
    "llave_mesa": "credencial de unos minutos; su purga se decide con el piloto (03 §7)",
    "entrada_por_red": "un conteo por día, sin personas (03 §7)",
    "comprobacion_correo": "purga propia a los 90 días (03 §7)",
    "suscripcion_aviso": "de un teléfono: se va al quitarlo o cuando su servicio dice que ya no existe",
    "intento_aviso": "purga propia al día (03 §7)",
    "suscripcion_personal": "de un aparato: se va al quitarla o cuando él deja de estar autorizado (03 §7)",
    "aviso_comanda": "qué se avisó de una comanda sin atender; purga propia a las 48 h (03 §7)",
    "foto_por_borrar": "lista de trabajo: su fila se va cuando el archivo ya no está (03 §7)",
}
CON_CANDADO = SE_DAN_DE_BAJA | SON_HISTORIAL
SIN_VACIADO = CON_CANDADO | set(SOLO_EL_VACIADO)  # las que rechazan `TRUNCATE`


def en_su_lugar(tabla: str) -> str:
    """El final del mensaje de la base: qué se hace en lugar de borrar."""
    if tabla in SOLO_EL_VACIADO:
        return "se quitan una a una"
    return "se dan de baja" if tabla in SE_DAN_DE_BAJA else "son historial"


ABRIR = "SET LOCAL carta.borrado_fisico = 'si'"
CERRAR = "SET LOCAL carta.borrado_fisico = 'no'"
LEER = "SELECT current_setting('carta.borrado_fisico', true)"


@asynccontextmanager
async def borrado_fisico(
    conexion: AsyncSession | AsyncConnection | asyncpg.Connection,
) -> AsyncIterator[None]:
    """Deja borrar filas con historial mientras dura el bloque, en la transacción en curso."""

    async def ejecutar(sql: str) -> None:
        if isinstance(conexion, AsyncSession | AsyncConnection):
            await conexion.execute(text(sql))
        else:
            await conexion.execute(sql)

    async def leer() -> object:
        if isinstance(conexion, AsyncSession | AsyncConnection):
            return await conexion.scalar(text(LEER))
        return await conexion.fetchval(LEER)

    await ejecutar(ABRIR)
    # Fuera de una transacción `SET LOCAL` no hace nada y PostgreSQL sólo avisa: se dice aquí, y no
    # con el rechazo del primer DELETE.
    if await leer() != "si":
        raise RuntimeError(
            "borrado_fisico necesita una transacción abierta (SET LOCAL no hizo nada)"
        )
    yield
    await ejecutar(CERRAR)
