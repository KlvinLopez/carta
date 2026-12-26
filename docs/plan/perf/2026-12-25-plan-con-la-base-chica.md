# Leer una mesa con la base casi vacía (T-4.93)

Escrito por `2026-12-25-plan-con-la-base-chica.py` con lo medido en `2026-12-25-plan-con-la-base-chica.json`, sobre PostgreSQL 16.16 en la máquina de la sesión de nube (4 núcleos). **No es Railway**, y producción corre PostgreSQL 18: sirve para comparar el antes y el después, no como latencia de producción.

**Qué pasaba.** `columna.not_in(ESTADOS)` mandaba cada estado como un parámetro. Una conexión que repite la sentencia puede pasar, desde la sexta vez, al plan genérico, que se hace sin saber qué valores son. Si la columna tiene uno o dos valores distintos, PostgreSQL calcula que `NOT IN` no deja pasar a nadie y elige cruzar tablas enteras. Y sin los valores no puede usar un índice parcial que los nombra. Escritos en el SQL (`app/services/listas_fijas.py`) no pasa ninguna de las dos.

## De punta a punta

uvicorn con dos workers y 8 lecturas a la vez, cada una de otra persona; 2,000 por ruta y ronda, 3 rondas de cada código, alternadas. **Sin forzar ningún plan.** La memoria de estados y la del piso van sin vida para que cada lectura llegue a la base; en producción esa memoria evita parte de ellas (cuántas, no se midió). Cada celda es la mediana de las rondas (y entre cuáles quedaron). La última columna es de la consulta de las dudas: cuántas ejecuciones usaron el plan genérico, de las que se pudieron contar al apagar.

| Comensales en la base | Ruta | Código | Mediana | p95 | Plan genérico |
|---|---|---|---|---|---|
| 300, un estado | `GET /p/sesion` | antes | 326 ms (325–332) | 444 ms (428–446) | 5,765 de 6,000 |
| 300, un estado | `GET /p/sesion` | hoy | 38 ms (35–42) | 62 ms (56–72) | 5,760 de 6,000 |
| 300, un estado | `GET /op/mesas` | antes | 327 ms (320–338) | 449 ms (446–469) | 5,780 de 6,000 |
| 300, un estado | `GET /op/mesas` | hoy | 49 ms (48–50) | 82 ms (79–84) | 5,770 de 6,000 |
| 30,000, con historial | `GET /p/sesion` | antes | 38 ms (37–38) | 61 ms (60–61) | 5,785 de 6,000 |
| 30,000, con historial | `GET /p/sesion` | hoy | 37 ms (36–37) | 58 ms (55–59) | 5,775 de 6,000 |
| 30,000, con historial | `GET /op/mesas` | antes | 55 ms (55–57) | 90 ms (89–98) | 5,550 de 6,000 |
| 30,000, con historial | `GET /op/mesas` | hoy | 54 ms (53–56) | 88 ms (88–90) | 5,570 de 6,000 |

**Baja:** `GET /op/mesas` con 300, un estado y `GET /p/sesion` con 300, un estado. **No se demuestra mejora:** `GET /op/mesas` con 30,000, con historial y `GET /p/sesion` con 30,000, con historial; lo que cambia es menos de lo que difieren dos rondas del mismo código, hasta 1.2 veces (los robots, la API y la base comparten la máquina). El worker más cargado contestó entre 50 y 52 % de su ronda.

## Las dudas de la mesa (`sesion.dudas_pendientes`), por tamaño

`PREPARE` y `EXPLAIN (ANALYZE) EXECUTE`, mediana de 5 vueltas: milisegundos de ejecución y filas leídas con el plan genérico forzado, antes → hoy. `duda_mesa` está vacía.

