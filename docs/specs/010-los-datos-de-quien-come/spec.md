# Spec 010 — Los datos de quien come: quitarlos, no guardarlos de más y poder decir que no

**Fecha:** 2026-12-26 · **Estado:** aprobada (Calvin, 26 de diciembre de 2026: B48, «Sí a los cuatro, desde ahora»; AC-48.3 cambió con su respuesta del 27 de diciembre a B55). Después se añadieron AC-48.13 y AC-48.14 · **Pedida por:** la investigación legal de T-4.101 · **Historia:** US-48 (nueva) · **Insumo:** [lo que falta antes de publicar los textos](../../legal/LEEME.md), filas 1, 2, 11, 14 y 16 · [qué le exige la ley a Carta](../../research/2026-12-26-marco-legal-de-carta.md)

## Problema

El 3 de enero, Ana escribe a hola@carta.cooking: «quiten mi nombre y la nota donde puse que soy alérgica». La ley da 20 días hábiles para contestarle y 15 más para hacerlo. Hoy no se puede: la nota de un pedido confirmado está protegida contra cualquier cambio (INV-3), también para quien opera Carta. Además, esa nota se queda 24 meses aunque a la cocina le sirvió una noche; el conteo de uso empieza sin que Ana tenga dónde negarse; y el menú no dice el domicilio ni el teléfono de quien le vende.

## Resultado esperado

Los avisos de privacidad se pueden publicar porque Carta ya hace lo que prometen. Se comprueba así: una solicitud como la de Ana se cumple en una sesión, con un comando, sin tocar la cuenta del restaurante.

## Historia

> Como persona que comió en un restaurante, quiero que Carta guarde lo menos posible de mí y me lo quite si lo pido, para no dejar rastro de algo que sólo servía esa noche.

## Criterios de aceptación (EARS)

**Quitar los datos de una persona**

- **AC-48.1** — CUANDO quien opera Carta busque a una persona por restaurante, día, mesa y apodo, EL sistema DEBERÁ enseñarle por separado lo que guarda de cada persona que coincide, sin cambiar nada y sin enseñar lo de las demás personas de la mesa.
- **AC-48.2** — CUANDO confirme a una sola persona, EL sistema DEBERÁ quitar su apodo, sus notas y su conteo de uso, y conservar los platillos, los precios, la cuenta, la propina y las horas.
- **AC-48.3** — MIENTRAS la mesa de esa persona siga abierta, EL sistema DEBERÁ negarse a quitar cualquier dato suyo y decir por qué, aunque quien opera Carta insista. CUANDO el restaurante la libere, DEBERÁ dejar quitarlos, aunque la cuenta haya quedado sin cobrar.
- **AC-48.4** — CUANDO se restaure una copia de seguridad, EL sistema DEBERÁ poder volver a quitar lo que ya se había quitado, a partir de una constancia que no lleva ningún dato de la persona.
- **AC-48.5** — CUANDO quien lo pida sea del personal de un restaurante o su dueño, EL sistema DEBERÁ quitar su nombre y sus datos de contacto, y conservar qué se hizo y cuándo, sin nombre.
- **AC-48.13** — CUANDO la persona pida sólo que no se cuente cómo usó el menú, EL sistema DEBERÁ borrar su conteo de uso y conservar su apodo, sus notas y su cuenta, con la misma confirmación y la misma constancia.
- **AC-48.14** — CUANDO la persona pida corregir su apodo después de irse, EL sistema DEBERÁ cambiar sólo el suyo, y no ponerle uno a quien ya se le quitó.

**No guardar de más**

- **AC-48.6** — CUANDO pasen 30 días [supuesto] desde que se confirmó un pedido, EL sistema DEBERÁ vaciar sus notas para la cocina, solo.
- **AC-48.7** — EL sistema NO DEBERÁ permitir ningún otro cambio en un pedido confirmado: una nota se puede vaciar, nunca escribir ni cambiar por otra.

**Poder decir que no**

