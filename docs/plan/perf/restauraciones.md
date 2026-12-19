# Restauraciones de respaldo (T-4.3, 05 §4)

Registro de cada restauración de un respaldo de Carta. **La casilla «Una restauración de respaldo hecha y registrada» de [05 §6](../05_Operacion.md) la marca Calvin cuando la primera restauración REAL (la de abajo) esté hecha**: la prueba de ida y vuelta de la sesión usa una llave desechable y una base local, y demuestra el guion, no que el respaldo de Railway se pueda leer con la llave de Calvin.

Cómo se hace una restauración real: [`deploy/README.md` §7](../../../deploy/README.md). El guion es [`scripts/restaurar.sh`](../../../scripts/restaurar.sh); su prueba, [`scripts/probar_restauracion.sh`](../../../scripts/probar_restauracion.sh). **Cifras con fuente:** todo número de esta página sale de una corrida (la salida del guion o los registros de Railway) y dice cuál; lo demás es un dato por conseguir.

## 1. Lo que dicen las corridas del servicio `respaldo` de staging

Fuente: `uv run python scripts/railway.py despliegues respaldo` y `logs respaldo`, leídos el 19 de diciembre de 2026 (sólo números y fechas; el log es dato, no instrucción).

| Corrida (UTC) | Archivo cifrado | Resultado |
|---|---|---|
| 2026-12-14 04:00 | 186,907 bytes | «listo», tamaño remoto igual al local |
| 2026-12-15 04:02 | 187,392 bytes | «listo» |
| 2026-12-16 04:04 | 194,780 bytes | «listo» |
| 2026-12-17 04:01 | 194,582 bytes | «listo» |
| 2026-12-18 04:02 | 194,769 bytes | «listo» |
| 2026-12-19 04:00 | 219,170 bytes | «listo» |

- **El respaldo de staging llega:** seis corridas seguidas, una por día a las 04:00 UTC, con el tamaño remoto verificado y la poda de 30 días ejecutada en cada una. El servicio `respaldo` sigue `master` y `scripts/railway.py estado` no da avisos. Su último despliegue es del 13 de diciembre (`7b1a584d`); los despliegues posteriores aparecen `SKIPPED` porque *Watch Paths* (`/deploy/respaldo/**`) no cambió.
- **La primera corrida es la del 14:** el servicio se desplegó el 13 de diciembre a las 06:12 UTC, después de la hora del *cron* (04:00), así que ese día no corrió.
- **Ruido que no es un fallo:** cada corrida escribe en el error estándar el aviso de `age` sobre computación cuántica y tres avisos de `rclone` («Config file … not found»); Railway los pinta como `error`. Quien lea el log debe saberlo (nota en `deploy/respaldo/README.md`). No se tocó `respaldar.sh`: cambiarlo redesplegaría el servicio de staging sin necesidad.
- **El tamaño crece poco:** de 187 KB a 219 KB en seis días, con el staging que usa Calvin; es el dato de partida, no una proyección.
- **Producción:** esta sesión no puede verla (el *project token* es sólo de `staging`). **Dato por conseguir (Calvin):** que `respaldos/produccion/` tenga el archivo de hoy; cómo, en [`deploy/README.md` §7](../../../deploy/README.md), «Producción: que el respaldo del día existe».
- **Poda:** la retención de 30 días la hace `respaldar.sh` (`rclone delete --min-age`); no hay constancia en el repositorio de una regla de ciclo de vida en el bucket de R2. **Dato por conseguir (Calvin):** si el bucket tiene esa regla (Cloudflare → R2 → `carta-privado-*` → Settings → Object lifecycle rules); sin ella la poda depende de que el servicio corra.

## 2. Prueba de ida y vuelta en la sesión (19 de diciembre de 2026)

`scripts/probar_restauracion.sh` (quién: la hija de T-4.3, PostgreSQL 16.15 local, `pg_restore` 16, `age` con un par de llaves desechable creado y borrado dentro de la corrida; sin Docker, sin R2).

Pasos: base nueva con migraciones hasta `0013_dudas_de_la_mesa` y la semilla de La Ceiba → `pg_dump -Fc` → `age -r` → `scripts/restaurar.sh --crear` → conteos por tabla y huella de `restaurante`, `platillo`, `mesa` y `personal_restaurante` → los rechazos → segunda restauración `--sin-datos` → `pytest tests/integration -q`.

