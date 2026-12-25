---
name: tarea
description: Ejecuta una tarea del plan de Carta (T-x.y) de principio a fin — leer el brief, planear, implementar, verificar, calidad y commit con el ID. Úsala cuando el usuario diga "haz la tarea T-1.4", "/tarea T-0.1" o pida ejecutar una tarea del plan.
argument-hint: T-x.y
---

# /tarea $ARGUMENTS

Ejecuta **una** tarea de `docs/plan/04_Fases_y_Tareas.md`. Si `$ARGUMENTS` está vacío, pregunta cuál.

## 1. Leer (sin tocar código)

1. Encuentra el brief de `$ARGUMENTS` en `docs/plan/04_Fases_y_Tareas.md`. Si no existe, detente y dilo.
2. Lee `docs/plan/01_Alcance_v1.md` y las secciones de `02_Arquitectura_v1.md` y `03_Datos_v1.md` que el brief cite. Para criterios EARS, `docs/mvp/01_PRD.md` §7 y `01_Alcance_v1.md` §6. Para convenciones de API, `docs/mvp/04_API_Spec.md` §1.
3. Comprueba que las tareas de **Depende de** están hechas (`git log --oneline | grep "T-x.y"`). Si falta alguna, detente y dilo.
4. Comprueba que las carpetas que vas a tocar pertenecen al **carril** de la tarea (04 §2). Si necesitas tocar otra, anótalo para el PR.
5. Si el brief contradice un documento o el código real, **detente**, explica la contradicción y propón el cambio al documento. No improvises.

## 2. Planear

Entra en plan mode. Escribe el plan con: archivos que se crean o cambian, pruebas que se agregan (una por criterio de aceptación del brief), cómo se cumple el comando de **Verificar**, y qué no está en alcance. Pide aprobación.

## 3. Trabajar

- Rama `agente/$ARGUMENTS-<descripcion>` desde `master` (o el *worktree* que el usuario indique).
- Primero las pruebas del brief (que fallen), después la implementación.
- Para un paso aislado y bien definido, delega al subagente `implementador` con el fragmento del brief; para buscar en el repo, al `explorador`. Mantén tu contexto limpio.
- Respeta las reglas duras de `CLAUDE.md` (español en el dominio, servicios sin FastAPI, precio desde la base, `restaurante_id` del token, 404 para recursos ajenos).
- Frontend: sigue `/diseno-visual`.

## 4. Verificar

1. El comando **Verificar** del brief en verde.
2. `uv run ruff check . && uv run ruff format --check . && uv run mypy && uv run python scripts/pruebas_en_grupos.py` en verde (y `npm --prefix frontend test` si tocaste frontend).
3. **Antes del primer push de la rama**, `uv run python scripts/escanear_secretos.py arbol`: la CI escanea el historial de todas las ramas, y lo que ya se empujó no se quita sin forzar.
4. **Si te lanzó una maestra, lee sus mensajes (`ReadNotifications`) antes de cada push y antes de una medición larga.** No interrumpen el trabajo: en T-4.87 cinco mensajes esperaron hasta 1 h 45 min, con dos fallos por corregir y la hora a la que se podía medir.
5. Lee tu diff como si fueras otra persona: ¿qué haría que CI lo rechazara? Arréglalo antes.

## 5. Cerrar (obligatorio, según el resultado)

1. **TERMINADA:** commit `$ARGUMENTS: <qué se construyó>` (sin mencionar modelos de IA en el mensaje) y push a tu rama. Si el plan estaba mal, corrígelo en 04 y añade la fila en §11 en el mismo commit o en uno `docs:`.
   **BLOQUEADA** (contradicción, dependencia o decisión que falta): no dejes código a medias; fila en 04 §11 con la contradicción exacta y la decisión que se necesita.
   **FALLIDA** (tres intentos y la verificación sigue en rojo): fila en 04 §11 con lo intentado y las hipótesis; la prueba que falla **se queda** (nunca `skip` ni `xfail`); sube la rama como `wip/$ARGUMENTS`.
2. Ejecuta `/compound` (no lo sugieras: hazlo). Si no hubo lecciones, dilo.
3. Sugiere `/revisar` y `/analizar $ARGUMENTS` para quien integre (la maestra o el usuario).
4. Termina tu turno con este formato exacto y después la sesión se cierra; la siguiente tarea arranca en una sesión nueva:

```
RESULTADO: TERMINADA | BLOQUEADA | FALLIDA
Qué quedó: …
Qué lo verifica: <comando>
Compound: <qué se guardó y dónde, o "sin lecciones nuevas">
Siguiente: …
```
