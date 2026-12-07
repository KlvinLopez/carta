# Carta v1 — Plan maestro

**Versión:** 1.0 · **Fecha:** 2 de noviembre de 2026 · **Estado:** vigente · **Sustituye a:** `docs/propuestas/2026-10-26_revision_y_plan_de_despliegue.md` y, donde se contradigan, a `docs/mvp/06_Implementation_Plan.md`.

> Este plan existe para que **varios agentes de Claude Code construyan Carta v1 en sesiones separadas** sin pisarse y sin perder contexto. Cada tarea es un brief autocontenido; cada decisión estructural tiene su ADR; cada regla que no puede fallar tiene un hook.

---

## Qué es Carta v1 en una frase

Un restaurante sube su menú en PDF y en minutos tiene un menú visual por QR; los comensales arman su orden juntos desde sus teléfonos y el mesero la recibe en el suyo. **Sin pagos, sin 3D ni realidad aumentada, sin cuenta para el comensal.**

La v1 responde una pregunta distinta a la del paquete de agosto (que giraba en torno al 3D):

> ¿Un menú visual con orden compartida y comanda directa al personal mejora la experiencia de la mesa, y el restaurante lo adopta y lo conserva?

Ver [ADR-011](../mvp/adr/ADR-011-sin-ar-en-v1.md).

---

## Documentos de este plan

| Doc | Qué contiene | Quién lo lee |
|---|---|---|
| [01_Alcance_v1.md](01_Alcance_v1.md) | Qué entra y qué no, por rol. Qué pasa con cada pantalla del prototipo. Hipótesis y métricas de la v1. | Todos, antes de cualquier tarea |
| [02_Arquitectura_v1.md](02_Arquitectura_v1.md) | Un servidor, portable. Stack, diagrama, API v1, decisiones por tema de diseño de sistemas, capacidad y SLOs (p95/p99), costo, escalado por disparadores, seguridad. | Backend, infra, revisores |
| [03_Datos_v1.md](03_Datos_v1.md) | Esquema v1: tablas que se conservan, nuevas, pospuestas; migración base; invariantes. | Backend |
| [04_Fases_y_Tareas.md](04_Fases_y_Tareas.md) | **Las tareas, como briefs para agentes.** Fases, carriles, dependencias, olas de paralelización, criterio de terminado. | El agente que ejecuta una tarea |
| [05_Operacion.md](05_Operacion.md) | Despliegue, respaldos, monitoreo, pruebas de carga, respuesta a incidentes. | Infra, piloto |
| [06_Hosting.md](06_Hosting.md) | Dónde alojar la primera versión: pros, contras y precios de cada opción; recomendación (ADR-015). | Calvin, infra |
| [07_Spec_Driven.md](07_Spec_Driven.md) | Cómo trabajamos: spec-driven con agentes, trazabilidad criterio → prueba, sesión maestra e hijas, prácticas de desarrollo con IA. | Todos |

Los documentos de `docs/mvp/` (PRD, TDD, modelo de datos, API, seguridad, ADR 001–010) **siguen siendo la base**: las convenciones de API, el formato de error, los criterios EARS de las historias que la v1 conserva y el modelo de amenazas no se repiten aquí. Este plan sólo dice qué cambia.

---

## Cómo se usa con agentes

1. **Una sesión = una tarea** (`T-x.y`). El agente arranca con `/tarea T-x.y`, que lee el brief, planea, implementa, verifica y hace commit con el ID.
2. **Carriles.** Las tareas se agrupan en carriles con dueño de carpetas distinto (ver 04 §2). Dos agentes pueden trabajar carriles distintos en paralelo, cada uno en su *worktree* y su rama `agente/T-x.y-descripcion`.
3. **Contrato primero.** El backend publica `app/schemas/` y `/openapi.json` al inicio de cada fase; el frontend genera sus tipos desde ahí. Así los carriles de frontend no esperan al backend terminado.
4. **Revisión antes de integrar.** `/revisar` lanza tres revisores (seguridad, pruebas, adversarial) sobre el diff. Los hallazgos bloqueantes se resuelven antes del PR.
5. **Cierre con `/compound`.** Cada sesión termina guardando lo aprendido donde corresponde: test, regla en `CLAUDE.md`, skill, hook o ADR.
6. **Si el plan está mal, se corrige el plan**, no se improvisa en el código. Fila en el registro de cambios de 04 §11.
7. **Lo que no está en el plan se especifica primero** con `/especificar` (spec en `docs/specs/`), y `/analizar` comprueba antes del PR que spec, contrato, código y pruebas cuenten lo mismo. Cada prueba de criterio lleva `@pytest.mark.ac("AC-x.y")`.
8. **Varias tareas a la vez:** una sesión maestra con `/orquestar` crea una sesión hija por tarea (una por carril, máximo tres), revisa e integra. Detalle en [07_Spec_Driven.md](07_Spec_Driven.md).