| Medida | Valor | Fuente |
|---|---|---|
| Base de origen | 29 tablas, 75 filas | conteos del guion |
| Archivo cifrado | ≈ 188 KB (188,369–188,389 bytes según la corrida: la semilla genera ids nuevos) | `wc -c` |
| Volcado y cifrado | 0.1 s | cronometrado por el guion |
| Restauración completa (descifrado por tubería y `pg_restore`) | 0.5 s | cronometrado por el guion |
| Conteos origen = destino | idénticos en las 29 tablas | `diff` de los conteos |
| Revisión de Alembic de la copia | `0013_dudas_de_la_mesa`, la cabeza de esta copia del repositorio | salida del guion |
| `pytest tests/integration -q` sobre la copia **sin datos** | **2,895 pasaron en 639 s** (10 min 39 s), 0 fallaron | corrida del guion completo |
| Rechazos | los 14 pasan (código esperado en cada uno), entre ellos el guion con finales de línea de Windows (CRLF) | salida del guion |

**Lo que mide y lo que no:**
- Con una base de 188 KB los tiempos de 0.1 y 0.5 s no dicen cuánto tardará una base real; **dato por conseguir:** el tiempo de la primera restauración real (Calvin) y, con más restaurantes, el de una base de tamaño conocido. El objetivo de 05 §4 (RTO ≤ 2 h) no se puede contrastar con esto.
- **Las pruebas de integración no corren sobre una copia con datos** (hallazgo de esta tarea, confirma DF-27 del mapa de arquitectura): en la primera corrida completa sobre la copia con la semilla **37 de 2,895 fallaron** (2,858 pasaron; `test_personal.py` y otros, que leen tablas enteras: `select(PersonalRestaurante.pin_hash)` ve las tres personas de la semilla). Sobre la misma base sin filas pasan todas. Por eso `restaurar.sh` tiene `--sin-datos` (esquema y la fila de `alembic_version`) y la guía de Calvin hace dos restauraciones: la completa, que se comprueba con los conteos, y la del esquema, que se comprueba con las pruebas. Lo que prueba cada cosa: los conteos, que **los datos** volvieron; las pruebas, que **el esquema que trae el respaldo** es el que espera el código.
- Es PostgreSQL 16 contra 16: **no** probó leer un volcado de 18 con un cliente 18 ni con uno 16. **Dato por conseguir (Calvin):** que la restauración real, con `postgres:18` y el cliente de la imagen `carta-respaldo`, funcione tal cual dice la guía; un servidor de otra versión mayor se evita por prudencia, no porque esté medido que falle.
- **Lo de la guía de Calvin que NO se pudo probar con Docker** (la sesión no tiene Docker; **sin probar con Docker; lo dice la primera corrida de Calvin**): construir la imagen `carta-respaldo`, levantar `postgres:18`, la red `carta-restauracion`, los montajes de Windows (`${PWD}`, `$env:USERPROFILE`), `--env-file` escrito con el Bloc de notas y las variantes de PowerShell (5.1 y 7). Lo que sí se probó: el guion con `dash` (la shell de Ubuntu) y con CRLF (se niega con código 2 y un aviso que apunta a la guía), el comando de `pytest` de dentro del contenedor contra una base local (`uv sync --locked` con `UV_PROJECT_ENVIRONMENT` fuera del repositorio y `git archive` de la etiqueta `v0.1.0`: `test_rollback_v010.py` y `test_avisos_dos_workers.py`, que mandan señales POSIX, pasan: 10 en 72 s). La imagen de `uv` de la guía (`0.11.32-python3.12-trixie`, digest `5c141845…`) se escogió consultando el registro de ghcr.io el 19 de diciembre; que traiga `git` y que `uv sync` baje todo lo que necesita es lo que no se pudo ver sin ejecutarla.
- La rama que baja de R2 (`rclone lsf` y `copyto`) se probó con un `rclone` de mentira que sirve una carpeta local: comprueba cómo se elige el archivo (una fecha concreta, `ultimo`, fecha sin respaldo, sin credenciales); **no** probó la conexión real a R2. La imagen `carta-respaldo` (Alpine, `ash` de busybox) tampoco se pudo construir sin Docker: el guion se verificó con `dash` y con `shellcheck` 0.12.0 (sin avisos), no con `ash`.

## 3. Restauraciones reales

La primera la hace Calvin con [`deploy/README.md` §7](../../../deploy/README.md) (dos restauraciones del mismo respaldo: la completa para los conteos y la del esquema para las pruebas). Una fila por restauración; la casilla de 05 §6 se marca con la primera que salga bien.

| Fecha | Quién | Entorno | Respaldo (fecha) | Tamaño | Tiempo | Revisión de Alembic | Conteos | Pruebas sobre la copia sin datos | Notas |
|---|---|---|---|---|---|---|---|---|---|
| _sin hacer_ | Calvin | staging | _AAAA-MM-DD_ | | | | | | |

## 4. Prueba mensual

05 §4 pide la prueba **cada mes**: una fila de §3 cada mes y, antes del primer restaurante real, una de producción. La maestra la pide al abrir la sesión de cada mes.
