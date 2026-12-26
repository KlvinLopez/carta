# Spec 011 — Los textos legales en su sitio

**Fecha:** 2026-12-26 · **Estado:** borrador, espera a Calvin · **Pedida por:** Calvin (B47 y B48) y la lista [«Antes de publicar»](../../legal/LEEME.md), filas 2, 3, 4, 6 y 8 · **Historia:** US-49 (nueva) · **ADR:** [ADR-027](../../mvp/adr/ADR-027-los-textos-legales.md) (propuesto) · **Sustituye:** lo que faltaba de T-4.5, que se queda sólo como el acto de publicar

---

## 0. En una página

Los textos ya están escritos y esperan a que los revise alguien de legal. Esto los pone en su sitio mientras tanto, **apagados**. Cuando legal conteste, se corrige el texto, tú pones tu nombre y tu domicilio, eliges una fecha y enciendes. Hasta ese momento Carta se ve como hoy.

| Quién | Qué ve cuando se enciende |
|---|---|
| **Quien come** | El menú, igual que hoy, con cuatro enlaces al pie. Al unirse, unos renglones junto al botón y, debajo, el aviso corto con el interruptor del conteo. Ningún toque de más con el código de seis cifras |
| **Quien atiende** | En la pantalla del PIN, el aviso de su restaurante. Entra igual |
| **Quien tiene el restaurante** | El aviso corto al entrar al panel. Al crear su restaurante, otra vez el aviso y un botón que dice «Acepto y sigo». Si ya lo tenía, una franja en su panel se lo pide, sin detener nada |
| **Cualquiera** | `/privacidad`, `/terminos`, `/acerca` y `/derechos-de-autor`, sin entrar a ninguna parte |

**Decidido en esta spec**

1. **Una sola fuente.** Pantallas y páginas salen de `docs/legal/*.md`. Si legal cambia una frase, se cambia ahí y en ningún otro sitio.
2. **Tu nombre, tu domicilio y tu ciudad** viven en Railway, los escribes tú, y no pasan por el repositorio, por ningún registro ni por el chat.
3. **Un interruptor.** Si falta un dato o una fecha no se publica nada, ni a medias: Carta sigue como hoy y te dice qué falta.
4. **Ningún aviso deja a nadie fuera.** Si un texto no carga, el menú se ve, la mesa abre, el mesero entra y el restaurante se crea.
5. **Se guarda quién aceptó qué y cuándo,** 10 años.

**Abierto** (con mi recomendación, abajo): dónde va el aviso al unirse, cómo se avisa un cambio de términos con los correos apagados, y si el interruptor de «Mis ajustes» apaga también el conteo de la red del local.

**Tamaño:** siete tareas, y una más si dices que sí a la tercera pregunta. Una tabla nueva. Ninguna entra antes de la v0.3.0 y todas van antes del primer restaurante real.

**Lo que esto no hace:** no publica. Publicar es T-4.5, y es tuyo.

---

## Problema

Es viernes, 21:00, en La Ceiba. Ana escanea el QR de la mesa 7, escribe las seis cifras que le enseña Marisol y pide un mole con la nota «sin nuez, soy alérgica». En ningún momento le dijimos quién guarda su apodo, para qué, ni que esa nota no debe llevar un dato de salud. La ley pide decírselo antes de recabarlo: el aviso corto en la pantalla y el sitio del completo; que falte uno de sus elementos es infracción ([marco legal](../../research/2026-12-26-marco-legal-de-carta.md), §2: Ley, arts. 16, fr. II, y 58, fr. V).

Marisol escribe su PIN y tampoco lee nada. Doña Lupe creó su restaurante sin aceptar ningún contrato: si mañana hay un pleito, no hay con qué demostrar qué acordaron.

Los textos que lo arreglan existen y nadie los puede leer.

## Resultado esperado

Con el interruptor encendido, cada persona lee lo que le toca donde le toca, y quien opera Carta puede decir qué versión de cada texto valía un día y cuál aceptó cada restaurante. **Señales:** las cuatro páginas abren sin sesión; ningún restaurante activo sin aceptación pasada una semana [supuesto]; y el tiempo hasta ver el menú (AC-01.1) no cambia.

## Historia

> Como persona que usa Carta para comer, para atender o para llevar mi restaurante, quiero saber quién tiene mis datos y qué acepto, en el momento en que importa y sin que me estorbe, para poder decidir.

## Criterios de aceptación (EARS)

«Publicados» quiere decir: interruptor encendido, los tres datos puestos y la fecha de la primera versión cumplida. Salvo AC-49.5, AC-49.6, AC-49.7, AC-49.30 y AC-49.31, todos valen sólo con los textos publicados.

**Las páginas**

- **AC-49.1** — EL sistema DEBERÁ entregar el aviso de privacidad, las condiciones de quien come, los términos para restaurantes y quién opera Carta a cualquiera, sin sesión y sin cookie, tanto en la dirección de la carta como en la del panel, y sin guardar en su base nada de quien los abre.
- **AC-49.2** — CUANDO alguien abra una de esas páginas con mala señal, EL sistema DEBERÁ poder enseñar el texto completo con la primera respuesta, aunque no lleguen ni el estilo ni la tipografía ni ningún código.
- **AC-49.3** — EL texto de cada página y de cada aviso corto DEBERÁ ser, palabra por palabra, el que revisó legal, con los datos en su lugar.
- **AC-49.4** — CUANDO alguien esté en el menú, en la portada, en la pantalla del PIN, en la entrada del panel o dentro de él, EL sistema DEBERÁ ofrecerle un enlace a la página que le toca, sin que pierda lo que tenía en pantalla. Al pie del menú: el aviso, las condiciones, «Acerca de Carta» y reclamar una foto.

