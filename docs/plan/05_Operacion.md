# Carta v1 — Operación

**Versión:** 1.0 · **Fecha:** 2 de noviembre de 2026

---

## 1. Entornos y dominios

| Entorno | Dominio | Stack de Compose | Base | Se despliega con |
|---|---|---|---|---|
| Desarrollo | `localhost:5173` (Vite) + `localhost:8000` (API); el panel del dueño, en `panel.localhost` con los mismos puertos | `docker-compose.yml` (sólo PostgreSQL) | `carta_dev` | `uv run uvicorn …` |
| Staging | `staging.<dominio>` · `panel-staging.<dominio>` (el panel del dueño, ADR-023) | Railway, *environment* `staging` | PostgreSQL de Railway (`staging`) | cada push a `master` |
| Producción | `<dominio>` · `panel.<dominio>` (el panel del dueño) · `img.<dominio>` (R2) | Railway, *environment* `produccion` | PostgreSQL de Railway (`produccion`) | cada etiqueta `v*` |

Cada *environment* de Railway tiene sus propios servicios y variables; nada se comparte entre staging y producción. (Variante VM: dos stacks de Compose en la misma máquina; ver Anexo A.)

---

## 2. Primer despliegue en Railway (una vez)

1. Cuenta en Railway con 2FA y tarjeta (plan Hobby). Proyecto `carta` con *environments* `staging` y `produccion`.
2. En cada *environment*: servicio `postgres` (plantilla oficial, con volumen); servicio `api` conectado al repositorio de GitHub (`staging` sigue `master`; `produccion` se despliega desde CI con etiquetas), construido con el `Dockerfile`, con *Healthcheck Path* `/health`, *Pre-deploy Command* `uv run python scripts/predespliegue.py` (`alembic upgrade head`, salvo que la base vaya por delante del código en un rollback) y *Restart Policy* «On Failure» puestos en el panel (Railway ya no lee `railway.toml` en servicios nuevos; ver 04 §11); servicio `respaldo` con horario de cada hora (desde `deploy/respaldo/`, con *Wait for CI* y *Watch Paths* `/deploy/respaldo/**`).
3. Variables del servicio `api` (las de `.env.example`): `ENTORNO`, `DATABASE_URL` (referencia a la variable del servicio `postgres`), `SECRET_KEY` (256 bits, `openssl rand -base64 32`), `DOMINIO`, `DOMINIO_PANEL` (sin ella la API no arranca), `R2_*`, `ANTHROPIC_API_KEY`, `FIREBASE_PROJECT_ID` y `FIREBASE_CSP_*`, `SENTRY_DSN`, más las cuatro `VITE_FIREBASE_*` de la app web de Firebase, que el `Dockerfile` recibe como *build args* y hornea en el bundle del panel. Las de `respaldo`: `DATABASE_URL`, `R2_*`, `RESPALDO_CLAVE_AGE`.
4. Dominio: en Railway, *custom domain* `staging.<dominio>`, `panel-staging.<dominio>`, `<dominio>` y `panel.<dominio>`, los dos de cada *environment* en el mismo servicio `api`; en Cloudflare, los `CNAME` (con proxy) y los `TXT` de verificación que Railway indique, SSL *Full (strict)* (Railway documenta *Full*; si da 526, *Full* sólo para `staging.<dominio>` y `<dominio>`), `CNAME img` al bucket R2 público, regla de caché para `/api/v1/p/menu/*`, regla de límite de tasa (p. ej. 300 peticiones/min por IP) y una regla WAF que no rete `/health` ni `/ready`; sin *Bot Fight Mode* (en el plan Free no admite excepciones y reta a los runners de la prueba de humo).
5. `curl https://staging.<dominio>/health`; en GitHub, el secreto `RAILWAY_TOKEN` en el *Environment* `produccion` (sólo etiquetas `v*` y `master`), no en el repositorio.

Todo esto queda documentado paso a paso en `deploy/README.md` (T-0.7) para poder recrearlo en menos de una hora. La variante de VM está en el Anexo A.

---

## 3. Despliegue

```mermaid
flowchart LR
  A["push a master"] --> B["CI: ruff · mypy · pytest (PostgreSQL) · build PWA · presupuesto de bundle"]
  B --> C["Railway construye la imagen (staging)"]
  C --> D["comando previo: scripts/predespliegue.py"]
  D --> E["healthcheck /health → tráfico a la versión nueva"]
  E --> F["prueba de humo: /health /ready /m/<codigo-semilla>"]
  F -->|"git tag vX.Y.Z"| G["GitHub Actions: railway up --environment produccion"]
```

