# Revisión cruzada de lo que lleva v0.3.0 (T-4.73)

**Qué es:** una revisión de cómo se tocan entre sí las tareas que entraron entre `v0.2.0` (`cf12d50`, 6 de diciembre) y `a4648ab` (25 de diciembre). Sólo lee y prueba: no cambia `app/`, `frontend/`, `migrations/` ni `tests/`. Cada tarea ya pasó su propia revisión; aquí se miran seis cruces.

**Lo que salió:** nada que impida la versión. Seis hallazgos: tres se atienden con la guía del despliegue y una tarea ya en curso, y tres son menores.

| Cruce | Resultado |
|---|---|
| 1. Las dos versiones a la vez | Hallazgo 1: con la red lenta, quien ya usó `v0.2.0` ve «Algo salió mal» en su primera visita. Hallazgo 5, menor: si lo que abre es el QR de un compañero, «No encontramos esta mesa» |
| 2. Migraciones con datos | Bien: 1 a 5 s según el tamaño. Hallazgo 2: las rondas que nadie sirvió siguen pendientes y vuelven a bajar a cada teléfono del personal cuando cambia la lista. Hallazgo 3: una mesa que `v0.2.0` dejó abierta amanece ocupada y hay que cerrarla a mano; el mesero puede. Hallazgo 6, menor: las métricas de esos días dicen que nadie atendió |
| 3. Volver a `v0.2.0` y regresar | Sin hallazgos; dos cosas que la guía no dice |
| 4. Candados | El protocolo se cumple. Hallazgo 4, menor: dos restaurantes con el logo del otro |
| 5. La baja de un restaurante | Sin hallazgos |
| 6. Permisos entre audiencias | Se revisó |

Las tareas que salen de aquí están al final, en «Tareas»: T-4.77, T-4.78 y T-4.79.

**Dónde se probó:** en una máquina de la nube con 4 núcleos y 15 GB, PostgreSQL 16.16 local y bases nuevas de prueba. Nada tocó staging ni producción (que llevan PostgreSQL 18). Los tiempos son de esa máquina.

**Los guiones** están en [`2026-12-25-revision-cruzada-v0.3.0/`](2026-12-25-revision-cruzada-v0.3.0/), con lo que imprimieron en `salidas/`. Se corren desde esa carpeta con PostgreSQL local y las variables que deja el hook de sesión:

```bash
export CRUCE_TRABAJO=/tmp/carta-t473     # dónde deja el árbol de v0.2.0, los builds y los registros
sh preparar.sh frontend                  # v0.2.0 con sus propias dependencias, y los dos builds
```

Cada guion crea su base (`carta_test_cruce_…`, o `carta_guion_…` los del navegador) y la deja. **Comprobado desde una copia limpia de la rama** (clon nuevo, con sus propias dependencias): todos salieron con 0 y dieron lo que se cuenta aquí, salvo `c4_candados.py`, que no se repitió porque corre la suite entera. Los del navegador se corren de uno en uno: con otros dos arrancando en el mismo instante, `lenta` no pudo crear su base una vez; sola salió bien.

## Cruce 1. Las dos versiones a la vez durante el despliegue

```bash
uv run python c1_servidor_viejo.py recorridos
uv run python c1_servidor_viejo.py trafico 3
node c1_navegador.mjs abierta     # y lenta, lentisima, llave, atras y panel
```

`c1_navegador.mjs abierta` se corrió validando el pago sin el total que se vio, el camino opcional de T-4.31: el guion leía un campo que no existe. Se corrigió al integrarlo y no se volvió a correr. No cambia lo que se cuenta aquí, que es lo que ve el comensal; el pago con su total lo valida `c2_despues.py`, y contesta 200.

### El servidor de `v0.2.0` sobre la base ya migrada

**No se rompe nada.** El servidor real de `v0.2.0` (su código, sus dependencias, dos workers) hizo todo lo que hace su aplicación, 49 pasos del panel y del comensal, antes de migrar; `scripts/predespliegue.py` subió la base de la `0004` a la `0020`; y el mismo proceso, con sus conexiones y sentencias ya preparadas, los repitió. Los 49 dieron el mismo estado y el mismo código de error (el cuerpo no se compara), y también con un proceso nuevo de `v0.2.0`. Sin trazas en su registro.

