# Las 14 preguntas para el abogado (archivado)

**Archivado el 26 de diciembre de 2026 (T-4.101).** Lo vigente está en [`docs/legal/`](../legal/LEEME.md): textos completos y una [hoja para quien revise](../legal/hoja-para-revisar.md) con ocho puntos de criterio y dieciséis posturas con su fundamento.

**Qué se aprendió**

- **Una pregunta abierta no se puede revisar.** Catorce preguntas y tres borradores con corchetes le pedían a un abogado que escribiera los textos. Una postura escrita, con su artículo y su riesgo, se contesta con «sí» o con una corrección.
- **Casi todo se resolvía leyendo la fuente.** «No pude confirmar si el reglamento de 2011 sigue vigente» se contestó revisando los sumarios del DOF. Antes de preguntar, se abre la ley.
- **Un borrador caduca con el código.** En ocho días los borradores decían tres cosas que ya no eran ciertas: que el personal aprueba quién entra, que el reporte semanal no existe y que la carta no se puede descargar.
- **Lo que un texto ofrece se prueba contra la base.** El aviso ofrecía quitar las notas de un comensal; al intentarlo, la base lo rechazó (INV-3).

Lo que sigue es el documento como estaba el 25 de diciembre de 2026. No se usa para decidir.

---

## Preguntas para el abogado de datos personales

