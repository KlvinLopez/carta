"""Sesión de mesa y miembro vistos por el comensal (`/api/v1/p`, US-01, US-02, US-03).

Contrato de T-2.1, publicado antes de las rutas reales (contrato primero, 04 §2). El comensal
es anónimo: ningún campo pide ni devuelve datos personales (regla dura 10); el alias es un
apodo que el propio comensal elige y puede quedarse en «Comensal N».

Los campos que la Fase 3 añada (mi orden, ítems de los demás, comandas, el ciclo)
entran como opcionales: es un cambio compatible (04_API_Spec §1.6). Los publicó T-3.0; los
llenan T-3.2 (orden y comandas), T-3.10 (entrada) y T-3.12 (última acción). La cuenta con la propina es
de un miembro y tiene su propia ruta con su `ETag` (`GET /p/cuenta`, T-3.8): no va aquí, porque
esta foto se comparte entre los miembros de la mesa (ronda de revisión de T-3.0, B1).
"""

from __future__ import annotations

import re
from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import (
    BaseModel,
    BeforeValidator,
    Field,
    StrictBool,
    StringConstraints,
    model_validator,
)

from app.schemas.ciclo import CentavosCargo
from app.schemas.comun import SIN_CONTROL, Entrada, Esquema
from app.schemas.orden import ComandaDeSesion, ItemDeMiembro, MiOrden

# Una sesión que el comensal todavía puede usar. `cerrada` y `cancelada` nunca salen en un
# 200: la ruta responde 410 `SESION_CERRADA` (INV-11, 03 §5). Con el ciclo de la mesa (Spec
# 001), «cuenta cerrada» y «pagada» siguen vivas: los miembros ven su cuenta (AC-29.5).
EstadoSesionViva = Literal["activa", "lista_para_enviar", "cuenta_cerrada", "pagada"]
RolMiembro = Literal["host", "miembro"]
# `listo` cuando el miembro confirmó su orden; desde la Spec 001, también el estado de su
# cuenta. Un comensal retirado no aparece en la lista.
EstadoMiembro = Literal["armando", "listo", "cuenta_cerrada", "pagada", "flotante"]

MAX_ALIAS = 24  # `miembro_sesion.alias VARCHAR(24)`, AC-03.2
# El código del QR mide 22 caracteres (`secrets.token_urlsafe(16)`); se acepta cualquier texto
# hasta este tope y lo que no exista es 404 `MESA_NO_ENCONTRADA`, nunca 422: un código mal
# copiado y uno revocado se ven igual (AC-01.3).
MAX_CODIGO_MESA = 200
# La llave de la mesa (T-4.22): topes de lo que se manda al unirse. Lo que no tiene la forma
# de una llave responde como una llave que no vale (409), nunca 422: no se distingue.
MAX_CIFRAS = 20
MAX_LLAVE = 200
MAX_MINUTOS_MENU_CUERPO = 10**6  # techo del cuerpo; se acota a [0, 120] al guardar (AC-42.24)
MAX_ITEMS_ARMADOS = 50  # los que suben (`orden.MAX_ARMADOS`); los demás, a `no_subieron`
MAX_ITEMS_CUERPO = 200  # techo del cuerpo (que además no pasa de 16 KiB)
MAX_CANTIDAD_ARMADA = 99
MAX_CANTIDAD_CUERPO = 10**6
MAX_NOTA_ARMADA = 140  # `ck_item_orden_notas`
MAX_NOTA_CUERPO = 1000

ColorAvatar = Annotated[
    str, Field(pattern=r"^#[0-9A-F]{6}$", examples=["#B8860B"], description="`#RRGGBB`")
]
# Con el «●» Carta distingue a dos personas con el mismo alias («Ana ●1», AC-31.9): escrito a mano,
# dos cuentas se llamarían igual. Se quita con los que se ven como él y con el selector que el
# teclado de emojis les pone detrás, que solo no se ve. No es una lista de confundibles (T-4.52).
_PUNTO_DE_NUMERACION = re.compile("[●•⬤⚫][\ufe0e\ufe0f]*")


def _sin_punto_de_numeracion(valor: object) -> object:
    return _PUNTO_DE_NUMERACION.sub("", valor) if isinstance(valor, str) else valor


Alias = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_ALIAS),
    SIN_CONTROL,
    # El último, y aun así corre primero. Antes de `StringConstraints` deja pasar «   » como «».
    BeforeValidator(_sin_punto_de_numeracion),
]


class MesaDeSesion(Esquema):
    numero: int = Field(examples=[7])
    capacidad: int = Field(examples=[4])


