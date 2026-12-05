# Verificaciones 1, 2, 6b y 6c del ADR-018 en staging

**Fecha:** 5 de diciembre de 2026 · **Quién:** la sesión maestra de la ola 3·3 · **Datos:** [`2026-12-05-lineas-staging-datos.jsonl`](2026-12-05-lineas-staging-datos.jsonl) (una línea por corrida, salida tal cual del generador) · **Generador:** [`pruebas/carga/local/eventos/lineas.mjs`](../../../pruebas/carga/local/eventos/lineas.mjs) con `--verif 1|2|6b|6c` contra `https://staging.carta.cooking`, a través de Cloudflare, sobre la ruta real `GET /api/v1/p/sesion/eventos`.

## Resultado

**Lo medido cumple en las cuatro, pero 2 y 6b quedan cubiertas sólo en parte:** el generador no mide todo lo que pide su criterio en el ADR-018 (§ «Verificación en staging»), y lo que falta va abajo, en «Datos por conseguir». La entrega por eventos funciona en staging con Cloudflare delante y Railway detrás.

| Verificación (ADR-018) | Desplegado | Qué midió el generador | ¿Cumple? |
|---|---|---|---|
| **1 · Búfer del borde:** el `cambio` llega en ≤ 1 s por Cloudflare, sin búfer, y la línea aguanta con latidos sin 524 | `5dd6f9c` | 9 cambios en 105–215 ms (máximo 215 ms); 16 latidos; la línea vivió 523.2 s y la cerró el servidor (su vida es de 10 min ± 20 %, así que nunca llega a los 12 min del texto del ADR); sin 524 ni fallos | **Sí** |
| **2 · Corte de 15 min de Railway:** la línea se cierra sola a los 10 min ± 20 % (480–720 s) y el proxy nunca la corta | `9f2b6a9` | vida 574.1 s; 22 latidos; hueco máximo entre latidos 25 s; sin fallos | **Sí** (repetición, ver abajo). Falta la otra mitad: «una sin latido muere a los 5 min» |
| **6b · Abuso:** quien abre líneas sin parar recibe 429 al pasar los topes y no degrada a los demás (CPU ≤ 70 %) | `5dd6f9c` | una identidad abrió 50 líneas: 50 respuestas 200 y 44 cerradas con `fin` `reemplazada`. Quedan 6 = 3 por identidad × 2 workers, así que no se acumulan | **En parte:** el tope por identidad funciona. No se midieron ni el 429 del tope por IP (300 por worker) ni la CPU |
| **6c · Drenado de Railway:** un despliegue cierra las líneas con `fin` o con el cierre ordenado, no con `SIGKILL` | `9290756` | 30 líneas en 3 mesas; durante el redespliegue, 30 cierres ordenados, 0 cortados y 0 errores; las 30 reconectaron | **Sí** |

En la verificación 1 el hueco máximo entre latidos (35.1 s) supera los 25 s porque cada `cambio` reinicia el temporizador del latido (ADR-018, punto 4.1). Con un `cambio` por minuto, dos latidos seguidos pueden quedar hasta 50 s separados. No es un fallo.

## Lo que salió mal y se repitió (dicho, no escondido)

- **Verificación 2, primera corrida (07:45 UTC):**
  - la línea se cerró a los 167.8 s con `cumple: false`;
  - la cerró el despliegue de staging del PR 58, fusionado por Calvin a las 07:41, no el proxy;
  - la repetición (07:49–07:59) sobre ese despliegue ya terminado cumple.
  - Las dos corridas están en los datos.
- **Verificación 6c, dos intentos fallidos (08:00 y 08:01):**
  - las tres mesas de prueba ya tenían 12 comensales y `entrar` respondió 409 `SESION_LLENA` antes de abrir ninguna línea;
  - el primer intento había creado comensales sin guardar sus cookies;
  - no produjeron datos, y el redespliegue de las 08:00 corrió sin líneas abiertas, así que no midió nada.
  - La repetición (16:45 UTC) se hizo cuando el cierre por inactividad de 3 h ya había cerrado esas sesiones.
- **Fallo del propio generador:** en esa repetición, `lineas.mjs` sólo registraba la mesa del primer comensal y el `hola` de una línea de otra mesa daba `TypeError`. Se corrigió (commit `1868e2b`: registra todas las mesas de la lista) y se repitió; esa corrida es la de la tabla.

## Método

- **Ruta:** del contenedor de la sesión a `staging.carta.cooking` por Cloudflare y de ahí a Railway, con el servicio `api` de staging y `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=5` (creada por Calvin; la API arranca con `--timeout-graceful-shutdown 3`).
- **Mesas:** tres mesas del restaurante de prueba de staging, con los códigos que dio Calvin. Los códigos son credenciales: sólo vivieron en el scratchpad de la sesión, nunca en el repositorio ni en un mensaje. Al terminar se le pide a Calvin regenerarlos.
- **Comandos** (`$CODIGOS` es el archivo con los códigos, fuera del repositorio):
  - verificaciones 1, 2 y 6b: `node lineas.mjs --base https://staging.carta.cooking --codigos $CODIGOS --verif 1` (y `2`, `6b`);
  - verificación 6c: `node lineas.mjs --base https://staging.carta.cooking --codigos $CODIGOS --verif 6c --miembros 30 --por-mesa 10 --duracion 300`, y con las líneas abiertas `uv run python scripts/railway.py redesplegar api --esperar` (redespliegue `4ed3bb0e`, de 16:46:20 a 16:47:02 UTC).
- **Commit desplegado:** sale de `uv run python scripts/railway.py despliegues api`.

## Datos por conseguir

- **6b completa:** el 429 `DEMASIADAS_LINEAS` al pasar el tope por IP, y la CPU ≤ 70 % mientras tanto. Hacen falta más de 300 identidades tras una IP, es decir, unas 25 mesas de prueba, y las métricas de CPU de Railway (panel **Metrics** del servicio `api`, que lee Calvin). Va con la carga de T-4.4.
- **2, segunda mitad:** que una línea sin latido muera a los 5 min. Necesita un servidor con el latido apagado, y en staging los plazos tienen cotas fijas (`Settings`), así que se mide en local con el prototipo del informe de eventos o en T-4.4.
- **3, 4 y 5** (gracia de despliegue con 2,000 líneas, carga sostenida y pérdida de la escucha) son de T-4.4.
- **6** (modo degradado con la ruta bloqueada en Cloudflare) se verifica con T-3.4 y T-3.5 en staging.
- **7:** el paso manual «Tres teléfonos y un iPhone» de T-3.5, con T-3.4 y T-3.6 en staging.
- **Con la cabecera del borde (T-2.8):** cuando Calvin cree las reglas de petición de Cloudflare, `borde.mjs` comprueba el límite por IP. Las líneas no deberían cambiar, porque la cabecera sólo decide la IP; se confirma repitiendo la verificación 1.