**Con gente pidiendo tampoco falló, en 3 de 3 vueltas:** 20 comensales en 10 mesas y el dueño editando el menú, cada uno con unas seis peticiones cada 3 o 4 segundos. La migración salió con 0 en 1.1 a 1.2 s, ninguna petición dio 5xx y la más lenta durante la migración tardó 0.34 s. Esto no contradice el punto 8 de `deploy/README.md` §3 (8 de 8 fallos con escrituras a propósito adversas): aquí la carga es la de una sala normal y la base es pequeña. Con más datos, el cruce 2.

### El teléfono con una versión y el servidor con la otra

| Situación | Qué ve la persona |
|---|---|
| Pestaña de `v0.2.0` abierta en la mesa cuando llega `v0.3.0` | Sigue: la línea se reconecta sola, agrega, confirma, sale la ronda y ve «En preparación» y «Servida» |
| La misma pestaña, cuando el personal cierra las cuentas | La pantalla no cambia. Si intenta agregar algo sale «La cuenta de la mesa ya se cerró: no se pueden pedir más platillos», y no se pierde nada |
| La misma pestaña, con la mesa ya limpia, al tocar «Abrir la mesa de nuevo» | «Algo salió mal. Fue de nuestro lado». «Reintentar» da lo mismo. Al recargar la página sale el menú de `v0.3.0` |
| **Quien ya usó `v0.2.0` y vuelve después del despliegue con la red lenta** (el HTML tarda más de 3 s) | **«Algo salió mal», sin menú.** Ver el hallazgo 1 |
| Lo mismo, pero lo que abre es el QR que le enseña un compañero | «No encontramos esta mesa». Ver el hallazgo 5 |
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
- **Qué hacer:** basta con una línea en la guía del despliegue y en lo que se le dice a los restaurantes: «si a alguien le sale *Algo salió mal* o *No encontramos esta mesa*, que cierre la pestaña y escanee otra vez». Es T-4.77.

### Hallazgo 5, menor. Ese mismo teléfono, con el QR de un compañero, ve «No encontramos esta mesa»

El QR de una llave es `/m/llave#<secreto>`. La página de `v0.2.0` no conoce esa dirección y toma «llave» por el código de una mesa. La de `v0.3.0` quita el secreto de la barra antes de pintar; la de `v0.2.0`, no.

| Un teléfono con el *service worker* de `v0.2.0` abre el QR de Ana | Qué ve | El secreto |
|---|---|---|
| Con la red rápida | «Te dieron entrada a una mesa» | Ya no está en la barra ni en el historial de la pestaña |
| Con el HTML a 4.5 s | «No encontramos esta mesa» | Sigue en la barra y en una entrada del historial de la pestaña |
| Cierra la pestaña y lo escanea otra vez 12 s después, igual de lento | «Te dieron entrada a una mesa» | Ya no está en la barra |

- **Cuánto vale ese secreto:** 2 minutos y una sola persona si lo dio un compañero; 3 minutos y los lugares de la mesa si lo dio el personal (`app/services/llaves.py`). Se queda en el teléfono de quien iba a entrar, y pasado ese tiempo no abre nada. El historial que se miró es el de la pestaña, no el del navegador entero.
- **Reproducido** con `c1_navegador.mjs llave`. Se arregla igual que el hallazgo 1, y por eso el texto de T-4.77 nombra los dos mensajes.

### Qué no se pudo comprobar

- Safari de iPhone de verdad: esto corrió en Chromium. El *service worker* de Safari tiene sus propias reglas para cambiar de versión.
- El cambio de contenedor de Railway. Aquí se simuló cortando las conexiones abiertas y mandando lo siguiente a la otra versión.

## Cruce 2. Las migraciones 0005 a 0020 con datos de `v0.2.0`

```bash
uv run python c2_migraciones.py tiempos      # unos 90 s
uv run python c2_migraciones.py datos
uv run python c2_migraciones.py trafico
uv run python c2_migraciones.py pendientes
uv run python c2_despues.py
```

La base la puso el servidor de `v0.2.0`: dos restaurantes con todo lo que hace su aplicación y uno apagado. La historia (mesas cerradas por el reloj, rondas sin atender y eventos) se añadió por SQL con las mismas formas. **Los tamaños son supuestos:** nadie ha contado los de producción.

### Cuánto tarda y qué bloquea

| Base | Peso | Sesiones, ítems, eventos | `predespliegue.py` completo, 3 veces | La transacción |
|---|---|---|---|---|
| como quedó | 10 MB | 3, 9, 18 | 1.1, 1.1, 1.2 s | 0.3 s |
| chica | 20 MB | 503, 4,359, 20,018 | 1.4, 1.3, 1.3 s | 0.4 s |
| mediana | 97 MB | 5,003, 43,509, 200,018 | 1.9, 1.7, 1.8 s | 0.9 s |
| grande | 402 MB | 20,003, 174,009, 1,000,018 | 4.8, 5.0, 5.0 s | 3.6 s |

