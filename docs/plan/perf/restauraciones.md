# Restauraciones de respaldo y ensayo de recuperación (T-4.3 y T-4.37, 05 §4)

Registro de cada restauración de un respaldo de Carta. **La casilla «Una restauración de respaldo hecha y registrada» de [05 §6](../05_Operacion.md) la marca Calvin cuando la primera restauración REAL (la de abajo) esté hecha**: la prueba de ida y vuelta de la sesión usa una llave desechable y una base local, y demuestra el guion, no que el respaldo de Railway se pueda leer con la llave de Calvin.

Cómo se hace una restauración real: [`deploy/README.md` §7](../../../deploy/README.md); cómo se vuelve a poner producción en marcha con un respaldo, §8. El guion es [`scripts/restaurar.sh`](../../../scripts/restaurar.sh); su prueba, [`scripts/probar_restauracion.sh`](../../../scripts/probar_restauracion.sh). **Cifras con fuente:** todo número de esta página sale de una corrida (la salida del guion o los registros de Railway) y dice cuál; lo demás es un dato por conseguir.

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
- **Producción:** esta sesión no puede verla (el *project token* es sólo de `staging`). **Dato por conseguir (Calvin):** que `respaldos/produccion/` tenga el archivo de hoy; cómo, en [`deploy/README.md` §7](../../../deploy/README.md), «Producción: que el respaldo de la última hora existe».
- **Poda:** desde T-4.50 el respaldo es de cada hora y `respaldar.sh` guarda todos los de 48 horas y uno por día durante 30 ([`deploy/respaldo/README.md`](../../../deploy/respaldo/README.md)); además, los dos buckets privados tienen la regla de ciclo de vida `respaldos-90-dias`, que borra bajo `respaldos/` a los 90 días ([`deploy/railway/README.md`](../../../deploy/railway/README.md), «Valores reales»). **Por confirmar (Calvin, pendiente P9):** que la regla siga puesta en el panel (Cloudflare → R2 → `carta-privado-*` → Settings → Object lifecycle rules).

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
- Con una base de 188 KB los tiempos de 0.1 y 0.5 s no dicen cuánto tardará una base real; el de una base de tamaño conocido está en §5; **dato por conseguir:** el tiempo de la primera restauración real (Calvin).
- **Las pruebas de integración no corren sobre una copia con datos** (hallazgo de esta tarea, confirma DF-27 del mapa de arquitectura): en la primera corrida completa sobre la copia con la semilla **37 de 2,895 fallaron** (2,858 pasaron; `test_personal.py` y otros, que leen tablas enteras: `select(PersonalRestaurante.pin_hash)` ve las tres personas de la semilla). Sobre la misma base sin filas pasan todas. Por eso `restaurar.sh` tiene `--sin-datos` (esquema y la fila de `alembic_version`) y la guía de Calvin hace dos restauraciones: la completa, que se comprueba con los conteos, y la del esquema, que se comprueba con las pruebas. Lo que prueba cada cosa: los conteos, que **los datos** volvieron; las pruebas, que **el esquema que trae el respaldo** es el que espera el código.
- Es PostgreSQL 16 contra 16: **no** probó leer un volcado de 18 con un cliente 18 ni con uno 16. **Dato por conseguir (Calvin):** que la restauración real, con `postgres:18` y el cliente de la imagen `carta-respaldo`, funcione tal cual dice la guía; un servidor de otra versión mayor se evita por prudencia, no porque esté medido que falle.
- **Lo de la guía de Calvin que NO se pudo probar con Docker** (la sesión no tiene Docker; **sin probar con Docker; lo dice la primera corrida de Calvin**): construir la imagen `carta-respaldo`, levantar `postgres:18`, la red `carta-restauracion`, los montajes de Windows (`${PWD}`, `$env:USERPROFILE`), `--env-file` escrito con el Bloc de notas y las variantes de PowerShell (5.1 y 7). Lo que sí se probó: el guion con `dash` (la shell de Ubuntu) y con CRLF (se niega con código 2 y un aviso que apunta a la guía), el comando de `pytest` de dentro del contenedor contra una base local (`uv sync --locked` con `UV_PROJECT_ENVIRONMENT` fuera del repositorio y `git archive` de la etiqueta `v0.1.0`: `test_rollback_v010.py` y `test_avisos_dos_workers.py`, que mandan señales POSIX, pasan: 10 en 72 s). La imagen de `uv` de la guía (`0.11.32-python3.12-trixie`, digest `5c141845…`) se escogió consultando el registro de ghcr.io el 19 de diciembre; que traiga `git` y que `uv sync` baje todo lo que necesita es lo que no se pudo ver sin ejecutarla.
- La rama que baja de R2 (`rclone lsf` y `copyto`) se probó con un `rclone` de mentira que sirve una carpeta local: comprueba cómo se elige el archivo (una fecha concreta, `ultimo`, fecha sin respaldo, sin credenciales); **no** probó la conexión real a R2. La imagen `carta-respaldo` (Alpine, `ash` de busybox) tampoco se pudo construir sin Docker: el guion se verificó con `dash` y con `shellcheck` 0.12.0 (sin avisos), no con `ash`.

