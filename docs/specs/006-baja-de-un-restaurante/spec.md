# Spec 006 — Dar de baja un restaurante

**Fecha:** 2026-12-23 · **Estado:** borrador · **Pedida por:** Calvin (tarjeta E2; respuestas del 12 de noviembre de 2026, 04 §11) · **Historia:** US-44 (nueva) · **ADR:** [ADR-024](../../mvp/adr/ADR-024-baja-de-un-restaurante.md) (propuesta) · **Insumo:** mediciones del 23 de diciembre de 2026 (§10)

Nada de este documento es asesoría legal. Lo que depende de la ley va marcado y lo contesta el abogado ([pregunta 4](../../legal/preguntas-para-el-abogado.md)).

---

## 0. En una página

**Qué cambia.** Doña Lupe, la dueña de La Ceiba, podrá dar de baja su restaurante desde su panel, sin pedírtelo. Te lo propongo en dos etapas:

| Etapa | Cuándo | Qué hace |
|---|---|---|
| **1. Apagar** | Antes del piloto | En ese minuto dejan de funcionar el menú, los QR, los meseros y los pedidos. No se borra nada: puede volver a abrir y encuentra todo igual |
| **2. Borrar** | Cuando conteste el abogado | A quien se dio de baja le llega un aviso con la fecha y unos días para arrepentirse. Después se borran de verdad sus datos y sus fotos y, si lo pide, su cuenta |

Darse de baja es irse, no tomarse vacaciones. Cuando exista la etapa 2, se borrará todo lo que siga dado de baja, aunque el dueño no lo haya pedido aparte. Siempre con aviso y con días para volver a abrir.

**La etapa 1 todavía no cumple lo que pediste.** Dijiste que lo gratuito se borra todo de inmediato. Con la etapa 1 se *apaga* de inmediato, pero **no se borra nada: ni los datos ni la cuenta**. Es por dos motivos:
1. **No sabemos qué hay que guardar.** La ley habla de conservar los datos un tiempo antes de borrarlos, y falta que el abogado diga si eso aplica aquí. Lo que se guardó de más se puede borrar luego. Lo que se borró de más no vuelve.
2. **Su respuesta puede cambiar el trabajo.** Borrar bien son unas tres tareas más. Si las hacemos hoy, no las podríamos encender hasta que conteste, y quizá habría que rehacerlas.

**¿Y si un dueño te dice «borren mis datos ya»?** Que te lo pida por escrito. Le contestas tres cosas: su petición queda anotada, su restaurante queda apagado y sus datos dejan de usarse, y todavía **no le puedes dar una fecha de borrado**. Cuando exista el botón, lo apaga él; mientras no exista, pídele la orden a la maestra y la corres tú. No prometas más: el acuerdo del piloto dice hoy que no hay plazo, y que el historial no se borra hasta que tú apruebes cómo hacerlo. Contéstale pronto aunque no puedas borrar: para los datos personales la ley da 20 días hábiles para responder (así está en el borrador del [aviso de privacidad](../../legal/aviso-de-privacidad.md); lo confirma el abogado). Si un caso no puede esperar, lo decides tú, con el abogado.

**Qué verá Doña Lupe:**
1. En **Ajustes**, al final: «Dar de baja La Ceiba». Si hay mesas abiertas, Carta le dice cuáles y no sigue hasta que las cierre.
2. Una hoja que dice qué se apaga y que nada se borra todavía, con un botón para descargar su carta.
3. Entra otra vez con su cuenta y escribe el nombre del restaurante.
4. Le llega un correo: «Tu restaurante se dio de baja. ¿No fuiste tú? Vuelve a abrirlo».
5. Su panel dice «Tus datos quedan guardados, sin usarse. Te avisaremos antes de borrarlos», con el botón **Volver a abrir**.

**Qué tienes que decidir: una tarjeta, E3.** ¿Primero apagar, y borrar cuando conteste el abogado?

| Opción | Qué pasa | En contra |
|---|---|---|
| **(a) Sí, en dos etapas. La recomiendo** | El botón está listo para el piloto. El borrado se hace con la respuesta del abogado | Mientras tanto, quien quiera que se borren sus datos tiene que escribirte, y no le puedes dar fecha |
| (b) Todo antes del piloto, con borrado a los 7 días | Se acerca más a lo que pediste | Unas tres tareas más antes del piloto. Y si había que guardar algo, ya no existe |
| (c) Otra cosa | Me dices cuál | |

**Por qué ninguna opción borra en el momento:** quien tenga en la mano el teléfono desbloqueado de Doña Lupe puede pasar todas las confirmaciones, porque el correo llega ahí mismo y Google no siempre vuelve a pedir la contraseña. Sin unos días de espera, La Ceiba se perdería en un minuto. Cuántos días, y si lo de paga lleva los 30 que dijiste, te lo preguntaré con la respuesta del abogado.

**Con (a) apruebas la etapa 1 completa.** De lo que decidí por ti, lo que más se nota: con mesas abiertas no hay baja; después de volver a abrir hay que esperar 24 horas para otra baja; y la carta se descarga sin fotos ni ventas. Hay cinco cosas más en §13; ninguna borra nada ni cuesta dinero.

**Qué tienes que hacer:**
1. Contestar E3.
2. Mandarle al abogado la [pregunta 4](../../legal/preguntas-para-el-abogado.md): qué datos hay que guardar de un restaurante que se va, y cuánto tiempo.
3. Decidir cuál es el correo de contacto de Carta. La pantalla lo necesita.
4. Probarlo en staging cuando la maestra te avise: dar de baja un restaurante de prueba y volver a abrirlo.

