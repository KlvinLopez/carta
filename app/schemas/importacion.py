"""Importación del menú desde un PDF (`/api/v1/admin/.../importaciones`, US-25, ADR-014).

`ResultadoImportacion` es a la vez el borrador que guarda `importacion_menu.resultado`, la
salida estructurada que se le pide al modelo (T-1.8) y el cuerpo de `confirmar` tras la
revisión del operador (03 §2.2). Nada entra al menú sin esa confirmación (INV-9).

Todo lo de aquí viene de un PDF ajeno o de un modelo de lenguaje: cada lista y cada texto
tiene tope, y los enteros caben en `INTEGER` (un valor mayor daría 500 al guardar). Topes:

| Qué | Tope | Por qué |
|---|---|---|
| categorías | 100 | una carta real tiene menos de 30 |
| platillos por categoría | 500 | holgado para una carta de 30 páginas |
| variantes por platillo | 20 | chico/mediano/grande, por persona/para compartir… |
| alérgenos, etiquetas sugeridos | 30 cada uno, 40 caracteres | claves cortas (`lacteos`, `vegano`) |
| avisos | 50, 500 caracteres | mensajes al operador |
| nombres | 100 (categoría y variante), 200 (platillo) | los `VARCHAR` de la base |
| descripción | 1000 | párrafo largo de carta |
| `orden`, `pagina` | 0–10 000 y 1–10 000 | ≤ 30 páginas por importación |
| `moneda` | `MXN` o `USD` | ISO 4217, las que la v1 muestra |
| cosas propuestas por platillo | 6, 80 caracteres | se leen de un vistazo (Spec 009) [supuesto] |

Los textos propios (descripción, avisos, claves) quitan antes de validar los caracteres de
control (categoría Unicode `Cc`; la descripción conserva `\n`) y el formato invisible
(`Cf`: marcas bidi, ancho cero; `limpiar_texto` de `comun.py`, única para toda la API): PostgreSQL
rechaza `\u0000` en JSONB y en TEXT (500 al guardar) y las marcas bidi invierten lo que ve el
operador. Sólo se rechaza el texto que queda vacío. Los nombres usan `Nombre100/200` de
`comun.py` (carril de T-1.2, misma regla); hasta entonces el servicio de extracción limpia
todos los textos con `limpiar_texto` antes de validar.
"""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

from pydantic import (
    BeforeValidator,
    Field,
    PlainSerializer,
    StringConstraints,
    ValidationError,
    ValidationInfo,
    WithJsonSchema,
    field_validator,
    model_validator,
)
from pydantic_core import PydanticCustomError

from app.db.models import EstadoImportacion
from app.schemas.comun import (
    PRECIO_MAXIMO,
    Entrada,
    Esquema,
    Nombre100,
    Nombre200,
    limpiar_texto,
    tope_crudo,
)
from app.schemas.menu import NoLoLleva, QueLleva, _cuantizar_precio

Confianza = Literal["alta", "media", "baja"]
MAX_CATEGORIAS = 100
MAX_PLATILLOS = 500
MAX_VARIANTES = 20
MAX_SUGERIDOS = 30
MAX_AVISOS = 50
MAX_POSICION = 10_000
MONEDAS = ("MXN", "USD")
# Total de platillos de un borrador. Se cuenta antes de validar cada platillo (revisión de
# T-1.9, A2): 100 × 500 = 50 000 platillos al máximo tardaban 8 s en validarse en el bucle de
# eventos. Los topes por lista (100 categorías, 500 por categoría) siguen como estaban para no
# cambiar el contrato del asistente; el total es lo que acota el trabajo.
MAX_PLATILLOS_TOTAL = 1000


def _limpiar_con_saltos(valor: object) -> object:
    return limpiar_texto(valor, saltos=True)


Clave = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=40),
    # Al final: envuelven las restricciones y corren antes que ellas, de abajo arriba.
    BeforeValidator(limpiar_texto),
    tope_crudo(40),
]
Aviso = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=500),
    # Al final: envuelven las restricciones y corren antes que ellas, de abajo arriba.
    BeforeValidator(limpiar_texto),
    tope_crudo(500),
]
# El precio se valida como en el alta de platillos (T-1.3): ≥ 0, ≤ `NUMERIC(10,2)`, sin
# notación científica en texto (`"1e3"` es 422) y cuantizado a centavos con `ROUND_HALF_UP`
# (la base redondearía en silencio). Sale como número en JSON, como `Precio` de `comun.py`.
PrecioImportado = Annotated[
    Decimal,
    PlainSerializer(float, return_type=float, when_used="json"),
    Field(ge=0, le=PRECIO_MAXIMO, examples=[145.0]),
    BeforeValidator(_cuantizar_precio),
    WithJsonSchema(
        {"type": "number", "minimum": 0, "maximum": float(PRECIO_MAXIMO), "examples": [145.0]},
        mode="serialization",
    ),
]
Descripcion = Annotated[
    str,
    StringConstraints(strip_whitespace=True, max_length=1000),
    # Al final: envuelven las restricciones y corren antes que ellas, de abajo arriba.
    BeforeValidator(_limpiar_con_saltos),
    tope_crudo(1000),
]


