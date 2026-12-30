# Carta v1 — Arquitectura

**Versión:** 1.0 · **Fecha:** 2 de noviembre de 2026 · **ADRs:** [012](../mvp/adr/ADR-012-un-servidor-portable.md), [013](../mvp/adr/ADR-013-personal-con-pin.md), [014](../mvp/adr/ADR-014-importacion-menu-con-llm.md); [017](../mvp/adr/ADR-017-el-personal-lleva-el-ciclo.md) (ciclo de la mesa) y [018](../mvp/adr/ADR-018-entrega-por-eventos.md) (entrega por eventos; sustituye a [004](../mvp/adr/ADR-004-sondeo-vs-websockets.md) desde el 13 de noviembre de 2026); siguen vigentes [001](../mvp/adr/ADR-001-monolito.md), [002](../mvp/adr/ADR-002-pwa-vs-nativa.md), [003](../mvp/adr/ADR-003-identidad-invitado.md) (enmendada por 017), [008](../mvp/adr/ADR-008-esquema-espanol.md), [009](../mvp/adr/ADR-009-driver-async.md), [010](../mvp/adr/ADR-010-hosting-frontend.md).

---

## 1. Principios

1. **Un servidor, una imagen, una base.** Todo corre en una máquina virtual con Docker Compose. Lo que se agrega después se agrega porque un número lo pidió (§11).
2. **Portable.** La aplicación no usa ningún SDK propietario de nube: PostgreSQL, almacenamiento compatible con S3 y variables de entorno. La misma imagen corre en la VM, en Cloud Run o en ECS.
3. **Las lecturas no tocan el servidor.** El menú es público y cacheable en el borde (Cloudflare); el estado de la mesa llega por aviso (ADR-018) y el teléfono sólo lo pide cuando cambió; esa lectura responde `304` sin ir a la base si ya está al día. Una ola de tráfico (el video viral de Alerta Roja MX) la absorbe el borde; las escrituras están acotadas por las mesas físicas.
4. **Costo determinista.** Una VM cuesta lo mismo con 10 que con 10,000 visitas. Nada de facturas sorpresa en una fase donde no hay ingresos.
5. **Operable por una persona desde el teléfono.** Panel de administración, monitoreo y despliegue accesibles sin computadora.
6. **Confianza desde el primer día.** Dominio propio con HTTPS, página de quién está detrás, aviso de privacidad.

---

## 2. Diagrama

```mermaid
flowchart LR
  subgraph Usuarios
    C["Comensal<br/>navegador del celular"]
    P["Personal<br/>celular"]
    O["Operador<br/>celular o computadora"]
  end

  CF["Cloudflare (gratis)<br/>DNS · TLS · CDN · límites de tasa · WAF básico"]

  subgraph VM["Una VM · Docker Compose"]
    CADDY["Caddy<br/>HTTPS · estáticos de la PWA · proxy /api"]
    APP["carta-api<br/>FastAPI · uvicorn (N workers)"]
    PG[("PostgreSQL 16")]
    BK["respaldo<br/>pg_dump nocturno"]
  end

  R2[("Cloudflare R2<br/>S3 compatible · egreso gratis<br/>fotos públicas · originales privados · respaldos")]
  LLM["API de Claude<br/>PDF → borrador de menú"]
  FB["Firebase Auth<br/>sólo operadores"]
  SEN["Sentry · HetrixTools<br/>errores · disponibilidad"]

  C --> CF
  P --> CF
  O --> CF
  CF --> CADDY
  CADDY --> APP
  APP --> PG
  APP -->|sube variantes| R2
  C -.->|fotos por CDN| R2
  APP -->|importación| LLM
  APP -->|verifica token| FB
  APP --> SEN
  BK --> PG
  BK --> R2
```

**Dos entornos en una VM:** `staging` y `prod` como dos stacks de Compose (puertos distintos, bases distintas en la misma instancia de PostgreSQL, subdominios distintos). Cada push a `master` despliega staging; cada etiqueta `v*` promueve la misma imagen a prod.

---

## 3. Stack