**Si algo sale mal:** en la etapa 1 no se borra nada, así que no se pierde nada. Si alguien usa el teléfono de Doña Lupe para dar de baja La Ceiba, ella entra desde otro y la vuelve a abrir.

**Tamaño:** dos tareas. Empiezan cuando termine otra que ya está en marcha: la protección para que nadie borre historial por accidente.

---

## 1. Problema

Hoy no hay forma de irse de Carta. Ninguna pantalla ni ruta da de baja un restaurante; sólo se puede a mano, en la base.

Es lunes y Doña Lupe decidió cerrar La Ceiba. Quiere que su menú deje de verse, que Marisol y Ernesto dejen de poder entrar, llevarse su carta y que no queden guardados sus nombres ni lo que consumió cada mesa. Hoy tendría que escribirle a Calvin.

Los documentos además se contradicen: [08 §6](../../mvp/08_Security_Compliance.md) promete eliminar en 30 días, [03 §7](../../plan/03_Datos_v1.md) dice que un restaurante nunca se borra y el [acuerdo del piloto](../../piloto/acuerdo.md) avisa que no promete nada. El ADR-024 dice qué corregir en cada uno, por etapa.

## 2. Resultado esperado

**Etapa 1**
- Un dueño se va solo, sin pedir ayuda, y se lleva su carta.
- Un error, un teléfono robado o un enojo se deshacen con un toque.
- Nadie recibe una promesa que Carta no pueda cumplir.

**Etapa 2**
- Sus datos se borran de verdad, y el acuerdo y los términos pueden decir en cuánto tiempo.

**Señal:** cuántas bajas se piden, cuántas se deshacen y a los cuántos días. Sale de la fila de cada baja, y sirve para decidir la espera de la etapa 2.

## 3. Historia

> **US-44** — Como dueño de un restaurante, quiero darlo de baja desde mi panel, para irme cuando quiera sin depender de nadie, y poder arrepentirme si me equivoqué. *Etapa 2:* y que se borren mis datos y mi cuenta.

| Palabra | Qué quiere decir aquí |
|---|---|
| **Baja** | Lo que pide el dueño. Apaga el restaurante en el momento. No borra nada |
| **Volver a abrir** | Deshacer la baja. En la etapa 1 no tiene plazo |
| **Borrado** (etapa 2) | Quitar de verdad las filas y los archivos. No se deshace |
| **Espera** (etapa 2) | Los días entre el aviso con la fecha y el borrado |

## 4. Criterios de aceptación (EARS)

Los números marcados [supuesto] se cambian sin tocar el diseño.

### Etapa 1: apagar y volver a abrir

- **AC-44.1** — CUANDO el propietario confirme la baja, EL sistema DEBERÁ dejar de atender en ese momento a los comensales, al personal y al panel de ese restaurante, y su menú público DEBERÁ dejar de servirse en 60 s o menos.
- **AC-44.2** — SI quien pide la baja no es propietario de ese restaurante, ENTONCES EL sistema DEBERÁ responder lo mismo que con un restaurante que no existe y no cambiar nada.
- **AC-44.3** — SI hace más de 5 minutos [supuesto] que la persona entró con su cuenta, ENTONCES EL sistema DEBERÁ pedirle que entre otra vez, sin sacarla del panel y sin cambiar nada hasta entonces.
- **AC-44.4** — SI el nombre escrito no es el del restaurante (sin contar mayúsculas, acentos ni espacios de más), ENTONCES EL sistema NO DEBERÁ dar la baja.
- **AC-44.5** — SI hay alguna mesa abierta, aunque su cuenta ya esté cerrada o pagada, ENTONCES EL sistema NO DEBERÁ dar la baja y DEBERÁ decir cuáles son.
- **AC-44.6** — CUANDO el propietario abra la hoja de baja, EL sistema DEBERÁ decirle, antes de confirmar, qué se apaga en el momento, que sus datos no se borran todavía, y a dónde escribir si quiere que se borren sus datos o su cuenta.
- **AC-44.7** — CUANDO se dé la baja, EL sistema DEBERÁ mandar un correo a la cuenta que la pidió y al correo del restaurante, y a operación si el restaurante recibió alguna comanda. SI un correo no sale, la baja DEBERÁ seguir en pie, y el fallo DEBERÁ registrarse sin la dirección.
- **AC-44.8** — SI había una importación de carta esperando o en curso, ENTONCES EL sistema NO DEBERÁ empezarla ni guardar su resultado en la carta.
- **AC-44.9** — MIENTRAS el restaurante esté dado de baja, EL sistema DEBERÁ mostrarle sólo al propietario que lo está, que sus datos siguen guardados y la forma de volver a abrir, sin anunciar una fecha de borrado.
- **AC-44.10** — CUANDO el propietario vuelva a abrir, EL sistema DEBERÁ dejar la carta, las mesas con los mismos QR, el personal con sus PIN y el historial como estaban, salvo lo que ya se borra por antigüedad.
- **AC-44.11** — SI el restaurante se volvió a abrir hace menos de 24 horas [supuesto], ENTONCES EL sistema NO DEBERÁ dar otra baja.
- **AC-44.12** — MIENTRAS el restaurante esté dado de baja, EL sistema NO DEBERÁ borrar ninguno de sus datos, salvo lo que ya se borra por antigüedad en todos los restaurantes, ni permitir que otro restaurante tome su dirección.
- **AC-44.23** — EL sistema DEBERÁ permitir al propietario descargar su carta (categorías, platillos, descripciones, precios, alérgenos y etiquetas) antes de la baja y mientras esté dado de baja.