> **Borrador para el abogado que busca Calvin. No es asesoría legal.** Estado: **borrador 1, 18 de diciembre de 2026** (T-4.21; tarjeta D5 del [registro de decisiones](../plan/decisiones/registro.json)). Reúne lo que pide **juicio de un abogado** y no se puede resolver leyendo el código. Cada pregunta trae su contexto, lo que dice la ley (con fuente), lo que hace Carta hoy (con archivo) y una propuesta de partida **sin revisar**.
>
> **Antes de leerlo:** [`inventario-de-datos.md`](../legal/inventario-de-datos.md) (qué datos), [`aviso-de-privacidad.md`](../legal/aviso-de-privacidad.md), [`terminos.md`](../legal/terminos.md) y [`../piloto/acuerdo.md`](../piloto/acuerdo.md). Los marcadores `[NOMBRE DEL RESPONSABLE]` y `[DOMICILIO]` no se llenan en este repositorio, que es público; el correo de Carta es `hola@carta.cooking`.
>
> **Ley de referencia:** [Ley Federal de Protección de Datos Personales en Posesión de los Particulares, texto vigente, última reforma DOF 14-11-2025](https://www.diputados.gob.mx/LeyesBiblio/pdf/LFPDPPP.pdf) (en adelante, «la ley»; «Nueva Ley publicada en el DOF el 20 de marzo de 2025»; **consultada el 18 de diciembre de 2026**). Autoridad: **Secretaría Anticorrupción y Buen Gobierno** (art. 2, fr. XV, y art. 39), que sustituyó al INAI. Los artículos que se citan los leí en ese texto; **no leí ningún reglamento ni lineamiento** (pregunta 10).

## Cómo usar este documento

Cada pregunta termina con **«Lo que necesitamos del abogado»**: una decisión o un texto. Las preguntas 1 a 9 son las que pedía el brief de T-4.21; la 10 y la 11 salieron al escribir los borradores; la 12 a la 14 completan la tarjeta D5.

---

## 1. Transferencias a proveedores, incluidos los de fuera de México

**Contexto.** Carta usa proveedores que reciben o procesan datos: hospedaje y base de datos (Railway), borde, caché y almacenamiento de fotos, PDF y respaldos (Cloudflare y su almacenamiento R2), inicio de sesión del operador (Firebase, de Google) y una API de inteligencia artificial (Anthropic) que recibe el **PDF de la carta del restaurante** para proponer un borrador de menú. Detalle en [`inventario-de-datos.md`](../legal/inventario-de-datos.md) §5. **No se envían datos de comensales** a la API de IA. Los servidores de Railway están en California, Estados Unidos (dato de Calvin del 25 de diciembre de 2026).

**La ley.** «Transferencia» es la comunicación de datos a una persona distinta de la titular, del responsable **o de la persona encargada** (art. 2, fr. XX). Si los proveedores son **encargados** (art. 2, fr. XII: «trate datos personales por cuenta del responsable»), no hay transferencia. Si el responsable transfiere a un tercero, debe comunicarle el aviso y el aviso debe incluir una cláusula en la que la persona titular **acepte o no** la transferencia (art. 35); hay excepciones sin consentimiento (art. 36, entre ellas fr. IV, necesaria por un contrato en interés de la persona titular, y fr. VII, mantenimiento de la relación jurídica). El texto vigente no usa la figura de «remisión»: sólo «persona encargada» (art. 2, fr. XII) y «transferencia».

**Lo que hace Carta hoy.** Nada especial: no hay contratos de encargado firmados con los proveedores; se usan sus términos estándar. [supuesto, sin verificar]

**Propuesta de partida.** Tratar a Railway, Cloudflare, Firebase y Anthropic como **encargados** (prestan un servicio por cuenta de Carta), y a Firebase como proveedor del inicio de sesión del operador. El restaurante donde está el comensal es otro **responsable** que recibe los datos de su mesa.

**Lo que necesitamos del abogado.**
1. ¿Son encargados? ¿Qué debe decir el contrato con cada uno (términos de procesamiento de datos ya publicados por los proveedores)? ¿Basta aceptar sus términos?
2. ¿Hace falta la cláusula de aceptación del art. 35 en el aviso? Si sí, ¿cómo se redacta para un comensal anónimo que no tiene cuenta?
3. ¿Hay condiciones especiales por enviar datos fuera de México?
4. ¿El PDF de una carta contiene datos personales que obliguen a algo (nombre de un chef, teléfono de contacto)?

---

## 2. Quién es responsable y quién encargado

**Contexto.** El paquete de agosto ([`08_Security_Compliance.md`](../mvp/08_Security_Compliance.md) §2.1) decía: «Para los datos de comensales, **Carta es responsable**. Para los datos operativos del restaurante (menú, mesas, comandas), Carta actúa como **encargado**». Es anterior a la v1 y a la ley de 2025, y mezcla dos cosas. En la v1, el comensal es anónimo para Carta pero **no para el restaurante** (ve su apodo en la mesa y le sirve), y el restaurante es, para su personal, el empleador.

**La ley.** «Responsable» es la persona que trata datos (art. 2, fr. XIV y XVI); «encargada» es quien los trata por cuenta del responsable (art. 2, fr. XII). Los principios de licitud, finalidad, lealtad, consentimiento, calidad, proporcionalidad, información y responsabilidad obligan al responsable (art. 5).

**Lo que hace Carta hoy.** El aviso de privacidad y el acuerdo de piloto quedaron con **roles pendientes**; el borrador de partida del acuerdo (§6.1) asigna: comensal, Carta y/o restaurante; personal, el restaurante como responsable y Carta como encargado; operador, Carta responsable.

**Lo que necesitamos del abogado.** Quién es responsable de cada tipo de dato y cómo se refleja en **un solo aviso** (el del comensal lo lee antes de que el restaurante intervenga). ¿Debe haber **dos avisos** (Carta y cada restaurante)? ¿Quién publica qué?

---

## 3. Datos del personal (nombre y PIN sólo como hash)

**Contexto.** Se guarda el nombre que escribe el dueño, el rol, el PIN **sólo como hash Argon2id** (regla dura 11), intentos fallidos, último acceso y las **acciones** de la persona en la mesa (qué atendió, qué pago validó, a quién se anota la propina). Un aparato autorizado guarda su nombre, su último uso y la última persona que lo usó. Ver [inventario §4.1](../legal/inventario-de-datos.md). No se guardan apellidos obligatorios, correo, teléfono, CURP, RFC ni datos de nómina ([`08` §7](../mvp/08_Security_Compliance.md) decía «datos laborales de meseros: no aplica» para el MVP; **la v1 sí registra sus acciones**).

**La ley.** Los datos de una persona identificable son datos personales (art. 2, fr. V). Quien trata datos debe informar por aviso (art. 14 y 15) y el consentimiento es por regla tácito, salvo datos sensibles y financieros (art. 7 y 8). Se exceptúa el consentimiento cuando los datos se requieran para cumplir obligaciones derivadas de una relación jurídica entre la persona titular y el responsable (art. 9, fr. IV).

**Preguntas.**
1. ¿Hace falta un aviso de privacidad específico para el personal? ¿Quién lo da: el restaurante (empleador) o Carta?
2. ¿El registro de acciones por persona es un tratamiento de datos laborales con requisitos propios? ¿Se puede considerar necesario para la relación laboral (art. 9, fr. IV)?
3. ¿Un PIN sólo como hash cuenta como dato personal? (Como hash de un número de 4 a 6 dígitos, no se puede considerar anónimo.)
4. **La propina que se «anota» a quien valida el pago es dato laboral con efecto en ingresos del trabajador.** ¿Qué implica para Carta que **nunca** la cobre ni la reparta? (ver pregunta 12.)

---

## 4. Baja del restaurante con borrado de datos (tarjeta E2 y regla dura 9)

**Contexto.** Calvin quiere que el operador pueda **dar de baja su restaurante con un botón, borrar sus datos y borrar su cuenta** (respuesta 19 del cuestionario de la Fase 2; tarjeta E2). Choca con la **regla dura 9** (sin borrado físico de entidades con historial: `activo = false`): el historial de órdenes y comandas está ligado por llaves foráneas con `ON DELETE RESTRICT`, y [03 §7](../plan/03_Datos_v1.md) dice: «`restaurante` nunca se borra físicamente: la baja es `activo = false`», la da su dueño y puede descargar su carta. El paquete de agosto prometía además «los datos se exportan y se eliminan en 30 días» ([`08` §6](../mvp/08_Security_Compliance.md), punto 5): **no está construido, contradice la regla 9 y los respaldos conservan 30 días más.**

**La ley.** El derecho de **cancelación** (art. 24) lleva a un **bloqueo** y luego a la supresión; el bloqueo dura lo que la prescripción de las acciones de la relación jurídica y el responsable «podrá conservarlos exclusivamente para efectos de las responsabilidades nacidas del tratamiento». El art. 25 lista cuándo **no** hay que cancelar. Los datos que dejaron de ser necesarios se suprimen «previo bloqueo» (art. 10). Los datos relativos al incumplimiento de obligaciones contractuales se eliminan a los **72 meses** (art. 10). El art. 25 dice que no hay que cancelar, entre otros casos, cuando los datos se refieran a las partes de un contrato y sean necesarios para su desarrollo y cumplimiento (fr. I), deban tratarse por disposición legal (fr. II) u obstaculicen actuaciones vinculadas a obligaciones fiscales (fr. III). Los plazos de prescripción aplicables a este caso quedan para el abogado.

**Preguntas.**
1. ¿La regla 9 (baja lógica que conserva el historial) es compatible con el derecho de cancelación o es un bloqueo válido? ¿Por cuánto tiempo?
2. ¿Qué se puede **borrar** al dar de baja (cuenta del operador, personal, fotos, PDF) y qué debe **conservarse** (órdenes y comandas con importes: ¿obligaciones fiscales o mercantiles? ¿qué plazo?).
3. Los **respaldos** cifrados conservan 30 días: ¿cuenta como supresión si el dato desaparece de la base y de los respaldos al vencer el ciclo?
4. ¿Es razonable **anonimizar** (disociar, art. 2, fr. IX) en lugar de borrar: quitar apodos, notas y nombres del historial y conservar los importes?
5. El acuerdo de piloto no promete el borrado en 30 días hasta que exista; ¿qué texto sí se puede firmar?
6. Desde la [Spec 006](../specs/006-baja-de-un-restaurante/spec.md) (aprobada en su etapa 1 el 23 de diciembre de 2026), el dueño **apaga** su restaurante y todavía no se borra nada. ¿Una baja que pide el restaurante es una *cancelación* del art. 24, o el fin de un contrato? Si hay que guardar los datos bloqueados, ¿puede volver a abrir mientras tanto?
7. Calvin prefiere **no borrar por su cuenta** los datos de un restaurante que se fue: sólo cuando su dueño lo pida (24 de diciembre de 2026). ¿Es compatible con el art. 10, que manda suprimir los datos que dejaron de ser necesarios, o hace falta un plazo máximo?
8. Las pantallas y el correo de la baja dicen que los datos quedan guardados, que el PDF de la carta se borra solo a los 90 días como mucho y que de lo demás avisaremos antes, y **no** dicen que se puede pedir el borrado; eso lo dice el aviso de privacidad (arts. 14 y 15, fr. V). En el texto de la ley no encontramos la obligación de repetirlo al darse de baja (consultado el 24 de diciembre de 2026). ¿Basta así? Hay dos cosas que sí se borran sin avisar antes: lo que se leyó de una carta que nadie confirmó, a los 30 días de subirla, y las estadísticas de uso, a los 24 meses. Las dos están en el aviso de privacidad. ¿Hace falta decirlas también en esa frase, que hoy promete «de lo demás te avisaremos antes de borrarlo»?

---

## 5. Derechos ARCO de un comensal anónimo

**Contexto.** El comensal no tiene cuenta ni identificador estable: Carta tiene un apodo, una cookie, la mesa y una hora. No hay forma técnica de «buscar a una persona». El pase caduca a las 24 h sin usarse.

**La ley.** La solicitud ARCO debe contener nombre y medio para notificaciones, **documentos que acrediten la identidad** y la descripción clara de los datos (art. 28); el responsable contesta en 20 días hábiles y, si procede, lo hace efectivo en 15 más, prorrogables una vez (art. 31); es gratuito (art. 34); y los datos deben resguardarse para permitir ejercer los derechos «sin dilación» (art. 21).

**Preguntas.**
1. ¿Cómo se acredita la identidad de alguien de quien Carta no tiene identidad? ¿Basta que dé mesa, fecha, hora y apodo?
2. ¿Basta el aviso que dice «escribe a `hola@carta.cooking` con esos datos» o se requiere un procedimiento más formal?
3. Si el comensal pide **cancelar** su apodo y notas del historial, ¿puede Carta **disociarlos** (reemplazar por «Comensal»)? ¿Eso cuenta como cancelación?
4. Como el apodo lo ve el restaurante, ¿a quién se dirige la solicitud: a Carta, al restaurante o a ambos?

---

## 6. Analítica de uso ligada al apodo (y la huella de IP que queda fuera de ella)

**Contexto.** Desde T-4.28 ([ADR-022](../mvp/adr/ADR-022-analitica-por-visita.md)) la analítica guarda **una fila por comensal y día** del restaurante (`visita_analitica`: cuántas veces abrió el menú, abrió un platillo, buscó y filtró, sin el término buscado ni los filtros, y la familia del navegador de una lista cerrada), **ligada al miembro y, por él, a su apodo, su sesión y su mesa**, y un **conteo por platillo y día** que no dice quién (`conteo_platillo_dia`). Las dos se guardan 24 meses (03 §7). Para no contar dos veces un envío repetido se guarda 24 h el número al azar de cada envío con el miembro y la hora de llegada (`lote_analitica`). **Ni la IP ni una huella de ella**: hasta T-4.28 cada escaneo y cada vista guardaba un evento con `ip_hash` (HMAC-SHA256 de la IP con una sal diaria derivada de la llave secreta del servidor); la migración `0014` la vació, y los respaldos anteriores a ella la conservan hasta que caducan (30 días, 03 §7). Esa misma huella de sal diaria **sigue fuera de la analítica**: en los códigos que pide un aparato del personal (`codigo_aparato.ip_hash`, para el tope de 3 por red) y en la red pública de un aparato autorizado (`aparato_personal.red_hash`, para saber si un comensal entra desde la red del local). No hay identificadores publicitarios. El borde (Cloudflare) sí ve la IP y la guarda **[supuesto: 30 días]**.

**La ley.** Es dato personal el que identifica o hace identificable a una persona (art. 2, fr. V). **Disociación** es el procedimiento por el que los datos no pueden asociarse a la persona ni, por su estructura o desagregación, identificarla (art. 2, fr. IX); el consentimiento no es necesario si los datos se someten a un procedimiento previo de disociación (art. 9, fr. III).

**Preguntas.**
1. ¿La fila de visita (cuántas veces abrió el menú, un platillo, buscó y filtró en un día, y la familia del navegador), **ligada por el miembro a su apodo, su sesión y su mesa**, es **dato personal** o está **disociada**? ¿Y la huella de IP de sal diaria de los aparatos del personal, que se guarda junto al aparato y su restaurante? ¿Cambia la respuesta porque quien la guarda también tiene la llave?
2. Si es personal, ¿la analítica de uso es una finalidad **necesaria** o **secundaria** (necesita consentimiento u opción de oposición)?
3. ¿Hay que informarlo por separado en el aviso simplificado (art. 16, fr. II: fracciones I a IV del art. 15)?
4. ¿24 meses es un plazo razonable para la visita y el conteo y su finalidad (proporcionalidad, art. 12)?

---

## 7. ¿Hace falta un aviso de cookies?

**Contexto.** Sólo cookies del propio sitio, `HttpOnly; Secure`, **estrictamente necesarias** para que funcione la mesa y la sesión del personal: `carta_invitado`, `carta_personal`, `carta_aparato`, `carta_aparato_codigo`, `carta_linea_panel` (cinco desde T-4.26, que retiró `carta_solicitud` y `carta_espera`, `app/core/seguridad.py`; duración, ruta y `SameSite` de cada una en [inventario §3.3](../legal/inventario-de-datos.md)). El teléfono guarda preferencias y una copia del menú en `localStorage`/caché (service worker); el panel del operador guarda en el navegador su **correo** (en `sessionStorage`, mientras completa el enlace) y la sesión de Firebase (IndexedDB), ver [inventario §4.3 bis](../legal/inventario-de-datos.md). **No hay cookies publicitarias, de analítica de terceros ni píxeles.** Ver [inventario §3.3](../legal/inventario-de-datos.md).

**La ley.** El texto de la ley **no menciona las cookies** (busqué la palabra en el texto vigente). **No pude verificar** si algún reglamento o lineamiento las trata ni si está vigente (pregunta 10).

**Preguntas.** ¿Basta decirlo en el aviso (sección 8) o hace falta un banner o un mecanismo de aceptación? ¿Cambia algo por `localStorage` y el service worker?

---

## 8. Texto libre del comensal: notas y alias con datos de salud

**Contexto.** **Es el punto de más riesgo que encontré.** La regla dura 10 dice que no hay datos personales ni sensibles del comensal en el servidor y que los filtros de alérgenos viven en el teléfono. Pero el comensal puede escribir una **nota de hasta 140 caracteres** por platillo (`item_orden.notas`) y un **apodo**, y puede escribir «alérgico a las nueces», «celíaco» o «sin cerdo por religión». Eso **sí llega al servidor, lo ven el personal y las demás personas de su mesa, y se conserva 24 meses y 30 días en respaldos**. Calvin decidió el 23 de diciembre de 2026 que la mesa la siga viendo y que la app lo diga junto al campo (B27, T-4.65). Carta no lo pide ni lo analiza. Ver [inventario §3.2](../legal/inventario-de-datos.md).

**La ley.** Son sensibles los datos que revelan, entre otros, «estado de salud presente o futuro» o «creencias religiosas» (art. 2, fr. VI). Su tratamiento exige **consentimiento expreso y por escrito** (art. 8, primer párrafo), y **«no podrán crearse bases de datos que contengan datos personales sensibles»** sin justificar finalidades legítimas, concretas y acordes (art. 8, segundo párrafo); crear una base así en contravención es infracción (art. 58, fr. XVIII), con multa que puede **duplicarse** por tratarse de datos sensibles (art. 59, fr. IV). *(Las cifras del art. 59 las cito sólo para dimensionar el riesgo.)*

**Propuestas de partida, sin revisar** (de menor a mayor cambio):
- (a) Sólo advertir en el aviso y en la pantalla de la nota: «No escribas datos de salud».
- (b) Aviso con consentimiento expreso para la nota (casilla antes de escribirla). Es un cambio de producto.
- (c) Quitar el texto libre de la nota o limitarla a opciones cerradas («sin cebolla»). Es un cambio de producto.
- (d) Un filtro que detecte palabras de salud y avise.

**Lo que necesitamos del abogado.** ¿Con (a) basta? Si no, ¿qué mínimo hace que el texto libre no sea una «base de datos sensibles»? ¿El hecho de que el comensal los escriba por su cuenta cambia el análisis?

---

## 9. Menores de edad

**Contexto.** Carta no pide edad ni se dirige a menores. Un niño o adolescente puede estar en la mesa y teclear el apodo o una nota desde el teléfono de un adulto o el suyo. [`08` §7](../mvp/08_Security_Compliance.md) decía: «Menores de edad: la app no solicita edad ni datos personales; si Capa 2 introduce pagos o perfiles, revisar consentimiento parental». **No encontré en el texto vigente de la ley una regla específica sobre menores** (no la busqué fuera de la ley).

**Preguntas.** ¿El aviso debe decir algo (por ejemplo, que no se dirige a menores de `[N]` años)? ¿Hay un régimen aplicable de otra norma (derechos de niñas, niños y adolescentes) que Carta deba considerar aunque no pida edad?

---

## 10. Reglamento, lineamientos y fuentes pendientes

**Contexto.** La ley de 2025 (art. 2, fr. XIII) remite a «el Reglamento». El transitorio décimo segundo del decreto pidió al Ejecutivo adecuar los reglamentos en 90 días naturales (leído en el texto). **No pude confirmar** en esta consulta si el Reglamento de 2011 sigue aplicándose, si hay uno nuevo ni si la Secretaría publicó lineamientos de aviso de privacidad o de seguridad. Una búsqueda web no lo confirmó. **Falta también el enlace a la nota del DOF del 20 de marzo de 2025.**

**Lo que necesitamos del abogado.** Lista de las normas secundarias vigentes que aplican (reglamento, lineamientos, criterios) con enlace al DOF, y si exigen algo más del aviso (por ejemplo, un formato).

---

## 11. Responsabilidad, consumo y relación mercantil

**Contexto.** Los [términos](../legal/terminos.md) y el [acuerdo](../piloto/acuerdo.md) limitan la responsabilidad de Carta, ofrecen un servicio «tal cual» en el piloto y dicen que el objetivo de disponibilidad es un objetivo, no una promesa.

**Preguntas.** ¿Qué cláusulas son válidas en México entre Carta y un restaurante (relación entre comerciantes) y entre Carta y un comensal (¿relación de consumo, si el servicio es gratuito?). ¿Un aviso de «tal cual» en el piloto vale? Ley aplicable y tribunales. *(No revisé la Ley Federal de Protección al Consumidor para esto.)*

---

## 12. La propina declarada (US-37)

**Contexto.** El comensal elige una propina; se guarda `miembro_sesion.propina_centavos` y se anota **a quien valida el pago** (el personal o «el encargado» si es el dueño). **Carta no cobra, no custodia ni reparte** la propina: es una declaración, un dato (Spec 001 US-37; [01 §4](../plan/01_Alcance_v1.md): «la propina como dinero es un dato laboral y fintech»). Si Carta empezara a mover dinero, entraría a otro régimen (pagos): fuera de la v1 ([`2026-09-23-checkout-y-ley-fintech.md`](../research/2026-09-23-checkout-y-ley-fintech.md)).

**Preguntas.**
1. ¿Registrar y mostrar la propina «declarada» y anotarla al trabajador que validó el pago crea alguna obligación laboral, fiscal o de datos para Carta o para el restaurante?
2. ¿Un registro de propinas por trabajador es dato personal laboral con requisitos propios? (La Spec 001 deja fuera de la v1 todo reporte de propinas por trabajador: [`docs/specs/001-ciclo-de-la-mesa/spec.md`](../specs/001-ciclo-de-la-mesa/spec.md), punto 9 de las decisiones.)
3. ¿Hay que decirlo en el aviso del personal?

---

## 13. Historial de 24 meses

**Contexto.** [03 §7](../plan/03_Datos_v1.md) y [ADR-020](../mvp/adr/ADR-020-historial-del-plan-gratuito.md): sesiones, órdenes y comandas se conservan **24 meses** (contados desde el fin de la sesión o su última acción). El plan gratuito, **cuando exista**, guardará 30 días; la v1 no tiene planes. El motivo es operativo y de capacidad de disco, no legal. **No hay código de purga de ese historial hoy**: los datos no se borran a los 24 meses. (Sí se borran solos la analítica, a los 24 meses, y el PDF de la carta con su importación, a los 90 días de confirmarla o, si nadie la confirmó, a los 30 de subirla.)

**La ley.** Principio de proporcionalidad: tratar los datos «necesario, adecuado y relevante» para las finalidades (art. 12). Los datos que dejan de ser necesarios se suprimen previo bloqueo (art. 10).

**Preguntas.**
1. ¿24 meses es proporcionado? ¿Hay un plazo mínimo que Carta o el restaurante **deban** conservar (fiscal, mercantil, laboral) o uno máximo recomendable?
2. Mientras no exista la purga, ¿qué hay que decir en el aviso y en el acuerdo para no prometer algo que no se cumple?
3. El historial **sin** apodo ni notas (importes y platillos) es útil para el restaurante: ¿se puede conservar más tiempo disociado?

---

## 14. Contenido de terceros (D5)

La tarjeta D5 menciona dos temas que **no son de datos personales** y que Calvin quiere que el abogado vea; **no afectan a la v1 tal como está construida**:

- **La muestra de cartas.** Para la investigación de mercado se leyeron **147 fichas de una plataforma de reparto sin revisar sus términos de uso**; otra plataforma los prohíbe y no se leyó ([`docs/research/2026-11-13-muestra-500-cartas.md`](../research/2026-11-13-muestra-500-cartas.md); registro D5). ¿Hay riesgo en haber leído esas fichas? ¿Se puede usar o citar lo obtenido?
- **Google Maps.** Los términos de Google Maps Platform no dejan guardar su contenido salvo el identificador del lugar (registro D5). **La v1 no usa Maps**; sólo importa si se construyen restaurantes cercanos o reservas (visión E5, fuera de la v1).

---

## Resumen de huecos y decisiones que dependen de este documento

| Pregunta | Documento que la espera |
|---|---|
| 1, 2 | Aviso §1 y §5; acuerdo §6.1 y §6.6; términos A6 |
| 3, 12 | Aviso §2.2; acuerdo §6.3; términos A3.4 |
| 4, 13 | Aviso §4; acuerdo §7; términos A9; tarjeta E2 y una posible enmienda de la regla dura 9 con ADR |
| 5 | Aviso §9 |
| 6, 7 | Aviso §2.1 y §8 |
| 8 | Aviso A y §2.1; términos B4; **posible cambio de producto** |
| 9 | Aviso §10; términos B8 |
| 10 | Aviso «Fuentes» |
| 11 | Términos A10; acuerdo §9 |
| 14 | Ninguno; sólo información para la decisión |

## Fuentes

- Ley: [LFPDPPP, texto vigente, última reforma DOF 14-11-2025](https://www.diputados.gob.mx/LeyesBiblio/pdf/LFPDPPP.pdf) (Cámara de Diputados; consultada el **18 de diciembre de 2026**). Artículos leídos: 1, 2, 5 a 11, 12, 14 a 20, 21 a 26, 28, 31, 34 a 36, 39, 58, 59 y los transitorios del decreto de 2025.
- Búsqueda web del 18 de diciembre de 2026 para confirmar la publicación (DOF 20 de marzo de 2025), la entrada en vigor (21 de marzo de 2025) y la nueva autoridad; no confirmó el estado del reglamento.
- Repositorio: CLAUDE.md (reglas duras 9, 10 y 11); `docs/plan/` (01 §4, 02 §12, 03 §7, 04 §8 T-4.5 y T-4.21, 05); ADR-012, 014, 015, 017, 019 y 020 en `docs/mvp/adr/`; `app/services/analitica.py` y `app/db/models.py`; `docs/mvp/08_Security_Compliance.md` (de agosto de 2026, anterior a la v1; requiere actualización); `docs/plan/decisiones/registro.json` (D5, E2, B14).

## Lista de huecos

| # | Hueco | Quién |
|---|---|---|
| Q1 | Enlace a la nota del DOF del 20 de marzo de 2025 y a normas secundarias vigentes | Abogado o quien revise |
| Q2 | Sitio oficial de la Secretaría para solicitudes de protección de derechos | Abogado o quien revise |
| Q3 | Plazos de conservación obligatorios de órdenes con importes | Abogado (fiscal, mercantil) |
| Q4 | Lectura completa del art. 25 y de los plazos de prescripción aplicables | Abogado |
| Q5 | Contratos o términos de encargado de cada proveedor (Railway, Cloudflare, Firebase, Anthropic) | Calvin: reunir las fuentes primarias con fecha |
| Q6 | Región de los servidores y retención de registros con IP | Calvin (huecos H1 y H2 del inventario) |
