"""Personal (mesero y capitán) y el dueño desde su panel: piso, comandas, ciclo, entrada y
correcciones (`/api/v1/op` y `/api/v1/admin/restaurantes/{rid}/...`; contrato de T-3.0).

Las acciones sobre una mesa llevan la **sesión que el personal está viendo** (`sesion_id` en
el cuerpo) y responden 409 `SESION_NO_VIGENTE` si ya no es la viva (ADR-017 punto 11): un
mesero con la pantalla vieja no limpia la mesa del grupo siguiente. Toda acción pasa por el
punto único de permisos (T-3.13); sin permiso, 404 como cualquier ruta del rol (AC-36.3).
**No existe ruta para editar permisos** en la v1 (AC-36.7), ni para cobrar, repartir o
reportar propinas (AC-37.9), ni para capturar descuentos (AC-37.11).
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field, StrictBool, StringConstraints
from pydantic.json_schema import JsonDict

from app.schemas.ciclo import (
    CuentaComensal,
    EstadoMesa,
    MarcaTiempo,
    SolicitudOp,
)
from app.schemas.comun import Entrada, Esquema, Precio
from app.schemas.orden import EstadoComanda
from app.schemas.sesion import ColorAvatar

RolPersonal = Literal["mesero", "capitan"]
# Spec 001 §5 (fija en la v1). El dueño los tiene todos.
Permiso = Literal[
    "cerrar_cuenta_comensal",
    "cerrar_cuentas_mesa",
    "validar_pago",
    "mesa_limpia",
    "reabrir",
    "cancelar_item",
    "pasar_cuenta",
    "quitar_comensal",
    "resolver_solicitud",
    "cambiar_entrada",
    "liberar_con_cargos",
    "regenerar_codigo",
    "marcar_agotado",
    "ver_resumen_turno",
    "editar_orden",
    "cambiar_permisos_meseros",
]
Pin = Annotated[str, StringConstraints(pattern=r"^[0-9]{4,6}$")]


# --- Entrar con PIN (T-3.4) -------------------------------------------------------------


class PersonaParaEntrar(Esquema):
    id: UUID
    nombre: str = Field(examples=["Marisol"])


class PersonalDelRestaurante(Esquema):
    """`GET /op/personal/{slug}`: los nombres activos para la pantalla de entrada (sin PIN)."""

    restaurante_nombre: str = Field(examples=["La Ceiba"])
    personas: list[PersonaParaEntrar]


class EntrarPersonal(Entrada):
    """`POST /op/entrar`: también sirve para **cambiar de persona** en una tablet compartida
    (AC-39.4): la cookie nueva sustituye a la anterior y cada acción queda a su nombre."""

    slug: str = Field(min_length=1, max_length=100, examples=["la-ceiba"])
    personal_id: UUID
    pin: Pin = Field(examples=["1234"])


class PersonaOp(Esquema):
    id: UUID
    nombre: str = Field(examples=["Marisol"])
    rol: RolPersonal


class RestauranteOp(Esquema):
    id: UUID
    nombre: str = Field(examples=["La Ceiba"])
    slug: str = Field(examples=["la-ceiba"])


class SesionPersonal(Esquema):
    """Quién está operando y qué puede hacer (las opciones sin permiso no se muestran)."""

    persona: PersonaOp | None = Field(
        description="`null` cuando opera el dueño desde su panel (sin PIN, AC-36.6)."
    )
    restaurante: RestauranteOp
    permisos: list[Permiso]


# --- Piso: mesas, comandas, llamadas (T-3.4, T-3.12) -------------------------------------


def _sin_default(esquema: JsonDict) -> None:
    esquema.pop("default", None)


# Contrato de la Spec 004 (declarado por T-4.22 y lleno por T-4.23): opcional en el contrato
# (`json_schema_extra=_sin_default`: sin `default` publicado), para que los tipos generados lo
# dejen opcional y los datos simulados de antes sigan valiendo; el servidor siempre lo manda.


class LlaveEnCursoOp(Esquema):
    """La llave del personal (o del dueño) que hoy mete a esta mesa (AC-42.4, AC-42.10), sin
    sus cifras ni su QR: esos sólo salen una vez, en la respuesta de «Dar entrada»."""

    cupo: int = Field(ge=1, le=12, examples=[4])
    entradas: int = Field(ge=0, le=12, examples=[1], description="«Entraron N de M».")
    vence_en: datetime = Field(
        description=(
            "El mismo valor que `LlaveDada.vence_en` de «Dar entrada», serializado igual: la "
            "pantalla que dio la llave la reconoce en el piso por él."
        )
    )
    dada_por: Literal["personal", "operador"]


class MarcaMesaOp(Esquema):
    """La marca «No había nadie» (AC-42.20): la mesa pide la llave aun en la variante cómoda
    hasta que el dueño la regresa (`POST /admin/restaurantes/{rid}/pedidos/mesas/{mesa_id}/
    regresar`)."""

    marcada_en: datetime
    por: Literal["personal", "dueno"]
    por_nombre: str | None = Field(default=None, examples=["Marisol"])


class AjustesEstatus(Esquema):
    """Umbrales por restaurante: el teléfono calcula el color y el recordatorio con la hora de
    la última acción (ADR-018 punto 4.4; AC-30.6, AC-30.7)."""

    amarillo_min: int = Field(examples=[20])
    rojo_min: int = Field(examples=[40])
    recordatorio_min: int = Field(examples=[30])
    cerrar_primero_min: int | None = Field(
        default=None,
        examples=[160],
        description=(
            "Minutos sin acciones desde los que la mesa lleva «2 h en rojo» (`rojo_min` más el "
            "ajuste de 2 h del restaurante, AC-42.18): con eso el teléfono ofrece primero "
            "«Liberar» al tocar «Dar entrada»; con la mesa `pagada`, «Mesa limpia»."
        ),
        json_schema_extra=_sin_default,
    )


class ComandaResumenOp(Esquema):
    id: UUID
    secuencia: int = Field(ge=1)
    estado: EstadoComanda
    creada_en: datetime


class AvisoPorLimpiarOp(Esquema):
    """Alguien escaneó la mesa `pagada` que nadie marcó limpia y espera para sentarse
    (AC-29.13, T-3.25): «Mesa 7: alguien quiere sentarse. Márcala limpia». Es una llamada con
    `motivo = mesa_por_limpiar` (también sale en `GET /op/comandas` y cuenta en
    `llamadas_pendientes`); se quita con «mesa limpia» o al atenderla
    (`POST /op/llamadas/{llamada_id}/atender`)."""

    llamada_id: UUID
    creada_en: datetime


class MesaOp(Esquema):
    """Una mesa en la lista del personal. `sesion_id` es la sesión viva (la que se manda al
    actuar); `null` con la mesa libre."""

    id: UUID
    numero: int = Field(examples=[7])
    capacidad: int = Field(examples=[4])
    estado: EstadoMesa
    sesion_id: UUID | None = None
    abierta_en: datetime | None = Field(default=None, description="Primer escaneo (AC-29.1).")
    ultima_accion_en: datetime | None = Field(
        default=None, description="Para el estatus verde, amarillo y rojo del teléfono."
    )
    comensales: int = Field(ge=0, default=0)
    listos: int = Field(ge=0, default=0)
    entrada_cerrada: bool = False
    solicitudes_pendientes: int = Field(ge=0, default=0)
    avisos_pagado: int = Field(ge=0, default=0, description="Cuentas con «ya pagué».")
    llamadas_pendientes: int = Field(ge=0, default=0)
    ultima_comanda: ComandaResumenOp | None = None
    platillos_sin_confirmar: bool = Field(
        default=False,
        description="Algún comensal en la mesa tiene platillos sin confirmar en una ronda nueva "
        "(quien sólo mira el menú no cuenta: no se puede saber). Decisión de Calvin del 13 de "
        "diciembre (T-3.11).",
    )
    aviso_por_limpiar: AvisoPorLimpiarOp | None = Field(
        default=None,
        description="Alguien espera para sentarse en esta mesa pagada (AC-29.13); `null` si no.",
    )
    llave_en_curso: LlaveEnCursoOp | None = Field(
        default=None,
        description=(
            "La llave del personal vigente en esta mesa, para «Entraron N de M» mientras vive "
            "(AC-42.4); `null` si no hay. Al recargar en esos 3 min el teléfono ve cuántos "
            "entraron, pero no las cifras ni el QR: para volver a enseñarlos se toca «Dar "
            "entrada» otra vez, que sustituye a la anterior."
        ),
        json_schema_extra=_sin_default,
    )
    marcada: MarcaMesaOp | None = Field(
        default=None,
        description="«No había nadie» (AC-42.20); `null` sin marca.",
        json_schema_extra=_sin_default,
    )
    dudas: int = Field(
        default=0,
        ge=0,
        description=(
            "Comensales de la mesa de los que alguien que sigue en ella dijo «No lo conozco» "
            "(AC-42.16): el aviso al personal. Deja de contar cuando cualquiera de los dos sale "
            "de la mesa o el personal toca «Todo bien»."
        ),
        json_schema_extra=_sin_default,
    )


class MesasOp(Esquema):
    """`GET /op/mesas` (y `GET /admin/restaurantes/{rid}/mesas-vivo`), con `ETag`."""

    yo: SesionPersonal
    ajustes: AjustesEstatus
    mesas: list[MesaOp]


class ItemComandaOp(Esquema):
    item_id: UUID
    nombre: str = Field(examples=["Enchiladas suizas"])
    cantidad: int = Field(ge=1)
    notas: str | None = None
    estado: Literal["vigente", "cancelado_personal"] = "vigente"


class ComensalEnComanda(Esquema):
    miembro_id: UUID
    alias: str = Field(examples=["Ana"])
    items: list[ItemComandaOp]


class ComandaOp(Esquema):
    """Una comanda para el personal, por comensal (US-13)."""

    id: UUID
    mesa_id: UUID
    mesa_numero: int = Field(examples=[7])
    sesion_id: UUID
    secuencia: int = Field(ge=1)
    estado: EstadoComanda
    creada_en: datetime
    atendida_en: datetime | None = None
    servida_en: datetime | None = None
    # Nombre de quien atendió o sirvió: la persona del personal o el dueño (`nombre_display`,
    # puede faltar), como el historial del detalle de la mesa (AC-13.6, T-4.19).
    atendida_por: str | None = Field(default=None, examples=["Marisol"])
    servida_por: str | None = Field(default=None, examples=["Marisol"])
    total_estimado: Precio
    num_comensales: int = Field(ge=1)
    por_comensal: list[ComensalEnComanda]
    telefonos_en_la_mesa: int | None = Field(
        default=None,
        ge=0,
        examples=[5],
        description=(
            "«N teléfonos en la mesa» (AC-42.19): los comensales en la mesa al leer (ni "
            "retirados ni flotantes); `null` si su sesión ya terminó."
        ),
        json_schema_extra=_sin_default,
    )
    confirma_en_la_mesa: bool = Field(
        default=False,
        description=(
            "«Confirma en la mesa» (AC-42.21): ítems de una sola persona, después de la primera "
            "ronda y con más de 12 piezas [supuesto]. Es una etiqueta: no impide atender."
        ),
        json_schema_extra=_sin_default,
    )


class LlamadaOp(Esquema):
    id: UUID
    mesa_id: UUID
    mesa_numero: int = Field(examples=[7])
    motivo: Literal["atencion", "mesa_por_limpiar"] = Field(
        examples=["atencion"],
        description="`mesa_por_limpiar`: el aviso de AC-29.13 (alguien quiere sentarse en una "
        "mesa pagada que nadie marcó limpia, T-3.25).",
    )
    creada_en: datetime
    atendida_en: datetime | None = None


class ComandasOp(Esquema):
    """`GET /op/comandas`, con `ETag`."""

    comandas: list[ComandaOp]
    llamadas: list[LlamadaOp]


# El estado de la orden de un comensal visto por el personal (decisión de Calvin del 13 de
# diciembre, T-3.11): `armando` (su orden viva se arma, con o sin platillos), `lista` (confirmó con
# platillos), `no_va_a_pedir` («No voy a pedir», AC-11.5) y `enviada` (sin orden viva y con su
# última ronda en la cocina).
EstadoOrdenOp = Literal["armando", "lista", "no_va_a_pedir", "enviada"]


class MiembroOp(Esquema):
    """Un comensal visto por el personal. Dos con el mismo alias se distinguen por color y
    `numero_alias` («Ana ●1», «Ana ●2», AC-31.9)."""

    id: UUID
    alias: str = Field(examples=["Ana"])
    color_avatar: ColorAvatar
    numero_alias: int | None = Field(default=None, ge=1, examples=[1])
    orden: EstadoOrdenOp | None = Field(
        default=None,
        description="Estado de su orden. `null` sin ninguna orden todavía, con la cuenta cerrada "
        "o pagada (lo dice `cuenta.estado`) y con la cuenta flotante (ya no pide).",
    )
    cuenta: CuentaComensal
    no_lo_conocen: int = Field(
        default=0,
        ge=0,
        description=(
            "Cuántos comensales que siguen en la mesa dijeron «No lo conozco» de él, pendientes "
            "(AC-42.16); con uno solo no sale de la mesa: el segundo que lo confirma lo saca o, "
            "si responde por algo de una comanda, la decisión queda con el personal (AC-42.17)."
        ),
        json_schema_extra=_sin_default,
    )


class MesaDetalleOp(Esquema):
    """`GET /op/mesas/{mesa_id}` y la respuesta de toda acción sobre la mesa."""

    mesa: MesaOp
    miembros: list[MiembroOp]
    comandas: list[ComandaOp]
    llamadas: list[LlamadaOp]
    solicitudes: list[SolicitudOp]
    historial: list[MarcaTiempo] = Field(description="Pasos del ciclo con hora y autor (US-35).")


class PlatilloOp(Esquema):
    """Búsqueda rápida de «Agotado» (US-27)."""

    id: UUID
    nombre: str = Field(examples=["Pozole rojo"])
    categoria: str | None = Field(default=None, examples=["Platos fuertes"])
    disponible: bool
    no_disponible_desde: datetime | None = None
    no_disponible_por: str | None = Field(default=None, examples=["Marisol"])


class DisponibleCuerpo(Entrada):
    disponible: StrictBool


class ResumenTurno(Esquema):
    """`GET /op/resumen` (capitán): el turno de hoy (US-26)."""

    desde: datetime
    comandas: int = Field(ge=0)
    comandas_servidas: int = Field(ge=0)
    mesas_atendidas: int = Field(ge=0)
    llamadas: int = Field(ge=0)
    atencion_media_s: int | None = Field(
        default=None, description="De `creada_en` a `atendida_en`."
    )


# --- Cuerpos de las acciones sobre una mesa (T-3.11, T-3.7) ------------------------------


class SobreSesion(Entrada):
    """La sesión que el personal está viendo; 409 `SESION_NO_VIGENTE` si ya no es la viva."""

    sesion_id: UUID


class EntradaMesa(SobreSesion):
    """Cerrar o abrir la entrada de la mesa (AC-33.1, AC-33.5)."""

    cerrada: StrictBool


class LiberarMesa(SobreSesion):
    """Liberar la mesa. `con_cargos` exige el permiso `liberar_con_cargos` y la deja
    «liberada sin pago verificado» (AC-29.12); sin cargos la libera cualquiera."""

    con_cargos: StrictBool = False
    motivo: Literal["no_habia_nadie"] | None = Field(
        default=None,
        description=(
            "«No había nadie» (AC-42.20): además de liberar, marca la mesa hasta que el dueño "
            "la regresa."
        ),
        json_schema_extra=_sin_default,
    )


class PasarCuenta(SobreSesion):
    """Pasar todos los cargos de un comensal a otro, sin aceptación (AC-31.7)."""

    destino_miembro_id: UUID
