"""Modelos SQLAlchemy de Carta v1.

Fuente de verdad del esquema: `docs/plan/03_Datos_v1.md` (y el DDL de agosto en
`docs/mvp/03_Data_Model.md` §3 para comanda, comanda_orden, llamada_mesero,
operador_restaurante y evento_analitica). Las migraciones `0001_base_v1` y
`0002_consistencia_inquilino` (INV-10) crean exactamente este esquema;
`tests/unit/test_modelos.py` comprueba que ambos coinciden.

Convenciones:
- Dominio en español (ADR-008). Tipos enumerados de PostgreSQL con el mismo nombre que en el DDL.
- `id` UUID generado en la base (`gen_random_uuid()`, nativo desde PostgreSQL 13) y también
  en el cliente, para poder usar el id antes del `flush`.
- Sin borrado físico de entidades con historial: `activo = false` (regla dura 9). La base lo
  rechaza (INV-4, migración `0015`): una tabla nueva se clasifica, protegida o no y por qué, en
  `docs/plan/03_Datos_v1.md` §5 y en `tests/borrado_pruebas.py`.
"""

from __future__ import annotations

import enum
import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Enum,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    Numeric,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.database import Base

# ---------------------------------------------------------------------------
# Tipos enumerados (CREATE TYPE ... AS ENUM en la migración)
# ---------------------------------------------------------------------------


class RolPersonal(enum.StrEnum):
    mesero = "mesero"
    capitan = "capitan"


class EstadoImportacion(enum.StrEnum):
    pendiente = "pendiente"
    procesando = "procesando"
    listo = "listo"
    confirmado = "confirmado"
    fallido = "fallido"


class TipoImagen(enum.StrEnum):
    foto = "foto"
    ilustracion_categoria = "ilustracion_categoria"
    ilustracion_generada = "ilustracion_generada"


class EstadoComanda(enum.StrEnum):
    abierta = "abierta"
    atendida = "atendida"
    servida = "servida"
    cancelada = "cancelada"


class RolOperador(enum.StrEnum):
    propietario = "propietario"
    gerente = "gerente"
    carta_ops = "carta_ops"


def _enum_pg(tipo: type[enum.StrEnum], nombre: str) -> Enum:
    """Enum de PostgreSQL que guarda los *valores* del StrEnum, no los nombres de sus miembros."""
    return Enum(tipo, name=nombre, values_callable=lambda e: [m.value for m in e])


# Estados que siguen siendo VARCHAR con CHECK (como en el esquema de Fase 1).
# 0004 (Spec 001): `cuenta_cerrada` y `pagada` son vivos (INV-1); «limpia» es `cerrada`.
ESTADOS_SESION = (
    "activa",
    "lista_para_enviar",
    "cerrada",
    "cancelada",
    "cuenta_cerrada",
    "pagada",
)
ESTADOS_SESION_VIVA = ("activa", "lista_para_enviar", "cuenta_cerrada", "pagada")
# `activo` es «pidiendo»; `desconectado` es de la Fase 1 y se conserva (migración de expansión).
ESTADOS_MIEMBRO = (
    "activo",
    "desconectado",
    "cuenta_cerrada",
    "pagada",
    "flotante",
    "retirado",
)
ESTADOS_ORDEN = ("armando", "confirmada", "enviada", "cerrada")
ESTADOS_ITEM = ("vigente", "cancelado_personal")
ORIGENES_ITEM = ("comensal", "personal")
# Las solicitudes de entrada (T-3.10) ya no se crean (T-4.22) ni se resuelven (T-4.26): la tabla
# y sus CHECK se quedan para las filas que quedaron, hasta su purga de 24 h (03 §7).
# `muchas_entradas`: tope de personas nuevas por red y mesa (T-4.13, `0009`).
MOTIVOS_SOLICITUD = ("entrada_cerrada", "rojo", "fuera_de_horario", "muchas_entradas")
ESTADOS_SOLICITUD = ("pendiente", "aprobada", "rechazada", "vencida")
# Por qué terminó una solicitud antes de su plazo sin que nadie la resolviera (`0010`, T-4.18):
# el personal cerró la sesión para la que se pidió («Liberar» o «Mesa limpia», AC-33.11).
CIERRES_SOLICITUD = ("mesa_liberada",)
MOTIVOS_BAJA_APARATO = ("dueno", "otro_restaurante", "sin_recoger")
AUTORES_MARCA = ("comensal", "personal", "operador", "sistema")
PASOS_CICLO = (
    "primer_escaneo",
    "comanda",
    "cuenta_cerrada_comensal",
    "cuenta_reabierta_comensal",
    "cuenta_cerrada_mesa",
    "mesa_reabierta",
    "pago_avisado",
    "pago_validado",
    "mesa_pagada",
    "mesa_limpia",
    "liberada_sin_cargos",
    "liberada_con_cargos",
    "comensal_retirado",
    "comensal_flotante",
    "cuenta_pasada",
    "item_cancelado",
    "entrada_cerrada",
    "entrada_abierta",
    "todo_bien",
    "solicitud_aprobada",
    "solicitud_rechazada",
)
TIPOS_MOVIMIENTO = ("pasar_cuenta", "flotante")
FUERA_DE_HORARIO = ("pedir_aprobacion", "rechazar")
# La llave de la mesa (T-4.22, Spec 004, `0012`).
VARIANTES_ENTRADA = ("segura", "comoda")  # AC-42.13, AC-42.14: `segura` por omisión
VIAS_ENTRADA = ("cifras", "qr", "ventana")  # `ventana`: «Unirme» en la variante cómoda
DADORES_LLAVE = ("personal", "operador", "comensal")
CUPO_MAXIMO_LLAVE = 12  # como `ck_ajuste_max_comensales`
# Los correos que gastan de los topes del ADR-025 §7 (`0019`): el del botón (T-4.58) y el de «Se conectó
# otro teléfono» (T-4.59).
MOTIVOS_COMPROBACION = ("comprobacion", "otro_telefono")
CLASES_DE_TELEFONO = ("android", "iphone")
MOTIVOS_INTENTO_AVISO = ("codigo", "prueba", "correo")
# Spec 001 §5: permiso → (mesero, capitán), los valores con que nace un restaurante. El dueño puede
# todo y no tiene filas (AC-36.6). La migración 0004 y `tr_restaurante_siembra` siembran estos
# valores. Fijos en la v1 (AC-36.7), salvo `liberar_con_cargos` del capitán, que el dueño enciende o
# apaga en su panel (AC-36.8, `app/services/permisos.py`).
PERMISOS_POR_ROL: dict[str, tuple[bool, bool]] = {
    "cerrar_cuenta_comensal": (True, True),
    "cerrar_cuentas_mesa": (True, True),
    "validar_pago": (True, True),
    "mesa_limpia": (True, True),
    "reabrir": (True, True),
    "cancelar_item": (True, True),
    "pasar_cuenta": (True, True),
    "quitar_comensal": (True, True),
    "resolver_solicitud": (True, True),
    "cambiar_entrada": (False, True),
    "liberar_con_cargos": (False, False),
    "regenerar_codigo": (False, False),
    "marcar_agotado": (True, True),
    # Opción del capitán (ADR-013 punto 3, 01_Alcance §2), en la tabla desde `0005` (T-3.13).
    "ver_resumen_turno": (False, True),
    # v1.1 (costuras de la Spec 001 §7): sembrados, sin uso en la v1.
    "editar_orden": (True, True),
    "cambiar_permisos_meseros": (False, False),
}
TIPOS_EVENTO = (
    "scan",
    "menu_view",
    "dish_view",
    "search",
    "filter",
    "item_add",
    "item_remove",
    "order_confirm",
    "order_unconfirm",
    "session_ready",
    "waiter_call",
    "staff_attend",
    "staff_serve",
    "dish_sold_out",
)
# Familia del navegador (T-2.3, ADR-022 punto 2): la lista cerrada que guarda la visita, nunca el
# *user agent* (`analitica.familia_user_agent` la elige).
FAMILIAS_NAVEGADOR = (
    "bot",
    "samsung",
    "ios-safari",
    "ios-chrome",
    "ios-firefox",
    "ios-otro",
    "android-chrome",
    "android-firefox",
    "android-edge",
    "android-otro",
    "edge",
    "firefox",
    "chrome",
    "safari",
    "otro",
)


def _lista_sql(valores: tuple[str, ...]) -> str:
    return ", ".join(f"'{v}'" for v in valores)


# ---------------------------------------------------------------------------
# Columnas repetidas
# ---------------------------------------------------------------------------


def _id_uuid() -> Mapped[uuid.UUID]:
    return mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
        server_default=text("gen_random_uuid()"),
    )


def _fk_uuid(destino: str, *, ondelete: str, nullable: bool = False) -> Mapped[Any]:
    return mapped_column(
        UUID(as_uuid=True), ForeignKey(destino, ondelete=ondelete), nullable=nullable
    )


def _uuid_nulo() -> Mapped[Any]:
    """Columna UUID nula cuya llave foránea es compuesta (en `__table_args__`)."""
    return mapped_column(UUID(as_uuid=True), nullable=True)


def _fk_compuesta(
    columna: str, padre: str, *, ondelete: str, clave: str = "restaurante_id"
) -> ForeignKeyConstraint:
    """INV-10: `(columna, clave) → padre(id, clave)`, con `clave` = `restaurante_id` o, para el
    miembro, `sesion_id`.

    El nombre es el de la FK simple que sustituye (`fk_<tabla>_<columna>`, por convención).
    `SET NULL` lleva la lista de columnas de PostgreSQL 15+ para no anular la clave compartida.
    """
    accion: str | None = f"SET NULL ({columna})" if ondelete == "SET NULL" else ondelete
    if accion == "NO ACTION":
        accion = None  # sin cláusula: así lo refleja PostgreSQL
    return ForeignKeyConstraint(
        [columna, clave], [f"{padre}.id", f"{padre}.{clave}"], ondelete=accion
    )


def _unico_con(clave: str = "restaurante_id") -> UniqueConstraint:
    """`UNIQUE (id, clave)`: destino de las FK compuestas de INV-10."""
    return UniqueConstraint("id", clave)


def _marca_tiempo(*, nullable: bool = False, al_actualizar: bool = False) -> Mapped[Any]:
    if nullable:
        return mapped_column(DateTime(timezone=True), nullable=True)
    return mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now() if al_actualizar else None,
    )


# ---------------------------------------------------------------------------
# Catálogo
# ---------------------------------------------------------------------------


