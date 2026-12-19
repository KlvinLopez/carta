---
name: carga
description: Cómo correr las pruebas de carga de Carta con k6 contra staging (escenarios de 02 §10.3, registro en docs/plan/perf/). Úsala cuando el usuario diga "/carga", "prueba de carga", "corre k6" o antes de abrir el primer restaurante.
---

# /carga — k6 contra staging, nunca contra producción

> Fuente de verdad: [`docs/plan/05_Operacion.md`](../../../docs/plan/05_Operacion.md) §7 (procedimiento) y
> [`docs/plan/02_Arquitectura_v1.md`](../../../docs/plan/02_Arquitectura_v1.md) §10.3 (escenarios y objetivos). Esta skill no los duplica.
> Los escenarios (`pruebas/carga/*.js`) y `scripts/sembrar_carga.py` los crea **T-4.4**; mientras no existan, di que faltan y no los inventes aquí.

## Reglas

1. **Sólo contra staging** (`https://staging.carta.cooking`). Nunca contra `carta.cooking`: sembraría restaurantes falsos y gastaría cuota real. Si la `BASE` que te pasan no es staging, detente.
2. **No instales nada en los servidores** (ni k6 ni herramientas en Railway o en la VM). k6 corre en la máquina de quien lanza la prueba (o en un contenedor efímero local); el servidor sólo se mide por fuera.
3. Avisa a Calvin antes de correrla: 1,000 clientes durante 10 min pueden disparar CPU y alertas, y el límite de tasa de Cloudflare puede cortar la prueba.
4. Lo que siembre `sembrar_carga.py` va sólo a la base de staging; no toques restaurantes reales.
5. **Tope de entradas por red (T-4.13):** más de 6 personas nuevas por mesa desde una misma IP (o todas en el cubo `DIRECTO`, sin la cabecera del borde) no entran por la ventana de la variante cómoda (`LLAVE_NECESARIA`; desde la Spec 004 las solicitudes ya no existen y con una llave nadie queda fuera por el tope). Una prueba de carga por la ventana necesita `TOPE_ENTRADAS_POR_RED` alto en staging (cota 50) o repartir las personas entre más mesas.

## Procedimiento (05 §7)

```bash
uv run python scripts/sembrar_carga.py --restaurantes 10 --mesas 40      # contra la base de staging
k6 run pruebas/carga/<escenario>.js -e BASE=https://staging.carta.cooking
```

Escenarios de 02 §10.3: ráfaga de escaneos, sondeo sostenido, confirmaciones (idempotencia), personal, mixto realista.

Registrar en `docs/plan/perf/AAAA-MM-DD.md`: p50/p95/p99, tasa de error, CPU y memoria de la VM (`docker stats`) y el commit probado. Si un objetivo falla, aplicar las palancas **en el orden de 02 §10.3** y repetir; **no se pasa a producción con un objetivo en rojo**.

## Cuándo repetirla

Antes del primer restaurante y cada vez que cambie algo del camino crítico (sesión, sondeo, confirmación, ETags, pool de conexiones).

## Líneas de avisos en staging (ADR-018, verificaciones 1, 2, 5, 6b y 6c; T-3.20)

Las corre la **maestra** después de fusionar T-3.20 a `master` y de que staging despliegue, desde la sesión (fuera de Railway) y nunca contra producción (el generador se niega). Antes: `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=5` en `api` (la crea Calvin en el panel; `scripts/railway.py estado` avisa si falta) y un restaurante de prueba en staging con al menos 3 mesas cuyos códigos van, uno por línea, en un archivo fuera del repositorio (`$CODIGOS`; los códigos no se suben). Generador: `pruebas/carga/local/eventos/lineas.mjs` (Node 22, sin dependencias). Resultados en `docs/plan/perf/AAAA-MM-DD-lineas-staging.md` con el commit desplegado.

```bash
cd pruebas/carga/local/eventos
B=https://staging.carta.cooking
node lineas.mjs --base $B --codigos $CODIGOS --verif 1 --miembros 2   # ≈ 13 min
node lineas.mjs --base $B --codigos $CODIGOS --verif 2 --miembros 2   # ≈ 13 min
node lineas.mjs --base $B --codigos $CODIGOS --verif 6b --miembros 2 --intentos 50
node lineas.mjs --base $B --codigos $CODIGOS --verif 6c --miembros 30 --duracion 300   # y, mientras corre:
uv run python scripts/railway.py redesplegar api --esperar
```