- **Migraciones compatibles hacia atrás** (expandir → usar → contraer): primero se agrega la columna o tabla, se despliega el código que la usa, y sólo en una versión posterior se borra lo viejo. Así un *rollback* de la imagen nunca choca con el esquema.
- **Rollback:** en el panel de Railway, **Deployments → ⋮ → Rollback** del despliegue anterior (restaura imagen **y variables**: si se rotó un secreto entre medias, reactiva el viejo; y desaparece pasada la retención de imágenes del plan), o `deploy.yml` a mano con la etiqueta anterior (no toca variables; el comando previo `scripts/predespliegue.py` no migra si la base va por delante). Un clic, menos de un minuto. `railway redeploy` **no** sirve: repite el último despliegue. Producción sólo se despliega desde etiquetas sobre `master`. Se documenta en `deploy/README.md`.
- **Secretos de CI:** sólo `RAILWAY_TOKEN`, en el *Environment* `produccion` de GitHub (no del repositorio). Las variables de la aplicación viven en Railway.
- **Desde el teléfono:** el panel de Railway permite ver logs, reiniciar y hacer rollback desde el navegador del teléfono; GitHub Actions permite relanzar el despliegue a producción.
- **Staging desde la sesión maestra (T-0.9):** la maestra opera el *environment* `staging` sin el panel con `uv run python scripts/railway.py` (skill `/railway`): qué rama sigue cada servicio y cómo terminó su último despliegue (`estado`), historial y logs de un despliegue, variables **no secretas** (leerlas, y corregir una al valor que la guía fija para staging), redesplegar `api` o `respaldo` y estado del dominio. Usa un *project token* de Railway limitado a `staging`, guardado como *network secret* del entorno de nube y nunca en el repositorio ni en un chat. **Producción queda fuera a propósito:** el script se niega con un token de otro environment, y una versión sólo llega a producción por el PR de `VERSION` y la aprobación de Calvin en GitHub. Lo que no cubre (la rama que sigue un servicio, sellar un secreto, dominios, rollback) sigue en el panel. Detalle en `deploy/README.md` §6.
- **Variante VM (Anexo A):** imagen en GHCR (la publica `deploy.yml` en cada etiqueta `v*`) → `ssh` → `compose pull` + migrador → `compose up -d --wait`; rollback `IMAGEN_TAG=<sha-anterior> docker compose up -d`.

---

## 4. Respaldos y restauración

| Qué | Cómo | Cuándo |
|---|---|---|
| Base de datos | Contenedor `respaldo` con `pg_dump -Fc` de cada base → R2 privado (`respaldos/<entorno>/<fecha>.dump.age`), cifrado con `age` | **Cada hora**, en el minuto 0 (`0 * * * *`; decisión B24). Se guardan todos los de las últimas 48 horas y, de antes, uno por día (el de las 04 UTC o, si falta, el primero) durante 30 días: los poda el propio servicio (`deploy/respaldo/README.md`), y la regla `respaldos-90-dias` del bucket borra lo que se le escape |
| Copias dentro de Railway (opcional; **no consta que estén encendidas**) | Copia del disco (*volume backup*) y recuperación a un minuto exacto (PITR), sin montar `wal-g`. Qué dan, qué cuestan y qué falta aclarar: `deploy/README.md` §8.13 | Lo decide Calvin: tienen costo |
| Fotos y PDFs | Ya están en R2 (durable por diseño); *versioning* del bucket activado | — |
| Configuración | `deploy/` en git; `.env` copiado a un gestor de contraseñas | Al cambiar |
| **Prueba de restauración** | `scripts/restaurar.sh <fecha>` baja el respaldo, lo descifra por tubería y lo restaura en una base temporal vacía, y dice la revisión de Alembic y las filas por tabla (así se comprueba que **los datos** volvieron); una segunda restauración con `--sin-datos` (esquema y `alembic_version`) es la base donde corre `pytest tests/integration -q` (las pruebas suponen una base vacía: sobre la copia con datos fallan 37 de 2,895; así se comprueba que **el esquema** del respaldo es el que espera el código). Pasos: `deploy/README.md` §7 | **Mensual**, con registro en `docs/plan/perf/restauraciones.md` |

**Volver a poner producción en marcha** desde una copia: `deploy/README.md` §8, clic a clic. Siempre en una base nueva al lado de la de antes, que no se toca.

