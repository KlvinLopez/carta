# Carta MVP — Especificación de API

**Versión:** 1.0 · **Base URL:** `https://api.carta.mx` · **Prefijo:** `/api/v1`
**Contrato ejecutable:** [`openapi.yaml`](openapi.yaml) — si hay discrepancia, gana el YAML.

---

## 1. Convenciones

### 1.1 Estructura de rutas

| Prefijo | Audiencia | Autenticación |
|---|---|---|
| `/api/v1/p/*` | Comensal | Cookie `carta_invitado` (JWT HS256) |
| `/api/v1/op/*` | Vista de Comandas | Cookie `carta_dispositivo` (token opaco) |
| `/api/v1/admin/*` | Back-office | `Authorization: Bearer <Firebase ID token>` |
| `/health`, `/ready` | Infraestructura | Ninguna |

**Dos direcciones** (ADR-023, T-4.39). `/p` y `/op` contestan sólo en la carta (`DOMINIO`) y `/admin` sólo en el panel (`DOMINIO_PANEL`); `/health` y `/ready`, con cualquier nombre. En la otra dirección, o con otro nombre, la respuesta es el 404 de una ruta que no existe. La excepción es `/api/v1/admin/…` en la carta: 410 `PANEL_EN_OTRA_DIRECCION` con cualquier método, con la dirección nueva en el mensaje y `no-store`, para las pestañas de antes de la mudanza. Lo da el filtro (`app/core/sitios.py`), no una ruta, así que no está en `/openapi.json`.

### 1.2 Formato de error

Todas las respuestas de error usan la misma envoltura. Nunca se devuelven trazas ni mensajes de base de datos. `request_id` es el de la cabecera `X-Request-ID` de la petición (si vino y es `[A-Za-z0-9._-]{1,64}`) o uno generado; la respuesta siempre lo devuelve en la misma cabecera. En `PAYLOAD_INVALIDO`, `detalles.errores[]` lleva `campo`, `mensaje` y `tipo` de cada error, nunca el valor enviado.

```json
{
  "error": {
    "codigo": "MESA_NO_ENCONTRADA",
    "mensaje": "No encontramos esta mesa.",
    "detalles": {},
    "request_id": "01J8XW3Q4T5R6Y7Z"
  }
}
```

| HTTP | Cuándo | Códigos de ejemplo |
|---|---|---|
| 400 | Petición malformada (cabeceras, multipart) | `PAYLOAD_INVALIDO` |
| 401 | Falta credencial o expiró | `TOKEN_EXPIRADO`, `SIN_CREDENCIAL` |
| 403 | Credencial válida, acción no permitida | `ORDEN_BLOQUEADA`, `FUERA_DE_LA_MESA` (el token es válido, pero el personal quitó al comensal de la mesa o perdió su lugar: `retirado` o `flotante`, AC-31.1; no es 401 para que el teléfono no vuelva a entrar solo), `LINEA_NO_PERMITIDA` (una navegación o una petición de otro sitio a una línea de avisos, T-3.20), `ORIGEN_NO_PERMITIDO` (una escritura a `/op` o a `/p` con `Sec-Fetch-Site` distinto de `same-origin` o un `Origin` que no es `https://{DOMINIO}`: `SameSite=Lax` no frena otro subdominio del mismo sitio; T-3.4 en `/op`, T-4.1 en `/p` por decisión de Calvin del 16 de diciembre; en las rutas de avisos sin sesión, con `https://{DOMINIO_PANEL}`, T-4.59), `ENTRA_OTRA_VEZ` (dar de baja un restaurante más de 5 minutos después de haber entrado con la cuenta; no es 401 para que el panel no cierre la sesión, T-4.47) |
| 404 | No existe **o** no es visible para quien pregunta | `MESA_NO_ENCONTRADA`, `RECURSO_NO_ENCONTRADO`, `ITEM_NO_ENCONTRADO` (T-3.11). El de una importación lleva `detalles.motivo = "carta_borrada"`, igual si se borró, si es de otro restaurante o si nunca existió (T-4.80): es lo único que permite a la pantalla dar por perdido el borrador que se editaba |
| 408 | El cliente no terminó de enviar el cuerpo dentro del plazo (subidas; 10 s en las rutas JSON de `/admin`, `/p` y `/op`, T-4.1) | `SUBIDA_INCOMPLETA` |
| 409 | Conflicto de estado | `SESION_YA_ENVIADA`, `ORDEN_VACIA`, `RONDA_YA_ENVIADA` y `ORDEN_CON_PLATILLOS` («No voy a pedir», T-3.23), `TERMINOS_CAMBIADOS` (aceptar unos términos que ya no son los que valen, T-4.116), `SIN_ORDENES_CONFIRMADAS` (mandar la ronda sin ninguna orden confirmada con platillos, T-3.23), `CARGOS_POR_CANCELAR` y `CARGOS_VALIDADOS` (quitar a un comensal con platillos en una comanda sin empezar o ya atendida; `detalles.opciones` dice qué ofrecer, AC-31.2), `SIN_CARGOS` («perdió su lugar» sin platillos en la cocina), `COCINA_YA_EMPEZO` e `ITEM_SIN_COMANDA` (cancelar un ítem, AC-31.5; también `PAGO_YA_VALIDADO` o `CUENTA_CERRADA` si quien responde por él ya pagó o cerró su cuenta), `DESTINO_NO_DISPONIBLE` (pasar la cuenta a quien ya la cerró, AC-31.7) (correcciones del personal, T-3.11), `CUENTA_CERRADA` (la cuenta del comensal, o la de toda la mesa, ya se cerró: no se agrega ni se cambia nada, INV-11 extendida, AC-29.3), `REPARTO_INCONSISTENTE` (las partes de un cargo pasan del 100 %; `detalles.item_id` lo nombra), `PENDIENTES_SIN_CONFIRMAR`, `CUENTA_ABIERTA`, `PAGO_YA_VALIDADO`, `CUENTA_EN_LA_MESA` y `CUENTA_YA_TOMADA` (una cuenta que quedó en la mesa, T-4.52, §2.4; la segunda la recibe también el personal que pasa una cuenta que ya tiene otra persona), `TOTAL_CAMBIADO` (también ahí; y validar el pago con un `total_visto_centavos` que ya no es el total a cobrar; `CUENTA_ABIERTA` y `PAGO_YA_VALIDADO` ganan sobre él, AC-29.16), `MESA_PAGADA`, `MESA_CON_PENDIENTES` (`detalles` dice qué falta: comandas, cuentas sin pagar, flotantes, cargos sin responsable; también al liberar sin el permiso con una ronda sin servir, con `detalles.comandas`), `CARGOS_SIN_PAGAR`, `SESION_NO_VIGENTE` (la sesión que el personal ve ya no es la viva, ADR-017; en `/p`, la que enseñaba la pantalla no es la del pase: `X-Carta-Sesion`, §2.1) (ciclo de la mesa, T-3.8), `CODIGOS_CAMBIADOS` (un código de mesa cambió mientras se preparaba el PDF), `MESA_INACTIVA`, `IMPORTACION_EN_CURSO` (ya hay importaciones pendientes o procesándose para el restaurante), `RESTAURANTE_YA_NO_ESTA` (se repitió el alta de un restaurante que ya se había creado y que esa cuenta ahora no puede ver, T-4.134, §1.3), `TOPE_DE_RESTAURANTES` (la cuenta ya creó `MAX_RESTAURANTES_POR_CUENTA` restaurantes, 3 [supuesto]; `detalles.maximo`; T-4.1; los dados de baja cuentan), `MESAS_ABIERTAS` (`detalles.mesas`), `NOMBRE_NO_COINCIDE` y `REABIERTO_HACE_POCO` (`detalles.puede_desde`) (dar de baja un restaurante, T-4.47), `YA_NO_CABEN_CORREOS` (`detalles.puede_desde`), `CUENTA_SIN_COMPROBAR`, `CORREO_NO_ACEPTADO` y `ENLACE_YA_NO_SIRVE` (comprobar un correo, T-4.58), `SUSCRIPCION_NO_VALIDA`, `DEMASIADOS_TELEFONOS`, `DEMASIADOS_CODIGOS`, `CODIGO_NO_VALIDO` y `NUMERO_INCORRECTO` (`detalles.quedan`) (los teléfonos del dueño, T-4.59) |
| 413 | Archivo o cuerpo demasiado grande: el tope de cada ruta (en `/admin`, 64 KiB [supuesto] salvo confirmar una importación y las dos subidas; `app/api/topes.py`), antes de leer nada si `Content-Length` lo pasa y al pasarlo sin `Content-Length` (T-4.1) | `ARCHIVO_EXCEDE_LIMITE` |
| 415 | Tipo de contenido no soportado (por contenido, no por extensión ni `Content-Type`) | `TIPO_NO_SOPORTADO` |
| 422 | Validación del payload (Pydantic) o de negocio | `PAYLOAD_INVALIDO`, `PRECIO_INVALIDO`, `ALIAS_NO_PERMITIDO`, `MISMO_COMENSAL` (pasar la cuenta a sí mismo, T-3.11), `TOTAL_FUERA_DE_RANGO` (la cuenta de un comensal pasaría de 2 000 000 000 centavos: al agregar, subir una cantidad o confirmar con precios vigentes, y al cerrar o cambiar la propina; T-3.8) |
| 429 | Límite de tasa; tope de líneas de avisos abiertas (por comensal, IP, restaurante o worker; ADR-018 punto 3), siempre con `Retry-After` | `DEMASIADAS_PETICIONES`, `DEMASIADAS_LINEAS` (T-3.20), `CUOTA_DE_IMPORTACIONES` (cuota diaria de importaciones del restaurante, T-4.1), `DEMASIADOS_INTENTOS` (PIN del personal: topes de intentos o persona bloqueada, el mismo mensaje para todos; T-3.4; y los códigos y las pruebas de los teléfonos del dueño, por persona y hora, T-4.59) |
| 500 | Error interno | `ERROR_INTERNO`; `BASE_NO_DISPONIBLE` en una **escritura**: se perdió la conexión con la base y no se sabe si se hizo. Va sin `Retry-After`, y no es un 503 porque el panel lee un 503 como «no se aplicó nada» (T-4.94) |
| 503 | Una dependencia no responde (base, almacén de fotos, API de extracción); el cliente reintenta más tarde. `SERVICIO_OCUPADO` trae siempre `Retry-After` con los segundos que hay que esperar (T-4.133), y el `BASE_NO_DISPONIBLE` de una lectura que pierde la conexión, también; en los demás es opcional y el cliente no depende de ella | `BASE_NO_DISPONIBLE` (en `/ready` y en cualquier lectura que pierda la conexión con la base; en una escritura es un 500, T-4.94), `ALMACEN_NO_DISPONIBLE`, `IMPORTACION_NO_DISPONIBLE`, `SERVICIO_OCUPADO` (cola de procesado llena), `PROCESADOR_DETENIDO` (en `/ready`: el procesador de importaciones no completa ciclos), `ESCUCHA_DETENIDA` (en `/ready`: la escucha de avisos de la base de ese worker lleva caída más de 15 s, T-3.20), `SIN_CORREO` y `CORREO_NO_SALIO` (Carta no tiene cómo mandar correos, o no salió; T-4.58), `AVISOS_NO_DISPONIBLES` (sin `AVISOS_LLAVE`: la misma en todas las rutas de `/admin/avisos`, salvo ver los propios, quitar uno y salir, que siguen; T-4.59) |