**Publicar**

- **AC-49.5** — MIENTRAS los textos no estén publicados, EL sistema DEBERÁ verse y portarse como antes de esta spec: sin enlaces, sin avisos, sin «Acepto», y con esas direcciones contestando como una que no existe.
- **AC-49.6** — SI con el interruptor encendido falta un dato, uno no vale o, en producción, a un texto le falta su versión con fecha, ENTONCES EL sistema NO DEBERÁ publicar ninguno, DEBERÁ seguir funcionando y DEBERÁ decirle a quien opera Carta qué falta, por su nombre y sin escribir el dato.
- **AC-49.7** — EL sistema NO DEBERÁ tener el nombre, el domicilio ni la ciudad de quien opera Carta en su repositorio, ni escribirlos en ningún registro.

**Quien come**

- **AC-49.8** — CUANDO alguien vaya a unirse a una mesa, por cualquiera de las formas de hacerlo, EL sistema DEBERÁ decirle, antes del toque con que se une, que acepta las condiciones y los dos conteos de uso, y quién verá lo suyo; tener en esa misma pantalla el aviso corto entero; y dejarle abrir las condiciones y apagar el conteo ahí mismo, sin perder las cifras ni lo que armó.
- **AC-49.9** — MIENTRAS el teclado esté abierto para escribir las cifras, EL sistema DEBERÁ dejar enteros a la vista las seis casillas, esos renglones y el botón, sin sumar un toque, también después de un código equivocado. Con la letra más grande que la de fábrica, lo que no quepa se desliza y los renglones quedan siempre antes del botón.
- **AC-49.10** — MIENTRAS alguien sólo vea el menú, EL sistema NO DEBERÁ ponerle delante ningún aviso.
- **AC-49.11** — SI el aviso no ha llegado al teléfono, ENTONCES EL sistema DEBERÁ dejar ver el menú y unirse igual, enseñarle el aviso en la mesa en cuanto llegue y no contarla hasta entonces, ni en el uso del menú ni entre quienes entran desde la red del local.
- **AC-49.12** — CUANDO alguien vaya a escribir una nota para la cocina, EL sistema DEBERÁ decirle, junto al campo, que escriba qué quiere y no el motivo, y que una alergia se le dice al mesero.

**Quien atiende**

- **AC-49.13** — CUANDO alguien vaya a escribir su PIN, EL sistema DEBERÁ enseñarle en esa pantalla el aviso corto, con el nombre y el domicilio de su restaurante, y el completo a un toque, sin retrasar la entrada.
- **AC-49.14** — SI el restaurante no ha escrito su domicilio o su correo, ENTONCES EL sistema DEBERÁ decir con una frase completa a quién pedirlos, en el aviso corto y en el completo, dejar entrar igual, y decirle al dueño en su panel que el aviso de su equipo está incompleto y qué le falta.
- **AC-49.15** — CUANDO el dueño vaya a dar de alta a alguien de su equipo, en Personal o al crear su restaurante, EL sistema DEBERÁ dejarle leer y enseñar, ahí mismo, el aviso que verá esa persona, con los datos de su restaurante.

**Quien tiene el restaurante**

- **AC-49.16** — CUANDO alguien vaya a entrar al panel, o a crear un restaurante, EL sistema DEBERÁ tener a la vista en esa pantalla el aviso corto del dueño, sin taparle con qué seguir.
- **AC-49.17** — CUANDO una persona cree su restaurante, EL sistema DEBERÁ decirle junto al botón qué acepta y qué declara, con un enlace a los términos y otro al aviso que no le hagan perder lo escrito, y al tocarlo guardar a la vez el restaurante y su aceptación, con la versión, la cuenta y la hora de la base, o no guardar ninguno.
- **AC-49.18** — SI el panel no pudo leer los textos, o es una pestaña de antes de publicarlos, ENTONCES EL sistema DEBERÁ dejar crear el restaurante igual, sin dar nada por aceptado.
- **AC-49.19** — MIENTRAS a un restaurante le falte la aceptación, EL sistema DEBERÁ pedírsela en el panel a cada uno de sus dueños, y sólo a ellos, con los mismos enlaces y sin tapar ni detener nada, hasta que acepte uno.
- **AC-49.20** — SI los términos cambiaron mientras la persona los leía, ENTONCES EL sistema NO DEBERÁ dar por aceptada ninguna versión, DEBERÁ enseñarle la nueva y conservar lo que ya había escrito.
- **AC-49.21** — EL sistema DEBERÁ conservar cada aceptación 10 años sin cambiarla ni borrarla, también si el restaurante se da de baja, si la persona deja de ser dueña o si vuelve a aceptar lo mismo.
- **AC-49.22** — CUANDO se quiten los datos de un dueño que lo pidió (AC-48.5), EL sistema DEBERÁ conservar sus aceptaciones sin su nombre, y decirle a quien opera Carta qué se conserva, por qué y hasta cuándo, para que se lo conteste.

**Las versiones**

