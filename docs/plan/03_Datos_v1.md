# Carta v1 — Datos

**Versión:** 1.1 · **Fecha:** 2 de noviembre de 2026 · **Actualizado:** 13 de noviembre de 2026 con la Spec 001 (ADR-017) y la entrega por eventos (ADR-018), §2.4 · **Base:** [`03_Data_Model.md`](../mvp/03_Data_Model.md) (agosto). Este documento sólo dice qué cambia; el DDL de `comanda`, `comanda_orden`, `llamada_mesero`, `operador_restaurante` y `evento_analitica` es el de agosto salvo lo indicado.

---

## 1. Qué tablas tiene la v1

| Grupo | Tabla | Origen | Cambios en v1 |
|---|---|---|---|
| Catálogo | `restaurante` | Fase 1 | + `slug` único (ya existe), + `logo_url`, + `tema` (ya existe); `plan` se queda pero sin uso. **Fase 3 (T-3.0):** `horarios` deja de estar «sin uso» y guarda una lista de tramos por día con versión; + zona horaria; + ajuste «fuera de horario» (`pedir_aprobacion` · `rechazar`) (§2.4) |
| | `categoria_menu` | Fase 1 | sin cambios |
| | `platillo` | Fase 1 | − `modelo_3d_url`; + `disponible BOOLEAN NOT NULL DEFAULT true`; + `foto_thumb_url`, `foto_detalle_url`, `foto_original_url`; + `imagen_tipo` (`foto` · `ilustracion_categoria` · `ilustracion_generada`); + `ilustracion_clave VARCHAR(40)`; + `no_disponible_desde TIMESTAMPTZ`, `no_disponible_por UUID`; + `orden INTEGER NOT NULL DEFAULT 0` (posición dentro de la categoría; lo exige el índice `(categoria_id, orden)` de §5) |
| Mesa y sesión | `mesa` | Fase 1 | `qr_code` → `codigo_publico` (≥ 22 caracteres), + `codigo_revocado_en` |
| | `sesion_grupal` | Fase 1 | estados `activa` · `lista_para_enviar` · `cerrada` · `cancelada`; + `ultima_actividad_en`; + `cerrada_por_personal_id UUID NULL`. **Fase 3 (T-3.0):** + estados **vivos** «cuenta cerrada» y «pagada» (INV-1 y `uq_sesion_viva_por_mesa` los cubren); + entrada cerrada; + marca «liberada sin pago verificado»; sin cierre automático desde T-3.18 (§2.4). **T-3.12 (`0006`):** + `ultima_accion_en` (la última acción de comensales o personal, para el estatus: la copia de `ultima_actividad_en` la hace un trigger salvo al reanudar `entrar`, y avisa) |
| | `miembro_sesion` | Fase 1 | + `alias VARCHAR(24)`, + `color_avatar VARCHAR(7)`; `usuario_id` siempre nulo en v1. **Fase 3 (T-3.0):** estado del miembro y de su cuenta (`activo` · `cuenta_cerrada` · `pagada` · `flotante` · `retirado`), propina declarada, quién validó el pago y cuándo (§2.4) |
| Orden | `orden_personal` | Fase 1 | + `bloqueada BOOLEAN NOT NULL DEFAULT false`, + `confirmada_en` |
| | `item_orden` | Fase 1 | trigger de inmutabilidad (INV-3). **Fase 3 (T-3.0):** + quién lo pidió, + origen (`comensal` · `personal`), + estado «cancelado por el personal» con autor y hora (INV-3 ajustada, §5). **Fase 4 (T-4.108, `0027`):** la nota se puede vaciar, nunca escribir (§5.2), y un índice de los que tienen nota (§7). **T-4.132 (`0030`):** + `agregado_en`, a qué hora se agregó; ordena toda lista que se enseña (§3) |
| | `comanda` | Agosto | estados `abierta` · `atendida` · `servida` · `cancelada`; + `servida_en`; `atendida_por` pasa a `atendida_por_personal_id UUID NULL REFERENCES personal_restaurante` |
| | `comanda_orden` | Agosto | sin cambios |
| | `llamada_mesero` | Agosto | + `atendida_por_personal_id UUID NULL` |
| Acceso | `usuario` | Fase 1 | sólo operadores en v1; `provider` ∈ `google` · `email_link`; − `perfil_alimentario` (regla dura 10: los filtros de alérgenos viven en el teléfono) |
| | `operador_restaurante` | Agosto | sin cambios |
| | `personal_restaurante` | **Nueva** | §2.1 |
| Importación | `importacion_menu` | **Nueva** | §2.2 |
| Soporte | `clave_idempotencia` | **Nueva** | §2.3 |
| Ciclo de la mesa | solicitudes de entrada, marcas de tiempo, ajustes por restaurante, permisos por rol, reparto del cargo y registro de movimientos | **Nuevas (Fase 3, T-3.0)** | §2.4 |
| Aparatos del personal | `aparato_personal`, `codigo_aparato` | **Nuevas (Fase 3, T-3.27, `0007`)** | §2.5 |
| La llave de la mesa | `llave_mesa`, `entrada_por_red`; columnas nuevas en `restaurante`, `mesa`, `miembro_sesion` y `aparato_personal` | **Nuevas (Fase 4, T-4.22, `0012`)** | §2.6 |
| «No lo conozco» | `duda_mesa` | **Nueva (Fase 4, T-4.23, `0013`)** | §2.6 |
| Analítica | `visita_analitica`, `conteo_platillo_dia`, `lote_analitica` (§2.7); `evento_analitica` sin escribir | T-4.28 | **Desde T-4.28 ([ADR-022](../mvp/adr/ADR-022-analitica-por-visita.md), migración `0014`)**: la visita (una fila por miembro y día del restaurante, con sus cuentas y la familia del navegador), el conteo por platillo y día y los lotes recientes (`lote_id` de 24 h), con los tipos de evento de [01 §7](01_Alcance_v1.md). Ninguna lleva IP ni huella de IP. Ni escanear (`POST /p/mesa/ver`, AC-42.1) ni unirse escriben analítica: no hay `scan`, la entrada ya está en `miembro_sesion`. `evento_analitica` (agosto) deja de escribirse, su `ip_hash` quedó vacío y la retira una migración de contracción una versión después (ADR-016) |
| Fotos sin uso | `foto_por_borrar` | **Nueva (Fase 4, T-4.44, `0016`)** | §2.8 |
| Baja de un restaurante | `baja_restaurante` | **Nueva (Fase 4, T-4.47, `0018`)** | §2.9 |
| El correo comprobado | `comprobacion_correo`; dos columnas nuevas en `restaurante` | **Nuevas (Fase 4, T-4.58, `0019`)** | §2.10 |
| El enlace de «Usar este teléfono» | `pase_aparato` | **Nueva (Fase 4, T-4.64, `0020`)** | §2.5 |
| Los teléfonos que reciben avisos del dueño | `suscripcion_aviso`, `intento_aviso` | **Nuevas (Fase 4, T-4.59, `0021`)** | §2.11 |
| Los aparatos que reciben avisos del personal | `suscripcion_personal`; una columna nueva en `aparato_personal` | **Nuevas (Fase 4, T-4.70, `0022`)** | §2.12 |
| Quién aceptó los términos | `aceptacion_terminos` | **Nueva (Fase 4, T-4.116, `0032`)** | §2.13 |
| Las comandas sin atender que ya le tocan al dueño | `aviso_comanda` | **Nueva (Fase 4, T-4.61, `0033`)** | §2.14 |

**No se crean en la v1:** `modelo_3d`, `trabajo_modelo_3d` (3D, v2), `dispositivo_restaurante` del TDD de agosto (lo sustituyen el PIN y, desde la Spec 003, `aparato_personal`, §2.5), `ad_restaurante`, `escaneo`, `vista_platillo` (sustituidas por `evento_analitica`).

---

## 2. Tablas nuevas

### 2.1 `personal_restaurante`

```sql
CREATE TYPE rol_personal AS ENUM ('mesero', 'capitan');

CREATE TABLE personal_restaurante (
    id               UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    restaurante_id   UUID NOT NULL REFERENCES restaurante(id) ON DELETE CASCADE,
    nombre           VARCHAR(60) NOT NULL,
    rol              rol_personal NOT NULL DEFAULT 'mesero',
    pin_hash         VARCHAR(255) NOT NULL,          -- Argon2id; nunca el PIN
    activo           BOOLEAN NOT NULL DEFAULT true,
    intentos_fallidos SMALLINT NOT NULL DEFAULT 0,
    bloqueado_hasta  TIMESTAMPTZ,
    ultimo_acceso_en TIMESTAMPTZ,
    sesiones_desde   TIMESTAMPTZ NOT NULL DEFAULT NOW(),    -- 0003: sello de revocación (AC-26.3)
    creado_en        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    actualizado_en   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT ck_personal_nombre   CHECK (length(btrim(nombre)) > 0),
    CONSTRAINT ck_personal_intentos CHECK (intentos_fallidos >= 0),
    CONSTRAINT ck_personal_pin_hash CHECK (pin_hash LIKE '$argon2id$%')   -- INV-7 verificable
);
-- Regla dura 9: la baja es lógica, así que el nombre sólo es único entre el personal activo,
-- sin distinguir mayúsculas ni espacios (se puede recontratar a "Ana").
CREATE UNIQUE INDEX uq_personal_activo_por_nombre
    ON personal_restaurante (restaurante_id, lower(btrim(nombre))) WHERE activo;
CREATE INDEX idx_personal_restaurante ON personal_restaurante (restaurante_id);
```

La sesión del personal es un JWT firmado (`sub = personal_id`, `restaurante_id`, `rol`, 12 h) en cookie `carta_personal`; al desactivar a la persona, la verificación en cada petición consulta `activo` (una lectura por índice) y la rechaza. **`sesiones_desde` (0003):** además la cookie vale sólo si `iat >= sesiones_desde`; el operador adelanta el sello al desactivar, reasignar el PIN o cambiar el rol, de modo que reactivar a alguien no resucita sus cookies viejas y un cambio de rol no deja vivo el rol anterior.

### 2.2 `importacion_menu`

```sql
CREATE TYPE estado_importacion AS ENUM ('pendiente','procesando','listo','confirmado','fallido');

CREATE TABLE importacion_menu (
    id               UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    restaurante_id   UUID NOT NULL REFERENCES restaurante(id) ON DELETE CASCADE,
    solicitado_por   UUID NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,  -- NOT NULL + SET NULL era contradictorio
    archivo_url      VARCHAR(500) NOT NULL,          -- bucket privado
    archivo_tipo     VARCHAR(40) NOT NULL,           -- application/pdf, image/jpeg…
    paginas          SMALLINT,
    estado           estado_importacion NOT NULL DEFAULT 'pendiente',
    modelo           VARCHAR(60),                    -- claude-opus-5-5
    resultado        JSONB,                          -- borrador validado contra el esquema
    propuestas       JSONB,                          -- 0031: lo que el modelo supone que llevan los platillos
    tokens_entrada   INTEGER,
    tokens_salida    INTEGER,
    intentos         SMALLINT NOT NULL DEFAULT 0,
    error_mensaje    TEXT,
    iniciado_en      TIMESTAMPTZ,
    finalizado_en    TIMESTAMPTZ,
    confirmado_en    TIMESTAMPTZ,
    creado_en        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT ck_importacion_intentos CHECK (intentos BETWEEN 0 AND 3),
    -- INV-9 en la base: confirmado exige marca de tiempo y borrador
    CONSTRAINT ck_importacion_confirmada CHECK (
        estado <> 'confirmado' OR (confirmado_en IS NOT NULL AND resultado IS NOT NULL))
);
CREATE INDEX idx_importacion_cola ON importacion_menu (creado_en) WHERE estado = 'pendiente';
CREATE INDEX idx_importacion_restaurante ON importacion_menu (restaurante_id, creado_en);
CREATE INDEX idx_importacion_solicitado_por ON importacion_menu (solicitado_por);
```

Esquema de `resultado` (Pydantic en `app/schemas/importacion.py`, también es el esquema de salida estructurada que se le pide al modelo):

```json
{
  "moneda": "MXN",
  "categorias": [
    {
      "nombre": "Entradas",
      "orden": 1,
      "platillos": [
        {
          "nombre": "Guacamole de la casa",
          "descripcion": "Con totopos y queso fresco",
          "precio": 145.0,
          "precio_confianza": "alta",
          "variantes": [{"nombre": "Para compartir", "precio": 220.0}],
          "alergenos_sugeridos": ["lacteos"],
          "etiquetas_sugeridas": ["vegetariano"],
          "pagina": 1
        }
      ]
    }
  ],
  "avisos": ["La página 3 parece ser la carta de vinos y se omitió."]
}
```

**`propuestas`** (migración `0031_propuestas`, T-4.85, Spec 009): lo que el modelo supone que lleva cada platillo y el dueño todavía no ha mirado. Va aparte porque la versión anterior rechaza en `resultado` toda clave que no conoce.

```json
{
  "iniciado_en": "2026-12-29T10:00:00.123456+00:00",
  "platillos": [{"categoria": 1, "platillo": 0, "cosas": ["almendra", "cacahuate"]}]
}
```

- `iniciado_en` es el de la lectura a la que pertenecen: si no es el de la fila, son de otra y no se enseñan (la versión anterior pudo volver a leer la carta sin conocer la columna). `categoria` y `platillo` son su lugar en `resultado`.
- Nula es «no hay»: un borrador de antes, una petición que falló o que no propuso nada. **Se vacía al confirmar y al reintentar**, salvo si confirma la versión anterior tras una marcha atrás, que no la conoce: esa fila la conserva hasta su purga. Las lee sólo `propuestas_de_la_lectura` (`app/schemas/importacion.py`), una por una: la que no tiene la forma de hoy se deja fuera y el borrador se abre completo.
- Sin `CHECK` a propósito: uno que la atara al estado rechazaría el «confirmar» de la versión anterior, que la deja como estaba.
- Una fila en `procesando` puede traer ya su `resultado`: está leída y se le están pidiendo las propuestas. Quien la recupere la entrega como está, sin volver a leerla, y `GET` no la enseña hasta que esté `listo`.

### 2.3 `clave_idempotencia`

```sql
CREATE TABLE clave_idempotencia (
    ambito        VARCHAR(80)  NOT NULL,   -- 'orden_confirmar:{miembro_id}'
    clave         VARCHAR(80)  NOT NULL,   -- cabecera Idempotency-Key
    estado_http   SMALLINT     NOT NULL,
    respuesta     JSONB        NOT NULL,   -- al agregar un platillo, sólo {"orden_id"} (T-4.140)
    creada_en     TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    PRIMARY KEY (ambito, clave),
    CONSTRAINT ck_idempotencia_ambito CHECK (ambito <> '')
);
CREATE INDEX idx_idempotencia_purga ON clave_idempotencia (creada_en);
```

Una tarea periódica en proceso borra las filas de más de 24 h. Quedan como mucho tres por ámbito, las más recientes.

**Agregar un platillo** (`orden_agregar:{miembro_id}`, T-4.140) guarda sólo el id de la orden, no la respuesta. Si esa orden ya se cerró sin el platillo, la clave no cuenta como repetición y la siguiente orden que lo reciba sustituye la fila. La fila ocupa 208 bytes; con la orden entera serían 528 con un platillo y 1,480 con cinco (`pg_column_size`, PostgreSQL 16 local, 30 de diciembre de 2026).

El ámbito `cambio:{miembro_id}` (T-4.45, AC-34.6) no guarda una clave del teléfono: anota que ese miembro se cambió de mesa y cuál es su miembro nuevo, para que su pase de antes valga por el nuevo si la respuesta se perdió. Se escribe en la transacción del cambio y se **vacía** (`respuesta = {}`) en cuanto la persona usa el pase nuevo (su primer `GET /p/sesion`): desde ahí ya no dice quién es el miembro nuevo. La fila se queda hasta la purga de 24 h porque una petición con el pase de antes que estuviera esperando un candado la necesita para saber que esa persona se cambió y no está libre.

