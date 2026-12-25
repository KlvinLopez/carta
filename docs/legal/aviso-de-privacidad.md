# Aviso de privacidad de Carta — borrador

> **Borrador para revisión de un abogado. No es asesoría legal ni un aviso listo para publicar.** Estado: **borrador 1, 18 de diciembre de 2026** (T-4.21). Lo escribió un agente de desarrollo; ningún abogado lo ha revisado. Las partes entre corchetes son huecos; los puntos que piden juicio están en [`preguntas-para-el-abogado.md`](preguntas-para-el-abogado.md). Lo que el aviso afirma sobre los datos sale de [`inventario-de-datos.md`](inventario-de-datos.md), que cita el archivo del repositorio de cada dato.
>
> **El repositorio es público:** el responsable y su domicilio van como marcadores. El correo es el de Carta, `hola@carta.cooking` (decisión B28 del registro), y no el de una persona.
>
> **Dónde se publicará** (T-4.5, cuando haya abogado): la versión integral en `/privacidad`; la simplificada, en la entrada del comensal y en el acceso del personal.

---

## Qué exige la ley para este documento

- **Contenido mínimo del aviso** (art. 15 de la ley): identidad y domicilio del responsable; datos tratados, señalando los sensibles; finalidades, distinguiendo las que requieren consentimiento; opciones para limitar el uso o divulgación; mecanismos para ejercer los derechos ARCO; y cómo se comunicarán los cambios al aviso.
- **Forma** (art. 16): cuando los datos se obtienen por medios electrónicos, se da **la modalidad simplificada** —con al menos las fracciones I a IV del art. 15— y se señala dónde consultar el aviso integral. Por eso este borrador trae las dos versiones.
- **Datos sensibles** (art. 8): exigen consentimiento **expreso y por escrito**; la ley dice que «no podrán crearse bases de datos que contengan datos personales sensibles» sin justificarlo. Carta **no pide** datos sensibles; ver la advertencia de la sección 2.
- **Autoridad:** desde la ley de 2025 es la **Secretaría Anticorrupción y Buen Gobierno** (art. 2, fr. XV, y art. 39). Antes era el INAI.

Fuentes y fecha de consulta: sección «Fuentes» al final.

---

# Parte A — Aviso de privacidad simplificado (comensal)

*Se muestra en la entrada del comensal, antes o en el momento de escanear. Debe caber en una pantalla de teléfono.*

> **Aviso de privacidad de Carta (resumen)**
>
> **Quién es responsable.** `[NOMBRE DEL RESPONSABLE]`, con domicilio en `[DOMICILIO]`.
>
> **Qué datos usamos.** El apodo que escribas (o «Comensal N»), lo que pidas y las notas que le pongas a un platillo, la propina que declares al cerrar tu cuenta, y datos de uso del menú (cuántas veces lo abriste, abriste un platillo, buscaste o filtraste, y qué familia de navegador usas; **ni tu IP ni una huella de ella**). **No te pedimos ni guardamos tu nombre real, correo, teléfono, ni pagos.** Tus filtros de alérgenos se quedan en tu teléfono.
>
> **Para qué.** Para que tu mesa arme su orden y el personal la reciba; para llevar la cuenta de la mesa; y para medir y mejorar el servicio (sin identificarte). Todo es necesario para darte el servicio.
>
> **Con quién lo compartimos.** Con las demás personas de tu mesa, que ven tu apodo, lo que pides y las notas que escribes para la cocina; con el restaurante donde estás, que ve lo mismo; y con los proveedores que alojan el servicio (hospedaje, base de datos y almacenamiento).
>
> **No escribas datos de salud ni personales en las notas.** Por ejemplo, «alérgico a…» puede contar como dato de salud. Para alergias usa los filtros del menú: se quedan sólo en tu teléfono.
>
> **Tus derechos.** Puedes pedir acceso, rectificación, cancelación u oposición (ARCO) escribiendo a `hola@carta.cooking`.
>
> **Aviso completo:** `[ENLACE A /privacidad]`.

**Notas para el abogado sobre la parte A:** (1) si basta el consentimiento tácito del art. 7 (el aviso está a disposición y la persona no manifiesta lo contrario) o si hace falta un botón; (2) si la advertencia sobre las notas es suficiente o debe haber un consentimiento expreso para ellas; (3) si la «opción para limitar el uso» del art. 15, fr. IV, se cumple con lo que se dice aquí (ver sección 7 de la parte B).

---

# Parte B — Aviso de privacidad integral

