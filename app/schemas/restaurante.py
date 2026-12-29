"""Restaurante visto por su operador (`/api/v1/admin/restaurantes`, US-15)."""

from __future__ import annotations

import re
from datetime import datetime
from typing import Annotated, Any, Literal
from urllib.parse import urlsplit
from uuid import UUID

from pydantic import AfterValidator, Field, StringConstraints, computed_field, model_validator
from pydantic_core import PydanticCustomError

from app.core.enlaces import url_del_personal
from app.core.markdown_legal import un_renglon
from app.schemas.comun import (
    SIN_CONTROL,
    SIN_CONTROL_SALVO_SALTOS,
    Entrada,
    Esquema,
    Nombre200,
)
from app.schemas.horario import Horario, HorarioCambios, HorarioRestaurante
from app.schemas.sin_movimiento import (
    MesasSinMovimiento,
    MesasSinMovimientoCambios,
    sin_default,
)
from app.schemas.terminos import TerminosDelRestaurante

Tema = Literal["vino", "verde", "azul", "ocre", "cafe"]
# Cómo se entra a una mesa (T-4.22, Spec 004, AC-42.13, AC-42.14).
VarianteEntrada = Literal["segura", "comoda"]
DESCRIPCION_VARIANTE = (
    "Cómo se entra a una mesa (Spec 004): `segura` (por omisión), sólo con la llave que da "
    "alguien de la sala; `comoda`, también con «Unirme» mientras la mesa es nueva (20 min o la "
    "primera comanda atendida, AC-42.13). El cambio aplica a la siguiente persona que se une, "
    "no a quien ya está en una mesa (AC-42.14)."
)


class RestauranteRespuesta(Esquema):
    """Lo que el panel muestra de un restaurante. Sin `plan` (sin uso en v1); el horario sale
    ya en la forma de `Horario` (la columna `horarios` guarda `{}` cuando no hay)."""

    id: UUID
    nombre: str
    slug: str
    direccion: str | None = None
    telefono: str | None = None
    email: str | None = None
    logo_url: str | None = None
    tema: Tema
    activo: bool
    creado_en: datetime
    horario: HorarioRestaurante
    variante_entrada: VarianteEntrada = Field(default="segura", description=DESCRIPCION_VARIANTE)
    mesas_sin_movimiento: MesasSinMovimiento | None = Field(
        default=None,
        description=(
            "Los tiempos de amarillo, rojo, revisar y cerrar primero, y qué zonas suenan (T-4.55, "
            "AC-30.15). El servidor siempre los manda; opcional en el contrato."
        ),
        json_schema_extra=sin_default,
    )
    terminos: TerminosDelRestaurante | None = Field(
        default=None,
        description=(
            "Si le falta aceptar los términos (T-4.116, AC-49.19). Sólo va si quien pregunta es su "
            "propietario y los textos están publicados; si no, el campo no está."
        ),
        json_schema_extra=sin_default,
        exclude_if=lambda valor: valor is None,
    )

    @computed_field(  # type: ignore[prop-decorator]
        description=(
            "`https://{DOMINIO}/staff/{slug}`: la entrada del personal, en la dirección de la "
            "carta. El panel la enseña y la copia tal cual: vive en otra dirección (AC-43.9)."
        )
    )
    @property
    def enlace_personal(self) -> str:
        return url_del_personal(self.slug)

    @model_validator(mode="before")
    @classmethod
    def _horario_desde_el_modelo(cls, datos: Any) -> Any:
        """El modelo ORM guarda `horarios` (JSONB) y `zona_horaria` sueltos: se agrupan en
        `horario` (T-3.19); `fuera_de_horario` ya no se publica (T-4.26). Un JSON ilegible se
        muestra como sin horario (la evaluación al escanear hace lo mismo).
        `mesas_sin_movimiento` y `terminos` viven en otras tablas: los pone la ruta."""
        if isinstance(datos, dict) or not hasattr(datos, "horarios"):
            return datos
        try:
            horario = Horario.model_validate(datos.horarios) if datos.horarios else None
        except ValueError:
            horario = None
        de_otro_sitio = {"horario", "mesas_sin_movimiento", "terminos"}
        campos = {
            nombre: getattr(datos, nombre)
            for nombre in cls.model_fields
            if nombre not in de_otro_sitio
        }
        campos["horario"] = {"horario": horario, "zona_horaria": datos.zona_horaria}
        return campos


# ---------------------------------------------------------------------------
# Entradas (T-1.2). Ninguna lleva `restaurante_id`, `plan`, `horarios` ni `activo`: el
# restaurante sale de la ruta (regla dura 5) y el resto no lo decide el operador en la v1;
# mandarlos es 422 (`Entrada`, `extra="forbid"`).
# Los topes espejan las columnas y los CHECK de la base para que un exceso sea 422 y no 500.
# ---------------------------------------------------------------------------

PATRON_SLUG = r"^[a-z0-9]+(?:-[a-z0-9]+)*$"
LARGO_MAXIMO_SLUG = 60
# El `slug` va en URLs públicas (`/m/...`, `/staff/<slug>`) y en enlaces que se comparten:
# nada que se confunda con una ruta de la aplicación o con la marca (revisión de T-1.2, B3).
SLUGS_RESERVADOS = frozenset(
    {
        "admin",
        "api",
        "m",
        "staff",
        "assets",
        "fonts",
        "health",
        "ready",
        "static",
        "carta",
        "docs",
        "redoc",
        "openapi",
        "acerca",
        "privacidad",
        "terminos",
        "derechos-de-autor",
    }
)