**En `/openapi.json`** (T-4.98), toda operación de `/p`, `/op` y `/admin` que usa la base declara el 503, y las escrituras además el 500 `BASE_NO_DISPONIBLE`, desde un solo sitio (`app/api/esperas.py`): no se escribe ruta por ruta, y una ruta declara sólo el 503 que tenga de suyo (`error_503`); donde además puede salir un `SERVICIO_OCUPADO` por su cuenta (una cola llena o una carrera, no la base), su descripción dice delante el motivo; trae `Retry-After` como todos (T-4.133). No los llevan `GET /admin/avisos/llave` (no toca la base), `POST /p/eventos` (no falla por ella) ni las tres líneas de avisos.

**Regla de fuga de información:** cualquier recurso de otro restaurante devuelve **404**, jamás 403 (AC-15.3).

### 1.3 Idempotencia

Los `POST` que crean recursos con efectos visibles para el personal (`/p/orden/confirmar`, `/p/orden/no-voy-a-pedir`, `/p/llamar-mesero`), unirse a una mesa (`/p/sesion/entrar`) y agregar un platillo (`/p/orden/items`) aceptan la cabecera `Idempotency-Key`. La clave se guarda 24 h junto a la respuesta en la tabla `clave_idempotencia` (sin Redis, [02 §5](../plan/02_Arquitectura_v1.md); sólo su SHA-256, por comensal); una repetición devuelve la respuesta original con `Idempotent-Replay: true`.

**Agregar un platillo es distinto (T-4.140):** con la clave se guarda sólo el id de la orden, y la repetición no agrega nada y devuelve la orden **como está ahora**, porque el teléfono la pinta. No es una repetición si lo agregado se descartó (cerrar la cuenta con «descartar», liberar la mesa) o si la persona ya no está en la mesa: recibe el 409, el 410 o el 403 de siempre y, reabierta la cuenta, el platillo se agrega. Sólo se recuerdan las tres últimas claves: con cuatro respuestas perdidas, repetir la primera agrega otro. Una petición puede llegar dos veces sin que nadie toque dos veces: Chromium manda otra vez, solo, un `POST` cuya conexión se cae sin contestar.

**Las altas del panel (T-4.134 y T-4.141).** `POST /admin/restaurantes` y, bajo `/admin/restaurantes/{rid}`, `POST /mesas`, `/platillos`, `/categorias` e `/importaciones` también la aceptan, opcional: sin ella, cada petición crea, como antes. La clave vale por cuenta en la primera y por restaurante en las demás, cada una aparte, 24 h y mientras sea una de las tres últimas de lo suyo. Es de lo que se pide crear **una vez**, no de su contenido:

- Repetida, responde 201 (202 la importación) con lo que ya se creó y `Idempotent-Replay: true`, aunque el cuerpo o `X-Carta-Acepto` digan otra cosa: no crea otro, no cambia el que hay y no guarda otra aceptación.
- **No se guarda la respuesta, sino los ids**, y al repetir se vuelve a leer: sale el código de hoy de cada mesa, nunca uno regenerado. Una mesa, un platillo o una categoría que se dio de baja entre los dos intentos viene dada de baja (`activa` o `activo` en `false`), y la importación, en el estado que tenga: puede estar ya leída.
- Si el restaurante ya no se puede ver (se dio de baja, o la persona dejó de tener acceso), 409 `RESTAURANTE_YA_NO_ESTA`: no se crea otro. Lo demás, en un restaurante que ya no se ve, es el 404 de siempre.
- Un rechazo de la operación (`TERMINOS_CAMBIADOS`, `TOPE_DE_RESTAURANTES`, `CONFLICTO`, también el de una categoría con ese nombre, y el 422 de `limite_de_mesas`) se decide después de buscar la clave: quien lo recibe sabe que ningún intento suyo con esa clave creó nada. Un 401, un 429 o un campo mal escrito no dicen eso.
- **La importación** (T-4.141) busca la clave antes de leer el archivo: repetirla no lo vuelve a subir ni paga otra lectura. **Con la clave y sin el archivo sólo pregunta**: 202 con la que ya creó, o 422 `archivo_requerido` si ninguna. El archivo se lee sin ningún candado, así que otra petición con la misma clave puede estar subiéndolo todavía: la clave se busca otra vez antes de contestar cualquier rechazo, menos el 404, y aun así ese «no» vale hasta ese momento: el panel sólo lo da por bueno 110 s después de haber mandado el archivo, que es lo más que tarda el servidor. Si las dos suben a la vez queda una importación con un archivo.

### 1.4 Caché, avisos y sondeo de respaldo

| Endpoint | Estrategia |
|---|---|
| `GET /p/menu` | `ETag` + `Cache-Control: private, max-age=30` |
| `GET /p/sesion` | `ETag` con `If-None-Match`; el cliente la pide al recibir un aviso de `GET /p/sesion/eventos` (ADR-018), al reconectar, al volver a primer plano y de respaldo; en modo degradado, sondeo según la fase de la mesa (3–45 s) |
| `GET /op/comandas`, `GET /op/mesas` | `ETag` con `If-None-Match`; al recibir un aviso de `GET /op/eventos`; en modo degradado, cada 5 s |
| `GET /p/sesion/eventos`, `GET /op/eventos` | `text/event-stream`, `Cache-Control: no-store, no-transform`: `hola` con el ETag, `cambio` por aviso, latido tras 25 s de silencio, cierre a los 10 min ± 20 % (ADR-018, [02 §6](../plan/02_Arquitectura_v1.md)) |

> **Desde el 13 de noviembre de 2026 (ADR-018, que sustituye al ADR-004)** el sondeo fijo de 3 s y 5 s dejó de ser el mecanismo: queda como respaldo y modo degradado. El `ETag` se deriva de la versión de las filas implicadas y se guarda **en memoria del proceso** (60 s, invalidado por `NOTIFY` en todos los workers), no en Redis (v1 sin Redis, [02 §6](../plan/02_Arquitectura_v1.md)).

> **`X-Carta-Version`** (T-4.87, ADR-018 punto 3). Opcional y fuera del contrato, como `If-None-Match`. **De ida**, en `GET /p/sesion`, `GET /op/mesas`, `GET /op/comandas` y sus gemelas del panel (`mesas-vivo` y `comandas`): la versión que anunció la línea o la que el teléfono ya tiene a la vista (en `comandas`, la que trajo `mesas`), con la forma de un `ETag`. Quien contesta y no la tiene en memoria lee la base, salvo que su copia empezara a leerse hace menos de 0.25 s. No es una condición: nunca da 304 ni 412, sólo se compara, y sin forma de versión se ignora y no se registra. **De vuelta**, en `comandas` sin `estado` (200 y 304): de qué versión de `mesas` son; `"sin-version"` si no se puede decir. Quien no la manda recibe lo de siempre.

### 1.5 Límites de tasa

| Ámbito | Límite |
|---|---|
| Por token de invitado | 120 peticiones/min |
| `POST /p/llamar-mesero` | 1 cada 3 minutos por sesión (AC-12.3) |
| `POST`, `PUT`, `PATCH`, `DELETE /admin/**` | 60 peticiones/min por operador (el `uid` del token **verificado**: un token falso no gasta el cubo de nadie), antes de leer el cuerpo (T-4.1) |
| `POST /admin/platillos/{id}/modelo3d/generar` | 20 por hora por restaurante |
| Por IP, comensal (`/p/**`): `POST /p/sesion/entrar` siempre y las demás peticiones sin token de invitado válido | 600 peticiones/min |
| Personal (`/op/**`, T-3.4), con cookie del personal válida (firma) | 600 peticiones/min por persona **y autorización del aparato** (el `apa` de la cookie, T-4.15), y un techo de 6000/min [supuesto] por IP; desde el cubo «directo», siempre por IP |
| Personal (`/op/**`), sin cookie válida | 600 peticiones/min por IP |
| `POST /op/entrar` | 30 intentos/min por IP antes de leer el cuerpo [supuesto]; 5 fallos de PIN/min por restaurante y dirección (AC-26.2), hasta 10 intentos en vuelo a la vez por restaurante y dirección [supuesto], 30 fallos/min por restaurante [supuesto] y bloqueo progresivo de la persona desde el 5.º fallo seguido (1, 2, 4… hasta 30 min) [supuesto]; todo antes del hash, 429 `DEMASIADOS_INTENTOS` con `Retry-After` |
| Global por IP, `/admin/**` | 600 peticiones/min: escrituras, y lecturas sin token válido (también una ruta inexistente o la línea del panel), con `limites.VentanaMovil` e `ip_de_peticion` (T-4.1) |
| Lecturas de `/admin/**` con un token válido | 1200 peticiones/min por operador [supuesto: el panel de Pedidos en vivo relee mesas y comandas en cada cambio, ~150 por minuto en pleno servicio con dos aparatos ≈ 600, con el doble de margen]; no cuentan en la IP, para que el panel en vivo del wifi del restaurante no llene su cubo (T-4.1) |
| Altas de personal y cambios de PIN (`POST /admin/restaurantes/{rid}/personal`, `POST /admin/personal/{id}/pin`) | 10 por minuto por operador [supuesto] (Argon2id, nota de T-1.6; T-4.1) |
| `GET /admin/restaurantes/{rid}/resumen` y `GET /admin/restaurantes/{rid}/liberadas-sin-pago` | 30 por minuto por operador **cada una**, con cupos aparte [supuesto] (leen varias tablas y comparten los turnos; T-4.6, T-4.54) |
| `GET /admin/restaurantes/{rid}/carta.csv` y `GET /admin/bajas/{id}/carta.csv` | 10 por minuto por operador entre las dos [supuesto] (armar una carta de 5,000 platillos ocupa el procesador 119 ms, medido el 23 de diciembre de 2026 en la revisión de T-4.47) |
| `POST /admin/restaurantes/{rid}/aparatos/pase` | 10 por minuto por operador [supuesto] (cada uno vence el anterior; T-4.64). Mirar y canjear, en `/op`, cuentan como el resto de `/op` |
| `POST /admin/restaurantes/{rid}/importaciones` y `…/{id}/reintentar` | `CUOTA_IMPORTACIONES_DIA` (10 [supuesto]) **corridas** (llamadas a la API de Claude, también las de reintentar; una que falló antes de llamarla no cuenta) por restaurante y `CUOTA_IMPORTACIONES_CUENTA_DIA` (10 [supuesto]) por cuenta del dueño (la suma de sus restaurantes) en las últimas 24 h, contadas en la base sobre `importacion_menu` (sin migración: importaciones tocadas en la ventana con sus `intentos` más una por cada `pendiente`); 429 `CUOTA_DE_IMPORTACIONES` con `Retry-After`, antes de leer el cuerpo y otra vez bajo candado. Sin corte global: pasadas `UMBRAL_CORRIDAS_DIA` (200 [supuesto]) en todo el servidor sale un `log.error` `CORRIDAS_DEL_SERVIDOR_ALTAS`; el techo duro del gasto es el tope de la consola de Claude (Calvin, panel) (T-4.1) |