Los ámbitos `crear_restaurante:{usuario_id}` y `crear_mesas:{restaurante_id}` (T-4.134) guardan en `respuesta` **sólo ids** (`{"restaurante_id": …}` o `{"mesas": […]}`, 100 como mucho): al repetir se vuelve a leer, así que ahí no queda ningún código de mesa, domicilio, teléfono ni correo. La fila nace en la misma transacción que lo creado, y la clave se busca otra vez con la fila de la cuenta, o la del restaurante, ya tomada. Igual `crear_categoria:{restaurante_id}` y `crear_platillo:{restaurante_id}` (`{"id": …}`) y `subir_carta:{restaurante_id}` (`{"importacion_id": …}`), de T-4.141: ahí no queda nada de la carta ni del archivo. Si la misma carta llega dos veces a la vez se guardan dos archivos y se borra el que ninguna fila nombra; si el almacén no deja borrarlo se queda, y la línea del registro de **api** lleva su clave.

---

### 2.4 Fase 3: ciclo de la mesa (Spec 001, ADR-017) y avisos (ADR-018)

**Hecho en T-3.0** con la migración `migrations/versions/0004_ciclo_de_la_mesa.py` (sólo de expansión: nada se renombra ni se borra, toda columna nueva es nula o tiene valor por defecto y los CHECK sólo amplían su lista; el código de `v0.1.0` no la nota). Lo que pide cada fila sale de la [Spec 001](../specs/001-ciclo-de-la-mesa/spec.md) §6 y §7; el DDL vive en la migración y en `app/db/models.py`, y `tests/unit/test_modelos.py` comprueba que coinciden. Nombres fijados:

| Qué | Dónde (0004) |
|---|---|
| Ciclo de la sesión | `sesion_grupal.estado` admite además `cuenta_cerrada` y `pagada` (vivos, `uq_sesion_viva_por_mesa`); «limpia» es el `cerrada` de siempre; `liberada_sin_pago`, `entrada_cerrada`, `cuenta_cerrada_en`, `pagada_en`, `cerrada_por_usuario_id` (el dueño desde su panel) |
| Cuenta del comensal | `miembro_sesion.estado` admite además `cuenta_cerrada`, `pagada`, `flotante`, `retirado` (`activo` = pidiendo; `desconectado` se conserva); `propina_centavos` (≥ 0), `cuenta_cerrada_en` y `_por_{personal,usuario}_id`, `aviso_pagado_en`, `pago_validado_en` y `_por_{personal,usuario}_id`, `retirado_en` |
| Ítem | `item_orden.pedido_por_miembro_id`, `origen` (`comensal` · `personal`), `estado` (`vigente` · `cancelado_personal`), `cancelado_en`, `cancelado_por_{personal,usuario}_id`; INV-3 ajustada en `fn_item_orden_inmutable` (§5): sólo se cancela un ítem confirmado y la cancelación no se deshace. Bajar 0004 (sólo en desarrollo: producción nunca baja) quita `estado` y los ítems cancelados vuelven a contar en su orden y en la cuenta |
| Horario | `restaurante.horarios` (`{}` = sin horario; si no, `{version, dias: {lun: [{abre, cierra}]}}`, `app/schemas/horario.py`), `zona_horaria` (`America/Mexico_City` por defecto [supuesto: el piloto es en México]), `fuera_de_horario` (`pedir_aprobacion` · `rechazar`; sin uso desde T-4.26: la API ya no la publica ni la escribe, Spec 004 A15) |
| Tablas nuevas | `solicitud_entrada`, `marca_ciclo` (inmutable, `tr_marca_ciclo_inmutable`), `ajuste_restaurante`, `permiso_rol`, `reparto_cargo` (`parte_pb` en puntos base, 10000 = 100 %), `movimiento_cargo` |
| Siembra (AC-36.4) | `tr_restaurante_siembra` (AFTER INSERT en `restaurante`) crea los ajustes del piloto y la tabla de permisos de la Spec 001 §5; la migración siembra los restaurantes que ya existían |
| Avisos | `fn_avisar_cambio` y un `tr_aviso_<tabla>` por tabla observada |

| Qué | Para qué | Criterios |
|---|---|---|
| Estados vivos de `sesion_grupal`: abierta (hoy `activa` y `lista_para_enviar`), «cuenta cerrada», «pagada»; termina en «limpia» (hoy `cerrada`) o «liberada sin pago verificado». Entrada cerrada (booleano) | Ciclo y candado | AC-29.x, AC-33.1 |
| Estado del miembro y de su cuenta; propina declarada (centavos, ≥ 0), quién validó el pago (personal u operador) y cuándo | Cuenta por comensal y propina | AC-29.3–29.8, AC-31.x, AC-37.5–37.8 |
| **Solicitud de entrada** (sin uso desde T-4.26: ninguna ruta la crea, la muestra ni la resuelve; las filas que quedaron esperan su purga, §7) (mesa, alias, motivo: entrada cerrada · rojo 2 h · fuera de horario · muchas entradas desde la misma red (`0009`, T-4.13; el tope se cuenta en memoria, sin IP en la base), estado, cierre (`0010`, T-4.18: `mesa_liberada`, sólo con `vencida`, cuando el personal cierra con «Liberar» o «Mesa limpia» la sesión para la que se pidió, AC-33.11), creada, resuelta por, caducidad de 10 min) | Entrada sin ocupar lugar | AC-33.2–33.4, AC-33.9, AC-38.2–38.3 |
| **Marcas de tiempo** del ciclo (paso, hora, autor: comensal · personal · operador · sistema; sin alias, IP ni cookie) | Tiempos de la mesa, sin sobrescribir | AC-35.x |
| **Ajustes por restaurante** con los valores del piloto (máximo de comensales 12, recordatorio 30 min, solicitudes 5/20, vigencia 10 min) | Topes que Calvin cambia sin migración | Spec 001 §3 |
| **Mesas sin movimiento** (`ajuste_restaurante`, `0004` y `0017`, T-4.55): cuatro tiempos en minutos desde la última acción, `estatus_amarillo_min` 20, `estatus_rojo_min` 40, `revisar_min` 80 y `cerrar_primero_min` 120, y un sonido por zona (`sonido_amarillo`, `sonido_rojo`, `sonido_revisar`, `sonido_cerrar_primero`; de fábrica sólo revisar). `ck_ajuste_orden`: orden estricto y 720 como mucho [supuesto]. Los cambia quien edita los ajustes del panel y sólo los escribe `app/services/sin_movimiento.py`, que los compara con la fila tomada. **Un cambio a mano (SQL) en cualquier columna de `ajuste_restaurante` toma antes la fila de `restaurante` y no deja la transacción abierta:** `BEGIN; SELECT 1 FROM restaurante WHERE id = '…' FOR NO KEY UPDATE; UPDATE ajuste_restaurante SET … WHERE restaurante_id = '…'; COMMIT;`, todo de una vez. Es el orden en que las toma el panel: al revés los dos se esperan, la base corta uno y al dueño le puede salir un 500; y si se deja abierta, guardar los ajustes de ese restaurante espera sin plazo. `0017` acomodó las filas con el rojo en 80 o más (la tabla de qué le tocó a cada una está en su docstring). `rojo_aprobacion_min` ya no lo lee nadie: «cerrar primero» era rojo más ese valor (160) y ahora es su columna; se retira en otra versión (ADR-016) | Que el dueño decida cuándo le avisa una mesa olvidada | AC-30.6, AC-30.9, AC-30.13, AC-30.15 |
| **Permisos por rol** sembrados con la tabla de la Spec 001 §5, con migración para los restaurantes existentes | Un solo punto `puede(persona, permiso)` | AC-36.3, 36.4 |
| **Reparto del cargo** (una fila por cargo y persona con su parte; en la v1 una fila al 100 %) y **registro de movimientos** (quién propuso, quién aceptó, cuándo) | Costura de traspasos para la v1.1; «pasar la cuenta», la cuenta que queda en la mesa y «Yo pago la de Ana» (T-4.52: tipo `pasar_cuenta` con `propuesto_por_miembro_id` = quien la tomó; los del personal llevan a la persona o al dueño) | AC-31.7, 31.8, 31.14; Spec 001 §7 |
| `item_orden`: quién lo pidió, origen, «cancelado por el personal» con autor y hora | Costura de la edición por el personal | AC-31.5 |
| `comanda`: quién la atendió y quién la sirvió, persona o dueño (`0011`, T-4.19: `atendida_por_usuario_id`, `servida_por_personal_id` con FK compuesta por restaurante, `servida_por_usuario_id`; un autor por acción, `ck_comanda_{atendida,servida}_un_autor`; el dueño es operador activo del restaurante al escribirse, `tr_comanda_autores`); la hora ya estaba en `atendida_en` y `servida_en` | Registro de quién atendió y sirvió | AC-13.3, AC-13.6 |
| `restaurante`: `horarios` como lista de tramos por día con versión, zona horaria IANA, ajuste «fuera de horario» (sin uso desde T-4.26) | Horario | AC-38.x |
| **Disparador de avisos** (ADR-018): en la misma transacción que la escritura, `pg_notify('carta_mesa', <sesion_id>::text)` y `pg_notify('carta_restaurante', <restaurante_id>::text)` según la tabla (lista cerrada abajo). El aviso no lleva datos del negocio y mide < 8,000 bytes (límite de PostgreSQL) | Que ninguna escritura se olvide de avisar | AC-40.1, AC-40.11 |
| **Marcas de autor en cada transición del ciclo**: quién (personal u operador) y cuándo en cerrar la cuenta (por el comensal o por el personal, también el atajo de toda la mesa), validar, «pagada», «mesa limpia», reabrir, liberar con cargos y cada corrección | Registro de quién hizo qué (Spec 001 §9) | AC-29.8, AC-29.9, AC-29.12, AC-31.3, AC-35.1 |

**Tablas que observa el disparador** (lista cerrada; T-3.0 la fija en la migración y en `tests/integration/test_disparador_avisos.py`, que **falla si una tabla que leen `leer_estado` o el estado del personal no avisa** y no está en la lista de excepciones con su porqué):

| Tabla | Canal | Por qué |
|---|---|---|
| `sesion_grupal`, `miembro_sesion`, `orden_personal`, `item_orden`, `comanda`, `comanda_orden`, `llamada_mesero`, reparto del cargo y su registro, solicitud de entrada, marcas de tiempo | mesa (la sesión de la fila) y restaurante | Lo que ven la mesa y el personal. `sesion_grupal` avisa por toda columna salvo `ultima_actividad_en` (`UPDATE OF`, la prueba lo ata al catálogo): un `NOTIFY` toma un candado global al confirmar aunque nadie escuche (medido en la revisión de T-3.0, fila del 24 de noviembre en 04 §11) y esa columna no cambia lo que se ve. `ultima_accion_en` (T-3.12) sí avisa, con un trigger propio `WHEN` cambia (lo escribe otro trigger `BEFORE`, que `UPDATE OF` no ve). Desde la `0027` (T-4.108) un ítem de una sesión `cerrada` no avisa: ninguna pantalla lo enseña, y vaciar las notas de hace 30 días no debe despertar a nadie. La regla nombra ese estado, no los que avisan |
| `mesa` (`activa`, `numero`, capacidad, código) | restaurante; y mesa de la sesión viva de esa mesa | `leer_estado` lee la mesa; dar de baja una mesa cierra la mesa para el comensal (410) |
| `restaurante` (`activo`, horarios, zona, ajuste fuera de horario) y ajustes por restaurante | restaurante; y mesa de cada sesión viva del restaurante | `leer_estado` lee `Restaurante.activo`; los ajustes cambian el estatus |
| `personal_restaurante` (`activo`, rol, `sesiones_desde`, nombre: el disparador es `UPDATE OF` esas columnas, no avisa por cada intento de PIN ni por `ultimo_acceso_en`) | restaurante | La línea del personal revalida la identidad (AC-40.11) |
| `permiso_rol` | restaurante | La lee el estado del personal (lo que puede hacer quien entra); fija en la v1 salvo `liberar_con_cargos` del capitán (AC-36.8, T-4.46); un cambio avisa al piso. **0005 (T-3.13):** añade `ver_resumen_turno` (mesero no, capitán sí) a la lista del CHECK, a la siembra y a los restaurantes existentes; la lee un solo punto, `app/services/permisos.puede` |
| `platillo`, `categoria_menu` | **excepción** | El menú no viaja por la línea: es público y cacheable en el borde y se refresca cada 25 s (ADR-016). `leer_estado` lee sólo el **nombre** del platillo de lo que se pide (T-3.2: `mi_orden` y los ítems de cada miembro); renombrar un platillo con órdenes en curso no despierta a la mesa y el nombre nuevo se ve en el siguiente cambio de la mesa o al vencer la memoria (60 s) |
| `operador_restaurante` (`INSERT`, `DELETE` y `UPDATE OF activo, rol`; **0008, T-3.7**) | restaurante | La línea del panel del dueño (`GET /admin/eventos`) revalida en cada aviso y latido que el usuario siga siendo dueño activo (`permisos.ROLES_DUENO`); la baja o el cambio de rol la cierran con `fin` (`acceso_revocado`) en el acto. El disparador no ve un cambio de `usuario_id` o `restaurante_id` de la fila: ningún código los escribe (un operador se da de alta o de baja, no se muda); si alguno llegara a escribirlos, se amplía la lista de columnas |
| `duda_mesa` (**0013, T-4.23**) | mesa (la sesión de la fila) y restaurante | «No lo conozco» lo ven los demás comensales (`SesionEstado.dudas`) y el personal (`MesaOp.dudas`, `MiembroOp.no_lo_conocen`) |
| `llave_mesa` (**0013, T-4.23**: `INSERT` y `UPDATE OF entradas_cifras, entradas_qr, sustituida_en`, `WHEN (NEW.dada_por <> 'comensal')`) | restaurante | El piso enseña «Entraron N de M» (`MesaOp.llave_en_curso`). Ni las llaves de un comensal ni los intentos de cifras avisan: un guion que teclea códigos no hace releer el piso a todo el personal (lente de abuso de la Spec 004 §6) |
| `evento_analitica`, `visita_analitica`, `conteo_platillo_dia`, `lote_analitica` (**0014, T-4.28**), `clave_idempotencia`, `importacion_menu`, `usuario`, `entrada_por_red`, `codigo_aparato`, `foto_por_borrar` (**0016, T-4.44**), `baja_restaurante` (**0018, T-4.47**), `comprobacion_correo` (**0019, T-4.58**), `pase_aparato` (**0020, T-4.64**), `suscripcion_aviso` e `intento_aviso` (**0021, T-4.59**), `suscripcion_personal` (**0022, T-4.70**), `aceptacion_terminos` (**0032, T-4.116**), `aviso_comanda` (**0033, T-4.61**) | **excepción** | No cambian lo que ve una mesa ni el personal. La baja avisa por `restaurante`, que cambia en la misma transacción: las líneas del personal y del panel reciben su `fin` |

**Seguridad del disparador:** la función es `SECURITY INVOKER` (por defecto; nunca `DEFINER`) con `SET search_path = pg_catalog, public`; sólo llama a `pg_notify(canal, id::text)` con ids de la propia fila (`NEW` u `OLD`), nunca con texto calculado de otra fuente. `item_orden` y `comanda_orden` no guardan la sesión: su id se lee por llave de la orden o de la comanda de la fila (también un `uuid`), y el restaurante, de la sesión. Los canales `carta_mesa` y `carta_restaurante` son de toda la base: cualquier sesión con permiso de conexión podría emitir un `NOTIFY` en ellos. Un aviso falso sólo provoca una lectura con ETag (que da `304` si nada cambió) porque el aviso no lleva datos y la versión se recalcula de la base; el usuario de la aplicación es el único que se conecta (03 §6) y la escucha ignora lo que no tenga forma de UUID.