class Restaurante(Base):
    __tablename__ = "restaurante"

    id: Mapped[uuid.UUID] = _id_uuid()
    nombre: Mapped[str] = mapped_column(String(200), nullable=False)
    slug: Mapped[str] = mapped_column(String(100), nullable=False, unique=True)
    direccion: Mapped[str | None] = mapped_column(Text)
    telefono: Mapped[str | None] = mapped_column(String(20))
    email: Mapped[str | None] = mapped_column(String(200))
    logo_url: Mapped[str | None] = mapped_column(String(500))
    tema: Mapped[str] = mapped_column(
        String(20), nullable=False, default="vino", server_default="vino"
    )
    plan: Mapped[str] = mapped_column(
        String(20), nullable=False, default="gratis", server_default="gratis"
    )
    # Horario (US-38, 0004): `{}` = sin horario (se admite siempre, AC-38.4); si no, la forma
    # de `app.schemas.horario.Horario` (tramos por día y versión).
    horarios: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default=text("'{}'::jsonb")
    )
    zona_horaria: Mapped[str] = mapped_column(
        String(64),
        nullable=False,
        default="America/Mexico_City",
        server_default="America/Mexico_City",
    )
    # Sin uso desde T-4.26 (Spec 004, A15): fuera de horario vale la llave y escanear no mete a
    # nadie. La columna se queda (migraciones sólo de expansión); ni la API ni el panel la tocan.
    fuera_de_horario: Mapped[str] = mapped_column(
        String(20), nullable=False, default="pedir_aprobacion", server_default="pedir_aprobacion"
    )
    # Cómo se entra a una mesa (T-4.22, AC-42.13, AC-42.14, `0012`).
    variante_entrada: Mapped[str] = mapped_column(
        String(10), nullable=False, default="segura", server_default="segura"
    )
    # Qué correo está comprobado y, si se comprobó solo, con qué cuenta (T-4.58, `0019`). Sólo lo leen
    # y lo escriben las reglas de `app.services.correo_comprobado`. `RESTRICT`: con `SET NULL`, uno que
    # se comprobó solo pasaría por confirmado con el botón.
    correo_comprobado_huella: Mapped[str | None] = mapped_column(String(64))
    correo_comprobado_usuario_id: Mapped[uuid.UUID | None] = _fk_uuid(
        "usuario.id", ondelete="RESTRICT", nullable=True
    )
    activo: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("true")
    )
    creado_en: Mapped[datetime] = _marca_tiempo()
    actualizado_en: Mapped[datetime] = _marca_tiempo(al_actualizar=True)

    categorias: Mapped[list[CategoriaMenu]] = relationship(back_populates="restaurante")
    platillos: Mapped[list[Platillo]] = relationship(back_populates="restaurante")
    mesas: Mapped[list[Mesa]] = relationship(back_populates="restaurante")
    personal: Mapped[list[PersonalRestaurante]] = relationship(back_populates="restaurante")
    operadores: Mapped[list[OperadorRestaurante]] = relationship(back_populates="restaurante")
    importaciones: Mapped[list[ImportacionMenu]] = relationship(back_populates="restaurante")

    __table_args__ = (
        CheckConstraint(
            "tema IN ('vino', 'verde', 'azul', 'ocre', 'cafe')", name="ck_restaurante_tema"
        ),
        CheckConstraint("plan IN ('gratis', 'pro', 'enterprise')", name="ck_restaurante_plan"),
        CheckConstraint("slug <> ''", name="ck_restaurante_slug"),
        CheckConstraint("length(btrim(zona_horaria)) > 0", name="ck_restaurante_zona_horaria"),
        CheckConstraint(
            f"fuera_de_horario IN ({_lista_sql(FUERA_DE_HORARIO)})",
            name="ck_restaurante_fuera_de_horario",
        ),
        CheckConstraint(
            f"variante_entrada IN ({_lista_sql(VARIANTES_ENTRADA)})",
            name="ck_restaurante_variante_entrada",
        ),
        CheckConstraint(
            "correo_comprobado_usuario_id IS NULL OR correo_comprobado_huella IS NOT NULL",
            name="ck_restaurante_correo_comprobado",
        ),
        Index("idx_restaurante_correo_comprobado_usuario", "correo_comprobado_usuario_id"),
        CheckConstraint("jsonb_typeof(horarios) = 'object'", name="ck_restaurante_horarios_objeto"),
        Index("idx_restaurante_activo", "activo", postgresql_where=text("activo")),
    )


class CategoriaMenu(Base):
    __tablename__ = "categoria_menu"

    id: Mapped[uuid.UUID] = _id_uuid()
    restaurante_id: Mapped[uuid.UUID] = _fk_uuid("restaurante.id", ondelete="CASCADE")
    nombre: Mapped[str] = mapped_column(String(100), nullable=False)
    orden: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    activa: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("true")
    )

    restaurante: Mapped[Restaurante] = relationship(back_populates="categorias")
    platillos: Mapped[list[Platillo]] = relationship(
        back_populates="categoria",
        primaryjoin="CategoriaMenu.id == foreign(Platillo.categoria_id)",
    )

    __table_args__ = (
        _unico_con(),
        # Regla dura 9: la baja es lógica, así que el nombre sólo es único entre las activas.
        Index(
            "uq_categoria_activa_por_nombre",
            "restaurante_id",
            text("lower(btrim(nombre))"),
            unique=True,
            postgresql_where=text("activa"),
        ),
        Index("idx_categoria_restaurante", "restaurante_id"),
    )


# Lo que queda en `pin_hash` al quitar los datos de alguien (T-4.108): pasa el CHECK de INV-7 y no es un
# hash de nada. Ningún PIN lo produce, así que además dice, sin que nadie lo pueda escribir desde el
# panel, que esa fila ya no es de nadie.
SIN_PIN = "$argon2id$sin-pin"


class PersonalRestaurante(Base):
    """Mesero o capitán; entra con PIN. El PIN nunca se guarda en claro (regla dura 11)."""

    __tablename__ = "personal_restaurante"

    id: Mapped[uuid.UUID] = _id_uuid()
    restaurante_id: Mapped[uuid.UUID] = _fk_uuid("restaurante.id", ondelete="CASCADE")
    nombre: Mapped[str] = mapped_column(String(60), nullable=False)
    rol: Mapped[RolPersonal] = mapped_column(
        _enum_pg(RolPersonal, "rol_personal"),
        nullable=False,
        default=RolPersonal.mesero,
        server_default=RolPersonal.mesero.value,
    )
    pin_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    activo: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("true")
    )
    intentos_fallidos: Mapped[int] = mapped_column(
        SmallInteger, nullable=False, default=0, server_default="0"
    )
    bloqueado_hasta: Mapped[datetime | None] = _marca_tiempo(nullable=True)
    ultimo_acceso_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)
    # Sello de revocación (AC-26.3, 0003): la cookie del personal vale sólo si se emitió
    # en o después de esta marca. Se adelanta al desactivar, cambiar el PIN o el rol.
    sesiones_desde: Mapped[datetime] = _marca_tiempo()
    creado_en: Mapped[datetime] = _marca_tiempo()
    actualizado_en: Mapped[datetime] = _marca_tiempo(al_actualizar=True)

    restaurante: Mapped[Restaurante] = relationship(back_populates="personal")

    @property
    def datos_quitados(self) -> bool:
        """La fila firma lo que hizo alguien que pidió que se quitara su nombre: no la usa nadie más."""
        return self.pin_hash == SIN_PIN

    __table_args__ = (
        _unico_con(),
        CheckConstraint("length(btrim(nombre)) > 0", name="ck_personal_nombre"),
        CheckConstraint("intentos_fallidos >= 0", name="ck_personal_intentos"),
        # INV-7 verificable en la base: sólo entra un hash Argon2id, nunca el PIN.
        CheckConstraint("pin_hash LIKE '$argon2id$%'", name="ck_personal_pin_hash"),
        # Regla dura 9: se puede recontratar a "Ana" después de darla de baja.
        Index(
            "uq_personal_activo_por_nombre",
            "restaurante_id",
            text("lower(btrim(nombre))"),
            unique=True,
            postgresql_where=text("activo"),
        ),
        Index("idx_personal_restaurante", "restaurante_id"),
    )


class Platillo(Base):
    __tablename__ = "platillo"

    id: Mapped[uuid.UUID] = _id_uuid()
    restaurante_id: Mapped[uuid.UUID] = _fk_uuid("restaurante.id", ondelete="CASCADE")
    categoria_id: Mapped[uuid.UUID | None] = _uuid_nulo()
    nombre: Mapped[str] = mapped_column(String(200), nullable=False)
    descripcion: Mapped[str | None] = mapped_column(Text)
    # «¿Qué lleva?», con las palabras del dueño (`0025`, Spec 009). Nulo es «no lo dijo»: nunca vacío.
    que_lleva: Mapped[str | None] = mapped_column(Text)
    precio: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False)
    # Imagen: foto (recomendada) → ilustración por categoría → generada (v1.1). ADR-011.
    foto_url: Mapped[str | None] = mapped_column(String(500))
    foto_thumb_url: Mapped[str | None] = mapped_column(String(500))
    foto_detalle_url: Mapped[str | None] = mapped_column(String(500))
    foto_original_url: Mapped[str | None] = mapped_column(String(500))
    imagen_tipo: Mapped[TipoImagen] = mapped_column(
        _enum_pg(TipoImagen, "imagen_tipo"),
        nullable=False,
        default=TipoImagen.ilustracion_categoria,
        server_default=TipoImagen.ilustracion_categoria.value,
    )
    ilustracion_clave: Mapped[str | None] = mapped_column(String(40))
    alergenos: Mapped[list[str]] = mapped_column(
        JSONB, nullable=False, default=list, server_default=text("'[]'::jsonb")
    )
    etiquetas: Mapped[list[str]] = mapped_column(
        JSONB, nullable=False, default=list, server_default=text("'[]'::jsonb")
    )
    # Lo que el dueño contestó «No lo lleva», con el trozo de texto por el que se le preguntó (`0024`,
    # Spec 009): `[{"alergeno": "huevo", "trozo": "mayonesa"}]`. Sólo del panel: nunca sale en `/p`.
    no_lo_lleva: Mapped[list[dict[str, str]]] = mapped_column(
        JSONB, nullable=False, default=list, server_default=text("'[]'::jsonb")
    )
    calorias: Mapped[int | None] = mapped_column(Integer)
    nivel_picante: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )
    destacado: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    orden: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    # Disponibilidad en vivo (la marca el personal); distinta de `activo` (lo decide el operador).
    disponible: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("true")
    )
    no_disponible_desde: Mapped[datetime | None] = _marca_tiempo(nullable=True)
    no_disponible_por: Mapped[uuid.UUID | None] = _uuid_nulo()
    activo: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("true")
    )
    creado_en: Mapped[datetime] = _marca_tiempo()
    actualizado_en: Mapped[datetime] = _marca_tiempo(al_actualizar=True)

    restaurante: Mapped[Restaurante] = relationship(back_populates="platillos")
    categoria: Mapped[CategoriaMenu | None] = relationship(
        back_populates="platillos",
        primaryjoin="foreign(Platillo.categoria_id) == CategoriaMenu.id",
    )

    __table_args__ = (
        _unico_con(),
        _fk_compuesta("categoria_id", "categoria_menu", ondelete="SET NULL"),
        _fk_compuesta("no_disponible_por", "personal_restaurante", ondelete="SET NULL"),
        CheckConstraint("precio >= 0", name="ck_platillo_precio"),
        CheckConstraint("nivel_picante BETWEEN 0 AND 5", name="ck_platillo_nivel_picante"),
        CheckConstraint("jsonb_typeof(alergenos) = 'array'", name="ck_platillo_alergenos_lista"),
        CheckConstraint("jsonb_typeof(etiquetas) = 'array'", name="ck_platillo_etiquetas_lista"),
        CheckConstraint(
            "jsonb_typeof(no_lo_lleva) = 'array'", name="ck_platillo_no_lo_lleva_lista"
        ),
        CheckConstraint(
            r"char_length(que_lleva) <= 300 AND que_lleva ~ '\S'", name="ck_platillo_que_lleva"
        ),
        Index("idx_platillo_restaurante", "restaurante_id"),
        Index("idx_platillo_no_disponible_por", "no_disponible_por"),
        Index("idx_platillo_categoria_orden", "categoria_id", "orden"),
        Index("idx_platillo_activo", "restaurante_id", "activo", postgresql_where=text("activo")),
        Index("idx_platillo_alergenos", "alergenos", postgresql_using="gin"),
        Index("idx_platillo_etiquetas", "etiquetas", postgresql_using="gin"),
    )


class FotoPorBorrar(Base):
    """Un archivo de R2 que un platillo o un logo dejó de nombrar, o que una subida está por guardar
    (T-4.44, `0016`, 03 §2.8). Lista de trabajo de `app.services.fotos_sin_uso`: la fila no decide el
    borrado (lo deciden quién lo usa y la fecha del archivo) y se va cuando el archivo ya no está."""

    __tablename__ = "foto_por_borrar"

    bucket: Mapped[str] = mapped_column(String(10), primary_key=True)
    clave: Mapped[str] = mapped_column(String(500), primary_key=True)
    restaurante_id: Mapped[uuid.UUID] = _fk_uuid("restaurante.id", ondelete="CASCADE")
    desde: Mapped[datetime] = _marca_tiempo()  # cuándo dejó de usarse
    # Apartado por el trabajo antes de pedirle el borrado a R2: nadie vuelve a usar esta clave.
    borrando_desde: Mapped[datetime | None] = _marca_tiempo(nullable=True)

    __table_args__ = (
        CheckConstraint("bucket IN ('publico', 'privado')", name="ck_foto_por_borrar_bucket"),
        # Nunca un respaldo ni un PDF del bucket privado, ni la foto de otro restaurante, ni una clave
        # que el almacén rechazaría (`..`, un nombre vacío).
        CheckConstraint(
            "starts_with(clave, CASE bucket WHEN 'publico' THEN 'platillos/' ELSE 'originales/' END "
            "|| CAST(restaurante_id AS text) || '/') "
            "AND clave ~ '^[a-z0-9][a-z0-9._-]*(/[a-z0-9][a-z0-9._-]*)+$' AND clave !~ '[.][.]'",
            name="ck_foto_por_borrar_clave",
        ),
        Index("idx_foto_por_borrar_desde", "desde"),
        Index("idx_foto_por_borrar_restaurante", "restaurante_id"),
    )