En la v1 (T-2.3) los límites del comensal viven en la memoria de cada worker (sin Redis): con N workers el efectivo es hasta N veces el nominal. Las peticiones con token (salvo `entrar`, que acuña identidades) no cuentan en el cubo de la IP: todo un restaurante comparte una IP pública. La cuenta se hace antes de leer el cuerpo. **La IP del cliente (T-2.8)** es `CF-Connecting-IP` sólo si la petición trae una única cabecera `X-Carta-Borde` igual a `SECRETO_DEL_BORDE` (o, sólo durante una rotación, a `SECRETO_DEL_BORDE_NUEVO`; la añade una regla de Cloudflare, una por environment; comparación en tiempo constante con los dos). Sin ella o con otro valor, toda petición cuenta en un único cubo «directo»: quien entra al dominio de la plataforma sin pasar por Cloudflare no elige su cubo, ni su `ip_hash`, ni su tope de líneas por IP (`GET /p/sesion/eventos`, 300 por worker). `X-Forwarded-For` no decide nada (el proxy de Railway no añade la IP que se le conecta). Con la cabecera buena y `CF-Connecting-IP` inservible, un cubo compartido. IPv6 por `/64`. En desarrollo y pruebas el secreto va vacío y la IP es la de la conexión; en staging y producción la API no arranca sin él. La cabecera y su valor nunca se registran; si en un worker pasan de 100 por minuto [supuesto] las peticiones sin ella, sale un aviso en el log (como mucho uno cada 5 min), sin cabeceras ni IP. El techo grueso por IP está en el borde (Cloudflare, 300 peticiones por 10 s). **Personal (T-3.4):** como el comensal, con cookie válida cuenta por persona y no por IP, porque todo el personal de un local sale por la misma IP y cada aviso hace que cada teléfono lea `/op/mesas` y `/op/comandas`; como cualquier cookie firmada (también una revocada) sacaría a una IP de su cubo, la IP conserva un techo, y desde el cubo «directo» se cuenta siempre por IP. El cubo es de la persona **con la autorización del aparato** con la que se emitió su cookie (T-4.15): quien se lleva un teléfono dado de baja (AC-41.5) conserva una cookie con firma válida y, si el cubo fuera sólo de la persona, podría agotarlo durante sus 12 h desde cualquier IP y dejar a esa persona con 429 en su aparato nuevo; con la autorización en la clave sólo gasta el cubo de una sesión que ya no vale (AC-41.13). Los mismos límites viven en la memoria de cada worker (N workers: hasta N × el nominal).

### 1.6 Versionado

La versión va en la ruta (`/api/v1`). Cambios compatibles (campos nuevos opcionales) no incrementan versión. Cambios incompatibles crean `/api/v2` y `v1` se mantiene 90 días.

---

## 2. Endpoints del comensal (`/api/v1/p`)

### 2.1 Entrada

#### `POST /p/sesion/entrar`
Crea o reanuda la identidad de invitado y la sesión de la mesa. Es el primer llamado tras cargar `/m/{codigo}`.

**Body:** `{ "codigo_mesa": "aBc123...", "cifras": "123456" }` o `{ "llave": "<secreto del QR>" }` (Spec 004; ver «La llave de la mesa» abajo)
**Respuesta 200:**
```json
{
  "sesion": {
    "id": "uuid", "estado": "activa",
    "mesa": { "numero": 7, "capacidad": 4 },
    "restaurante": { "id": "uuid", "nombre": "La Querencia", "logo_url": "..." }
  },
  "miembro": { "id": "uuid", "alias": "Comensal 2", "color_avatar": "#B8860B", "rol": "miembro" }
}
```
**Efectos:** `Set-Cookie: carta_invitado=<jwt>; HttpOnly; Secure; SameSite=Lax; Max-Age=21600`. No escribe analítica desde T-4.28 (ADR-022 punto 3): la entrada a la mesa ya queda en `miembro_sesion`.
**Errores:** 404 `MESA_NO_ENCONTRADA` (mesa inexistente, inactiva o código revocado), 409 `SESION_LLENA` (12 miembros).
**Cubre:** AC-01.1 a AC-01.5, AC-02.1, AC-02.2, AC-02.5, AC-03.1.
**La llave de la mesa (Spec 004, ADR-021, T-4.22).** Escanear el QR enseña el menú y no une a nadie: `POST /p/mesa/ver` (`{codigo_mesa}`) no escribe nada y responde lo mismo con la mesa libre, abierta, con la cuenta cerrada o con una llave en curso (`MesaVista`: número, restaurante, si está abierto, la variante y si quien pregunta ya es comensal de esa mesa); 404 `MESA_NO_ENCONTRADA`. `POST /p/sesion/entrar` acepta `{codigo_mesa, cifras}` (las 6 cifras que enseña quien da la entrada, contra la mesa cuyo QR se escaneó), `{llave}` (el secreto del QR de la llave, que viaja en el fragmento de `https://<dominio>/m/llave#<secreto>` y nunca en la URL pedida) o `{codigo_mesa}` solo (reanudar, o unirse dentro de la ventana de la variante cómoda), más `minutos_menu` y la `orden` armada antes de unirse (sube con la persona; lo que ya no está en el menú vuelve en `no_subieron`). Un miembro que sigue en la mesa se reanuda siempre. Sin llave ni ventana: 409 `LLAVE_NECESARIA` (`detalles.restaurante` nombre y `slug`, para el menú). Cifras equivocadas o una llave que no es de esa mesa: 409 `CODIGO_INCORRECTO` («Ese código no es»; cinco fallos apagan las cifras de esa llave y nunca su QR, sin avisar a nadie); vencida, agotada o sustituida: 409 `LLAVE_VENCIDA`, también con las cifras de una llave de esa mesa que dejó de valer en los últimos 10 min [supuesto], que no cuentan como intento; quien ya es comensal de la mesa reanuda aunque su llave ya no valga; la entrada cerrada sólo la salta la llave del personal (409 `ENTRADA_CERRADA`); 409 `MESA_CERRANDO_CUENTA` y 409 `SESION_LLENA` sólo los ve quien trae una llave válida; 409 `YA_EN_OTRA_MESA` sale al unirse, no al escanear, con `detalles.mesa_numero`, `restaurante`, `puede_cambiarse` y `puede_llamar` y **sin `codigo_mesa`** (A5). Con `Idempotency-Key` (una por intento), repetir el intento con la misma clave devuelve la misma entrada y su pase (`Idempotent-Replay: true`) sin gastar otro lugar; lo armado sube en la misma transacción que la entrada y lo que no se puede pedir, por la razón que sea, sale en `no_subieron` sin dejar fuera a la persona. La llave vale fuera de horario. `POST /p/mesa/agregar` (201 `LlaveDada`: cifras, enlace, vence, cupo 1; 429 `DEMASIADAS_PETICIONES` con `Retry-After` si el mismo comensal pide otra antes de 10 s [supuesto]; sólo quien sigue pidiendo: con su cuenta cerrada, 409 `CUENTA_CERRADA`) es «Agregar a alguien» de un comensal en la mesa; «Dar entrada» del personal es `POST /op/mesas/{mesa_id}/dar-entrada` y su gemela del panel (T-4.23, abajo). Desde T-4.22 `entrar` ya no crea solicitudes ni avisos de la mesa por limpiar, y T-4.26 retiró lo que quedaba de ellos: `GET /p/solicitud`, aprobar y rechazar en `/op` y en el panel, las cookies `carta_solicitud` y `carta_espera` y los 409 `MESA_POR_LIMPIAR`, `ESPERA_VENCIDA`, `SOLICITUD_VENCIDA` y `SOLICITUD_RESUELTA`. `MesaDetalleOp.solicitudes` (en `GET /op/mesas/{mesa_id}`, en toda acción sobre la mesa y en sus gemelas del panel) se sigue mandando **vacío y `deprecated`** una versión más, para los teléfonos con el código de antes, y sale después. Queda `POST /p/mesa/salir` (204; 409 `CARGOS_SIN_PAGAR` con `detalles.restaurante.nombre` si responde por cargos validados sin pagar o por platillos vigentes en una comanda que el personal aún no sirve, AC-34.4 enmendado, T-3.24). **Cubre:** AC-29.1, AC-29.5, AC-34.1–AC-34.5, AC-42.1–AC-42.14, AC-42.23–AC-42.26.

**«Cambiarme a esta mesa» (AC-34.6, T-4.45).** `POST /p/sesion/entrar` acepta `cambiarme` (booleano estricto, `false` si falta). Sin él, quien ya está en otra mesa recibe el 409 `YA_EN_OTRA_MESA` de siempre; con él, sale de esa mesa y entra a la nueva en una sola transacción, y si no estaba en ninguna, entra como siempre. Un rechazo no cambia nada en ninguna de las dos mesas ni renueva el pase (lo único que queda es el intento de unas cifras equivocadas) y es el que ya da cada caso: `CODIGO_INCORRECTO`, `LLAVE_VENCIDA`, `LLAVE_NECESARIA`, `ENTRADA_CERRADA`, `MESA_CERRANDO_CUENTA`, `SESION_LLENA` y, si lo que falla es salir de la anterior, el `CARGOS_SIN_PAGAR` de `POST /p/mesa/salir`. Si fallan las dos mesas, manda el motivo de la nueva. Con `cambiarme`, `SESION_LLENA` y `MESA_CERRANDO_CUENTA` dicen el número de la mesa nueva en el mensaje y en `detalles.mesa_numero`. **Dónde está la persona después de un rechazo:** todo 4xx a `cambiarme` que sale del servicio trae `detalles.sigue_en_mesa`, el número de la mesa en la que sigue; sin el campo ya no está en ninguna (se cerró, se pagó o la quitaron), y el teléfono no puede decir que sigue en la de antes. Sale sólo de su pase, así que no revela nada de la mesa nueva; no lo traen el 422 de un cuerpo mal formado ni el 429 del límite, que no llegan al servicio. 503 `SERVICIO_OCUPADO` con `Retry-After` si una de las dos mesas sigue ocupada tras 3 s de espera, o si la persona se cambió y leyó su mesa nueva mientras esta petición, con el pase de antes, esperaba: ni la sienta en otra mesa ni la saca de la suya. **La respuesta que se pierde:** el pase de antes vale por el nuevo en `entrar` y en `ver`, así que repetir con la misma clave, con otra o sin ninguna devuelve la misma entrada sin gastar otro lugar. **Eso dura hasta que se usa el pase nuevo:** el primer `GET /p/sesion` con él lo termina y renueva la cookie, y desde ahí una copia del pase de antes ya no dice en qué mesa está la persona ni entra como ella; si nunca se usa, vence a las 24 h. **Repetir el mismo intento** (misma `Idempotency-Key`) mientras el primero sigue en curso también es una sola entrada, con `cambiarme` y sin él. **Cubre:** AC-34.6.

