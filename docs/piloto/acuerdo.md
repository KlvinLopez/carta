# Acuerdo de piloto con un restaurante — plantilla (borrador)

> **Borrador para revisión de un abogado. No es asesoría legal ni un contrato listo para firmar.** Estado: **borrador 1, 18 de diciembre de 2026** (T-4.21, primera parte de T-4.5; plantilla que pedía el entregable de T-4.5 en `docs/piloto/acuerdo.md`).
>
> **El repositorio es público.** Esta plantilla no lleva ningún nombre, domicilio, correo, teléfono ni datos fiscales reales: todo lo que corresponde a las partes va en marcadores `[…]` que se llenan en la copia que se firma, **fuera del repositorio**. El correo de Carta es `hola@carta.cooking`.
>
> Lo que dice sobre datos sale de [`docs/legal/inventario-de-datos.md`](../legal/inventario-de-datos.md); los términos generales, de [`docs/legal/terminos.md`](../legal/terminos.md); lo que pide juicio de abogado, de [`docs/legal/preguntas-para-el-abogado.md`](../legal/preguntas-para-el-abogado.md). Los compromisos que el plan ya fijaba para el piloto vienen de [`08_Security_Compliance.md` §6](../mvp/08_Security_Compliance.md); donde ese documento prometía algo que la v1 no hace, aquí **no se promete** y se dice por qué.

---

## Partes

- **Carta:** `[NOMBRE DEL RESPONSABLE]`, con domicilio en `[DOMICILIO]`, correo `hola@carta.cooking`.
- **El restaurante:** `[NOMBRE DEL RESTAURANTE]`, representado por `[NOMBRE DE QUIEN FIRMA]`, con domicilio en `[DOMICILIO DEL RESTAURANTE]` y correo `[CORREO DEL RESTAURANTE]`.
- **Fecha:** `[FECHA]`. **Lugar:** `[LUGAR]`.

## 1. Objeto y alcance

1.1. Carta presta al restaurante, **a modo de piloto y sin costo `[CONFIRMAR]`**, el servicio descrito en los [términos](../legal/terminos.md): carta en menú visual por QR, orden compartida de la mesa, comandas al personal, ciclo de la mesa y panel del dueño.

1.2. **Qué incluye el piloto:** `[N]` mesas con QR (hasta 500 por restaurante en el sistema), menú de hasta `[N]` platillos, el dueño y hasta `[N]` personas de personal (el sistema admite hasta 50), alta de la carta desde un PDF, ayuda de Carta en el arranque y en la primera semana.

1.3. **Qué no incluye** (esta versión no lo hace): cobros ni comisión; custodia ni reparto de propinas; cuenta, perfil o historial del comensal; facturas (CFDI); analítica del restaurante en el panel (el panel enseña sólo cuántas mesas, comensales y comandas hubo hoy y en la semana; el resumen semanal lo saca Carta con `scripts/reporte_semanal.py` y se lo entrega al restaurante: `docs/plan/05_Operacion.md` §10); realidad aumentada o 3D; asignación de mesas por mesero; multi-sucursal ni multi-idioma. Fuente: CLAUDE.md, «Qué NO construir».

1.4. **La cuenta que muestra la aplicación es informativa.** El restaurante cobra por sus medios y **valida** el pago en la aplicación; ese aviso no es un pago ni un comprobante.

## 2. Duración

2.1. El piloto empieza el `[FECHA DE INICIO]` y dura `[N]` semanas. **Criterio de éxito del plan:** un restaurante operando 7 días sin comandas perdidas ([04 §10](../plan/04_Fases_y_Tareas.md)); el ensayo en un restaurante real (T-4.7, con «ninguna comanda perdida en 3 días de operación») está planeado en [04 §8](../plan/04_Fases_y_Tareas.md); [`docs/piloto/ensayo.md`](ensayo.md) hoy sólo trae las pruebas manuales de criterios (por ejemplo AC-01.1 y la prueba «tres teléfonos y un iPhone», pendiente), **no** una lista de días ni los 12 pasos.

2.2. Puede prorrogarse por escrito. **[Cifras de plazo: supuestos, decide Calvin.]**