## 1. Identidad y domicilio del responsable (art. 15, fr. I)

`[NOMBRE DEL RESPONSABLE]` (en adelante, «Carta»), con domicilio en `[DOMICILIO]` y correo `hola@carta.cooking`.

> **[Hueco, pregunta 2]** Falta decidir y documentar quién es **responsable** y quién es **encargado** (art. 2, fr. XII y XIV). El borrador supone: **Carta es responsable** de los datos del comensal, del personal y del operador que trata para prestar el servicio, y el **restaurante** es responsable de los datos que él decide recabar de sus clientes y de su propio personal. [`docs/mvp/08_Security_Compliance.md`](../mvp/08_Security_Compliance.md) §2.1 (agosto de 2026) decía lo contrario para los datos operativos (Carta como encargado). Se debe decidir por tipo de dato y reflejarlo en el [acuerdo de piloto](../piloto/acuerdo.md).

## 2. Datos que tratamos (art. 15, fr. II)

### 2.1 Del comensal (quien escanea el QR de una mesa)

| Dato | Detalle |
|---|---|
| Apodo | Texto libre que tú escribes; si no escribes, «Comensal N». |
| Tu orden | Platillos, cantidades, precio al momento de pedir, estado. |
| Notas para la cocina | Texto libre de hasta 140 caracteres. |
| Propina declarada | Un monto que tú eliges al cerrar tu cuenta. Carta **no cobra ni custodia** la propina. |
| Datos de uso | Cuántas veces abriste el menú, abriste un platillo, buscaste y filtraste cada día (**sin lo que escribiste ni los filtros**), ligado a tu lugar en la mesa; cuántas veces se abrió cada platillo ese día (sin quién); la familia de tu navegador (por ejemplo «ios-safari»); y, por 24 h, un número al azar de cada envío con su hora de llegada, para no contarlo dos veces. **Ni tu IP ni una huella de ella.** |
| Registros técnicos | Tu IP y la ruta pedida aparecen en los registros del borde (Cloudflare) hasta **31 días** en lo que podemos consultar. Cloudflare no publica cuánto los guarda por su cuenta (hueco H2 del inventario) **[para el abogado: cómo decirlo]**. |
| Cookies del propio sitio | Una cookie de sesión (24 h sin usarse). No se usan cookies de publicidad. Ver sección 8. |

**Datos que no tratamos:** nombre real, correo, teléfono, cuenta, perfil, historial entre visitas, ubicación, datos de pago, edad, ni tus filtros de alérgenos (se guardan **sólo en tu teléfono**).

> **Advertencia sobre datos sensibles.** Carta no solicita datos sensibles (art. 2, fr. VI: estado de salud, creencias religiosas, etc.). **Sin embargo**, las notas y el apodo son texto libre: si escribes «alérgico a…», «sin cerdo por mi religión» u otro dato de ese tipo, esa información queda guardada con la orden. Se pide **no** escribir datos sensibles en las notas. **[Pregunta 8: ver si esta advertencia basta o si Carta debe impedirlo, minimizarlo o pedir consentimiento expreso por escrito (art. 8).]**

### 2.2 Del personal del restaurante (mesero y capitán)

Nombre (el que escriba el dueño del restaurante), rol, PIN **guardado únicamente como hash Argon2id** (nunca en claro), número de intentos fallidos y bloqueo, fecha del último acceso, nombre del aparato autorizado y última persona que lo usó; si alguien activa los avisos en ese aparato, la dirección que su navegador le da a Carta para mandárselos; y registro de las acciones que realiza en la mesa (qué comanda atendió o sirvió, qué cuenta cerró o validó, y la propina que se le anota por validar un pago). **[Pregunta 3.]**

### 2.3 Del operador (dueño o gerente)

Identificador de Firebase, proveedor de acceso (Google o enlace por correo), nombre para mostrar, fechas de alta y último acceso, y su relación con el restaurante. El correo y las credenciales los guarda Firebase (Google); **no se copian a la base de Carta** [por confirmar, hueco H5].

Si conectas un teléfono para recibir avisos, también la dirección que tu navegador le da a Carta para mandártelos, si es iPhone o Android, cuándo lo conectaste y cuándo enseñó el último. Se borra cuando lo quitas. A qué hora se te avisó de cada comanda se guarda 48 horas.

### 2.4 Del restaurante