**`X-Carta-Sesion`: qué mesa se veía al tocar (AC-34.7, T-4.146).** La cookie es una por teléfono, así que una pestaña que sigue enseñando la mesa de antes escribiría en la de ahora. Toda escritura de `/p` acepta la cabecera, opcional y **fuera del contrato** como `If-None-Match` y `X-Carta-Version` (§1.4), con el `id` de la sesión que tenía la pantalla cuando la persona tocó: `POST`, `PATCH` y `DELETE` de `/p/orden/items`, `/p/orden/confirmar`, `/p/orden/no-voy-a-pedir`, `/p/orden/deshacer`, `/p/llamar-mesero`, `/p/cuenta/cerrar`, `/p/cuenta/propina`, `/p/cuenta/ya-pague`, `/p/miembros/{miembro_id}/tomar-cuenta`, `/p/miembros/{miembro_id}/no-lo-conozco`, `/p/miembro`, `/p/mesa/agregar` y `/p/mesa/salir`. Se compara sólo con la sesión del pase, sin leer la base y antes de buscar la `Idempotency-Key`. Si no es ésa, 409 `SESION_NO_VIGENTE`, sin `detalles`, sin hacer nada y sin renovar el pase; **la respuesta es la misma** para la sesión de otra mesa, de otro restaurante, cerrada, inventada, sin forma, vacía o repetida, y lo que traía no se registra. Antes van el límite de peticiones, la guarda de origen y el 401; después, todo lo demás, también el 422 del cuerpo. `POST /p/eventos` no contesta 409: descarta el lote con su 202 (§2.6). `POST /p/mesa/ver` no la mira. **`POST /p/sesion/entrar` la mira en un solo caso:** con `cambiarme` y sólo si de verdad va a dejar una mesa. Si la que deja no es la que se veía, responde el 409 `YA_EN_OTRA_MESA` con la mesa en la que está (y `sigue_en_mesa`) y no cambia nada; la compara con la que deja y no con la del pase, así que repetir un cambio que ya se hizo sigue devolviendo la misma entrada (AC-34.6). Quien no la manda (la app de antes) recibe lo de siempre. **De qué mesa habla el servidor:** `detalles.sesion_id` va en el 409 `YA_EN_OTRA_MESA` (la sesión en la que está) y en el 403 `FUERA_DE_LA_MESA` y el 410 `SESION_CERRADA` de `GET /p/sesion` (la del propio pase). Es la de quien pregunta, que ya la tenía: el teléfono la manda de vuelta en lo que toque ahí, y con ella olvida lo guardado de esa mesa y de ninguna otra. No va en el 401, ni en el 403 y el 410 de una escritura. Una escritura nueva de `/p` se clasifica en `tests/integration/test_sesion_que_se_ve.py`.

**Lo que hace la mesa y el personal (Spec 004, T-4.23).** `POST /op/mesas/{mesa_id}/dar-entrada` (todo el personal) y su gemela `POST /admin/restaurantes/{rid}/pedidos/mesas/{mesa_id}/dar-entrada` reciben `DarEntrada` (`sesion_id`: la que se ve, nula con la mesa libre; `cupo` opcional, si se ajustó) y responden 201 `LlaveDada` (cifras y enlace del QR **sólo aquí, una vez**; `Cache-Control: private, no-store`; su `vence_en` es el mismo que el de `MesaOp.llave_en_curso`), 3 min [supuesto] para los lugares de la mesa, sustituyendo a la llave anterior del personal; sesión de otra mesa u otro restaurante, 404; si no es la viva (o la mesa se abrió mientras tanto: con la mesa vista libre se relee bajo `FOR UPDATE` de la mesa), 409 `SESION_NO_VIGENTE`; con la cuenta de la mesa cerrada o pagada, 409 `CERRAR_PRIMERO` con `detalles.estado` y ninguna llave (AC-42.18; «Liberar» primero, con la sesión 2 h en rojo, lo ofrece el teléfono con `ajustes.cerrar_primero_min`, que desde T-4.55 es su propia columna, contada desde la última acción; `ajustes` trae además `revisar_min` y `sonidos`, opcionales). El piso (`MesaOp`) trae `llave_en_curso` («Entraron N de M», sin cifras ni QR), `marcada` (quién y cuándo, «No había nadie») y `dudas`; el detalle, `MiembroOp.no_lo_conocen`; cada comanda, `telefonos_en_la_mesa` (al leer; `null` si su sesión ya terminó) y `confirma_en_la_mesa` (una sola persona, después de la ronda 1 y con más de 12 piezas [supuesto]; etiqueta, no bloqueo). `LiberarMesa.motivo = no_habia_nadie` marca la mesa, en `/op` y en el panel, y `POST /admin/restaurantes/{rid}/pedidos/mesas/{mesa_id}/regresar` (sólo el dueño; sin marca no hace nada) la regresa. Del lado del comensal, `GET /p/sesion` trae `unido_en` de cada miembro («Entró <alias>») y `dudas` (con los dos comensales todavía en la mesa y sin resolver; a quien es objeto de una no le llega), y `POST /p/miembros/{miembro_id}/no-lo-conozco` responde 200 `NoLoConozcoRespuesta` (`avisado`, `ya_avisado`, `retirado`, `con_el_personal`; 409 `SOBRE_TI_MISMO`; 404 `MIEMBRO_NO_ENCONTRADO` sobre quien ya no está en la mesa o es de otra; 409 `ENTRO_ANTES_QUE_TU` sobre quien entró a la mesa antes que quien lo dice o a la vez, para avisar y para confirmar, sin guardar nada (AC-42.27, T-4.27): el primer voto que completa el par también es sólo el de quien entró antes que la persona; 403 `FUERA_DE_LA_MESA`; 410). Quien sale entre dos recibe el `fin` `retirado` de siempre. «Todo bien» de la mesa resuelve sus dudas. **Cubre:** AC-42.4, AC-42.10, AC-42.15–AC-42.22 y AC-42.27.

#### `PATCH /p/miembro`
Cambia el alias. **Body:** `{ "alias": "Sofía" }` (1–24 caracteres) · 422 `ALIAS_NO_PERMITIDO`, y se queda el anterior · 403 `FUERA_DE_LA_MESA` a quien ya no está en la mesa (su cuenta quedó ahí o ya salió): su nombre es el título de la cuenta que dejó, en los teléfonos de los demás (T-4.52); con la cuenta cerrada o pagada sí se cambia · 409 `SESION_NO_VIGENTE` si la pantalla enseñaba otra mesa (`X-Carta-Sesion`, AC-34.7) · 410 con la mesa cerrada. El alias pierde el «●» con que Carta numera a dos personas con el mismo nombre («Ana ●1», AC-31.9), y «•», «⬤» y «⚫», que se ven igual; si no queda nada, 422 `PAYLOAD_INVALIDO`. **Cubre:** AC-03.2, AC-03.3, AC-31.9, AC-31.13.

---

### 2.2 Menú

#### `GET /p/menu`
Menú completo del restaurante de la mesa. Sin parámetros: el restaurante se deriva del token.

**Vigente** (T-2.2): la ruta es `GET /p/menu/{slug}`, pública y sin cookie; el ejemplo de abajo es el de antes. Desde T-4.110 (AC-48.10) `restaurante` lleva además `direccion` y `telefono`, opcionales: `null` o ausentes si el dueño no los escribió.

```json
{
  "categorias": [
    { "id": "uuid", "nombre": "Entradas", "orden": 1,
      "platillos": [
        { "id": "uuid", "nombre": "Tuétano asado", "descripcion": "...",
          "que_lleva": "almendra, cacahuate",
          "precio": "245.00", "disponible": true,
          "foto_url": "...", "foto_thumb_url": "...",
          "tiene_modelo_3d": true,
          "alergenos": ["lacteos"], "etiquetas": ["picante"],
          "nivel_picante": 2, "calorias": 640 }
      ] }
  ],
  "actualizado_en": "2026-08-30T19:04:11Z"
}
```
**Notas:** sólo platillos `activo = true`. `tiene_modelo_3d` es `true` únicamente si existe un `modelo_3d` en estado `publicado` (INV-5). `que_lleva` (T-4.82) es lo que el restaurante quiso decir que lleva, con sus palabras, o `null` si no dijo nada: nunca es todo, y quien lo enseñe lo dice (AC-47.13); viene igual en el detalle. **Cubre:** AC-04.1, AC-04.2, AC-04.4, AC-19.1, AC-47.12.

#### `GET /p/platillos/{id}`
Detalle con URLs de modelo. Devuelve `modelo_3d: { glb_url, usdz_url, poster_url, dimension_cm }` o `null`. Registra `dish_view`. **Cubre:** AC-07.1, AC-07.4, AC-08.2.

> El filtrado por alérgeno y la búsqueda (US-05, US-06) se resuelven **en el cliente** sobre el menú ya descargado: el menú completo pesa pocos KB y evitar viajes al servidor mejora NFR-01. El servidor no expone endpoints de filtro en el MVP.

---

### 2.3 Orden

#### `GET /p/orden` — orden personal en curso del miembro.

#### `POST /p/orden/items`
**Body:** `{ "platillo_id": "uuid", "cantidad": 2, "notas": "sin cebolla" }`
**Cabecera:** `Idempotency-Key`, una por toque (≤ 200 caracteres). Es opcional: sin ella cada petición agrega, como hace la app de antes. Mientras sea una de las tres últimas del comensal y tenga menos de 24 h, repetirla no agrega otro, aunque la orden ya se haya confirmado, enviado o deshecho: responde 201 con la orden que se arma o ya se confirmó (si no hay, la que recibió el platillo) y con `Idempotent-Replay: true`. Un rechazo no se guarda.
**Errores:** 403 `ORDEN_BLOQUEADA`, 403 `FUERA_DE_LA_MESA`, 404 `RECURSO_NO_ENCONTRADO` (platillo inexistente, de otro restaurante, dado de baja o fuera del menú: categoría de baja o sin categoría), 409 `PLATILLO_NO_DISPONIBLE`, 409 `TOPE_DE_PIEZAS` (la orden pasaría de 40 piezas [supuesto]: «Para un pedido así, habla con tu mesero», AC-42.22, T-4.23), 409 `CUENTA_CERRADA`, 410 `SESION_CERRADA`, 422 `NOTAS_MUY_LARGAS` (>140), 422 `TOTAL_FUERA_DE_RANGO` (la cuenta del comensal pasaría de 2 000 000 000 centavos, T-3.8). Servicio: `app/services/orden.py` (T-3.1).
**Cubre:** AC-10.1, AC-10.2, AC-04.4.

