"""Dónde vive un dato de una persona, y qué pasa con él cuando ella pide que se quite (T-4.108, 03 §5.2,
AC-48.2 y AC-48.5). La lista cerrada, con su motivo; `tests/integration/test_derechos_clasificacion.py`
la compara con el esquema, con lo que `app/services/derechos.py` hace de verdad y con el plan.

**Entra aquí**, o esa prueba falla: **toda tabla**; toda columna que no sea un número, un sí o no, un
valor de una lista cerrada, un id o una hora (texto, JSON, una fecha suelta, una dirección de red, un
binario…), de cualquier tabla; y **toda** columna de `miembro_sesion`, `personal_restaurante` y `usuario`.
Lo que ninguna prueba ve: un número o una hora de otra tabla que sí diga algo de alguien. Una tabla o una
columna nueva se decide así:

- dice quién es, o lo escribió la persona → `SE_QUITA`, y se quita en `derechos.py`;
- la fila entera sólo existe por ella y nadie más la necesita → `SE_BORRA`, igual;
- es de otra cosa, o es lo que pasó y no quién → `SE_QUEDA` o `QUIEN_LO_HIZO`, con su motivo;
- la tabla no tiene ni una columna así ni apunta a nadie → `DE_NADIE`, con su motivo.

Además se revisan `docs/legal/inventario-de-datos.md` y el aviso (`docs/legal/LEEME.md`).
"""

from __future__ import annotations

PERSONAS = ("miembro_sesion", "personal_restaurante", "usuario")

# `tabla.columna` → qué queda en su lugar.
SE_QUITA = {
    "miembro_sesion.alias": "nada: las pantallas dicen «Comensal»",
    "miembro_sesion.minutos_menu": "nada",
    "item_orden.notas": "nada; las de todos se vacían solas a los 30 días",
    "personal_restaurante.nombre": "«Alguien que ya no trabaja aquí»",
    "personal_restaurante.pin_hash": "el hash de algo que nadie conoce",
    "personal_restaurante.ultimo_acceso_en": "nada",
    "aparato_personal.nombre": "«Aparato», si llevaba su nombre",
    "usuario.nombre_display": "nada",
    "usuario.firebase_uid": "«retirado:» y su id",
    "usuario.ultimo_login": "la fecha de alta",
    "restaurante.email": "nada, si ya cerró y no tiene otro dueño",
    "restaurante.telefono": "nada, si ya cerró y no tiene otro dueño",
    "restaurante.direccion": "nada, si ya cerró y no tiene otro dueño",
    "restaurante.correo_comprobado_huella": "nada, si era suyo o ya cerró sin otro dueño",
    "restaurante.correo_comprobado_usuario_id": "nada, si era suyo o ya cerró sin otro dueño",
}
# Cambian con lo anterior y no dicen nada de nadie: la credencial deja de valer, la fila se movió.
DE_PASO = {
    "personal_restaurante.activo",
    "personal_restaurante.intentos_fallidos",
    "personal_restaurante.bloqueado_hasta",
    "personal_restaurante.sesiones_desde",
    "personal_restaurante.actualizado_en",
    "operador_restaurante.activo",
    "restaurante.actualizado_en",
}
# Tabla → qué era la fila que se borra.
SE_BORRA = {
    "visita_analitica": "su conteo de uso",
    "lote_analitica": "los lotes de su conteo, que duran 24 h",
    "evento_analitica": "sus eventos de antes de T-4.28",
    "solicitud_entrada": "el apodo con que pidió entrar, antes de la Spec 004",
    "clave_idempotencia": "la copia de su orden, con las notas, que dura 24 h; de las altas, ids",
    "suscripcion_aviso": "los teléfonos donde un dueño recibe sus avisos",
    "comprobacion_correo": "los correos que se le mandaron, menos un «No es para mí» (90 días)",
}

