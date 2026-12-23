# ADR-024 — Un restaurante se da de baja en dos tiempos: se apaga en el acto y se borra después de una espera

**Estado:** propuesta · **Fecha:** 2026-12-23 · **Enmienda, si se acepta:** la regla dura 9 de `CLAUDE.md`; [03 §5](../../plan/03_Datos_v1.md) (INV-3 e INV-4), §5.1 y §7 · **No cambia:** [ADR-017](ADR-017-el-personal-lleva-el-ciclo.md), [ADR-019](ADR-019-aparatos-del-personal.md), [ADR-020](ADR-020-historial-del-plan-gratuito.md) ni [ADR-022](ADR-022-analitica-por-visita.md) · **Especificación:** [`docs/specs/006-baja-de-un-restaurante/spec.md`](../../specs/006-baja-de-un-restaurante/spec.md) (US-44) · **Decisiones:** E2 del registro; por decidir, E3, E4 y E5

Este documento no es asesoría legal. Las mediciones están en la spec, §10.

## Contexto

Calvin pidió el 12 de noviembre de 2026 que el dueño pueda dar de baja su restaurante con un botón, borrar sus datos y borrar su cuenta; lo gratuito de inmediato, lo de paga con hasta 30 días para arrepentirse, y todo antes del piloto (04 §11). La v1 no tiene planes ni cobros.

Eso choca con la regla dura 9, «sin borrado físico de entidades con historial». La regla existe para que un descuido no destruya historia. Desde T-4.38 la hace cumplir la base: 16 tablas rechazan un `DELETE` salvo que la transacción abra una puerta, `SET LOCAL carta.borrado_fisico = 'si'`. Su propia documentación prevé que la baja de un restaurante sea una de las que la abran.

**Los documentos prometen hoy cosas distintas:**

| Documento | Qué dice hoy | Qué diría |
|---|---|---|
| `CLAUDE.md`, regla dura 9 | «Sin borrado físico de entidades con historial» | Lo mismo, con dos excepciones por nombre: la baja que pide el propietario y la purga de 24 meses |
| 03 §7 | «`restaurante` nunca se borra físicamente: la baja es `activo = false` más una exportación» | Se apaga con `activo = false` y se borra al terminar la espera |
| 03 §5, INV-3 | Un ítem confirmado no se borra | Lo mismo, salvo dentro de la puerta |
| [08 §6.5](../08_Security_Compliance.md) | «15 días de aviso; sus datos se exportan y se eliminan en 30 días» | Sin aviso previo: los días de espera en la base y hasta 30 más en los respaldos |
| [Acuerdo](../../piloto/acuerdo.md) 7.1 a 7.3 y hueco P9; [términos](../../legal/terminos.md) A9 | No prometen borrado ni exportación; la salida es a mano | El plazo que resulte de E3 y E4, cuando el código exista |
| [Aviso](../../legal/aviso-de-privacidad.md) §4 y su hueco | «La baja es lógica» para el personal y los operadores | Se borran con su restaurante |
| [Inventario](../../legal/inventario-de-datos.md) §1.10 y §4.3 | «No existe baja con borrado»; el correo del operador no llega al servidor | Existe; ese correo se guarda mientras dura la baja y se vacía al terminar |