class BajaRestaurante(Base):
    """Una vez que un dueño apagó su restaurante (T-4.47, `0018`, ADR-024, 03 §2.9). Viva mientras no
    tenga `deshecha_en`. Lo que apaga es `Restaurante.activo`; esta fila dice que fue su dueño y no
    Carta, y por eso sólo con ella se vuelve a abrir desde el panel. No guarda quién la pidió.

    `restaurante_id` va sin llave foránea a propósito: la constancia sobrevive al restaurante."""

    __tablename__ = "baja_restaurante"

    id: Mapped[uuid.UUID] = _id_uuid()
    restaurante_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    pedida_en: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.clock_timestamp()
    )
    deshecha_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)

    __table_args__ = (
        CheckConstraint(
            "deshecha_en IS NULL OR deshecha_en >= pedida_en", name="ck_baja_restaurante_deshecha"
        ),
        # Una sola baja viva por restaurante, y por aquí se busca.
        Index(
            "uq_baja_restaurante_viva",
            "restaurante_id",
            unique=True,
            postgresql_where=text("deshecha_en IS NULL"),
        ),
    )


class AceptacionTerminos(Base):
    """Que una persona aceptó una versión de los términos para un restaurante suyo (T-4.116, `0032`,
    ADR-027 §6, 03 §2.13). Es la prueba de un contrato: la hora la pone la base aunque se mande otra,
    ninguna fila se cambia y ninguna se borra. No guarda quién es la persona, sólo su cuenta."""

    __tablename__ = "aceptacion_terminos"

    restaurante_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("restaurante.id", ondelete="RESTRICT"), primary_key=True
    )
    usuario_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("usuario.id", ondelete="RESTRICT"), primary_key=True
    )
    version: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=False)
    huella: Mapped[str] = mapped_column(String(64), nullable=False)  # SHA-256 del texto enseñado
    aceptada_en: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.clock_timestamp()
    )

    __table_args__ = (
        CheckConstraint("version >= 1", name="ck_aceptacion_terminos_version"),
        CheckConstraint("huella ~ '^[0-9a-f]{64}$'", name="ck_aceptacion_terminos_huella"),
        Index("idx_aceptacion_terminos_usuario", "usuario_id"),
    )


class ComprobacionCorreo(Base):
    """Un correo que Carta manda a la dirección de un restaurante para comprobarla (T-4.58, `0019`,
    ADR-025 §7, 03 §2.10). Nunca guarda la dirección, sólo sus huellas. De aquí salen los topes, qué
    enlace sirve y a quién ya no se le escribe. Se purga (03 §7)."""

    __tablename__ = "comprobacion_correo"

    id: Mapped[uuid.UUID] = _id_uuid()
    restaurante_id: Mapped[uuid.UUID] = _fk_uuid("restaurante.id", ondelete="CASCADE")
    usuario_id: Mapped[uuid.UUID | None] = _fk_uuid(
        "usuario.id", ondelete="SET NULL", nullable=True
    )
    motivo: Mapped[str] = mapped_column(String(20), nullable=False)
    huella: Mapped[str] = mapped_column(String(64), nullable=False)  # comprueba y quita
    huella_buzon: Mapped[str] = mapped_column(String(64), nullable=False)  # cuenta
    pedida_en: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.clock_timestamp()
    )
    # Cuándo lo aceptó Resend. Nulo: está saliendo, o no se sabe si salió.
    salio_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)
    rechazada_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)

    __table_args__ = (
        CheckConstraint(
            f"motivo IN ({_lista_sql(MOTIVOS_COMPROBACION)})", name="ck_comprobacion_correo_motivo"
        ),
        Index("idx_comprobacion_correo_restaurante", "restaurante_id"),
        Index("idx_comprobacion_correo_usuario", "usuario_id"),
    )


class SuscripcionAviso(Base):
    """Un teléfono que recibe los avisos de **una persona**, o que espera conectarse (T-4.59, `0021`,
    ADR-025 §4, 03 §2.11). `destino`, `p256dh` y `auth` son secretos: con ellos se le escribe a ese
    teléfono. No salen de `app.services.telefonos_dueno`, y para buscar o comparar está `destino_huella`."""

    __tablename__ = "suscripcion_aviso"

    id: Mapped[uuid.UUID] = _id_uuid()
    # Nula mientras espera su código: a un teléfono sin persona no se le envía nada.
    usuario_id: Mapped[uuid.UUID | None] = _fk_uuid("usuario.id", ondelete="CASCADE", nullable=True)
    clase: Mapped[str] = mapped_column(String(10), nullable=False)
    destino: Mapped[str] = mapped_column(String(1024), nullable=False)
    destino_huella: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    p256dh: Mapped[str] = mapped_column(String(87), nullable=False)
    auth: Mapped[str] = mapped_column(String(22), nullable=False)
    # La de la llave de Carta con la que se suscribió: con otra, el servicio la rechaza.
    llave_huella: Mapped[str] = mapped_column(String(64), nullable=False)
    creada_en: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.clock_timestamp()
    )
    vence_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)  # sólo sin conectar
    codigo_huella: Mapped[str | None] = mapped_column(String(64), unique=True)
    red_huella: Mapped[str | None] = mapped_column(String(64))
    bloque_huella: Mapped[str | None] = mapped_column(String(64))  # el /48 de una IPv6
    numero_huella: Mapped[str | None] = mapped_column(String(64))
    numero_intentos: Mapped[int] = mapped_column(
        SmallInteger, nullable=False, default=0, server_default="0"
    )
    conectada_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)
    confirmada_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)  # su último acuse

    __table_args__ = (
        CheckConstraint(
            f"clase IN ({_lista_sql(CLASES_DE_TELEFONO)})", name="ck_suscripcion_aviso_clase"
        ),
        *(
            CheckConstraint(
                f"{columna} IS NULL OR {columna} ~ '^[0-9a-f]{{64}}$'",
                name=f"ck_suscripcion_aviso_{columna}",
            )
            for columna in (
                "destino_huella",
                "llave_huella",
                "codigo_huella",
                "numero_huella",
                "red_huella",
                "bloque_huella",
            )
        ),
        CheckConstraint(
            "(usuario_id IS NULL) = (codigo_huella IS NOT NULL) "
            "AND (conectada_en IS NULL) = (vence_en IS NOT NULL) "
            "AND (conectada_en IS NULL OR usuario_id IS NOT NULL) "
            "AND (numero_huella IS NULL OR (usuario_id IS NOT NULL AND conectada_en IS NULL))",
            name="ck_suscripcion_aviso_pasos",
        ),
        CheckConstraint(
            "numero_intentos BETWEEN 0 AND 3", name="ck_suscripcion_aviso_numero_intentos"
        ),
        Index("idx_suscripcion_aviso_usuario", "usuario_id"),
        Index(
            "idx_suscripcion_aviso_purga",
            "vence_en",
            postgresql_where=text("vence_en IS NOT NULL"),
        ),
    )


class IntentoAviso(Base):
    """Un código que alguien escribió, una prueba que mandó o un cambio de correo que se avisó (T-4.59,
    `0021`): de aquí salen los topes por persona; el del correo, por persona y restaurante. Se purga al día
    (03 §7)."""

    __tablename__ = "intento_aviso"

    id: Mapped[uuid.UUID] = _id_uuid()
    usuario_id: Mapped[uuid.UUID] = _fk_uuid("usuario.id", ondelete="CASCADE")
    motivo: Mapped[str] = mapped_column(String(10), nullable=False)
    # De cuál cambió el correo.
    restaurante_id: Mapped[uuid.UUID | None] = _fk_uuid(
        "restaurante.id", ondelete="CASCADE", nullable=True
    )
    en: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.clock_timestamp()
    )

    __table_args__ = (
        CheckConstraint(
            f"motivo IN ({_lista_sql(MOTIVOS_INTENTO_AVISO)})", name="ck_intento_aviso_motivo"
        ),
        CheckConstraint(
            "(motivo = 'correo') = (restaurante_id IS NOT NULL)",
            name="ck_intento_aviso_restaurante",
        ),
        Index("idx_intento_aviso_usuario", "usuario_id", "en"),
        Index("idx_intento_aviso_restaurante", "restaurante_id"),
    )


# ---------------------------------------------------------------------------
# Mesa y sesión
# ---------------------------------------------------------------------------


class Mesa(Base):
    __tablename__ = "mesa"

    id: Mapped[uuid.UUID] = _id_uuid()
    restaurante_id: Mapped[uuid.UUID] = _fk_uuid("restaurante.id", ondelete="CASCADE")
    numero: Mapped[int] = mapped_column(Integer, nullable=False)
    # Código del QR: ≥ 22 caracteres (≥ 128 bits de entropía), revocable.
    codigo_publico: Mapped[str] = mapped_column(String(100), nullable=False, unique=True)
    codigo_revocado_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)
    nfc_id: Mapped[str | None] = mapped_column(String(100))
    capacidad: Mapped[int] = mapped_column(Integer, nullable=False, default=4, server_default="4")
    activa: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("true")
    )
    # «No había nadie» al liberar (AC-42.20, `0012`): la marca con quién y cuándo, hasta que el
    # dueño la regresa. La escribe T-4.23; la lee la ventana de la variante cómoda (AC-42.13).
    marcada_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)
    marcada_por_personal_id: Mapped[uuid.UUID | None] = _uuid_nulo()
    marcada_por_usuario_id: Mapped[uuid.UUID | None] = _fk_uuid(
        "usuario.id", ondelete="SET NULL", nullable=True
    )

    restaurante: Mapped[Restaurante] = relationship(back_populates="mesas")
    sesiones: Mapped[list[SesionGrupal]] = relationship(
        back_populates="mesa", primaryjoin="Mesa.id == foreign(SesionGrupal.mesa_id)"
    )

    __table_args__ = (
        _unico_con(),
        CheckConstraint("length(codigo_publico) >= 22", name="ck_codigo_largo"),
        CheckConstraint("capacidad > 0", name="ck_mesa_capacidad"),
        _fk_compuesta("marcada_por_personal_id", "personal_restaurante", ondelete="SET NULL"),
        CheckConstraint(
            "num_nonnulls(marcada_por_personal_id, marcada_por_usuario_id) <= 1 "
            "AND (marcada_en IS NOT NULL "
            "OR num_nonnulls(marcada_por_personal_id, marcada_por_usuario_id) = 0)",
            name="ck_mesa_marcada",
        ),
        Index("idx_mesa_marcada_por_personal", "marcada_por_personal_id"),
        Index("idx_mesa_marcada_por_usuario", "marcada_por_usuario_id"),
        # Regla dura 9: el número sólo es único entre las mesas activas.
        Index(
            "uq_mesa_activa_por_numero",
            "restaurante_id",
            "numero",
            unique=True,
            postgresql_where=text("activa"),
        ),
        Index("idx_mesa_restaurante", "restaurante_id"),
    )


class Usuario(Base):
    """Cuenta de operador (Firebase). En la v1 el comensal no tiene cuenta."""

    __tablename__ = "usuario"

    id: Mapped[uuid.UUID] = _id_uuid()
    firebase_uid: Mapped[str] = mapped_column(String(128), nullable=False, unique=True)
    provider: Mapped[str] = mapped_column(String(20), nullable=False)
    nombre_display: Mapped[str | None] = mapped_column(String(100))
    plan: Mapped[str] = mapped_column(
        String(20), nullable=False, default="gratis", server_default="gratis"
    )
    creado_en: Mapped[datetime] = _marca_tiempo()
    ultimo_login: Mapped[datetime] = _marca_tiempo()

    operaciones: Mapped[list[OperadorRestaurante]] = relationship(back_populates="usuario")

    __table_args__ = (
        CheckConstraint("provider IN ('google', 'email_link')", name="ck_usuario_provider"),
        CheckConstraint("plan IN ('gratis', 'premium')", name="ck_usuario_plan"),
    )