- **AC-49.23** — CUANDO entre una versión nueva de un texto, EL sistema DEBERÁ conservar la anterior como estaba, con las fechas en que valió y, si tiene página, ofrecerla desde la vigente.
- **AC-49.24** — CUANDO vayan a cambiar los términos, EL sistema DEBERÁ decírselo a cada dueño en su panel, con la fecha y qué cambia, al menos 30 días antes, aunque todavía no haya aceptado los de ahora, y NO DEBERÁ poder publicarse con menos.
- **AC-49.25** — CUANDO una versión de los términos pida aceptarse otra vez, EL sistema DEBERÁ pedírselo a cada restaurante y, MIENTRAS no la acepte, decirle que le siguen valiendo los que aceptó, si aceptó alguno. Una versión que no lo pida entra en su fecha sin pedir nada.
- **AC-49.26** — CUANDO se vayan a usar datos para algo nuevo, EL sistema DEBERÁ decirlo antes de empezar en el aviso corto, y también a los dueños y gerentes que ya tienen su sesión abierta; con quien se unió a su mesa sin haber visto ese aviso, NO DEBERÁ usarlos para eso.
- **AC-49.27** — CUANDO cambie un proveedor que guarde datos del personal, EL sistema DEBERÁ decírselo a cada dueño en su panel 30 días antes o, si la urgencia no lo permite, el mismo día en que cambia y hasta que lo dé por leído.

**Reclamar una foto**

- **AC-49.28** — CUANDO alguien vea en Carta una foto o un texto suyo que no autorizó, EL sistema DEBERÁ ofrecerle una página pública con lo que tiene que decir y un correo ya escrito que sólo hay que completar, sin que Carta reciba ni guarde nada hasta que lo mande. Lo mismo para el restaurante que conteste.
- **AC-49.29** — SI el teléfono no tiene con qué mandar correos, ENTONCES EL sistema DEBERÁ dejar a la vista la dirección, el asunto y el texto para copiarlos.

**Al compartir un enlace**

- **AC-49.30** — CUANDO alguien mande un enlace de Carta por un chat, EL sistema DEBERÁ dar un título, una línea y una imagen de Carta, y NO DEBERÁ decir de qué restaurante ni de qué mesa es.

**Volver atrás**

- **AC-49.31** — SI hay que volver a la v0.3.0 con aceptaciones ya guardadas, ENTONCES los restaurantes DEBERÁN seguir trabajando y las aceptaciones quedar intactas; al avanzar otra vez, se les pide a quienes crearon su restaurante en medio.

**Sólo si [ACLARAR-3] se contesta que sí**

- **AC-49.32** — CUANDO la persona tenga apagado el conteo en «Mis ajustes», EL sistema NO DEBERÁ contarla tampoco entre quienes entran desde la red del local.

## Escenarios (uno por criterio)

Las fechas son de ejemplo: los textos valen desde el lunes 8 de febrero de 2027.