### 2.5 Fase 3: aparatos autorizados del personal (Spec 003, ADR-019)

**Hecho en T-3.27** con `migrations/versions/0007_aparatos_del_personal.py`, sólo de expansión (dos tablas nuevas; ningún CHECK ni tipo enumerado ampliado: `deploy/rollback/v0.1.0.sql` no cambia).

```sql
CREATE TABLE aparato_personal (            -- un navegador autorizado para UN restaurante
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurante_id    UUID NOT NULL REFERENCES restaurante(id) ON DELETE CASCADE,
    nombre            VARCHAR(40) NOT NULL,             -- «Tablet de la barra»
    secreto_hash      VARCHAR(64) NOT NULL,             -- SHA-256 del secreto de la cookie; nunca el secreto
    autorizado_en     TIMESTAMPTZ NOT NULL DEFAULT now(),
    ultimo_uso_en     TIMESTAMPTZ NOT NULL DEFAULT now(),  -- vence a los 3 días sin usarse (AC-41.11), se calcula
    ultima_persona_id UUID,                             -- quién entró por última vez (AC-41.6)
    activo            BOOLEAN NOT NULL DEFAULT true,
    baja_en           TIMESTAMPTZ,
    motivo_baja       VARCHAR(20),                      -- dueno · otro_restaurante (AC-41.12; también la que sustituye otra de aquí) · sin_recoger
    sesion_emitida_en TIMESTAMPTZ,                      -- 0022: la sesión abierta en él, o nula tras «Salir» (§2.12)
    UNIQUE (id, restaurante_id),
    FOREIGN KEY (ultima_persona_id, restaurante_id)
        REFERENCES personal_restaurante (id, restaurante_id) ON DELETE SET NULL (ultima_persona_id),
    CONSTRAINT ck_aparato_secreto_hash CHECK (secreto_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT ck_aparato_baja CHECK (activo = (baja_en IS NULL) AND activo = (motivo_baja IS NULL) AND ...)
);
CREATE TABLE codigo_aparato (              -- el código de un solo uso de un aparato sin autorizar
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurante_id      UUID NOT NULL REFERENCES restaurante(id) ON DELETE CASCADE,
    codigo_hash         VARCHAR(64) NOT NULL,   -- HMAC-SHA256(SECRET_KEY, restaurante + código); nunca el código
    secreto_hash        VARCHAR(64) NOT NULL,   -- SHA-256 del secreto de la cookie de espera
    ip_hash             VARCHAR(64),            -- analitica.hash_ip de quien lo pidió: 3 pendientes por IP
    creado_en, vence_en TIMESTAMPTZ NOT NULL,   -- 10 min [supuesto, Spec 003]
    aparato_anterior_id UUID REFERENCES aparato_personal(id) ON DELETE SET NULL,  -- AC-41.12, la única referencia entre restaurantes
    aprobado_en         TIMESTAMPTZ,
    aparato_id          UUID,                   -- FK compuesta (aparato_id, restaurante_id)
    entregado_en        TIMESTAMPTZ             -- la credencial se entrega una sola vez
);
```

Índices en toda FK (`idx_aparato_restaurante`, `idx_aparato_ultima_persona`, `idx_codigo_aparato_{restaurante,anterior,aparato}`), `idx_codigo_aparato_purga (vence_en)` y `idx_codigo_aparato_pendiente (restaurante_id, codigo_hash) WHERE aprobado_en IS NULL`. INV-10 por FK compuestas, y `restaurante_id` inmutable en las dos tablas (`fn_restaurante_id_inmutable`, la de `0002`). **Avisos:** `aparato_personal` es tabla observada (canal del restaurante) sólo por `activo` (`tr_aviso_aparato_personal`, `AFTER DELETE OR UPDATE OF activo`, rama añadida a `fn_avisar_cambio`): la baja corta la línea del personal en el siguiente aviso (AC-41.5); el último uso y quién entró no avisan, y el vencimiento por tiempo lo ve el latido, que relee de la base. `codigo_aparato` es excepción (no la lee ninguna línea).

**El enlace de «Usar este teléfono» (T-4.64, AC-41.15 a AC-41.17)**, con `migrations/versions/0020_pase_del_aparato.py`, sólo de expansión:

```sql
CREATE TABLE pase_aparato (                -- el enlace con el que el dueño autoriza el teléfono que trae en la mano
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurante_id UUID NOT NULL REFERENCES restaurante(id) ON DELETE CASCADE,
    usuario_id     UUID NOT NULL REFERENCES usuario(id) ON DELETE CASCADE,  -- quién lo pidió: al usarlo tiene que seguir siendo propietario
    secreto_hash   VARCHAR(64) NOT NULL UNIQUE,   -- SHA-256 del secreto del enlace; nunca el secreto
    creado_en      TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    vence_en       TIMESTAMPTZ NOT NULL,          -- 2 min [supuesto, Spec 003]
    usado_en       TIMESTAMPTZ,                   -- una sola vez
    CHECK (secreto_hash ~ '^[0-9a-f]{64}$'), CHECK (vence_en > creado_en), CHECK (usado_en IS NULL OR usado_en >= creado_en)
);
```

Índices en las dos FK y en `vence_en` (la purga); `restaurante_id` inmutable. **Gastarlo es una sola sentencia** (`UPDATE … WHERE usado_en IS NULL AND vence_en > clock_timestamp() RETURNING`), con el candado de los aparatos y la fila del restaurante ya tomados: dos teléfonos a la vez dejan un aparato. Pedir otro vence el anterior de esa persona en ese restaurante. El secreto del enlace no es el de la credencial: ésta nace al gastarlo. No avisa a ninguna línea.

### 2.6 Fase 4: la llave de la mesa (Spec 004, ADR-021)

**Hecho en T-4.22** con `migrations/versions/0012_la_llave_de_la_mesa.py`, sólo de expansión (dos tablas nuevas y columnas nulas o con valor por omisión constante; ningún CHECK de `0003` ni tipo enumerado ampliado y ningún estado nuevo de sesión ni de miembro: `deploy/rollback/v0.1.0.sql` no cambia). El QR impreso sólo enseña el menú: escanear no escribe nada (AC-42.1). A la mesa se entra con una llave que enseña alguien de la sala.

```sql
CREATE TABLE llave_mesa (                  -- un QR y seis cifras que meten a UNA mesa (AC-42.4, AC-42.5)
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurante_id     UUID NOT NULL REFERENCES restaurante(id) ON DELETE CASCADE,
    mesa_id            UUID NOT NULL,       -- FK compuesta (mesa_id, restaurante_id) ON DELETE CASCADE
    sesion_id          UUID,                -- la sesión a la que mete; nula con la mesa libre: la fija quien entra primero
    dada_por           VARCHAR(10) NOT NULL,-- personal · operador (el dueño) · comensal
    personal_id        UUID,                -- FK compuesta, SET NULL (personal_id)
    usuario_id         UUID REFERENCES usuario(id) ON DELETE SET NULL,
    miembro_id         UUID,                -- FK compuesta (miembro_id, sesion_id), SET NULL (miembro_id)
    aparato_id         UUID,                -- el aparato autorizado desde el que la dio la persona (Spec 003)
    cupo               SMALLINT NOT NULL,   -- 1..12: los lugares de la mesa (personal) o 1 (comensal)
    entradas_cifras    SMALLINT NOT NULL DEFAULT 0,  -- quién no: sólo cuántos y por qué vía (AC-42.23)
    entradas_qr        SMALLINT NOT NULL DEFAULT 0,
    intentos           SMALLINT NOT NULL DEFAULT 0,  -- cifras equivocadas tecleadas en su mesa mientras vale
    cifras_apagadas_en TIMESTAMPTZ,         -- a los 5 intentos [supuesto] las cifras dejan de valer; el QR no (AC-42.8)
    cifras_hash        VARCHAR(64) NOT NULL,-- HMAC-SHA256(SECRET_KEY, mesa + cifras); nunca las cifras (AC-42.11)
    token_hash         VARCHAR(64) NOT NULL UNIQUE,  -- SHA-256 del secreto del QR (256 bits); nunca el secreto
    creada_en          TIMESTAMPTZ NOT NULL,-- hora de la base (`clock_timestamp()`), como el sello del personal
    vence_en           TIMESTAMPTZ NOT NULL,-- 3 min del personal, 2 min del comensal [supuestos]
    sustituida_en      TIMESTAMPTZ          -- dar otra la sustituye (lectura 2 de la Spec 004)
);
CREATE UNIQUE INDEX uq_llave_mesa_del_personal ON llave_mesa (mesa_id)
    WHERE sustituida_en IS NULL AND dada_por <> 'comensal';   -- una del personal por mesa
CREATE UNIQUE INDEX uq_llave_mesa_del_comensal ON llave_mesa (miembro_id)
    WHERE sustituida_en IS NULL AND dada_por = 'comensal';    -- una por comensal

CREATE TABLE entrada_por_red (             -- AC-42.25: sólo números, por restaurante y día de su zona
    restaurante_id UUID NOT NULL REFERENCES restaurante(id) ON DELETE CASCADE,
    dia            DATE NOT NULL,
    unidos         INTEGER NOT NULL DEFAULT 0,      -- personas que se unieron a una mesa
    desde_el_local INTEGER NOT NULL DEFAULT 0,      -- de ellas, desde la red pública de un aparato autorizado
    PRIMARY KEY (restaurante_id, dia)
);

ALTER TABLE restaurante ADD COLUMN variante_entrada VARCHAR(10) NOT NULL DEFAULT 'segura';  -- segura · comoda (AC-42.14)
ALTER TABLE mesa ADD COLUMN marcada_en TIMESTAMPTZ;                 -- «No había nadie» (AC-42.20; la escribe T-4.23)
ALTER TABLE mesa ADD COLUMN marcada_por_personal_id UUID;           -- FK compuesta, SET NULL (…)
ALTER TABLE mesa ADD COLUMN marcada_por_usuario_id UUID REFERENCES usuario(id) ON DELETE SET NULL;
ALTER TABLE miembro_sesion ADD COLUMN via_entrada VARCHAR(10);      -- cifras · qr · ventana (la de la variante cómoda)
ALTER TABLE miembro_sesion ADD COLUMN minutos_menu SMALLINT;        -- sólo de quien abre la mesa, [0, 120] (AC-42.24)
ALTER TABLE aparato_personal ADD COLUMN red_hash VARCHAR(64);       -- analitica.hash_ip de su red, con la sal del día
```

CHECK con nombre: `ck_llave_mesa_dada_por`, `ck_llave_mesa_dador` (una sola columna de autor y la que corresponde a `dada_por`; la del comensal con su sesión), `ck_llave_mesa_cupo` (`entradas_cifras + entradas_qr <= cupo`), `ck_llave_mesa_intentos`, `ck_llave_mesa_hashes`, `ck_llave_mesa_horas`, `ck_entrada_por_red_conteo`, `ck_restaurante_variante_entrada`, `ck_mesa_marcada` (a lo más un autor y nunca sin hora), `ck_miembro_sesion_via_entrada`, `ck_miembro_sesion_minutos_menu` y `ck_aparato_red_hash`. Índice en toda FK (`idx_llave_mesa_{restaurante,mesa,sesion,personal,usuario,miembro,aparato}`, `idx_mesa_marcada_por_{personal,usuario}`). INV-10 por FK compuestas y `restaurante_id` inmutable en `llave_mesa` (`tr_llave_mesa_restaurante_inmutable`); la sesión de una llave es de **su** mesa (`fk_llave_mesa_sesion_id_mesa_id` contra `uq_sesion_grupal_id_mesa_id`) y ni la mesa ni la sesión ya atada cambian (`tr_llave_mesa_inmutable`, S4 de la ronda 1). `usuario_id` (y `mesa.marcada_por_usuario_id`) no se comprueba en la base contra un operador del restaurante: lo escribe sólo el servicio con el usuario del token, y `llaves.dador_vigente` exige al usarla que siga siendo propietario activo [riesgo aceptado]. Los minutos y la vía van en el miembro y no en `sesion_grupal`, cuyo `tr_aviso_sesion_grupal` vigila una lista cerrada de columnas.

**Quién da la llave se vuelve a comprobar al usarla:** la persona sigue activa, su sello de revocación (`sesiones_desde`) no es posterior a la llave y su aparato sigue autorizado; el dueño sigue siendo propietario; el comensal sigue en la mesa. **Avisos:** `entrada_por_red` es excepción (no la lee ninguna línea; unirse crea un miembro, que sí avisa); `llave_mesa` lo era hasta T-4.23, que la hace avisar al restaurante (§2.4: el piso enseña «Entraron N de M»); `red_hash` no avisa (el disparador de `aparato_personal` sólo vigila `activo`). **Red del local (AC-42.25, lectura 10):** el aparato guarda la huella de su red con la sal del día al renovar su último uso (como mucho cada 5 min); al unirse alguien, su huella se compara con las de los aparatos vigentes del restaurante y sólo se suma al conteo. Con los textos legales publicados sólo se suma a quien ya vio el aviso corto (`X-Carta-Conteo: aviso/<n>`, T-4.114, AC-49.11), también en `unidos`, que deja de ser el total de quienes se unieron. La misma cabecera decide `miembro_sesion.minutos_menu` y, en `POST /p/eventos`, la visita, el conteo por platillo y el lote de §2.7. Sin la cabecera del borde todo cae en el cubo `DIRECTO`, que nunca cuenta como red del local.

**«No lo conozco» (T-4.23, `migrations/versions/0013_dudas_de_la_mesa.py`, sólo de expansión: una tabla nueva y dos disparadores de avisos; ningún CHECK de `0003` ni estado nuevo):**

```sql
CREATE TABLE duda_mesa (                   -- un comensal no reconoce a otro de su mesa (AC-42.16)
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sesion_id        UUID NOT NULL REFERENCES sesion_grupal(id) ON DELETE CASCADE,
    sobre_miembro_id UUID NOT NULL,         -- FK compuesta (sobre_miembro_id, sesion_id) ON DELETE CASCADE
    por_miembro_id   UUID NOT NULL,         -- FK compuesta (por_miembro_id, sesion_id) ON DELETE CASCADE
    creada_en        TIMESTAMPTZ NOT NULL DEFAULT now(),
    resuelta_en      TIMESTAMPTZ,           -- el personal tocó «Todo bien» en la mesa
    CONSTRAINT uq_duda_mesa_sobre_por UNIQUE (sobre_miembro_id, por_miembro_id)  -- un aviso por persona
);
```

CHECK con nombre: `ck_duda_mesa_sobre_otro` (nadie duda de sí mismo) y `ck_duda_mesa_resuelta` (`resuelta_en >= creada_en`). Índices: `idx_duda_mesa_sesion`, `idx_duda_mesa_por` y `uq_duda_mesa_sobre_por` (empieza por `sobre_miembro_id`). INV-10: las dos FK compuestas atan a los dos miembros a **la misma** sesión, y `sesion_id` no cambia (`tr_duda_mesa_sesion_inmutable`). Sin nada del comensal: dos ids opacos de la sesión. **Cuándo deja de salir** (lectura de la maestra del 18 de diciembre, 04 §11): no caduca por reloj (ningún reloj decide en la mesa, T-3.18); deja de salir, y de contar como primer voto, cuando la persona sobre la que es **o quien la dijo** ya no está en la mesa (retirado o flotante, por «sacar entre dos», «quitar», salir, «perdió su lugar» o «pasar la cuenta»; ronda 1, A1) o cuando el personal toca «Todo bien» de esa mesa (`resuelta_en`). A quien es objeto de una duda no le llega en `GET /p/sesion` (ronda 1, B1). Retención: la de la sesión (24 meses, §7); cae con ella en cascada.

### 2.7 Fase 4: la analítica en dos tablas (ADR-022)