### Etapa 2: borrar (propuestos; no entran a 01 §6 ni al PRD hasta que se apruebe)

- **AC-44.13** *(etapa 2)* — CUANDO llegue la fecha de borrado anunciada, EL sistema DEBERÁ quitar en 24 horas o menos todas las filas y todos los archivos de ese restaurante.
- **AC-44.14** *(etapa 2)* — EL sistema NO DEBERÁ borrar ni cambiar ninguna fila ni archivo de otro restaurante al borrar uno.
- **AC-44.15** *(etapa 2)* — SI el borrado se interrumpe, ENTONCES EL sistema DEBERÁ seguir solo desde donde se quedó.
- **AC-44.16** *(etapa 2)* — MIENTRAS borra un restaurante, EL sistema NO DEBERÁ hacer esperar más de 1 segundo a una escritura de otro.
- **AC-44.17** *(etapa 2)* — SI volver a abrir y el inicio del borrado coinciden, ENTONCES EL sistema DEBERÁ cumplir uno de los dos por completo y decirle al propietario cuál.
- **AC-44.18** *(etapa 2)* — MIENTRAS el borrado esté detenido y el de ese restaurante no haya empezado, EL sistema DEBERÁ mantenerlo apagado, permitir que se vuelva a abrir y no anunciar una fecha.
- **AC-44.19** *(etapa 2)* — CUANDO termine el borrado, EL sistema DEBERÁ avisar por correo a quien pidió la baja, olvidar esa dirección en 3 días o menos [supuesto] y conservar sólo una constancia sin nombres, correos ni direcciones.
- **AC-44.20** *(etapa 2)* — CUANDO la base se restaure desde una copia, EL sistema DEBERÁ dejar cada restaurante como lo dejó la última baja registrada (apagado si se pidió o ya se había borrado, abierto si se volvió a abrir) en los 5 minutos siguientes al arranque, y avisar a operación. SI el almacén de archivos no responde, DEBERÁ hacerlo en los 5 minutos siguientes a que responda.
- **AC-44.21** *(etapa 2)* — CUANDO una persona sin restaurantes pida borrar su cuenta y confirme entrando otra vez, EL sistema DEBERÁ quitar su registro en Carta y su cuenta de acceso.
- **AC-44.22** *(etapa 2)* — SI la persona todavía tiene un restaurante, abierto o en espera, ENTONCES EL sistema NO DEBERÁ borrar su cuenta y DEBERÁ decirle por qué.
- **AC-44.24** *(etapa 2)* — EL sistema NO DEBERÁ empezar a borrar un restaurante antes de que pase la espera completa desde que salió el correo con la fecha hacia su propietario (o hacia operación, si ya se había borrado una vez y una copia lo revivió). SI ese correo no sale, NO DEBERÁ borrar.
- **AC-44.25** *(etapa 2)* — SI el restaurante está abierto, ENTONCES EL sistema NO DEBERÁ borrar ninguna fila ni archivo suyo, aunque exista una baja sin deshacer.
- **AC-44.26** *(etapa 2)* — SI la fecha anunciada pasó hace más de 24 horas sin que el borrado empezara, o la base se restauró después del aviso, ENTONCES EL sistema DEBERÁ anunciar una fecha nueva con la espera completa.

## 5. Escenarios

Doña Lupe es la dueña de La Ceiba; Marisol es mesera y Ernesto, capitán. La Fonda es otro restaurante. Es martes 12 de enero de 2027.

### Etapa 1

- **AC-44.1** · Dado La Ceiba sin mesas abiertas · Cuando Doña Lupe confirma a las 11:20 · Entonces a las 11:20 el QR de la mesa 7 dice «No encontramos esta mesa», el teléfono de Marisol deja de mostrar el piso, y a las 11:21 el menú ya no se sirve.
- **AC-44.2** · Dado que el dueño de La Fonda conoce el identificador de La Ceiba · Cuando pide su baja · Entonces recibe «No encontramos lo que buscas» y La Ceiba sigue abierta.
- **AC-44.3** · Dado que Doña Lupe entró a su panel hace tres días · Cuando toca «Dar de baja» · Entonces Carta le pide entrar otra vez; si cierra esa ventana, sigue en su panel y no pasó nada.
- **AC-44.4** · Dado el campo del nombre · Cuando escribe «la ceiba» · Entonces vale; con «La Ceibita», el botón no da la baja.
- **AC-44.5** · Dado que la mesa 3 pidió y no ha pagado · Cuando Doña Lupe intenta la baja · Entonces lee «Primero cierra la mesa 3» con un enlace a Pedidos, y la mesa 3 no nota nada. Con la mesa 3 ya pagada pero sin liberar, lee lo mismo.
- **AC-44.6** · Dado la hoja de baja · Cuando la abre · Entonces lee «Se apaga hoy: tu menú, tus QR, tu personal y los pedidos», «Tus datos quedan guardados, sin usarse. Te avisaremos antes de borrarlos» y «Si quieres que borremos tus datos o tu cuenta, escríbenos», con el correo de contacto. No lee ninguna fecha.
- **AC-44.7** · Dado que el servicio de correo está caído · Cuando Doña Lupe da la baja · Entonces La Ceiba queda apagada, Doña Lupe lo ve en su panel, y operación ve el fallo sin ninguna dirección.
- **AC-44.8** · Dado que Doña Lupe subió un PDF y la importación espera · Cuando da la baja · Entonces no se convierte, y si ya se estaba convirtiendo, el resultado no llega a la carta.
- **AC-44.9** · Dado La Ceiba dada de baja · Cuando Doña Lupe abre su panel · Entonces ve «La Ceiba está dada de baja», «Tus datos quedan guardados, sin usarse» y «Volver a abrir», y no «Crear mi restaurante»; Ernesto, en la app del personal, sólo ve que el restaurante no está activo o que su aparato no está autorizado, nunca que se dio de baja.
- **AC-44.10** · Dado La Ceiba dada de baja desde el martes · Cuando Doña Lupe vuelve a abrirla el miércoles · Entonces el QR pegado en la mesa 7 funciona, Marisol entra con el PIN de siempre y el historial está completo. Si la abre el sábado, además tiene que autorizar otra vez los teléfonos del personal: esa autorización vence a los 3 días sin uso.
- **AC-44.11** · Dado que Doña Lupe volvió a abrir a las 19:00 · Cuando quien tiene su teléfono robado pide otra baja a las 19:05 · Entonces Carta la niega hasta el día siguiente a las 19:00.
- **AC-44.12** · Dado La Ceiba dada de baja desde hace tres meses · Cuando otro dueño crea un restaurante llamado La Ceiba · Entonces le toca una dirección distinta, y la de Doña Lupe, con su historial, sigue guardada.
- **AC-44.23** · Dado la hoja de baja · Cuando toca «Descargar mi carta» · Entonces recibe un archivo con sus 22 platillos que abre en Excel con los acentos bien.

