# Spec 006 — Dar de baja un restaurante

**Fecha:** 2026-12-23 · **Estado:** borrador · **Pedida por:** Calvin (tarjeta E2; respuestas del 12 de noviembre de 2026, 04 §11) · **Historia:** US-44 (nueva) · **ADR:** [ADR-024](../../mvp/adr/ADR-024-baja-de-un-restaurante.md) (propuesta) · **Insumo:** mediciones del 23 de diciembre de 2026 (§10)

Nada de este documento es asesoría legal. Lo que depende de la ley va marcado y lo contesta el abogado ([pregunta 4](../../legal/preguntas-para-el-abogado.md)).

---

## 0. En una página

**Qué cambia.** Doña Lupe, la dueña de La Ceiba, podrá dar de baja su restaurante desde su panel, sin pedírtelo. Son dos pasos separados:
1. **Se apaga en ese minuto:** el menú, los QR, los meseros y los pedidos.
2. **Se borra después**, al terminar una espera de 7 días. Hasta entonces puede volver a abrir y encontrar su carta, sus mesas y su historial.

**Al principio, el segundo paso estará apagado.** Falta que el abogado diga si la ley obliga a guardar algo un tiempo antes de borrarlo. Hasta entonces, un restaurante dado de baja se queda apagado y guardado, sin usarse. Tú enciendes el borrado cuando él conteste (tarjeta E4).

**Qué verá Doña Lupe:**
1. En **Ajustes**, al final: «Dar de baja La Ceiba». Si hay mesas abiertas, Carta le dice cuáles y no sigue hasta que las cierre.
2. Una hoja que dice qué se apaga hoy, qué se borra después y qué tarda más, con un botón para descargar su carta.
3. Entra otra vez con su cuenta y escribe el nombre del restaurante.
4. Le llega un correo: «La Ceiba se dio de baja. ¿No fuiste tú? Vuelve a abrirla».
5. Su panel dice «Se borra el martes 19 de enero» y tiene el botón **Volver a abrir**. Mientras el borrado esté detenido, en lugar de la fecha dice «Tus datos quedan guardados, sin usarse. Te avisaremos antes de borrarlos».
6. Cuando ya se borró, puede borrar también su cuenta. Antes no: sin cuenta no podría volver a abrir.

**Dos cosas cambian de lo que pediste:**
1. **Lo gratuito se apaga de inmediato, pero se borra a los 7 días.** Quien tenga en la mano el teléfono desbloqueado de Doña Lupe puede pasar los pasos 3 y 4: el correo llega ahí mismo y Google no siempre vuelve a pedir la contraseña. Sin espera, La Ceiba se perdería en un minuto. Con ella, Doña Lupe entra desde otro teléfono y la vuelve a abrir.
2. **Hasta que conteste el abogado, el botón apaga pero no borra**: ni los datos ni la cuenta.

**Qué tienes que decidir:**

| Tarjeta | Pregunta | Recomiendo | Por qué |
|---|---|---|---|
| E3 | ¿Cuántos días para arrepentirse? | **7, para todos.** Con planes, 30 para el de paga, como pediste | Alcanza para que lo note quien sólo abre los fines de semana. Si el abogado pide guardar más tiempo, la espera se alarga |
| E4 | ¿Se borra antes de que conteste el abogado? | **No** | Lo que se guardó de más se puede borrar luego. Lo que se borró de más no vuelve. En contra: quien se vaya antes de esa respuesta tiene que esperarla para que borremos sus datos y su cuenta |
| E5 | ¿Qué se lleva Doña Lupe? | **Su carta**, en un archivo que abre en Excel. Sin fotos ni ventas | La carta es lo que tendría que capturar otra vez, y las fotos ya las tiene. Carta no cobra: sus números no tienen por qué cuadrar con los de su caja |

**Con E3 apruebas también esta propuesta completa.** De lo que decidí por ti, lo más importante es esto: con mesas abiertas no hay baja, nadie puede adelantar el borrado, y se borra también el historial de consumo con sus importes. Lo demás son siete renglones, en §13.

**Lo que tarda más en desaparecer, y la pantalla lo dirá:**
- Las copias de seguridad lo conservan unos 30 días después del borrado.
- Google tarda hasta 180 días en quitar de sus sistemas una cuenta borrada.

**Qué tienes que hacer:**
1. Contestar las tres tarjetas y mandarle al abogado la pregunta 4.
2. Probarlo en staging cuando la maestra te avise: dar de baja un restaurante de prueba, volver a abrirlo y, al día siguiente, darlo de baja otra vez (Carta pide 24 horas entre una y otra).
3. Cuando conteste el abogado, encender el borrado: es un interruptor en Railway, y la maestra te dice cuál. No borra nada ese día: a cada quien le llega su fecha por correo, con los 7 días completos.

**Si algo sale mal:** durante la espera no se pierde nada, y ese mismo interruptor detiene todos los borrados. **Lo que ya se borró no vuelve con ningún botón.** Durante unos 30 días se podrían rescatar los datos a mano de una copia de seguridad; las fotos, no.

**Tamaño:** cuatro tareas, antes del piloto; un trabajo parecido al de los aparatos autorizados [supuesto]. Empiezan cuando terminen dos que ya están encargadas: el candado contra borrados y las fotos sin uso.

---

## 1. Problema

Hoy no hay forma de irse de Carta. Ninguna pantalla ni ruta da de baja un restaurante; sólo se puede a mano, en la base. Aun así, no borra nada: marca el restaurante como inactivo y conserva todo.

Es lunes y Doña Lupe decidió cerrar La Ceiba. Quiere que su menú deje de verse, que Marisol y Ernesto dejen de poder entrar y que no queden guardados sus nombres ni lo que consumió cada mesa. Hoy tendría que escribirle a Calvin, y Calvin no tendría con qué cumplirle.

Los documentos además se contradicen: [08 §6](../../mvp/08_Security_Compliance.md) promete eliminar en 30 días, [03 §7](../../plan/03_Datos_v1.md) dice que nunca se borra y el [acuerdo del piloto](../../piloto/acuerdo.md) avisa que no promete nada. El ADR-024 dice qué corregir en cada uno.