Nombre, dirección, teléfono, correo, logo, horario, carta (platillos, precios, fotos) y mesas. Si el restaurante es una persona física, estos son sus datos personales. El **correo** es opcional: lo escribe el dueño al crear el restaurante o en Ajustes, y Carta lo usa para avisarle ahí de sus comandas sin atender (sección 3). Antes comprueba que sea de quien lo recibe: es el de la cuenta con la que el dueño entra, o esa persona lo acepta en un correo que Carta le manda. Se deja de usar al borrarlo de Ajustes.

### 2.5 De quien recibe un correo para comprobar una dirección

Si un restaurante escribe tu dirección, te llega un correo que pregunta si quieres sus avisos ahí. Si no contestas, no te llega ninguno de sus avisos. Si dices «No es para mí», tampoco te volvemos a preguntar por ese restaurante en 90 días [supuesto]. Para eso guardamos una huella de tu dirección, no la dirección, esos 90 días; si aceptaste, mientras te lleguen los avisos. La dirección que escribió el restaurante se queda en sus ajustes hasta que él la cambie.

## 3. Finalidades (art. 15, fr. III)

| Finalidad | ¿Requiere consentimiento? | Notas |
|---|---|---|
| Que el comensal arme su orden con su mesa y el personal la reciba | Es **necesaria** para el servicio (art. 9, fr. IV: relación jurídica entre titular y responsable) | **[Pregunta: confirmar que el art. 9 fr. IV aplica a un comensal anónimo]** |
| Llevar la cuenta de la mesa y anotar la propina declarada | Necesaria | Carta no cobra |
| Autenticar y controlar al personal y a los operadores | Necesaria | |
| Avisar al personal en turno y al dueño, en los aparatos y teléfonos donde lo activaron, de una comanda sin atender | **[Por revisar en P7, con la del correo: aquí cada quien lo activa en su aparato y lo quita ahí mismo]** | Desde T-4.61. El aviso lleva restaurante, mesa, hora y cuántas hay, **nada del comensal** |
| Avisar al restaurante, en el correo comprobado de Ajustes, de sus comandas sin atender que ningún teléfono suyo enseñó | **[Por revisar en P7: ¿necesaria para el servicio (art. 9, fr. IV) o secundaria?]** | Finalidad nueva (22 de diciembre de 2026). El correo lleva restaurante, mesa, ronda y minutos, **nada del comensal**; dice por qué llega y cómo dejar de recibirlo. |
| Comprobar que la dirección que escribió un restaurante es de quien la recibe, y recordar un «No es para mí» | **[Por revisar en P7: ¿interés legítimo frente a un tercero que no es cliente?]** | Desde el 24 de diciembre de 2026 (T-4.58). Un solo correo por petición del dueño, con topes por restaurante, cuenta y dirección; la huella se borra a los 90 días, o al dejar de usarse si aceptó |
| Seguridad y prevención de abuso (límites de uso, bloqueo de PIN) | Necesaria | Usa el código de IP con sal diaria |
| Medir el uso y mejorar el servicio (analítica sin identificar) | **[Pregunta: ¿finalidad secundaria que exige consentimiento o dato disociado (art. 9, fr. III)?]** | Ver pregunta 6 |
| Respaldos y continuidad | Necesaria | Los respaldos se conservan 30 días |

**Finalidades que Carta no tiene en la v1:** publicidad, perfilamiento, venta o cesión de datos, análisis de hábitos de consumo por persona, ni decisiones automatizadas sobre las personas.

## 4. Conservación

| Dato | Plazo | Fuente |
|---|---|---|
| Sesiones, órdenes, comandas (apodo, notas, propina) | 24 meses desde el fin de la sesión o su última acción. **Sin código de purga al 18 de diciembre de 2026** | [03 §7](../plan/03_Datos_v1.md); [ADR-020](../mvp/adr/ADR-020-historial-del-plan-gratuito.md) |
| Analítica (una fila por visita, ligada al miembro y por éste a su apodo, y un conteo por platillo y día; sin IP ni huella de IP) | 24 meses, con su purga desde T-4.28 ([ADR-022](../mvp/adr/ADR-022-analitica-por-visita.md)) | 03 §7 |
| Número al azar de cada envío de la analítica, con su hora de llegada | 24 h (purga periódica desde T-4.28) | 03 §7 |
| Llaves de idempotencia | 24 h (purga horaria, según 03 §7) | 03 §7 |
| Solicitudes de entrada a la mesa | 24 h tras vencer (purga periódica, según 03 §7) | 03 §7 |
| Respaldos de la base | 30 días (los borra la poda de cada respaldo; si dejara de correr, el bucket los borra a los 90) | 03 §7 |
| PDF de la carta y su importación | 90 días tras confirmar (purga periódica desde T-4.72). Si nadie la confirmó, 30 días tras subirla (T-4.80) | 03 §7 |
| Registros del borde con IP | Hasta 31 días en el panel; el plazo interno de Cloudflare no está publicado | Inventario, H2 |
| Registros del personal y operadores | Mientras exista la cuenta; la baja es lógica | 03 §7; regla dura 9 |