### Etapa 2

- **AC-44.13** · Dado que la fecha anunciada era el martes 19 a las 11:20 · Cuando pasa el miércoles 20 a las 11:20 · Entonces no queda ninguna fila ni archivo de La Ceiba.
- **AC-44.14** · Dado La Ceiba y La Fonda con historial · Cuando se borra La Ceiba · Entonces cada tabla de La Fonda tiene las mismas filas, con el mismo contenido.
- **AC-44.15** · Dado un borrado a la mitad · Cuando Carta se reinicia por un despliegue · Entonces sigue con lo que faltaba y termina.
- **AC-44.16** · Dado un restaurante con 24 meses de historial borrándose · Cuando en La Fonda confirman una orden · Entonces la espera es la de siempre.
- **AC-44.17** · Dado que son las 11:20 del martes 19 · Cuando Doña Lupe toca «Volver a abrir» en el segundo en que empieza el borrado · Entonces La Ceiba vuelve completa, o lee «Ya se está borrando».
- **AC-44.18** · Dado que el abogado no ha contestado y el borrado está detenido · Cuando Doña Lupe da la baja · Entonces lee «Tus datos quedan guardados, sin usarse. Te avisaremos antes de borrarlos», ninguna fecha, y puede volver a abrir aunque pasen tres meses.
- **AC-44.19** · Dado el borrado terminado · Cuando operación mira la constancia · Entonces ve un número, tres fechas y un total de filas, y nada que diga «La Ceiba».
- **AC-44.20** · Dado que La Ceiba se dio de baja el martes 12 y la base se pierde el jueves 14 · Cuando Calvin restaura la copia del lunes 11 · Entonces La Ceiba sale abierta en esa copia y Carta la apaga sola en 5 minutos y le avisa. Si en cambio Doña Lupe la había vuelto a abrir el miércoles y la copia es del martes por la noche, sale apagada y Carta la abre.
- **AC-44.21** · Dado que La Ceiba ya se borró, era su único restaurante y no tiene el panel abierto en otra pestaña · Cuando Doña Lupe pide borrar su cuenta y entra otra vez · Entonces su cuenta desaparece y, si vuelve, empieza de cero.
- **AC-44.22** · Dado La Ceiba en espera · Cuando pide borrar su cuenta · Entonces lee «Podrás borrar tu cuenta cuando se borre La Ceiba»: sin cuenta no podría volver a abrir.
- **AC-44.24** · Dado que La Ceiba se dio de baja en enero con el borrado detenido · Cuando Calvin lo enciende el 1 de marzo · Entonces Doña Lupe recibe «Tus datos se borran el 8 de marzo» y ese día 1 no se borra nada. Si su dirección rechaza el correo, tampoco se borra el 8: operación recibe el caso.
- **AC-44.25** · Dado que alguien reabrió La Ceiba a mano en la base y olvidó cerrar la baja · Cuando llega la fecha · Entonces no se borra ni una foto, y la baja queda como deshecha.
- **AC-44.26** · Dado que la fecha era el martes 19 y Carta estuvo caída hasta el jueves 21 · Cuando vuelve · Entonces no borra La Ceiba ese jueves: Doña Lupe recibe otro correo con el jueves 28, y hasta entonces puede volver a abrir.

## 6. Los pasos y la marcha atrás

```mermaid
flowchart LR
    A[Abierto] -->|El dueño da la baja| B[Apagado y guardado]
    B -->|Volver a abrir, cuando quiera| A
    B -.->|Etapa 2: llega la fecha anunciada| C[Borrado]
```

| Momento | Qué pasa | ¿Se deshace? |
|---|---|---|
| La baja | Todo se apaga. Nada se borra | Sí, con «Volver a abrir», sin plazo |
| Etapa 2: el aviso | Recibe la fecha por correo y en su panel, con la espera completa por delante | Sí |
| Etapa 2: el borrado | Primero el historial, después lo demás y los archivos | **No** |