class SesionGrupal(Base):
    __tablename__ = "sesion_grupal"

    id: Mapped[uuid.UUID] = _id_uuid()
    mesa_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    restaurante_id: Mapped[uuid.UUID] = _fk_uuid("restaurante.id", ondelete="CASCADE")
    estado: Mapped[str] = mapped_column(
        String(20), nullable=False, default="activa", server_default="activa"
    )
    inicio: Mapped[datetime] = _marca_tiempo()
    fin: Mapped[datetime | None] = _marca_tiempo(nullable=True)
    ultima_actividad_en: Mapped[datetime] = _marca_tiempo()
    # Última acción de comensales o personal (T-3.12, `0006`): la copia de `ultima_actividad_en`
    # la hace `tr_sesion_grupal_ultima_accion`, salvo al reanudar `entrar`. El ORM no la escribe
    # ni la relee tras un UPDATE: se lee con una consulta (`sesion.ultimas_acciones`).
    ultima_accion_en: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )
    cerrada_por_personal_id: Mapped[uuid.UUID | None] = _uuid_nulo()
    # Ciclo de la mesa (Spec 001, 0004). La historia de cada paso vive en `marca_ciclo`.
    entrada_cerrada: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    liberada_sin_pago: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    cuenta_cerrada_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)
    pagada_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)
    cerrada_por_usuario_id: Mapped[uuid.UUID | None] = _fk_uuid(
        "usuario.id", ondelete="SET NULL", nullable=True
    )

    mesa: Mapped[Mesa] = relationship(
        back_populates="sesiones", primaryjoin="foreign(SesionGrupal.mesa_id) == Mesa.id"
    )
    miembros: Mapped[list[MiembroSesion]] = relationship(back_populates="sesion")
    ordenes: Mapped[list[OrdenPersonal]] = relationship(back_populates="sesion")
    comandas: Mapped[list[Comanda]] = relationship(
        back_populates="sesion", primaryjoin="SesionGrupal.id == foreign(Comanda.sesion_id)"
    )

    __table_args__ = (
        _unico_con(),
        # La llave de la mesa (T-4.22, S4): `llave_mesa` ata su sesión a su mesa.
        UniqueConstraint("id", "mesa_id"),
        _fk_compuesta("mesa_id", "mesa", ondelete="CASCADE"),
        _fk_compuesta("cerrada_por_personal_id", "personal_restaurante", ondelete="SET NULL"),
        CheckConstraint(
            f"estado IN ({_lista_sql(ESTADOS_SESION)})", name="ck_sesion_grupal_estado"
        ),
        Index("idx_sesion_mesa", "mesa_id"),
        Index("idx_sesion_restaurante", "restaurante_id"),
        CheckConstraint(
            "NOT liberada_sin_pago OR estado = 'cerrada'", name="ck_sesion_grupal_liberada"
        ),
        CheckConstraint(
            "(estado <> 'cuenta_cerrada' OR cuenta_cerrada_en IS NOT NULL) "
            "AND (estado <> 'pagada' OR pagada_en IS NOT NULL)",
            name="ck_sesion_grupal_marcas_ciclo",
        ),
        Index("idx_sesion_cerrada_por", "cerrada_por_personal_id"),
        Index("idx_sesion_cerrada_por_usuario", "cerrada_por_usuario_id"),
        # INV-1: una sesión viva por mesa (con el ciclo, también «cuenta cerrada» y «pagada»).
        Index(
            "uq_sesion_viva_por_mesa",
            "mesa_id",
            unique=True,
            postgresql_where=text(f"estado IN ({_lista_sql(ESTADOS_SESION_VIVA)})"),
        ),
    )


class MiembroSesion(Base):
    """Comensal anónimo dentro de una sesión. `usuario_id` siempre nulo en la v1."""

    __tablename__ = "miembro_sesion"

    id: Mapped[uuid.UUID] = _id_uuid()
    sesion_id: Mapped[uuid.UUID] = _fk_uuid("sesion_grupal.id", ondelete="CASCADE")
    usuario_id: Mapped[uuid.UUID | None] = _fk_uuid(
        "usuario.id", ondelete="SET NULL", nullable=True
    )
    rol: Mapped[str] = mapped_column(
        String(20), nullable=False, default="miembro", server_default="miembro"
    )
    estado: Mapped[str] = mapped_column(
        String(20), nullable=False, default="activo", server_default="activo"
    )
    alias: Mapped[str | None] = mapped_column(String(24))
    color_avatar: Mapped[str | None] = mapped_column(String(7))
    unido_en: Mapped[datetime] = _marca_tiempo()
    # Cuenta del comensal (Spec 001 US-29, US-37; 0004). La propina es un dato declarado en
    # centavos, nunca dinero recibido (AC-37.9); se anota a quien valida el pago (AC-37.7).
    propina_centavos: Mapped[int | None] = mapped_column(Integer)
    cuenta_cerrada_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)
    cuenta_cerrada_por_personal_id: Mapped[uuid.UUID | None] = _fk_uuid(
        "personal_restaurante.id", ondelete="SET NULL", nullable=True
    )
    cuenta_cerrada_por_usuario_id: Mapped[uuid.UUID | None] = _fk_uuid(
        "usuario.id", ondelete="SET NULL", nullable=True
    )
    aviso_pagado_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)
    pago_validado_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)
    pago_validado_por_personal_id: Mapped[uuid.UUID | None] = _fk_uuid(
        "personal_restaurante.id", ondelete="SET NULL", nullable=True
    )
    pago_validado_por_usuario_id: Mapped[uuid.UUID | None] = _fk_uuid(
        "usuario.id", ondelete="SET NULL", nullable=True
    )
    retirado_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)
    # La llave de la mesa (T-4.22, `0012`): por qué vía se unió (AC-42.23) y, sólo de quien
    # abrió la mesa, los minutos que su teléfono dice que miró el menú (AC-42.24).
    via_entrada: Mapped[str | None] = mapped_column(String(10))
    minutos_menu: Mapped[int | None] = mapped_column(SmallInteger)

    sesion: Mapped[SesionGrupal] = relationship(back_populates="miembros")
    ordenes: Mapped[list[OrdenPersonal]] = relationship(
        back_populates="miembro",
        primaryjoin="MiembroSesion.id == foreign(OrdenPersonal.miembro_id)",
    )

    __table_args__ = (
        _unico_con("sesion_id"),
        CheckConstraint("rol IN ('host', 'miembro')", name="ck_miembro_sesion_rol"),
        CheckConstraint(
            f"estado IN ({_lista_sql(ESTADOS_MIEMBRO)})", name="ck_miembro_sesion_estado"
        ),
        CheckConstraint("propina_centavos >= 0", name="ck_miembro_sesion_propina"),
        CheckConstraint(
            "estado NOT IN ('cuenta_cerrada', 'pagada') OR cuenta_cerrada_en IS NOT NULL",
            name="ck_miembro_sesion_cuenta_cerrada",
        ),
        CheckConstraint(
            "estado <> 'pagada' OR pago_validado_en IS NOT NULL", name="ck_miembro_sesion_pagada"
        ),
        CheckConstraint(
            "estado <> 'retirado' OR retirado_en IS NOT NULL", name="ck_miembro_sesion_retirado"
        ),
        CheckConstraint(
            "num_nonnulls(cuenta_cerrada_por_personal_id, cuenta_cerrada_por_usuario_id) <= 1",
            name="ck_miembro_sesion_cuenta_cerrada_un_autor",
        ),
        CheckConstraint(
            "num_nonnulls(pago_validado_por_personal_id, pago_validado_por_usuario_id) <= 1",
            name="ck_miembro_sesion_pago_validado_un_autor",
        ),
        CheckConstraint(
            "color_avatar IS NULL OR color_avatar ~ '^#[0-9A-Fa-f]{6}$'",
            name="ck_miembro_sesion_color",
        ),
        CheckConstraint(
            f"via_entrada IS NULL OR via_entrada IN ({_lista_sql(VIAS_ENTRADA)})",
            name="ck_miembro_sesion_via_entrada",
        ),
        CheckConstraint(
            "minutos_menu IS NULL OR minutos_menu BETWEEN 0 AND 120",
            name="ck_miembro_sesion_minutos_menu",
        ),
        Index("idx_miembro_sesion", "sesion_id"),
        Index("idx_miembro_usuario", "usuario_id"),
        Index("idx_miembro_cuenta_cerrada_por_personal_id", "cuenta_cerrada_por_personal_id"),
        Index("idx_miembro_cuenta_cerrada_por_usuario_id", "cuenta_cerrada_por_usuario_id"),
        Index("idx_miembro_pago_validado_por_personal_id", "pago_validado_por_personal_id"),
        Index("idx_miembro_pago_validado_por_usuario_id", "pago_validado_por_usuario_id"),
    )


# ---------------------------------------------------------------------------
# Orden y comanda
# ---------------------------------------------------------------------------


class OrdenPersonal(Base):
    __tablename__ = "orden_personal"

    id: Mapped[uuid.UUID] = _id_uuid()
    sesion_id: Mapped[uuid.UUID] = _fk_uuid("sesion_grupal.id", ondelete="CASCADE")
    miembro_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    estado: Mapped[str] = mapped_column(
        String(20), nullable=False, default="armando", server_default="armando"
    )
    total: Mapped[Decimal] = mapped_column(
        Numeric(10, 2), nullable=False, default=0, server_default="0"
    )
    # INV-3: al confirmar, `bloqueada = true` y el trigger rechaza cambios en sus ítems.
    bloqueada: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    creada_en: Mapped[datetime] = _marca_tiempo()
    confirmada_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)

    sesion: Mapped[SesionGrupal] = relationship(back_populates="ordenes")
    miembro: Mapped[MiembroSesion] = relationship(
        back_populates="ordenes",
        primaryjoin="foreign(OrdenPersonal.miembro_id) == MiembroSesion.id",
    )
    items: Mapped[list[ItemOrden]] = relationship(back_populates="orden")

    __table_args__ = (
        _fk_compuesta("miembro_id", "miembro_sesion", ondelete="CASCADE", clave="sesion_id"),
        CheckConstraint(
            f"estado IN ({_lista_sql(ESTADOS_ORDEN)})", name="ck_orden_personal_estado"
        ),
        # INV-3: `bloqueada` sigue al estado; no se puede confirmar sin bloquear.
        CheckConstraint("bloqueada = (estado <> 'armando')", name="ck_orden_bloqueada_coherente"),
        Index("idx_orden_sesion", "sesion_id"),
        Index("idx_orden_miembro", "miembro_id"),
        # INV-2: una orden viva por miembro.
        Index(
            "uq_orden_viva_por_miembro",
            "miembro_id",
            unique=True,
            postgresql_where=text("estado IN ('armando', 'confirmada')"),
        ),
    )


class ItemOrden(Base):
    """Ítem de una orden. El precio se lee de la base al agregar y se congela (regla dura 4)."""

    __tablename__ = "item_orden"

    id: Mapped[uuid.UUID] = _id_uuid()
    orden_id: Mapped[uuid.UUID] = _fk_uuid("orden_personal.id", ondelete="CASCADE")
    platillo_id: Mapped[uuid.UUID] = _fk_uuid("platillo.id", ondelete="RESTRICT")
    cantidad: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    notas: Mapped[str | None] = mapped_column(Text)
    precio_unitario: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False)
    subtotal: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False)
    # Costuras de la Spec 001 §7 (0004): quién lo pidió, de dónde vino y «cancelado por el
    # personal». INV-3 admite dos cambios en un ítem confirmado: ése y vaciar `notas` (ADR-026).
    pedido_por_miembro_id: Mapped[uuid.UUID | None] = _fk_uuid(
        "miembro_sesion.id", ondelete="SET NULL", nullable=True
    )
    origen: Mapped[str] = mapped_column(
        String(12), nullable=False, default="comensal", server_default="comensal"
    )
    estado: Mapped[str] = mapped_column(
        String(20), nullable=False, default="vigente", server_default="vigente"
    )
    cancelado_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)
    cancelado_por_personal_id: Mapped[uuid.UUID | None] = _fk_uuid(
        "personal_restaurante.id", ondelete="SET NULL", nullable=True
    )
    cancelado_por_usuario_id: Mapped[uuid.UUID | None] = _fk_uuid(
        "usuario.id", ondelete="SET NULL", nullable=True
    )
    # Cuándo se agregó (`0030`, T-4.132): la pone la base y ordena toda lista que se enseña
    # (`app/services/como_se_agregaron.py`). Nula en lo de antes.
    agregado_en: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), server_default=func.clock_timestamp()
    )

    orden: Mapped[OrdenPersonal] = relationship(back_populates="items")
    platillo: Mapped[Platillo] = relationship()

    __table_args__ = (
        CheckConstraint("cantidad > 0", name="ck_item_orden_cantidad"),
        CheckConstraint(
            "notas IS NULL OR length(notas) <= 140", name="ck_item_orden_notas"
        ),  # AC-10.1
        CheckConstraint("precio_unitario >= 0", name="ck_item_orden_precio"),
        CheckConstraint("subtotal >= 0", name="ck_item_orden_subtotal"),
        CheckConstraint(f"origen IN ({_lista_sql(ORIGENES_ITEM)})", name="ck_item_orden_origen"),
        CheckConstraint(
            "(estado = 'vigente' AND cancelado_en IS NULL AND cancelado_por_personal_id IS NULL "
            "AND cancelado_por_usuario_id IS NULL) OR (estado = 'cancelado_personal' "
            "AND cancelado_en IS NOT NULL "
            "AND num_nonnulls(cancelado_por_personal_id, cancelado_por_usuario_id) <= 1)",
            name="ck_item_orden_cancelado",
        ),
        Index("idx_item_orden", "orden_id"),
        Index("idx_item_platillo", "platillo_id"),
        Index("idx_item_pedido_por", "pedido_por_miembro_id"),
        Index("idx_item_cancelado_por_personal", "cancelado_por_personal_id"),
        Index("idx_item_cancelado_por_usuario", "cancelado_por_usuario_id"),
        # Sólo los que tienen nota: los recorre el paso que las vacía a los 30 días (T-4.108, `0027`).
        Index("idx_item_con_nota", "orden_id", postgresql_where=text("notas IS NOT NULL")),
    )


