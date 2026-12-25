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
| órdenes, ítems, reparto, marcas, llamadas, categorías | no escribir | `0015` | 0.2 s |

**Lo que manda es la bitácora de eventos.** La `0014` reescribe `evento_analitica` para vaciar la huella de la IP: 2.9 s de los 3.6 con un millón de eventos. Lo demás casi no crece con los datos (0.3 s la `0006` con 20,000 sesiones). Con lo que tenga producción cabe de sobra en los 5 minutos por sentencia de `migrations/env.py`.

**Con 20 comensales y el dueño pidiendo sobre la base grande**, la migración entró a la primera, nadie recibió un error y lo más lento esperó lo que dura el bloqueo (`salidas/c2_trafico.txt`). Es una corrida: no quita el consejo de aprobar con los restaurantes cerrados.

### Los datos

Se compararon las 23 tablas de `v0.2.0`, columna por columna, antes y después. Cambian dos y es a propósito: `evento_analitica.ip_hash` queda vacía (T-4.28) y `permiso_rol` gana la fila del resumen del turno por rol y restaurante (`0005`). `ultima_accion_en` nace igual a `ultima_actividad_en`. El esquema que queda es idéntico al de una base nueva. El restaurante apagado sigue apagado y también recibe sus ajustes y permisos.

### Lo que la versión nueva encuentra al día siguiente

Los PIN de `v0.2.0` sirven. Los restaurantes quedan en la variante segura, sin ningún aparato autorizado, y su correo aparece por comprobar: hasta que el dueño haga las dos cosas nadie entra a `/staff` ni llega un aviso de comanda. Las tres son decisiones ya tomadas (Spec 004, ADR-019 y ADR-025 §7).

### Hallazgo 2. Las rondas que `v0.2.0` mandó siguen pendientes para siempre, sin que nadie las vea

`v0.2.0` manda la ronda, pero no tiene app del personal: toda comanda de producción está `abierta`. En `v0.3.0`, `GET /op/comandas` y su gemela del panel devuelven **todas** las pendientes del restaurante, también las de mesas ya cerradas («ninguna se pierde»). La pantalla sólo pinta las de la sesión viva (`frontend/src/personal/estado.ts`, `pendientesDe`), así que nadie puede verlas ni atenderlas, y viajan enteras a cada teléfono en cada cambio del piso.

| Rondas viejas sin atender | Lo que baja cada lectura (sin comprimir) | Tiempo de `mesas` y `comandas` tras un cambio |
|---|---|---|
| 2 | 2 KB | 26 y 9 ms |
| 102 | 166 KB | 40 y 25 ms |
| 252 | 414 KB | 45 y 41 ms |
| 1,002 | 1,651 KB | 284 y 132 ms |

- **No se arregla solo, y sigue creciendo:** en `v0.3.0`, liberar «con cargos» una mesa con una ronda sin servir también deja esa ronda `abierta` (reproducido en `c2_despues.py`: con las tres mesas cerradas quedaban dos pendientes).
- **No se pierde ni se cobra nada mal.** Es peso y batería en los teléfonos del personal.
- **Dato por conseguir, antes de aprobar `v0.3.0`:** cuántas hay por restaurante en producción: `SELECT restaurante_id, count(*) FROM comanda WHERE estado = 'abierta' GROUP BY 1;`. Tarea propuesta B.

### Hallazgo 3. Una mesa que `v0.2.0` dejó abierta amanece ocupada, y el mesero no puede liberarla

`v0.2.0` cierra sola una mesa a las 3 h sin movimiento; `v0.3.0` ya no. Si se despliega antes de que ese reloj pase, la mesa del último grupo se queda abierta. Al día siguiente:

