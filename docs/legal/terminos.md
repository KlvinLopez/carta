# Términos del servicio y condiciones de uso de Carta — borrador

> **Borrador para revisión de un abogado. No es asesoría legal ni un texto listo para publicar.** Estado: **borrador 1, 18 de diciembre de 2026** (T-4.21). Lo escribió un agente de desarrollo; ningún abogado lo ha revisado. Lo que Carta hace y no hace sale de CLAUDE.md («Qué es Carta v1» y «Qué NO construir») y de [`01_Alcance_v1.md`](../plan/01_Alcance_v1.md); si un punto necesitara algo que la v1 no hace, no está en el texto: está en [`preguntas-para-el-abogado.md`](preguntas-para-el-abogado.md).
>
> **El repositorio es público:** el responsable y su domicilio van como `[NOMBRE DEL RESPONSABLE]` y `[DOMICILIO]`; el correo es el de Carta, `hola@carta.cooking`.
>
> **Dónde se publicará** (T-4.5, cuando haya abogado): `/terminos`, enlazada desde el pie de la PWA. El acuerdo individual con cada restaurante piloto es [`docs/piloto/acuerdo.md`](../piloto/acuerdo.md); si hay contradicción, manda el acuerdo.

---

# Parte A — Términos para el restaurante (operador)

## A1. Qué es Carta

Carta es un servicio web (aplicación instalable en el navegador) con el que un restaurante sube su carta en PDF, la revisa y la publica como menú visual accesible por un código QR en cada mesa; los comensales arman su orden juntos desde sus teléfonos y el personal del restaurante la recibe en el suyo. «Carta» es `[NOMBRE DEL RESPONSABLE]`.

## A2. Qué **no** hace Carta en esta versión

Para evitar malentendidos, esta versión **no**:

- **cobra, procesa ni cobra comisión por pagos** de los comensales. La cuenta que se muestra es un total estimado y **no es un comprobante fiscal ni de pago**; el cobro lo hace el restaurante por sus medios y su personal valida el pago en la aplicación;
- **cobra, custodia ni reparte propinas**. Sólo calcula y registra la **propina que el comensal declara**; el dinero va directo al restaurante, y cómo se reparte entre su personal es asunto del restaurante;
- da de alta **cuentas, perfiles ni historial del comensal**;
- ofrece realidad aumentada o modelos 3D, analítica para el restaurante más allá de las métricas básicas del piloto, multi-sucursal ni multi-idioma;
- asigna mesas por mesero ni genera facturas (CFDI).

Fuente: CLAUDE.md, «Qué NO construir»; 01 §4.

## A3. La cuenta del restaurante

1. El restaurante accede con una cuenta de Google o con un enlace por correo (Firebase). Quien accede declara tener facultades para obligar al restaurante.
2. El **propietario** es el único que autoriza aparatos del personal, da de alta y de baja al personal, y decide quién es el dueño en el panel (ADR-019).
3. El restaurante es responsable de lo que ocurre bajo su cuenta, de **cuidar los aparatos que autoriza** y de **dar de baja** al personal y a los aparatos que ya no operan.
4. **Personal:** el restaurante decide a quién da de alta y con qué nombre. Se obliga a informar al personal que sus acciones en la aplicación (qué comanda atendió, qué pago validó, qué propina se le anota) quedan registradas, y a contar con su consentimiento o la base legal que corresponda. **[Pregunta 3.]**

## A4. Contenido del restaurante

1. **El menú, las fotos, los textos y los logos son del restaurante.** Otorga a Carta una licencia limitada para almacenarlos, procesarlos y mostrarlos a sus comensales con el único fin de prestar el servicio. Carta sólo los usa como material promocional con autorización escrita.
2. El restaurante garantiza que tiene derecho a usar lo que sube (incluidas las fotos y la carta en PDF) y que **no sube datos personales de terceros** en la carta.
3. **Importación de la carta por PDF.** El documento se envía a un proveedor de inteligencia artificial para proponer un borrador de menú. **Nada entra al menú publicado sin que el operador lo confirme** (INV-9): el restaurante es responsable de **revisar nombres, descripciones, alérgenos y precios** antes de confirmar. Carta no garantiza que el borrador sea exacto.
4. **Alérgenos.** El restaurante es responsable de la información de alérgenos que publica. Carta muestra un aviso permanente al comensal de que debe confirmarla con el personal.
5. **Precios.** El precio se lee del menú del restaurante al agregar un platillo y se congela al confirmar la orden. El restaurante es responsable de que sean correctos.

## A5. Uso aceptable

El restaurante no debe: intentar acceder a datos de otros restaurantes; eludir los límites de uso o la autorización de aparatos; subir contenido ilícito, engañoso o que infrinja derechos de terceros; ni usar el servicio para fines distintos a la operación de su restaurante. Carta puede **suspender** una cuenta que lo incumpla o que ponga en riesgo el servicio, avisando por `hola@carta.cooking` cuando sea posible.

