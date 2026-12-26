# ADR-024 — Un restaurante se da de baja en dos etapas: primero se apaga, y se borra cuando se sepa qué hay que guardar

**Estado:** aceptada en su etapa 1 (Calvin, 2026-12-23, tarjeta E3; se construye con T-4.47 y T-4.48); la etapa 2 sigue propuesta · **Fecha:** 2026-12-23 · **Enmienda:** la etapa 1, ninguna regla ni invariante. La etapa 2, cuando se apruebe: la regla dura 9 de `CLAUDE.md` y [03 §5.1 y §7](../../plan/03_Datos_v1.md) · **No cambia:** [ADR-017](ADR-017-el-personal-lleva-el-ciclo.md), [ADR-019](ADR-019-aparatos-del-personal.md), [ADR-020](ADR-020-historial-del-plan-gratuito.md) ni [ADR-022](ADR-022-analitica-por-visita.md) · **Especificación:** [`docs/specs/006-baja-de-un-restaurante/spec.md`](../../specs/006-baja-de-un-restaurante/spec.md) (US-44) · **Decisiones:** E2 y E3 del registro

Este documento no es asesoría legal. Las mediciones están en la spec, §10.

## Contexto

Calvin pidió el 12 de noviembre de 2026 que el dueño pueda dar de baja su restaurante con un botón, borrar sus datos y borrar su cuenta; lo gratuito de inmediato, lo de paga con hasta 30 días para arrepentirse, y todo antes del piloto (04 §11). La v1 no tiene planes ni cobros.

Ahí hay dos cosas distintas:
- **Apagar** ya cabe en las reglas. 03 §7 dice que la baja de un restaurante es «`activo = false` más una exportación». Falta el botón.
- **Borrar** choca con la regla dura 9, «sin borrado físico de entidades con historial», y depende de una pregunta que el abogado no ha contestado. Su respuesta puede cambiar qué se borra y cuándo.

**Por eso son dos etapas.** Construir hoy el borrado sería escribir código que destruye datos, dejarlo apagado y quizá rehacerlo.

**Los documentos prometen hoy cosas distintas:**

| Documento | Qué dice hoy | Con la etapa 1 | Con la etapa 2 |
|---|---|---|---|
| `CLAUDE.md`, regla dura 9 | «Sin borrado físico de entidades con historial» | Igual | Con dos excepciones por nombre: la baja y la purga de 24 meses |
| 03 §7 | «`activo = false` más una exportación» | Se cumple por primera vez | Y se borra al terminar la espera |
| [08 §6.5](../08_Security_Compliance.md) | «15 días de aviso; sus datos se exportan y se eliminan en 30 días» | Se apaga en el momento y descarga su carta. Sin plazo de borrado | Los días de espera, y hasta 30 más en los respaldos |
| [Acuerdo](../../piloto/acuerdo.md) 7.2 y 7.3, hueco P9; [términos](../../legal/terminos.md) A9 | No hay botón ni exportación; la salida es a mano; no se promete borrar | Hay botón y la carta se descarga. **Sigue sin prometerse el borrado** | El plazo que resulte |
| [Aviso](../../legal/aviso-de-privacidad.md) §4 y su hueco | «La baja es lógica» para el personal y los operadores | Igual | Se borran con su restaurante |
| [Inventario](../../legal/inventario-de-datos.md) §1.10 y §4.3 | «No existe baja con borrado»; el correo del operador no llega al servidor | Sigue sin borrado. Ese correo se usa una vez, para avisar, y no se guarda | Se guarda mientras dura la baja |

