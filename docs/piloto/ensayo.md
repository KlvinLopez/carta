# Ensayo y pasos manuales

Aquí se registran los criterios de aceptación que se comprueban **a mano** (no los cubre una prueba automatizada) y, a partir de T-4.7, los 12 pasos del ensayo en un restaurante real ([05 §9](../plan/05_Operacion.md)). `scripts/verificar_trazabilidad.py` cuenta como cobertura manual todo criterio que aparezca en este archivo con su ID.

## Pasos manuales vigentes

### AC-01.1 — el menú se ve en 3 s o menos (p75, red 4G)

**Cómo se mide** (dos mediciones, las dos contra staging, con el enlace de una mesa de prueba que después se regenera):

1. **Tiempo hasta ver el menú**, desde una sesión de trabajo: `frontend/scripts/medir-ac-01-1.mjs` (Chromium con la red y el procesador limitados de verdad; 9 cargas en frío por perfil; p75 de «menú visible»). El enlace de la mesa va sólo en la variable `CARTA_MESA_URL` y la salida en una carpeta fuera del repositorio. Método y límites en [`docs/plan/perf/2026-11-12-ac-01-1-staging.md`](../plan/perf/2026-11-12-ac-01-1-staging.md).
2. **Nota de rendimiento de Lighthouse** (el «Verificar» de T-2.5 pide 85 o más), en un Chrome de verdad: ventana de incógnito sin extensiones, F12 → **Lighthouse** → **Mobile** → **Performance** → «Analyze page load», sobre `/m/<codigo>/menu`. No se puede medir desde la nube: el Chromium de las sesiones no emite la primera pintura de esa página y el servicio de Google que lo haría desde fuera exige una llave.

**Registro:**

| Fecha | Qué | Resultado | Quién |
|---|---|---|---|
| 2026-11-12 | Lighthouse móvil desde las DevTools, **con extensiones** (corrida no limpia) | Rendimiento 54 · FCP 2.0 s · LCP 4.4 s · TBT 2 900 ms · CLS 0 | Calvin |
| 2026-11-12 | Menú visible, antes de la corrección de T-2.5 (120 platillos sin fotos) | **2.50 s p75** con Slow 4G y procesador ×4 · 1.58 s con Fast 4G · segunda visita ≈ 0.9 s | sesión hija, con el script |
| 2026-11-12 | Menú visible, después de la corrección de T-2.5 | **2.31 s p75** con Slow 4G y procesador ×4 (antes 2.50) · 1.55 s con Fast 4G (antes 1.58) · 1.03 s sin limitación (antes 1.56) · segunda visita 0.84 s (antes 0.89) · FCP ≈ 0.82 s con Slow 4G · CLS 0 en 27 de 27 | sesión hija, con el script |
| 2026-11-12 | Lighthouse móvil en limpio, después de la corrección | Rendimiento **100** · FCP 1.3 s · LCP 1.8 s · TBT 50 ms · CLS 0 · Speed Index 1.3 s (accesibilidad, buenas prácticas y SEO también 100) | Calvin |

**Veredicto:** el criterio se cumple (menú visible en 2.31 s, p75, con la red más lenta medida) y la nota de Lighthouse pasó de 54 en una corrida con extensiones a 100 en limpio tras la corrección (el plan pedía 85 o más).

## «Tres teléfonos y un iPhone» (AC-40.10, verificación 7 del ADR-018) — T-3.5

**Pendiente, no ejecutado.** Necesita T-3.4 y T-3.6 en staging (la línea del personal y su pantalla). Pasos en el brief de T-3.5 (`docs/plan/04_Fases_y_Tareas.md`): mesa 7 de La Ceiba con tres teléfonos (el iPhone de Calvin y un Android) y un mesero en primer plano; (1) uno agrega un ítem y los otros dos lo ven en ≤ 1 s, con video a 60 cuadros; (2) los tres confirman y el mesero oye la comanda en ≤ 1 s; (3) el iPhone se bloquea 5 min y, al desbloquearlo, la pantalla está al día en ≤ 3 s. Se anotan fecha, aparatos y los tres tiempos.