---

## Estado

| Fase | Entregable observable | Estado |
|---|---|---|
| 0 · Cimientos y primer despliegue | `https://staging.<dominio>/health` responde desde un teléfono | T-0.1 a T-0.7 integradas (6 de noviembre: 300 pruebas backend, 70 de frontend, CI con `docker build`, comando previo y humo). Parte operativa de T-0.7 hecha el 11 de noviembre: staging y producción en Railway, Cloudflare (DNS, HTTPS, reglas) y `v0.0.1` desplegado; `https://carta.cooking/health` y `/ready` responden. T-0.9 (11 de noviembre): la maestra opera staging de Railway con `scripts/railway.py` y el skill `/railway` |
| 1 · Restaurante y menú | Un restaurante sube su PDF y ve su menú con fotos y sus QR impresos | En curso: T-1.1, T-1.2, T-1.8 y T-1.10 integradas (6 de noviembre: INV-10, acceso del operador con Firebase, extracción del menú con la API de Claude, panel del operador; 790 pruebas backend, 185 de frontend). T-1.3 integrada (965 pruebas backend). T-1.11 integrada (284 pruebas de frontend). T-1.4 integrada (7 de noviembre: fotos con variantes WebP, almacén local y S3; 1116 pruebas backend). T-1.12 integrada (10 de noviembre: pantalla Menú del operador, 390 pruebas de frontend, job `frontend` en CI). T-1.5 integrada (10 de noviembre: mesas y PDF de QR; 1257 pruebas backend). T-1.9 integrada (10 de noviembre: importaciones con procesador en segundo plano; 1350 pruebas backend). T-1.6 integrada (10 de noviembre: personal y PIN con Argon2id, migración 0003; 1419 pruebas backend). Fase 1 cerrada el 11 de noviembre: recorrido real del operador en staging con dos cartas, menos de 10 min cada una (S4 < 15 min); `v0.0.1` en producción (Railway + Cloudflare). Sigue la Fase 2 (T-2.1 primero) |
| 2 · Comensal | Un comensal escanea y ve el menú en su teléfono | En curso: T-2.1 integrada (11 de noviembre: token de invitado, sesión de mesa con sondeo por ETag, alias y cierre por inactividad; contrato de la fase publicado). T-2.2 integrada (11 de noviembre: menú público por `slug` cacheable en el borde con ETag y vuelo único, y detalle de platillo; 1999 pruebas backend, 565 de frontend). T-2.4 integrada (11 de noviembre: entrada del comensal en `/m/:codigo` con bienvenida, alias, sondeo de 3 s con ETag y pantallas de fallo; 2004 pruebas backend, 690 de frontend). Primera ola en `master` por el PR 11 (11 de noviembre) y desplegada en staging. T-2.3 integrada (11 de noviembre: eventos de analítica sin IP en claro, límites de tasa del comensal en memoria y log sin código de mesa; 2187 pruebas backend). T-2.5 integrada (11 de noviembre: menú del comensal con búsqueda, filtros en el teléfono y analítica sin texto libre; 797 pruebas de frontend). T-2.6 en `master` (11 de noviembre, PR 13 y 15: detalle del platillo como capa sobre el menú, volver con la misma posición y un `dish_view` por platillo y minuto; 885 pruebas de frontend). T-2.7 integrada (12 de noviembre: service worker con copia del menú sin conexión, navegación red primero, menú que se actualiza cada 25 s y contrato vigilado en la CI; 1025 pruebas de frontend, 2187 de backend). **Código de la fase completo y en staging** (PR 17, 12 de noviembre: la primera fusión hecha por la maestra según la decisión 11). **Cerrada el 12 de noviembre:** Calvin la validó en su iPhone contra staging (escanear, menú, búsqueda, filtros, platillo, modo avión y platillo agotado); AC-01.1 medido contra staging: menú visible en 2.31 s (p75, Slow 4G y procesador ×4) tras la corrección de la carga en frío (PR 20: el comensal en la entrada, arranque con contenido desde el HTML, aviso si el código no llega; 1047 pruebas de frontend). Lighthouse móvil en limpio: 100 en rendimiento (Calvin, 12 de noviembre; `docs/piloto/ensayo.md`). T-2.8 (cabecera secreta del borde, aprobada para antes del primer restaurante real) está en staging desde el 6 de diciembre. **En producción con `v0.1.0` desde el 13 de noviembre** (PR 25 fusionado y despliegue aprobado por Calvin) |
| 3 · Orden en grupo, comandas, ciclo de la mesa y personal | La mesa arma la orden junta, el mesero la recibe al instante y lleva la mesa hasta dejarla limpia | **En curso.** T-3.0 integrada y en staging el 24 de noviembre (PR 49), con tres rondas de revisión: migración `0004_ciclo_de_la_mesa` sólo de expansión, disparador de avisos sobre 16 tablas, INV-10 en todo lo nuevo, contrato de toda la fase con 65 operaciones que responden 404 tras autenticar, y 2449 pruebas de backend. Ola 3·2 en curso (30 de noviembre, hijas en Opus): **T-3.20 en `master` y staging** (PR 53) con tres rondas de revisión (canal de avisos: escucha `LISTEN` por worker, memoria de estados de 60 s, línea `GET /p/sesion/eventos` con latido con versión según la medición de [`perf/2026-11-30-latido-con-version.md`](perf/2026-11-30-latido-con-version.md); 2532 pruebas de backend); **T-3.21 en `master` y staging** (PR 54: el comensal ya se entera por eventos y el sondeo queda de respaldo; 1125 pruebas de frontend, `verificar-eventos.mjs` 10/10 en Chromium con dos workers); **T-3.1 en `master` y staging** (PR 55: servicio de orden con reparto del cargo, cuenta en centavos y protocolo de candados; 2603 pruebas de backend). **Ola 3·2 cerrada el 30 de noviembre.** **Ola 3·3 cerrada el 5 de diciembre** con cuatro tareas en `master` y staging: tres por el PR 61 y una por el PR 62. En el PR 61: **T-3.2** (confirmar, comanda y rondas, con idempotencia), **T-3.3** (llamar al mesero, adelantada en cuanto estuvo T-3.2) y **T-3.5** (la orden propia y la sesión grupal en el teléfono; 1186 pruebas de frontend). En el PR 62: **T-3.10** (entrada cerrada con solicitudes, mesa llena, horario, una mesa a la vez y salir de la mesa; 2796 pruebas de backend). T-2.8 entró a `master` por el PR 64 y está en staging desde el 6 de diciembre (`/health` dice `"borde": "vigente"`); a producción llega con el próximo PR de `VERSION` (04 §11). **Ola 3·4 en curso** (6 de diciembre). **T-3.22 en `master`**: el paso previo al rollback a `v0.1.0` que Calvin decidió conservar el 6 de diciembre (`deploy/rollback/v0.1.0.sql` y `deploy/README.md` §4), con una ronda de revisión. **`v0.2.0` en producción desde el 6 de diciembre** con la parte del comensal: el PR 68 lo fusionó la maestra a petición de Calvin, él aprobó el despliegue y la maestra lo verificó (`/health` con `borde` vigente, `/ready` con la escucha sana, cabeceras de seguridad iguales a las de staging). **T-3.8 en `master` y en staging** después de `v0.2.0` (PR 69: servicio del ciclo de la mesa, rutas `/p/cuenta*`, propina declarada y marcas de tiempo, con tres partes de ronda y una lente de mutaciones). **Ningún PR de `VERSION` lleva T-3.8 sin T-3.11 ni T-3.15**: con T-3.8 un comensal solo puede dejar la mesa en «cuenta cerrada» y sólo el personal la libera, y quien sale de la mesa recibe un 403 que sólo la pantalla de T-3.15 atiende (04 §11). **Ola 3·4 cerrada el 7 de diciembre** con **T-3.24** (salir sin platillos por servir), **T-3.4** (acceso con PIN, operación de piso y línea del personal) y **T-3.6** (la app del personal en `/staff/<slug>`), cada una con su ronda de revisión y mutaciones de la maestra, y la app del personal pasada en Chromium contra el backend real con dos workers (17/17). Dos decisiones esperan a Calvin (04 §11): aceptar en el piloto que cualquiera pueda bloquear el PIN de un mesero hasta 30 min, y pintar `servida` como «Armando». Sigue la ola 3·5: T-3.13, T-3.12 y T-3.23, y T-3.15 en cuanto T-3.23 publique su contrato. Spec 001 aprobada (PR 22; [ADR-017](../mvp/adr/ADR-017-el-personal-lleva-el-ciclo.md): el personal lleva el ciclo, sin cierre por inactividad) y **entrega por eventos aceptada por Calvin** ([ADR-018](../mvp/adr/ADR-018-entrega-por-eventos.md), sustituye al ADR-004; evidencia en [`perf/2026-11-13-eventos-frente-a-sondeo.md`](perf/2026-11-13-eventos-frente-a-sondeo.md)). **22 tareas en 7 olas** (04 §7; T-3.22 a T-3.24 entraron el 6 de diciembre): T-3.0; después el canal de avisos (T-3.20, T-3.21) junto con la orden (T-3.1) para que nada se construya sobre el sondeo; personal, ciclo y pantallas; T-3.18 (retiro del cierre de 3 h) al final, tras una mesa real limpiada en staging. La v1.1 son unas 6.5 tareas más sobre las costuras de la sección 7 de la spec. Los planos del 13 de noviembre (capacidad, costo por restaurante, simulador de uso, estadística de cartas y estrategia de precios) están en `perf/` y en `../research/` |
| 4 · Beta y piloto | Seguridad, respaldos, carga medida, primer restaurante real | Pendiente |
| 5 · Después | Ilustraciones generadas, 3D local, pagos, cuenta, analítica | No ahora |

