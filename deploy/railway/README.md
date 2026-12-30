# Railway, clic por clic (T-0.7)

Guía para **Calvin**: deja `carta.cooking` y `staging.carta.cooking` funcionando en Railway, cada una con la dirección de su panel (`panel.carta.cooking` y `panel-staging.carta.cooking`). Tiempo: más o menos una hora. Railway está en inglés, así que los botones van **tal como aparecen en pantalla** (en negritas) y la explicación en español. Nada de este documento es secreto; los secretos **sólo** se pegan en el panel de Railway, nunca en el repositorio ni en un chat.

> **¿Producción perdió la base, o los datos están mal?** Esta guía no es ésa: ve a [`deploy/README.md` §8.1](../README.md#81-qué-pasó-empieza-aquí). Si alguna vez se cambió de base con ella, la de producción se llama como quedó apuntado en `docs/incidentes/`, no `Postgres`.

Quién hace qué:

- **Calvin** (esta guía): crea los proyectos de Firebase y la llave de Anthropic, los servicios en Railway, y pega las variables.
- **La sesión maestra**: crea en Cloudflare los registros DNS que Railway te muestre (paso G), la regla de caché del menú, el límite de tasa y *Always Use HTTPS*; etiqueta `v0.0.1` para el primer despliegue a producción.
- **El repositorio** ya trae el `Dockerfile`, `.railwayignore`, `.github/workflows/deploy.yml` (producción en cada etiqueta `v*`), `scripts/predespliegue.py` (las migraciones antes de cada despliegue) y `deploy/respaldo/`.

> **Por qué no hay `railway.toml`.** Railway dejó de leer `railway.toml`/`railway.json` («Config as Code») en servicios nuevos, y el 1 de diciembre de 2026 deja de leerlos en todos ([docs.railway.com/config-as-code/reference](https://docs.railway.com/config-as-code/reference)). Por eso el *healthcheck*, el comando previo y la política de reinicio se ponen en el panel (paso C). Cuando una sesión tenga la CLI de Railway, `railway config pull` puede generar `.railway/railway.ts` con lo que dejes aquí ([Infrastructure as Code](https://docs.railway.com/infrastructure-as-code)); queda anotado en `docs/plan/04_Fases_y_Tareas.md` §11.

**Una regla de Railway que conviene saber desde ya:** cada cambio que hagas (crear un servicio, pegar variables, cambiar un ajuste) queda «en espera». Arriba del lienzo aparece una franja con los cambios pendientes y un botón **Deploy**. Hasta que lo pulses, nada cambia de verdad. Si algo «no hace caso», casi siempre es eso.

---

## Antes de empezar: ten esto a mano

1. Los **dos tokens S3 de R2** que ya creaste (uno de staging y uno de producción): de cada uno, el **Access Key ID** y el **Secret Access Key**.
2. Tu **llave pública de age** ya está escrita en los bloques de abajo (es pública: no hace falta sellarla). La privada **no** se usa aquí ni se escribe en ningún lado.
3. **Dos claves `SECRET_KEY` nuevas**, una por ambiente. En Windows abre **PowerShell** (tecla Windows → escribe `PowerShell` → Enter), pega esta línea y pulsa Enter:

   ```powershell
   $b = New-Object byte[] 32; [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b)
   ```

   Sale una línea de unos 44 caracteres que termina en `=`. Cópiala a tu gestor de contraseñas como «Carta SECRET_KEY staging». Vuelve a pulsar flecha arriba + Enter para obtener otra distinta: «Carta SECRET_KEY producción». (En Mac o Linux es lo mismo con `openssl rand -base64 32`.) Nunca uses la misma en los dos ambientes.
4. El **Account ID** de Cloudflare, para armar `R2_ENDPOINT`: en [dash.cloudflare.com](https://dash.cloudflare.com) → menú izquierdo **R2 Object Storage** → **Overview** → a la derecha, el recuadro **Account Details** → **Account ID** (botón de copiar). Tu endpoint es:

   ```text
   https://<ACCOUNT_ID>.r2.cloudflarestorage.com
   ```

   cambiando `<ACCOUNT_ID>` por lo que copiaste (sin los `< >`). Es el mismo para staging y producción.
5. **Un proyecto de Firebase por ambiente** (`carta-staging` y `carta-produccion`): con él el operador entra al panel con Google o con un enlace por correo. En [console.firebase.google.com](https://console.firebase.google.com), con tu cuenta de Google:
   1. **Create a project** → nombre `carta-staging` → apaga **Google Analytics** → **Create project**. Anota el **Project ID** que aparece bajo el nombre (puede llevar un sufijo, como `carta-staging-1a2b3`): es `FIREBASE_PROJECT_ID`.
   2. Menú izquierdo **Build → Authentication → Get started** → pestaña **Sign-in method** → **Google** → **Enable** → elige el correo de soporte → **Save**. Luego **Add new provider → Email/Password** → **Enable**, y abajo también **Email link (passwordless sign-in)** → **Save**.
   3. Dentro de **Authentication**, pestaña **Settings → Authorized domains → Add domain** → `panel-staging.carta.cooking` (en el proyecto de producción, `panel.carta.cooking`): el dueño entra en la dirección del panel (T-4.39). `localhost` ya viene puesto. Para entrar en desarrollo con una cuenta de verdad, añade también `panel.localhost` en el de staging.
   4. ⚙ **Project settings → General** → abajo, **Your apps → Add app → Web (`</>`)** → apodo `Carta panel` → sin Firebase Hosting → **Register app**. Del bloque `firebaseConfig` copia cuatro valores a tu gestor de contraseñas: `apiKey`, `authDomain`, `projectId` y `appId`. Son las `VITE_FIREBASE_*` del paso C. No son secretos (viajan al navegador de cada operador), pero no hace falta pegarlos en ningún chat: van directo al panel de Railway.
   5. Repite 1 a 4 para `carta-produccion`. Opcional, más adelante: en Google Cloud → **APIs & Services → Credentials**, restringe la *Browser key* de cada proyecto a dos sitios: la dirección de su panel (`panel-staging.carta.cooking/*` o `panel.carta.cooking/*`; `carta.cooking/*` **no** la cubre y nadie podría entrar) y `<proyecto>.firebaseapp.com/*`, desde donde se abre la ventana de Google. Si `carta.cooking/*` ya estaba en la lista, déjala: hace falta hasta la mudanza y durante una marcha atrás.
6. **La llave de la API de Anthropic**, una por ambiente: con ella la aplicación lee las cartas en PDF (T-1.8 y T-1.9). En [console.anthropic.com](https://console.anthropic.com) → **Settings → API keys → Create Key** → nombre `carta-staging` → copia la llave (empieza por `sk-ant-` y sólo se muestra una vez) a tu gestor de contraseñas; otra con nombre `carta-produccion`. Hace falta saldo o un método de pago en **Billing**. Sin la llave la aplicación arranca y la importación responde «no disponible» (503); todo lo demás funciona.

---

## A. Los dos *environments*: `staging` y `produccion`

1. Entra a [railway.com](https://railway.com) → abre el proyecto **carta**. Arriba, junto al nombre del proyecto, hay un selector de *environment* que dice **production** (Railway lo crea así por defecto).
2. **Renómbralo a `produccion`**: abre **Settings** del proyecto (arriba a la derecha) → pestaña **Environments** → en la fila de `production`, el menú **⋮** → **Rename** → escribe `produccion` → confirma. Así el `RAILWAY_TOKEN` que ya guardaste sigue valiendo si lo creaste para ese environment. Si no te ofrece renombrar, crea `produccion` como en el paso 3 y en el paso F rehaces el token.
3. Crea staging: en el selector de *environment* → **+ New Environment** → **Empty Environment** → nombre `staging` → **Create**.

Desde aquí, **mira siempre el selector antes de tocar algo**: los ajustes y las variables valen sólo para el environment seleccionado. Los nombres de servicio son únicos en el proyecto, pero cada servicio sólo existe en los environments donde se creó o se importó. Empieza por **staging** (B a D) y en **produccion** (E) los importas con **Sync** y les pones sus valores.

---

## B. Base de datos de staging (`Postgres`)

1. Selector de environment en **staging**.
2. Botón **+ New** (arriba a la derecha del lienzo) → **Database** → **Add PostgreSQL**.
3. Aparece una tarjeta llamada **Postgres** con un disco debajo (el volumen: ahí viven los datos). **No le cambies el nombre**: las variables de los otros servicios la buscan como `Postgres`.
4. Pulsa **Deploy** en la franja de cambios pendientes. Espera a que la tarjeta diga **Active** (o una palomita verde).

> **Versión:** la base que crea la plantilla de Railway es **PostgreSQL 18** (no la 16 del desarrollo local). Por eso la imagen de `respaldo` lleva `pg_dump` 18 (`deploy/respaldo/README.md`).

---

## C. La aplicación de staging (`api`)

1. **+ New** → **GitHub Repo** → elige **KlvinLopez/carta**. (Si no aparece: **Configure GitHub App** y dale acceso a ese repositorio.)
2. Railway crea una tarjeta con el nombre del repositorio. Ábrela → pestaña **Settings** → en el nombre del servicio (arriba) escribe `api` → Enter.
3. Sigue en **Settings** y pon exactamente esto (si un campo no aparece, baja: están en las secciones **Source**, **Build**, **Deploy** y **Networking**):

   | Ajuste en pantalla | Valor | Por qué |
   |---|---|---|
   | **Source → Branch** (rama que dispara despliegues) | `master` (si lo habías dejado en la rama de trabajo, cámbialo) | staging se despliega solo con cada push a `master` cuya CI pasó |
   | **Source → Wait for CI** | Activado | no despliega un commit cuyo CI falló |
   | **Source → Root Directory** | vacío (o `/`) | el `Dockerfile` está en la raíz |
   | **Build** | debe decir que usa el **Dockerfile** (en los logs: `Using detected Dockerfile!`) | no hay que elegir nada |
   | **Deploy → Custom Start Command** | vacío | la imagen ya sabe arrancar; una orden aquí sustituye el `CMD` del `Dockerfile` entero (`scripts/railway.py estado` lo avisa) |
   | **Deploy → Pre-deploy Command** | `uv run python scripts/predespliegue.py` | aplica las migraciones antes de recibir tráfico; si fallan, no se despliega. En un rollback a una versión más vieja que la base, avisa y no toca nada |
   | **Deploy → Pre-deploy Timeout** (aparece después de escribir el comando) | `300` | que una migración colgada falle en 5 min en vez de quedarse esperando |
   | **Deploy → Healthcheck Path** | `/health` | Railway sólo manda tráfico a la versión nueva cuando responde |
   | **Deploy → Healthcheck Timeout** | `120` | segundos de espera para ese `/health` |
   | **Deploy → Restart Policy** | **On Failure**, máximo `5` reintentos | si se cae, se levanta sola |

4. Pestaña **Variables** → botón **RAW Editor** → borra lo que haya y pega este bloque. Luego cambia cada `<…>` por tus valores (sin los `< >`) y pulsa **Update Variables**:

   ```text
   ENTORNO=staging
   DOMINIO=staging.carta.cooking
   DOMINIO_PANEL=panel-staging.carta.cooking
   TRUSTED_TYPES=exigir
   DATABASE_URL=${{Postgres.DATABASE_URL}}
   SECRET_KEY=<la SECRET_KEY de staging>
   PORT=8000
   WORKERS=2
   RAILWAY_DEPLOYMENT_DRAINING_SECONDS=5
   R2_ENDPOINT=https://<ACCOUNT_ID>.r2.cloudflarestorage.com
   R2_ACCESS_KEY_ID=<Access Key ID del token de staging>
   R2_SECRET_ACCESS_KEY=<Secret Access Key del token de staging>
   R2_BUCKET_PUBLICO=carta-publico-staging
   R2_BUCKET_PRIVADO=carta-privado-staging
   R2_URL_PUBLICA=https://img-staging.carta.cooking
   FIREBASE_PROJECT_ID=<id del proyecto de Firebase de staging>
   FIREBASE_CSP_CONNECT_SRC=https://identitytoolkit.googleapis.com https://securetoken.googleapis.com
   FIREBASE_CSP_SCRIPT_SRC=https://apis.google.com
   FIREBASE_CSP_FRAME_SRC=https://<id del proyecto de Firebase de staging>.firebaseapp.com
   VITE_FIREBASE_API_KEY=<apiKey de la app web del proyecto de Firebase de staging>
   VITE_FIREBASE_AUTH_DOMAIN=<id del proyecto de Firebase de staging>.firebaseapp.com
   VITE_FIREBASE_PROJECT_ID=<id del proyecto de Firebase de staging>
   VITE_FIREBASE_APP_ID=<appId de la app web del proyecto de Firebase de staging>
   ANTHROPIC_API_KEY=<llave de Anthropic de staging>
   CLOUDFLARE_ZONE_ID=<Zone ID de carta.cooking>
   CLOUDFLARE_API_TOKEN=<token de Cloudflare con permiso Zone · Cache Purge>
   ```

   - `${{Postgres.DATABASE_URL}}` se pega **tal cual**: Railway lo cambia por la dirección real de la base de este environment.
   - `DOMINIO` y `DOMINIO_PANEL` son las dos direcciones de la misma aplicación (T-4.39, ADR-023): en la primera viven el menú y la app del personal; en la segunda, sólo el panel del dueño. Van sin `https://` ni `/`. **Sin `DOMINIO_PANEL`, o si las dos son iguales o no terminan en el mismo dominio, la API no arranca**: el despliegue sale en rojo, el registro dice cuál de las tres fue y Railway deja la versión anterior. Con cualquier otro nombre la aplicación sólo contesta a `/health` y `/ready`. La crea Calvin en el panel, en `api` (no en `respaldo`); `scripts/railway.py estado` avisa si falta en staging y `variable` sólo la corrige si ya existe.
   - `TRUSTED_TYPES` es la protección contra código metido en un texto (T-4.42, ADR-023 §8): con `exigir` el navegador se niega a convertir un texto en código, en las dos direcciones. Sin la variable también se exige; vacía o con una errata la API no arranca, y Railway deja la versión anterior. **Marcha atrás:** `informar` deja de bloquear y sigue avisando; `apagado` la quita del todo. Sólo si la maestra lo confirma: **api** → **Variables** → `TRUSTED_TYPES` = `informar` → **Deploy**, y después se regresa a `exigir`. **Mientras no esté en `exigir`, la comprobación de cabeceras sale en rojo, también a propósito:** publicar así deja `humo` en rojo y nombra la variable. La versión nueva ya está sirviendo; no hay que volver atrás por ese rojo. `scripts/railway.py estado` avisa mientras staging no la exija, y `variable` sólo puede volver a exigirla.
   - `PORT=8000` fija el puerto en el que escucha la aplicación (y en el que Railway hace el *healthcheck*).
   - `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=5` son los segundos que Railway espera entre el aviso de apagado (`SIGTERM`) y el corte (`SIGKILL`) del contenedor viejo en cada despliegue; por defecto son 0. La aplicación cierra en orden sus líneas de avisos a los 3 s (`--timeout-graceful-shutdown 3` del `Dockerfile`) y el teléfono vuelve solo; sin esta variable el corte llega antes (ADR-018 punto 8, T-3.20). La crea Calvin en el panel, en `api` de staging y de producción (no en `respaldo`); `scripts/railway.py estado` avisa si falta en staging y `variable` sólo la corrige si ya existe.
   - `FIREBASE_PROJECT_ID` es el *Project ID* de Firebase (consola de Firebase → ⚙ **Project settings** → **General**), no es secreto. **Con su sufijo**, por ejemplo `carta-staging-743b1`, no `carta-staging`: con el id incompleto la API rechaza todos los tokens y el panel deja entrar unos segundos y expulsa con «Tu sesión terminó» (pasó el 11 de noviembre de 2026 en staging). Sin él nadie entra al panel del operador. Las tres `FIREBASE_CSP_*` abren la política de seguridad del navegador a Firebase Auth (inicio de sesión con Google y enlace por correo); vacías, el panel no puede iniciar sesión. Los valores vienen de `docs/plan/04_Fases_y_Tareas.md` §11 (filas T-1.2 y T-1.10).
   - Las cuatro `VITE_FIREBASE_*` son la configuración web de Firebase (paso 5 de «Antes de empezar»; `VITE_FIREBASE_AUTH_DOMAIN` es el `authDomain` del bloque, normalmente `<id del proyecto>.firebaseapp.com`) y **se hornean en la imagen al construirla**: Railway las pasa al `Dockerfile` como *build args*. Sin ellas el panel dice «acceso sin configurar»; si las cambias después, redespliega (**Deployments → ⋮ → Redeploy**) para que el panel las vea.
   - `ANTHROPIC_API_KEY` (paso 6 de «Antes de empezar»; **es secreto**) activa la importación de cartas en PDF; sin ella la aplicación arranca y esa función responde 503 «no disponible». Las variables de errores, métricas y alertas (`SENTRY_DSN`, `VITE_SENTRY_DSN`, `METRICAS_TOKEN`, `RESEND_API_KEY`, `ALERTAS_CORREO_*`) tienen su paso: **sección L** (T-4.2).
   - `CLOUDFLARE_ZONE_ID` (32 caracteres hexadecimales: Cloudflare → `carta.cooking` → **Overview**, columna derecha, **Zone ID**; no es secreto) y `CLOUDFLARE_API_TOKEN` (Cloudflare → **My Profile → API Tokens → Create Token → Custom token**, permiso **Zone · Cache Purge · Purge** sólo para la zona `carta.cooking`; **es secreto**) dejan que la API purgue el borde: el menú público al editarlo y las fotos que se borran a los 35 días de no usarse. Sin ellas el menú editado tarda hasta 60 s en verse, y una foto borrada de R2 se puede seguir abriendo con su dirección hasta un año (el log dice cuáles: `fotos borradas que el borde puede seguir sirviendo`).
   - `SECRETO_DEL_BORDE` **no va en este bloque**: se crea aparte, sellada y con el mismo valor que la regla de Cloudflare, siguiendo el paso K. Sin ella, desde T-2.8 la API no arranca en staging ni en producción.
5. **Sella los secretos**: en la lista de variables, en `SECRET_KEY` → menú **⋮** → **Seal**. Igual con `R2_SECRET_ACCESS_KEY`, `CLOUDFLARE_API_TOKEN`, `ANTHROPIC_API_KEY` y `SECRETO_DEL_BORDE`. Una variable sellada ya no se puede ver, ni des-sellar, ni cambiar con el **RAW Editor**: si vuelves a pegar el bloque, los valores sellados **no cambian**. Para cambiar un secreto sellado: **⋮ → Edit** en esa variable, una por una. Si la necesitas, está en tu gestor de contraseñas.
6. Pulsa **Deploy** en la franja de cambios pendientes. En la pestaña **Deployments** verás, en orden: la construcción (**Build Logs**, 3–6 min la primera vez), el **Pre-deploy** (las migraciones), el *healthcheck* y al final **Active**. Si algo sale en rojo, copia las últimas líneas del log y pásaselas a la maestra. Si el panel del operador dice «acceso sin configurar», la imagen se construyó con un `master` anterior al `Dockerfile` que recibe las `VITE_FIREBASE_*`: tras fusionar ese PR, **Deployments → ⋮ → Redeploy**.

---

## D. El respaldo de staging, cada hora (`respaldo`)

1. **+ New** → **GitHub Repo** → **KlvinLopez/carta** otra vez (es otro servicio sobre el mismo repositorio).
2. Ábrelo → **Settings** → nombre `respaldo`. Luego:

   | Ajuste en pantalla | Valor |
   |---|---|
   | **Source → Root Directory** | `/deploy/respaldo` |
   | **Source → Branch** | `master`, la misma que `api` |
   | **Source → Wait for CI** | Activado (no despliega un commit cuyo CI falló) |
   | **Watch Paths** (en **Source** o en **Build**, según cómo lo muestre el panel) | `/deploy/respaldo/**` (sólo se redespliega cuando cambia esa carpeta, no con cada push) |
   | **Deploy → Cron Schedule** | `0 * * * *` (cada hora, en el minuto 0) |
   | **Deploy → Restart Policy** | **Never** (si un respaldo falla, se ve en rojo y no se repite en bucle) |
   | **Deploy → Healthcheck Path** / **Pre-deploy Command** | vacíos |
   | **Networking** | nada: este servicio no tiene dominio ni puerto |

3. **Variables** → **RAW Editor** → pega, cambia los `<…>` y **Update Variables**:

   ```text
   ENTORNO=staging
   DATABASE_URL=${{Postgres.DATABASE_URL}}
   R2_ENDPOINT=https://<ACCOUNT_ID>.r2.cloudflarestorage.com
   R2_ACCESS_KEY_ID=<Access Key ID del token de staging>
   R2_SECRET_ACCESS_KEY=<Secret Access Key del token de staging>
   R2_BUCKET_PRIVADO=carta-privado-staging
   RESPALDO_CLAVE_AGE=age1snv8uknzuhdupcpkh8dljw39979dlcjdr0x9p5ck68xgeqn09y6qj267mk
   RESPALDO_DIAS=30
   ```

   Sella `R2_SECRET_ACCESS_KEY` (**⋮ → Seal**; para cambiarla después, **⋮ → Edit**, no el RAW Editor). La llave de age es pública: no hace falta sellarla.
4. **Deploy**. Pasada la siguiente hora en punto, en Cloudflare → **R2 Object Storage** → `carta-privado-staging` → carpeta `respaldos/staging/` debe haber un archivo `.dump.age` con el día y la hora (en UTC). Si no está, abre el servicio `respaldo` → **Deployments** → el último → **View Logs** y pásale el error a la maestra (el script dice qué variable falta).

### Una vez, en un montaje ya hecho: cada hora y la copia diaria del disco (T-4.50, B24)

Cuando la maestra diga que el cambio ya está en staging. Primero en **staging** y, visto el primer archivo, en **produccion**. Lo que cuesta está medido y estimado en [`restauraciones.md` §5](../../docs/plan/perf/restauraciones.md).

**En `produccion`, este cambio va antes de publicar la versión que trae T-4.66.** Desde ella la API avisa si el último respaldo tiene más de 3 horas (§L, punto 12): con uno al día avisaría todos los días.

**El horario de `respaldo`:**

1. Railway → proyecto **carta** → arriba, el selector en el environment → tarjeta **respaldo** → **Deployments**: el último despliegue debe ser posterior a la fusión de este cambio. Si no, espera.
2. **Settings** → **Deploy** → **Cron Schedule**: cambia `0 4 * * *` por `0 * * * *`.
3. En la franja, **Details** (debe salir sólo ese cambio) → **Deploy** **[ensayo]**.
4. Pasada la siguiente hora en punto (Railway [puede atrasarse unos minutos](https://docs.railway.com/cron-jobs), 23 de diciembre de 2026): **Deployments** → el último → **View Logs** termina en «respaldo: listo …», y en R2 hay un archivo de esa hora. Si no, pásale el log a la maestra.

Railway [salta una corrida si la anterior sigue viva](https://docs.railway.com/cron-jobs) (23 de diciembre de 2026): si una lleva más de una hora corriendo, avisa a la maestra. Para volver atrás, `0 4 * * *`: la poda sirve igual con uno al día, pero el aviso de §L, punto 12, saldrá todos los días.

**La copia diaria del disco** (`Postgres`, en los dos environments):

1. Selector en el environment → tarjeta **Postgres** → pestaña **Backups**.
2. En los horarios, enciende **Daily** y guarda **[ensayo: el nombre de los botones]**. Si el panel dice que tu plan no lo permite, o no enseña horarios (así lo vio Calvin el 25 de diciembre de 2026), **no cambies de plan**: el respaldo de cada hora ya cubre lo mismo (registro B24).
3. Al día siguiente, en esa pestaña debe haber una copia con fecha. La diaria [se guarda 6 días](https://docs.railway.com/volumes/backups) y [se cobra como el disco](https://docs.railway.com/pricing/plans), 0.15 USD por GB al mes y sólo por lo que cambia (consultado el 23 de diciembre de 2026).

---

## E. Lo mismo en `produccion`

Cómo funciona Railway aquí: un servicio es una entidad del **proyecto**, con nombre único en todo el proyecto, pero sólo está presente en los environments donde se creó o se importó, y en cada uno tiene sus propios ajustes, variables, despliegues y volumen. `produccion` nació vacío (**Empty Environment**), así que no ves `api` ni `respaldo`; crear ahí un **Empty Service** llamado `api` falla con «A service named "api" already exists in this project», y la plantilla de Postgres crea un servicio nuevo con sufijo (`Postgres-y0s3`). El camino es **Sync**: importar los tres servicios de staging a produccion y después ponerles sus valores de producción. Cambia el selector a **produccion** y sigue en orden:

1. **Sólo al montar producción por primera vez.** Después de una recuperación ([`deploy/README.md`](../README.md) §8), la tarjeta `Postgres-…` **es la base de producción**: si la nombra `DATABASE_URL` en **api** → **Variables**, no la borres.
   **Si ya creaste aquí una base con sufijo** (`Postgres-…`) y nada la usa, está vacía y es mejor no tener dos: tarjeta → **Settings** → al final, **Danger** → **Delete Service** → confirma (acepta borrar también su volumen). Si prefieres conservarla, sáltate este punto; entonces en los bloques de variables de abajo escribe su nombre exacto en vez de `Postgres` (por ejemplo `${{Postgres-y0s3.DATABASE_URL}}`) y en el punto 2 descarta la tarjeta `Postgres` del Sync.
2. **Sync.** Arriba del lienzo, botón **Sync** → elige **staging** como origen. Railway deja en espera tres tarjetas marcadas **New**: `Postgres`, `api` y `respaldo`. Pulsa **Details** en la franja de cambios pendientes para verlas. Después, **con la tecla Alt pulsada**, haz clic en **Deploy**: así los servicios se guardan en produccion **sin desplegar nada todavía** (conviene poner los valores de producción antes de la primera construcción). Si el Alt no funcionara y se desplegaran, no pasa nada grave: `api` construiría con variables de staging y se corrige en el punto 8 con **Redeploy**.
3. **Postgres.** Abre la tarjeta **Postgres**: debe tener un disco debajo (el volumen propio de produccion). Si no lo tiene, clic derecho sobre la tarjeta → **Attach Volume** → *mount path* `/var/lib/postgresql/data`. La base de producción es otra, vacía: `${{Postgres.DATABASE_URL}}` apunta siempre a la del environment seleccionado.
4. **`api` → Settings.** Abre la tarjeta **api** → **Settings** y deja exactamente esto (el Sync trae los ajustes de staging, revísalos uno por uno):

   | Ajuste en pantalla | Valor |
   |---|---|
   | **Source** | Si muestra el repositorio **KlvinLopez/carta** con una rama, pulsa **Disconnect** (junto al repositorio) y confirma. Producción no sigue ninguna rama: la despliega GitHub Actions con cada etiqueta `v*` (`.github/workflows/deploy.yml`, `railway up`). Sin fuente, **Branch** y **Wait for CI** desaparecen: es lo esperado |
   | **Deploy → Custom Start Command** | vacío |
   | **Deploy → Pre-deploy Command** | `uv run python scripts/predespliegue.py` |
   | **Deploy → Pre-deploy Timeout** | `300` |
   | **Deploy → Healthcheck Path** | `/health` |
   | **Deploy → Healthcheck Timeout** | `120` |
   | **Deploy → Restart Policy** | **On Failure**, máximo `5` reintentos |

5. **`api` → Variables.** Pestaña **Variables** → **RAW Editor**. Lo que hay son las variables de staging que trajo el Sync (sin las selladas): **bórralas todas**, pega este bloque, cambia los `<…>` y pulsa **Update Variables**:

   ```text
   ENTORNO=produccion
   DOMINIO=carta.cooking
   DOMINIO_PANEL=panel.carta.cooking
   TRUSTED_TYPES=exigir
   DATABASE_URL=${{Postgres.DATABASE_URL}}
   SECRET_KEY=<la SECRET_KEY de producción>
   PORT=8000
   WORKERS=2
   RAILWAY_DEPLOYMENT_DRAINING_SECONDS=5
   R2_ENDPOINT=https://<ACCOUNT_ID>.r2.cloudflarestorage.com
   R2_ACCESS_KEY_ID=<Access Key ID del token de producción>
   R2_SECRET_ACCESS_KEY=<Secret Access Key del token de producción>
   R2_BUCKET_PUBLICO=carta-publico-produccion
   R2_BUCKET_PRIVADO=carta-privado-produccion
   R2_URL_PUBLICA=https://img.carta.cooking
   FIREBASE_PROJECT_ID=<id del proyecto de Firebase de producción>
   FIREBASE_CSP_CONNECT_SRC=https://identitytoolkit.googleapis.com https://securetoken.googleapis.com
   FIREBASE_CSP_SCRIPT_SRC=https://apis.google.com
   FIREBASE_CSP_FRAME_SRC=https://<id del proyecto de Firebase de producción>.firebaseapp.com
   VITE_FIREBASE_API_KEY=<apiKey de la app web del proyecto de Firebase de producción>
   VITE_FIREBASE_AUTH_DOMAIN=<id del proyecto de Firebase de producción>.firebaseapp.com
   VITE_FIREBASE_PROJECT_ID=<id del proyecto de Firebase de producción>
   VITE_FIREBASE_APP_ID=<appId de la app web del proyecto de Firebase de producción>
   ANTHROPIC_API_KEY=<llave de Anthropic de producción>
   CLOUDFLARE_ZONE_ID=<Zone ID de carta.cooking>
   CLOUDFLARE_API_TOKEN=<token de Cloudflare con permiso Zone · Cache Purge>
   ```

   Sella `SECRET_KEY`, `R2_SECRET_ACCESS_KEY`, `CLOUDFLARE_API_TOKEN` y `ANTHROPIC_API_KEY` (**⋮ → Seal**; para cambiarlas después, **⋮ → Edit** una por una). Las `VITE_FIREBASE_*` se hornean en la imagen al construirla, igual que en staging. La tarjeta **api** queda **sin despliegue hasta el paso H**: es normal, no la despliegues a mano.
6. **`respaldo` → Settings.** Abre la tarjeta **respaldo** → **Settings** y deja exactamente esto:

   | Ajuste en pantalla | Valor |
   |---|---|
   | **Source** | el repositorio **KlvinLopez/carta** conectado (si ves **Disconnect** junto al repositorio, está conectado; si ves **Connect Repo**, conéctalo) |
   | **Source → Branch** | `master` |
   | **Source → Root Directory** | `/deploy/respaldo` |
   | **Source → Wait for CI** | Activado |
   | **Watch Paths** | `/deploy/respaldo/**` (así un push a `master` sólo llega a producción si toca el respaldo y su CI pasó) |
   | **Deploy → Cron Schedule** | `0 * * * *` |
   | **Deploy → Restart Policy** | **Never** |
   | **Deploy → Healthcheck Path** / **Pre-deploy Command** | vacíos |

7. **`respaldo` → Variables.** **RAW Editor** → borra las de staging que trajo el Sync, pega, cambia los `<…>` y **Update Variables**:

   ```text
   ENTORNO=produccion
   DATABASE_URL=${{Postgres.DATABASE_URL}}
   R2_ENDPOINT=https://<ACCOUNT_ID>.r2.cloudflarestorage.com
   R2_ACCESS_KEY_ID=<Access Key ID del token de producción>
   R2_SECRET_ACCESS_KEY=<Secret Access Key del token de producción>
   R2_BUCKET_PRIVADO=carta-privado-produccion
   RESPALDO_CLAVE_AGE=age1snv8uknzuhdupcpkh8dljw39979dlcjdr0x9p5ck68xgeqn09y6qj267mk
   RESPALDO_DIAS=30
   ```

   Sella `R2_SECRET_ACCESS_KEY`.
8. **Deploy** en la franja de cambios pendientes (esta vez sin Alt). `Postgres` y `respaldo` se despliegan (el respaldo correrá en la siguiente hora en punto); `api`, sin fuente, queda sin despliegue hasta el paso H. Si en el punto 2 `api` llegó a construirse con variables de staging, ahora **Deployments → ⋮ → Remove** sobre ese despliegue, o déjalo: el paso H lo sustituye.

> Alternativa futura para `respaldo` de producción: en vez de seguir una rama, **Source → Docker Image** `ghcr.io/klvinlopez/carta-respaldo:<etiqueta>` (la publica `deploy.yml`). Requiere que el paquete de GHCR sea público o credenciales de registro en Railway.

Resumen de lo que cambia entre ambientes:

| Variable | staging | produccion |
|---|---|---|
| `ENTORNO` | `staging` | `produccion` |
| `DOMINIO` | `staging.carta.cooking` | `carta.cooking` (sólo el host, sin `https://` ni `/`: se imprime en los QR de las mesas y la API no arranca con `localhost` o una IP privada) |
| `DOMINIO_PANEL` (T-4.39) | `panel-staging.carta.cooking` | `panel.carta.cooking` (otra distinta de `DOMINIO` y del mismo dominio, `carta.cooking`: si no, la API no arranca) |
| `TRUSTED_TYPES` (T-4.42) | `exigir` | `exigir` (sin ella también se exige; `informar` es la marcha atrás, paso C.4) |
| `SECRET_KEY` | la de staging | la de producción (otra) |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | token de staging | token de producción |
| `R2_BUCKET_PUBLICO` | `carta-publico-staging` | `carta-publico-produccion` |
| `R2_BUCKET_PRIVADO` | `carta-privado-staging` | `carta-privado-produccion` |
| `R2_URL_PUBLICA` | `https://img-staging.carta.cooking` | `https://img.carta.cooking` |
| `FIREBASE_PROJECT_ID`, `FIREBASE_CSP_FRAME_SRC` | proyecto de Firebase de staging | proyecto de Firebase de producción |
| `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_APP_ID` | app web del proyecto de staging (se hornean en la imagen) | app web del proyecto de producción |
| `ANTHROPIC_API_KEY` | llave `carta-staging` (sellada) | llave `carta-produccion` (sellada) |
| `CLOUDFLARE_API_TOKEN` | token de purga (sellado; puede ser el mismo: la zona es la misma) | token de purga (sellado) |
| Igual en los dos | `DATABASE_URL=${{Postgres.DATABASE_URL}}`, `PORT=8000`, `WORKERS=2`, `FIREBASE_CSP_CONNECT_SRC`, `FIREBASE_CSP_SCRIPT_SRC`, `CLOUDFLARE_ZONE_ID`, `R2_ENDPOINT`, `RESPALDO_CLAVE_AGE`, `RESPALDO_DIAS=30` | |
| Igual en los dos (drenado de las líneas de avisos, T-3.20) | `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=5` | |
| `SECRETO_DEL_BORDE` (T-2.8, paso K) | uno de staging (sellado) | **otro** de producción (sellado) |

---

## F. El token de producción, guardado en un *Environment* de GitHub

`deploy.yml` usa `RAILWAY_TOKEN`, que debe ser un **project token del environment `produccion`** de Railway (un *project token* sólo sirve para un environment). Hoy está guardado como secreto **del repositorio**, y eso lo puede leer cualquier workflow de cualquier rama. Lo vamos a **mover** a un *Environment* de GitHub llamado `produccion`, que sólo lo entrega a las etiquetas `v*` y a `master`.

1. **El token en Railway.** Railway → proyecto **carta** → **Settings** → **Tokens**. Si ya hay un token cuyo environment es `produccion` (o el `production` que renombraste en A.2) y es el que guardaste en GitHub, tenlo a mano (si no lo guardaste en tu gestor de contraseñas, crea otro). Si no: **Create** → nombre `github-actions-produccion` → environment **produccion** → copia el token (sólo se muestra una vez).
2. **Crear el Environment.** GitHub → repositorio **KlvinLopez/carta** → **Settings** → menú izquierdo **Environments** → **New environment** → nombre `produccion` → **Configure environment**.
3. **Quién puede usarlo.** En esa página, **Deployment branches and tags** → elige **Selected branches and tags** → **Add deployment branch or tag rule** → **Ref type: Tag**, patrón `v*` → **Add rule**. Otra vez **Add deployment branch or tag rule** → **Ref type: Branch**, patrón `master` → **Add rule** (hace falta para el rollback con **Run workflow**, que corre desde `master`).
4. **El secreto.** Más abajo, **Environment secrets** → **Add environment secret** → **Name** `RAILWAY_TOKEN`, **Value** el token del paso 1 → **Add secret**.
5. **Borra el viejo.** **Settings** → **Secrets and variables** → **Actions** → pestaña **Secrets** → sección **Repository secrets** → en `RAILWAY_TOKEN`, el ícono de **papelera** → confirma. Así queda en un solo lugar: el Environment.
6. **Tú apruebas cada despliegue a producción.** En la misma página del Environment `produccion` → **Deployment protection rules** → marca **Required reviewers** → **Add up to 6 reviewers** → escribe tu usuario **KlvinLopez** → **Save protection rules**. Desde entonces, cada corrida de **Despliegue a producción** se detiene antes de tocar producción y GitHub te manda una notificación y un correo: **Actions** → la corrida → **Review deployments** → marca `produccion` → **Approve and deploy** (o **Reject**). Es lo que permite que la sesión maestra lance las versiones sin que nada llegue a producción sin tu toque.
7. **Otro token, sólo de `staging`, para la sesión maestra (T-0.9).** Con él la maestra ve los despliegues y los logs de staging, corrige una variable no secreta al valor que fija esta guía y redespliega sin que tengas que abrir el panel ([`deploy/README.md`](../README.md) §6). Railway → proyecto **carta** → **Settings** → **Tokens** → **Create** → nombre `maestra-staging` → environment **staging** → copia el valor (sólo se muestra una vez). **No lo pegues en el chat ni lo guardes en GitHub:** la sesión te abre un formulario seguro de credenciales (host `backboard.railway.com`) y lo pegas ahí; queda guardado en el entorno de nube «Carta» y el proxy de la sesión lo añade a cada petición. Este token no sirve para `produccion` (un *project token* vale para un solo environment) y el script se niega a trabajar con uno que no sea de `staging`. Para revocarlo: misma página, **⋮ → Delete** en `maestra-staging`.

---

## G. Los dominios: dos por ambiente, la carta y el panel

Antes de empezar: si en el paso 3 Railway no te deja añadir un dominio al `api` de **produccion** porque todavía no tiene ningún despliegue, haz primero el paso H, vuelve aquí y, cuando el DNS esté listo, relanza el trabajo `humo` (GitHub → **Actions** → la corrida → **Re-run failed jobs**).

> **La regla del borde va antes que el dominio.** Si la dirección del panel se abre sin estar en la regla `borde-…` (paso K.1) y en las reglas de Cloudflare que nombran un host, el servidor cuenta a todos sus visitantes como uno solo. Añadir el panel a un ambiente que ya funciona, con quién hace qué y en qué orden: [Spec 005 §6](../../docs/specs/005-panel-en-su-subdominio/spec.md).

1. Selector en **staging** → tarjeta **api** → **Settings** → **Networking** → **Public Networking** → **+ Custom Domain** → escribe `staging.carta.cooking`. Si pregunta el puerto, elige o escribe `8000`. Repite con `panel-staging.carta.cooking`, **en el mismo servicio `api`**: es la misma aplicación con otro nombre. El plan Hobby admite [dos dominios propios por servicio](https://docs.railway.com/networking/domains/working-with-domains) (consultado el 22 de diciembre de 2026); si no te deja añadir el segundo, pásale el aviso a la maestra (tarjeta B23).
2. Por cada dominio, Railway muestra **dos registros DNS** para crear: uno **CNAME** (su *Value* termina en `.up.railway.app`) y uno **TXT** (verifica que el dominio es tuyo). **Hacen falta los dos**: sin el TXT el dominio responde 404.
3. Selector en **produccion** → **api** → **Settings** → **Networking** → **+ Custom Domain** → `carta.cooking`, puerto `8000`, y otra vez → `panel.carta.cooking`, puerto `8000`. Otros dos registros por cada uno.
4. **Copia los ocho registros exactamente** (botón de copiar junto a cada *Name* y *Value*) y mándaselos a la maestra con esta forma:

   ```text
   staging.carta.cooking
     CNAME  Name: <…>  Value: <…>
     TXT    Name: <…>  Value: <…>
   panel-staging.carta.cooking
     CNAME  Name: <…>  Value: <…>
     TXT    Name: <…>  Value: <…>
   carta.cooking
     CNAME  Name: <…>  Value: <…>
     TXT    Name: <…>  Value: <…>
   panel.carta.cooking
     CNAME  Name: <…>  Value: <…>
     TXT    Name: <…>  Value: <…>
   ```

   La maestra los crea en Cloudflare (CNAME con la nube naranja, TXT sin ella). Cuando Railway los vea, junto a cada dominio aparece una palomita verde y el aviso **Cloudflare proxy detected**. Puede tardar de minutos a unas horas.
5. **Para quitar una dirección**, al revés de como se puso: primero la maestra borra su CNAME y su TXT, después quitas el dominio en Railway y al final el nombre en Firebase. En otro orden queda una dirección que apunta a la nada y que Firebase todavía acepta para entrar.

---

## H. Publicar una versión a producción

El primer despliegue (`v0.0.1`, 11 de noviembre de 2026) lo publicaste tú desde **Releases**. Desde entonces el camino es éste, y sirve para todas las versiones:

1. **Validas en staging.** Cada merge a `master` se despliega solo en `staging.carta.cooking`; ahí compruebas que lo prometido funciona (el recorrido del operador, lo que haya cambiado).
2. **Pides la versión.** Le dices a la sesión maestra «publica v0.0.2»: ella abre un PR que cambia el archivo `VERSION` y tú lo fusionas (**Merge pull request**): ésa es tu primera validación. Al entrar en `master`, el workflow **Publicar versión** espera a que el CI termine en verde, crea la etiqueta, publica la **Release** con las notas y lanza **Despliegue a producción**. (También puedes lanzarlo tú: GitHub → **Actions** → **Publicar versión** → **Run workflow** → `version`.)
3. **Apruebas.** GitHub te avisa; **Actions** → la corrida → **Review deployments** → `produccion` → **Approve and deploy**. Hasta ese toque nada cambia en producción (paso F.6). Si algo no te convence, **Reject**: la etiqueta queda publicada sin desplegar.
4. **Miras el resultado.** En la corrida, los cuatro trabajos en verde; en Railway → **produccion** → **api** → **Deployments**, el despliegue **Active**; y `https://carta.cooking/health` desde el teléfono.

Si sale en rojo **sólo** el trabajo `humo` y `produccion` salió en verde, producción **no** falló: casi siempre es el DNS o el certificado. Abre `https://carta.cooking/health`; cuando responda, en la corrida pulsa **Re-run failed jobs** (repite sólo el humo, no vuelve a desplegar).

---

## I. Comprobar desde el teléfono

Abre en el navegador del teléfono (con datos móviles, no sólo con el wifi de casa):

1. `https://staging.carta.cooking/health` → debe verse `{"status":"ok","borde":"vigente","sitio":"carta"}`.
2. `https://staging.carta.cooking/ready` → debe decir `"db":"ok"` (la base responde).
3. `https://staging.carta.cooking/` → carga la aplicación con el fondo crema.
4. `https://panel-staging.carta.cooking/health` → lo mismo con `"sitio":"panel"`; y `https://panel-staging.carta.cooking/` → abre el acceso del panel. Si `sitio` dice `null`, el nombre que llega a la aplicación no es el de `DOMINIO_PANEL` (o el de `DOMINIO`, en la carta): con `null` ninguna otra página abre. Revisa la variable y, si está bien, pásale la respuesta a la maestra.
5. Después del paso H, lo mismo con `https://carta.cooking` y `https://panel.carta.cooking`.

Desde el teléfono también puedes, en el panel de Railway: ver logs (**Deployments → View Logs**), reiniciar (**⋮ → Restart**) y volver a la versión anterior (**Deployments → ⋮ junto al despliegue anterior → Rollback**; ver [`deploy/README.md`](../README.md)).

---

## Valores reales de Carta (6 de noviembre de 2026; nada de esto es secreto)

| Qué | Valor |
|---|---|
| Dominio y zona de Cloudflare | `carta.cooking` (zona activa, plan Free, SSL/TLS en *Full (strict)* sin 526 detrás de Railway, *Always Use HTTPS* encendido y TLS mínimo 1.2 desde el 11 de noviembre de 2026; DNS: `staging` y el apex en CNAME con proxy a Railway, los dos TXT `_railway-verify` sin proxy, `img` e `img-staging` a R2) |
| Proyecto en Railway | `carta` (cuenta con tarjeta) |
| `RAILWAY_TOKEN` en GitHub | *project token* del environment `produccion` de Railway, como secreto del **Environment `produccion`** de GitHub (sólo etiquetas `v*` y `master`); **no** como secreto del repositorio (paso F) |
| Token `maestra-staging` | *project token* del environment `staging` de Railway, guardado desde el 11 de noviembre de 2026 como *network secret* del entorno de nube «Carta» (host `backboard.railway.com`); lo usa `scripts/railway.py` (paso F.7). No está en GitHub ni en el repositorio |
| Buckets R2 | `carta-publico-staging`, `carta-privado-staging`, `carta-publico-produccion`, `carta-privado-produccion` |
| Origen público de imágenes (`R2_URL_PUBLICA`) | staging: `https://img-staging.carta.cooking` · producción: `https://img.carta.cooking` (dominios propios conectados a los buckets públicos, TLS mínimo 1.2; las URL `r2.dev` quedan apagadas: tienen límite de tasa y no pasan por la caché) |
| Ciclo de vida de los buckets privados | regla `respaldos-90-dias`: borra bajo el prefijo `respaldos/` a los 90 días (red de seguridad de la poda de `deploy/respaldo/respaldar.sh`, que guarda 30 días; las fotos originales viven fuera de ese prefijo y no caducan) |
| Tokens S3 de R2 (`R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`) | *Account API tokens* con permiso *Object Read & Write*, uno por ambiente, limitados a sus dos buckets; los valores sólo en el panel de Railway |
| Llave de respaldo (`RESPALDO_CLAVE_AGE`) | `age1snv8uknzuhdupcpkh8dljw39979dlcjdr0x9p5ck68xgeqn09y6qj267mk` (pública, la misma en staging y producción); la privada vive fuera de todo servidor |
| Servicios por environment | Los tres servicios se crean en staging y se importan a produccion con **Sync**; cada environment tiene sus ajustes, variables y volumen: `Postgres` (plantilla con volumen), `api` (staging sigue `master`; produccion sin fuente, la despliega CI con `railway up`), `respaldo` (GitHub, `/deploy/respaldo`, Wait for CI, Watch Paths `/deploy/respaldo/**`, cron `0 * * * *`) |

---

## Para la maestra: Cloudflare (05_Operacion §2 paso 4)

1. **DNS**: los `CNAME` que Railway entregue para `staging`, `panel-staging`, `panel` y el apex `carta.cooking` con **proxy activado** (Cloudflare aplana el CNAME del apex), y los **TXT** de verificación tal cual, uno por dirección (los TXT no llevan proxy).
2. **SSL/TLS**: Railway documenta *Full* y no *Full (strict)* detrás de Cloudflare ([working-with-domains](https://docs.railway.com/networking/domains/working-with-domains)). Se intenta primero con *strict* (la zona ya está así); sólo si `staging.carta.cooking` o `carta.cooking` responden **526**, baja a *Full* con una *Configuration Rule* limitada a esos dos nombres, `staging.carta.cooking` y `carta.cooking` (`img.` e `img-staging.` siguen en *strict*). Consecuencia: *Full* acepta en el origen un certificado caducado o de otro nombre, así que deja de validar la identidad de Railway.
3. **Always Use HTTPS**: activarlo cuando los dos dominios respondan. HSTS lo manda la aplicación (sólo en `staging` y `produccion`). **Decisión consciente:** `includeSubDomains` desde el apex obliga a HTTPS en **todos** los subdominios de la zona durante un año (`img.`, `staging.` y cualquier otro); no pongas en esa zona nada que deba servirse por HTTP.
4. **Rules** (hechas el 11 de noviembre de 2026): *Cache Rule* para `/api/v1/p/menu/*` que cachea respetando `Cache-Control` y `ETag` de la API, también en el navegador (*Edge TTL* y *Browser TTL: Respect origin*; sin la segunda, las 4 h de la zona sustituirían a los 30 s del menú), otra que nunca cachea `/health` ni `/ready`, y una tercera (12 de noviembre, ampliada el 26 de diciembre) para toda ruta que termine en `/sw.js` (`ends_with(http.request.uri.path, "/sw.js")`: el de la carta, el del panel y los de los avisos), sin caché en el borde y con *Browser TTL: Respect origin* (sin ella Cloudflare manda al navegador `max-age=14400` en vez del `no-cache` del origen); **Web Analytics apagado** en la zona (inyectaba `beacon.min.js` en cada página y la CSP lo bloqueaba); *Rate limiting rule* de 300 peticiones por 10 s por IP en `carta.cooking`, `staging.carta.cooking` y, desde el 24 de diciembre de 2026, `panel-staging.carta.cooking` (el plan Free sólo permite ventanas de 10 s; es una red de seguridad amplia porque todo un restaurante comparte una IP y los límites finos viven en la API, 04_API_Spec §1.5); regla WAF *skip* que exime a `/health` y `/ready` del límite de tasa, del nivel de seguridad y de los retos del navegador. **Sin *Bot Fight Mode***: en el plan Free no admite excepciones y puede retar a los runners de GitHub en la prueba de humo.
5. **Ya integrado en `master`** (PR #1, 10 de noviembre de 2026): **Source → Branch** de `api` y `respaldo` en **staging** y de `respaldo` en **produccion** es `master`; `deploy.yml` está en la rama predeterminada, así que aparece **Run workflow**; la primera etiqueta `v0.0.1` va sobre `master` (paso H).
6. **Comprobar**:

   ```bash
   curl -sf https://staging.carta.cooking/health            # {"status":"ok","borde":"vigente","sitio":"carta"}
   curl -sf https://panel-staging.carta.cooking/health      # {"status":"ok","borde":"vigente","sitio":"panel"}
   curl -sI https://staging.carta.cooking/ | grep -i -e strict-transport -e content-security-policy
   ```
7. **Las reglas que nombran un host tienen que nombrar también al panel, antes de abrirlo** (T-4.39): la de tasa (el plan Free [admite una sola](https://developers.cloudflare.com/waf/rate-limiting-rules/): se amplía), la excepción de `/health` y `/ready`, las de caché que lleven host, la `borde-…` de su ambiente (paso K, la edita Calvin) y, si existen, la de SSL del punto 2 y la de la sección J.
8. **La carta no existe en la dirección del panel, tampoco tras un *Rollback*** (T-4.41). En la zona, una regla propia del WAF (*Custom rule*), junto a la de *skip*: nombre `la-carta-no-en-el-panel`, acción **Block**. En staging se crea sólo con `panel-staging.carta.cooking`; en producción se le añade `panel.carta.cooking`:

   ```text
   (http.host in {"panel.carta.cooking" "panel-staging.carta.cooking"} and (lower(http.request.uri.path) in {"/m" "/staff"} or starts_with(lower(http.request.uri.path), "/m/") or starts_with(lower(http.request.uri.path), "/staff/") or starts_with(lower(http.request.uri.path), "/api/v1/p/") or starts_with(lower(http.request.uri.path), "/api/v1/op/")))
   ```

   `lower()` es una segunda red: la pantalla no distingue mayúsculas, aunque el servidor sí (`/M/…` da 404). El plan Free admite [5 reglas de éstas](https://developers.cloudflare.com/waf/custom-rules/) (consultado el 23 de diciembre de 2026) y con ésta se usan 2. No cubre `carta.cooking/admin` durante un *Rollback*, que comparte dirección con la carta como hoy. Sin esta regla, la comprobación de cada despliegue sale en rojo (`scripts/comprobar_cabeceras.py`, T-4.43). Comprueba (el segundo es el control: la regla no puede tocar la carta):

   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' https://panel-staging.carta.cooking/m/x   # 403
   curl -s -o /dev/null -w '%{http_code}\n' https://staging.carta.cooking/m/x         # 200
   ```

## J. Líneas de avisos detrás de Cloudflare (T-3.20, sólo si la medición lo pide)

Las líneas de avisos (`/api/v1/p/sesion/eventos`, `/api/v1/op/eventos` y, en la dirección del panel, `/api/v1/admin/eventos/<restaurante>`) son respuestas que no terminan: la aplicación ya manda `Cache-Control: no-store, no-transform` y `X-Accel-Buffering: no` para que nadie las guarde. **No hagas nada de esta sección** salvo que la verificación 1 del ADR-018 en staging (skill `/carga`, «Líneas de avisos en staging») muestre que a través de Cloudflare el `cambio` llega en bloque o tarde (más de 1 s) y directo a Railway no.

1. Cloudflare → zona `carta.cooking` → **Rules** → **Configuration Rules** → **Create rule**. Nombre: `lineas-de-avisos-sin-bufer`.
2. **If incoming requests match** → **Custom filter expression** → **Edit expression** y pega:

   ```text
   (http.host in {"staging.carta.cooking" "panel-staging.carta.cooking" "carta.cooking" "panel.carta.cooking"} and (http.request.uri.path in {"/api/v1/p/sesion/eventos" "/api/v1/op/eventos"} or starts_with(http.request.uri.path, "/api/v1/admin/eventos/")))
   ```

   (`/api/v1/p/eventos` es la analítica, un `POST` normal: queda fuera. La del panel lleva el restaurante al final de la ruta, así que no basta con las que terminan en `/eventos`).
3. **Then the settings are** → **Response Body Buffering** → **None** (si el plan gratuito no ofrece este ajuste, dilo a la maestra: el ADR-018 lo da por no confirmado y la alternativa se decide con la medición). Si aparece **Cache** → **Bypass**, actívalo también.
4. **Deploy**. Repite la verificación 1 de `/carga` y anota el resultado en `docs/plan/perf/`.

## K. La cabecera secreta del borde (T-2.8)

> **Tope de entradas por red (T-4.13).** Sin la cabecera del borde todo cae en un solo cubo (`DIRECTO`): pasado el tope (6 personas nuevas por mesa en cada worker, sin contar a quien abre la mesa), la ventana de entrada sin llave se cierra para ese cubo: la siguiente persona recibe 409 `LLAVE_NECESARIA` y necesita la llave de la mesa (la da el personal o un compañero); con llave nadie queda fuera por el tope. Con la cabecera rota todas las redes comparten el cubo, así que una regla del borde rota se nota también así.

**Por qué.** El límite de peticiones por IP del comensal (04_API_Spec §1.5), el tope de entradas por red (T-4.13) y la huella de la red de un aparato del personal (`codigo_aparato.ip_hash`, `aparato_personal.red_hash`) leen la IP de `CF-Connecting-IP`, que pone Cloudflare (la analítica ya no la lee desde T-4.28). Pero quien entra **directo** al dominio de Railway (`<algo>.up.railway.app`, sin pasar por Cloudflare) puede escribir esa cabecera a su gusto y elegir su cubo (comprobado en staging el 11 de noviembre). Desde T-2.8 Cloudflare añade a cada petición una cabecera `X-Carta-Borde` con un valor secreto, y la API sólo cree en `CF-Connecting-IP` si ese valor coincide; todo lo demás cuenta junto, en un único cubo «directo». Hay **un secreto por environment**: uno para staging y otro, distinto, para producción. El valor vive sólo en dos sitios: la variable sellada de Railway y la regla de Cloudflare. Nunca en el repositorio, en un chat, en un correo ni en un documento.

**Orden.** Hazlo en staging **antes** de que la maestra fusione T-2.8 a `master` (sin la variable, la API de staging no arranca: el despliegue sale en rojo con «Falta SECRETO_DEL_BORDE» y Railway deja la versión anterior), y en producción **antes** de fusionar el PR de `VERSION` que la lleve. Crearla antes no rompe nada: el código anterior la ignora.

Cada paso trae la variante de **Windows** y la de **Mac**; usa la de tu computadora.

**El orden importa.** El valor secreto viaja en el portapapeles, y cualquier cosa que copies después (una expresión de esta guía, el nombre de una variable) lo sustituye. Por eso primero se deja todo preparado copiando lo que haga falta, después se genera el valor y a partir de ahí sólo se pega: los nombres se **escriben a mano**, no se copian.

**Antes de empezar:**
- **Windows:** abre **Configuración → Sistema → Portapapeles**. **Sincronizar entre dispositivos** debe estar **apagado** (si no, el valor se sube a la nube de Microsoft). Mira también si **Historial del Portapapeles** está activado: viene apagado de fábrica; si lo tienes encendido, al terminar (punto 5) borrarás el historial. En un equipo de trabajo cuya directiva registre los módulos de PowerShell, el evento 4103 guarda el argumento de `Set-Clipboard`: usa otro equipo, o la variante de Mac.
- **Mac:** con **Handoff** activo, el portapapeles se comparte unos minutos con tu iPhone y tus otros equipos de la misma cuenta. Apágalo mientras tanto (**Ajustes del Sistema → General → AirDrop y Handoff → Permitir Handoff entre esta Mac y tus dispositivos de iCloud**) o asegúrate de no pegar nada en el iPhone esos minutos.

Para cada environment (primero `staging`, después `produccion`):

1. **Prepara la regla de Cloudflare, sin el valor.** Cloudflare → zona `carta.cooking` → **Rules** → **Overview** → **Create rule** → **Request Header Transform Rule** (en el menú antiguo: **Rules → Transform Rules → Modify Request Header → Create rule**). **No** elijas *Response Header Transform Rule*: una regla de respuesta no le llega a la API y entrega el secreto a cualquiera que visite la página.
   - **Rule name:** `borde-staging` (o `borde-produccion`).
   - **If incoming requests match…** → **Custom filter expression** → **Edit expression** y pega, según el environment:

     ```text
     (http.host in {"staging.carta.cooking" "panel-staging.carta.cooking"})
     ```

     ```text
     (http.host in {"carta.cooking" "panel.carta.cooking"})
     ```

     En `borde-produccion`, comprueba que la expresión dice `carta.cooking` y `panel.carta.cooking`, **sin** `staging`: las dos se parecen y con la de staging la regla de producción no se aplica nunca. **Las dos direcciones van en la misma regla**, con el mismo secreto: si falta la del panel, todos los dueños cuentan como un solo visitante.

     Si la regla ya existe y sólo le falta el panel (T-4.39): **Edit** → copia en una nota la expresión que tiene, que es tu marcha atrás → pega la de arriba → **Save**. No toques el valor de la cabecera y no sigas con los puntos 2, 3 y 5: el secreto es el mismo.

   - **Then… Modify request header** → **Set static** → **Header name:** escribe `X-Carta-Borde`. Deja **Value** vacío por ahora y **no** pulses **Deploy** todavía. Deja la pestaña abierta.
   - En otra pestaña, abre Railway → proyecto `carta` → selector del environment (`staging` o `produccion`) → servicio **api** (no `respaldo`) → **Variables** → **New Variable**, y **escribe** el nombre `SECRETO_DEL_BORDE` (sin copiarlo). Deja el valor vacío por ahora.
2. **Genera el valor sin verlo.** Desde aquí no copies nada más hasta el punto 4.
   - **Windows:** abre **Windows PowerShell** (tecla Windows → escribe «PowerShell» → Enter; no hace falta abrirlo como administrador) y pega esta línea entera:

     ```powershell
     $b = [byte[]]::new(32); [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); ($b | ForEach-Object { $_.ToString('x2') }) -join '' | Set-Clipboard; Remove-Variable b
     ```

     Funciona en Windows PowerShell 5.1 (el que trae Windows) y en PowerShell 7, y no imprime nada.
   - **Mac:** en la Terminal:

     ```bash
     openssl rand -hex 32 | pbcopy
     ```

     (sin `openssl`: `python3 -c "import secrets; print(secrets.token_hex(32), end='')" | pbcopy`).

   Las dos dejan 64 caracteres hexadecimales en el portapapeles sin mostrarlos en la pantalla. No lo pegues en ningún otro sitio que los dos de abajo.
3. **Pégalo en los dos sitios** (Ctrl+V en Windows, ⌘V en Mac).
   - **Cloudflare**, en la pestaña del punto 1: pégalo en **Value**. Compruébalo sin copiarlo: el campo debe tener **64 caracteres** (sólo dígitos y letras de la `a` a la `f`), sin espacios delante ni detrás. Si ves otra cosa (la expresión, un nombre), el portapapeles no tenía el valor: borra el campo y vuelve al punto 2. Pulsa **Deploy**. *Set static* **sustituye** la cabecera si el cliente mandó una con ese nombre: nadie la cuela por fuera.
   - **Railway**, en la pestaña del punto 1: pégalo en el valor de `SECRETO_DEL_BORDE` → **Add**. Después, en esa variable, **⋮ → Seal**. Pulsa **Deploy** en la franja de cambios pendientes.
4. **Comprueba que la regla es de petición y que el valor casa.** Espera a que el despliegue de `api` del punto 3 quede **Active** (y un minuto más, lo que tarda Cloudflare en propagar la regla). Estos comandos sí se pueden copiar: el valor ya está pegado.

   **a) El valor casa.** `/health` dice qué secreto del borde reconoció la API en tu petición, sin mostrar ningún valor:
   - **Windows** (PowerShell):

     ```powershell
     (Invoke-RestMethod https://staging.carta.cooking/health).borde
     ```

   - **Mac** (Terminal):

     ```bash
     curl -s https://staging.carta.cooking/health
     ```

   Debe decir `vigente` (en Mac: `{"status":"ok","borde":"vigente","sitio":"carta"}`). Repítelo con la dirección del panel, `https://panel-staging.carta.cooking/health`, cuando ya exista (paso G). Si dice nada (Windows), `null` (Mac) o falta `borde`: la regla no llega (sin **Deploy**, otra expresión, *Response* en vez de *Request*) o el valor de Cloudflare no es el de Railway (uno se pegó mal), y **todos** los comensales caerían en el cubo «directo». No sigas: revisa la regla y, si es el valor, repite desde el punto 1 con un valor nuevo en los dos sitios. Si `borde` no aparece en la respuesta, la API desplegada todavía no trae esta comprobación: avisa a la maestra.

   **b) La regla es de petición** (el secreto no debe salir en ninguna respuesta). En el panel, la regla aparece bajo **Request Header Transform Rules**. Y desde tu computadora:
   - **Windows** (PowerShell):

     ```powershell
     (Invoke-WebRequest -UseBasicParsing -Method Head https://staging.carta.cooking/health).Headers.ContainsKey('X-Carta-Borde')
     ```

     debe dar `False`.
   - **Mac** (Terminal):

     ```bash
     curl -sI https://staging.carta.cooking/health | grep -ci x-carta-borde
     ```

     debe dar `0`.

   Para producción, **a)** y **b)** con `https://carta.cooking/health` y `https://panel.carta.cooking/health`. **Si en b) sale `True` o `1`**, la regla es de respuesta y el valor ya es público: borra la regla, genera un valor nuevo y vuelve a empezar desde el punto 1 (y cambia también la variable de Railway, que tenía el valor expuesto).
5. **Vacía el portapapeles.**
   - **Windows:** en la misma ventana de PowerShell, `Set-Clipboard -Value ' '`. Si tienes el **Historial del Portapapeles** encendido: **Configuración → Sistema → Portapapeles → Borrar datos del Portapapeles → Borrar** (o, sólo esa entrada: Win+V → «…» junto al valor → **Eliminar**); sin esto el valor sigue en el historial de Win+V.
   - **Mac:** `printf '' | pbcopy`.

   No hace falta guardarlo en tu gestor de contraseñas: si se pierde o se filtra, se cambia por otro con la rotación del punto 7, sin que nadie lo note.
6. **Comprobar, sin ver el valor:**
   - Staging: `uv run python scripts/railway.py estado` no debe decir `api: falta SECRETO_DEL_BORDE` ni `SECRETO_DEL_BORDE está sin sellar`. El guion sólo mira que la variable exista; ni la lee ni la crea.
   - En la regla de Cloudflare, el campo **Value** sale como lo pegaste: compruébalo sólo con la vista, sin copiarlo.
   - **Pseudo IPv4 apagado** (una vez por zona): Cloudflare → `carta.cooking` → **Network** → **Pseudo IPv4** debe estar en **Off** (o en **Add header**), **nunca** en **Overwrite headers**: con *Overwrite* `CF-Connecting-IP` llega como una IPv4 inventada por cada cliente IPv6 y la API ya no puede agrupar un teléfono por su `/64`, así que quien tenga IPv6 cambia de cubo a voluntad.
   - Con T-2.8 ya en el environment: el despliegue de `api` termina en **Active** (si la variable faltara, no arrancaría) y la maestra corre la verificación del brief (skill `/carga`, «Cabecera del borde»): entrando directo a Railway, la app responde 429 antes de la petición 1201 aunque se rote `X-Forwarded-For`; a través de Cloudflare, 52 comensales detrás de una IP no reciben ninguno. Si los comensales de staging empiezan a ver «Demasiadas peticiones» a través de `staging.carta.cooking`, la regla de Cloudflare no está llegando (o su valor no coincide con el de Railway): repite los puntos 1 a 5 con un valor nuevo.
7. **Rotar el secreto sin que nadie caiga en el cubo «directo».** Durante el cambio la API acepta dos valores: el vigente (`SECRETO_DEL_BORDE`) y el nuevo (`SECRETO_DEL_BORDE_NUEVO`). Así no hace falta leer el valor viejo, que está sellado. En orden, en el mismo environment:
   1. Repasa «Antes de empezar» (en Windows, **Sincronizar entre dispositivos** apagado; en Mac, Handoff). Abre Railway → `api` → **Variables** → **New Variable** y **escribe** `SECRETO_DEL_BORDE_NUEVO` (sin copiarlo), con el valor vacío; en otra pestaña abre la regla `borde-staging` (o `borde-produccion`) de Cloudflare → **Edit**.
   2. Genera el valor nuevo con el punto 2 (queda en el portapapeles; desde aquí sólo se pega, con Ctrl+V en Windows o ⌘V en Mac). En Railway pégalo en `SECRETO_DEL_BORDE_NUEVO` → **Add** → **⋮ → Seal** → **Deploy**. Espera a que el despliegue quede **Active**: desde ahí la API acepta los dos.
   3. En Cloudflare, en **Value**: borra el valor viejo, pega el nuevo, comprueba que tiene **64 caracteres** → **Save**. Desde ahí el borde ya manda el nuevo.
   4. **Antes de quitar el viejo, comprueba que el borde ya manda el nuevo.** Espera unos minutos (el borde tarda en propagar la regla por todos sus centros) y pide `/health` como en el punto 4 a): **debe decir `nuevo`**. Si dice `vigente`, la regla aún no se propagó o no se guardó: espera y repite. Si dice nada o `null`, el valor de Cloudflare no es el de `SECRETO_DEL_BORDE_NUEVO`: **no quites el viejo**; vuelve a pegar en **Value** el valor del portapapeles (si ya no lo tienes, empieza la rotación de nuevo con otro valor, cambiando también `SECRETO_DEL_BORDE_NUEVO`). En producción, repite la comprobación al cabo de 10 minutos antes de seguir.
   5. Railway → `api` → **Variables** → en `SECRETO_DEL_BORDE`, **⋮ → Edit** → pega el valor nuevo → guarda; en `SECRETO_DEL_BORDE_NUEVO`, **⋮ → Delete**. **Deploy**. Cuando el despliegue quede **Active**, `/health` (punto 4 a) **debe decir `vigente`**: el valor nuevo ya es el vigente. Si dice nada o `null`, el valor pegado en `SECRETO_DEL_BORDE` no es el de Cloudflare: vuelve a pegarlo (o, si ya no lo tienes, rota otra vez desde el punto 7.1).
   6. Vacía el portapapeles como en el punto 5 (en Windows, si tienes el historial encendido, también **Borrar datos del Portapapeles**; en Mac, `printf '' | pbcopy`). `uv run python scripts/railway.py estado` (staging) ya no debe decir `SECRETO_DEL_BORDE_NUEVO sigue puesta`.

---

## L. Errores, caídas, métricas y alertas (T-4.2)

**Para Calvin:** todo esto está paso a paso, sin tener que leer esta sección, en el paso P5 de la página «Decisiones de Carta»; la prueba de staging (punto 4) la hizo el 30 de diciembre de 2026. Si aquí cambia algo, cambia también allá.

**Resend está apagado por decisión de Calvin (B31, 25 de diciembre de 2026):** no se crean `RESEND_API_KEY` ni `ALERTAS_CORREO_*`. Una comanda olvidada le suena al personal en turno y al dueño en su teléfono (T-4.61; hace falta `AVISOS_LLAVE`, punto 13). Lo que G1 tenga que decirte a ti llega por Sentry. Lo de Resend en esta sección se conserva por si un día se enciende; no pide código.

**Qué hace cada servicio.** *Sentry* recibe los errores de la API y de la PWA (sin IP, usuario, cookies, cabeceras ni cuerpos: qué lleva cada reporte está en `docs/legal/inventario-de-datos.md` §5). *HetrixTools* y el monitor de caídas de *Sentry* preguntan desde fuera, cada minuto, si `/health` responde, y te avisan (HetrixTools al teléfono por Telegram y por correo; Sentry por correo). *Google, Apple y Mozilla* llevan las notificaciones de comandas sin atender a los aparatos del personal y a los teléfonos del dueño, según su navegador; ven a qué aparato van, cuándo y cuánto pesan, no el texto. No hay que abrir ninguna cuenta con ellos. *Resend* manda el correo de las comandas que ningún teléfono del dueño confirmó (G1), con dos destinos (decisión B17): **a cada restaurante, sólo las suyas**, en el correo de **Ajustes → Correo**, si está comprobado; y **a ti, un resumen** sin mesas ni nombres, sólo cuando le pasa a 2 restaurantes o más y a la mitad o más de los que tienen mesas abiertas. También manda el correo para comprobar una dirección y el de una baja. Todo está **apagado mientras falte su variable**: la API y la PWA arrancan igual sin ellas.

**Variables del servicio `api`** (en `staging` primero y después en `produccion`; **las crea Calvin en el panel**, ninguna sesión las toca; las que son secreto se **sellan**, paso 5 de la sección C):

| Variable | Qué es | ¿Secreto? | De dónde sale |
|---|---|---|---|
| `SENTRY_DSN` | DSN del proyecto de **Python** de Sentry (la API) | No | Sentry → proyecto de la API → **Settings → Client Keys (DSN)** |
| `VITE_SENTRY_DSN` | DSN del proyecto de **navegador** de Sentry (la PWA). La imagen la hornea al construirse (como las `VITE_FIREBASE_*`: **redespliega** después de crearla o cambiarla) y la API la lee en ejecución para abrir `connect-src` de la CSP sólo a su host de ingesta | No | Sentry → proyecto de la PWA → **Client Keys (DSN)** |
| `METRICAS_TOKEN` | Contraseña de `GET /metrics` y de la prueba de error. Sin ella ninguna de las dos rutas existe (404) | **Sí** (sellada) | El mismo comando de PowerShell del paso 3 de «Antes de empezar» (sale una línea de 44 caracteres); en Mac o Linux, `openssl rand -base64 32`. Guárdala en tu gestor de contraseñas como «Carta METRICAS_TOKEN staging». Un valor distinto en cada environment |
| `RESEND_API_KEY` | Llave de Resend **sólo de envío** | **Sí** (sellada) | Resend → **API Keys → Create API Key → Sending access** |
| `ALERTAS_CORREO_DE` | Remitente de todos los correos, de un dominio verificado en Resend, p. ej. `alertas@carta.cooking`. Lo ven los restaurantes | No | tú |
| `ALERTAS_CORREO_PARA` | Dirección de operación de Carta: recibe el resumen cuando el fallo parece de la plataforma y los avisos de que no salen respaldos (punto 12). Las alertas de un restaurante no van aquí, van al correo que puso en Ajustes. No la dejes vacía | No | tú |
| `AVISOS_LLAVE` | La llave con la que Carta firma los avisos a los teléfonos del dueño y a los aparatos del personal (ADR-025 §6). Sin ella están apagados. **Con una incompleta la API no arranca** y sigue la versión de antes. Cambiarla desconecta todos los teléfonos; quitarla y volver a poner **la misma**, no | **Sí** (sellada) | Los pasos B y E.2 de la [Spec 007](../../docs/specs/007-avisos-al-dueno/spec.md) §6: 44 caracteres, otra en cada environment |

Sin `RESEND_API_KEY` o sin `ALERTAS_CORREO_DE` no sale ningún correo: G1 sólo escribe una línea `G1: comanda sin atender` en el log. Sin `ALERTAS_CORREO_PARA`, los restaurantes reciben lo suyo, pero el resumen y el aviso de los respaldos sólo llegan a Sentry. Nunca pegues una llave en un chat ni en un archivo del repositorio.

**Cómo se crea una variable en Railway** (las siete de la tabla, una vez por environment): [railway.com](https://railway.com) → tu proyecto → arriba, el selector de **environment** (`staging` o `produccion`) → la tarjeta **api** → pestaña **Variables** → **New Variable** → escribe el nombre a mano y pega el valor → **Add**. Las que son secreto, después: **⋮** a la derecha de la variable → **Seal** (como en el paso 5 de la sección C). Al terminar pulsa **Deploy** en la franja de cambios pendientes: `VITE_SENTRY_DSN` se hornea en la imagen, así que sin ese despliegue la PWA no la ve.

**1. Sentry.**
1. Entra a [sentry.io](https://sentry.io) → **Get started** → crea tu cuenta. En **Create Organization** pon un nombre y **elige la región de los datos** (EE. UU. o UE; [después no se puede cambiar](https://docs.sentry.io/organization/data-storage-location/), leído el 24 de diciembre de 2026): anótala, va en el aviso de privacidad (`docs/legal/inventario-de-datos.md` §5).
2. **Create Project** con plataforma **Python**, nombre `carta-api`. Repite con plataforma **Browser JavaScript**, nombre `carta-pwa`. Si Sentry te enseña código para pegar, ignóralo: Carta ya lo trae.
3. El DSN de cada proyecto: **Settings** (engrane, abajo a la izquierda) → **Projects** → el proyecto → **Client Keys (DSN)** → copia el campo **DSN**. El de `carta-api` va en `SENTRY_DSN` y el de `carta-pwa` en `VITE_SENTRY_DSN`. No son secretos.
4. En **cada** proyecto: **Settings → Projects → el proyecto → Security & Privacy** (el nombre de la sección puede cambiar) → activa **Prevent Storing of IP Addresses**. El código ya no manda la IP; esto es el cinturón de seguridad del lado de Sentry.
5. **Sólo en `carta-pwa`** (su DSN es público: cualquiera que abra la página la ve):
   - En **Security & Privacy → Allowed Domains** escribe `carta.cooking`, `panel.carta.cooking`, `staging.carta.cooking` y `panel-staging.carta.cooking`: Sentry rechaza lo que venga de otro origen.
   - El tope de eventos por DSN (**Configure → Rate Limits**) [pide plan Business](https://docs.sentry.io/pricing/quotas/manage-event-stream-guide/) (leído el 24 de diciembre de 2026): con el plan gratis no se pone. El tope lo da el código: 5 por carga de página y 30 por minuto y worker en la API (`MAX_EVENTOS_POR_CARGA`, `MAX_EVENTOS_POR_MINUTO`). **Dato por conseguir:** eventos por día en staging con el piloto (panel de Sentry → **Stats**).
6. Alertas (05 §5): en cada proyecto, **Alerts → Create Alert** → **Issues**: una regla que mande **correo al primer error nuevo** (la regla por defecto *New issue* sirve) y otra con umbral de **10 eventos por minuto**.
7. Pásale a la maestra los dos DSN por el chat (no son secretos) o créalos tú en Railway.

**2. El aviso de caída: HetrixTools y el monitor de Sentry** (decisión B18 de Calvin del 20 de diciembre de 2026, en `docs/plan/decisiones/registro.json`). Dos vigías gratis que se cubren entre sí. HetrixTools pregunta cada minuto desde 4 ciudades por staging y por producción y te avisa al teléfono por Telegram. El monitor de Sentry (el plan gratis trae uno) vigila producción y avisa por correo. Los pasos salen de la documentación de cada uno, leída el 20 de diciembre de 2026 (`docs.hetrixtools.com` y `docs.sentry.io/product/monitors-and-alerts/monitors/uptime-monitoring/`). Las capturas de la de HetrixTools son viejas y la de Sentry no da el recorrido de menús: **si una pantalla no se parece a lo escrito, para y pregunta**.

*HetrixTools* ([hetrixtools.com](https://hetrixtools.com)):
1. **Sign Up** → confirma tu correo → entra al panel. El plan gratis tiene una condición: **entrar al panel al menos una vez cada 90 días** (su página de precios, pregunta «Is the Free plan really free for life?»). Pon un recordatorio en tu calendario. Sus [términos](https://hetrixtools.com/terms-of-service/) no prohíben usarlo para un negocio y piden una sola cuenta gratis por persona u organización (cláusulas 3.1 y 3.3, leídas el 24 de diciembre de 2026); si un día lo prohíben, la alternativa de la tarjeta B18 es UptimeRobot Solo.
2. **El aviso al teléfono, por Telegram.** Instala **Telegram** en tu teléfono (gratis). Busca el bot `hetrixtools_bot` y pulsa **START**: te contesta con tu **Chat ID**. En el panel de HetrixTools: menú lateral **Contact Lists** → **New contact list** → nombre `Calvin` → **Add a channel** → **Telegram** → pega el Chat ID. **Add a channel** otra vez → **Email** con tu correo → **Create list**. En cada canal, **Send a test**: debe llegarte el mensaje en Telegram y el correo.
3. **El monitor de staging.** **Uptime Monitors** → **Add Monitor** → **Website**. **Monitor Name:** `Carta staging`. **Website Link:** `https://staging.carta.cooking/health`. **Contact List:** `Calvin`. **Keyword:** `"sitio":"carta"`, **con sus comillas** (si la respuesta no la trae, cuenta como caída). Con `ok` no basta: si la variable `DOMINIO` deja de ser esta dirección, toda la carta da 404 y `/health` sigue en 200 con `ok` y `"sitio":null`. Una versión anterior a T-4.39 no dice `sitio`: mientras staging tenga una de ésas, la palabra es `ok`. **Locations:** las 4 que deja el plan gratis, de preferencia en América. **Checkup Frequency:** cada minuto. No hace falta tocar cuántas ciudades tienen que fallar: de fábrica avisa con [la mitad más una](https://docs.hetrixtools.com/location-fails-warning/) (3 de 4), que descarta el fallo de red de una sola ciudad (el 25 de diciembre de 2026 la pantalla ya no enseñaba ese ajuste ni el de intentos). **Medido en staging el 30 de diciembre de 2026:** Telegram avisó en 1 minuto de la caída y en 1 minuto de la vuelta. **Add Monitor**.
4. Repite con `Carta producción` y `https://carta.cooking/health`; ahí la palabra es `ok` **hasta que se publique v0.3.0**, y `"sitio":"carta"` desde ese día. Y otra vez, desde que el panel tenga su dirección (T-4.39), con **Monitor Name** `Carta panel`, **Website Link** `https://panel.carta.cooking/health` y **Keyword** `"sitio":"panel"`, **con sus comillas**. El panel puede caerse solo, con la carta arriba: tiene su propio DNS, su certificado y su dominio en Railway. El plan gratis admite [15 monitores](https://hetrixtools.com/pricing/uptime-monitor/) (consultado el 22 de diciembre de 2026) y aquí se usan 3. **Antes de una marcha atrás** a una versión anterior a T-4.39, que no dice `sitio`, pausa `Carta panel` y regresa la palabra del otro a `ok` ([`deploy/README.md`](../README.md) §4): si no, los dos marcan caída sin serlo.
   **Desde que publiques los textos legales en producción** (sección M), otro más: **Monitor Name** `Carta privacidad`, **Website Link** `https://carta.cooking/privacidad` y **Keyword** `Aviso de privacidad`. `/health` no se entera si los textos se apagan solos, y tenerlos a la vista es obligación.
5. Si HetrixTools marca caída con la API arriba, mira **Cloudflare → Security → Events**: una regla del borde puede estar frenando sus preguntas. Su documentación no da un `User-Agent`; sólo publica sus direcciones IP (`docs.hetrixtools.com/uptime-monitoring-ip-addresses/`).

*El monitor de Sentry* (la cuenta del punto 1):
6. Abre [sentry.io/monitors/new](https://sentry.io/monitors/new/) → el monitor de tipo **Uptime**. **URL:** `https://carta.cooking/health` (producción: el plan gratis trae **un** monitor). **Method:** `GET`. **Interval:** `1 minute`. **Failure Tolerance** (en **Thresholds**): `2`. El valor por defecto es 3 fallos seguidos, que con un minuto son ≈ 3 min, justo el criterio. Con 2 son ≈ 2 min [supuesto: la cuenta es de la documentación de Sentry, no está medida]. Asígnalo al proyecto `carta-api` y guarda.
7. Para que avise, una alerta sobre ese monitor (**Alerts → Create Alert**, la de caídas o *uptime*) con **correo** como acción: el plan gratis sólo avisa por correo (su página de precios).
8. Sus preguntas llegan con `User-Agent: SentryUptimeBot/1.0` y una cabecera `Sentry-Trace`, que la API no sigue (su `traces_sampler` da 0, T-4.2).

`/health` responde `{"status":"ok","borde":…,"sitio":…}` sin ningún dato de nadie y acepta `HEAD`. El menú público también contesta a `HEAD` (`HEAD /api/v1/p/menu/<slug>`).

**3. Resend.**
1. Entra a [resend.com](https://resend.com) → **Sign up** → confirma tu correo.
2. **Domains → Add Domain** → escribe `carta.cooking` → **Add**. Resend te enseña una tabla de registros DNS: un `MX` y dos `TXT` (SPF y DKIM), o registros `CNAME` en su lugar, que es lo que puede dar a los dominios creados después de agosto de 2026. Manda lo que diga tu tabla. No enciendas **Receiving/Inbound**: Carta sólo envía por Resend, y lo que entra lo recibe Cloudflare (punto 3 bis).
3. En otra pestaña: [dash.cloudflare.com](https://dash.cloudflare.com) → `carta.cooking` → **DNS → Records → Add record**, uno por cada fila de la tabla de Resend: copia **Type**, **Name** y **Content/Value** tal cual (en un `MX` pon también la **Priority** que diga la tabla). Deja **Proxy status** en **DNS only** (nube gris).
4. De vuelta en Resend, en el dominio: **Verify DNS Records**. Cuando termina, el dominio dice **Verified** en verde (puede tardar unos minutos; si sigue en **Pending**, espera y vuelve a pulsar).
**4 bis. En producción, antes de poner la llave: cuántos restaurantes se quedarían sin avisos.** Con la versión que trae T-4.58 ya desplegada: Railway → environment **produccion** → mira en **api** → **Variables** qué tarjeta nombra `DATABASE_URL` → abre **esa** tarjeta → **Data** → **Query** → pega y **Run**. Sólo lee, y sólo da números:
```sql
SELECT count(*) AS con_correo,
       count(*) FILTER (WHERE correo_comprobado_huella IS NULL) AS sin_comprobar
  FROM restaurante
 WHERE activo AND btrim(coalesce(email, '')) <> '';
```
Si `sin_comprobar` no es 0, **pídele a cada dueño que abra su panel**: el correo con el que entra se comprueba solo, también sin la llave. Repite la consulta. Los que queden usan otro correo, y les toca el punto 9. No cuenta a quien cambió de correo después de comprobarlo ni a quien ya no tiene al dueño que lo comprobó: a ésos se lo dice su Ajustes.

5. **API Keys → Create API Key** → **Name:** `carta-staging` → **Permission:** **Sending access** → **Domain:** `carta.cooking` → **Add**. Resend enseña la llave **una sola vez**: cópiala y pégala directo en Railway como `RESEND_API_KEY` (y **Seal**). Nunca en un chat ni en un archivo.
6. `ALERTAS_CORREO_DE` es una dirección de ese dominio, p. ej. `alertas@carta.cooking`, y `ALERTAS_CORREO_PARA` la tuya de operación.
7. **Cuánto deja el plan gratis:** 100 correos al día (día UTC) y 3,000 al mes, y cada destinatario cuenta ([cuotas de Resend](https://resend.com/docs/knowledge-base/account-quotas-and-limits), leído el 22 de diciembre de 2026). Cada proceso de la API que revisa manda, en 24 horas corridas, como mucho 24 a cada restaurante, 24 entre los de una misma cuenta y 80 entre todos [supuestos]; pasados los 80 sólo salen tu resumen, el primer correo de cada restaurante y el primer aviso de respaldos (punto 12) en esas 24 horas, y a Sentry llega un `ErrorCorreo: 80 correos en 24 h entre todos`. Con tu resumen (24), los correos para comprobar una dirección (15) y los de las bajas (15), un día con todo a la vez son **134**, más de los 100 (la cuenta está en la cabecera de `app/services/alertas.py`), y si un segundo proceso toma el relevo, por un despliegue o una caída, pueden ser más. Pasados los 100 Resend contesta 429, Carta deja de intentar hasta la revisión siguiente (o hasta cuando Resend diga, una hora como mucho) y a Sentry llega `ErrorCorreo: Resend respondió 429`, con la cuota que se acabó, como mucho una vez por hora. Una caída larga de Resend también gasta los topes de Carta, hasta 4 por hora y restaurante: después de varias horas pueden callar a alguien hasta que pasen las 24. **Dato por conseguir:** cuántos manda el piloto (la línea `G1: correo enviado` del log); con él se decide si hace falta el plan de pago.
8. **Staging y producción comparten la cuota si usan la misma cuenta de Resend**, aunque cada uno tenga su llave: la cuota es de la cuenta. Una tarde de pruebas en staging puede dejar a producción sin correos ese día. Si las pruebas van a mandar muchos, quita antes `RESEND_API_KEY` de staging.
9. **Con la llave puesta en producción, cada restaurante necesita su correo comprobado en Ajustes → Correo.** Hasta entonces no le llega nada (sólo queda la línea en el log, con el código `CORREO_SIN_COMPROBAR`): si nadie lo hace, G1 no le avisa a nadie. Si es el correo con el que entra el dueño, se comprueba solo la primera vez que abra el panel. Si es otro, el dueño toca **Mandar el correo** y quien lo recibe, **Sí, avísenme aquí**. Va después de la llave porque ese correo sale por Resend.
10. **Revisa los rebotes.** Resend → **Emails**: un correo que rebotó o que alguien marcó como spam sale con ese estado. Desde entonces Resend **acepta** los siguientes a esa dirección y no los entrega ([direcciones suprimidas](https://resend.com/docs/dashboard/emails/email-suppressions), leído el 22 de diciembre de 2026), así que Carta cree que salieron. Mira esa lista al encender la llave y una vez por semana durante el piloto [supuesto], y pídele al restaurante que corrija su correo.
11. **No prendas el seguimiento de clics ni de aperturas** (Resend → **Domains** → `carta.cooking` → **Configuration**). Vienen apagados ([guía](https://resend.com/docs/dashboard/domains/tracking), leída el 24 de diciembre de 2026). Prendidos, el botón para comprobar un correo pasaría por una dirección de Resend, con su pase dentro.

**3 bis. El correo que entra: `hola@carta.cooking`** (decisión B28 de Calvin del 23 de diciembre de 2026). **Encendido por Calvin el 25 de diciembre de 2026:** los `MX` y el `SPF` del dominio apuntan a Cloudflare, que lo recibe gratis y lo reenvía. No choca con Resend: su `MX` va en `send.carta.cooking` y no en la raíz ([Resend](https://resend.com/docs/knowledge-base/how-do-i-avoid-conflicting-with-my-mx-records)), y puede hacerse antes o después del punto 3. Pasos según la [documentación de Cloudflare](https://developers.cloudflare.com/email-service/get-started/route-emails/), leída el 23 de diciembre de 2026:
1. [dash.cloudflare.com](https://dash.cloudflare.com) → **Compute → Email Service → Email Routing → Destination Addresses** → escribe tu correo de siempre y envíalo → abre el mensaje que te llega y pulsa **Verify email address**. Sin eso, Cloudflare rechaza la regla del paso 3.
2. **Email Routing → Onboard Domain** → `carta.cooking` → **Done**. Añade tres `MX`, un `TXT` de SPF y uno de DKIM en `cf2024-1._domainkey`. Si dice que ya hay `MX` de otro proveedor (error 2008), detente y pregunta.
3. **Routing Rules → Create routing rule** → **Email pattern:** `hola`, dominio `carta.cooking` → **Action:** *Send to an email* → **Destination:** tu correo → **Save**. Otra igual con `alertas`, para que te llegue lo que alguien conteste a un aviso. Lo que no tenga regla rebota.
4. Prueba desde **otra** cuenta de correo, distinta de la que recibe; mira también en spam.
5. Comprobación desde cualquier lado, sin entrar a Cloudflare: `https://cloudflare-dns.com/dns-query?name=carta.cooking&type=MX` con la cabecera `accept: application/dns-json` da los servidores de `mx.cloudflare.net`.

**Cloudflare sólo recibe y reenvía:** tu respuesta sale con tu dirección personal. **Marcha atrás:** Email Routing → `carta.cooking` → **Settings → Disable Email Routing**; quita sus registros y no toca los de Resend.

**4. La prueba final de staging** (la hija la dejó lista; necesita las cuentas de arriba y un despliegue de `master` con esta tarea). **Calendario:** los pasos 1, 2, 4 y 5 no molestan a nadie y se pueden hacer cuando las cuentas estén; **el paso 3 (la caída) baja la API de staging, así que sólo desde el lunes 21 de diciembre y coordinado con la maestra**: el domingo 20 es la prueba de «Tres teléfonos y un iPhone» en staging y desde el lunes T-4.4 mide carga ahí. Nunca en producción.

Antes de los pasos 1 y 4, deja tu `METRICAS_TOKEN` de staging en una variable de la terminal **sin que se vea**:
- **Windows (PowerShell):**
  ```powershell
  $token = (Get-Clipboard -Raw).Trim(); Set-Clipboard " "; "Largo: $($token.Length)"
  ```

  Pégala y **no pulses Enter todavía**: copia antes la contraseña (de tu gestor, o de Railway si la variable aún no está sellada) y entonces vuelve y pulsa Enter. Toma lo copiado y vacía el portapapeles. Debe decir el largo de tu contraseña (44 si la creaste con el comando de «Antes de empezar»); si dice otro número, repítelo.
- **Mac / Linux:**
  ```bash
  printf 'METRICAS_TOKEN de staging: '; read -rs TOKEN; echo
  ```
Al terminar cierra la ventana de la terminal: la variable no queda guardada en ningún archivo.

1. **Un error forzado llega a Sentry.**
   - **Windows (PowerShell):**
     ```powershell
     $r = try { Invoke-WebRequest -Method Post -UseBasicParsing -Uri https://staging.carta.cooking/metrics/prueba-de-error -Headers @{ Authorization = "Bearer $token" } } catch { $_.Exception.Response }
     $r.StatusCode
     ```
     Debe decir `500` (o `InternalServerError`). Su número de petición: en PowerShell 5, `$r.Headers['X-Request-ID']`; en PowerShell 7, `$r.Headers.GetValues('X-Request-ID')`.
   - **Mac / Linux:**
     ```bash
     curl -si -X POST -H "Authorization: Bearer $TOKEN" https://staging.carta.cooking/metrics/prueba-de-error | head -8
     ```
   El cuerpo es el de siempre (`ERROR_INTERNO`) y la cabecera `X-Request-ID` trae el número de la petición. En **Sentry → `carta-api` → Issues** debe aparecer en segundos `RuntimeError: Prueba de error de Carta (T-4.2)…` con la etiqueta `request_id` **igual** a esa cabecera. Comprueba que el evento **no** muestra IP, usuario, cookies ni cabeceras. Un 404 en lugar del 500 es que `METRICAS_TOKEN` no está o no coincide con el que escribiste.
2. **La PWA**, dos veces: en `https://staging.carta.cooking/` y en `https://panel-staging.carta.cooking/`. Si la del panel no llega, falta en **Allowed Domains** (punto 1.5): sin eso, «cero errores del panel» no quiere decir nada. Abre la dirección en el navegador de tu computadora → tecla **F12** → pestaña **Console** → escribe `setTimeout(() => { throw new Error('prueba de la PWA') })` y Enter. Debe llegar a **Sentry → `carta-pwa` → Issues** con la etiqueta `area` y sin IP. (El SDK se descarga después de la carga, sólo si la imagen se construyó con `VITE_SENTRY_DSN`; si no llega, revisa que redesplegaste tras crear la variable.)
3. **La caída** (sólo desde el lunes 21, con la maestra enterada, sólo staging). **Railway → `api` de staging → Deployments → ⋮ del despliegue activo → Remove** y empieza a contar el tiempo. Debe llegarte el mensaje de HetrixTools en Telegram, y su correo, en **≤ 3 minutos**: **anota cuántos minutos tardó** (el 30 de diciembre de 2026 fue 1). El monitor de Sentry vigila producción y no suena en esta prueba. Después **⋮ → Redeploy** en el último despliegue y comprueba que `https://staging.carta.cooking/health` vuelve a responder `ok` y que HetrixTools avisa de que ya está arriba. Este paso no se ha probado: si la pantalla de Railway no se parece a lo escrito, para y pregunta.
4. **Las métricas.**
   - **Windows (PowerShell):** `Invoke-RestMethod -Uri https://staging.carta.cooking/metrics -Headers @{ Authorization = "Bearer $token" } | ConvertTo-Json -Depth 6`
   - **Mac / Linux:** `curl -s -H "Authorization: Bearer $TOKEN" https://staging.carta.cooking/metrics`

   Da peticiones por método, plantilla de ruta y estado, y latencias p50, p95 y p99 de los últimos 5 minutos **de un worker** (la respuesta dice cuál con `worker`; con dos workers dos lecturas pueden diferir, el total es la suma). Las líneas de avisos van con método `SSE`; las sondas a R2, con método `SONDA`. Nunca va a un monitor público.
5. **G1.** Son dos correos distintos:
   1. **El del restaurante.** En el panel del restaurante de pruebas (`https://panel-staging.carta.cooking/admin/ajustes`) escribe en **Correo** una dirección tuya, **distinta de `ALERTAS_CORREO_PARA`** para no confundirlos, y pulsa **Guardar cambios**. Si no es la de tu cuenta, llega un correo: ábrelo y toca **Sí, avísenme aquí**; Ajustes debe decir «Comprobado.». Deja una comanda abierta de la mesa de pruebas sin que nadie la atienda. Si no hay ningún teléfono del dueño conectado ni aparato del personal con avisos, a los 10 minutos (y como mucho 5 más) llega **un** correo a esa dirección (con un teléfono conectado que no lo confirme, 5 minutos después de sonarle): empieza con «Aviso automático de Carta», sigue con el nombre del restaurante entre comillas, la mesa, la ronda y los minutos, y al final dice por qué llega («No tienes ningún teléfono conectado» o «Tu teléfono no confirmó la notificación») y cómo dejar de recibirlo. No se repite en los ciclos siguientes, tampoco si en ese rato se despliega o se reinicia la API. Si Resend está fallando y no confirma el envío, puede llegar repetido, como mucho cada 15 minutos: es a propósito, para no perder el aviso.
   2. **Quitarlo lo apaga.** Vacía el campo **Correo**, guarda y deja otra comanda sin atender: no llega nada y la línea `G1: comanda sin atender` sale en el log.
   3. **El resumen a `ALERTAS_CORREO_PARA`.** Con un solo restaurante con mesas abiertas **no debe llegar**. Para verlo hacen falta 2 restaurantes de staging con una comanda sin atender cada uno a la vez, y que sean al menos la mitad de los que tienen una mesa abierta con movimiento en las últimas 6 horas: llega un correo que dice cuántos restaurantes y cuántas comandas, sin mesas ni nombres, y como mucho uno por hora.

   Sólo cuentan las comandas de mesas abiertas y de las últimas 6 horas. Si Resend rechaza la llave, **Sentry** recibe un `ErrorCorreo: Resend respondió 401`, como mucho uno por hora mientras siga fallando igual (sin la llave ni la dirección); Carta lo vuelve a intentar cada 5 minutos, y mientras tanto cada comanda que no pudo salir deja una vez su línea `G1: comanda sin atender` en el log, con `codigo` `CORREO_EN_PAUSA`. Cuando la llave sirve otra vez, las que sigan sin atender salen por correo. Si rechaza la dirección de un restaurante (`Resend respondió 422`), es uno al día por restaurante, con su id: no se vuelve a intentar hasta que el dueño la cambie o pasen 24 horas.
6. **El p95 del `HEAD` a R2** (para decidir el plazo de `/ready`, 04 §8 T-4.2): tras uno o dos días de staging, `uv run python scripts/railway.py logs api | uv run python scripts/p95_sonda_almacen.py` (desde una sesión con acceso, no desde tu computadora) da el conteo, el p50, p95, p99 y el máximo de las sondas, con los fallos aparte.

**12. Si dejan de salir respaldos (T-4.66).** En `staging` y `produccion`, la API mira cada hora la carpeta `respaldos/<environment>/` del bucket privado (sólo la lista: no abre ni borra nada). Te avisa por Sentry y por correo a `ALERTAS_CORREO_PARA`, una vez cada 24 horas mientras siga. Si falta cualquiera de `RESEND_API_KEY`, `ALERTAS_CORREO_DE` o `ALERTAS_CORREO_PARA`, sólo llega a Sentry. No necesita variables nuevas. Cuando todo va bien, el log de **api** dice una vez por hora `respaldos: al día (el último llegó el …)`: así se sabe que está mirando.

- **«Carta (…): no salen respaldos de la base»** (`RespaldoAtrasado`): el más nuevo llegó hace más de 3 horas **[supuesto]** o no hay ninguno. Primer paso: tarjeta **respaldo** → **Deployments** → el último → **View Logs** (el script dice qué falló). Si no hay un despliegue de la última hora, revisa su **Cron Schedule** (`0 * * * *`, sección D) y que la corrida anterior no siga viva. Cuando vuelve a haber uno reciente llega «ya hay respaldo de la base».
- **«Carta (…): no puedo comprobar los respaldos»** (`RespaldosSinMirar`): 3 horas seguidas sin poder leer la lista. **No quiere decir que falten**: míralo en Cloudflare → R2. El log de **api** dice `respaldos: no se pudo mirar la lista (<tipo>)`: `NoSuchBucket`, el nombre del bucket privado está mal escrito; `ClientError`, R2 rechazó la petición (revisa las variables `R2_*` de **api** y su token) o R2 está fallando (míralo en [su página de estado](https://www.cloudflarestatus.com)); `EndpointConnectionError` o `ConnectTimeoutError`, no se llega a R2; `TimeoutError`, R2 tarda demasiado. Si de la avería sólo llegaste a recibir este correo, el de cierre dice «ya puedo comprobar los respaldos».

Si la API se reinicia o despliega con la avería puesta, el aviso sale otra vez; y si se arregló justo antes del reinicio, no llega el de cierre. Con la base caída no se mira nada: de eso avisan `/ready` y el vigía de fuera.

**13. Las notificaciones de comandas sin atender (T-4.61).** Sólo necesitan `AVISOS_LLAVE`, en `api` de cada environment. La prueba con teléfonos de verdad es la de la [Spec 007](../../docs/specs/007-avisos-al-dueno/spec.md) §6 y §15; aquí está lo que verás tú.

- **Cuándo suenan.** La API revisa cada 5 minutos. A los 10 sin atender, en los aparatos del personal con los avisos activados y alguien con su sesión abierta; a los 25, en los teléfonos del dueño; a los 10 en los del dueño si nadie del personal puede recibirla, o si a ninguno le salió el aviso. Cada una puede tardar hasta 5 minutos más. Deja de sonar cuando un teléfono la enseña, alguien la atiende o pasan 6 horas.
- **«restaurante sin ninguna vía para sus avisos»** (Sentry, una vez cada 24 horas por restaurante): tiene una comanda olvidada y nadie a quien avisarle. El mensaje lleva el id del restaurante. Llama al dueño: que conecte su teléfono en Ajustes → Avisos.
- **«comandas sin atender en varios restaurantes a la vez»** (Sentry, una vez cada 24 horas, y antes si son al menos el doble que en el último; sólo con el correo apagado o sin `ALERTAS_CORREO_PARA`): 2 restaurantes o más, y la mitad o más de los que tienen mesas abiertas. Parece un fallo de Carta: mira los errores y `/health`.
- **«notificación no aceptada: …»** (Sentry, uno por hora y tipo): dice qué servicio, qué contestó y cuántos envíos de cuántos. Un `403` es la llave: comprueba que `AVISOS_LLAVE` sea la de ese environment. No se borra ningún teléfono, y las que sigan sin atender suenan en la revisión siguiente. Con `429`, `5xx`, `sin respuesta` (un plazo suelto) o `no contesta` (8 seguidos), Carta lo intenta sola.
- **Cuántas se ven.** `GET /metrics` (punto 4, paso 4) trae `avisos`: `enviadas` son las que aceptó el servicio y `confirmadas` las que un teléfono enseñó. Cuenta por worker y desde que arrancó: suma los dos.
- **Marcha atrás.** Quita `AVISOS_LLAVE` y pulsa **Deploy**: en la revisión siguiente ya no suena ningún teléfono y las comandas salen por correo, a quien lo tenga comprobado. **Con el correo apagado (B31) no le llega nada a ningún restaurante:** queda la línea en el log, y a ti el aviso de «sin ninguna vía» de cada uno. Los teléfonos no se desconectan: al volver a poner **la misma** llave, suenan otra vez.

---

## M. Los textos legales (T-4.112, ADR-027)

**Para Calvin. Hoy están apagados y no hay que hacer nada.** Se encienden cuando legal haya revisado los textos, sus primeras versiones estén congeladas en `docs/legal/versiones/` ([`docs/legal/LEEME.md`](../../docs/legal/LEEME.md)) y las pantallas que los enseñan estén en producción (T-4.113 a T-4.117).

Cuatro variables del servicio `api`, en `staging` primero y después en `produccion`. **Las crea Calvin en el panel.** Los tres datos son tuyos y quedan públicos al encender: escríbelos sólo ahí, nunca en el repositorio ni en un chat, y **séllalos** (paso 5 de la sección C).

| Variable | Qué es | ¿Se sella? |
|---|---|---|
| `LEGAL_NOMBRE` | Tu nombre completo, como responsable de los datos | **Sí** |
| `LEGAL_DOMICILIO` | Tu domicilio completo. Los saltos de línea salen como comas | **Sí** |
| `LEGAL_LUGAR` | La ciudad y el estado de los juzgados que nombran los términos | **Sí** |
| `LEGAL_PUBLICAR` | `si` enciende los textos. Cualquier otro valor, o sin la variable, los deja apagados | No |

Cada dato lleva de 5 a 300 letras y ningún hueco sin llenar (`[…]`, `<…>` o `{…}`): si no, no se publica. Una ciudad de menos de 5 letras se escribe entera y con su estado.

**En este orden:**

1. Crea `LEGAL_NOMBRE`, `LEGAL_DOMICILIO` y `LEGAL_LUGAR`, sella las tres y **Deploy**. Todavía no cambia nada.
2. Crea `LEGAL_PUBLICAR` con `si` y **Deploy**.
3. Comprueba abriendo `https://staging.carta.cooking/privacidad` y lee tu nombre y tu domicilio: una sellada ya no se puede leer en Railway, así que es la única forma de ver si quedó bien escrita. Abre también `/terminos`, `/acerca` y `/derechos-de-autor`; están igual en la dirección del panel.
4. En `produccion`, crea además el monitor `Carta privacidad` (sección L, punto 4).

**Si algo no vale, Carta sigue funcionando y no publica ninguno.** El log de **api** dice al arrancar qué falta, por su nombre: `textos legales: sin publicar; falta LEGAL_DOMICILIO`. `uv run python scripts/railway.py estado` (desde una sesión) dice si están encendidos y qué variable no existe, sin leer ningún valor.

En `staging` se admite un texto sin versión congelada y sale marcado «en revisión»; uno congelado para más adelante sale desde ya, con su fecha. En `produccion`, ninguno de los dos.

**Después de publicar en producción, no los apagues.** Apagar quita los avisos pero no la obligación de darlos. Para corregir algo se saca otra versión. (En `staging` sí se pueden apagar: borra `LEGAL_PUBLICAR` o ponle `no`, y **Deploy**.)

**Si cambias de nombre o de domicilio**, ese mismo día: cambia la variable (una sellada se borra y se crea de nuevo), **Deploy**, pide a una sesión una versión nueva del aviso de privacidad y guarda los PDF. Los términos no cambian de versión.

**Guarda los PDF, fuera del repositorio,** cada vez que cambie un texto o un dato: las páginas y las pantallas con aviso corto, como se ven con tu nombre y tu domicilio (en el navegador, **Imprimir → Guardar como PDF**). El repositorio sólo guarda el texto con sus huecos: esos PDF son la prueba de lo que se vio.

**Un despliegue a producción puede detenerse por los textos** («Plazos de los textos legales» en rojo, antes de subir nada): un cambio de los términos, o de un proveedor que no es urgente, lleva menos de 30 días avisado, contando desde el primer despliegue a producción que lo llevó. El mensaje dice cuál y qué hacer: si todavía no empieza, una sesión mueve su fecha en `docs/legal/versiones/indice.json` y se vuelve a desplegar; **si ya empezó, su fecha no se toca**: una sesión mira primero el historial de despliegues.
