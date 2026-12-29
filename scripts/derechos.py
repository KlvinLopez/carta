"""Buscar, corregir y quitar los datos de una persona que lo pide (T-4.108, Spec 010, AC-48.1 a AC-48.5).

    python scripts/derechos.py buscar --restaurante la-ceiba --dia 2027-01-03 --mesa 7 [--hora 21:00]
    python scripts/derechos.py buscar-personal --restaurante la-ceiba
    python scripts/derechos.py buscar-dueno --restaurante la-ceiba
    python scripts/derechos.py quitar comensal-… [--confirmo QUITAR]
    python scripts/derechos.py quitar personal-… [--aparato aparato-…]… [--confirmo QUITAR]
    python scripts/derechos.py corregir comensal-… [--confirmo CORREGIR]
    python scripts/derechos.py repetir constancia-… [--aparato aparato-…]…

Lo corre alguien de Carta, **dentro** del contenedor de la API, paso a paso como dice 05 §11. Las
búsquedas no cambian nada. Quitar es de una persona a la vez: se elige por su número y hace falta
escribir la confirmación; sin ella sólo se enseña lo que se quitaría. Corregir cambia el apodo de quien
comió, igual: el nuevo sólo se contesta cuando el comando lo pregunta (AC-48.14).

**Lo que enseña son datos de una persona, y salen sólo por esta terminal.** No escribe archivos, no
registra nada, no manda nada a Sentry y de un error dice su tipo, nunca su mensaje: el de la base trae
la fila. El apodo se puede escribir cuando el comando lo pregunta, y así no se queda en el historial
de la terminal. Todo lo hace `app/services/derechos.py`; aquí sólo se pregunta y se escribe.

Sale con 0 si enseñó o quitó algo; con 1 si no encontró a nadie, si no se puede quitar todavía o si la
base no respondió; con 2 si la línea está mal escrita.
"""

from __future__ import annotations

import argparse
import asyncio
import re
import signal
import sys
import unicodedata
from collections.abc import AsyncIterator, Callable, Sequence
from contextlib import asynccontextmanager
from datetime import UTC, date, datetime, time, timedelta
from pathlib import Path
from typing import Never

from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

RAIZ = Path(__file__).resolve().parents[1]
if str(RAIZ) not in sys.path:  # `python scripts/derechos.py` no pone la raíz en el path
    sys.path.insert(0, str(RAIZ))

try:
    from app.core.config import settings
except ValidationError as error:
    # Los nombres y nada más: el mensaje de una variable que no vale puede traer su valor.
    _nombres = {str(e["loc"][0]) for e in error.errors() if e["loc"]}
    raise SystemExit(
        f"Faltan variables de la API o no valen: {', '.join(sorted(_nombres)) or 'varias'}. "
        "El comando las toma del servicio donde corre (05 §11)."
    ) from None

from app.core.markdown_legal import ErrorTexto  # noqa: E402
from app.services import aceptaciones, derechos  # noqa: E402
from app.services.analitica import dia_del_restaurante, zona_de  # noqa: E402
from app.services.derechos import (  # noqa: E402
    Aparato,
    Aparatos,
    Clase,
    Constancia,
    Ficha,
    FichaComensal,
    FichaDueno,
    FichaPersonal,
    Numero,
    Rechazo,
    SuRestaurante,
    TerminosAceptados,
)

PALABRA = "QUITAR"
PALABRA_AL_CORREGIR = "CORREGIR"
MADRUGADA = time(6)
CONEXION_TIMEOUT_S = 10
MESES = (
    "enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre",
    "octubre", "noviembre", "diciembre",
)  # fmt: skip
VIAS = {
    "cifras": "con el código que le dieron",
    "qr": "con el QR que le enseñaron",
    "ventana": "con «Unirme»",
}
ANCHO = 14  # de los rótulos
COLUMNAS = 78  # la terminal más angosta tiene 80


# ---------------------------------------------------------------------------
# Escribirlo
# ---------------------------------------------------------------------------


# Se ven en blanco y para Python son letras o dibujos: el Braille vacío y los rellenos del coreano.
EN_BLANCO = re.compile("[\\s\u2800\u115f\u1160\u3164\uffa0\U0001d159]+")


# El número de una persona, escrito en un nombre o en una nota: con `quitar comensal-` delante sería una
# orden contra otra. Los de verdad los pone `_ficha`, que no pasa por aquí.
UN_NUMERO = re.compile(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}", re.IGNORECASE)