## 2. Resultado esperado

- Un dueño se va solo, sin pedir ayuda, y sabe qué pasó con sus datos y cuándo.
- Un error, un teléfono robado o un enojo se deshacen con un toque durante la espera.
- El acuerdo y los términos pueden prometer un plazo, porque algo lo cumple.

**Señal:** cuántas bajas se piden, cuántas se deshacen y cuánto tardó cada borrado. Sale de la constancia (AC-44.19). Si nadie deshace una baja en el piloto, la espera se puede acortar; si varios lo hacen, está sirviendo.

## 3. Historia

> **US-44** — Como dueño de un restaurante, quiero darlo de baja y borrar sus datos desde mi panel, para irme cuando quiera sin depender de nadie, y poder arrepentirme si me equivoqué.

| Palabra | Qué quiere decir aquí |
|---|---|
| **Baja** | Lo que pide el dueño. Apaga el restaurante en el momento |
| **Espera** | Los días entre la baja y el borrado, en que se puede volver a abrir |
| **Borrado** | Quitar de verdad las filas y los archivos. No se deshace |
| **Constancia** | Lo único que queda: un número sin nombre, las fechas y cuántas filas se borraron |

## 4. Criterios de aceptación (EARS)

Los números de días, minutos y horas son ajustes con un solo valor para todos. Los marcados [supuesto] se cambian sin tocar el diseño.

### La baja
- **AC-44.1** — CUANDO el propietario confirme la baja, EL sistema DEBERÁ dejar de atender en ese momento a los comensales, al personal y al panel de ese restaurante, y su menú público DEBERÁ dejar de servirse en 60 s o menos.
- **AC-44.2** — SI quien pide la baja no es propietario de ese restaurante, ENTONCES EL sistema DEBERÁ responder lo mismo que con un restaurante que no existe y no cambiar nada.
- **AC-44.3** — SI hace más de 5 minutos [supuesto] que la persona entró con su cuenta, ENTONCES EL sistema DEBERÁ pedirle que entre otra vez y no cambiar nada hasta entonces.
- **AC-44.4** — SI el nombre escrito no es el del restaurante (sin contar mayúsculas, acentos ni espacios de más), ENTONCES EL sistema NO DEBERÁ dar la baja.
- **AC-44.5** — SI hay alguna mesa abierta, ENTONCES EL sistema NO DEBERÁ dar la baja y DEBERÁ decir cuáles son.
- **AC-44.6** — CUANDO el propietario abra la hoja de baja, EL sistema DEBERÁ decirle, antes de confirmar, qué se apaga en el momento, qué se borra, cuántos días pasan antes, y qué tarda más en desaparecer.
- **AC-44.7** — CUANDO se dé la baja, EL sistema DEBERÁ avisar por correo a la cuenta que la pidió y al correo del restaurante, y a operación si el restaurante recibió alguna comanda. SI un correo no sale, la baja DEBERÁ seguir en pie y el correo DEBERÁ reintentarse.
- **AC-44.8** — SI había una importación de carta esperando o en curso, ENTONCES EL sistema NO DEBERÁ empezarla ni guardar su resultado en la carta.

### La espera
- **AC-44.9** — MIENTRAS dure la espera, EL sistema DEBERÁ mostrarle sólo al propietario que está dado de baja, el día y la hora del borrado si ya se conocen, y la forma de volver a abrir.
- **AC-44.10** — CUANDO el propietario vuelva a abrir, EL sistema DEBERÁ dejar la carta, las mesas con los mismos QR, el personal con sus PIN y el historial como estaban.
- **AC-44.11** — SI el restaurante se volvió a abrir hace menos de 24 horas [supuesto], ENTONCES EL sistema NO DEBERÁ dar otra baja.
- **AC-44.12** — MIENTRAS dure la espera, EL sistema NO DEBERÁ permitir que se adelante el borrado ni que otro restaurante tome su dirección.

### El borrado
- **AC-44.13** — CUANDO llegue la fecha de borrado anunciada, EL sistema DEBERÁ quitar en 24 horas o menos todas las filas y todos los archivos de ese restaurante.
- **AC-44.14** — EL sistema NO DEBERÁ borrar ni cambiar ninguna fila ni archivo de otro restaurante al borrar uno.
- **AC-44.15** — SI el borrado se interrumpe, ENTONCES EL sistema DEBERÁ seguir solo desde donde se quedó.
- **AC-44.16** — MIENTRAS borra un restaurante, EL sistema NO DEBERÁ hacer esperar más de 1 segundo a una escritura de otro.
- **AC-44.17** — SI volver a abrir y el inicio del borrado coinciden, ENTONCES EL sistema DEBERÁ cumplir uno de los dos por completo y decirle al propietario cuál.
- **AC-44.18** — MIENTRAS el borrado esté detenido y el de ese restaurante no haya empezado, EL sistema DEBERÁ mantenerlo apagado, permitir que se vuelva a abrir y no anunciar una fecha.
- **AC-44.19** — CUANDO termine el borrado, EL sistema DEBERÁ avisar por correo a quien pidió la baja, olvidar esa dirección en 3 días o menos [supuesto] y conservar sólo una constancia sin nombres, correos ni direcciones.
- **AC-44.20** — CUANDO la base se restaure desde una copia, EL sistema DEBERÁ dejar cada restaurante como lo dejó la última baja registrada (apagado si se pidió o ya se había borrado, abierto si se volvió a abrir) en los 5 minutos siguientes al arranque, y avisar a operación. SI el almacén de archivos no responde, DEBERÁ hacerlo en los 5 minutos siguientes a que responda.
- **AC-44.24** — EL sistema NO DEBERÁ empezar a borrar un restaurante antes de que pase la espera completa desde que salió el correo con la fecha hacia su propietario (o hacia operación, si ya se había borrado una vez y una copia lo revivió). SI ese correo no sale, NO DEBERÁ borrar.
- **AC-44.25** — SI el restaurante está abierto, ENTONCES EL sistema NO DEBERÁ borrar ninguna fila ni archivo suyo, aunque exista una baja sin deshacer.
- **AC-44.26** — SI la fecha anunciada pasó hace más de 24 horas sin que el borrado empezara, o la base se restauró después del aviso, ENTONCES EL sistema DEBERÁ anunciar una fecha nueva con la espera completa.