| Objetivo | Valor | De dónde sale |
|---|---|---|
| Cuánto se puede perder (RPO) | ≤ 1 h si se restaura antes de 48 h, 2 h si falló el último respaldo; después, ≤ 24 h (con el horario de cada hora puesto en el panel). Con PITR encendido, minutos (Railway no publica una cifra) | La frecuencia del respaldo; [documentación de Railway](https://docs.railway.com/volumes/point-in-time-recovery), leída el 22 de diciembre de 2026 |
| Cuánto se tarda en volver (RTO) | ≤ 2 h con la laptop ya preparada | **[supuesto]** hasta el ensayo de Calvin en staging. Lo medido es la parte de la máquina: restaurar 171 MB tarda 51 s con 100 ms de distancia, y encender la aplicación, 1 a 2 min (`deploy/README.md` §8.11, [`perf/restauraciones.md`](perf/restauraciones.md) §5) |

### 4.1 Fotos sin dueño en R2

Desde T-4.44 las fotos que no usa ningún platillo ni ningún logo se borran solas a los 35 días (03 §7). Las que ya estaban sueltas antes no: nadie las anotó. `scripts/fotos_sin_dueno.py` dice cuántas son y cuánto pesan, y con esa cifra se decide qué hacer. **Sólo cuenta: no borra nada ni tiene con qué, y no dice cuáles son.**

Se corre **dentro** del contenedor de la API, como el reporte semanal: los pasos 1 a 3 de «Antes de la primera vez» de §10 (con una versión que lleve T-4.44) dejan lista la laptop. Contra **staging**, en la carpeta enlazada:

- **Windows (PowerShell):**

  ```powershell
  [Console]::OutputEncoding = [Text.Encoding]::UTF8
  railway ssh -i "$HOME\.ssh\railway" -e staging -s api -- /app/.venv/bin/python /app/scripts/fotos_sin_dueno.py
  ```

- **Mac o Linux:**

  ```bash
  railway ssh -i ~/.ssh/railway -e staging -s api -- /app/.venv/bin/python /app/scripts/fotos_sin_dueno.py
  ```

Sale una tabla, y su título dice de qué environment es. La cifra que se busca es la de «Sin dueño», y dentro de ella la de más de 35 días. Al terminar, `railway logout`.

| Si dice | Qué pasa |
|---|---|
| `Faltan N: …` | Un platillo o un logo nombra una foto que no está en R2: el comensal no la ve. Avisa a la maestra. |
| `El almacén no respondió (…)` | R2 no contestó o rechazó las llaves. Vuelve a probar en unos minutos. |
| `La base no respondió (…)` | No llegó a la base. Igual. |
| `R2_ENDPOINT o DATABASE_URL no es una dirección válida.` | Una de las dos está mal escrita en el servicio. Avisa a la maestra. |
| `Faltan variables de la API o no valen: …` | Lo mismo que en §10: no lo arregles copiando valores. |

Dato por conseguir: la cuenta de staging y la de producción. Se anotan aquí con su fecha.

---

## 5. Monitoreo y alertas

| Señal | Herramienta | Alerta |
|---|---|---|
| `/health` desde fuera, cada minuto (decisión B18 de Calvin del 20 de diciembre de 2026) | HetrixTools (gratis, 4 ciudades, staging y producción) y el monitor de caídas de Sentry (gratis, uno: producción) | Telegram y correo (HetrixTools) y correo (Sentry). Criterio de T-4.2: el aviso en ≤ 3 min [supuesto: ≈ 2 min con 2 ciudades o 2 fallos seguidos; **dato por conseguir:** los minutos que mida Calvin en la prueba de la caída, `deploy/railway/README.md` §L, punto 4, paso 3] |
| Errores 5xx y excepciones (API y PWA) | Sentry (plan gratis; sin IP ni datos personales: `app/core/observabilidad.py`) | correo al primer error nuevo; umbral de 10/min |
| Disco, memoria, CPU de la VM | Agente del proveedor o `node_exporter` + alerta por correo | disco > 80 % |
| Comandas sin atender > 10 min (G1) | Consulta programada en la API, cada 5 min (`app/services/alertas.py`; un solo worker revisa; lo decidido vive en `aviso_comanda`, 48 h) | **Al personal en turno**, a los 10 minutos, en los aparatos con los avisos activados. **Al dueño**, en sus teléfonos conectados, a los 25; a los 10 si nadie del personal puede recibirla (sólo cuenta aquel a quien el servicio le aceptó el aviso). Suena en cada revisión hasta que un teléfono la enseña, alguien la atiende o pasan 6 h (ADR-025 §5 y §10; necesita `AVISOS_LLAVE`). **A Carta, por Sentry**, una vez cada 24 h: `restaurante sin ninguna vía para sus avisos`, con el id del restaurante, si no hay por dónde avisarle (10 por revisión como mucho [supuesto]; los demás, en la siguiente); y, con el correo apagado o sin `ALERTAS_CORREO_PARA`, `comandas sin atender en varios restaurantes a la vez` si parece un fallo de la plataforma (y antes de las 24 h si son al menos el doble que en el último). Un servicio de notificaciones que falla es `notificación no aceptada: <servicio>: <qué contestó>`, uno por hora y tipo, con cuántos envíos de cuántos; `sin respuesta` es un plazo vencido suelto; `no contesta`, 8 seguidos: no se le llama más en esa revisión. **El correo está apagado (B31).** Si se enciende, sale a los 4 minutos de sonarle al dueño si ningún teléfono suyo la confirmó, o en la misma revisión si no tiene ninguno: por Resend con dos destinos (decisión B17, T-4.29): **a cada restaurante, sólo las suyas**, en el correo de Ajustes (`restaurante.email`), sólo si está comprobado (T-4.58; sin eso no hay aviso; en 24 h corridas y por proceso que revise, 24 a cada uno, 24 entre los de una misma cuenta y 80 entre todos [supuestos], y siempre el primero de cada uno); **a Carta** (`ALERTAS_CORREO_PARA`), un resumen sin mesas ni nombres con comandas sin atender en ≥ 2 restaurantes y en la mitad o más de los que tienen mesas abiertas con movimiento en las últimas 6 h [supuesto]. Un fallo de la cuenta de Resend corta la revisión con un evento de Sentry (el mismo fallo, como mucho uno por hora) y deja en el log cada comanda que no pudo salir (`CORREO_EN_PAUSA`); el de una dirección no detiene a los demás. El plan gratis de Resend deja 100 correos al día: `deploy/railway/README.md` §L, punto 3 |
| Importaciones fallidas | Sentry + consulta diaria | — |
| Cartas importadas que no se dejan borrar: las confirmadas a los 90 días (T-4.72) y las que nadie confirmó a los 30 (T-4.80) | El log de **api**: `importaciones de hace más de 90 días: N borradas, M para otra vuelta; K ya no estaban; <clase del error>: n`, y la misma línea con `importaciones sin confirmar de hace más de 30 días` (`purga_importaciones.py`). Una vez al día, `importaciones sin confirmar que quedan`, por estado y con la fecha de la más vieja: si pasa de 30 días, esa purga está parada | — (sólo el log). Si M no baja de un día a otro, el aviso de privacidad no se está cumpliendo. `ErrorAlmacen` es que R2 rechazó o no se alcanzó (la llave, el bucket, la red); `TimeoutError`, que R2 está lento o colgado; «… de la base», que el archivo ya se borró y la fila no (o, en las de 30 días, que no se pudo ni apartar), y otra vuelta sigue; `ClaveAjena`, una fila cambiada a mano que nombra un archivo que no es el suyo, y se revisa antes de tocar nada. **«Ya no estaban» en WARNING** (ninguna de dos o más) suele ser que se busca donde no es: **antes de cambiar `R2_BUCKET_PRIVADO` o `R2_ENDPOINT` se mueve `importaciones/` al sitio nuevo**; si ya se cambió, las cartas siguen en el de antes y hay que borrarlas ahí. También sale una vez después de una caída de la base o de restaurar un respaldo |
| Respaldos que dejan de salir (T-4.66) | La API lista `respaldos/<entorno>/` en R2 cada hora (`app/services/respaldos.py`; sólo el worker que revisa G1; sólo en staging y producción). Cuando todo va bien, el log de **api** dice una vez por hora `respaldos: al día (el último llegó el …)` | **a Carta**: evento de Sentry y correo a `ALERTAS_CORREO_PARA` si el último tiene más de 3 horas [supuesto] o van 3 horas sin poder mirar; se repite cada 24 horas y avisa al volver. Qué hacer: `deploy/railway/README.md` §L, punto 12 |
| Peticiones por ruta y latencias | `GET /metrics` (token `METRICAS_TOKEN`; por worker, ventana de 5 min, p50/p95/p99 por plantilla de ruta) | — |
| Avisos de comandas (T-4.61) | `GET /metrics`, clave `avisos`: del personal y del dueño, cuántos aceptó el servicio (`enviadas`), cuántos enseñó un teléfono (`confirmadas`) y cuántos pasaron a correo; por worker, desde que arrancó, sin nombrar a nadie. Envía el worker que revisa y confirma cualquiera: se suman los dos | — |
| Logs | JSON por línea con `request_id`, `restaurante_id`, plantilla de ruta, latencia; `docker logs` con rotación 7 días; Caddy access log 30 días | — |
| Costo | Alertas de presupuesto en Cloudflare y en la consola de Claude (p. ej. 20 USD/mes) | correo |

---

## 6. Lista de verificación de seguridad antes del primer restaurante

Qué frena hoy cada ataque básico y qué tarea cierra cada hueco: [`seguridad/2026-12-13-lista-basica.md`](seguridad/2026-12-13-lista-basica.md).

**Cuentas**
- [ ] 2FA en GitHub, Cloudflare, Railway (o el proveedor de VM), Google/Firebase, consola de Claude, registrador del dominio
- [ ] Llave SSH única; root deshabilitado; `fail2ban` activo
- [ ] Cuenta de servicio aparte para GitHub Actions con el mínimo acceso
- [x] Protección de `master` en GitHub: PR con la CI en verde (los siete jobs de `.github/rulesets/master-protegida.json`; la regla viva los exige, leído el 22 de diciembre), sin push forzado ni borrado (Calvin, 15 de diciembre; `comprobar_paneles.py`)
- [ ] Repositorio privado con la primera versión que sale a restaurantes (decisión de Calvin del 13 de diciembre); mientras sea público, *secret scanning* con *push protection*
- [ ] Tope de gasto mensual en la consola de Claude
- [ ] Llave de Firebase restringida a los dominios de Carta

**Servidor**
- [ ] `ufw` sólo 22/80/443; PostgreSQL y la API sin puertos publicados fuera de la red de Compose
- [ ] En Railway: Postgres sin proxy TCP público (sólo red interna)
- [ ] Actualizaciones automáticas de seguridad activas
- [ ] `.env` con permisos 600; sin secretos en imágenes ni en logs
- [ ] Usuarios de base separados (migrador / app / lector)

**Aplicación**
- [x] HSTS, CSP sin `unsafe-inline`, `nosniff`, `Referrer-Policy`, `Permissions-Policy` verificados con `curl -I` (staging, 16 de diciembre, T-4.1; en toda respuesta de la API, también los 413, 429 y 403 nuevos: `tests/integration/test_cabeceras.py` y `test_seguridad_headers.py`). Producción: pendiente de la maestra con el mismo `curl -I`
- [x] Cookies `HttpOnly; Secure; SameSite=Lax` (`SameSite=Strict` las del aparato y la línea del panel), con prueba de atributos por cookie (`test_token_invitado.py`, `test_entrar.py`, `test_op_entrar.py`, `test_aparatos_personal.py`, `test_admin_eventos.py`); además, toda escritura de `/p` y `/op` de otro origen da 403 `ORIGEN_NO_PERMITIDO` (T-3.4, T-4.1)
- [x] La API se niega a arrancar en producción con `SECRET_KEY` por defecto o corto (y la imagen sin `ENTORNO` arranca como producción: T-4.10)
- [x] Prueba parametrizada "otro restaurante → 404" en verde para todos los endpoints `/op` y `/admin` (y `/p`): `tests/integration/test_aislamiento.py`, generada del contrato (T-4.1)
- [x] Límite de intentos de PIN probado; mensaje uniforme (T-3.4, `test_op_entrar.py`; sin aparato autorizado no se prueba ningún PIN, T-3.27); los cambios de PIN del dueño, 10 por minuto (T-4.1)
- [x] Validación de archivos por contenido (PDF, JPG, PNG, HEIC); límites de tamaño (T-1.4, T-1.9; tope global del cuerpo antes de leerlo, T-4.1)
- [x] Límites de tasa activos en Cloudflare y en la API (API: comensal T-2.3, personal T-3.4, operador T-4.1, cuota diaria de importaciones y tope de restaurantes por cuenta T-4.1; Cloudflare: 300 por 10 s por IP, valor final en T-4.4)
- [x] `pip-audit` y `npm audit` sin vulnerabilidades altas; Dependabot activo (`pip-audit` ya corría en la CI; T-4.10 añadió `npm audit --audit-level=high` en el job `frontend` y Dependabot para `uv` y `npm`)
  - **Si `npm audit` se pone en rojo** (un aviso nuevo `high` o el registro caído ponen en rojo todos los PR, también los ajenos), lo resuelve la sesión maestra: subir la dependencia afectada (`npm audit fix`, o la versión que dice el aviso), o fijar la transitiva con `overrides` en `frontend/package.json`; si sólo es el registro (error de red, no un aviso), reintentar el job. Nunca bajar el umbral ni saltar el paso para que pase.
  - **Si `pip-audit` se pone en rojo**, igual: la sesión maestra sube la dependencia. **Un aviso sin versión corregida** admite una excepción sólo si se cumplen las tres: (1) ninguna versión publicada lo arregla; (2) Carta no usa lo que falla; (3) la aprueba Calvin en el registro de decisiones. Se escribe con `--ignore-vuln <id>` para ese aviso y nada más, y con su fila en `tests/unit/test_auditoria_dependencias.py`, que falla si la dependencia cambia de versión o si el código empieza a usar lo afectado. Vigente: `GHSA-rr9w-vmjp-9cg9` (Pillow 13.0.0, `ImageMath`), decisión D15 del 22 de diciembre de 2026, hasta Pillow 13.1.0.
  - **Estado al 13 de diciembre de 2026:** `npm --prefix frontend audit --omit=dev` da 0 vulnerabilidades (lo que se sirve al comensal no lleva ninguna); `npm audit` a secas cuenta 4 moderadas, todas de desarrollo y de una sola cadena (`glob` y `minimatch`, y por depender de ellas `workbox-build` y `vite-plugin-pwa`), que Dependabot propondrá.

**Datos y legal**
- [ ] Aviso de privacidad y términos publicados; página "Acerca de"
- [ ] Ningún dato sensible del comensal en servidor (verificado en el esquema)
- [ ] Acuerdo de piloto firmado

**La noche de La Ceiba, antes de cada versión (T-4.67)**
- [ ] `node frontend/scripts/noche.mjs` en verde sobre lo que se va a publicar, y su resultado (semilla, huella, duración) en la descripción del PR de `VERSION`: dieciséis teléfonos a la vez contra una copia local, con ocho tropiezos; comprueba la cuenta contra la base, los errores de consola y red, la accesibilidad grave y que no guarde secretos. Cómo se corre: `/orquestar`; qué hace: skill `/pruebas`.

**Operación**
- [ ] HetrixTools y Sentry (errores y monitor de caídas) recibiendo datos
- [ ] Una restauración de respaldo hecha y registrada
- [ ] El ensayo de recuperación en staging hecho y registrado (`deploy/README.md` §8.14, [`perf/restauraciones.md`](perf/restauraciones.md) §6)

---

## 7. Pruebas de carga

Procedimiento y escenarios de T-4.4 (skill `/carga`; la primera medición, local, en [`perf/2026-12-19-carga-local.md`](perf/2026-12-19-carga-local.md)). Nunca contra producción: los generadores se niegan.

1. **Sembrar.** `scripts/sembrar_carga.py` crea los restaurantes de prueba `carga-NNN` con sus mesas, su personal con PIN y un aparato autorizado, y escribe un manifiesto con esas credenciales **fuera del repositorio** (0600). En local, contra una base nueva cuyo nombre lleve `carga`; en staging lo corre **Calvin** con `ENTORNO=staging`, `--confirmo-staging` y `--base-esperada <nombre>` (se niega si la base a la que se conecta no es ésa; la sesión no tiene acceso a ella). `--solo-liberar` deja libres las mesas entre corridas y `--retirar` da de baja los restaurantes de prueba al terminar.
2. **Correr** cada escenario de [02 §10.3](02_Arquitectura_v1.md) con `node pruebas/carga/carga.mjs --escenario <escenario> --manifiesto <manifiesto>` (robots del personal y de los comensales que hacen lo que hace la app; k6 no tiene SSE y no corre en la sesión de nube). En staging, cada corrida la avisa la maestra a Calvin antes; para medir capacidad manda la IP de origen: la regla de Cloudflare corta a 300 peticiones por 10 s y los topes por IP de la app son constantes del código. Para los restaurantes de 40 mesas basta una máquina con una excepción temporal; para lo demás, varias (informe de T-4.4, «Lo que falta en staging»; cuándo se mide, registro B29).
3. **Registrar** con el generador: las líneas JSON de las corridas, `pruebas/carga/explicar.py`, `pruebas/carga/avalancha.py`, `pruebas/carga/registro.py` y `pruebas/carga/constantes.py` (los plazos y topes del código que el informe cita) van a `docs/plan/perf/<fecha>-…-datos.jsonl` y `node pruebas/carga/informe.mjs` escribe el informe (ninguna cifra a mano). En staging, la CPU y la memoria salen del panel **Metrics** de Railway.
4. Si algún objetivo falla, aplicar las palancas en orden y repetir. No se pasa a producción con un objetivo en rojo.

---

## 8. Respuesta a incidentes (runbook)

| Síntoma | Primera acción | Después |
|---|---|---|
| HetrixTools o el monitor de Sentry: caído | Desde el teléfono, `deploy/README.md` §8.1: dice si es la base, el código o Railway, y qué hacer en cada caso | Causa raíz en `docs/incidentes/` |
| **La base no contesta, se borró, o los datos están mal** | No borrar nada ni pulsar **Restore**. `deploy/README.md` §8.1 | §8.10 de la misma guía, antes de borrar la base de antes |
| Errores 5xx en Sentry tras un despliegue | *Rollback* a la imagen anterior | Arreglar en rama, pasar CI, redesplegar |
| Resumen de comandas sin atender (G1) en varios restaurantes (correo, o Sentry con el correo apagado) | A quien tiene por dónde ya le llegó su aviso: no se le llama. Revisar Sentry y `/health`: puede ser un fallo de Carta | Revisar logs de `/op/mesas` y las líneas `G1:` (llevan el `restaurante_id`) |
| `restaurante sin ninguna vía para sus avisos` en Sentry | Llamar al dueño: que conecte su teléfono en Ajustes → Avisos, o que alguien del personal active los avisos en su aparato | El id del mensaje es el del restaurante. No se repite en 24 h aunque siga igual |
| `notificación no aceptada` en Sentry | Un `403` es la llave (`AVISOS_LLAVE`): ningún teléfono se borra, y vuelven a sonar al corregirla. `429` o `5xx`, el servicio de Google, Apple o Mozilla: Carta reintenta sola | — |
| Disco de la base lleno | `deploy/README.md` §8.2, paso 4 (**Live Resize**) | Alerta más temprana |
| Sospecha de fuga de datos o abuso | Revocar: rotar `SECRET_KEY` (invalida cookies), desactivar al personal afectado, bloquear IP en Cloudflare | Procedimiento de `08_Security_Compliance.md` §8; notificar en ≤ 72 h si hubo datos personales |
| La API de Claude falla | Las importaciones quedan `pendiente` y se reintentan; el resto del sistema no depende de ella | — |
| Cloudflare caído | La aplicación sigue viva en Railway pero no se alcanza; esperar (histórico: minutos) | — |

Todo incidente se registra en `docs/incidentes/AAAA-MM-DD-titulo.md`, aunque no haya afectado a nadie.

---

## 9. Alta de un restaurante piloto (procedimiento)

1. Visita: medir señal en el local con el teléfono (S2); acordar quién será capitán; firmar el acuerdo de piloto.
2. El operador entra a `panel.<dominio>` con Google, crea el restaurante, sube el PDF y revisa el borrador (cronometrar: S4).
3. Fotos: tomar 5–8 platillos con la guía (Top 3 del chef, los más vendidos); subirlas desde el teléfono.
4. Mesas: crear las mesas, imprimir el PDF de QR en un papel grueso o acrílico (lección: el QR debe mostrar el nombre del restaurante y "Carta", nunca un subdominio raro).
5. Personal: dar de alta a cada mesero con su PIN; probar la entrada en sus teléfonos.
6. Ensayo con dos teléfonos (iPhone y Android): escanear, armar orden en grupo, confirmar, ver la comanda en el teléfono del mesero, atender, servir, liberar.
7. Primera semana: visita el día 2 y el día 7; reporte semanal (§10).

---

## 10. Reporte semanal del piloto

`scripts/reporte_semanal.py --restaurante <slug> [--semana 2026-W47] [--mesas-servidas N]` imprime un Markdown con las cuentas de la semana, M1–M4 y G1, los platillos más vistos, los más pedidos, los más vistos que nadie pidió y las horas pico, cada número con su definición en una línea. Sin `--semana` es la última semana que ya terminó, de lunes a domingo, en la zona del restaurante. Lo que no tiene datos lo dice con palabras. Los errores de la semana no están en la base: la última sección dice dónde verlos en Sentry. **No escribe archivos:** son datos del negocio de otro y este repositorio es público, así que se guarda fuera de él y se envía al restaurante.

**Contra producción se corre dentro del contenedor de la API**, con `railway ssh`. Así la dirección de la base, que lleva su contraseña, nunca llega a la laptop. Por lo mismo **no uses `railway run`**: ese comando trae las variables del servicio a tu computadora y corre ahí ([docs.railway.com/cli/run](https://docs.railway.com/cli/run), leído el 22 de diciembre de 2026). Tampoco copies `DATABASE_URL` del panel. El guion abre una sola conexión, de sólo lectura y con plazo, y la suelta al terminar.

**Lo que esto deja en tu laptop** (páginas de Railway leídas el 22 de diciembre de 2026):

- `railway login` guarda una credencial de tu cuenta y [`railway logout`](https://docs.railway.com/cli/logout) la borra: por eso el último paso de cada semana es cerrar la sesión.
- [`railway link`](https://docs.railway.com/cli/link) guarda en la carpeta el proyecto, el environment y el servicio, y [`railway ssh`](https://docs.railway.com/cli/ssh) los usa cuando no se los dices. La carpeta se enlaza a **staging**: un comando incompleto cae ahí, y sólo el del paso 5, que lleva `-e produccion`, llega a producción.
- La llave SSH queda registrada en tu cuenta y sirve para entrar a los contenedores **aunque hayas cerrado la sesión del CLI**. Por eso lleva contraseña. Si pierdes la laptop, bórrala desde otra con `railway ssh keys remove`.

Antes de la primera vez:

1. La versión de producción tiene que llevar T-4.6. Si no la lleva, el paso 5 dice que no encuentra el archivo. **El primer reporte es el de la primera semana, de lunes a domingo, que empezó ya con `v0.3.0`.** Con `v0.2.0` nadie podía atender una comanda en Carta, y G1 las cuenta todas como «sin atender» (`metricas.consulta_g1`, T-4.73). Si se publica un miércoles, esa semana no se manda. Lo mismo con una semana en que hubo que volver a `v0.2.0`.
2. Instala el [CLI de Railway](https://docs.railway.com/cli) y corre `railway login`: abre el navegador para entrar con tu cuenta. El token de proyecto de GitHub no sirve para `ssh`. Después crea una llave sólo para esto y regístrala. El primer comando te pide una contraseña dos veces: ponla, no la dejes vacía.
   - **Windows (PowerShell):**

     ```powershell
     ssh-keygen -t ed25519 -f "$HOME\.ssh\railway"
     railway ssh keys add --key "$HOME\.ssh\railway.pub" --name laptop
     ```

   - **Mac o Linux:**

     ```bash
     ssh-keygen -t ed25519 -f ~/.ssh/railway
     railway ssh keys add --key ~/.ssh/railway.pub --name laptop
     ```

3. En una carpeta **fuera del repositorio**, corre `railway link` y elige el proyecto `carta`, el environment **`staging`** y el servicio `api`.

Cada semana, el lunes, para la semana que terminó:

4. Pregunta al restaurante cuántas mesas sirvió en total esa semana, con o sin Carta (su punto de venta o sus notas de papel). Es el denominador de M1. Si no lo sabe, quita `--mesas-servidas` y M1 dirá «sin datos».
5. En la misma carpeta, con `railway login` si cerraste la sesión, cambia el slug, el número y el nombre del archivo. Te pide la contraseña de la llave. Para otra semana, añade por ejemplo `--semana 2026-W47`.
   - **Windows (PowerShell):**

     ```powershell
     [Console]::OutputEncoding = [Text.Encoding]::UTF8
     railway ssh -i "$HOME\.ssh\railway" -e produccion -s api -- /app/.venv/bin/python /app/scripts/reporte_semanal.py --restaurante la-ceiba --mesas-servidas 120 | Out-File -Encoding utf8 reporte-la-ceiba.md
     ```

   - **Mac o Linux:**

     ```bash
     railway ssh -i ~/.ssh/railway -e produccion -s api -- /app/.venv/bin/python /app/scripts/reporte_semanal.py --restaurante la-ceiba --mesas-servidas 120 > reporte-la-ceiba.md
     ```

6. Abre el archivo: empieza por «# Reporte semanal de» y el nombre del restaurante, y debajo dice qué semana es. Léelo antes de enviarlo.
7. Corre `railway logout`.

| Si dice | Qué pasa |
|---|---|
| `No hay ningún restaurante con el slug …` | El slug es lo que va al final de la entrada del personal (`/staff/<slug>`), en el panel, en Ajustes; revísalo. |
| `La semana … todavía no empieza.` | Es una semana futura. La que está en curso sí sale, con el aviso de que sus números van a cambiar. |
| `La base no respondió (…)` | No llegó a la base. Vuelve a probar en unos minutos; si sigue igual, avisa a la maestra. |
| `No pudimos calcular el resumen a tiempo; …` | La base tardó más de 10 segundos en una consulta. Vuelve a probar cuando el restaurante no esté en servicio. |
| `Faltan variables de la API o no valen: …` | La sesión de `railway ssh` no trae las variables del servicio (abajo). |

**Por confirmar la primera vez**, y mejor contra staging (el mismo comando con `-e staging`): la documentación de Railway no dice si la sesión de `ssh` trae las variables del servicio, ni si la salida llega limpia a un archivo cuando la llave pide contraseña. Si las variables no llegan, el guion dice cuáles faltan y no imprime nada más; no lo arregles copiando la URL: se avisa a la maestra. Dato por conseguir: el resultado de esa primera corrida, que se anota aquí.

**Con pocas mesas, el reporte habla de alguien.** No lleva nombres ni ids, pero lo que se vio en una sola mesa es lo que vio esa mesa, y quien la atendió sabe quién era. Con menos de 5 mesas con visita en la semana [supuesto, `MESAS_PARA_LAS_VISTAS`], M2, los más vistos y los más vistos que nadie pidió dicen «muy pocas mesas con visita para mostrarlo sin señalar a nadie». Lo demás (cuentas, M1, M3, M4, G1, lo pedido y las horas) sale siempre: es la operación que el restaurante ya ve.

---

## Anexo A — Variante de VM con Docker Compose (ADR-012)

Se adopta cuando la factura de Railway supere ~40 USD/mes sostenidos o se quiera control total. Todo está en `deploy/vps/` desde T-0.6.

1. Cuenta en el proveedor con 2FA (Hetzner, Vultr en Ciudad de México o DigitalOcean). Llave SSH propia; la contraseña de root se desactiva.
2. VM Ubuntu LTS, 2 vCPU / 4 GB, con `deploy/vps/cloud-init.yml`: crea el usuario `carta`, instala Docker, `ufw` (22, 80, 443), `fail2ban`, actualizaciones automáticas, y clona `deploy/vps/` en `/opt/carta`.
3. `/opt/carta/.env` (permisos 600) con las variables de `.env.example` más `IMAGEN_TAG`.
4. Cloudflare: registros `A` para `@` y `staging` apuntando a la VM con proxy activado; el resto igual que en §2.
5. `docker compose up -d` (Caddy sirve HTTPS y hace proxy a la API; PostgreSQL y `respaldo` en la misma red interna); dos stacks `-p carta-staging` y `-p carta-prod` comparten la instancia de PostgreSQL con dos bases y dos usuarios.
6. Despliegue: `.github/workflows/deploy-vps.yml` (imagen en GHCR → `ssh` → migrador → `compose up -d --wait`); rollback con `IMAGEN_TAG` anterior.
7. Respaldos y monitoreo: idénticos a §4 y §5; además, alerta de disco de la VM.