**Hecho en T-4.28** con `migrations/versions/0014_analitica_en_dos_tablas.py`, sólo de expansión: tres tablas nuevas que el código de antes no lee, la reescritura de `evento_analitica` que vacía la huella de IP que ya había (`ALTER COLUMN ip_hash … USING NULL`: archivo nuevo, ninguna versión vieja de la fila en el disco) y, en la misma transacción, un disparador que deja vacía la que escriba ese código; las tablas nuevas van al final, porque sus FK bloquean `miembro_sesion` y `platillo` hasta el `commit` (ningún CHECK de `0003`, tipo enumerado ni estado nuevo: `deploy/rollback/v0.1.0.sql` no cambia). `analitica.registrar_lote` escribe un lote en una sola transacción, con `lock_timeout` 1 s, `statement_timeout` 1.5 s y como mucho dos a la vez por worker; un fallo deshace el lote entero y nunca llega a la petición.

```sql
CREATE TABLE visita_analitica (            -- AC-24.1: una fila por miembro y día del restaurante
    miembro_id        UUID NOT NULL REFERENCES miembro_sesion(id) ON DELETE CASCADE,
    dia               DATE NOT NULL,         -- en la `zona_horaria` del restaurante (T-3.19), no en UTC
    veces_menu        SMALLINT NOT NULL,     -- menu_view
    veces_platillo    SMALLINT NOT NULL,     -- dish_view (sólo de un platillo de su restaurante)
    veces_busqueda    SMALLINT NOT NULL,     -- search (nunca el término)
    veces_filtro      SMALLINT NOT NULL,     -- filter (nunca los filtros elegidos)
    familia_navegador VARCHAR(20),           -- la primera del día, de la lista cerrada `FAMILIAS_NAVEGADOR`
    PRIMARY KEY (miembro_id, dia)
);
CREATE INDEX idx_visita_analitica_dia ON visita_analitica (dia);   -- la purga y los reportes por día

CREATE TABLE conteo_platillo_dia (         -- AC-24.1: cuántas veces se abrió cada platillo ese día
    platillo_id    UUID NOT NULL,          -- FK compuesta (platillo_id, restaurante_id) ON DELETE CASCADE
    dia            DATE NOT NULL,
    restaurante_id UUID NOT NULL,
    vistas         INTEGER NOT NULL,
    PRIMARY KEY (platillo_id, dia)
);
CREATE INDEX idx_conteo_platillo_dia_dia ON conteo_platillo_dia (dia);

CREATE TABLE lote_analitica (              -- ADR-022 punto 5: un lote repetido en 24 h no cuenta dos veces
    miembro_id  UUID NOT NULL REFERENCES miembro_sesion(id) ON DELETE CASCADE,
    lote_id     UUID NOT NULL,              -- lo pone el teléfono (`cola.ts`), uno al azar por lote
    recibido_en TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (miembro_id, lote_id)
);
CREATE INDEX idx_lote_analitica_recibido ON lote_analitica (recibido_en);   -- la purga de 24 h
```

CHECK con nombre: `ck_visita_analitica_veces` (ninguna cuenta negativa), `ck_visita_analitica_algo` (alguna mayor que 0), `ck_visita_analitica_familia` (nula o de la lista) y `ck_conteo_platillo_dia_vistas` (mayor que 0). Las sumas saturan en el tope del tipo en vez de desbordar. **INV-10:** la visita y el lote no llevan restaurante ni sesión: cuelgan del miembro, que está atado a su sesión y ésta a su restaurante, así que ninguna fila puede cruzar de restaurante (y la visita pesa menos, §7); el conteo lleva `restaurante_id` con FK compuesta hacia `platillo`, y un `dish_view` de un platillo ajeno o inexistente se descarta entero. **Quién cuenta y cuánto** (ronda 1 de revisión de T-4.28): un `dish_view` del mismo miembro y platillo cuenta como mucho una vez por minuto, también dentro del mismo lote, y el que sobra se descarta entero (ni visita ni conteo): la regla de `cola.ts`, en el servidor porque el conteo no guarda quién y un comensal no debe decidir «los más vistos»; la ventana vive en la memoria de cada worker (`analitica.vistas_recientes`, como mucho 20,000 pares por worker [supuesto], 2.79 MB con el tope lleno (medido con `tracemalloc`, 04 §11); con N workers, hasta N por minuto) y lo que anota un lote que no se confirma se olvida. Un miembro `retirado` o de una sesión que ya no está viva no suma nada; un `flotante` sí, porque todavía lee la mesa. Las filas de cada suma viajan como parámetros de una sentencia fija (SQLAlchemy la compila una vez por proceso; con `.values(filas)` se compilaba en cada lote). **Orden de los candados:** el lote, después las visitas por día y después los conteos por platillo y día, cada grupo en una sola sentencia ordenada por su llave: dos lotes a la vez del mismo comensal, o del mismo platillo desde dos mesas, esperan uno al otro y nunca se interbloquean. **El lote repetido:** `INSERT … ON CONFLICT DO UPDATE … WHERE recibido_en < now() - 24 h`; el segundo que llega mientras el primero no confirma espera su índice único, y si el primero falla, el segundo cuenta. Sin `lote_id` (la pestaña con el JS de antes, ADR-016) el lote cuenta cada vez. **Sin IP:** ninguna tabla nueva tiene dónde guardarla y la analítica ya no llama a `hash_ip`; `tr_evento_analitica_sin_ip` (`BEFORE INSERT OR UPDATE OF ip_hash`) deja vacía la de `evento_analitica` si la escribe el código de antes durante el despliegue o tras un Rollback. **Avisos:** las tres son excepción (§2.4). **Peso** medido con el generador de la investigación sobre este esquema: [`docs/research/2026-12-22-analitica-dos-tablas.md`](../research/2026-12-22-analitica-dos-tablas.md).

### 2.8 Fase 4: las fotos que esperan su borrado (T-4.44)

**Hecho en T-4.44** con `migrations/versions/0016_fotos_por_borrar.py`, sólo de expansión: una tabla que el código de antes no lee ni escribe, sin disparador en `platillo` y sin cambiar ningún CHECK, tipo ni estado (`deploy/rollback/v0.1.0.sql` no cambia).

```sql
CREATE TABLE foto_por_borrar (             -- una fila por archivo de R2 que nadie usa, o que está por subirse
    bucket         VARCHAR(10) NOT NULL,     -- 'publico' (variantes) · 'privado' (originales)
    clave          VARCHAR(500) NOT NULL,
    restaurante_id UUID NOT NULL REFERENCES restaurante(id) ON DELETE CASCADE,
    desde          TIMESTAMPTZ NOT NULL DEFAULT now(),   -- cuándo dejó de usarse: el plazo cuenta desde aquí
    borrando_desde TIMESTAMPTZ,              -- el trabajo la apartó para borrarla
    PRIMARY KEY (bucket, clave)
);
CREATE INDEX idx_foto_por_borrar_desde ON foto_por_borrar (desde);
CREATE INDEX idx_foto_por_borrar_restaurante ON foto_por_borrar (restaurante_id);
```

CHECK con nombre: `ck_foto_por_borrar_bucket` y `ck_foto_por_borrar_clave` (la clave empieza por la carpeta de fotos de su bucket y por su propio restaurante, `platillos/<restaurante_id>/` o `originales/<restaurante_id>/`, y tiene la forma que admite el almacén: sin `..` y sin nombres vacíos). El bucket privado guarda también los respaldos y los PDF de las cartas, y una fila de esta tabla no puede apuntar a ellos ni a la foto de otro restaurante.

**Quién la escribe** (`app/services/fotos_sin_uso.py`). Subir una foto anota sus archivos y confirma **antes** de guardarlos en R2; la transacción que cambia el platillo anota los que deja y quita los que usa. Quitar la foto anota los que deja. Cambiar o quitar `restaurante.logo_url` anota el archivo que deja, si era una foto de Carta, a nombre del restaurante de su carpeta (`operadores.actualizar_restaurante`). Se anota aunque alguien más use el mismo archivo. Toda anotación toma antes la fila de su restaurante, `FOR KEY SHARE`, también al subir una foto; si la misma petición cambia la dirección (`slug`), las dos filas de `restaurante` se toman antes de escribir nada, `FOR NO KEY UPDATE` y por `id` (T-4.79).

**Quién la vacía.** El último paso de `sesion.TrabajoPeriodico`, 35 días después. **La fila sólo dice cuál revisar, nunca basta para borrar.** Antes de borrar cuentan dos cosas: que nadie use el archivo, y que no se haya guardado en R2 dentro del plazo (la versión de antes no conoce la tabla y pudo volver a ponerlo).

**Quién usa un archivo** lo decide una sola función, `fotos_sin_uso.Uso.nombra`, que siguen el trabajo y `scripts/fotos_sin_dueno.py`: los platillos de su restaurante, activos o de baja, y el logo de **cualquier** restaurante. El dueño de dos puede copiar la dirección de una foto y pegarla de logo en el otro. El logo se busca por el hash que lleva el nombre del archivo, así que cuenta aunque la dirección esté codificada o lleve algo detrás. Un restaurante ajeno puede retener así una foto, nunca borrarla.

**Por turnos.** Cada vuelta toma un archivo de cada restaurante, en un orden al azar que cambia de vuelta en vuelta, y quien tiene muchos usa lo que sobra. Lo que falló en R2 va detrás de lo que no se ha intentado.

**La carrera** con quien vuelve a subir la misma foto, que da la misma clave: el trabajo toma la fila con `FOR UPDATE SKIP LOCKED` y confirma `borrando_desde` antes de hablar con R2. Quien sube y encuentra su clave apartada guarda la foto con otro nombre; si él llegó primero, la fila ya no está vencida. El apartado dura 4 min y después otra vuelta retoma la fila: la fila se quita sólo cuando el archivo ya no está, así que un proceso que muere a la mitad no deja un archivo que nadie conozca. Ninguna conexión de la base espera a R2.

**Lo que no cubre.** Con R2 no hay candado, y quedan tres huecos: (1) un proceso que se congela más de 4 min justo entre su última comprobación y el borrado, si mientras otro termina con la fila y alguien vuelve a subir la foto con su nombre de siempre: al despertar la borra; (2) tras un rollback hecho más de 35 días después del despliegue, la versión de antes, que no mira el apartado, si vuelve a subir la foto entre la pregunta de la fecha y el borrado; (3) quien pega de logo la dirección de una foto que ya está apartada. En los tres se vuelve a subir la foto. Y un rollback puede dejar una fila más vieja que el último uso: un platillo deja una foto que otro, o un logo, todavía usa, y queda su fila; la versión de antes quita ese último uso sin anotarlo; al redesplegar ésta, pasados los 35 días de la fila, la foto se borra en la primera vuelta aunque se viera el día anterior, y un respaldo de esos días la nombra.

**Avisos:** excepción (§2.4).

### 2.9 Fase 4: la baja de un restaurante (T-4.47, ADR-024)

**Hecho en T-4.47** con `migrations/versions/0018_baja_de_un_restaurante.py`, sólo de expansión: una tabla que el código de antes no lee ni escribe. Ningún CHECK, tipo ni estado cambia (`deploy/rollback/v0.1.0.sql` sigue igual).

```sql
CREATE TABLE baja_restaurante (            -- una fila por cada vez que se dio de baja
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurante_id UUID NOT NULL,            -- sin llave foránea: tendrá que sobrevivir a su borrado (etapa 2)
    pedida_en      TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    deshecha_en    TIMESTAMPTZ,              -- cuándo se volvió a abrir; nula mientras está viva
    CONSTRAINT ck_baja_restaurante_deshecha CHECK (deshecha_en IS NULL OR deshecha_en >= pedida_en)
);
CREATE UNIQUE INDEX uq_baja_restaurante_viva ON baja_restaurante (restaurante_id) WHERE deshecha_en IS NULL;
```

**Apagar no es borrar.** La baja (`app/services/bajas.py`) pone `restaurante.activo = false`, crea su fila y deja como `fallido` las importaciones en espera o en curso. Nada más cambia. **`activo` es lo único que miran las demás rutas; la fila sólo dice quién lo apagó:** con una baja viva, el dueño, que puede volver a abrirlo; sin ella, Carta, y para su dueño es un 404. Por eso suspender a mano cierra también la baja viva (`deploy/README.md`). La fila no guarda quién la pidió, ni nombres, ni correos.

**El candado.** Es el único `FOR UPDATE` completo sobre `restaurante` (los demás son `FOR NO KEY UPDATE`, T-4.49), y tiene que serlo: abrir una mesa inserta en `sesion_grupal`, y esa llave foránea toma el restaurante `FOR KEY SHARE`, que choca con `FOR UPDATE` y con nada menor. **Primero el candado, después contar las mesas** (`sesion.ESTADOS_VIVOS`). No se abraza con nadie: con el restaurante en la mano, la baja sólo pide filas de `importacion_menu`. `tests/unit/test_candado_del_restaurante.py` lleva la excepción escrita y falla si aparece otra.

| Durante la baja llega… | Qué pasa |
|---|---|
| Abrir una mesa o usar una llave | Espera; después, 410 «La mesa se cerró» y ninguna sesión. Si llegó antes, la baja da 409 `MESAS_ABIERTAS` |
| «Dar entrada» con la mesa libre | Puede salir una llave que no abre nada. Si se reabre antes de que venza, sirve |
| Validar un pago | Queda validado, y la baja da 409: esa mesa sigue abierta |
| Liberar la última mesa | Queda libre. Si la baja llega mientras confirma, la espera y procede; si llega antes, 409 y el siguiente intento procede |
| Subir un PDF, reintentarlo o confirmar una carta | 404, sin filas ni archivos |
| Subir una foto | 404 si ya no ve el platillo; si lo había visto, queda guardada |
| Cambiar los ajustes, el equipo o las mesas | Espera y se guarda en el restaurante apagado, sin prenderlo |

**Una copia restaurada** de antes de la baja trae el restaurante abierto: el rastro es el correo a operación (`deploy/README.md` §8.8).

**Avisos:** excepción (§2.4).

### 2.10 Fase 4: el correo comprobado (T-4.58, ADR-025 §7)

```sql
ALTER TABLE restaurante
    ADD COLUMN correo_comprobado_huella     VARCHAR(64),  -- la huella del correo que se comprobó
    ADD COLUMN correo_comprobado_usuario_id UUID REFERENCES usuario(id) ON DELETE RESTRICT;
    -- ck_restaurante_correo_comprobado: con cuenta tiene que haber huella

CREATE TABLE comprobacion_correo (         -- una fila por correo mandado; nunca la dirección
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurante_id UUID NOT NULL REFERENCES restaurante(id) ON DELETE CASCADE,
    usuario_id     UUID REFERENCES usuario(id) ON DELETE SET NULL,  -- la cuenta que lo pidió
    motivo         VARCHAR(20) NOT NULL,   -- comprobacion | otro_telefono (T-4.59)
    huella         VARCHAR(64) NOT NULL,   -- la dirección, sin contar mayúsculas
    huella_buzon   VARCHAR(64) NOT NULL,   -- además, sin lo que sigue a un «+» y, en Gmail, sin puntos
    pedida_en      TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    salio_en       TIMESTAMPTZ,            -- nula: no se sabe si salió
    rechazada_en   TIMESTAMPTZ             -- «No es para mí»
);
```

**Comprobado es una comparación, no una marca:** la huella guardada es la del correo de Ajustes de ahora. Si el correo cambia, deja de coincidir sin que nadie borre nada. Con cuenta, además, esa persona tiene que seguir siendo dueña, y se mira cada vez que se va a escribir. **`correo_comprobado.correo_que_vale` es el único sitio que lo decide.**

