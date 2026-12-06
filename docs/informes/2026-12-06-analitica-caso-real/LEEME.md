# La analítica en un caso real (6 de diciembre de 2026)

Página para Calvin: un servicio completo de La Ceiba escrito por la API de verdad (hoy) y, con los mismos comensales, en la forma de cada propuesta de reducción de analítica. Muestra filas reales de hoy frente a las de cada propuesta (cada columna en palabras), cuánto pesa y cuánto trabajo cuesta por noche, por mes y a 13 meses, cuántos restaurantes caben en el disco que se paga, qué preguntas responde cada forma y cuáles pierde, cómo se calcula cada métrica M1 a M5 y G1 del PRD desde la operación y qué dice el plan vigente, qué documento o regla toca y una recomendación de la investigación (marcada como tal; no decide nada).

- `plantilla.html`: la página sin datos. No lleva ninguna cifra: las formatea en el navegador desde el JSON.
- `generar.py`: incrusta `docs/research/2026-12-06-analitica-caso-real.json` y las fuentes del proyecto en la plantilla y escribe `index.html` (lo que se publica; nada se pide fuera de la página).
- `comprobar.mjs`: carga la página en Chromium a 1280 y 390 px. Cada cifra (`<span data-j>`) debe coincidir con el JSON original; quitadas esas cifras no puede quedar otro dígito salvo referencias (T-3.2, 03 §7, M1, v1…); el texto fuera de los desplegables técnicos no lleva nombres internos ni jerga; las afirmaciones de la prosa («nada la lee», «escribe más que hoy», «baja los viajes»…) se contrastan con los datos; no desborda a 390 px, no lanza errores y no pide nada de fuera. Sale con 1 si algo falla.

Regenerar y comprobar, desde la raíz del repositorio:

```bash
uv run python docs/research/2026-12-06-analitica-caso-real.py      # mide (base nueva carta_test_analitica_<n>, no se borra)
python3 -I docs/informes/2026-12-06-analitica-caso-real/generar.py
NODE_PATH=$(npm root -g) node docs/informes/2026-12-06-analitica-caso-real/comprobar.mjs
```