#### `PATCH /p/orden/items/{item_id}` — cambia cantidad o notas.
**Errores:** 403 `ORDEN_BLOQUEADA`, 403 `FUERA_DE_LA_MESA`, 404 `RECURSO_NO_ENCONTRADO` (el ítem no es de la orden que el comensal arma, o lo canceló el personal; o, al subir la cantidad, el platillo ya no está en el menú), 409 `PLATILLO_NO_DISPONIBLE` o `TOPE_DE_PIEZAS` (al subir la cantidad; bajarla siempre se puede), 409 `CUENTA_CERRADA`, 410 `SESION_CERRADA`, 422 `NOTAS_MUY_LARGAS` o `PAYLOAD_INVALIDO` (cantidad fuera de 1–99), 422 `TOTAL_FUERA_DE_RANGO` (al subir la cantidad por encima del tope de la cuenta, T-3.8).

#### `DELETE /p/orden/items/{item_id}` — elimina el ítem.
**Errores:** 403 `ORDEN_BLOQUEADA`, 403 `FUERA_DE_LA_MESA`, 404 `RECURSO_NO_ENCONTRADO`, 409 `CUENTA_CERRADA`, 410 `SESION_CERRADA`. Un ítem cancelado por el personal no se borra (AC-31.5).

#### `POST /p/orden/confirmar`
Confirma la orden (precios vigentes congelados, `bloqueada`), marca al miembro como listo y, si con eso la ronda queda completa, crea la comanda de la mesa (`secuencia` siguiente) y la sesión pasa a `lista_para_enviar`. Ronda 1: todos los activos (sin retirados, flotantes ni cuentas cerradas) con su orden confirmada; desde la segunda, sólo los activos que abrieron una orden en esa ronda (AC-29.2, AC-12.4). Servicio: `app/services/orden.py` (T-3.2).
**Cabecera:** `Idempotency-Key` recomendada (≤ 200 caracteres; se guarda su SHA-256 24 h en `clave_idempotencia`): la repetición devuelve el cuerpo original con `Idempotent-Replay: true`, aunque el estado haya cambiado entre tanto; un error no se guarda.
**Respuesta 200:** `MiOrden` con `estado` `confirmada` (o `enviada` si con ella salió la comanda) y `cambios_de_precio` (AC-10.4). El estado de la mesa y sus comandas llegan por `GET /p/sesion`.
**Errores:** 403 `FUERA_DE_LA_MESA`, 409 `ORDEN_VACIA`, 409 `PLATILLO_NO_DISPONIBLE` (`detalles.item_ids`: un platillo salió del menú o se agotó), 409 `TOPE_DE_PIEZAS` (una orden que ya pasa de 40 piezas no sale a la cocina, T-4.23), 409 `CUENTA_CERRADA`, 410 `SESION_CERRADA`.
**Cubre:** AC-11.1, AC-11.2, AC-11.4, AC-12.1, AC-10.4, AC-29.2.

#### `POST /p/orden/deshacer`
Sólo mientras la orden no salió en una comanda: vuelve a `armando`. 409 `SESION_YA_ENVIADA` si ya salió, 409 `ORDEN_VACIA` si no hay orden. **Cubre:** AC-11.3.

#### `POST /p/orden/no-voy-a-pedir`
«No voy a pedir» en la primera ronda (T-3.23): sólo mientras la mesa no haya enviado ninguna comanda y la orden del comensal no tenga ítems vigentes. Se guarda como una orden **confirmada vacía**: cuenta como lista en «N de M listos» y para la ronda 1, `POST /p/orden/deshacer` la revierte, no entra en la comanda (al salir la ronda pasa a `enviada` sin fila en `comanda_orden`) y, si todos están listos y nadie tiene ítems, no se crea comanda. Si con esto la ronda queda completa sale la comanda con las órdenes que tienen ítems. Servicio: `app/services/orden.py`.
**Cabecera:** `Idempotency-Key`, con la semántica de `confirmar` (ámbito propio).
**Respuesta 200:** `MiOrden` sin ítems, con `estado` `confirmada` (o `enviada` si con ella salió la comanda).
**Errores:** 403 `FUERA_DE_LA_MESA`, 409 `RONDA_YA_ENVIADA` (la mesa ya mandó una comanda), 409 `ORDEN_CON_PLATILLOS` (la orden tiene ítems vigentes), 409 `CUENTA_CERRADA`, 410 `SESION_CERRADA`.
**Cubre:** AC-11.2 (enmienda), AC-11.5.

**Mandar la ronda (personal, AC-12.6):** el servicio es `ciclo.mandar_ronda` (T-3.23); la ruta la monta T-3.11. Crea la comanda con las órdenes confirmadas con ítems sin esperar a quien arma; sin ninguna, 409 `SIN_ORDENES_CONFIRMADAS`.

---

### 2.4 Sesión y coordinación

#### `GET /p/sesion`
Estado de la sesión; el cliente lo pide al recibir un aviso (ADR-018; antes, sondeo de 3 s). Soporta `If-None-Match` → `304`.

```json
{
  "estado": "activa",
  "restaurante": { "id": "uuid", "nombre": "La Ceiba", "slug": "la-ceiba", "logo_url": null, "tema": "vino" },
  "listos": 3,
  "total_miembros": 4,
  "miembros": [
    { "id": "uuid", "alias": "Sofía", "color_avatar": "#B8860B", "estado": "listo",
      "items": [ { "platillo_id": "uuid", "nombre": "Tuétano asado", "cantidad": 1 } ] }
  ]
}
```
**De qué restaurante es la mesa** (`restaurante`, T-4.145): lo mismo que contesta `POST /p/sesion/entrar`. Opcional en el contrato: un servidor de antes no lo manda. Si viene, manda sobre lo que el teléfono tenga guardado o traiga en el historial, y con su `slug` se pide el menú. Va dentro del `ETag` de todos: un nombre, un logo o una dirección nuevos avisan una vez a cada mesa abierta.

**Cuándo se llamó al mesero** (`llamada_en`, AC-50.15, T-4.151): la hora de la última llamada de la mesa, de cualquiera de sus comensales y aunque ya la hayan atendido; `null` si nadie ha llamado. No dice quién llamó ni trae otra cosa de la llamada. Va dentro del `ETag` de todos, así que los demás teléfonos se enteran por su línea, y cada uno cuenta desde ella los 3 minutos de `POST /p/llamar-mesero` (con la hora del servidor de la cabecera `Date`). Opcional en el contrato: un servidor de antes no lo manda.

**Nota:** se exponen los ítems de los demás para permitir la vista previa 3D (AC-09.1), pero nunca sus identificadores de orden, para hacer imposible modificarlas desde el cliente (AC-09.2). Con la mesa en `cuenta_cerrada` o `pagada` los miembros la siguen leyendo (AC-29.5); un miembro con la cuenta cerrada o pagada sale con ese `estado`. A quien el personal quitó o salió de la mesa (`retirado`), 403 `FUERA_DE_LA_MESA` antes del `304` (AC-31.1, T-3.8); con la mesa limpia o liberada, 410 `SESION_CERRADA` (AC-28.2). Los dos dicen de qué sesión hablan en `detalles.sesion_id` (AC-34.7). **Cubre:** AC-02.3, AC-11.4.

#### Mi cuenta (T-3.8): `GET /p/cuenta`, `POST /p/cuenta/cerrar`, `PUT /p/cuenta/propina`, `POST /p/cuenta/ya-pague`
Responden `CuentaComensal` (partidas de las que responde, también las canceladas por el personal con quién y cuándo; `consumo_centavos` sobre el reparto; `propina_centavos`, `null` mientras la cuenta esté abierta; `total_a_cobrar_centavos` = consumo + propina; quién cerró y quién validó; si fue el dueño o un gerente, el nombre es siempre «El encargado», nunca el de su cuenta, AC-29.17) con `Cache-Control: private, no-store`; `GET` lleva `ETag` y responde `304`. **Cerrar** (`{ propina_centavos?, pendientes?: "confirmar" | "descartar" }`): con platillos sin confirmar y sin `pendientes`, 409 `PENDIENTES_SIN_CONFIRMAR` (`detalles.items`); cerrar otra vez devuelve la cuenta sin cambios; con la última cuenta, la mesa pasa a `cuenta_cerrada`. **Propina** (`{ propina_centavos }`, ≥ 0): sólo con la cuenta cerrada (409 `CUENTA_ABIERTA`) y antes de la validación (409 `PAGO_YA_VALIDADO`). **Ya pagué**: sólo un aviso (409 `CUENTA_ABIERTA` con la cuenta abierta). 422 `TOTAL_FUERA_DE_RANGO` si consumo más propina pasa de 2 000 000 000 centavos (la orden ya no deja llegar a un consumo así: `POST /p/orden/items`, `PATCH` que sube la cantidad y `POST /p/orden/confirmar` responden el mismo 422; una cuenta de antes que no quepa da 422 sólo a su dueño); la propina es un entero estricto (`true`, `"100"` o `100.0` son 422); 403 `FUERA_DE_LA_MESA`; 410 con la mesa cerrada. Las acciones del personal sobre la cuenta y la mesa están en `app/services/ciclo.py` y sus rutas las pone T-3.11. **Cubre:** AC-28.2, AC-29.3–AC-29.7, AC-37.5, AC-37.6, AC-37.8.

#### Una cuenta en la mesa (T-4.52): `cuentas_en_la_mesa` y `POST /p/miembros/{miembro_id}/tomar-cuenta`
La de alguien que ya no está (`flotante`: el personal la dejó, AC-31.8, o su pase venció, AC-30.5) y todavía debe algo.

**La ve toda la mesa.** `GET /p/sesion` trae `cuentas_en_la_mesa`, en orden de llegada y dentro del `ETag` de todos; `[]` si no hay ninguna (el campo es opcional en el contrato: un servidor de antes no lo manda):

```json
[{ "miembro_id": "uuid", "alias": "Ana", "color_avatar": "#B8860B", "total_centavos": 13000,
   "platillos": [{ "platillo_id": "uuid", "nombre": "Cerveza", "cantidad": 2, "importe_centavos": 13000 }] }]
```
Dos cargos del mismo platillo salen en dos renglones. Sin la nota para la cocina ni ninguna propina.

**Nadie cierra la suya.** `POST /p/cuenta/cerrar` responde 409 `CUENTA_EN_LA_MESA`, antes que `PENDIENTES_SIN_CONFIRMAR`, con `detalles.cuentas` (`miembro_id`, `alias`, `total_centavos` de cada una) y un mensaje que ya dice de quién es, cuánto suma y las dos salidas. A quien ya la había cerrado le contesta su cuenta. El personal sí cierra la de alguien por él (AC-31.17).