## 3. Qué hace cada parte

**Carta:**
- mantiene el servicio con el objetivo de disponibilidad de 99.5 % en horario de servicio (12:00 a 00:00) — **es un objetivo, no una garantía** ([02 §10.2](../plan/02_Arquitectura_v1.md));
- da soporte por `hola@carta.cooking` y, durante el ensayo, en persona o por mensaje `[CONFIRMAR]`;
- avisa de mantenimientos y de incidentes que afecten datos (§6.5);
- trata los datos conforme a este acuerdo y al aviso de privacidad.

**El restaurante:**
- designa a **un dueño** (el propietario del panel), que es el primer mesero si no hay más (ADR-017), y autoriza los aparatos del personal (ADR-019);
- revisa y **confirma** la carta antes de publicarla, incluidos **precios y alérgenos** (INV-9, ADR-014); sube sólo contenido que tiene derecho a usar;
- **mantiene un plan alterno** (papel o de palabra) si la aplicación falla durante el piloto;
- informa a su personal de lo que se registra de sus acciones (§6.3);
- da de baja al personal y a los aparatos que ya no operan;
- da retroalimentación y permite que Carta mida el uso del piloto (§5).

## 4. Contenido y propiedad

4.1. El menú, las fotos, los textos y el logo **son del restaurante**. Carta los usa para prestar el servicio y **sólo con autorización escrita** como material promocional ([08 §6](../mvp/08_Security_Compliance.md), punto 1).

4.2. El software, la marca y el diseño son de Carta.

4.3. **Datos y métricas del restaurante.** Las ventas, tickets y métricas de un restaurante **no se comparten con otros ni se publican identificados**. Carta puede publicar **métricas agregadas y anónimas** del piloto ([08 §6](../mvp/08_Security_Compliance.md), puntos 3 y 4). **[Pregunta: qué significa «anónimo» y «agregado» con un solo restaurante.]**

## 5. Qué mide Carta durante el piloto

Quién entró a cada mesa (consta en la mesa misma), cuántas veces cada comensal abrió el menú y los platillos, buscó y filtró (sin el término buscado ni el filtro elegido), cuántas veces se abrió cada platillo, órdenes y comandas, tiempos del ciclo de la mesa, para las métricas M1–M4 y G1. El **reporte semanal** de [05 §10](../plan/05_Operacion.md) (`scripts/reporte_semanal.py`) **todavía no existe** en el repositorio: pendiente (T-4.6). Desde T-4.28 ([ADR-022](../mvp/adr/ADR-022-analitica-por-visita.md)) se guarda una fila por comensal y día, ligada al miembro y por él a su sesión y su mesa, y un conteo por platillo y día que no dice quién; ni la IP ni una huella de ella. Ver el [inventario](../legal/inventario-de-datos.md) §3.1.

## 6. Datos personales

6.1. **Roles.** `[PENDIENTE — pregunta 2]` Para cada tipo de dato se debe decir quién es **responsable** y quién **encargado** de la ley (art. 2, fr. XII y XIV). Propuesta de partida, sin revisar:

| Dato | Responsable | Encargado |
|---|---|---|
| Datos del comensal (apodo, orden, notas, propina declarada) | `[Carta / el restaurante / ambos]` | `[Carta / ninguno]` |
| Datos del personal del restaurante | El restaurante (es su empleador) | Carta, por cuenta del restaurante |
| Datos del dueño o gerente (cuenta) | Carta | — |
| Carta, fotos y datos de contacto del restaurante | El restaurante | Carta |

6.2. **Qué datos trata Carta y con qué fin:** los de [inventario-de-datos.md](../legal/inventario-de-datos.md), únicamente para prestar el servicio, medir el piloto y mantener la seguridad. **Carta no vende datos, no los usa para publicidad ni para perfilar personas.** **No se guarda** nombre real, correo, teléfono ni pago del comensal; los filtros de alérgenos no salen de su teléfono (regla dura 10).

6.3. **Personal del restaurante.** El restaurante informa a su personal que la aplicación registra su nombre (el que el dueño escriba), su rol, un PIN guardado **sólo como hash** y las acciones que realiza en la mesa, y se obliga a tener la base legal o el consentimiento que corresponda. `[PENDIENTE — pregunta 3]`.