class RestauranteDeSesion(Esquema):
    """Lo justo para la tarjeta de bienvenida y para pedir el menú por `slug` (T-2.2)."""

    id: UUID
    nombre: str = Field(examples=["La Ceiba"])
    slug: str = Field(examples=["la-ceiba"], description="Para `GET /api/v1/p/menu/{slug}`.")
    logo_url: str | None = None
    tema: str = Field(examples=["vino"])


class SesionResumen(Esquema):
    id: UUID
    estado: EstadoSesionViva
    mesa: MesaDeSesion
    restaurante: RestauranteDeSesion


def _sin_apodo(valor: object) -> object:
    return "Comensal" if valor is None else valor


class MiembroRespuesta(Esquema):
    """Un comensal de la sesión: alias, color de avatar estable y si abrió la mesa. Quien pidió que se
    quitaran sus datos ya no tiene alias y se lee «Comensal» (T-4.108)."""

    id: UUID
    alias: Annotated[str, BeforeValidator(_sin_apodo)] = Field(examples=["Comensal 2"])
    color_avatar: ColorAvatar
    rol: RolMiembro


class ItemArmado(Entrada):
    """Un platillo de lo que el teléfono armó antes de unirse (AC-42.1, AC-42.6): sube a su orden
    al entrar con el precio de la base (regla dura 4), nunca el del teléfono. Viene de una copia
    del teléfono que puede ser vieja: una cantidad o una nota que no se pueden pedir no dejan
    fuera a la persona (M1 de la ronda 1), su platillo sale en `no_subieron`. El esquema sólo
    pone techos para que el cuerpo no crezca."""

    platillo_id: UUID
    cantidad: int = Field(
        default=1,
        ge=-MAX_CANTIDAD_CUERPO,
        le=MAX_CANTIDAD_CUERPO,
        examples=[2],
        description=f"De 1 a {MAX_CANTIDAD_ARMADA}; fuera de eso no sube (`no_subieron`).",
    )
    notas: str | None = Field(
        default=None,
        max_length=MAX_NOTA_CUERPO,
        examples=["Sin cebolla"],
        description=(
            f"Hasta {MAX_NOTA_ARMADA} caracteres sin caracteres de control; si no, el platillo "
            "no sube (`no_subieron`)."
        ),
    )


class EntrarCuerpo(Entrada):
    """`POST /p/sesion/entrar`: **unirse** a la mesa (Spec 004). Escanear el QR no llama aquí:
    sólo lee la mesa (`POST /p/mesa/ver`). Con el QR de una llave, `llave`; con sus cifras,
    `codigo_mesa` (el QR de la mesa que se escaneó) y `cifras`; sin llave, `codigo_mesa` sólo
    reanuda a un comensal de esa mesa o une por la ventana de la variante cómoda."""

    codigo_mesa: str | None = Field(
        default=None,
        min_length=1,
        max_length=MAX_CODIGO_MESA,
        examples=["Jx3k9QwLmN2pR7sT4vY8zA"],
    )
    cifras: str | None = Field(
        default=None,
        min_length=1,
        max_length=MAX_CIFRAS,
        examples=["482913"],
        description=(
            "Las seis cifras de la llave, contra las llaves de la mesa de `codigo_mesa` (lectura "
            "1). Espacios y guiones se ignoran. Todo lo que no mete a nadie responde 409 "
            "`CODIGO_INCORRECTO`, siempre igual (AC-42.3); nunca se guardan en el teléfono."
        ),
    )
    llave: str | None = Field(
        default=None,
        min_length=1,
        max_length=MAX_LLAVE,
        description=(
            "El secreto del QR de la llave (lo que sigue a `#` en su enlace): vale sin importar "
            "el QR escaneado (AC-42.6). Vencida, sin lugares o sustituida: 409 `LLAVE_VENCIDA`."
        ),
    )
    minutos_menu: int | None = Field(
        default=None,
        ge=-MAX_MINUTOS_MENU_CUERPO,
        le=MAX_MINUTOS_MENU_CUERPO,
        description=(
            "Los minutos que el teléfono lleva viendo el menú (AC-42.24): se guardan, acotados a "
            "[0, 120], si esta persona abre la mesa."
        ),
    )
    orden: list[ItemArmado] = Field(
        default_factory=list,
        max_length=MAX_ITEMS_CUERPO,
        description=(
            "Lo que armó antes de unirse: sube a su orden al entrar (AC-42.6). Lo que ya no está "
            "en el menú o no se puede pedir no sube y sale en `no_subieron`; también lo que "
            f"pase de los primeros {MAX_ITEMS_ARMADOS}."
        ),
    )

    cambiarme: StrictBool = Field(
        default=False,
        description=(
            "«Cambiarme a esta mesa» (AC-34.6): si el comensal sigue en otra mesa, sale de ella y "
            "entra a ésta en un solo paso, o se queda como estaba si algo lo impide. Sin el campo, "
            "409 `YA_EN_OTRA_MESA`. A quien está libre no le cambia nada."
        ),
    )

    @model_validator(mode="after")
    def _con_que_entrar(self) -> EntrarCuerpo:
        if self.llave is None and self.codigo_mesa is None:
            raise ValueError("falta `codigo_mesa` o `llave`")
        if self.cifras is not None and self.codigo_mesa is None:
            raise ValueError("las cifras van con el `codigo_mesa` que se escaneó")
        if self.cifras is not None and self.llave is not None:
            raise ValueError("`cifras` o `llave`, no las dos")
        return self