---

## Decisiones tomadas el 2 de noviembre de 2026

| # | Decisión | Dónde |
|---|---|---|
| 1 | Tipografía: DM Serif Display + DM Sans | `CLAUDE.md`, skill `/diseno-visual` |
| 2 | Sin realidad aumentada ni 3D en v1; el platillo se representa con foto (recomendada) o ilustración de respaldo | ADR-011 |
| 3 | Un solo servidor, imagen Docker portable; Cloudflare delante; nube administrada sólo cuando un disparador lo pida | ADR-012 |
| 4 | Tres roles: comensal (anónimo), personal (mesero y capitán con PIN), operador (dueño/gerente con cuenta) | ADR-013 |
| 5 | Alta self-service: el operador sube su PDF y un modelo de lenguaje lo convierte en borrador de menú que él revisa | ADR-014 |
| 6 | El plan se ejecuta por fases con entregable observable y se despliega desde la Fase 0 | 04 |
| 7 | Compound Engineering: ciclo planear → trabajar → revisar → compound, con skills, agentes y hooks en `.claude/` | `CLAUDE.md` |
| 8 | Primer despliegue en Railway; VM como camino de ahorro, Cloud Run como camino de escala (5 de noviembre) | ADR-015, `06_Hosting.md` |
| 9 | Spec-driven: una tarea por sesión; toda sesión cierra con `/compound` y una etiqueta de resultado (5 de noviembre) | `07_Spec_Driven.md` §2.3 |
| 10 | Modelos por rol (decisión de Calvin del 24 de noviembre de 2026): **la sesión maestra (planear, revisar, integrar) corre en Opus 5.5**; las hijas que implementan corren en Opus 5.5 (tareas 🔴, migraciones, seguridad, concurrencia) o Sonnet 5.5 (el resto), y Haiku 5.5 sólo para tareas mecánicas sin código de producción; las lentes de `/revisar` en Sonnet (seguridad en Opus para tareas 🔴). **Fable 5.2 es un modelo más para una hija, sólo cuando la tarea lo amerite**, con el motivo escrito en el encargo y en su fila de 04 §11; nunca es el punto de partida. Motivo: el plan de Calvin cubre el uso, pero Fable lo agota rápido. Costos relativos: Opus cuesta 2.5× menos que Fable, Sonnet 5×, Haiku 100× (6 de noviembre) | skill `/orquestar` §1 y §3 |
| 11 | A staging fusiona la sesión maestra (PR propio, revisión hecha y CI en verde), sin esperar a Calvin; producción sigue siendo suya, y el PR de `VERSION` es su guía de revisión del código (12 de noviembre) | `07_Spec_Driven.md` §9 |
| 12 | El personal lleva el ciclo de la mesa (abierta → cuenta cerrada → pagada → limpia); ningún reloj cierra nada; permisos por rol con tabla fija; propina sólo declarada (13 de noviembre) | ADR-017, Spec 001 |
| 13 | Los cambios llegan por eventos (SSE + `LISTEN/NOTIFY`, sin Redis); lo que queda por tiempo es mínimo y guiado por la actividad (latido sólo tras 25 s de silencio; el respaldo de 60 s se quita si la medición lo permite); con el teléfono bloqueado no llega nada y al volver se pone al día; push para el mesero, posible spec futura (13 de noviembre); el panel del dueño también va por eventos, con un pase de línea de vida corta, y la tablet o el teléfono del personal puede bloquearse sin Wake Lock (Calvin, 13 de noviembre, F3-2 y F3-5) | ADR-018, 02 §6 |
