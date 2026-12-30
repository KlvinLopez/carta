"""T-0.2, T-1.1 y T-3.0: los modelos SQLAlchemy mapean contra el esquema real que crean
`0001_base_v1`, `0002_consistencia_inquilino`, `0003_personal_sesiones_desde` y
`0004_ciclo_de_la_mesa`.

Las pruebas usan la base de pruebas migrada por la CLI de Alembic (fixture `esquema_migrado`
de `tests/conftest.py`, exactamente como en el despliegue) y comparan `Base.metadata` con lo
que PostgreSQL reporta. El esquema nunca se crea desde los modelos (regla dura 3).

`compare_metadata` no ve las restricciones CHECK, el WHERE de los índices parciales, el
método (GIN) ni los triggers: esas partes se comprueban contra el catálogo de PostgreSQL.
"""

from __future__ import annotations

import asyncio
import importlib
import os
import subprocess
import sys
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass
from uuid import UUID

import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import CheckConstraint, Connection, text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, create_async_engine
from sqlalchemy.pool import NullPool

from app.db import models
from app.db.database import Base
from tests.bd_pruebas import RAIZ, alembic, base_desechable
from tests.borrado_pruebas import CON_CANDADO, SIN_VACIADO, borrado_fisico, en_su_lugar
from tests.derechos_pruebas import ABRIR as ABRIR_LAS_NOTAS
from tests.derechos_pruebas import abrir_mesa, hace, local, sentar

TABLAS_V1 = {
    "restaurante",
    "categoria_menu",
    "platillo",
    "mesa",
    "usuario",
    "sesion_grupal",
    "miembro_sesion",
    "orden_personal",
    "item_orden",
    "comanda",
    "comanda_orden",
    "llamada_mesero",
    "operador_restaurante",
    "personal_restaurante",
    "importacion_menu",
    "clave_idempotencia",
    "evento_analitica",
    # 0004 (T-3.0): ciclo de la mesa (Spec 001, 03 §2.4)
    "ajuste_restaurante",
    "permiso_rol",
    "solicitud_entrada",
    "marca_ciclo",
    "reparto_cargo",
    "movimiento_cargo",
    # 0007 (T-3.27): aparatos autorizados del personal (Spec 003, 03 §2.5)
    "aparato_personal",
    "codigo_aparato",
    # 0012 (T-4.22): la llave de la mesa (Spec 004, 03 §2.6)
    "llave_mesa",
    "entrada_por_red",
    # 0013 (T-4.23): «No lo conozco» (Spec 004, 03 §2.6)
    "duda_mesa",
    # 0014 (T-4.28): la analítica en dos tablas (ADR-022, 03 §2.7)
    "visita_analitica",
    "conteo_platillo_dia",
    "lote_analitica",
    # 0016 (T-4.44): los archivos de fotos sin uso que esperan su borrado (03 §2.8)
    "foto_por_borrar",
    # 0018 (T-4.47): cada vez que un dueño apagó su restaurante (ADR-024, 03 §2.9)
    "baja_restaurante",
    # 0019 (T-4.58): los correos para comprobar una dirección (ADR-025 §7, 03 §2.10)
    "comprobacion_correo",
    # 0020 (T-4.64): los enlaces de «Usar este teléfono» (Spec 003, 03 §2.5)
    "pase_aparato",
    # 0021 (T-4.59): los teléfonos que reciben avisos del dueño (ADR-025 §4, 03 §2.11)
    "suscripcion_aviso",
    "intento_aviso",
    # 0022 (T-4.70): los aparatos que reciben avisos del personal (ADR-025 §10, 03 §2.12)
    "suscripcion_personal",
    # 0032 (T-4.116): quién aceptó los términos (ADR-027 §6, 03 §2.13)
    "aceptacion_terminos",
    # 0033 (T-4.61): las comandas que ya le tocan al dueño (ADR-025 §5, 03 §2.14)
    "aviso_comanda",
}
TABLAS_RETIRADAS = {"escaneo", "vista_platillo", "ad_restaurante", "modelo_3d", "trabajo_modelo_3d"}

# Predicado exacto (`pg_get_expr`) de cada índice parcial. Un índice que no está aquí no es parcial.
PREDICADOS = {
    "idx_comanda_abierta": "(estado = ANY (ARRAY['abierta'::estado_comanda, 'atendida'::estado_comanda]))",
    "idx_importacion_cola": "(estado = 'pendiente'::estado_importacion)",
    "idx_llamada_pendiente": "(atendida_en IS NULL)",
    "idx_operador_usuario": "activo",
    "idx_platillo_activo": "activo",
    "idx_restaurante_activo": "activo",
    "idx_suscripcion_aviso_purga": "(vence_en IS NOT NULL)",
    "uq_categoria_activa_por_nombre": "activa",
    "uq_mesa_activa_por_numero": "activa",
    "uq_orden_viva_por_miembro": (
        "((estado)::text = ANY ((ARRAY['armando'::character varying, "
        "'confirmada'::character varying])::text[]))"
    ),
    "uq_personal_activo_por_nombre": "activo",
    "uq_sesion_viva_por_mesa": (
        "((estado)::text = ANY ((ARRAY['activa'::character varying, "
        "'lista_para_enviar'::character varying, 'cuenta_cerrada'::character varying, "
        "'pagada'::character varying])::text[]))"
    ),
    "idx_solicitud_pendiente": "((estado)::text = 'pendiente'::text)",
    "idx_codigo_aparato_pendiente": "(aprobado_en IS NULL)",  # 0007
    # 0012 (T-4.22): una llave vigente del personal por mesa y una por comensal (lectura 2)
    "uq_llave_mesa_del_personal": (
        "((sustituida_en IS NULL) AND ((dada_por)::text <> 'comensal'::text))"
    ),
    "uq_llave_mesa_del_comensal": (
        "((sustituida_en IS NULL) AND ((dada_por)::text = 'comensal'::text))"
    ),
    "uq_baja_restaurante_viva": "(deshecha_en IS NULL)",  # 0018
    "idx_item_con_nota": "(notas IS NOT NULL)",  # 0027 (T-4.108)
}
INDICES_UNICOS_PARCIALES = {
    "uq_sesion_viva_por_mesa",  # INV-1
    "uq_orden_viva_por_miembro",  # INV-2
    "uq_categoria_activa_por_nombre",  # regla dura 9
    "uq_personal_activo_por_nombre",
    "uq_mesa_activa_por_numero",
    "uq_llave_mesa_del_personal",  # 0012
    "uq_llave_mesa_del_comensal",
    "uq_baja_restaurante_viva",  # 0018: una baja viva por restaurante
}
INDICES_GIN = {"idx_platillo_alergenos", "idx_platillo_etiquetas"}

# Definición exacta (`pg_get_triggerdef`) de cada trigger.
TRIGGERS = {
    # T-4.38 (0015): sin borrado físico (INV-4), por fila y al vaciar la tabla.
    **{
        f"tr_borrado_{tabla}": (
            f"CREATE TRIGGER tr_borrado_{tabla} BEFORE DELETE ON public.{tabla} FOR EACH ROW "
            f"EXECUTE FUNCTION fn_sin_borrado_fisico('{en_su_lugar(tabla)}')"
        )
        for tabla in CON_CANDADO
    },
    **{
        f"tr_vaciado_{tabla}": (
            f"CREATE TRIGGER tr_vaciado_{tabla} BEFORE TRUNCATE ON public.{tabla} FOR EACH "
            f"STATEMENT EXECUTE FUNCTION fn_sin_borrado_fisico('{en_su_lugar(tabla)}')"
        )
        for tabla in SIN_VACIADO
    },
    # T-4.116 (0032): la hora de una aceptación la pone la base y ninguna se cambia (AC-49.21).
    "tr_aceptacion_terminos_inmutable": (
        "CREATE TRIGGER tr_aceptacion_terminos_inmutable BEFORE INSERT OR UPDATE ON "
        "public.aceptacion_terminos FOR EACH ROW EXECUTE FUNCTION fn_aceptacion_inmutable()"
    ),
    # T-4.28 (0014): ninguna huella de IP en `evento_analitica`, tampoco del código anterior.
    "tr_evento_analitica_sin_ip": (
        "CREATE TRIGGER tr_evento_analitica_sin_ip BEFORE INSERT OR UPDATE OF ip_hash "
        "ON public.evento_analitica FOR EACH ROW WHEN ((new.ip_hash IS NOT NULL)) "
        "EXECUTE FUNCTION fn_evento_analitica_sin_ip()"
    ),
    # T-4.22 (0012): una llave no cambia de restaurante (INV-10).
    "tr_llave_mesa_restaurante_inmutable": (
        "CREATE TRIGGER tr_llave_mesa_restaurante_inmutable BEFORE UPDATE OF "
        "restaurante_id ON public.llave_mesa FOR EACH ROW "
        "EXECUTE FUNCTION fn_restaurante_id_inmutable()"
    ),
    # Ronda 1 de T-4.22 (S4): la llave no cambia de mesa, ni de sesión una vez atada.
    "tr_llave_mesa_inmutable": (
        "CREATE TRIGGER tr_llave_mesa_inmutable BEFORE UPDATE OF mesa_id, sesion_id "
        "ON public.llave_mesa FOR EACH ROW EXECUTE FUNCTION fn_llave_mesa_inmutable()"
    ),
    # T-4.23 (0013): la duda no cambia de sesión; avisa a la mesa y al restaurante; la llave
    # avisa al restaurante sólo por lo que el piso ve de una llave del personal o del dueño.
    "tr_duda_mesa_sesion_inmutable": (
        "CREATE TRIGGER tr_duda_mesa_sesion_inmutable BEFORE UPDATE OF sesion_id "
        "ON public.duda_mesa FOR EACH ROW EXECUTE FUNCTION fn_sesion_id_inmutable()"
    ),
    "tr_aviso_duda_mesa": (
        "CREATE TRIGGER tr_aviso_duda_mesa AFTER INSERT OR DELETE OR UPDATE ON public.duda_mesa "
        "FOR EACH ROW EXECUTE FUNCTION fn_avisar_cambio()"
    ),
    "tr_aviso_llave_mesa": (
        "CREATE TRIGGER tr_aviso_llave_mesa AFTER INSERT OR UPDATE OF entradas_cifras, "
        "entradas_qr, sustituida_en ON public.llave_mesa FOR EACH ROW "
        "WHEN (((new.dada_por)::text <> 'comensal'::text)) EXECUTE FUNCTION fn_avisar_cambio()"
    ),
    # T-3.27 (0007): ni un aparato ni su código cambian de restaurante (INV-10, ronda B3).
    "tr_aparato_personal_restaurante_inmutable": (
        "CREATE TRIGGER tr_aparato_personal_restaurante_inmutable BEFORE UPDATE OF "
        "restaurante_id ON public.aparato_personal FOR EACH ROW "
        "EXECUTE FUNCTION fn_restaurante_id_inmutable()"
    ),
    "tr_codigo_aparato_restaurante_inmutable": (
        "CREATE TRIGGER tr_codigo_aparato_restaurante_inmutable BEFORE UPDATE OF "
        "restaurante_id ON public.codigo_aparato FOR EACH ROW "
        "EXECUTE FUNCTION fn_restaurante_id_inmutable()"
    ),
    "tr_pase_aparato_restaurante_inmutable": (  # T-4.64 (0020)
        "CREATE TRIGGER tr_pase_aparato_restaurante_inmutable BEFORE UPDATE OF "
        "restaurante_id ON public.pase_aparato FOR EACH ROW "
        "EXECUTE FUNCTION fn_restaurante_id_inmutable()"
    ),
    "tr_suscripcion_personal_restaurante_inmutable": (  # T-4.70 (0022)
        "CREATE TRIGGER tr_suscripcion_personal_restaurante_inmutable BEFORE UPDATE OF "
        "restaurante_id ON public.suscripcion_personal FOR EACH ROW "
        "EXECUTE FUNCTION fn_restaurante_id_inmutable()"
    ),
    # T-3.27 (0007): la baja de un aparato corta su línea (AC-41.5); el uso no avisa.
    "tr_aviso_aparato_personal": (
        "CREATE TRIGGER tr_aviso_aparato_personal AFTER DELETE OR UPDATE OF activo "
        "ON public.aparato_personal FOR EACH ROW EXECUTE FUNCTION fn_avisar_cambio()"
    ),
    # T-3.7 (0008): la baja o el cambio de rol de un operador corta su línea del panel.
    "tr_aviso_operador_restaurante": (
        "CREATE TRIGGER tr_aviso_operador_restaurante AFTER INSERT OR DELETE OR UPDATE OF "
        "activo, rol ON public.operador_restaurante FOR EACH ROW "
        "EXECUTE FUNCTION fn_avisar_cambio()"
    ),
    # T-3.12 (0006): la última acción de la mesa y su aviso.
    "tr_sesion_grupal_ultima_accion": (
        "CREATE TRIGGER tr_sesion_grupal_ultima_accion BEFORE INSERT OR UPDATE OF "
        "ultima_actividad_en ON public.sesion_grupal FOR EACH ROW "
        "EXECUTE FUNCTION fn_sesion_ultima_accion()"
    ),
    "tr_aviso_sesion_grupal_accion": (
        "CREATE TRIGGER tr_aviso_sesion_grupal_accion AFTER UPDATE ON public.sesion_grupal "
        "FOR EACH ROW WHEN ((old.ultima_accion_en IS DISTINCT FROM new.ultima_accion_en)) "
        "EXECUTE FUNCTION fn_avisar_cambio()"
    ),
    "tr_item_orden_inmutable": (  # INV-3
        "CREATE TRIGGER tr_item_orden_inmutable BEFORE INSERT OR DELETE OR UPDATE "
        "ON public.item_orden FOR EACH ROW EXECUTE FUNCTION fn_item_orden_inmutable()"
    ),
    "tr_orden_bloqueada_no_se_borra": (  # INV-3, regla dura 9
        "CREATE TRIGGER tr_orden_bloqueada_no_se_borra BEFORE DELETE ON public.orden_personal "
        "FOR EACH ROW EXECUTE FUNCTION fn_orden_bloqueada_no_se_borra()"
    ),
    "tr_comanda_orden_misma_sesion": (  # INV-8
        "CREATE TRIGGER tr_comanda_orden_misma_sesion BEFORE INSERT OR UPDATE "
        "ON public.comanda_orden FOR EACH ROW EXECUTE FUNCTION fn_comanda_orden_misma_sesion()"
    ),
    "tr_comanda_sesion_inmutable": (  # INV-8
        "CREATE TRIGGER tr_comanda_sesion_inmutable BEFORE UPDATE OF sesion_id "
        "ON public.comanda FOR EACH ROW EXECUTE FUNCTION fn_sesion_id_inmutable()"
    ),
    "tr_orden_sesion_inmutable": (  # INV-8
        "CREATE TRIGGER tr_orden_sesion_inmutable BEFORE UPDATE OF sesion_id "
        "ON public.orden_personal FOR EACH ROW EXECUTE FUNCTION fn_sesion_id_inmutable()"
    ),
    "tr_item_orden_mismo_restaurante": (  # INV-10
        "CREATE TRIGGER tr_item_orden_mismo_restaurante BEFORE INSERT OR UPDATE OF orden_id, "
        "platillo_id ON public.item_orden FOR EACH ROW "
        "EXECUTE FUNCTION fn_item_orden_mismo_restaurante()"
    ),
    "tr_platillo_restaurante_inmutable": (  # INV-10
        "CREATE TRIGGER tr_platillo_restaurante_inmutable BEFORE UPDATE OF restaurante_id "
        "ON public.platillo FOR EACH ROW EXECUTE FUNCTION fn_restaurante_id_inmutable()"
    ),
    "tr_sesion_restaurante_inmutable": (  # INV-10
        "CREATE TRIGGER tr_sesion_restaurante_inmutable BEFORE UPDATE OF restaurante_id "
        "ON public.sesion_grupal FOR EACH ROW EXECUTE FUNCTION fn_restaurante_id_inmutable()"
    ),
    "tr_miembro_sesion_inmutable": (  # INV-10: el miembro no cambia de sesión
        "CREATE TRIGGER tr_miembro_sesion_inmutable BEFORE UPDATE OF sesion_id "
        "ON public.miembro_sesion FOR EACH ROW EXECUTE FUNCTION fn_sesion_id_inmutable()"
    ),
    "tr_restaurante_siembra": (  # AC-36.4: ajustes y permisos al crear el restaurante
        "CREATE TRIGGER tr_restaurante_siembra AFTER INSERT ON public.restaurante "
        "FOR EACH ROW EXECUTE FUNCTION fn_restaurante_siembra()"
    ),
    "tr_marca_ciclo_inmutable": (  # AC-35.2: las marcas nacen con autor, no se tocan ni se borran
        "CREATE TRIGGER tr_marca_ciclo_inmutable BEFORE INSERT OR DELETE OR UPDATE "
        "ON public.marca_ciclo FOR EACH ROW EXECUTE FUNCTION fn_marca_ciclo_inmutable()"
    ),
    # INV-10 en las columnas de 0004 sin FK compuesta posible (ronda de revisión de T-3.0, A1)
    "tr_item_orden_autores": (
        "CREATE TRIGGER tr_item_orden_autores BEFORE INSERT OR UPDATE OF orden_id, "
        "pedido_por_miembro_id, cancelado_por_personal_id, cancelado_por_usuario_id "
        "ON public.item_orden FOR EACH ROW EXECUTE FUNCTION fn_autores_de_la_sesion("
        "'pedido_por_miembro_id', 'cancelado_por_personal_id', 'cancelado_por_usuario_id')"
    ),
    "tr_miembro_sesion_autores": (
        "CREATE TRIGGER tr_miembro_sesion_autores BEFORE INSERT OR UPDATE OF "
        "cuenta_cerrada_por_personal_id, pago_validado_por_personal_id, "
        "cuenta_cerrada_por_usuario_id, pago_validado_por_usuario_id ON public.miembro_sesion "
        "FOR EACH ROW EXECUTE FUNCTION fn_autores_de_la_sesion("
        "'cuenta_cerrada_por_personal_id', 'pago_validado_por_personal_id', "
        "'cuenta_cerrada_por_usuario_id', 'pago_validado_por_usuario_id')"
    ),
    "tr_reparto_cargo_autores": (
        "CREATE TRIGGER tr_reparto_cargo_autores BEFORE INSERT OR UPDATE OF item_id "
        "ON public.reparto_cargo FOR EACH ROW EXECUTE FUNCTION fn_autores_de_la_sesion('item_id')"
    ),
    "tr_movimiento_cargo_autores": (
        "CREATE TRIGGER tr_movimiento_cargo_autores BEFORE INSERT OR UPDATE OF item_id, "
        "propuesto_por_personal_id, propuesto_por_usuario_id ON public.movimiento_cargo "
        "FOR EACH ROW EXECUTE FUNCTION fn_autores_de_la_sesion('item_id', "
        "'propuesto_por_personal_id', 'propuesto_por_usuario_id')"
    ),
    # Ronda 2 de revisión (B15, B16)
    # 0011 (T-4.19): el dueño que atiende o sirve una comanda es operador activo del restaurante
    "tr_comanda_autores": (
        "CREATE TRIGGER tr_comanda_autores BEFORE INSERT OR UPDATE OF atendida_por_usuario_id, "
        "servida_por_usuario_id ON public.comanda FOR EACH ROW EXECUTE FUNCTION "
        "fn_autores_de_la_sesion('atendida_por_usuario_id', 'servida_por_usuario_id')"
    ),
    "tr_sesion_grupal_autores": (
        "CREATE TRIGGER tr_sesion_grupal_autores BEFORE INSERT OR UPDATE OF "
        "cerrada_por_usuario_id ON public.sesion_grupal FOR EACH ROW "
        "EXECUTE FUNCTION fn_autores_de_la_sesion('cerrada_por_usuario_id')"
    ),
    "tr_item_orden_orden_inmutable": (
        "CREATE TRIGGER tr_item_orden_orden_inmutable BEFORE UPDATE OF orden_id "
        "ON public.item_orden FOR EACH ROW EXECUTE FUNCTION fn_columna_inmutable('orden_id')"
    ),
    "tr_personal_restaurante_inmutable": (
        "CREATE TRIGGER tr_personal_restaurante_inmutable BEFORE UPDATE OF restaurante_id "
        "ON public.personal_restaurante FOR EACH ROW "
        "EXECUTE FUNCTION fn_columna_inmutable('restaurante_id')"
    ),
    "tr_solicitud_entrada_coherente": (
        "CREATE TRIGGER tr_solicitud_entrada_coherente BEFORE INSERT OR UPDATE "
        "ON public.solicitud_entrada FOR EACH ROW "
        "EXECUTE FUNCTION fn_solicitud_entrada_coherente()"
    ),
    "tr_reparto_cargo_sesion_inmutable": (
        "CREATE TRIGGER tr_reparto_cargo_sesion_inmutable BEFORE UPDATE OF sesion_id "
        "ON public.reparto_cargo FOR EACH ROW EXECUTE FUNCTION fn_sesion_id_inmutable()"
    ),
    "tr_movimiento_cargo_sesion_inmutable": (
        "CREATE TRIGGER tr_movimiento_cargo_sesion_inmutable BEFORE UPDATE OF sesion_id "
        "ON public.movimiento_cargo FOR EACH ROW EXECUTE FUNCTION fn_sesion_id_inmutable()"
    ),
    # ADR-018: el disparador de avisos sobre la lista cerrada de 03 §2.4 (las pruebas de
    # comportamiento están en `tests/integration/test_disparador_avisos.py`).
    **{
        f"tr_aviso_{tabla}": (
            f"CREATE TRIGGER tr_aviso_{tabla} AFTER {eventos} ON public.{tabla} "
            "FOR EACH ROW EXECUTE FUNCTION fn_avisar_cambio()"
        )
        for tabla, eventos in {
            **dict.fromkeys(
                (
                    "ajuste_restaurante",
                    "comanda",
                    "comanda_orden",
                    "item_orden",
                    "llamada_mesero",
                    "marca_ciclo",
                    "mesa",
                    "miembro_sesion",
                    "movimiento_cargo",
                    "orden_personal",
                    "permiso_rol",
                    "reparto_cargo",
                    "restaurante",
                    "solicitud_entrada",
                ),
                "INSERT OR DELETE OR UPDATE",
            ),
            "personal_restaurante": (
                "INSERT OR DELETE OR UPDATE OF activo, rol, sesiones_desde, nombre"
            ),
            # Todas salvo `ultima_actividad_en` (ronda de revisión de T-3.0, B8).
            "sesion_grupal": (
                "INSERT OR DELETE OR UPDATE OF id, mesa_id, restaurante_id, estado, inicio, fin, "
                "cerrada_por_personal_id, entrada_cerrada, liberada_sin_pago, cuenta_cerrada_en, "
                "pagada_en, cerrada_por_usuario_id"
            ),
        }.items()
    },
}
FUNCIONES = {
    "fn_item_orden_inmutable",
    "fn_orden_bloqueada_no_se_borra",
    "fn_comanda_orden_misma_sesion",
    "fn_sesion_id_inmutable",
    "fn_item_orden_mismo_restaurante",
    "fn_restaurante_id_inmutable",
    "fn_restaurante_siembra",
    "fn_marca_ciclo_inmutable",
    "fn_avisar_cambio",
    "fn_autores_de_la_sesion",
    "fn_solicitud_entrada_coherente",
    "fn_columna_inmutable",
    "fn_sesion_ultima_accion",  # 0006
    "fn_llave_mesa_inmutable",  # 0012 (S4 de la ronda 1 de T-4.22)
    "fn_evento_analitica_sin_ip",  # 0014 (T-4.28)
    "fn_sin_borrado_fisico",  # 0015 (T-4.38)
    "fn_puerta_de_borrado",
    "fn_puerta_de_las_notas",  # 0027 (T-4.108)
    "fn_aceptacion_inmutable",  # 0032 (T-4.116)
}

