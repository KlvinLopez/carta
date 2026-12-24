# Spec 008 — Usuarios simulados: una noche entera y visitantes sin guion

**Fecha:** 2026-12-24 · **Estado:** aprobada (Calvin, 24 de diciembre de 2026: «Sí a las dos», B30, con un visitante primero y las cuatro lecturas del final) · **Pedida por:** Calvin (tarjeta B10: «las tres capas antes del primer restaurante») · **Historia:** US-46 (nueva) · **Insumo:** [modelo de capacidad](../../plan/perf/2026-11-13-modelo-de-capacidad.md), «Usuarios simulados antes de la alfa»

---

## 0. En una página

Pediste tres capas de usuarios simulados antes del primer restaurante. La primera, los robots de carga, ya existe (T-4.4). Esta spec trae las otras dos.

| Capa | Qué es | Qué encuentra que hoy nadie busca |
|---|---|---|
| **2. La noche de La Ceiba** | Dieciséis navegadores a la vez, cada uno como un teléfono: doce comensales en cuatro mesas, dos meseros, un capitán y la dueña. Siguen un guion con tropiezos y llegan hasta dejar las mesas libres | Lo que sólo falla cuando todo pasa junto. Los guiones de hoy prueban un flujo a la vez, con uno a tres teléfonos |
| **3. Visitantes sin guion** | Cinco agentes con personaje (un comensal con prisa, un mesero distraído…) que usan Carta como la entiendan y anotan dónde se atoran | Lo que confunde a alguien que no conoce Carta. Ningún guion lo ve, porque lo escribe quien ya sabe usarla |

**Dónde corren.** En la máquina de la sesión, contra una copia de Carta que se crea para eso y se queda ahí. No tocan staging ni producción, y no necesitan ninguna cuenta tuya.

**Qué no sustituyen.** Tu prueba con teléfonos de verdad (P1) ni la de los agentes en tu laptop (P10). Un navegador con tamaño de iPhone no es un iPhone: no suena, no se bloquea y no usa Safari.

**Qué cuesta.** Tu tiempo: decir si siguen los otros cuatro visitantes y leer un informe corto. Dinero: nada aparte; la capa 3 gasta de tu plan de Claude. **No sé todavía cuánto**, y por eso corre primero un visitante, se mide y te lo enseño antes de los otros cuatro.

## Problema

Es viernes a las 21:00 en La Ceiba. En la mesa 7 confirman tres personas, en la 3 una se queda sin red, Marisol valida un pago y Lupita da entrada a un grupo nuevo, todo en el mismo minuto. Cada una de esas cosas tiene su prueba; las cuatro juntas, ninguna. Hoy la primera vez que pasarían juntas en navegadores sería en el restaurante de alguien.

Y quien se siente ahí no ha leído el plan. Lo que se entiende mal no sale en ninguna prueba.

## Resultado esperado

Antes de cada versión hay una corrida que dice si una noche completa sale bien: ninguna comanda perdida (G1) y ningún peso de diferencia entre lo que vio cada teléfono y lo que quedó cobrado. Y antes del primer restaurante hay una lista corta, ordenada por gravedad, de lo que confundió a los visitantes.

## Historia

> Como Calvin, quiero que alguien use Carta como en una noche real antes que el primer restaurante, para que lo que se rompa o confunda lo encuentre una simulación y no un cliente.

## Criterios de aceptación (EARS)

**La noche de La Ceiba (capa 2)**

