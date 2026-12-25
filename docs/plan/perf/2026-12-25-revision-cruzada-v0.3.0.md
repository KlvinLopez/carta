# Revisión cruzada de lo que lleva v0.3.0 (T-4.73)

**Qué es:** una revisión de cómo se tocan entre sí las tareas que entraron entre `v0.2.0` (`cf12d50`, 6 de diciembre) y `a4648ab` (25 de diciembre). Sólo lee y prueba: no cambia `app/`, `frontend/`, `migrations/` ni `tests/`. Cada tarea ya pasó su propia revisión; aquí se miran seis cruces.

**Dónde se probó:** en una máquina de la nube con 4 núcleos y 15 GB, PostgreSQL 16.16 local y bases nuevas de prueba. Nada tocó staging ni producción (que llevan PostgreSQL 18). Los tiempos son de esa máquina.

**Los guiones** están en [`2026-12-25-revision-cruzada-v0.3.0/`](2026-12-25-revision-cruzada-v0.3.0/), con lo que imprimieron en `salidas/`. Se corren desde esa carpeta con PostgreSQL local y las variables que deja el hook de sesión:

```bash
export CRUCE_TRABAJO=/tmp/carta-t473     # dónde deja el árbol de v0.2.0, los builds y los registros
sh preparar.sh frontend                  # v0.2.0 con sus propias dependencias, y los dos builds
```

Cada guion crea su base (`carta_test_cruce_…`) y la deja.

## Cruce 1. Las dos versiones a la vez durante el despliegue

```bash
uv run python c1_servidor_viejo.py recorridos
uv run python c1_servidor_viejo.py trafico 3
node c1_navegador.mjs abierta     # y lenta, lentisima, atras y panel
```

### El servidor de `v0.2.0` sobre la base ya migrada

**No se rompe nada.** El servidor real de `v0.2.0` (su código, sus dependencias, dos workers) hizo todo lo que hace su aplicación, 49 pasos del panel y del comensal, antes de migrar; `scripts/predespliegue.py` subió la base de la `0004` a la `0020`; y el mismo proceso, con sus conexiones y sentencias ya preparadas, los repitió. Contestó lo mismo en los 49, y también un proceso nuevo de `v0.2.0`. Sin trazas en su registro.

**Con gente pidiendo tampoco falló, en 3 de 3 vueltas:** 20 comensales en 10 mesas y el dueño editando el menú, cada uno con unas seis peticiones cada 3 o 4 segundos. La migración salió con 0 en 1.1 a 1.2 s, ninguna petición dio 5xx y la más lenta durante la migración tardó 0.34 s. Esto no contradice el punto 8 de `deploy/README.md` §3 (8 de 8 fallos con escrituras a propósito adversas): aquí la carga es la de una sala normal y la base es pequeña. Con más datos, el cruce 2.

### El teléfono con una versión y el servidor con la otra

| Situación | Qué ve la persona |
|---|---|
| Pestaña de `v0.2.0` abierta en la mesa cuando llega `v0.3.0` | Sigue: la línea se reconecta sola, agrega, confirma, sale la ronda y ve «En preparación» y «Servida» |
| La misma pestaña, cuando el personal cierra las cuentas | Nada le dice que su cuenta está cerrada; si pide algo más, el servidor lo rechaza (409) y no se pierde nada |
| La misma pestaña, con la mesa ya limpia, al tocar «Abrir la mesa de nuevo» | «Algo salió mal. Fue de nuestro lado». «Reintentar» da lo mismo. Al recargar la página sale el menú de `v0.3.0` |
| **Quien ya usó `v0.2.0` y vuelve después del despliegue con la red lenta** (el HTML tarda más de 3 s) | **«Algo salió mal», sin menú.** Ver el hallazgo 1 |
| Rollback: pestaña de `v0.3.0` con alguien ya sentado | Agrega y confirma, y la comanda sale. «Cerrar mi cuenta» dice «No pudimos completar la acción» (esa versión no tiene cuentas) |
| Rollback: pestaña de `v0.3.0` que sólo miraba el menú | El menú sigue. «Unirme a la mesa» no puede: «No pudimos unirte a la mesa. Inténtalo de nuevo». Al recargar entra con `v0.2.0` |
| Rollback, red lenta y `v0.3.0` ya instalada en el teléfono | «Este menú ya no está disponible», sin botón. Al recargar con buena red, entra |
| Rollback: el panel de `v0.3.0` abierto | Menú, Mesas, Personal y Ajustes siguen y se puede apagar un platillo. «Pedidos» dice «No encontramos esta página» |

La pestaña vieja del **panel** contra `v0.3.0` no se repitió aquí: la recorre `frontend/scripts/verificar-panel.mjs` (pasos 5 y 6) en cada corrida de la CI.

### Hallazgo 1. Con la red lenta, quien ya usó `v0.2.0` ve «Algo salió mal» en su primera visita

El *service worker* de `v0.2.0` espera la red 3 s y después contesta con su propia página. Esa página pide `POST /p/sesion/entrar` sólo con el código del QR, y desde la llave de la mesa (Spec 004) el servidor responde 409 `LLAVE_NECESARIA`, que `v0.2.0` no conoce. Resultado: ni entra ni ve el menú, y «Reintentar» y recargar dan lo mismo mientras la red siga lenta.

- **Reproducido** con el HTML a 4.5 s y con toda la red a 4.5 s (`c1_navegador.mjs lenta` y `lentisima`).
- **Se arregla solo:** 12 s después de cerrar la pestaña, volver a escanear abre `v0.3.0`, también con la red lenta. Con la red rápida no pasa.
- **A quién le toca:** a quien abrió una carta en producción desde el 13 de noviembre con ese mismo navegador. Cuántas personas son no se sabe desde aquí (dato por conseguir: visitas distintas en `evento_analitica` de producción, sólo la cuenta).
- **Qué hacer:** basta con una línea en la guía del despliegue y en lo que se le dice a los restaurantes: «si a alguien le sale *Algo salió mal*, que cierre la pestaña y escanee otra vez». Tarea propuesta A.

### Qué no se pudo comprobar

- Safari de iPhone de verdad: esto corrió en Chromium. El *service worker* de Safari tiene sus propias reglas para cambiar de versión.
- El cambio de contenedor de Railway. Aquí se simuló cortando las conexiones abiertas y mandando lo siguiente a la otra versión.