Todo va en una transacción, así que cada tabla queda tomada desde la revisión que la toca hasta el final. En la base grande:

| Tabla | Candado | Desde | Tiempo |
|---|---|---|---|
| `permiso_rol`, `sesion_grupal` | ni leer ni escribir | `0005`, `0006` | 3.6 s |
| `comanda`, `solicitud_entrada` | ni leer ni escribir | `0009`, `0011` | 3.3 s |
| `restaurante`, `mesa`, `miembro_sesion` | ni leer ni escribir | `0012` | 3.2 s |
| `evento_analitica` | ni leer ni escribir | `0014` | 3.1 s |
| `personal_restaurante`, `operador_restaurante`, `usuario`, `platillo` | no escribir | `0007` a `0014` | 3.1 a 3.3 s |
| órdenes, ítems, reparto, movimientos, marcas, llamadas, categorías | no escribir | `0015` | 0.2 s |
| `ajuste_restaurante` | ni leer ni escribir | `0017` | 0.1 s |

**Lo que manda es la bitácora de eventos.** La `0014` reescribe `evento_analitica` para vaciar la huella de la IP: 2.9 s de los 3.6 con un millón de eventos. Lo demás casi no crece con los datos (0.3 s la `0006` con 20,000 sesiones). Con lo que tenga producción cabe de sobra en los 5 minutos por sentencia de `migrations/env.py`.

**Con 20 comensales y el dueño pidiendo sobre la base grande**, la migración entró a la primera, nadie recibió un error y lo más lento esperó lo que dura el bloqueo (`salidas/c2_trafico.txt`). Es una corrida: no quita el consejo de aprobar con los restaurantes cerrados.

### Los datos

Se compararon las 23 tablas de `v0.2.0`, columna por columna, antes y después. Cambian dos y es a propósito: `evento_analitica.ip_hash` queda vacía (T-4.28) y `permiso_rol` gana la fila del resumen del turno por rol y restaurante (`0005`). `ultima_accion_en` nace igual a `ultima_actividad_en`. El esquema que queda es idéntico al de una base nueva. El restaurante apagado sigue apagado y también recibe sus ajustes y permisos.

### Lo que la versión nueva encuentra al día siguiente

Los PIN de `v0.2.0` sirven. Los restaurantes quedan en la variante segura, sin ningún aparato autorizado, y su correo aparece por comprobar: hasta que el dueño haga las dos cosas nadie entra a `/staff` ni llega un aviso de comanda. Las tres son decisiones ya tomadas (Spec 004, ADR-019 y ADR-025 §7).

### Hallazgo 2. Las rondas que `v0.2.0` mandó siguen pendientes para siempre, sin que nadie las vea

`v0.2.0` manda la ronda, pero no tiene app del personal: toda comanda de producción está `abierta`. En `v0.3.0`, `GET /op/comandas` y su gemela del panel devuelven **todas** las pendientes del restaurante, también las de mesas ya cerradas («ninguna se pierde»). La pantalla sólo pinta las de la sesión viva (`frontend/src/personal/estado.ts`, `pendientesDe`), así que nadie puede verlas ni atenderlas.

**Cuándo bajan.** La lectura tiene su propio `ETag` y la pantalla lo manda (`frontend/src/personal/usePiso.ts`), así que un cambio que no toca la lista de pendientes ni la de llamadas responde 304 sin cuerpo. Bajan enteras, a cada teléfono del personal, en la primera carga y cada vez que esa lista cambia: sale una ronda, alguien atiende o sirve, llega una llamada.

| Rondas viejas sin atender | Primera carga | Marcar algo agotado | Atender o servir una |
|---|---|---|---|
| 2 | 2 KB | 304, sin cuerpo | 2 KB |
| 84 | 137 KB | 304, sin cuerpo | 137 KB |
| 209 | 343 KB | 304, sin cuerpo | 343 KB |
| 834 | 1,374 KB | 304, sin cuerpo | 1,374 KB |

Medido con `c2_migraciones.py pendientes`, que lee como la pantalla: la primera carga sin `If-None-Match` y las demás con él. Son bytes sin comprimir. Cuántas rondas quedan lo sortea el guion en cada corrida; cada una pesa unos 1.6 KB. También bajan enteras al llamar al mesero y al salir una ronda, y dan 304 al sentarse alguien y al agregar un platillo (`salidas/c2_pendientes.txt`).