- **AC-49.1** · Dado un teléfono que nunca ha abierto Carta · Cuando abre `/privacidad` en la dirección de la carta y en la del panel · Entonces lee el mismo texto en las dos, no recibe ninguna cookie y ninguna tabla cambia. (El tráfico lo registran Cloudflare y Railway, como dice el aviso §2.)
- **AC-49.2** · Dado que Ana está en el sótano, con una raya de señal · Cuando toca «Aviso de privacidad» y sólo llega el documento · Entonces lee el texto entero, con sus títulos y sus tablas, en letra del sistema.
- **AC-49.3** · Dado que legal cambia «Lo ven tu mesa y el restaurante» · Cuando se cambia en `docs/legal/` y se publica · Entonces la hoja de unirse lo dice así en las cuatro formas, sin tocar otra línea; y si alguien escribe un texto legal dentro de una pantalla, una prueba lo nombra.
- **AC-49.4** · Dado que Beto lleva tres platillos armados sin unirse · Cuando toca «Aviso de privacidad» al pie del menú, lee y vuelve · Entonces sus tres platillos siguen ahí.
- **AC-49.5** · Dado que el interruptor está apagado, con los datos ya puestos · Cuando Ana se une, Marisol escribe su PIN y Doña Lupe crea «La Ceiba Centro» · Entonces los tres ven lo que ven hoy, el botón dice «Continuar» y `/terminos` contesta lo mismo que `/no-existe`.
- **AC-49.6** · Dado que Calvin enciende el interruptor y olvidó el domicilio · Cuando arranca Carta · Entonces todo funciona como antes, nadie ve un corchete, y el registro dice «textos legales: sin publicar; falta LEGAL_DOMICILIO».
- **AC-49.7** · Dado que los tres datos están puestos y una página falla a propósito · Cuando se busca el domicilio en el registro, en el aviso de error y en el repositorio · Entonces no aparece.
- **AC-49.8** · Dado que Ana escanea la mesa 7 · Cuando abre «Unirme», o abre el enlace que le enseñó Beto, o La Ceiba usa la entrada sin código, o se cambia de la mesa 4 · Entonces en los cuatro casos lee los renglones antes de tocar el botón; debajo está «Tus datos en esta mesa» entero, con el interruptor del conteo; y si toca «condiciones», las lee y vuelve con sus cifras y sus platillos.
- **AC-49.9** · Dado un teléfono de 375 × 667 con el teclado abierto · Cuando Ana escribe la sexta cifra · Entonces ve las casillas, los renglones y «Entrar a la mesa» sin mover la hoja, y entra con los mismos toques que hoy. Si se equivoca en una cifra, los sigue viendo enteros junto a «Ese código no es».
- **AC-49.10** · Dado que Beto sólo quiere ver el menú · Cuando escanea, busca «mole» y abre dos platillos · Entonces no aparece ninguna franja, ventana ni hoja.
- **AC-49.11** · Dado que el aviso no llegó por un corte · Cuando Ana escribe sus cifras y vuelve la señal · Entonces entra, en la mesa le aparece «Tus datos en esta mesa», y ni lo que abrió antes de verlo ni su llegada se cuentan.
- **AC-49.12** · Dado que Ana tiene el mole en su orden · Cuando toca «Nota para la cocina» · Entonces lee, bajo el campo, «Escribe qué quieres, no el motivo. Si es una alergia, díselo a tu mesero», además de quién la lee.
- **AC-49.13** · Dado que La Ceiba tiene domicilio y correo · Cuando Marisol abre `/staff/la-ceiba` en el teléfono autorizado · Entonces ve los nombres en el mismo tiempo que hoy, el aviso corto con el domicilio de La Ceiba, y «Aviso de privacidad» le abre el completo ahí mismo.
- **AC-49.14** · Dado que Doña Lupe nunca escribió el domicilio · Cuando Marisol lee el aviso · Entonces el corto y el completo dicen «Su domicilio te lo da el dueño», sin huecos; entra con su PIN; y Doña Lupe lee en Ajustes «Falta tu domicilio. Sin él, el aviso de privacidad de tu equipo está incompleto».
- **AC-49.15** · Dado que Doña Lupe crea La Ceiba y llega al paso «Tu equipo» · Cuando va a dar de alta a Tomás · Entonces encuentra «El aviso que leerá tu equipo», corto y completo, con el nombre y el domicilio de La Ceiba, y se lo puede enseñar en ese teléfono. Lo mismo un mes después, en Personal.
- **AC-49.16** · Dado que alguien abre el panel sin sesión · Cuando ve «Entrar con Google» · Entonces tiene debajo «Tus datos en Carta», ya abierto. Si ya tenía sesión y va a crear «La Ceiba Centro», lo tiene debajo del botón.
- **AC-49.17** · Dado que Doña Lupe escribe «La Ceiba» y toca «Ir» en el teclado, que no acepta nada; abre los términos, los lee y vuelve con todo escrito · Cuando toca «Acepto y sigo» y la base falla a la mitad · Entonces no hay restaurante ni aceptación; lo toca otra vez y quedan los dos, con la versión 1 y la hora de la base.
- **AC-49.18** · Dado que los textos no cargan en su panel · Cuando escribe el nombre y toca el botón, que dice «Continuar» · Entonces su restaurante existe, no hay aceptación, y al siguiente rato aparece la franja de AC-49.19.
- **AC-49.19** · Dado que La Ceiba existe desde diciembre y tiene dos dueños y un gerente · Cuando entran los tres · Entonces la franja la ven los dos dueños y no el gerente; todos trabajan igual; acepta uno y al otro deja de salirle.
- **AC-49.20** · Dado que Doña Lupe dejó la pantalla abierta desde el domingo 21 de marzo y el lunes 22 vale la versión 2 · Cuando toca «Acepto y sigo» · Entonces lee que los términos cambiaron, ve los nuevos, su nombre y su domicilio siguen escritos, y no quedó aceptada ninguna.
- **AC-49.21** · Dado que aceptó el 8 de febrero, dio de baja La Ceiba en junio y la reabrió en agosto · Cuando se busca su aceptación · Entonces está la de febrero, con su hora; y algo que intenta cambiarla o borrarla lo rechaza la base.
- **AC-49.22** · Dado que Doña Lupe pide que quiten sus datos · Cuando se confirma · Entonces su nombre ya no está, la aceptación sigue con la versión, la fecha, el restaurante y un número de cuenta, y el comando imprime la frase para contestarle.
- **AC-49.23** · Dado que el 22 de marzo entró la versión 2 de los términos · Cuando alguien abre `/terminos` y toca «Versiones anteriores» · Entonces lee la 1 entera, con «Valió del 8 de febrero al 21 de marzo de 2027».
- **AC-49.24** · Dado que la versión 2 vale desde el 22 de marzo · Cuando Doña Lupe abre su panel el 19 de febrero · Entonces lee «Los términos cambian el 22 de marzo», qué cambia y que puede irse antes, también si todavía le falta aceptar los de ahora; y si alguien intenta sacarla con fecha del 10 de marzo, la versión de Carta que la lleva no se puede publicar.
- **AC-49.25** · Dado que la versión 3 pone un precio · Cuando llega su fecha y Doña Lupe no la ha aceptado · Entonces La Ceiba trabaja igual y su panel dice «Para ti siguen valiendo los que aceptaste». La versión 2, que sólo aclaraba una sección, no le pidió nada.
- **AC-49.26** · Dado que se va a guardar algo nuevo de los dueños · Cuando Doña Lupe, que no ha cerrado sesión en un mes, abre su panel · Entonces una franja se lo dice antes de que empiece, y lo mismo al gerente. Ana lo lee en el aviso corto la próxima vez que se una; con Beto, que tenía abierto el aviso de ayer cuando se unió a las 00:05, no se usa.
- **AC-49.27** · Dado que Carta se muda de servidor y el de ahora guarda los nombres del equipo · Cuando se decide con tiempo · Entonces Doña Lupe lo lee 30 días antes; y si el de ahora falla y hay que mudarse hoy, lo lee hoy, con la razón.
- **AC-49.28** · Dado un fotógrafo que ve su foto en el menú de La Ceiba · Cuando abre `/derechos-de-autor` y toca «Escribir el reclamo» · Entonces ve junto al botón a quién le llegarán sus datos, se abre su correo con el asunto «Derechos de autor», los cinco datos por llenar y la frase bajo protesta; si lo cierra, Carta no se enteró.
- **AC-49.29** · Dado que abrió la página en una computadora sin programa de correo · Cuando toca el botón y no pasa nada · Entonces tiene en la página la dirección, el asunto y el texto, que puede seleccionar y copiar.
- **AC-49.30** · Dado que Beto manda por chat el enlace de la mesa 7 · Cuando el chat arma la vista previa · Entonces se ven «Carta», una línea y la imagen de Carta, y no dice La Ceiba ni el número de mesa.
- **AC-49.31** · Dado que hay 3 aceptaciones guardadas y se vuelve a la v0.3.0 · Cuando un cuarto restaurante se crea y después se avanza otra vez · Entonces los cuatro trabajaron todo el tiempo, las 3 siguen iguales y sólo al cuarto le sale la franja.
- **AC-49.32** · Dado que Ana apagó «Contar cómo uso el menú» en otro restaurante · Cuando se une a la mesa 7 con el wifi de La Ceiba · Entonces el número de personas del día no cambia.