- **Por qué `RESTRICT` y no `SET NULL`** en la cuenta: con la columna vacía, un correo que se comprobó solo pasaría por uno confirmado con el botón y seguiría recibiendo avisos sin su dueño.
- **Las huellas son HMAC con `SECRET_KEY`.** Cambiarla olvida lo comprobado y los rechazos: los correos de una cuenta se comprueban solos otra vez y los demás piden el botón.
- **El orden de los candados:** `restaurante` (`FOR NO KEY UPDATE`), el candado único de los topes y las filas de `comprobacion_correo`. Nadie espera a Resend con uno en la mano.
- **Los topes de lo que salió se cuentan aquí**, no en la memoria: valen igual con varios procesos. Los rechazos que bastan para no preguntarle más a un buzón se cuentan por cuenta (`usuario_id`); las cuentas que ya no están cuentan juntas como una.

**Avisos:** excepción (§2.4).

### 2.11 Fase 4: los teléfonos del dueño (T-4.59, ADR-025 §4)

```sql
CREATE TABLE suscripcion_aviso (           -- un navegador que aceptó recibir avisos
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    usuario_id      UUID REFERENCES usuario(id) ON DELETE CASCADE,  -- nulo mientras espera su código
    clase           VARCHAR(10) NOT NULL,          -- android | iphone, según a qué servicio va
    destino         VARCHAR(1024) NOT NULL,        -- la dirección del teléfono: un secreto
    destino_huella  VARCHAR(64) NOT NULL UNIQUE,   -- su SHA-256: con ella se busca y se compara
    p256dh          VARCHAR(87) NOT NULL,          -- la llave del navegador
    auth            VARCHAR(22) NOT NULL,          -- su secreto
    llave_huella    VARCHAR(64) NOT NULL,          -- la de la AVISOS_LLAVE con la que se suscribió
    creada_en       TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    vence_en        TIMESTAMPTZ,                   -- sólo sin conectar: 10 minutos
    codigo_huella   VARCHAR(64) UNIQUE,            -- HMAC del código que enseña el iPhone
    red_huella      VARCHAR(64),                   -- de qué red se pidió; las dos, sólo mientras espera su código
    bloque_huella   VARCHAR(64),                   -- y de qué /48, si es IPv6
    numero_huella   VARCHAR(64),                   -- HMAC del número que le llegó
    numero_intentos SMALLINT NOT NULL DEFAULT 0,   -- 3 como mucho
    conectada_en    TIMESTAMPTZ,                   -- desde aquí recibe avisos
    confirmada_en   TIMESTAMPTZ                    -- la última vez que enseñó uno
);
CREATE TABLE intento_aviso (               -- un código escrito, una prueba mandada o un cambio de correo avisado
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    usuario_id UUID NOT NULL REFERENCES usuario(id) ON DELETE CASCADE,
    motivo     VARCHAR(10) NOT NULL,               -- codigo | prueba | correo
    restaurante_id UUID REFERENCES restaurante(id) ON DELETE CASCADE,  -- sólo con `correo`: de cuál cambió
    en         TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
```

**El teléfono es de una persona, no de un restaurante.** De qué restaurantes le toca saber se busca al enviar, con quién es dueño activo de un restaurante activo en ese momento: perder el rol o dar de baja el restaurante lo calla sin tocar su fila.

| Estado | `usuario_id` | `codigo_huella` | `vence_en` | `conectada_en` | Qué se le envía |
|---|---|---|---|---|---|
| Espera que alguien escriba su código (iPhone) | — | sí | sí | — | Nada |
| Espera el número (iPhone) o que conteste la de prueba (Android) | sí | — | sí | — | Sólo la de prueba |
| Conectado | sí | — | — | sí | Todo |

`ck_suscripcion_aviso_pasos` no admite otra combinación.

- **`destino`, `p256dh` y `auth` no salen de aquí** más que para enviar: ni en una respuesta, ni en el registro, ni en un error. **`app.services.telefonos_dueno` es el único módulo que los lee.**
- **Cinco por persona,** contados con su fila de `usuario` tomada `FOR NO KEY UPDATE`. Cuentan los conectados con la llave vigente. **El orden de los candados:** el de los códigos pendientes (consultivo) va solo; `usuario` y después `suscripcion_aviso`. Nadie espera al servicio de avisos con uno en la mano.
- **Por qué `intento_aviso`:** un código equivocado no corresponde a ninguna fila, y el tope de pruebas es de la persona aunque quite y ponga teléfonos. El del correo es por persona **y restaurante**: con uno por persona, gastarlo en un restaurante callaba los cambios de otro. `ck_intento_aviso_restaurante` exige el restaurante con `correo` y no lo admite con los demás.
- **`llave_huella`:** al cambiar `AVISOS_LLAVE`, las de antes no se intentan, su acuse no cuenta y el panel ofrece activar otra vez. Cuándo se van: §7. **Sin `AVISOS_LLAVE`** no se conecta ni se envía nada, pero ver los suyos, quitar uno y salir siguen: con la misma llave de vuelta, los que queden suenan otra vez.
- **Los códigos sin escribir** se cuentan por red, por bloque de redes (el `/48` de una IPv6: puede ser de un solo cliente o, en una red móvil, de varios) y en total: 3, 20 y 1,000 [supuestos]. Llenos los 1,000, sigue entrando uno por bloque que no tenga ninguno, hasta otros 1,000 [supuesto].
- **El número de un iPhone** sale de su `id` y de `SECRET_KEY`, así que es el mismo en todas sus pruebas; `numero_huella` dice que falta escribirlo.

**Avisos:** excepción (§2.4).

### 2.12 Fase 4: los avisos al personal en turno (T-4.70, ADR-025 §10)

```sql
CREATE TABLE suscripcion_personal (        -- el navegador de un aparato autorizado que recibe avisos
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurante_id   UUID NOT NULL REFERENCES restaurante(id) ON DELETE CASCADE,
    aparato_id       UUID NOT NULL UNIQUE,          -- una por aparato: activar otra vez sustituye
    destino          VARCHAR(1024) NOT NULL,        -- la dirección del navegador: un secreto
    destino_huella   VARCHAR(64) NOT NULL UNIQUE,   -- su SHA-256: con ella se busca y se compara
    p256dh           VARCHAR(87) NOT NULL,          -- la llave del navegador
    auth             VARCHAR(22) NOT NULL,          -- su secreto
    llave_huella     VARCHAR(64) NOT NULL,          -- la de la AVISOS_LLAVE con la que se suscribió
    creada_en        TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    confirmada_hasta TIMESTAMPTZ,                   -- la última revisión de comandas que enseñó
    FOREIGN KEY (aparato_id, restaurante_id)
        REFERENCES aparato_personal (id, restaurante_id) ON DELETE CASCADE
);
ALTER TABLE aparato_personal ADD COLUMN sesion_emitida_en TIMESTAMPTZ;  -- la sesión abierta en él
```

**La suscripción es del aparato; la sesión, también.** La fila no dice de quién es: lo dice el aparato, con `ultima_persona_id` y `sesion_emitida_en`, que es la misma hora de emisión que lleva la cookie de esa persona, al microsegundo. Entrar con PIN escribe las dos en la sentencia con que ya anotaba quién entró, tenga o no avisos el aparato; «Salir» vacía la segunda, sólo si la abierta es de esa misma persona, aunque su cookie sea de una entrada anterior; sin cookie, la que haya: la respuesta de «Entrar» pudo perderse con la sesión ya anotada, y nadie más podría cerrarla.

**A quién se le envía se busca en cada envío** (`telefonos_personal.a_quien`, una consulta), y contesta también «¿este aparato recibe?». Todo tiene que cumplirse en ese momento, con la hora de la base:

| Se exige | Se cae con |
|---|---|
| El aparato autorizado: activo y usado en los últimos 3 días | Su baja, o que venza. **Recibir un aviso no cuenta como uso** |
| Una sesión abierta en él, emitida hace menos de 12 horas | «Salir», o el paso del tiempo |
| La persona de esa sesión, activa y del mismo restaurante | Su baja |
| `sesion_emitida_en >= personal_restaurante.sesiones_desde` | El cambio de su PIN, o su baja aunque la reactiven |
| El restaurante abierto | Su baja, o que Carta lo apague |
| La suscripción hecha con la `AVISOS_LLAVE` de hoy | Cambiar la llave: hay que activar otra vez |

- **`destino`, `p256dh` y `auth` no salen de aquí** más que para enviar; `app.services.telefonos_personal` es el único módulo que los lee.
- **Activar toma la fila del aparato** `FOR NO KEY UPDATE` y exige que su sesión abierta sea la de quien pide. Si no lo es (salió mientras la petición viajaba, entró otra persona, o entró antes de esta versión), 409 y no guarda nada. «Quitar» la toma también: sin ella no ve la que otra pestaña está activando y dice que se quitó. **El orden de los candados:** `personal_restaurante`, `aparato_personal`, `suscripcion_personal`, y dos suscripciones, por id (dos aparatos que se cambian su dirección a la vez se abrazaban).
- **`confirmada_hasta` calla sólo a ese aparato,** hasta que haya una comanda que olvidar más nueva, y sólo mientras siga abierta la sesión que la vio: cuenta si es posterior a `sesion_emitida_en`. No marca la comanda ni toca a los demás.
- **Volver a una versión anterior y otra vez adelante:** la vieja escribe `ultima_persona_id` y no la otra, y su «Salir» no vacía nada. Queda, como mucho, la sesión de la última entrada con esta versión, que vale hasta 12 horas después de emitida: en ese rato puede sonar un aparato del que ya salieron. Entrar o salir con esta versión lo corrige.

**Avisos:** excepción (§2.4). La columna del aparato tampoco avisa: `tr_aviso_aparato_personal` sólo mira `activo`.

### 2.13 Fase 4: quién aceptó los términos (T-4.116, ADR-027 §6)

**Hecho en T-4.116** con `migrations/versions/0032_aceptacion_terminos.py`, sólo de expansión: una tabla que el código de antes no lee ni escribe. Ningún CHECK, tipo ni estado de otra tabla cambia (`deploy/rollback/` sigue igual).

```sql
CREATE TABLE aceptacion_terminos (         -- una fila por restaurante, persona y versión
    restaurante_id UUID        NOT NULL REFERENCES restaurante(id) ON DELETE RESTRICT,
    usuario_id     UUID        NOT NULL REFERENCES usuario(id) ON DELETE RESTRICT,
    version        INT         NOT NULL,     -- la de `terminos` en docs/legal/versiones/indice.json
    huella         VARCHAR(64) NOT NULL,     -- SHA-256 del archivo que se enseñó
    aceptada_en    TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT pk_aceptacion_terminos PRIMARY KEY (restaurante_id, usuario_id, version),
    CONSTRAINT ck_aceptacion_terminos_version CHECK (version >= 1),
    CONSTRAINT ck_aceptacion_terminos_huella CHECK (huella ~ '^[0-9a-f]{64}$')
);
CREATE INDEX idx_aceptacion_terminos_usuario ON aceptacion_terminos (usuario_id);
```

**Es la prueba de un contrato, y la cuida la base, no el código:**

- `tr_aceptacion_terminos_inmutable` pone la hora en cada `INSERT`, aunque quien inserte mande otra, y rechaza todo `UPDATE`, también con la puerta de §5.1 abierta.
- Lleva el candado de §5.1 contra `DELETE` y `TRUNCATE`.
- Las dos llaves foráneas son `RESTRICT`: quien borre un restaurante o una cuenta (la semilla, las pruebas) borra antes sus aceptaciones, a propósito.
- La llave deja una sola por restaurante, persona y versión: repetir no cambia la primera.

**No dice quién es la persona,** sólo su cuenta. Al quitar los datos de un dueño (§5.2) su `usuario` se queda sin nombre y sin su cuenta de Firebase, y la aceptación no cambia (AC-49.22).

**Cuándo falta.** Cuando el restaurante no tiene ninguna, de quien sea, de una versión igual o mayor que la última que la pide y ya vale (la 1 siempre la pide). Lo calcula `app/services/aceptaciones.py` en cada lectura; no se guarda. **Con los textos sin publicar nadie lee ni escribe esta tabla** (AC-49.5).

**Los candados.** Al crear, va en el mismo punto de guardado que el restaurante y su operador. Después, `aceptar` toma el restaurante `FOR NO KEY UPDATE` y vuelve a mirar que siga abierto y que la persona siga siendo su dueña: dar de baja y quitar los datos de un dueño también lo toman, y en el mismo orden (restaurante y después cuenta).

**Avisos:** excepción (§2.4).

### 2.14 Fase 4: qué se hizo por cada comanda sin atender (T-4.61, ADR-025 §5)

**Hecho en T-4.61** con `migrations/versions/0033_avisos_de_comandas.py`, sólo de expansión: una tabla que el código de antes no lee ni escribe y un índice único que nada puede violar. Ningún CHECK, tipo ni estado de otra tabla cambia (`deploy/rollback/` sigue igual).

```sql
CREATE TABLE aviso_comanda (               -- una comanda sin atender que ya le toca a su dueño
    comanda_id      UUID PRIMARY KEY,
    restaurante_id  UUID NOT NULL,
    vista_en        TIMESTAMPTZ NOT NULL,           -- la revisión la vio; antes de enviar nada
    correo_en       TIMESTAMPTZ,                    -- salió por correo: se acabó el correo
    confirmada_en   TIMESTAMPTZ,                    -- un teléfono del dueño la enseñó: se acabó todo
    sin_via_en      TIMESTAMPTZ,                    -- se le dijo a Carta que no había por dónde avisar
    FOREIGN KEY (comanda_id, restaurante_id)
        REFERENCES comanda (id, restaurante_id) ON DELETE CASCADE
);
ALTER TABLE comanda ADD CONSTRAINT uq_comanda_id_restaurante_id UNIQUE (id, restaurante_id);
```

**Que haya fila quiere decir que le toca al dueño:** a los 25 minutos, o a los 10 si ningún aparato del personal puede recibir el aviso. Mientras sólo le toca al personal no hay fila: lo que enseñó cada aparato está en su `confirmada_hasta` (§2.12), y no marca la comanda.

- **`vista_en` se escribe para todas antes de enviar nada,** y las otras tres sólo cuando consta. Si el proceso muere en medio, la revisión siguiente, suya o del otro proceso, sigue donde iba: una notificación que no se confirmó se repite, y un correo sólo se repite si murió entre que Resend lo aceptó y que se anotó.
- **`confirmada_en` y `correo_en` son independientes.** Que Resend acepte un correo no calla la notificación. El acuse pone la primera a las de su restaurante con `vista_en` hasta la hora en que se armó el aviso: una comanda vista después no estaba en él.
- **El correo espera 4 minutos desde `vista_en`,** lo que vive la notificación en su servicio, salvo que no haya a quién notificar.
- **Quien cambia varias filas las toma antes por `comanda_id`:** el acuse y el correo tocan las mismas a la vez.

**Avisos:** excepción (§2.4): no la lee ninguna pantalla.

## 3. Alteraciones a tablas existentes