**Si se publica una versión con un error:** *Rollback* en Railway. La versión anterior mantiene apagado lo que está apagado, pero no tiene el botón para volver a abrir. Regresa con la versión corregida; si alguien no puede esperar, el ADR-024 trae la sentencia para reabrirlo a mano.

## 7. Amenazas de la etapa 1

Lo peor que puede pasar es que La Ceiba quede **apagada** hasta que su dueña lo note. Nada se pierde. Las amenazas del borrado (borrar al restaurante equivocado, una copia que revive a alguien, una fecha sin avisar) están en el ADR-024, §9 a §15.

| # | Quién y qué | Qué lo frena | Qué queda |
|---|---|---|---|
| 1 | **Ladrón con el teléfono desbloqueado de Doña Lupe** | Con mesas abiertas la baja no procede. Ella la vuelve a abrir desde cualquier otro aparato | Puede ir cerrando mesas una por una, algo que ya puede hacer hoy. Google no siempre vuelve a pedir la contraseña, y el correo de aviso llega a ese mismo teléfono |
| 2 | El mismo ladrón insiste cuando ella vuelve a abrir | 24 horas sin otra baja (AC-44.11). En ese tiempo ella cierra la sesión de ese teléfono en su cuenta de Google | — |
| 3 | El ladrón, con todo apagado, da de baja los teléfonos del personal para que volver a abrir no sirva | Dado de baja, el panel no deja tocar nada. **Hoy sí dejaría:** esa ruta no mira si el restaurante está activo (§10) | — |
| 4 | El ladrón cambia antes el correo del restaurante | El aviso va también a la cuenta con que se entró, que no se cambia en Carta | — |
| 5 | **Socio enojado que comparte la cuenta** | Volver a abrir, y el aviso a operación | Los dos entran con la misma cuenta: Carta no los distingue. Pueden apagar y abrir una vez al día |
| 6 | Alguien robó la sesión con código metido en una página, sin tener la cuenta | La baja mira cuándo se entró de verdad con la cuenta. Renovar una sesión robada no debería cambiar esa hora: T-4.47 lo prueba | Lo que ya cubre la Spec 005 |
| 7 | Un dueño prueba con el identificador de otro restaurante | La respuesta es la de uno que no existe (AC-44.2) | — |
| 8 | Alguien crea cuentas y da bajas para agotar los correos del día | Topes propios y chicos, uno para dueños y otro para operación | Ese día, el aviso de una baja real puede no salir. El panel lo dice igual y la baja queda en el registro |
| 9 | Un dueño al que Carta suspendió por un riesgo grave intenta abrirse solo | Sólo se reabre lo que tiene una baja viva del propio dueño, y suspender la cierra | Si alguien suspende con un `activo = false` a secas y había una baja viva, sí podría: la guía trae la sentencia correcta |
| 10 | Alguien con la sesión robada vuelve a abrir lo que Doña Lupe cerró | Nada lo impide: volver a abrir no pide entrar otra vez, a propósito | Su menú se ve otra vez, y ella no puede cerrarlo en 24 horas. No se pierde nada |

### Quién puede encender cada freno, y a quién deja fuera

- **«Hay mesas abiertas».** En la variante cómoda, alguien de fuera puede abrir una mesa con el QR y estorbarle la baja a Doña Lupe. Ella la libera con un toque o cambia a la variante con llave. Deja fuera a la dueña unos minutos, nunca a un comensal.
- **«Entra otra vez».** Nadie de fuera lo provoca. Deja fuera a quien ya no tiene acceso a su cuenta: ése escribe a Carta, como hoy.
- **Las 24 horas.** Sólo las enciende un propietario al volver a abrir. Deja esperando un día a quien de verdad quiere irse.

### Un sábado a las 21:00

*Con ataque.* La Ceiba está llena y le roban el teléfono a Doña Lupe. El ladrón intenta la baja: hay ocho mesas abiertas y no puede. Si las cierra una por una, los meseros ven desaparecer sus mesas. Cuando logra la baja, Doña Lupe entra desde el teléfono de Ernesto, toca «Volver a abrir» y La Ceiba atiende otra vez, protegida hasta el domingo a esa hora. Las mesas que el ladrón cerró hay que abrirlas de nuevo; sus órdenes siguen en el historial.

*Sin ataque.* Nadie da de baja un restaurante lleno: las mesas abiertas lo impiden. Los demás restaurantes no notan una baja, porque sólo toca la fila del que se va.

### Lo que coincide en el mismo segundo

Lo que pasa cuando la baja se cruza con una mesa que se abre, con «Dar entrada» o con un pago está en el ADR-024 §4, con quién gana en cada caso. En resumen: **si alguien ya se sentó o está pagando, gana la mesa; si la baja llegó primero, nadie se queda sentado en un restaurante apagado.** Se vio con dos conexiones reales (§10).

## 8. Pregunta abierta

**[ACLARAR-1 → tarjeta E3] ¿Primero apagar, y borrar cuando conteste el abogado?** El identificador está libre en el registro; la maestra crea la tarjeta.

*Escenario:* es febrero, el piloto lleva dos semanas y el abogado no ha contestado. Doña Lupe decide irse. *Actores:* Doña Lupe, Calvin, el abogado.

