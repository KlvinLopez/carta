"""Cruce 4: extensión de pytest que anota el SQL que bloquea filas, por ruta y por transacción.

La carga `c4_candados.py grabar`. No cambia nada de lo que corre: escucha a SQLAlchemy y a FastAPI.
"""

import json
import os
from contextvars import ContextVar
from itertools import count

from fastapi.routing import APIRoute
from sqlalchemy import event
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

_ruta: ContextVar[tuple[int, str] | None] = ContextVar("cruce_ruta", default=None)
_serie = count(1)
_salida = open(f"{os.environ['CRUCE_TRAZA']}.{os.getpid()}", "a", encoding="utf-8")  # noqa: SIM115
_original = APIRoute.handle


async def _handle(self, scope, receive, send):
    ficha = _ruta.set((next(_serie), f"{scope['method']} {self.path_format}|{self.endpoint.__module__}.{self.endpoint.__name__}"))
    try:
        await _original(self, scope, receive, send)
    finally:
        _ruta.reset(ficha)


APIRoute.handle = _handle


def _anota(que: str) -> None:
    if (ruta := _ruta.get()) is not None:
        _salida.write(json.dumps([os.getpid(), *ruta, que]) + "\n")
        _salida.flush()


@event.listens_for(Engine, "before_cursor_execute")
def _sql(conn, cursor, statement, parameters, context, executemany):
    junto = " ".join(statement.split())
    mayus = junto.upper()
    if any(x in mayus for x in (" FOR UPDATE", " FOR NO KEY UPDATE", " FOR SHARE", " FOR KEY SHARE", "PG_ADVISORY_XACT_LOCK")) or mayus.startswith(("UPDATE", "INSERT", "DELETE", "WITH")):
        _anota(junto)


@event.listens_for(Session, "after_commit")
def _commit(sesion):
    _anota("COMMIT")


@event.listens_for(Session, "after_rollback")
def _rollback(sesion):
    _anota("ROLLBACK")