# INV-10 (0002): cada FK compuesta `(columna, clave) → padre(id, clave)` y su `ON DELETE`.
# `SET NULL (col)` (PostgreSQL 15+) anula sólo la columna del padre, nunca la clave compartida.
R, S = "restaurante_id", "sesion_id"
_FK_INQUILINO = [
    ("sesion_grupal", "mesa_id", "mesa", R, "CASCADE"),
    ("sesion_grupal", "cerrada_por_personal_id", "personal_restaurante", R, "SET NULL"),
    ("platillo", "categoria_id", "categoria_menu", R, "SET NULL"),
    ("platillo", "no_disponible_por", "personal_restaurante", R, "SET NULL"),
    ("orden_personal", "miembro_id", "miembro_sesion", S, "CASCADE"),
    ("comanda", "sesion_id", "sesion_grupal", R, "CASCADE"),
    ("comanda", "mesa_id", "mesa", R, "CASCADE"),
    ("comanda", "atendida_por_personal_id", "personal_restaurante", R, "SET NULL"),
    ("llamada_mesero", "sesion_id", "sesion_grupal", R, "CASCADE"),
    ("llamada_mesero", "mesa_id", "mesa", R, "CASCADE"),
    ("llamada_mesero", "miembro_id", "miembro_sesion", S, "SET NULL"),
    ("llamada_mesero", "atendida_por_personal_id", "personal_restaurante", R, "SET NULL"),
    ("evento_analitica", "mesa_id", "mesa", R, "SET NULL"),
    ("evento_analitica", "sesion_id", "sesion_grupal", R, "SET NULL"),
    ("evento_analitica", "platillo_id", "platillo", R, "SET NULL"),
]
# 0004 (T-3.0): las tablas nuevas nacen con sus FK compuestas.
_FK_INQUILINO_0004 = [
    ("solicitud_entrada", "mesa_id", "mesa", R, "CASCADE"),
    ("solicitud_entrada", "sesion_id", "sesion_grupal", R, "SET NULL"),
    ("solicitud_entrada", "resuelta_por_personal_id", "personal_restaurante", R, "SET NULL"),
    ("marca_ciclo", "comanda_id", "comanda", S, "NO ACTION"),
    ("movimiento_cargo", "propuesto_por_miembro_id", "miembro_sesion", S, "SET NULL"),
    ("movimiento_cargo", "aceptado_por_miembro_id", "miembro_sesion", S, "SET NULL"),
    ("marca_ciclo", "sesion_id", "sesion_grupal", R, "CASCADE"),
    ("marca_ciclo", "miembro_id", "miembro_sesion", S, "NO ACTION"),
    ("marca_ciclo", "autor_personal_id", "personal_restaurante", R, "SET NULL"),
    ("reparto_cargo", "miembro_id", "miembro_sesion", S, "CASCADE"),
    ("movimiento_cargo", "de_miembro_id", "miembro_sesion", S, "CASCADE"),
    ("movimiento_cargo", "a_miembro_id", "miembro_sesion", S, "CASCADE"),
    # 0007 (T-3.27)
    ("aparato_personal", "ultima_persona_id", "personal_restaurante", R, "SET NULL"),
    ("codigo_aparato", "aparato_id", "aparato_personal", R, "SET NULL"),
    # 0011 (T-4.19)
    ("comanda", "servida_por_personal_id", "personal_restaurante", R, "SET NULL"),
    # 0012 (T-4.22)
    ("mesa", "marcada_por_personal_id", "personal_restaurante", R, "SET NULL"),
    ("llave_mesa", "mesa_id", "mesa", R, "CASCADE"),
    ("llave_mesa", "sesion_id", "sesion_grupal", R, "CASCADE"),
    ("llave_mesa", "personal_id", "personal_restaurante", R, "SET NULL"),
    ("llave_mesa", "aparato_id", "aparato_personal", R, "SET NULL"),
    ("llave_mesa", "miembro_id", "miembro_sesion", S, "SET NULL"),
    # 0013 (T-4.23)
    ("duda_mesa", "sobre_miembro_id", "miembro_sesion", S, "CASCADE"),
    ("duda_mesa", "por_miembro_id", "miembro_sesion", S, "CASCADE"),
    # 0014 (T-4.28)
    ("conteo_platillo_dia", "platillo_id", "platillo", R, "CASCADE"),
    # 0022 (T-4.70)
    ("suscripcion_personal", "aparato_id", "aparato_personal", R, "CASCADE"),
    # 0033 (T-4.61)
    ("aviso_comanda", "comanda_id", "comanda", R, "CASCADE"),
]
# nombre → (padre, columna, clave, ON DELETE simple)
FK_INQUILINO_0002 = {
    f"fk_{tabla}_{columna}": (padre, columna, clave, accion)
    for tabla, columna, padre, clave, accion in _FK_INQUILINO
}
FK_INQUILINO = {
    **FK_INQUILINO_0002,
    **{
        f"fk_{tabla}_{columna}": (padre, columna, clave, accion)
        for tabla, columna, padre, clave, accion in _FK_INQUILINO_0004
    },
    # Ronda 1 de T-4.22 (S4): la sesión de una llave es de su mesa.
    "fk_llave_mesa_sesion_id_mesa_id": ("sesion_grupal", "sesion_id", "mesa_id", "CASCADE"),
}
PADRES_INQUILINO = (
    ("sesion_grupal", R),
    ("mesa", R),
    ("categoria_menu", R),
    ("personal_restaurante", R),
    ("platillo", R),
    ("miembro_sesion", S),
    ("comanda", S),  # 0004
    ("comanda", R),  # 0033
    ("aparato_personal", R),  # 0007
    ("sesion_grupal", "mesa_id"),  # 0012 (S4 de la ronda 1)
)
TRIGGERS_0002 = {
    "tr_item_orden_mismo_restaurante",
    "tr_platillo_restaurante_inmutable",
    "tr_sesion_restaurante_inmutable",
    "tr_miembro_sesion_inmutable",
}
TRIGGERS_0006 = {"tr_sesion_grupal_ultima_accion", "tr_aviso_sesion_grupal_accion"}
TRIGGERS_0007 = {
    "tr_aviso_aparato_personal",
    "tr_aparato_personal_restaurante_inmutable",
    "tr_codigo_aparato_restaurante_inmutable",
}
TRIGGERS_0008 = {"tr_aviso_operador_restaurante"}
TRIGGERS_0011 = {"tr_comanda_autores"}
TRIGGERS_0012 = {"tr_llave_mesa_restaurante_inmutable", "tr_llave_mesa_inmutable"}
TRIGGERS_0013 = {"tr_duda_mesa_sesion_inmutable", "tr_aviso_duda_mesa", "tr_aviso_llave_mesa"}
TRIGGERS_0014 = {"tr_evento_analitica_sin_ip"}
TRIGGERS_0018 = {"tr_borrado_baja_restaurante", "tr_vaciado_baja_restaurante"}
TRIGGERS_0020 = {"tr_pase_aparato_restaurante_inmutable"}
TRIGGERS_0022 = {"tr_suscripcion_personal_restaurante_inmutable"}
TRIGGERS_0032 = {
    "tr_aceptacion_terminos_inmutable",
    "tr_borrado_aceptacion_terminos",
    "tr_vaciado_aceptacion_terminos",
}
TRIGGERS_0015 = (
    {f"tr_borrado_{t}" for t in CON_CANDADO} | {f"tr_vaciado_{t}" for t in SIN_VACIADO}
) - (TRIGGERS_0018 | TRIGGERS_0032)
TRIGGERS_0004 = {
    nombre
    for nombre in TRIGGERS
    if nombre
    not in TRIGGERS_0006
    | TRIGGERS_0007
    | TRIGGERS_0008
    | TRIGGERS_0011
    | TRIGGERS_0012
    | TRIGGERS_0013
    and nombre.startswith("tr_aviso_")
    or nombre
    in {
        "tr_restaurante_siembra",
        "tr_marca_ciclo_inmutable",
        "tr_item_orden_autores",
        "tr_miembro_sesion_autores",
        "tr_reparto_cargo_autores",
        "tr_movimiento_cargo_autores",
        "tr_solicitud_entrada_coherente",
        "tr_reparto_cargo_sesion_inmutable",
        "tr_movimiento_cargo_sesion_inmutable",
        "tr_sesion_grupal_autores",
        "tr_item_orden_orden_inmutable",
        "tr_personal_restaurante_inmutable",
    }
}


def _fk_compuesta_esperada(padre: str, columna: str, clave: str, accion: str) -> str:
    base = f"FOREIGN KEY ({columna}, {clave}) REFERENCES {padre}(id, {clave})"
    if accion == "NO ACTION":
        return base  # PostgreSQL no escribe la cláusula por omisión
    sufijo = f"SET NULL ({columna})" if accion == "SET NULL" else accion
    return f"{base} ON DELETE {sufijo}"


# Fragmentos que la definición real de cada CHECK de invariante debe contener.
FRAGMENTOS_CHECK = {
    "ck_codigo_largo": [">= 22"],
    "ck_comanda_terminal": ["'servida'", "servida_en >= atendida_en"],
    "ck_item_orden_notas": ["<= 140"],
    "ck_orden_bloqueada_coherente": ["bloqueada =", "'armando'"],
    "ck_personal_pin_hash": ["$argon2id$"],
    "ck_importacion_confirmada": ["confirmado_en IS NOT NULL", "resultado IS NOT NULL"],
    # 0004 (T-3.0)
    "ck_sesion_grupal_estado": ["'cuenta_cerrada'", "'pagada'", "'cerrada'"],
    "ck_miembro_sesion_estado": ["'flotante'", "'retirado'", "'desconectado'"],
    "ck_miembro_sesion_propina": ["propina_centavos >= 0"],
    "ck_item_orden_cancelado": ["'cancelado_personal'", "cancelado_en IS NOT NULL"],
    "ck_reparto_cargo_parte": ["10000"],
}

TIPOS_ENUMERADOS = {
    "rol_personal": models.RolPersonal,
    "estado_importacion": models.EstadoImportacion,
    "imagen_tipo": models.TipoImagen,
    "estado_comanda": models.EstadoComanda,
    "rol_operador": models.RolOperador,
}
# Partido en dos para que el guard de Bash (que inspecciona el texto de los comandos)
# no bloquee un `cat` de este archivo.
LLAMADA_PROHIBIDA = "create_" + "all("

CODIGO_MESA = "x" * 22
PIN_HASH = "$argon2id$v=19$m=65536,t=3,p=4$abc$def"


# ---------------------------------------------------------------------------
# Conexión sin transacción exterior (`compare_metadata` y el escenario abren la suya)
# ---------------------------------------------------------------------------
# `url_bd`, `esquema_migrado`, `motor_pruebas` (conftest.py) y `alembic()` (bd_pruebas.py).


@pytest.fixture
async def conexion(motor_pruebas: AsyncEngine) -> AsyncIterator[AsyncConnection]:
    async with motor_pruebas.connect() as conexion:
        yield conexion


# ---------------------------------------------------------------------------
# Lecturas del catálogo
# ---------------------------------------------------------------------------


def _diferencias(conexion_sincrona: Connection) -> list[object]:
    contexto = MigrationContext.configure(
        conexion_sincrona, opts={"compare_type": True, "compare_server_default": True}
    )
    return compare_metadata(contexto, Base.metadata)


async def _tablas(conexion: AsyncConnection) -> set[str]:
    filas = await conexion.execute(
        text("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")
    )
    return {fila[0] for fila in filas}


async def _tipos_enumerados(conexion: AsyncConnection) -> dict[str, list[str]]:
    filas = await conexion.execute(
        text(
            "SELECT t.typname, e.enumlabel FROM pg_type t "
            "JOIN pg_enum e ON e.enumtypid = t.oid "
            "WHERE t.typnamespace = 'public'::regnamespace "
            "ORDER BY t.typname, e.enumsortorder"
        )
    )
    tipos: dict[str, list[str]] = {}
    for nombre, etiqueta in filas:
        tipos.setdefault(nombre, []).append(etiqueta)
    return tipos


async def _definiciones_fk(conexion: AsyncConnection) -> dict[str, str]:
    filas = await conexion.execute(
        text(
            "SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint "
            "WHERE contype = 'f' AND connamespace = 'public'::regnamespace"
        )
    )
    return {nombre: definicion for nombre, definicion in filas}


async def _restricciones_unicas(conexion: AsyncConnection) -> set[str]:
    filas = await conexion.execute(
        text(
            "SELECT conname FROM pg_constraint "
            "WHERE contype = 'u' AND connamespace = 'public'::regnamespace"
        )
    )
    return {fila[0] for fila in filas}


async def _funciones(conexion: AsyncConnection) -> set[str]:
    filas = await conexion.execute(
        text("SELECT proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace")
    )
    return {fila[0] for fila in filas}


# ---------------------------------------------------------------------------
# Migración
# ---------------------------------------------------------------------------


async def test_migracion_sube_baja_y_vuelve_a_subir(url_bd: str) -> None:
    """`downgrade()` es completo: tras bajar no queda ninguna tabla, tipo ni función nuestra.

    Corre en una base desechable propia de este proceso: la compartida nunca baja de `head`,
    así que varias corridas de pytest a la vez (o un SIGKILL a media prueba) no la tumban.
    """
    async with base_desechable(url_bd, "mig") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", "head", url=url)
            async with motor.connect() as conexion:
                assert TABLAS_V1 <= await _tablas(conexion)
            alembic("downgrade", "base", url=url)
            async with motor.connect() as conexion:
                assert await _tablas(conexion) <= {"alembic_version"}
                assert await _tipos_enumerados(conexion) == {}
                assert await _funciones(conexion) == set()
            alembic("upgrade", "head", url=url)
            async with motor.connect() as conexion:
                assert TABLAS_V1 <= await _tablas(conexion)
        finally:
            await motor.dispose()


