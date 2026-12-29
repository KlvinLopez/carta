"""Configuración de la aplicación, leída de variables de entorno.

Única fuente de verdad de la configuración. Nadie más define `Settings`.
"""

from __future__ import annotations

import ipaddress
import logging
import re
from typing import Literal

from pydantic import (
    AliasChoices,
    Field,
    SecretStr,
    ValidationInfo,
    field_validator,
    model_validator,
)
from pydantic_settings import BaseSettings, SettingsConfigDict

log = logging.getLogger(__name__)

Entorno = Literal["desarrollo", "pruebas", "staging", "produccion"]
ModoTrustedTypes = Literal["exigir", "informar", "apagado"]

# Valores que aparecen en ejemplos y plantillas; jamás válidos fuera de desarrollo.
SECRETOS_DE_EJEMPLO = frozenset(
    {
        "dev-secret-key",
        "cambia-este-secreto-en-produccion",
        "your-super-secret-key-change-in-production",
        "solo-para-desarrollo-local-no-usar-en-produccion-0123456789",
        # La de .github/workflows/ci.yml: es pública, así que no sirve fuera de pruebas.
        "clave-solo-para-ci-de-github-actions-sin-valor-real-0123456789",
        # Los del secreto del borde que están en el repositorio (pruebas, revisión de T-2.8 C1).
        "secreto-de-pruebas-del-borde-0123456789",
        "valor-del-borde-que-jamas-debe-verse-0123456789",
    }
)
SECRET_KEY_LONGITUD_MINIMA = 32
# Caracteres distintos como mínimo (T-4.1): rechaza una llave larga pero trivial («aaaa…»,
# «abab…»). `openssl rand -hex 32` da hasta 16 distintos y `-base64 32` unos 27, así que las dos
# formas de la guía pasan con holgura.
SECRET_KEY_DISTINTOS_MINIMOS = 10
LIMITE_ADMIN_POR_IP_SPEC = 600  # 04_API_Spec §1.5, «Global por IP, /admin/**»

# Las seis variables de R2: todas o ninguna (T-1.4).
VARIABLES_R2 = (
    "R2_ENDPOINT",
    "R2_ACCESS_KEY_ID",
    "R2_SECRET_ACCESS_KEY",
    "R2_BUCKET_PUBLICO",
    "R2_BUCKET_PRIVADO",
    "R2_URL_PUBLICA",
)


# Plazos de las líneas de avisos fijados por el ADR-018 (T-3.20).
LATIDO_ADR_S = 25.0
VIDA_LINEA_ADR_S = 600.0
VENTANA_MIN_ADR_S = 5
LATIDO_CON_VERSION_ADR = True
# Pase del comensal: horas sin usarse antes de caducar (ADR-017 punto 4, T-3.12).
SIN_USO_ADR_H = 24

# Lo que una regla de Cloudflare pone como valor fijo de una cabecera sin sorpresas: ASCII
# visible, sin espacios ni comas (T-2.8).
SECRETO_DEL_BORDE_VALIDO = re.compile(r"[A-Za-z0-9+/=_-]{32,256}")
# [supuesto] Caracteres distintos mínimos: descarta los triviales («a» × 32, «abab…»); uno de
# `openssl rand -hex 32` tiene casi siempre los 16 dígitos hexadecimales (revisión de T-2.8, C1).
SECRETO_DEL_BORDE_DISTINTOS = 8

# Host con puerto opcional: sin esquema, sin `/`, sin espacios.
DOMINIO_VALIDO = re.compile(r"[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?")
EJEMPLOS_DE_DOMINIO = {"DOMINIO": "carta.cooking", "DOMINIO_PANEL": "panel.carta.cooking"}


def sin_puerto(dominio: str) -> str:
    """El nombre solo: `localhost:8000` → `localhost`. Es lo que se compara con el `Host`."""
    return dominio.rsplit(":", 1)[0] if ":" in dominio else dominio