**«Yo pago la de Ana»** (`{ total_visto_centavos }`, obligatorio: el `total_centavos` que se enseñó). Pasa todos sus cargos a la cuenta de quien la toma y responde **200 con la cuenta de quien la toma** (`CuentaComensal`). Quien ya había cerrado la suya sigue cerrado, con el total nuevo y su propina, que puede cambiar (AC-31.16); si había avisado «ya pagué», el aviso se quita, porque era de otro total. No lleva `Idempotency-Key`: repetirla contesta 200 con la cuenta tal como esté, sin mover nada, también si ya la cerró o ya pagó.

| Respuesta | Cuándo |
|---|---|
| 409 `TOTAL_CAMBIADO` | Ya no suma lo que se vio; `detalles.total_centavos` es lo que suma ahora |
| 409 `CUENTA_YA_TOMADA` | La paga otra persona de la mesa, porque la tomó o porque el personal se la pasó; `detalles.la_paga` (`miembro_id`, `alias`) y el mensaje «Beto ya paga la de Ana.» |
| 409 `PAGO_YA_VALIDADO` | El pago de quien la pide ya se validó |
| 404 `MIEMBRO_NO_ENCONTRADO` | No es una cuenta que quedó en esta mesa: de otra mesa, de otro restaurante, de quien sigue aquí, de quien ya salió o inventada. También la que tomó alguien que después se fue: nadie la está pagando, y lo que debía va ahora en la de esa persona. Siempre lo mismo, sin decir cuál: el teléfono relee `GET /p/sesion` |
| 422 `TOTAL_FUERA_DE_RANGO` | La cuenta de quien la toma, con su propina, pasaría del tope |
| 403 `FUERA_DE_LA_MESA` · 410 | Quien la pide ya no está en la mesa · la mesa ya se cerró |
| 503 `SERVICIO_OCUPADO` | La mesa siguió ocupada más de 3 s: se repite tal cual |

Ninguna mueve nada. **Una cuenta que suma $0 no se queda en la mesa:** quien no debe nada sale (`retirado`, marca del sistema) en cuanto se le cancela lo último o si todo lo suyo cuesta $0, y no se enseña ni detiene a nadie. **Cubre:** AC-31.13–AC-31.17.

**Las notas para la cocina de quien se fue no pasan con su cuenta.** En toda `CuentaComensal` que va a `/p`, `partidas[].notas` sale sólo en lo que pidió quien la lee y es `null` en lo demás, también si la cuenta se la pasó el personal. El personal y la cocina las siguen viendo.

**Lo que ve el personal.** `POST /op/miembros/{id}/pasar-cuenta` (y su gemela del panel) con una cuenta que ya tiene otra persona responde 409 `CUENTA_YA_TOMADA` con `detalles.la_paga` y «La cuenta de Ana la tiene Beto.», aunque la de Beto también haya quedado en la mesa; si la tiene justo la persona elegida, 409 `COMENSAL_FUERA_DE_LA_MESA`, que la app lee como «ya estaba hecho». En el `historial` de la mesa, los pasos `cuenta_pasada` y `comensal_retirado` de una cuenta que tomó un comensal llevan el `miembro_id` de quien se fue y autor `comensal`: dicen de qué cuenta se trata, no quién la tomó. Eso lo guarda `movimiento_cargo.propuesto_por_miembro_id`, que hoy no sale en ninguna respuesta.

#### `POST /p/llamar-mesero`
**Sin cuerpo** (contrato de T-3.0: en la v1 el motivo es siempre `atencion`; el prototipo no tiene motivos) · acepta `Idempotency-Key` y responde `201 { id, creada_en }`. 429 `LLAMADA_RECIENTE` con `Retry-After` (1–180 s) y `detalles.espera_s` si la sesión ya llamó en los últimos 3 minutos, de cualquier miembro y aunque el personal ya la haya atendido (la ventana corre desde que se creó; a los 3 minutos exactos ya se puede). Para la llamada, la `Idempotency-Key` vale los 3 minutos de la espera en el teléfono: un toque dentro de ellos es un reintento (misma clave, y la cuenta atrás corre desde que la clave nació) y, pasados, es otra llamada con clave nueva; el servidor la conserva 24 h como las demás. El contrato publica ese máximo en la cabecera del 429, y de ahí sale la cuenta atrás del teléfono. Es un código distinto del límite general `DEMASIADAS_PETICIONES`. Vale con la cuenta cerrada; 403 `FUERA_DE_LA_MESA` para quien el personal quitó; 410 con la sesión cerrada. **Cubre:** AC-12.3, AC-14.1.

---

### 2.5 Cuenta opcional (Capa 1)

#### `POST /p/vincular-cuenta`
Vincula la sesión de invitado a una cuenta Firebase sin perder la orden.
**Cabecera:** `Authorization: Bearer <Firebase ID token>`. **Cubre:** AC-22.1, AC-22.2.

#### `GET|PUT /p/perfil` — perfil alimentario. **Cubre:** AC-23.1; AC-05.4 **no aplica en la v1** (retirado con la cuenta del comensal, `docs/plan/01_Alcance_v1.md` §6).
#### `GET /p/perfil/exportar` — descarga JSON con todos los datos del usuario. **Cubre:** AC-23.3.
#### `DELETE /p/perfil` — borra la cuenta y anonimiza referencias. **Cubre:** AC-23.3.

---

### 2.6 Analítica

#### `POST /p/eventos`
Ingesta por lotes desde el cliente. **Body:** `{ "lote_id": "uuid", "eventos": [ { "tipo": "menu_view" | "dish_view" | "search" | "filter", "platillo_id": "uuid", "ocurrido_en": "..." } ] }` (`platillo_id` sólo cuenta con `dish_view`; el esquema vivo es `EventosLote` de `app/schemas/eventos.py`).
Máximo 50 eventos por lote. Responde `202` siempre; un fallo de analítica jamás afecta la experiencia. **`lote_id`** (T-4.28, ADR-022 punto 5) lo pone el teléfono, uno al azar por lote: el mismo lote del mismo comensal en 24 h responde el mismo `202` y no cuenta dos veces. Es opcional durante una versión (la pestaña con el JS de antes, ADR-016); sin él el lote cuenta cada vez. Lo que se guarda es la visita del comensal en el día del restaurante y el conteo por platillo y día, sin IP ni huella de IP (03 §2.7). Un `dish_view` del mismo comensal y platillo cuenta como mucho una vez por minuto, también dentro del mismo lote (la regla del teléfono, también en el servidor; la ventana es de cada worker), y el que sobra se descarta entero; un comensal retirado de la mesa, o de una sesión que ya no está viva, no cuenta. Ninguno de los dos casos cambia la respuesta. **`X-Carta-Conteo: aviso/<n>`** (T-4.114, ADR-027 §4) dice qué aviso vio la persona: con los textos legales publicados y sin ella, el mismo `202` y no se guarda nada; sin publicar no se mira. Si `X-Carta-Sesion` (§2.1) no es la sesión del pase, el mismo `202` y no se guarda nada: lo que se vio en la carta de una mesa no se cuenta en otra. **Cubre:** AC-24.1, AC-24.2, AC-08.4, AC-34.7, AC-49.11.

---

## 3. Endpoints de comandas (`/api/v1/op`)

> **Diseño anterior a la Fase 3.** Las rutas vigentes de `/op` (PIN, piso, ciclo, entrada y correcciones) están en `docs/plan/02_Arquitectura_v1.md` §5.2 y en `/openapi.json`; lo que sigue se conserva como historia y no describe el código.

#### `POST /op/dispositivo/activar`
Canjea un código de emparejamiento de un solo uso generado en el back-office por una cookie de dispositivo de 90 días.

#### `GET /op/comandas`
Lista de las comandas y llamadas pendientes. Soporta `If-None-Match`. Las comandas pendientes (`abierta` y `atendida`, juntas o filtradas con `?estado=`) son **sólo las de sesiones vivas** (activa, lista para enviar, con la cuenta cerrada o pagada): la ronda que nadie sirvió de una mesa ya cerrada se queda en la base sin cambiar de estado y no sale aquí, ni en su gemela del panel (`GET /admin/restaurantes/{rid}/comandas`), ni cambia el `ETag` (T-4.78). `?estado=servida` es historial y sí incluye las de mesas cerradas. Atender y servir por id siguen funcionando.

```json
{
  "comandas": [
    { "id": "uuid", "mesa": 7, "secuencia": 1, "creada_en": "...", "minutos_espera": 2,
      "num_comensales": 4, "total_estimado": "1240.00",
      "ordenes": [ { "alias": "Sofía", "items": [ { "nombre": "Tuétano asado", "cantidad": 1, "notas": "sin cebolla" } ] } ] }
  ],
  "llamadas": [ { "id": "uuid", "mesa": 3, "motivo": "atencion", "creada_en": "..." } ],
  "actualizado_en": "..."
}
```
**Cubre:** AC-13.1, AC-13.4, AC-14.1.

#### `POST /op/comandas/{id}/atender`
**Body opcional:** `{ "atendida_por": "Carlos" }`. Idempotente: repetir devuelve 200 con el estado actual. **Cubre:** AC-13.3.

#### `POST /op/llamadas/{id}/atender` — marca la llamada como atendida.

---

## 4. Endpoints de back-office (`/api/v1/admin`)

Todos exigen Firebase ID token y una fila activa en `operador_restaurante`. El `restaurante_id` viaja en la ruta y se valida contra los permisos; si no coincide, **404**.

### 4.1 Menú