### La cuenta
- **AC-44.21** — CUANDO una persona sin restaurantes pida borrar su cuenta y confirme entrando otra vez, EL sistema DEBERÁ quitar su registro en Carta y su cuenta de acceso.
- **AC-44.22** — SI la persona todavía tiene un restaurante, abierto o en espera, ENTONCES EL sistema NO DEBERÁ borrar su cuenta y DEBERÁ decirle por qué.

### Lo que se lleva
- **AC-44.23** — EL sistema DEBERÁ permitir al propietario descargar su carta (categorías, platillos, descripciones, precios, alérgenos y etiquetas) antes de la baja y durante la espera.

## 5. Escenarios

Doña Lupe es la dueña de La Ceiba; Marisol es mesera y Ernesto, capitán. La Fonda es otro restaurante. Es martes 12 de enero de 2027.

- **AC-44.1** · Dado La Ceiba sin mesas abiertas · Cuando Doña Lupe confirma a las 11:20 · Entonces a las 11:20 el QR de la mesa 7 dice «No encontramos esta mesa», el teléfono de Marisol deja de mostrar el piso, y a las 11:21 el menú ya no se sirve.
- **AC-44.2** · Dado que el dueño de La Fonda conoce el identificador de La Ceiba · Cuando pide su baja · Entonces recibe «No encontramos lo que buscas» y La Ceiba sigue abierta.
- **AC-44.3** · Dado que Doña Lupe entró a su panel hace tres días · Cuando toca «Dar de baja» · Entonces Carta le pide entrar otra vez; si cierra esa ventana, no pasó nada.
- **AC-44.4** · Dado el campo del nombre · Cuando escribe «la ceiba» · Entonces vale; con «La Ceibita», el botón no da la baja.
- **AC-44.5** · Dado que la mesa 3 pidió y no ha pagado · Cuando Doña Lupe intenta la baja · Entonces lee «Primero cierra la mesa 3» con un enlace a Pedidos, y la mesa 3 no nota nada.
- **AC-44.6** · Dado la hoja de baja · Cuando la abre con el borrado encendido · Entonces lee «Se borra 7 días después de avisarte por correo», la lista de lo que se borra y «Las copias de seguridad lo conservan unos 30 días más». Con el borrado detenido, en lugar del plazo lee «Te avisaremos antes de borrarlo».
- **AC-44.7** · Dado que el servicio de correo está caído · Cuando Doña Lupe da la baja y Carta se reinicia una hora después · Entonces la baja sigue hecha, los correos salen cuando el servicio vuelve y los 7 días se cuentan desde ahí.
- **AC-44.8** · Dado que Doña Lupe subió un PDF y la importación espera · Cuando da la baja · Entonces no se convierte, y si ya se estaba convirtiendo, el resultado no llega a la carta.
- **AC-44.9** · Dado La Ceiba en espera · Cuando Doña Lupe abre su panel · Entonces ve «La Ceiba está dada de baja», «Se borra el martes 19 de enero a las 11:20» y «Volver a abrir»; Ernesto, en la app del personal, sólo ve que su aparato no está autorizado.
- **AC-44.10** · Dado La Ceiba en espera desde el martes · Cuando Doña Lupe vuelve a abrirla el miércoles · Entonces el QR pegado en la mesa 7 funciona, Marisol entra con el PIN de siempre y el historial está completo. Si la abre el sábado, además tiene que autorizar otra vez los teléfonos del personal: esa autorización vence a los 3 días sin uso.
- **AC-44.11** · Dado que Doña Lupe volvió a abrir a las 19:00 · Cuando quien tiene su teléfono robado pide otra baja a las 19:05 · Entonces Carta la niega hasta el día siguiente a las 19:00.
- **AC-44.12** · Dado La Ceiba en espera · Cuando otro dueño crea un restaurante llamado La Ceiba · Entonces le toca una dirección distinta, y la de Doña Lupe sigue guardada.
- **AC-44.13** · Dado que la fecha anunciada era el martes 19 a las 11:20 · Cuando pasa el miércoles 20 a las 11:20 · Entonces no queda ninguna fila ni archivo de La Ceiba.
- **AC-44.14** · Dado La Ceiba y La Fonda con historial · Cuando se borra La Ceiba · Entonces cada tabla de La Fonda tiene las mismas filas, con el mismo contenido.
- **AC-44.15** · Dado un borrado a la mitad · Cuando Carta se reinicia por un despliegue · Entonces sigue con lo que faltaba y termina.
- **AC-44.16** · Dado un restaurante con 24 meses de historial borrándose · Cuando en La Fonda confirman una orden · Entonces la espera es la de siempre.
- **AC-44.17** · Dado que son las 11:20 del martes 19 · Cuando Doña Lupe toca «Volver a abrir» en el segundo en que empieza el borrado · Entonces La Ceiba vuelve completa, o lee «Ya se está borrando».
- **AC-44.18** · Dado que el abogado no ha contestado y el borrado está detenido · Cuando Doña Lupe da la baja · Entonces lee «Tus datos quedan guardados, sin usarse. Te avisaremos antes de borrarlos», ninguna fecha, y puede volver a abrir aunque pasen tres meses.
- **AC-44.19** · Dado el borrado terminado · Cuando operación mira la constancia · Entonces ve un número, tres fechas y un total de filas, y nada que diga «La Ceiba».
- **AC-44.20** · Dado que La Ceiba se dio de baja el martes 12 y la base se pierde el jueves 14 · Cuando Calvin restaura la copia del lunes 11 · Entonces La Ceiba sale abierta en esa copia y Carta la apaga sola en 5 minutos y le avisa. Si en cambio Doña Lupe la había vuelto a abrir el miércoles y la copia es del martes por la noche, sale apagada y Carta la abre.
- **AC-44.24** · Dado que La Ceiba se dio de baja en enero con el borrado detenido · Cuando Calvin lo enciende el 1 de marzo · Entonces Doña Lupe recibe «Tus datos se borran el 8 de marzo» y ese día 1 no se borra nada. Si su dirección rechaza el correo, tampoco se borra el 8: operación recibe el caso.
- **AC-44.25** · Dado que alguien reabrió La Ceiba a mano en la base y olvidó cerrar la baja · Cuando llega la fecha · Entonces no se borra ni una foto, y la baja queda como deshecha.
- **AC-44.26** · Dado que la fecha era el martes 19 y Carta estuvo caída hasta el jueves 21 · Cuando vuelve · Entonces no borra La Ceiba ese jueves: Doña Lupe recibe otro correo con el jueves 28, y hasta entonces puede volver a abrir.
- **AC-44.21** · Dado que La Ceiba ya se borró, era su único restaurante y no tiene el panel abierto en otra pestaña · Cuando Doña Lupe pide borrar su cuenta y entra otra vez · Entonces su cuenta desaparece y, si vuelve, empieza de cero.
- **AC-44.22** · Dado La Ceiba en espera · Cuando pide borrar su cuenta · Entonces lee «Podrás borrar tu cuenta cuando se borre La Ceiba»: sin cuenta no podría volver a abrir.
- **AC-44.23** · Dado la hoja de baja · Cuando toca «Descargar mi carta» · Entonces recibe un archivo con sus 22 platillos que abre en Excel con los acentos bien.