> **[Hueco]** La ley dice que los datos que dejen de ser necesarios deben suprimirse previo bloqueo (art. 10), y que la cancelación da lugar a un periodo de bloqueo equivalente a la prescripción de las acciones derivadas de la relación jurídica (art. 24). **Aún no existe código de purga** de las tablas de historial (03 §7). Antes de publicar este aviso con esos plazos, la purga debe existir o el aviso debe decir otra cosa. **[Preguntas 4, 5 y 13.]**

## 5. Transferencias y proveedores (arts. 35 y 36)

La ley define **transferencia** como la comunicación de datos a una persona distinta de la titular, del responsable o **de la persona encargada** (art. 2, fr. XX). Si estos proveedores son **encargados**, no hay transferencia; si no lo son, aplican los arts. 35 y 36. **[Pregunta 1.]**

| Proveedor | Qué recibe | Para qué | País |
|---|---|---|---|
| Railway (hospedaje, base de datos) | Toda la información de la base | Operar el servicio | **[por confirmar]** |
| Cloudflare (borde, DNS, caché, protección) | IP y tráfico | Entregar el servicio con seguridad | Global |
| Cloudflare R2 (archivos y respaldos cifrados) | Fotos, PDF de cartas, respaldos cifrados | Almacenamiento | **[por confirmar]** |
| Firebase / Google | Correo y credenciales del operador | Inicio de sesión del operador | EE. UU. y otros [por confirmar] |
| Anthropic (API de Claude) | **PDF de la carta del restaurante** | Convertirlo en borrador de menú, que el operador revisa; **no se envían datos del comensal**. Lo borra dentro de 30 días, salvo que lo marque como infracción a su política de uso o la ley le exija conservarlo (inventario, H4) | EE. UU. [por confirmar] |
| Sentry (reporte de errores) | Cuando la aplicación falla: el tipo y el mensaje del error, en qué parte del programa ocurrió, la ruta de la pantalla (sin el código de tu mesa) y un identificador interno de la petición y del restaurante. **No** recibe tu IP, tu apodo, tu orden, tus notas, tus cookies ni lo que escribes | Encontrar y corregir fallas | **[por confirmar]** |
| HetrixTools y el monitor de caídas de Sentry (aviso si el servicio se cae) | Nada tuyo: sólo preguntan cada minuto si el servicio responde | Enterarnos de una caída | **[por confirmar]** |
| Google, Apple o Mozilla (entrega de notificaciones, según el navegador de cada quien) | Sólo si activas los avisos en tu aparato: a qué aparato van, cuándo y cuánto pesan. **No ven el texto**, que va cifrado hasta tu aparato. **Ningún dato del comensal** | Que el aviso de una comanda sin atender llegue con la pantalla apagada | **[por confirmar]** |
| Resend (envío de correos de aviso) **[apagado desde el 25 de diciembre de 2026, B31: esta fila se quita de lo que se publique mientras siga así]** | El correo que el restaurante puso en Ajustes, con el mensaje para comprobarlo o el texto de su aviso (nombre del restaurante y su identificador en Carta, número de mesa, ronda y minutos de espera de una comanda). Si se da de baja, el nombre del restaurante y cómo volver a abrirlo, a ese correo y al de la cuenta del dueño. Y, para Carta, un resumen con cuántos restaurantes y comandas, sin nombres. **Ningún dato del comensal** | Comprobar que ese correo es suyo, avisar al restaurante de una comanda sin atender o de su baja, y a Carta si parece una falla general | **[por confirmar]** |
| Cloudflare (reenvío de correo) y el proveedor de correo de quien opera Carta | Sólo si nos escribes a `hola@carta.cooking` o contestas a un aviso: tu dirección, tu nombre si lo pones, lo que cuentes y los documentos que adjuntes. **[por decidir]** cuánto tiempo los guardamos (hueco H11 del inventario) | Leer y contestar tu mensaje | **[por confirmar]** |
| Las demás personas de tu mesa | Tu apodo, lo que pides y tus notas para la cocina | Que armen la orden juntos | México |
| El restaurante donde estás | Tu apodo, tu orden, tus notas y tu propina declarada | Que te atiendan | México |

