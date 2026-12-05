# Historia de una mesa (5 de diciembre de 2026)

Página animada que cuenta, paso a paso, todo lo que escribe en la base una mesa de tres comensales (Ana, Beto y Carla), de que escanean a «mesa limpia», por categoría, con los UPDATE aparte, los avisos `NOTIFY`, la analítica, la retención y las cuatro decisiones pendientes de Calvin.

- `plantilla.html`: la página sin datos. No lleva ninguna cifra: las formatea en el navegador desde el JSON.
- `generar.py`: incrusta `docs/research/2026-12-05-historia-de-una-mesa.json` en la plantilla y escribe `index.html` (lo que se publica).
- `comprobar.mjs`: recorre los trece pasos en Chromium a 1280 y 390 px; cada cifra de la página (`<span data-j>`) debe coincidir con el JSON original y no puede quedar otro dígito en el texto salvo referencias (T-3.2, 03 §7, v0.1.0…). Sale con 1 si algo falla.

Regenerar y comprobar, desde la raíz del repositorio:

```bash
uv run python docs/research/2026-12-05-historia-de-una-mesa.py      # mide (base nueva carta_test_historia_<n>)
python3 -I docs/informes/2026-12-05-historia-de-una-mesa/generar.py
NODE_PATH=$(npm root -g) node docs/informes/2026-12-05-historia-de-una-mesa/comprobar.mjs
```