- **No se arregla solo, y sigue creciendo:** en `v0.3.0`, liberar «con cargos» una mesa con una ronda sin servir también deja esa ronda `abierta` (reproducido en `c2_despues.py`: con las cuatro mesas cerradas quedan dos pendientes, la de la mesa que se liberó así y la de la que cerró el reloj de `v0.2.0`).
- **No se pierde ni se cobra nada mal.** Es peso y batería en los teléfonos del personal.
- Es T-4.78, en curso.

### Hallazgo 3. Una mesa que `v0.2.0` dejó abierta amanece ocupada, y hay que cerrarla a mano

`v0.2.0` cierra sola una mesa a las 3 h sin movimiento; `v0.3.0` ya no. Si se despliega antes de que ese reloj pase, la mesa del último grupo se queda abierta. Al día siguiente quien escanea ve el menú, y al tocar la mesa el teléfono del mesero ofrece «Cerrar primero» (más de 120 min sin acción; esto lo decide la pantalla, T-4.25, y aquí se habló directo con la API).

**El mesero puede cerrarla, por el camino de siempre** y con los permisos de fábrica. Con una ronda que nadie atendió (`c2_despues.py`, la mesa 4, con rol mesero):

| Qué toca | Qué contesta |
|---|---|
| «Liberar» | 409 `CARGOS_SIN_PAGAR` |
| Cerrar las cuentas | 200 |
| Validar el pago, uno por persona | 200 |
| «Mesa limpia» | 409 `MESA_CON_PENDIENTES`: «Falta servir la ronda 1» |
| Atender la ronda y servirla | 200 y 200 |
| «Mesa limpia» | 200, y la mesa no sale entre las liberadas sin cobrar |

Si sólo tenía un pedido a medias, «Liberar» le responde 200 a la primera. Lo que de fábrica sólo puede el dueño es el atajo: «Liberar» con consumo sin cobrar, y ésa sí queda en su lista de liberadas sin cobrar, aunque aquella noche se haya cobrado en papel.

**Esperar 3 h y 5 min desde el último movimiento ahorra ese trabajo a la mañana siguiente:** el reloj de `v0.2.0` ya cerró todas las mesas. `deploy/README.md` §3 punto 8 pide aprobar con los restaurantes cerrados, pero no dice cuánto esperar. Se comprueba antes de aprobar: `SELECT count(*) FROM sesion_grupal WHERE estado NOT IN ('cerrada', 'cancelada');` debe dar 0. Es T-4.77.

### Hallazgo 6, menor. Las métricas de los días de `v0.2.0` dicen que nadie atendió

G1 cuenta la comanda que pasó más de 10 minutos sin que nadie la atendiera (`metricas.consulta_g1`), y con `v0.2.0` nadie podía atender ninguna. En la base de prueba con 834 rondas viejas, G1 da 832 de 834; las otras dos son las que el guion atendió. El reporte semanal de los días de `v0.2.0` dice «3 de 3» en `c2_despues.py`.

- **Dónde se ve:** en `scripts/reporte_semanal.py` y en `GET /admin/restaurantes/{rid}/resumen` con un rango que toque días anteriores a `v0.3.0`. La tarjeta del panel pide el resumen sin rango y no trae G1.
- **Qué hacer:** una línea en la guía, dentro de T-4.77: «el primer reporte semanal empieza el día de `v0.3.0`; el de antes cuenta como sin atender todo lo que se pidió con `v0.2.0`».

### Qué no se pudo comprobar

- Los tiempos en Railway, con PostgreSQL 18 y su disco. La referencia que hay es la de staging, que ya pasó por estas migraciones con otra cantidad de datos.
- La base real de producción: aquí no se toca. Los tamaños de arriba son supuestos.

## Cruce 3. Volver a `v0.2.0` y regresar

```bash
uv run python c3_volver.py
```

`tests/integration/test_rollback_v020.py` ya recorre las mesas y las cuentas en 12 mesas con el código de la etiqueta, y `deploy/README.md` §4 dice qué se pierde. Aquí se probó **lo que ninguno de los dos nombra**, con tres servidores de verdad uno tras otro sobre la misma base: `v0.3.0`, `v0.2.0` y `v0.3.0`.