def _limpio(valor: str) -> str:
    """Lo que escribió otra persona, en un renglón, sin caracteres que muevan la terminal y sin números."""
    visible = "".join(c for c in EN_BLANCO.sub(" ", valor) if c.isprintable())
    return UN_NUMERO.sub("[número]", visible)


def _partido(valor: str, *, inicio: str = "", sangria: int = 2) -> list[str]:
    """Algo que quizá escribió otra persona, partido aquí y con sangría. Si lo partiera la terminal, una
    nota bien rellenada dejaría un `quitar …` al principio de un renglón, y ésos se copian."""
    hechos, actual, vacio = [], inicio, True
    for palabra in _limpio(valor).split():
        if not vacio and _columnas(f"{actual} {palabra}") > COLUMNAS:
            hechos.append(actual)
            actual, vacio = " " * sangria, True
        actual, vacio = f"{actual}{'' if vacio else ' '}{palabra}", False
        while _columnas(actual) > COLUMNAS:  # una sola palabra que no cabe
            cabe = next(n for n in range(COLUMNAS, 0, -1) if _columnas(actual[:n]) <= COLUMNAS)
            hechos.append(actual[:cabe])
            actual = " " * sangria + actual[cabe:]
    return [*hechos, actual.rstrip()]


def _columnas(texto: str) -> int:
    """Lo que ocupa en la terminal: un emoji y una letra china, dos."""
    return sum(2 if unicodedata.east_asian_width(c) in "WF" else 1 for c in texto)


def _pesos(centavos: int) -> str:
    return f"${centavos / 100:,.2f}"


def _dia(d: date) -> str:
    return f"{d.day} de {MESES[d.month - 1]} de {d.year}"


def _cuando(momento: datetime | None, zona: str) -> str:
    if momento is None:
        return "sin registro"
    local = momento.astimezone(zona_de(zona))
    return f"{_dia(local.date())}, {local:%H:%M}"


def _veces(cuantas: int, una: str, varias: str) -> str:
    return f"{cuantas} {una if cuantas == 1 else varias}"


def _renglon(rotulo: str, valor: str) -> list[str]:
    return _partido(valor, inicio=f"  {rotulo + ':':<{ANCHO}} ", sangria=ANCHO + 3)


def _comensal(f: FichaComensal) -> list[str]:
    propina = f", propina {_pesos(f.propina_centavos)}" if f.propina_centavos else ""
    sin_pago = "no" if f.cuenta_centavos else "no había nada que pagar"
    uso = [
        _veces(f.veces["menu"], "vez abrió el menú", "veces abrió el menú"),
        _veces(f.veces["platillo"], "platillo visto", "platillos vistos"),
        _veces(f.veces["busqueda"], "búsqueda", "búsquedas"),
        _veces(f.veces["filtro"], "vez usó un filtro", "veces usó un filtro"),
    ]
    if f.minutos_menu is not None:
        uso.append(f"{_veces(f.minutos_menu, 'minuto', 'minutos')} con el menú antes de entrar")
    if f.eventos:
        uso.append(f"{_veces(f.eventos, 'anotación', 'anotaciones')} de antes")
    lineas = [
        *_renglon("Apodo", f.apodo or "ya no tiene"),
        *_renglon("Mesa", str(f.mesa)),
        *_renglon("Llegó", _cuando(f.llego, f.zona_horaria)),
        *_renglon("Se fue", _cuando(f.se_fue, f.zona_horaria) if f.se_fue else "todavía no"),
        *_renglon("Entró", VIAS.get(f.via or "", "sin registro")),
        *_renglon("Cuenta", f"{_pesos(f.cuenta_centavos)}{propina}"),
        *_renglon("Cerrada", _cuando(f.cerrada_en, f.zona_horaria)),
        *_renglon("Avisó el pago", _cuando(f.aviso_en, f.zona_horaria)),
        *_renglon("Pagada", _cuando(f.pagada_en, f.zona_horaria) if f.pagada_en else sin_pago),
        *_renglon("Llamadas", _veces(f.llamadas, "vez al mesero", "veces al mesero")),
        *_renglon("Dio entrada", _veces(f.entradas, "vez a alguien más", "veces a alguien más")),
        *_renglon("Uso", ", ".join(uso)),
        *_renglon("Navegador", ", ".join(f.navegadores) or "sin registro"),
        *_renglon("Pidió", "" if f.pidio else "nada"),
    ]
    for p in f.pidio:
        zona = zona_de(f.zona_horaria)
        hora = f"{p.cuando.astimezone(zona):%H:%M}" if p.cuando else "sin mandar"
        lineas += _partido(
            f"{p.cantidad} × {p.platillo}, {_pesos(p.subtotal_centavos)}"
            + (f", agregado a las {p.agregado_en.astimezone(zona):%H:%M}" if p.agregado_en else "")
            + (", cancelado" if p.cancelado else "")
            + (f". Nota: «{p.nota}»" if p.nota else ""),
            inicio=f"    {hora}  ",
            sangria=11,
        )
    return lineas