class Comanda(Base):
    """Pedido de la mesa enviado al personal: abierta → atendida → servida (o cancelada)."""

    __tablename__ = "comanda"

    id: Mapped[uuid.UUID] = _id_uuid()
    restaurante_id: Mapped[uuid.UUID] = _fk_uuid("restaurante.id", ondelete="CASCADE")
    mesa_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    sesion_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    secuencia: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    estado: Mapped[EstadoComanda] = mapped_column(
        _enum_pg(EstadoComanda, "estado_comanda"),
        nullable=False,
        default=EstadoComanda.abierta,
        server_default=EstadoComanda.abierta.value,
    )
    total_estimado: Mapped[Decimal] = mapped_column(
        Numeric(10, 2), nullable=False, default=0, server_default="0"
    )
    num_comensales: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default="1"
    )
    creada_en: Mapped[datetime] = _marca_tiempo()
    atendida_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)
    servida_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)
    atendida_por_personal_id: Mapped[uuid.UUID | None] = _uuid_nulo()
    # 0011 (T-4.19, AC-13.6): quién atendió desde el panel y quién sirvió (persona o dueño).
    atendida_por_usuario_id: Mapped[uuid.UUID | None] = _fk_uuid(
        "usuario.id", ondelete="SET NULL", nullable=True
    )
    servida_por_personal_id: Mapped[uuid.UUID | None] = _uuid_nulo()
    servida_por_usuario_id: Mapped[uuid.UUID | None] = _fk_uuid(
        "usuario.id", ondelete="SET NULL", nullable=True
    )
    nota_cancelacion: Mapped[str | None] = mapped_column(Text)

    sesion: Mapped[SesionGrupal] = relationship(
        back_populates="comandas", primaryjoin="foreign(Comanda.sesion_id) == SesionGrupal.id"
    )
    ordenes: Mapped[list[OrdenPersonal]] = relationship(secondary="comanda_orden", viewonly=True)

    __table_args__ = (
        _fk_compuesta("sesion_id", "sesion_grupal", ondelete="CASCADE"),
        _fk_compuesta("mesa_id", "mesa", ondelete="CASCADE"),
        _fk_compuesta("atendida_por_personal_id", "personal_restaurante", ondelete="SET NULL"),
        _fk_compuesta("servida_por_personal_id", "personal_restaurante", ondelete="SET NULL"),
        UniqueConstraint("sesion_id", "secuencia"),
        # 0004: destino de `marca_ciclo (comanda_id, sesion_id)` (INV-10).
        _unico_con("sesion_id"),
        # 0033: destino de `aviso_comanda (comanda_id, restaurante_id)` (INV-10).
        _unico_con(),
        # INV-6: el estado terminal exige su marca de tiempo.
        CheckConstraint(
            "(estado = 'abierta' AND atendida_en IS NULL AND servida_en IS NULL) OR "
            "(estado = 'atendida' AND atendida_en IS NOT NULL AND servida_en IS NULL) OR "
            "(estado = 'servida' AND atendida_en IS NOT NULL AND servida_en >= atendida_en) OR "
            "(estado = 'cancelada')",
            name="ck_comanda_terminal",
        ),
        Index("idx_comanda_restaurante", "restaurante_id"),
        Index("idx_comanda_atendida_por", "atendida_por_personal_id"),
        # 0011: una acción, un autor (persona o dueño); el dueño es operador activo del
        # restaurante al escribirse (`tr_comanda_autores`).
        CheckConstraint(
            "num_nonnulls(atendida_por_personal_id, atendida_por_usuario_id) <= 1",
            name="ck_comanda_atendida_un_autor",
        ),
        CheckConstraint(
            "num_nonnulls(servida_por_personal_id, servida_por_usuario_id) <= 1",
            name="ck_comanda_servida_un_autor",
        ),
        Index("idx_comanda_atendida_por_usuario", "atendida_por_usuario_id"),
        Index("idx_comanda_servida_por_personal", "servida_por_personal_id"),
        Index("idx_comanda_servida_por_usuario", "servida_por_usuario_id"),
        Index(
            "idx_comanda_abierta",
            "restaurante_id",
            "creada_en",
            postgresql_where=text("estado IN ('abierta', 'atendida')"),
        ),
        Index("idx_comanda_mesa", "mesa_id", "creada_en"),
    )


class ComandaOrden(Base):
    """Órdenes personales incluidas en una comanda (INV-8: sólo de la misma sesión, trigger)."""

    __tablename__ = "comanda_orden"

    comanda_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("comanda.id", ondelete="CASCADE"), primary_key=True
    )
    orden_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("orden_personal.id", ondelete="CASCADE"), primary_key=True
    )

    # Una orden personal se cobra en una sola comanda (INV-8 ampliada).
    __table_args__ = (UniqueConstraint("orden_id"),)


class LlamadaMesero(Base):
    __tablename__ = "llamada_mesero"

    id: Mapped[uuid.UUID] = _id_uuid()
    restaurante_id: Mapped[uuid.UUID] = _fk_uuid("restaurante.id", ondelete="CASCADE")
    mesa_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    sesion_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    miembro_id: Mapped[uuid.UUID | None] = _uuid_nulo()
    motivo: Mapped[str] = mapped_column(
        String(40), nullable=False, default="atencion", server_default="atencion"
    )
    atendida_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)
    atendida_por_personal_id: Mapped[uuid.UUID | None] = _uuid_nulo()
    creada_en: Mapped[datetime] = _marca_tiempo()

    __table_args__ = (
        _fk_compuesta("sesion_id", "sesion_grupal", ondelete="CASCADE"),
        _fk_compuesta("mesa_id", "mesa", ondelete="CASCADE"),
        _fk_compuesta("miembro_id", "miembro_sesion", ondelete="SET NULL", clave="sesion_id"),
        _fk_compuesta("atendida_por_personal_id", "personal_restaurante", ondelete="SET NULL"),
        Index("idx_llamada_restaurante", "restaurante_id"),
        Index("idx_llamada_mesa", "mesa_id"),
        Index("idx_llamada_sesion", "sesion_id"),
        Index("idx_llamada_miembro", "miembro_id"),
        Index("idx_llamada_atendida_por", "atendida_por_personal_id"),
        Index(
            "idx_llamada_pendiente",
            "restaurante_id",
            "creada_en",
            postgresql_where=text("atendida_en IS NULL"),
        ),
    )


# ---------------------------------------------------------------------------
# Acceso del operador e importación
# ---------------------------------------------------------------------------


class OperadorRestaurante(Base):
    __tablename__ = "operador_restaurante"

    id: Mapped[uuid.UUID] = _id_uuid()
    usuario_id: Mapped[uuid.UUID] = _fk_uuid("usuario.id", ondelete="CASCADE")
    restaurante_id: Mapped[uuid.UUID] = _fk_uuid("restaurante.id", ondelete="CASCADE")
    rol: Mapped[RolOperador] = mapped_column(
        _enum_pg(RolOperador, "rol_operador"),
        nullable=False,
        default=RolOperador.gerente,
        server_default=RolOperador.gerente.value,
    )
    activo: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("true")
    )
    creado_en: Mapped[datetime] = _marca_tiempo()

    usuario: Mapped[Usuario] = relationship(back_populates="operaciones")
    restaurante: Mapped[Restaurante] = relationship(back_populates="operadores")

    __table_args__ = (
        UniqueConstraint("usuario_id", "restaurante_id"),
        Index("idx_operador_usuario", "usuario_id", postgresql_where=text("activo")),
        Index("idx_operador_restaurante", "restaurante_id"),
    )


class ImportacionMenu(Base):
    """PDF convertido en borrador de menú. Nada entra al menú sin confirmación (INV-9)."""

    __tablename__ = "importacion_menu"

    id: Mapped[uuid.UUID] = _id_uuid()
    restaurante_id: Mapped[uuid.UUID] = _fk_uuid("restaurante.id", ondelete="CASCADE")
    solicitado_por: Mapped[uuid.UUID] = _fk_uuid("usuario.id", ondelete="RESTRICT")
    archivo_url: Mapped[str] = mapped_column(String(500), nullable=False)
    archivo_tipo: Mapped[str] = mapped_column(String(40), nullable=False)
    paginas: Mapped[int | None] = mapped_column(SmallInteger)
    estado: Mapped[EstadoImportacion] = mapped_column(
        _enum_pg(EstadoImportacion, "estado_importacion"),
        nullable=False,
        default=EstadoImportacion.pendiente,
        server_default=EstadoImportacion.pendiente.value,
    )
    modelo: Mapped[str | None] = mapped_column(String(60))
    resultado: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    # Lo que el modelo supone que lleva cada platillo, y de qué lectura es (0031, Spec 009). Nunca dentro de
    # `resultado`; se lee con `propuestas_de_la_lectura`. Vacía es nula, no un `null` de JSON.
    propuestas: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True))
    tokens_entrada: Mapped[int | None] = mapped_column(Integer)
    tokens_salida: Mapped[int | None] = mapped_column(Integer)
    intentos: Mapped[int] = mapped_column(
        SmallInteger, nullable=False, default=0, server_default="0"
    )
    error_mensaje: Mapped[str | None] = mapped_column(Text)
    iniciado_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)
    finalizado_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)
    confirmado_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)
    creado_en: Mapped[datetime] = _marca_tiempo()

    restaurante: Mapped[Restaurante] = relationship(back_populates="importaciones")

    __table_args__ = (
        CheckConstraint("intentos BETWEEN 0 AND 3", name="ck_importacion_intentos"),
        # INV-9 en la base: confirmado exige marca de tiempo y borrador.
        CheckConstraint(
            "estado <> 'confirmado' OR (confirmado_en IS NOT NULL AND resultado IS NOT NULL)",
            name="ck_importacion_confirmada",
        ),
        Index("idx_importacion_cola", "creado_en", postgresql_where=text("estado = 'pendiente'")),
        Index("idx_importacion_solicitado_por", "solicitado_por"),
        Index("idx_importacion_restaurante", "restaurante_id", "creado_en"),
    )


# ---------------------------------------------------------------------------
# Soporte y analítica
# ---------------------------------------------------------------------------


class ClaveIdempotencia(Base):
    """Respuesta guardada por `Idempotency-Key` (sustituye a Redis). Se purga a las 24 h."""

    __tablename__ = "clave_idempotencia"

    ambito: Mapped[str] = mapped_column(String(80), primary_key=True)
    clave: Mapped[str] = mapped_column(String(80), primary_key=True)
    estado_http: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    respuesta: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    creada_en: Mapped[datetime] = _marca_tiempo()

    __table_args__ = (
        CheckConstraint("ambito <> ''", name="ck_idempotencia_ambito"),
        Index("idx_idempotencia_purga", "creada_en"),
    )


