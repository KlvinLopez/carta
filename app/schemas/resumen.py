"""Resumen del restaurante en el panel (T-4.6, `GET /admin/restaurantes/{rid}/resumen`, AC-24.3).

Sólo cuentas: ni importes, ni nadie identificable. Una métrica sin datos es `null`, nunca 0. Las
definiciones y lo que se eligió donde admiten dos lecturas están en `app/services/metricas.py`.
"""

from __future__ import annotations

from datetime import date

from pydantic import Field

from app.schemas.comun import Esquema


class CuentasDelPeriodo(Esquema):
    """Lo que pasó en unos días del restaurante, cada cosa en el día en que pasó."""

    desde: date = Field(description="Primer día, en la zona del restaurante.")
    hasta: date = Field(description="Último día, inclusive.")
    mesas: int = Field(description="Mesas que empezaron (grupos, no mesas físicas).", ge=0)
    comensales: int = Field(
        description="Comensales que entraron a una mesa. Quien sale y vuelve cuenta dos veces: es "
        "anónimo y no hay cómo saber que es la misma persona.",
        ge=0,
    )
    comandas: int = Field(description="Comandas enviadas, también las canceladas.", ge=0)


class MetricasDelRango(Esquema):
    """M1–M4 y G1 (01 §1) con las cuentas de las que salen. M1–M4 son de las mesas que empezaron en
    el rango; G1, de las comandas enviadas en él. M5 es manual y no sale. Las tasas van de 0 a 1."""

    desde: date
    hasta: date
    mesas: int = Field(ge=0)
    mesas_servidas: int | None = Field(description="Las que dio quien pregunta.")
    mesas_con_visita: int = Field(
        description="Mesas con al menos una visita registrada en la analítica.", ge=0
    )
    mesas_que_exploraron: int = Field(
        description="Mesas que abrieron platillos 3 veces o más, sumando a todos sus comensales.",
        ge=0,
    )
    mesas_que_ordenaron: int = Field(description="Mesas que enviaron al menos una comanda.", ge=0)
    comandas: int = Field(ge=0)
    m1_tasa_de_escaneo: float | None = Field(
        description="M1: mesas ÷ `mesas_servidas`. `null` sin ese dato, que sólo sabe el "
        "restaurante. Pasa de 1 si el dato se queda corto."
    )
    m2_exploracion: float | None = Field(
        description="M2: mesas que exploraron ÷ mesas. `null` sin mesas o sin ninguna visita."
    )
    m3_tasa_de_orden: float | None = Field(
        description="M3: mesas que enviaron una comanda ÷ mesas. `null` sin mesas."
    )
    m4_segundos_hasta_comanda: float | None = Field(
        description="M4: mediana de los segundos entre que nace la mesa y su primera comanda, sólo "
        "de las que pidieron. `null` si ninguna pidió."
    )
    g1_comandas_sin_atender: int | None = Field(
        description="G1: comandas que pasaron más de `g1_umbral_minutos` sin que nadie las "
        "atendiera, aunque se atendieran después. `null` si no hubo comandas."
    )
    g1_umbral_minutos: int


class ResumenRestaurante(Esquema):
    zona_horaria: str = Field(description="La zona en la que se cuentan los días.")
    hoy: CuentasDelPeriodo
    semana: CuentasDelPeriodo = Field(description="De lunes a hoy.")
    metricas: MetricasDelRango | None = Field(
        description="Sólo con `desde` y `hasta`; `null` sin ellos."
    )
