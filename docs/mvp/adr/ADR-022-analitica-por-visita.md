# ADR-022 — La analítica guarda una fila por visita y un conteo por platillo y día, sin huella de IP

**Estado:** propuesta (escrita por la maestra el 2026-12-19; la aprueba Calvin) · **Fecha:** 2026-12-19 · **Registro:** B9 y B8; su aprobación es la tarjeta B16 ([`registro.json`](../../plan/decisiones/registro.json)) · **Enmienda, al aceptarse:** [03 §2 y §7](../../plan/03_Datos_v1.md), [01 §7](../../plan/01_Alcance_v1.md), AC-24.1 y AC-24.2 del [PRD](../01_PRD.md), [`docs/legal/`](../../legal/) · **Tareas:** T-4.28 (nueva, por escribir en 04 al aceptarse) y después T-4.6

## Contexto

- **Hoy cada evento es una fila** de `evento_analitica`: `scan` al unirse a la mesa (desde T-4.22), y `menu_view`, `dish_view`, `search` y `filter` desde el teléfono (`app/schemas/eventos.py`). Cada fila lleva la mesa, la sesión, el miembro y una huella de IP (`ip_hash`). 03 §7 la guarda 13 meses y no existe el código de purga.
- **Lo que pesa, medido el 6 de diciembre** con un servicio completo de La Ceiba ([`2026-12-06-analitica-caso-real.json`](../../research/2026-12-06-analitica-caso-real.json), `capacidad.formas.*.mb_analitica_13_meses`, versión `2026-12-06-r2`, esquema `0008`):
  - la forma de hoy ocupa 89.46 MB por restaurante a 13 meses;
  - una fila por visita más un conteo por platillo y día ocupa 8.88 MB;
  - el conteo por día a secas ocupa 1.25 MB.
  - Al escribir, la forma elegida hace 68 % menos viajes a la base y 82.8 % menos bitácora que hoy en un día de servicio (`trabajo_de_un_dia`).
- **Lo que cabe en el disco que se paga** (mismo JSON, `caben_vigente` y `caben_30_dias`): con la forma elegida caben 17 restaurantes con la retención vigente, frente a 13 hoy, y 398 con el historial a 30 días del futuro plan gratuito, frente a 266 hoy. La operación (sesiones, órdenes y comandas) sigue mandando en el disco.
- **La huella de IP se puede revertir.** `analitica.hash_ip` es un HMAC de la IP con una sal del día derivada de `SECRET_KEY`. Con la base y la llave se pueden probar las 2³² direcciones IPv4 de cada día y recuperar la IP (04 §11, fila de T-4.1, punto d).
- **Calvin decidió B9 y B8 el 18 de diciembre:**
  - B9: una fila por visita y un conteo por platillo y día, y en la v1 todos los restaurantes guardan las dos 24 meses. Qué ve y cuánto guarda cada plan lo decide la Spec 002.
  - B8: la huella de IP se resuelve en el mismo ADR y la misma migración.
  - El 19 de diciembre pidió que la maestra escribiera este ADR antes de T-4.6.
- **Las métricas M1, M3, M4 y G1 ya salen de la operación** (`sesion_grupal`, `miembro_sesion`, `comanda`, `item_orden`). La investigación del 6 de diciembre lo comprobó para M1–M5 («Las métricas M1–M5»). Sólo M2 (sesiones que abren 3 platillos o más) y el reporte semanal (platillos más vistos y más vistos sin pedir) necesitan lo que ve el teléfono.

## Decisión

1. **Dos tablas sustituyen a `evento_analitica`** para todo lo nuevo:
   - **La visita:** una fila por miembro de la mesa y día, con cuántas veces abrió el menú, abrió un platillo, buscó y filtró.
   - **El conteo por platillo y día:** cuántas veces se abrió cada platillo ese día.
   - **El día es el del restaurante**, en su `zona_horaria` (T-3.19), para que «hoy» y «la semana» del resumen coincidan con su servicio.
   - **Los filtros cuentan en la visita**, no en el conteo: un filtro no es de un platillo.
2. **La familia del navegador va en la fila de la visita**, como un valor de la lista cerrada `FAMILIAS` de hoy. Es lo único que la forma medida no traía, y la maestra lo recomienda. Sin ella se pierde qué parte de los comensales usa iPhone o Android, la pregunta «navegadores» de la investigación, que sólo respondía la forma de hoy. **[Calvin lo aprueba con este ADR o lo quita: tarjeta B16 del registro.]**
3. **Lo que no se guarda.** No hay una fila por evento ni hora del evento: la hora pico sale de `miembro_sesion.unido_en`. No hay segundos en el menú: el contrato de hoy no los lleva y el teléfono no los mide (supuesto de la investigación: «el teléfono debe medirlo: hoy no existe»). La forma medida sí los traía, así que 8.88 MB es una cota de arriba. El servidor deja de escribir `scan`: la entrada a la mesa ya está en `miembro_sesion`.
4. **Sin huella de IP (B8).**
   - Las tablas nuevas no llevan IP ni ningún hash de ella.
   - La migración vacía `ip_hash` en todas las filas que ya existen de `evento_analitica`; después de eso no hay nada que revertir.
   - Desde la migración, la analítica no llama a `hash_ip`.
5. **Un lote repetido no cuenta dos veces.**
   - Cada lote de `POST /p/eventos` lleva un `lote_id` (UUID) que pone el teléfono.
   - El servidor guarda los lotes de las últimas 24 h y descarta el repetido con el mismo `202`. La investigación midió 80 bytes por lote (`idempotencia_de_contadores`).
   - **Durante una versión el campo es opcional**, porque una pestaña abierta durante el despliegue sigue con el JS viejo (ADR-016). Un lote sin `lote_id` cuenta sin esa protección. En la versión siguiente pasa a obligatorio.