class EventoAnalitica(Base):
    """Eventos del piloto, hasta T-4.28: desde `0014` nada los escribe (ADR-022) y `ip_hash`
    queda siempre vacío (`tr_evento_analitica_sin_ip`, también para el código anterior). Se
    retira con una migración de contracción una versión después (ADR-016)."""

    __tablename__ = "evento_analitica"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    restaurante_id: Mapped[uuid.UUID] = _fk_uuid("restaurante.id", ondelete="CASCADE")
    mesa_id: Mapped[uuid.UUID | None] = _uuid_nulo()
    sesion_id: Mapped[uuid.UUID | None] = _uuid_nulo()
    miembro_id: Mapped[uuid.UUID | None] = _fk_uuid(
        "miembro_sesion.id", ondelete="SET NULL", nullable=True
    )
    platillo_id: Mapped[uuid.UUID | None] = _uuid_nulo()
    tipo: Mapped[str] = mapped_column(String(40), nullable=False)
    propiedades: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default=text("'{}'::jsonb")
    )
    ip_hash: Mapped[str | None] = mapped_column(String(64))
    user_agent_fam: Mapped[str | None] = mapped_column(String(60))
    ocurrido_en: Mapped[datetime] = _marca_tiempo()

    __table_args__ = (
        _fk_compuesta("mesa_id", "mesa", ondelete="SET NULL"),
        _fk_compuesta("sesion_id", "sesion_grupal", ondelete="SET NULL"),
        _fk_compuesta("platillo_id", "platillo", ondelete="SET NULL"),
        CheckConstraint(f"tipo IN ({_lista_sql(TIPOS_EVENTO)})", name="ck_tipo_evento"),
        Index("idx_evento_restaurante_fecha", "restaurante_id", "ocurrido_en"),
        Index("idx_evento_tipo", "tipo", "ocurrido_en"),
        Index("idx_evento_sesion", "sesion_id"),
        Index("idx_evento_mesa", "mesa_id"),
        Index("idx_evento_miembro", "miembro_id"),
        Index("idx_evento_platillo", "platillo_id"),
    )


class VisitaAnalitica(Base):
    """La visita (T-4.28, `0014`, ADR-022, AC-24.1): una fila por miembro de la mesa y día del
    restaurante (su `zona_horaria`), con cuántas veces abrió el menú, abrió un platillo, buscó y
    filtró, y la familia de su navegador (la primera que llegó ese día). Sin IP ni huella de IP
    (AC-24.2).

    Sólo el miembro, sin restaurante ni sesión: los dos salen de `miembro_sesion` (su `sesion_id`
    no cambia, INV-8) y así no hay ninguna columna que pueda contradecirlo (INV-10). Cada columna
    de más costaría 16 bytes por fila y su índice (el techo es de 8.88 MB a 13 meses, ADR-022)."""

    __tablename__ = "visita_analitica"

    miembro_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("miembro_sesion.id", ondelete="CASCADE"),
        primary_key=True,
    )
    dia: Mapped[date] = mapped_column(Date, primary_key=True)
    veces_menu: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    veces_platillo: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    veces_busqueda: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    veces_filtro: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    familia_navegador: Mapped[str | None] = mapped_column(String(20))

    __table_args__ = (
        CheckConstraint(
            "veces_menu >= 0 AND veces_platillo >= 0 AND veces_busqueda >= 0 AND veces_filtro >= 0",
            name="ck_visita_analitica_veces",
        ),
        CheckConstraint(
            "veces_menu > 0 OR veces_platillo > 0 OR veces_busqueda > 0 OR veces_filtro > 0",
            name="ck_visita_analitica_algo",
        ),
        CheckConstraint(
            f"familia_navegador IS NULL OR familia_navegador IN ({_lista_sql(FAMILIAS_NAVEGADOR)})",
            name="ck_visita_analitica_familia",
        ),
        # La purga recorre por día (24 meses, ADR-022 punto 6).
        Index("idx_visita_analitica_dia", "dia"),
    )


class ConteoPlatilloDia(Base):
    """Cuántas veces se abrió cada platillo cada día del restaurante (T-4.28, `0014`, ADR-022).

    La FK compuesta `(platillo_id, restaurante_id) → platillo(id, restaurante_id)` impide que un
    conteo cuente el platillo de otro restaurante (INV-10); su índice es la llave primaria."""

    __tablename__ = "conteo_platillo_dia"

    platillo_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)
    dia: Mapped[date] = mapped_column(Date, primary_key=True)
    restaurante_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    vistas: Mapped[int] = mapped_column(Integer, nullable=False)

    __table_args__ = (
        _fk_compuesta("platillo_id", "platillo", ondelete="CASCADE"),
        CheckConstraint("vistas > 0", name="ck_conteo_platillo_dia_vistas"),
        Index("idx_conteo_platillo_dia_dia", "dia"),
    )


class LoteAnalitica(Base):
    """Los lotes de `POST /p/eventos` de las últimas 24 h (T-4.28, `0014`, ADR-022 punto 5): un
    lote repetido del mismo miembro no cuenta dos veces. El `lote_id` lo pone el teléfono y vale
    sólo dentro de su miembro (la llave primaria es la pareja): el de otro no le quita nada."""

    __tablename__ = "lote_analitica"

    miembro_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("miembro_sesion.id", ondelete="CASCADE"),
        primary_key=True,
    )
    lote_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)
    recibido_en: Mapped[datetime] = _marca_tiempo()

    __table_args__ = (Index("idx_lote_analitica_recibido", "recibido_en"),)


# ---------------------------------------------------------------------------
# Ciclo de la mesa (Spec 001, ADR-017; migración 0004, 03 §2.4)
# ---------------------------------------------------------------------------


class AjusteRestaurante(Base):
    """Topes del ciclo con los valores del piloto (Spec 001 §3); una fila por restaurante,
    sembrada por `tr_restaurante_siembra`.

    Los tiempos de la mesa sin movimiento (amarillo, rojo, revisar y cerrar primero) y qué zona
    suena los cambia quien edita los ajustes del panel (T-4.55, registro A4; sólo los escribe
    `app/services/sin_movimiento.py`). El resto los cambia Calvin, no el operador.
    `rojo_aprobacion_min` ya no lo lee nadie: «cerrar primero» era rojo más ese valor y desde
    `0017` tiene su columna; se retira en una limpieza posterior (ADR-016)."""

    __tablename__ = "ajuste_restaurante"

    restaurante_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("restaurante.id", ondelete="CASCADE"),
        primary_key=True,
    )
    max_comensales: Mapped[int] = mapped_column(
        SmallInteger, nullable=False, default=12, server_default="12"
    )
    estatus_amarillo_min: Mapped[int] = mapped_column(
        SmallInteger, nullable=False, default=20, server_default="20"
    )
    estatus_rojo_min: Mapped[int] = mapped_column(
        SmallInteger, nullable=False, default=40, server_default="40"
    )
    recordatorio_min: Mapped[int] = mapped_column(
        SmallInteger, nullable=False, default=30, server_default="30"
    )
    rojo_aprobacion_min: Mapped[int] = mapped_column(
        SmallInteger, nullable=False, default=120, server_default="120"
    )
    solicitudes_por_mesa: Mapped[int] = mapped_column(
        SmallInteger, nullable=False, default=5, server_default="5"
    )
    solicitudes_por_restaurante: Mapped[int] = mapped_column(
        SmallInteger, nullable=False, default=20, server_default="20"
    )
    vigencia_solicitud_min: Mapped[int] = mapped_column(
        SmallInteger, nullable=False, default=10, server_default="10"
    )
    actualizado_en: Mapped[datetime] = _marca_tiempo(al_actualizar=True)
    # Minutos desde la última acción, como amarillo y rojo (`0017`, T-4.55).
    revisar_min: Mapped[int] = mapped_column(
        SmallInteger, nullable=False, default=80, server_default="80"
    )
    cerrar_primero_min: Mapped[int] = mapped_column(
        SmallInteger, nullable=False, default=120, server_default="120"
    )
    sonido_amarillo: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    sonido_rojo: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    sonido_revisar: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("true")
    )
    sonido_cerrar_primero: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )

    __table_args__ = (
        CheckConstraint("max_comensales BETWEEN 1 AND 12", name="ck_ajuste_max_comensales"),
        CheckConstraint(
            "estatus_amarillo_min > 0 AND estatus_rojo_min > estatus_amarillo_min",
            name="ck_ajuste_estatus",
        ),
        CheckConstraint(
            "estatus_rojo_min < revisar_min AND revisar_min < cerrar_primero_min "
            "AND cerrar_primero_min <= 720",
            name="ck_ajuste_orden",
        ),
        CheckConstraint(
            "recordatorio_min > 0 AND rojo_aprobacion_min > 0 AND vigencia_solicitud_min > 0",
            name="ck_ajuste_minutos",
        ),
        CheckConstraint(
            "solicitudes_por_mesa > 0 AND solicitudes_por_restaurante >= solicitudes_por_mesa",
            name="ck_ajuste_solicitudes",
        ),
    )


class PermisoRol(Base):
    """Tabla de permisos por restaurante y rol (Spec 001 §5). La lee un solo punto del servidor,
    `app/services/permisos.py` (T-3.13), que también es el único que la escribe: en la v1 sólo se
    mueve `liberar_con_cargos` del capitán, y sólo lo mueve el dueño (AC-36.7, AC-36.8)."""

    __tablename__ = "permiso_rol"

    restaurante_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("restaurante.id", ondelete="CASCADE"),
        primary_key=True,
    )
    rol: Mapped[RolPersonal] = mapped_column(
        _enum_pg(RolPersonal, "rol_personal"), primary_key=True
    )
    permiso: Mapped[str] = mapped_column(String(40), primary_key=True)
    permitido: Mapped[bool] = mapped_column(Boolean, nullable=False)

    __table_args__ = (
        CheckConstraint(
            f"permiso IN ({_lista_sql(tuple(PERMISOS_POR_ROL))})", name="ck_permiso_rol_permiso"
        ),
    )


class SolicitudEntrada(Base):
    """«Luis quiere entrar a la mesa 7» (US-33, US-38): no ocupa lugar; vence a los 10 min."""

    __tablename__ = "solicitud_entrada"

    id: Mapped[uuid.UUID] = _id_uuid()
    restaurante_id: Mapped[uuid.UUID] = _fk_uuid("restaurante.id", ondelete="CASCADE")
    mesa_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    sesion_id: Mapped[uuid.UUID | None] = _uuid_nulo()
    alias: Mapped[str] = mapped_column(String(24), nullable=False)
    motivo: Mapped[str] = mapped_column(String(20), nullable=False)
    estado: Mapped[str] = mapped_column(
        String(12), nullable=False, default="pendiente", server_default="pendiente"
    )
    creada_en: Mapped[datetime] = _marca_tiempo()
    vence_en: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    resuelta_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)
    resuelta_por_personal_id: Mapped[uuid.UUID | None] = _uuid_nulo()
    resuelta_por_usuario_id: Mapped[uuid.UUID | None] = _fk_uuid(
        "usuario.id", ondelete="SET NULL", nullable=True
    )
    # Simple: una compuesta con `sesion_id` dejaría el id colgando al borrar la sesión; su
    # coherencia la comprueba `tr_solicitud_entrada_coherente` (INV-10).
    miembro_id: Mapped[uuid.UUID | None] = _fk_uuid(
        "miembro_sesion.id", ondelete="SET NULL", nullable=True
    )
    # Sólo con `estado = 'vencida'`: el personal cerró su sesión (AC-33.11, `0010`).
    cierre: Mapped[str | None] = mapped_column(String(20), nullable=True)

    __table_args__ = (
        _fk_compuesta("mesa_id", "mesa", ondelete="CASCADE"),
        _fk_compuesta("sesion_id", "sesion_grupal", ondelete="SET NULL"),
        _fk_compuesta("resuelta_por_personal_id", "personal_restaurante", ondelete="SET NULL"),
        CheckConstraint("length(btrim(alias)) > 0", name="ck_solicitud_alias"),
        CheckConstraint(f"motivo IN ({_lista_sql(MOTIVOS_SOLICITUD)})", name="ck_solicitud_motivo"),
        CheckConstraint(f"estado IN ({_lista_sql(ESTADOS_SOLICITUD)})", name="ck_solicitud_estado"),
        CheckConstraint(
            f"cierre IS NULL OR (cierre IN ({_lista_sql(CIERRES_SOLICITUD)}) "
            "AND estado = 'vencida')",
            name="ck_solicitud_cierre",
        ),
        CheckConstraint(
            "(estado = 'pendiente') = (resuelta_en IS NULL) "
            "AND num_nonnulls(resuelta_por_personal_id, resuelta_por_usuario_id) <= 1",
            name="ck_solicitud_resuelta",
        ),
        CheckConstraint("vence_en > creada_en", name="ck_solicitud_vence"),
        Index("idx_solicitud_restaurante", "restaurante_id", "creada_en"),
        Index("idx_solicitud_mesa", "mesa_id", "creada_en"),
        Index("idx_solicitud_sesion", "sesion_id"),
        Index("idx_solicitud_resuelta_por_personal", "resuelta_por_personal_id"),
        Index("idx_solicitud_resuelta_por_usuario", "resuelta_por_usuario_id"),
        Index("idx_solicitud_miembro", "miembro_id"),
        # Purga de 03 §7 (24 h después de vencer su plazo).
        Index("idx_solicitud_purga", "vence_en"),
        Index(
            "idx_solicitud_pendiente",
            "restaurante_id",
            "mesa_id",
            postgresql_where=text("estado = 'pendiente'"),
        ),
    )