- quien escanea ve el menú, y al tocar la mesa el teléfono del mesero ofrece «Cerrar primero» (más de 120 min sin acción; esto lo decide la pantalla, T-4.25, y aquí se habló directo con la API);
- si hubo consumo, «Liberar» le responde «La mesa tiene consumo sin pagar; sólo quien tiene permiso la libera así». Sólo la dueña puede, y queda en su lista de mesas liberadas sin cobrar, aunque aquella noche se haya cobrado en papel.

`deploy/README.md` §3 punto 8 pide aprobar con los restaurantes cerrados, pero no dice cuánto esperar. **Basta con esperar 3 h y 5 min desde el último movimiento:** ninguna mesa llega viva. Se puede comprobar antes de aprobar: `SELECT count(*) FROM sesion_grupal WHERE estado <> 'cerrada';` debe dar 0. Tarea propuesta A.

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

**No encontré nada que se rompa.** Dos cosas que la guía no dice y conviene saber: durante un Rollback nadie vigila los respaldos ni las comandas sin atender (T-4.66 y G1 no existen en `v0.2.0`), y al regresar a `v0.3.0` puede repetirse el hallazgo 1 en los teléfonos que guardaron la página de `v0.2.0` esos días. Van en la tarea propuesta A.

### Qué no se pudo comprobar

- El botón Rollback de Railway y lo que hace con las variables: lo describe la guía y no se toca desde aquí.
- Volver con filas de las migraciones `0021` en adelante: no están en `a4648ab`.

## Cruce 5. Dar de baja un restaurante con todo abierto

```bash
uv run python c5_baja.py        # todo lo que puede estar a medias, antes, durante y después de reabrir
uv run python c5_carreras.py    # lo que llega de fuera a mitad de la baja
```

`test_bajas.py` y `test_bajas_carreras.py` prueban la baja por piezas y dentro del proceso. Aquí se dio de baja uno de los dos restaurantes de la misma dueña, con dos workers y todo esto en marcha a la vez: la línea del personal y la del panel, una llave recién dada, un código de aparato por aprobar, un aparato aprobado sin recoger, un enlace «Usar este teléfono», una importación leyéndose y otra lista, una foto por borrar, una comanda sin servir de una mesa ya liberada y el pase de quien se acababa de ir. Al lado, su otro restaurante y uno de otro dueño, con gente adentro.

| Qué | Con la baja dada | Vuelto a abrir |
|---|---|---|
| Líneas del personal y del panel | `fin` con `restaurante_inactivo` a los 0.1 s, y se cierran | Se vuelven a abrir |
| Líneas del otro restaurante | Siguen: su latido llegó a los 24 s | Siguen |
| Menú público | 404; el worker que no dio la baja puede servirlo hasta 30 s más (medido: 29.6 s), como dice `bajas.py` | 200 |
| Escanear una mesa, platillo suelto | 404 | 200 |
| Personal: mesas, resumen, dar entrada, nombres para el PIN | 403 `APARATO_NO_AUTORIZADO` | 200, con la misma sesión y sin volver a autorizar |
| Código por aprobar y enlace de un solo uso | 410 | Sirven si no se les pasó su plazo |
| Aparato aprobado sin recoger | No se probó durante la baja | Se recoge |
| Panel: leer, precio, foto, QR, PIN, pedidos, pase de la línea | 404 | Todo contesta |
| Pase del comensal que ya se había ido | 410 | 410; se sienta sin problema en otro restaurante |
| Importaciones | La que se leía queda `fallido`; la lista se queda | La lista se confirma |
| Foto por borrar | Su fila no cambia | Igual |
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
2. **La buena con todas las ajenas encima.** 33 lecturas contestan lo mismo con y sin las cookies de otras personas en la misma petición.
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

**No encontré nada que se abra con lo que no le toca.**

### Qué no se pudo comprobar

- Firebase de verdad: en esta máquina el token del dueño lo da el guion (`arranque.py`). Lo prueba `test_auth_admin.py` con llaves propias.
- El límite por minuto: aquí va apagado a propósito para poder recorrer la matriz.