# Los cuatro modelos heredan de `Entrada` (`extra="forbid"`): son también el cuerpo de
# `confirmar` y un campo desconocido es 422 (revisión de T-1.2, B2). La salida estructurada
# del modelo ya pide `additionalProperties: false`.


class VarianteImportada(Entrada):
    nombre: Nombre100
    precio: PrecioImportado


class PlatilloImportado(Entrada):
    nombre: Nombre200
    descripcion: Descripcion | None = None
    # `None` si la carta no muestra precio: el operador lo pone al revisar.
    precio: PrecioImportado | None = None
    precio_confianza: Confianza
    variantes: list[VarianteImportada] = Field(default_factory=list, max_length=MAX_VARIANTES)
    alergenos_sugeridos: list[Clave] = Field(default_factory=list, max_length=MAX_SUGERIDOS)
    etiquetas_sugeridas: list[Clave] = Field(default_factory=list, max_length=MAX_SUGERIDOS)
    pagina: int | None = Field(default=None, ge=1, le=MAX_POSICION)


class CategoriaImportada(Entrada):
    nombre: Nombre100
    orden: int = Field(ge=0, le=MAX_POSICION)
    platillos: list[PlatilloImportado] = Field(max_length=MAX_PLATILLOS)


class ResultadoImportacion(Entrada):
    # Las monedas que la v1 sabe mostrar (revisión B7; antes, cualquier tres mayúsculas).
    moneda: str = Field(default="MXN", pattern=r"^(MXN|USD)$")
    categorias: list[CategoriaImportada] = Field(max_length=MAX_CATEGORIAS)
    avisos: list[Aviso] = Field(default_factory=list, max_length=MAX_AVISOS)

    @model_validator(mode="before")
    @classmethod
    def _tope_total(cls, datos: object) -> object:
        """Cuenta categorías y platillos **antes** de validar cada uno (revisión A2)."""
        if not isinstance(datos, dict):
            return datos
        categorias = datos.get("categorias")
        if not isinstance(categorias, list) or len(categorias) > MAX_CATEGORIAS:
            return datos  # lo rechaza el campo, sin recorrer nada
        total = sum(
            len(c["platillos"])
            for c in categorias
            if isinstance(c, dict) and isinstance(c.get("platillos"), list)
        )
        if total > MAX_PLATILLOS_TOTAL:
            raise PydanticCustomError(
                "demasiados_platillos",
                "Caben hasta {maximo} platillos; reduce la carta a {maximo} platillos.",
                {"maximo": MAX_PLATILLOS_TOTAL},
            )
        return datos


class NoLoLlevaImportado(NoLoLleva):
    """Un «No lo lleva» dado en la revisión. Su platillo todavía no tiene id: se dice por el lugar que
    ocupa en este mismo cuerpo, contando desde 0."""

    categoria: int = Field(ge=0, lt=MAX_CATEGORIAS, strict=True)
    platillo: int = Field(ge=0, lt=MAX_PLATILLOS, strict=True)


# Entre toda la carta [supuesto]: cinco por platillo con los 1000 que caben. El panel manda las primeras
# y por las demás vuelve a preguntar; nunca se queda sin confirmar por esto.
MAX_NO_LO_LLEVA_TOTAL = 5000


# Lo que el modelo supone de un platillo (Spec 009, parte 2) [supuestos]. Seis se leen de un vistazo.
MAX_COSAS = 6
MAX_LETRAS_COSA = 80


class QueLlevaImportado(Entrada):
    """El «¿Qué lleva?» que el dueño dejó en un platillo al revisar. Dice cuál como `NoLoLlevaImportado`."""

    categoria: int = Field(ge=0, lt=MAX_CATEGORIAS, strict=True)
    platillo: int = Field(ge=0, lt=MAX_PLATILLOS, strict=True)
    # El editor de un platillo lo rechaza y dice en qué campo; aquí un tabulador pegado costaría la carta entera.
    que_lleva: Annotated[QueLleva, BeforeValidator(_limpiar_con_saltos), tope_crudo(300)]
    # Cuántas de las propuestas dejó tocadas. Sólo se cuenta en el registro: no se guarda.
    tocadas: int = Field(default=0, ge=0, le=MAX_COSAS, strict=True)