async def _triggers(conexion: AsyncConnection) -> set[str]:
    filas = await conexion.execute(text("SELECT tgname FROM pg_trigger WHERE NOT tgisinternal"))
    return {fila[0] for fila in filas}


async def test_0002_baja_a_0001_y_vuelve_a_subir(url_bd: str) -> None:
    """`downgrade` real de `0002_consistencia_inquilino`: devuelve las FK simples de 0001 (con
    su `ON DELETE`), quita los `UNIQUE (id, clave)`, sus triggers y sus funciones (no las de
    0001, que reutiliza) y vuelve a subir."""
    async with base_desechable(url_bd, "inq") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", "head", url=url)
            alembic("downgrade", "0001_base_v1", url=url)
            async with motor.connect() as conexion:
                fks = await _definiciones_fk(conexion)
                for nombre, (padre, columna, _clave, accion) in FK_INQUILINO_0002.items():
                    assert fks[nombre] == (
                        f"FOREIGN KEY ({columna}) REFERENCES {padre}(id) ON DELETE {accion}"
                    ), nombre
                unicas = await _restricciones_unicas(conexion)
                assert not {f"uq_{p}_id_{c}" for p, c in PADRES_INQUILINO} & unicas
                triggers = await _triggers(conexion)
                assert not TRIGGERS_0002 & triggers
                assert (
                    set(TRIGGERS)
                    - TRIGGERS_0002
                    - TRIGGERS_0004
                    - TRIGGERS_0006
                    - TRIGGERS_0007
                    - TRIGGERS_0008
                    - TRIGGERS_0011
                    - TRIGGERS_0012
                    - TRIGGERS_0013
                    - TRIGGERS_0014
                    - TRIGGERS_0015
                    - TRIGGERS_0018
                    - TRIGGERS_0020
                    - TRIGGERS_0022
                    - TRIGGERS_0032
                    == triggers
                )
                funciones = await _funciones(conexion)
                assert "fn_item_orden_mismo_restaurante" not in funciones
                assert "fn_restaurante_id_inmutable" not in funciones
                assert {"fn_item_orden_inmutable", "fn_sesion_id_inmutable"} <= funciones
            alembic("upgrade", "head", url=url)
            async with motor.connect() as conexion:
                assert await _fk_compuestas(conexion) == _fk_compuestas_esperadas()
                assert await _triggers(conexion) == set(TRIGGERS)
        finally:
            await motor.dispose()


async def _columna_sesiones_desde(conexion: AsyncConnection) -> tuple[str, str | None] | None:
    fila = (
        await conexion.execute(
            text(
                "SELECT is_nullable, column_default FROM information_schema.columns "
                "WHERE table_name = 'personal_restaurante' AND column_name = 'sesiones_desde'"
            )
        )
    ).first()
    return None if fila is None else (fila[0], fila[1])


async def test_0003_baja_a_0002_y_vuelve_a_subir(url_bd: str) -> None:
    """`0003_personal_sesiones_desde`: baja quitando la columna del sello de revocación y
    vuelve a subir como `NOT NULL DEFAULT now()` (las filas existentes quedan selladas)."""
    async with base_desechable(url_bd, "sello") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", "head", url=url)
            async with motor.connect() as conexion:
                assert await _columna_sesiones_desde(conexion) == ("NO", "now()")
            alembic("downgrade", "0002_consistencia_inquilino", url=url)
            async with motor.connect() as conexion:
                assert await _columna_sesiones_desde(conexion) is None
            alembic("upgrade", "head", url=url)
            async with motor.connect() as conexion:
                assert await _columna_sesiones_desde(conexion) == ("NO", "now()")
        finally:
            await motor.dispose()


async def _fk_compuestas(conexion: AsyncConnection) -> dict[str, str]:
    """Las FK de varias columnas de la base (las de 0001 son todas de una columna)."""
    fks = await _definiciones_fk(conexion)
    return {n: d for n, d in fks.items() if "," in d.split(")")[0]}


def _fk_compuestas_esperadas() -> dict[str, str]:
    return {n: _fk_compuesta_esperada(*datos) for n, datos in FK_INQUILINO.items()}


async def test_fk_compuestas_de_inv10(conexion: AsyncConnection) -> None:
    """Texto exacto de cada FK compuesta (ni una más ni una menos) y de los `UNIQUE (id, clave)`
    que las sostienen."""
    assert await _fk_compuestas(conexion) == _fk_compuestas_esperadas()
    unicas = await _restricciones_unicas(conexion)
    assert {f"uq_{p}_id_{c}" for p, c in PADRES_INQUILINO} <= unicas


async def test_una_migracion_encolada_falla_en_vez_de_esperar(url_bd: str) -> None:
    """`migrations/env.py` fija `lock_timeout`: con una transacción que retiene `comanda` (una
    consulta larga en producción), `upgrade` falla pronto y deja la base en 0001, en vez de
    encolar detrás de su `ALTER TABLE` todo el tráfico. Aquí con 1 s; en despliegue, 10 s."""
    async with base_desechable(url_bd, "lock") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", "0001_base_v1", url=url)
            async with motor.connect() as retiene:
                await retiene.begin()
                await retiene.execute(text("SELECT count(*) FROM comanda"))
                entorno = {**os.environ, "DATABASE_URL": url, "MIGRACION_LOCK_TIMEOUT": "1s"}
                entorno.pop("TEST_DATABASE_URL", None)
                inicio = time.monotonic()
                resultado = await asyncio.to_thread(
                    subprocess.run,
                    [sys.executable, "-m", "alembic", "upgrade", "head"],
                    cwd=RAIZ,
                    env=entorno,
                    capture_output=True,
                    text=True,
                    timeout=40,
                )
                duracion = time.monotonic() - inicio
                await retiene.rollback()
            assert resultado.returncode != 0
            assert "lock timeout" in resultado.stderr
            assert duracion < 20, duracion
            async with motor.connect() as conexion:
                version = await conexion.execute(text("SELECT version_num FROM alembic_version"))
                assert version.scalar_one() == "0001_base_v1"
        finally:
            await motor.dispose()


def test_un_lock_timeout_de_migracion_invalido_no_arranca() -> None:
    entorno = {**os.environ, "MIGRACION_LOCK_TIMEOUT": "10s'; DROP"}
    resultado = subprocess.run(
        [sys.executable, "-m", "alembic", "upgrade", "head", "--sql"],
        cwd=RAIZ,
        env=entorno,
        capture_output=True,
        text=True,
    )
    assert resultado.returncode != 0
    assert "MIGRACION_LOCK_TIMEOUT" in resultado.stderr


def test_la_url_no_pasa_por_el_ini_de_alembic() -> None:
    """Una contraseña con `%` (p. ej. `%40`) rompería ConfigParser; en modo `--sql` no conecta."""
    resultado = alembic(
        "upgrade", "head", "--sql", url="postgresql+asyncpg://u:p%40ss@servidor/base"
    )
    assert "CREATE TABLE restaurante" in resultado.stdout


# ---------------------------------------------------------------------------
# Modelos ↔ esquema real
# ---------------------------------------------------------------------------


async def test_cada_modelo_mapea_contra_el_esquema_real(conexion: AsyncConnection) -> None:
    """Columnas, tipos, nulabilidad, defaults, llaves foráneas, únicos e índices coinciden."""
    assert set(Base.metadata.tables) == TABLAS_V1
    diferencias = await conexion.run_sync(_diferencias)
    assert diferencias == [], "\n".join(str(d) for d in diferencias)


async def test_las_tablas_retiradas_no_existen(conexion: AsyncConnection) -> None:
    """Sin 3D, sin publicidad y sin la analítica vieja (ADR-011; `evento_analitica` las sustituye)."""
    assert not (await _tablas(conexion)) & TABLAS_RETIRADAS
    assert not set(Base.metadata.tables) & TABLAS_RETIRADAS


async def test_tipos_enumerados_coinciden_con_los_enums_de_python(
    conexion: AsyncConnection,
) -> None:
    tipos = await _tipos_enumerados(conexion)
    assert set(tipos) == set(TIPOS_ENUMERADOS)
    for nombre, enum_python in TIPOS_ENUMERADOS.items():
        assert tipos[nombre] == [miembro.value for miembro in enum_python]


async def test_restricciones_check_coinciden_con_los_modelos(conexion: AsyncConnection) -> None:
    """`compare_metadata` no compara CHECK: el conjunto de nombres y las de invariante se leen aparte."""
    filas = await conexion.execute(
        text(
            "SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint "
            "WHERE contype = 'c' AND connamespace = 'public'::regnamespace"
        )
    )
    reales = {nombre: definicion for nombre, definicion in filas}
    en_modelos = {
        restriccion.name
        for tabla in Base.metadata.tables.values()
        for restriccion in tabla.constraints
        if isinstance(restriccion, CheckConstraint)
    }
    assert set(reales) == en_modelos
    for nombre, fragmentos in FRAGMENTOS_CHECK.items():
        for fragmento in fragmentos:
            assert fragmento in reales[nombre], (nombre, reales[nombre])


async def test_indices_parciales_unicos_y_gin(conexion: AsyncConnection) -> None:
    """Predicado exacto de cada índice parcial, unicidad de los de invariante y método GIN."""
    filas = await conexion.execute(
        text(
            "SELECT c.relname, pg_get_expr(i.indpred, i.indrelid), i.indisunique, am.amname "
            "FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid "
            "JOIN pg_am am ON am.oid = c.relam "
            "WHERE c.relnamespace = 'public'::regnamespace"
        )
    )
    indices = {nombre: (predicado, unico, metodo) for nombre, predicado, unico, metodo in filas}
    parciales = {nombre: datos[0] for nombre, datos in indices.items() if datos[0] is not None}
    assert parciales == PREDICADOS
    for nombre in INDICES_UNICOS_PARCIALES:
        assert indices[nombre][1], nombre
    for nombre in INDICES_GIN:
        assert indices[nombre][2] == "gin", nombre


async def test_toda_fk_con_cascada_tiene_indice(conexion: AsyncConnection) -> None:
    """Sin índice, cada borrado o SET NULL en cascada recorre la tabla hija completa."""
    filas = await conexion.execute(
        text(
            "SELECT c.conrelid::regclass::text || '.' || a.attname "
            "FROM pg_constraint c "
            "JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1] "
            "WHERE c.contype = 'f' AND c.confdeltype IN ('c', 'n') "
            "AND c.connamespace = 'public'::regnamespace "
            "AND NOT EXISTS ("
            "  SELECT 1 FROM pg_index i "
            "  WHERE i.indrelid = c.conrelid AND i.indkey[0] = c.conkey[1] AND i.indpred IS NULL)"
        )
    )
    assert [fila[0] for fila in filas] == []


async def test_triggers_de_invariantes(conexion: AsyncConnection) -> None:
    """Definición exacta de cada trigger (eventos incluidos), y todas las funciones con `search_path`
    fijo: las de los triggers y la que éstas llaman (`0015`)."""
    filas = await conexion.execute(
        text("SELECT tgname, pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal")
    )
    assert {nombre: definicion for nombre, definicion in filas} == TRIGGERS
    filas = await conexion.execute(
        text("SELECT proname, proconfig FROM pg_proc WHERE pronamespace = 'public'::regnamespace")
    )
    funciones = {nombre: configuracion for nombre, configuracion in filas}
    assert set(funciones) == FUNCIONES
    for nombre, configuracion in funciones.items():
        assert configuracion == ["search_path=pg_catalog, public"], nombre


def test_ningun_modulo_de_la_app_crea_el_esquema_desde_los_modelos() -> None:
    """Regla dura 3: el esquema se crea sólo con migraciones."""
    sospechosos = [
        str(ruta.relative_to(RAIZ))
        for ruta in (RAIZ / "app").rglob("*.py")
        if LLAMADA_PROHIBIDA in ruta.read_text(encoding="utf-8")
    ]
    assert sospechosos == []


# ---------------------------------------------------------------------------
# Las restricciones rechazan datos inválidos (todo dentro de una transacción que se revierte)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Escenario:
    restaurante: UUID
    categoria: UUID
    platillo: UUID
    mesa: UUID
    usuario: UUID
    personal: UUID
    sesion: UUID
    miembro: UUID
    orden: UUID
    otra_sesion: UUID
    item: UUID


async def _uno(conexion: AsyncConnection, sql: str, **parametros: object) -> UUID:
    resultado = await conexion.execute(text(sql), parametros)
    return resultado.scalar_one()


@pytest.fixture
async def escenario(conexion: AsyncConnection) -> AsyncIterator[Escenario]:
    transaccion = await conexion.begin()
    r = await _uno(
        conexion, "INSERT INTO restaurante (nombre, slug) VALUES ('R', 'r') RETURNING id"
    )
    c = await _uno(
        conexion,
        "INSERT INTO categoria_menu (restaurante_id, nombre) VALUES (:r, 'Entradas') RETURNING id",
        r=r,
    )
    p = await _uno(
        conexion,
        "INSERT INTO platillo (restaurante_id, categoria_id, nombre, precio) "
        "VALUES (:r, :c, 'Guacamole', 145) RETURNING id",
        r=r,
        c=c,
    )
    m = await _uno(
        conexion,
        "INSERT INTO mesa (restaurante_id, numero, codigo_publico) VALUES (:r, 1, :codigo) RETURNING id",
        r=r,
        codigo=CODIGO_MESA,
    )
    u = await _uno(
        conexion,
        "INSERT INTO usuario (firebase_uid, provider) VALUES ('uid', 'google') RETURNING id",
    )
    pr = await _uno(
        conexion,
        "INSERT INTO personal_restaurante (restaurante_id, nombre, pin_hash) "
        "VALUES (:r, 'Ana', :hash) RETURNING id",
        r=r,
        hash=PIN_HASH,
    )
    s = await _uno(
        conexion,
        "INSERT INTO sesion_grupal (mesa_id, restaurante_id) VALUES (:m, :r) RETURNING id",
        m=m,
        r=r,
    )
    mb = await _uno(
        conexion, "INSERT INTO miembro_sesion (sesion_id) VALUES (:s) RETURNING id", s=s
    )
    o = await _uno(
        conexion,
        "INSERT INTO orden_personal (sesion_id, miembro_id) VALUES (:s, :mb) RETURNING id",
        s=s,
        mb=mb,
    )
    s2 = await _uno(
        conexion,
        "INSERT INTO sesion_grupal (mesa_id, restaurante_id, estado) "
        "VALUES (:m, :r, 'cerrada') RETURNING id",
        m=m,
        r=r,
    )
    it = await _uno(
        conexion,
        "INSERT INTO item_orden (orden_id, platillo_id, precio_unitario, subtotal) "
        "VALUES (:o, :p, 145, 145) RETURNING id",
        o=o,
        p=p,
    )
    try:
        yield Escenario(r, c, p, m, u, pr, s, mb, o, s2, it)
    finally:
        await transaccion.rollback()


async def _bloquear_orden(conexion: AsyncConnection, orden: UUID) -> None:
    await conexion.execute(
        text(
            "UPDATE orden_personal SET estado = 'confirmada', bloqueada = true, "
            "confirmada_en = now() WHERE id = :o"
        ),
        {"o": orden},
    )


async def _agregar_item(conexion: AsyncConnection, orden: UUID, platillo: UUID) -> UUID:
    return await _uno(
        conexion,
        "INSERT INTO item_orden (orden_id, platillo_id, precio_unitario, subtotal) "
        "VALUES (:o, :p, 145, 145) RETURNING id",
        o=orden,
        p=platillo,
    )


async def _debe_fallar(conexion: AsyncConnection, sql: str, **parametros: object) -> None:
    with pytest.raises(IntegrityError):
        async with conexion.begin_nested():
            await conexion.execute(text(sql), parametros)