## A6. Datos personales

1. **Quién es responsable de qué** se define en el aviso de privacidad y, para el piloto, en el acuerdo. **[Pregunta 2, pendiente: Carta como responsable o como encargado, por tipo de dato.]**
2. El restaurante ve el apodo, la orden, las notas y la propina declarada de sus comensales. Se obliga a **usarlos sólo para atender la mesa** y a no intentar identificar al comensal ni a cruzar los datos con otros.
3. El restaurante no debe pedir a Carta datos que Carta no tiene (Carta no guarda nombre, correo ni teléfono del comensal).

## A7. Disponibilidad y soporte

El servicio se presta **tal cual está («as is») durante el piloto**, sin garantía de continuidad. El objetivo interno es una disponibilidad de **99.5 % en horario de servicio (12:00 a 00:00)** (fuente: [02 §10.2](../plan/02_Arquitectura_v1.md), tabla de objetivos, fila «Disponibilidad en horario de servicio (12:00–00:00) ≥ 99.5 %», medida con HetrixTools); es un **objetivo, no una promesa contractual**. **[Hueco, pregunta: si se ofrece o no un compromiso con consecuencia.]** Soporte por `hola@carta.cooking`. Carta puede hacer mantenimiento y avisará cuando razonablemente pueda.

**El restaurante debe tener un plan alterno:** si el servicio falla, el restaurante sigue atendiendo en papel o de palabra. Carta recomienda no depender de la aplicación como único medio de comandas durante el piloto. (Regla de diseño: ninguna comanda confirmada se pierde, pero eso no es una garantía contractual de disponibilidad.)

## A8. Precio y facturación

El piloto es **sin costo** `[CONFIRMAR]`. La v1 no tiene planes ni cobro (CLAUDE.md). Cualquier precio futuro se acordará por escrito antes de cobrarse. **[Hueco: Calvin.]**

## A9. Terminación y baja del restaurante

1. El restaurante puede salir en cualquier momento con **`[15]` días de aviso** por `hola@carta.cooking` (cifra heredada de [08 §6](../mvp/08_Security_Compliance.md); supuesto por confirmar).
2. Carta puede terminar el servicio por incumplimiento o por cierre del producto, con **`[30]` días de aviso** salvo riesgo grave.
3. **Qué pasa con los datos.** El dueño **da de baja** su restaurante desde el panel: deja de atender en ese momento, él descarga su carta y lo puede volver a abrir (T-4.47 y T-4.48, [ADR-024](../mvp/adr/ADR-024-baja-de-un-restaurante.md)). Los datos **quedan guardados, sin usarse**, salvo el PDF de su carta, que se borra solo a los 90 días de confirmarla (o a los 30 de subirla, si nadie la confirmó), esté abierto o dado de baja: el repositorio **no** permite borrar físicamente a un restaurante (`activo = false`, regla dura 9), la base conserva el historial 24 meses (**sin código de purga al 18 de diciembre de 2026**: hoy nada lo borra) y los respaldos 30 días. [`08_Security_Compliance.md`](../mvp/08_Security_Compliance.md) §6, punto 5 prometía «exportar y eliminar en 30 días»; **contradecía la regla dura 9 y ya no lo dice**. El borrado es la segunda mitad de la tarjeta E2 y espera al abogado (pregunta 4). **Fuera de ese PDF, estos términos no prometen borrar nada, ni un plazo.** El texto vigente de este apartado depende de lo que decida el abogado y de lo que se construya.

## A10. Responsabilidad

Dentro de lo que permita la ley, Carta **no responde** por: pérdidas de ventas por una interrupción, errores en el menú que el restaurante confirmó, alérgenos mal declarados, diferencias entre lo que se cobra y lo que marca la aplicación, ni la conducta de sus comensales o su personal. **[Pregunta: límites y cláusulas válidas en México; consumidor vs. relación entre comerciantes.]**

## A11. Propiedad intelectual

El software, la marca y el diseño de Carta son de `[NOMBRE DEL RESPONSABLE]`. El restaurante recibe un derecho de uso no exclusivo, no transferible, mientras dure el acuerdo.

## A12. Cambios, ley aplicable y jurisdicción

Cambios con aviso previo por correo. **[Hueco: ley aplicable y tribunales; los pone el abogado.]**

---

# Parte B — Condiciones de uso para el comensal

*Texto corto que se enlaza desde el pie de la PWA. Para el comensal el uso es gratuito y anónimo.*

## B1. Qué es esto

Carta es la herramienta con la que **el restaurante donde estás** te enseña su menú y recibe lo que tu mesa pide. No es una tienda ni un servicio de pago.