### La vuelta a producción (22 de diciembre de 2026, T-4.37)

El mismo guion ensaya ahora, en local, el día que se pierde: el código de **ayer** (el commit anterior a la última migración) con su base, su respaldo, un despliegue con migración y un día de trabajo; después restaura al lado, enciende la aplicación de hoy sobre la base nueva y la usa con **las mismas cookies** de los teléfonos que seguían abiertos ([`scripts/dia_perdido.py`](../../../scripts/dia_perdido.py)). PostgreSQL 16.15 local, `age` con llave desechable, sin Docker ni R2 ni Railway.

| Qué se comprobó | Resultado |
|---|---|
| La copia es igual al origen | huella de cada fila de sus 32 tablas y catálogo completo (columnas, índices, disparadores, restricciones y funciones: 767 objetos), no sólo los conteos |
| Guardas de `restaurar.sh` | 24 rechazos con el código y el mensaje esperados. Los de esta tarea: servidor que no contesta, nombre de base que no es temporal o con caracteres raros, la dirección completa pegada en `PGHOST` o en `PGPORT` (sin repetirla), otra conexión abierta en la base, un archivo cuyo final `age` no verifica, un respaldo de cuando la base ya estaba vacía (código 6) y una fila que viola un CHECK (sin enseñar la fila). Con Control+C no deja procesos ni archivos |
| Respaldo de una migración anterior con la imagen de hoy | `predespliegue.py` la lleva de `0013_dudas_de_la_mesa` a `0014_analitica_en_dos_tablas`; `/ready` 200, el menú 200 |
| Respaldo de una migración posterior a la imagen que corre | avisa «la base va por delante del código», no migra, y el menú responde 200 |
| Quien tenía la app abierta | 31 comprobaciones: «Al volver» de `deploy/README.md` §8.9 y lo que §8.8 le pide al dueño y al personal |
| Respaldo de más de 3 días | todos los aparatos piden autorización otra vez |
| Qué se perdió, leído de la base de antes | `deploy/recuperacion/que_se_perdio.sql` da las cuentas que el ensayo provocó, en sus 10 renglones; también corre sobre una base de la `0004` (la de `v0.2.0`) |
| Quién aceptó los términos (añadido el 29 de diciembre de 2026, T-4.116) | La lista lo cuenta en un renglón más, el 11. `deploy/recuperacion/aceptaciones.sql` trae las dos aceptaciones de la base de antes, y la nueva no tiene ninguna |
| La base de antes | igual en sus 32 tablas: conteos y huella de cada fila |
| Ver la carta de un restaurante en la copia | `deploy/recuperacion/carta_de_antes.sql` enseña sus 22 platillos, con el precio de antes, dice cuáles no salían en el menú y no trae nada de otro restaurante |
| `pytest tests/integration -q` sobre la copia sin datos | 3,340 pasaron en 830 s, 0 fallaron |

