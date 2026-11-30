"""T-3.20: la memoria de estados del comensal (`sesion.CacheEstados`) con vida de 60 s.

Con la escucha de avisos sana la foto vive 60 s (ADR-018 punto 2), así que guardar una foto
vieja cuesta 60 s de estado viejo y no 2. Las generaciones lo impiden: una lectura toma la
suya **antes** de leer y no se guarda si entretanto hubo un `invalidar` (el aviso) o un
`vaciar` (la escucha cayó o volvió). Las generaciones se purgan por antigüedad y nunca con un
`clear()` (ADR-018 punto 8).
"""

from __future__ import annotations

from uuid import UUID, uuid4

import pytest

from app.services import sesion as servicio
from app.services.sesion import CacheEstados, FotoEstado


def _foto(
    sesion_id: UUID, huella: str = "h", miembros: frozenset[UUID] = frozenset()
) -> FotoEstado:
    return FotoEstado(
        sesion_id=sesion_id,
        restaurante_id=uuid4(),
        contenido={},
        huella=huella,
        miembros=miembros,
    )


def test_la_generacion_de_una_mesa_invalidada_no_se_pierde_al_llenar_la_memoria() -> None:
    """Con `clear()`, la mesa volvía a la generación 0 y una lectura que había tomado 0 antes
    de la escritura se guardaba (y con la escucha sana vivía 60 s)."""
    cache = CacheEstados(maximo=10, vida=60.0)
    mesa = uuid4()
    generacion = cache.generacion(mesa)  # empieza la lectura (nunca invalidada: el piso)
    cache.invalidar(mesa)  # llega el aviso de la escritura
    for _ in range(50):  # avisos de muchas otras mesas: la memoria se llena
        cache.invalidar(uuid4())
    assert len(cache._generaciones) <= 10
    cache.guardar(_foto(mesa, "vieja"), generacion)  # la lectura vieja llega tarde
    assert cache.obtener(mesa) is None


def test_purgar_por_antiguedad_conserva_las_recientes() -> None:
    cache = CacheEstados(maximo=3)
    mesas = [uuid4() for _ in range(5)]
    for mesa in mesas:
        cache.invalidar(mesa)
    assert list(cache._generaciones) == mesas[2:]
    # Una lectura de una mesa reciente sigue valiendo si nadie la invalidó desde entonces.
    generacion = cache.generacion(mesas[4])
    cache.guardar(_foto(mesas[4]), generacion)
    assert cache.obtener(mesas[4]) is not None


def test_vaciar_deja_sin_efecto_las_lecturas_en_curso() -> None:
    """La escucha cae o vuelve: lo que se estaba leyendo pudo perder un aviso."""
    cache = CacheEstados(vida=60.0)
    nunca_vista, vista = uuid4(), uuid4()
    cache.invalidar(vista)
    lecturas = {m: cache.generacion(m) for m in (nunca_vista, vista)}
    cache.vaciar()
    for mesa, generacion in lecturas.items():
        cache.guardar(_foto(mesa), generacion)
        assert cache.obtener(mesa) is None
    cache.guardar(_foto(vista, "nueva"), cache.generacion(vista))
    assert cache.obtener(vista) is not None


def test_llena_suelta_lo_vencido_y_despues_lo_mas_antiguo() -> None:
    reloj = [0.0]
    cache = CacheEstados(maximo=3, vida=60.0, reloj=lambda: reloj[0])
    mesas = [uuid4() for _ in range(4)]
    for i, mesa in enumerate(mesas[:3]):
        reloj[0] = float(i)
        cache.guardar(_foto(mesa), cache.generacion(mesa))
    cache.guardar(_foto(mesas[3]), cache.generacion(mesas[3]))
    assert cache.obtener(mesas[0]) is None  # la más antigua
    assert all(cache.obtener(m) is not None for m in mesas[1:])  # no se vació todo


def test_con_la_escucha_sana_la_foto_vive_60_s() -> None:
    reloj = [100.0]
    cache = CacheEstados(reloj=lambda: reloj[0])
    cache.vida = servicio.VIDA_ESTADO_CON_ESCUCHA_SEGUNDOS
    mesa = uuid4()
    cache.guardar(_foto(mesa), cache.generacion(mesa))
    reloj[0] = 159.9
    assert cache.obtener(mesa) is not None
    reloj[0] = 160.0
    assert cache.obtener(mesa) is None


def test_la_version_del_miembro_es_una_sola_funcion() -> None:
    """El `ETag` de `GET /p/sesion` y el de la línea salen de `etag_del_miembro`."""
    ana, beto = uuid4(), uuid4()
    foto = _foto(uuid4(), miembros=frozenset({ana, beto}))
    assert servicio.etag_del_miembro(foto, ana) == foto.etag(ana)
    assert servicio.etag_del_miembro(foto, ana) != servicio.etag_del_miembro(foto, beto)


def test_reinvalidar_una_mesa_la_vuelve_la_mas_reciente() -> None:
    """Mutación 13d: A, B, C, otra vez A y una más: se purga B, no A."""
    cache = CacheEstados(maximo=3)
    a, b, c, d = (uuid4() for _ in range(4))
    for mesa in (a, b, c, a, d):
        cache.invalidar(mesa)
    assert set(cache._generaciones) == {c, a, d}
    assert b not in cache._generaciones


async def test_foto_de_sesion_toma_la_generacion_antes_de_leer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Mutación 11: una escritura (su aviso) entre `generacion()` y `guardar` deja la memoria
    vacía aunque la lectura vuelva con la foto vieja."""
    mesa = uuid4()
    vieja = _foto(mesa, "vieja")

    async def leer_estado(_sesion: object, sesion_id: UUID) -> FotoEstado:
        servicio.cache_estados.invalidar(sesion_id)  # llega el aviso mientras se lee
        return vieja

    monkeypatch.setattr(servicio, "cache_estados", CacheEstados(vida=60.0))
    monkeypatch.setattr(servicio, "leer_estado", leer_estado)
    assert await servicio.foto_de_sesion(None, mesa) is vieja  # type: ignore[arg-type]
    assert servicio.cache_estados.obtener(mesa) is None


async def test_con_la_memoria_fria_un_401_lee_la_base_una_sola_vez(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Ronda 3 (b): una cookie que no es de la foto recién leída da 401 sin releer."""
    from app.core.errores import ErrorCarta
    from app.core.seguridad import Invitado

    mesa, restaurante = uuid4(), uuid4()
    lecturas = 0

    async def leer_estado(_sesion: object, sesion_id: UUID) -> FotoEstado:
        nonlocal lecturas
        lecturas += 1
        return FotoEstado(sesion_id, restaurante, {}, "h", frozenset({uuid4()}))

    monkeypatch.setattr(servicio, "cache_estados", CacheEstados())
    monkeypatch.setattr(servicio, "leer_estado", leer_estado)
    with pytest.raises(ErrorCarta) as error:
        await servicio.estado(None, Invitado(uuid4(), mesa, restaurante))  # type: ignore[arg-type]
    assert error.value.http == 401 and lecturas == 1