class MarcaCiclo(Base):
    """Hora y autor de cada paso del ciclo (US-35), sin sobrescribir (`tr_marca_ciclo_inmutable`)
    y sin datos del comensal (AC-35.5): ni alias, ni IP, ni cookie. `miembro_id` es el id opaco
    de la cuenta, para «cuenta cerrada de cada comensal»."""

    __tablename__ = "marca_ciclo"

    id: Mapped[uuid.UUID] = _id_uuid()
    restaurante_id: Mapped[uuid.UUID] = _fk_uuid("restaurante.id", ondelete="CASCADE")
    sesion_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    miembro_id: Mapped[uuid.UUID | None] = _uuid_nulo()
    comanda_id: Mapped[uuid.UUID | None] = _uuid_nulo()
    paso: Mapped[str] = mapped_column(String(30), nullable=False)
    autor: Mapped[str] = mapped_column(String(10), nullable=False)
    autor_personal_id: Mapped[uuid.UUID | None] = _uuid_nulo()
    autor_usuario_id: Mapped[uuid.UUID | None] = _fk_uuid(
        "usuario.id", ondelete="SET NULL", nullable=True
    )
    ocurrido_en: Mapped[datetime] = _marca_tiempo()

    __table_args__ = (
        _fk_compuesta("sesion_id", "sesion_grupal", ondelete="CASCADE"),
        # Sin acción al borrar (B18): borrar un miembro o una comanda no se lleva sus marcas.
        _fk_compuesta("miembro_id", "miembro_sesion", ondelete="NO ACTION", clave="sesion_id"),
        _fk_compuesta("comanda_id", "comanda", ondelete="NO ACTION", clave="sesion_id"),
        _fk_compuesta("autor_personal_id", "personal_restaurante", ondelete="SET NULL"),
        CheckConstraint(f"paso IN ({_lista_sql(PASOS_CICLO)})", name="ck_marca_ciclo_paso"),
        CheckConstraint(
            "(autor IN ('comensal', 'sistema') AND autor_personal_id IS NULL "
            "AND autor_usuario_id IS NULL) "
            "OR (autor = 'personal' AND autor_usuario_id IS NULL) "
            "OR (autor = 'operador' AND autor_personal_id IS NULL)",
            name="ck_marca_ciclo_autor",
        ),
        Index("idx_marca_sesion", "sesion_id", "ocurrido_en"),
        Index("idx_marca_restaurante", "restaurante_id", "ocurrido_en"),
        Index("idx_marca_miembro", "miembro_id"),
        Index("idx_marca_comanda", "comanda_id"),
        Index("idx_marca_autor_personal", "autor_personal_id"),
        Index("idx_marca_autor_usuario", "autor_usuario_id"),
    )


class RepartoCargo(Base):
    """Quién responde por un cargo y con qué parte (Spec 001 §7). En la v1, una fila al 100 %
    (`parte_pb` = 10000 puntos base); la cuenta de un comensal se calcula siempre sobre esto."""

    __tablename__ = "reparto_cargo"

    id: Mapped[uuid.UUID] = _id_uuid()
    item_id: Mapped[uuid.UUID] = _fk_uuid("item_orden.id", ondelete="CASCADE")
    sesion_id: Mapped[uuid.UUID] = _fk_uuid("sesion_grupal.id", ondelete="CASCADE")
    miembro_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    parte_pb: Mapped[int] = mapped_column(
        Integer, nullable=False, default=10000, server_default="10000"
    )
    posicion: Mapped[int] = mapped_column(
        SmallInteger, nullable=False, default=1, server_default="1"
    )
    creado_en: Mapped[datetime] = _marca_tiempo()

    __table_args__ = (
        _fk_compuesta("miembro_id", "miembro_sesion", ondelete="CASCADE", clave="sesion_id"),
        UniqueConstraint("item_id", "miembro_id"),
        CheckConstraint("parte_pb BETWEEN 1 AND 10000", name="ck_reparto_cargo_parte"),
        CheckConstraint("posicion >= 1", name="ck_reparto_cargo_posicion"),
        Index("idx_reparto_sesion", "sesion_id"),
        Index("idx_reparto_miembro", "miembro_id"),
    )


class MovimientoCargo(Base):
    """Registro de movimientos del reparto: quién propuso, quién aceptó y cuándo (Spec 001 §7).
    En la v1 lo escriben «pasar la cuenta» y «perdió su lugar» del personal (AC-31.7, AC-31.8)."""

    __tablename__ = "movimiento_cargo"

    id: Mapped[uuid.UUID] = _id_uuid()
    sesion_id: Mapped[uuid.UUID] = _fk_uuid("sesion_grupal.id", ondelete="CASCADE")
    item_id: Mapped[uuid.UUID | None] = _fk_uuid("item_orden.id", ondelete="CASCADE", nullable=True)
    tipo: Mapped[str] = mapped_column(String(20), nullable=False)
    de_miembro_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    a_miembro_id: Mapped[uuid.UUID | None] = _uuid_nulo()
    propuesto_por_personal_id: Mapped[uuid.UUID | None] = _fk_uuid(
        "personal_restaurante.id", ondelete="SET NULL", nullable=True
    )
    propuesto_por_usuario_id: Mapped[uuid.UUID | None] = _fk_uuid(
        "usuario.id", ondelete="SET NULL", nullable=True
    )
    propuesto_por_miembro_id: Mapped[uuid.UUID | None] = _uuid_nulo()
    aceptado_por_miembro_id: Mapped[uuid.UUID | None] = _uuid_nulo()
    aceptado_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)
    creado_en: Mapped[datetime] = _marca_tiempo()

    __table_args__ = (
        _fk_compuesta("de_miembro_id", "miembro_sesion", ondelete="CASCADE", clave="sesion_id"),
        _fk_compuesta("a_miembro_id", "miembro_sesion", ondelete="CASCADE", clave="sesion_id"),
        _fk_compuesta(
            "propuesto_por_miembro_id", "miembro_sesion", ondelete="SET NULL", clave="sesion_id"
        ),
        _fk_compuesta(
            "aceptado_por_miembro_id", "miembro_sesion", ondelete="SET NULL", clave="sesion_id"
        ),
        CheckConstraint(
            f"tipo IN ({_lista_sql(TIPOS_MOVIMIENTO)})", name="ck_movimiento_cargo_tipo"
        ),
        CheckConstraint(
            "num_nonnulls(propuesto_por_personal_id, propuesto_por_usuario_id, "
            "propuesto_por_miembro_id) <= 1",
            name="ck_movimiento_cargo_proponente",
        ),
        Index("idx_movimiento_sesion_id", "sesion_id"),
        Index("idx_movimiento_item_id", "item_id"),
        Index("idx_movimiento_de_miembro_id", "de_miembro_id"),
        Index("idx_movimiento_a_miembro_id", "a_miembro_id"),
        Index("idx_movimiento_propuesto_por_personal_id", "propuesto_por_personal_id"),
        Index("idx_movimiento_propuesto_por_usuario_id", "propuesto_por_usuario_id"),
        Index("idx_movimiento_propuesto_por_miembro_id", "propuesto_por_miembro_id"),
        Index("idx_movimiento_aceptado_por_miembro_id", "aceptado_por_miembro_id"),
    )


# ---------------------------------------------------------------------------
# Aparatos autorizados del personal (T-3.27, Spec 003, ADR-019, migración 0007)
# ---------------------------------------------------------------------------


class AparatoPersonal(Base):
    """Un navegador que el dueño autorizó para el piso de **un** restaurante (AC-41.2,
    AC-41.12). Sólo el SHA-256 del secreto de su cookie, nunca el secreto. Vence tras 3 días sin
    usarse (se calcula con `ultimo_uso_en`, AC-41.11); la baja es lógica (regla dura 9)."""

    __tablename__ = "aparato_personal"

    id: Mapped[uuid.UUID] = _id_uuid()
    restaurante_id: Mapped[uuid.UUID] = _fk_uuid("restaurante.id", ondelete="CASCADE")
    nombre: Mapped[str] = mapped_column(String(40), nullable=False)
    secreto_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    autorizado_en: Mapped[datetime] = _marca_tiempo()
    ultimo_uso_en: Mapped[datetime] = _marca_tiempo()
    ultima_persona_id: Mapped[uuid.UUID | None] = _uuid_nulo()
    activo: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("true")
    )
    baja_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)
    motivo_baja: Mapped[str | None] = mapped_column(String(20))
    # La red desde la que se usó por última vez, con la sal del día (`analitica.hash_ip`), nunca
    # la dirección (T-4.22, AC-42.25, `0012`).
    red_hash: Mapped[str | None] = mapped_column(String(64))
    # La sesión abierta de `ultima_persona_id` (T-4.70, `0022`): la emisión que lleva su cookie, y nula
    # tras «Salir». Sólo decide a quién se le avisa; la credencial de `/op` sigue siendo la cookie.
    sesion_emitida_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)

    __table_args__ = (
        _unico_con(),
        _fk_compuesta("ultima_persona_id", "personal_restaurante", ondelete="SET NULL"),
        CheckConstraint(
            "red_hash IS NULL OR red_hash ~ '^[0-9a-f]{64}$'", name="ck_aparato_red_hash"
        ),
        CheckConstraint("length(btrim(nombre)) > 0", name="ck_aparato_nombre"),
        CheckConstraint("secreto_hash ~ '^[0-9a-f]{64}$'", name="ck_aparato_secreto_hash"),
        CheckConstraint(
            "(activo = (baja_en IS NULL)) AND (activo = (motivo_baja IS NULL)) "
            f"AND (motivo_baja IS NULL OR motivo_baja IN ({_lista_sql(MOTIVOS_BAJA_APARATO)}))",
            name="ck_aparato_baja",
        ),
        Index("idx_aparato_restaurante", "restaurante_id"),
        Index("idx_aparato_ultima_persona", "ultima_persona_id"),
    )


class CodigoAparato(Base):
    """El código de un solo uso de un aparato sin autorizar (AC-41.1): su HMAC y el SHA-256 del
    secreto que el aparato guarda en su cookie de espera. `aparato_anterior_id` es la
    autorización que el aparato tenía al pedirlo (en cualquier restaurante, AC-41.12)."""

    __tablename__ = "codigo_aparato"

    id: Mapped[uuid.UUID] = _id_uuid()
    restaurante_id: Mapped[uuid.UUID] = _fk_uuid("restaurante.id", ondelete="CASCADE")
    codigo_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    secreto_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    ip_hash: Mapped[str | None] = mapped_column(String(64))
    creado_en: Mapped[datetime] = _marca_tiempo()
    vence_en: Mapped[datetime] = _marca_tiempo()
    # La única referencia entre restaurantes del esquema, a propósito (AC-41.12).
    aparato_anterior_id: Mapped[uuid.UUID | None] = _fk_uuid(
        "aparato_personal.id", ondelete="SET NULL", nullable=True
    )
    aprobado_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)
    aparato_id: Mapped[uuid.UUID | None] = _uuid_nulo()
    entregado_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)

    __table_args__ = (
        _fk_compuesta("aparato_id", "aparato_personal", ondelete="SET NULL"),
        CheckConstraint("codigo_hash ~ '^[0-9a-f]{64}$'", name="ck_codigo_aparato_codigo_hash"),
        CheckConstraint("secreto_hash ~ '^[0-9a-f]{64}$'", name="ck_codigo_aparato_secreto_hash"),
        CheckConstraint(
            "ip_hash IS NULL OR ip_hash ~ '^[0-9a-f]{64}$'", name="ck_codigo_aparato_ip_hash"
        ),
        CheckConstraint("vence_en > creado_en", name="ck_codigo_aparato_vence"),
        CheckConstraint(
            "(aprobado_en IS NOT NULL OR entregado_en IS NULL) "
            "AND (aprobado_en IS NULL OR aprobado_en >= creado_en)",
            name="ck_codigo_aparato_pasos",
        ),
        Index("idx_codigo_aparato_restaurante", "restaurante_id"),
        Index("idx_codigo_aparato_anterior", "aparato_anterior_id"),
        Index("idx_codigo_aparato_aparato", "aparato_id"),
        Index("idx_codigo_aparato_purga", "vence_en"),
        Index(
            "idx_codigo_aparato_pendiente",
            "restaurante_id",
            "codigo_hash",
            postgresql_where=text("aprobado_en IS NULL"),
        ),
    )