| Verificación | Qué mide | Pasa si |
|---|---|---|
| 1 · búfer del borde | Una línea a través de Cloudflare; cada minuto otro comensal cambia su alias y se mide cuánto tarda el `cambio`; la línea vive hasta 12 min con latidos | todo `cambio` en ≤ 1 s, latidos cada ≈ 25 s y ningún 524 (`cumple: true`). Si llegan en bloque: la regla del paso J de `deploy/railway/README.md` (la crea Calvin) y se repite |
| 2 · corte de 15 min de Railway | La misma línea sin escrituras hasta que se cierra sola | se cierra entre 480 y 720 s (`vida_s`) sin fallo; nunca la corta el proxy |
| 5 · pérdida de la escucha | Matar la escucha de un worker con escrituras en curso | **No se corre desde aquí**: necesita `pg_terminate_backend` en la base de staging, que `scripts/railway.py` no toca. Queda medido en local (`--matar-escucha-en`, `docs/plan/perf/2026-11-30-latido-con-version.md`); en staging, sólo si Calvin da acceso a la base |
| 6b · abuso | 50 aperturas seguidas del mismo comensal | la cuarta y siguientes cierran la más antigua con `fin` (`reemplazada`); con varios comensales de la misma IP, 429 `DEMASIADAS_LINEAS` al pasar 300; las demás líneas siguen |
| 6c · drenado | 30 líneas abiertas mientras se redespliega `api` | las líneas terminan en orden (`cierres.ordenados`) y reconectan; `cortadas` y `errores` en 0 o casi |

La medición local de la decisión 4.2 (latido con versión) se repite con `lineas.mjs --variante a|b` contra una API local (cabecera del archivo); no contra staging.

## Cabecera del borde en staging (T-2.8)

La corre la **maestra** cuando Calvin haya creado el secreto (`deploy/railway/README.md` paso K; `scripts/railway.py estado` sin el aviso `api: falta SECRETO_DEL_BORDE`) y T-2.8 esté desplegada en staging, desde la sesión y nunca contra producción: `pruebas/carga/local/borde/borde.mjs` (Node 22, sin dependencias) sólo acepta `staging.carta.cooking`, `127.0.0.1` y `localhost`, y para entrar directo sólo un `--conectar` con forma `<x>.up.railway.app` (el CNAME de staging que da Railway en **Settings → Networking** de `api`), al que manda el `Host` y el SNI de staging. Contra staging el guion **se niega** si `SECRETO_DEL_BORDE` está en su entorno: la cabecera la pone Cloudflare, nunca el guion. Antes de medir pide `/health` por el borde: si la respuesta trae `X-Carta-Borde`, la regla de Cloudflare es de **respuesta** (el secreto está expuesto) y sale con 1 sin imprimir el valor; hay que rehacerla como *Request Header Transform* con valores nuevos (guía, paso K.4). Además exige la comprobación **positiva** (ronda 3 de T-2.8): por el borde, `/health` debe decir `"borde": "vigente"` (o `"nuevo"` con `--esperar nuevo`, en plena rotación) y, con `--conectar`, `null`; si no, sale con 1 (regla ausente o valor mal tecleado: todos los comensales caerían en el cubo «directo»). `--prueba regla` hace sólo esa comprobación, sin carga. Los códigos de mesa van en un archivo fuera del repositorio (`$CODIGOS`).

```bash
cd pruebas/carga/local/borde
node borde.mjs --base https://staging.carta.cooking --prueba directo --conectar <x>.up.railway.app --workers 2
node borde.mjs --base https://staging.carta.cooking --prueba borde --codigos $CODIGOS --comensales 52 --duracion 60
```

| Prueba | Qué hace | Pasa si (`cumple: true`) |
|---|---|---|
| `directo` | 1400 peticiones sin cookie a `/api/v1/p/menu/no-existe` sin Cloudflare, rotando `X-Forwarded-For`, `CF-Connecting-IP` y valores inventados de `X-Carta-Borde` (la prueba del 11 de noviembre) | aparece el 429 de la app antes de la 600 × `WORKERS` + 1 (1201 con dos workers) |
| `borde` | 52 comensales detrás de una IP, a través de Cloudflare: entran, piden el menú y su estado cada 3 s | ninguno recibe 429 |

En local, contra `uvicorn --workers 2` arrancado con `SECRETO_DEL_BORDE` en su entorno, el guion lee la misma variable del suyo para simular a Cloudflare (`--base http://127.0.0.1:8000`, sin `--conectar`); medido el 30 de noviembre: primer 429 en la 601 y 52 comensales sin ninguno. Las mediciones locales de `medir.mjs` y `lineas.mjs` varían la IP con `X-Forwarded-For`: corren con la API **sin** `SECRETO_DEL_BORDE` (uvicorn toma esa IP como el par de la conexión). Resultado de staging en `docs/plan/perf/AAAA-MM-DD-borde-staging.md` con el commit desplegado.