**La aplicación apagada, vista en un navegador** (22 de diciembre de 2026, Chromium de la sesión, un guion que no se guarda). Los teléfonos abiertos contra dos workers locales, detrás de un intermediario que corta las líneas y empieza a contestar lo que contestaría Railway sin ningún despliegue: un 404 o un 502 en JSON (**cuál de los dos, la documentación no lo dice: [ensayo]**).

| Quién | Con 404 | Con 502 |
|---|---|---|
| Comensal con la mesa abierta | «Estamos teniendo un problema de nuestro lado. Seguimos intentando.» | lo mismo |
| Quien escanea o recarga | el texto en inglés de Railway | lo mismo; si ya tenía ese menú guardado, «Estás viendo la última copia guardada del menú.» |
| Mesero con sus mesas a la vista | las pierde: «No encontramos este restaurante» | las conserva: «El servidor no responde. Reintentando…» |

Al volver, las pantallas abiertas se recuperan solas; la página en inglés hay que recargarla. **Sin comprobar:** el panel del dueño.

**Lo que no prueba:** nada de Railway (levantar una base, la puerta pública, cambiar variables), ni Docker, ni PostgreSQL 18. Eso lo prueba el ensayo de §6.

## 3. Restauraciones reales

La primera la hace Calvin con [`deploy/README.md` §7](../../../deploy/README.md) (dos restauraciones del mismo respaldo: la completa para los conteos y la del esquema para las pruebas). Una fila por restauración; la casilla de 05 §6 se marca con la primera que salga bien.

| Fecha | Quién | Entorno | Respaldo (fecha) | Tamaño | Tiempo | Revisión de Alembic | Conteos | Pruebas sobre la copia sin datos | Notas |
|---|---|---|---|---|---|---|---|---|---|
| _sin hacer_ | Calvin | staging | _AAAA-MM-DD_ | | | | | | |

## 4. Prueba mensual

05 §4 pide la prueba **cada mes**: una fila de §3 cada mes y, antes del primer restaurante real, una de producción. La maestra la pide al abrir la sesión de cada mes.

## 5. Cuánto tarda, por tamaño (22 de diciembre de 2026, T-4.37)

`uv run python scripts/medir_restauracion.py --visitas 9000 36000 --ida-y-vuelta-ms 100` (2 min 34 s; sesión de nube de 4 núcleos, PostgreSQL 16.15 local). Las filas las hace el generador de historial de [`docs/research/2026-11-14-disco-e-historial-generador.sql`](../../research/2026-11-14-disco-e-historial-generador.sql). «Con 100 ms» pasa la conexión por un intermediario que añade esa ida y vuelta, para imitar una laptop que restaura en Railway: **los 100 ms son un supuesto**, y no limita la velocidad de subida.

| Visitas | Base | Archivo cifrado | Sube a la base | Descifrar | Restaurar en la misma máquina | Restaurar con 100 ms | Idas y vueltas |
|---|---|---|---|---|---|---|---|
| 9,000 | 47 MB | 7.1 MB | 26 MB | 0.01 s | 1.4 s | 48.3 s | 461 |
| 36,000 | 171 MB | 29.9 MB | 116 MB | 0.04 s | 4.4 s | 50.8 s | 461 |

**Cuánto tarda respaldar** (22 de diciembre de 2026, la maestra; `pg_dump -Fc` sobre tres bases locales de las sesiones, tres corridas cada una, PostgreSQL 16.15, la máquina de la sesión con otras tareas en marcha). Es el dato de la tarjeta B24:

| Base | Archivo sin cifrar | Volcado |
|---|---|---|
| la semilla de desarrollo | 0.2 MB | 0.1–0.4 s |
| 148 MB | 13.9 MB | 1.3–3.8 s |
| 1,042 MB | 204.5 MB | 16.2–19.7 s |