No vendemos ni compartimos datos con fines publicitarios.

> **Cláusula de aceptación de transferencia (art. 35, segundo párrafo).** La ley pide que el aviso incluya una cláusula en la que la persona titular acepte o no la transferencia. **[Pregunta 1: ¿hace falta, dado que los proveedores operan por cuenta de Carta? Si hace falta, cómo se redacta para un comensal anónimo.]**

## 6. Seguridad (art. 18)

Comunicación cifrada (HTTPS), cookies `HttpOnly` y `Secure`, PIN guardado como hash Argon2id, aislamiento de los datos de cada restaurante (`tests/integration/test_aislamiento.py`), aparatos del personal autorizados por el dueño ([ADR-019](../mvp/adr/ADR-019-aparatos-del-personal.md)), límites de uso (`app/api/publico/limites.py`, `app/api/admin/limites.py`), respaldos cifrados ([05 §4](../plan/05_Operacion.md)), y sin secretos en el repositorio. En caso de una vulneración que afecte de forma significativa los derechos patrimoniales o morales de las personas, **se les informará de forma inmediata** (art. 19). Fuente: [02 §12](../plan/02_Arquitectura_v1.md), [05 §6](../plan/05_Operacion.md), [`08_Security_Compliance.md`](../mvp/08_Security_Compliance.md) (§8, procedimiento de incidentes).

## 7. Opciones para limitar el uso o divulgación (art. 15, fr. IV)

- No hay que registrarse para usar el menú.
- Tus filtros de alérgenos nunca salen de tu teléfono.
- Puedes cambiar tu apodo en la mesa (por otro apodo válido; no se puede dejar vacío) y salir de la mesa.
- Puedes pedir oposición escribiendo a `hola@carta.cooking`.

**[Hueco]** No hay hoy un mecanismo técnico para que el comensal pida que su apodo y sus notas se supriman del historial: no tiene cuenta ni forma de identificarse ante Carta. Ver sección 9 y pregunta 5.

## 8. Cookies y tecnologías similares

Sólo cookies del propio sitio, necesarias para el funcionamiento: `carta_invitado` (identifica tu lugar en la mesa; 24 h sin usarse); y, sólo para el personal y los operadores, `carta_personal`, `carta_aparato`, `carta_aparato_codigo` y `carta_linea_panel`. El teléfono guarda además preferencias locales (filtros, propina por defecto, borrador de orden) y una copia del menú para verlo sin red. La duración, la ruta y el `SameSite` de cada una están en [`inventario-de-datos.md` §3.3](inventario-de-datos.md). Todas son `HttpOnly` y `Secure`. **No hay cookies de publicidad, de analítica de terceros ni píxeles.** **[Pregunta 7: si un aviso de cookies hace falta.]**

## 9. Derechos ARCO y revocación (art. 15, fr. V; arts. 21 a 34)

Quien tenga datos personales en Carta puede ejercer sus derechos de **acceso, rectificación, cancelación y oposición**, y revocar su consentimiento, escribiendo a **`hola@carta.cooking`** con lo que pide el art. 28: su nombre y un medio para recibir notificaciones, los documentos que acrediten su identidad (o la de su representante), la descripción clara y precisa de los datos (salvo en el acceso), el derecho que quiere ejercer y cualquier elemento que ayude a localizar los datos. El ejercicio es **gratuito** (art. 34). Carta responde en un máximo de **veinte días** (compromiso **sin proceso detrás todavía**, huecos A1 y A6), y si procede, lo hace efectivo dentro de los quince días siguientes; el plazo puede ampliarse una sola vez por un periodo igual (art. 31; los días son hábiles, art. 2, fr. VIII).

> **El problema del comensal anónimo [pregunta 5].** Carta no sabe quién es el comensal: sólo tiene un apodo, una cookie y la orden de una mesa y una hora. Para acreditar «su» registro, la persona tendría que dar la mesa, la hora y el apodo. **Propuesta para revisar:** el aviso lo dice y ofrece atender la solicitud con esos datos; el abogado decide si es razonable. **Para el personal y los operadores**, el procedimiento es directo: el responsable es identificable (pregunta 3).