def _personal(f: FichaPersonal) -> list[str]:
    return [
        *_renglon("Nombre", f.nombre),
        *_renglon("Restaurante", f.restaurante),
        *_renglon("Puesto", f"{f.rol}, {'sigue de alta' if f.activo else 'dada de baja'}"),
        *_renglon("Alta", _cuando(f.alta_en, f.zona_horaria)),
        *_renglon("Último acceso", _cuando(f.ultimo_acceso_en, f.zona_horaria)),
        *_renglon("Hizo", ", ".join(f"{n} {que}" for que, n in f.hizo.items())),
        *_aparatos(f.aparatos),
    ]


def _aparatos(todos: Aparatos) -> list[str]:
    """Los del restaurante, cada uno con el código con que se incluye a mano: por el nombre no siempre
    se acierta, así que decide quien lee."""
    if not (todos.suyos or todos.quiza or todos.demas):
        return _renglon("Aparatos", "no hay ninguno")
    lineas = [*_renglon("Se renombran", "" if todos.suyos else "ninguno"), *_uno_a_uno(todos.suyos)]
    if todos.quiza:
        nota = "por su nombre no se sabe: mira si alguno lo es" if todos.a_ciegas else ""
        lineas += [*_renglon("Quizá suyos", nota), *_uno_a_uno(todos.quiza)]
    if todos.demas:
        lineas += [*_renglon("Los demás", ""), *_uno_a_uno(todos.demas)]
    return lineas


def _uno_a_uno(aparatos: Sequence[Aparato]) -> list[str]:
    return [
        linea
        for a in aparatos
        for linea in _partido(
            a.nombre + ("" if a.vigente else " (ya sin autorización)"),
            inicio=f"    {a.codigo}  ",
            sangria=6,
        )
    ]


def _del_contacto(r: SuRestaurante) -> list[str]:
    if r.se_limpia:
        return [
            "Se quitan también su correo, teléfono y dirección",
            f"{derechos.SIN_DUENO[0].upper()}{derechos.SIN_DUENO[1:]}",
        ]
    if porque := r.por_que_se_queda_su_contacto:
        return [f"Su correo, su teléfono y su dirección se quedan: {porque}"]
    return []


def _acepto(t: TerminosAceptados) -> str:
    return f"aceptó la versión {t.version} para «{t.restaurante}» el {_dia(t.dia)}"


def _dueno(f: FichaDueno) -> list[str]:
    return [
        *_renglon("Nombre", f.nombre or "ninguno"),
        *_renglon("Firebase", f.firebase_uid),
        *_renglon("Alta", _cuando(f.alta_en, f.zona_horaria)),
        *_renglon("Último acceso", _cuando(f.ultimo_acceso_en, f.zona_horaria)),
        *_renglon("Avisos", _veces(f.telefonos, "teléfono", "teléfonos")),
        *_renglon("Hizo", ", ".join(f"{n} {que}" for que, n in f.hizo.items())),
        *_renglon("Términos", "; ".join(map(_acepto, f.aceptaciones)) or "no ha aceptado"),
        *_aparatos(f.aparatos),
        *_renglon("Restaurantes", "" if f.restaurantes else "ninguno"),
        *(
            linea
            for r in f.restaurantes
            for linea in _partido(
                ". ".join(
                    [
                        f"{r.nombre}: {r.rol}, {'abierto' if r.abierto else 'dado de baja'}",
                        *_del_contacto(r),
                        *(
                            [
                                f"{_veces(r.tocayos, 'persona', 'personas')} de «Personal» se "
                                f"llama{'n' if r.tocayos > 1 else ''} como ella: si es la misma, se quita aparte"
                            ]
                            if r.tocayos
                            else []
                        ),
                    ]
                ),
                inicio="    ",
                sangria=6,
            )
        ),
    ]