| Método | Ruta | Descripción | Cubre |
|---|---|---|---|
| `GET` | `/admin/restaurantes` | Restaurantes del operador | AC-15.2 |
| `POST` | `/admin/restaurantes` | Crea el restaurante y deja a quien lo crea como propietario. `Idempotency-Key` (§1.3): repetirlo devuelve el que ya se creó. Con `X-Carta-Acepto`, crea y acepta a la vez (fila de `/aceptacion`) | US-15, AC-49.17 |
| `PATCH` | `/admin/restaurantes/{rid}` | Datos del restaurante y, en `horario` (parcial), días y tramos y zona IANA (el ajuste «fuera de horario» lo retiró T-4.26: mandarlo es 422); `horario.horario: null` = sin horario (admite siempre), un horario activo necesita al menos un día con tramo (422), `localtime` y `Factory` no son zonas válidas; aplica en el siguiente escaneo. `email` y `variante_entrada`, sólo el dueño: a un gerente, 404 sin cambiar nada; un `email` nuevo que no esté comprobado manda el correo que lo comprueba (T-4.58). En `mesas_sin_movimiento` (parcial, T-4.55), `amarillo_min`, `rojo_min`, `revisar_min`, `cerrar_primero_min` (enteros de 1 a 720) y `sonidos` por zona: los cuatro tiempos, con lo ya guardado, van de menor a mayor y sin iguales; si no, 422 `PAYLOAD_INVALIDO` con el error en la zona que va después («Revisar va después del rojo, que está en 40 min.») y no cambia nada del cuerpo. Toda lectura del restaurante los trae, y `GET /op/mesas` y `…/mesas-vivo` cambian de versión al guardarlos | AC-38.4, AC-38.5, AC-38.7, AC-30.15 |
| `POST` | `/admin/restaurantes/{rid}/aceptacion` | Acepta los términos por ese restaurante (T-4.116). Sin cuerpo; la cabecera `X-Carta-Acepto: terminos/<n>` dice cuál se le enseñó. `200` con `version` y `aceptada_en` (hora de la base); repetirla devuelve la primera. 409 `TERMINOS_CAMBIADOS`, con la que vale en `detalles.vigente`, si la cabecera falta o dice otra: no se escribe nada. 404 a quien no es el propietario, con el restaurante dado de baja o con los textos sin publicar. **Al crear,** la misma cabecera en `POST /admin/restaurantes` guarda las dos cosas o ninguna; sin ella se crea igual y queda pendiente; con los textos sin publicar se ignora. **Cómo va cada restaurante** está en su respuesta, en `terminos` (`falta`, `version`, `aceptada`): sólo se lo dice a su propietario, y si no hay nada que decir el campo no viene | AC-49.17, AC-49.19, AC-49.20 |
| `GET` | `/admin/restaurantes/{rid}/avisos-legales` | `{en_revision, avisos: [...]}`: lo que la franja del panel dice de los textos legales, ya armado con las frases de `docs/legal/` (T-4.117). Cada aviso trae `tipo`, `clave`, `bloques`, `pagina` y `pagina_aceptada` (o `null`) y `acepta`: la versión que se acepta al tocar «Acepto», o `null` si se cierra con «Entendido». La `clave` de los que se cierran es una huella de la cuenta, el texto y la versión: el aparato la recuerda sin saber de quién ni de qué es. Los de los términos y los de un proveedor, sólo al propietario; un uso nuevo de los datos, también al gerente. Con los textos sin publicar, la lista vacía. 404 si el restaurante es ajeno o está dado de baja | AC-49.19, AC-49.24 a AC-49.27 |
| `POST` | `/admin/restaurantes/{rid}/baja` | Da de baja el restaurante (T-4.47). Cuerpo `{nombre}`: no cuentan mayúsculas, acentos ni espacios de más. `200` con la baja (`id`, `restaurante_id`, `nombre`, `pedida_en`, `deshecha_en`); repetirla devuelve la misma, sin pedir nada ni mandar otro correo. **En este orden:** 404 a quien no es el propietario o si lo suspendió Carta; 403 `ENTRA_OTRA_VEZ`; 409 `NOMBRE_NO_COINCIDE`; 409 `REABIERTO_HACE_POCO` (24 h desde que se volvió a abrir); 409 `MESAS_ABIERTAS` («Primero cierra la mesa 3»). 503 `SERVICIO_OCUPADO` si otra operación retiene el restaurante más de 3 s. Ninguno cambia nada | AC-44.1 a AC-44.5, AC-44.7, AC-44.8, AC-44.11 |
| `GET` | `/admin/bajas` | `{bajas: [...]}`: los restaurantes que la persona dio de baja y siguen apagados, el más reciente primero. Uno que suspendió Carta no sale. A quien no es propietario, la lista vacía | AC-44.9 |
| `POST` | `/admin/bajas/{id}/reabrir` | Lo vuelve a abrir como estaba. No pide entrar otra vez ni manda correo. Repetirla contesta 200 sin cambiar nada si sigue abierto; 404 si lo suspendió Carta | AC-44.10 |
| `GET` | `/admin/restaurantes/{rid}/correo` | Si al correo de Ajustes le llegan avisos (T-4.58): `correo`, `estado`, `puede_cambiarlo`, `puede_mandar`, `reintentar_en_s` y `puede_desde`. Si es el de la cuenta de quien pregunta y es su dueño, lo comprueba. Un gerente sólo ve `vacio`, `no_sirve`, `comprobado` o `falta` | AC-45.2 |
| `POST` | `/admin/restaurantes/{rid}/correo/comprobacion` | Manda el correo que lo comprueba; sin cuerpo. Sólo el dueño: a otro, 404. 409 `YA_NO_CABEN_CORREOS`, `CUENTA_SIN_COMPROBAR` (entró con un correo que Firebase no da por verificado) o `CORREO_NO_ACEPTADO`; 503 `SIN_CORREO`, `CORREO_NO_SALIO` o `SERVICIO_OCUPADO`. Con ninguno salió nada. Si no se sabe si salió, contesta 200 con `sin_saber` | AC-45.1, AC-45.6, AC-45.7 |
| `POST` | `/admin/correo/ver`, `/admin/correo/aceptar` y `/admin/correo/rechazar` | La página del enlace, **sin sesión**. Cuerpo `{pase}`. `ver` no cambia nada y dice el restaurante, o `null` si ya no sirve para decir que sí. `aceptar` da 204 o 409 `ENLACE_YA_NO_SIRVE`. `rechazar` da 204 aunque el enlace haya vencido. Un pase inventado, cambiado o ya purgado: el mismo 404 en las tres | AC-45.3 a AC-45.5 |
| `GET` | `/admin/avisos` | `{llave_publica, maximo, telefonos}`: los teléfonos **de quien pregunta** (T-4.59), con `clase` (`android` o `iphone`), `estado` (`conectado`, `ya_no_recibe`, `espera_numero`, `espera_confirmacion`), `conectado_en` y `confirmado_en`. Nunca la dirección. **Con los avisos apagados** contesta igual y `llave_publica` es `null`: no hay botón de activar ni de probar, y sí de quitar. `confirmado_en` cambia cuando el teléfono enseña un aviso: así sabe el panel que llegó la de prueba | AC-45.8, AC-45.23 |
| `POST` | `/admin/avisos/{rid}/telefonos` | «Activar en este teléfono», un Android. Cuerpo `{destino, p256dh, auth}`, lo que da el navegador. Le manda la de prueba y contesta `201 {salio, telefono}`; queda conectado cuando la confirma. `salio`: `si`, `quiza` (no se sabe), `no` o `ya_no_existe` (y `telefono` es `null`). 409 `SUSCRIPCION_NO_VALIDA` (no es de uno de los tres servicios, es de Apple, o ya es de otra persona: la misma respuesta) o `DEMASIADOS_TELEFONOS` (cinco); 429 `DEMASIADOS_INTENTOS`. `{rid}` tiene que ser un restaurante suyo como dueño: si no, 404. Aquí y en las tres siguientes | AC-45.8, AC-45.25 |
| `POST` | `/admin/avisos/{rid}/telefonos/codigo` | El código que enseña el iPhone: `{codigo}`. Le manda una de prueba **con un número**; contesta como la anterior. 409 `CODIGO_NO_VALIDO`, el mismo para uno mal escrito, vencido o usado, o `DEMASIADOS_TELEFONOS`; 429 a los diez en una hora | AC-45.10 |
| `POST` | `/admin/avisos/{rid}/telefonos/{id}/numero` | `{numero}`, dos cifras: con el bueno queda conectado. 409 `NUMERO_INCORRECTO` con `detalles.quedan`; en 0 hay que pedir otro código. 409 `DEMASIADOS_TELEFONOS` si otro ocupó el quinto lugar mientras tanto. Repetirlo ya conectado contesta 200 | AC-45.10 |
| `POST` | `/admin/avisos/{rid}/telefonos/{id}/prueba` | Manda una de prueba, como mucho 20 por hora y persona [supuesto]. A un iPhone que espera su número le manda el mismo y le da otros 10 minutos. No confirma ninguna comanda | AC-45.19 |
| `DELETE` | `/admin/avisos/telefonos/{id}` | Quita uno propio y se lo dice. Con los avisos apagados lo quita sin decírselo | AC-45.21, AC-45.23 |
| `POST` | `/admin/avisos/este` y `/admin/avisos/salir` | Cuerpo `{destino}`, la dirección de este navegador. `este`: `{conectado, telefono_id}`, y no cambia nada. `salir`: lo quita **sea de la cuenta que sea** («Salir», o entró otra persona) y contesta 204 aunque no estuviera, también con los avisos apagados | AC-45.21, AC-45.24 |
| `GET` | `/admin/avisos/llave` | `{llave_publica}`, para suscribirse. **Sin sesión**, como las tres siguientes, que además sólo aceptan escrituras de la dirección del panel | AC-45.9 |
| `POST` | `/admin/avisos/codigo` | El iPhone pide su código: `{destino, p256dh, auth}` → `201 {codigo, vence_en_s}`. No le manda nada. 409 `DEMASIADOS_CODIGOS` (tres sin escribir por red, veinte por `/48` de IPv6, o mil entre todos y uno por `/48` hasta dos mil [supuestos]; el mensaje sugiere otra conexión, wifi o datos, cuando cambiar de red sirve) o `SUSCRIPCION_NO_VALIDA` | AC-45.9 |
| `POST` | `/admin/avisos/sigo` | `{destino}` → `{conectado}`, y nada más | AC-45.24 |
| `POST` | `/admin/avisos/acuse` | `{acuse}`, el que venía cifrado en el aviso: el teléfono lo enseñó. **Siempre 204**, valga o no | AC-45.8 |
| `POST` | `/op/avisos/este` | Los avisos del personal (T-4.70), con aparato y persona, como las tres siguientes; ninguna lleva id: es **este** aparato. Cuerpo `{destino}`, la dirección de su navegador, opcional → `{recibe, llave_publica}`. `recibe` es la regla con la que Carta decide a quién se lo manda, no «hay una fila» | AC-45.35 |
| `POST` | `/op/avisos/activar` | `{destino, p256dh, auth}` → `{recibe, llave_publica}`. Sustituye lo que el aparato tuviera. 409 `AVISOS_PIDEN_TU_PIN` (la sesión abierta en el aparato no es la de quien pide: entrar otra vez y repetir) o `SUSCRIPCION_NO_VALIDA` (no es de uno de los tres servicios, o la usa otro aparato autorizado: la misma respuesta; suscribirse otra vez) | AC-45.32, AC-45.35 |
| `POST` | `/op/avisos/prueba` | Manda una a este aparato → `{salio}`: `si`, `quiza`, `no` o `ya_no_existe` (y se quitó). 409 `AVISOS_SIN_ACTIVAR` si no le sonaría una de verdad; 429 `DEMASIADOS_INTENTOS` con `Retry-After` a las 20 en una hora, por aparato y por worker [supuesto] | AC-45.35 |
| `POST` | `/op/avisos/quitar` | Quita los avisos de este aparato, sea quien sea el que entre después. Repetirlo contesta lo mismo. **Sin `AVISOS_LLAVE` también funciona** (las otras cuatro, 503), y entonces `llave_publica` viene nula | AC-45.35 |
| `POST` | `/op/avisos/acuse` | Como el del dueño, para su aparato: calla **sólo a ése**. **Sin aparato ni persona**; siempre 204, valga o no | AC-45.31 |
| `GET` | `/admin/restaurantes/{rid}/carta.csv` y `/admin/bajas/{id}/carta.csv` | La carta en CSV (UTF-8 con BOM, comas): categoría, platillo, descripción, «¿Qué lleva?», precio, alérgenos y etiquetas; con lo agotado y sin lo dado de baja. Una celda que Excel tomaría por fórmula lleva un apóstrofo delante. La segunda, sólo mientras dura la baja. Sólo el propietario | AC-44.23 |
| `GET` | `/admin/restaurantes/{rid}/categorias` | Lista categorías | US-16 |
| `POST` | `/admin/restaurantes/{rid}/categorias` | Crea categoría. `Idempotency-Key` (§1.3): repetirlo devuelve la que ya se creó | AC-16.1 |
| `PATCH` | `/admin/categorias/{id}` | Edita, reordena o desactiva | AC-16.1 |
| `GET` | `/admin/restaurantes/{rid}/platillos` | Lista con estado de modelo 3D | US-16 |
| `POST` | `/admin/restaurantes/{rid}/platillos` | Crea platillo; `que_lleva` opcional, hasta 300 letras. `Idempotency-Key` (§1.3): repetirlo devuelve el que ya se creó | AC-16.1, AC-16.2, AC-47.15 |
| `PATCH` | `/admin/platillos/{id}` | Edita; incluye `disponible`. `que_lleva` se cambia sólo si viene; `null` o vacío lo borra | AC-16.2, AC-16.3, AC-47.15 |
| `DELETE` | `/admin/platillos/{id}` | Desactivación lógica | AC-16.3 |
| `GET` | `/admin/restaurantes/{rid}/importaciones/{id}` | Cómo va la lectura de una carta y, en `listo`, su borrador (`resultado`). `propuestas`: `[{categoria, platillo, cosas}]` o `null`, lo que el modelo supone que lleva cada platillo, por su lugar en `resultado` (T-4.85). Sólo en `listo`. `cosas` es texto de un desconocido: quien lo use elige con él palabras de la lista de alérgenos y enseña ésas | AC-25.2, AC-47.16, AC-47.24 |
| `POST` | `/admin/restaurantes/{rid}/importaciones/{id}/confirmar` | El borrador revisado y, aparte, `no_lo_lleva: [{categoria, platillo, alergeno, trozo}]` (T-4.84) y `que_lleva: [{categoria, platillo, que_lleva, tocadas}]` (T-4.85), las dos opcionales y por el lugar del platillo **en ese cuerpo**. `tocadas` (0 a 6) sólo se cuenta en el registro. 422 si un lugar no existe o si dos `que_lleva` son del mismo platillo; no se confirma nada | AC-25.3, AC-47.6, AC-47.22 |