## 6. Los pasos y la marcha atrás

```mermaid
flowchart LR
    A[Abierto] -->|El dueño da la baja| B[Apagado, en espera]
    B -->|Volver a abrir| A
    B -->|Llega la fecha anunciada| C[Borrándose]
    C --> D[Borrado: queda la constancia]
```

| Momento | Qué pasa | ¿Se deshace? |
|---|---|---|
| La baja | Todo se apaga. Nada se borra | Sí, con «Volver a abrir» |
| La espera | Los datos siguen, sin usarse. Con el borrado detenido no hay fecha; al encenderlo, cada quien recibe la suya por correo, 7 días después | Sí |
| Empieza el borrado | Primero el historial, por partes; después lo demás y los archivos | **No** |
| 30 días después | Las copias de seguridad ya no lo traen | No |

**Para detener todo:** el interruptor `BAJA_BORRADO_ENCENDIDO`, en Railway. Apagado, no se empieza ni se continúa ningún borrado, y las bajas siguen funcionando. Un restaurante que ya se estaba borrando se queda a la mitad: apagado, y sin poder volver a abrir.

**Si se publica una versión con un error:** *Rollback* en Railway. La versión anterior entiende un restaurante apagado y lo mantiene apagado, pero no tiene el botón para volver a abrirlo ni sigue borrando. Las dos cosas regresan con la versión corregida; si alguien no puede esperar, el ADR trae la sentencia para reabrirlo a mano.

## 7. Amenazas

| # | Quién y qué | Qué lo frena | Qué queda |
|---|---|---|---|
| 1 | **Ladrón con el teléfono desbloqueado de Doña Lupe** | La espera, el correo y volver a abrir desde cualquier otro aparato. Con mesas abiertas la baja no procede | Tiene que ir cerrando mesas una por una, algo que ya puede hacer hoy. La Ceiba está apagada hasta que Doña Lupe lo note y entre |
| 2 | El mismo ladrón insiste cuando ella vuelve a abrir | 24 horas sin otra baja (AC-44.11). En ese tiempo ella cierra la sesión de ese teléfono en su cuenta de Google, y la baja pide entrar otra vez | — |
| 3 | El ladrón pide borrar también la cuenta, para que nadie pueda deshacer | No se puede durante la espera (AC-44.22) | — |
| 4 | El ladrón cambia antes el correo del restaurante, para que el aviso le llegue a él | El aviso va también a la cuenta con que se entró, que no se cambia en Carta | Ese correo llega también al teléfono robado; por eso el aviso no es la única defensa |
| 5 | **Socio enojado que comparte la cuenta** | La espera, y el aviso a operación | Los dos entran con la misma cuenta: Carta no los distingue. En la v1 cada restaurante tiene un propietario |
| 6 | Alguien robó la sesión con código metido en una página, sin tener la cuenta | La baja mira cuándo se entró de verdad con la cuenta. Renovar una sesión robada no debería cambiar esa hora: T-4.48 lo prueba | Lo que ya cubre la Spec 005 |
| 7 | Un dueño prueba con el identificador de otro restaurante | La respuesta es la de uno que no existe (AC-44.2) | — |
| 8 | **Un error nuestro borra el restaurante equivocado** | Cada sentencia exige además una baja viva, una fecha anunciada que ya llegó y que el restaurante siga apagado | Un error en esa condición. Por eso la prueba compara todas las tablas de los demás |
| 9 | Una copia vieja revive a un restaurante borrado | Un registro de bajas fuera de la base, que puede apagar y volver a abrir, nunca borrar; y las fechas de una copia no valen (AC-44.20, AC-44.26) | Si se pierden a la vez la base y el almacén de archivos, nadie lo recuerda. Si el almacén falla justo al volver a abrir y después se restaura una copia, un restaurante abierto sale apagado: su dueño lo vuelve a abrir |
| 10 | Alguien crea y borra restaurantes para saltarse los topes de la cuenta | En espera siguen contando para el tope de 3 y para la cuota diaria de importaciones | Con 7 días de espera, 3 restaurantes por semana y cuenta |
| 11 | Alguien crea cuentas y da bajas para agotar los correos del día | Un tope aparte, de 10 al día [supuesto], que no toca el de las alertas de comandas. Lo que no cabe sale al día siguiente, primero los restaurantes con más comandas | Con muchas cuentas falsas, el aviso de una baja real puede tardar días. Su fecha de borrado se corre con él, así que nadie pierde espera |
| 12 | El ladrón, ya con el restaurante apagado, da de baja los teléfonos del personal para que volver a abrir no sirva | En espera el panel no deja tocar nada más. **Hoy sí dejaría:** esa ruta no mira si el restaurante está activo (§10) | — |

