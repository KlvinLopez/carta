# ADR-020 — El plan gratuito guardará 30 días de historial de mesas; la v1 sigue con 24 meses

**Estado:** aceptada (Calvin, 2026-12-16) · **Fecha:** 2026-12-16 · **Enmienda:** [03 §7](../../plan/03_Datos_v1.md) (retención de sesiones, órdenes y comandas), sólo cuando existan los planes · **Spec:** la futura Spec 002 (planes) · **Tareas:** ninguna en la v1

## Contexto

- **03 §7 guarda 24 meses** de sesiones, órdenes y comandas, y todavía no hay código de purga.
- **Con lo que se paga hoy, manda el disco.** Con la entrega por eventos de la Fase 3 caben 28 restaurantes sin purga (12 meses acumulados) o 179 con el historial del plan gratuito a 30 días. Fuente: [`docs/research/2026-11-14-recursos-y-palancas.md`](../../research/2026-11-14-recursos-y-palancas.md), punto 3 de las conclusiones, con el disco medido registro por registro en [`2026-11-21-disco-por-registro.md`](../../research/2026-11-21-disco-por-registro.md).
- **La v1 no tiene planes ni cobro** (CLAUDE.md, «Qué NO construir»). Los dos planes (Chef gratis y Master Chef) los decidió Calvin el 21 de noviembre para la Spec 002, fuera de la v1 (04 §11).
- **Calvin lo decidió el 16 de diciembre:** escribir ya el ADR del recorte a 30 días; en la v1, todos los restaurantes siguen con 24 meses.

## Decisión

1. **Cuando exista el plan gratuito**, sus sesiones, órdenes y comandas se purgan a los **30 días**.
2. **En la v1 no cambia nada:** todos los restaurantes guardan 24 meses (03 §7).
3. **Desde cuándo se cuenta** (decisión de Calvin del 16 de diciembre, consecuencia (d) de T-3.18; vale para los 24 meses de hoy y para los 30 días del gratuito): desde el `fin` de la sesión o, si no lo tiene, desde su última acción (`sesion.ultimas_acciones`). Una mesa que nadie marca limpia no tiene `fin`, porque desde T-3.18 ningún reloj la cierra.
4. **Lo que se conserva y lo que se archiva en R2 lo fija la Spec 002**, con su lista de datos por conseguir. Supuestos de partida, sin decidir: los agregados del reporte semanal se conservan, y el plan de paga puede descargar o archivar su historial (`2026-11-14-disco-e-historial.md`, propuesta P2).

## Alternativas consideradas

- **Recortar a 30 días a todos ya en la v1.** Descartada por Calvin el 16 de diciembre: la v1 no tiene planes, y un restaurante piloto perdería su historial sin elegirlo.
- **Archivar el historial viejo en R2.** No se descarta: la Spec 002 decide si va junto con el recorte o en lugar de él para el plan de paga.
- **No escribir el ADR hasta la Spec 002.** Descartada por Calvin: el modelo de capacidad ya depende de esta decisión.

## Consecuencias

- 03 §7 dice desde cuándo se cuentan los 24 meses y apunta a este ADR para el plan gratuito.
- La tarea que escriba la purga (hoy sin fecha) cuenta desde `fin` o desde la última acción, nunca sólo desde `fin`.
- La capacidad de 179 restaurantes sólo vale con planes; sin planes, la cifra vigente es 28.

## Verificación

- Hoy, la tabla de 03 §7 y este ADR dicen lo mismo.
- Cuando exista la purga, una prueba con una sesión sin `fin` y última acción de hace 25 meses que se purga, y otra de hace 23 que no se purga.