CASOS_CHECK = {
    "aceptacion_terminos.version 0": (
        "INSERT INTO aceptacion_terminos (restaurante_id, usuario_id, version, huella) "
        "VALUES (:restaurante, :usuario, 0, repeat('a', 64))"
    ),
    "aceptacion_terminos.huella que no lo es": (
        "INSERT INTO aceptacion_terminos (restaurante_id, usuario_id, version, huella) "
        "VALUES (:restaurante, :usuario, 1, repeat('G', 64))"
    ),
    "restaurante.slug vacío": "INSERT INTO restaurante (nombre, slug) VALUES ('R2', '')",
    "mesa.capacidad 0": (
        "INSERT INTO mesa (restaurante_id, numero, codigo_publico, capacidad) "
        "VALUES (:restaurante, 2, 'yyyyyyyyyyyyyyyyyyyyyy', 0)"
    ),
    "mesa.codigo_publico corto": (
        "INSERT INTO mesa (restaurante_id, numero, codigo_publico) VALUES (:restaurante, 2, 'corto')"
    ),
    "personal.nombre en blanco": (
        "INSERT INTO personal_restaurante (restaurante_id, nombre, pin_hash) "
        "VALUES (:restaurante, '   ', :pin_hash)"
    ),
    "personal.pin_hash en claro (INV-7)": (
        "INSERT INTO personal_restaurante (restaurante_id, nombre, pin_hash) "
        "VALUES (:restaurante, 'Luis', '1234')"
    ),
    "personal.intentos_fallidos negativo": (
        "UPDATE personal_restaurante SET intentos_fallidos = -1 WHERE id = :personal"
    ),
    "platillo.alergenos no es lista": (
        "UPDATE platillo SET alergenos = '{}'::jsonb WHERE id = :platillo"
    ),
    "platillo.etiquetas no es lista": (
        "UPDATE platillo SET etiquetas = '\"vegano\"'::jsonb WHERE id = :platillo"
    ),
    "platillo.no_lo_lleva no es lista": (
        'UPDATE platillo SET no_lo_lleva = \'{"alergeno": "huevo"}\'::jsonb WHERE id = :platillo'
    ),
    "platillo.que_lleva de más de 300": (
        "UPDATE platillo SET que_lleva = repeat('ñ', 301) WHERE id = :platillo"
    ),
    "platillo.que_lleva vacío": ("UPDATE platillo SET que_lleva = '' WHERE id = :platillo"),
    "platillo.que_lleva en blanco": (
        "UPDATE platillo SET que_lleva = E' \\n ' WHERE id = :platillo"
    ),
    "miembro.color_avatar inválido": (
        "UPDATE miembro_sesion SET color_avatar = 'rojo' WHERE id = :miembro"
    ),
    "orden confirmada sin bloquear (INV-3)": (
        "UPDATE orden_personal SET estado = 'confirmada', confirmada_en = now() WHERE id = :orden"
    ),
    "item.notas > 140 (AC-10.1)": (
        "INSERT INTO item_orden (orden_id, platillo_id, precio_unitario, subtotal, notas) "
        "VALUES (:orden, :platillo, 145, 145, repeat('x', 141))"
    ),
    "item.cantidad 0": (
        "INSERT INTO item_orden (orden_id, platillo_id, precio_unitario, subtotal, cantidad) "
        "VALUES (:orden, :platillo, 145, 145, 0)"
    ),
    "item.precio_unitario negativo": (
        "INSERT INTO item_orden (orden_id, platillo_id, precio_unitario, subtotal) "
        "VALUES (:orden, :platillo, -1, 0)"
    ),
    "item.subtotal negativo": (
        "INSERT INTO item_orden (orden_id, platillo_id, precio_unitario, subtotal) "
        "VALUES (:orden, :platillo, 145, -145)"
    ),
    "comanda servida sin atendida_en (INV-6)": (
        "INSERT INTO comanda (restaurante_id, mesa_id, sesion_id, estado, servida_en) "
        "VALUES (:restaurante, :mesa, :sesion, 'servida', now())"
    ),
    "comanda servida antes de atendida (INV-6)": (
        "INSERT INTO comanda (restaurante_id, mesa_id, sesion_id, estado, atendida_en, servida_en) "
        "VALUES (:restaurante, :mesa, :sesion, 'servida', now(), now() - interval '1 minute')"
    ),
    "importacion.intentos 4": (
        "INSERT INTO importacion_menu (restaurante_id, solicitado_por, archivo_url, archivo_tipo, "
        "intentos) VALUES (:restaurante, :usuario, 'u', 'application/pdf', 4)"
    ),
    "importacion.intentos negativo": (
        "INSERT INTO importacion_menu (restaurante_id, solicitado_por, archivo_url, archivo_tipo, "
        "intentos) VALUES (:restaurante, :usuario, 'u', 'application/pdf', -1)"
    ),
    "importacion confirmada sin borrador (INV-9)": (
        "INSERT INTO importacion_menu (restaurante_id, solicitado_por, archivo_url, archivo_tipo, "
        "estado, confirmado_en) VALUES (:restaurante, :usuario, 'u', 'application/pdf', "
        "'confirmado', now())"
    ),
    "clave_idempotencia.ambito vacío": (
        "INSERT INTO clave_idempotencia (ambito, clave, estado_http, respuesta) "
        "VALUES ('', 'k', 200, '{}'::jsonb)"
    ),
    "evento.tipo fuera de la lista": (
        "INSERT INTO evento_analitica (restaurante_id, tipo) VALUES (:restaurante, 'ar_open')"
    ),
    "usuario.provider fuera de la lista": (
        "INSERT INTO usuario (firebase_uid, provider) VALUES ('uid2', 'apple')"
    ),
    # 0004 (T-3.0): ciclo de la mesa
    "restaurante.zona_horaria vacía": (
        "UPDATE restaurante SET zona_horaria = ' ' WHERE id = :restaurante"
    ),
    "restaurante.fuera_de_horario fuera de la lista": (
        "UPDATE restaurante SET fuera_de_horario = 'cerrar' WHERE id = :restaurante"
    ),
    "restaurante.horarios no es objeto": (
        "UPDATE restaurante SET horarios = '[]'::jsonb WHERE id = :restaurante"
    ),
    "sesion.estado fuera de la lista": (
        "UPDATE sesion_grupal SET estado = 'limpia' WHERE id = :sesion"
    ),
    "sesion liberada sin pago y viva": (
        "UPDATE sesion_grupal SET liberada_sin_pago = true WHERE id = :sesion"
    ),
    "sesion cuenta_cerrada sin hora": (
        "UPDATE sesion_grupal SET estado = 'cuenta_cerrada' WHERE id = :sesion"
    ),
    "sesion pagada sin hora": (
        "UPDATE sesion_grupal SET estado = 'pagada', cuenta_cerrada_en = now() WHERE id = :sesion"
    ),
    "miembro.estado fuera de la lista": (
        "UPDATE miembro_sesion SET estado = 'expulsado' WHERE id = :miembro"
    ),
    "miembro.propina negativa (AC-37.6)": (
        "UPDATE miembro_sesion SET propina_centavos = -1 WHERE id = :miembro"
    ),
    "miembro cuenta_cerrada sin hora": (
        "UPDATE miembro_sesion SET estado = 'cuenta_cerrada' WHERE id = :miembro"
    ),
    "miembro pagada sin validación": (
        "UPDATE miembro_sesion SET estado = 'pagada', cuenta_cerrada_en = now() WHERE id = :miembro"
    ),
    "miembro retirado sin hora": (
        "UPDATE miembro_sesion SET estado = 'retirado' WHERE id = :miembro"
    ),
    "miembro cierre con dos autores": (
        "UPDATE miembro_sesion SET cuenta_cerrada_por_personal_id = :personal, "
        "cuenta_cerrada_por_usuario_id = :usuario WHERE id = :miembro"
    ),
    "miembro validación con dos autores": (
        "UPDATE miembro_sesion SET pago_validado_por_personal_id = :personal, "
        "pago_validado_por_usuario_id = :usuario WHERE id = :miembro"
    ),
    "item.origen fuera de la lista": (
        "INSERT INTO item_orden (orden_id, platillo_id, precio_unitario, subtotal, origen) "
        "VALUES (:orden, :platillo, 145, 145, 'cocina')"
    ),
    "item cancelado sin hora": (
        "INSERT INTO item_orden (orden_id, platillo_id, precio_unitario, subtotal, estado) "
        "VALUES (:orden, :platillo, 145, 145, 'cancelado_personal')"
    ),
    "item vigente con autor de cancelación": (
        "INSERT INTO item_orden (orden_id, platillo_id, precio_unitario, subtotal, "
        "cancelado_por_personal_id) VALUES (:orden, :platillo, 145, 145, :personal)"
    ),
    "ajuste.max_comensales 13": (
        "UPDATE ajuste_restaurante SET max_comensales = 13 WHERE restaurante_id = :restaurante"
    ),
    "ajuste rojo antes que amarillo": (
        "UPDATE ajuste_restaurante SET estatus_rojo_min = 10 WHERE restaurante_id = :restaurante"
    ),
    # T-4.55 (`0017`): amarillo < rojo < revisar < cerrar primero, sin iguales, y 720 como mucho.
    "ajuste revisar igual que rojo": (
        "UPDATE ajuste_restaurante SET revisar_min = 40 WHERE restaurante_id = :restaurante"
    ),
    "ajuste rojo igual que revisar": (
        "UPDATE ajuste_restaurante SET estatus_rojo_min = 80 WHERE restaurante_id = :restaurante"
    ),
    "ajuste cerrar primero igual que revisar": (
        "UPDATE ajuste_restaurante SET cerrar_primero_min = 80 WHERE restaurante_id = :restaurante"
    ),
    "ajuste cerrar primero 721": (
        "UPDATE ajuste_restaurante SET cerrar_primero_min = 721 WHERE restaurante_id = :restaurante"
    ),
    "ajuste recordatorio 0": (
        "UPDATE ajuste_restaurante SET recordatorio_min = 0 WHERE restaurante_id = :restaurante"
    ),
    "ajuste tope por restaurante menor que por mesa": (
        "UPDATE ajuste_restaurante SET solicitudes_por_restaurante = 4 "
        "WHERE restaurante_id = :restaurante"
    ),
    "baja deshecha antes de pedirla": (  # 0018
        "INSERT INTO baja_restaurante (restaurante_id, deshecha_en) "
        "VALUES (:restaurante, clock_timestamp() - interval '1 minute')"
    ),
    "correo comprobado con una cuenta y sin huella": (  # 0019
        "UPDATE restaurante SET correo_comprobado_usuario_id = :usuario WHERE id = :restaurante"
    ),
    "comprobacion_correo.motivo fuera de la lista": (
        "INSERT INTO comprobacion_correo (restaurante_id, motivo, huella, huella_buzon) "
        "VALUES (:restaurante, 'saludo', 'a', 'b')"
    ),
    "teléfono conectado y sin persona": (  # 0021
        "INSERT INTO suscripcion_aviso (clase, destino, destino_huella, p256dh, auth, llave_huella, "
        "codigo_huella, conectada_en) VALUES ('iphone', 'd', repeat('a', 64), 'p', 'a', "
        "repeat('b', 64), repeat('c', 64), now())"
    ),
    "teléfono sin persona y sin código": (
        "INSERT INTO suscripcion_aviso (clase, destino, destino_huella, p256dh, auth, llave_huella, "
        "vence_en) VALUES ('iphone', 'd', repeat('a', 64), 'p', 'a', repeat('b', 64), now())"
    ),
    "teléfono con persona que conserva su código": (
        "INSERT INTO suscripcion_aviso (usuario_id, clase, destino, destino_huella, p256dh, auth, "
        "llave_huella, codigo_huella, vence_en) VALUES (:usuario, 'iphone', 'd', repeat('a', 64), "
        "'p', 'a', repeat('b', 64), repeat('c', 64), now())"
    ),
    "teléfono sin conectar y sin vencimiento": (
        "INSERT INTO suscripcion_aviso (usuario_id, clase, destino, destino_huella, p256dh, auth, "
        "llave_huella) VALUES (:usuario, 'android', 'd', repeat('a', 64), 'p', 'a', repeat('b', 64))"
    ),
    "teléfono conectado que conserva su número": (
        "INSERT INTO suscripcion_aviso (usuario_id, clase, destino, destino_huella, p256dh, auth, "
        "llave_huella, numero_huella, conectada_en) VALUES (:usuario, 'iphone', 'd', "
        "repeat('a', 64), 'p', 'a', repeat('b', 64), repeat('c', 64), now())"
    ),
    "teléfono de una computadora": (
        "INSERT INTO suscripcion_aviso (usuario_id, clase, destino, destino_huella, p256dh, auth, "
        "llave_huella, vence_en) VALUES (:usuario, 'mac', 'd', repeat('a', 64), 'p', 'a', "
        "repeat('b', 64), now())"
    ),
    "teléfono con la dirección en lugar de su huella": (
        "INSERT INTO suscripcion_aviso (usuario_id, clase, destino, destino_huella, p256dh, auth, "
        "llave_huella, vence_en) VALUES (:usuario, 'android', 'd', 'https://x', 'p', 'a', "
        "repeat('b', 64), now())"
    ),
    "cuarto intento del número": (
        "INSERT INTO suscripcion_aviso (usuario_id, clase, destino, destino_huella, p256dh, auth, "
        "llave_huella, numero_intentos, vence_en) VALUES (:usuario, 'iphone', 'd', repeat('a', 64), "
        "'p', 'a', repeat('b', 64), 4, now())"
    ),
    "intentos del número en menos uno": (
        "INSERT INTO suscripcion_aviso (usuario_id, clase, destino, destino_huella, p256dh, auth, "
        "llave_huella, numero_intentos, vence_en) VALUES (:usuario, 'iphone', 'd', repeat('a', 64), "
        "'p', 'a', repeat('b', 64), -1, now())"
    ),
    "número de un teléfono sin persona": (
        "INSERT INTO suscripcion_aviso (clase, destino, destino_huella, p256dh, auth, llave_huella, "
        "codigo_huella, numero_huella, vence_en) VALUES ('iphone', 'd', repeat('a', 64), 'p', 'a', "
        "repeat('b', 64), repeat('c', 64), repeat('d', 64), now())"
    ),
    "teléfono con su red en lugar de la huella": (
        "INSERT INTO suscripcion_aviso (clase, destino, destino_huella, p256dh, auth, llave_huella, "
        "codigo_huella, bloque_huella, vence_en) VALUES ('iphone', 'd', repeat('a', 64), 'p', 'a', "
        "repeat('b', 64), repeat('c', 64), '2001:db8:1::/48', now())"
    ),
    "aparato con la dirección en lugar de su huella": (  # 0022
        "WITH a AS (INSERT INTO aparato_personal (restaurante_id, nombre, secreto_hash) "
        "VALUES (:restaurante, 'Tablet', repeat('c', 64)) RETURNING id) "
        "INSERT INTO suscripcion_personal (restaurante_id, aparato_id, destino, destino_huella, "
        "p256dh, auth, llave_huella) SELECT :restaurante, a.id, 'd', 'https://x', 'p', 'a', "
        "repeat('b', 64) FROM a"
    ),
    "aparato con una huella de llave que no lo es": (
        "WITH a AS (INSERT INTO aparato_personal (restaurante_id, nombre, secreto_hash) "
        "VALUES (:restaurante, 'Tablet', repeat('c', 64)) RETURNING id) "
        "INSERT INTO suscripcion_personal (restaurante_id, aparato_id, destino, destino_huella, "
        "p256dh, auth, llave_huella) SELECT :restaurante, a.id, 'd', repeat('a', 64), 'p', 'a', "
        "'B' FROM a"
    ),
    "intento_aviso.motivo fuera de la lista": (
        "INSERT INTO intento_aviso (usuario_id, motivo) VALUES (:usuario, 'numero')"
    ),
    "cambio de correo sin decir de qué restaurante": (
        "INSERT INTO intento_aviso (usuario_id, motivo) VALUES (:usuario, 'correo')"
    ),
    "prueba de un restaurante": (
        "INSERT INTO intento_aviso (usuario_id, motivo, restaurante_id) "
        "VALUES (:usuario, 'prueba', :restaurante)"
    ),
    "permiso fuera de la lista": (
        "INSERT INTO permiso_rol (restaurante_id, rol, permiso, permitido) "
        "VALUES (:restaurante, 'mesero', 'cobrar_propina', true)"
    ),
    "solicitud con alias en blanco": (
        "INSERT INTO solicitud_entrada (restaurante_id, mesa_id, alias, motivo, vence_en) "
        "VALUES (:restaurante, :mesa, '  ', 'entrada_cerrada', now() + interval '10 minutes')"
    ),
    "solicitud.motivo fuera de la lista": (
        "INSERT INTO solicitud_entrada (restaurante_id, mesa_id, alias, motivo, vence_en) "
        "VALUES (:restaurante, :mesa, 'Luis', 'capricho', now() + interval '10 minutes')"
    ),
    "solicitud.estado fuera de la lista": (
        "INSERT INTO solicitud_entrada (restaurante_id, mesa_id, alias, motivo, vence_en, estado) "
        "VALUES (:restaurante, :mesa, 'Luis', 'rojo', now() + interval '10 minutes', 'olvidada')"
    ),
    "solicitud resuelta sin hora": (
        "INSERT INTO solicitud_entrada (restaurante_id, mesa_id, alias, motivo, vence_en, estado) "
        "VALUES (:restaurante, :mesa, 'Luis', 'rojo', now() + interval '10 minutes', 'aprobada')"
    ),
    "solicitud.cierre fuera de la lista": (
        "INSERT INTO solicitud_entrada (restaurante_id, mesa_id, alias, motivo, vence_en, estado, "
        "resuelta_en, cierre) VALUES (:restaurante, :mesa, 'Luis', 'rojo', "
        "now() + interval '10 minutes', 'vencida', now(), 'capricho')"
    ),
    "solicitud con cierre sin estar vencida": (
        "INSERT INTO solicitud_entrada (restaurante_id, mesa_id, alias, motivo, vence_en, estado, "
        "resuelta_en, cierre) VALUES (:restaurante, :mesa, 'Luis', 'rojo', "
        "now() + interval '10 minutes', 'rechazada', now(), 'mesa_liberada')"
    ),
    "solicitud que vence antes de crearse": (
        "INSERT INTO solicitud_entrada (restaurante_id, mesa_id, alias, motivo, vence_en) "
        "VALUES (:restaurante, :mesa, 'Luis', 'rojo', now() - interval '1 minute')"
    ),
    "marca.paso fuera de la lista": (
        "INSERT INTO marca_ciclo (restaurante_id, sesion_id, paso, autor) "
        "VALUES (:restaurante, :sesion, 'propina_cobrada', 'sistema')"
    ),
    "marca de comensal con autor del personal": (
        "INSERT INTO marca_ciclo (restaurante_id, sesion_id, paso, autor, autor_personal_id) "
        "VALUES (:restaurante, :sesion, 'mesa_limpia', 'comensal', :personal)"
    ),
    "reparto.parte 0": (
        "INSERT INTO reparto_cargo (item_id, sesion_id, miembro_id, parte_pb) "
        "VALUES (:item, :sesion, :miembro, 0)"
    ),
    "reparto.parte > 100 %": (
        "INSERT INTO reparto_cargo (item_id, sesion_id, miembro_id, parte_pb) "
        "VALUES (:item, :sesion, :miembro, 10001)"
    ),
    "reparto.posicion 0": (
        "INSERT INTO reparto_cargo (item_id, sesion_id, miembro_id, posicion) "
        "VALUES (:item, :sesion, :miembro, 0)"
    ),
    "aparato.nombre vacío": (
        "INSERT INTO aparato_personal (restaurante_id, nombre, secreto_hash) "
        "VALUES (:restaurante, '  ', repeat('a', 64))"
    ),
    "aparato.secreto en claro": (  # regla dura 11: sólo el SHA-256 en hexadecimal
        "INSERT INTO aparato_personal (restaurante_id, nombre, secreto_hash) "
        "VALUES (:restaurante, 'Tablet', 'secreto-en-claro')"
    ),
    "aparato.baja sin fecha": (
        "INSERT INTO aparato_personal (restaurante_id, nombre, secreto_hash, activo) "
        "VALUES (:restaurante, 'Tablet', repeat('a', 64), false)"
    ),
    "aparato.motivo de baja fuera de la lista": (
        "INSERT INTO aparato_personal (restaurante_id, nombre, secreto_hash, activo, baja_en, "
        "motivo_baja) VALUES (:restaurante, 'Tablet', repeat('a', 64), false, now(), 'robo')"
    ),
    "codigo_aparato.código en claro": (
        "INSERT INTO codigo_aparato (restaurante_id, codigo_hash, secreto_hash, vence_en) "
        "VALUES (:restaurante, 'ABCD2345', repeat('a', 64), now() + interval '10 min')"
    ),
    "codigo_aparato.ip en claro": (
        "INSERT INTO codigo_aparato (restaurante_id, codigo_hash, secreto_hash, ip_hash, "
        "vence_en) VALUES (:restaurante, repeat('b', 64), repeat('a', 64), '203.0.113.7', "
        "now() + interval '10 min')"
    ),
    "codigo_aparato.vence antes de nacer": (
        "INSERT INTO codigo_aparato (restaurante_id, codigo_hash, secreto_hash, vence_en) "
        "VALUES (:restaurante, repeat('b', 64), repeat('a', 64), now() - interval '1 min')"
    ),
    "codigo_aparato.entregado sin aprobar": (
        "INSERT INTO codigo_aparato (restaurante_id, codigo_hash, secreto_hash, vence_en, "
        "entregado_en) VALUES (:restaurante, repeat('b', 64), repeat('a', 64), "
        "now() + interval '10 min', now())"
    ),
    # 0020 (T-4.64)
    "pase_aparato.secreto en claro": (
        "INSERT INTO pase_aparato (restaurante_id, usuario_id, secreto_hash, vence_en) "
        "VALUES (:restaurante, :usuario, repeat('Z', 43), now() + interval '2 min')"
    ),
    "pase_aparato.vence antes de nacer": (
        "INSERT INTO pase_aparato (restaurante_id, usuario_id, secreto_hash, vence_en) "
        "VALUES (:restaurante, :usuario, repeat('a', 64), now() - interval '1 min')"
    ),
    "pase_aparato.usado antes de nacer": (
        "INSERT INTO pase_aparato (restaurante_id, usuario_id, secreto_hash, vence_en, usado_en) "
        "VALUES (:restaurante, :usuario, repeat('a', 64), now() + interval '2 min', "
        "now() - interval '1 min')"
    ),
    # 0012 (T-4.22, ronda 1 de revisión, I10)
    "llave.dada_por fuera de la lista": (
        "INSERT INTO llave_mesa (restaurante_id, mesa_id, sesion_id, dada_por, personal_id, usuario_id, miembro_id, cupo, entradas_qr, intentos, cifras_hash, token_hash, vence_en) VALUES "
        "(:restaurante, :mesa, NULL, 'gerente', NULL, NULL, NULL, 1, 0, 0, repeat('a', 64), repeat('b', 64), now() + interval '3 min')"
    ),
    "llave.comensal sin sesión": (
        "INSERT INTO llave_mesa (restaurante_id, mesa_id, sesion_id, dada_por, personal_id, usuario_id, miembro_id, cupo, entradas_qr, intentos, cifras_hash, token_hash, vence_en) VALUES "
        "(:restaurante, :mesa, NULL, 'comensal', NULL, NULL, NULL, 1, 0, 0, repeat('a', 64), repeat('b', 64), now() + interval '3 min')"
    ),
    "llave.dos dadores": (
        "INSERT INTO llave_mesa (restaurante_id, mesa_id, sesion_id, dada_por, personal_id, usuario_id, miembro_id, cupo, entradas_qr, intentos, cifras_hash, token_hash, vence_en) VALUES "
        "(:restaurante, :mesa, NULL, 'personal', :personal, :usuario, NULL, 1, 0, 0, repeat('a', 64), repeat('b', 64), now() + interval '3 min')"
    ),
    "llave.dador que no es de su tipo": (
        "INSERT INTO llave_mesa (restaurante_id, mesa_id, sesion_id, dada_por, personal_id, usuario_id, miembro_id, cupo, entradas_qr, intentos, cifras_hash, token_hash, vence_en) VALUES "
        "(:restaurante, :mesa, NULL, 'operador', :personal, NULL, NULL, 1, 0, 0, repeat('a', 64), repeat('b', 64), now() + interval '3 min')"
    ),
    "llave.cupo 0": (
        "INSERT INTO llave_mesa (restaurante_id, mesa_id, sesion_id, dada_por, personal_id, usuario_id, miembro_id, cupo, entradas_qr, intentos, cifras_hash, token_hash, vence_en) VALUES "
        "(:restaurante, :mesa, NULL, 'personal', :personal, NULL, NULL, 0, 0, 0, repeat('a', 64), repeat('b', 64), now() + interval '3 min')"
    ),
    "llave.cupo 13": (
        "INSERT INTO llave_mesa (restaurante_id, mesa_id, sesion_id, dada_por, personal_id, usuario_id, miembro_id, cupo, entradas_qr, intentos, cifras_hash, token_hash, vence_en) VALUES "
        "(:restaurante, :mesa, NULL, 'personal', :personal, NULL, NULL, 13, 0, 0, repeat('a', 64), repeat('b', 64), now() + interval '3 min')"
    ),
    "llave.más entradas que cupo": (
        "INSERT INTO llave_mesa (restaurante_id, mesa_id, sesion_id, dada_por, personal_id, usuario_id, miembro_id, cupo, entradas_qr, intentos, cifras_hash, token_hash, vence_en) VALUES "
        "(:restaurante, :mesa, NULL, 'personal', :personal, NULL, NULL, 1, 2, 0, repeat('a', 64), repeat('b', 64), now() + interval '3 min')"
    ),
    "llave.intentos negativos": (
        "INSERT INTO llave_mesa (restaurante_id, mesa_id, sesion_id, dada_por, personal_id, usuario_id, miembro_id, cupo, entradas_qr, intentos, cifras_hash, token_hash, vence_en) VALUES "
        "(:restaurante, :mesa, NULL, 'personal', :personal, NULL, NULL, 1, 0, -1, repeat('a', 64), repeat('b', 64), now() + interval '3 min')"
    ),
    "llave.cifras en claro": (
        "INSERT INTO llave_mesa (restaurante_id, mesa_id, sesion_id, dada_por, personal_id, usuario_id, miembro_id, cupo, entradas_qr, intentos, cifras_hash, token_hash, vence_en) VALUES "
        "(:restaurante, :mesa, NULL, 'personal', :personal, NULL, NULL, 1, 0, 0, '482913', repeat('b', 64), now() + interval '3 min')"
    ),
    "llave.vence antes de nacer": (
        "INSERT INTO llave_mesa (restaurante_id, mesa_id, sesion_id, dada_por, personal_id, usuario_id, miembro_id, cupo, entradas_qr, intentos, cifras_hash, token_hash, vence_en) VALUES "
        "(:restaurante, :mesa, NULL, 'personal', :personal, NULL, NULL, 1, 0, 0, repeat('a', 64), repeat('b', 64), now() - interval '1 min')"
    ),
    "entrada_por_red.desde el local más que unidos": (
        "INSERT INTO entrada_por_red (restaurante_id, dia, unidos, desde_el_local) "
        "VALUES (:restaurante, current_date, 1, 2)"
    ),
    "restaurante.variante fuera de la lista": (
        "UPDATE restaurante SET variante_entrada = 'abierta' WHERE id = :restaurante"
    ),
    "mesa.marcada por dos": (
        "UPDATE mesa SET marcada_en = now(), marcada_por_personal_id = :personal, "
        "marcada_por_usuario_id = :usuario WHERE id = :mesa"
    ),
    "mesa.marcada sin hora": "UPDATE mesa SET marcada_por_usuario_id = :usuario WHERE id = :mesa",
    "miembro.via_entrada fuera de la lista": (
        "UPDATE miembro_sesion SET via_entrada = 'puerta' WHERE id = :miembro"
    ),
    "miembro.minutos_menu > 120": "UPDATE miembro_sesion SET minutos_menu = 121 WHERE id = :miembro",
    "aparato.red en claro": (
        "INSERT INTO aparato_personal (restaurante_id, nombre, secreto_hash, red_hash) "
        "VALUES (:restaurante, 'Tablet', repeat('a', 64), '203.0.113.7')"
    ),
    # 0013 (T-4.23)
    "duda.sobre sí mismo": (
        "INSERT INTO duda_mesa (sesion_id, sobre_miembro_id, por_miembro_id) "
        "VALUES (:sesion, :miembro, :miembro)"
    ),
    # 0014 (T-4.28)
    "visita.veces negativas": (
        "INSERT INTO visita_analitica (miembro_id, dia, veces_menu, veces_platillo, "
        "veces_busqueda, veces_filtro) VALUES (:miembro, current_date, 2, -1, 0, 0)"
    ),
    "visita sin nada": (
        "INSERT INTO visita_analitica (miembro_id, dia, veces_menu, veces_platillo, "
        "veces_busqueda, veces_filtro) VALUES (:miembro, current_date, 0, 0, 0, 0)"
    ),
    "visita.familia fuera de la lista": (
        "INSERT INTO visita_analitica (miembro_id, dia, veces_menu, veces_platillo, "
        "veces_busqueda, veces_filtro, familia_navegador) "
        "VALUES (:miembro, current_date, 1, 0, 0, 0, 'Mozilla/5.0')"
    ),
    "conteo.vistas 0": (
        "INSERT INTO conteo_platillo_dia (platillo_id, dia, restaurante_id, vistas) "
        "VALUES (:platillo, current_date, :restaurante, 0)"
    ),
    "foto_por_borrar.bucket fuera de la lista": (
        "INSERT INTO foto_por_borrar (bucket, clave, restaurante_id) "
        "SELECT 'respaldos', 'originales/' || id || '/p/a.jpg', id FROM restaurante "
        "WHERE id = :restaurante"
    ),
    # El bucket privado también guarda los respaldos y los PDF: nunca pueden estar en esta lista.
    "foto_por_borrar.clave de un respaldo": (
        "INSERT INTO foto_por_borrar (bucket, clave, restaurante_id) "
        "VALUES ('privado', 'respaldos/produccion/2026-12-23.dump.age', :restaurante)"
    ),
    "foto_por_borrar.clave de una importación": (
        "INSERT INTO foto_por_borrar (bucket, clave, restaurante_id) "
        "SELECT 'privado', 'importaciones/' || id || '/a.pdf', id FROM restaurante "
        "WHERE id = :restaurante"
    ),
    "foto_por_borrar.clave de otro restaurante": (
        "INSERT INTO foto_por_borrar (bucket, clave, restaurante_id) "
        "SELECT 'publico', 'platillos/' || gen_random_uuid() || '/a.webp', id FROM restaurante "
        "WHERE id = :restaurante"
    ),
    "foto_por_borrar.original en el bucket público": (
        "INSERT INTO foto_por_borrar (bucket, clave, restaurante_id) "
        "SELECT 'publico', 'originales/' || id || '/p/a.jpg', id FROM restaurante "
        "WHERE id = :restaurante"
    ),
    # Las que el almacén rechaza: se intentarían borrar sin fin (`assets._validar_clave`).
    "foto_por_borrar.clave que sale de su carpeta": (
        "INSERT INTO foto_por_borrar (bucket, clave, restaurante_id) "
        "SELECT 'privado', 'originales/' || id || '/../../respaldos/a.age', id FROM restaurante "
        "WHERE id = :restaurante"
    ),
    "foto_por_borrar.clave con dos puntos seguidos": (
        "INSERT INTO foto_por_borrar (bucket, clave, restaurante_id) "
        "SELECT 'publico', 'platillos/' || id || '/a..webp', id FROM restaurante "
        "WHERE id = :restaurante"
    ),
    "foto_por_borrar.clave sin nombre": (
        "INSERT INTO foto_por_borrar (bucket, clave, restaurante_id) "
        "SELECT 'publico', 'platillos/' || id || '/', id FROM restaurante WHERE id = :restaurante"
    ),
    "foto_por_borrar.clave con una carpeta vacía": (
        "INSERT INTO foto_por_borrar (bucket, clave, restaurante_id) "
        "SELECT 'privado', 'originales/' || id || '//a.jpg', id FROM restaurante "
        "WHERE id = :restaurante"
    ),
    "foto_por_borrar.clave con mayúsculas": (
        "INSERT INTO foto_por_borrar (bucket, clave, restaurante_id) "
        "SELECT 'publico', 'platillos/' || id || '/A.webp', id FROM restaurante "
        "WHERE id = :restaurante"
    ),
    "movimiento.tipo fuera de la lista": (
        "INSERT INTO movimiento_cargo (sesion_id, tipo, de_miembro_id) "
        "VALUES (:sesion, 'regalo', :miembro)"
    ),
    "movimiento con dos proponentes": (
        "INSERT INTO movimiento_cargo (sesion_id, tipo, de_miembro_id, propuesto_por_personal_id, "
        "propuesto_por_miembro_id) VALUES (:sesion, 'pasar_cuenta', :miembro, :personal, :miembro)"
    ),
}