### Quién puede encender cada freno, y a quién deja fuera

- **«Hay mesas abiertas».** En la variante cómoda, alguien de fuera puede abrir una mesa con el QR y estorbarle la baja a Doña Lupe. Ella la libera con un toque o cambia a la variante con llave. Deja fuera a la dueña unos minutos, nunca a un comensal.
- **«Entra otra vez».** Nadie de fuera lo provoca. Deja fuera a quien ya no tiene acceso a su cuenta: ése escribe a Carta, como hoy.
- **Las 24 horas.** Sólo las enciende un propietario al volver a abrir. Deja esperando un día a quien de verdad quiere irse.
- **El interruptor del borrado.** Sólo Calvin.

### Un sábado a las 21:00

*Con ataque.* La Ceiba está llena y le roban el teléfono a Doña Lupe. El ladrón intenta la baja: hay ocho mesas abiertas y no puede. Si las cierra una por una, los meseros ven desaparecer sus mesas. Cuando logra la baja, Doña Lupe entra desde el teléfono de Ernesto, toca «Volver a abrir» y La Ceiba atiende otra vez, protegida hasta el domingo a esa hora. Las mesas que el ladrón cerró hay que abrirlas de nuevo; sus órdenes siguen en el historial.

*Sin ataque.* La Ceiba está llena y esa noche toca borrar otro restaurante con dos años de historial. Se midió: una escritura típica de los demás tarda lo mismo, unos 6 ms, y la más lenta tardó 91 ms (§10). Nadie lo nota.

## 8. Preguntas abiertas

Tres, y ninguna se puede resolver sin Calvin. Los identificadores E3, E4 y E5 están libres en el registro; la maestra crea las tarjetas.

**[ACLARAR-1 → tarjeta E3] ¿Cuántos días hay para arrepentirse?**
*Escenario:* el sobrino de Doña Lupe juega con su teléfono un domingo y da de baja La Ceiba. Ella lo descubre el martes, cuando abre.

| Opción | Qué pasa con La Ceiba | En contra |
|---|---|---|
| Nada: se borra en el momento | Se perdió. Para recuperarla, la maestra la saca a mano de una copia de seguridad | Es lo que dijiste para lo gratuito, pero un toque equivocado no tiene regreso |
| **7 días (recomendada)** | Vuelve a abrir el martes y todo está ahí | Los datos viven una semana más |
| 30 días | Igual, con más margen | Es lo que dijiste para lo de paga. Quien quiere irse espera un mes |

Por qué 7 [supuesto]: cubre a quien sólo abre los fines de semana. Es un número, no un diseño: cuando existan los planes, cada uno puede tener el suyo. El mínimo es 1 día, porque de esa espera dependen los topes por cuenta (ADR-024 §2).