## Lente de abuso

Cada punto que podría bloquear a alguien o avisarle algo, quién lo provoca desde fuera y a quién deja fuera.

| Punto | Quién lo provocaría | A quién dejaría fuera | Qué lo impide |
|---|---|---|---|
| El aviso al unirse | Alguien que satura el límite de peticiones desde el wifi del local | A quien se quiere sentar, si unirse esperara al aviso | Unirse nunca espera (AC-49.11). El menú se pide antes y no depende de él |
| El conteo, atado a haber visto el aviso | El mismo | A nadie: se cuenta de menos | Es el lado seguro. Con los textos apagados se cuenta como hoy |
| La espera de 30 días, revisada al publicar | Nadie de fuera: una aprobación que se atrasa | A todos, si detuviera un arreglo urgente o una marcha atrás | Una versión que ya se publicó antes no la detiene. Una que nadie ha visto todavía puede recorrer su fecha en un PR (ADR-027 §5) |
| Un domicilio raro del restaurante | El dueño, con corchetes o un salto de línea | A su equipo, si el aviso tumbara la lista de nombres | Los datos entran como texto, después de leer el escrito. Si aun así falla, sale la lista sin aviso |
| «Acepto y sigo» | Nadie de fuera: la versión sólo cambia con un despliegue | A quien crea su restaurante justo en el cambio de fecha | Se le enseña la nueva y toca otra vez (AC-49.20). Si los textos no cargan, se crea sin aceptación (AC-49.18) |
| La franja en el panel | Un gerente enojado, si pudiera aceptar o rechazar por el dueño | A nadie | Sólo la ven y la tocan los dueños, y no detiene nada (AC-49.19) |
| Un restaurante cuyo único dueño perdió su cuenta | Nadie | Al restaurante, si faltar la aceptación lo apagara | No se apaga nunca. Quien opera Carta lo ve en su lista y lo busca |
| El domicilio del restaurante en el aviso del personal | El dueño, con un texto hostil | A su equipo | Sale como texto. Si falta, hay frase y se entra igual (AC-49.14) |
| El correo del restaurante, que hoy no ve su equipo | Alguien con el enlace de `/staff` | — | Sólo lo recibe un aparato autorizado, como la lista de nombres |
| La página de reclamos | Un competidor que reclama tres fotos para cerrarle la cuenta a La Ceiba | A La Ceiba | La página no quita nada: arma un correo que lee una persona, con una guía de qué revisar. Los términos hablan de reclamos **válidos** y dejan contestar. Mentir tiene sanción, y la frase lo dice |
| El buzón `hola@carta.cooking` | Quien junta direcciones para mandar basura | Entierra una solicitud con plazo de ley | Ya es público en los textos. Queda como riesgo: la guía para contestar pide revisar el correo no deseado (T-4.113) |
| El nombre y el domicilio de quien opera Carta | Cualquiera | — | La ley pide que estén a la vista. Se piden a los buscadores que no guarden esas páginas (lectura 3) |
| El interruptor, o un dato mal escrito después de publicar | Quien pueda tocar Railway; un error de dedo; un texto nuevo que se olvidó publicar | A nadie del servicio, pero las páginas dejan de abrir, y los textos dicen que están «siempre» ahí | Es una cuenta de Calvin. El monitor que vigila que Carta esté viva vigila también `/privacidad`, y una prueba no deja entrar un texto nuevo sin su versión en vigor |

**Un sábado lleno, sin ataque:** 40 mesas entran entre 20:30 y 21:30. Cada teléfono hace una petición más, chica y guardable un rato, después de pintar el menú. Nadie toca un botón de más con código. En los restaurantes que eligieron la entrada sin código sí hay un toque de más: hoy «Unirme» entra directo, y pasaría a abrir la misma hoja con los renglones, el aviso y el botón.

## Fuera de alcance

- **Publicar** (T-4.5) y cambiar lo que dicen los textos. Las frases que faltan están al final, para que legal las vea.
- Mandar correos solos, casillas, firmas, o guardar quién vio un aviso. Que se enseñó se prueba con la versión publicada ese día.
- Un formulario que reciba reclamos o solicitudes, y un botón para quitar una foto reclamada (fila 12 de la lista: es un paso a mano).
- Pedir razón social o RFC, como hace el prototipo: sirven para cobrar, y la v1 no cobra.
- Que el restaurante suba su propio aviso o cambie el de su equipo.
- La purga a los 10 años. La primera aceptación no los cumple antes de 2037; se anota en la lista de `docs/legal/`, «Con fecha».
- Borrar una cuenta o un restaurante enteros (Spec 006, etapa 2).