Si la persona considera que su derecho no fue atendido, puede acudir a la **Secretaría Anticorrupción y Buen Gobierno** (art. 2, fr. XV; procedimiento de protección de derechos, capítulo VIII de la ley, a partir del art. 40). **[Hueco: dirección del sitio oficial de la Secretaría para presentar la solicitud de protección de derechos; verificar en fuente primaria.]**

## 10. Menores de edad

Carta no pide la edad ni dirige el servicio a menores. Un menor puede escanear el QR de la mesa donde come con su familia y escribir un apodo. **[Pregunta 9.]**

## 11. Cambios al aviso (art. 15, fr. VI)

Los cambios se publicarán en `/privacidad` con fecha, y en la entrada del comensal por **[medio por definir]**. Una finalidad nueva requiere nuevo consentimiento (art. 11).

## 12. Fecha

Última actualización: `[FECHA DE PUBLICACIÓN]`. Versión del borrador: 1 (18 de diciembre de 2026).

---

## Fuentes y fecha de consulta

Todas consultadas el **18 de diciembre de 2026**.

- [Ley Federal de Protección de Datos Personales en Posesión de los Particulares («Nueva Ley publicada en el Diario Oficial de la Federación el 20 de marzo de 2025», texto vigente, última reforma DOF 14-11-2025)](https://www.diputados.gob.mx/LeyesBiblio/pdf/LFPDPPP.pdf), portal de la Cámara de Diputados. Artículos leídos en el texto: 1, 2 (fr. I, VI, VII, VIII, XII a XX), 5 a 11, 14 a 20, 21 a 26, 28, 31, 34 a 36, 39, 58 y 59, y el inicio del capítulo VIII. **Verificación pendiente:** el enlace a la nota del DOF del 20 de marzo de 2025 (la fecha de publicación está en el propio texto consolidado, pero falta el enlace a la fuente original).
- **Autoridad vigente:** Secretaría Anticorrupción y Buen Gobierno (art. 2, fr. XV de la misma ley). El INAI ya no es la autoridad en la materia.
- **Reglamento:** la ley (art. 2, fr. XIII) remite a «el Reglamento». **No pude confirmar** en esta consulta si el reglamento anterior (de 2011) sigue vigente, si se expidió uno nuevo, ni si hay lineamientos nuevos sobre el aviso de privacidad. **Pregunta para el abogado** (ver el documento de preguntas, pregunta 10). Este borrador **no** se apoya en ningún reglamento.
- Sanciones: multas de 100 a 160 000 y de 200 a 320 000 veces la Unidad de Medida y Actualización, con incrementos para datos sensibles (art. 59); omitir elementos del aviso es infracción (art. 58, fr. V). Se citan sólo para dimensionar el riesgo; no se usan en el texto del aviso.
- Contexto anterior del repositorio: [`docs/research/2026-11-13-anuncios-y-capa-del-comensal.md`](../research/2026-11-13-anuncios-y-capa-del-comensal.md) (§ sobre la ley, leída el 13 de noviembre de 2026, **comprobada de nuevo contra el texto vigente** el 18 de diciembre).

## Lista de huecos de este borrador

| # | Hueco | Quién |
|---|---|---|
| A1 | Identidad y domicilio del responsable. **El correo ya está:** `hola@carta.cooking` (B28, 23 de diciembre de 2026). El buzón se enciende con el paso P14 del registro y **este aviso no se publica antes**: un correo ahí rebotaría | Calvin (identidad y domicilio no van en el repositorio) |
| A2 | Quién es responsable y quién es encargado, por tipo de dato | Abogado, pregunta 2 |
| A3 | Cláusula de transferencia: si hace falta y cómo | Abogado, pregunta 1 |
| A4 | País y retención real de Railway, R2, Cloudflare, Anthropic, Firebase | Calvin, huecos H1 a H5 del inventario |
| A5 | Código de purga de las tablas del historial | Tarea técnica por abrir |
| A6 | Procedimiento ARCO para el comensal anónimo. **Los 20 días de respuesta y la atención por correo de la sección 9 son compromisos sin proceso detrás**: hoy no hay herramienta para suprimir un apodo, y quien recibe es Calvin en cuanto encienda el buzón (P14); ligados a A1 y a esta fila | Abogado, pregunta 5 |
| A7 | Enlace al DOF y sitio de la autoridad para solicitudes de protección | Quien revise la ley |
| A8 | Vigencia del Reglamento y de lineamientos de aviso | Abogado, pregunta 10 |
| A9 | Texto del aviso simplificado: ¿botón de aceptación o consentimiento tácito? | Abogado |
