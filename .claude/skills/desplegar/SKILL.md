---
name: desplegar
description: Procedimiento para desplegar Carta a staging o producción en Railway y para hacer rollback, con los límites que no se cruzan (producción sólo por etiqueta v* sobre master, nunca railway redeploy). Úsala cuando el usuario diga "/desplegar", "despliega", "sube a staging", "saca la versión", "rollback" o "revierte producción".
---

# /desplegar — staging por push, producción por etiqueta

> Esta skill es el mapa. Los pasos clic a clic y los comandos exactos viven en
> [`deploy/README.md`](../../../deploy/README.md) (despliegue y rollback) y
> [`deploy/railway/README.md`](../../../deploy/railway/README.md) (montaje inicial). Léelos antes de
> actuar y **no copies su contenido aquí**: si cambian, esta skill sigue siendo cierta.

## Qué hace cada ambiente

| Ambiente | Cómo llega el código | Quién lo dispara |
|---|---|---|
| `staging` | Railway construye solo cada push a la rama elegida en el panel (`master`; mientras no esté integrado, la rama que diga `deploy/README.md`) y espera al CI (**Wait for CI**) | un push |
| `produccion` | `.github/workflows/deploy.yml`: trabajos `verificar` → `produccion` → `humo` → `publicar` | una etiqueta `vX.Y.Z` |

En los dos, Railway corre antes `uv run python scripts/predespliegue.py` (migra, salvo si la base va por
delante del código: entonces avisa y no migra) y sólo cambia el tráfico cuando `/health` responde.

## Antes de desplegar (siempre)

1. Puerta de calidad en verde y CI verde sobre el commit (`uv run ruff check . && uv run ruff format --check . && uv run mypy && uv run pytest -q`).
2. Para producción: el commit **ya está en `master`** (se etiqueta *después* del merge; `deploy.yml` rechaza otra cosa) y staging funciona con él.
3. Si hay migración nueva, debe ser compatible hacia atrás (expandir → usar → contraer, 05 §3): el código anterior tiene que seguir funcionando con el esquema nuevo.
4. **¿Cuántas migraciones sube producción?** Cuenta desde la de su última etiqueta. Si son varias (la siguiente a `v0.2.0` lo es), dile a Calvin que apruebe **con los restaurantes cerrados** (`deploy/README.md` §3, punto 8). No lo «arregles» con `transaction_per_migration=True` en `migrations/env.py`: desde la segunda revisión se pierden `lock_timeout` y el candado entre migraciones, sin ningún error (revisión de T-4.38).

> **Si se perdió la base o los datos están mal**, no es un despliegue ni un rollback: `deploy/README.md` §8 (T-4.37). Y si producción cambió de base alguna vez, el botón **Rollback** de Railway la regresaría a la de antes, porque restaura también las variables: se vuelve atrás por etiqueta.

## Límites (no se cruzan sin pedirlo)

- **Producción sólo por etiqueta `v*` sobre `master`.** Nunca `railway up` a mano contra `produccion`, nunca push a `master` para forzar un despliegue.
- **Lanzar «Publicar versión» es pedir un despliegue a producción**: sólo con la versión exacta que el usuario pidió, y sabiendo que el despliegue no ocurre hasta que él lo aprueba en GitHub. Nunca una etiqueta a mano para saltarse esa aprobación.
- **Rollback = Rollback.** Botón **Deployments → ⋮ → Rollback** en Railway, o `deploy.yml` (*Run workflow*) con la etiqueta anterior. **Nunca `railway redeploy`**: repite el último despliegue, no vuelve atrás. Si entre versiones se rotó un secreto, el botón reactiva el viejo: usa la etiqueta.
- El rollback nunca baja la base; las migraciones son hacia adelante y compatibles.
- **El `sha` de un despliegue de GitHub es el de la corrida, no el del código que se subió**: con *Run workflow* y con `publicar.yml` es la punta de `master`. Qué salió lo dice el `?version=` de `environment_url`; quien lea el historial de despliegues (la guarda de los textos legales) lee ése (T-4.112).
- **Rollback a `v0.1.0`: después del Rollback, Calvin corre `deploy/rollback/v0.1.0.sql`** en la base de producción (`deploy/README.md` §4, T-3.22): devuelve las mesas en cuenta cerrada o pagada y los comensales retirados a estados que `v0.1.0` entiende. Sin ese paso esas mesas quedan en «mesa cerrada». **A `v0.2.0` le toca otro archivo, `deploy/rollback/v0.2.0.sql` (T-4.62), y antes de pulsar se avisa a los restaurantes:** esa versión no tiene app del personal. No se cambian uno por otro: el de `v0.1.0` borra pagos validados. La sesión nunca corre ninguno contra staging ni producción; quien escriba un estado nuevo amplía los dos y sus pruebas (`tests/integration/test_rollback_v010.py` y `test_rollback_v020.py`).
- Secretos sólo en el panel de Railway y en el Environment `produccion` de GitHub. Ni en el repositorio, ni en el chat, ni en un `.env` commiteado (`CLAUDE.md`, regla 12). No leas `.env*` de `deploy/`.
- Cloudflare (DNS, caché del menú, límite de tasa) lo opera la sesión maestra, no esta skill.