def _ficha(f: Ficha) -> list[str]:
    if isinstance(f, FichaComensal):
        detalle = _comensal(f)
    elif isinstance(f, FichaPersonal):
        detalle = _personal(f)
    else:
        detalle = _dueno(f)
    return [f"  {'Número:':<{ANCHO}} {f.numero}", *detalle]


def _para_copiar(que: str, orden: str) -> list[str]:
    return ["", f"{que}, corre otra vez el comando con esto después de «derechos.py»:", "", orden]


def _encontradas(fichas: Sequence[Ficha]) -> list[str]:
    """Una por una, cada quien con su línea: nada invita a quitar a dos."""
    lineas: list[str] = []
    for n, f in enumerate(fichas, start=1):
        lineas += ["", f"Persona {n} de {len(fichas)}", *_ficha(f)]
        lineas += _para_copiar("Para quitar los datos de esta persona", f"quitar {f.numero}")
        if isinstance(f, FichaComensal) and f.con_uso:
            lineas += _para_copiar(
                "Para borrar sólo su conteo de uso", f"quitar {Numero(Clase.uso, f.numero.id)}"
            )
    return [*lineas, "", "No se cambió nada."]


# ---------------------------------------------------------------------------
# Hacerlo
# ---------------------------------------------------------------------------

QUIZA_SE_QUITO = "Quizá sí se quitó: corre otra vez la misma línea. Repetirla no quita nada de más."

# Qué se pregunta y con qué opción se escribe en la línea si la terminal no deja contestar (`None`: nunca).
Preguntar = Callable[[str, str | None], str]


@asynccontextmanager
async def _base(*, escribe: bool) -> AsyncIterator[AsyncSession]:
    """Una conexión propia, fuera del pool, con plazo; de sólo lectura si no va a quitar nada. Se abre
    aquí: quien falla al conectar no llegó a escribir."""
    motor = create_async_engine(
        settings.DATABASE_URL,
        poolclass=NullPool,
        connect_args={
            "timeout": CONEXION_TIMEOUT_S,
            "server_settings": {
                "application_name": "carta-derechos",
                "default_transaction_read_only": "off" if escribe else "on",
                "statement_timeout": str(derechos.PLAZO_SENTENCIA_MS),
            },
        },
        hide_parameters=True,
    )
    try:
        async with AsyncSession(motor) as sesion:
            await sesion.connection()
            yield sesion
    finally:
        await motor.dispose()


async def _buscar(a: argparse.Namespace, preguntar: Preguntar) -> list[str]:
    apodo = a.apodo or preguntar("Apodo que usó en la mesa", "--apodo")
    async with _base(escribe=False) as sesion:
        hallado = await derechos.buscar_comensal(
            sesion, slug=a.restaurante, dia=a.dia, mesa=a.mesa, apodo=apodo, hora=a.hora
        )
    donde = f"En «{hallado.restaurante}», mesa {a.mesa}, {_dia(a.dia)}"
    donde += f", a dos horas o menos de las {a.hora:%H:%M}" if a.hora else ""
    grupos = f"{'En ese rato' if a.hora else 'Ese día'} la mesa tuvo "
    grupos += _veces(hallado.grupos, "grupo", "grupos")
    otras = _en_otras_mesas(hallado, a.mesa)
    if not hallado.fichas:
        # Una hora de madrugada es del día siguiente al de la cena: es la confusión de siempre.
        madrugada = a.hora is not None and a.hora < MADRUGADA
        raise Rechazo(
            "\n".join(
                [
                    *_partido(f"{donde}: nadie con ese apodo."),
                    f"{grupos}. Revisa el día, la mesa y "
                    "cómo se escribe el apodo. Si no cambió su apodo, se llamaba «Comensal» y un número.",
                    *otras,
                    *(
                        [
                            f"Si fue la noche del {_dia(a.dia)}, las {a.hora:%H:%M} ya son del día "
                            f"siguiente: prueba también con --dia {a.dia + timedelta(days=1)}."
                        ]
                        if madrugada
                        else []
                    ),
                ]
            )
        )
    return [*_partido(f"{donde}."), f"{grupos}.", *otras, *_encontradas(hallado.fichas)]


