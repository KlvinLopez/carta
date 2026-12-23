# Ensayo y pasos manuales

Aquí se registran los criterios de aceptación que se comprueban **a mano** (no los cubre una prueba automatizada) y, a partir de T-4.7, los 12 pasos del ensayo en un restaurante real ([05 §9](../plan/05_Operacion.md)). `scripts/verificar_trazabilidad.py` lee este archivo así (T-4.9): cada sección `##` o `###` es un paso manual y **sólo los IDs de su título** cuentan; un ID nombrado de pasada en el cuerpo no cubre nada. Una sección con una línea que empieza con `**Pendiente` es un paso **no ejecutado** (la palabra «Pendiente» al inicio de una línea, tras viñeta, cita, asteriscos o «Estado:», sin importar mayúsculas; si es una `###` sin ID, deja pendiente al `##` que la contiene, y todo `###` bajo un `##` pendiente es pendiente aunque tenga su propio ID; el mismo ID pendiente en una sección y ejecutado en otra cuenta como cubierto): su criterio se lista como pendiente y no cuenta como cubierto (el resumen global con `--estricto` sale con 1 mientras haya uno; `--fase … --estricto` sólo falla si falta cobertura, y con `--sin-pendientes` también por los pendientes, para cerrar una fase o una versión). Al ejecutar el paso, la línea `**Pendiente…` se reemplaza por su registro (fecha, quién, resultado) y el criterio pasa a cubierto.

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

**Pendiente, no ejecutado. Es la prueba manual que falta para cerrar la Fase 3:** Calvin la hace con la siguiente sesión maestra (lo pidió el 15 de diciembre de 2026, 04 §11). T-3.4 y T-3.6 ya están en staging. Se hace en una mesa de un restaurante de pruebas de Calvin en staging (La Ceiba, la de la semilla, no existe ahí), con tres teléfonos (el iPhone de Calvin y al menos un Android) y un mesero con la app en primer plano en un aparato autorizado. La misma corrida lleva lo que la «Mesa real de punta a punta» del 15 de diciembre no tuvo: un tercer comensal y una segunda ronda en la misma sesión.

**Antes del paso 1, sentarse** (desde el 19 de diciembre, Spec 004): escanear el QR sólo enseña el menú; el mesero toca «Dar entrada» en la mesa y cada teléfono escribe las seis cifras o lee el QR de la pantalla del mesero o de un compañero.

**Pasos** (los tres primeros son los del brief de T-3.5, `docs/plan/04_Fases_y_Tareas.md`): (1) uno agrega un ítem y los otros dos lo ven en ≤ 1 s, con video a 60 cuadros por segundo de las dos pantallas; (2) los tres confirman y el mesero oye la comanda en ≤ 1 s; (3) el iPhone se bloquea 5 min mientras otro agrega algo y, al desbloquearlo, la pantalla está al día en ≤ 3 s; (4) con la primera ronda servida, los tres piden una segunda ronda en la misma sesión; (5) cada uno cierra su cuenta, el mesero valida los tres pagos y marca la mesa limpia. Se anotan la fecha, los aparatos (modelo, sistema y navegador), el nombre del aparato del mesero en el panel y los tres tiempos.

**El contador «N de M listos», en la misma corrida.** Es el hallazgo de Calvin del 15 de diciembre (04 §11, fila «Maestra (hallazgo de la mesa real…)», que trae la causa leída en el código). En cada momento de la tabla se anota **lo que dice el contador, tal cual se ve**, en el teléfono de un comensal (hoja «Mi orden») y en la app del mesero (tarjeta de la lista y detalle de la mesa). Con la tabla llena Calvin responde a la propuesta de esa fila: «N de M listos» sólo mientras se arma una ronda; con la ronda enviada, el estado de la ronda; al cobrar, cuántos pagaron.

| Momento | Comensal (hoja «Mi orden») | Mesero (lista) | Mesero (detalle) |
|---|---|---|---|
| Los tres armando, nadie ha confirmado | | | |
| Uno confirmó | | | |
| Dos confirmaron | | | |
| Los tres confirmaron y la ronda salió | | | |
| Comanda atendida (en cocina) | | | |
| Comanda servida | | | |
| Segunda ronda: uno confirmó | | | |
| Segunda ronda enviada | | | |
| Una cuenta cerrada | | | |
| Las tres cuentas cerradas | | | |
| Un pago validado | | | |
| Los tres pagos validados | | | |

## «El aviso de una mesa sin movimiento, en un iPhone» (AC-30.13) — T-4.56