```sql
-- PLATILLO
ALTER TABLE platillo DROP COLUMN IF EXISTS modelo_3d_url;
ALTER TABLE platillo ADD COLUMN disponible BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE platillo ADD COLUMN foto_thumb_url VARCHAR(500);
ALTER TABLE platillo ADD COLUMN foto_detalle_url VARCHAR(500);
ALTER TABLE platillo ADD COLUMN foto_original_url VARCHAR(500);
CREATE TYPE imagen_tipo AS ENUM ('foto','ilustracion_categoria','ilustracion_generada');
ALTER TABLE platillo ADD COLUMN imagen_tipo imagen_tipo NOT NULL DEFAULT 'ilustracion_categoria';
ALTER TABLE platillo ADD COLUMN ilustracion_clave VARCHAR(40);
ALTER TABLE platillo ADD COLUMN no_disponible_desde TIMESTAMPTZ;
ALTER TABLE platillo ADD COLUMN no_disponible_por UUID REFERENCES personal_restaurante(id) ON DELETE SET NULL;
ALTER TABLE platillo ADD COLUMN orden INTEGER NOT NULL DEFAULT 0;
CREATE INDEX idx_platillo_categoria_orden ON platillo (categoria_id, orden);
CREATE INDEX idx_platillo_no_disponible_por ON platillo (no_disponible_por);
ALTER TABLE platillo ADD CONSTRAINT ck_platillo_alergenos_lista CHECK (jsonb_typeof(alergenos) = 'array');
ALTER TABLE platillo ADD CONSTRAINT ck_platillo_etiquetas_lista CHECK (jsonb_typeof(etiquetas) = 'array');
-- 0024 (T-4.84, Spec 009, regla 8): lo que el dueño contestó «No lo lleva», con el trozo de texto por el que se le
-- preguntó: [{"alergeno": "huevo", "trozo": "mayonesa"}]. Sin índice. Sólo del panel: nunca sale en /p (AC-47.7), no va
-- en importacion_menu.resultado y el servidor no decide con ella; las reglas las aplica el panel.
ALTER TABLE platillo ADD COLUMN no_lo_lleva JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE platillo ADD CONSTRAINT ck_platillo_no_lo_lleva_lista CHECK (jsonb_typeof(no_lo_lleva) = 'array');
-- 0025 (T-4.82, Spec 009): «¿Qué lleva?», con las palabras del dueño y nunca obligatorio. Nulo es «no lo dijo»; vacío no
-- existe. Sale en el menú público, en el detalle (que termina en «No es todo.») y en la carta descargada. Sin índice.
ALTER TABLE platillo ADD COLUMN que_lleva TEXT;
ALTER TABLE platillo ADD CONSTRAINT ck_platillo_que_lleva CHECK (char_length(que_lleva) <= 300 AND que_lleva ~ '\S');
-- CATEGORIA_MENU: unicidad sólo entre las activas (regla dura 9)
ALTER TABLE categoria_menu DROP CONSTRAINT categoria_menu_restaurante_id_nombre_key;
CREATE UNIQUE INDEX uq_categoria_activa_por_nombre
    ON categoria_menu (restaurante_id, lower(btrim(nombre))) WHERE activa;
-- RESTAURANTE
ALTER TABLE restaurante ADD CONSTRAINT ck_restaurante_slug CHECK (slug <> '');

-- MESA
ALTER TABLE mesa RENAME COLUMN qr_code TO codigo_publico;
ALTER TABLE mesa ADD COLUMN codigo_revocado_en TIMESTAMPTZ;
ALTER TABLE mesa ADD CONSTRAINT ck_codigo_largo CHECK (length(codigo_publico) >= 22);
ALTER TABLE mesa ADD CONSTRAINT ck_mesa_capacidad CHECK (capacidad > 0);
ALTER TABLE mesa DROP CONSTRAINT mesa_restaurante_id_numero_key;   -- regla dura 9
CREATE UNIQUE INDEX uq_mesa_activa_por_numero ON mesa (restaurante_id, numero) WHERE activa;

-- SESION_GRUPAL
ALTER TABLE sesion_grupal ADD COLUMN ultima_actividad_en TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE sesion_grupal ADD COLUMN cerrada_por_personal_id UUID REFERENCES personal_restaurante(id) ON DELETE SET NULL;
CREATE INDEX idx_sesion_cerrada_por ON sesion_grupal (cerrada_por_personal_id);
CREATE UNIQUE INDEX uq_sesion_viva_por_mesa ON sesion_grupal (mesa_id)
    WHERE estado IN ('activa','lista_para_enviar');

-- MIEMBRO_SESION
ALTER TABLE miembro_sesion ADD COLUMN alias VARCHAR(24);
ALTER TABLE miembro_sesion ADD COLUMN color_avatar VARCHAR(7);
ALTER TABLE miembro_sesion ADD CONSTRAINT ck_miembro_sesion_color
    CHECK (color_avatar IS NULL OR color_avatar ~ '^#[0-9A-Fa-f]{6}$');

-- ORDEN_PERSONAL
ALTER TABLE orden_personal ADD COLUMN bloqueada BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE orden_personal ADD COLUMN confirmada_en TIMESTAMPTZ;
-- INV-3: bloqueada sigue al estado (confirmada, enviada y cerrada van bloqueadas)
ALTER TABLE orden_personal ADD CONSTRAINT ck_orden_bloqueada_coherente CHECK (bloqueada = (estado <> 'armando'));
-- ITEM_ORDEN
ALTER TABLE item_orden ADD CONSTRAINT ck_item_orden_notas CHECK (notas IS NULL OR length(notas) <= 140);  -- AC-10.1
ALTER TABLE item_orden ADD CONSTRAINT ck_item_orden_precio CHECK (precio_unitario >= 0);
ALTER TABLE item_orden ADD CONSTRAINT ck_item_orden_subtotal CHECK (subtotal >= 0);
-- 0030 (T-4.132): a qué hora se agregó. La pone la base y nadie la manda ni la cambia: INV-3 compara la fila entera.
-- Nula en lo de antes. Toda lista que alguien lee va por (agregado_en NULLS FIRST, id), con
-- `app/services/como_se_agregaron.py`; los candados y las sumas, por id. En dos sentencias: con el valor en el
-- ADD COLUMN se reescribiría la tabla y lo de antes llevaría la hora del despliegue. Sin índice.
ALTER TABLE item_orden ADD COLUMN agregado_en TIMESTAMPTZ;
ALTER TABLE item_orden ALTER COLUMN agregado_en SET DEFAULT clock_timestamp();
CREATE UNIQUE INDEX uq_orden_viva_por_miembro ON orden_personal (miembro_id)
    WHERE estado IN ('armando','confirmada');

-- COMANDA
ALTER TYPE estado_comanda ADD VALUE 'servida';
ALTER TABLE comanda ADD COLUMN servida_en TIMESTAMPTZ;
ALTER TABLE comanda DROP COLUMN atendida_por;
ALTER TABLE comanda ADD COLUMN atendida_por_personal_id UUID REFERENCES personal_restaurante(id) ON DELETE SET NULL;
CREATE INDEX idx_comanda_restaurante ON comanda (restaurante_id);
CREATE INDEX idx_comanda_atendida_por ON comanda (atendida_por_personal_id);
-- INV-6 ampliado: servida exige atendida_en y servida_en >= atendida_en
ALTER TABLE comanda DROP CONSTRAINT ck_comanda_terminal;
ALTER TABLE comanda ADD CONSTRAINT ck_comanda_terminal CHECK (
    (estado = 'abierta'  AND atendida_en IS NULL     AND servida_en IS NULL) OR
    (estado = 'atendida' AND atendida_en IS NOT NULL AND servida_en IS NULL) OR
    (estado = 'servida'  AND atendida_en IS NOT NULL AND servida_en >= atendida_en) OR
    (estado = 'cancelada'));

-- COMANDA_ORDEN: una orden se cobra en una sola comanda
ALTER TABLE comanda_orden ADD CONSTRAINT uq_comanda_orden_orden_id UNIQUE (orden_id);

-- LLAMADA_MESERO: índices de apoyo a sus llaves foráneas
CREATE INDEX idx_llamada_restaurante ON llamada_mesero (restaurante_id);
CREATE INDEX idx_llamada_mesa ON llamada_mesero (mesa_id);
CREATE INDEX idx_llamada_sesion ON llamada_mesero (sesion_id);
CREATE INDEX idx_llamada_miembro ON llamada_mesero (miembro_id);
CREATE INDEX idx_llamada_atendida_por ON llamada_mesero (atendida_por_personal_id);

-- OPERADOR_RESTAURANTE y EVENTO_ANALITICA: ídem
CREATE INDEX idx_operador_restaurante ON operador_restaurante (restaurante_id);
CREATE INDEX idx_evento_mesa ON evento_analitica (mesa_id);
CREATE INDEX idx_evento_miembro ON evento_analitica (miembro_id);
CREATE INDEX idx_evento_platillo ON evento_analitica (platillo_id);
```

> Como **no existe ninguna base en producción**, la migración `0001_base_v1` crea el esquema final directamente, en lugar de la secuencia 0001–0008 de agosto. Las sentencias de arriba describen el delta conceptual, no el orden de ejecución.
>
> Detalles de la migración real (T-0.2): los `id` usan `gen_random_uuid()` (nativo desde PostgreSQL 13; no hace falta la extensión `uuid-ossp`); los índices `idx_comanda_mesa` e `idx_importacion_restaurante` son ascendentes (un índice B-tree se recorre en ambos sentidos); `item_orden.platillo_id` es `ON DELETE RESTRICT` (INV-4); los estados de `sesion_grupal` y `orden_personal` siguen siendo `VARCHAR` con `CHECK`, y sólo `comanda`, `importacion_menu`, `imagen_tipo` y los roles usan tipos enumerados. Los triggers INV-3 (`tr_item_orden_inmutable`) e INV-8 (`tr_comanda_orden_misma_sesion`) y el `downgrade()` completo viven en `migrations/versions/0001_base_v1.py`; `tests/unit/test_modelos.py` comprueba con `compare_metadata` que los modelos y el esquema real coinciden.

---

## 4. Diagrama

```mermaid
erDiagram
  RESTAURANTE ||--o{ CATEGORIA_MENU : agrupa
  RESTAURANTE ||--o{ PLATILLO : ofrece
  RESTAURANTE ||--o{ MESA : tiene
  RESTAURANTE ||--o{ OPERADOR_RESTAURANTE : administra
  RESTAURANTE ||--o{ PERSONAL_RESTAURANTE : emplea
  RESTAURANTE ||--o{ IMPORTACION_MENU : importa
  RESTAURANTE ||--o{ EVENTO_ANALITICA : registra
  USUARIO ||--o{ OPERADOR_RESTAURANTE : es
  CATEGORIA_MENU ||--o{ PLATILLO : contiene
  MESA ||--o{ SESION_GRUPAL : hospeda
  SESION_GRUPAL ||--o{ MIEMBRO_SESION : incluye
  MIEMBRO_SESION ||--o{ ORDEN_PERSONAL : arma
  ORDEN_PERSONAL ||--o{ ITEM_ORDEN : contiene
  PLATILLO ||--o{ ITEM_ORDEN : aparece_en
  SESION_GRUPAL ||--o{ COMANDA : produce
  COMANDA ||--o{ COMANDA_ORDEN : agrupa
  ORDEN_PERSONAL ||--o{ COMANDA_ORDEN : entra_en
  SESION_GRUPAL ||--o{ LLAMADA_MESERO : solicita
  PERSONAL_RESTAURANTE ||--o{ COMANDA : atiende
  PERSONAL_RESTAURANTE ||--o{ LLAMADA_MESERO : atiende
```

---

## 5. Invariantes y los índices que las sostienen

| Invariante | Mecanismo |
|---|---|
| INV-1 · una sesión viva por mesa | `uq_sesion_viva_por_mesa` |
| INV-2 · una orden viva por miembro | `uq_orden_viva_por_miembro` |
| INV-3 · ítems inmutables tras confirmar (**ajustada una vez en T-3.0, ADR-017:** se admite pasar un ítem a «cancelado por el personal» con autor y hora mientras su comanda no la empezó la cocina; ninguna otra columna cambia; una corrección es cancelar y agregar; el reparto del cargo cambia sin tocar lo que ve la cocina) | `ck_orden_bloqueada_coherente` (`bloqueada = (estado <> 'armando')`); trigger `tr_item_orden_inmutable` (INSERT, UPDATE y DELETE; mira la orden de NEW **y** la de OLD, y toma `FOR SHARE` sobre la orden para que una confirmación concurrente lo haga esperar; **0004:** su única salida es `vigente → cancelado_personal` **con autor** (persona u operador) sin cambiar otra columna, comparando las filas como JSON sin las de la cancelación (y el `SET NULL` de un autor sólo en cascada, `pg_trigger_depth() > 1`), y lee las comandas de la orden con `FOR SHARE`: con una `atendida` o `servida` falla, y un `atender` simultáneo hace esperar a la cancelación); `ck_item_orden_cancelado`; trigger `tr_orden_bloqueada_no_se_borra` (BEFORE DELETE en `orden_personal`). **0015 (T-4.38):** tampoco se borra un ítem que ya fue en una comanda, esté como esté su orden; y con la puerta de §5.1 abierta los dos triggers dejan pasar sus `DELETE`, nunca un INSERT ni un UPDATE. **0027 (T-4.108, [ADR-026](../mvp/adr/ADR-026-una-nota-se-vacia-nunca-se-escribe.md)), segundo ajuste:** con la puerta de las notas (§5.2) admite además `notas` de algo a `NULL`, sin otra columna cambiada |
| INV-4 · sin borrado físico con historial | Baja lógica (`activo` o `activa` en falso) en lo que se da de baja. **0015 (T-4.38):** la base rechaza `DELETE` y `TRUNCATE` en las 19 tablas con candado de §5.1 (`baja_restaurante`, desde la 0018, y `aceptacion_terminos`, desde la 0032), también si llegan por una cascada, y sólo `TRUNCATE` en otras dos (`tr_borrado_<tabla>` y `tr_vaciado_<tabla>` sobre `fn_sin_borrado_fisico`; error `R9001` con el nombre de la tabla). Sólo pasa la transacción que abre la puerta |
| INV-6 · comanda con estado terminal | `ck_comanda_terminal` ampliado con `servida` |
| INV-7 · el PIN nunca se guarda en claro | columna `pin_hash` única; prueba que inspecciona la fila tras crear |
| INV-8 · una comanda sólo agrupa órdenes de su sesión | trigger `tr_comanda_orden_misma_sesion` (INSERT y UPDATE en `comanda_orden`); `sesion_id` inmutable en `comanda` y `orden_personal` (`tr_comanda_sesion_inmutable`, `tr_orden_sesion_inmutable`); `UNIQUE (orden_id)` en `comanda_orden`: una orden se cobra en una sola comanda |
| INV-9 · nada entra al menú sin confirmación del operador | `importacion_menu.estado = 'confirmado'` sólo lo escribe el endpoint `confirmar`; el *task* de IA no tiene ese permiso en código; `ck_importacion_confirmada` exige `confirmado_en` y `resultado` |
| INV-10 · ninguna fila mezcla restaurantes (ni sesiones) | Migración `0002_consistencia_inquilino` (T-1.1). `UNIQUE (id, restaurante_id)` en `sesion_grupal`, `mesa`, `categoria_menu`, `personal_restaurante` y `platillo`, y `UNIQUE (id, sesion_id)` en `miembro_sesion`; FK compuestas `(x_id, clave) → padre(id, clave)` (mismo nombre y `ON DELETE` que la simple que sustituyen; las `SET NULL` con lista de columnas de PostgreSQL 15+, `SET NULL (x_id)`, para no anular la clave compartida): con `restaurante_id` desde `sesion_grupal.mesa_id`/`cerrada_por_personal_id`, `platillo.categoria_id`/`no_disponible_por`, `comanda.sesion_id`/`mesa_id`/`atendida_por_personal_id`, `llamada_mesero.sesion_id`/`mesa_id`/`atendida_por_personal_id` y `evento_analitica.mesa_id`/`sesion_id`/`platillo_id`; con `sesion_id` (el miembro está atado a su sesión) desde `orden_personal.miembro_id` y `llamada_mesero.miembro_id` (`evento_analitica.miembro_id` sigue simple: con `sesion_id` también `SET NULL`, una compuesta dejaría el id colgando al borrar la sesión). `item_orden`, que no tiene `restaurante_id`: trigger `tr_item_orden_mismo_restaurante` (INSERT y UPDATE de `orden_id`/`platillo_id`). **0004 (T-3.0):** FK compuestas desde el primer día en las tablas nuevas (`solicitud_entrada.mesa_id`/`sesion_id`/`resuelta_por_personal_id`, `marca_ciclo.sesion_id`/`miembro_id`/`autor_personal_id` y `comanda_id` con `sesion_id` sobre `UNIQUE (id, sesion_id)` de `comanda`, `reparto_cargo.miembro_id`, `movimiento_cargo.de_miembro_id`/`a_miembro_id`/`propuesto_por_miembro_id`/`aceptado_por_miembro_id`); donde la fila no guarda la clave, el trigger `fn_autores_de_la_sesion` comprueba que la persona del personal es del restaurante de la sesión (`item_orden.cancelado_por_personal_id`, `miembro_sesion.cuenta_cerrada_por_personal_id`/`pago_validado_por_personal_id`, `movimiento_cargo.propuesto_por_personal_id`), que quien pidió es de la sesión de la orden (`item_orden.pedido_por_miembro_id`) y que el cargo repartido o movido es de la sesión de la fila (`reparto_cargo.item_id`, `movimiento_cargo.item_id`); `sesion_id` inmutable en `reparto_cargo` y `movimiento_cargo`; `tr_solicitud_entrada_coherente`: la solicitud no cambia de mesa ni de restaurante y su miembro es de su sesión (`solicitud_entrada.miembro_id` es FK simple: una compuesta con `sesion_id` quedaría colgando al borrarse la sesión, cuya FK anula `sesion_id` antes de que se borren sus miembros). **Ronda 2 de revisión:** `item_orden.orden_id` y `personal_restaurante.restaurante_id` son inmutables (`fn_columna_inmutable`): un ítem no cambia de orden (se cancela y se agrega) ni una persona de restaurante, para que el padre no se mude con sus cargos o con lo que validó; toda columna `*_por_usuario_id` de 0004 (y `marca_ciclo.autor_usuario_id`, `solicitud_entrada.resuelta_por_usuario_id`, `sesion_grupal.cerrada_por_usuario_id`) exige, **al escribirse**, que el usuario sea operador activo del restaurante (quitarle después el acceso no rompe lo que ya firmó); la sesión de una solicitud es la de su mesa y, si la cascada la anula, su miembro se anula con ella; `marca_ciclo.miembro_id` y `comanda_id` no tienen acción al borrar: borrar un miembro o una comanda no se lleva sus marcas, sólo la purga de la sesión. Ningún padre rompe la relación desde su lado: `restaurante_id` inmutable en `platillo` y `sesion_grupal` (`tr_platillo_restaurante_inmutable`, `tr_sesion_restaurante_inmutable`: sin comandas ni llamadas, cambiar a la vez `mesa_id` y `restaurante_id` mudaría la sesión con sus ítems), `sesion_id` inmutable en `miembro_sesion` (`tr_miembro_sesion_inmutable`); `mesa`, `categoria_menu` y `personal_restaurante` no cambian de restaurante mientras tengan hijos (las FK compuestas lo impiden). Lo que la base no exige: que `comanda.mesa_id` sea la mesa de su sesión (lo deriva el servicio, T-3.x). **0014 (T-4.28):** `conteo_platillo_dia.platillo_id` con FK compuesta `(platillo_id, restaurante_id)`; `visita_analitica` y `lote_analitica` cuelgan sólo del miembro (§2.7). Las reglas duras 5 y 6 siguen viviendo en los servicios; la prueba parametrizada "otro restaurante → 404" de T-4.1 cubre la API |
| INV-11 · nadie se une ni pide en una sesión cerrada (**servicio, T-2.1 y T-3.x**); **extendida por ADR-017:** nadie nuevo se une con el candado (cuenta cerrada o después) y nadie agrega con su cuenta cerrada | La base acepta miembros, órdenes y comandas en una sesión `cerrada`. El servicio toma `SELECT … FOR NO KEY UPDATE` de la sesión al unirse (T-2.1: el tope de 12 necesita serializar las uniones; no choca con el `FOR KEY SHARE` de las FK), `FOR SHARE` al agregar ítems, y `FOR UPDATE` al confirmar y al cerrar (el cierre de las sesiones huérfanas, `sesion.cerrar_huerfanas`: una sola sentencia con `FOR NO KEY UPDATE SKIP LOCKED`); la condición «viva» se vuelve a comprobar después de esperar el candado. Una sesión no viva responde 410 `SESION_CERRADA` |