def _en_otras_mesas(hallado: derechos.Busqueda, mesa: int) -> list[str]:
    if not hallado.otras:
        return []
    mas = " más" if hallado.fichas else ""
    total = _veces(sum(n for _, n in hallado.otras), f"persona{mas}", f"personas{mas}")
    donde = [
        f"{n} en {'esta mesa a otra hora' if m == mesa else f'la mesa {m}'}"
        for m, n in hallado.otras
    ]
    juntas = f"{', '.join(donde[:-1])} y {donde[-1]}" if len(donde) > 1 else donde[0]
    return [f"Ese día hubo {total} con ese apodo: {juntas}. Si cambió de mesa, busca también ahí."]


async def _buscar_personal(a: argparse.Namespace, preguntar: Preguntar) -> list[str]:
    nombre = a.nombre or preguntar("Nombre con el que está dada de alta", "--nombre")
    async with _base(escribe=False) as sesion:
        fichas = await derechos.buscar_personal(sesion, slug=a.restaurante, nombre=nombre)
    if not fichas:
        raise Rechazo(
            "Nadie del personal de ese restaurante se llama así. Escribe el nombre completo, como lo ve "
            "el dueño en «Personal»."
        )
    return _encontradas(fichas)


async def _buscar_dueno(a: argparse.Namespace, preguntar: Preguntar) -> list[str]:
    async with _base(escribe=False) as sesion:
        fichas = await derechos.buscar_dueno(sesion, slug=a.restaurante, uid=a.uid)
    if not fichas:
        raise Rechazo(
            "Ninguna cuenta del panel tiene ese UID. Cópialo entero de Firebase (Authentication)."
            if a.uid
            else "Ese restaurante no tiene a nadie que lo administre."
        )
    return [
        "Carta no guarda el correo de nadie. Para saber quién es quién, busca en Firebase "
        "(Authentication) el correo desde el que te escribió y compara su «UID de usuario».",
        *_encontradas(fichas),
    ]


async def _quitar(a: argparse.Namespace, preguntar: Preguntar) -> list[str]:
    if len(a.numero) != 1:
        raise MalEscrita("Se quita a una persona a la vez: deja un solo número.")
    numero = Numero.leer(a.numero[0])
    aparatos = _los_pedidos(a, numero)
    async with _base(escribe=a.confirmo is not None) as sesion:
        ficha = await derechos.ver(sesion, numero, aparatos)
        if a.confirmo is None:
            return _antes_de_quitar(ficha, numero, aparatos)
        hoy = dia_del_restaurante(datetime.now(UTC), ficha.zona_horaria)
        a.quiza = QUIZA_SE_QUITO
        hecho = await derechos.quitar(sesion, numero, hoy=hoy, aparatos=aparatos)
    return [*_lo_hecho(hecho), *_lo_que_se_conserva(hecho.aceptaciones)]


def _los_pedidos(a: argparse.Namespace, numero: Numero) -> tuple[str, ...]:
    """Los aparatos que se incluyen a mano, una vez cada uno."""
    if a.aparato and numero.clase in (Clase.comensal, Clase.uso):
        raise MalEscrita("Quien comió no tiene aparatos: deja la línea sin --aparato.")
    return tuple(dict.fromkeys(a.aparato))


def _antes_de_quitar(ficha: Ficha, numero: Numero, aparatos: Sequence[str]) -> list[str]:
    orden = " ".join([f"quitar {numero}", *(f"--aparato {c}" for c in aparatos)])
    lineas = ["Esto es lo que Carta guarda de esta persona:", "", *_ficha(ficha), ""]
    if ficha.impedimentos:
        lineas += _partido(f"Todavía no se puede quitar: {' y '.join(ficha.impedimentos)}.")
    elif numero.clase is Clase.uso:
        lineas.append(
            "Se borra sólo su conteo de uso. Su apodo, sus notas y su cuenta se quedan. No se puede "
            "deshacer."
        )
        lineas += _para_copiar("Para borrarlo", f"{orden} --confirmo {PALABRA}")
    else:
        lineas.append(
            "Se quita lo que dice quién es. Lo que pidió o hizo se queda, sin su nombre. "
            "No se puede deshacer."
        )
        if isinstance(ficha, FichaDueno):
            lineas.append(
                "Antes borra su usuario en Firebase y espera una hora: hasta entonces su sesión sigue "
                "viva y volvería a crear su cuenta."
            )
            if ficha.aceptaciones:
                lineas.append(
                    "Los términos que aceptó se quedan, sin su nombre. Al quitarlo te doy la frase para "
                    "decírselo."
                )
        elif isinstance(ficha, FichaPersonal):
            lineas += [linea for aviso in ficha.avisos for linea in _partido(aviso)]
        if not isinstance(ficha, FichaComensal) and ficha.aparatos.se_pueden_incluir:
            lineas.append(
                "¿Algún otro es suyo? Añade a la línea --aparato y su código, uno por cada aparato."
            )
        lineas += _para_copiar("Para quitarlo", f"{orden} --confirmo {PALABRA}")
    return [*lineas, "", "No se cambió nada."]