| Comensales en la base | Un estado | Dos estados | Con historial |
|---|---|---|---|
| 50 | 1.76 ms · 2,652 → 0.03 ms · 2 | 2.17 ms · 2,652 → 0.03 ms · 2 | 0.03 ms · 4 → 0.03 ms · 4 |
| 100 | 7.12 ms · 10,506 → 0.04 ms · 2 | 7.51 ms · 10,506 → 0.03 ms · 2 | 0.03 ms · 6 → 0.06 ms · 6 |
| 200 | 29.81 ms · 40,602 → 0.04 ms · 2 | 27.03 ms · 40,602 → 0.05 ms · 2 | 0.03 ms · 4 → 0.03 ms · 4 |
| 300 | 59.70 ms · 90,300 → 0.03 ms · 0 | 61.32 ms · 90,300 → 0.02 ms · 0 | 0.02 ms · 0 → 0.02 ms · 0 |
| 400 | 112.28 ms · 162,006 → 0.01 ms · 0 | 111.99 ms · 162,006 → 0.04 ms · 0 | 0.03 ms · 0 → 0.03 ms · 0 |
| 500 | 0.45 ms · 501 → 0.03 ms · 0 | 0.52 ms · 501 → 0.02 ms · 0 | 0.02 ms · 0 → 0.02 ms · 0 |
| 600 | 0.56 ms · 600 → 0.02 ms · 0 | 0.58 ms · 600 → 0.02 ms · 0 | 0.03 ms · 0 → 0.03 ms · 0 |
| 700 | 0.78 ms · 702 → 0.02 ms · 0 | 0.70 ms · 702 → 0.02 ms · 0 | 0.02 ms · 0 → 0.02 ms · 0 |
| 800 | 0.03 ms · 0 → 0.04 ms · 0 | 0.02 ms · 0 → 0.02 ms · 0 | 0.02 ms · 0 → 0.04 ms · 0 |
| 900 | 0.02 ms · 0 → 0.03 ms · 0 | 0.02 ms · 0 → 0.03 ms · 0 | 0.03 ms · 0 → 0.03 ms · 0 |
| 1,000 | 0.03 ms · 0 → 0.02 ms · 0 | 0.02 ms · 0 → 0.02 ms · 0 | 0.02 ms · 0 → 0.03 ms · 0 |
| 3,000 | 0.05 ms · 0 → 0.03 ms · 0 | 0.02 ms · 0 → 0.03 ms · 0 | 0.02 ms · 0 → 0.02 ms · 0 |
| 30,000 | 0.02 ms · 0 → 0.02 ms · 0 | 0.02 ms · 0 → 0.02 ms · 0 | 0.02 ms · 0 → 0.02 ms · 0 |

**Dónde deja de pasar:** con 400 comensales todavía cruza a todos con todos y con 500 ya no; hasta 700 sigue leyendo la tabla entera una vez. Sin forzar nada, PostgreSQL elige ese mismo plan por sí solo: lo peor, planear más ejecutar, es 111.17 ms con 400, dos estados, y hoy 0.03 ms. Con historial (los seis estados en la tabla) no pasa en ningún tamaño medido.

## Las demás que cambian

Se recorrieron las 45 consultas con listas fijas que mandan las funciones de la mesa, en 5 tamaños y tres mezclas. Cambia la que, en alguna base y con el plan genérico, tarda 1 ms de más, o pierde un índice parcial y lee 10 filas de más. Se enseña la base con más diferencia de filas.

| Consulta | Base | Antes (forzado) | Hoy (forzado) | Sin forzar: antes → hoy | Índice que vuelve a usar |
|---|---|---|---|---|---|
| `comanda._llaves_en_curso` · `llave_mesa.dada_por NOT IN` | 30,000, con historial | 1.88 ms · 10,000 | 0.02 ms · 10 | 0.07 ms → 0.03 ms | `uq_llave_mesa_del_personal` |
| `comanda._telefonos_en_la_mesa` · `sesion_grupal.estado IN` | 3,000, con historial | 0.07 ms · 50 | 0.01 ms · 18 | 0.11 ms → 0.03 ms | `uq_sesion_viva_por_mesa` |
| `comanda._telefonos_en_la_mesa` · `miembro_sesion.estado NOT IN`, `sesion_grupal.estado IN` | 30,000, con historial | 1.86 ms · 10,150 | 0.13 ms · 168 | 0.38 ms → 0.16 ms | `uq_sesion_viva_por_mesa` |
| `comanda.comandas_pendientes` · `comanda.estado IN`, `sesion_grupal.estado IN` | 3,000, con historial | 0.17 ms · 1,018 | 0.08 ms · 28 | 0.25 ms → 0.05 ms | `idx_comanda_abierta` |
| `entrada._id_sesion_viva` · `sesion_grupal.estado IN` | 30,000, con historial | 0.23 ms · 500 | 0.01 ms · 1 | 0.06 ms → 0.01 ms | `uq_sesion_viva_por_mesa` |
| `llaves.dar_del_personal` · `sesion_grupal.estado IN` | 30,000, con historial | 0.22 ms · 500 | 0.02 ms · 1 | 0.06 ms → 0.01 ms | `uq_sesion_viva_por_mesa` |
| `llaves.dar_del_personal` · `sesion_grupal.estado IN` | 30,000, con historial | 0.20 ms · 500 | 0.01 ms · 0 | 0.05 ms → 0.01 ms | `uq_sesion_viva_por_mesa` |
| `llaves.dar_del_personal` · `llave_mesa.dada_por NOT IN` | 30,000, con historial | 0.88 ms · 1,000 | 0.20 ms · 1 | 0.25 ms → 0.17 ms | `uq_llave_mesa_del_personal` |
| `sesion.cerrar_huerfanas` · `sesion_grupal.estado IN` | 30,000, con historial | 4.16 ms · 10,023 | 0.05 ms · 40 | 0.21 ms → 0.06 ms | `uq_sesion_viva_por_mesa` |