def _no_reservado(slug: str) -> str:
    if slug in SLUGS_RESERVADOS:
        raise ValueError("esa dirección está reservada")
    return slug


# Qué teléfono se puede marcar (T-4.110, AC-48.11): cifras, con un «+» al principio y los
# separadores de siempre. Sin letras ni extensión, que `tel:` no sabe marcar. La misma regla vive
# en `frontend/src/compartido/telefono.ts`; las atan los casos de `tests/fixtures/telefonos.json`.
_COMO_SE_ESCRIBE_UN_TELEFONO = re.compile(r"\(?\+?[0-9 \u00a0\u2009\u202f().\-\u2010\u2011\u2013]+")
CIFRAS_MINIMAS_DE_UN_TELEFONO = 7  # [supuesto] menos no es un número al que se llame
CIFRAS_MAXIMAS_DE_UN_TELEFONO = 15  # UIT-T E.164


def numero_para_marcar(texto: str) -> str | None:
    """Lo que va en `tel:`: las cifras y, si el dueño lo escribió, el «+». `None` si ese texto no
    se puede marcar."""
    if not _COMO_SE_ESCRIBE_UN_TELEFONO.fullmatch(texto):
        return None
    cifras = "".join(c for c in texto if "0" <= c <= "9")
    if not CIFRAS_MINIMAS_DE_UN_TELEFONO <= len(cifras) <= CIFRAS_MAXIMAS_DE_UN_TELEFONO:
        return None
    return ("+" if texto.lstrip("(").startswith("+") else "") + cifras


def _marcable(telefono: str) -> str:
    """Sólo en la entrada: lo guardado antes de la regla se sigue leyendo. Vacío = sin teléfono."""
    if telefono and numero_para_marcar(telefono) is None:
        raise ValueError("escribe un teléfono que se pueda marcar: sólo el número, sin extensión")
    return telefono


def _url_https(url: str) -> str:
    """Sólo `https://host/...`: nada de `javascript:`, `data:`, `http:` ni credenciales
    (revisión de T-1.2, B1). T-1.4 la restringe al origen de R2 al subir el logo."""
    partes = urlsplit(url)
    if partes.scheme != "https" or not partes.hostname or "@" in partes.netloc:
        raise ValueError("el logo debe ser una URL https")
    return url


Slug = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, min_length=2, max_length=LARGO_MAXIMO_SLUG, pattern=PATRON_SLUG
    ),
    AfterValidator(_no_reservado),
]
Telefono = Annotated[
    str,
    StringConstraints(strip_whitespace=True, max_length=20),
    SIN_CONTROL,
    AfterValidator(_marcable),
]
Correo = Annotated[str, StringConstraints(strip_whitespace=True, max_length=200), SIN_CONTROL]
UrlLogo = Annotated[
    str,
    StringConstraints(strip_whitespace=True, max_length=500),
    SIN_CONTROL,
    AfterValidator(_url_https),
]
Direccion = Annotated[
    str, StringConstraints(strip_whitespace=True, max_length=500), SIN_CONTROL_SALVO_SALTOS
]


def _que_se_lea(nombre: str) -> str:
    """Un nombre de sólo comas queda vacío donde se escribe en un renglón: el aviso del personal no
    se puede armar y su equipo se queda sin él (T-4.115). Sólo en la entrada."""
    if not un_renglon(nombre):
        raise PydanticCustomError(
            "nombre_sin_letras",
            "Escribe el nombre de tu restaurante: con sólo comas se queda vacío.",
        )
    return nombre


NombreDeRestaurante = Annotated[Nombre200, AfterValidator(_que_se_lea)]


class RestauranteCrear(Entrada):
    """`POST /admin/restaurantes`. Sin `slug`, se deriva del nombre (único, con sufijo)."""

    nombre: NombreDeRestaurante
    slug: Slug | None = Field(
        default=None, description="Si ya existe, 409 `CONFLICTO`. Sin él se deriva del nombre."
    )
    direccion: Direccion | None = None
    telefono: Telefono | None = None
    email: Correo | None = None
    tema: Tema = "vino"


class RestauranteCambios(Entrada):
    """`PATCH /admin/restaurantes/{rid}`: sólo los campos enviados cambian."""

    nombre: NombreDeRestaurante | None = None
    slug: Slug | None = None
    direccion: Direccion | None = None
    telefono: Telefono | None = None
    email: Correo | None = None
    logo_url: UrlLogo | None = None
    tema: Tema | None = None
    horario: HorarioCambios | None = Field(
        default=None, description="Parcial: sólo cambia lo que el cuerpo trae (T-3.19, US-38)."
    )
    variante_entrada: VarianteEntrada | None = Field(default=None, description=DESCRIPCION_VARIANTE)
    mesas_sin_movimiento: MesasSinMovimientoCambios | None = Field(
        default=None,
        description=(
            "Parcial: sólo cambia lo que el cuerpo trae. Con lo ya guardado, los tiempos tienen que "
            "quedar de menor a mayor: amarillo, rojo, revisar y cerrar primero; si no, 422 y no "
            "cambia nada (T-4.55, AC-30.15)."
        ),
    )

    @model_validator(mode="after")
    def _sin_nulos_en_obligatorios(self) -> RestauranteCambios:
        for campo in (
            "nombre",
            "slug",
            "tema",
            "horario",
            "variante_entrada",
            "mesas_sin_movimiento",
        ):
            if campo in self.model_fields_set and getattr(self, campo) is None:
                raise ValueError(f"{campo} no puede ser nulo")
        return self