## Procedimiento

**Staging:** integrar en la rama que sigue staging → push → `uv run python scripts/railway.py esperar api` (o mirar *Deployments* de `staging/api` en el panel) → `curl -sf https://staging.carta.cooking/health` y `/ready`. Si `scripts/railway.py estado` avisa de que `api` no sigue `master`, lo fusionado no está desplegado: es un ajuste del panel (Source → Branch). Desde T-4.39 se miran las dos direcciones: `/health` dice `"sitio":"carta"` en la carta y `"sitio":"panel"` en la del panel; `null` es que el nombre no llega o que `DOMINIO` o `DOMINIO_PANEL` no es ése, y **es una caída aunque `/health` siga en 200**: todo lo demás de esa dirección da 404. Por eso los monitores buscan `"sitio":"carta"` y no `ok`.

**Y las cabeceras (AC-43.18, T-4.43), también en staging:** `python3 scripts/comprobar_cabeceras.py --carta https://staging.carta.cooking --panel https://panel-staging.carta.cooking`, cuando `api` ya sirve lo fusionado. Sale con 0 (coincide), 1 (no coincide) o 2 (no pudo comprobar, que **no es un verde**); el resultado se anota en la fila de la integración en 04 §11. En producción lo corre solo el trabajo `humo` (menos con las etiquetas `v0.1.*` y `v0.2.*`). Si cambias una cabecera en `app/`, cambia la tabla del guion en el mismo PR: no la importa, a propósito.

**Producción:** `git fetch origin master` → `git tag vX.Y.Z origin/master` → (confirmación del usuario) → `git push origin vX.Y.Z` → vigilar `deploy.yml`. Si `humo` sale rojo pero `produccion` verde, no falló producción (DNS o certificado del primer despliegue): comprobar `/health` y *Re-run failed jobs*.

**Rollback:** primero el botón de Railway (un clic, menos de un minuto); si no está disponible o hubo rotación de secretos, `deploy.yml` con la etiqueta anterior. Si la etiqueta es `v0.2.0` o `v0.1.0`, con ella ya sirviendo Calvin corre el archivo de esa versión en `deploy/rollback/` (`deploy/README.md` §4). Después: abrir Sentry/logs, anotar el incidente en `docs/incidentes/` (05 §8) y arreglar en rama.

## Si falta algo

`RAILWAY_TOKEN` vive sólo en el Environment `produccion` de GitHub, y lo que requiera el panel de Railway en **producción** (variables, servicios) es de Calvin: dilo y detente en vez de improvisar. En **staging** la sesión sí puede mirar y operar con el skill `/railway` (`uv run python scripts/railway.py estado`, `despliegues`, `logs`, `variables`, `redesplegar`; T-0.9): úsalo para seguir un despliegue después del push y para leer por qué falló, antes de pedirle nada a Calvin. Los secretos, la rama que sigue un servicio y el Rollback siguen en el panel.