| Qué había o qué pasó en medio | Al volver a `v0.3.0` |
|---|---|
| Correo comprobado, horario, zona, tiempos de una mesa sin movimiento y variante cómoda; el dueño edita su teléfono con `v0.2.0` | Todo sigue como estaba, y el teléfono nuevo también |
| Una foto por borrar que `v0.2.0` vuelve a subir, y 40 días de espera | No se borra: la fila sale de la lista y el archivo se queda |
| Una foto que `v0.2.0` cambia por otra | Sus 3 archivos se quedan en R2 sin que nadie los espere. `scripts/fotos_sin_dueno.py` los cuenta |
| PIN cambiado y persona dada de baja con `v0.2.0` | La sesión de antes ya no vale en ninguno de los dos casos, y el PIN nuevo sirve |
| Una importación lista que `v0.3.0` dejó a medias | `v0.2.0` la confirma |
| Un restaurante que nace con `v0.2.0` | Tiene sus permisos y ajustes: su dueña ve el piso, su personal entra y da entrada |
| El único restaurante de una cuenta, dado de baja con `v0.3.0` | Con `v0.2.0` su dueño no lo ve y puede hacer el alta otra vez. Al volver reabre el suyo y se queda con los dos (`fonda-beto` y `fonda-beto-2`) |
| Quien estaba sentado, y quien entró sin llave durante el Rollback | Los dos siguen dentro (lo dice la guía) |
| Las visitas al menú durante el Rollback | No cuentan: quedan en `evento_analitica`, que `v0.3.0` ya no lee |

`predespliegue.py` de `v0.2.0` sobre la base en `0020` salió con 0 y no migró; sus purgas corrieron; cero trazas en los tres servidores.

**No encontré nada que se rompa.** Dos cosas que la guía no dice y conviene saber: durante un Rollback nadie vigila los respaldos ni las comandas sin atender (T-4.66 y G1 no existen en `v0.2.0`), y al regresar a `v0.3.0` puede repetirse el hallazgo 1 en los teléfonos que guardaron la página de `v0.2.0` esos días. Van en T-4.77.

### Qué no se pudo comprobar

- El botón Rollback de Railway y lo que hace con las variables: lo describe la guía y no se toca desde aquí.
- Volver con filas de las migraciones `0021` en adelante: no están en `a4648ab`.

## Cruce 4. Candados que toman tareas distintas sobre las mismas filas

```bash
uv run python c4_candados.py grabar    # la suite de integración anotando su SQL (unos 8 min)
uv run python c4_candados.py tabla     # ruta → candados en orden, y las parejas en orden contrario
uv run python c4_parejas.py 25 1       # y 25 2, 25 3: catorce parejas, por dos conexiones
uv run python c4_logo.py 5             # dos parejas con el momento fijado
uv run python c4_carga.py 60 3         # todo a la vez: segundos y semilla
sh c4_control.sh carga                 # y parejas: lo mismo con un candado que se sabe malo
```

### La tabla

Sale del SQL que mandó cada ruta al correr la suite de integración entera (4,730 pruebas en verde), no de leer el código: 98 rutas que bloquean filas y 270 órdenes distintos, con lo que bloquean las llaves foráneas y los disparadores. Está completa en [`salidas/c4_tabla.txt`](2026-12-25-revision-cruzada-v0.3.0/salidas/c4_tabla.txt). Entre las cinco filas del encargo se ve esto (`ks` llave foránea, `nku` `FOR NO KEY UPDATE`, `U` `FOR UPDATE`):

| Orden | Quién |
|---|---|
| `sesion_grupal` U o nku → `mesa` ks o nku → `restaurante` ks, o `restaurante` antes que `mesa` | Todo lo que cambia una mesa ocupada: pedir, confirmar, cuentas, cancelar, liberar, «Dar entrada», llamar |
| `mesa` U → `restaurante` ks, sin sesión | «Dar entrada» a una mesa que se ve libre, y sentarse en ella |
| `restaurante` nku → `ajuste_restaurante` nku → `foto_por_borrar` | `PATCH /admin/restaurantes/{rid}`; con la dirección, `restaurante` pasa a U |
| `restaurante` U → `baja_restaurante` → importaciones | Dar de baja y reabrir: el único `FOR UPDATE` completo a propósito (T-4.47) |
| `platillo` nku → `foto_por_borrar` → `restaurante` ks | Subir y quitar la foto de un platillo |

