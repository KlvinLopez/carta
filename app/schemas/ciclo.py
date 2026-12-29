"""Ciclo de la mesa y cuenta de cada comensal (Spec 001, ADR-017; contrato de T-3.0).

**Dinero en centavos enteros** (Spec 001 §7: la cuenta se calcula sobre el reparto del cargo, en
centavos, y el resto del redondeo va a la última fila). El precio nunca viene del cliente
(regla dura 4): ningún cuerpo de entrada lleva precio, monto, descuento ni cupón (AC-37.11). El
`total_visto_centavos` de «validar el pago» (AC-29.16) no es un monto que se guarde o se use: sólo
se compara con el total que calcula el servidor.
La propina es un **dato declarado** por el comensal, nunca dinero que Carta reciba, guarde o
reparta (AC-37.9); el personal ve el consumo, la propina y el total a cobrar, que nunca baja del
consumo (AC-37.6).

**Sin datos del comensal en las marcas ni en la propina** (AC-35.5, regla dura 10): ni alias, ni
IP, ni cookie. El autor de un paso es «comensal», «sistema» o el nombre de la persona del
personal o del operador que lo hizo (que es del restaurante, no del comensal). Al comensal, un
operador le sale como `EL_ENCARGADO` (AC-29.17): el nombre de su cuenta es sólo para el
restaurante.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field, model_validator

from app.schemas.comun import Entrada, Esquema, Precio

# Centavos: `INTEGER` en la base (≤ 21 millones de pesos por cuenta, de sobra).
TOTAL_MAXIMO_CENTAVOS = 2_000_000_000
Centavos = Annotated[int, Field(ge=0, le=TOTAL_MAXIMO_CENTAVOS, examples=[48000])]
# El total que la persona vio al validar el pago (AC-29.16): la cota de `total_a_cobrar_centavos`,
# y estricto como la propina (`528.0` o `"52800"` son 422).
CentavosVistos = Annotated[
    int, Field(ge=0, le=TOTAL_MAXIMO_CENTAVOS, strict=True, examples=[52800])
]
# La propina que declara el comensal: hasta 1 millón de pesos [supuesto: muy por encima de
# cualquier cuenta real]. No basta para que consumo + propina quepa siempre en el total
# (`Centavos`, ≤ 2e9; un consumo de 1,950,000,000 centavos más la propina máxima se pasa): el
# servicio de T-3.8 responde 422 cuando el total pasa el tope (ronda de revisión de T-3.0, C4).
PROPINA_MAXIMA_CENTAVOS = 100_000_000
# Estricto (ronda de revisión de T-3.8, B3): `true`, `"100"` o `100.0` son 422, no 1 o 100.
CentavosPropina = Annotated[
    int, Field(ge=0, le=PROPINA_MAXIMA_CENTAVOS, strict=True, examples=[7200])
]
# Un cargo solo: hasta `NUMERIC(10,2)` (9 999 999 999 centavos), lo más que la base admite en
# `item_orden.subtotal`. Una partida cancelada por el personal no suma a la cuenta pero se muestra
# (A1 de la ronda de T-3.8: con el tope de `Centavos`, un ítem caro cancelado daba 500).
CentavosCargo = Annotated[int, Field(ge=0, le=9_999_999_999, examples=[48000])]

# La mesa vista por el personal: `abierta` agrupa los `activa`/`lista_para_enviar` de la base;
# «limpia» y «liberada» terminan la sesión y la mesa vuelve a `libre` (Spec 001 §0).
EstadoMesa = Literal["libre", "abierta", "cuenta_cerrada", "pagada"]
# La cuenta de un comensal (Spec 001 §0): `pidiendo` es el `activo` de la base.
EstadoCuenta = Literal["pidiendo", "cuenta_cerrada", "pagada", "flotante", "retirado"]
TipoAutor = Literal["comensal", "personal", "operador", "sistema"]
PasoCiclo = Literal[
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
    # Del historial de antes de T-4.26, que retiró las solicitudes de entrada (Spec 004, A14):
    # ya nadie las escribe, pero el historial de una mesa vieja todavía puede traerlas.
    "solicitud_aprobada",
    "solicitud_rechazada",
]
EstadoPartida = Literal["vigente", "cancelado_personal"]
OrigenPartida = Literal["comensal", "personal"]

# Cómo le sale al comensal un autor de tipo `operador`, sea el dueño o un gerente (AC-29.17,
# registro B3).
EL_ENCARGADO = "El encargado"


class Autor(Esquema):
    """Quién hizo un paso. `nombre` sólo para el personal o el operador (p. ej. «Marisol»):
    nunca el alias del comensal. En lo que lee el comensal, un `operador` se llama siempre
    «El encargado» (AC-29.17); el personal y el panel reciben su nombre real."""

    tipo: TipoAutor
    nombre: str | None = Field(default=None, examples=["Marisol"])

    @model_validator(mode="after")
    def _sin_nombre_del_comensal(self) -> Autor:
        # AC-35.5: del comensal (o del sistema) no sale ningún nombre, ni su alias.
        if self.nombre is not None and self.tipo not in ("personal", "operador"):
            raise ValueError("Sólo el personal o el operador llevan nombre.")
        return self


class AccionRegistrada(Esquema):
    """Cuándo y quién (AC-29.8, AC-31.3: «Marisol cerró tu cuenta»)."""

    en: datetime
    por: Autor


class Responsable(Esquema):
    """Una fila del reparto del cargo (Spec 001 §7). En la v1 siempre una, al 100 %."""

    miembro_id: UUID
    parte_pb: int = Field(
        ge=1, le=10000, examples=[10000], description="Parte en puntos base (10000 = 100 %)."
    )
    importe_centavos: CentavosCargo


class Partida(Esquema):
    """Un cargo de la cuenta: quién lo pidió y quién responde (en la v1, la misma persona)."""

    item_id: UUID
    platillo_id: UUID
    nombre: str = Field(examples=["Enchiladas suizas"])
    cantidad: int = Field(ge=1, examples=[2])
    notas: str | None = Field(
        default=None,
        description="Nota para la cocina. En la cuenta que lee un comensal, sólo en lo que pidió "
        "él: `null` en lo que era de otra persona, tenga nota o no (T-4.52).",
    )
    precio_unitario: Precio
    subtotal_centavos: CentavosCargo
    pidio: UUID | None = Field(description="Miembro que lo pidió.")
    ronda: int | None = Field(
        default=None,
        ge=1,
        description="Ronda de la mesa en que salió (la `secuencia` de su comanda, AC-12.7). "
        "`null` mientras la orden esté confirmada y sin enviar.",
    )
    origen: OrigenPartida = "comensal"
    estado: EstadoPartida = "vigente"
    cancelada: AccionRegistrada | None = Field(
        default=None, description="Si el personal la canceló: cuándo y quién (AC-31.5)."
    )
    responde: list[Responsable]


class CuentaComensal(Esquema):
    """La cuenta de un comensal: un **total estimado**, no comprobante (Spec 001 §6).

    `consumo_centavos` suma las partidas vigentes según el reparto; la propina es `null`
    mientras no se declare (el personal ve 0, AC-37.6); `total_a_cobrar_centavos` = consumo +
    propina, nunca menos que el consumo."""

    miembro_id: UUID
    estado: EstadoCuenta
    partidas: list[Partida]
    consumo_centavos: Centavos
    propina_centavos: Centavos | None = None
    total_a_cobrar_centavos: Centavos
    cerrada: AccionRegistrada | None = None
    aviso_pagado_en: datetime | None = Field(
        default=None, description="«Ya pagué»: sólo un aviso al personal (AC-29.7)."
    )
    pago_validado: AccionRegistrada | None = Field(
        default=None, description="Quién validó el pago; a esa persona se anota la propina."
    )


class PropinaDeclarada(Entrada):
    """`PUT /p/cuenta/propina`: cambiar la propina declarada hasta que el personal valide el
    pago (AC-37.8). Sólo el monto calculado en el teléfono sobre el consumo (AC-37.4)."""

    propina_centavos: CentavosPropina


class CerrarMiCuenta(Entrada):
    """`POST /p/cuenta/cerrar` (AC-29.3, AC-37.5). Con ítems sin confirmar, 409
    `PENDIENTES_SIN_CONFIRMAR` salvo que diga qué hacer con ellos."""

    propina_centavos: CentavosPropina | None = Field(
        default=None, description="Propina declarada; `null` = sin propina elegida."
    )
    pendientes: Literal["confirmar", "descartar"] | None = None


class TomarCuenta(Entrada):
    """`POST /p/miembros/{miembro_id}/tomar-cuenta`, «Yo pago la de Ana» (AC-31.14, T-4.52): el
    total de la cuenta que quedó en la mesa **tal como la persona lo vio** al confirmar
    (`total_centavos` de `SesionEstado.cuentas_en_la_mesa`). Obligatorio: el servidor sólo lo
    compara con el que él calcula y, si no es el mismo, no pasa nada (409 `TOTAL_CAMBIADO`)."""

    total_visto_centavos: CentavosVistos


class MarcaTiempo(Esquema):
    """Un paso del ciclo con hora y autor, sin sobrescribir (AC-35.1, AC-35.2). Sin alias,
    IP ni cookie (AC-35.5).

    Con autor `comensal`, `miembro_id` no siempre es quien actuó: si Beto se queda con la cuenta
    de Ana (AC-31.14), `cuenta_pasada` y `comensal_retirado` llevan la de Ana. Quién la tomó lo
    dice el movimiento (`movimiento_cargo.propuesto_por_miembro_id`), no la marca."""

    paso: PasoCiclo
    ocurrido_en: datetime
    autor: Autor
    miembro_id: UUID | None = Field(
        default=None, description="Cuenta a la que se refiere el paso, no quién lo hizo."
    )
    comanda_id: UUID | None = None