## Lo que ya está y lo que no

| | Hoy | Falta |
|---|---|---|
| Título de la carta y del panel | Sí: «Carta» y «Carta · Panel» | Nada |
| Favicon | Sí, en las dos, y el ícono para la pantalla de inicio | Nada |
| Descripción | Sólo en la carta | La del panel |
| Imagen y título al compartir (`og:`) | Nada | Todo (T-4.118) |
| Direcciones apartadas para que ningún restaurante se llame así | `acerca`, `privacidad`, `terminos` | `derechos-de-autor` |
| Quién lee la nota, junto al campo | Sí (AC-10.5) | La frase de AC-49.12 |

**Lo que se miró en el prototipo.** `login.jsx` tiene un botón «Privacidad» al pie de la entrada, sin destino. `admin-onboarding.jsx` crea la cuenta en el paso 0 sin pedir que se acepte nada, y en el paso 1 pide «Datos legales» que son para cobrar. Las maquetas `p21a` (dueño) y `p19a` (mesero) sí ponen «Acepto los Términos de Servicio y la Política de Privacidad» con casilla. Aquí va sin casilla: la [hoja para legal](../../legal/hoja-para-revisar.md) propone que el dueño acepte con un botón (§2) y que a quien come le baste el aviso a la vista (§1, punto 5). Al mesero no se le pide aceptar: es un aviso de su restaurante, y todo lo que se usa es necesario para su trabajo. Ninguna pantalla de comensal del prototipo tiene un aviso, así que AC-49.8 no tiene referencia.

## Preguntas abiertas

- **[ACLARAR-1] ¿Dónde va el aviso cuando alguien se une a la mesa?**
  Escenario: Ana tiene el teclado abierto y Marisol, de pie junto a ella, le enseña las seis cifras.
  - **A (recomendada).** Unos renglones entre las casillas y el botón, y el aviso corto entero debajo del botón, en la misma hoja. Cero toques de más. Lo débil: mientras escribe, el teclado tapa el aviso corto y sólo ve los renglones, y nuestros textos dicen que acepta el conteo «después de ver el aviso corto». Por eso los renglones ya nombran los dos conteos.
  - **B.** El aviso corto primero, con «Seguir», y después las casillas. Nadie puede decir que no lo vio. Un toque más para cada persona, cada vez, con Marisol esperando.
  - **C.** B la primera vez en cada teléfono y A las siguientes. El «ya lo vio» vive en el teléfono y se pierde en modo privado.
  Va también en la hoja para legal. Si pide B, cambia sólo esa hoja de la pantalla.

- **[ACLARAR-2] ¿Cómo se avisa un cambio de los términos, si los correos de Carta están apagados (B31)?**
  Escenario: el 19 de febrero decides cambiar los términos. La sección 14 le promete a Doña Lupe un correo 30 días antes.
  - **A (recomendada).** Lo ve en su panel y además tú le escribes desde `hola@carta.cooking`, con la lista de todos los dueños que te da un comando. Con uno a tres restaurantes son uno a tres correos.
  - **B.** Encender los correos automáticos sólo para esto. Pide abrir la cuenta que dejaste fuera, y ese servicio entra en la lista de proveedores del aviso.
  - **C.** Cambiar la sección 14 a «te avisamos en tu panel». Quien no abre su panel no se entera, y legal tendría que verlo. La sección 10 (el precio, «por escrito») se queda como está.

- **[ACLARAR-3] ¿Apagar «Contar cómo uso el menú» apaga también el conteo de quién entra desde la red del local?**
  Escenario: Ana lo apagó. Se une con el wifi de La Ceiba y el número del día sube en uno, sin nada de ella. El aviso le dice que para ése escriba un correo, y la hoja para legal reconoce que la ley pide poder negarse antes y por el mismo medio (punto 4).
  - **A (recomendada).** Sí, el mismo interruptor apaga los dos, desde ese momento. Una tarea chica (T-4.119). Cambian el aviso §2, el aviso corto y el nombre del interruptor. El número del piloto sale un poco más bajo.
  - **B.** Se queda como está hasta cerrar el piloto (B48). Es lo decidido hoy, y es lo contrario de lo que la hoja ya le propone a legal: habría que corregir su punto 4.
  - **C.** Se quita ese conteo ya. Cambian los mismos textos y además el aviso del personal §2. Se pierde el dato que iba a decir si la red del local ayuda a cuidar la entrada (registro A1).

## Lecturas que Calvin aprueba al fusionar