class PaseAparato(Base):
    """El permiso de «Usar este teléfono» (T-4.64, `0020`, AC-41.15 a AC-41.17): lo pide el dueño en su
    panel y vale una vez y dos minutos. Sólo el SHA-256 del secreto que va en el enlace. Con quién lo pidió:
    al usarlo se comprueba que siga siendo dueño. Se purga (03 §7)."""

    __tablename__ = "pase_aparato"

    id: Mapped[uuid.UUID] = _id_uuid()
    restaurante_id: Mapped[uuid.UUID] = _fk_uuid("restaurante.id", ondelete="CASCADE")
    usuario_id: Mapped[uuid.UUID] = _fk_uuid("usuario.id", ondelete="CASCADE")
    secreto_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    creado_en: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.clock_timestamp()
    )
    vence_en: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    usado_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)

    __table_args__ = (
        CheckConstraint("secreto_hash ~ '^[0-9a-f]{64}$'", name="ck_pase_aparato_secreto_hash"),
        CheckConstraint("vence_en > creado_en", name="ck_pase_aparato_vence"),
        CheckConstraint("usado_en IS NULL OR usado_en >= creado_en", name="ck_pase_aparato_uso"),
        Index("idx_pase_aparato_restaurante", "restaurante_id"),
        Index("idx_pase_aparato_usuario", "usuario_id"),
        Index("idx_pase_aparato_purga", "vence_en"),
    )


class SuscripcionPersonal(Base):
    """El navegador de **un aparato autorizado** que recibe los avisos del personal (T-4.70, `0022`,
    ADR-025 §10, 03 §2.12). De quién es la sesión lo dice el aparato. `destino`, `p256dh` y `auth` son
    secretos: no salen de `app.services.telefonos_personal`, y para comparar está `destino_huella`."""

    __tablename__ = "suscripcion_personal"

    id: Mapped[uuid.UUID] = _id_uuid()
    restaurante_id: Mapped[uuid.UUID] = _fk_uuid("restaurante.id", ondelete="CASCADE")
    aparato_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, unique=True)
    destino: Mapped[str] = mapped_column(String(1024), nullable=False)
    destino_huella: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    p256dh: Mapped[str] = mapped_column(String(87), nullable=False)
    auth: Mapped[str] = mapped_column(String(22), nullable=False)
    # La de la llave de Carta con la que se suscribió: con otra, el servicio la rechaza.
    llave_huella: Mapped[str] = mapped_column(String(64), nullable=False)
    creada_en: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.clock_timestamp()
    )
    # La última revisión de comandas que este aparato enseñó (AC-45.31).
    confirmada_hasta: Mapped[datetime | None] = _marca_tiempo(nullable=True)

    __table_args__ = (
        _fk_compuesta("aparato_id", "aparato_personal", ondelete="CASCADE"),
        CheckConstraint(
            "destino_huella ~ '^[0-9a-f]{64}$'", name="ck_suscripcion_personal_destino_huella"
        ),
        CheckConstraint(
            "llave_huella ~ '^[0-9a-f]{64}$'", name="ck_suscripcion_personal_llave_huella"
        ),
        Index("idx_suscripcion_personal_restaurante", "restaurante_id"),
    )


class AvisoComanda(Base):
    """Una comanda sin atender que **ya le toca a su dueño** y qué se ha hecho por ella (T-4.61, `0033`,
    ADR-025 §5, 03 §2.14). `correo_en` y `confirmada_en` son independientes: una acaba el correo, la otra lo
    acaba todo. Sólo la escribe `app.services.alertas`. Se purga a las 48 h (03 §7)."""

    __tablename__ = "aviso_comanda"

    comanda_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)
    restaurante_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    # La hora de la base en que una revisión la vio y le tocaba al dueño, antes de enviarle nada.
    vista_en: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    correo_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)  # Resend lo aceptó
    confirmada_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)  # un teléfono la enseñó
    # Cuándo se le dijo a Carta que su restaurante no tenía por dónde enterarse (AC-45.18).
    sin_via_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)

    __table_args__ = (
        _fk_compuesta("comanda_id", "comanda", ondelete="CASCADE"),
        Index("idx_aviso_comanda_restaurante", "restaurante_id", "vista_en"),
    )


# ---------------------------------------------------------------------------
# La llave de la mesa (T-4.22, Spec 004, ADR-021, migración 0012)
# ---------------------------------------------------------------------------


class LlaveMesa(Base):
    """Un QR y seis cifras que meten a una mesa unos minutos y para un cupo (AC-42.4, AC-42.5).
    Nunca en claro (AC-42.11): el HMAC de las cifras con la mesa y el SHA-256 del secreto del QR.
    Vigente = sin `sustituida_en`, antes de `vence_en` y con cupo; las cifras, además, sin
    `cifras_apagadas_en` (AC-42.8)."""

    __tablename__ = "llave_mesa"

    id: Mapped[uuid.UUID] = _id_uuid()
    restaurante_id: Mapped[uuid.UUID] = _fk_uuid("restaurante.id", ondelete="CASCADE")
    mesa_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    # Nula mientras la mesa estaba libre: la fija la primera persona que entra con ella.
    sesion_id: Mapped[uuid.UUID | None] = _uuid_nulo()
    dada_por: Mapped[str] = mapped_column(String(10), nullable=False)
    personal_id: Mapped[uuid.UUID | None] = _uuid_nulo()
    usuario_id: Mapped[uuid.UUID | None] = _fk_uuid(
        "usuario.id", ondelete="SET NULL", nullable=True
    )
    miembro_id: Mapped[uuid.UUID | None] = _uuid_nulo()
    aparato_id: Mapped[uuid.UUID | None] = _uuid_nulo()
    cupo: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    entradas_cifras: Mapped[int] = mapped_column(
        SmallInteger, nullable=False, default=0, server_default="0"
    )
    entradas_qr: Mapped[int] = mapped_column(
        SmallInteger, nullable=False, default=0, server_default="0"
    )
    intentos: Mapped[int] = mapped_column(
        SmallInteger, nullable=False, default=0, server_default="0"
    )
    cifras_apagadas_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)
    cifras_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    creada_en: Mapped[datetime] = _marca_tiempo()
    vence_en: Mapped[datetime] = _marca_tiempo()
    sustituida_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)

    __table_args__ = (
        _fk_compuesta("mesa_id", "mesa", ondelete="CASCADE"),
        _fk_compuesta("sesion_id", "sesion_grupal", ondelete="CASCADE"),
        ForeignKeyConstraint(
            ["sesion_id", "mesa_id"],
            ["sesion_grupal.id", "sesion_grupal.mesa_id"],
            ondelete="CASCADE",
            name="fk_llave_mesa_sesion_id_mesa_id",
        ),
        _fk_compuesta("personal_id", "personal_restaurante", ondelete="SET NULL"),
        _fk_compuesta("aparato_id", "aparato_personal", ondelete="SET NULL"),
        _fk_compuesta("miembro_id", "miembro_sesion", ondelete="SET NULL", clave="sesion_id"),
        CheckConstraint(
            f"dada_por IN ({_lista_sql(DADORES_LLAVE)})", name="ck_llave_mesa_dada_por"
        ),
        CheckConstraint(
            "num_nonnulls(personal_id, usuario_id, miembro_id) <= 1 "
            "AND (personal_id IS NULL OR dada_por = 'personal') "
            "AND (aparato_id IS NULL OR dada_por = 'personal') "
            "AND (usuario_id IS NULL OR dada_por = 'operador') "
            "AND (miembro_id IS NULL OR dada_por = 'comensal') "
            "AND (dada_por <> 'comensal' OR sesion_id IS NOT NULL)",
            name="ck_llave_mesa_dador",
        ),
        CheckConstraint(
            f"cupo BETWEEN 1 AND {CUPO_MAXIMO_LLAVE} AND entradas_cifras >= 0 "
            "AND entradas_qr >= 0 AND entradas_cifras + entradas_qr <= cupo",
            name="ck_llave_mesa_cupo",
        ),
        CheckConstraint("intentos >= 0", name="ck_llave_mesa_intentos"),
        CheckConstraint(
            "cifras_hash ~ '^[0-9a-f]{64}$' AND token_hash ~ '^[0-9a-f]{64}$'",
            name="ck_llave_mesa_hashes",
        ),
        CheckConstraint(
            "vence_en > creada_en AND (sustituida_en IS NULL OR sustituida_en >= creada_en) "
            "AND (cifras_apagadas_en IS NULL OR cifras_apagadas_en >= creada_en)",
            name="ck_llave_mesa_horas",
        ),
        Index("idx_llave_mesa_restaurante", "restaurante_id"),
        Index("idx_llave_mesa_mesa", "mesa_id"),
        Index("idx_llave_mesa_sesion", "sesion_id"),
        Index("idx_llave_mesa_personal", "personal_id"),
        Index("idx_llave_mesa_usuario", "usuario_id"),
        Index("idx_llave_mesa_miembro", "miembro_id"),
        Index("idx_llave_mesa_aparato", "aparato_id"),
        # Lectura 2 de la Spec 004: una vigente del personal por mesa y una por comensal.
        Index(
            "uq_llave_mesa_del_personal",
            "mesa_id",
            unique=True,
            postgresql_where=text("sustituida_en IS NULL AND dada_por <> 'comensal'"),
        ),
        Index(
            "uq_llave_mesa_del_comensal",
            "miembro_id",
            unique=True,
            postgresql_where=text("sustituida_en IS NULL AND dada_por = 'comensal'"),
        ),
    )


class DudaMesa(Base):
    """«No lo conozco» (T-4.23, `0013`, AC-42.16): un comensal (`por_miembro_id`) no reconoce a
    otro de su sesión (`sobre_miembro_id`). Uno por pareja (un aviso por persona, Spec 004 §6); el
    segundo comensal que confirma lo saca (AC-42.17). Deja de salir cuando la persona ya no está
    en la mesa o el personal la resuelve con «Todo bien» (`resuelta_en`); ningún reloj la cierra.
    Las FK compuestas atan a los dos miembros a la misma sesión (INV-10). Nada del comensal."""

    __tablename__ = "duda_mesa"

    id: Mapped[uuid.UUID] = _id_uuid()
    sesion_id: Mapped[uuid.UUID] = _fk_uuid("sesion_grupal.id", ondelete="CASCADE")
    sobre_miembro_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    por_miembro_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    creada_en: Mapped[datetime] = _marca_tiempo()
    resuelta_en: Mapped[datetime | None] = _marca_tiempo(nullable=True)

    __table_args__ = (
        _fk_compuesta("sobre_miembro_id", "miembro_sesion", ondelete="CASCADE", clave="sesion_id"),
        _fk_compuesta("por_miembro_id", "miembro_sesion", ondelete="CASCADE", clave="sesion_id"),
        UniqueConstraint("sobre_miembro_id", "por_miembro_id", name="uq_duda_mesa_sobre_por"),
        CheckConstraint("sobre_miembro_id <> por_miembro_id", name="ck_duda_mesa_sobre_otro"),
        CheckConstraint(
            "resuelta_en IS NULL OR resuelta_en >= creada_en", name="ck_duda_mesa_resuelta"
        ),
        Index("idx_duda_mesa_sesion", "sesion_id"),
        Index("idx_duda_mesa_por", "por_miembro_id"),
    )


class EntradaPorRed(Base):
    """Por restaurante y día (de su zona): cuántas personas se unieron a una mesa y cuántas
    desde la red pública de alguno de sus aparatos autorizados (AC-42.25). Sólo números."""

    __tablename__ = "entrada_por_red"

    restaurante_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("restaurante.id", ondelete="CASCADE"),
        primary_key=True,
    )
    dia: Mapped[date] = mapped_column(Date, primary_key=True)
    unidos: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    desde_el_local: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )

    __table_args__ = (
        CheckConstraint(
            "desde_el_local >= 0 AND unidos >= desde_el_local", name="ck_entrada_por_red_conteo"
        ),
    )