def _es_publico(dominio: str) -> bool:
    host = sin_puerto(dominio)
    try:
        return ipaddress.ip_address(host).is_global
    except ValueError:
        return "." in host and not host.endswith((".localhost", ".local", ".internal"))


def _dominio_registrado(dominio: str) -> str:
    """Las dos últimas etiquetas: `panel.carta.cooking` → `carta.cooking`. Basta para cazar una
    errata; con un sufijo de dos (`.com.mx`) sólo compararía el sufijo."""
    return ".".join(sin_puerto(dominio).split(".")[-2:])


class Settings(BaseSettings):
    """Variables de entorno de Carta. Ver `.env.example` para la lista comentada."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=True,
        extra="ignore",
        # Un `ValidationError` al arrancar no imprime `input_value`: llevaría la cola de un
        # secreto (`R2_SECRET_ACCESS_KEY`, `ANTHROPIC_API_KEY`…) al log del despliegue
        # (revisión de T-1.4, A4).
        hide_input_in_errors=True,
    )

    ENTORNO: Entorno = "desarrollo"
    DOMINIO: str = "localhost"
    # La dirección del panel del dueño (ADR-023): la misma imagen contesta en las dos y
    # `app.core.sitios` reparte por `Host`. Obligatoria y pública en staging y producción, y
    # nunca igual a `DOMINIO`.
    DOMINIO_PANEL: str = "panel.localhost"
    # «Ningún texto se convierte en código» (ADR-023 §8, T-4.42), una orden al navegador en las dos
    # direcciones. Sin la variable se exige; con otro valor, o vacía, la API no arranca: olvidarla o
    # escribirla mal no deja la protección apagada. `informar` es la marcha atrás sin desplegar código.
    TRUSTED_TYPES: ModoTrustedTypes = "exigir"

    # Base de datos
    DATABASE_URL: str = "postgresql+asyncpg://carta:carta_dev_password@localhost:5432/carta_db"
    # Base que migran y vacían las pruebas (`tests/bd_pruebas.py`); la aplicación no la usa.
    TEST_DATABASE_URL: str | None = None
    DATABASE_ECHO: bool = False
    DB_POOL_SIZE: int = 10
    DB_MAX_OVERFLOW: int = 10

    # Firma de cookies y tokens
    SECRET_KEY: str = "dev-secret-key"
    JWT_ALGORITMO: str = "HS256"
    # Pase del comensal (ADR-017 punto 4, T-3.12): caduca tras estas horas **sin usarse**.
    # Cotas (ronda de la maestra, C3): 0 mataba el pase al instante y uno enorme desbordaba
    # `datetime` (500 en `entrar`); fuera de `ENTORNO=pruebas` sólo vale el del ADR.
    INVITADO_SIN_USO_HORAS: int = Field(SIN_USO_ADR_H, ge=1, le=72)
    PERSONAL_VIGENCIA_HORAS: int = 12

    # Almacenamiento de archivos (S3 compatible: Cloudflare R2, ADR-012; T-1.4). Sin endpoint
    # = carpeta local (`ALMACEN_LOCAL_RUTA`), sólo en desarrollo y pruebas: dentro de la imagen
    # `/app` es de root y de sólo lectura, así que en staging y producción las seis `R2_*`
    # son obligatorias y el arranque falla sin ellas. Vacías (como en `.env.example`) = sin R2.
    # `R2_URL_PUBLICA` es el origen del bucket público (`https://img.<dominio>`, 02 §4).
    R2_ENDPOINT: str | None = None
    R2_ACCESS_KEY_ID: str | None = None
    R2_SECRET_ACCESS_KEY: SecretStr | None = None  # ni `repr(settings)` ni Sentry la muestran
    R2_BUCKET_PUBLICO: str | None = None
    R2_BUCKET_PRIVADO: str | None = None
    R2_URL_PUBLICA: str | None = None
    ALMACEN_LOCAL_RUTA: str = "./datos"

    # Importación de menús (API de Claude)
    # `SecretStr`: ni `repr(settings)` ni Sentry la muestran; vacía = importación apagada.
    ANTHROPIC_API_KEY: SecretStr | None = None
    IMPORTACION_MODELO: str = "claude-opus-5-5"

    # Operadores (Firebase Auth). Sin proyecto, ningún token de operador es válido.
    FIREBASE_PROJECT_ID: str | None = None
    # Orígenes que el SDK web de Firebase Auth necesita en la CSP (02 §12), separados por
    # espacios o comas; sólo `https://host[:puerto]`. Vacíos = la política de 02 §12 tal cual.
    # Valores de staging en 04 §11 (fila T-1.2).
    FIREBASE_CSP_CONNECT_SRC: str = ""
    FIREBASE_CSP_SCRIPT_SRC: str = ""
    FIREBASE_CSP_FRAME_SRC: str = ""

    # Purga del menú público en Cloudflare al editarlo (T-1.3, 02 §4). Sin las dos, sólo se
    # invalida la caché en proceso y el borde sirve lo viejo hasta su `s-maxage` (30 s).
    # El token sólo necesita el permiso «Zone · Cache Purge» de esa zona.
    # El id de zona va dentro de la URL de la API: 32 hex, nada más (revisión de T-1.3, B2).
    CLOUDFLARE_ZONE_ID: str | None = Field(None, pattern=r"^[0-9a-f]{32}$")
    CLOUDFLARE_API_TOKEN: SecretStr | None = None

    # Cabecera secreta del borde (T-2.8): la regla de transformación de Cloudflare añade
    # `X-Carta-Borde: <este valor>` a cada petición y sólo entonces la API cree en
    # `CF-Connecting-IP` para el límite por IP y el `ip_hash`. Uno distinto por environment,
    # sellado en la plataforma (guía en `deploy/README.md`). Vacío = la IP es el par de la
    # conexión: sólo en desarrollo y pruebas; en staging y producción el arranque falla sin él.
    SECRETO_DEL_BORDE: SecretStr | None = None
    # Sólo mientras se rota (guía, paso K.7): el valor nuevo, que la API acepta junto al vigente
    # para que ningún comensal caiga en el cubo «directo» durante el cambio. Vacío fuera de eso.
    SECRETO_DEL_BORDE_NUEVO: SecretStr | None = None

    # Observabilidad (T-4.2). Sin DSN, Sentry queda apagado: el código no manda nada.
    # El DSN no es un secreto (va en el paquete de la PWA); aun así no se registra.
    SENTRY_DSN: str | None = None
    # DSN del proyecto de navegador de Sentry. Es **la misma variable** que la imagen usa al
    # construir la PWA (`VITE_SENTRY_DSN`, `Dockerfile`; la plataforma pasa las variables del servicio
    # como argumentos de construcción): así el paquete y la CSP (`connect-src`, sólo el host de
    # ingesta) nunca discrepan.
    SENTRY_DSN_PWA: str | None = Field(
        None, validation_alias=AliasChoices("SENTRY_DSN_PWA", "VITE_SENTRY_DSN")
    )
    # Token con el que se lee `GET /metrics` (`Authorization: Bearer`). Sin él la ruta no existe
    # (404). 32 a 256 caracteres de [A-Za-z0-9+/=_-]: `openssl rand -hex 32`.
    METRICAS_TOKEN: SecretStr | None = None
    # Correo de las alertas (G1, comandas sin atender; T-4.29): llave de Resend (variable sellada) y
    # el remitente (un correo de un dominio verificado en Resend). Con las dos, cada restaurante
    # recibe las suyas en su «Correo» de Ajustes; sin ellas, G1 sólo escribe en el log.
    # `ALERTAS_CORREO_PARA` es la dirección de operación de Carta: recibe el resumen de un fallo que
    # parece de la plataforma y los avisos de respaldos (T-4.66); sin ella no sale ninguno por correo.
    RESEND_API_KEY: SecretStr | None = None
    ALERTAS_CORREO_DE: str | None = None
    ALERTAS_CORREO_PARA: str | None = None
    # G1 (01 §4): una comanda abierta sin `atendida_en` pasados estos minutos es una alerta.
    G1_UMBRAL_MINUTOS: int = Field(10, ge=1, le=120)
    # La llave con la que Carta firma los avisos al teléfono del dueño (T-4.59, ADR-025 §6): 32 bytes
    # al azar en base64. Sin ella están apagados. Cambiarla desconecta todos los teléfonos.
    AVISOS_LLAVE: SecretStr | None = None

    # Textos legales (ADR-027, T-4.112). Los tres datos son de quien opera Carta, de una persona de
    # verdad: viven sólo en variables selladas, nunca en el repositorio. Sólo `app.core.datos_legales`
    # los lee. `LEGAL_PUBLICAR=si` los enciende; cualquier otro valor los deja apagados y **no** impide
    # arrancar.
    LEGAL_NOMBRE: SecretStr | None = None
    LEGAL_DOMICILIO: SecretStr | None = None
    LEGAL_LUGAR: SecretStr | None = None
    LEGAL_PUBLICAR: str | None = None

    # Líneas de avisos (ADR-018, T-3.20). Cotas: latido 1–25 s, vida 5 s–12 min, ventana de
    # reconexión 5–600 s. **Fuera de `ENTORNO=pruebas` sólo valen los del ADR** (latido 25 s,
    # vida 600 s ± 20 %, ventana mínima 5 s): las pruebas los acortan dentro de sus cotas.
    LINEA_LATIDO_S: float = Field(LATIDO_ADR_S, ge=1, le=25)
    LINEA_VIDA_S: float = Field(VIDA_LINEA_ADR_S, ge=5, le=720)
    LINEA_VENTANA_MIN_S: int = Field(VENTANA_MIN_ADR_S, ge=5, le=600)
    # Decisión 4.2 del ADR-018 (medición de T-3.20): el latido lleva el ETag de quien escucha.
    # Sólo se cambia en desarrollo y pruebas (para repetir la medición).
    LINEA_LATIDO_CON_VERSION: bool = LATIDO_CON_VERSION_ADR

    # Abuso del operador (T-4.1). [supuesto] Corridas de importación por restaurante en 24 h:
    # cada una paga una llamada a la API de Claude (subir o «reintentar», revisión A7). Dato
    # por conseguir: cuántas corridas gasta un restaurante real en su alta (logs de staging en
    # el piloto, T-4.7; 04 §11).
    CUOTA_IMPORTACIONES_DIA: int = Field(10, ge=1, le=100)
    # [supuesto] Corridas por cuenta en 24 h: la suma de los restaurantes donde la cuenta es
    # `propietario` (revisión E1: tres restaurantes no triplican la cuota). Dato por conseguir:
    # el mismo de arriba.
    CUOTA_IMPORTACIONES_CUENTA_DIA: int = Field(10, ge=1, le=100)
    # [supuesto] Corridas en 24 h de todo el servidor a partir de las cuales sale un `log.error`
    # (`CORRIDAS_DEL_SERVIDOR_ALTAS`) **sin cortar nada** (revisión E1: un corte global era una
    # denegación del alta para todos). El techo duro del gasto es el tope mensual de la consola
    # de Claude, en el panel (Calvin). Dato por conseguir: llamadas reales por día en el piloto
    # (log `procesador: toma` en staging tras T-4.7; 04 §11).
    UMBRAL_CORRIDAS_DIA: int = Field(200, ge=1, le=10_000)
    # [supuesto] Restaurantes que una cuenta puede crear (como `propietario`, también los dados de
    # baja). La v1 no tiene multi-sucursal («Qué NO construir»): una cuenta real tiene uno; el
    # margen cubre una prueba o una carta mal empezada. Dato por conseguir: cuántos crea una cuenta
    # real en el piloto (base de staging tras T-4.7; 04 §11).
    MAX_RESTAURANTES_POR_CUENTA: int = Field(3, ge=1, le=50)
    # Tope de personas nuevas por red y mesa (T-4.13, AC-33.9). [supuesto] 6 personas nuevas por
    # cubo de IP y mesa en 10 min; pasado, la ventana de la variante cómoda se cierra y la
    # siguiente necesita la llave (Spec 004, AC-42.13). **Por worker**: con
    # `WORKERS` = N el tope efectivo llega a N × 6; con los 2 de hoy, una sola red que reintenta
    # puede llenar una mesa de 12 (medido por la maestra el 17 de diciembre: 9 de 20 entraron
    # directo con 2 workers; decisión pendiente de Calvin, `app/services/tope_entradas.py`). Dato por
    # conseguir: cuántos comensales de una misma mesa entran por el wifi del restaurante (ensayo
    # del piloto, T-4.7; 04 §11).
    TOPE_ENTRADAS_POR_RED: int = Field(6, ge=1, le=50)
    TOPE_ENTRADAS_VENTANA_S: int = Field(600, ge=60, le=3600)
    # Peticiones por minuto e IP a `/admin` (04_API_Spec §1.5). **Fuera de desarrollo y pruebas
    # sólo vale el de la spec**: la prueba de contrato de la CI (`schemathesis`, T-4.9) manda miles
    # de peticiones sin credencial en medio minuto desde una sola IP y lo sube en su job.
    LIMITE_ADMIN_POR_IP: int = Field(LIMITE_ADMIN_POR_IP_SPEC, ge=1, le=1_000_000)

    # PWA construida que sirve la propia API (T-0.6). Relativa al directorio de trabajo:
    # `frontend/dist` en el repositorio y en la imagen (`WORKDIR /app`).
    FRONTEND_DIST: str = "frontend/dist"

    @field_validator("DATABASE_URL")
    @classmethod
    def _normalizar_driver(cls, url: str) -> str:
        """Garantiza el driver asíncrono (ADR-009). Acepta `postgresql://` y `postgres://`."""
        for prefijo in ("postgresql://", "postgres://"):
            if url.startswith(prefijo):
                log.warning("DATABASE_URL sin driver asíncrono; se usa postgresql+asyncpg://")
                return "postgresql+asyncpg://" + url[len(prefijo) :]
        return url

    @field_validator(
        "CLOUDFLARE_ZONE_ID",
        "CLOUDFLARE_API_TOKEN",
        "SECRETO_DEL_BORDE",
        "SECRETO_DEL_BORDE_NUEVO",
        "SENTRY_DSN",
        "SENTRY_DSN_PWA",
        "METRICAS_TOKEN",
        "RESEND_API_KEY",
        "ALERTAS_CORREO_DE",
        "ALERTAS_CORREO_PARA",
        "AVISOS_LLAVE",
        "LEGAL_NOMBRE",
        "LEGAL_DOMICILIO",
        "LEGAL_LUGAR",
        "LEGAL_PUBLICAR",
        *VARIABLES_R2,
        mode="before",
    )
    @classmethod
    def _vacio_es_ninguno(cls, valor: object) -> object:
        """`CLOUDFLARE_ZONE_ID=` o `R2_ENDPOINT=` vacíos (como en `.env.example`) son «sin
        purga» y «sin R2», no un error."""
        if isinstance(valor, str):
            valor = valor.strip()
            return valor or None
        return valor

    @field_validator("DOMINIO", "DOMINIO_PANEL", mode="before")
    @classmethod
    def _dominio_sin_esquema(cls, valor: object, info: ValidationInfo) -> object:
        """`DOMINIO` es sólo el host (`carta.cooking`, o `localhost:8000` en desarrollo): va en
        el QR impreso como `https://{DOMINIO}/m/…`. Con esquema, barra o espacios el QR saldría
        roto y en papel (revisión de T-1.5, A4). Se normaliza a minúsculas. `DOMINIO_PANEL`, igual."""
        if not isinstance(valor, str):
            return valor
        host = valor.strip().lower()
        if not DOMINIO_VALIDO.fullmatch(host):
            raise ValueError(
                f"{info.field_name} debe ser sólo el host, sin esquema ni barras "
                f"(p. ej. {EJEMPLOS_DE_DOMINIO[info.field_name or '']})."
            )
        return host

    @field_validator("R2_URL_PUBLICA")
    @classmethod
    def _sin_barra_final(cls, valor: str | None) -> str | None:
        """Las URL de las fotos se arman como `R2_URL_PUBLICA + "/" + clave`."""
        return valor.rstrip("/") if valor else valor

    @model_validator(mode="after")
    def _almacen_completo(self) -> Settings:
        """Fuera de desarrollo/pruebas, R2 entero; en cualquier entorno, R2 entero o nada.

        Sin esto la API arrancaría en staging con el almacén local en `/app/datos` (sólo
        lectura) y cada foto daría 500; o con medio R2 y fallaría en la primera subida. En
        desarrollo `R2_URL_PUBLICA` sola vale: es la base de las URL del almacén local."""
        presentes = [n for n in VARIABLES_R2 if getattr(self, n) and n != "R2_URL_PUBLICA"]
        faltan = [nombre for nombre in VARIABLES_R2 if not getattr(self, nombre)]
        if faltan and (presentes or self.ENTORNO in ("staging", "produccion")):
            raise ValueError(
                f"Faltan {', '.join(faltan)} para ENTORNO={self.ENTORNO}: fuera de desarrollo "
                "las fotos van a R2 (la imagen no puede escribir en ALMACEN_LOCAL_RUTA) y R2 "
                "necesita las seis variables R2_* (ver .env.example)."
            )
        if (
            self.R2_URL_PUBLICA
            and self.ENTORNO in ("staging", "produccion")
            and not self.R2_URL_PUBLICA.startswith("https://")
        ):
            raise ValueError("R2_URL_PUBLICA debe empezar con https:// fuera de desarrollo.")
        return self

    @model_validator(mode="after")
    def _dominio_publico_fuera_de_desarrollo(self) -> Settings:
        """Fuera de desarrollo el QR se imprime: `localhost` o una IP privada lo dejarían muerto
        sin que nadie lo note (revisión de T-1.5, A4)."""
        if self.ENTORNO in ("staging", "produccion") and not _es_publico(self.DOMINIO):
            raise ValueError(
                f"DOMINIO={self.DOMINIO!r} no es un dominio público: con ENTORNO="
                f"{self.ENTORNO} los QR impresos apuntarían a https://{self.DOMINIO}/m/…"
            )
        return self

    @model_validator(mode="after")
    def _direccion_del_panel(self) -> Settings:
        """AC-43.5: sin una dirección propia para el panel la API no arranca (ADR-023 §1), y
        sigue activa la versión anterior. Tampoco con una de otro dominio: la carta manda ahí
        `/admin/acceso?oobCode=…`, y ese código abre la cuenta del dueño. Iguales no valen en
        ningún entorno: el filtro reparte por el nombre y no podría distinguirlas."""
        if self.ENTORNO in ("staging", "produccion"):
            if "DOMINIO_PANEL" not in self.model_fields_set:
                raise ValueError(
                    f"Falta DOMINIO_PANEL para ENTORNO={self.ENTORNO}: es la dirección del panel "
                    "del dueño (p. ej. panel.carta.cooking), distinta de DOMINIO."
                )
            if not _es_publico(self.DOMINIO_PANEL):
                raise ValueError(
                    f"DOMINIO_PANEL={self.DOMINIO_PANEL!r} no es un dominio público: con "
                    f"ENTORNO={self.ENTORNO} ningún dueño podría abrir su panel."
                )
            if _dominio_registrado(self.DOMINIO_PANEL) != _dominio_registrado(self.DOMINIO):
                raise ValueError(
                    f"DOMINIO_PANEL={self.DOMINIO_PANEL!r} no es del mismo dominio que "
                    f"DOMINIO={self.DOMINIO!r}: con una errata, el enlace de acceso del dueño "
                    "iría a un sitio ajeno."
                )
        if sin_puerto(self.DOMINIO) == sin_puerto(self.DOMINIO_PANEL):
            raise ValueError(
                f"DOMINIO_PANEL={self.DOMINIO_PANEL!r} es la misma dirección que DOMINIO: el "
                "panel y la carta necesitan una cada uno (el puerto no las distingue)."
            )
        # La guarda de origen, el QR y la redirección al panel arman `https://{dominio}`, y el
        # borde sólo sirve el 443: con un puerto, desplegado, apuntarían a donde no hay nadie.
        if self.ENTORNO in ("staging", "produccion"):
            for nombre in ("DOMINIO", "DOMINIO_PANEL"):
                valor = getattr(self, nombre)
                if valor != sin_puerto(valor):
                    raise ValueError(
                        f"{nombre}={valor!r} lleva puerto: con ENTORNO={self.ENTORNO} va sólo el "
                        f"nombre (p. ej. {EJEMPLOS_DE_DOMINIO[nombre]})."
                    )
        return self

    @model_validator(mode="after")
    def _secreto_seguro_fuera_de_desarrollo(self) -> Settings:
        if self.ENTORNO in ("staging", "produccion") and (
            self.SECRET_KEY in SECRETOS_DE_EJEMPLO
            or len(self.SECRET_KEY) < SECRET_KEY_LONGITUD_MINIMA
            or len(set(self.SECRET_KEY)) < SECRET_KEY_DISTINTOS_MINIMOS
        ):
            raise ValueError(
                "SECRET_KEY de ejemplo, demasiado corto o trivial para "
                f"ENTORNO={self.ENTORNO}: genera uno con `openssl rand -base64 32`."
            )
        return self

    @model_validator(mode="after")
    def _secreto_del_borde(self) -> Settings:
        """Obligatorio fuera de desarrollo y pruebas, y con forma de secreto en cualquier
        entorno (también el nuevo de una rotación). El mensaje nunca lleva el valor (ni
        `hide_input_in_errors` lo deja salir)."""
        if self.SECRETO_DEL_BORDE is None and self.ENTORNO in ("staging", "produccion"):
            raise ValueError(
                f"Falta SECRETO_DEL_BORDE para ENTORNO={self.ENTORNO}: sin él el límite "
                "por IP no distingue a nadie (guía en deploy/README.md)."
            )
        for nombre in ("SECRETO_DEL_BORDE", "SECRETO_DEL_BORDE_NUEVO"):
            secreto = getattr(self, nombre)
            if secreto is None:
                continue
            valor = secreto.get_secret_value()
            if not SECRETO_DEL_BORDE_VALIDO.fullmatch(valor):
                raise ValueError(
                    f"{nombre} debe tener de 32 a 256 caracteres de [A-Za-z0-9+/=_-]: "
                    "genera uno con `openssl rand -hex 32`."
                )
            if len(set(valor)) < SECRETO_DEL_BORDE_DISTINTOS:
                raise ValueError(
                    f"{nombre} es trivial (menos de {SECRETO_DEL_BORDE_DISTINTOS} caracteres "
                    "distintos): genera uno con `openssl rand -hex 32`."
                )
            if valor in SECRETOS_DE_EJEMPLO or valor == self.SECRET_KEY:
                raise ValueError(f"{nombre} de ejemplo o igual a SECRET_KEY.")
        return self

    @model_validator(mode="after")
    def _token_de_metricas(self) -> Settings:
        """El token de `/metrics` con forma de secreto (el mensaje nunca lleva el valor)."""
        if self.METRICAS_TOKEN is not None:
            valor = self.METRICAS_TOKEN.get_secret_value()
            if not SECRETO_DEL_BORDE_VALIDO.fullmatch(valor) or len(set(valor)) < (
                SECRETO_DEL_BORDE_DISTINTOS
            ):
                raise ValueError(
                    "METRICAS_TOKEN debe tener de 32 a 256 caracteres de [A-Za-z0-9+/=_-] y no "
                    "ser trivial: genera uno con `openssl rand -hex 32`."
                )
        return self

    @model_validator(mode="after")
    def _llave_de_avisos(self) -> Settings:
        """Con una llave que no sirve no arranca: si no, cada aviso fallaría sin que nadie lo note.
        El mensaje dice qué tiene, nunca cuál es."""
        if self.AVISOS_LLAVE is not None:
            from app.core.webpush import (
                ErrorLlave,
                leer_llave,
            )  # sólo si hay llave: trae el cifrado

            valor = self.AVISOS_LLAVE.get_secret_value()
            try:
                leer_llave(valor)
            except ErrorLlave as error:
                raise ValueError(
                    f"AVISOS_LLAVE {error}. Son 32 bytes al azar en base64 (44 caracteres): "
                    "`openssl rand -base64 32`."
                ) from None
            if valor == self.SECRET_KEY:
                raise ValueError("AVISOS_LLAVE es la misma que SECRET_KEY: saca otra.")
        return self

    @model_validator(mode="after")
    def _plazos_de_linea_del_adr(self) -> Settings:
        """Los plazos de las líneas sólo se acortan en pruebas, y la versión en el latido sólo
        se cambia en desarrollo o pruebas: en staging y producción rige el ADR-018."""
        fuera = []
        if self.ENTORNO != "pruebas":
            fuera = [
                nombre
                for nombre, adr in (
                    ("LINEA_LATIDO_S", LATIDO_ADR_S),
                    ("LINEA_VIDA_S", VIDA_LINEA_ADR_S),
                    ("LINEA_VENTANA_MIN_S", VENTANA_MIN_ADR_S),
                    ("INVITADO_SIN_USO_HORAS", SIN_USO_ADR_H),
                )
                if getattr(self, nombre) != adr
            ]
        if (
            self.ENTORNO in ("staging", "produccion")
            and self.LINEA_LATIDO_CON_VERSION != LATIDO_CON_VERSION_ADR
        ):
            fuera.append("LINEA_LATIDO_CON_VERSION")
        if (
            self.ENTORNO in ("staging", "produccion")
            and self.LIMITE_ADMIN_POR_IP != LIMITE_ADMIN_POR_IP_SPEC
        ):
            fuera.append("LIMITE_ADMIN_POR_IP")
        if fuera:
            raise ValueError(
                f"{', '.join(fuera)}: con ENTORNO={self.ENTORNO} rigen los valores de los ADR "
                "(018 para las líneas, 017 para el pase)."
            )
        return self

    @property
    def es_desarrollo(self) -> bool:
        return self.ENTORNO in ("desarrollo", "pruebas")

    @property
    def database_url_sync(self) -> str:
        """URL sin driver asíncrono, para `psql` y herramientas síncronas."""
        return self.DATABASE_URL.replace("postgresql+asyncpg://", "postgresql://", 1)

    @property
    def purga_cloudflare(self) -> bool:
        return bool(self.CLOUDFLARE_ZONE_ID and self.CLOUDFLARE_API_TOKEN)

    @property
    def almacen_en_nube(self) -> bool:
        """R2 configurado (el validador garantiza que entonces están las seis variables)."""
        return all(getattr(self, nombre) for nombre in VARIABLES_R2)


settings = Settings()