**Pendiente, no ejecutado** (paso manual de Calvin; va en la misma visita que «Tres teléfonos y un iPhone»). La sesión no puede oír un iPhone: en la nube sólo hay Chromium. **Antes:** en el panel de staging, Ajustes → «Mesas sin movimiento», pon Amarillo 1, Rojo 2, Revisar 3 (con sonido) y Cerrar primero 4 minutos, y guarda.

**Pasos:** (1) con la app del personal abierta en el iPhone, toca la pantalla una vez (Safari no deja sonar antes) y siéntate en una mesa con otro teléfono; pide algo y no toques nada más: entre los 3 min y los 3 min y medio debe sonar **una** vez y salir «Mesa N · 3 min» arriba de la lista; (2) toca «Todo bien»: la fila se quita; (3) espera otros 2 min, bloquea el iPhone hasta pasar los 3 y desbloquéalo: la fila se ve y **no** suena; (4) repite el paso 1 con el interruptor de silencio puesto y anota si suena; (5) si usas VoiceOver, comprueba que lea la mesa y los minutos, y que llegue a «Todo bien». **Al terminar, regresa los tiempos a 20, 40, 80 y 120.**

## «El iPhone y el aparato autorizado» (AC-41.2, supuesto del ADR-019) — T-3.29

**Pendiente, no ejecutado** (paso manual de Calvin; necesita T-3.27 a T-3.29 en staging). La noche del 15 de diciembre Calvin autorizó un aparato y entró con su PIN durante la «Mesa real de punta a punta»; según él (16 de diciembre), no hizo los pasos de abrir la app desde el icono de la pantalla de inicio ni de dar de baja el aparato con la persona dentro: siguen pendientes. Con la app del personal **añadida a la pantalla de inicio** del iPhone: (1) abrir `/staff/<slug>`: debe verse el aviso «Este aparato no está autorizado» con un código y su QR, sin nombres ni teclado; (2) en el panel del dueño (T-3.28), aprobar el código con el nombre «iPhone de Calvin»: el iPhone debe pasar solo a la lista de nombres, en ≤ 10 s; (3) cerrar la app y volver a abrirla **desde el icono de la pantalla de inicio** (y también desde Safari): la autorización debe valer en las dos (supuesto del ADR-019: la cookie del aparato se comparte entre Safari y la app añadida; si no, el aparato pide un código por cada una); (4) dar de baja «iPhone de Calvin» desde el panel con la persona dentro: el teléfono debe volver al aviso en su siguiente petición o latido. Se anotan fecha, versión de iOS y qué pasó en cada paso, con las dos formas de abrir la app en el (3).

## «Mesa real de punta a punta» — T-3.18

**Ejecutado el 15 de diciembre de 2026 por Calvin, en staging; la dio por buena.** Era la dependencia de staging de T-3.18 («una mesa real limpiada por el personal de punta a punta»): con ella T-3.18 entró a `master`. Se hizo con un restaurante de pruebas de Calvin (La Ceiba, la de la semilla, no existe en staging: la semilla sólo corre con `ENTORNO=desarrollo`) y con el teléfono del mesero autorizado esa misma noche en Personal → Aparatos autorizados (T-3.27 a T-3.29).

**Guion:** (1) los comensales escanean la mesa; (2) piden, y el mesero atiende y sirve la comanda; (3) cada uno cierra su cuenta (uno con propina); (4) el mesero valida los pagos desde su teléfono; (5) el mesero marca la mesa limpia; (6) otro teléfono escanea después y entra a una sesión nueva sin ver nada del grupo anterior.

**De dónde sale cada dato.** Las horas son las de cada petición en el registro HTTP de staging en Railway (despliegue `c0823d26`), en UTC, leído por la sesión maestra el 15 de diciembre: 619 peticiones entre las 04:34 y las 06:39 UTC, ninguna con respuesta 5xx. **No son las horas que guardó la base** (`marca_ciclo`): la sesión no lee la base de staging y la app del personal todavía no pinta el historial de la mesa. Lo que se vio en cada pantalla lo dijo Calvin; el registro no lo muestra.