- **AC-48.8** — CUANDO la persona apague «Contar cómo uso el menú», EL teléfono DEBERÁ dejar de mandar el conteo desde ese momento, tirar lo que todavía no había mandado y recordarlo en las siguientes visitas.
- **AC-48.9** — MIENTRAS la persona sólo mira el menú, sin unirse a una mesa, EL sistema DEBERÁ dejarle apagarlo; lo que vio antes no sale del teléfono.

**Quién vende**

- **AC-48.10** — MIENTRAS el menú esté a la vista, EL sistema DEBERÁ enseñar al pie el nombre, el domicilio y el teléfono del restaurante, si los escribió.
- **AC-48.11** — CUANDO el dueño cree su restaurante, EL sistema DEBERÁ pedirle el domicilio y el teléfono y decirle quién los va a ver; en Ajustes DEBERÁ poder cambiarlos.
- **AC-48.12** — MIENTRAS falte uno de los dos, EL panel DEBERÁ decírselo al dueño en Ajustes, sin impedirle trabajar.

## Escenarios (uno por criterio)

- **AC-48.1** · Dado que el 3 de enero hubo dos «Ana» en la mesa 7 de La Ceiba, una a las 14:00 y otra a las 21:00 · Cuando se busca «Ana», mesa 7, 3 de enero · Entonces salen dos personas, cada una con su hora, lo que pidió y sus notas, y nada de Beto.
- **AC-48.2** · Dado que se elige a la de las 21:00 · Cuando se confirma · Entonces su lugar dice «Comensal», sus notas están vacías, su conteo no existe y la cuenta sigue en $385.00, pagada.
- **AC-48.3** · Dado que Ana escribe a las 21:10, con su mole «sin nuez» en la cocina · Cuando se confirma, y se vuelve a pedir · Entonces nada cambia las dos veces y sale «la mesa sigue abierta»; a las 22:30 Marisol libera la mesa sin haber cobrado a Ana, se confirma otra vez, y se quita.
- **AC-48.4** · Dado que se quitó lo de Ana y al día siguiente se restaura la copia de anteayer · Cuando se corre con la constancia · Entonces lo de Ana vuelve a quedar vacío, y la constancia no dice «Ana» en ningún lado.
- **AC-48.5** · Dado que Marisol ya no trabaja en La Ceiba · Cuando se quita su nombre · Entonces la comanda que atendió conserva la hora y ya no dice «Marisol».
- **AC-48.13** · Dado que Ana escribe «no cuenten qué platillos vi» · Cuando se confirma sólo eso · Entonces su conteo ya no existe, y su apodo, su nota y su cuenta siguen igual.
- **AC-48.14** · Dado que hubo dos «Ana» esa noche y una escribe «me llamo Ana María» · Cuando se confirma la suya · Entonces sólo esa cambia, también si el apodo lleva comillas o punto y coma; y si antes pidió que se lo quitaran, el comando se niega.
- **AC-48.6** · Dado un pedido confirmado hace 31 días con «soy alérgica al cacahuate» · Cuando pasa el trabajo de fondo · Entonces la nota está vacía y el platillo, su precio y su comanda no cambiaron; la de hace 29 días sigue igual.
- **AC-48.7** · Dado un pedido confirmado · Cuando algo intenta cambiar su nota por otra, su precio o su cantidad, también con la puerta abierta · Entonces la base lo rechaza.
- **AC-48.8** · Dado que Ana abrió tres platillos hace dos segundos · Cuando apaga el interruptor · Entonces esos tres no salen, tampoco lo que abra después, y mañana en otro restaurante sigue apagado.
- **AC-48.9** · Dado que Beto escaneó y no se ha unido · Cuando lo apaga y luego se une · Entonces no se manda nada de lo que vio.
- **AC-48.10** · Dado que La Ceiba escribió los dos · Cuando se baja al final del menú · Entonces se leen, y el teléfono se puede tocar para llamar.
- **AC-48.11** · Dado un dueño nuevo · Cuando crea su restaurante · Entonces los dos campos están ahí, con «Lo ven tus comensales al pie del menú».
- **AC-48.12** · Dado un restaurante de antes, sin domicilio · Cuando el dueño abre Ajustes · Entonces lee qué falta y por qué, y puede seguir trabajando.