### 4.2 Fotos

#### `POST /admin/platillos/{id}/foto`
`multipart/form-data`, un solo campo `archivo`. Acepta JPG, PNG y HEIC hasta 15 MB, validados por contenido (firma y decodificación), nunca por extensión ni por el `Content-Type` del cliente; el 401/404 sale antes de leer el cuerpo y el 413 corta la lectura al pasar el límite. Corrige la orientación EXIF y genera miniatura 400 px (`foto_thumb_url`) y detalle 1200 px (`foto_detalle_url`) en WebP sin metadatos; conserva el original en el bucket privado (la columna `foto_original_url` guarda la clave del objeto, no una URL, y no sale en la respuesta). Responde `PlatilloRespuesta` con `imagen_tipo = foto`.
**Errores:** 400 `PAYLOAD_INVALIDO` (multipart o `Content-Length` malformados), 408 `SUBIDA_INCOMPLETA` (el cuerpo no llegó entero en 60 s), 413 `ARCHIVO_EXCEDE_LIMITE` (bytes o píxeles), 415 `TIPO_NO_SOPORTADO` (el contenido no es JPG, PNG ni HEIC), 422 `IMAGEN_NO_VALIDA` (firma correcta, imagen que no decodifica), 503 `ALMACEN_NO_DISPONIBLE` o `SERVICIO_OCUPADO` (reintentar). La conexión con la base no se retiene mientras llega el cuerpo ni mientras se procesa la imagen. **Cubre:** AC-17.1, AC-17.2, AC-17.3.

#### `DELETE /admin/platillos/{id}/foto`
Quita la foto del platillo y vuelve a la ilustración de su categoría (`imagen_tipo = ilustracion_categoria`); los objetos del bucket no se borran (regla 9). `200` con `PlatilloRespuesta`; `404` si el platillo es de otro restaurante.

### 4.3 Modelos 3D

| Método | Ruta | Descripción | Cubre |
|---|---|---|---|
| `POST` | `/admin/platillos/{id}/modelo3d/generar` | Encola generación. `202` con `job_id` en ≤1 s | AC-18.1 |
| `GET` | `/admin/trabajos3d/{job_id}` | Estado del trabajo | AC-18.2, AC-18.3 |
| `POST` | `/admin/platillos/{id}/modelo3d/subir` | Carga manual de `.glb` ≤ 50 MB | AC-20.1 |
| `GET` | `/admin/modelos3d?estado=listo_para_revision` | Cola de revisión con URLs firmadas 15 min | AC-19.1 |
| `POST` | `/admin/modelos3d/{id}/aprobar` | Publica: genera USDZ, copia a bucket público | AC-19.2 |
| `POST` | `/admin/modelos3d/{id}/rechazar` | Body `{ "motivo": "..." }` | AC-19.3 |
| `POST` | `/admin/modelos3d/{id}/despublicar` | Vuelve a mostrar sólo la foto | AC-19.4 |

**Regla dura:** `aprobar` es el **único** camino a `estado = 'publicado'`, y exige un usuario humano autenticado. El worker nunca puede publicar (INV-5).

### 4.4 Mesas y QR

| Método | Ruta | Descripción | Cubre |
|---|---|---|---|
| `GET` | `/admin/restaurantes/{rid}/mesas` | Lista de mesas | US-21 |
| `POST` | `/admin/restaurantes/{rid}/mesas` | Crea de 1 a 100 mesas, cada una con su código de 128 bits. `Idempotency-Key` (§1.3): repetirlo devuelve las que ya se crearon | AC-21.1 |
| `POST` | `/admin/mesas/{id}/regenerar-codigo` | Revoca el anterior de inmediato | AC-21.3 |
| `GET` | `/admin/restaurantes/{rid}/mesas/qr.pdf` | PDF imprimible con todos los QR | AC-21.2 |

### 4.5 Dispositivos y métricas

| Método | Ruta | Descripción | Cubre |
|---|---|---|---|
| `POST` | `/admin/restaurantes/{rid}/dispositivos` | Genera código de emparejamiento de un uso | US-13 |
| `DELETE` | `/admin/dispositivos/{id}` | Revoca el dispositivo | US-13 |
| `GET` | `/admin/restaurantes/{rid}/resumen?desde=&hasta=&mesas_servidas=` | Mesas, comensales que entraron y comandas de hoy y de la semana; con un rango (92 días como mucho), además M1–M4 y G1, `null` donde no hay datos. M5 es manual y no sale (T-4.6; detalle en [02 §5.3](../plan/02_Arquitectura_v1.md)) | AC-24.3 |
| `GET` | `/admin/restaurantes/{rid}/liberadas-sin-pago` | Sólo el dueño: las mesas liberadas con consumo sin cobrar en los últimos 30 días (mesa, día y hora del restaurante, quién y cuánto). A cualquier otro, 404 (T-4.54; detalle en [02 §5.3](../plan/02_Arquitectura_v1.md)) | AC-29.18 |

---

## 5. Salud e infraestructura

| Ruta | Respuesta |
|---|---|
| `GET /health` | `{"status":"ok","borde":"vigente"\|"nuevo"\|null,"sitio":"carta"\|"panel"\|null}`, `Cache-Control: no-store` — el proceso vive (no toca la base). `borde` dice qué secreto del borde casó con `X-Carta-Borde` (`SECRETO_DEL_BORDE` o, en una rotación, `SECRETO_DEL_BORDE_NUEVO`; §1.5): la comprobación positiva de la regla de Cloudflare (`deploy/railway/README.md` paso K.4), sin mostrar valores (revisión de T-2.8, ronda 3). `sitio` dice a qué dirección llegó la petición según su `Host`, y `null` si no es ninguna de las dos (T-4.39) |
| `GET /ready` | 200 sólo si base y Redis responden; usado por Cloud Run |

---

## 6. Matriz de cobertura endpoint ↔ user story

| User story | Endpoints |
|---|---|
| US-01, US-02 | `POST /p/sesion/entrar` |
| US-03 | `PATCH /p/miembro` |
| US-04, US-05, US-06 | `GET /p/menu` (filtro y búsqueda en cliente) |
| US-07, US-08, US-09 | `GET /p/platillos/{id}`, `GET /p/sesion`, `POST /p/eventos` |
| US-10 | `POST|PATCH|DELETE /p/orden/items` |
| US-11 | `POST /p/orden/confirmar`, `POST /p/orden/deshacer`, `POST /p/orden/no-voy-a-pedir` |
| US-12 | `POST /p/orden/confirmar`, `POST /p/llamar-mesero` |
| US-13, US-14 | `POST /op/dispositivo/activar`, `GET /op/comandas`, `POST /op/comandas/{id}/atender`, `POST /op/llamadas/{id}/atender`, `POST /admin/restaurantes/{rid}/dispositivos`, `DELETE /admin/dispositivos/{id}` |
| US-15 | Firebase + `operador_restaurante` en todo `/admin/**`; `GET /admin/restaurantes` |
| US-16 | CRUD de categorías y platillos |
| US-17 | `POST /admin/platillos/{id}/foto` |
| US-18 | `POST /admin/platillos/{id}/modelo3d/generar`, `GET /admin/trabajos3d/{job_id}` |
| US-19 | `GET /admin/modelos3d`, `POST /admin/modelos3d/{id}/aprobar`, `POST /admin/modelos3d/{id}/rechazar`, `POST /admin/modelos3d/{id}/despublicar` |
| US-20 | `POST /admin/platillos/{id}/modelo3d/subir` |
| US-21 | `GET|POST /admin/restaurantes/{rid}/mesas`, `POST /admin/mesas/{id}/regenerar-codigo`, `GET /admin/restaurantes/{rid}/mesas/qr.pdf` |
| US-22, US-23 | `POST /p/vincular-cuenta`, `GET|PUT|DELETE /p/perfil` |
| US-24 | `POST /p/eventos`, `GET /admin/restaurantes/{rid}/metricas` |

**Excepción:** `/health` y `/ready` no responden a ninguna user story; existen para la infraestructura.

**Verificación:** ninguna user story sin endpoint, ningún endpoint sin user story (salvo la excepción anterior). Se comprueba en la tarea T-6.6.