- **AC-46.1** — CUANDO corra la noche simulada, EL sistema DEBERÁ llevar a la vez cuatro mesas de tres comensales, dos meseros, un capitán y la dueña, cada uno en su propio navegador, desde escanear hasta dejar las cuatro mesas libres.
- **AC-46.2** — CUANDO termine la noche, EL sistema DEBERÁ comprobar que cada platillo confirmado en un teléfono está en una comanda, una sola vez, y que lo cobrado en cada cuenta es lo último que vio esa persona en su pantalla.
- **AC-46.3** — MIENTRAS corre la noche, EL sistema DEBERÁ provocar estos tropiezos, cada uno al menos una vez y dicho en la salida: sin red, recarga a medio pedido, sesión del teléfono borrada, doble toque en confirmar, dos personas con el mismo nombre, mesa llena, código de entrada vencido y un platillo que se agota con gente pidiéndolo.
- **AC-46.4** — SI hay un error del servidor, un error en la consola de un navegador que no venga de un tropiezo provocado (AC-46.3) o un problema grave de accesibilidad en una pantalla visitada, ENTONCES la corrida DEBERÁ fallar y decir en qué paso, en qué papel y con qué captura.
- **AC-46.5** — CUANDO se repita la noche con la misma semilla, EL sistema DEBERÁ seguir el mismo orden de acciones, para poder repetir un fallo.

**Los visitantes (capa 3)**

- **AC-46.6** — CUANDO corra un visitante, EL sistema DEBERÁ darle sólo su papel, su personaje y lo que esa persona sabría (el QR de la mesa o su PIN), nunca el plan, el código ni un guion de pasos.
- **AC-46.7** — CUANDO un visitante termine o llegue a su tope de pasos, EL sistema DEBERÁ dejar qué quería hacer, si lo logró, dónde dudó y una captura de cada duda.
- **AC-46.8** — CUANDO haya hallazgos, la sesión maestra DEBERÁ repetir cada uno a mano antes de anotarlo, y sólo los repetidos llegan a Calvin, ordenados por gravedad.

**Las dos**

- **AC-46.9** — SI la dirección que recibe una corrida no es la de la propia máquina, ENTONCES EL sistema DEBERÁ negarse a empezar.
- **AC-46.10** — EL sistema NO DEBERÁ dejar en lo que guarda ningún código de mesa, cifra de entrada, PIN ni pase que sirva fuera de esa copia.

## Escenarios (uno por criterio)

- **AC-46.1** · Dado un servidor con la semilla de La Ceiba · Cuando corre la noche · Entonces las mesas 1 a 4 pasan por dos rondas, cuentas cerradas, pagos validados y mesa limpia, y las cuatro terminan libres.
- **AC-46.2** · Dado que en la mesa 2 Ana vio $385.00 como total a pagar · Cuando el mesero valida su pago · Entonces en la base consta $385.00, y cada uno de sus platillos está en una sola comanda.
- **AC-46.3** · Dado que Beto confirma en la mesa 3 y se queda sin red antes de la respuesta · Cuando vuelve la red · Entonces su pedido está una vez en la comanda, y la salida dice «sin red: mesa 3, Beto».
- **AC-46.4** · Dado que al validar un pago el servidor contesta 500 · Cuando pasa · Entonces la corrida sale en rojo y nombra el paso, a la capitana y la captura.
- **AC-46.5** · Dado un fallo con la semilla 17 · Cuando se repite con la semilla 17 · Entonces las acciones van en el mismo orden.
- **AC-46.6** · Dado el mesero distraído · Cuando empieza · Entonces sabe que se llama Lupita, que su PIN es el de la semilla y que hay gente en la mesa 5; nada más.
- **AC-46.7** · Dado un tope de 60 pasos [supuesto] y que el comensal con prisa no encuentra cómo pagar · Cuando llega al paso 60 · Entonces queda «quería pagar, no lo logró», las pantallas donde buscó y sus capturas.
- **AC-46.8** · Dado que un visitante dice que «no hay botón para pedir la cuenta» · Cuando la maestra lo repite y el botón está, dos pantallas más abajo · Entonces se anota como «cuesta encontrarlo», no como un fallo.
- **AC-46.9** · Dada la dirección de staging · Cuando se intenta correr · Entonces se niega y dice por qué.
- **AC-46.10** · Dada una corrida con fallos · Cuando se revisa su carpeta · Entonces pasa la misma revisión que ya hacen los guiones de navegador.

## Decisiones de diseño, y por qué