async def _corregir(a: argparse.Namespace, preguntar: Preguntar) -> list[str]:
    if len(a.numero) != 1:
        raise MalEscrita(
            "Se corrige a una persona a la vez: deja un solo número. El apodo no va en la línea: el "
            "comando lo pregunta."
        )
    numero = Numero.leer(a.numero[0])
    derechos.exigir_que_se_corrija(numero)
    apodo = preguntar("Apodo nuevo", None)
    if "\ufffd" in apodo:  # lo que pone Python donde no entendió una letra
        raise MalEscrita("Una letra no llegó bien: no se sabe qué apodo es. Avisa a la maestra.")
    async with _base(escribe=a.confirmo is not None) as sesion:
        ficha = await derechos.ver(sesion, numero)
        assert isinstance(ficha, FichaComensal)
        if a.confirmo is None:
            cambio = f"«{ficha.apodo}» a «{derechos.apodo_corregido(ficha, apodo)}»"
            return [
                "Esto es lo que Carta guarda de esta persona:",
                "",
                *_ficha(ficha),
                "",
                *_partido(f"Su apodo pasa de {cambio}. Lo demás se queda igual."),
                *_para_copiar(
                    "Para corregirlo", f"corregir {numero} --confirmo {PALABRA_AL_CORREGIR}"
                ),
                "",
                "Te vuelve a preguntar el apodo.",
                "",
                "No se cambió nada.",
            ]
        a.quiza = "Quizá sí se corrigió: corre otra vez la misma línea."
        antes, ahora = await derechos.corregir(sesion, numero, apodo)
    hoy = dia_del_restaurante(datetime.now(UTC), ficha.zona_horaria)
    return [
        *_partido(f"Listo. Su apodo pasó de «{antes}» a «{ahora}»."),
        "",
        "Apunta esto en tu hoja de solicitudes, sin el apodo:",
        "",
        f"corregido {numero}, {_dia(hoy)}",
    ]


async def _repetir(a: argparse.Namespace, preguntar: Preguntar) -> list[str]:
    if len(a.constancia) != 1:
        raise MalEscrita("Se repite una constancia a la vez: deja una sola.")
    constancia = Constancia.leer(a.constancia[0])
    aparatos = _los_pedidos(a, constancia.numero)
    async with _base(escribe=True) as sesion:
        a.quiza = QUIZA_SE_QUITO
        return _lo_hecho(await derechos.repetir(sesion, constancia, aparatos))


def _lo_hecho(hecho: derechos.Quitado) -> list[str]:
    quitado = ", ".join(f"{que} ({n})" for que, n in hecho.cuentas if n)
    return [
        f"Listo. Se quitó: {quitado}."
        if hecho.habia
        else "Ya no quedaba nada que quitar de esta persona.",
        *(linea for aviso in hecho.avisos for linea in _partido(aviso)),
        "",
        "Guarda esta constancia en tu hoja de solicitudes. No dice quién es, y sirve para volver a "
        "quitar lo mismo si un día se restaura una copia de antes:",
        "",
        hecho.para_guardar,
    ]