**El protocolo de `app/services/orden.py` se cumple:** la sesión va primero en todo lo que pasa en una mesa ocupada. 37 parejas de candados aparecen en orden contrario entre dos rutas, pero las dos toman antes una misma fila que choca (casi siempre la sesión), así que una espera a la otra. Sólo dos no la tienen, y son la misma: «Dar entrada» a una mesa que se ve libre (`mesa` → `llave_mesa`) contra usar o renovar una llave (`llave_mesa` → `mesa`). Por lectura no se cierran, porque «Dar entrada» relee la sesión antes de tocar la llave, y por prueba tampoco (las dos primeras filas de abajo).

### Cada pareja, con dos conexiones

25 veces cada una, con dos workers, una pausa al azar entre sentencias y la segunda petición saliendo hasta 60 ms después:

| Pareja | Tareas | Qué contestan | Abrazos |
|---|---|---|---|
| Sentarse con la llave × «Dar entrada» a la misma mesa libre | T-4.22 × T-4.23 | Gana una: 200 y 409 `SESION_NO_VIGENTE`, o llave nueva y 409 a la vieja | 0 |
| «Agregar a alguien» × «Dar entrada» de quien la vio libre | T-4.22 × T-4.23 | 201 y 409 `SESION_NO_VIGENTE` | 0 |
| Dos personas se cruzan de mesa | T-4.45 | 200 y 200 | 0 |
| Cambiarse a una mesa × «No había nadie» en ella | T-4.45 × T-4.23 | Libera siempre; quien se cambia entra (200) o recibe 409 | 0 |
| Editar al equipo × «Dar entrada» | T-1.6 × T-4.23 | 200 y 201 | 0 |
| Editar al equipo × cancelar un platillo | T-1.6 × T-3.11 | 200 y 200 | 0 |
| Ajustes (dirección y tiempos) × «Dar entrada» | T-4.55 × T-4.23 | 200 y 201 | 0 |
| Confirmar una importación × subir una foto | T-1.9 × T-4.44 | 200 y 200 | 0 |
| Reordenar platillos × subir una foto | T-1.3 × T-4.44 | 200 y 200 | 0 |
| Cancelar un platillo × atender su ronda | T-3.11 × T-4.19 | Gana una; la otra, 409 | 0 |
| Un comensal paga la cuenta de otra persona × el personal la pasa a alguien más | T-4.52 × T-3.11 | Gana una; la otra, 409 `CUENTA_YA_TOMADA` | 0 |
| «Agotado» × agregar ese platillo | T-3.13 × T-3.1 | 201 o 409 `PLATILLO_NO_DISPONIBLE` | 0 |
| Quitar el logo, con y sin cambio de dirección × quitar esa misma foto del platillo | T-4.44 × T-1.4 | 200 y 200 (`c4_logo.py`, con el momento fijado) | 0 |
| **Dos restaurantes con el logo copiado del otro cambian logo y dirección a la vez** | T-4.44 × T-1.1 | **Uno recibe 500** (`c4_logo.py`) | **5 de 5** |

### Todo a la vez

74 operaciones distintas de las tres audiencias sobre 4 mesas, 12 comensales, 4 aparatos y 4 pestañas del dueño, con los trabajos de fondo cada 2 s:

| Código | Peticiones | Abrazos | 5xx |
|---|---|---|---|
| `a4648ab`, tres corridas de 60 s | 7,271, 6,788 y 6,025 | 0, 0 y 0 | ninguno |
| Control: el mismo, con el candado de `restaurante` como estaba antes de T-4.49, 40 s | 4,253 | 8 | 8 de 500 |

Al final de cada corrida, el reparto de cada platillo suma 100 %, ninguna mesa tiene dos sesiones vivas y ningún número de comanda se repite. **El control importa:** la primera versión de esta carga daba 0 también con el candado malo, o sea que no probaba nada; hubo que añadir quién edita al equipo en turno y las pausas. En las parejas, el mismo control se abraza en «editar al equipo × cancelar un platillo» y el código real no.

### Hallazgo 4. Dos restaurantes con el logo del otro pueden estorbarse

El logo es una dirección que se copia y se pega, así que puede ser la foto de otro restaurante. Al quitarlo se anota ese archivo a nombre de su dueño, y la llave foránea pide la fila del otro `restaurante`. Si en la misma petición cambia la dirección (`slug`, que es única), la fila propia ya está tomada completa. Dos restaurantes cruzados que lo hacen en el mismo instante se esperan entre sí.