- **Por MB:** en la misma máquina, 2.5 s por cada 100 MB de base. Descifrar no pesa.
- **Desde lejos manda la distancia, no el tamaño:** 461 idas y vueltas, que no crecen con las filas. A 100 ms son 46 s.
- **La subida se suma aparte:** `pg_restore` manda los datos ya descomprimidos, 73 MB por cada 100 MB de base. A 10 Mbps, los 116 MB tardan 93 s (cuenta, no medición).
- **Datos por conseguir (Calvin, en el ensayo):** el tiempo real desde su laptop hasta Railway, con PostgreSQL 18 y a través de Docker.

**Cuánto cuesta un respaldo cada hora** (23 de diciembre de 2026, T-4.50). **Archivos guardados: 77 por ambiente** (medido: `respaldar.sh` sobre 32 días de respaldos cada hora con un R2 de mentira): los de 48 horas y uno por día hasta los 30. Con uno al día eran 30 o 31. Los pesos son los de la tabla de arriba:

| Archivo cifrado | Guardado por ambiente | Se sube al mes (720 corridas) | Salida de red de Railway al mes |
|---|---|---|---|
| 7.1 MB (9,000 visitas) | 0.55 GB | 5.1 GB | 0.26 USD |
| 29.9 MB (36,000 visitas) | 2.3 GB | 21.5 GB | 1.08 USD |
| 204.5 MB (la base de 1 GB) | 15.7 GB | 147 GB | 7.36 USD |