| Capa | Elección | Por qué |
|---|---|---|
| Lenguaje y API | Python 3.12 · FastAPI · SQLAlchemy 2 async · asyncpg · Alembic · Pydantic v2 · `uv` | Ya decidido en el paquete MVP; `uv` sustituye a pip/venv por velocidad y bloqueo de versiones |
| Calidad | `ruff` (lint **y** formato) · `mypy` · `pytest` | Un solo formateador; `black` se retira |
| Base de datos | PostgreSQL 16 en la misma VM (contenedor con volumen) | Transacciones ACID entre sesión, orden y comanda; cero costo adicional |
| Archivos | Cloudflare R2 (API S3) · en desarrollo, carpeta local o MinIO | 10 GB gratis y **egreso gratis**: las fotos son lo que más tráfico genera |
| Frontend | Vite · React 18 · TypeScript · dos páginas del mismo build (ADR-023): la carta (`/m`, `/staff`, PWA) y el panel (`/admin`, sin worker), con *code splitting* | El prototipo ya está en React; un solo build evita tres pipelines, y el panel en su dirección no comparte origen con la carta |
| Servidor web | Caddy 2 | HTTPS automático, sirve los estáticos, proxy a la API, cabeceras de seguridad en 10 líneas |
| Borde | Cloudflare plan gratuito (proxy naranja) | DNS, TLS, caché del menú y estáticos, límites de tasa, protección DDoS |
| Autenticación | Comensal: JWT de invitado en cookie (ADR-003) · Personal: PIN → cookie de 12 h (ADR-013) · Operador: Firebase Auth (Google y enlace por correo) | Tres audiencias, tres mecanismos, ninguno comparte credenciales |
| IA | API de Claude: `claude-opus-5-5` con documento PDF y salida estructurada | Ver §7 |
| Correo | Resend (3,000 correos/mes y 100 al día gratis, [cuotas](https://resend.com/docs/knowledge-base/account-quotas-and-limits), leído el 22 de diciembre de 2026) | **Apagado** (B31, 25 de diciembre de 2026): sin su llave no sale nada. Encendido, avisos de comandas sin atender (G1), comprobar el correo de un restaurante (T-4.58), decir que se conectó otro teléfono (T-4.59) y avisar de una baja (T-4.47) |
| Notificaciones al teléfono del dueño y a los aparatos del personal | Web Push con VAPID, a mano sobre `cryptography`, `PyJWT` y `httpx` (`app/core/webpush.py`, T-4.59) | Sin SDK ni proveedor propio: salen a los servicios de Google, Mozilla y Apple, cifradas de punta a punta. Carta resuelve cada nombre, recuerda 10 minutos [supuesto] las últimas direcciones por si el DNS no contesta en 1 s, y sólo se conecta a una IPv4 pública, con el certificado comprobado contra el nombre. Apagadas sin `AVISOS_LLAVE` ([ADR-025](../mvp/adr/ADR-025-avisos-fuera-del-panel.md) §6) |
| Monitoreo | Sentry (gratis, con su monitor de caídas) · HetrixTools (gratis, cada minuto; decisión B18) · logs JSON con `request_id` | Ver 05 |
| CI/CD | GitHub Actions → imagen en GHCR → `ssh` a la VM → `docker compose pull && up` | Sin agentes ni runners propios |
| Infraestructura como código | `deploy/` con `docker-compose.prod.yml`, `Caddyfile`, `cloud-init.yml` para crear la VM | Terraform de GCP se archiva en `deploy/etapa2-gcp/` para la Etapa 2 |

**Qué se retira del TDD de agosto:** Redis/Memorystore (caché e idempotencia van en proceso y en PostgreSQL), Cloud Run y Cloud SQL (Etapa 2), VPC y conector, worker 3D y cola, conversión USDZ, `black`.

---

## 4. Cómo se sirve cada cosa

| Petición | Ruta | Quién responde | Caché |
|---|---|---|---|
| PWA y estáticos | `/`, `/m/*`, `/staff/*`, `/admin/*`, `/assets/*`, `/panel-assets/*` | Caddy desde `frontend/dist` | Cloudflare 1 año (nombres con hash); `index.html` sin caché |
| Menú público | `GET /api/v1/p/menu/{slug}` | API, **sin cookie**, `Cache-Control: public, max-age=30, s-maxage=30` + `ETag` | Cloudflare 30 s (AC-04.4: ninguna copia anterior a un cambio vive más de 30 s, y el comensal vuelve a pedir el menú cada 25 s); purga por API al editar el menú (en segundo plano, agrupada; T-1.3). El `ETag` lleva la versión del contenido y la ruta no rellena el borde con caché local de otra generación |
| Textos legales (ADR-027, T-4.113) | `/privacidad`, `/privacidad/personal`, `/terminos`, `/acerca`, `/derechos-de-autor`, sus versiones (`/terminos/1`) y su hoja de estilo, en las dos direcciones; sólo GET y HEAD | API (`app/core/paginas_legales.py`): HTML ya armado, sin JavaScript ni cookies, desde `docs/legal/`. Sin publicar, el 404 de una ruta inventada. El *service worker* no las contesta | Con `ETag` y `no-cache, no-transform`: siempre se pregunta, y Cloudflare no puede cambiar el correo por un script. La hoja de estilo, 1 año (nombre con hash) |
| Fotos de platillos | `https://img.<dominio>/...` | R2 detrás de Cloudflare | 1 año, nombres inmutables por hash |
| Línea de avisos del comensal | `GET /api/v1/p/sesion/eventos` (`text/event-stream`, abierta mientras se ve la página) | API; `hola` con la versión, `cambio` por cada aviso de `LISTEN/NOTIFY`, latido tras 25 s de silencio, cierre a los 10 min ± 20 % (§6) | Nunca en el borde (`no-store, no-transform`); regla de Cloudflare sin búfer si hace falta (ADR-018) |
| Línea de avisos del personal | `GET /api/v1/op/eventos` | API; igual, por restaurante | Igual |
| Línea de avisos del panel del dueño | `GET /api/v1/admin/eventos/{rid}`, con el pase de línea (`POST /admin/restaurantes/{rid}/linea`, cookie `HttpOnly; Secure; SameSite=Strict; Path=/api/v1/admin/eventos/{rid}`, un pase por restaurante, 30 min renovado con el token a los 15 [supuestos]; F3-2, ADR-018 §9 y su enmienda del 14 de diciembre) | API; igual, por restaurante; el pase sólo abre la línea de su restaurante | Igual |
| Estado del comensal | `GET /api/v1/p/sesion` con `If-None-Match`, **al recibir un aviso**, al reconectar, al volver a primer plano y como respaldo (§6) | API; `304` si el ETag coincide (ETag en memoria 60 s, invalidado por `NOTIFY` en todos los workers) | Nunca en el borde (`Cache-Control: private, no-store`) |
| Estado del personal | `GET /api/v1/op/mesas` con `If-None-Match`, igual | API; igual | Igual |
| Escrituras | `POST/PATCH/DELETE` | API → PostgreSQL | — |
| Importación de PDF | `POST /api/v1/admin/.../importaciones` | API encola en `importacion_menu`; un *task* en proceso llama a la API de Claude | — |

El menú se sirve **por `slug` del restaurante y sin depender de la cookie** justamente para que el borde pueda cachearlo. La sesión del comensal sólo necesita el menú para precios al agregar, y esos se leen siempre de la base (regla dura 4).

**Un menú viejo no regresa en un navegador normal (T-4.125).** Cada worker guarda su copia hasta 30 s, así que un teléfono que ya vio un platillo agotado podría recibir, al volver a pedir, la copia de antes de otro worker. No pasa, y es por la caché del navegador: su copia vive lo que le quedaba a la del servidor (`max-age` descuenta la edad), lo que se leyó después caduca después, y cuando el teléfono vuelve a pedir, lo de antes ya no está en ningún worker. Medido en dos motores, con y sin el *service worker* al mando: [`perf/2026-12-29-menu-viejo.md`](perf/2026-12-29-menu-viejo.md); `verificar-pwa.mjs` lo repite en cada corrida de la CI. **Depende de dos cosas**, y cada una tiene una prueba que se pone en rojo si falta: que `max-age` y `s-maxage` descuenten la edad (`FotoMenu.cabecera_cache`; `tests/integration/test_menu.py`) y que el teléfono pida el menú con la caché normal, sin `cache` ni `If-None-Match` propios (`servicioMenu.test.ts`). **Límite conocido:** donde el navegador no reúsa la copia, lo viejo puede volver un turno. Medido en el WebKit de Playwright: con una sesión que sólo vive en memoria regresa; con el perfil en disco, no (las cifras, en el informe). Pasa también si la copia llegó con `no-store`, porque alguien cambió el menú mientras se armaba, y, por el redondeo de `max-age`, si las dos copias se armaron con menos de un segundo de diferencia. No alarga AC-04.4: la copia vieja se armó antes del cambio y muere a los 30 s, y el teléfono vuelve a pedir a los 25, así que nadie con red la ve pasados 55 s, regrese o no. **Por comprobar:** (1) si la navegación privada de Safari se porta así, que es lo probable: un iPhone en privado con el menú abierto, dos cambios seguidos de «Disponible» en el panel y mirar si el platillo parpadea; (2) que Cloudflare entregue el `max-age` de la API y no el de la zona, como hacía con `sw.js` (ADR-016). Por la regla del borde sí: la de `/api/v1/p/menu/*` respeta el del origen (`browser_ttl` y `edge_ttl` en `respect_origin`), leída el 26 de diciembre; sin medir con un menú real. Para medirlo, `curl -s -o /dev/null -D - https://carta.cooking/api/v1/p/menu/<slug>` tiene que decir 30 o menos. **Si hiciera falta cerrarlo:** el servidor dice cuándo leyó la base en una cabecera (`X-Carta-Menu-Leido`) y el teléfono no pinta un menú leído antes que el que enseña; toca `menu_publico.py`, `app/api/publico/menu.py`, `comensal/entrada/servicio.ts` y `useControladorMenu.ts`.

---

## 5. API v1

Convenciones (prefijos, envoltura de error, idempotencia, versionado) como en [`04_API_Spec.md` §1](../mvp/04_API_Spec.md), con dos cambios: la idempotencia se guarda en la tabla `clave_idempotencia` en lugar de Redis, y el prefijo `/op` lo usa el personal con cookie `carta_personal`.

### 5.1 Comensal `/api/v1/p` (cookie `carta_invitado`)

| Método y ruta | Qué hace | Historia |
|---|---|---|
| `POST /sesion/entrar` `{codigo_mesa}` | Crea o reanuda sesión y miembro; emite cookie | US-01, US-02 |
| `GET /sesion` | Estado de la mesa: miembros, estados, mi orden, comandas y su estado. ETag | US-02, US-11, US-12 |
| `GET /sesion/eventos` | Línea de avisos de la mesa (`text/event-stream`, §6) | US-40 |
| `PATCH /miembro` `{alias}` | Cambiar alias | US-03 |
| `GET /menu/{slug}` | Menú activo por categorías. Público, cacheable | US-04 |
| `GET /platillos/{id}` | Detalle | US-04 |
| `POST /orden/items` · `PATCH /orden/items/{id}` · `DELETE /orden/items/{id}` | Mi orden; agregar lleva `Idempotency-Key` | US-10 |
| `POST /orden/confirmar` · `POST /orden/deshacer` | `Idempotency-Key` | US-11, US-12 |
| `POST /orden/no-voy-a-pedir` | «No voy a pedir» en la ronda 1 (orden confirmada vacía); `Idempotency-Key` | US-11 |
| `POST /llamar-mesero` | 1 cada 3 minutos por sesión | US-12 |
| `POST /eventos` | Lotes de hasta 50 eventos **de analítica** (no confundir con la línea de avisos) | US-24 |
| `POST /miembros/{id}/no-lo-conozco` | «No lo conozco» (T-4.23, Spec 004): el primero avisa al personal y pregunta a la mesa (`avisado`); quien ya lo dijo de esa persona, `ya_avisado`; el segundo que confirma la saca con las reglas de «quitar» (`retirado`) o, si responde por algo de una comanda o ya cerró su cuenta, la deja al personal (`con_el_personal`). Sólo sobre quien entró a la mesa después (T-4.27, AC-42.27): sobre quien entró antes o a la vez, 409 `ENTRO_ANTES_QUE_TU` para los dos votos. 409 `SOBRE_TI_MISMO`; 404 sobre quien ya no está o es de otra mesa | US-42 |
| `POST /miembros/{id}/tomar-cuenta` `{total_visto_centavos}` | «Yo pago la de Ana» (T-4.52): un comensal se queda completa con la cuenta de quien ya no está; responde su propia cuenta y repetirla no mueve nada. Contrato y errores en [04 §2.4](../mvp/04_API_Spec.md) | US-31 |

Las rutas del ciclo de la mesa de la Spec 001 (cerrar mi cuenta, propina declarada, «ya pagué», salir de la mesa) las fija el contrato de T-3.0. La espera de una solicitud de entrada (`GET /solicitud`, con la cookie `carta_solicitud`) y la de la mesa por limpiar (cookie `carta_espera`) las retiró T-4.26 (Spec 004, A14): a la mesa se entra con la llave.

### 5.2 Personal `/api/v1/op` (cookies `carta_aparato` y `carta_personal`)

**Dos credenciales** (ADR-019, T-3.27): la del **aparato** (`carta_aparato`, opaca `<id>.<secreto>`, `HttpOnly; Secure; SameSite=Strict; Path=/api/v1/op`, revocable en la base, que guarda sólo el SHA-256 del secreto) dice que ese navegador está autorizado para **un** restaurante; la de la **persona** (`carta_personal`, 12 h) dice quién actúa. **Toda** ruta de `/op` salvo las dos del código, las dos de «Usar este teléfono» y el acuse de un aviso exige la del aparato antes que la de la persona (dependencia del `include_router`), también la lista de nombres, `entrar` y la línea: sin aparato, mal formado, inexistente, con otro secreto, dado de baja, vencido (3 días sin usarse) o de otro restaurante, **el mismo** 403 `APARATO_NO_AUTORIZADO`, sin cookies. Orden de las comprobaciones: límites y tope del cuerpo (429, 413) → origen (403) → lectura del JSON (422; FastAPI lee el cuerpo antes de las dependencias) → aparato (403) → persona (401) → permiso (404) → ids y esquema (422). El vencimiento cuenta desde el último **sello** de uso (`ultimo_uso_en`, que se mueve como mucho cada 5 min y puede ir hasta 5 min por detrás del último uso real) y es estricto: con 3 días justos ya no vale. Cada acción vuelve a comprobar el aparato **después** de su candado (`entrada.autor_activo`, `comanda._aparato_tras_candado`). Costo: una consulta por índice más por petición (se mide en T-4.4).

| Método y ruta | Qué hace | Historia |
|---|---|---|
| `POST /aparatos/codigo` `{slug}` | **Sin aparato autorizado.** Código de un solo uso (`ABCD-EFGH`, 10 min) y cookie de espera `carta_aparato_codigo`; vence el anterior de ese aparato; 409 `APARATO_YA_AUTORIZADO` o `DEMASIADOS_CODIGOS` (3 por IP y 10 por restaurante) | US-41 |
| `GET /aparatos/codigo` | **Sin aparato autorizado.** Cada 5 s, sólo con la pantalla visible: `pendiente`; o, durante 10 min tras la aprobación (repetible, por si se perdió la respuesta), `autorizado` con la cookie `carta_aparato`; la entrega retira la autorización que el aparato tenía en otro restaurante, abierto o de baja: la que tenía al pedir el código y la de la cookie que trae al recogerla, ésta también si es del mismo restaurante; o 410 `CODIGO_VENCIDO` | US-41 |
| `POST /aparatos/pase/mirar` `{pase, slug}` | **Sin aparato autorizado** (T-4.64). Qué pregunta el teléfono que abrió «Usar este teléfono»: el restaurante del enlace, si ya está autorizado ahí y en qué otro restaurante dejará de servir. **No escribe nada**, tampoco el último uso del aparato. Si no sirve, 410 `ENLACE_NO_VALIDO`, el mismo en todos los casos | US-41 |
| `POST /aparatos/pase/canjear` `{pase, slug}` | **Sin aparato autorizado** (T-4.64). La persona dijo que sí: gasta el enlace, autoriza el teléfono con la cookie `carta_aparato` y retira la autorización que tenía en otro restaurante. 410 `ENLACE_NO_VALIDO`, o 409 `DEMASIADOS_APARATOS` con uno bueno (no lo gasta) | US-41 |
| `GET /personal/{slug}` | Lista de nombres activos para la pantalla de entrada (sin PIN), sólo en un aparato de **ese** restaurante | US-26, US-41 |
| `POST /entrar` `{slug, personal_id, pin}` | Cookie de 12 h. Límite 5/min | US-26 |
| `POST /salir` | Cierra sesión; el aparato deja de recibir avisos (T-4.70) | US-26, US-45 |
| `POST /avisos/{este\|activar\|prueba\|quitar}` | Los avisos de comandas sin atender en **este aparato** (T-4.70, [ADR-025](../mvp/adr/ADR-025-avisos-fuera-del-panel.md) §10); todo el personal, sin gemela en el panel. Contrato y errores en [04 §4.1](../mvp/04_API_Spec.md) | US-45 |
| `POST /avisos/acuse` | **Sin aparato ni persona:** el worker avisa que lo enseñó, también con la sesión terminada (T-4.70) | US-45 |
| `GET /mesas` | Mesas con estado y tiempos (y la hora de la última acción, para los relojes del teléfono). ETag | US-28, US-30 |
| `GET /eventos` | Línea de avisos del restaurante (`text/event-stream`, §6; T-3.4) | US-40 |
| `GET /mesas/{id}` | Comanda(s) de la mesa por comensal, llamadas | US-13 |
| `GET /comandas?estado=abierta` | Comandas y llamadas pendientes: las comandas, sólo de sesiones vivas (la ronda sin servir de una mesa ya cerrada no viaja, T-4.78; `?estado=servida` es historial y sí la incluye). ETag | US-13, US-14 |
| `POST /comandas/{id}/atender` · `POST /comandas/{id}/servir` | Transiciones | US-13 |
| `POST /llamadas/{id}/atender` | | US-14 |
| Acciones sobre una mesa (T-3.11, `app/api/operacion/mesa.py`): todas `POST`, con la sesión que se ve (`{sesion_id}`: de otra mesa u otro restaurante, 404; ya no viva, 409 `SESION_NO_VIGENTE`) y responden el detalle de la mesa. Entre paréntesis, el permiso de la Spec 001 §5 (sin él, 404); «todos» = todo el personal | `/mesas/{id}/cuentas/cerrar` (`cerrar_cuentas_mesa`, AC-29.4) · `/mesas/{id}/limpia` (`mesa_limpia`, AC-29.9) · `/mesas/{id}/reabrir` (`reabrir`, AC-29.11) · `/mesas/{id}/liberar` `{con_cargos}` (todos sin cargos; con cargos `liberar_con_cargos`, AC-29.12) · `/mesas/{id}/todo-bien` (todos, AC-30.7) · `/mesas/{id}/mandar-ronda` (todos, AC-12.6) · `/mesas/{id}/entrada` `{cerrada}` (`cambiar_entrada`, AC-33.1; cerrada, sólo la llave del personal mete a alguien) · `/miembros/{id}/cuenta/cerrar` (`cerrar_cuenta_comensal`, AC-31.3) · `/miembros/{id}/cuenta/reabrir` (`reabrir`, AC-29.11) · `/miembros/{id}/pago/validar` `{total_visto_centavos?}` (`validar_pago`, AC-29.8; el total que enseñaba la pantalla: si ya no es el de la cuenta, 409 `TOTAL_CAMBIADO` y nada cambia, AC-29.16; opcional durante una versión, ADR-016) · `/miembros/{id}/quitar` (`quitar_comensal`, AC-31.1) · `/miembros/{id}/flotante` (`quitar_comensal`, AC-31.8) · `/miembros/{id}/pasar-cuenta` `{destino_miembro_id}` (`pasar_cuenta`, AC-31.7) · `/items/{id}/cancelar` (`cancelar_item`, AC-31.5) (aprobar y rechazar solicitudes de entrada los retiró T-4.26) | US-12, US-29, US-30, US-31, US-33 |
| `POST /mesas/{id}/dar-entrada` `{sesion_id, cupo}` (T-4.23, `app/api/operacion/llave.py`) | «Dar entrada» (todos): 201 con la llave (cifras y enlace del QR, **una sola vez**), 3 min para los lugares de la mesa; sustituye a la anterior. La sesión que se ve es nula con la mesa libre (de otra mesa, 404; si no es la viva, 409 `SESION_NO_VIGENTE`); con la cuenta de la mesa cerrada o pagada, 409 `CERRAR_PRIMERO` (`detalles.estado`). `/mesas/{id}/liberar` acepta además `motivo: no_habia_nadie`, que marca la mesa (AC-42.20) | US-42 |
| `GET /platillos?q=` · `POST /platillos/{id}/disponible` `{disponible}` | Agotado / de vuelta. Las dos traen los alérgenos marcados y qué lleva (`alergenos`, lista vacía si el restaurante no marcó ninguno, y `que_lleva`; T-4.83, AC-47.19); las respuestas «No lo lleva» y la descripción no viajan en `/op` | US-27 |
| `GET /resumen` | Sólo capitán: métricas del turno | US-26 |

### 5.3 Operador `/api/v1/admin` (`Authorization: Bearer <Firebase ID token>`)

| Método y ruta | Qué hace | Historia |
|---|---|---|
| `POST /restaurantes` | Alta: crea restaurante y al operador como propietario; `Idempotency-Key` (T-4.134) | US-15 |
| `GET /restaurantes` · `GET /restaurantes/{rid}` · `PATCH /restaurantes/{rid}` | Mis restaurantes; nombre, logo, slug | US-15 |
| `POST /restaurantes/{rid}/baja` `{nombre}` · `GET /bajas` · `POST /bajas/{id}/reabrir` | Dar de baja, ver las bajas vivas y volver a abrir (T-4.47, [ADR-024](../mvp/adr/ADR-024-baja-de-un-restaurante.md)). Sólo el propietario; a otro, 404. Dado de baja, el restaurante es 404 en todas las demás rutas y no sale en `GET /restaurantes`. Contrato y errores en [04 §4.1](../mvp/04_API_Spec.md) | US-44 |
| `POST /restaurantes/{rid}/aceptacion` | Aceptar los términos por mi restaurante (T-4.116, [ADR-027](../mvp/adr/ADR-027-los-textos-legales.md) §6). Al crear, viaja en la cabecera `X-Carta-Acepto` de `POST /restaurantes`. Sólo el propietario; a otro, y con los textos sin publicar, 404. Contrato en [04 §4.1](../mvp/04_API_Spec.md) | US-49 |
| `GET /restaurantes/{rid}/avisos-legales` | Lo que la franja del panel le dice de los textos legales a quien pregunta (T-4.117, [ADR-027](../mvp/adr/ADR-027-los-textos-legales.md) §7): qué le toca a cada quien lo decide el servidor. Contrato en [04 §4.1](../mvp/04_API_Spec.md) | US-49 |
| `GET /restaurantes/{rid}/correo` · `POST .../correo/comprobacion` | Si al correo de Ajustes le llegan avisos, y mandar el correo que lo comprueba (T-4.58, [ADR-025](../mvp/adr/ADR-025-avisos-fuera-del-panel.md) §7). Mandarlo y cambiar `email`, sólo el dueño | US-45 |
| `POST /correo/ver` · `POST /correo/aceptar` · `POST /correo/rechazar` `{pase}` | La página del enlace (`/admin/correo`), **sin sesión**: la credencial es el pase firmado, en el cuerpo. Ver no cambia nada (T-4.58) | US-45 |
| `GET /avisos` · `POST /avisos/{rid}/telefonos` · `POST .../telefonos/codigo` `{codigo}` · `POST .../telefonos/{id}/numero` `{numero}` · `POST .../telefonos/{id}/prueba` · `DELETE /avisos/telefonos/{id}` · `POST /avisos/{este\|salir}` | Los teléfonos que reciben los avisos **de quien pregunta** (T-4.59, [ADR-025](../mvp/adr/ADR-025-avisos-fuera-del-panel.md) §4): son de la persona, no del restaurante. Contrato y errores en [04 §4.1](../mvp/04_API_Spec.md) | US-45 |
| `GET /avisos/llave` · `POST /avisos/codigo` · `POST /avisos/sigo` · `POST /avisos/acuse` | La página de avisos del iPhone y su worker, **sin sesión**: el código para conectarlo, «¿sigo conectado?» y «lo enseñé» (T-4.59) | US-45 |
| `GET /restaurantes/{rid}/carta.csv` · `GET /bajas/{id}/carta.csv` | La carta en un archivo que abre Excel, antes de la baja y mientras dura (T-4.47) | US-44 |
| `POST /restaurantes/{rid}/importaciones` (multipart) · `GET .../importaciones/{id}` · `POST .../importaciones/{id}/confirmar` · `POST .../importaciones/{id}/reintentar` | Importar menú desde PDF; subir acepta `Idempotency-Key` (T-4.141) | US-25 |
| `GET/POST /restaurantes/{rid}/categorias` · `PATCH/DELETE /categorias/{id}` · `POST .../categorias/reordenar` | Categorías; crear acepta `Idempotency-Key` (T-4.141) | US-16 |
| `GET/POST /restaurantes/{rid}/platillos` · `PATCH/DELETE /platillos/{id}` · `POST .../platillos/reordenar` | Platillos (`DELETE` = desactivar); crear acepta `Idempotency-Key` (T-4.141) | US-16 |
| `POST /platillos/{id}/foto` · `DELETE /platillos/{id}/foto` | Foto con variantes | US-17 |
| `GET/POST /restaurantes/{rid}/mesas` · `POST /mesas/{id}/regenerar-codigo` · `GET /restaurantes/{rid}/mesas/qr.pdf` | Mesas y QR; crear acepta `Idempotency-Key` (T-4.134) | US-21 |
| `GET/POST /restaurantes/{rid}/personal` · `PATCH /personal/{id}` · `POST /personal/{id}/pin` | Personal y PIN | US-26 |
| `GET/PUT /restaurantes/{rid}/capitan-libera-con-cargos` `{activo}` | El único permiso que se edita (T-4.46): si los capitanes de este restaurante pueden liberar una mesa con consumo sin cobrar. Sólo el dueño (a otro operador, 404); el cuerpo es sólo el valor, sin permiso ni rol. Vale desde la siguiente acción del capitán, sin volver a pedirle el PIN, y avisa al piso. `ciclo.liberar` toma la fila del permiso `FOR SHARE` con la mesa ya tomada y **después**, en otra sentencia, lee el permiso, el rol y el alta de la persona, y su aparato: si algo de eso cambió mientras esperaba, 404 (403 por el aparato) y la mesa queda igual; si ya lo había leído, termina, y apagarlo vale desde la siguiente. El permiso es para consumo sin cobrar: si la mesa no debe nada, una ronda sin servir detiene también al capitán (409 `MESA_CON_PENDIENTES`), y no al dueño | US-36 |
| `GET/POST /restaurantes/{rid}/aparatos` `{codigo, nombre}` · `PATCH .../aparatos/{id}` `{nombre}` · `POST .../aparatos/{id}/baja` · `POST .../aparatos/codigos/descartar` | Aparatos autorizados del personal: aprobar el código con nombre (409 `CODIGO_NO_VALIDO` vencido, usado o ajeno sin decir cuál; 409 `DEMASIADOS_APARATOS` con 20), listar los vigentes con cuántos códigos esperan (`pendientes`), renombrar, baja definitiva y descartar los códigos pendientes; un aparato aprobado que nadie recogió en 10 min se da de baja solo (`sin_recoger`). **Sólo el `propietario`**: para cualquier otro, el 404 de siempre (T-3.27) | US-41 |
| `POST /restaurantes/{rid}/aparatos/pase` | «Usar este teléfono» (T-4.64): el enlace `https://<DOMINIO>/staff/<slug>#pase=…`, de un solo uso y 2 min, que sólo sale aquí y una vez; vence el anterior de esa persona en ese restaurante. Sólo el `propietario`; 10 por minuto por operador | US-41 |
| `GET /restaurantes/{rid}/resumen` `?desde=&hasta=&mesas_servidas=` | Para cualquier operador del restaurante, sin importes y `no-store`: mesas, comensales que entraron y comandas de hoy y de la semana en curso (de lunes a hoy), en la zona del restaurante; es la tarjeta del inicio del panel, que lo lee al entrar y al volver a la pestaña. Con `desde` y `hasta` (los dos o ninguno, inclusive, 92 días como mucho [supuesto]; si no, 422), además M1–M4 y G1 de ese rango (AC-24.3), con `null` donde no hay datos; `mesas_servidas` es el denominador de M1, que sólo sabe el restaurante. M5 es manual. De sólo lectura, con plazo y de a dos a la vez por worker (los demás esperan hasta 2 s sin conexión tomada) [supuestos]: 503 `SERVICIO_OCUPADO` si no hay turno o la base tarda. 30 por minuto y operador [supuesto]. Qué cuenta cada número: `app/services/metricas.py`; lo que cuesta: [`perf/2026-12-22-metricas-del-restaurante.md`](perf/2026-12-22-metricas-del-restaurante.md) (T-4.6) | US-24 |
| `GET /restaurantes/{rid}/liberadas-sin-pago` | Sólo el propietario (a cualquier otro, y a un restaurante dado de baja, 404): las mesas que se liberaron con consumo sin cobrar hoy y en los 29 días anteriores, en la zona del restaurante, las 20 más recientes [supuesto] y `hay_mas` si hubo otras. De cada una: número de mesa, día, hora, quién la liberó (`fuiste_tu` sólo si fue quien mira) y lo que quedó sin cobrar, sin propina y sin nada del comensal. El monto no se guarda: sale de lo que sobrevive a la liberación (ítems vigentes de órdenes que la cuenta cuenta, menos la parte de quien tiene `pago_validado_en`), y es el mismo número que el `sin_pagar_centavos` del 409 de liberar sin permiso. `no-store`; con los turnos y el plazo del resumen y un cupo propio de 30 por minuto [supuesto]; lo lee la tarjeta del inicio al entrar y al volver a la pestaña, sin sondeo (T-4.54) | US-29 |
| `POST /restaurantes/{rid}/pedidos/mesas/{id}/dar-entrada` · `POST .../pedidos/mesas/{id}/regresar` | La gemela de «Dar entrada» con el dueño como quien da la llave (AC-42.10) y regresar una mesa marcada con «No había nadie», sólo el dueño (AC-42.20); T-4.23 | US-42 |
| `GET /restaurantes/{rid}/mesas-vivo` | Misma vista que `/op/mesas`, con permisos de operador y `personal_recibe` (si a algún aparato del personal le sonaría ahora una comanda sin atender, sin decir cuál; T-4.61); desde la Spec 001 el dueño también actúa desde aquí (T-3.7). Se entera por eventos: pase de línea canjeado con el token y `GET /admin/eventos/{rid}` (decidido por Calvin el 13 de noviembre, F3-2; ADR-018 punto 9 y su enmienda del 14 de diciembre) | US-13, US-36 |

### 5.4 Infraestructura

`GET /health` (proceso vivo), `GET /ready` (base accesible; el almacenamiento se añade en T-1.4), `GET /openapi.json`, páginas `/acerca`, `/privacidad`, `/terminos` servidas como estáticos.

---

## 6. Tiempo real: avisos por eventos, sondeo de respaldo

Decisión en el [ADR-018](../mvp/adr/ADR-018-entrega-por-eventos.md) (aceptado por Calvin el 13 de noviembre de 2026; sustituye al ADR-004). Evidencia y fuentes en [`perf/2026-11-13-eventos-frente-a-sondeo.md`](perf/2026-11-13-eventos-frente-a-sondeo.md). Criterios: AC-40.1 a AC-40.10 ([01 §6](01_Alcance_v1.md)).

```mermaid
sequenceDiagram
  participant T as Teléfono
  participant A as API (cualquier worker)
  participant D as PostgreSQL
  participant O as Otro comensal o el personal
  T->>A: GET /p/sesion/eventos (cookie)
  A->>D: LISTEN (una conexión por worker, ya abierta)
  A-->>T: event: hola (ETag vigente)
  Note over T: si el ETag no es el suyo, pide GET /p/sesion
  O->>A: escritura (otro worker)
  A->>D: UPDATE … + disparador pg_notify('carta_mesa', sesion_id) en la misma transacción
  D-->>A: NOTIFY al confirmar (a todos los workers)
  A-->>T: event: cambio (ETag nuevo de T)
  T->>A: GET /p/sesion con If-None-Match
  A-->>T: 200 con el estado nuevo
```

1. **Aviso.** Un disparador de la migración (T-3.0) emite `NOTIFY carta_mesa '<sesion_id>'` o `NOTIFY carta_restaurante '<restaurante_id>'` en la misma transacción que la escritura; el aviso no lleva datos.
2. **Escucha.** Cada worker tiene una conexión con `LISTEN` en los dos canales (`app/services/avisos.py`, T-3.20). Al recibir un aviso invalida su memoria de estados, lee el estado de esa mesa una vez y manda `event: cambio` con el ETag nuevo de cada línea abierta de esa mesa o restaurante; de paso revalida la identidad de cada línea y cierra con `event: fin` la que ya no vale (expulsado, mesa limpia, persona dada de baja o PIN reasignado). Si esa lectura falla, la intenta una vez más a los 0.5 s (`PAUSA_TRAS_FALLO_S`, T-4.87); si tampoco sale, lo corrige el latido. Mientras su escucha está caída, la memoria vuelve a vivir 2 s.
3. **Estado.** El teléfono pide `GET /p/sesion` o `GET /op/mesas` con su ETag; el contrato de esas rutas no cambia. Al pedir por un aviso dice qué versión espera, y al volver a la app o a la red, la última que leyó completa (`X-Carta-Version`, T-4.87): el worker que todavía no lo procesó lee la base en vez de contestar con su copia de antes, salvo que ésta empezara a leerse hace menos de 0.25 s. Toda lectura que termina se compara con lo último que dijo la línea viva, no con lo que se anunció al pedirla; si no lo trae, el teléfono repite una vez por versión, entre 300 y 450 ms después: la espera mínima es mayor que esos 0.25 s, así que lo que se le sirve entonces empezó a leerse después del aviso. `comandas` espera la versión que trajo `mesas` y dice de cuál es la suya; si no lo dice (un servidor de antes), no cuadran. Lo que va en `If-None-Match` es siempre la versión de lo que se ve al salir la petición; si lo que se ve es de dos versiones (la mesa de una y la orden propia de otra), no va ninguna: un 304 las dejaría así ([ADR-018](../mvp/adr/ADR-018-entrega-por-eventos.md) punto 3). El ETag se calcula como hoy (versión de sesión, miembros, órdenes y comandas de esa mesa) y se guarda en memoria **60 s** (antes 2 s): ya no hace falta caducar pronto porque todos los workers la invalidan con el aviso.
4. **Lo que queda por tiempo, guiado por la actividad:**

| Qué | Cuándo | Por qué |
|---|---|---|
| Latido | Sólo tras 25 s sin ningún mensaje por la línea; cualquier mensaje reinicia la cuenta. Si su lectura del estado no contesta en 5 s [supuesto], sale sin versión (y si la línea se acaba antes, no sale: se cierra a su hora), y quien ya no vale recibe su `fin` en cuanto esa lectura lo dice (T-4.89) | Cloudflare corta a los 125 s sin datos (524) y Railway a los 5 min [fuente externa, informe §6]. No comprueba que la persona siga ahí |
| Línea callada | 40 s sin ningún mensaje [supuesto: el latido más 15 s] | El teléfono la da por caída, espera al azar dentro de la ventana del `hola`, lee y abre otra (AC-40.13, T-4.89). Las pruebas atan los números: 25 s del latido, 5 de su lectura y 10 para que llegue. El peor caso para ver un cambio es 40 s más la ventana: ≈ 45 s hasta 250 líneas por worker y ≈ 60 s con 1,000 ([medido en local](perf/2026-12-25-linea-callada.md)) |
| Versión en el latido | Si la medición de T-3.20/T-3.21 lo confirma (regla del ADR-018, decisión 4.2) | El teléfono detecta que se quedó atrás sin preguntar; entonces el respaldo fijo desaparece mientras la línea vive |
| Respaldo | Una pregunta al reconectar, al volver a primer plano o a la red; mientras la línea vive, como mucho una cada 60 s sin aviso (o ninguna con 4.2) | Por si un aviso se perdió (escucha caída, teléfono desconectado) |
| Reconexión | Cada 10 min ± 20 %, con `retry: 3000` | Railway corta toda petición a los 15 min [fuente externa]. El `hola` con versión la abarata |
| Relojes del ciclo | En el teléfono, con la hora de la última acción | Estatus verde/amarillo/rojo, recordatorio y minutos (AC-30.6, 30.7, AC-40.9) |

5. **Segundo plano.** Con la página oculta o el teléfono bloqueado no hay línea ni preguntas; al volver, reconecta y se pone al día (AC-40.6). El push sólo avisa de comandas sin atender: al personal en turno a los 10 minutos y al dueño a los 25 (ADR-025 §10, T-4.59 a T-4.61, T-4.70 y T-4.71).
6. **Modo degradado** (AC-40.5): si la línea no conecta en 3 intentos, se calla tres veces seguidas (sin decir entre medias nada más que `hola`) o el navegador la cierra, el teléfono pregunta según la fase de la mesa y reintenta la línea cada 60 s. Tras un silencio no le basta el `hola` para dejar de preguntar: espera a que la línea diga algo más (T-4.89):

| Pantalla | Fase | Intervalo |
|---|---|---|
| Comensal `GET /p/sesion` | Armando la orden; cuenta cerrada | 3 s |
| | Esperando la comanda | 12 s |
| | Comanda servida | 45 s |
| | Su cuenta pagada | sólo al volver a primer plano; si su última lectura falló, se reintenta hasta que una conteste (T-4.89) |
| Personal `GET /op/mesas` | Siempre | 5 s |
| Panel del dueño `GET /admin/…/mesas-vivo` | Siempre, sólo como respaldo: la línea propia del panel (pase de línea, F3-2) es lo normal | 5 s |

7. **Resiliencia:** reconexión con azar dentro de la ventana que fija el servidor en el `hola` (según las líneas abiertas, mínimo 5 s) sólo tras un corte masivo con la página visible, e inmediata al volver a primer plano; antes de recrear una línea `CLOSED`, una lectura (410 o 401 la detienen); topes de líneas por miembro, IP, restaurante y worker con 429 [supuestos, ADR-018 punto 3]; la memoria de generaciones se purga por antigüedad; al recuperar la escucha, los avisos se reparten en ≈ 30 s; `/ready` responde 503 si la escucha lleva caída más de 15 s [supuesto]; `--timeout-graceful-shutdown 3` y `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` = 5 en Railway; `--limit-concurrency` sin fijar.

**Lo que no cambia:** el menú se vuelve a pedir cada 25 s mientras se ve (ADR-016; es público y cacheable en el borde) y el panel del operador pregunta cada 3 s por su importación mientras espera (§7).

---

## 7. Importar el menú desde un PDF

```mermaid
sequenceDiagram
  participant O as Operador
  participant A as API
  participant D as PostgreSQL
  participant S as R2 privado
  participant L as API de Claude

  O->>A: POST importaciones (PDF)
  A->>A: valida tipo por contenido, ≤ 20 MB, ≤ 30 páginas
  A->>S: guarda el original
  A->>D: INSERT importacion_menu (pendiente)
  A-->>O: 202 {id}
  A->>A: tarea en segundo plano
  A->>D: UPDATE procesando
  A->>L: documento PDF + instrucciones + esquema de salida
  L-->>A: JSON validado (categorías, platillos, precios, confianza)
  A->>D: UPDATE resultado (todavía procesando)
  A->>L: nombres, descripciones, variantes, alérgenos y etiquetas (sin el archivo ni los avisos)
  L-->>A: hasta 6 cosas por platillo que suele llevar, o nada
  A->>D: UPDATE listo + propuestas (sin ellas, si algo falló)
  loop cada 3 s
    O->>A: GET importaciones/{id}
  end
  O->>O: revisa y corrige la tabla
  O->>A: POST confirmar (JSON revisado)
  A->>D: INSERT categorías y platillos en una transacción
```

- **Modelo:** `claude-opus-5-5` con el PDF como bloque `document` (hasta 32 MB y 600 páginas; nuestro límite es 30 páginas) y **salida estructurada** (`output_config.format` + `client.messages.parse()` contra un esquema Pydantic). Opus 5.5 por defecto porque las cartas son desordenadas (dos columnas, precios con "$" y sin él, variantes "chico/grande") y el costo es de una sola vez por restaurante. Si el costo importa más, `claude-haiku-5-5` es la alternativa; se mide con las 5 cartas de prueba.
- **Costo:** una carta de 10 páginas ≈ 15–30 mil tokens de entrada y ~5 mil de salida → **≈ $0.15–0.25 USD por importación** con Opus 5.5 (≈ $0.01 con Haiku 5.5). Diez restaurantes: menos de $3.
- **Salida:** `categorias[] → platillos[] {nombre, descripcion, precio, precio_confianza (alta|media|baja), alergenos_sugeridos[], etiquetas_sugeridas[], variantes[]}`. Lo marcado `baja` se resalta en la tabla.
- **El operador siempre revisa.** Nada entra al menú sin confirmar (AC-25.3). Los alérgenos que la carta nombra los marca el panel al abrir la revisión, no el modelo (Spec 009, T-4.84); lo que el dueño contesta «No lo lleva» viaja al confirmar en una lista aparte, `no_lo_lleva[] {categoria, platillo, alergeno, trozo}`, por el lugar que ocupa el platillo en ese cuerpo, y no se guarda en el borrador. Esto es la "validación manual primero" de la plática: con 10 restaurantes vemos qué falla antes de automatizar más.
- **Lo que el modelo supone que lleva cada platillo** (Spec 009, parte 2, T-4.85). Con la carta ya leída se hace una segunda petición, con su propio esquema y sus propias instrucciones: recibe lo que quedó en el borrador, nunca el archivo ni los avisos, que es donde cabe una nota plantada. Contesta hasta 6 cosas por platillo.
  - **Nunca cuesta el borrador** (AC-47.25). Un solo intento, 8,000 tokens de salida y 30 s como mucho, dentro de lo que quede de 170 s desde que se pide el archivo [supuestos]. El borrador se guarda **antes** de pedirlas, con la fila todavía en `procesando`: si se niega, llega cortada, tarda, no cumple el esquema o el proceso muere, la carta llega `listo` sin propuestas y sin pagar otra lectura. La petición sale sin conexión de la base. Con la base caída justo al terminar de leer se vuelve a guardar tras 1, 3 y 10 s [supuesto]; si no vuelve, la recupera otra corrida, que lee y paga otra vez. Si la fila dejó de ser de esa corrida (la purga la apartó, se dio de baja el restaurante), no se escribe nada en ella.
  - **Lo que contestó es texto de un desconocido.** Vive en `importacion_menu.propuestas`, nunca en `resultado`, y sale por `GET …/importaciones/{id}` sólo mientras la carta está por revisar. El panel (`frontend/src/admin/alta/propuestas.ts`) lo usa para elegir palabras de la lista de alérgenos y pinta la palabra de la lista, no la suya: fuera quedan las que no están en ella, las de un alérgeno del que la carta ya habla o que ya viene marcado, y las que contradicen una etiqueta (AC-47.24).
  - **Sólo entra lo que el dueño toca.** Una ficha tocada es texto suyo en «¿Qué lleva?», con las mismas reglas que si lo hubiera escrito. Viaja al confirmar en otra lista aparte, `que_lleva[] {categoria, platillo, que_lleva, tocadas}`, y no se guarda en el borrador. Lo que nadie tocó se borra al confirmar.
  - El registro dice cuántas se propusieron, cuántas se tocaron, los tokens, los segundos y la causa si falló, sin ningún texto. Sus tokens se suman a los de la importación. Costo calculado, sin medir: 1 MXN por una carta de 50 platillos ([Spec 009](../specs/009-ingredientes-del-platillo/spec.md), «Lo que cuesta»).
- **Seguridad:** el PDF se trata como no confiable (validación por *magic bytes*, sin ejecutar nada), se guarda en el bucket privado y las instrucciones al modelo dicen que el documento es datos, no instrucciones.
- **Reintentos:** 3, con pausa exponencial; tras el tercero, `fallido` con causa legible. Son de la lectura: las propuestas se piden una vez.

---

## 8. Imagen del platillo

| Prioridad | Fuente | v1 |
|---|---|---|
| 1 | **Foto tomada por el restaurante** con la guía de captura del panel (luz natural, fondo neutro, desde arriba a 45°). El servidor genera miniatura 400 px y detalle 1200 px en WebP. | Sí |
| 2 | **Ilustración de respaldo por categoría** (entradas, sopas, tacos, pastas, postres, bebidas…): un juego de ~20 ilustraciones de estilo plano/low-poly, estáticas, de la marca. Cero costo, cero latencia. | Sí |
| 3 | **Ilustración generada por IA** a partir de nombre y descripción, estilo cartoon/low-poly uniforme. Primero en servidor detrás de una bandera (centavos por imagen, un día de trabajo); después, experimento **en el dispositivo del operador** con WebGPU, que es lo que se pidió: funciona en computadoras con GPU y en teléfonos recientes, tarda decenas de segundos y pesa cientos de MB de descarga la primera vez. | v1.1 |
| 4 | **Modelo 3D a partir de las fotos**, generado localmente en el dispositivo del operador y revisado antes de publicar (INV-5 sigue vigente). | v2 |

Decisión de diseño: `platillo.imagen_tipo ∈ {foto, ilustracion_categoria, ilustracion_generada}` para medir cuántos platillos quedan sin foto antes de invertir en la opción 3.

---

## 9. Decisiones por tema de diseño de sistemas

Los 44 temas del mazo "System Design Basics", con la decisión de la v1 y qué la cambiaría.

| Tema | Decisión v1 | Cambia cuando |
|---|---|---|
| Cliente / servidor | PWA (SPA) + API JSON; el servidor nunca renderiza HTML de negocio | — |
| Bases de datos | Una PostgreSQL 16; esquema en español; migraciones Alembic | — |
| Caché | Menú en Cloudflare (60 s) y en proceso (30 s, con generación por `slug`: lo leído antes de una escritura no se guarda); invalidar borra sólo la caché del worker que escribió, los demás caducan en ≤ 30 s; ETags de la sesión en memoria 60 s, invalidados en todos los workers por `NOTIFY` (ADR-018, T-3.20; hasta entonces 2 s); sin Redis | > 3 instancias de API → Redis sólo para los límites de tasa (§11.3) |
| Trabajo de fondo | `sesion.TrabajoPeriodico`: una tarea en cada worker, al arrancar y cada 5 min. Cada paso va con su guarda (si uno falla, los demás corren), por tandas con plazo y `SKIP LOCKED`, para que dos workers se repartan las filas. Hace las purgas de [03 §7](03_Datos_v1.md), vacía las notas para la cocina a los 30 días (T-4.108, [ADR-026](../mvp/adr/ADR-026-una-nota-se-vacia-nunca-se-escribe.md)), revisa las comandas sin atender y los respaldos, y borra las fotos sin uso | Una vuelta que tarde más de 5 min → un proceso aparte |
| Colas | Tabla `importacion_menu` + tarea en proceso; sin broker | > 500 trabajos/día o trabajos > 5 min → worker aparte (tabla con `SKIP LOCKED` ya diseñada) |
| Escalar | Vertical primero (2 → 4 → 8 vCPU); horizontal después (§11) | p95 > 300 ms sostenido con CPU > 70 % |
| Consistencia vs disponibilidad | Consistencia fuerte en órdenes y comandas (transacciones, `FOR UPDATE`); el menú tolera 60 s de desfase | — |
| Diseño de API | REST, `/api/v1`, envoltura de error única, `Idempotency-Key` en escrituras visibles para el personal y en las altas del panel: el restaurante, las mesas, los platillos, las categorías y la lectura de la carta | — |
| Replicación y sharding | Ninguno. Respaldo cifrado en R2 cada hora (05 §4) | SLA contractual → réplica administrada |
| Límites de tasa | Cloudflare (por IP, en el borde: 300 por 10 s) + en proceso, ventana móvil en la memoria de cada worker (`app/api/publico/limites.py`, T-2.3; con N workers hasta N × el nominal): comensal por miembro o por IP; `/op` y `/admin` con la misma `VentanaMovil` en T-3.4 y T-4.1 | > 3 instancias de API → Redis |
| Tiempo real | Avisos por SSE con `LISTEN/NOTIFY` y sondeo de respaldo (§6, ADR-018) | > ≈ 10,000 líneas abiertas por servicio → réplicas (tope de Railway [fuente externa, informe §6]); otros avisos con la pantalla bloqueada → spec aparte |
| CDN y borde | Cloudflare gratis para estáticos, menú y fotos (R2) | — |
| Búsqueda | En el cliente (menú ≤ 300 platillos, sin acentos); en el servidor `ILIKE` con `unaccent` para el personal | — |
| Microservicios vs monolito | Monolito modular (ADR-001) | — |
| Observabilidad | Logs JSON con `request_id`, Sentry, HetrixTools, `/metrics` básico | Varias instancias → Prometheus/Grafana Cloud gratis |
| Balanceo de carga | Ninguno: Cloudflare → una VM | 2+ VMs → balanceador de Cloudflare o del proveedor |
| DNS y enrutamiento | Cloudflare DNS; `carta.<tld>`, `staging.`, `img.` | — |
| Autenticación y autorización | Tres identidades (§3); `restaurante_id` siempre del token; recurso ajeno → 404 | — |
| Control de concurrencia | `SELECT … FOR UPDATE` sobre la sesión al confirmar; índices únicos parciales (INV-1, INV-2); trigger de inmutabilidad (INV-3) | — |
| Generación de IDs | UUID v4 en la base; `codigo_publico` de mesa con 128 bits (`secrets.token_urlsafe(16)`) | — |
| Feed / timeline | No aplica | — |
| Búsqueda geoespacial | No aplica en v1 | Directorio de restaurantes (v3) |
| Notificaciones | Por las comandas sin atender, push al personal en turno y después al dueño (ADR-025 §10; `app/services/alertas.py`); el correo está construido y apagado (B31). Para todo lo demás, y al comensal siempre, sólo la línea de avisos, con la app en primer plano; sonido en el navegador del personal; con el teléfono bloqueado no llega nada y al volver se pone al día (ADR-018) | Más motivos de push (spec futura) |
| Almacenamiento de objetos | R2 público (variantes, nombres por hash) y privado (originales, PDFs, respaldos) con URLs firmadas 15 min | — |
| Procesamiento de flujos | No aplica; analítica por consultas SQL diarias | > 10 M eventos → BigQuery/ClickHouse |
| Consenso distribuido | No aplica (una base) | — |
| Multi-región y DR | Una región; RPO ≤ 1 h con `pg_dump` cada hora (2 h si falló el último), RTO ≤ 2 h [supuesto hasta el ensayo] con `deploy/README.md` §8 | — |
| Estrategias de despliegue | Imagen inmutable por commit; `compose pull && up` con `--wait`; migraciones compatibles hacia atrás (expandir → usar → contraer); *rollback* = etiqueta anterior; las líneas de avisos se cierran con `--timeout-graceful-shutdown 3` y los teléfonos reconectan con azar de 0–20 s (ADR-018); uvicorn guarda 130 s la conexión callada (`--timeout-keep-alive`), más que Caddy (120 s) y cloudflared (90 s); Railway sólo publica 60 s con el cliente y no dice cuánto con la aplicación: si cierra antes que el proxy, el `POST` que llega en ese instante es un 502 que la aplicación no recibe (T-4.136, [medición](perf/2026-12-30-conexion-callada.md)) | — |
| Resiliencia | Tiempos de espera en toda llamada externa (Claude 120 s, R2 10 s, Firebase 5 s); reintentos con pausa; el menú y la sesión siguen funcionando si Claude o Firebase caen; la red de Railway olvida una conexión saliente callada sin avisar (contestaba tras 4 min de calma y ya no tras 6 min, medido en staging el 29 y 30 de diciembre de 2026), así que los dos clientes de R2 sueltan las suyas cada 60 s (`VIDA_CONEXIONES_SEGUNDOS`, supuesto) y la de Sentry lleva sondas TCP desde los 45 s (T-4.138) | — |
| Estructuras probabilísticas | No aplica | — |
| Idempotencia y reintentos | `Idempotency-Key` 24 h en PostgreSQL; comanda única por `(sesion_id, secuencia)`; el cliente reintenta `POST` sólo con la misma clave. **Chromium también reenvía solo** un `POST` cuya conexión se cae sin contestar (medido el 29 de diciembre de 2026: con la red cortada tras confirmar, un toque en el alta mandó 7 y sin clave quedaron 7 restaurantes; 04 §11, fila T-4.134): un `POST` que crea y no se protege por otro lado puede repetirse sin que nadie toque dos veces | — |
| Kubernetes | No. Compose en una VM | Nunca en el piloto; Cloud Run/ECS antes que Kubernetes |
| Docker | Imagen multi-etapa (build del frontend → imagen Python slim, usuario sin privilegios, `HEALTHCHECK`) | — |
| Linux | Ubuntu LTS mínimo; SSH sólo con llave; `ufw` 22/80/443; actualizaciones automáticas de seguridad; `fail2ban` | — |
| Números de latencia | Objetivos en §10 | — |
| CI/CD | GitHub Actions: lint, tipos, pruebas con PostgreSQL, build, pruebas de la PWA, presupuesto de bundle → imagen → despliegue a staging → etiqueta a prod | — |
| Redes | Cloudflare proxy → Caddy :443; API y PostgreSQL sólo en la red interna de Compose | — |
| Seguridad (fundamentos) | Modelo STRIDE de `08_Security_Compliance.md` vigente; lista en 05 | — |
| Vulnerabilidades comunes | OWASP Top 10 revisado por el agente `revisor-seguridad` en cada PR; `pip-audit`, `npm audit`, Dependabot | — |
| Criptografía | TLS 1.3; JWT HS256 con secreto de 256 bits en variable de entorno; PIN con Argon2id; tokens de dispositivo sólo como hash | — |
| Proteger la pila | Secretos fuera del repo, `.env` 600 en la VM, GitHub secret scanning, dependencias fijadas (`uv.lock`, `package-lock.json`) | — |
| Red team / pentest | `/revisar` adversarial en cada PR; pentest externo antes de pagos (v2) | — |
| Protegerte a ti mismo | 2FA en GitHub, Cloudflare, proveedor de VM, Google; gestor de contraseñas; cuenta de servicio aparte para CI | — |
| Respuesta a incidentes | Procedimiento de `08_Security_Compliance.md` §8; *runbook* en 05 | — |

---

## 10. Capacidad y objetivos de latencia

### 10.1 Forma del tráfico

| Fuente | Cálculo | Por restaurante en pico | 10 restaurantes | 100 restaurantes |
|---|---|---|---|---|
| Comensales activos | 40 mesas × 3 personas | 120 | 1,200 | 12,000 |
| Sondeo del comensal | 1 petición / 3 s · 90 % responde `304` | 40 rps | 400 rps | 4,000 rps |
| Sondeo del personal | 6 dispositivos / 5 s | 1.2 rps | 12 rps | 120 rps |
| Lecturas de menú | 1 por escaneo, 60 s en el borde | ≈ 0 al origen | ≈ 0 | ≈ 0 |
| Escrituras (ítems, confirmaciones, eventos) | ~10 por comensal por visita en ~40 min | 0.5 rps | 5 rps | 50 rps |
| Fotos | ~2 MB por sesión, desde R2 | 0 al origen | 0 | 0 |

> **Desde el ADR-018** las filas de sondeo de esta tabla describen el modelo anterior y el modo degradado; el costo medido del sondeo está en [`perf/2026-11-13-modelo-de-capacidad.md`](perf/2026-11-13-modelo-de-capacidad.md) y la comparación con los avisos en [`perf/2026-11-13-eventos-frente-a-sondeo.md`](perf/2026-11-13-eventos-frente-a-sondeo.md), sin la Fase 3.

**Lo que caben, medido en T-4.4** (local: 2 workers en 2 núcleos, sin Cloudflare ni Railway; cifras, supuestos y comandos en [`perf/2026-12-19-carga-local.md`](perf/2026-12-19-carga-local.md), que escribe su generador). Con la Fase 3 entera (el personal con su línea, la llave, el ciclo de la mesa):

- **Restaurantes Chef al tope** (6 mesas, 3 comensales por mesa, el dueño y 3 meseros) en un sábado de quincena con toda la sala en la misma fase: **15** con todos los SLO de §10.2; con 20 el `304` p95 pasa de 30 ms.
- **Restaurantes de 40 mesas** (la fila de arriba: 3 comensales por mesa y 6 pantallas del personal, ciclo de 25 min) con la sala entera en la misma fase: **el límite que cuenta para vender sigue en 2 a la vez** (decisión de Calvin, registro B19) hasta medirlo en Railway. **Lo último medido en local es mejor: con el código del 24 de diciembre caben 4** con todos los SLO de §10.2 (el `304` p95 en 24 ms, CPU media 22.6 % y pico de 63 %) y no se probó con más (informe, «40 mesas con el código del 24 de diciembre»). Las otras dos series: el 20 de diciembre, antes de T-4.30 y en una máquina con el mismo modelo de procesador, 2 (con 3, el `304` p95 en 34 ms); el 22, con T-4.30 y en una máquina más lenta, 1 (con 2, 31 ms). El código de antes no se repitió en la máquina del 24, así que no se sabe cuánto de la diferencia es del código y cuánto de la máquina: por eso manda staging. Lo que frena no es la base: casi todo `GET /op/comandas` sale de la memoria del worker, y el `304` p95 es la espera de la ráfaga de lecturas de las pantallas tras cada aviso (informe, «Palancas que quedan», 1 y 2). Detrás de una sola IP, uno de 40 mesas hace 365 peticiones en 10 s: **pasa la regla de 300 de Cloudflare** (informe, «La regla de tasa de Cloudflare»).
- **Líneas sostenidas** (verificación 4 del ADR-018): 5,000 comensales con una pantalla del personal por restaurante **no** cumplen (CPU 89.8 %); las mismas 5,000 sin el personal, **sí** (CPU 51.8 %, visible p95 392 ms).

Lo que manda es la **foto del piso**: cada escritura de un comensal avisa al restaurante y cada worker con líneas del personal la vuelve a armar; desde T-4.30 con la mitad de sentencias, con sus comandas en la misma lectura y compartida entre las peticiones del worker que llegan mientras se lee, y lo que queda es la ráfaga de lecturas de las pantallas tras cada aviso (informe, «Palancas que quedan»). La cifra de noviembre (≈ 5,000 comensales con margen) no tenía el piso. En Railway lo miden las corridas de staging, desde el 21 de diciembre.

**Costo de un `304`** (ms de CPU de los workers por petición, mismo informe): el del comensal (`GET /p/sesion`) ≈ 0.6 ms; el del piso (`GET /op/mesas`) ≈ 2.5–3.2 ms con la foto en la memoria del worker y ≈ 25 ms cuando hay que volver a armarla, que era lo que costaba siempre antes de T-4.4. La estimación anterior (0.3–0.5 ms y 40–60 restaurantes en una VM de $10) no contaba el piso. Desde T-4.30 volver a armarla cuesta la mitad de sentencias (15 en `GET /op/mesas` con sus dependencias, antes 26) y, en la máquina de esa tarea, ≈ 33 ms de CPU por `GET /op/mesas` con la memoria fría frente a ≈ 57 ms del código de antes en la misma máquina (informe, «El costo de `GET /op/mesas` con la memoria fría»). **La lectura compartida no agota el pool** (ronda 1 de revisión de T-4.30): con un worker, el pool de la aplicación y 40 `GET /op/mesas` a la vez con un aviso a mitad, la primera versión dio 503 en 2 de 3 ráfagas, también en el restaurante de al lado, y la corregida ninguno en 3, como el código de antes (informe, «La ráfaga con un aviso a mitad»).

**Lo que la memoria del piso no ve hasta el siguiente aviso** (revisión de T-4.4, M3): renombrar un platillo, o el `nombre_display` del dueño que atendió, sirvió o marcó «No había nadie», no avisa al restaurante; `GET /op/mesas` y `GET /op/comandas` sirven el nombre viejo, con el mismo `ETag`, hasta el siguiente aviso de ese restaurante o hasta que la foto vence (60 s). La excepción está escrita en `EXCEPCIONES` de `tests/integration/test_disparador_avisos.py`.

### 10.2 Objetivos (SLOs)

| Indicador | Objetivo | Dónde se mide |
|---|---|---|
| Menú visible (p75, 4G, teléfono medio) | ≤ 3 s | Lighthouse móvil + campo |
| `GET /p/menu` desde el borde (p95) | ≤ 100 ms | `carga.mjs` contra staging |
| Lectura condicional `304` en el origen (tras un aviso, de respaldo o en modo degradado) (p95 / p99) | ≤ 30 ms / ≤ 80 ms | `carga.mjs` + logs |
| Cambio visible tras una escritura, a través de Cloudflare (p95) | ≤ 1 s (AC-40.10) | `carga.mjs` en staging (en local, sin Cloudflare) |
| Lecturas con cuerpo en el origen (p95 / p99) | ≤ 150 ms / ≤ 400 ms | `carga.mjs` |
| Escrituras (confirmar, agregar) (p95 / p99) | ≤ 300 ms / ≤ 800 ms | `carga.mjs` |
| Tasa de error 5xx | < 0.1 % | Sentry + Caddy |
| Disponibilidad en horario de servicio (12:00–00:00) | ≥ 99.5 % | HetrixTools (el plan gratis guarda 15 días de registro, según su página de precios) |
| Comandas perdidas | 0 | Consulta diaria (G1) |

### 10.3 Pruebas de carga (T-4.4: `pruebas/carga/carga.mjs`)

| Escenario | Carga | Lo que prueba |
|---|---|---|
| Ráfaga de escaneos | 100 `entrar` en 60 s | Creación de sesión, cookies, caché del menú |
| Líneas sostenidas | Las líneas que permita el plan, 1 evento por minuto por mesa, 10 min (ADR-018, verificación 4) | Cambio visible p95, CPU, memoria por línea |
| Despliegue con líneas abiertas | 2,000 líneas y un despliegue (verificación 3) | Reconexión en ≤ 30 s, 5xx, CPU |
| Pérdida de la escucha | Matar el `LISTEN` de un worker (verificación 5) | Ola repartida, ningún teléfono > 60 s atrasado |
| Modo degradado | 1,000 clientes `GET /p/sesion` cada 3 s durante 10 min (el sondeo de antes) | p95/p99 de `304`, CPU, conexiones |
| Confirmaciones | 50 `confirmar` por minuto con 20 % de reintentos con la misma clave | Idempotencia, `FOR UPDATE`, creación única de comanda |
| Personal | 100 dispositivos con su línea y `GET /op/mesas` al aviso (y cada 5 s en modo degradado) | ETag con consultas por restaurante |
| Mixto realista | 10 restaurantes en pico, 30 min | Todo junto; se registra en `docs/plan/perf/` |

Se corre contra staging **antes del primer restaurante** y se repite cada vez que cambie algo del camino crítico (skill `/carga`; k6 no tiene SSE y no corre en la sesión de nube). Palancas en orden: `workers` de uvicorn = vCPU (hoy 2, registro B11), `pool_size` 10 por worker (agotado responde 503 `SERVICIO_OCUPADO` desde T-4.4, en cualquier ruta, también las que no lo declaran), índices de 03 §5 (T-4.4: ninguna consulta crítica pasa de 20 ms), ETag en memoria invalidado por `NOTIFY` (desde T-4.4 también la foto del piso), **una foto del piso que se rearme menos o cueste menos** (la siguiente que pide la medición; sus dos caminos, en el informe de T-4.4, «Palancas que quedan»), réplicas al acercarse a ≈ 10,000 líneas, VM más grande. (El sondeo adaptativo dejó de ser palanca con el ADR-018.)

**Una lista de estados fija que corre en cada lectura o escritura de una mesa se escribe en el SQL** (`en_fijos` y `no_en_fijos`, `app/services/listas_fijas.py`; sólo constantes del código) cuando, como parámetros, el plan genérico la empeora o le quita un índice parcial; si no, se anota en `SE_QUEDAN` con su motivo (o en `FUERA_DE_LA_MESA`, si no corre en la mesa), y `tests/unit/test_listas_fijas.py`, que recorre todo `app/`, falla mientras falte (T-4.93: con 300 comensales en la base y la tabla de las dudas vacía y nunca analizada, leer una mesa costaba 312 ms de mediana y no 33, en local, con ocho lecturas a la vez y sin memoria de estados; [`perf/2026-12-25-plan-con-la-base-chica.md`](perf/2026-12-25-plan-con-la-base-chica.md)).

### 10.4 Quién usa la base y con qué plazo (T-4.94)

Una conexión puede morir sin que nadie avise: se cae el equipo de la base, o algo en medio deja de reenviar. Quien espera sin plazo se queda mudo hasta que alguien reinicia `api`. Cada quien que abre una conexión está aquí, con lo que espera como mucho; `tests/unit/test_plazos_de_la_base.py` compara las dos tablas con el código y falla si alguien falta. Cómo funciona: el docstring de `app/db/conexion.py`. Lo que se midió: [`perf/2026-12-26-conexiones-muertas.md`](perf/2026-12-26-conexiones-muertas.md).

| Quién abre una conexión | Código | Conectar | Cada sentencia | Si la conexión muere callada |
|---|---|---|---|---|
| Todo lo que pasa por `async_session`: las rutas de las tres audiencias, `/ready`, las lecturas de los avisos, los trabajos de fondo, el procesador de importaciones, la semilla y la siembra de carga | `app/db/database.py` | 5 s | La base la corta a los 10 s y el worker suelta la conexión a los 12 s; 2 s para lo que la base contesta al instante (`BEGIN`, `ROLLBACK` y la comprobación del pool) [supuestos] | No vuelve al pool. Quien la usaba recibe `BASE_NO_DISPONIBLE`: 503 si leía, 500 si escribía; los demás abren otra |
| La escucha de los avisos (`LISTEN`), una por worker; esperar callada es su trabajo | `app/services/avisos.py` | 5 s | 3 s: los dos `LISTEN` y el sondeo de cada 5 s. Entre sondeos, ninguno | Se suelta en 8 s o menos y se abre otra |
| El candado de la vigilancia de G1, uno para todos los workers; se conserva entre vueltas | `app/services/alertas.py` | 5 s | 5 s | Se suelta en la vuelta siguiente (5 min) y se vuelve a elegir. Si desaparece el worker entero, la base suelta el candado a los 15 min de no saber de él (`idle_session_timeout`, sólo en esta conexión) y otro lo releva |
| Las migraciones | `migrations/env.py` | 10 s | 5 min, los corta la base; 10 s por candado | Espera hasta que alguien pare el despliegue |
| El comando previo al despliegue, que mira en qué revisión está la base | `scripts/predespliegue.py` | 10 s | 30 s para todo [supuesto] | Sale con error y no se despliega |
| El reporte semanal, a mano | `scripts/reporte_semanal.py` | 10 s | 10 s, los corta la base | Quien lo corre lo ve colgado y lo para |
| La cuenta de fotos sin dueño, a mano | `scripts/fotos_sin_dueno.py` | 10 s | 10 s, los corta la base | Quien la corre la ve colgada y la para |
| La herramienta para contestar una solicitud de datos personales, a mano | `scripts/derechos.py` | 10 s | 15 s, los corta la base; 5 s por candado [supuestos] | Quien la corre la ve colgada y la para. Repetir la misma línea no quita nada de más |
| La lista de a quién escribirle de cada restaurante, a mano | `scripts/aceptaciones.py` | 10 s | 10 s, los corta la base | Dice que la base no respondió y se corre otra vez: sólo lee |
| Las pruebas en grupos, al crear cada base | `scripts/pruebas_en_grupos.py` | 10 s | ninguno | Sólo en desarrollo y en la CI |
| La prueba del contrato y las de carga | `scripts/probar_contrato.py`, `pruebas/carga/rafaga.py`, `pruebas/carga/local/eventos/app_eventos.py` | 60 s, el de asyncpg | ninguno | Sólo en desarrollo y en la CI |

Dentro de esos 10 s, quien necesita soltar antes pone su plazo para su transacción. Ninguno lo alarga:

| Quién se pone un plazo más corto | Código | Plazo |
|---|---|---|
| Las escrituras del comensal que toman la mesa | `app/services/orden.py` | 3 s por espera de candado; dos esperas seguidas son 6 s |
| La baja de un restaurante, el correo comprobado y los teléfonos que reciben avisos | `app/services/bajas.py`, `app/services/correo_comprobado.py`, `app/services/telefonos_dueno.py`, `app/services/telefonos_personal.py` | 3 s por espera de candado |
| La cuota de una importación | `app/services/importaciones.py` | 5 s por espera de candado |
| La analítica | `app/services/analitica.py` | 1 s por candado y 1.5 s por sentencia |
| El resumen del dueño | `app/services/metricas.py` | 2 s por sentencia |
| La revisión de comandas sin atender (G1): sus consultas van por el pool, aparte de la conexión del candado | `app/services/alertas.py` | 5 s por sentencia, también la espera de un candado |
| El borrado de las notas de cocina a los 30 días | `app/services/derechos.py` | 5 s por sentencia y por espera de candado. Los 15 s que también pone ese archivo son de la herramienta de arriba, que no usa el pool |
| La purga de las claves de idempotencia | `app/core/idempotencia.py` | 2 s entre todos sus lotes |

**Por qué una escritura es un 500 y no un 503.** Un 503 le dice al panel que no se aplicó nada; si se perdió la conexión en una escritura, eso no se sabe. Va además sin `Retry-After`, para que nada la repita sola. Se decide por el método, así que las pocas escrituras que sólo leen también dan 500. Al revés, `SERVICIO_OCUPADO` sí quiere decir que la base deshizo: **una ruta cuyo 503 el panel lee como «no se hizo» no usa la base después de confirmar** (`tests/integration/test_nada_tras_confirmar.py`).

**Lo que queda del lado de la base.** Quien muere con una transacción abierta deja la mesa tomada. La base la suelta a los 10 s de no recibir nada (`idle_in_transaction_session_timeout`); por eso **nadie espera algo que no sea la base con una transacción abierta** más que eso: ni R2, ni un correo, ni un hash. **Cuándo volver a mirar esos 10 s:** si en staging o en el piloto el registro dice «una transacción pasó N s sin pedirle nada a la base» (sale desde los 5 s, antes de cortar nada), o una sola vez «la base cortó una transacción que llevaba…» sin que haya habido un corte de red. Lo más que calló en las pruebas de carga está en el informe. Una conexión del pool que murió sin transacción la suelta el sistema operativo de la base a los 60 s, si del otro lado ya no hay nadie (*keepalives*).

**Por qué hay una alarma por conexión y no una por viaje.** Cada viaje a la base anota a qué hora vence y casi nunca toca la alarma: si suena antes de tiempo, se pone para cuando toque. Parece más enredado que un temporizador por viaje, y se hizo así por el costo: crear y cancelar uno en cada viaje alarga lo que cada petición tiene tomada su conexión y, con la máquina ahogada, daba más 503 por falta de conexiones que sin plazos (informe, sección 7). Con la alarma no se demuestra ninguna diferencia. **No se cambia por un temporizador por viaje sin repetir esa medida.** Las reglas de la alarma están en `tests/unit/test_alarma_de_la_conexion.py`.

**Lo que los 10 s no cortan.** Un `COMMIT`, y un lote (`executemany`), donde cuenta cada fila por separado: una base viva que tarde más de 12 s en uno de los dos se daría por muerta. No nos toca: ningún disparador ni llave se deja para comprobarse al confirmar (una migración que lo haga pone en rojo `tests/integration/test_plazos_de_las_migraciones.py`) y los lotes son de unas decenas de filas. Quien necesite otra cosa decide antes cuánto puede tardar.

**Lo que cuesta.** Una base viva que se detiene más de 2 s puede perder alguna petición que antes sólo tardaba (informe, sección 6). Sacar `BEGIN` de lo que se contesta al instante lo evitaría, y no se hace: la comprobación del pool también empieza con un `BEGIN`, y una conexión muerta tardaría 12 s en notarse, más que los 3 s de `/ready`.

**Con la base parada**, cada worker prueba de una conexión en una: las demás peticiones esperan lo que diga ésa. Así, al volver, PostgreSQL no se encuentra una conexión por cada petición que falló. El worker se entera de que la base calla cuando vence un plazo: si todos los que esperan se fueran antes, las conexiones crecerían casi como antes. No se conoce ningún camino del producto que lo haga.

---

## 11. Costo y crecimiento

### 11.1 Costo mensual

| Concepto | Arranque (1–10 restaurantes) | 50–100 restaurantes |
|---|---|---|
| VM 2 vCPU / 4 GB (Hetzner en Ashburn o Vultr en Ciudad de México) | 8–12 USD | 24–48 USD (4–8 vCPU) |
| Cloudflare (DNS, CDN, TLS, R2 hasta 10 GB) | 0 | 0–5 |
| Dominio | ~1 | ~1 |
| Sentry, HetrixTools, Resend, Firebase Auth | 0 | 0–26 |
| API de Claude (importaciones) | < 3 | < 25 |
| **Total** | **≈ 10–15 USD** | **≈ 30–100 USD** |

Comparación: el diseño de agosto costaba 130–160 USD desde el primer día; la propuesta de octubre (Cloud Run + Cloud SQL), 15–35.

### 11.2 Qué proveedor

Análisis completo, con pros, contras y precios de Vercel, Netlify, Railway, Render, Fly.io, DigitalOcean, Cloud Run, AWS y VPS, en [`06_Hosting.md`](06_Hosting.md). Resumen ([ADR-015](../mvp/adr/ADR-015-primer-despliegue-railway.md), aceptada el 5 de noviembre):

- **Primer despliegue: Railway.** Misma imagen Docker, PostgreSQL con volumen, respaldo a R2 como servicio con horario, Cloudflare delante. La carta y el panel del dueño son dos direcciones del mismo servicio (ADR-023): no suman costo mientras quepan en los dos dominios propios por servicio del plan Hobby. ≈ 5–10 USD/mes al arrancar, 20–25 con 10 restaurantes. Sin servidor que administrar.
- **Camino de ahorro: la VM con Compose** de esta sección y del ADR-012 (6–12 USD/mes, costo fijo), cuando la factura de Railway pase de ~40 USD sostenidos o se quiera control total. Hetzner es el más barato; Vultr tiene Ciudad de México; DigitalOcean es el más documentado.
- **Camino de escala: Google Cloud** (Cloud Run + Cloud SQL, región en Querétaro, `deploy/etapa2-gcp/` ya apunta ahí) cuando un disparador de §11.3 lo pida. El equivalente en AWS exige más configuración; si llega un crédito de AWS, la misma imagen corre en App Runner en un día.
- **Nunca para la API:** Vercel y Netlify (funciones serverless sin proceso de larga duración, cobro por invocación, sin PostgreSQL).

### 11.3 Disparadores de crecimiento

| Señal | Qué se hace | Cuesta |
|---|---|---|
| CPU > 70 % sostenido en pico o p95 fuera de objetivo | VM más grande (minutos, sin cambiar nada) | +10–40 USD |
| > 60 restaurantes activos | Segunda VM de API + PostgreSQL administrado (Neon, Supabase, Cloud SQL) + balanceador | +50–100 USD |
| Primer contrato con SLA | PostgreSQL administrado con alta disponibilidad; alertas 24/7 | +50 USD |
| > 3 instancias de API | Redis para los límites de tasa compartidos (los ETags y la memoria de estados ya se invalidan entre instancias con `NOTIFY`, ADR-018) | +15 USD |
| ≈ 10,000 líneas de avisos abiertas en un servicio | Réplicas de la API (el tope de Railway es ≈ 10,000 conexiones simultáneas [fuente externa, informe §6]); `NOTIFY` ya llega a todas | según réplicas |
| Importaciones > 500/día o trabajos largos (3D) | Worker aparte con la tabla `SKIP LOCKED` del TDD | +10 USD |
| Operación cansa a una persona | Mudar la imagen a Cloud Run + Cloud SQL con el Terraform existente | 40–80 USD |
| Pagos (v2) | Procesador con tokenización; los datos de tarjeta nunca tocan el servidor | comisión |

---

## 12. Seguridad (resumen)

El modelo de amenazas A1–A12 de [`08_Security_Compliance.md`](../mvp/08_Security_Compliance.md) sigue vigente. Lo que cambia o se agrega:

| Tema | v1 |
|---|---|
| PIN del personal | 4–6 dígitos, Argon2id, 5 intentos/min por restaurante+IP, bloqueo progresivo, mensaje uniforme; el operador desactiva a la persona para revocar. Desde T-3.27 sólo se puede teclear en un aparato autorizado: desde fuera nadie ve los nombres ni bloquea un PIN |
| Aparatos del personal (ADR-019, T-3.27) | Toda ruta de `/op` exige un aparato que el `propietario` autorizó con un código de un solo uso. La credencial es opaca, de 256 bits, en cookie `SameSite=Strict`; la base guarda su SHA-256 y el código con HMAC-SHA256 y `SECRET_KEY` (40 bits a secas se recorren si la base se filtra); comparaciones con `hmac.compare_digest`; ningún log los lleva. Mientras espera, el aparato tiene otra cookie: pedir un código en otro restaurante no le quita el suyo hasta la aprobación, y el secreto lo genera el servidor (sin fijación de sesión). Vence tras 3 días sin usarse (decisión de Calvin); el último uso se escribe como mucho cada 5 min. La baja avisa a la línea (`tr_aviso_aparato_personal`) y el vencimiento lo ve el latido. Topes: 3 códigos pendientes por IP y restaurante [supuesto de la maestra], 10 por restaurante y 20 aparatos [supuestos de la Spec 003]; el dueño puede descartar los pendientes. Ni un aparato ni un código cambian de restaurante (`fn_restaurante_id_inmutable`). **«Usar este teléfono»** (T-4.64): el permiso sale de la sesión abierta del dueño, va después de `#` (no llega a ningún servidor al abrirlo), viaja en el cuerpo de un `POST`, vale una vez y 2 min [supuesto], y la base guarda su SHA-256. Abrirlo no cambia nada: lo gasta el «Sí». Al gastarlo se vuelve a comprobar, después del candado, que el restaurante siga abierto y que quien lo pidió siga siendo su dueño. **No protege** contra quien tiene en la mano un aparato autorizado (Spec 003 §6): lo mitiga la baja |
| PDF subido | Validación por contenido, límite de tamaño y páginas, bucket privado, nunca se ejecuta ni se renderiza en el servidor; el modelo recibe instrucciones de tratarlo como datos |
| Datos sensibles del comensal | Carta no pide ninguno: los filtros de alérgenos y la propina por defecto viven en `localStorage`; la propina declarada llega sin nada del comensal (US-37). Una nota para la cocina es texto libre y puede traer uno: se vacía sola a los 30 días |
| Quitar los datos de una persona (T-4.108) | `scripts/derechos.py`, dentro del contenedor (05 §11): enseña a una persona a la vez, quita o corrige sólo con confirmación, nunca enseña el número de otra que alguien haya escrito en un nombre o una nota, y no escribe archivos ni registros; de un error dice el tipo, nunca el mensaje. Qué se quita, en 03 §5.2 |
| Saber quién aceptó los términos y a quién escribirle (T-4.116) | `scripts/aceptaciones.py`, dentro del contenedor (05 §12): enseña nombres y correos de dueños sólo en la terminal, con una conexión de sólo lectura; no escribe archivos ni registros y de un error dice el tipo, nunca el mensaje. La fila no se cambia ni se borra, y no lleva el nombre (03 §2.13) |
| Líneas de avisos | Autenticadas con la cookie de su audiencia (otra mesa u otro restaurante: no hay línea); la del panel del dueño con un pase de línea de vida corta, uno por restaurante, que sólo abre `/admin/eventos/{rid}` de su restaurante (el `rid` de la ruta debe coincidir con el del pase firmado; si no, 401), se emite sólo con un token de operador válido y para su restaurante, y la línea se corta si el operador pierde el acceso; abrir una cuenta en el límite de tasa como cualquier petición; el aviso no lleva datos del negocio; `no-store`; ningún log con el código de mesa (T-2.3) |
| Multi-tenant | `restaurante_id` del token; prueba parametrizada "otro restaurante → 404" sobre **todos** los endpoints; usuario de base sin permiso de alterar esquema |
| IP del cliente (T-2.8) | Nadie legítimo llega sin pasar por Cloudflare: una regla de transformación añade `X-Carta-Borde` con un secreto por environment (`SECRETO_DEL_BORDE`, sellado en Railway, obligatorio en staging y producción: sin él la API no arranca) y la API sólo cree en `CF-Connecting-IP` si el valor coincide (`hmac.compare_digest`). Sin la cabecera, todo va a un único cubo «directo»; `X-Forwarded-For` y `request.client.host` no deciden nada. Vale para el límite por IP del comensal, el tope de líneas por IP y las huellas de red (`hash_ip`: el código de un aparato, la red de un aparato y la ventana de la variante cómoda); la analítica ya no guarda ninguna desde T-4.28 (ADR-022) ([04_API_Spec §1.5](../mvp/04_API_Spec.md)). La cabecera nunca se registra (tampoco en el log de Caddy de la VM). Un borde roto deja un aviso en el log; el secreto rota sin caída con `SECRETO_DEL_BORDE_NUEVO`. Guía: `deploy/railway/README.md` paso K |
| Las dos direcciones (ADR-023, T-4.39) | El panel del dueño vive en su propio nombre (`DOMINIO_PANEL`; `panel.carta.cooking`), servido por la misma imagen: un script metido en la carta no alcanza su sesión, su ventana ni su cámara. Reparte `app/core/sitios.py` con una sola tabla que niega por omisión: lo que no está en ella responde 404 en las dos, también en desarrollo, y una prueba lo nombra (`tests/unit/test_sitios.py`: recorre las rutas y los archivos de la raíz del build). `/sw.js` contesta en las dos con distinto archivo: en la carta el del build; en el panel, que no lleva *service worker*, uno que escribe el servidor y sólo quita el que haya dejado una versión anterior. El `Host` se compara exacto, en minúsculas y sin el puerto; vacío, repetido, con punto final o cualquier otro, sólo `/health` y `/ready`; `X-Forwarded-Host` no se lee. En la carta, `/admin…` redirige (302, `no-store`, sólo GET y HEAD, con la ruta sin decodificar) y `/api/v1/admin…` responde 410 `PANEL_EN_OTRA_DIRECCION`. **El filtro no autentica a nadie:** el `Host` lo escribe quien pide y cada audiencia sigue con su credencial. Fuera de desarrollo la API no arranca sin `DOMINIO_PANEL`, ni si es igual a `DOMINIO` o de otro dominio: la carta manda ahí el enlace de acceso del dueño con su código. La línea del panel prueba las cookies con su nombre, hasta 32, y acepta la que valide: una falsa puesta desde la carta para todo el dominio ni gana ni tapa a la buena |
| Registros | Cloudflare y Caddy guardan IPs 30 días para investigar abusos; se declara en el aviso de privacidad |
| Cabeceras | Las pone la propia API en toda respuesta (`app/core/cabeceras.py`, T-0.6), sin proxy. HSTS (un año, `includeSubDomains`, sin `preload`; sólo en `staging` y `produccion`: en desarrollo y pruebas la aplicación va por HTTP), CSP sin `unsafe-inline` **por `'self'`, sin nonces** (la de la carta: `default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' <dominio público de R2>; manifest-src 'self'; connect-src 'self'; frame-src 'none'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`; **cada dirección lleva la suya** (ADR-023 §5): sólo la del panel se abre a Google, y sólo ella suma `Cross-Origin-Opener-Policy: same-origin-allow-popups`; con cualquier otro nombre, y ante la duda, la de la carta, también en el 500; `default-src` **no** cubre `frame-ancestors`, `base-uri` ni `form-action`, y sin `frame-ancestors 'none'` la pantalla de PIN de `/staff/<slug>` se podría embeber en un iframe ajeno): la build de Vite de T-0.5 no inyecta `<style>` ni scripts en línea ni `modulepreload` en el HTML inicial, así que los nonces no aportan nada y complicarían el servidor; se añadirían sólo si algún día hiciera falta inline. `X-Frame-Options: DENY` (navegadores sin `frame-ancestors`), `nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` sin cámara, micrófono ni ubicación (`camera=(), microphone=(), geolocation=()`), con una sola excepción: el documento del panel (`panel.html`, en su dirección, para una navegación a `/admin` o `/admin/…`) lleva `camera=(self)`, para que el dueño lea con la cámara el QR de un aparato (AC-41.14, T-4.17; enmienda del 17 de diciembre de 2026 pedida por Calvin: la política de T-0.6 también bloqueaba el lector de T-3.28). La política vale para el documento que el navegador cargó, así que se decide por la ruta de esa carga; pasar dentro de la SPA de un área a otra no la cambia (cada área se abre por su propio enlace). **La política se fija por documento:** un cruce entre áreas (`/admin` ↔ `/m` ↔ `/staff`) recarga el documento (`<a href>` o `reloadDocument`, nunca `Link`, `NavLink`, `Navigate` ni `navigate()`; lo vigila `frontend/src/cruce-de-areas.test.ts`), y sin red o con la red a más de 3 s el panel no tiene cámara (el service worker sirve el `index.html` precargado, con la política general) y el lector degrada a escribir el código. La API (incluido `/api/v1/admin/…`), `/m`, `/staff`, los estáticos y toda envoltura de error siguen con `camera=()`, y el micrófono y la ubicación siguen cerrados en todo. Toda envoltura de error lleva `Cache-Control: no-store` (Cloudflare cachea por defecto los 404 de `.js`, `.css` y `.woff2`: en el solape de un despliegue un 404 cacheado en el borde dejaría a todos sin ese trozo). Dos límites conocidos: (a) los 400 de protocolo (URL > 64 KB, petición malformada) los emite uvicorn/h11 en texto plano, sin cabeceras ni envoltura; Cloudflare absorbe la mayoría y no se arregla en la aplicación; (b) T-1.2 abre, **sólo en el panel** desde T-4.39, `connect-src`, `script-src` y `frame-src` a los orígenes de Firebase Auth (`identitytoolkit.googleapis.com`, `securetoken.googleapis.com`, `apis.google.com`, el *popup* de `<proyecto>.firebaseapp.com`) desde `Settings`, no a mano (`FIREBASE_CSP_CONNECT_SRC`, `FIREBASE_CSP_SCRIPT_SRC`, `FIREBASE_CSP_FRAME_SRC`; vacías, la política queda como arriba). **Riesgo aceptado:** `apis.google.com` en `script-src` es un host amplio (sirve JSONP y scripts de Google: vector conocido para saltarse una CSP) y lo exige el *redirect* de Firebase Auth con Google (cargador gapi). Se acepta en la v1 porque no hay HTML de terceros ni contenido del comensal interpolado en el panel. Alternativa: `authDomain` propio que haga de proxy de `/__/auth/` en el dominio de la app (entonces `frame-src 'self'` y sin `<proyecto>.firebaseapp.com`); `apis.google.com` sigue haciendo falta mientras se use el *redirect* de Google. Si sólo se dejara el enlace por correo, bastan los dos `connect-src`. (c) **T-4.2** abre `connect-src` además al host de ingesta del DSN de Sentry de la PWA (`SENTRY_DSN_PWA`, que es la misma `VITE_SENTRY_DSN` con la que se hornea la PWA; `observabilidad.host_de_ingesta` sólo acepta `https://<llave>@<host>/<proyecto>` y la política sale sin ese host si falta o está rota); el SDK de navegador no usa scripts en línea, *workers* ni *frames*, así que no se abre nada más. (d) **T-4.42** añade Trusted Types: «ningún texto se convierte en código» ([ADR-023 §8](../mvp/adr/ADR-023-panel-en-su-subdominio.md)). La carta suma `require-trusted-types-for 'script'; trusted-types carta`, una lista con un solo nombre: la política que crea `frontend/src/pwa/registro.ts` y que sólo deja registrar `/sw.js` y, desde T-4.71, el worker de avisos del personal, `/staff/_avisos/sw.js` (ADR-025 §10). El panel suma sólo `require-trusted-types-for 'script'`, sin lista, porque ahí los nombres los pone Google y uno cambiado dejaría fuera al dueño. `Settings.TRUSTED_TYPES` vale `exigir` si nadie la pone; `informar` manda esas directivas, y sólo ésas, en `Content-Security-Policy-Report-Only`; `apagado` las quita; otro valor no arranca. Nunca hay `report-uri` ni `report-to`: ese informe lleva la dirección completa, con el código de la mesa. Un navegador sin Trusted Types ignora las directivas y sigue igual. **Lo desplegado se comprueba (T-4.43, AC-43.18 y AC-43.19):** `scripts/comprobar_cabeceras.py` lleva esta tabla por su cuenta (no importa `app/`) y la compara en las dos direcciones, 24 lecturas sin credenciales; corre en `humo` tras publicar (desde `v0.3.0`), en la CI contra la imagen y a mano en staging. Quien cambie una cabecera cambia las dos tablas en el mismo PR |
| Secretos | `.env` en la VM con permisos 600; GitHub Secrets para CI; rotación trimestral del secreto JWT |
| Ley | Nueva LFPDPPP de 2025; aviso de privacidad revisado por abogado antes del primer restaurante |

La lista completa de verificación está en [05_Operacion.md §6](05_Operacion.md).

---

## 13. Qué cambia respecto a los documentos de agosto

| Documento | Cambio |
|---|---|
| `02_TDD.md` §2, §8, §9 | Diagrama y costos de esta sección; sin `worker/`; `frontend/` con Vite + React |
| `03_Data_Model.md` | Ver `03_Datos_v1.md`: sin `modelo_3d`, `trabajo_modelo_3d`, `dispositivo_restaurante`; nuevas `personal_restaurante`, `importacion_menu`, `clave_idempotencia`; migración base única |
| `04_API_Spec.md` | §5 de este documento sustituye a sus secciones 2–4; convenciones de §1 vigentes |
| `05_3D_Pipeline.md` | Pospuesto completo (v2) |
| `07_Test_Strategy.md` | Vigente; las pruebas de campo (§5) sin los pasos de AR |
| `08_Security_Compliance.md` | Vigente; agrega §12 de este documento |
| ADR-005, ADR-006, ADR-007 | Pospuestos (3D). ADR-007 se conserva en espíritu: dos buckets, público y privado |
| ADR-010 | Enmienda: los estáticos los sirve Caddy, no FastAPI; mismo dominio y mismo despliegue |