- **Reproducido 5 de 5** con una tercera conexión que los hace coincidir (`salidas/c4_logo.txt`). Uno guarda y el otro recibe 500; no queda nada a medias y repetir funciona.
- **Muy improbable:** el panel no deja cambiar la dirección en Ajustes, así que hoy sólo se llega por la API, y hace falta que coincidan en milisegundos. Sin cambio de dirección no pasa (0 de 5).
- Es T-4.79.

### Qué no se pudo comprobar

- La tabla compara tablas, no filas: dos rutas que toman filas distintas de la misma tabla en orden contrario no salen en ella. Por eso «dos personas se cruzan de mesa», «reordenar» y el hallazgo 4 se probaron aparte. Puede haber otra pareja así que no se me haya ocurrido.
- La tabla sólo conoce los caminos que recorre la suite.
- Dar de baja un restaurante no entra en la carga; sus carreras las prueban `test_bajas_carreras.py` y el cruce 5.

## Cruce 5. Dar de baja un restaurante con todo abierto

```bash
uv run python c5_baja.py        # todo lo que puede estar a medias, antes, durante y después de reabrir
uv run python c5_carreras.py    # lo que llega de fuera a mitad de la baja
```

`test_bajas.py` y `test_bajas_carreras.py` prueban la baja por piezas y dentro del proceso. Aquí se dio de baja uno de los dos restaurantes de la misma dueña, con dos workers y todo esto en marcha a la vez: la línea del personal y la del panel, una llave recién dada, un código de aparato por aprobar, un aparato aprobado sin recoger, un enlace «Usar este teléfono», una importación leyéndose y otra lista, una foto por borrar, una comanda sin servir de una mesa ya liberada y el pase de quien se acababa de ir. Al lado, su otro restaurante y uno de otro dueño, los dos con personal dentro, una mesa ocupada y sus líneas abiertas.

| Qué | Con la baja dada | Vuelto a abrir |
|---|---|---|
| Líneas del personal y del panel | `fin` con `restaurante_inactivo` a los 0.1 s, y se cierran | Las dos se vuelven a abrir (`hola`) |
| Líneas del personal y del comensal en los otros dos | Siguen: su latido llegó a los 24 s | Su piso y su comensal contestan igual |
| Menú público | 404; el worker que no dio la baja puede servirlo hasta 30 s más (medido: 29.8 s), como dice `bajas.py` | 200 |
| Escanear una mesa, platillo suelto | 404 | 200 |
| Personal: mesas, resumen, dar entrada, nombres para el PIN | 403 `APARATO_NO_AUTORIZADO` | 200, con la misma sesión y sin volver a autorizar |
| Código por aprobar y enlace de un solo uso | 410 | Sirven si no se les pasó su plazo |
| Aparato aprobado sin recoger | No se probó durante la baja | Se recoge |
| Panel: leer, precio, foto, QR, PIN, pedidos, pase de la línea | 404 | Todo contesta |
| Pase del comensal que ya se había ido | 410 | 410; se sienta sin problema en otro restaurante |
| Importaciones | La que se leía queda `fallido`; la lista se queda | La lista se confirma |
| Foto por borrar | Su fila no cambia | Tampoco, después de que pasan los trabajos de fondo |
| El restaurante de otro dueño | Igual que siempre, y ese dueño recibe 404 si intenta reabrir el ajeno | Igual |

A mitad de la baja: quien se sienta con una llave buena espera y recibe 410. Quien **se cambia desde otro restaurante** recibe el mismo 410 y conserva su mesa de antes, donde puede seguir pidiendo; si la baja no llega a confirmarse, el cambio se hace. Este último caso no lo tenía ninguna prueba.

**No encontré nada que se rompa.** Una comanda sin servir de una mesa ya liberada sobrevive a la baja y al volver a abrir el personal la sigue recibiendo sin verla: es el hallazgo 2.

### Qué no se pudo comprobar

- El correo de aviso y el de comprobación: sin `RESEND_API_KEY` la ruta contesta 503 `SIN_CORREO`. Los prueban con un doble `test_bajas.py` y `test_correo_comprobado.py`.
- La copia del menú en el borde de Cloudflare.

## Cruce 6. Permisos entre las tres audiencias

```bash
uv run python c6_permisos.py
```

`test_aislamiento.py` recorre cada ruta con la credencial **buena de otro restaurante**. Aquí se recorrió con las que no son de esa ruta, con dos restaurantes que tienen todas las credenciales que existen.