INV-5 (modelo 3D publicado exige aprobación) se retira con el 3D y vuelve en v2.

Reglas de toda migración (se comprueban en `tests/unit/test_modelos.py`):

- **Toda llave foránea con `ON DELETE CASCADE` o `SET NULL` lleva un índice** cuya primera columna es la FK (los parciales no cuentan). Sin él, cada borrado o `SET NULL` en cascada recorre la tabla hija completa: medido, 2.4 s por 20 sesiones con 300 k eventos.
- Las funciones de trigger fijan `SET search_path = pg_catalog, public`, para que una tabla temporal no suplante a la real.
- Los CHECK de dominio viven en la base (`ck_*` arriba), no sólo en Pydantic: la base es la última línea.
- **Toda tabla nueva se clasifica en §5.1** y, si guarda historial, su migración crea los disparadores que le tocan sobre `fn_sin_borrado_fisico` (`tests/integration/test_borrado_fisico.py`).

| Consulta | Índice |
|---|---|
| Menú activo por restaurante | `idx_platillo_activo (restaurante_id, activo)` + `(categoria_id, orden)` |
| Sesión viva de una mesa | `uq_sesion_viva_por_mesa` |
| Miembros y órdenes de una sesión | `(sesion_id)` en `miembro_sesion` y `orden_personal` |
| Mesas con estado para el personal | `uq_sesion_viva_por_mesa` + `idx_comanda_abierta (restaurante_id, creada_en) WHERE estado IN ('abierta','atendida')` |
| Llamadas pendientes | `idx_llamada_pendiente` |
| Personal activo del restaurante | `idx_personal_restaurante` |
| Importación pendiente | `idx_importacion_cola` |
| Métricas por rango | `idx_evento_restaurante_fecha` |

Presupuesto: ninguna consulta del camino crítico del comensal o del personal supera 20 ms en la base con 10,000 platillos y 1,000 sesiones sembradas (T-4.4).

### 5.1 Qué tablas no se borran (INV-4)

Lleva candado la tabla que guarda historia o una identidad que no vuelve, y que la aplicación nunca borra. Las dos a las que la aplicación les quita filas al trabajar rechazan sólo que se vacíen. Queda sin nada la que tiene su propia purga (§7) y la configuración, que se vuelve a escribir. La lista es cerrada: una tabla nueva entra en una de las tres partes, aquí y en `tests/borrado_pruebas.py`; si falta, una prueba falla.

**Con candado**

| Tabla | Por qué |
|---|---|
| `restaurante` | De él cuelga todo; se da de baja |
| `mesa` | Se da de baja; sus sesiones caerían en cascada |
| `platillo` | Se da de baja; lo pedido lo cita |
| `categoria_menu` | Se da de baja; al borrarla sus platillos quedarían sin categoría |
| `personal_restaurante` | Se da de baja; firma quién atendió, sirvió y cobró, y al borrarla esas firmas quedarían vacías |
| `operador_restaurante` | Se da de baja; dice quién fue dueño o gerente |
| `usuario` | Firma lo que hizo el dueño (comandas, marcas, llamadas), y al borrarlo esas firmas quedarían vacías. La aplicación nunca lo borra; quien pida que se borren sus datos pasa por la puerta |
| `aparato_personal` | Se da de baja; desde qué aparato se trabajó (AC-41.5) |
| `sesion_grupal` | La visita de un grupo a la mesa: sus comensales, órdenes, comandas y marcas |
| `miembro_sesion` | La cuenta, la propina y el pago de cada comensal |
| `orden_personal` | Lo que pidió cada quien. La que se arma se vacía ítem por ítem o se cierra; nunca se borra |
| `comanda` | Regla dura 8: ninguna se pierde |
| `comanda_orden` | Qué órdenes llevó cada comanda (INV-8) |
| `marca_ciclo` | Quién hizo cada paso de la mesa y a qué hora (ADR-017, punto 11) |
| `movimiento_cargo` | Quién le pasó una cuenta a quién. Sólo existe sobre ítems que ya fueron a la cocina, así que quitar un ítem de la orden que se arma no la toca |
| `llamada_mesero` | Cuándo llamó la mesa y quién la atendió |
| `duda_mesa` | Los avisos de «No lo conozco»; se resuelven, no se quitan |
| `baja_restaurante` | Cuándo se dio de baja y cuándo se volvió a abrir; una baja se deshace, no se quita |
| `aceptacion_terminos` | Quién aceptó qué versión de los términos y cuándo: es la prueba del contrato. Además, ninguna se cambia (§2.13) |

**Sólo contra el vaciado**

Sus filas se quitan una a una; la tabla entera, no (`TRUNCATE` no pasa por INV-3, que mira fila por fila).

| Tabla | Por qué |
|---|---|
| `item_orden` | El comensal quita lo que todavía arma. Lo confirmado, y lo que ya fue en una comanda, no se borra: lo protege INV-3 |
| `reparto_cargo` | Se va con su ítem, y al pasar una cuenta dos partes del mismo cargo se suman en una. Borrarlo a mano sí es posible: deja un cargo sin responsable, que la cuenta de la mesa sigue sumando y señala aparte |

**Sin candado**

| Tabla | Por qué |
|---|---|
| `ajuste_restaurante` | Configuración: una fila por restaurante |
| `permiso_rol` | Configuración: sin su fila no hay permiso, y se vuelve a sembrar |
| `clave_idempotencia` | Purga propia (24 h) |
| `solicitud_entrada` | Purga propia (24 h después de vencer) |
| `codigo_aparato` | Purga propia (un día después de vencer) |
| `pase_aparato` | Purga propia (un día después de vencer) |
| `importacion_menu` | Caduca a los 90 días de confirmar, o a los 30 de subirla si nadie la confirmó; lo confirmado ya es menú |
| `visita_analitica` | Purga propia (24 meses) |
| `conteo_platillo_dia` | Purga propia (24 meses) |
| `lote_analitica` | Purga propia (24 h) |
| `evento_analitica` | Ya no se escribe (ADR-022); la retira una migración de contracción |
| `llave_mesa` | Credencial de unos minutos; su purga se decide con el piloto |
| `entrada_por_red` | Un número por restaurante y día |
| `foto_por_borrar` | Lista de trabajo: su fila se va con el archivo |
| `comprobacion_correo` | Purga propia (90 días desde el envío o el rechazo) |
| `suscripcion_aviso` | De un teléfono: se va al quitarlo, o cuando su servicio dice que ya no existe |
| `intento_aviso` | Purga propia (un día) |
| `suscripcion_personal` | De un aparato: se va al quitarla, cuando su servicio dice que ya no existe o cuando el aparato deja de estar autorizado |
| `aviso_comanda` | Purga propia (48 h) |

**La puerta.** `SET LOCAL carta.borrado_fisico = 'si'` deja borrar hasta el final de esa transacción. La abren `scripts/seed.py` (sólo en desarrollo) y el ayudante de las pruebas; más adelante, la purga de 24 meses y el borrado de un restaurante dado de baja (etapa 2 del ADR-024, sin aprobar). Darlo de baja no la abre: no borra nada. Ningún módulo de `app/` la abre.

- Con `SET` a secas PostgreSQL deja el valor puesto en la conexión, y con un pool, en la de otra petición. Por eso la función, al dejar pasar un borrado, cierra ese valor: al confirmar, la conexión vuelve cerrada. **Límite:** si el `SET` a secas no borró nada, o borró y se deshizo, queda abierta para la siguiente transacción que borre, y con ella se cierra.
- Abierta, también se borran las órdenes confirmadas y sus ítems: sin eso no podría irse una sesión que llegó a pedir. De INV-3 abre sólo los `DELETE`: agregar o cambiar un ítem de una orden confirmada se rechaza igual. Y una marca del ciclo no se borra suelta ni con la puerta: se va con su sesión (ADR-017, punto 11).
- **Quién la abre y qué borra `app/` lo vigilan dos pruebas que leen el texto del código** (`tests/integration/test_borrado_fisico.py`): el nombre de la puerta fuera de su lista de archivos, y todo borrado de una tabla con candado o cuya tabla no sepan leer. Ven un descuido, no a quien arme el nombre a trozos; a ése lo detiene la base, salvo que abra la puerta.
- **Es contra los descuidos, no contra quien tiene la contraseña de la base**, que puede abrirla, apagar un disparador o quitar la tabla entera. Para eso están los respaldos (05 §4).

### 5.2 Dónde vive un dato de una persona (T-4.108)

Cuando una persona pide que se quiten sus datos ([Spec 010](../specs/010-los-datos-de-quien-come/spec.md)), `app/services/derechos.py` quita lo que dice quién es y conserva lo que pasó: qué se pidió, cuánto se cobró, quién lo hizo y a qué hora. La lista sale del esquema, no de memoria. **Una tabla o una columna nueva hace fallar una prueba** hasta que alguien decide en cuál de las dos partes entra, o por qué se queda: `tests/datos_personales_pruebas.py`, que también lleva el motivo de todo lo que se queda. La prueba mira **toda tabla**, y de cada una toda columna que no sea un número, un sí o no, un id, una hora o un valor de una lista cerrada; de `miembro_sesion`, `personal_restaurante` y `usuario`, todas. **Lo que no ve:** un número o una hora de otra tabla que sí diga algo de alguien. Ésa la tiene que notar quien la añade. Otra prueba compara la lista con lo que el servicio quita de verdad.

**Se quita**

| Columna | Qué queda |
|---|---|
| `miembro_sesion.alias` | Nada: las pantallas dicen «Comensal» |
| `miembro_sesion.minutos_menu` | Nada |
| `item_orden.notas` | Nada; las de todos se vacían solas a los 30 días |
| `personal_restaurante.nombre` | «Alguien que ya no trabaja aquí» |
| `personal_restaurante.pin_hash` | El hash de algo que nadie conoce |
| `personal_restaurante.ultimo_acceso_en` | Nada |
| `aparato_personal.nombre` | «Aparato», si llevaba su nombre o se incluyó a mano |
| `usuario.nombre_display` | Nada |
| `usuario.firebase_uid` | «retirado:» y su id |
| `usuario.ultimo_login` | La fecha de alta |
| `restaurante.email` | Nada, si ya cerró y no tiene otro dueño |
| `restaurante.telefono` | Nada, si ya cerró y no tiene otro dueño |
| `restaurante.direccion` | Nada, si ya cerró y no tiene otro dueño |
| `restaurante.correo_comprobado_huella` | Nada, si era suyo o ya cerró sin otro dueño |
| `restaurante.correo_comprobado_usuario_id` | Nada, si era suyo o ya cerró sin otro dueño |

**La fila se borra**

| Tabla | Qué era |
|---|---|
| `visita_analitica` | Su conteo de uso |
| `lote_analitica` | Los lotes de su conteo, que duran 24 h |
| `evento_analitica` | Sus eventos de antes de T-4.28 |
| `solicitud_entrada` | El apodo con que pidió entrar, antes de la Spec 004 |
| `clave_idempotencia` | La copia de su orden, con las notas, que dura 24 h. Lo que guardan las altas del panel son ids y no se busca: se va con la purga |
| `suscripcion_aviso` | Los teléfonos donde un dueño recibe sus avisos |
| `comprobacion_correo` | Los correos que se le mandaron, menos un «No es para mí» (90 días) |