6.4. **Notas del comensal.** El comensal puede escribir texto libre (notas y apodo) que el personal ve y que se guarda 24 meses. **El restaurante se obliga a no usarlo para identificar ni perfilar al comensal**, y a reportar a Carta si encuentra datos sensibles en las notas. `[PENDIENTE — pregunta 8]`.

6.5. **Seguridad e incidentes.** Carta mantiene las medidas del [aviso de privacidad](../legal/aviso-de-privacidad.md) §6 y, ante una vulneración que afecte datos personales, **avisa al restaurante de inmediato y a más tardar en 72 horas** ([05 §8](../plan/05_Operacion.md) y [08 §8](../mvp/08_Security_Compliance.md), cifra del repositorio; **no es un plazo que fije la ley**: el art. 19 dice «de forma inmediata» cuando la afectación es significativa) para que el restaurante pueda cumplir lo que le toque.

6.6. **Proveedores de Carta** (hospedaje y base de datos, borde y almacenamiento, inicio de sesión del dueño, API que convierte el PDF): ver [inventario §5](../legal/inventario-de-datos.md). El PDF de la carta se envía a la API de un proveedor de inteligencia artificial; el restaurante **acepta** esa transferencia al subir su PDF. `[PENDIENTE — pregunta 1]`.

6.7. **Derechos ARCO.** Cada parte atiende a las personas titulares conforme a su aviso de privacidad. **[PENDIENTE]** Carta *querría* ayudar al restaurante con las solicitudes que le lleguen (por ejemplo, retirar un apodo de una orden o exportar los datos de una persona), pero **hoy no hay herramienta para ninguna de las dos** (el apodo sólo se cambia por otro válido; no existe exportación). Qué se promete depende de las preguntas [4](../legal/preguntas-para-el-abogado.md) y [5](../legal/preguntas-para-el-abogado.md) y de la tarjeta E2.

## 7. Cuando termine el piloto

7.1. **Salida.** Cualquiera de las partes puede terminar el piloto con `[15]` días de aviso por escrito (cifra heredada de [08 §6](../mvp/08_Security_Compliance.md), punto 5; supuesto). Carta puede suspender de inmediato por riesgo grave.

7.2. **Qué recibe el restaurante.** Su carta (categorías, platillos, descripciones, precios, alérgenos y etiquetas) en un archivo que abre Excel y que el dueño **descarga desde su panel**, antes de darse de baja o mientras lo esté ([ADR-024](../mvp/adr/ADR-024-baja-de-un-restaurante.md); el servidor, T-4.47; el botón, T-4.48). Las fotos no van en el archivo. El dueño **da de baja su restaurante con un botón** y lo puede volver a abrir. **No hay un botón de borrado** y este acuerdo no lo promete.

7.3. **Qué pasa con los datos.**
- Se da de baja el restaurante: **la baja es lógica** (`activo = false`; regla dura 9 de CLAUDE.md) y los datos con historial **no se borran físicamente** salvo que se construya y se apruebe un mecanismo de borrado.
- **[08 §6, punto 5](../mvp/08_Security_Compliance.md) decía que los datos se exportan y se eliminan en 30 días. Eso no se puede cumplir** (contradice la regla dura 9, no existe el código y los respaldos conservan 30 días más), y desde T-4.47 ya no lo dice. Este acuerdo **no promete** el borrado en ningún plazo; la redacción final depende de la pregunta 4 y de la tarjeta E2.]
- Los respaldos cifrados se conservan 30 días: el propio respaldo borra los que pasan de ese plazo ([03 §7](../plan/03_Datos_v1.md)).
- El historial de órdenes y comandas se conserva 24 meses y luego se purga (**la purga todavía no existe**, ver [inventario §7](../legal/inventario-de-datos.md)).
- El resumen o las métricas agregadas pueden conservarse sin identificar.

7.4. **Portabilidad de modelos 3D.** El borrador de 08 §6 (punto 2) prometía entregar «modelos 3D en formato `.glb`»: **la v1 no tiene 3D ni AR** (ADR-011). Se omite.