- **R2:** gratis hasta 10 GB-mes, 1 millón de operaciones de clase A y 10 millones de clase B en toda la cuenta; arriba, 0.015 USD por GB al mes (0.0185 desde el 1 de enero de 2027; las suscripciones que ya existen, desde el 15 de marzo) y borrar es gratis ([precios de R2](https://developers.cloudflare.com/r2/pricing/), consultado el 23 de diciembre de 2026). Los dos ambientes juntos, con la base de 29.9 MB, son 4.6 GB: caben. Con la de 204.5 MB no. Las operaciones son menos de 5,000 al mes por ambiente (cuenta: 720 corridas de menos de siete cada una).
- **Railway:** la salida de red cuesta 0.05 USD por GB; la memoria, 10 USD por GB al mes; el procesador, 20 USD por vCPU al mes ([precios](https://docs.railway.com/pricing/plans), 23 de diciembre de 2026). Su documentación no nombra un cargo por arrancar ni un mínimo por corrida **[ensayo: mirar la factura]**. Con 1 minuto, 0.5 GB y 1 vCPU por corrida **[supuesto]**, las 720 cuestan como mucho 0.42 USD al mes por ambiente; con una al día, 0.02.
- **Datos por conseguir (maestra, a la semana de cambiar el horario):** cuánto dura una corrida (`logs respaldo`) y qué marca el uso del servicio `respaldo` en la factura.

## 6. Ensayo de recuperación en staging

Lo hace Calvin con [`deploy/README.md` §8.14](../../../deploy/README.md), el mismo día que la primera restauración real de §3 y **después** de ella. Se llena una tabla por ensayo. Ni direcciones, ni contraseñas, ni nombres de personas.

**Fecha:** _sin hacer_ · **Camino:** R2 / copia del disco / PITR · **Respaldo usado:** _AAAA-MM-DD_ · **Tamaño de la base:** ___

| Paso | Guía | Empezó | Terminó | ¿Salió como dice la guía? Si no, qué viste |
|---|---|---|---|---|
| Imagen construida | 8.6, 1 | | | |
| Base nueva encendida (**Active**) | 8.6, 2 | | | |
| Puerta abierta y contraseña puesta | 8.6, 3–4 | | | |
| Restaurado («listo en N s»: ___) | 8.6, 5–6 | | | |
| Su carta se ve bien | 8.6, 7 | | | |
| Puerta cerrada | 8.6, 8 | | | |
| Aplicación apagada | 8.7, 1 | | | |
| Variables cambiadas en `api` y `respaldo` | 8.7, 2–4 | | | |
| `/ready` dice `"db":"ok"` | 8.7, 5 | | | |
| Comprobado: lo del paso 1 está y lo del 3 no | 8.14, 7 | | | |
| Staging de vuelta en su base de siempre | 8.14, 8 | | | |

**Desde que se apagó hasta que volvió:** ___ min · **De principio a fin:** ___ min

Lo que la documentación de Railway no dice y hay que mirar (los **[ensayo]** de la guía):

| Pregunta | Respuesta |
|---|---|
| Con `api` en **Remove**, ¿la dirección da 502 o 404? ¿Lo que ven un comensal que escanea, un mesero que ya estaba dentro y el dueño en su panel es lo que dice 8.9? | |
| Tras **Deploy** con la tecla Alt, ¿`api` (en **Remove**) se quedó apagada? ¿Los cambios salieron de la franja? | |
| Después del **Redeploy** de `api` y el de `respaldo`, ¿cada uno tomó el `DATABASE_URL` nuevo? ¿Cuánto tardó `api`? ¿`respaldo` corrió un respaldo en ese momento? | |
| Con `api` en **Remove**, ¿su último despliegue todavía deja pulsar **Redeploy**? | |
| ¿La imagen de la base nueva termina en `:18`? ¿Se ve antes de desplegar? | |
| ¿Con qué botón se quita **Public Access**? ¿La dirección dejó de contestar? | |
| Al pulsar el ojo de `DATABASE_URL`, ¿salen los `${{…}}` ya cambiados? | |
| ¿La base nueva tiene una variable `POSTGRES_DB`? (Ahorraría escribir la dirección larga de 8.7) | |
| ¿`respaldo` tiene un botón para correr ahora mismo, o hay que esperar a la siguiente hora en punto? | |
| Con el horario de cada hora: ¿arranca en punto? ¿Cuánto se atrasa? Al cambiarlo, ¿pidió **Deploy**? | En producción, los 28 primeros (del 25 de diciembre a las 02:05Z al 26 a las 05:01Z) llevan en el nombre entre 8 s y 4 min 59 s después de la hora en punto; ninguno falta (lista de R2, 26 de diciembre de 2026). Lo de **Deploy**, sin anotar |
| **R2** → un archivo de `respaldos/` → ¿se puede **Download** desde el panel? | |
| **Backups**: ¿enseña las horas en UTC o en hora de Ciudad de México? | |
| En la tarjeta de PostgreSQL de staging, **Data** → **Query**: ¿se ve, o hubo que encenderla en **Account Settings → Feature Flags**? Pega `SELECT count(*) FROM mesa;` y pulsa **Run**: ¿sale un número? (Con esa pestaña se pega el archivo de un rollback, §4) | |
| Al pegar la contraseña en PowerShell con el botón derecho, ¿salen sólo asteriscos y conecta? | |
| ¿Dónde se cambia la contraseña de PostgreSQL (**Config** → **Regenerate**)? ¿`DATABASE_URL` la toma sola? (Sólo míralo: no la cambies) | |
| ¿En qué parte del despliegue de `api` de **producción** se lee la versión (`v…`)? | |
| **Backups**: ¿qué plan tiene la cuenta?, ¿deja encender horarios y **Enable PITR**?, ¿cuánto mide el disco? | |
| En **Data** → **Query**, si una consulta da muchos renglones, ¿los enseña todos? ¿Deja copiarlos sin cortar los largos? Prueba con `SELECT id, creado_en FROM platillo;` (Así se guarda quién aceptó los términos antes de borrar una base: [05 §12](../05_Operacion.md)) | |
| Si se levantó una copia del disco o de PITR: ¿cuánto tardó?, ¿`PGHOST` lleva el nombre de la tarjeta nueva? | |