class ConfirmarImportacion(ResultadoImportacion):
    """El borrador revisado y, aparte, lo que el dueño contestó «No lo lleva» (Spec 009, T-4.84) y lo que puso
    en «¿Qué lleva?» (T-4.85).

    **Lo que se añada aquí no entra en `importacion_menu.resultado`** (`importaciones.confirmar` guarda sólo
    los campos de `ResultadoImportacion`): ese borrador rechaza las claves que no conoce y la versión anterior
    daría 500 al abrirlo tras una marcha atrás."""

    no_lo_lleva: list[NoLoLlevaImportado] = Field(
        default_factory=list, max_length=MAX_NO_LO_LLEVA_TOTAL
    )
    que_lleva: list[QueLlevaImportado] = Field(default_factory=list, max_length=MAX_PLATILLOS_TOTAL)


class PropuestaIngredientes(Esquema):
    """Lo que el modelo **supone** que lleva un platillo, por el lugar que ocupa en `resultado`.

    `cosas` es texto de un desconocido (la carta pudo traer una frase plantada): el panel sólo la usa para
    elegir palabras de su lista de alérgenos y pinta esa palabra, nunca ésta (AC-47.24)."""

    categoria: int = Field(ge=0, lt=MAX_CATEGORIAS, strict=True)
    platillo: int = Field(ge=0, lt=MAX_PLATILLOS, strict=True)
    cosas: list[Annotated[str, StringConstraints(min_length=1, max_length=MAX_LETRAS_COSA)]] = (
        Field(min_length=1, max_length=MAX_COSAS)
    )


def _hora(texto: object) -> datetime | None:
    try:
        return datetime.fromisoformat(texto) if isinstance(texto, str) else None
    except ValueError:
        return None


def propuestas_de_la_lectura(
    guardadas: object, iniciado_en: datetime | None
) -> list[PropuestaIngredientes]:
    """Las de `importacion_menu.propuestas` que son de la lectura que empezó en `iniciado_en`.

    Se leen campo por campo: la fila puede ser de antes de la columna, de otra lectura (la versión anterior
    vuelve a leer la carta sin conocerla) o traer otra forma. Lo que no se entiende se deja fuera; nunca
    impide abrir el borrador (AC-47.26)."""
    if not isinstance(guardadas, dict) or iniciado_en is None:
        return []
    if _hora(guardadas.get("iniciado_en")) != iniciado_en:
        return []
    platillos = guardadas.get("platillos")
    propuestas = []
    for uno in platillos if isinstance(platillos, list) else []:
        try:
            propuestas.append(PropuestaIngredientes.model_validate(uno))
        except ValidationError:
            continue
    return propuestas


class ImportacionRespuesta(Esquema):
    """Estado de una importación. Sin `archivo_url` (bucket privado) ni tokens ni modelo."""

    id: UUID
    estado: EstadoImportacion
    archivo_tipo: str
    paginas: int | None = None
    intentos: int
    error_mensaje: str | None = None
    resultado: ResultadoImportacion | None = None
    creado_en: datetime
    iniciado_en: datetime | None = None
    finalizado_en: datetime | None = None
    confirmado_en: datetime | None = None
    # Opcional: una importación de antes no las tiene, y un panel de antes no las conoce (ADR-016).
    # Van al final: se validan con el estado, el borrador y la hora de arriba.
    propuestas: list[PropuestaIngredientes] | None = None

    @field_validator("resultado", mode="before")
    @classmethod
    def _sin_borrador_mientras_se_lee(cls, resultado: object, info: ValidationInfo) -> object:
        """El procesador lo guarda antes de pedir las propuestas; hasta `listo` no hay nada que revisar."""
        return None if info.data.get("estado") is EstadoImportacion.procesando else resultado

    @field_validator("propuestas", mode="before")
    @classmethod
    def _las_de_este_borrador(cls, guardadas: object, info: ValidationInfo) -> object:
        """Sólo con el borrador por revisar, sólo las de su lectura y sólo las que caen en un platillo suyo."""
        borrador = info.data.get("resultado")
        if info.data.get("estado") is not EstadoImportacion.listo or borrador is None:
            return None
        platillos = [len(c.platillos) for c in borrador.categorias]
        return [
            p
            for p in propuestas_de_la_lectura(guardadas, info.data.get("iniciado_en"))
            if p.categoria < len(platillos) and p.platillo < platillos[p.categoria]
        ] or None