## Lecciones del primer despliegue (11 de noviembre de 2026)

- **Railway:** los servicios son del proyecto (nombre único) y se importan a `produccion` con **Sync** desde `staging`; en produccion `api` queda **sin fuente** (Disconnect) y lo despliega `deploy.yml`. Las variables son por environment y las selladas no se copian: pégalas de nuevo. Un cambio de variable redespliega (2 a 4 min).
- **El PR de `VERSION` es la guía de revisión de Calvin** (`07_Spec_Driven.md` §9.3): su descripción lista los PR fusionados desde la última etiqueta de producción, en orden de lectura, con qué cambia cada uno, por qué y su nivel de riesgo, más el enlace `v<anterior>...master` y lo validado en staging. Sólo se abre cuando él dice la versión y sólo lo fusiona él; a staging, en cambio, fusiona la maestra sin esperar.
- **Las versiones se publican con el workflow «Publicar versión»** (`publicar.yml`): cuando Calvin dice la versión, la maestra abre un PR que cambia sólo el archivo `VERSION` (p. ej. `v0.0.2`); al fusionarlo, el workflow corre en `master`, espera al CI, crea la etiqueta y la Release y lanza `deploy.yml`, que **espera la aprobación de Calvin** en el Environment `produccion` (required reviewer). La sesión no empuja etiquetas a mano (permisos) ni puede lanzar workflows por la API (403, la integración no tiene `actions: write`): el PR de `VERSION` es su manera de lanzar. La maestra sigue la corrida con `actions_list` sobre `publicar.yml` y `deploy.yml`.
- **`FIREBASE_PROJECT_ID` con sufijo** (`carta-staging-743b1`): sin él la API rechaza todos los tokens y el panel expulsa con «Tu sesión terminó». Para acotarlo: token real por REST con la apiKey pública del bundle y la API en local con las mismas variables.
- **Cloudflare** (conector): CNAME con proxy y TXT sin proxy, *Full (strict)* funciona con Railway, *Always Use HTTPS* y TLS 1.2, reglas de caché, tasa y WAF; una llamada con `User-Agent` de script recibe 403 1010 del *Browser Integrity Check*: usa un UA de navegador en las pruebas.
- **Las cabeceras se comprueban a través del borde, no sólo contra el origen** (12 de noviembre): con el *Browser Cache TTL* de la zona en 4 h, Cloudflare manda al navegador `Cache-Control: max-age=14400` para los estáticos de extensión cacheable (`sw.js`, los íconos) aunque el origen diga `no-cache`; el borde sí revalida (`cf-cache-status: REVALIDATED`). Para el service worker no rompe nada (el navegador se salta su caché HTTP al buscar un worker nuevo y el registro usa `updateViaCache: 'none'`), pero la regla limpia es una *Cache Rule* para `/sw.js` con *Browser TTL: Respect origin* (propuesta a Calvin). Compara `curl -sI https://staging.carta.cooking/sw.js` con el mismo `curl` al borde de Railway con la cabecera `Host`.
- **Staging `/ready`** devuelve un 503 `ALMACEN_NO_DISPONIBLE` aislado de vez en cuando (sonda a R2 de 3 s); `/health` no se ve afectado (nota en T-4.1).
- **Tras cada despliegue se compara la CSP** (desde T-4.43 lo hace `scripts/comprobar_cabeceras.py`, arriba): en `v0.0.2` producción no traía `frame-src` porque `FIREBASE_CSP_FRAME_SRC` faltaba en Railway, y la API arranca igual, sólo falla el acceso con Google.
- **Toda comprobación de configuración es positiva** (ronda 3 de T-2.8, 5 de diciembre): «no aparece un aviso» o «no hubo 429» también se cumple con la regla ausente o un valor mal tecleado. Pide la señal que sólo da la configuración buena: para la cabecera del borde, `curl -s https://<host>/health` debe decir `"borde":"vigente"` (`"nuevo"` a mitad de una rotación) y, entrando directo a Railway, `null` (`borde.mjs --prueba regla`, skill `/carga`; guía de Railway, paso K.4).