def _lo_que_se_conserva(aceptadas: Sequence[TerminosAceptados]) -> list[str]:
    """Con qué contestarle a un dueño (AC-49.22). Ya se quitó: si la frase no se puede leer, se dice y
    nada más."""
    if not aceptadas:
        return []
    hasta = max(aceptaciones.se_guarda_hasta(t.dia) for t in aceptadas)
    try:
        frase = [
            "En el mensaje C, usa esta frase donde dice «Se conserva»:",
            "",
            aceptaciones.frase_de_lo_que_se_conserva(hasta),
        ]
    except (ErrorTexto, OSError, UnicodeError):
        frase = [
            f"Se conservan hasta el {_dia(hasta)}. La frase para decírselo no se pudo leer: avisa a la "
            "maestra antes de contestarle."
        ]
    return [
        "",
        "Se quedan los términos que aceptó, sin su nombre:",
        "",
        *(linea for t in aceptadas for linea in _partido(_acepto(t), inicio="  ", sangria=4)),
        "",
        *frase,
    ]


# ---------------------------------------------------------------------------
# Leer la línea
# ---------------------------------------------------------------------------


class MalEscrita(Exception):
    """La línea no se entiende; el mensaje dice qué cambiar."""


class Lector(argparse.ArgumentParser):
    """`argparse` contesta en inglés: aquí lo lee alguien que no programa."""

    def error(self, message: str) -> Never:
        raise MalEscrita(_en_espanol(message))


def _en_espanol(mensaje: str) -> str:
    if faltan := re.search(r"arguments are required: (.+)$", mensaje):
        return f"Falta {faltan[1].replace(', ', ' y ')}."
    if una := re.search(r"one of the arguments (.+) is required$", mensaje):
        return f"Falta {una[1].replace(' ', ' o ')}."
    if "not allowed with argument" in mensaje:
        return "Se busca de una forma a la vez: deja una sola opción."
    if sobran := re.search(r"unrecognized arguments: (.+)$", mensaje):
        return (
            f"Sobra «{sobran[1]}». Un apodo o un nombre con espacios va entre comillas; al corregir no va "
            "en la línea: el comando lo pregunta."
        )
    cual, _, detalle = mensaje.removeprefix("argument ").partition(": ")
    if "expected" in detalle:
        return f"A {cual} le falta su valor."
    if "invalid choice" in detalle:
        if cual == "--confirmo":
            palabra = (
                PALABRA_AL_CORREGIR if PALABRA_AL_CORREGIR in detalle.split("(")[-1] else PALABRA
            )
            return f"Para confirmar se escribe {palabra}, en mayúsculas."
        return (
            "Después de «derechos.py» va buscar, buscar-personal, buscar-dueno, quitar, corregir o "
            "repetir."
        )
    return f"{cual}: {detalle}" if detalle else "La línea no se entiende."


def _leer_dia(valor: str) -> date:
    try:
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", valor, re.ASCII):
            raise ValueError
        dia = date.fromisoformat(valor)
        if not 2026 <= dia.year < 2100:
            raise ValueError
    except ValueError:
        raise argparse.ArgumentTypeError("el día se escribe año-mes-día, como 2027-01-03") from None
    return dia


def _leer_hora(valor: str) -> time:
    try:
        if not re.fullmatch(r"\d{1,2}:\d{2}", valor, re.ASCII):
            raise ValueError
        horas, minutos = map(int, valor.split(":"))
        return time(horas, minutos)
    except ValueError:
        raise argparse.ArgumentTypeError("la hora va de 0:00 a 23:59, como 21:00") from None


def _leer_mesa(valor: str) -> int:
    if not re.fullmatch(r"\d{1,6}", valor, re.ASCII) or int(valor) < 1:
        raise argparse.ArgumentTypeError("es el número de la mesa, como 7")
    return int(valor)


def _leer_aparato(valor: str) -> str:
    codigo = valor.strip().lower()
    if not re.fullmatch(r"aparato-[0-9a-f]{8}", codigo):
        raise argparse.ArgumentTypeError("se copia entero de la ficha, como aparato-3f1c0a52")
    return codigo