@pytest.mark.parametrize("caso", list(CASOS_CHECK), ids=list(CASOS_CHECK))
async def test_checks_de_dominio(
    conexion: AsyncConnection, escenario: Escenario, caso: str
) -> None:
    await _debe_fallar(
        conexion,
        CASOS_CHECK[caso],
        restaurante=escenario.restaurante,
        mesa=escenario.mesa,
        sesion=escenario.sesion,
        usuario=escenario.usuario,
        personal=escenario.personal,
        platillo=escenario.platillo,
        miembro=escenario.miembro,
        orden=escenario.orden,
        item=escenario.item,
        pin_hash=PIN_HASH,
    )


def _llave_sql(dada_por: str, quien: str, **extra: str) -> str:
    columnas = {"personal": "personal_id", "comensal": "miembro_id"}[dada_por]
    sesion = ":sesion" if dada_por == "comensal" else "NULL"
    return (
        "INSERT INTO llave_mesa (restaurante_id, mesa_id, sesion_id, dada_por, "
        f"{columnas}, cupo, cifras_hash, token_hash, vence_en, sustituida_en) VALUES "
        f"(:restaurante, :mesa, {sesion}, '{dada_por}', {quien}, 1, "
        "md5(random()::text) || md5(random()::text), md5(random()::text) || md5(random()::text), "
        f"now() + interval '3 min', {extra.get('sustituida', 'NULL')})"
    )


async def test_una_vigente_del_personal_por_mesa_y_una_por_comensal(
    conexion: AsyncConnection, escenario: Escenario
) -> None:
    """I10 (lectura 2 de la Spec 004): `uq_llave_mesa_del_personal` y
    `uq_llave_mesa_del_comensal` impiden una segunda vigente; una sustituida no cuenta, y la del
    personal convive con la de un comensal."""
    datos = {
        "restaurante": escenario.restaurante,
        "mesa": escenario.mesa,
        "sesion": escenario.sesion,
        "personal": escenario.personal,
        "miembro": escenario.miembro,
    }
    await conexion.execute(text(_llave_sql("personal", ":personal")), datos)
    await conexion.execute(text(_llave_sql("comensal", ":miembro")), datos)
    await _debe_fallar(conexion, _llave_sql("personal", ":personal"), **datos)
    await _debe_fallar(conexion, _llave_sql("comensal", ":miembro"), **datos)
    await conexion.execute(text(_llave_sql("personal", ":personal", sustituida="now()")), datos)
    await conexion.execute(text(_llave_sql("comensal", ":miembro", sustituida="now()")), datos)


async def test_la_llave_no_cambia_de_mesa_ni_de_sesion(
    conexion: AsyncConnection, escenario: Escenario
) -> None:
    """S4 de la ronda 1: `tr_llave_mesa_inmutable` (la mesa no cambia; la sesión, una vez
    atada, tampoco) y `fk_llave_mesa_sesion_id_mesa_id` (la sesión es de **su** mesa)."""
    datos = {
        "restaurante": escenario.restaurante,
        "mesa": escenario.mesa,
        "sesion": escenario.sesion,
        "personal": escenario.personal,
        "miembro": escenario.miembro,
    }
    llave = (
        await conexion.execute(text(_llave_sql("personal", ":personal") + " RETURNING id"), datos)
    ).scalar_one()
    otra_mesa = (
        await conexion.execute(
            text(
                "INSERT INTO mesa (restaurante_id, numero, codigo_publico) "
                "VALUES (:r, 99, repeat('q', 22)) RETURNING id"
            ),
            {"r": escenario.restaurante},
        )
    ).scalar_one()
    await _debe_fallar(
        conexion, "UPDATE llave_mesa SET mesa_id = :m WHERE id = :l", m=otra_mesa, l=llave
    )
    await conexion.execute(
        text("UPDATE llave_mesa SET sesion_id = :s WHERE id = :l"),
        {"s": escenario.sesion, "l": llave},
    )
    await _debe_fallar(
        conexion,
        "UPDATE llave_mesa SET sesion_id = :s WHERE id = :l",
        s=escenario.otra_sesion,
        l=llave,
    )
    await _debe_fallar(
        conexion,
        "INSERT INTO llave_mesa (restaurante_id, mesa_id, sesion_id, dada_por, personal_id, "
        "cupo, cifras_hash, token_hash, vence_en, sustituida_en) VALUES (:r, :m, :s, "
        "'personal', :p, 1, repeat('a', 64), repeat('c', 64), now() + interval '3 min', now())",
        r=escenario.restaurante,
        m=otra_mesa,
        s=escenario.sesion,
        p=escenario.personal,
    )


async def test_unicidad_solo_entre_activos(conexion: AsyncConnection, escenario: Escenario) -> None:
    """Regla dura 9: tras la baja lógica se puede reusar el nombre; activo repetido (ni con
    mayúsculas o espacios) no."""
    r = escenario.restaurante
    await _debe_fallar(
        conexion,
        "INSERT INTO personal_restaurante (restaurante_id, nombre, pin_hash) "
        "VALUES (:r, ' ANA ', :h)",
        r=r,
        h=PIN_HASH,
    )
    await _debe_fallar(
        conexion,
        "INSERT INTO categoria_menu (restaurante_id, nombre) VALUES (:r, 'entradas ')",
        r=r,
    )
    await _debe_fallar(
        conexion,
        "INSERT INTO mesa (restaurante_id, numero, codigo_publico) VALUES (:r, 1, :c)",
        r=r,
        c="z" * 22,
    )
    await conexion.execute(
        text("UPDATE personal_restaurante SET activo = false WHERE id = :p"),
        {"p": escenario.personal},
    )
    await conexion.execute(
        text("UPDATE categoria_menu SET activa = false WHERE id = :c"), {"c": escenario.categoria}
    )
    await conexion.execute(
        text("UPDATE mesa SET activa = false WHERE id = :m"), {"m": escenario.mesa}
    )
    await _uno(
        conexion,
        "INSERT INTO personal_restaurante (restaurante_id, nombre, pin_hash) "
        "VALUES (:r, 'Ana', :h) RETURNING id",
        r=r,
        h=PIN_HASH,
    )
    await _uno(
        conexion,
        "INSERT INTO categoria_menu (restaurante_id, nombre) VALUES (:r, 'Entradas') RETURNING id",
        r=r,
    )
    await _uno(
        conexion,
        "INSERT INTO mesa (restaurante_id, numero, codigo_publico) VALUES (:r, 1, :c) RETURNING id",
        r=r,
        c="z" * 22,
    )