1. **En la propia máquina, no en staging.** La propuesta del 13 de noviembre decía staging. Desde entonces el personal necesita un aparato autorizado (ADR-019) y el comensal una llave (ADR-021): correr allá obligaría a guardar credenciales de staging. Aquí se crean y se quedan en la copia. Lo que sólo se ve en staging, el camino por Cloudflare, lo cubren P1, P10 y la medición de B29.
2. **Antes de cada versión, no en cada cambio.** Los cinco guiones de navegador ya corren en cada cambio. Dieciséis navegadores a la vez son lentos y sensibles a la carga de la máquina: en cada cambio darían rojos falsos.
3. **Los visitantes no deciden nada.** Son una fuente de sospechas. Un agente puede equivocarse con seguridad; por eso AC-46.8.
4. **Los cinco personajes** [supuesto]: comensal con prisa, comensal mayor con la letra grande, mesero distraído, capitán en su primer día y dueña que no sabe de tecnología.

## Lente de abuso

Nada de esto se instala en Carta ni queda encendido: no hay ruta, permiso ni entrada nueva que alguien de fuera pueda usar. El riesgo es construir una puerta de prueba para que la dueña entre al panel sin Google. **No se hace:** el servidor de los guiones ya sustituye a Google por fuera de Carta (`servidor_de_guiones.py`); T-4.67 hace lo mismo del lado del navegador, también por fuera, y nunca en el producto.

## Fuera de alcance

- Medir velocidad o cuántos restaurantes caben (T-4.4 y B29).
- Teléfonos reales, Safari y sonidos (P1; el motor de Safari, T-4.51).
- Importar una carta en PDF con el modelo de verdad: la dueña usa una respuesta grabada.
- Correr contra staging o producción.

## Preguntas abiertas

Ninguna. **¿Corremos también nuestros visitantes, además del plugin de tu laptop?** Sí (B30). El plugin sólo hace de comensal y, sin que alguien le dé la llave, no pasa de armar su orden; los papeles de mesero, capitán y dueña no los probaba nadie. Queda una decisión para después: si corren los otros cuatro, con el consumo del primero a la vista.

## Datos por conseguir

| Dato | Cómo se consigue |
|---|---|
| Cuánto gasta un visitante | Correr uno y leer su consumo. La única cifra que hay es de otra herramienta: 88 segundos y 0.48 USD por siete agentes, según el autor del plugin (P10) |
| Si caben 16 navegadores y el servidor en la máquina de la sesión (4 procesadores, 15 GB) | Primer paso de T-4.67. Si no caben, se baja a doce y se dice; menos de diez ya no cumple lo que pediste |
| Cuántos pasos necesita una persona para completar su visita | La corrida del primer visitante fija el tope |

## Impacto en el plan

No toca `02_Arquitectura_v1.md` ni `03_Datos_v1.md` y no pide ADR. Dos tareas, las dos del carril I y antes de T-4.7; sus encargos están en [04 §8](../../plan/04_Fases_y_Tareas.md):

- **T-4.67 — La noche de La Ceiba** (capa 2; AC-46.1, AC-46.2, AC-46.3, AC-46.4, AC-46.5, AC-46.9, AC-46.10). Depende de T-4.41 y T-4.51, que cambian los mismos guiones. Modelo: Sonnet `high`. Verificar: la noche en verde dos veces seguidas y en rojo con una mutación por criterio.
- **T-4.68 — Los visitantes** (capa 3; AC-46.6, AC-46.7, AC-46.8, AC-46.9, AC-46.10). Depende de T-4.67 y de P10. Modelo: Sonnet `high`. Verificar: el informe del primer visitante con su consumo; los otros cuatro, después del sí de Calvin.

## Lecturas aprobadas con la tarjeta B30

1. Las dos capas corren en la máquina de la sesión, no en staging.
2. La noche corre antes de cada versión, no en cada cambio.
3. Un hallazgo de un visitante no se vuelve tarea hasta que la maestra lo repite.
4. Si 16 navegadores no caben, se baja hasta diez, no menos.