def lector() -> Lector:
    p = Lector(
        prog="derechos.py",
        description="Busca y quita los datos de una persona que lo pide. Paso a paso, en 05 §11.",
        allow_abbrev=False,
    )
    ordenes = p.add_subparsers(dest="orden", required=True, metavar="ORDEN")

    def orden(nombre: str, hacer: object, ayuda: str) -> argparse.ArgumentParser:
        o = ordenes.add_parser(nombre, help=ayuda, description=ayuda, allow_abbrev=False)
        o.set_defaults(hacer=hacer)
        return o

    def con_aparatos(o: argparse.ArgumentParser) -> None:
        o.add_argument(
            "--aparato",
            action="append",
            default=[],
            type=_leer_aparato,
            metavar="CODIGO",
            help="otro aparato suyo, con el código de la ficha; se puede repetir",
        )

    def de_un_restaurante(o: argparse.ArgumentParser) -> None:
        o.add_argument("--restaurante", required=True, metavar="SLUG", help="como en /staff/<slug>")

    buscar = orden("buscar", _buscar, "A quien comió en un restaurante. No cambia nada.")
    de_un_restaurante(buscar)
    buscar.add_argument("--dia", required=True, type=_leer_dia, metavar="2027-01-03")
    buscar.add_argument("--mesa", required=True, type=_leer_mesa, metavar="7")
    buscar.add_argument("--apodo", help="si no lo pones, el comando lo pregunta")
    buscar.add_argument("--hora", type=_leer_hora, metavar="21:00", help="con dos horas de margen")

    del_personal = orden("buscar-personal", _buscar_personal, "A una persona del personal.")
    de_un_restaurante(del_personal)
    del_personal.add_argument("--nombre", help="si no lo pones, el comando lo pregunta")

    # Quien entró al panel y no creó ningún restaurante sólo se encuentra por su cuenta.
    del_dueno = orden("buscar-dueno", _buscar_dueno, "A quien administra un restaurante.")
    cual = del_dueno.add_mutually_exclusive_group(required=True)
    cual.add_argument("--restaurante", metavar="SLUG", help="como en /staff/<slug>")
    cual.add_argument("--uid", metavar="UID", help="su «UID de usuario» en Firebase")

    quitar = orden(
        "quitar", _quitar, "Quita los datos de una persona. Sin --confirmo, sólo enseña."
    )
    quitar.add_argument("numero", nargs="+", metavar="NUMERO", help="el que dio la búsqueda")
    quitar.add_argument("--confirmo", choices=[PALABRA], metavar=PALABRA)
    con_aparatos(quitar)

    corregir = orden(
        "corregir", _corregir, "Cambia el apodo de quien comió. Sin --confirmo, sólo enseña."
    )
    corregir.add_argument("numero", nargs="+", metavar="NUMERO", help="el que dio la búsqueda")
    corregir.add_argument("--confirmo", choices=[PALABRA_AL_CORREGIR], metavar=PALABRA_AL_CORREGIR)

    repetir = orden("repetir", _repetir, "Vuelve a quitar tras restaurar una copia de la base.")
    repetir.add_argument("constancia", nargs="+", metavar="CONSTANCIA")
    con_aparatos(repetir)
    return p


def _preguntar(que: str, opcion: str | None) -> str:
    """Por la salida de errores: la otra sólo lleva lo que se enseña."""
    # `asyncio` se queda con el primer Ctrl-C para cancelar la tarea, y ésta espera la respuesta.
    antes = signal.signal(signal.SIGINT, signal.default_int_handler)
    try:
        print(f"{que}: ", end="", file=sys.stderr, flush=True)
        respuesta = sys.stdin.buffer.readline().decode("utf-8", "replace").strip()
    finally:
        signal.signal(signal.SIGINT, antes)
    if not respuesta:
        raise MalEscrita(
            f'No llegó nada. Escríbelo en la línea, con {opcion} "…".'
            if opcion
            else "No llegó nada. El apodo no se pone en la línea: si lo escribiste, avisa a la maestra."
        )
    return respuesta


def main(argv: Sequence[str] | None = None) -> int:
    a = argparse.Namespace(quiza=None)  # lo pone cada orden justo antes de escribir en la base
    try:
        lector().parse_args(argv, a)
        lineas = asyncio.run(a.hacer(a, _preguntar))
    except MalEscrita as error:
        print(f"{error}\nNo se cambió nada.", file=sys.stderr)
        return 2
    except Rechazo as error:
        print(error, file=sys.stderr)
        return 1
    except (Exception, KeyboardInterrupt) as error:
        # Sólo el tipo. El mensaje de la base trae la fila, y el de una conexión, adónde iba.
        print(f"No se pudo terminar ({type(error).__name__}).", file=sys.stderr)
        print(
            a.quiza or "No se cambió nada. Espera unos minutos y corre otra vez la misma línea.",
            file=sys.stderr,
        )
        return 1
    # En bytes: con otra codificación en la terminal del contenedor, un acento tumbaría el comando.
    sys.stdout.buffer.write(("\n".join(lineas) + "\n").encode())
    sys.stdout.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main())