6. **Retención.**
   - La visita y el conteo duran **24 meses**, como pide B9. Su purga entra como un paso más de `sesion.TrabajoPeriodico`, con su guarda.
   - Los lotes recientes duran 24 h.
   - `evento_analitica` deja de escribirse y no se migra: todavía no hay un restaurante real, sólo pruebas. Una migración de contracción la retira una versión después (ADR-016).
7. **El reparto de las métricas para T-4.6:**
   - De la operación: M1 (con las mesas servidas que da el restaurante), M3, M4, G1, la hora pico y los platillos pedidos.
   - De la visita: M2, uniendo la visita con la sesión del miembro.
   - Del conteo: los platillos más vistos y los más vistos sin pedir (junto con `item_orden`).
   - El restaurante sale siempre de la sesión o del token, nunca de la petición (regla dura 5).

## Alternativas consideradas

- **Seguir con una fila por evento (hoy).** Descartada por Calvin en B9: 89.46 MB por restaurante a 13 meses, diez veces la forma elegida.
- **Sólo el conteo por día (1.25 MB).** Descartada en B9: no responde M2 ni cuántos comensales buscan o miran un platillo (preguntas de la investigación sin respuesta en esa forma).
- **Guardar lo crudo 7 días y después el conteo.** Descartada: pesa 2.85 MB a 13 meses, pero escribe más que hoy (23.6 % más viajes a la base y 22.1 % más bitácora, `trabajo_de_un_dia` del mismo JSON), y pasados los 7 días sólo queda el conteo, que no responde M2.
- **Conservar la huella de IP con una sal al azar que se borra cada día.** Descartada para la analítica: con una fila por miembro, la IP no hace falta para contar comensales únicos. Para las otras huellas de IP, ver «Fuera de este ADR».
- **Migrar los eventos de hoy a las tablas nuevas.** Descartada: en producción sólo hay pruebas de Calvin y ningún restaurante real (T-4.7 no ha empezado).

## Consecuencias

- **Contrato:** `POST /p/eventos` admite `lote_id`, opcional durante una versión. Los cuatro tipos de evento no cambian. `cola.ts` genera un `lote_id` por lote.
- **Esquema:** una migración sólo de expansión con las dos tablas y los lotes recientes. Lleva las FK compuestas de INV-10, índice en cada FK con cascada y CHECK en la base (skill `/migracion`), y vacía `ip_hash`. La contracción va una versión después.
- **`deploy/rollback/`:** la migración no amplía ningún estado ni ningún CHECK de sesión o de miembro. Si la tarea encuentra que sí, amplía el guion y su prueba (regla de T-3.22).
- **Documentos que se enmiendan al aceptarse**, en el mismo commit que la acepta:
  - 03 §2 (las tablas) y §7: la visita y el conteo a 24 meses, y `evento_analitica` retirada.
  - 01 §7 (los tipos de evento).
  - AC-24.1 («registrar lo que hizo cada visita y las vistas por platillo y día», en lugar de la lista de eventos) y AC-24.2 («sin IP ni huella de IP», en lugar de «hash con sal rotativa») en el PRD.
  - El inventario de datos y el aviso de privacidad: la analítica queda ligada al miembro y por él a su apodo, como hoy, pero sin huella de IP y a 24 meses.
- **Tareas:**
  - **T-4.28** («La analítica en dos tablas»: migración, servicio, contrato y `cola.ts`). Va en Opus `xhigh` porque toca `migrations/`.
  - **T-4.6** después, sobre las tablas nuevas y la operación.
  - T-4.28 no corre a la vez que T-4.4 (que puede crear migraciones) ni que T-4.2 (que añade un paso a `TrabajoPeriodico`): se lanza cuando las dos estén integradas.
- **Capacidad:** el modelo de escenarios pasa a la forma nueva. El generador de la investigación ya tiene la forma medida, y la cifra con la familia del navegador y sin segundos la vuelve a medir T-4.28.

## Fuera de este ADR

- **Las otras huellas de IP** usan la misma `hash_ip`:
  - `aparato_personal.red_hash`, la red del aparato, que no se purga;
  - `codigo_aparato.ip_hash`, que se purga a 1 día;
  - la ventana de la variante cómoda en `entrada.py`.
  
  Son de la red del restaurante o de quien pide un código de aparato, no del comensal, y necesitan comparar dentro del día. Quedan para una tarjeta nueva del registro con su propia propuesta.

## Verificación

- Una prueba de integración por cada pregunta que se conserva, contra las tablas nuevas con datos sembrados y valores calculados a mano. Son las preguntas de `preguntas_sql` de la investigación que responde `fila_por_visita_y_platillo`, más M2.
- El mismo lote enviado dos veces cuenta una vez; un lote sin `lote_id` cuenta una vez cada vez que se envía.
- Después de la migración no queda ningún `ip_hash` no nulo en `evento_analitica`, y ninguna tabla nueva tiene columnas de IP.
- La purga borra una visita de hace 24 meses y un día, y conserva una de hace 23 meses (en la zona del restaurante).
- El generador de la investigación, corrido sobre el esquema nuevo, da como mucho los 8.88 MB medidos a 13 meses.

## Datos por conseguir

- Cuánto pesa la fila con la familia del navegador y sin segundos: lo mide T-4.28 con el generador de la investigación.
- Cuántos lotes repetidos llegan de verdad: el contador de descartes en el log, durante el piloto.
- Cuánto tiempo pasan los comensales en el menú: sólo si Calvin lo pide; necesita un contrato nuevo y medirlo en el teléfono.