- **(a) Dos etapas (recomendada).** Doña Lupe da de baja La Ceiba el martes, descarga su carta y todo se apaga. Lee que sus datos quedan guardados, sin usarse. Si el jueves se arrepiente, la abre con un toque. Cuando el abogado conteste y exista el borrado, recibe un correo con su fecha. *En contra:* si quiere que se borre ya, tiene que escribirle a Carta, y no se le puede dar una fecha.
- **(b) Todo antes del piloto.** El martes se apaga y el martes siguiente se borran sus datos y sus fotos; después puede borrar su cuenta. *En contra:* son unas tres tareas más antes del piloto. El [art. 24](https://www.diputados.gob.mx/LeyesBiblio/pdf/LFPDPPP.pdf) de la ley dice que cancelar un dato «dará lugar a un periodo de bloqueo tras el cual se procederá a la supresión»: si aplica a esta baja, borrar a los 7 días [supuesto] sería demasiado pronto, y no tendría arreglo.
- **(c) Otra cosa.**

### Datos por conseguir

| Dato | Para qué etapa | Cómo se consigue |
|---|---|---|
| Cuánto hay que guardar y qué | 2 | Abogado, pregunta 4. Añadirle: «¿Una baja que pide el restaurante es una *cancelación* del art. 24, o el fin de un contrato? Si hay que guardar bloqueado, ¿puede volver a abrir mientras tanto?» |
| A qué correo escribe quien quiere que se borren sus datos | 1 | Calvin: es el `[CORREO DE CONTACTO]` que le falta al [aviso](../../legal/aviso-de-privacidad.md) (hueco A1). **T-4.48 lo necesita** |
| Cuántos días tarda un dueño en notar una baja que no quiso | 2 | El piloto: los días entre `pedida_en` y `deshecha_en` |
| Qué plan de Sentry se usa (guarda 30 o 90 días los errores) | 2 | Calvin, en Sentry → **Settings → Subscription** |
| Cuánto guarda Anthropic el PDF de la carta | 2 | Hueco H4 del [inventario](../../legal/inventario-de-datos.md) |
| Si el ciclo de vida del bucket de respaldos deja alguno más de 30 días | 2 | Pendiente P9 de [`restauraciones.md`](../../plan/perf/restauraciones.md) |

## 9. Tareas propuestas de la etapa 1

IDs provisionales. **Nada se empieza hasta que Calvin apruebe.** La etapa 2 no tiene tareas ni números: se escriben cuando conteste el abogado y alguien nuevo revise su diseño.

```mermaid
flowchart LR
    X[T-4.38 Candado] --> A[T-4.47 Servidor]
    A --> B[T-4.48 Pantallas]
    B --> C[Staging: Calvin prueba]
    C -.-> D[El abogado contesta] -.-> E[Etapa 2: se revisa y se especifica]
```

### T-4.47 — Dar de baja y volver a abrir (servidor)
**Depende de:** esta spec aprobada y T-4.38 en `master` (su lista de tablas con candado) · **Carriles:** A (`migrations/`, `app/db/models.py`, `app/api/admin/`) y B (`app/services/`) · **Modelo:** Opus `xhigh` (decisión 10: migración, credenciales y concurrencia) · **Cuándo:** antes del piloto
**Criterios:** AC-44.1, AC-44.2, AC-44.3, AC-44.4, AC-44.5, AC-44.7, AC-44.8, AC-44.9, AC-44.10, AC-44.11, AC-44.12, AC-44.23

**Problema:** `restaurante.activo` ya apaga casi todo, pero nadie lo puede cambiar sin entrar a la base, y tres sitios no lo miran (§10).

**Entregable:**
1. Migración, sólo de expansión: `baja_restaurante` con las cuatro columnas del ADR-024 §3 y su índice único parcial. Entra en la lista de tablas con candado.
2. `app/services/bajas.py`, sin FastAPI. **La baja, en una transacción y en este orden:** el restaurante `FOR UPDATE` con el plazo de 3 s; que siga activo y no se haya vuelto a abrir hace menos de 24 h; **después** las mesas vivas (409 `MESAS_ABIERTAS` con sus números); `activo = false`; la fila de la baja; las importaciones en espera o en curso como fallidas. Tras el `commit`, el menú se invalida y se purga. Repetirla devuelve la misma baja, sin otro correo. Si quedó una baja viva de un restaurante que alguien reabrió a mano, se cierra ésa y se crea otra.
3. **Volver a abrir:** el restaurante `FOR UPDATE`, `activo = true` y `deshecha_en`, sólo con una baja viva del propio restaurante. Repetirlo contesta 200 sin cambios si está abierto, y 404 si Carta lo suspendió.
4. Las rutas del ADR-024 §2. `_visibles_para` **no cambia**. `aparatos.restaurante_del_propietario` filtra `activo`, y `aparatos.consultar_codigo` contesta 410 `CODIGO_VENCIDO` con el restaurante apagado, sin tocar la autorización que el aparato tenga en otro.
5. `IdentidadFirebase` entrega la hora de `auth_time`, que ya se valida, y el correo verificado del token, que hoy descarta. El correo se usa para el aviso y no se guarda ni se registra. Con más de 5 minutos, **403** `ENTRA_OTRA_VEZ` (un 401 saca a la persona del panel: ADR-024 §2).
6. `procesador.tomar` sólo toma importaciones de restaurantes activos, y crear, reintentar y confirmar vuelven a mirar `activo` después de su candado.
7. El aviso, por el camino de `alertas.py`, con sus dos topes y su línea en el registro (ADR-024 §5).
8. La carta en CSV con BOM, sin fórmulas ejecutables (una celda que empieza con `=`, `+`, `-` o `@` va precedida de un apóstrofo).
9. `scripts/seed.py` y `scripts/sembrar_carga.py` quitan también las bajas de sus restaurantes: sin llave foránea, no se van solas.
10. Los documentos, columna «Con la etapa 1» del ADR-024: 03 §2 y §7, 08 §6.5, el acuerdo 7.2 y su hueco P9, los términos A9 y el inventario. En `deploy/README.md` §8.8 se **amplía** la fila «Pidió que se borraran sus datos» para nombrar también la baja, sin añadir otra. La sentencia para suspender (ADR-024 §2) entra en esa guía, fuera de §8.1–8.10, que no crecen.

**Fuera de alcance:** borrar filas o archivos, borrar la cuenta, guardar el correo, fechas, registro en el bucket.
**Verificar:** `uv run pytest tests/integration/test_bajas.py tests/integration/test_bajas_carreras.py tests/integration/test_aislamiento.py tests/integration/test_borrado_fisico.py tests/unit/test_guia_recuperacion.py`.
- Las seis carreras del ADR-024 §4, con dos conexiones y en los dos órdenes (molde: `test_entrada_personal_carreras.py`).
- **Todas** las rutas de las tres audiencias, también las de escritura y con identificadores reales del restaurante dado de baja, contestan como con uno inexistente.
- Un aparato aprobado y sin recoger, con su cookie: después de la baja recibe 410 y sigue entrando en su otro restaurante.
- Suspendido por Carta con una baja viva: ni reabrir ni repetirlo lo abre.
- Dar la baja y volver a abrir no cambia ni una fila de las demás tablas, salvo las importaciones pendientes.
- Renovar el token de Firebase no cambia `auth_time`. Si resulta que sí, se avisa antes de seguir: la defensa 6 de §7 no existiría.
- Mutaciones: contar las mesas antes del candado, no contar la mesa pagada sin liberar, contar las 24 h desde la baja, aceptar un `auth_time` viejo, abrir un restaurante apagado sin baja, y que el procesador tome una importación de uno apagado.

**Marcha atrás:** revertir el PR. Lo que esté dado de baja sigue apagado y se reabre con la sentencia del ADR-024.

### T-4.48 — Las pantallas de la baja
**Depende de:** el contrato de T-4.47 y el correo de contacto (§8) · **Carriles:** C (`frontend/src/admin/{ajustes,armazon,acceso}/`) · **Modelo:** Sonnet `high` · **Cuándo:** antes del piloto
**Criterios:** AC-44.3, AC-44.4, AC-44.5, AC-44.6, AC-44.9, AC-44.10, AC-44.23

**Entregable:**
1. La sección al final de Ajustes y su hoja: qué se apaga, qué se queda guardado, a dónde escribir; descargar la carta; entrar otra vez; escribir el nombre. El botón no es rojo ni grande: es la última cosa de la pantalla.
2. La pantalla del restaurante dado de baja, con «Volver a abrir» y la descarga, **en lugar de «Crear mi restaurante»**, que es lo que hoy sale cuando la lista viene vacía (`armazon/Armazon.tsx`). Un enlace secundario, «Crear otro restaurante», para quien cerró uno y abre otro; si llegó al tope de su cuenta, el mensaje dice que los dados de baja cuentan. Con varios restaurantes, los demás siguen igual.
3. **Ningún texto promete una fecha, un plazo ni que algo «se borró».** Los textos son los de AC-44.6 y AC-44.9.
4. `proveedor.ts` aprende a reautenticar (ventana de Google o enlace por correo). El enlace por correo vuelve en otra pestaña: la hoja se retoma ahí, sin guardar el nombre escrito. Una prueba comprueba que `ENTRA_OTRA_VEZ` deja la sesión abierta y no reenvía la petición.
5. El prototipo no trae esta pantalla (se revisó `prototipo/js/admin-*.jsx`): **antes de programar, dos capturas para Calvin**.

**Verificar:** `npm --prefix frontend test && npm --prefix frontend run build && node frontend/scripts/presupuesto.mjs`; un guion de Chromium que da de baja La Ceiba, la vuelve a abrir y comprueba que el QR funciona otra vez.
**Marcha atrás:** revertir el PR; la sección desaparece y las rutas quedan sin uso.

## 10. Qué se comprobó, y cómo

### Para la etapa 1

El 23 de diciembre de 2026, en PostgreSQL 16.16 local, contra el código de esta rama.

- **Qué ve cada quien con el restaurante apagado** (prueba suelta contra la API): escanear, 404 «No encontramos esta mesa»; el menú, 404; pedir, la cuenta y el estado, 410 «La mesa se cerró»; el personal, 403 «Este aparato no está autorizado»; el panel, 404 y la lista vacía, salvo los aparatos del personal (abajo).
- **Las carreras de la baja**, con un prototipo suyo fuera del repositorio contra los servicios reales (`entrada.entrar`, `llaves.dar_del_personal`, `ciclo.validar_pago`, `ciclo.liberar`) y dos conexiones: nueve pruebas, sin ningún interbloqueo, con los resultados de la tabla del ADR-024 §4. **Contando las mesas antes del candado, una persona quedó sentada en un restaurante apagado.**
- **Una llave que se da mientras la baja confirma** se entrega y no abre nada (`LLAVE_VENCIDA`). Si el dueño vuelve a abrir antes de que venza, sirve otra vez.
- **Una comanda que estaba abierta se queda «abierta»** si se apaga con la mesa viva: nadie la ve ni la termina. Por eso la baja exige mesas cerradas (regla dura 8).
- **Tres sitios no miran si el restaurante está activo.** Una subida de PDF que ya había pasado su revisión se guarda después de la baja, y el procesador la toma: se mandaría a convertir, con su costo. Y con el restaurante apagado, el propietario todavía puede ver y dar de baja los aparatos del personal. Y una tableta aprobada para La Ceiba que recoge su autorización después de la baja la recibe, y pierde la que tenía en La Fonda (visto con los servicios reales). T-4.47 cierra los tres.
- **Un 401 saca a la persona del panel:** con el `http.ts` real y un servidor simulado, un 401 reenvió la petición y cerró la sesión; un 403, ni una cosa ni la otra.
- **La sentencia de suspender** cierra la baja viva: después, la de reabrir contesta `UPDATE 0` (probada en tablas temporales con el mismo SQL).
- **Las purgas por antigüedad no miran `activo`:** la de 24 meses quitó un conteo de un restaurante apagado. Es lo correcto, y por eso AC-44.10 y AC-44.12 lo dicen.
- **La sentencia para reabrir a mano** no cambia nada si no hay una baja viva.

### Para la etapa 2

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
- **La puerta de T-4.38 no bastaba.** Con ella abierta, `DELETE FROM sesion_grupal` falla con «La orden está confirmada y no se puede borrar (INV-3)». Quitar antes la confirmación tampoco sirve: choca con «una orden viva por persona» en cuanto alguien pidió dos rondas. **Eso ya afecta a la semilla:** con una orden confirmada en La Ceiba, `scripts/seed.py` sale con error y no la recrea. Lo corrige T-4.38 en su ronda.
- **La Ceiba recién sembrada son 73 filas.** Se borra en un lote.
- **Las claves de idempotencia sólo se purgan cuando alguien escribe** (leído en `orden.py` y `llamadas.py`): con todo apagado se quedan.

### Lecturas en frío

Dos lecturas de esta versión, cada una de alguien que no la escribió:
- **Una adversarial, sólo de la etapa 1.** Siete hallazgos, ninguno bloqueante y tres importantes: el 401 que sacaba a la dueña del panel, un dueño suspendido que podía reabrirse y una cuenta de correos mal hecha. Los siete están atendidos; el de «volver a abrir no avisa» se dejó como riesgo aceptado (§7, fila 10). **Los arreglos no los ha leído nadie más.**
- **Dos en frío de la primera página**, haciendo de Calvin, una después de la otra. Los dos eligieron (a) y pudieron decir qué falta de lo que pidió y por qué. La primera pidió saber por qué ninguna opción borra en el momento; la segunda, qué contestar mientras el botón no exista. Las dos cosas están puestas; el último cambio no se releyó en frío. Lo que ninguna pudo saber es cuándo contesta el abogado: no hay fecha.

La etapa 2 no se volvió a leer: se revisa cuando toque construirla.

**No se comprobó:** los correos, que renovar el token conserve `auth_time`, la reautenticación en Safari ni PostgreSQL 18. De la etapa 2, tampoco el borrado en R2 ni los tiempos en Railway.

## 11. Fuera de alcance

- Todo lo de la etapa 2, hasta que se apruebe.
- La purga de 24 meses del historial: va en su propia tarea y necesita lo mismo de T-4.38.
- Dar de baja por alguien que perdió su cuenta: lo hace Calvin a mano, después de comprobar quién es.
- Pasarle el restaurante a otro dueño, pausarlo por vacaciones o tener varios propietarios.
- Planes, cobros y reembolsos. Cuando existan, cada plan podrá traer su espera: Calvin ya dijo 30 días para el de paga.
- Atender la petición de borrado de un comensal o de un mesero (preguntas 5 y 13 del abogado).
- Descargar las fotos, el personal o el historial.

## 12. Impacto en el plan (propuesta)

**Al aprobar E3 con (a):** US-44 y los criterios de la etapa 1 entran en 01 §6 y en el PRD; T-4.47 y T-4.48, en 04 §8; `baja_restaurante`, en 03; las rutas, en 02. No cambia ninguna regla dura ni invariante. **Los criterios de la etapa 2 se quedan aquí.** La tarjeta E2 pasa a «esperando al abogado» para su segunda mitad, para que no se dé por hecha.

## 13. Lecturas que Calvin aprueba con la tarjeta E3

1. Con mesas abiertas no hay baja, tampoco si ya pagaron y nadie las ha liberado. No hay botón para cerrarlas todas de golpe.
2. Tras volver a abrir pasan 24 horas antes de poder dar otra baja.
3. La carta se descarga en un archivo que abre en Excel, sin fotos ni ventas. Lo decidió la maestra: 03 §7 y el acuerdo ya hablan de una exportación. El acuerdo (7.2) dice que también se lleva sus fotos: ésas, si las pide, se le mandan a mano.
4. No hay plazo para volver a abrir: se puede mientras no exista el borrado.
5. Los meseros no reciben ningún aviso: su app deja de abrir. Avisarles le toca al dueño.
6. Un restaurante dado de baja sigue contando para el tope de restaurantes de la cuenta y conserva su dirección (`la-ceiba`).
7. El correo «¿No fuiste tú?» se manda una vez. Si no sale, no se repite: el panel lo dice igual y no se pierde nada.
8. Si hay que restaurar una copia de seguridad anterior a la baja, el restaurante sale abierto y hay que volver a apagarlo. A operación le queda el correo para saberlo, si había recibido comandas.