_CARTA = "la carta del restaurante"
_LISTA = "valor de una lista cerrada"
_NEGOCIO = "del negocio, no de una persona"
_SECRETO = "huella o secreto de un aparato o una llave: no dice quién es"
_CUENTA = "la cuenta y sus horas: es lo que pasó, y su lugar ya no dice quién"
# Tabla → sus columnas (separadas por espacios) → por qué se quedan.
SE_QUEDA: dict[str, dict[str, str]] = {
    "miembro_sesion": {
        "id sesion_id unido_en retirado_en estado rol via_entrada": _CUENTA,
        "propina_centavos cuenta_cerrada_en aviso_pagado_en pago_validado_en": _CUENTA,
        "cuenta_cerrada_por_personal_id cuenta_cerrada_por_usuario_id pago_validado_por_personal_id "
        "pago_validado_por_usuario_id": "quién lo hizo, sin nombre si ya se le quitó",
        "color_avatar": "un color al azar, uno por lugar de la mesa",
        "usuario_id": "la v1 no la escribe: el comensal no tiene cuenta",
    },
    "personal_restaurante": {
        "id restaurante_id rol creado_en": "qué puesto hubo y desde cuándo, sin nombre",
    },
    "usuario": {
        "id creado_en": "desde cuándo hubo una cuenta, sin nombre",
        "provider plan": _LISTA,
    },
    "restaurante": {
        "nombre slug logo_url tema horarios": _NEGOCIO,
        "plan zona_horaria fuera_de_horario variante_entrada": _LISTA,
    },
    "categoria_menu": {"nombre": _CARTA},
    "platillo": {
        "nombre descripcion foto_url foto_thumb_url foto_detalle_url foto_original_url "
        "ilustracion_clave alergenos etiquetas no_lo_lleva que_lleva": _CARTA,
    },
    "importacion_menu": {
        "archivo_url archivo_tipo modelo resultado error_mensaje": f"{_CARTA}; caduca sola (03 §7)",
        "propuestas": "lo que el modelo supone que llevan los platillos; se vacía al confirmar",
    },
    "entrada_por_red": {"dia": "cuántas personas entraron por una red ese día, sin decir cuáles"},
    "conteo_platillo_dia": {"dia": "cuántas veces se vio un platillo, entre todos"},
    "foto_por_borrar": {"bucket clave": "el nombre de un archivo de la carta"},
    "mesa": {"codigo_publico nfc_id": "de la mesa"},
    "permiso_rol": {"permiso": _LISTA},
    "aparato_personal": {"secreto_hash red_hash": _SECRETO, "motivo_baja": _LISTA},
    "codigo_aparato": {"codigo_hash secreto_hash ip_hash": f"{_SECRETO}; dura un día"},
    "pase_aparato": {"secreto_hash": f"{_SECRETO}; dura un día"},
    "suscripcion_personal": {
        "destino destino_huella p256dh auth llave_huella": "del aparato y no de quien lo usa; se va "
        "cuando el aparato deja de estar autorizado",
    },
    "llave_mesa": {"cifras_hash token_hash": _SECRETO, "dada_por": _LISTA},
    "intento_aviso": {"motivo": f"{_LISTA}; dura un día"},
    "sesion_grupal": {"estado": _LISTA},
    "orden_personal": {"estado": _LISTA},
    "item_orden": {"origen estado": _LISTA},
    "comanda": {"nota_cancelacion": "la v1 no la escribe"},
    "llamada_mesero": {"motivo": _LISTA},
    "marca_ciclo": {"paso autor": _LISTA},
    "movimiento_cargo": {"tipo": _LISTA},
    "aceptacion_terminos": {"huella": "de un texto de Carta, igual para todos"},
}
# Sin nada que clasificar por columnas, y aun así miradas.
DE_NADIE = {
    "ajuste_restaurante": "los minutos y los sonidos de una mesa sin movimiento",
    "aviso_comanda": "a qué hora se avisó de una comanda; no dice a quién y dura 48 horas",
    "baja_restaurante": "cuándo cerró y cuándo volvió a abrir; no dice quién",
    "comanda_orden": "qué órdenes lleva cada comanda",
}
# Tablas que apuntan a una persona y conservan la fila: el id de alguien sin nombre no dice quién era.
QUIEN_LO_HIZO = {
    "restaurante": "de qué cuenta es el correo comprobado: se vacía con él",
    "aceptacion_terminos": "qué cuenta aceptó: es la prueba del contrato y se queda 10 años (AC-49.22)",
    "operador_restaurante": "qué cuentas administraron el restaurante; queda sin acceso",
    "importacion_menu": "qué cuenta la subió; caduca sola",
    "intento_aviso": "cuándo escribió un código o pidió una prueba; dura un día",
    "pase_aparato": "qué dueño lo pidió; dura un día",
    "aparato_personal": "quién entró al último, sin nombre",
    "mesa": "quién la marcó",
    "platillo": "quién lo marcó agotado",
    "sesion_grupal": "quién liberó la mesa",
    "miembro_sesion": "quién cerró su cuenta y quién validó su pago",
    "orden_personal": "de qué lugar de la mesa es",
    "item_orden": "qué lugar lo pidió y quién lo canceló",
    "reparto_cargo": "qué lugar responde por él",
    "movimiento_cargo": "de qué lugar a qué lugar pasó, y quién lo hizo",
    "comanda": "quién la atendió y quién la sirvió",
    "llamada_mesero": "qué lugar llamó y quién lo atendió",
    "marca_ciclo": "de qué lugar es el paso y quién lo dio",
    "duda_mesa": "qué lugar no reconoció a cuál",
    "llave_mesa": "qué lugar o qué persona la dio",
}
