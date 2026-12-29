"""Los textos legales que las pantallas pintan (ADR-027 §2 y §4, T-4.112).

Un texto llega en bloques, y cada bloque en trozos: la pantalla (`compartido/textos/TextoLegal.tsx`)
los pinta como texto, sin HTML. Con los textos sin publicar, `publicados` es `false` y todo lo demás
es `null`: la pantalla se porta como si no existieran y no pregunta más (AC-49.5).
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Annotated, Literal

from pydantic import BaseModel, Field

from app.core.markdown_legal import Cita, Elemento, Lista, Parrafo, Tabla, Titulo, Trozos


class TrozoTexto(BaseModel):
    """Un tramo de texto con un mismo formato. `enlace` es una ruta de Carta (`/privacidad`) o una
    dirección `https://`; la pantalla lo abre en otra pestaña."""

    texto: str
    negrita: bool
    enlace: str | None


class BloqueTitulo(BaseModel):
    tipo: Literal["titulo"]
    nivel: int = Field(ge=1, le=3)
    trozos: list[TrozoTexto]


class BloqueParrafo(BaseModel):
    tipo: Literal["parrafo"]
    trozos: list[TrozoTexto]


class BloqueCita(BaseModel):
    tipo: Literal["cita"]
    trozos: list[TrozoTexto]


class BloqueLista(BaseModel):
    tipo: Literal["lista"]
    ordenada: bool
    elementos: list[list[TrozoTexto]]


class BloqueTabla(BaseModel):
    tipo: Literal["tabla"]
    encabezado: list[list[TrozoTexto]]
    filas: list[list[list[TrozoTexto]]]


BloqueTexto = Annotated[
    BloqueTitulo | BloqueParrafo | BloqueCita | BloqueLista | BloqueTabla,
    Field(discriminator="tipo"),
]


class AvisoCorto(BaseModel):
    """Un aviso corto con los datos puestos. `version` es la que la pantalla dice haber enseñado
    (`X-Carta-Conteo: aviso/<version>`)."""

    version: int = Field(ge=1)
    bloques: list[BloqueTexto]


class TextosComensal(BaseModel):
    """Lo que la carta enseña a quien come."""

    publicados: bool
    en_revision: bool = Field(
        description="Algún texto es una copia sin fecha (nunca en producción): la pantalla dice "
        "«Texto en revisión: todavía no vale»."
    )
    aviso: AvisoCorto | None
    al_unirse: list[TrozoTexto] | None = Field(description="Junto al botón para unirse.")
    bajo_la_nota: list[TrozoTexto] | None = Field(description="Bajo la nota para la cocina.")


class TextosDueno(BaseModel):
    """Lo que el panel enseña antes de que haya sesión y al crear un restaurante."""

    publicados: bool
    en_revision: bool
    aviso: AvisoCorto | None
    acepto_al_crear: list[TrozoTexto] | None = Field(description="Junto a «Acepto y sigo».")
    version_terminos: int | None = Field(
        ge=1, description="La versión de los términos que se acepta con ese botón."
    )


class AvisoDeTextos(BaseModel):
    """Algo que quien abre el panel tiene que leer o aceptar (`app.services.avisos_legales`)."""

    tipo: Literal[
        "falta_aceptar",
        "nuevos_piden_aceptarse",
        "antes_de_que_cambien",
        "cambia_un_proveedor",
        "cambio_un_proveedor",
        "uso_nuevo",
    ]
    clave: str = Field(
        description="Estable: con ella recuerda el aparato que ya se dio por leído. No dice de quién ni qué."
    )
    bloques: list[BloqueTexto]
    acepta: int | None = Field(
        ge=1,
        description="La versión de los términos que se acepta con su botón, la que se manda en "
        "`X-Carta-Acepto: terminos/<versión>`. `null`: no se acepta nada, se da por leído.",
    )
    pagina: str | None = Field(description="Dónde está completa la versión de la que habla.")
    pagina_aceptada: str | None = Field(
        description="Dónde están los términos que le siguen valiendo mientras no acepte los nuevos."
    )


class AvisosDeTextos(BaseModel):
    """Lo que falta leer o aceptar en un restaurante, lo que pide aceptarse primero. Vacío con los
    textos sin publicar."""

    en_revision: bool
    avisos: list[AvisoDeTextos]


def trozos_de(trozos: Trozos) -> list[TrozoTexto]:
    return [TrozoTexto(texto=t.texto, negrita=t.negrita, enlace=t.enlace) for t in trozos]


def bloques_de(elementos: Sequence[Elemento]) -> list[BloqueTexto]:
    bloques: list[BloqueTexto] = []
    for elemento in elementos:
        if isinstance(elemento, Titulo):
            bloques.append(
                BloqueTitulo(tipo="titulo", nivel=elemento.nivel, trozos=trozos_de(elemento.trozos))
            )
        elif isinstance(elemento, Parrafo):
            bloques.append(BloqueParrafo(tipo="parrafo", trozos=trozos_de(elemento.trozos)))
        elif isinstance(elemento, Cita):
            bloques.append(BloqueCita(tipo="cita", trozos=trozos_de(elemento.trozos)))
        elif isinstance(elemento, Lista):
            bloques.append(
                BloqueLista(
                    tipo="lista",
                    ordenada=elemento.ordenada,
                    elementos=[trozos_de(e) for e in elemento.elementos],
                )
            )
        else:
            assert isinstance(elemento, Tabla)
            bloques.append(
                BloqueTabla(
                    tipo="tabla",
                    encabezado=[trozos_de(c) for c in elemento.encabezado],
                    filas=[[trozos_de(c) for c in fila] for fila in elemento.filas],
                )
            )
    return bloques