## 8. Confidencialidad

Cada parte guarda reserva sobre la información no pública de la otra (ventas, métricas, estrategia, accesos). Las credenciales del panel y los PIN son confidenciales. `[Plazo y excepciones: abogado.]`

## 9. Responsabilidad

Servicio **tal cual** durante el piloto. Dentro de lo que permita la ley, ninguna parte responde por daños indirectos, y la responsabilidad de Carta se limita a `[MONTO O NINGUNA — abogado]`. El restaurante responde de la veracidad de su carta, de los alérgenos y de los precios que confirmó. `[Pregunta 11.]`

## 10. Cambios, ley aplicable y firma

10.1. Los cambios se hacen por escrito. 10.2. `[LEY APLICABLE Y TRIBUNALES — abogado.]` 10.3. Firman:

| Por Carta | Por el restaurante |
|---|---|
| `[NOMBRE Y FIRMA]` | `[NOMBRE Y FIRMA]` |

---

## Anexos que se llenan en la copia que se firma

- **A. Contactos operativos** (no van en el repositorio): `[CONTACTO DEL DUEÑO]`, `[CONTACTO DE CARTA PARA INCIDENTES]`.
- **B. Mesas y personal del piloto:** `[N DE MESAS]`, `[N DE PERSONAS DE PERSONAL]`.
- **C. Fechas del ensayo** (T-4.7; el procedimiento todavía no está escrito en `docs/piloto/ensayo.md`): `[FECHAS]`.
- **D. Lo que se pide a los siguientes restaurantes** (T-4.8): `[LISTA]`.

## Fuentes

- [`docs/plan/05_Operacion.md`](../plan/05_Operacion.md) §4, §8 y §10; [`docs/mvp/08_Security_Compliance.md`](../mvp/08_Security_Compliance.md) §6 y §8 (compromisos con el restaurante piloto, **escritos en agosto de 2026, antes de la v1**); [`docs/plan/03_Datos_v1.md`](../plan/03_Datos_v1.md) §7; CLAUDE.md (reglas duras 9, 10 y 11; «Qué NO construir»); [ADR-011](../mvp/adr/ADR-011-sin-ar-en-v1.md), [ADR-014](../mvp/adr/ADR-014-importacion-menu-con-llm.md), [ADR-017](../mvp/adr/ADR-017-el-personal-lleva-el-ciclo.md), [ADR-019](../mvp/adr/ADR-019-aparatos-del-personal.md), [ADR-020](../mvp/adr/ADR-020-historial-del-plan-gratuito.md); [`docs/plan/decisiones/registro.json`](../plan/decisiones/registro.json) (D5, E2).
- **Ley:** [LFPDPPP, texto vigente, última reforma DOF 14-11-2025](https://www.diputados.gob.mx/LeyesBiblio/pdf/LFPDPPP.pdf) (consultada el 18 de diciembre de 2026): art. 2, fr. XII y XIV (encargado y responsable); art. 19 (vulneraciones: «de forma inmediata»). El análisis completo está en el aviso de privacidad.

## Lista de huecos

| # | Hueco | Quién |
|---|---|---|
| P1 | Partes, domicilios, datos de contacto y firma | Se llenan en la copia que se firma, fuera del repositorio |
| P2 | Precio, duración, número de mesas, personal y platillos | Calvin |
| P3 | Roles de responsable y encargado | Abogado, pregunta 2 |
| P4 | Cláusula de salida y borrado de datos | Abogado + E2, pregunta 4 |
| P5 | Cláusula de transferencia al proveedor de IA | Abogado, pregunta 1 |
| P6 | Datos del personal y su consentimiento | Abogado, pregunta 3 |
| P7 | Notas con datos sensibles | Abogado, pregunta 8 |
| P8 | Responsabilidad, confidencialidad, ley aplicable | Abogado, pregunta 11 |
| P9 | ~~Exportación de datos: hoy manual~~ **Cerrado:** hay botón y la carta se descarga (T-4.47 y T-4.48). Sigue sin prometerse el borrado (P4). Las fotos no van en el archivo | — |
