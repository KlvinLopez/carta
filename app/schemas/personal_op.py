"""Personal (mesero y capitán) y el dueño desde su panel: piso, comandas, ciclo, entrada y
correcciones (`/api/v1/op` y `/api/v1/admin/restaurantes/{rid}/...`; contrato de T-3.0).

Las acciones sobre una mesa llevan la **sesión que el personal está viendo** (`sesion_id` en
el cuerpo) y responden 409 `SESION_NO_VIGENTE` si ya no es la viva (ADR-017 punto 11): un
mesero con la pantalla vieja no limpia la mesa del grupo siguiente. Toda acción pasa por el
punto único de permisos (T-3.13); sin permiso, 404 como cualquier ruta del rol (AC-36.3).
**No existe ruta para editar permisos** en la v1 (AC-36.7), salvo el interruptor del dueño para que
el capitán libere con consumo sin cobrar (AC-36.8, `app/schemas/personal.py`), ni para cobrar, repartir o
reportar propinas (AC-37.9), ni para capturar descuentos (AC-37.11).
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import Field, StrictBool, StringConstraints
from pydantic.json_schema import JsonDict

from app.schemas.ciclo import CentavosVistos, CuentaComensal, EstadoMesa, MarcaTiempo
from app.schemas.comun import Entrada, Esquema, Precio
from app.schemas.orden import EstadoComanda
from app.schemas.sesion import ColorAvatar
from app.schemas.sin_movimiento import SonidosPorZona
from app.schemas.textos import BloqueTexto

RolPersonal = Literal["mesero", "capitan"]
# Spec 001 §5 (fija en la v1, salvo `liberar_con_cargos` del capitán: AC-36.8). El dueño los tiene
# todos.
Permiso = Literal[
    "cerrar_cuenta_comensal",
    "cerrar_cuentas_mesa",
    "validar_pago",
    "mesa_limpia",
    "reabrir",
    "cancelar_item",
    "pasar_cuenta",
    "quitar_comensal",
    # Sin uso desde T-4.26 (se retiraron las solicitudes de entrada, Spec 004): la tabla lo sigue
    # sembrando (migraciones sólo de expansión) y el dueño lo tiene, como `editar_orden`.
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


class AvisoPersonal(Esquema):
    """El aviso de privacidad del personal, con los datos de su restaurante (T-4.115): el corto o el
    completo. Lleva el domicilio y, el completo, el correo: sólo para un aparato autorizado."""

    version: int = Field(ge=1)
    en_revision: bool = Field(
        description="Una copia sin fecha (nunca en producción): la pantalla dice «Texto en "
        "revisión: todavía no vale»."
    )
    bloques: list[BloqueTexto]


class PersonalDelRestaurante(Esquema):
    """`GET /op/personal/{slug}`: los nombres activos para la pantalla de entrada (sin PIN)."""

    restaurante_nombre: str = Field(examples=["La Ceiba"])
    personas: list[PersonaParaEntrar]
    aviso: AvisoPersonal | None = Field(
        default=None,
        description="El aviso corto del personal. No viene con los textos sin publicar ni si no se "
        "pudo armar.",
    )


class AvisoDelEquipo(Esquema):
    """`GET /admin/restaurantes/{rid}/aviso-del-equipo`: lo que leerá su personal (AC-49.15). Con
    los textos sin publicar, `publicados` es `false` y lo demás va vacío."""

    publicados: bool
    en_revision: bool
    corto: list[BloqueTexto] | None
    completo: list[BloqueTexto] | None
    falta: list[Literal["domicilio", "correo"]] = Field(
        description="Lo que el dueño no ha escrito y el aviso de su equipo necesita (AC-49.14)."
    )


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


def _obsoleto_sin_default(esquema: JsonDict) -> None:
    """Un campo que sólo se queda por los clientes de antes (ver `MesaDetalleOp.solicitudes`):
    opcional en el contrato y marcado `deprecated`."""
    esquema.pop("default", None)
    esquema["deprecated"] = True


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
    """Umbrales por restaurante, todos en minutos desde la última acción: con ellos el teléfono
    calcula el color, el recordatorio, el aviso de revisar y qué suena (ADR-018 punto 4.4; AC-30.6,
    AC-30.7, AC-30.13, AC-30.14). `amarillo_min` < `rojo_min` < `revisar_min` <
    `cerrar_primero_min`: los cambia el dueño en Ajustes (AC-30.15)."""

    amarillo_min: int = Field(examples=[20])
    rojo_min: int = Field(examples=[40])
    recordatorio_min: int = Field(examples=[30])
    cerrar_primero_min: int | None = Field(
        default=None,
        examples=[120],
        description=(
            "Minutos sin acciones desde los que, al tocar «Dar entrada», el teléfono ofrece "
            "primero cerrar la sesión anterior (AC-30.9, AC-42.18). Hasta T-4.55 era `rojo_min` "
            "más otro ajuste."
        ),
        json_schema_extra=_sin_default,
    )
    revisar_min: int | None = Field(
        default=None,
        examples=[80],
        description=(
            "Minutos sin acciones desde los que la mesa pide que alguien la revise (AC-30.14)."
        ),
        json_schema_extra=_sin_default,
    )
    sonidos: SonidosPorZona | None = Field(
        default=None,
        description="Qué zonas suenan, una vez cada una, con la app abierta (AC-30.13).",
        json_schema_extra=_sin_default,
    )


class ComandaResumenOp(Esquema):
    id: UUID
    secuencia: int = Field(ge=1)
    estado: EstadoComanda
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
    ultima_servida_en: datetime | None = Field(
        default=None,
        description=(
            "Cuándo se sirvió la última comanda de la sesión viva, aunque después haya otra "
            "cancelada: «Atendida» y el reloj «Sobremesa» (AC-30.11)."
        ),
        json_schema_extra=_sin_default,
    )
    cuenta_cerrada_en: datetime | None = Field(
        default=None,
        description="Desde cuándo están cerradas todas las cuentas: el reloj «Pagando» (AC-30.11).",
        json_schema_extra=_sin_default,
    )
    pagada_en: datetime | None = Field(
        default=None,
        description="Desde cuándo se validó el último pago: el reloj «Por limpiar» (AC-30.11).",
        json_schema_extra=_sin_default,
    )
    comensales: int = Field(ge=0, default=0)
    listos: int = Field(ge=0, default=0)
    entrada_cerrada: bool = False
    avisos_pagado: int = Field(ge=0, default=0, description="Cuentas con «ya pagué».")
    llamadas_pendientes: int = Field(ge=0, default=0)
    ultima_comanda: ComandaResumenOp | None = None
    platillos_sin_confirmar: bool = Field(
        default=False,
        description="Algún comensal en la mesa tiene platillos sin confirmar en una ronda nueva "
        "(quien sólo mira el menú no cuenta: no se puede saber). Decisión de Calvin del 13 de "
        "diciembre (T-3.11).",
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
    """`GET /op/mesas`, con `ETag`."""

    yo: SesionPersonal
    ajustes: AjustesEstatus
    mesas: list[MesaOp]


class MesasDueno(MesasOp):
    """`GET /admin/restaurantes/{rid}/mesas-vivo`, con `ETag`: lo del personal y lo que sólo ve el dueño."""

    personal_recibe: bool = Field(
        description=(
            "Si Carta le mandaría ahora a algún aparato del personal el aviso de una comanda sin atender "
            "(AC-45.30): autorizado, con los avisos activados y con alguien en turno. Sin decir cuál ni de "
            "quién. Con esto y sus propios teléfonos, Pedidos sabe si nadie va a recibir avisos. Que el "
            "servicio de avisos se lo rechace (un 403) no se ve aquí."
        ),
    )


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
    motivo: Literal["atencion"] = Field(
        examples=["atencion"],
        description="Siempre `atencion` (AC-12.3). El aviso de la mesa por limpiar "
        "(`mesa_por_limpiar`, T-3.25) lo retiró T-4.26 (Spec 004): sus filas no se leen.",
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
    # Ronda 1 de la maestra en T-4.26 (A1): el teléfono de antes de T-4.26 que siga abierto
    # durante el despliegue (el service worker nuevo espera a que se cierren las pestañas,
    # ADR-016) hace `detalle.solicitudes.length` y `.some` sin comprobar el campo: sin él, abrir
    # una mesa lanza y tira la pantalla del personal o del panel. Se queda **una versión más**,
    # siempre vacío, y se quita después de la próxima versión (04 §11, fila de T-4.26).
    solicitudes: list[dict[str, Any]] = Field(
        default_factory=list,
        max_length=0,
        description=(
            "**Obsoleto** (T-4.26): las solicitudes de entrada ya no existen (Spec 004, A14). "
            "Siempre vacío; sólo se manda para los teléfonos con el código de antes y sale "
            "después de la próxima versión. No lo uses."
        ),
        json_schema_extra=_obsoleto_sin_default,
    )
    historial: list[MarcaTiempo] = Field(description="Pasos del ciclo con hora y autor (US-35).")


class PlatilloOp(Esquema):
    """Búsqueda rápida de «Agotado» (US-27), con lo que el personal contesta sobre alérgenos
    (AC-47.19). Lo que el dueño contestó «No lo lleva» no sale aquí."""

    id: UUID
    nombre: str = Field(examples=["Pozole rojo"])
    categoria: str | None = Field(default=None, examples=["Platos fuertes"])
    disponible: bool
    no_disponible_desde: datetime | None = None
    no_disponible_por: str | None = Field(default=None, examples=["Marisol"])
    alergenos: list[str] | None = Field(
        default=None,
        description="Los marcados. Vacía: el restaurante no dijo cuáles lleva. Ausente o `null`: "
        "no se sabe (un servidor anterior a T-4.83).",
        examples=[["frutos_secos", "cacahuate"]],
    )
    que_lleva: str | None = Field(
        default=None,
        description="«Algo de lo que lleva», con las palabras del restaurante. Nunca es todo.",
        examples=["almendra, cacahuate, ajonjolí, chocolate"],
    )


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
    """Cerrar o abrir la entrada de la mesa (AC-33.1): cerrada, sólo la llave del personal mete
    a alguien (lectura 8 de la Spec 004)."""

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


class ValidarPago(SobreSesion):
    """Validar el pago de una cuenta (AC-29.8) sobre el total que la persona vio (AC-29.16)."""

    total_visto_centavos: CentavosVistos | None = Field(
        default=None,
        description=(
            "El total a cobrar que enseñaba la pantalla al tocar. Sólo se compara: si ya no es el "
            "de la cuenta, 409 `TOTAL_CAMBIADO` y nada cambia. Opcional durante una versión "
            "(ADR-016): sin él se valida sin comparar."
        ),
        json_schema_extra=_sin_default,
    )


class PasarCuenta(SobreSesion):
    """Pasar todos los cargos de un comensal a otro, sin aceptación (AC-31.7)."""

    destino_miembro_id: UUID
