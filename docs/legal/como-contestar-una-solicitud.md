# Cómo se contesta una solicitud sobre datos personales

Guía para quien opera Carta. Una persona sola puede seguirla. Cumple los plazos que promete la sección 8 del [aviso de privacidad](aviso-de-privacidad.md); los días son **hábiles**. Las fuentes están en [Qué le exige la ley a Carta](../research/2026-12-26-marco-legal-de-carta.md), §2.

> **Todavía no se puede completar el paso 4 para quien comió en un restaurante.** El apodo y el conteo de uso se pueden quitar de la base. La nota para la cocina de un pedido confirmado no: la base rechaza el cambio (INV-3). Hace falta la herramienta de la fila 1 de [lo que falta antes de publicar](LEEME.md). El aviso no se publica antes. Está construida (T-4.108) y entra después de la v0.3.0.

## Los pasos

| Paso | Cuándo | Qué haces |
|---|---|---|
| 1. Acusar | El día que llega | Contestas con el mensaje A y anotas la fecha |
| 2. Entender | En 5 días | Si falta algo para encontrar los datos, lo pides **una sola vez**, con el mensaje B. El plazo de 20 días empieza cuando contesta. Si en 10 días no contesta, se cierra |
| 3. Decidir | En 20 días desde el acuse | Buscas, decides y contestas con el mensaje C, D o E |
| 4. Hacerlo | En 15 días desde tu respuesta | Quitas, corriges o mandas los datos, y avisas |
| 5. Guardar | 12 meses | Dejas la conversación en una carpeta «Solicitudes». A los 12 meses de cerrada, la borras |

Si de verdad no alcanza el tiempo, avisa antes de que se cumpla el plazo, di por qué, y tienes otro igual. Sólo una vez.

## Quién escribe

- **Alguien que comió en un restaurante.** Da por buena su identidad si coinciden el restaurante, el día, la hora aproximada, la mesa, el apodo y dos cosas que pidió. Si algo no coincide, pregunta. Si no lo encuentras, contesta el mensaje E. **No le pidas una identificación.** Si te la manda, bórrala y dilo.
- **El dueño o gerente.** Tiene que escribir desde el correo con que entra al panel. Compáralo en Firebase.
- **Una persona del personal.** No decides tú: el responsable es su restaurante. Pásale la solicitud al dueño, avísale a la persona y ayuda a cumplirla.
- **Alguien en nombre de otra persona.** Es el único caso con identificación: la de quien escribe, y además la carta poder firmada ante dos testigos o el documento que muestre que es madre, padre o tutor. Lo de la persona representada se comprueba como arriba. Borra los papeles cuando cierres el asunto.

## Qué se hace según lo que pide

| Pide | Quien comió | Dueño o gerente |
|---|---|---|
| Ver sus datos | Apodo, lo que pidió, notas, propina, horas y conteo de uso. **Nada de las demás personas de la mesa** | Su cuenta, su restaurante y su actividad. Su carta la descarga en el panel |
| Corregir | Su apodo. El pedido y la cuenta se corrigen con el restaurante, con la mesa abierta | Lo cambia en Ajustes; su nombre viene de Google |
| Quitar | El apodo pasa a «Comensal», las notas se vacían y el conteo se borra, con los minutos que vio el menú. El pedido se queda sin nombre | Se quitan su nombre y los datos de contacto, y se borra su usuario de Firebase. Antes, que descargue su carta. Dile qué se conserva, por qué y hasta cuándo |
| No contar el uso | Desde ese momento, lo apaga en «Mis ajustes». Lo ya contado se borra, con los minutos que vio el menú | No aplica |

**Lo de quien comió se quita después de que el restaurante libera su mesa, nunca antes,** aunque insista (decisión de Calvin, registro B55). Vale para el apodo, las notas y el conteo: la nota es para preparar su comida y puede decir una alergia. Si escribe todavía sentado, acusas recibo ese mismo día con el mensaje A y lo haces cuando la mesa se libere. Los plazos no cambian. Ningún reloj libera una mesa: si al acercarse el día 20 sigue abierta, llama al restaurante para que la libere. Ya liberada, se quita aunque la cuenta haya quedado sin cobrar.

**No** se quitan datos si hay un juicio o una autoridad los pidió, o si afectan a otra persona. En ese caso di la razón.

Lo que quites queda **bloqueado** hasta 30 días: sólo está en las copias de seguridad y nadie lo usa. La ley pide decírselo a la persona en la respuesta (mensaje C). Si en ese tiempo hay que restaurar una, vuelve a quitarlo: por eso anotas la fecha y qué quitaste.

## Mensajes

**A. Acuse**

> Hola. Recibimos tu solicitud hoy, [fecha]. Te contestamos a más tardar el [fecha + 20 días hábiles].

**B. Falta algo**

> Hola. Para encontrar tus datos necesitamos [qué falta]. Tienes 10 días hábiles para contestar, hasta el [fecha]. Si no te es posible, cerramos esta solicitud y puedes hacer otra cuando quieras. No nos mandes tu identificación, salvo que escribas por otra persona.

**C. Sí procede**

> Hola. Encontramos tus datos. Vamos a [qué se hace] a más tardar el [fecha + 15 días hábiles]. Se conserva [qué], porque [razón], hasta [cuándo]. Lo que quitemos queda bloqueado en las copias de seguridad cifradas, sin que nadie lo use, hasta el [fecha + 30 días naturales], y después se borra. Si no estás de acuerdo, puedes acudir a la Secretaría Anticorrupción y Buen Gobierno en los 15 días hábiles siguientes.

**D. No procede, o sólo una parte**

> Hola. No podemos [qué pidió] porque [razón]. [Lo que sí hacemos.] Si no estás de acuerdo, puedes acudir a la Secretaría Anticorrupción y Buen Gobierno en los 15 días hábiles siguientes.

**E. No encontramos nada**

> Hola. Con lo que nos diste no encontramos datos tuyos en Carta. Si recuerdas algo más, escríbenos y buscamos otra vez. Si no estás de acuerdo, puedes acudir a la Secretaría Anticorrupción y Buen Gobierno en los 15 días hábiles siguientes.

## Registro

Una hoja de cálculo privada, **fuera del repositorio**, con: número, fecha de llegada, qué pide, fecha límite, fecha de respuesta, qué se hizo y qué día. Sin copiar los datos de la persona.