1. **La matriz.** Las 127 rutas de `/p`, `/op` y `/admin` × 13 credenciales: nadie, comensal, persona sin su aparato, aparato sin persona, quien espera su código, persona con otro aparato del mismo restaurante, persona con el aparato de otro, pase de la línea del panel, cada valor puesto en la cookie de los demás, el pase del comensal y el de la persona como token del dueño, el dueño en la carta y otro dueño. Fuera de las públicas y de la propia, **todas contestaron 401, 403, 404 o 410**, y ninguna tabla cambió (se comparó el contenido de todas menos las de analítica y la de códigos de aparato, y sin contadores de uso).
2. **La buena con las de las otras audiencias.** 33 lecturas contestan lo mismo solas que acompañadas de las credenciales que otro restaurante tiene en las otras dos audiencias.
3. **Combinaciones con nombre:**

| Caso | Qué contesta |
|---|---|
| Un gerente ve o cambia aparatos, pedidos, línea, baja, permiso del capitán o lo liberado sin pago | 404 en los siete; el restaurante sí lo lee |
| El pase de la línea de un restaurante en la línea de otro | 401 |
| El enlace de un solo uso con la dirección de otro restaurante | 410 |
| Mirarlo desde un teléfono que ya es de otro | 200, y el teléfono sigue siendo del suyo |
| Ocho teléfonos lo canjean a la vez | Uno entra y siete reciben 410 |
| El que ganó, sin PIN | 401 |
| Cambiar el PIN | La sesión abierta y una copia de ella dejan de valer; con el nuevo entra |
| Dar de baja el aparato y entrar con el PIN bueno | 403 |
| Un mismo navegador es capitán en un restaurante y comensal en otro | Cada audiencia ve lo suyo |
| La dueña deja de serlo | Panel 404 y la línea manda `fin` con el pase que ya tenía; el personal sigue |

En estas tres pruebas nada se abrió con lo que no le toca.

### Qué no se pudo comprobar

- Firebase de verdad: en esta máquina el token del dueño lo da el guion (`arranque.py`). Lo prueba `test_auth_admin.py` con llaves propias.
- El límite por minuto: aquí va apagado a propósito para poder recorrer la matriz.

## Tareas

El tamaño es un supuesto.

| Tarea | Qué y dónde | Tamaño | Cuándo |
|---|---|---|---|
| **T-4.77. La guía del día de v0.3.0 dice lo que falta** | `deploy/README.md` §3 y §4. (1) Antes de aprobar, esperar 3 h y 5 min desde el último movimiento y comprobar que ninguna mesa queda viva con la consulta del hallazgo 3: ahorra cerrarlas a mano a la mañana siguiente. (2) Qué decir a los restaurantes: si a alguien le sale «Algo salió mal» o «No encontramos esta mesa», que cierre la pestaña y escanee otra vez; vale también al volver a avanzar después de un Rollback. (3) Durante un Rollback a `v0.2.0` nadie vigila los respaldos ni las comandas sin atender: mirar los respaldos a mano. (4) El primer reporte semanal empieza el día de `v0.3.0` | Chica, sólo documentos | **Antes** |
| **T-4.78. Las comandas de mesas ya cerradas dejan de viajar a cada teléfono** | `app/services/comanda.py` (la lectura de pendientes de `GET /op/comandas` y su gemela del panel) y la regla de qué le pasa a una ronda sin servir cuando se libera la mesa (`app/services/ciclo.py`, regla dura 8: hay que decidir su estado terminal). Las que ya existen necesitan el mismo trato | Chica o mediana, de servidor y con una decisión de producto | En curso |
| **T-4.79. Cambiar logo y dirección no se cruza con otro restaurante** | `app/services/operadores.py`, `actualizar_restaurante`: si el logo que se deja es de otro restaurante, tomar las dos filas de `restaurante` por id antes de escribir | Chica, de servidor | **Después** |

## Sospechas sin comprobar

| Sospecha | Qué haría falta para salir de dudas |
|---|---|
| En Safari de iPhone el hallazgo 1 puede durar más o menos que en Chromium, porque su *service worker* cambia de versión con otras reglas | Un iPhone que haya abierto una carta con `v0.2.0`, con la red limitada, el día del ensayo |
| Los tiempos de la migración en Railway, con PostgreSQL 18 y su disco, pueden ser otros | El registro del despliegue de staging, o contar las filas de `evento_analitica` y `sesion_grupal` de producción y compararlas con la tabla del cruce 2 |
| Una foto cambiada durante un Rollback deja archivos en R2 que nadie borra. Que quedan está reproducido; cuánto suman, no | `scripts/fotos_sin_dueno.py` después de volver a avanzar |