**Lo que dice la ley** ([LFPDPPP](https://www.diputados.gob.mx/LeyesBiblio/pdf/LFPDPPP.pdf), última reforma DOF 14-11-2025, consultada el 23 de diciembre de 2026):
- Art. 24: «La cancelación de datos personales dará lugar a un periodo de bloqueo tras el cual se procederá a la supresión del dato», y ese periodo «será equivalente al plazo de prescripción de las acciones derivadas de la relación jurídica».
- Art. 10: los datos que dejaron de ser necesarios «deberán ser suprimidos previo bloqueo, en su caso».
- Art. 2, fr. III: durante el bloqueo «los datos personales no podrán ser objeto de tratamiento».
- Art. 25: no hay obligación de cancelar cuando, por ejemplo, los datos «deban ser tratados por disposición legal».

Si esto aplica a la baja de un restaurante, y por cuánto tiempo, lo contesta el abogado (pregunta 4). **El diseño tiene que servir con cualquiera de las respuestas.**

## Decisión: etapa 1, apagar y volver a abrir

### 1. Apagar no es borrar

La baja pone `activo = false` y **no borra nada** (lo que caduca por antigüedad en todos los restaurantes, 03 §7, caduca igual). Lo único más que cambia son las importaciones de PDF a medias, que quedan como fallidas. Con eso ya se apagan los comensales, el personal, las líneas de eventos, las alertas y el menú público (spec §10). Tres huecos se cierran con ella, porque hoy no miran esa columna:
- `aparatos.restaurante_del_propietario`: el dueño podía seguir dando de baja aparatos de un restaurante apagado.
- `procesador.tomar`: una subida que se cruza con la baja quedaba pendiente y se mandaba a convertir, con su costo. Además, crear, reintentar y confirmar una importación vuelven a mirar `activo` después de su candado.
- `aparatos.consultar_codigo`: una tableta aprobada justo antes de la baja recogía su autorización para el restaurante apagado **y perdía la que tenía en otro**. Ahora recibe 410 `CODIGO_VENCIDO` y conserva la suya.

**Volver a abrir** no tiene plazo: se puede mientras no exista el borrado. No pide entrar otra vez, porque tiene que ser más fácil que dar la baja. Desde ese momento pasan 24 horas [supuesto] sin poder dar otra.

### 2. Quién y cómo

| Ruta | Qué hace |
|---|---|
| `POST /admin/restaurantes/{rid}/baja` | Da la baja. Cuerpo: el nombre escrito |
| `GET /admin/bajas` | Los restaurantes apagados por una baja, de los que quien pregunta es propietario |
| `POST /admin/bajas/{id}/reabrir` | Vuelve a abrir |
| `GET /admin/restaurantes/{rid}/carta.csv` y `GET /admin/bajas/{id}/carta.csv` | La carta en un archivo |

- **Sólo el propietario** (`permisos.ROLES_DUENO`, registro R2). A cualquier otro, el 404 de siempre. Hoy cada restaurante tiene uno: sólo `crear_restaurante` escribe esa fila.
- **Entrar otra vez** se comprueba en el servidor con `auth_time` del ID token, que según Firebase es [«the time the user authenticated (signed in) and not the time the token was refreshed»](https://firebase.google.com/docs/reference/js/auth.idtokenresult) (consultada el 23 de diciembre de 2026); [OpenID Connect §12.2](https://openid.net/specs/openid-connect-core-1_0.html) pide lo mismo de todo token renovado. Así que una sesión robada no basta. Falta verlo una vez con la cuenta de Calvin en staging (04 §11, fila de T-4.47). La respuesta es **403 `ENTRA_OTRA_VEZ`, nunca 401**: el cliente del panel (`compartido/http.ts`) trata cualquier 401 como sesión muerta, reenvía la petición y saca a la persona del panel.
- **Escribir el nombre** es contra el toque equivocado, no contra un ladrón.
- **Dado de baja, el restaurante es 404** en todas las rutas de siempre. La única excepción es repetir la baja, que devuelve la que ya existe.
- **Un restaurante que Carta apagó por otra razón no tiene baja**, así que su dueño no lo puede volver a abrir por aquí. Para que siga siendo cierto, **suspender a mano cierra también la baja viva**, en una sola sentencia:

  ```sql
  WITH cerrada AS (
    UPDATE baja_restaurante SET deshecha_en = clock_timestamp()
     WHERE restaurante_id = '<id del restaurante>' AND deshecha_en IS NULL)
  UPDATE restaurante SET activo = false WHERE id = '<id del restaurante>';
  ```

- **Repetir «Volver a abrir»** contesta 200 sin cambiar nada si esa baja ya se deshizo y el restaurante está abierto. Si está apagado (Carta lo suspendió), 404.

### 3. La fila de la baja

`baja_restaurante`, en la siguiente migración libre, sólo de expansión:

| Columna | Para qué |
|---|---|
| `id` | La clave de esa baja |
| `restaurante_id` | Sin llave foránea (§8) |
| `pedida_en`, `deshecha_en` | Las pone la base. Sin `deshecha_en`, la baja está viva |

Un índice único parcial garantiza una sola baja viva por restaurante. Entra en la lista de tablas con candado de T-4.38. **No guarda quién la pidió, ni nombres, ni correos:** el propietario se busca en `operador_restaurante`.

### 4. Lo que pasa al mismo tiempo

**Las mesas abiertas detienen la baja.** Si se apagara con mesas vivas, los comensales verían «La mesa se cerró» a mitad de la cena y las comandas quedarían sin terminar, contra la regla dura 8. «Abierta» incluye la cuenta cerrada y la pagada que nadie ha liberado (`sesion.ESTADOS_VIVOS`).

**El orden:** el restaurante `FOR UPDATE`, con el plazo de 3 s de las demás escrituras; **después** contar las mesas, con una lectura sin candado; después apagar. Funciona por dos cosas:
- Abrir una mesa inserta una `sesion_grupal`, y su llave foránea toma el restaurante `FOR KEY SHARE`, que choca con `FOR UPDATE`. La baja y quien se sienta se esperan siempre.
- La baja sólo tiene el restaurante y no espera ninguna sesión, mesa ni llave. No puede haber un ciclo con el orden de `entrar` (sesión → llave) ni con el de «Dar entrada» (sesión → mesa → llave).

| Coinciden | Quién gana | Qué ve el otro |
|---|---|---|
| Alguien se sienta con la llave, y llega la baja | Quien se sienta | La baja espera y contesta 409 `MESAS_ABIERTAS` |
| La baja, y llega alguien con la llave | La baja | Espera, 410 «La mesa se cerró», y no queda ninguna sesión |
| La baja y «Dar entrada» con la mesa libre | La baja | El personal puede recibir una llave que ya no abre nada: 409 `LLAVE_VENCIDA` al usarla. Una llave dada, sin nadie sentado, no detiene la baja |
| La baja y validar un pago, en cualquier orden | El pago | Esa mesa sigue abierta: la baja contesta 409 y el pago queda validado |
| Liberar la última mesa, y llega la baja | Liberar | La baja contesta 409. Un segundo después ya procede |
| Dos bajas a la vez | La primera | La segunda espera y recibe la misma baja |

Se vieron con un prototipo de la baja contra los servicios reales y dos conexiones (spec §10). **Contar antes del candado la rompe:** alguien queda sentado en un restaurante apagado. Es la mutación principal de T-4.47.

### 5. El aviso

Al dar la baja sale un correo, «Tu restaurante se dio de baja. ¿No fuiste tú? Vuelve a abrirlo», a la cuenta del token y al correo del restaurante, si está comprobado (T-4.58); a operación, si el restaurante recibió alguna comanda. Va por el camino de `alertas.py`: ninguna dirección en registros ni en Sentry, el nombre del restaurante citado en el cuerpo y nunca en el asunto (T-4.29), y un fallo se ve en Sentry.

**Sin guardar la dirección y sin reintentos que sobrevivan a un reinicio:** en esta etapa no se pierde nada si no llega. Tiene tres topes propios, en 24 horas y por proceso [supuestos]: 6 correos a dueños de restaurantes que ya recibieron comandas, 3 a los demás dueños y 6 a operación. Van separados para que quien crea restaurantes de usar y tirar y los da de baja no calle el aviso de un dueño de verdad ni el de operación. Con todo lo demás que manda Carta son **134** con un solo proceso (la cuenta, en la cabecera de `alertas.py`), y Resend deja [100 al día](https://resend.com/docs/knowledge-base/account-quotas-and-limits): **no se garantiza que quepan.** Por eso cada baja deja además una línea en el registro de la API, sólo con el id del restaurante.

**Volver a abrir no manda correo.** Queda un riesgo menor: quien tenga la sesión del dueño puede reabrir lo que él cerró, y él no puede cerrarlo otra vez en 24 horas. Lo ve en su panel y no pierde nada.

### 6. Una copia restaurada

Una copia anterior a la baja trae el restaurante abierto. **No se hace nada automático:** el correo a operación es el rastro (y, mientras Railway la conserve, la línea del registro), y se amplía la fila «Pidió que se borraran sus datos» de `deploy/README.md` §8.8. Si nadie lo nota, el dueño lo vuelve a dar de baja. No se perdió nada.

### 7. La dirección y los QR

El `slug` sigue ocupado mientras el restaurante esté apagado. Los QR no lo llevan: llevan un código al azar de 128 bits, y con el restaurante apagado dicen «No encontramos esta mesa». Al volver a abrir funcionan otra vez.

### 8. Lo que la etapa 1 no debe estorbarle a la 2

1. **La fila de la baja no tiene llave foránea** al restaurante: tiene que sobrevivir a su borrado.
2. **Cada baja es una fila nueva** y volver a abrir la marca, no la borra. La etapa 2 añade columnas, no cambia éstas.
3. **La baja no toca nada más que `activo`.** Ni `operador_restaurante` (ahí se busca al dueño), ni el `slug`, ni el logo, ni las fotos.
4. **Ninguna pantalla promete una fecha ni un plazo, salvo el del PDF de la carta.** «Tus datos quedan guardados, sin usarse. El PDF de tu carta se borra solo, a los 90 días como mucho; de lo demás te avisaremos antes de borrarlo.» *(Enmienda del 25 de diciembre de 2026, T-4.80.)* La frase de antes, «Te avisaremos antes de borrarlos», dejó de ser cierta con T-4.72: ese archivo se borra solo y sin avisar, también en un restaurante dado de baja. «Como mucho» vale para la carta confirmada (90 días) y para la que nadie confirmó (30, B32). Tampoco dice que se puede pedir el borrado: eso va en el aviso de privacidad (AC-44.6; Calvin, 24 de diciembre de 2026).
5. **«De lo demás te avisaremos» obliga a la etapa 2:** quien se dio de baja antes recibe la espera completa desde su aviso. Como la etapa 1 no guarda su correo, se toma del token la próxima vez que abra su panel, o lo escribe operación.

## Etapa 2: diseño propuesto, sin aprobar

> **En duda desde el 24 de diciembre de 2026:** este diseño borra todo lo que siga dado de baja, y Calvin prefiere borrar sólo cuando el dueño lo pida. Si eso cumple el art. 10 lo contesta el abogado ([pregunta 4](../../../historia/2026-12-26-preguntas-para-el-abogado.md), punto 7).
>
> **Nadie lo implementa.** Se aprueba con la respuesta del abogado en la mano, y **alguien que no lo escribió lo vuelve a leer y a revisar** antes de la primera línea. La lectura adversarial encontró ocho fallos graves en tres vueltas, y los arreglos de la última no los ha leído nadie más. No tiene tareas. Sus criterios están en la spec marcados «etapa 2». **Depende de T-4.38:** su puerta deja pasar también el `DELETE` de lo confirmado (INV-3); sin eso no se puede borrar una mesa con una orden confirmada.

### 9. Qué se borra

**El borrado** quita las filas y los archivos después de la espera. No tiene regreso. **Hacen falta tres cosas a la vez:** una baja viva, una fecha anunciada que ya llegó y que el restaurante siga apagado. Van dentro de cada sentencia. Un restaurante inactivo sin baja no se borra. Uno abierto con una baja olvidada, tampoco.

**Tabla por tabla.** Se comparan borrar, disociar (quitar lo que identifica a alguien y conservar importes) y sólo desactivar:

| Qué | Borrar | Disociar | Sólo desactivar | Se decide |
|---|---|---|---|---|
| Propiedad y cuenta: `operador_restaurante`, `usuario` | Nada queda | No tiene sentido: es una persona | Queda su identificador de acceso | Borrar la propiedad. La cuenta, cuando la persona lo pida (§4) |
| Personal y aparatos: `personal_restaurante`, `aparato_personal`, `codigo_aparato`, `pase_aparato` | Nada queda | Queda una fila vacía que nadie lee | Quedan nombres y el hash del PIN | Borrar |
| Carta: `categoria_menu`, `platillo`, `importacion_menu` | Nada queda | No hay personas que quitar | Queda la carta de quien se fue | Borrar |
| Mesas y llaves: `mesa`, `llave_mesa`, `entrada_por_red` | El QR impreso deja de existir | — | El código sigue vivo en la base | Borrar |
| Visitas: `sesion_grupal`, `miembro_sesion`, `duda_mesa`, `llamada_mesero`, `marca_ciclo`, `solicitud_entrada` | Nada queda | Se vacían el apodo y los autores; quedan horas y propinas | Quedan apodos | Borrar |
| Consumo: `orden_personal`, `item_orden`, `reparto_cargo`, `movimiento_cargo`, `comanda`, `comanda_orden` | Se pierden los importes | Se vacían las notas; obliga a conservar `restaurante`, `mesa` y `platillo` como esqueleto, y el disco no baja | Quedan notas e importes | Borrar, **salvo que el abogado pida conservar importes (§5)** |
| Analítica: `visita_analitica`, `conteo_platillo_dia`, `lote_analitica`, `evento_analitica` | Nada queda | Ya no lleva nombres | Queda | Borrar |
| Configuración: `ajuste_restaurante`, `permiso_rol` | Nada queda | — | Queda | Borrar |
| `clave_idempotencia` | Nada queda | — | Hoy sólo se purga cuando alguien escribe: con todo apagado, se queda | Borrar por el ámbito de sus comensales, y una purga periódica (03 §7 ya la promete) |

Disociar el consumo cuesta casi lo mismo en disco que conservarlo, y el disco es lo que limita cuántos restaurantes caben (ADR-020). Si hay que conservar importes, conviene guardarlos aparte y resumidos.

### 10. La espera y la fecha

**7 días [supuesto],** en `BAJA_DIAS_ESPERA`, de 1 en adelante. El número se le pregunta a Calvin con la respuesta del abogado, que puede cambiarlo. Un interruptor, `BAJA_BORRADO_ENCENDIDO`, nace apagado.

**Sin fecha anunciada no se borra nada, y la fecha nace del correo.** Cuando el proveedor de correo acepta el aviso para la cuenta del dueño, y no antes, se guarda la fecha que ese correo dice: la hora del envío más la espera completa. De ahí sale todo lo demás:

| Qué pasa | Qué hace la fecha |
|---|---|
| El borrado está encendido | El correo de la baja ya la trae |
| El borrado está detenido | No hay fecha. Al encenderlo sale un segundo correo, con ella |
| El borrado se detiene | Se quita de toda baja que no haya empezado, junto con su aviso. Si se enciende otra vez, otro correo y otra espera completa |
| El correo falla o no cabe en el tope del día | No hay fecha hasta que salga |
| La dirección se rechaza para siempre, o no hay | No hay fecha. Se avisa a operación |
| Pasó hace más de 24 horas y el borrado no empezó | Ya no vale: correo y espera nuevos. Cubre una caída larga y una versión anterior sin el botón para volver a abrir |
| La base ya no es la misma | Ya no vale: correo y espera nuevos (§14) |

Así, encender el interruptor nunca borra de golpe lo que llevaba meses guardado. **Límite:** que el proveedor lo acepte no prueba que alguien lo lea. La fecha también está en el panel.

**Por qué no es inmediato.** Las otras defensas no detienen a quien tiene el teléfono desbloqueado del dueño. Volver a entrar con Google no obliga a escribir la contraseña: el parámetro `prompt` sólo admite [`none`, `consent` y `select_account`](https://developers.google.com/identity/openid-connect/openid-connect), y el enlace por correo llega al mismo teléfono. La espera es la única que funciona aunque todas las demás fallen.

**El mínimo es 1 día, no 0.** De la espera dependen además:
- el tope de restaurantes y la cuota diaria de importaciones de la cuenta, que cuentan filas: borrarlas al momento abriría los dos;
- las copias del menú en los teléfonos, que duran hasta 12 horas.

**No se puede adelantar el borrado,** ni pidiéndolo: ese botón le quitaría todo su valor a la espera. **Volver a abrir** se puede mientras el borrado no haya empezado.

### 11. Lo que se añade a la fila de la baja

| Columna | Para qué |
|---|---|
| `correo` | A dónde avisarle al dueño. **Se vacía al volver a abrir, o cuando sale el aviso de «ya se borró»** (o a los 3 días de intentarlo [supuesto]) |
| `anunciada_en`, `borrar_desde` | Cuándo salió el aviso y qué fecha decía. Un CHECK exige las dos o ninguna |
| `borrando_en`, `terminada_en` | El estado. Un CHECK impide que empiece una sin fecha, y que una que se está borrando se deshaga antes de terminar |
| `repetida` | El registro ya la daba por terminada (§14): su aviso va a operación |
| Sellos de los avisos y del registro | Qué falta por mandar o escribir. El trabajo de fondo lo reintenta |
| `filas`, `archivos` | Cuánto se quitó |

**Por qué guardar el correo de la cuenta.** Sin él no se puede cumplir «de lo demás te avisaremos antes de borrarlo»: el correo del restaurante es opcional y nadie comprobó que sea del dueño (B22). Viene en el token, ya verificado por Firebase, y vive lo que dure la baja.

### 12. La cuenta

**La cuenta de Firebase.** El servidor no puede borrarla: haría falta una credencial de administrador, que puede tocar a *todas* las cuentas. La borra el propio dueño desde su navegador, con [`deleteUser`](https://firebase.google.com/docs/auth/web/manage-users), que exige haber entrado hace poco. Es un acto aparte y sólo se ofrece sin restaurantes: sin cuenta no habría quien deshiciera la baja. El orden es entrar otra vez, `DELETE /admin/cuenta`, `deleteUser`: si falla lo segundo, la persona sigue teniendo cuenta y lo repite. **Límite:** otra pestaña abierta puede volver a crear una fila vacía mientras su token viva, [una hora](https://firebase.google.com/docs/auth/admin/manage-sessions) como mucho. Quien no vuelve deja una cuenta sin restaurantes, como quien se registró y nunca creó uno.

La ruta es `DELETE /admin/cuenta`. Mientras no exista, se pide por escrito y la pantalla lo dice.

### 13. Lo que depende del abogado

| Si contesta… | Qué cambia |
|---|---|
| «Pueden borrar» | Nada. Se enciende `BAJA_BORRADO_ENCENDIDO` |
| «Guárdenlo bloqueado N meses y luego borren» | `BAJA_DIAS_ESPERA` pasa a esos meses y se enciende. Se puede volver a abrir todo ese tiempo, salvo que el abogado diga que no: eso sería una condición más |
| «Borren a las personas y conserven los importes» | Una tarea más antes de encender: un resumen por restaurante y mes en una tabla propia, sin nombres, apodos, notas ni platillos, escrito justo antes de borrar |
| «A tal restaurante no lo borren: hay un reclamo» | La variable detiene todos los borrados. Detener uno solo no se construye hasta que haga falta |

### 14. Lo que vive fuera de la base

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
- El *Restore* a secas, que la guía prohíbe, no cambia la dirección. Ahí sólo protege el plazo de 24 horas del §10.

**Lo que ya había empezado a borrarse** en la copia sigue: le falta historial y no se puede abrir.

**El caso que queda.** R2 falla justo al volver a abrir, la base se pierde antes de que el reintento escriba «deshecha», y se restaura una copia. Un restaurante que estaba abierto sale apagado. Operación y el dueño reciben su aviso, él lo vuelve a abrir con un toque, y no se borra nada.

### 15. Cómo se borra

El trabajo de fondo hace esto, en orden y cada paso con su guarda:

1. **Comparar** con el registro (§14).
2. **Corregir:** un restaurante abierto con una baja viva que no ha empezado cuenta como vuelto a abrir. Su baja se marca deshecha.
3. **Quitar las fechas que ya no valen** y **mandar los avisos** que falten (§10).
4. **Empezar.** Una transacción bloquea la fila de la baja y el restaurante, comprueba las tres condiciones de arriba y marca `borrando_en`. Volver a abrir bloquea las mismas filas: gana uno, entero.
5. **El historial, por lotes** de 100 mesas atendidas por transacción, unas 5,600 filas, y las claves de idempotencia de sus comensales.
6. **El resto**, en una sola transacción: `restaurante` arrastra carta, mesas, personal, aparatos, permisos y analítica. Va después porque `item_orden.platillo_id` es `RESTRICT`. Tardó 0.45 s en el restaurante grande.
7. **Los archivos, sólo cuando la fila de `restaurante` ya no existe**, hasta que el listado sale vacío. Un archivo borrado no vuelve ni desde un respaldo: los respaldos sólo llevan la base.
8. **La constancia**, `terminada_en`, y **el aviso de «ya se borró»**. El correo se vacía cuando el aviso sale.

Un candado de la base (`pg_try_advisory_lock`, como las alertas) cubre los ocho pasos: un solo worker a la vez, 60 s por vuelta como mucho [supuesto]. Un restaurante con dos años de historial acaba en tres vueltas. Si el proceso muere, se pierde el lote en curso y la siguiente vuelta sigue. **Si el interruptor se apaga a la mitad, se detiene ahí:** el restaurante sigue apagado y ya no se puede volver a abrir, porque le falta historial.

**La condición va en la sentencia.** Cada `DELETE` repite las tres condiciones junto al identificador. Con uno equivocado borra cero filas.

**Cómo se sabe que no quedó nada.** Las llaves foráneas garantizan que, al irse la fila de `restaurante`, no queda ninguna que dependa de ella. El hueco son las tablas sin llave (`clave_idempotencia` y la cola de archivos de T-4.44): la prueba lee el catálogo de PostgreSQL y falla si aparece una sin clasificar.

**El disco.** Borrar no devuelve el espacio al sistema: PostgreSQL [lo reutiliza](https://www.postgresql.org/docs/16/routine-vacuuming.html) para lo que se escriba después. Para Carta es suficiente, y `VACUUM FULL` bloquearía las tablas.

**La dirección queda libre** al borrar, igual que cuando un dueño la cambia hoy. Reservarla para siempre obligaría a conservar el nombre de quien pidió que lo borraran.

### 16. Marcha atrás de la etapa 2

- **Detener los borrados:** `BAJA_BORRADO_ENCENDIDO` apagado. Vale en cuanto la API arranca con el valor nuevo; un lote en curso termina.
- **Reabrir a mano** exige además que no haya empezado: la sentencia de abajo gana `AND borrando_en IS NULL` y vacía `correo` (comprobada en los tres casos).
- **Lo ya borrado no vuelve** desde Carta. Las filas se podrían sacar a mano de una copia de menos de 30 días; las fotos, no. **Antes de abrirlo hay que poner `deshecha_en` en su baja terminada**, y el trabajo de fondo la anota en el registro. Sin eso, el siguiente despliegue lo apaga otra vez.

## Alternativas consideradas

| Alternativa | Por qué no |
|---|---|
| Las dos etapas de una vez, antes del piloto | Tres tareas más de código que borra de verdad, detenidas hasta que conteste el abogado, y su respuesta puede cambiarlas. Es la opción (b) de E3 |
| Esperar al abogado para todo | Un dueño no podría ni apagar su restaurante, y apagarlo no depende de esa respuesta |
| Borrar en el momento | No tiene regreso ante un error o un robo, y puede ser antes de lo que la ley permite |
| Que la baja cierre las mesas sola | Deja una cuenta sin cobrar con un toque, y le facilita el ataque al ladrón |
| Que una llave ya dada detenga la baja | Cualquier mesero podría estorbarla cada pocos minutos. Quien la trae no ha pedido nada |
| Guardar en la baja el correo de la cuenta desde ya | Un dato personal nuevo para algo que en esta etapa no protege nada |

**De la etapa 2:**

| Alternativa | Por qué no |
|---|---|
| Disociar y conservar todo el historial | Obliga a conservar un esqueleto del restaurante para siempre, y el disco no baja. Si hacen falta importes, basta un resumen (§13) |
| Una sola transacción | Mismo tiempo (129 s contra 133), pero si se corta empieza de cero, y la peor escritura ajena esperó 206 ms contra 91 |
| Quitar la confirmación de las órdenes antes de borrarlas | Falla en cuanto alguien pidió dos rondas (`uq_orden_viva_por_miembro`) |
| Apagar los disparadores durante el borrado | Exige permisos de dueño de la tabla y toma un candado que frena a todos los restaurantes |
| Una base o un esquema por restaurante | Borrar sería trivial, pero cambia toda la arquitectura |
| SDK de administración de Firebase para borrar la cuenta | Un secreto nuevo con poder sobre todas las cuentas, para algo que el dueño puede hacer solo |
| Guardar el registro de bajas en otra tabla | Se pierde con la base |

## Consecuencias

**A favor**
- Un dueño se va solo desde el primer día del piloto, y nada de lo que toque ahí es irreversible.
- El acuerdo puede decir la verdad: hay botón y la carta se descarga.
- No entra a producción código que borra mientras no se sepa qué se puede borrar.

**En contra**
- **La etapa 1 no cumple lo que Calvin pidió para lo gratuito:** no borra. Quien lo quiera tiene que pedirlo por escrito, y no se le promete un plazo.
- Los restaurantes apagados siguen ocupando disco, su dirección y un lugar en el tope de la cuenta.
- La etapa 2 envejece mientras espera: por eso se vuelve a revisar antes de construirla.

## Marcha atrás

- **Volver a la versión anterior:** no lee la tabla nueva y mantiene apagado lo que está apagado, pero no tiene el botón para volver a abrir. `deploy/rollback/v0.1.0.sql` no cambia: no hay estados nuevos de mesa ni de comensal.
- **Reabrir a mano, sin el botón:** una sola sentencia. Si responde `UPDATE 0`, no tenía una baja viva y no cambió nada.

  ```sql
  WITH deshecha AS (
    UPDATE baja_restaurante SET deshecha_en = clock_timestamp()
     WHERE restaurante_id = '<id del restaurante>' AND deshecha_en IS NULL
    RETURNING restaurante_id)
  UPDATE restaurante SET activo = true WHERE id IN (SELECT restaurante_id FROM deshecha);
  ```

  Si alguien sólo pone `activo = true`, queda una baja viva olvidada. Mientras esté abierto no estorba: la lista sólo enseña restaurantes apagados, y la siguiente baja la cierra y crea la suya. Si después Carta lo suspende con la sentencia del §2, también se cierra; con un `activo = false` a secas, el dueño lo podría reabrir.

## Verificación

**Etapa 1**
- Dar la baja y volver a abrir no cambia ni una fila de las demás tablas del restaurante, salvo `activo` y las importaciones pendientes (AC-44.10, AC-44.12).
- Las seis carreras del §4, en los dos órdenes (AC-44.5).
- Suspendido por Carta con una baja viva, el dueño no lo puede reabrir, ni repitiendo la petición.
- Dado de baja, todas las rutas de las tres audiencias responden como con uno que no existe, salvo las de `bajas` y repetir la baja (AC-44.1, AC-44.9).

**Etapa 2, cuando se apruebe**
- La huella de cada tabla ajena no cambia, con el borrado cortado a la mitad y reanudado (AC-44.14, AC-44.15).
- Con un restaurante abierto, con una baja sin fecha o con el correo caído, ninguna combinación de llamadas borra una fila ni un archivo (AC-44.24, AC-44.25).
- El registro, renglón por renglón de la tabla del §14, con dos bajas del mismo restaurante y copias de antes, de en medio y de después (AC-44.20, AC-44.26). Reiniciar sobre la misma base no mueve ninguna fecha; pasar a otra base y regresar, sí.