1. **Publicar es todo o nada.** No se puede encender sólo la privacidad y dejar los términos para después.
2. **Tu domicilio lo va a leer cada persona que se una a una mesa,** no sólo quien abra la página: la ley lo pide también en el aviso corto. Si no quieres que sea el de tu casa, pregúntale a legal qué otro vale, antes de publicar.
3. **Se les pide a los buscadores que no guarden esas páginas,** para que tu nombre no lleve a tu domicilio. Siguen abiertas para quien tenga el enlace. A cambio, «Acerca de Carta» tampoco sale en Google.
4. **La versión nueva entra sola en su fecha,** a las 0:00 del centro de México.
5. **Todo cambio de los términos espera 30 días,** hasta una coma. Es lo que promete la sección 14. Para salir a tiempo conviene escribirlo 45 días antes [supuesto: 30 más dos semanas para que llegue a producción].
6. **Sólo se vuelve a pedir «Acepto» por un precio, o porque legal lo diga.** Los demás cambios se avisan y ya.
7. **Quien ya tiene restaurante no acepta nada por quedarse callado.** La franja se queda hasta que acepte, y nunca le quita el servicio.
8. **Con dos dueños basta uno.** El gerente no firma.
9. **La aceptación se conserva sin el nombre** cuando alguien pide que se quiten sus datos. Queda «una cuenta que era dueña de La Ceiba aceptó la versión 1 tal día». Respeta lo que ya aprobaste (AC-48.5). A legal se le pregunta si basta.
10. **La nota para la cocina también espera al interruptor,** porque el encargo pide que nada cambie antes. Podría salir sola desde hoy: no lleva ningún dato tuyo. Si la quieres ya, dilo.
11. **En la versión anterior de un texto no sale tu nombre ni tu domicilio,** sino a dónde pedirlos: el de entonces pudo cambiar, y Carta sólo tiene el de ahora. El de entonces lo tienes tú: cada vez que publicas o cambias uno de esos datos, guardas en PDF, fuera del repositorio, las páginas y las tres pantallas con aviso corto.
12. **La página para reclamar una foto usa el mismo interruptor,** así que puede no estar el 2 de febrero de 2027 si legal no ha contestado. Ningún restaurante real entra antes de publicar, y sin él no hay fotos de nadie más. Que entonces no obligue es [supuesto]: se le pregunta a legal.
13. **En staging se ven con datos inventados** y la frase «Texto en revisión: todavía no vale».
14. **Si te mudas o cambias de nombre,** todo sale con el dato nuevo en cuanto lo cambias en Railway, y la guía te pide sacar ese día una versión nueva del aviso. Los términos no cambian de versión: su texto es el mismo y sólo cambia el dato, así que no esperan 30 días. A legal se le pregunta.
15. **Cualquiera puede leer el aviso del personal** en una página, sin los datos de ningún restaurante. Los términos lo enlazan, y hoy ese enlace no llevaría a ninguna parte.

## Frases que legal todavía no ha visto

Las trae esta spec porque las pantallas las necesitan. Entran a `docs/legal/` con T-4.112 y se le mandan a legal con lo demás.

| Dónde | Propuesta |
|---|---|
| Junto al botón de unirse | «Al unirte aceptas las [condiciones] y los dos conteos de uso que verás abajo. Tu mesa y el restaurante ven tu apodo y lo que pides.» |
| Lo mismo, si ya apagó el conteo | «Al unirte aceptas las [condiciones]. El conteo de uso está apagado en este teléfono. Tu mesa y el restaurante ven tu apodo y lo que pides.» Si [ACLARAR-3] es B, la frase de en medio dice «Apagaste el conteo del menú; el de la red del local sigue, y abajo está cómo pedir que no.» |
| Bajo la nota para la cocina | «Escribe qué quieres, no el motivo. Si es una alergia, díselo a tu mesero.» (propuesta de la lista, fila 6) |
| Junto al botón de crear el restaurante | «Al tocar «Acepto y sigo» aceptas los [términos del servicio] por tu restaurante y confirmas que recibiste el [aviso de privacidad]. Declaras que eres mayor de edad y que puedes firmar por el restaurante.» |
| Franja para quien ya tenía restaurante | «Falta que aceptes los [términos del servicio] para [NOMBRE DEL RESTAURANTE]. Nada se detiene mientras tanto. Al tocar «Acepto» los aceptas por tu restaurante y confirmas que recibiste el [aviso de privacidad]. Declaras que eres mayor de edad y que puedes firmar por él.» |
| Franja de un cambio | «Los términos cambian el [fecha]. [Qué cambia.] Si no estás de acuerdo, puedes irte antes de esa fecha y te siguen valiendo los de ahora hasta que te vayas.» |
| Aviso del personal, corto, sin domicilio | «[NOMBRE DEL RESTAURANTE] es responsable de tus datos. Su domicilio te lo da el dueño. Carta los guarda por encargo del restaurante.» |
| Aviso del personal §1, sin domicilio | «[NOMBRE DEL RESTAURANTE] decide a quién da de alta y con qué nombre, y es responsable de tus datos. Su domicilio te lo da el dueño.» |
| Aviso del personal §7, sin correo: sustituye a «Pídelo al restaurante, en persona con el dueño o en [CORREO DEL RESTAURANTE].» | «Pídelo al restaurante, en persona con el dueño.» |
| Una versión anterior | «Esta versión valió del [fecha] al [fecha]. La vigente está en carta.cooking/[página]. Quién operaba Carta entonces y su domicilio te los decimos si escribes a hola@carta.cooking.» |
| Página de reclamos, junto a cada botón | «Lo que escribas nos llega por correo. Le avisamos al restaurante y, si contesta, te mandamos una copia. Qué hacemos con tus datos: [aviso de privacidad, sección 4].» |
| `aviso-de-privacidad.md` §3, que hoy no lo dice | «Cuando aceptas los términos guardamos qué versión fue, el día y la hora, tu restaurante y un identificador de tu cuenta, 10 años, como prueba del contrato. Se conserva aunque pidas que quitemos tus datos, sin tu nombre.» En «Qué datos» y en «Cuánto los guardamos», y en el [inventario](../../legal/inventario-de-datos.md) |
| `aviso-de-privacidad.md` §3, «Quién los ve» | «Tu personal ve el domicilio y el correo de contacto de tu restaurante en su propio aviso.» |
| `aviso-de-privacidad.md` §7, lo que queda en el teléfono | «qué aviso ya te enseñamos», en la lista del comensal y en la del panel |
| `terminos.md` §1, que hoy sólo cubre a quien lo está creando | «El contrato empieza cuando aceptas estos términos, al crear tu restaurante en Carta o después en tu panel.» |
| `aviso-del-personal.md`, corto: dice «tus compañeros y el dueño», y el §5 añade a los gerentes | «Quién lo ve: tus compañeros, el dueño y los gerentes.» |
| Si [ACLARAR-3] es A: aviso §2 y aviso corto | «Los dos se apagan en «Mis ajustes», al pie del menú, también antes de unirte.» Se quita «El interruptor no cambia el conteo de personas…» del §2 y «Para lo demás, escribe a…» del corto |