class EntrarRespuesta(BaseModel):
    """Sesión creada o reanudada y el miembro que la cookie `carta_invitado` identifica."""

    sesion: SesionResumen
    miembro: MiembroRespuesta
    no_subieron: list[UUID] = Field(
        default_factory=list,
        description=(
            "Platillos de `orden` que no subieron a su orden (de baja, agotados o fuera de lo "
            "que se puede pedir, también lo que pase del tope de 40 piezas [supuesto] de "
            "AC-42.22): el teléfono los quita de lo armado y lo dice."
        ),
    )


class MiembroCambios(Entrada):
    """`PATCH /p/miembro`: el alias nuevo (1–24 caracteres, sin datos reales, AC-03.2)."""

    alias: Alias = Field(examples=["Sofía"])


def _sin_default(esquema: dict[str, Any]) -> None:
    esquema.pop("default", None)


class MiembroDeSesion(MiembroRespuesta):
    estado: EstadoMiembro
    unido_en: datetime | None = Field(
        default=None,
        description=(
            "Cuándo se unió (AC-42.15): el teléfono avisa «Entró <alias>» por cada comensal que "
            "aparece con `unido_en` posterior a su propia entrada, con «No lo conozco». Sólo se "
            "duda de quien entró después (AC-42.27): sobre quien entró antes o a la vez, "
            "`no-lo-conozco` responde 409 `ENTRO_ANTES_QUE_TU`."
        ),
        json_schema_extra=_sin_default,
    )
    items: list[ItemDeMiembro] | None = Field(
        default=None,
        description=(
            "Su orden en modo consulta, platillo por platillo (F3-1, AC-09.1): los ítems de su "
            "**orden viva**, la que arma (`estado = armando`) o la confirmada que espera al resto "
            "de la mesa (`estado = listo`). Nunca los de órdenes ya enviadas en una comanda: esos "
            "están en `comandas`. `null` si no tiene orden viva (o es flotante); `[]` si su orden viva "
            "no tiene ítems. Así un miembro con `estado = "
            "armando` e ítems de verdad está armando (`otroArmando` de `fase.ts`, T-3.21)."
        ),
    )


class DudaDeLaMesa(Esquema):
    """Un «No lo conozco» pendiente (AC-42.16). Los dos siguen en la mesa: sus alias están en
    `miembros`."""

    sobre_miembro_id: UUID
    por_miembro_id: UUID
    creada_en: datetime


class NoLoConozcoRespuesta(Esquema):
    """`POST /p/miembros/{miembro_id}/no-lo-conozco` (AC-42.16, AC-42.17): `avisado` (el primero: avisa al personal y pregunta a los demás), `ya_avisado` (el mismo
    comensal otra vez: nada cambia), `retirado` (el segundo confirma y la persona sale con las
    reglas de AC-31.1 y AC-31.2), `con_el_personal` (el segundo confirma pero responde por algo
    de una comanda: no sale y lo decide el personal). Sobre sí mismo, 409 `SOBRE_TI_MISMO`;
    sobre alguien que ya no está en la mesa o de otra mesa, 404; sobre quien entró a la mesa antes
    o a la vez, para avisar o para confirmar, 409 `ENTRO_ANTES_QUE_TU` (AC-42.27)."""

    resultado: Literal["avisado", "ya_avisado", "retirado", "con_el_personal"]


class PlatilloEnLaMesa(Esquema):
    """Un platillo de una cuenta que quedó en la mesa: lo que hace falta para decidir si uno se
    queda con ella. Sin la nota para la cocina ni nada más de quien lo pidió."""

    platillo_id: UUID
    nombre: str = Field(examples=["Cerveza"])
    cantidad: int = Field(ge=1, examples=[2])
    importe_centavos: CentavosCargo = Field(
        description="Lo que esa cuenta debe de este platillo (en la v1, todo su importe)."
    )