## Lente de abuso

- **Pedir los datos de otro.** Quien escribe tiene que coincidir en restaurante, día, hora, mesa, apodo y dos cosas que pidió ([cómo se contesta](../../legal/como-contestar-una-solicitud.md)). El comando enseña una sola persona a la vez, y lo que enseña no sale en el registro del servidor.
- **La puerta de la base.** Quien pueda abrirla sólo puede vaciar notas. No sirve para cambiar un pedido, un precio ni una cuenta.
- **El interruptor** sólo afecta al teléfono de quien lo toca. No avisa a nadie ni cambia su servicio.
- **El domicilio y el teléfono** los escribe el dueño y los ve cualquiera que escanee. Un teléfono con forma de enlace no puede llevar a otro lado que a marcar.

## Fuera de alcance

- Publicar los avisos y las páginas (T-4.5, después de la revisión de legal).
- Un botón para que la persona lo pida desde su teléfono: por correo, como dice el aviso.
- Borrar un restaurante entero (Spec 006, etapa 2) y la purga de 24 meses (fila 13 de `docs/legal/LEEME.md`).
- El conteo de quién entra desde la red del local (AC-42.25) **sigue durante el piloto y se retira al cerrarlo** (T-4.8): es un número por restaurante y día, sin nada de la persona.

## Lecturas de la maestra (Calvin las corrige si no son así)

1. Los 30 días de las notas corren desde que se confirmó el pedido, aunque nadie haya liberado la mesa.
2. El domicilio y el teléfono se piden, pero no impiden crear el restaurante ni recibir comensales.
3. El interruptor nace encendido. Si legal pide lo contrario, cambia el valor de fábrica y nada más.
4. Volver a encenderlo cuenta desde ese momento; lo de antes no se recupera.
5. **Lo que dijo Calvin en B55:** las notas son para la comida, y quien quiera que se borren sus datos lo pide por correo y se hace después de cerrar su sesión en el restaurante. **Se leyó así:** su sesión termina cuando el restaurante libera la mesa, no cuando la persona se levanta, porque hasta entonces su cuenta puede moverse. Vale para todo lo suyo, también el conteo de uso. Quien quiera que se deje de contar en ese momento lo apaga en su teléfono (AC-48.8).
6. La constancia tras restaurar una copia (AC-48.4) no espera: esa solicitud ya se cumplió una vez.
7. Quien no esté de acuerdo con los textos no se une: pide un menú físico o que el mesero tome su pedido. Lo dicen el aviso, el aviso corto y las condiciones.
8. **Corregir un apodo** después de irse lo hace quien opera Carta con una orden (AC-48.14), cuando la mesa ya se liberó. El apodo nuevo sigue las reglas del teléfono y sólo se contesta cuando el comando lo pregunta. No se pega en una sentencia de SQL: con un apóstrofo cambiaba el apodo de todos.
9. **De quién es un aparato** (AC-48.5) lo decide quien lee: el dueño les pone nombre como quiere. El comando enseña todos los del restaurante, cambia solos los que no dejan duda y los demás se incluyen a mano, con su código, que queda junto a la constancia.

## Impacto en el plan

- **INV-3** se ajusta por segunda vez (la primera, ADR-017): **ADR-026**, que escribe T-4.108. Migración sólo de expansión.
- 03 §5 y §5.1, 02 (trabajo de fondo) y los textos de `docs/legal/` cambian en el mismo PR que el código.
- Tareas en 04 §8: **T-4.108** (AC-48.1 a AC-48.7, AC-48.13 y AC-48.14), **T-4.109** (AC-48.8 y AC-48.9) y **T-4.110** (AC-48.10 a AC-48.12). Después de la v0.3.0 y antes del primer restaurante real.