**«Acerca de Carta»**, que no existía:

> Carta es la herramienta con la que un restaurante te enseña su menú en tu teléfono y recibe lo que pide tu mesa. Se abre con el QR de la mesa, sin instalar nada y sin cuenta.
>
> **Quién la opera.** [NOMBRE DEL RESPONSABLE], con domicilio en [DOMICILIO].
>
> **Lo que Carta no hace.** No cobra, no factura y no toca la propina. La comida, los precios y el servicio son del restaurante.
>
> **Escríbenos** a hola@carta.cooking: una duda, una falla, tus datos, o si quieres Carta en tu restaurante.

**Preguntas que se suman a la hoja** (las escribe T-4.112):

1. ¿Basta el aviso corto debajo del botón, en la misma pantalla, con los renglones a la vista ([ACLARAR-1])?
2. Si el texto no llega por un corte, la persona se une sin haberlo visto y se le enseña en cuanto llega, sin contarla. ¿Es aceptable, o hay que detenerla?
3. El restaurante que no escribe su domicilio deja incompleto el aviso de su equipo. Se lo pedimos y no se lo exigimos (B48). ¿Basta?
4. ¿Basta la aceptación sin el nombre de la persona (lectura 9)? ¿Los 10 años corren desde que se acepta o desde que el contrato termina? Mientras no contesten, no se borra ninguna.
5. Cambiar el domicilio de quien opera Carta, ¿es un cambio de los términos que espera 30 días (lectura 14)?
6. El reglamento pide un «formulario público». ¿Basta una página con los datos que hay que dar y un correo ya escrito? ¿Obliga antes de tener la primera carta de un tercero (lectura 12)?

## Impacto en el plan

- **[ADR-027](../../mvp/adr/ADR-027-los-textos-legales.md)** (propuesto): de dónde sale el texto, dónde viven los datos, las versiones y la aceptación. Enmienda la lista de rutas sin token de `/admin` (ADR-023 y ADR-025). No cambia ninguna regla dura.
- **03:** una tabla nueva, con candado de §5.1, en la migración `0028`. **02 §4, §5 y §12:** cuatro páginas y las rutas de los textos. Los cambia cada tarea en su PR.
- **Tareas en 04 §8:** T-4.112 a T-4.119. T-4.5 queda como publicar.

| Tarea | Qué | Carril | Criterios |
|---|---|---|---|
| **T-4.112** | El motor: texto, datos, interruptor, versiones | I, con `app/core/` y `compartido/textos/` | AC-49.3, .5, .6, .7, .23, .24, .27 |
| **T-4.113** | Las cuatro páginas | I | AC-49.1, .2, .23, .28, .29 |
| **T-4.114** | Quien come | E, con un pedazo de D | AC-49.4, .8 a .12 |
| **T-4.115** | Quien atiende, y el aviso en Personal y en Ajustes | G, H y C, con una ruta de A | AC-49.4, .13, .14, .15 |
| **T-4.116** | La aceptación, en el servidor | A | AC-49.17, .19 a .22, .27, .31 |
| **T-4.117** | El dueño en su panel | C | AC-49.4, .15 a .20, .24 a .27 |
| **T-4.118** | El enlace al compartirse | C | AC-49.30 |
| **T-4.119** | El «no» también vale para la red | E | AC-49.32 |

**Qué corre a la vez.** T-4.112 va primero. Después, a la vez: T-4.113, T-4.114, T-4.115 y T-4.116 (las dos últimas tocan `app/api/admin/`, cada una en un archivo suyo, y las dos regeneran el contrato). T-4.117 va tras T-4.116 y T-4.115 (comparte `admin/personal/` y `admin/ajustes/`). T-4.118 no depende de nada. T-4.119 va tras T-4.114.

**Con lo que ya está hecho y sin entrar a `master`:**

| Hecho y esperando | Archivos que comparte | Con cuál |
|---|---|---|
| T-4.84 | `admin/alta/`, `migrations/` | T-4.117; el número de la migración, T-4.116 |
| T-4.90 | estilos de `admin/{acceso,alta,ajustes,personal}/`, `verificar-letra.mjs` | T-4.115, T-4.117 |
| T-4.92 | estilos de `comensal/`, `orden.test.tsx`, `verificar-letra.mjs` | T-4.114 |
| T-4.71 | `personal/`, `app/core/sitios.py` y las cabeceras, `verificar-personal.mjs` | T-4.113, T-4.115 |
| T-4.110 | `PieDelMenu.tsx`, `admin/{alta,ajustes}/`, `verificar-textos.mjs` | T-4.114, T-4.115, T-4.117 |
| T-4.108 (en curso) | `migrations/`, `scripts/derechos.py`, 03 §5.1 | T-4.116 |
| T-4.107 y T-4.109 | `HojaInferior`, `comensal/analitica/cola.ts` | T-4.114, T-4.119 |

Por eso ninguna empieza sobre el `master` de hoy: parten de la rama donde esas ya estén unidas, después de la v0.3.0.