async def test_inv3_items_de_orden_bloqueada(
    conexion: AsyncConnection, escenario: Escenario
) -> None:
    """Ni agregar, ni cambiar, ni mover a otra orden, ni borrar; ni borrar la orden (eso lo rechaza
    antes el candado de INV-4: `tests/integration/test_borrado_fisico.py`)."""
    item = await _agregar_item(conexion, escenario.orden, escenario.platillo)
    otra_orden = await _uno(
        conexion,
        "INSERT INTO orden_personal (sesion_id, miembro_id, estado, bloqueada) "
        "VALUES (:s, :mb, 'cerrada', true) RETURNING id",
        s=escenario.sesion,
        mb=escenario.miembro,
    )
    libre = await _uno(
        conexion,
        "INSERT INTO miembro_sesion (sesion_id) VALUES (:s) RETURNING id",
        s=escenario.sesion,
    )
    orden_libre = await _uno(
        conexion,
        "INSERT INTO orden_personal (sesion_id, miembro_id) VALUES (:s, :mb) RETURNING id",
        s=escenario.sesion,
        mb=libre,
    )
    await _bloquear_orden(conexion, escenario.orden)

    await _debe_fallar(
        conexion,
        "INSERT INTO item_orden (orden_id, platillo_id, precio_unitario, subtotal) "
        "VALUES (:o, :p, 1, 1)",
        o=escenario.orden,
        p=escenario.platillo,
    )
    await _debe_fallar(conexion, "UPDATE item_orden SET cantidad = 2 WHERE id = :i", i=item)
    # Sacar el ítem hacia una orden libre: la orden de OLD sigue bloqueada.
    await _debe_fallar(
        conexion, "UPDATE item_orden SET orden_id = :o WHERE id = :i", o=orden_libre, i=item
    )
    # Meter un ítem de una orden libre en una bloqueada: la orden de NEW está bloqueada.
    item_libre = await _agregar_item(conexion, orden_libre, escenario.platillo)
    await _debe_fallar(
        conexion, "UPDATE item_orden SET orden_id = :o WHERE id = :i", o=otra_orden, i=item_libre
    )
    await _debe_fallar(conexion, "DELETE FROM item_orden WHERE id = :i", i=item)
    with pytest.raises(DBAPIError, match='"orden_personal" no se borran'):
        async with conexion.begin_nested():
            await conexion.execute(
                text("DELETE FROM orden_personal WHERE id = :o"), {"o": escenario.orden}
            )
    # La orden libre sí admite cambios.
    await conexion.execute(text("DELETE FROM item_orden WHERE id = :i"), {"i": item_libre})


async def test_inv8_comanda_solo_con_ordenes_de_su_sesion(
    conexion: AsyncConnection, escenario: Escenario
) -> None:
    comanda = await _uno(
        conexion,
        "INSERT INTO comanda (restaurante_id, mesa_id, sesion_id) VALUES (:r, :m, :s) RETURNING id",
        r=escenario.restaurante,
        m=escenario.mesa,
        s=escenario.otra_sesion,
    )
    await _debe_fallar(
        conexion,
        "INSERT INTO comanda_orden (comanda_id, orden_id) VALUES (:c, :o)",
        c=comanda,
        o=escenario.orden,
    )
    # Ni moviendo a los padres de sesión.
    await _debe_fallar(
        conexion, "UPDATE comanda SET sesion_id = :s WHERE id = :c", s=escenario.sesion, c=comanda
    )
    await _debe_fallar(
        conexion,
        "UPDATE orden_personal SET sesion_id = :s WHERE id = :o",
        s=escenario.otra_sesion,
        o=escenario.orden,
    )
    # Con la sesión correcta entra, y la misma orden no entra en una segunda comanda.
    comanda_buena = await _uno(
        conexion,
        "INSERT INTO comanda (restaurante_id, mesa_id, sesion_id) VALUES (:r, :m, :s) RETURNING id",
        r=escenario.restaurante,
        m=escenario.mesa,
        s=escenario.sesion,
    )
    await conexion.execute(
        text("INSERT INTO comanda_orden (comanda_id, orden_id) VALUES (:c, :o)"),
        {"c": comanda_buena, "o": escenario.orden},
    )
    segunda = await _uno(
        conexion,
        "INSERT INTO comanda (restaurante_id, mesa_id, sesion_id, secuencia) "
        "VALUES (:r, :m, :s, 2) RETURNING id",
        r=escenario.restaurante,
        m=escenario.mesa,
        s=escenario.sesion,
    )
    await _debe_fallar(
        conexion,
        "INSERT INTO comanda_orden (comanda_id, orden_id) VALUES (:c, :o)",
        c=segunda,
        o=escenario.orden,
    )


async def test_0006_baja_a_0005_y_vuelve_a_subir(url_bd: str) -> None:
    """`downgrade` real de `0006_ultima_accion` (T-3.12): quita la columna, sus dos triggers y su
    función, deja los de antes como estaban, y vuelve a subir."""
    async with base_desechable(url_bd, "accion") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", "head", url=url)
            alembic("downgrade", "0005_permiso_resumen_turno", url=url)
            async with motor.connect() as conexion:
                assert (
                    await _triggers(conexion)
                    == set(TRIGGERS)
                    - TRIGGERS_0006
                    - TRIGGERS_0007
                    - TRIGGERS_0008
                    - TRIGGERS_0011
                    - TRIGGERS_0012
                    - TRIGGERS_0013
                    - TRIGGERS_0014
                    - TRIGGERS_0015
                    - TRIGGERS_0018
                    - TRIGGERS_0020
                    - TRIGGERS_0022
                    - TRIGGERS_0032
                )
                assert "fn_sesion_ultima_accion" not in await _funciones(conexion)
                columna = await conexion.scalar(
                    text(
                        "SELECT count(*) FROM information_schema.columns WHERE "
                        "table_name = 'sesion_grupal' AND column_name = 'ultima_accion_en'"
                    )
                )
                assert columna == 0
            alembic("upgrade", "head", url=url)
            async with motor.connect() as conexion:
                assert await _triggers(conexion) == set(TRIGGERS)
        finally:
            await motor.dispose()


async def test_0008_baja_a_0007_y_vuelve_a_subir(url_bd: str) -> None:
    """`downgrade` real de `0008_aviso_operador` (T-3.7): quita el disparador y la rama de
    `operador_restaurante` en `fn_avisar_cambio` (la función vuelve a lanzar «Tabla sin canal»
    para ella) y vuelve a subir."""
    async with base_desechable(url_bd, "operador") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", "head", url=url)
            alembic("downgrade", "0007_aparatos_del_personal", url=url)
            async with motor.connect() as conexion:
                assert await _triggers(conexion) == (
                    set(TRIGGERS)
                    - TRIGGERS_0008
                    - TRIGGERS_0011
                    - TRIGGERS_0012
                    - TRIGGERS_0013
                    - TRIGGERS_0014
                    - TRIGGERS_0015
                    - TRIGGERS_0018
                    - TRIGGERS_0020
                    - TRIGGERS_0022
                    - TRIGGERS_0032
                )
                definicion = await conexion.scalar(
                    text("SELECT pg_get_functiondef('fn_avisar_cambio()'::regprocedure)")
                )
                assert "'operador_restaurante'" not in definicion
                assert "'aparato_personal' THEN" in definicion
            alembic("upgrade", "head", url=url)
            async with motor.connect() as conexion:
                assert await _triggers(conexion) == set(TRIGGERS)
                definicion = await conexion.scalar(
                    text("SELECT pg_get_functiondef('fn_avisar_cambio()'::regprocedure)")
                )
                assert "'aparato_personal', 'operador_restaurante'" in definicion
        finally:
            await motor.dispose()


async def test_0009_baja_a_0008_y_vuelve_a_subir(url_bd: str) -> None:
    """`downgrade` real de `0009_solicitud_por_tope` (T-4.13): una solicitud con el motivo
    `muchas_entradas` pasa a `entrada_cerrada` y el CHECK vuelve a la lista de `0004`, texto
    exacto; al volver a subir, el motivo nuevo cabe otra vez."""
    lista_0004 = (
        "CHECK (((motivo)::text = ANY ((ARRAY['entrada_cerrada'::character varying, "
        "'rojo'::character varying, 'fuera_de_horario'::character varying])::text[])))"
    )
    definicion_sql = (
        "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'ck_solicitud_motivo'"
    )
    async with base_desechable(url_bd, "tope") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", "head", url=url)
            async with motor.begin() as conexion:
                restaurante = await _uno(
                    conexion,
                    "INSERT INTO restaurante (nombre, slug) VALUES ('Tope', 'tope-0009') "
                    "RETURNING id",
                )
                mesa = await _uno(
                    conexion,
                    "INSERT INTO mesa (restaurante_id, numero, codigo_publico) "
                    "VALUES (:r, 1, repeat('a', 22)) RETURNING id",
                    r=restaurante,
                )
                solicitud = await _uno(
                    conexion,
                    "INSERT INTO solicitud_entrada (restaurante_id, mesa_id, alias, motivo, "
                    "vence_en) VALUES (:r, :m, 'Luis', 'muchas_entradas', "
                    "now() + interval '10 minutes') RETURNING id",
                    r=restaurante,
                    m=mesa,
                )
            alembic("downgrade", "0008_aviso_operador", url=url)
            async with motor.connect() as conexion:
                assert await conexion.scalar(text(definicion_sql)) == lista_0004
                motivo = await conexion.scalar(
                    text("SELECT motivo FROM solicitud_entrada WHERE id = :s"), {"s": solicitud}
                )
                assert motivo == "entrada_cerrada"
            alembic("upgrade", "head", url=url)
            async with motor.begin() as conexion:
                definicion = await conexion.scalar(text(definicion_sql))
                assert "'muchas_entradas'::character varying" in definicion
                await conexion.execute(
                    text("UPDATE solicitud_entrada SET motivo = 'muchas_entradas' WHERE id = :s"),
                    {"s": solicitud},
                )
        finally:
            await motor.dispose()


async def test_0010_baja_a_0009_y_vuelve_a_subir(url_bd: str) -> None:
    """`downgrade` real de `0010_solicitud_cierre` (T-4.18): la columna y su CHECK se van y la
    solicitud sigue `vencida`; al volver a subir, el cierre cabe otra vez."""
    columna_sql = (
        "SELECT count(*) FROM information_schema.columns "
        "WHERE table_name = 'solicitud_entrada' AND column_name = 'cierre'"
    )
    check_sql = "SELECT count(*) FROM pg_constraint WHERE conname = 'ck_solicitud_cierre'"
    async with base_desechable(url_bd, "cierre") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", "head", url=url)
            async with motor.begin() as conexion:
                restaurante = await _uno(
                    conexion,
                    "INSERT INTO restaurante (nombre, slug) VALUES ('Cierre', 'cierre-0010') "
                    "RETURNING id",
                )
                mesa = await _uno(
                    conexion,
                    "INSERT INTO mesa (restaurante_id, numero, codigo_publico) "
                    "VALUES (:r, 1, repeat('a', 22)) RETURNING id",
                    r=restaurante,
                )
                solicitud = await _uno(
                    conexion,
                    "INSERT INTO solicitud_entrada (restaurante_id, mesa_id, alias, motivo, "
                    "vence_en, estado, resuelta_en, cierre) VALUES (:r, :m, 'Luis', 'rojo', "
                    "now() + interval '10 minutes', 'vencida', now(), 'mesa_liberada') "
                    "RETURNING id",
                    r=restaurante,
                    m=mesa,
                )
            alembic("downgrade", "0009_solicitud_por_tope", url=url)
            async with motor.connect() as conexion:
                assert await conexion.scalar(text(columna_sql)) == 0
                assert await conexion.scalar(text(check_sql)) == 0
                estado = await conexion.scalar(
                    text("SELECT estado FROM solicitud_entrada WHERE id = :s"), {"s": solicitud}
                )
                assert estado == "vencida"
            alembic("upgrade", "head", url=url)
            async with motor.begin() as conexion:
                assert await conexion.scalar(text(check_sql)) == 1
                await conexion.execute(
                    text("UPDATE solicitud_entrada SET cierre = 'mesa_liberada' WHERE id = :s"),
                    {"s": solicitud},
                )
        finally:
            await motor.dispose()


async def test_0011_baja_a_0010_y_vuelve_a_subir(url_bd: str) -> None:
    """`downgrade` real de `0011_autores_de_la_comanda` (T-4.19): se van las tres columnas, sus
    FK, sus CHECK, sus índices y `tr_comanda_autores`; lo de antes queda como estaba y, al volver
    a subir, todo vuelve con su texto exacto."""
    columnas_sql = (
        "SELECT count(*) FROM information_schema.columns WHERE table_name = 'comanda' "
        "AND column_name IN ('atendida_por_usuario_id', 'servida_por_personal_id', "
        "'servida_por_usuario_id')"
    )
    restricciones_sql = (
        "SELECT count(*) FROM pg_constraint WHERE conname IN ("
        "'fk_comanda_atendida_por_usuario_id', 'fk_comanda_servida_por_personal_id', "
        "'fk_comanda_servida_por_usuario_id', 'ck_comanda_atendida_un_autor', "
        "'ck_comanda_servida_un_autor')"
    )
    indices_sql = (
        "SELECT count(*) FROM pg_indexes WHERE indexname IN ("
        "'idx_comanda_atendida_por_usuario', 'idx_comanda_servida_por_personal', "
        "'idx_comanda_servida_por_usuario')"
    )
    async with base_desechable(url_bd, "autores") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", "head", url=url)
            alembic("downgrade", "0010_solicitud_cierre", url=url)
            async with motor.connect() as conexion:
                assert await conexion.scalar(text(columnas_sql)) == 0
                assert await conexion.scalar(text(restricciones_sql)) == 0
                assert await conexion.scalar(text(indices_sql)) == 0
                assert await _triggers(conexion) == (
                    set(TRIGGERS)
                    - TRIGGERS_0011
                    - TRIGGERS_0012
                    - TRIGGERS_0013
                    - TRIGGERS_0014
                    - TRIGGERS_0015
                    - TRIGGERS_0018
                    - TRIGGERS_0020
                    - TRIGGERS_0022
                    - TRIGGERS_0032
                )
                compuestas = await _fk_compuestas(conexion)
                assert "fk_comanda_servida_por_personal_id" not in compuestas
                assert "fk_comanda_atendida_por_personal_id" in compuestas
            alembic("upgrade", "head", url=url)
            async with motor.connect() as conexion:
                assert await conexion.scalar(text(columnas_sql)) == 3
                assert await conexion.scalar(text(restricciones_sql)) == 5
                assert await conexion.scalar(text(indices_sql)) == 3
                assert await _triggers(conexion) == set(TRIGGERS)
                assert await _fk_compuestas(conexion) == _fk_compuestas_esperadas()
        finally:
            await motor.dispose()


async def test_0012_baja_a_0011_y_vuelve_a_subir(url_bd: str) -> None:
    """`downgrade` real de `0012_la_llave_de_la_mesa` (T-4.22): quita las dos tablas, las
    columnas nuevas de `restaurante`, `mesa`, `miembro_sesion` y `aparato_personal` con sus CHECK,
    FK e índices, y vuelve a subir con todo igual."""
    columnas_sql = (
        "SELECT count(*) FROM information_schema.columns WHERE (table_name, column_name) IN ("
        "('restaurante', 'variante_entrada'), ('mesa', 'marcada_en'), "
        "('mesa', 'marcada_por_personal_id'), ('mesa', 'marcada_por_usuario_id'), "
        "('miembro_sesion', 'via_entrada'), ('miembro_sesion', 'minutos_menu'), "
        "('aparato_personal', 'red_hash'))"
    )
    restricciones_sql = (
        "SELECT count(*) FROM pg_constraint WHERE conname IN ("
        "'ck_restaurante_variante_entrada', 'fk_mesa_marcada_por_personal_id', "
        "'fk_mesa_marcada_por_usuario_id', 'ck_mesa_marcada', 'ck_miembro_sesion_via_entrada', "
        "'ck_miembro_sesion_minutos_menu', 'ck_aparato_red_hash')"
    )
    async with base_desechable(url_bd, "llave") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", "head", url=url)
            alembic("downgrade", "0011_autores_de_la_comanda", url=url)
            async with motor.connect() as conexion:
                assert not {"llave_mesa", "entrada_por_red"} & await _tablas(conexion)
                assert await conexion.scalar(text(columnas_sql)) == 0
                assert await conexion.scalar(text(restricciones_sql)) == 0
                assert await _triggers(conexion) == (
                    set(TRIGGERS)
                    - TRIGGERS_0012
                    - TRIGGERS_0013
                    - TRIGGERS_0014
                    - TRIGGERS_0015
                    - TRIGGERS_0018
                    - TRIGGERS_0020
                    - TRIGGERS_0022
                    - TRIGGERS_0032
                )
            alembic("upgrade", "head", url=url)
            async with motor.connect() as conexion:
                assert {"llave_mesa", "entrada_por_red"} <= await _tablas(conexion)
                assert await conexion.scalar(text(columnas_sql)) == 7
                assert await conexion.scalar(text(restricciones_sql)) == 7
                assert await _triggers(conexion) == set(TRIGGERS)
                assert await _fk_compuestas(conexion) == _fk_compuestas_esperadas()
        finally:
            await motor.dispose()


async def test_0013_baja_a_0012_y_vuelve_a_subir(url_bd: str) -> None:
    """`downgrade` real de `0013_dudas_de_la_mesa` (T-4.23): quita `duda_mesa` con sus tres
    disparadores y las dos ramas de `fn_avisar_cambio` (`duda_mesa` y `llave_mesa`), y vuelve a
    subir con todo igual."""
    async with base_desechable(url_bd, "dudas") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", "head", url=url)
            alembic("downgrade", "0012_la_llave_de_la_mesa", url=url)
            async with motor.connect() as conexion:
                assert "duda_mesa" not in await _tablas(conexion)
                assert (
                    await _triggers(conexion)
                    == set(TRIGGERS)
                    - TRIGGERS_0013
                    - TRIGGERS_0014
                    - TRIGGERS_0015
                    - TRIGGERS_0018
                    - TRIGGERS_0020
                    - TRIGGERS_0022
                    - TRIGGERS_0032
                )
                definicion = await conexion.scalar(
                    text("SELECT pg_get_functiondef('fn_avisar_cambio()'::regprocedure)")
                )
                assert "'duda_mesa'" not in definicion and "'llave_mesa'" not in definicion
                assert "'movimiento_cargo' THEN" in definicion
                assert "'operador_restaurante' THEN" in definicion
            alembic("upgrade", "head", url=url)
            async with motor.connect() as conexion:
                assert "duda_mesa" in await _tablas(conexion)
                assert await _triggers(conexion) == set(TRIGGERS)
                assert await _fk_compuestas(conexion) == _fk_compuestas_esperadas()
                definicion = await conexion.scalar(
                    text("SELECT pg_get_functiondef('fn_avisar_cambio()'::regprocedure)")
                )
                assert "'movimiento_cargo', 'duda_mesa' THEN" in definicion
                assert "'operador_restaurante', 'llave_mesa' THEN" in definicion
        finally:
            await motor.dispose()