**[ACLARAR-2 → tarjeta E4] ¿Se borra antes de que conteste el abogado?**
*Escenario:* el piloto empieza, el abogado no ha contestado y un restaurante se da de baja.
- **No, se queda apagado y guardado (recomendada).** El [art. 24](https://www.diputados.gob.mx/LeyesBiblio/pdf/LFPDPPP.pdf) de la ley dice que cancelar un dato «dará lugar a un periodo de bloqueo tras el cual se procederá a la supresión». Si aplica a esta baja, borrar a los 7 días podría ser demasiado pronto. Guardar de más se corrige borrando; borrar de más no se corrige.
- **Sí, se borra a los 7 días.** Cumple lo que el dueño pidió desde el primer día. En contra: si había que guardar algo, ya no existe.

Mientras esté en «no», el restaurante apagado sigue ocupando disco y su dueño no puede borrar su cuenta desde el panel: tendría que escribirle a Carta. Al encenderlo no se borra nada ese día; cada quien recibe su fecha con la espera completa.

En las dos se construye lo mismo. Si el abogado dice «guárdalo N meses», la espera pasa a ser de N meses. Si dice «borra a las personas y conserva los importes», hace falta una tarea más, chica, antes de encender el borrado (ADR-024 §5).

**[ACLARAR-3 → tarjeta E5] ¿Qué se lleva el dueño?** (cierra el hueco P9 del acuerdo del piloto)
*Escenario:* Doña Lupe se va a otro sistema y tiene que capturar sus 22 platillos.
- **Su carta en un archivo (recomendada).** Es lo que le costó trabajo y lo que el acuerdo ya dice que recibe. Las fotos no van: las subió ella.
- **Su carta y el consumo de cada día.** Útil para sus cuentas. En contra: es otra lectura cara de la base, y habría que explicar por qué no cuadra con su caja, porque Carta no cobra.
- **Nada.** Una pantalla menos. En contra: 03 §7 y el acuerdo prometen una exportación.

### Datos por conseguir

| Dato | Cómo se consigue |
|---|---|
| Cuánto hay que guardar y qué | Abogado, pregunta 4. Añadirle: «¿Una baja que pide el restaurante es una *cancelación* del art. 24, o el fin de un contrato? Si hay que guardar bloqueado, ¿puede volver a abrir mientras tanto?» |
| Qué plan de Sentry se usa (guarda 30 o 90 días los errores) | Calvin, en Sentry → **Settings → Subscription** |
| Cuánto guarda Anthropic el PDF de la carta | Hueco H4 del [inventario](../../legal/inventario-de-datos.md) |
| Si el ciclo de vida del bucket de respaldos deja alguno más de 30 días | Pendiente P9 de [`restauraciones.md`](../../plan/perf/restauraciones.md) |
| Cuántos días tarda un dueño en notar una baja que no quiso | El piloto: de la constancia, los días entre la baja y volver a abrir |

## 9. Tareas propuestas

IDs provisionales, desde T-4.47. Migración `0017` o la siguiente libre. **Nada se empieza hasta que Calvin apruebe.**

```mermaid
flowchart LR
    X[T-4.38 Candado] --> A[T-4.47 El motor de borrado]
    Y[T-4.44 Fotos sin uso] --> C
    A --> B[T-4.48 Dar de baja y volver a abrir]
    B --> C[T-4.49 Borrar solo, archivos y copias]
    B --> D[T-4.50 Las pantallas]
    C --> E{Staging: Calvin prueba}
    D --> E
    E --> F[El abogado contesta: se enciende en producción]
```

### T-4.47 — El motor que borra un restaurante sin tocar a otro
**Depende de:** esta spec aprobada y T-4.38 en `master` · **Carriles:** A (`migrations/`, `app/db/models.py`) y D (`app/services/borrado.py`, nuevo) · **Modelo:** Opus `xhigh` (decisión 10: migración, concurrencia y un borrado que no se deshace) · **Cuándo:** antes del piloto
**Criterios:** AC-44.14, AC-44.15, AC-44.16, AC-44.25

**Problema:** con el candado de T-4.38 abierto, borrar una mesa con una orden confirmada **sigue fallando**: la detiene la regla de que lo confirmado no se toca (INV-3), también en cascada. Se comprobó (§10). Lo mismo detendrá la purga de 24 meses de 03 §7.

**Entregable:**
1. Migración, sólo de expansión: `baja_restaurante` (ADR-024 §3) con sus CHECK y un índice único de «una baja viva por restaurante», y `fn_orden_bloqueada_no_se_borra` y `fn_item_orden_inmutable` dejan pasar un **DELETE** con la puerta de T-4.38 abierta. Un UPDATE, nunca.
2. `borrado.py`, sin FastAPI: `borrar_un_lote(baja)` quita 100 sesiones por transacción, con las claves de idempotencia de sus comensales, y al acabar el resto del restaurante. **Las tres condiciones van dentro de cada sentencia**, no sólo antes: baja viva, fecha anunciada que ya llegó y restaurante apagado.
3. La función que borra un lote de sesiones se puede usar sola: es la que necesitará la purga de 24 meses, que **no** se construye aquí.
4. `tests/integration/test_borrado_fisico.py`: `borrado.py` entra como el único módulo de `app/` que abre la puerta. `baja_restaurante` entra en la lista con candado de 03 §5.1.

**Fuera de alcance:** rutas, pantallas, archivos y el trabajo periódico.
**Verificar:** `uv run pytest tests/integration/test_borrado_restaurante.py tests/integration/test_borrado_fisico.py` con dos restaurantes que tengan filas en **todas** las tablas. La lista sale del catálogo de PostgreSQL: una tabla nueva sin clasificar hace fallar la prueba. Compara la huella de cada tabla ajena antes y después, con un corte a la mitad. Mutaciones: quitar cada una de las tres condiciones, dejar pasar un UPDATE con la puerta abierta, y no reanudar. `upgrade` y `downgrade` sobre la semilla.
**Marcha atrás:** revertir el PR; el motor no lo llama nadie todavía. `downgrade` regresa las dos funciones.

### T-4.48 — Dar de baja, volver a abrir y borrar la cuenta (servidor)
**Depende de:** T-4.47 · **Carriles:** B (`app/api/admin/`, `app/services/bajas.py`, `app/core/firebase.py`) · **Modelo:** Opus `xhigh` (credenciales y concurrencia) · **Cuándo:** antes del piloto
**Criterios:** AC-44.1 a AC-44.5, AC-44.8 a AC-44.12, AC-44.17, AC-44.18, AC-44.21, AC-44.22, AC-44.23

**Entregable:**
1. Las rutas del ADR-024 §4. `_visibles_para` **no cambia**: un restaurante en espera sigue siendo 404 en todas las demás rutas, y sólo se ve en la lista de bajas de su propietario. `aparatos.restaurante_del_propietario` sí cambia: hoy no mira `activo`.
2. `IdentidadFirebase` entrega la hora de `auth_time`, que ya se valida. La baja y el borrado de la cuenta exigen 5 minutos o menos (401 `ENTRA_OTRA_VEZ`).
3. La baja, en una transacción: el restaurante `FOR UPDATE`, que no se haya vuelto a abrir hace menos de 24 h (`deshecha_en`), las mesas abiertas (409 `MESAS_ABIERTAS` con sus números), `activo = false`, la fila de la baja y las importaciones en espera o en curso como fallidas. Después del `commit`, el menú se invalida y se purga.
4. Repetir la petición devuelve la misma baja, sin otra ni otro correo. Es la única ruta de siempre que contesta algo distinto de 404 en la espera, y sólo a su propietario.
5. **La importación que se cuela** (§10): `procesador.tomar` sólo toma las de restaurantes activos, y crear, reintentar y confirmar vuelven a mirar `activo` después de su candado.
6. La carta en CSV con BOM, sin fórmulas ejecutables (una celda que empieza con `=`, `+`, `-` o `@` va precedida de un apóstrofo).
7. Ajustes con cotas: `BAJA_DIAS_ESPERA` (7, mínimo 1) y `BAJA_BORRADO_ENCENDIDO` (apagado por omisión), que `scripts/railway.py` vigila.

**Verificar:** `uv run pytest tests/integration/test_bajas.py tests/integration/test_aislamiento.py tests/integration/test_admin_eventos.py`, con las carreras en dos sesiones reales: dos bajas a la vez, baja contra una mesa que se abre, y volver a abrir contra el inicio del borrado. Una prueba recorre **todas** las rutas de las tres audiencias, también las de escritura y con identificadores reales del restaurante en espera, y exige lo mismo que con uno inexistente. Otra comprueba que renovar el token de Firebase no cambia `auth_time`. Mutaciones: aceptar un `auth_time` viejo, no contar las mesas abiertas, contar las 24 h desde la baja, y que el procesador tome una importación de un restaurante apagado.
**Marcha atrás:** revertir el PR. Quien esté en espera se queda apagado; se reabre con la sentencia del ADR, nunca sólo con `activo = true`.

### T-4.49 — Que se borre solo, con sus archivos, y que una copia no lo reviva
**Depende de:** T-4.47, T-4.48 y T-4.44 (su cola de archivos y la purga del borde) · **Carriles:** D (`sesion.TrabajoPeriodico`, `app/services/assets.py`) e I (`deploy/`) · **Modelo:** Opus `xhigh` (no se deshace) · **Cuándo:** antes del piloto
**Criterios:** AC-44.7, AC-44.13, AC-44.18, AC-44.19, AC-44.20, AC-44.24, AC-44.25, AC-44.26

**Entregable:**
1. Los pasos del ADR-024 §7 en `TrabajoPeriodico`, en ese orden y cada uno con su guarda: comparar con el registro, corregir, fechas y avisos, y borrar durante 60 s por vuelta como mucho [supuesto].
2. **Las fechas** nacen cuando el correo que las anuncia sale, y dejan de valer en los casos de la tabla del ADR-024 §2. El cambio de base se anota en el registro (§6), sin usuario ni contraseña, y no va al log.
3. **Los correos:** por el camino de `alertas.py`, con sus reglas (ninguna dirección en registros ni en Sentry, el nombre citado) y **su propio tope**. Cada aviso tiene su sello: lo que falló o no cupo se reintenta. Una dirección rechazada para siempre va a operación.
4. **Los archivos**, por prefijo en los dos buckets (`platillos/<id>/`, `originales/<id>/`, `importaciones/<id>/`) y **sólo cuando la fila de `restaurante` ya no existe**: `Almacen` aprende a listar y a borrar en grupo, y las fotos públicas se purgan del borde. **El registro** (ADR-024 §6) usa el mismo almacén: un objeto por paso, sin sobrescribir. Y la purga periódica de `clave_idempotencia`, que hoy sólo corre cuando alguien escribe.
5. Los documentos: 03 §5 y §7, 08 §6.5, el inventario, el aviso, los términos, el acuerdo y la regla dura 9 (la lista está en el ADR). En `deploy/README.md` §8.8 se **amplía** la fila «Pidió que se borraran sus datos», sin añadir otra: ese tramo no crece.

**Verificar:** `uv run pytest tests/integration/test_borrado_programado.py tests/unit/test_guia_recuperacion.py` con dos workers reales y `SIGKILL` a mitad de un lote; el almacén caído al borrar y al escribir el registro; el correo caído durante toda la espera; y una restauración de verdad en otra base: volcar, dar de baja, restaurar y ver que se apaga sola. El registro se recorre renglón por renglón de la tabla del ADR-024 §6, con dos bajas del mismo restaurante y copias de antes, de en medio y de después. Mutaciones: empezar sin registro, borrar archivos con el restaurante vivo, aceptar una fecha anterior al último cambio de base, mover la fecha en un reinicio sin cambio de base, que «terminada» le gane a «deshecha», borrar sin que el correo saliera, conservar el sello al detener el borrado, que borre un worker que no ha comparado, y que una baja deshecha apague al restaurarse.
**Marcha atrás:** apagar el interruptor. Lo borrado no vuelve.

### T-4.50 — Las pantallas de la baja
**Depende de:** el contrato de T-4.48 · **Carriles:** C (`frontend/src/admin/ajustes/`, `frontend/src/admin/acceso/`) · **Modelo:** Sonnet `high` · **Cuándo:** antes del piloto
**Criterios:** AC-44.4, AC-44.5, AC-44.6, AC-44.9, AC-44.18, AC-44.21, AC-44.22, AC-44.23

**Entregable:**
1. La sección al final de Ajustes y su hoja: qué se apaga, qué se borra y cuándo, qué no; descargar la carta; entrar otra vez; escribir el nombre. El botón no es rojo ni grande: es la última cosa de la pantalla.
2. La pantalla de la espera, con la fecha en la zona del restaurante si la hay, «Volver a abrir» y la descarga. Con el borrado detenido, el texto sin fecha. Con varios restaurantes, los demás siguen igual.
3. «Borrar mi cuenta» en «Tu cuenta», sólo sin restaurantes.
4. `proveedor.ts` aprende a reautenticar (ventana de Google o enlace por correo) y a borrar la cuenta. El enlace por correo vuelve en otra pestaña: la hoja se retoma ahí, sin guardar el nombre escrito.
5. Al dar la baja o borrar la cuenta se limpia lo que el panel guarda en el navegador de ese restaurante.
6. El prototipo no trae esta pantalla (se revisó `prototipo/js/admin-*.jsx`): **antes de programar, tres capturas para Calvin**.

**Verificar:** `npm --prefix frontend test && npm --prefix frontend run build && node frontend/scripts/presupuesto.mjs`; un guion de Chromium que da de baja La Ceiba, la vuelve a abrir y comprueba que el QR funciona otra vez.
**Marcha atrás:** revertir el PR; la sección desaparece y las rutas quedan sin uso.

**Sólo si el abogado lo pide, T-4.51 — Conservar los importes sin nombres.** Opus `xhigh`, después de T-4.47. Se especifica con su respuesta en la mano (ADR-024 §5).

## 10. Qué se comprobó, y cómo

El 23 de diciembre de 2026, en PostgreSQL 16.16 local (4 núcleos), con guiones fuera del repositorio y sobre la migración `0015` de la rama de T-4.38. La siembra usa `scripts/sembrar_carga.py` más un historial sintético: un restaurante con **24 meses y 50 mesas atendidas al día (2,008,903 filas)** y cuatro con 6 meses y 20 al día (209,778 filas cada uno). El volumen del grande se parece al «grande» de [`2026-11-14-disco-e-historial.md`](../../research/2026-11-14-disco-e-historial.md) (4,500 visitas al mes). Mientras se borraba, otros cuatro restaurantes escribían órdenes sin parar.

| Qué se midió | Sin borrar | Por lotes de 100 mesas | Todo en una transacción |
|---|---|---|---|
| Cuánto tarda el grande | — | **133 s** (361 lotes; lote típico 356 ms, el peor 604 ms) | 129 s |
| Escritura de otro restaurante, típica | 5.7–6.3 ms | 5.8 ms | 9.2 ms |
| El 1 % más lento | 8.8–11.8 ms | 12.4 ms | 18.8 ms |
| La más lenta de todas | 13.6–14.8 ms | 90.5 ms | 206 ms |
| Si se corta | — | Se pierde un lote y sigue | Se pierde todo y empieza de cero |

- **Lo ajeno queda intacto.** Se comparó el contenido de 29 tablas antes y después, con un corte a la mitad (conexión terminada tras el quinto lote): 211,764 filas de otros restaurantes, cero diferencias, sin contar las cuatro mesas donde escribían los robots.
- **No queda nada propio:** la misma comparación mira la tabla entera al final.
- **Los candados** son de fila (`RowExclusiveLock` y `RowShareLock` en las tablas): no frenan las lecturas ni a otro restaurante.
- **La puerta de T-4.38 no basta.** Con ella abierta, `DELETE FROM sesion_grupal` falla con «La orden está confirmada y no se puede borrar (INV-3)». Quitar antes la confirmación tampoco sirve: choca con «una orden viva por persona» en cuanto alguien pidió dos rondas. **Eso ya afecta a la semilla:** con una orden confirmada en La Ceiba, `scripts/seed.py` sale con error y no la recrea.
- **La Ceiba recién sembrada son 73 filas.** Se borra en un lote.
- **Qué ve cada quien con el restaurante apagado** (prueba suelta contra la API): escanear, 404 «No encontramos esta mesa»; el menú, 404; pedir, la cuenta y el estado, 410 «La mesa se cerró»; el personal, 403 «Este aparato no está autorizado»; el panel, 404 y la lista vacía, salvo los aparatos del personal (abajo).
- **Una comanda que estaba abierta se queda «abierta»** dentro de una mesa cerrada: nadie la ve ni la termina. Por eso la baja exige mesas cerradas (regla dura 8).
- **Dos sitios no miran si el restaurante está activo** (comprobado contra el código de esta rama). Una subida de PDF que ya había pasado su revisión se guarda después de la baja, y el procesador la toma: se mandaría a convertir, con su costo. Y con el restaurante apagado, el propietario todavía puede ver y dar de baja los aparatos del personal. T-4.48 cierra los dos.
- **Las claves de idempotencia sólo se purgan cuando alguien escribe** (leído en `orden.py` y `llamadas.py`): con todo apagado se quedarían. T-4.49 lo corrige.

**Lecturas en frío antes de entregar,** dos como Calvin y tres para romper el diseño. La que hizo de Calvin leyó sólo la primera página: decía «siete días después se borra» y la tarjeta E4 recomendaba lo contrario; se reescribió. La que intentó romper el diseño encontró ocho fallos graves en tres vueltas. Entre ellos: reabrir a mano acababa borrando las fotos, encender el interruptor borraba sin avisar, y una copia tomada durante la espera borraba un restaurante que ya se había vuelto a abrir. De ahí salen la fecha que nace del correo y AC-44.24, AC-44.25 y AC-44.26. **Los arreglos de la última vuelta no los ha leído nadie más.**

**La sentencia para reabrir a mano** se probó en los tres casos: en espera abre; a medio borrar o sin baja, no cambia nada.

**No se comprobó:** el borrado en R2, los correos, que renovar el token conserve `auth_time`, la reautenticación en Safari, PostgreSQL 18 ni la máquina de Railway. Los tiempos son de esta máquina; en Railway hay que medirlos en staging.

## 11. Fuera de alcance

- La purga de 24 meses del historial: comparte el motor y va en su propia tarea.
- Dar de baja por alguien que perdió su cuenta: lo hace Calvin a mano, después de comprobar quién es.
- Pasarle el restaurante a otro dueño, pausarlo por vacaciones o tener varios propietarios.
- Planes, cobros y reembolsos.
- Atender la petición de borrado de un comensal o de un mesero (preguntas 5 y 13 del abogado).
- Descargar las fotos, el personal o el historial.

## 12. Impacto en el plan (propuesta)

Al aprobar: US-44 y sus criterios entran en 01 §6 y en el PRD; las tareas, en 04 §8; `baja_restaurante`, la excepción de INV-3 y la retención, en 03; las rutas y las dos variables, en 02 y 05. El ADR-024 enmienda la regla dura 9 y 03 §7. **Orden sugerido:** después de T-4.38 y T-4.44, que usan el mismo carril.

## 13. Lecturas que Calvin aprueba con la tarjeta E3

1. «De inmediato» se lee como «se apaga de inmediato y se borra después de la espera», también para lo gratuito.
2. Con mesas abiertas no hay baja: primero se cierran. No hay botón para cerrarlas todas de golpe.
3. No hay forma de adelantar el borrado durante la espera, ni pidiéndolo.
4. Tras volver a abrir pasan 24 horas antes de poder dar otra baja.
5. Se borra también el historial de consumo, con importes. No se guarda una versión sin nombres salvo que el abogado lo pida.
6. Los meseros no reciben ningún aviso: su app deja de abrir. Avisarles le toca al dueño.
7. La dirección (`la-ceiba`) queda libre al borrarse, como hoy cuando un dueño la cambia. Los QR no la llevan, así que un QR viejo nunca abre el menú de otro.
8. Carta guarda la dirección con que el dueño entra mientras dura la baja, para poder avisarle, y la olvida al volver a abrir o al terminar. Hoy no la guarda nunca. **Si ese correo no sale, no se borra**, y el caso llega a operación.
9. Borrar la cuenta es un acto aparte, después del borrado. El correo de «ya se borró» trae el enlace.
10. Los reportes de semanas pasadas bajan al borrar un restaurante: sus números ya no están.
