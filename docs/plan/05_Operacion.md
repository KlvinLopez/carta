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
| Cuánto se puede perder (RPO) | ≤ 1 h si se restaura antes de 48 h, 2 h si falló el último respaldo; después, ≤ 24 h. Con PITR encendido, minutos (Railway no publica una cifra) | La frecuencia del respaldo; [documentación de Railway](https://docs.railway.com/volumes/point-in-time-recovery), leída el 22 de diciembre de 2026 |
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

**Staging, 31 de diciembre de 2026: 0 archivos** (la corrió Calvin desde su laptop; ningún platillo ni logo tenía foto). Dato por conseguir: la de producción, con el primer restaurante. Se anota aquí con su fecha.

---

## 5. Monitoreo y alertas

| Señal | Herramienta | Alerta |
|---|---|---|
| `/health` desde fuera, cada minuto (decisión B18 de Calvin del 20 de diciembre de 2026) | HetrixTools (gratis, 4 ciudades, staging y producción) y el monitor de caídas de Sentry (gratis, uno: producción) | Telegram y correo (HetrixTools) y correo (Sentry). Criterio de T-4.2: el aviso en ≤ 3 min **Medido por Calvin en staging el 30 de diciembre de 2026: 1 minuto en avisar de la caída y 1 en avisar de la vuelta** (HetrixTools; el monitor de Sentry, que mira producción, no se ha medido) |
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
  - **«Lint, tipos, pruebas y auditoría» junta a «Pruebas, parte 1 de 2» y «parte 2 de 2»** (T-4.74): la regla sigue exigiendo el mismo nombre, que corre siempre y es rojo si una parte falló, se canceló o se saltó, o si entre las dos no corrieron, por id, todo lo recogido. El porqué de un rojo está en la parte.
  - **El trabajo de WebKit guarda los paquetes de apt** por versión de la imagen del runner (T-4.74): con lo guardado se instalan con `dpkg`, sin salir a la red (con `apt` un paquete igual al del espejo se vuelve a bajar); sin ello prueba el espejo de GitHub 4 min y después `archive.ubuntu.com` 5 min. Si lo guardado no sirve (roto, incompleto o viejo), esa misma corrida va al espejo y guarda un juego nuevo: no hay que borrar ninguna caché. Si sale en rojo en el paso de Playwright, no alcanzó ninguno de los dos o WebKit no se instaló: no es el código del PR.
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
| Sospecha de fuga de datos o abuso | Revocar: rotar `SECRET_KEY` (invalida cookies), desactivar al personal afectado, bloquear IP en Cloudflare | Procedimiento de `08_Security_Compliance.md` §8; si hubo datos personales, avisar en ≤ 72 h con el correo de §12 |
| Alguien reclama una foto o un texto como suyo | `deploy/README.md`, «Quitar una foto o un texto que alguien reclama como suyo»: se quita del menú, de R2 y de la copia de Cloudflare | Avisar al restaurante; entre 10 y 15 días hábiles para regresarla si contesta |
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
2. Instala el [CLI de Railway](https://docs.railway.com/cli) y corre `railway login`: abre el navegador para entrar con tu cuenta. El token de proyecto de GitHub no sirve para `ssh`. Después crea una llave sólo para esto y regístrala. El primer comando te pide una contraseña dos veces (`Enter passphrase`): **la inventas tú**, no la dejes vacía y guárdala en tu gestor. Al escribirla no se ve nada. Lo que imprime después (la huella `SHA256:…` y un dibujo) no es la contraseña ni un secreto. Si no sabes si le pusiste una, `ssh-keygen -p -f "$HOME\.ssh\railway"` pide `old passphrase` sólo si la tiene.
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
5. En la misma carpeta, con `railway login` si cerraste la sesión, cambia el slug, el número y el nombre del archivo. **El slug no es el nombre del restaurante:** es lo último del enlace «Entrada del personal», en Ajustes, siempre en minúsculas (`…/staff/mi-taqueria` → `mi-taqueria`). Te pide la contraseña de la llave. La primera vez pregunta si confías en `ssh.railway.com`: contesta `yes`. Para otra semana, añade por ejemplo `--semana 2026-W47`.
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

**Confirmado contra staging el 31 de diciembre de 2026** (Windows, el CLI de Railway y la llave con contraseña): la sesión de `ssh` sí trae las variables del servicio, y el reporte sale entero y con sus acentos en la pantalla. Antes escribe `DATABASE_URL sin driver asíncrono; se usa postgresql+asyncpg://`: es un aviso, no un error. Con `Out-File` el archivo queda limpio: ni ese aviso ni los de `ssh` se cuelan. **Falta ver** el reporte de un restaurante con mesas: el de la prueba no tenía ninguna. Si algún día faltan variables, el guion dice cuáles y no imprime nada más; no lo arregles copiando la URL: se avisa a la maestra.

**Con pocas mesas, el reporte habla de alguien.** No lleva nombres ni ids, pero lo que se vio en una sola mesa es lo que vio esa mesa, y quien la atendió sabe quién era. Con menos de 5 mesas con visita en la semana [supuesto, `MESAS_PARA_LAS_VISTAS`], M2, los más vistos y los más vistos que nadie pidió dicen «muy pocas mesas con visita para mostrarlo sin señalar a nadie». Lo demás (cuentas, M1, M3, M4, G1, lo pedido y las horas) sale siempre: es la operación que el restaurante ya ve.

---

## 11. Quitar los datos de una persona

Para cuando alguien escribe a hola@carta.cooking y pide ver o quitar lo suyo. **Antes de empezar,** acusa de recibo y revisa los plazos: [`docs/legal/como-contestar-una-solicitud.md`](../legal/como-contestar-una-solicitud.md). Aquí sólo está cómo se busca, se corrige y se quita, con `scripts/derechos.py`. No hace falta saber programar: son dos o tres líneas que se copian.

**Cuatro cosas que conviene saber antes:**

- **Buscar no cambia nada.** Quitar pide escribir `QUITAR`, y corregir, `CORREGIR`, en mayúsculas. Es de una persona a la vez.
- **¿Se cerró la terminal, o no sabes si quedó?** Corre otra vez la misma línea. Repetirla no quita nada de más y te vuelve a dar la constancia.
- **Lo quitado no vuelve.** Se quita lo que dice quién es (apodo, notas para la cocina y conteo de uso). El pedido, la cuenta y las horas se quedan, sin nombre.
- **Lo que sale en la pantalla son datos de una persona.** No lo guardes en un archivo, no le tomes captura y no lo pegues en un chat, tampoco en el de una sesión de Claude. El comando no lo escribe en ningún registro; la pantalla la limpias tú, en el último paso.

La primera vez se prepara la computadora como en §10: el CLI de Railway, la llave y la carpeta enlazada (ahí, pasos 2 y 3). La versión de producción tiene que llevar T-4.108.

### Si comió en un restaurante

1. **Abre la terminal** en la carpeta de §10. Si cerraste la sesión, `railway login`.
2. **Busca.** Cambia el restaurante, el día y la mesa por los que te dio. El restaurante es lo que va después de `/staff/` en el enlace del personal. El día es el del calendario en el restaurante. Quien llegó a las 23:50 del 3 y se fue de madrugada sale con el 3 y con el 4; quien llegó a las 0:30, sólo con el 4, aunque te diga «la noche del 3».
   - **Windows (PowerShell):**

     ```powershell
     [Console]::OutputEncoding = [Text.Encoding]::UTF8
     railway ssh -i "$HOME\.ssh\railway" -e produccion -s api -- /app/.venv/bin/python /app/scripts/derechos.py buscar --restaurante la-ceiba --dia 2027-01-03 --mesa 7
     ```

   - **Mac o Linux:**

     ```bash
     railway ssh -i ~/.ssh/railway -e produccion -s api -- /app/.venv/bin/python /app/scripts/derechos.py buscar --restaurante la-ceiba --dia 2027-01-03 --mesa 7
     ```

   Pide la contraseña de la llave y después pregunta `Apodo que usó en la mesa:`. Escríbelo y pulsa Enter: así no se queda en el historial de la terminal. ¿Salen muchas personas con el mismo apodo? Añade una hora a la que estaba ahí, con dos de margen: `--hora 21:00`. Entonces el día es el del calendario **a esa hora**: las 0:30 de «la noche del 3» son `--dia 2027-01-04 --hora 0:30`. Si no sale nadie, el comando te dice qué otro día probar.
3. **Compara** con lo que te escribió: el apodo, la hora a la que llegó y **dos cosas que pidió**. Si dos personas usaron el mismo apodo, salen las dos, cada una con lo suyo: es la que pidió lo que te dijo. **Si dudas, no quites nada:** contesta el mensaje B y pregunta.
   - **Pregúntale también si cambió de mesa, o si salió y volvió.** Para Carta, cada lugar es otra persona. El comando dice en qué otras mesas hubo alguien con ese apodo ese día: busca en cada una.
   - **En su misma mesa, mira también a los «Comensal» con número** (`--apodo "Comensal 2"`): así se llama quien no puso apodo, y quizá fue ella la primera vez.
   - Cada lugar que sea suyo se quita aparte, y cada uno da su constancia.
4. **¿Sólo pidió verlos?** Cópiale en el correo lo de esa persona y ve al paso 7.
5. **Mira qué se va a quitar.** Debajo de cada persona hay una línea que empieza con `quitar comensal-`. Repite la orden del paso 2 y, en lugar de `buscar` y lo que sigue, pega esa línea. Enseña a esa persona otra vez, sola, y todavía no cambia nada.
6. **Quítalo.** Al final, el comando te da la misma línea con `--confirmo QUITAR`. Pégala igual. Contesta `Listo. Se quitó:` y una línea que empieza con `constancia-`. **Copia la constancia** en tu hoja de solicitudes, con la fecha. No dice quién es, y es lo único que sirve para volver a quitarlo si un día se restaura una copia de antes.
7. **Cierra la ventana de la terminal** y, en otra, corre `railway logout`. Contesta a la persona con el mensaje C.

**Si dice `la mesa sigue abierta`,** todavía no se quita nada de ese lugar, aunque la persona ya se haya ido: una nota suya puede ser una alergia. Si estuvo en otra mesa que ya se liberó, lo de ésa sí se quita.

- **Espera. No llames para que la liberen mientras comen:** se cierra la mesa de todos. Si al acercarse el día 20 sigue abierta, ya nadie está ahí; entonces sí, llama ([Cómo se contesta una solicitud](../legal/como-contestar-una-solicitud.md)).
- **Mientras tanto,** copia en tu hoja la línea que empieza con `quitar` (no dice quién es) y cierra la ventana (paso 7): ahí quedan sus datos a la vista.
- **Otro día,** sigue desde el paso 5 con esa línea. Al comando le da igual que la cuenta quedara sin cobrar; en el restaurante, una mesa así sólo la libera el dueño, o el capitán si el dueño se lo permitió.

**Si sólo pide que no contemos cómo usó el menú,** mira primero tu hoja: si ya le quitaste todo, el conteo también. La búsqueda ya no la encuentra, así que no contestes que no hay datos suyos: dile que ya se quitó. Si no está en tu hoja, búscala: debajo de cada persona hay otra línea, que empieza con `quitar uso-`. Se usa igual, con los pasos 5 a 7, y da su constancia. Borra el conteo y deja el apodo, las notas y la cuenta. ¿No sale esa línea? No hay ningún conteo de esa persona. También espera a que se libere la mesa.

**Si pide corregir su apodo** y ya no está en la mesa (mientras está, lo cambia en su teléfono), búscala con los pasos 2 y 3. En lugar de la línea que empieza con `quitar`, escribe `corregir` y el número que sale en `Número:`, entero:

```text
corregir comensal-…
```

1. Pregunta `Apodo nuevo:`. Escríbelo y pulsa Enter. **Nunca lo pongas en la línea.** Vale lo mismo que en el teléfono: 24 letras como mucho.
2. Enseña a esa persona y cómo quedaría su apodo. Todavía no cambia nada.
3. Pega la línea que te da al final, con `--confirmo CORREGIR`. Pregunta el apodo otra vez y contesta `Listo. Su apodo pasó de`.
4. Copia en tu hoja el renglón que empieza con `corregido`. No lleva el apodo. Si un día se restaura una copia de antes, hay que corregirlo otra vez.

Se niega si la mesa sigue abierta, y si a esa persona ya se le quitó el apodo.

### Si es del personal de un restaurante

El responsable es su restaurante: la solicitud se le pasa a su dueño. Cuando él lo pida, primero **la da de baja** en el panel, en «Personal». Después, los mismos pasos con otra búsqueda, que pregunta el nombre completo, como lo escribió el dueño:

```text
buscar-personal --restaurante la-ceiba
```

Lo que hizo se queda, firmado por «Alguien que ya no trabaja aquí». Su PIN deja de existir. Si el restaurante ya está dado de baja, no hace falta el primer paso: su dueño no puede entrar a hacerlo. Si después se vuelve a abrir, habrá que darla de alta otra vez.

**Mira sus aparatos antes de quitar.** El dueño les pone nombre como quiere («iPhoneMarisol», «Cel de Carlitos»), y el comando no siempre los reconoce. Los enseña todos, cada uno con su código, en tres grupos:

- `Se renombran`: llevan su nombre y pasan a llamarse «Aparato».
- `Quizá suyos`: se le parecen, llevan también el nombre de alguien que sigue, o Carta no tiene un nombre con que comparar. No se tocan.
- `Los demás`: tampoco se tocan. **Léelos igual**, por si alguno es suyo.

¿Dudas de quién es uno? Pregúntale al dueño. ¿Alguno de los dos últimos grupos es suyo? Añade a la línea `--aparato` y su código, una vez por cada uno. Vale también con el restaurante dado de baja:

```text
quitar personal-… --aparato aparato-3f1c0a52
```

El comando lo pasa a `Se renombran` y te da la línea para confirmar. **La constancia sale con esos códigos al final: cópiala entera.** Si añades otro después, guarda también la nueva.

**¿Sólo pidió ver sus datos?** De los aparatos, cópiale nada más los suyos: los otros llevan nombres de otras personas.

### Si es dueño o gerente

1. Comprueba que escribe desde el correo con el que entra. Está en Firebase, en Authentication; copia de ahí su «UID de usuario».
2. **Que descargue su carta** (panel, Ajustes). Si es el único dueño de un restaurante abierto, que lo dé de baja: con él abierto y sin dueño, nadie podría administrarlo, y el comando se niega.
3. Busca. Salen todas las personas que administran o administraron ese restaurante, con su UID. La que buscas es la del paso 1:

   ```text
   buscar-dueno --restaurante la-ceiba
   ```

   ¿No creó ningún restaurante, o no sabes cuál? Con su UID también sale: `buscar-dueno --uid` y el UID.
4. **Borra su usuario en Firebase** (Authentication, los tres puntos de su renglón) **y espera una hora.** Hasta entonces la sesión que tenga abierta sigue viva y volvería a crear su cuenta.
5. Sigue los pasos 5 a 7 de arriba.

**Mira sus aparatos** como con alguien del personal: salen los de todos sus restaurantes, y también se añaden con `--aparato`. Si Google no nos dio su nombre, salen casi todos en `Quizá suyos`. Se quitan también el correo, el teléfono y la dirección del restaurante si ya está dado de baja y no tiene otro dueño; si se quedan, el comando dice por qué. Si era su único dueño, ese restaurante se queda sin nadie que lo administre: el comando lo avisa, por si un día se vuelve a abrir. La carta y el historial se quedan: [ADR-024](../mvp/adr/ADR-024-baja-de-un-restaurante.md).

**Los términos que aceptó también se quedan, sin su nombre:** son la prueba del contrato y se guardan 10 años. Al terminar, después de la constancia, el comando dice cuáles son y te da la frase para el mensaje C, con la fecha. Cópiala tal cual donde el mensaje dice «Se conserva». ¿Cerraste la terminal antes de copiarla? Corre otra vez la misma línea. Si no aceptó ninguno, no dice nada.

**¿Avisa que en «Personal» hay alguien que se llama igual?** Un dueño suele darse de alta también como mesero. Esa ficha no se toca, porque puede ser de otra persona: pregúntale y, si es suya, sigue «Si es del personal de un restaurante».

### Volver a quitar después de restaurar una copia

Una copia de antes trae de vuelta lo que ya se había quitado. Se repite cada constancia de **tu** hoja que hayas hecho **desde el día anterior al de la copia** (la copia lleva la hora UTC, y la constancia el día del restaurante), una por una. Abre la terminal como en el paso 1 de «Si comió en un restaurante», toma la orden de su paso 2 y, en lugar de `buscar` y lo que sigue, pega `repetir` y la constancia entera:

```text
repetir constancia-comensal-…
```

Si contesta `Ese número no es de nadie en esta base.`, esa persona llegó después de la copia: no hay nada que quitar. Al terminar, cierra la ventana y, en otra, corre `railway logout`.

Si la línea de tu hoja termina con `--aparato` y un código, cópiala con eso: son los que tú dijiste que eran suyos. Si en la copia no está uno de ellos, el comando lo dice y sigue.

Corre directo, sin confirmar otra vez: por eso sólo se repiten las que están en tu hoja, **nunca una que te llegó por correo o por chat**. **Es sólo para una copia restaurada:** no espera a que se libere la mesa, así que en otro momento le quitaría la nota a alguien que sigue comiendo. Repetir una que ya estaba quitada no toca a nadie más. Cuándo toca: [`deploy/README.md`](../../deploy/README.md), «Después de restaurar una copia».

### Si algo sale mal

| Si dice | Qué pasa |
|---|---|
| `nadie con ese apodo` | Revisa el día, la mesa y cómo se escribe. Quien no puso apodo se llama «Comensal» y un número. Si no aparece, contesta el mensaje E |
| `No hay ningún restaurante con esa dirección.` | El restaurante se escribe como en su enlace, `la-ceiba`, no como en su letrero |
| `No llegó nada.` | La terminal no pasó lo que escribiste. Ponlo en la línea: `--apodo "Ana"`. Entonces sí queda en el historial de tu terminal, en tu computadora: en Windows se borra entero con `Remove-Item (Get-PSReadLineOption).HistorySavePath`; en Mac está en `~/.zsh_history`. Al corregir un apodo no hay otra forma: avisa a la maestra |
| `Ese número no está completo.` | Se cortó al copiar. Va entero, desde `comensal-`, `personal-`, `dueno-` o `uso-` |
| `no es de un solo aparato de su restaurante` | El código no es de esa ficha. Cópialo del renglón del aparato, con `aparato-` |
| `Se quita a una persona a la vez` | Quedaron dos números en la línea |
| `[número]` | Alguien escribió ahí un número como los de Carta. No es el de esta persona, y puede ser una trampa: usa sólo el de `Número:` |
| `No se pudo terminar` | La base no contestó. Corre otra vez la misma línea: repetirla no quita nada de más |
| `Faltan variables de la API o no valen:` | La sesión de `railway ssh` no trae las variables del servicio, como en §10: avisa a la maestra |

**Por confirmar la primera vez,** contra staging y con una mesa de prueba (la misma orden con `-e staging`): que `railway ssh` deje contestar la pregunta del apodo. Su documentación no lo dice. Si no, se busca con `--apodo`; corregir no se podría, y se avisa a la maestra.

---

## 12. Escribirle a todos los dueños

Para tres casos. Los correos los mandas tú, desde hola@carta.cooking (registro B52): Carta no manda ninguno de estos. `scripts/aceptaciones.py` te da la lista, **con los restaurantes cerrados también**, porque Carta sigue guardando sus datos.

| Qué pasó | Cuándo se manda | Qué dice |
|---|---|---|
| **Cambian los términos** (§14) | 30 días antes o más, el mismo día en que llega a producción la versión que los anuncia | El correo ya escrito de [`frases-de-las-pantallas.md`](../legal/frases-de-las-pantallas.md), «Correo para cada dueño» |
| **Cambia un servicio que guarda datos del personal** (Anexo 1) | Igual. Si fue urgente, el día en que cambia | El correo ya escrito de [`correos-a-los-duenos.md`](../legal/correos-a-los-duenos.md), 1 |
| **Una falla afectó los datos de alguien** (§9) | En cuanto se confirme, **72 horas como máximo** | El correo ya escrito de [`correos-a-los-duenos.md`](../legal/correos-a-los-duenos.md), 2, con un texto para el personal y otro para quienes comieron. Lo que va entre llaves se llena con la maestra |

**El día en que mandas los correos es el `--anunciada-el` de esa versión** ([cómo se congela](../legal/LEEME.md)): desde ahí se cuentan los 30 días. Al congelarla deja unos días de más entre esa fecha y `--desde`, por si producción se atrasa. ¿Ya no quedan 30 días completos? No los mandes todavía: avisa a la maestra, que mueve la fecha del cambio.

La computadora se prepara como en §10 (pasos 2 y 3). La versión de producción tiene que llevar T-4.116.

1. **Abre la terminal** en la carpeta de §10. Si cerraste la sesión, `railway login`.
2. **Pide la lista.** No cambia nada.
   - **Windows (PowerShell):**

     ```powershell
     [Console]::OutputEncoding = [Text.Encoding]::UTF8
     railway ssh -i "$HOME\.ssh\railway" -e produccion -s api -- /app/.venv/bin/python /app/scripts/aceptaciones.py
     ```

   - **Mac o Linux:**

     ```bash
     railway ssh -i ~/.ssh/railway -e produccion -s api -- /app/.venv/bin/python /app/scripts/aceptaciones.py
     ```

   Sale cada restaurante con sus dueños, quién aceptó los términos y qué día, y al final los correos juntos.
3. **Busca los que faltan.** Donde dice «Su correo se busca en Firebase», Carta no sabe cuál es el de esa persona: sale un código. Pégalo en el buscador de [Firebase](https://console.firebase.google.com) → **carta-produccion** → **Authentication**, y ahí está el correo con el que entra.
4. **Escribe uno por uno, o a todos en copia oculta (CCO).** Nadie debe ver el correo de otro. El correo ya escrito lleva el nombre del restaurante: ése va uno por uno.
5. **Guarda lo que mandaste** en una carpeta «Avisos» de hola@carta.cooking: es la prueba de que se avisó, y de qué día.
6. **Cierra la ventana de la terminal** y, en otra, corre `railway logout`. La lista son datos de personas: no la guardes en un archivo, no le tomes captura y no la pegues en un chat, tampoco en el de una sesión de Claude.

| Si dice | Qué pasa |
|---|---|
| `FALTA ACEPTAR` | Nadie de ese restaurante ha aceptado los términos que hoy se piden. Su dueño lo ve en su panel; puedes recordárselo |
| `Los textos legales no están publicados` | Es lo normal antes de publicarlos (T-4.5). La lista sirve igual |
| `No tiene dueño: no hay a quién escribirle.` | Su dueño pidió que se quitaran sus datos, o alguien le quitó el acceso |
| `Correo comprobado con el botón, que puede no ser de un dueño:` | Es el del restaurante y puede ser el de su contador. Escríbele ahí **y además** a cada dueño, con el correo que salga en Firebase |
| `La base no respondió (…)` | Vuelve a probar en unos minutos; si sigue igual, avisa a la maestra |
| `Faltan variables de la API o no valen:` | La sesión de `railway ssh` no trae las variables del servicio, como en §10: avisa a la maestra |

### Antes de borrar la base de antes: guarda quién aceptó los términos

Sólo si recuperaste producción con una copia y te mandó aquí el final de [`deploy/README.md`](../../deploy/README.md) §8.10. Los §8 que se nombran aquí son de esa guía. Lo que alguien aceptó después de la hora de la copia está nada más en la base de antes. Es la prueba del contrato, y Carta promete guardarla 10 años. A la base nueva no se puede pasar: le pondría la hora de hoy. **¿La base de antes no abre?** No se pueden leer. Si todavía tiene su disco, pregúntale a la maestra antes de borrarla; si no, regresa a §8.10. Cada panel se los vuelve a pedir a su dueño.

1. **Copia la consulta.** En GitHub abre [`aceptaciones.sql`](../../deploy/recuperacion/aceptaciones.sql) → **Copy raw file**. Sólo lee, y no hay nada que cambiarle.
2. **Córrela en la base de antes:** Railway → selector en **produccion** → la tarjeta de antes, la que apuntaste en papel, **nunca la que hoy nombra `DATABASE_URL`** → **Data** → **Query** → pega → **Run**.
   - **¿`does not exist`?** Mira el valor que guardaste en §8.7, paso 3. Si termina en `/carta_restauracion_…`, esa pestaña enseña otra base: hazlo con la terminal (abajo). Si no termina así, **lee otra vez el nombre de la tarjeta: la nueva da este mismo error**. ¿La lista de §8.8 nombraba aceptaciones? Estás en otra tarjeta: búscala. ¿Es la de antes, y la lista no las nombraba, no la corriste o no te acuerdas? Esa base es de antes de que se guardara esto: no hay nada que guardar. Regresa a §8.10.
   - **¿No sale ningún renglón?** Si la lista de §8.8 nombraba aceptaciones, estás en la base nueva: repite en la otra tarjeta. Si no las nombraba, nadie había aceptado: regresa a §8.10. ¿No la corriste, o no te acuerdas? Lee otra vez el nombre de la tarjeta: si es la de antes, nadie había aceptado.
3. **Revísalos y cópialos todos.** Cada uno dice su número y cuántos son («3 de 17»), el restaurante, el número de la cuenta, la versión, su huella (64 letras y números) y la hora en UTC. No lleva nombres ni correos de personas.
   - **Mira la hora del último renglón** (réstale 6: está en UTC). ¿Es de después de que encendiste la base nueva? Estás en la nueva: repite el 2 en la otra tarjeta. ¿Es de antes de la hora de la copia, y la lista de §8.8 nombraba aceptaciones? También. ¿No la corriste, o no te acuerdas? Lee otra vez el nombre de la tarjeta. Los que la copia ya tenía también salen, y no estorban.
   - **¿No los enseña todos, o corta la huella?** Con la terminal **[ensayo]**.
4. **Mándate un correo a hola@carta.cooking** con esos renglones y el asunto «Quién aceptó los términos, base de antes», y guárdalo en la carpeta «Avisos». Ésa no se borra a los 12 meses: esto se guarda 10 años.
5. **Abre ese correo y compruébalo:** está el último («17 de 17») y ninguno viene cortado. Sólo entonces regresa a §8.10 y apaga la base.

**Con la terminal** (en lugar de los pasos 1 y 2). Haz §8.6, pasos 1, 3 y 4, con dos diferencias: todo es en la tarjeta **de antes**, y la llave y los `.env` no hacen falta (¿es la primera vez en esta computadora? De §7, sólo los pasos 1 y 2). Después, en la misma ventana:

- Escribe a qué base entras: `$BASE = "railway"`, o el nombre `carta_restauracion_…` si el valor que guardaste termina así. (Mac o Linux: `BASE=railway`.)
- Pega la orden, que sólo lee:

  ```text
  docker run --rm -e PGHOST -e PGPORT -e PGPASSWORD -e PGUSER=postgres -e PGSSLMODE=require -v "${PWD}:/repo:ro" -w /repo/deploy/recuperacion carta-respaldo psql -d "$BASE" -P pager=off -At -f aceptaciones.sql
  ```

- **¿No sale nada?** Si la lista de §8.8 nombraba aceptaciones, estás en la tarjeta nueva. Si no, lee otra vez el nombre de la tarjeta: si es la de antes, nadie había aceptado.
- **¿`relation … does not exist`?** Lee otra vez el nombre de la tarjeta y el de `$BASE`: si son los de antes, esa base es de antes de que se guardara esto y no hay nada que guardar.
- **¿`database … does not exist`?** El nombre o la tarjeta no son los de antes: revísalos.
- **¿Salen renglones?** Haz el paso 3. Si te dice que estás en la nueva, **no repitas el 2**: sigue con el renglón de abajo.
- **¿Estabas en otra tarjeta? Cierra primero la puerta de ésa: es la que usan los restaurantes** (**Settings** → **Networking** → quita **Public Access**). Después repite §8.6, pasos 3 y 4, en la de antes, y pega la orden otra vez.
- **Salga lo que salga, cierra la puerta** antes de irte: en esa tarjeta, **Settings** → **Networking** → quita **Public Access**, y cierra la ventana. Después, con renglones, los pasos 4 y 5; sin ellos, regresa a §8.10.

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