- **Si pide sólo que no contemos el uso** (AC-48.13), se borran `visita_analitica`, `lote_analitica`, `evento_analitica` y `minutos_menu`, y lo demás se queda.
- **De quien comió, nada se quita con su mesa abierta** (AC-48.3; decisión de Calvin, registro B55), tampoco sólo el conteo y tampoco si ya se fue: se espera a que `sesion_grupal` salga de sus cuatro estados vivos (`sesion.ESTADOS_VIVOS`). Con la mesa liberada se quita, aunque la cuenta quedara sin cobrar. Volver a quitar con la constancia no espera.
- **De quién es un aparato lo decide quien lee.** La ficha enseña todos los del restaurante, con un código cada uno (las ocho primeras cifras de su id); sólo calla los que ya no valen y se llaman «Aparato». Se renombra solo el que lleva una palabra de su nombre que no es de un lugar ni de nadie que siga ahí. Uno que se le parece va en «Quizá suyos» y no se toca, salvo que el dueño ya no lo vea en «Personal» (de baja, vencido o con el restaurante cerrado). El que lleva también el nombre de alguien que sigue no se renombra solo nunca. Cualquiera se incluye a mano (`--aparato`), y su código se guarda junto a la constancia.
- **Corregir no es quitar** (AC-48.14): cambia `miembro_sesion.alias` de una persona cuya mesa ya se liberó, nunca de quien ya no tiene.
- **A qué hora se queda**, como la de cada paso: la de cada platillo (`item_orden.agregado_en`, T-4.132) dice qué pasó y no de quién. Mientras la persona tenga su apodo, sale en su copia.
- **Quién lo hizo se queda** (`atendida_por_personal_id`, `autor_usuario_id` y las demás): apunta a una fila que ya no tiene nombre.
- **Los términos que aceptó un dueño también se quedan** (`aceptacion_terminos`, AC-49.22): es la prueba del contrato, dura 10 años y sólo lleva su cuenta. El comando dice cuáles y la frase para contestarle.
- **Lo que no alcanza:** lo que otra persona haya escrito de ella en su propia nota (se vacía sola a los 30 días) y los respaldos, donde sigue hasta 30 días. Por eso se vuelve a quitar después de restaurar uno (`deploy/README.md`, «Después de restaurar una copia»).

**La puerta de las notas** ([ADR-026](../mvp/adr/ADR-026-una-nota-se-vacia-nunca-se-escribe.md), migración `0027`). `SET LOCAL carta.vaciar_notas = 'si'` deja pasar, hasta el final de esa transacción, un solo cambio de un ítem confirmado: `notas` de algo a `NULL`, con las demás columnas iguales. Otra nota, el precio, la cantidad, el estado, un ítem nuevo o un borrado se rechazan igual con ella abierta. Es otra puerta que la de §5.1: con ésta no se borra nada, y con aquélla no se vacía una nota. La abre sólo `app/services/derechos.py`, y lo vigila `tests/unit/test_derechos_vigilancia.py`, también si otro módulo llama a lo que la abre. Tiene los mismos límites: con `SET` a secas se cierra al usarla, y es contra los descuidos, no contra quien tiene la contraseña de la base.

---

## 6. Usuarios de base de datos

| Usuario | Permisos | Quién lo usa |
|---|---|---|
| `carta_migrador` | dueño del esquema | sólo el paso de migraciones del despliegue |
| `carta_app` | `SELECT, INSERT, UPDATE, DELETE` sobre las tablas; sin `CREATE`, `ALTER`, `DROP`; **sin acceso a `alembic_version`** | la API |
| `carta_lector` | `SELECT`, **sin** `personal_restaurante.pin_hash`, `usuario.firebase_uid`, `evento_analitica.ip_hash`, `aparato_personal.secreto_hash` y `red_hash`, `codigo_aparato.codigo_hash`, `secreto_hash` e `ip_hash`, `pase_aparato.secreto_hash`, `llave_mesa.cifras_hash` y `token_hash`, `comprobacion_correo.huella` y `huella_buzon`, ni la dirección, las llaves y las huellas de `suscripcion_aviso` y `suscripcion_personal` (permisos por columna) | reportes y el capitán del futuro panel de analítica. La visita, el conteo y los lotes (T-4.28) se leen enteros: no llevan IP, hash ni texto. `evento_analitica.ip_hash` sigue fuera aunque quedó vacío, hasta que la tabla se retire |

Una inyección SQL con `carta_app` puede leer o alterar filas, pero no borrar el esquema. El script es `scripts/usuarios_bd.sql`: lee las contraseñas de variables de entorno (`\getenv`), silencia el log del servidor mientras crea los roles, y se corre dos veces en un servidor nuevo (antes de la primera migración, para que `carta_migrador` sea el dueño; después, para los permisos por tabla y columna). **Y otra vez después de una migración que le añada un bloque** (la `0021` y la `0022`): hasta entonces `carta_lector` lee entera la tabla nueva.

---

## 7. Retención

| Dato | Retención | Acción |
|---|---|---|
| la visita y el conteo por platillo y día (T-4.28, [ADR-022](../mvp/adr/ADR-022-analitica-por-visita.md)) | 24 meses desde su día, en la zona del restaurante (registro B9). La visita cae antes si cae su miembro (cascada con la purga de sesiones) | purga en lotes de `TrabajoPeriodico` (`analitica.purgar_visitas` y `purgar_conteos`, con el corte de cada zona) |
| lotes recientes de la analítica (T-4.28) | 24 h | purga en lotes de `TrabajoPeriodico` (`analitica.purgar_lotes`) sobre `idx_lote_analitica_recibido` |
| `evento_analitica` | desde T-4.28 no se escribe; la retira una migración de contracción una versión después (ADR-016) | — |
| sesiones, órdenes, comandas | 24 meses, contados desde el `fin` de la sesión o, si no lo tiene, desde su última acción (`sesion.ultimas_acciones`): desde T-3.18 una mesa que nadie limpia no tiene `fin` (decisión de Calvin del 16 de diciembre de 2026). El plan gratuito, cuando exista, guardará 30 días ([ADR-020](../mvp/adr/ADR-020-historial-del-plan-gratuito.md)) | purga (todavía sin código); cuando se escriba, abre la puerta de §5.1 en cada lote y borra la sesión: lo demás cae con ella, también lo confirmado |
| `importacion_menu` y el PDF original (T-4.72 y T-4.80) | **Confirmada:** 90 días desde `confirmado_en`. **La que nadie confirmó** (B32): 30 días desde `creado_en`, en el estado que esté; volver a leerla no alarga el plazo, y una que el procesador está leyendo se borra al terminar. El log de **api** dice una vez al día, por worker, cuántas quedan sin confirmar en cada estado y de cuándo es la más vieja, también si la purga falló: si pasa de 30 días, la purga está parada | `purga_importaciones.purgar`, el último paso de `TrabajoPeriodico`: primero el archivo del bucket privado y después la fila, de a una; cada una de las dos purgas con su lista y, como mucho, 20 y 30 s por vuelta [supuestos], para que una no deje sin turno a la otra. Una sin confirmar se aparta antes en su propia transacción (`fallido`, sin corridas): desde ahí nadie la confirma ni la relee, y quien la tenía abierta lee que la suba otra vez. Si el archivo no se pudo borrar, la fila se queda y otra vuelta lo repite; uno que ya no está cuenta como borrado, y el log lo dice aparte. **Antes de cambiar `R2_BUCKET_PRIVADO` o `R2_ENDPOINT` se mueve `importaciones/` al sitio nuevo:** si no, las filas se borran y las cartas se quedan en el viejo. Sin índice propio: con 20,000 filas la lista de las confirmadas tarda 9 ms y la de las que nadie confirmó, 16 (medido en local el 25 de diciembre de 2026). **No alcanza a un archivo sin fila, que se queda sin plazo.** La subida borra el suyo si no llega a escribir la fila; quedan los que no pudo borrar: R2 no contestó, el proceso murió a la mitad o no se supo si la base confirmó. Nadie los cuenta todavía |
| las notas para la cocina, `item_orden.notas` (T-4.108, AC-48.6) | 30 días desde que se confirmó el pedido [supuesto], aunque nadie haya liberado la mesa. La de uno que nadie confirmó, 30 días desde que la persona se fue, dejó su cuenta en la mesa (`flotante`) o la mesa terminó; lo que arma quien sigue en una mesa abierta no se toca | `derechos.vaciar_notas_viejas`, un paso de `TrabajoPeriodico`: tandas de 500 con `FOR UPDATE SKIP LOCKED`, 5 s por tanda y ninguna nueva pasados 10 s, así que **suma como mucho 15 s a la vuelta**; lo que falte, en la siguiente. No despierta pantallas: `fn_avisar_cambio` calla lo de una sesión `cerrada`. Lee por `idx_item_con_nota` (`item_orden (orden_id) WHERE notas IS NOT NULL`), que con 168,000 ítems y 2,300 notas pesa 88 kB: una vuelta sin nada que hacer tarda 6 ms y una tanda llena, 48 (medido en local el 26 de diciembre de 2026) |
| `clave_idempotencia` | 24 h. Lo guardado repite la respuesta, y con ella las notas para la cocina; en las altas del panel, sólo ids | `idempotencia.purgar_vencidas`: quien escribe, una vez por hora y por worker, y un paso de `TrabajoPeriodico` en cada vuelta (T-4.108), porque con el restaurante cerrado nadie escribe. Lotes hasta terminar o 2 s |
| `solicitud_entrada` | 24 h después de vencer su plazo (`vence_en`; las resueltas antes esperan, como mucho, los 10 min de vigencia de más) [supuesto: igual que `clave_idempotencia`; el alias de quien pidió entrar no tiene por qué durar más] | purga periódica sobre `idx_solicitud_purga`; la pone T-3.10. Desde T-4.22 nadie crea solicitudes y desde T-4.26 nadie las resuelve: la purga sigue sólo para las filas que quedaron. Las de «fuera de horario» no tienen sesión y no las alcanza la purga de sesiones |
| `codigo_aparato` (T-3.27) | 1 día después de vencer su plazo de 10 min [supuesto: es una espera, no historial; un día deja ver en la base un abuso reciente] | purga en lotes de `TrabajoPeriodico` (`aparatos.purgar_codigos`) sobre `idx_codigo_aparato_purga` |
| `pase_aparato` (T-4.64) | 1 día después de vencer sus 2 min, usado o no [supuesto: como `codigo_aparato`]; el aparato que nació de él se queda | purga en lotes de `TrabajoPeriodico` (`aparatos.purgar_pases`) sobre `idx_pase_aparato_purga` |
| `aparato_personal` (T-3.27) | sin purga: la baja y el vencimiento conservan el registro (regla dura 9, AC-41.5) | — |
| `llave_mesa` (T-4.22) | sin purga mientras dure el piloto: son sus medidas D1 y D4 (AC-42.23) y no llevan nada del comensal; los hashes no sirven después de vencer [supuesto: se decide con el piloto, datos por conseguir]. Crece con «Dar entrada» y con «Agregar a alguien», que tiene un enfriamiento de 10 s por comensal [supuesto]: como mucho 360 filas por comensal y hora; **ninguna tarea construye todavía su purga** (como la del historial) | — |
| `entrada_por_red` (T-4.22) | sin purga: una fila de números por restaurante y día | — |
| `duda_mesa` (T-4.23) | la de su sesión (24 meses): cae con ella en cascada. Sin nada del comensal; como mucho un aviso por pareja de comensales de la mesa | la purga de sesiones (todavía sin código) |
| fotos de platillos en R2: las variantes y el original (T-4.44, registro C6) | mientras un platillo las nombre, **activo o de baja** (se puede reactivar), o el logo de cualquier restaurante, y 35 días más desde que nadie las nombra [supuesto: los 30 días de `RESPALDO_DIAS`, para que quien restaure un respaldo encuentre las fotos de ese día, y 5 de margen]. **El plazo no sigue solo a los respaldos:** es la constante `PLAZO_DIAS`, y quien suba `RESPALDO_DIAS` en el panel la sube también, a mano | `fotos_sin_uso.borrar_pendientes`, un paso de `TrabajoPeriodico`: como mucho 30 archivos y 60 s por vuelta [supuesto], por turnos entre restaurantes; al borrar una variante se purga del borde, y sin credenciales de Cloudflare se registra cuáles quedaron ahí. Lo que ya estaba suelto antes de T-4.44 no se borra: se cuenta con `scripts/fotos_sin_dueno.py` (05 §4.1) |
| `foto_por_borrar` (T-4.44) | lo que tarde en borrarse su archivo; se va antes si alguien vuelve a usarlo | `borrar_pendientes` |
| un restaurante dado de baja (T-4.47, [ADR-024](../mvp/adr/ADR-024-baja-de-un-restaurante.md)) | todo se queda, apagado y sin plazo. El único que se dice es el del PDF de la carta, a los 90 días como mucho. Las purgas por antigüedad de esta tabla lo alcanzan igual que a uno abierto | el borrado es la etapa 2, que espera al abogado |
| `baja_restaurante` (T-4.47) | sin purga: una fila de ids y horas por baja | — |
| `aceptacion_terminos` (T-4.116, AC-49.21) | 10 años, también con el restaurante dado de baja, si la persona deja de ser dueña o si pide que se quiten sus datos. **Desde cuándo se cuentan lo dice la hoja para legal** (`docs/legal/hoja-para-revisar.md`): si es desde que acepta, la primera no los cumple antes de 2037 | sin purga todavía: la crea quien la necesite, con la puerta de §5.1. Está en `docs/legal/LEEME.md`, «Con fecha» |
| `comprobacion_correo` (T-4.58) | 90 días desde el envío o desde el rechazo, lo último [supuesto, ADR-025 §7]: lo que dura un «No es para mí». La fila de la dirección comprobada se queda mientras lo esté, para que su enlace siga sirviendo para decir que no | purga en lotes de `TrabajoPeriodico` (`correo_comprobado.purgar`) |
| `suscripcion_aviso` (T-4.59) | sin conectar: hasta que vence (10 minutos) y pasa la siguiente vuelta. Conectada: mientras la persona no la quite, el servicio no diga que ya no existe y la cuenta siga; se queda aunque deje de ser dueña o se dé de baja el restaurante, porque si vuelve recibe otra vez sin tocar nada (AC-45.22). **Al cambiar `AVISOS_LLAVE`,** las de antes se quedan, sin que Carta les escriba, hasta que esa persona conecte uno nuevo, las quite o salga desde ese teléfono; con la llave anterior de vuelta, reciben otra vez | purga en lotes de `TrabajoPeriodico` (`telefonos_dueno.purgar`) sobre `idx_suscripcion_aviso_purga` |
| `intento_aviso` (T-4.59) | 1 día [supuesto: los topes miran una hora] | la misma |
| `suscripcion_personal` (T-4.70) | mientras el aparato siga autorizado, no se quite y el servicio no diga que ya no existe. Se queda aunque nadie tenga su sesión abierta: quien entre recibe sin activar otra vez (AC-45.32) | purga en lotes de `TrabajoPeriodico` (`telefonos_personal.purgar`) de las de aparatos dados de baja o vencidos |
| `aviso_comanda` (T-4.61) | 48 h desde que se vio [ADR-025 §5]: a las 6 h ya no se avisa de esa comanda, y el resto deja revisar en la base qué pasó anoche. Cuánto se tardó en atenderla lo dice la comanda | purga en lotes de `TrabajoPeriodico` (`alertas.purgar`) |
| el correo del aviso de una baja (T-4.47) | lo que dura el envío, en la memoria del proceso. No se guarda ni se registra | — |
| respaldos | 48 horas enteras y uno por día durante 30 días | la poda de `deploy/respaldo/respaldar.sh` (`RESPALDO_DIAS`), en cada corrida; el ciclo de vida del bucket los borra a los 90 días si la poda deja de correr |

`restaurante` nunca se borra físicamente: la baja es `activo = false`, la da su dueño desde el panel y puede descargar su carta antes y después (§2.9). La base rechaza un `DELETE FROM restaurante`, tenga o no historial (§5.1), e `item_orden.platillo_id` es además `ON DELETE RESTRICT` (regla dura 9). Las purgas que ya corren tocan sólo tablas sin candado. Para borrar de verdad un restaurante (o su semilla) van primero sus sesiones: lo pedido retiene a los platillos.

---

## 8. Semillas de desarrollo

`scripts/seed.py` crea: un restaurante ("La Ceiba", el del prototipo), 4 categorías, 18 platillos con fotos de muestra y 4 sin foto, 8 mesas, un operador (correo de prueba), 3 personas (2 meseros, 1 capitán, PIN `1234`), una importación de ejemplo en estado `listo` con el PDF de prueba `tests/fixtures/menus/la-ceiba.pdf`.