## B2. Lo que Carta **no** hace

- **No te cobra.** Pagas en el restaurante, como siempre. «Ya pagué» en la aplicación es un **aviso** al mesero, no un pago.
- **No guarda ni reparte propinas.** La propina que escribes es una **declaración**: el restaurante la ve y la suma al total que te toca; Carta nunca toca ese dinero.
- **No tienes cuenta** ni perfil ni historial. No te pedimos nombre, correo ni teléfono.
- La cuenta que ves es **informativa** (un total estimado). La definitiva es la que te dé el restaurante.

## B3. Cómo usarla

1. Escaneas el QR de tu mesa. Puedes poner un apodo (o te llamamos «Comensal N»).
2. Armas tu orden y la confirmas; cuando todos los de la mesa confirman, **se envía una ronda** al personal. Puedes pedir en varias rondas.
3. Puedes llamar al mesero. El personal del restaurante lleva el ciclo de la mesa (abrir, cerrar cuenta, validar pago, dejarla limpia).
4. Una mesa puede aceptar un número limitado de personas; el personal puede pedir que alguien se identifique o aprobar quién entra.

## B4. Tus responsabilidades

- Usa un apodo respetuoso (hay un filtro básico de palabras ofensivas).
- **No escribas datos de salud ni datos personales** en las notas para la cocina: son un texto libre que ve el personal y que se guarda. Para alergias usa los filtros del menú, que se quedan en tu teléfono. **Aun así, confirma siempre tus alergias con el personal**: la información del menú la pone el restaurante y puede estar incompleta.
- No intentes entrar a mesas de otros ni burlar los límites de uso.

## B5. Precios, menú y disponibilidad

Los precios, descripciones, fotos y alérgenos los pone el restaurante. Un platillo puede agotarse. Si hay una diferencia, vale lo que diga el restaurante.

## B6. Tus datos

Lee el [aviso de privacidad](aviso-de-privacidad.md). En resumen: apodo, orden, notas y propina declarada; cuánto usas el menú, sin tu IP ni una huella de ella; sin cuenta; tus filtros de alérgenos no salen de tu teléfono.

## B7. Sin garantía

El servicio se ofrece «tal cual». Si falla, pide al personal. Carta no es responsable por el servicio del restaurante, la comida ni el cobro.

## B8. Menores

**[Pregunta 9.]** Carta no pide edad ni está dirigida a menores.

---

## Fuentes

- CLAUDE.md («Qué es Carta v1», «Reglas duras» 4, 9, 10, 11, «Qué NO construir»); [`docs/plan/01_Alcance_v1.md`](../plan/01_Alcance_v1.md) §4 (propina: «se permite calcular y registrar la propina declarada (US-37); nunca cobro, custodia ni reparto»); [`docs/plan/02_Arquitectura_v1.md`](../plan/02_Arquitectura_v1.md) §10.2; [`docs/mvp/08_Security_Compliance.md`](../mvp/08_Security_Compliance.md) §6 (compromisos con el piloto, de agosto de 2026); [ADR-014](../mvp/adr/ADR-014-importacion-menu-con-llm.md), [ADR-017](../mvp/adr/ADR-017-el-personal-lleva-el-ciclo.md), [ADR-019](../mvp/adr/ADR-019-aparatos-del-personal.md).
- **Ley:** estos términos no citan artículos de la ley de datos personales; el análisis está en [`aviso-de-privacidad.md`](aviso-de-privacidad.md). **No se revisó** la Ley Federal de Protección al Consumidor, el Código de Comercio ni el Código Civil Federal sobre contratos, cláusulas y límites de responsabilidad: **hueco para el abogado** (pregunta 11). La investigación del repositorio sobre otro tema de consumidor (cobros recurrentes, art. 76 Bis de la LFPC) está en [`docs/research/2026-11-13-anuncios-y-capa-del-comensal.md`](../research/2026-11-13-anuncios-y-capa-del-comensal.md) y **no aplica** a la v1, que no cobra.
- Fecha de consulta de los documentos del repositorio: 18 de diciembre de 2026.

## Lista de huecos

| # | Hueco | Quién |
|---|---|---|
| T1 | Responsable legal, domicilio y correo | Calvin |
| T2 | Precio del piloto y planes (hoy ninguno) | Calvin |
| T3 | Plazos de aviso de salida (15 y 30 días son supuestos) | Calvin / abogado |
| T4 | Qué pasa con los datos al terminar (E2) | Abogado y decisión de Calvin; pregunta 4 |
| T5 | Compromiso de disponibilidad: ¿objetivo o contrato? | Abogado |
| T6 | Límites de responsabilidad y ley aplicable | Abogado |
| T7 | Condiciones para menores | Abogado |
| T8 | Alérgenos: redacción de la responsabilidad del restaurante | Abogado |