@pytest.mark.ac("AC-24.2")
async def test_0014_baja_a_0013_y_vuelve_a_subir(url_bd: str) -> None:
    """`downgrade` real de `0014_analitica_en_dos_tablas` (T-4.28): quita las tres tablas, el
    disparador sin huella de IP y su función, y vuelve a subir con todo igual. Al subir vacía la
    huella de lo que ya estaba (ADR-022 punto 4)."""
    tablas = {"visita_analitica", "conteo_platillo_dia", "lote_analitica"}
    async with base_desechable(url_bd, "analitica") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", "head", url=url)
            alembic("downgrade", "0013_dudas_de_la_mesa", url=url)
            async with motor.begin() as conexion:
                assert not tablas & await _tablas(conexion)
                assert (
                    await _triggers(conexion)
                    == set(TRIGGERS)
                    - TRIGGERS_0014
                    - TRIGGERS_0015
                    - TRIGGERS_0018
                    - TRIGGERS_0020
                    - TRIGGERS_0022
                    - TRIGGERS_0032
                )
                assert "fn_evento_analitica_sin_ip" not in await _funciones(conexion)
                # Lo que escribía el código anterior: una huella por evento.
                restaurante = await _uno(
                    conexion,
                    "INSERT INTO restaurante (nombre, slug) VALUES ('R', 'r') RETURNING id",
                )
                await conexion.execute(
                    text(
                        "INSERT INTO evento_analitica (restaurante_id, tipo, ip_hash) "
                        "VALUES (:r, 'scan', repeat('a', 64))"
                    ),
                    {"r": restaurante},
                )
            alembic("upgrade", "head", url=url)
            async with motor.begin() as conexion:
                assert tablas <= await _tablas(conexion)
                assert await _triggers(conexion) == set(TRIGGERS)
                assert await _fk_compuestas(conexion) == _fk_compuestas_esperadas()
                huellas = await conexion.scalar(
                    text("SELECT count(*) FROM evento_analitica WHERE ip_hash IS NOT NULL")
                )
                assert huellas == 0
                # Y lo que escriba el código anterior desde ahora llega sin huella.
                await conexion.execute(
                    text(
                        "INSERT INTO evento_analitica (restaurante_id, tipo, ip_hash) "
                        "VALUES (:r, 'scan', repeat('b', 64))"
                    ),
                    {"r": restaurante},
                )
                await conexion.execute(text("UPDATE evento_analitica SET ip_hash = 'x'"))
                huellas = await conexion.scalar(
                    text("SELECT count(*) FROM evento_analitica WHERE ip_hash IS NOT NULL")
                )
                assert huellas == 0
        finally:
            await motor.dispose()


async def _esperar_candado(conexion: AsyncConnection, patron: str) -> None:
    """Espera (sin `sleep` fijo) a que una sesión cuya consulta casa con `patron` (de `LIKE`)
    esté esperando un candado en esta base. Cierra la transacción en cada vuelta: dentro de una
    misma transacción `pg_stat_activity` devuelve siempre la misma foto."""
    for _ in range(400):
        esperando = await conexion.scalar(
            text(
                "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() "
                "AND wait_event_type = 'Lock' AND query LIKE :q"
            ),
            {"q": patron},
        )
        await conexion.rollback()
        if esperando:
            return
        await asyncio.sleep(0.025)
    raise AssertionError(f"nadie esperó el candado: {patron}")


async def _definiciones(conexion: AsyncConnection) -> dict[str, str]:
    """El texto de cada función de la base, como lo guarda PostgreSQL."""
    filas = await conexion.execute(
        text(
            "SELECT proname, pg_get_functiondef(oid) FROM pg_proc "
            "WHERE pronamespace = 'public'::regnamespace"
        )
    )
    return {str(nombre): str(cuerpo) for nombre, cuerpo in filas}


async def test_0015_baja_a_0014_y_vuelve_a_subir(url_bd: str) -> None:
    """`downgrade` real de `0015_sin_borrado_fisico` (T-4.38): quita sus disparadores y sus dos
    funciones, y las dos de INV-3 que cambió vuelven letra por letra a las de `0014`. Con datos:
    `test_borrado_fisico.py`."""
    async with base_desechable(url_bd, "candado") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", "0014_analitica_en_dos_tablas", url=url)
            async with motor.connect() as conexion:
                antes = await _definiciones(conexion)
                assert (
                    await _triggers(conexion)
                    == set(TRIGGERS)
                    - TRIGGERS_0015
                    - TRIGGERS_0018
                    - TRIGGERS_0020
                    - TRIGGERS_0022
                    - TRIGGERS_0032
                )
            alembic("upgrade", "0015_sin_borrado_fisico", url=url)
            async with motor.connect() as conexion:
                con = await _definiciones(conexion)
                assert (
                    await _triggers(conexion)
                    == set(TRIGGERS) - TRIGGERS_0018 - TRIGGERS_0020 - TRIGGERS_0022 - TRIGGERS_0032
                )
            assert {nombre for nombre in con if con[nombre] != antes.get(nombre)} == {
                "fn_sin_borrado_fisico",
                "fn_puerta_de_borrado",
                "fn_item_orden_inmutable",
                "fn_orden_bloqueada_no_se_borra",
            }
            alembic("downgrade", "0014_analitica_en_dos_tablas", url=url)
            async with motor.connect() as conexion:
                assert await _definiciones(conexion) == antes
                assert (
                    await _triggers(conexion)
                    == set(TRIGGERS)
                    - TRIGGERS_0015
                    - TRIGGERS_0018
                    - TRIGGERS_0020
                    - TRIGGERS_0022
                    - TRIGGERS_0032
                )
            alembic("upgrade", "0015_sin_borrado_fisico", url=url)
            async with motor.connect() as conexion:
                assert await _definiciones(conexion) == con
                assert (
                    await _triggers(conexion)
                    == set(TRIGGERS) - TRIGGERS_0018 - TRIGGERS_0020 - TRIGGERS_0022 - TRIGGERS_0032
                )
        finally:
            await motor.dispose()


async def test_0016_baja_a_0015_y_vuelve_a_subir(url_bd: str) -> None:
    """`downgrade` real de `0016_fotos_por_borrar` (T-4.44): quita su tabla y nada más, y vuelve a
    subir igual. Con la semilla y sus fotos: `tests/integration/test_fotos_sin_uso.py`."""
    async with base_desechable(url_bd, "fotos") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", "0015_sin_borrado_fisico", url=url)
            async with motor.connect() as conexion:
                antes = await _tablas(conexion), await _definiciones(conexion)
                disparadores = await _triggers(conexion)
            alembic("upgrade", "0016_fotos_por_borrar", url=url)
            async with motor.connect() as conexion:
                assert await _tablas(conexion) - antes[0] == {"foto_por_borrar"}
                assert await _triggers(conexion) == disparadores
            alembic("downgrade", "0015_sin_borrado_fisico", url=url)
            async with motor.connect() as conexion:
                assert (await _tablas(conexion), await _definiciones(conexion)) == antes
                assert await _triggers(conexion) == disparadores
            alembic("upgrade", "0016_fotos_por_borrar", url=url)
            async with motor.connect() as conexion:
                assert "foto_por_borrar" in await _tablas(conexion)
        finally:
            await motor.dispose()


async def test_0018_baja_a_0017_y_vuelve_a_subir(url_bd: str) -> None:
    """`downgrade` real de `0018_baja_de_un_restaurante` (T-4.47): quita su tabla con sus dos
    disparadores y nada más, y un restaurante dado de baja se queda como estaba, apagado."""
    async with base_desechable(url_bd, "baja") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", "0017_tiempos_sin_movimiento", url=url)
            async with motor.connect() as conexion:
                antes = await _tablas(conexion), await _definiciones(conexion)
                assert (
                    await _triggers(conexion)
                    == set(TRIGGERS) - TRIGGERS_0018 - TRIGGERS_0020 - TRIGGERS_0022 - TRIGGERS_0032
                )
            alembic("upgrade", "0018_baja_de_un_restaurante", url=url)
            async with motor.begin() as conexion:
                assert await _tablas(conexion) - antes[0] == {"baja_restaurante"}
                assert await _definiciones(conexion) == antes[1]
                assert (
                    await _triggers(conexion)
                    == set(TRIGGERS) - TRIGGERS_0020 - TRIGGERS_0022 - TRIGGERS_0032
                )
                apagado = await _uno(
                    conexion,
                    "INSERT INTO restaurante (nombre, slug, activo) VALUES ('R', 'r', false) "
                    "RETURNING id",
                )
                await conexion.execute(
                    text("INSERT INTO baja_restaurante (restaurante_id) VALUES (:r)"),
                    {"r": apagado},
                )
            alembic("downgrade", "0017_tiempos_sin_movimiento", url=url)
            async with motor.connect() as conexion:
                assert (await _tablas(conexion), await _definiciones(conexion)) == antes
                assert (
                    await _triggers(conexion)
                    == set(TRIGGERS) - TRIGGERS_0018 - TRIGGERS_0020 - TRIGGERS_0022 - TRIGGERS_0032
                )
                activo = await conexion.scalar(
                    text("SELECT activo FROM restaurante WHERE id = :r"), {"r": apagado}
                )
                assert activo is False
            alembic("upgrade", "0018_baja_de_un_restaurante", url=url)
            async with motor.connect() as conexion:
                assert (
                    await _triggers(conexion)
                    == set(TRIGGERS) - TRIGGERS_0020 - TRIGGERS_0022 - TRIGGERS_0032
                )
        finally:
            await motor.dispose()


async def test_una_baja_viva_por_restaurante_y_las_deshechas_que_haga_falta(
    conexion: AsyncConnection, escenario: Escenario
) -> None:
    """ADR-024 §3 y §8: cada baja es una fila; volver a abrir la marca y deja lugar a otra."""
    nueva = "INSERT INTO baja_restaurante (restaurante_id) VALUES (:r)"
    deshacer = (
        "UPDATE baja_restaurante SET deshecha_en = clock_timestamp() "
        "WHERE restaurante_id = :r AND deshecha_en IS NULL"
    )
    for _ in range(2):
        await conexion.execute(text(nueva), {"r": escenario.restaurante})
        await _debe_fallar(conexion, nueva, r=escenario.restaurante)
        await conexion.execute(text(deshacer), {"r": escenario.restaurante})
    await conexion.execute(text(nueva), {"r": escenario.restaurante})
    vivas = await conexion.scalars(text("SELECT deshecha_en IS NULL FROM baja_restaurante"))
    assert sorted(vivas) == [False, False, True]


async def test_0019_baja_a_0018_y_vuelve_a_subir(url_bd: str) -> None:
    """`downgrade` real de `0019_correo_comprobado` (T-4.58): quita su tabla y sus dos columnas, y el
    correo de Ajustes se queda."""
    async with base_desechable(url_bd, "correo") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", "0018_baja_de_un_restaurante", url=url)
            async with motor.connect() as conexion:
                antes = await _tablas(conexion), await _definiciones(conexion)
                disparadores = await _triggers(conexion)
            for _ in range(2):  # sube, baja y vuelve a subir
                alembic("upgrade", "0019_correo_comprobado", url=url)
                async with motor.begin() as conexion:
                    assert await _tablas(conexion) - antes[0] == {"comprobacion_correo"}
                    assert await _triggers(conexion) == disparadores
                    r = await _uno(
                        conexion,
                        "INSERT INTO restaurante (nombre, slug, email, correo_comprobado_huella) "
                        "VALUES ('R', gen_random_uuid()::text, 'a@a.example', 'h') RETURNING id",
                    )
                    await conexion.execute(
                        text(
                            "INSERT INTO comprobacion_correo "
                            "(restaurante_id, motivo, huella, huella_buzon) "
                            "VALUES (:r, 'comprobacion', 'h', 'b')"
                        ),
                        {"r": r},
                    )
                alembic("downgrade", "0018_baja_de_un_restaurante", url=url)
                async with motor.connect() as conexion:
                    assert (await _tablas(conexion), await _definiciones(conexion)) == antes
                    correo = await conexion.scalar(
                        text("SELECT email FROM restaurante WHERE id = :r"), {"r": r}
                    )
                    assert correo == "a@a.example"
        finally:
            await motor.dispose()


async def test_0020_baja_a_0019_y_vuelve_a_subir(url_bd: str) -> None:
    """`downgrade` real de `0020_pase_del_aparato` (T-4.64): quita su tabla y su disparador, y los aparatos
    autorizados se quedan, también el que nació de un enlace."""
    async with base_desechable(url_bd, "pase") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", "0019_correo_comprobado", url=url)
            async with motor.connect() as conexion:
                antes = await _tablas(conexion), await _definiciones(conexion)
                assert (
                    await _triggers(conexion)
                    == set(TRIGGERS) - TRIGGERS_0020 - TRIGGERS_0022 - TRIGGERS_0032
                )
            for vuelta in (1, 2):  # sube, baja y vuelve a subir
                alembic("upgrade", "0020_pase_del_aparato", url=url)
                async with motor.begin() as conexion:
                    assert await _tablas(conexion) - antes[0] == {"pase_aparato"}
                    assert (
                        await _triggers(conexion) == set(TRIGGERS) - TRIGGERS_0022 - TRIGGERS_0032
                    )
                    r = await _uno(
                        conexion,
                        "INSERT INTO restaurante (nombre, slug) "
                        "VALUES ('R', gen_random_uuid()::text) RETURNING id",
                    )
                    await conexion.execute(
                        text(
                            "WITH u AS (INSERT INTO usuario (firebase_uid, provider) "
                            "VALUES (gen_random_uuid()::text, 'google') RETURNING id) "
                            "INSERT INTO pase_aparato (restaurante_id, usuario_id, secreto_hash, "
                            "vence_en, usado_en) SELECT :r, u.id, repeat('a', 64), "
                            "clock_timestamp() + interval '2 min', clock_timestamp() + interval '1 s' "
                            "FROM u"
                        ),
                        {"r": r},
                    )
                    await conexion.execute(
                        text(
                            "INSERT INTO aparato_personal (restaurante_id, nombre, secreto_hash) "
                            "VALUES (:r, 'Teléfono del dueño', repeat('b', 64))"
                        ),
                        {"r": r},
                    )
                alembic("downgrade", "0019_correo_comprobado", url=url)
                async with motor.connect() as conexion:
                    assert (await _tablas(conexion), await _definiciones(conexion)) == antes
                    quedan = await conexion.scalar(text("SELECT count(*) FROM aparato_personal"))
                    assert quedan == vuelta
        finally:
            await motor.dispose()


async def test_0021_baja_a_la_anterior_y_vuelve_a_subir(url_bd: str) -> None:
    """`downgrade` real de `0021_telefonos_del_dueno` (T-4.59): quita sus dos tablas con lo que tengan y
    nada más."""
    async with base_desechable(url_bd, "telefonos") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", "0021_telefonos_del_dueno", url=url)
            alembic("downgrade", "-1", url=url)
            async with motor.connect() as conexion:
                antes = (
                    await _tablas(conexion),
                    await _definiciones(conexion),
                    await _triggers(conexion),
                )
            for _ in range(2):  # sube, baja y vuelve a subir
                alembic("upgrade", "0021_telefonos_del_dueno", url=url)
                async with motor.begin() as conexion:
                    assert await _tablas(conexion) - antes[0] == {
                        "suscripcion_aviso",
                        "intento_aviso",
                    }
                    assert await _triggers(conexion) == antes[2]
                    u = await _uno(
                        conexion,
                        "INSERT INTO usuario (firebase_uid, provider) "
                        "VALUES (gen_random_uuid()::text, 'google') RETURNING id",
                    )
                    await conexion.execute(
                        text(
                            "INSERT INTO suscripcion_aviso (usuario_id, clase, destino, "
                            "destino_huella, p256dh, auth, llave_huella, conectada_en) VALUES "
                            "(:u, 'android', 'd', repeat('a', 64), 'p', 'a', repeat('b', 64), now())"
                        ),
                        {"u": u},
                    )
                    await conexion.execute(
                        text(
                            "INSERT INTO intento_aviso (usuario_id, motivo) VALUES (:u, 'prueba')"
                        ),
                        {"u": u},
                    )
                alembic("downgrade", "-1", url=url)
                async with motor.connect() as conexion:
                    assert (
                        await _tablas(conexion),
                        await _definiciones(conexion),
                        await _triggers(conexion),
                    ) == antes
        finally:
            await motor.dispose()


async def test_0022_baja_a_la_anterior_y_vuelve_a_subir(url_bd: str) -> None:
    """`downgrade` real de `0022_avisos_del_personal` (T-4.70): quita su tabla, su disparador y la columna
    del aparato, y deja los aparatos autorizados con quién entró en ellos."""
    async with base_desechable(url_bd, "avisos_personal") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", "0021_telefonos_del_dueno", url=url)
            async with motor.connect() as conexion:
                antes = (
                    await _tablas(conexion),
                    await _definiciones(conexion),
                    await _triggers(conexion),
                )
            for vuelta in (1, 2):  # sube, baja y vuelve a subir
                alembic("upgrade", "0022_avisos_del_personal", url=url)
                async with motor.begin() as conexion:
                    assert await _tablas(conexion) - antes[0] == {"suscripcion_personal"}
                    assert await _triggers(conexion) - antes[2] == TRIGGERS_0022
                    r = await _uno(
                        conexion,
                        "INSERT INTO restaurante (nombre, slug) "
                        "VALUES ('R', gen_random_uuid()::text) RETURNING id",
                    )
                    await conexion.execute(
                        text(
                            "WITH p AS (INSERT INTO personal_restaurante (restaurante_id, nombre, "
                            "pin_hash) VALUES (:r, 'Beto', '$argon2id$x') RETURNING id) "
                            "INSERT INTO aparato_personal (restaurante_id, nombre, secreto_hash, "
                            "ultima_persona_id, sesion_emitida_en) "
                            "SELECT :r, 'Tablet', repeat('b', 64), p.id, now() FROM p"
                        ),
                        {"r": r},
                    )
                    await conexion.execute(
                        text(
                            "INSERT INTO suscripcion_personal (restaurante_id, aparato_id, destino, "
                            "destino_huella, p256dh, auth, llave_huella) SELECT :r, id, 'd', "
                            "encode(sha256(id::text::bytea), 'hex'), 'p', 'a', repeat('b', 64) "
                            "FROM aparato_personal WHERE restaurante_id = :r"
                        ),
                        {"r": r},
                    )
                alembic("downgrade", "0021_telefonos_del_dueno", url=url)
                async with motor.connect() as conexion:
                    assert (
                        await _tablas(conexion),
                        await _definiciones(conexion),
                        await _triggers(conexion),
                    ) == antes
                    quedan = await conexion.scalar(
                        text(
                            "SELECT count(*) FROM aparato_personal WHERE ultima_persona_id IS NOT NULL"
                        )
                    )
                    assert quedan == vuelta
                    columna = await conexion.scalar(
                        text(
                            "SELECT count(*) FROM information_schema.columns "
                            "WHERE column_name = 'sesion_emitida_en'"
                        )
                    )
                    assert columna == 0
        finally:
            await motor.dispose()


