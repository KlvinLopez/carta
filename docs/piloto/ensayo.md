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

## «El iPhone y el aparato autorizado» (AC-41.2, supuesto del ADR-019) — T-3.29

**Pendiente, no ejecutado** (paso manual de Calvin; necesita T-3.27 a T-3.29 en staging). Con la app del personal **añadida a la pantalla de inicio** del iPhone: (1) abrir `/staff/<slug>`: debe verse el aviso «Este aparato no está autorizado» con un código y su QR, sin nombres ni teclado; (2) en el panel del dueño (T-3.28), aprobar el código con el nombre «iPhone de Calvin»: el iPhone debe pasar solo a la lista de nombres, en ≤ 10 s; (3) cerrar la app y volver a abrirla **desde el icono de la pantalla de inicio** (y también desde Safari): la autorización debe valer en las dos (supuesto del ADR-019: la cookie del aparato se comparte entre Safari y la app añadida; si no, el aparato pide un código por cada una); (4) dar de baja «iPhone de Calvin» desde el panel con la persona dentro: el teléfono debe volver al aviso en su siguiente petición o latido. Se anotan fecha, versión de iOS y qué pasó en cada paso, con las dos formas de abrir la app en el (3).

## «Mesa real de punta a punta» — T-3.18

**Pendiente, no ejecutado** (paso manual de Calvin con teléfonos reales; es la dependencia de staging de T-3.18: hasta que esté hecho y anotado, el cierre de 3 h sigue siendo el amparo en `master` y el PR de T-3.18 no se abre). **El teléfono del mesero debe estar autorizado antes de empezar**, en Personal → Aparatos autorizados del panel (T-3.27 a T-3.29). En staging, con La Ceiba de la semilla: (1) tres teléfonos escanean la mesa 7; (2) piden dos rondas; (3) cada uno cierra su cuenta (uno con propina); (4) el mesero valida los tres pagos desde su teléfono; (5) el mesero marca la mesa limpia; (6) un cuarto teléfono escanea después y entra a una sesión nueva sin ver nada del grupo anterior. Se anotan fecha, quién lo hizo y las horas de cada paso que guardó el sistema.

| Dato | Anotado |
|---|---|
| Fecha | |
| Quién lo hizo | |
| Aparato del mesero autorizado (nombre en el panel) | |
| Hora del paso 1 (escaneo) | |
| Hora del paso 2 (segunda ronda enviada) | |
| Hora del paso 3 (cuentas cerradas) | |
| Hora del paso 4 (tres pagos validados) | |
| Hora del paso 5 (mesa limpia) | |
| Hora del paso 6 (cuarto teléfono, sesión nueva) | |
| Resultado | |