**Aquí se gana poco.** Sin forzar, PostgreSQL casi siempre se da cuenta de que el genérico sale caro y vuelve a planear en cada llamada: lo que se quita es ese trabajo. La mayor diferencia es de 1.33 ms (`sesion.cerrar_huerfanas`, 30,000, dos estados). `sesion.cerrar_huerfanas` corre cada cinco minutos, no en cada lectura. Lo que de verdad pesaba era la consulta de las dudas.

## Las que se quedan como parámetro

Milisegundos y filas con el plan genérico forzado, como van y escritas en el SQL, en la base con más diferencia. La regla (`tests/unit/test_listas_fijas.py`) falla si entra otra sin su motivo.

| Función | Condición | Como va | Escrita | Base | Por qué se queda |
|---|---|---|---|---|---|
| `sesion.unirse` | `SesionGrupal.estado IN` | 0.12 ms · 172 | 0.06 ms · 172 | 1,000, dos estados | busca por un id: lee las mismas filas de las dos formas |
| `sesion._ordenes_vivas` | `OrdenPersonal.estado IN` | 0.11 ms · 300 | 0.03 ms · 300 | 300, un estado | lee lo de una sola mesa, por su sesión: unas cuantas filas de las dos formas |
| `ciclo._bloquear_viva` | `SesionGrupal.estado IN` | 0.07 ms · 38 | 0.03 ms · 38 | 50, con historial | busca por un id: lee las mismas filas de las dos formas |
| `ciclo.cuentas_en_la_mesa` | `OrdenPersonal.estado IN` | 0.27 ms · 608 | 0.08 ms · 11 | 300, dos estados | con la base chica lee entera una tabla de cientos de filas; no llega a 1 ms y se quita sola |
| `ciclo.cerrar_cuentas_de_la_mesa` | `MiembroSesion.estado IN` | 0.05 ms · 3 | 0.01 ms · 3 | 3,000, con historial | lee lo de una sola mesa, por su sesión: unas cuantas filas de las dos formas |
| `ciclo._cuentas` | `MiembroSesion.estado !=` | 0.04 ms · 3 | 0.01 ms · 3 | 1,000, un estado | lee lo de una sola mesa, por su sesión: unas cuantas filas de las dos formas |
| `ciclo._cuentas` | `OrdenPersonal.estado IN` | 0.08 ms · 6 | 0.03 ms · 3 | 300, dos estados | lee lo de una sola mesa, por su sesión: unas cuantas filas de las dos formas |
| `ciclo.mi_cuenta` | `SesionGrupal.estado IN` | 0.08 ms · 23 | 0.02 ms · 23 | 1,000, con historial | busca por un id: lee las mismas filas de las dos formas |
| `comanda._sql_duenos` | `OperadorRestaurante.rol IN` | 0.01 ms · 5 | 0.01 ms · 5 | 300, dos estados | los dueños de un restaurante: unas cuantas filas, y `ROLES_DUENO` se lee en cada llamada |
| `comanda.comandas_pendientes` | `Comanda.estado IN` | 0.53 ms · 5,000 | 0.45 ms · 5,000 | 30,000, con historial | el estado llega en la petición (`?estado=`): nunca se escribe en el SQL |
| `comanda.comandas_pendientes` | `SesionGrupal.estado IN` | 0.19 ms · 702 | 0.05 ms · 204 | 3,000, dos estados | las llamadas sin atender: su índice parcial no nombra estados; con la base chica lee de más y no llega a 1 ms |
| `comanda.detalle_de_mesa` | `MiembroSesion.estado !=` | 0.04 ms · 3 | 0.01 ms · 3 | 3,000, un estado | lee lo de una sola mesa, por su sesión: unas cuantas filas de las dos formas |
| `orden.bloquear_para_pedir` | `SesionGrupal.estado IN` | 0.11 ms · 22 | 0.04 ms · 22 | 30,000, con historial | busca por un id: lee las mismas filas de las dos formas |
| `orden.orden_viva` | `OrdenPersonal.estado IN` | 0.04 ms · 2 | 0.01 ms · 1 | 300, con historial | deja `uq_orden_viva_por_miembro`, pero lee las órdenes de una persona: una fila más |
| `orden.mi_orden` | `OrdenPersonal.estado IN` | 0.03 ms · 2 | 0.01 ms · 1 | 1,000, con historial | deja `uq_orden_viva_por_miembro`, pero lee las órdenes de una persona: una fila más |
| `orden._ordenes_vivas_bloqueadas` | `OrdenPersonal.estado IN` | 0.12 ms · 300 | 0.04 ms · 300 | 300, dos estados | lee lo de una sola mesa, por su sesión: unas cuantas filas de las dos formas |
| `orden.consumo_por_miembro` | `OrdenPersonal.estado IN` | 0.09 ms · 15 | 0.04 ms · 15 | 3,000, un estado | lee lo de una sola mesa, por su sesión: unas cuantas filas de las dos formas |
| `entrada._bloquear_viva` | `SesionGrupal.estado IN` | 0.12 ms · 202 | 0.05 ms · 202 | 300, un estado | busca por un id: lee las mismas filas de las dos formas |
| `entrada._sin_lugar_para_otro` | `MiembroSesion.estado NOT IN` | 0.06 ms · 3 | 0.01 ms · 3 | 3,000, dos estados | lee lo de una sola mesa, por su sesión: unas cuantas filas de las dos formas |
| `entrada._es_comensal_de` | `MiembroSesion.estado NOT IN` | 0.07 ms · 101 | 0.03 ms · 101 | 300, dos estados | deja `uq_sesion_viva_por_mesa`, pero entra por el id: lee las mismas filas |
| `entrada._es_comensal_de` | `SesionGrupal.estado IN` | 0.07 ms · 101 | 0.03 ms · 101 | 300, dos estados | deja `uq_sesion_viva_por_mesa`, pero entra por el id: lee las mismas filas |
| `entrada._en_otra_mesa` | `SesionGrupal.estado IN` | 0.12 ms · 211 | 0.09 ms · 211 | 300, un estado | busca por un id: lee las mismas filas de las dos formas |
| `entrada._en_otra_mesa` | `MiembroSesion.estado NOT IN` | 0.12 ms · 211 | 0.09 ms · 211 | 300, un estado | busca por un id: lee las mismas filas de las dos formas |
| `entrada._miembro_en_lugar` | `MiembroSesion.estado NOT IN` | 0.03 ms · 1 | 0.01 ms · 1 | 300, un estado | busca por un id: lee las mismas filas de las dos formas |
| `entrada._ventana_abierta` | `Comanda.estado IN` | 0.02 ms · 0 | 0.01 ms · 0 | 3,000, un estado | lee lo de una sola mesa, por su sesión: unas cuantas filas de las dos formas |
| `entrada._la_misma_entrada` | `SesionGrupal.estado IN` | 0.03 ms · 100 | 0.01 ms · 100 | 300, dos estados | deja `uq_sesion_viva_por_mesa`, pero entra por el id: lee las mismas filas |
| `entrada._la_misma_entrada` | `MiembroSesion.estado NOT IN` | 0.02 ms · 1 | 0.01 ms · 1 | 3,000, un estado | busca por un id: lee las mismas filas de las dos formas |
| `entrada._de_esta_mesa` | `SesionGrupal.estado IN` | 0.02 ms · 1 | 0.01 ms · 1 | 3,000, con historial | deja `uq_sesion_viva_por_mesa`, pero entra por el id: lee las mismas filas |
| `entrada.autor_activo` | `OperadorRestaurante.rol IN` | 0.02 ms · 1 | 0.01 ms · 1 | 30,000, dos estados | los dueños de un restaurante: unas cuantas filas, y `ROLES_DUENO` se lee en cada llamada |
| `llaves.dar_del_personal` | `SesionGrupal.estado IN` | 0.03 ms · 100 | 0.01 ms · 100 | 300, con historial | busca por un id: lee las mismas filas de las dos formas |
| `llaves.dador_vigente` | `OperadorRestaurante.rol IN` | 0.01 ms · 5 | 0.01 ms · 5 | 300, dos estados | los dueños de un restaurante: unas cuantas filas, y `ROLES_DUENO` se lee en cada llamada |
| `llaves.dador_vigente` | `MiembroSesion.estado IN` | 0.04 ms · 51 | 0.01 ms · 51 | 50, un estado | busca por un id: lee las mismas filas de las dos formas |
| `llamadas._bloquear` | `SesionGrupal.estado IN` | 0.13 ms · 202 | 0.07 ms · 202 | 300, un estado | busca por un id: lee las mismas filas de las dos formas |
| `estado_mesa._estados_en_la_mesa` | `MiembroSesion.estado !=` | 0.03 ms · 3 | 0.01 ms · 3 | 300, un estado | lee lo de una sola mesa, por su sesión: unas cuantas filas de las dos formas |

## Qué no cambió

- Las 124 sentencias distintas que mandan esas funciones, con sus candados, son las mismas antes y después salvo por cómo van las listas: el generador compara los dos conjuntos y no escribe este informe si alguna difiere. Hoy hay 15 listas escritas en el SQL.
- Lo que contesta cada consulta cambiada lo fija `tests/integration/test_dudas_y_listas_fijas.py`, con todos los estados y otro restaurante al lado.
- Una lista de ids sigue siendo un parámetro, y también `?estado=` de las comandas, que llega en la petición.