**Lo que dice la ley** ([LFPDPPP](https://www.diputados.gob.mx/LeyesBiblio/pdf/LFPDPPP.pdf), última reforma DOF 14-11-2025, consultada el 23 de diciembre de 2026):
- Art. 24: «La cancelación de datos personales dará lugar a un periodo de bloqueo tras el cual se procederá a la supresión del dato», y ese periodo «será equivalente al plazo de prescripción de las acciones derivadas de la relación jurídica».
- Art. 10: los datos que dejaron de ser necesarios «deberán ser suprimidos previo bloqueo, en su caso».
- Art. 2, fr. III: durante el bloqueo «los datos personales no podrán ser objeto de tratamiento».
- Art. 25: no hay obligación de cancelar cuando, por ejemplo, los datos «deban ser tratados por disposición legal».

Si esto aplica a la baja de un restaurante, y por cuánto tiempo, lo contesta el abogado (pregunta 4). **El diseño tiene que servir con cualquiera de las respuestas.**

## Decisión

### 1. Apagar y borrar son dos cosas distintas

**La baja** pone `activo = false`. No borra nada. Con eso se apaga casi todo: ya lo respetan los comensales, el personal, las líneas de eventos, las alertas y el menú público (spec §10). Hay dos huecos que esta decisión cierra: `aparatos.restaurante_del_propietario` y `procesador.tomar` no miran esa columna.

**El borrado** quita las filas y los archivos después de la espera. No tiene regreso.

**Para borrar hacen falta tres cosas a la vez:** una baja viva, una fecha anunciada que ya llegó y que el restaurante siga apagado. Un restaurante inactivo sin baja no se borra. Uno abierto con una baja olvidada, tampoco.

**Tabla por tabla.** Se comparan borrar, disociar (quitar lo que identifica a alguien y conservar importes) y sólo desactivar:

| Qué | Borrar | Disociar | Sólo desactivar | Se decide |
|---|---|---|---|---|
| Propiedad y cuenta: `operador_restaurante`, `usuario` | Nada queda | No tiene sentido: es una persona | Queda su identificador de acceso | Borrar la propiedad. La cuenta, cuando la persona lo pida (§4) |
| Personal y aparatos: `personal_restaurante`, `aparato_personal`, `codigo_aparato` | Nada queda | Queda una fila vacía que nadie lee | Quedan nombres y el hash del PIN | Borrar |
| Carta: `categoria_menu`, `platillo`, `importacion_menu` | Nada queda | No hay personas que quitar | Queda la carta de quien se fue | Borrar |
| Mesas y llaves: `mesa`, `llave_mesa`, `entrada_por_red` | El QR impreso deja de existir | — | El código sigue vivo en la base | Borrar |
| Visitas: `sesion_grupal`, `miembro_sesion`, `duda_mesa`, `llamada_mesero`, `marca_ciclo`, `solicitud_entrada` | Nada queda | Se vacían el apodo y los autores; quedan horas y propinas | Quedan apodos | Borrar |
| Consumo: `orden_personal`, `item_orden`, `reparto_cargo`, `movimiento_cargo`, `comanda`, `comanda_orden` | Se pierden los importes | Se vacían las notas; obliga a conservar `restaurante`, `mesa` y `platillo` como esqueleto, y el disco no baja | Quedan notas e importes | Borrar, **salvo que el abogado pida conservar importes (§5)** |
| Analítica: `visita_analitica`, `conteo_platillo_dia`, `lote_analitica`, `evento_analitica` | Nada queda | Ya no lleva nombres | Queda | Borrar |
| Configuración: `ajuste_restaurante`, `permiso_rol` | Nada queda | — | Queda | Borrar |
| `clave_idempotencia` | Nada queda | — | Hoy sólo se purga cuando alguien escribe: con todo apagado, se queda | Borrar por el ámbito de sus comensales, y una purga periódica (03 §7 ya la promete) |

Disociar el consumo cuesta casi lo mismo en disco que conservarlo, y el disco es lo que limita cuántos restaurantes caben (ADR-020). Si hay que conservar importes, conviene guardarlos aparte y resumidos.

### 2. La espera

**7 días para todos** [supuesto; tarjeta E3], en `BAJA_DIAS_ESPERA`, de 1 en adelante. Cuando existan los planes, cada uno trae el suyo.

**Sin fecha anunciada no se borra nada, y la fecha nace del correo.** Cuando el proveedor de correo acepta el aviso para la cuenta del dueño, y no antes, se guarda la fecha que ese correo dice: la hora del envío más la espera completa. De ahí sale todo lo demás:

| Qué pasa | Qué hace la fecha |
|---|---|
| El borrado está encendido | El correo de la baja ya la trae |
| El borrado está detenido | No hay fecha. Al encenderlo sale un segundo correo, con ella |
| El borrado se detiene | Se quita de toda baja que no haya empezado, junto con su aviso. Si se enciende otra vez, otro correo y otra espera completa |
| El correo falla o no cabe en el tope del día | No hay fecha hasta que salga |
| La dirección se rechaza para siempre, o no hay | No hay fecha. Se avisa a operación |
| Pasó hace más de 24 horas y el borrado no empezó | Ya no vale: correo y espera nuevos. Cubre una caída larga y una versión anterior sin el botón para volver a abrir |
| La base ya no es la misma | Ya no vale: correo y espera nuevos (§6) |

Así, encender el interruptor nunca borra de golpe lo que llevaba meses guardado. **Límite:** que el proveedor lo acepte no prueba que alguien lo lea. La fecha también está en el panel.

**Por qué no es inmediato.** Las otras defensas no detienen a quien tiene el teléfono desbloqueado del dueño. Volver a entrar con Google no obliga a escribir la contraseña: el parámetro `prompt` sólo admite [`none`, `consent` y `select_account`](https://developers.google.com/identity/openid-connect/openid-connect), y el enlace por correo llega al mismo teléfono. La espera es la única que funciona aunque todas las demás fallen.

**El mínimo es 1 día, no 0.** De la espera dependen además:
- el tope de restaurantes y la cuota diaria de importaciones de la cuenta, que cuentan filas: borrarlas al momento abriría los dos;
- las copias del menú en los teléfonos, que duran hasta 12 horas.

**Durante la espera** el restaurante responde 404 en todas las rutas de siempre, con una excepción: repetir la baja devuelve la que ya existe. Sólo su propietario lo ve, en una lista aparte. No se puede adelantar el borrado: ese botón le quitaría todo su valor a la espera.

**Volver a abrir** se puede mientras el borrado no haya empezado, tenga fecha o no. Pone `activo = true` y marca la baja como deshecha, en la misma transacción. No pide entrar otra vez: tiene que ser más fácil que dar la baja. Desde ese momento pasan 24 horas sin poder dar otra.

### 3. La fila de la baja

`baja_restaurante`, en la migración `0017` o la siguiente libre. Lleva candado de borrado.

| Columna | Para qué |
|---|---|
| `id` | Clave de la baja, también en el registro fuera de la base |
| `restaurante_id` | Sin llave foránea: sobrevive al borrado y después no apunta a nada |
| `correo` | A dónde avisarle al dueño. **Se vacía al volver a abrir, o cuando sale el aviso de «ya se borró»** (o a los 3 días de intentarlo [supuesto]) |
| `pedida_en` | La pone la base |
| `anunciada_en`, `borrar_desde` | Cuándo salió el aviso y qué fecha decía. Un CHECK exige las dos o ninguna |
| `deshecha_en`, `borrando_en`, `terminada_en` | El estado. Un CHECK impide que empiece una sin fecha, y que una que se está borrando se deshaga antes de terminar |
| Sellos de los avisos y del registro | Qué falta por mandar o escribir. El trabajo de fondo reintenta lo que no tenga sello |
| `repetida` | El registro ya la daba por terminada (§6): su aviso va a operación |
| `filas`, `archivos` | Cuánto se quitó |

Un índice único parcial garantiza una sola baja viva por restaurante. **No guarda nunca el nombre del restaurante, su `slug` ni quién la pidió**: el dueño se busca en `operador_restaurante`, que sigue ahí toda la espera. Eso también la hace funcionar en una copia restaurada.

**Por qué guardar el correo de la cuenta.** Hoy el servidor no lo conserva. Sin él no se puede cumplir «te avisaremos antes de borrar»: el correo del restaurante es opcional y nadie comprobó que sea del dueño (B22). Viene en el token, ya verificado por Firebase, y vive lo que dure la baja.

### 4. Quién y cómo

| Ruta | Qué hace |
|---|---|
| `POST /admin/restaurantes/{rid}/baja` | Da la baja. Cuerpo: el nombre escrito |
| `GET /admin/bajas` | Las bajas vivas de los restaurantes de los que quien pregunta es propietario. Si a una le falta el correo, lo guarda del token |
| `POST /admin/bajas/{id}/reabrir` | Vuelve a abrir |
| `GET /admin/restaurantes/{rid}/carta.csv` y `GET /admin/bajas/{id}/carta.csv` | La carta en un archivo |
| `DELETE /admin/cuenta` | Quita el `usuario`, si no tiene ningún restaurante |

- **Sólo el propietario** (`permisos.ROLES_DUENO`, registro R2). A cualquier otro, el 404 de siempre. Hoy cada restaurante tiene uno: sólo `crear_restaurante` escribe esa fila. Si algún día hay varios, cualquiera podrá dar la baja y cualquiera podrá deshacerla.
- **Entrar otra vez** se comprueba en el servidor con `auth_time` del ID token, que según Firebase es [«the time when the user authenticated»](https://firebase.google.com/docs/auth/admin/verify-id-tokens). No hace falta el SDK de administración. Renovar el token no debería cambiar esa hora [por confirmar con una prueba en T-4.48], así que una sesión robada no basta.
- **Escribir el nombre** es contra el toque equivocado, no contra un ladrón.
- **Con varios restaurantes**, la baja es de uno. Los demás no cambian.

**Las mesas abiertas detienen la baja.** Si se apagara con mesas vivas, los comensales verían «La mesa se cerró» a mitad de la cena, y las comandas abiertas quedarían sin terminar dentro de una mesa cerrada, contra la regla dura 8. La baja toma el restaurante `FOR UPDATE` y cuenta las mesas dentro. Quien se estaba sentando espera ese candado y después encuentra el restaurante apagado; si algo se colara, `cerrar_huerfanas` lo cierra en 5 minutos.

**Una importación** en espera o en curso queda como fallida en la misma transacción. No basta: se comprobó que una subida que ya había pasado su revisión se inserta después de la baja, y el procesador la mandaría a convertir, con su costo. Por eso `procesador.tomar` sólo toma las de restaurantes activos, y crear, reintentar y confirmar vuelven a mirar `activo` después de su candado.

**La cuenta de Firebase.** El servidor no puede borrarla: haría falta una credencial de administrador, que puede tocar a *todas* las cuentas. La borra el propio dueño desde su navegador, con [`deleteUser`](https://firebase.google.com/docs/auth/web/manage-users), que exige haber entrado hace poco. Es un acto aparte y sólo se ofrece sin restaurantes: sin cuenta no habría quien deshiciera la baja. El orden es entrar otra vez, `DELETE /admin/cuenta`, `deleteUser`: si falla lo segundo, la persona sigue teniendo cuenta y lo repite. **Límite:** otra pestaña abierta puede volver a crear una fila vacía mientras su token viva, [una hora](https://firebase.google.com/docs/auth/admin/manage-sessions) como mucho. Quien no vuelve deja una cuenta sin restaurantes, como quien se registró y nunca creó uno.

### 5. Lo que depende del abogado

| Si contesta… | Qué cambia |
|---|---|
| «Pueden borrar» | Nada. Se enciende `BAJA_BORRADO_ENCENDIDO` |
| «Guárdenlo bloqueado N meses y luego borren» | `BAJA_DIAS_ESPERA` pasa a esos meses y se enciende. Se puede volver a abrir todo ese tiempo, salvo que el abogado diga que no: eso sería una condición más |
| «Borren a las personas y conserven los importes» | Una tarea más (T-4.51) antes de encender: un resumen por restaurante y mes en una tabla propia, sin nombres, apodos, notas ni platillos, escrito justo antes de borrar |
| «A tal restaurante no lo borren: hay un reclamo» | La variable detiene todos los borrados. Detener uno solo no se construye hasta que haga falta |

**Se construye ya:** la baja, volver a abrir, el motor, los archivos, el registro y las pantallas. **Espera al abogado:** encender el borrado en producción (tarjeta E4). En staging se enciende desde el primer día.

### 6. Lo que vive fuera de la base

| Dónde | Qué pasa | Qué se puede prometer |
|---|---|---|
| Fotos y PDF en R2 | Se borran por prefijo al terminar las filas. R2 deja de servirlos [al instante](https://developers.cloudflare.com/r2/reference/consistency/) | Fuera el mismo día del borrado |
| Copia de las fotos en el borde | Lo borrado [sigue disponible mientras esté en caché](https://developers.cloudflare.com/r2/reference/consistency/): se purga por URL, [100 por petición](https://developers.cloudflare.com/cache/how-to/purge-cache/) | Fuera el mismo día. **La copia en el navegador de quien ya la vio, no** |
| Menú guardado en los teléfonos | El teléfono pregunta primero a la red; sin red puede enseñar su copia | 12 horas desde la baja |
| Respaldos de la base | No se tocan: van cifrados y enteros | Hasta 30 días después del borrado |
| Sentry | Sólo lleva el identificador sin nombre | [30 o 90 días](https://docs.sentry.io/security-legal-pii/security/data-retention-periods/), según el plan |
| Correos enviados (Resend) | Llevan el nombre del restaurante | [30 días](https://resend.com/docs/knowledge-base/account-quotas-and-limits). Los que ya llegaron son de quien los recibió |
| Cuenta de acceso (Firebase) | La borra Google | [Hasta 180 días](https://firebase.google.com/support/privacy) |
| PDF enviado a Anthropic | Fuera de nuestro control | Nada, hasta cerrar el hueco H4 |

Todas las páginas se consultaron el 23 de diciembre de 2026.

**Una copia restaurada no puede revivir a nadie en silencio.** La base perdida es justo la que sabía de la baja, así que hace falta un registro fuera de ella, en el bucket privado: **un objeto por cada paso**, `bajas/<id>/pedida.json`, `deshecha.json` y `terminada.json`, con el identificador de la baja, el del restaurante y la hora. Ni personas, ni nombres, ni la fecha de borrado.

- **Ninguno se sobrescribe.** Con un solo objeto, una escritura lenta de «pedida» podría llegar después de «deshecha» y taparla.
- **Lo que no se pudo escribir queda sin sello en la base** y el trabajo de fondo lo reintenta. Ni la baja ni volver a abrir dependen de R2. **El borrado sí: no empieza sin «pedida» escrita.**
- **Comparar** es el primer paso del trabajo de fondo. Cada proceso lo hace al arrancar y lo repite en cada vuelta hasta que le sale bien. **Un proceso que no ha comparado no borra nada**, aunque otro ya lo haya hecho.
- **Primero las deshechas** y después las demás, por orden de fecha: así dos bajas del mismo restaurante no chocan. **«Deshecha» gana a «terminada» de la misma baja:** si están las dos, es que el restaurante se recuperó después.
- Los objetos no caducan: sin las filas, ese identificador no dice nada de nadie.

| El registro dice | La base restaurada tiene | Qué se hace |
|---|---|---|
| Deshecha | La baja viva y el restaurante apagado | Se abre y la baja queda deshecha |
| Deshecha | Nada de esa baja | Nada |
| Pedida | Nada de esa baja, y el restaurante abierto | Se apaga y se crea su baja, sin fecha ni correo. El dueño la ve en su panel; al entrar, su token trae el correo y la fecha se anuncia |
| Pedida | La baja viva | Nada. Es lo normal en cada despliegue |
| Terminada | Nada del restaurante | Nada. También es lo normal |
| Terminada | El restaurante, abierto o apagado | Se apaga y se borra otra vez tras una espera completa, en la misma baja, marcada `repetida`. El aviso va a operación: al dueño ya se le dijo que se borró, y su correo ya no está |

Cada cambio avisa a operación. **El registro puede apagar y volver a abrir. Nunca borra por sí solo.** Una «terminada» no puede estar vieja: después de ella ese restaurante dejó de existir y su identificador no se repite.

**Una fecha sólo vale si se anunció después del último cambio de base.** Una copia tomada durante la espera trae la baja con su fecha, y quizá después el dueño volvió a abrir sin que R2 se enterara. Por eso, al arrancar, cada proceso compara la dirección de su base con la última anotada en `bases/` del mismo bucket: una huella SHA-256 del servidor, el puerto y el nombre, sin usuario ni contraseña. Si es otra, anota la nueva con su hora, y toda fecha anterior deja de valer: correo y espera nuevos.

- **Un despliegue sobre la misma base no cambia ninguna fecha.**
- Los tres caminos de `deploy/README.md` §8 levantan **otra** base y cambian `DATABASE_URL`, y regresar a la de antes también: siempre se nota.
- El identificador interno de PostgreSQL no sirve para esto, porque una copia del disco lo conserva.
- El *Restore* a secas, que la guía prohíbe, no cambia la dirección. Ahí sólo protege el plazo de 24 horas del §2.

**Lo que ya había empezado a borrarse** en la copia sigue: le falta historial y no se puede abrir.

**El caso que queda.** R2 falla justo al volver a abrir, la base se pierde antes de que el reintento escriba «deshecha», y se restaura una copia. Un restaurante que estaba abierto sale apagado. Operación y el dueño reciben su aviso, él lo vuelve a abrir con un toque, y no se borra nada.

### 7. Cómo se borra

El trabajo de fondo hace esto, en orden y cada paso con su guarda:

1. **Comparar** con el registro (§6).
2. **Corregir:** un restaurante abierto con una baja viva que no ha empezado cuenta como vuelto a abrir. Su baja se marca deshecha.
3. **Quitar las fechas que ya no valen** y **mandar los avisos** que falten (§2).
4. **Empezar.** Una transacción bloquea la fila de la baja y el restaurante, comprueba las tres condiciones del §1 y marca `borrando_en`. Volver a abrir bloquea las mismas filas: gana uno, entero.
5. **El historial, por lotes** de 100 mesas atendidas por transacción, unas 5,600 filas, y las claves de idempotencia de sus comensales.
6. **El resto**, en una sola transacción: `restaurante` arrastra carta, mesas, personal, aparatos, permisos y analítica. Va después porque `item_orden.platillo_id` es `RESTRICT`. Tardó 0.45 s en el restaurante grande.
7. **Los archivos, sólo cuando la fila de `restaurante` ya no existe**, hasta que el listado sale vacío. Un archivo borrado no vuelve ni desde un respaldo: los respaldos sólo llevan la base.
8. **La constancia**, `terminada_en`, y **el aviso de «ya se borró»**. El correo se vacía cuando el aviso sale.

Un candado de la base (`pg_try_advisory_lock`, como las alertas) cubre los ocho pasos: un solo worker a la vez, 60 s por vuelta como mucho [supuesto]. Un restaurante con dos años de historial acaba en tres vueltas. Si el proceso muere, se pierde el lote en curso y la siguiente vuelta sigue. **Si el interruptor se apaga a la mitad, se detiene ahí:** el restaurante sigue apagado y ya no se puede volver a abrir, porque le falta historial.

**La condición va en la sentencia.** Cada `DELETE` repite las tres condiciones junto al identificador. Con uno equivocado borra cero filas.

**INV-3 cede sólo ante un borrado con la puerta abierta.** Hoy `fn_orden_bloqueada_no_se_borra` y `fn_item_orden_inmutable` rechazan quitar lo confirmado aunque la puerta de T-4.38 esté abierta. La migración añade una condición: un **DELETE** con la puerta abierta pasa. Un UPDATE nunca, ni con ella. La purga de 24 meses necesita lo mismo.

**Cómo se sabe que no quedó nada.** Las llaves foráneas garantizan que, al irse la fila de `restaurante`, no queda ninguna que dependa de ella. El hueco son las tablas sin llave (`clave_idempotencia` y la cola de archivos de T-4.44): la prueba lee el catálogo de PostgreSQL y falla si aparece una sin clasificar.

**El disco.** Borrar no devuelve el espacio al sistema: PostgreSQL [lo reutiliza](https://www.postgresql.org/docs/16/routine-vacuuming.html) para lo que se escriba después. Para Carta es suficiente, y `VACUUM FULL` bloquearía las tablas.

### 8. La dirección y los QR

El `slug` sigue ocupado durante la espera y queda libre al borrar, igual que cuando un dueño lo cambia hoy. Reservarlo para siempre obligaría a conservar el nombre de quien pidió que lo borraran.

El riesgo es pequeño: **los QR no llevan el `slug`**, sino un código al azar de 128 bits que desaparece con su mesa. Un QR viejo dice «No encontramos esta mesa» y nunca abre el menú de otro. El `slug` sólo aparece en el enlace del personal, y ahí cada teléfono necesita que el dueño nuevo lo autorice.

## Alternativas consideradas

| Alternativa | Por qué no |
|---|---|
| Borrar en el momento | No tiene regreso ante un error o un robo. Abre los topes de la cuenta. Puede ser antes de lo que la ley permite |
| Sólo desactivar | Es lo de hoy. No cumple lo que Calvin pidió ni deja prometer un plazo |
| Disociar y conservar todo el historial | Obliga a conservar un esqueleto del restaurante para siempre, y el disco no baja. Si hacen falta importes, basta un resumen (§5) |
| Una sola transacción | Mismo tiempo (129 s contra 133), pero si se corta empieza de cero, y la peor escritura ajena esperó 206 ms contra 91 |
| Quitar la confirmación de las órdenes antes de borrarlas | Falla en cuanto alguien pidió dos rondas (`uq_orden_viva_por_miembro`) |
| Apagar los disparadores durante el borrado | Exige permisos de dueño de la tabla y toma un candado que frena a todos los restaurantes |
| Una base o un esquema por restaurante | Borrar sería trivial, pero cambia toda la arquitectura |
| Cerrar las mesas solas al dar la baja | Deja una cuenta sin cobrar con un toque, y le facilita el ataque al ladrón |
| Un botón «borrar ya» en la espera | Es el botón que busca quien quiere hacer daño |
| SDK de administración de Firebase para borrar la cuenta | Un secreto nuevo con poder sobre todas las cuentas, para algo que el dueño puede hacer solo |
| Una lista a mano de bajas para cuando se restaure | Depende de que alguien se acuerde el peor día. El registro lo hace solo, y la guía lo menciona |
| Guardar el registro en otra tabla | Se pierde con la base |

## Consecuencias

**A favor**
- El acuerdo y los términos pueden prometer un plazo verdadero.
- El motor sirve para la purga de 24 meses, que está prometida y sin construir.
- La respuesta del abogado cambia un número o añade una tarea chica; no rehace el diseño.
- Ni encender el interruptor, ni restaurar una copia, ni reabrir a mano pueden borrar algo que el dueño no vio anunciado con la espera completa.

**En contra**
- Carta tendrá por primera vez código que borra de verdad. Lo contienen la puerta, las tres condiciones en cada sentencia, el interruptor y la prueba que compara todas las tablas.
- INV-3 deja de ser absoluta.
- Hay un registro de estado fuera de la base, con sus reglas para compararlo.
- Si el correo no sale, tampoco se borra: operación tiene que mirar esos casos.
- El servidor guarda el correo de una cuenta por primera vez, mientras dura la baja.
- Mientras el abogado no conteste, «darse de baja» quiere decir apagado y guardado, y esa persona tampoco puede borrar su cuenta desde el panel.
- Los reportes de semanas pasadas bajan al borrar un restaurante.

## Marcha atrás

- **Detener los borrados:** `BAJA_BORRADO_ENCENDIDO` apagada. Vale en cuanto la API arranca con el valor nuevo; un lote en curso termina.
- **Volver a la versión anterior:** no lee la tabla nueva y mantiene apagado lo que está apagado. `deploy/rollback/v0.1.0.sql` no cambia: no hay estados nuevos de mesa ni de comensal.
- **Reabrir a mano, sin el botón:** una sola sentencia. Si responde `UPDATE 0`, ya se estaba borrando o no tenía baja, y no cambió nada (comprobado en los tres casos).

  ```sql
  WITH deshecha AS (
    UPDATE baja_restaurante SET deshecha_en = now(), correo = NULL
     WHERE restaurante_id = '<id del restaurante>' AND deshecha_en IS NULL AND borrando_en IS NULL
    RETURNING restaurante_id)
  UPDATE restaurante SET activo = true WHERE id IN (SELECT restaurante_id FROM deshecha);
  ```

  Si alguien sólo pone `activo = true`, no se pierde nada: el paso 2 lo corrige y el borrado exige que siga apagado.
- **Lo ya borrado no vuelve** desde Carta. Las filas se podrían sacar a mano de una copia de menos de 30 días; las fotos, no. **Antes de abrirlo hay que poner `deshecha_en` en su baja terminada**, y el trabajo de fondo la anota en el registro. Sin eso, el siguiente despliegue lo apaga otra vez.

## Verificación

- La huella de cada tabla ajena no cambia, con el borrado cortado a la mitad y reanudado (AC-44.14, AC-44.15).
- Con el restaurante en espera, todas las rutas de las tres audiencias responden como con uno que no existe, salvo la lista de bajas (AC-44.1, AC-44.9).
- Volcar la base, dar la baja y restaurar el volcado: se apaga solo (AC-44.20).
- Con un restaurante abierto, o con una baja sin fecha, ninguna combinación de llamadas borra una fila ni un archivo (AC-44.24, AC-44.25).
- El registro, renglón por renglón de la tabla del §6, con dos bajas del mismo restaurante y copias de antes, de en medio y de después (AC-44.20, AC-44.26). Reiniciar sobre la misma base no mueve ninguna fecha; pasar a otra base y regresar, sí.
- Con el correo caído toda la espera no se borra nada (AC-44.24).