| Dato | Anotado |
|---|---|
| Fecha | 15 de diciembre de 2026, de las 06:11 a las 06:32 UTC: tres vueltas completas del ciclo en la misma mesa |
| Quién lo hizo | Calvin |
| Aparato del mesero autorizado (nombre en el panel) | Autorizado a las 04:49 UTC; el nombre que le puso no quedó anotado (Calvin no lo dio al preguntárselo el 16 de diciembre) |
| Comensales y aparatos | Dos comensales en la primera vuelta (dos entradas, dos cuentas, dos pagos). Teléfonos, según Calvin el 16 de diciembre: un iPhone 16 Pro Max con Safari y un Samsung Galaxy A16; cuál hizo de mesero y el navegador del Samsung, sin anotar |
| Hora del paso 1 (escaneo) | 06:11:51 y 06:13:10 |
| Hora del paso 2 (ronda) | Confirmada a las 06:16:07 (la última de tres confirmaciones: una se deshizo y se repitió), atendida a las 06:16:40 y servida a las 06:17:30 |
| Hora del paso 3 (cuentas cerradas por cada comensal) | 06:19:14 y 06:19:21; un cambio de propina a las 06:19:24; «Ya pagué» a las 06:19:27 y 06:19:40 |
| Hora del paso 4 (pagos validados por el mesero) | 06:20:10 y 06:20:19 |
| Hora del paso 5 (mesa limpia) | 06:29:07; los dos teléfonos del grupo recibieron «mesa cerrada» (410) a las 06:29:10 y 06:29:16 |
| Hora del paso 6 (escaneo posterior, sesión nueva) | 06:29:38 y 06:29:52, las dos con 200 |
| Resultado | Bien, según Calvin. El registro muestra el ciclo completo tres veces, sin un solo error del servidor |

**Las otras dos vueltas.** Segunda (06:29:38 a 06:30:40): dos comensales sin pedir; el mesero cerró las dos cuentas desde su teléfono (06:30:26 y 06:30:33) y validó los dos pagos (06:30:30 y 06:30:36); un escaneo con la mesa pagada y sin limpiar recibió 409 a las 06:30:38; mesa limpia a las 06:30:40 y el escaneo siguiente entró a las 06:30:44. Tercera (06:30:44 a 06:32:41): un comensal; ronda confirmada a las 06:31:26, atendida a las 06:31:30 y servida a las 06:31:31; cuenta cerrada por el mesero a las 06:31:43 y pago validado a las 06:31:59; cuatro escaneos con 409 entre las 06:32:07 y las 06:32:23, uno cada 5 s (por el momento y la cadencia, la espera de «mesa por limpiar» de T-3.25 y T-3.26; el registro no trae el código del error); mesa limpia a las 06:32:38 y el teléfono que esperaba entró solo a las 06:32:41. Antes de empezar, el mesero liberó la sesión vieja de la mesa (06:11:23).

**Diferencias con el guion escrito antes de la corrida** (tres teléfonos, dos rondas): entraron dos comensales, no tres, y hubo una ronda por sesión, no dos en la misma. Una segunda ronda en la misma sesión y un tercer comensal no se ejercieron con teléfonos reales; los cubren las pruebas automáticas (AC-29.2 y AC-12.x) y queda pendiente de Calvin repetirlos con teléfonos reales, junto con «Tres teléfonos y un iPhone» (arriba), que ya pide tres teléfonos. En las vueltas segunda y tercera las cuentas las cerró el mesero, no el comensal. El registro no distingue si los escaneos del paso 6 fueron de teléfonos nuevos o de los mismos.

**Otras respuestas que no fueron 2xx, todas esperadas:** un 429 a las 06:14:48 por una segunda llamada al mesero a los 58 s de la primera (el enfriamiento de un minuto de T-3.3), y tres 404 a las 06:29:40 de iconos que el navegador pide por su cuenta (`/apple-touch-icon.png`, `/apple-touch-icon-precomposed.png` y `/favicon.ico`; la PWA declara los suyos).

**Preparación (04:35 a 04:49 UTC).** El teléfono del mesero abrió primero un enlace `/staff/…` con el nombre de un restaurante que no existe en staging: cuatro peticiones de código con 404 y cinco intentos de aprobar con 409, hasta usar el enlace correcto. **El enlace se copia del panel: Ajustes → «Entrada del personal».**

**Hallazgo de Calvin durante la corrida: el contador «N de M listos».** Los comensales aparecen en la mesa, pero el número se queda en «0 de 1» o «0 de 2» cuando ya pidieron, mientras cocina trabaja y mientras pagan. Causa (leída en el código, `sesion.estado` y `comanda.leer_foto`): `listos` cuenta sólo las órdenes `confirmada`, las que esperan a los demás; al confirmar el último la ronda sale, las órdenes pasan a `enviada` y el contador vuelve a 0 (con un solo comensal nunca pasa de 0). Lo pintan sin mirar la fase la hoja «Mi orden» del comensal (`frontend/src/comensal/orden/HojaOrden.tsx`) y, mientras la mesa no esté en «Cuenta cerrada» o «Pagada», la tarjeta y el detalle de la mesa del personal (`frontend/src/personal/{Mesas,DetalleMesa}.tsx`). No se pierde ningún pedido y el mesero sí ve «Comanda lista» y «En cocina»; lo que falla es el texto. No viene de T-3.18. Tarea propuesta en 04 §11 (fila del 15 de diciembre).