class CuentaEnLaMesa(Esquema):
    """La cuenta de alguien que ya no está (`estado = flotante` en `miembros`), con lo que debe
    (AC-31.13, T-4.52). Mientras haya una, ningún comensal cierra la suya (409
    `CUENTA_EN_LA_MESA`). Cualquiera cuyo pago no se haya validado se la puede quedar completa con
    `POST /p/miembros/{miembro_id}/tomar-cuenta` y este `total_centavos` (AC-31.14). Quien se fue
    no dejó propina: no hay ninguna que heredar (AC-31.16)."""

    miembro_id: UUID
    alias: str = Field(examples=["Ana"])
    color_avatar: ColorAvatar
    platillos: list[PlatilloEnLaMesa]
    total_centavos: int = Field(
        gt=0, examples=[13000], description="La suma de `platillos`: nunca 0."
    )


class SesionEstado(BaseModel):
    """`GET /p/sesion`: lo que el sondeo de 3 s pinta (AC-02.3). `yo` es el miembro de la
    cookie; los demás datos son iguales para toda la mesa."""

    id: UUID
    estado: EstadoSesionViva
    mesa: MesaDeSesion
    yo: UUID
    listos: int = Field(ge=0, examples=[1])
    total_miembros: int = Field(
        ge=0,
        le=12,
        examples=[3],
        description=(
            "Los que siguen en la mesa (ni retirados ni flotantes): el «M» de «N de M listos». "
            "Puede ser 0 si el personal quitó o marcó flotantes a todos."
        ),
    )
    miembros: list[MiembroDeSesion] = Field(
        description=(
            "En orden de llegada; el `host` primero. Un retirado no aparece; un flotante sí, con "
            "`estado = flotante` y sin ítems, y no cuenta en `listos` ni en `total_miembros`."
        )
    )
    restaurante: RestauranteDeSesion | None = Field(
        default=None,
        description=(
            "De qué restaurante es la mesa (T-4.145), con lo mismo que `POST /p/sesion/entrar`. "
            "Opcional: una API de antes no lo manda. Si viene, manda sobre lo que el teléfono "
            "tenga guardado: con él se pide el menú."
        ),
        json_schema_extra=_sin_default,
    )
    # Fase 3 (contrato de T-3.0; opcionales hasta que la tarea dueña los llene).
    entrada_cerrada: bool = Field(
        default=False,
        description="AC-33.1: con la entrada cerrada, los miembros siguen pidiendo (T-3.10).",
        # Opcional en el contrato (sin `default` publicado): los tipos generados lo dejan
        # opcional hasta que T-3.10 lo llene, y los datos simulados de la Fase 2 siguen valiendo.
        json_schema_extra=_sin_default,
    )
    ultima_accion_en: datetime | None = Field(
        default=None, description="Hora de la última acción de comensales o personal."
    )
    llamada_en: datetime | None = Field(
        default=None,
        description=(
            "AC-50.15: hora de la última llamada al mesero de la mesa, de cualquiera y aunque ya "
            "la hayan atendido; no dice quién llamó. Nula si nadie ha llamado. Opcional: una API "
            "de antes no la manda."
        ),
        json_schema_extra=_sin_default,
    )
    mi_orden: MiOrden | None = None
    comandas: list[ComandaDeSesion] = Field(default_factory=list)
    cuentas_en_la_mesa: list[CuentaEnLaMesa] = Field(
        default_factory=list,
        description=(
            "Las cuentas de quienes ya no están y todavía deben algo (AC-31.13), en orden de "
            "llegada, iguales para toda la mesa. Con una o más, `POST /p/cuenta/cerrar` responde "
            "409 `CUENTA_EN_LA_MESA`; las que ya estaban cerradas siguen cerradas."
        ),
        json_schema_extra=_sin_default,
    )
    dudas: list[DudaDeLaMesa] = Field(
        default_factory=list,
        description=(
            "«<por> no conoce a <sobre>. ¿Lo sacamos?» (AC-42.16), para los demás comensales: "
            "a `sobre` no le llegan las suyas. Confirmar es `POST /p/miembros/{sobre}/"
            "no-lo-conozco` del segundo (AC-42.17), que sólo puede quien entró antes que "
            "`sobre` (AC-42.27): el teléfono no le pregunta a nadie más. Sólo sale la de un "
            "`por` que entró antes que `sobre`; deja de salir cuando `sobre` o `por` ya no "
            "están en la mesa o el personal toca «Todo bien» de la mesa; ningún reloj la cierra."
        ),
        json_schema_extra=_sin_default,
    )