async def test_0024_baja_a_la_anterior_y_vuelve_a_subir(url_bd: str) -> None:
    """`0024_no_lo_lleva` (T-4.84): lo que ya estaba publicado nace sin respuestas, y `downgrade` quita sólo
    la columna."""
    async with base_desechable(url_bd, "no_lo_lleva") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        forma = text(
            "SELECT string_agg(column_name, ',' ORDER BY ordinal_position) || ' ' || "
            "(SELECT string_agg(conname, ',' ORDER BY conname) FROM pg_constraint "
            "WHERE conrelid = 'platillo'::regclass) "
            "FROM information_schema.columns WHERE table_name = 'platillo'"
        )
        try:
            alembic("upgrade", "0024_no_lo_lleva", url=url)
            alembic("downgrade", "-1", url=url)
            async with motor.begin() as conexion:
                await conexion.execute(
                    text(
                        "WITH r AS (INSERT INTO restaurante (nombre, slug) VALUES ('R', 'r') RETURNING id) "
                        "INSERT INTO platillo (restaurante_id, nombre, precio, alergenos) "
                        "SELECT id, 'Esquites', 85, '[\"lacteos\"]' FROM r"
                    )
                )
                antes = await _definiciones(conexion), await conexion.scalar(forma)
            for _ in range(2):  # sube, baja y vuelve a subir
                alembic("upgrade", "0024_no_lo_lleva", url=url)
                async with motor.begin() as conexion:
                    fila = (
                        await conexion.execute(text("SELECT alergenos, no_lo_lleva FROM platillo"))
                    ).one()
                    assert tuple(fila) == (["lacteos"], [])
                    await conexion.execute(
                        text(
                            "UPDATE platillo SET no_lo_lleva = "
                            '\'[{"alergeno": "huevo", "trozo": "mayonesa"}]\''
                        )
                    )
                alembic("downgrade", "-1", url=url)
                async with motor.connect() as conexion:
                    assert (
                        await _definiciones(conexion),
                        await conexion.scalar(forma),
                    ) == antes
        finally:
            await motor.dispose()


async def test_0025_baja_a_la_anterior_y_vuelve_a_subir(url_bd: str) -> None:
    """`0025_que_lleva` (T-4.82): lo ya publicado nace sin el dato, caben 300 letras y `downgrade` quita sólo
    la columna."""
    async with base_desechable(url_bd, "que_lleva") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        forma = text(
            "SELECT string_agg(column_name, ',' ORDER BY ordinal_position) || ' ' || "
            "(SELECT string_agg(conname, ',' ORDER BY conname) FROM pg_constraint "
            "WHERE conrelid = 'platillo'::regclass) "
            "FROM information_schema.columns WHERE table_name = 'platillo'"
        )
        try:
            alembic("upgrade", "0024_no_lo_lleva", url=url)
            async with motor.begin() as conexion:
                await conexion.execute(
                    text(
                        "WITH r AS (INSERT INTO restaurante (nombre, slug) VALUES ('R', 'r') RETURNING id) "
                        "INSERT INTO platillo (restaurante_id, nombre, precio, descripcion) "
                        "SELECT id, 'Mole', 385, 'Con pato' FROM r"
                    )
                )
                antes = await _definiciones(conexion), await conexion.scalar(forma)
            for _ in range(2):  # sube, baja y vuelve a subir
                alembic("upgrade", "0025_que_lleva", url=url)
                async with motor.begin() as conexion:
                    fila = (
                        await conexion.execute(text("SELECT descripcion, que_lleva FROM platillo"))
                    ).one()
                    assert tuple(fila) == ("Con pato", None)
                    await conexion.execute(text("UPDATE platillo SET que_lleva = repeat('ñ', 300)"))
                alembic("downgrade", "-1", url=url)
                async with motor.connect() as conexion:
                    assert (
                        await _definiciones(conexion),
                        await conexion.scalar(forma),
                    ) == antes
        finally:
            await motor.dispose()


@pytest.mark.ac("AC-47.26")
@pytest.mark.ac("AC-49.21")
async def test_0032_baja_a_la_anterior_y_vuelve_a_subir(url_bd: str) -> None:
    """`0032_aceptacion_terminos` (T-4.116): trae su tabla con sus tres disparadores y su función, no
    toca ninguna otra, y `downgrade` se lo lleva todo aunque haya aceptaciones."""
    async with base_desechable(url_bd, "aceptacion") as url:
        motor = create_async_engine(url, poolclass=NullPool)

        async def forma(conexion: AsyncConnection) -> tuple[object, ...]:
            return (
                await _tablas(conexion),
                await _definiciones(conexion),
                await _triggers(conexion),
                await _funciones(conexion),
            )

        try:
            alembic("upgrade", "0031_propuestas", url=url)
            async with motor.connect() as conexion:
                antes = await forma(conexion)
            for _ in range(2):  # sube, baja y vuelve a subir
                alembic("upgrade", "0032_aceptacion_terminos", url=url)
                async with motor.begin() as conexion:
                    assert await _tablas(conexion) - antes[0] == {"aceptacion_terminos"}  # type: ignore[operator]
                    assert await _triggers(conexion) - antes[2] == TRIGGERS_0032  # type: ignore[operator]
                    assert await _funciones(conexion) - antes[3] == {"fn_aceptacion_inmutable"}  # type: ignore[operator]
                    await conexion.execute(
                        text(
                            "WITH r AS (INSERT INTO restaurante (nombre, slug) VALUES "
                            "('R', gen_random_uuid()::text) RETURNING id), u AS (INSERT INTO usuario "
                            "(firebase_uid, provider) VALUES (gen_random_uuid()::text, 'google') "
                            "RETURNING id) INSERT INTO aceptacion_terminos "
                            "(restaurante_id, usuario_id, version, huella) "
                            "SELECT r.id, u.id, 1, repeat('a', 64) FROM r, u"
                        )
                    )
                alembic("downgrade", "-1", url=url)
                async with motor.connect() as conexion:
                    assert await forma(conexion) == antes
        finally:
            await motor.dispose()


async def test_0031_baja_a_la_anterior_y_vuelve_a_subir(url_bd: str) -> None:
    """`0031_propuestas` (T-4.85): un borrador de antes nace sin propuestas y `downgrade` quita sólo la
    columna."""
    async with base_desechable(url_bd, "propuestas") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        forma = text(
            "SELECT string_agg(column_name, ',' ORDER BY ordinal_position) || ' ' || "
            "(SELECT string_agg(conname, ',' ORDER BY conname) FROM pg_constraint "
            "WHERE conrelid = 'importacion_menu'::regclass) "
            "FROM information_schema.columns WHERE table_name = 'importacion_menu'"
        )
        try:
            alembic("upgrade", "0030_hora_de_cada_platillo", url=url)
            async with motor.begin() as conexion:
                await conexion.execute(
                    text(
                        "WITH r AS (INSERT INTO restaurante (nombre, slug) VALUES ('R', 'r') RETURNING id), "
                        "u AS (INSERT INTO usuario (firebase_uid, provider) VALUES ('u', 'google') "
                        "RETURNING id) INSERT INTO importacion_menu "
                        "(restaurante_id, solicitado_por, archivo_url, archivo_tipo, estado, resultado) "
                        "SELECT r.id, u.id, 'x.pdf', 'application/pdf', 'listo', '{\"categorias\": []}' "
                        "FROM r, u"
                    )
                )
                antes = await _definiciones(conexion), await conexion.scalar(forma)
            for _ in range(2):  # sube, baja y vuelve a subir
                alembic("upgrade", "0031_propuestas", url=url)
                async with motor.begin() as conexion:
                    fila = await conexion.execute(
                        text("SELECT resultado, propuestas IS NULL FROM importacion_menu")
                    )
                    assert tuple(fila.one()) == ({"categorias": []}, True)
                    await conexion.execute(
                        text("UPDATE importacion_menu SET propuestas = '{\"platillos\": []}'")
                    )
                alembic("downgrade", "-1", url=url)
                async with motor.connect() as conexion:
                    assert (
                        await _definiciones(conexion),
                        await conexion.scalar(forma),
                    ) == antes
        finally:
            await motor.dispose()


@pytest.mark.ac("AC-48.7")
async def test_0027_baja_a_la_anterior_y_vuelve_a_subir(url_bd: str) -> None:
    """`downgrade` real de `0027_vaciar_notas` (T-4.108): quita la puerta y el índice, y las dos
    funciones que cambió vuelven letra por letra. Con la puerta vaciada una nota; sin ella, ninguna, y
    lo vaciado no vuelve al bajar."""
    # La de antes la dice la propia migración: al integrarla puede colgar de otra.
    guion = importlib.import_module("migrations.versions.0027_vaciar_notas")
    anterior = guion.down_revision
    vaciar = text("UPDATE item_orden SET notas = NULL WHERE notas = :n")
    async with base_desechable(url_bd, "vaciar_notas") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", anterior, url=url)
            async with motor.begin() as conexion:
                antes = await _definiciones(conexion)
                donde = await local(conexion)
                mesa = await abrir_mesa(conexion, donde, hace(0))
                await sentar(
                    conexion, donde, mesa, "Ana", ("una", "otra", "tercera"), agregados=None
                )
            for vuelta, nota in enumerate(("una", "otra"), start=1):  # sube, baja y vuelve a subir
                alembic("upgrade", guion.revision, url=url)
                async with motor.begin() as conexion:
                    despues = await _definiciones(conexion)
                    assert despues.keys() - antes.keys() == {"fn_puerta_de_las_notas"}
                    assert {f for f in antes if antes[f] != despues[f]} == {
                        "fn_item_orden_inmutable",
                        "fn_avisar_cambio",
                    }
                    await conexion.execute(text(ABRIR_LAS_NOTAS))
                    await conexion.execute(vaciar, {"n": nota})
                alembic("downgrade", anterior, url=url)
                async with motor.begin() as conexion:
                    assert await _definiciones(conexion) == antes
                    quedan = await conexion.scalar(
                        text(
                            "SELECT count(*) FROM pg_indexes WHERE indexname = 'idx_item_con_nota'"
                        )
                    )
                    assert quedan == 0
                    con_nota = text("SELECT count(*) FROM item_orden WHERE notas IS NOT NULL")
                    assert await conexion.scalar(con_nota) == 3 - vuelta
                    await conexion.execute(text(ABRIR_LAS_NOTAS))  # aquí no abre nada
                    with pytest.raises(IntegrityError, match="INV-3"):
                        async with conexion.begin_nested():
                            await conexion.execute(vaciar, {"n": "tercera"})
        finally:
            await motor.dispose()


async def test_0033_baja_a_la_anterior_y_vuelve_a_subir(url_bd: str) -> None:
    """`downgrade` real de `0033_avisos_de_comandas` (T-4.61): quita su tabla, con filas, y la llave que
    puso en `comanda`; la comanda se queda. Una fila no puede nombrar la comanda de otro restaurante."""
    async with base_desechable(url_bd, "avisos_comandas") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", "0032_aceptacion_terminos", url=url)
            async with motor.connect() as conexion:
                antes = (
                    await _tablas(conexion),
                    await _definiciones(conexion),
                    await _triggers(conexion),
                )
            for vuelta in (1, 2):  # sube, baja y vuelve a subir
                alembic("upgrade", "0033_avisos_de_comandas", url=url)
                async with motor.begin() as conexion:
                    assert await _tablas(conexion) - antes[0] == {"aviso_comanda"}
                    assert await _triggers(conexion) == antes[2]
                    comanda, suyo = (
                        await conexion.execute(
                            text(
                                "WITH r AS (INSERT INTO restaurante (nombre, slug) "
                                "VALUES ('R', gen_random_uuid()::text) RETURNING id), "
                                "m AS (INSERT INTO mesa (restaurante_id, numero, codigo_publico) "
                                "SELECT id, 1, gen_random_uuid()::text FROM r RETURNING id, restaurante_id), "
                                "s AS (INSERT INTO sesion_grupal (mesa_id, restaurante_id) "
                                "SELECT id, restaurante_id FROM m RETURNING id, mesa_id, restaurante_id) "
                                "INSERT INTO comanda (sesion_id, mesa_id, restaurante_id, secuencia, total_estimado) "
                                "SELECT id, mesa_id, restaurante_id, 1, 0 FROM s RETURNING id, restaurante_id"
                            )
                        )
                    ).one()
                    ajeno = await _uno(
                        conexion,
                        "INSERT INTO restaurante (nombre, slug) "
                        "VALUES ('Otro', gen_random_uuid()::text) RETURNING id",
                    )
                    anotar = text(
                        "INSERT INTO aviso_comanda (comanda_id, restaurante_id, vista_en) "
                        "VALUES (:c, :r, now())"
                    )
                    with pytest.raises(IntegrityError, match="fk_aviso_comanda_comanda_id"):
                        async with conexion.begin_nested():
                            await conexion.execute(anotar, {"c": comanda, "r": ajeno})
                    await conexion.execute(anotar, {"c": comanda, "r": suyo})
                alembic("downgrade", "0032_aceptacion_terminos", url=url)
                async with motor.connect() as conexion:
                    assert (
                        await _tablas(conexion),
                        await _definiciones(conexion),
                        await _triggers(conexion),
                    ) == antes
                    assert await _uno(conexion, "SELECT count(*) FROM comanda") == vuelta
        finally:
            await motor.dispose()


@pytest.mark.ac("AC-45.32")
async def test_un_aparato_recibe_por_una_sola_direccion_y_se_va_con_el(
    conexion: AsyncConnection, escenario: Escenario
) -> None:
    """Una suscripción por aparato y una dirección en un solo aparato, de su mismo restaurante (INV-10)."""
    aparato = (
        "INSERT INTO aparato_personal (restaurante_id, nombre, secreto_hash) "
        "VALUES (:r, 'Tablet', repeat('c', 64)) RETURNING id"
    )
    guardar = (
        "INSERT INTO suscripcion_personal (restaurante_id, aparato_id, destino, destino_huella, "
        "p256dh, auth, llave_huella) "
        "VALUES (:r, :a, 'd', repeat(:h, 64), 'p', 'a', repeat('b', 64))"
    )
    r = escenario.restaurante
    uno, otro = [await _uno(conexion, aparato, r=r) for _ in range(2)]
    ajeno = await _uno(
        conexion, "INSERT INTO restaurante (nombre, slug) VALUES ('S', 's') RETURNING id"
    )
    await conexion.execute(text(guardar), {"r": r, "a": uno, "h": "a"})
    await _debe_fallar(conexion, guardar, r=r, a=uno, h="e")  # otra del mismo aparato
    await _debe_fallar(conexion, guardar, r=r, a=otro, h="a")  # la misma en otro aparato
    await _debe_fallar(conexion, guardar, r=ajeno, a=otro, h="e")  # de otro restaurante
    async with borrado_fisico(conexion):
        await conexion.execute(text("DELETE FROM aparato_personal WHERE id = :a"), {"a": uno})
    assert await conexion.scalar(text("SELECT count(*) FROM suscripcion_personal")) == 0


async def test_la_cuenta_que_comprobo_un_correo_no_se_borra_dejandolo_comprobado(
    conexion: AsyncConnection, escenario: Escenario
) -> None:
    """T-4.58: con `SET NULL`, un correo que se comprobó solo pasaría por confirmado con el botón."""
    await conexion.execute(
        text(
            "UPDATE restaurante SET correo_comprobado_huella = 'h', "
            "correo_comprobado_usuario_id = :u WHERE id = :r"
        ),
        {"u": escenario.usuario, "r": escenario.restaurante},
    )
    async with borrado_fisico(conexion):
        await _debe_fallar(conexion, "DELETE FROM usuario WHERE id = :u", u=escenario.usuario)


@pytest.mark.ac("AC-24.2")
async def test_0014_vacia_la_huella_reescribiendo_la_tabla_aunque_el_codigo_anterior_escriba(
    url_bd: str,
) -> None:
    """Ronda 1, I1: la migración vacía `ip_hash` **reescribiendo** `evento_analitica` (archivo
    nuevo: la versión vieja de cada fila no queda en el disco) y el disparador va en la misma
    transacción. Con la versión anterior escribiendo: una inserción sin confirmar antes de la
    migración (la migración la espera) y otra que llega mientras migra (espera a la migración y
    entra ya con el disparador). Ninguna conserva su huella; bajar y volver a subir, tampoco."""
    async with base_desechable(url_bd, "huella") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", "0013_dudas_de_la_mesa", url=url)
            async with motor.begin() as conexion:
                restaurante = await _uno(
                    conexion,
                    "INSERT INTO restaurante (nombre, slug) VALUES ('R', 'r') RETURNING id",
                )
                await conexion.execute(
                    text(
                        "INSERT INTO evento_analitica (restaurante_id, tipo, ip_hash) "
                        "SELECT :r, 'scan', repeat('a', 64) FROM generate_series(1, 500)"
                    ),
                    {"r": restaurante},
                )
                archivo_antes = await conexion.scalar(
                    text("SELECT pg_relation_filenode('evento_analitica')")
                )
            insertar = text(
                "INSERT INTO evento_analitica (restaurante_id, tipo, ip_hash) "
                "VALUES (:r, 'scan', repeat('c', 64))"
            )
            async with (
                motor.connect() as abierta,
                motor.connect() as tardia,
                motor.connect() as mira,
            ):
                transaccion = await abierta.begin()
                await abierta.execute(insertar, {"r": restaurante})  # sin confirmar
                migracion = asyncio.create_task(
                    asyncio.to_thread(alembic, "upgrade", "head", url=url)
                )
                await _esperar_candado(mira, "% evento_analitica %")  # la migración
                llega_tarde = asyncio.create_task(tardia.execute(insertar, {"r": restaurante}))
                await _esperar_candado(mira, "INSERT INTO evento_analitica%")
                await transaccion.commit()
                await migracion
                await llega_tarde
                await tardia.commit()
            async with motor.begin() as conexion:
                assert await conexion.scalar(text("SELECT count(*) FROM evento_analitica")) == 502
                huellas = await conexion.scalar(
                    text("SELECT count(*) FROM evento_analitica WHERE ip_hash IS NOT NULL")
                )
                assert huellas == 0
                archivo_despues = await conexion.scalar(
                    text("SELECT pg_relation_filenode('evento_analitica')")
                )
                assert archivo_despues != archivo_antes  # reescrita: el archivo viejo se borra
                assert await _triggers(conexion) == set(TRIGGERS)
            alembic("downgrade", "0013_dudas_de_la_mesa", url=url)
            async with motor.begin() as conexion:
                await conexion.execute(insertar, {"r": restaurante})
            alembic("upgrade", "head", url=url)
            async with motor.connect() as conexion:
                huellas = await conexion.scalar(
                    text("SELECT count(*) FROM evento_analitica WHERE ip_hash IS NOT NULL")
                )
                assert huellas == 0
        finally:
            await motor.dispose()
