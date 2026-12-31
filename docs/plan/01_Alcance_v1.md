# Carta v1 — Alcance

**Versión:** 1.1 · **Fecha:** 2 de noviembre de 2026 · **Actualizado:** 13 de noviembre de 2026 con la [Spec 001](../specs/001-ciclo-de-la-mesa/spec.md) (ADR-017) y la entrega por eventos (ADR-018)

---

## 1. La pregunta de la v1 y cómo se mide

**Pregunta:** ¿un menú visual con orden compartida y comanda directa al personal mejora la experiencia de la mesa, y el restaurante lo adopta y lo conserva?

| # | Métrica | Definición | Meta | Fuente |
|---|---|---|---|---|
| M1 | Tasa de escaneo | Sesiones de mesa creadas ÷ mesas servidas (dato del restaurante) | ≥ 40 % | `sesion_grupal` + reporte del restaurante (ADR-022) |
| M2 | Exploración | Sesiones que abren ≥ 3 detalles de platillo ÷ sesiones | se observa, sin meta: con el «+» del menú se pide sin abrir ninguno (Spec 012, lectura 13); se juzga con M3 | la visita (ADR-022) |
| M3 | Tasa de orden | Sesiones que confirman orden ÷ sesiones | ≥ 25 % | `comanda` |
| M4 | Tiempo hasta comanda | Mediana desde el primer escaneo de la mesa hasta la comanda | medir, sin meta en v1 | `sesion_grupal`, `comanda` |
| M5 | Retención | Restaurantes activos a las 6 semanas | ≥ 70 % | manual |
| G1 | Comandas perdidas | Órdenes confirmadas que el personal no vio | 0 | `comanda` sin `atendida_en` > 10 min → alerta |
| G2 | Carga del menú | p75 hasta menú visible en 4G | ≤ 3 s | Lighthouse + campo |

El delta de ticket promedio (M4 del PRD) sale del alcance de la v1: sin pagos Carta no ve la cuenta, y pedirle al restaurante sus reportes de ventas es fricción para un piloto gratuito. Se retoma cuando haya cobro.

---

## 2. Roles de la v1

| Rol | Quién | Cómo entra | Qué puede hacer |
|---|---|---|---|
| **Comensal** | Cualquier persona en una mesa | Escanea el QR con la cámara; sin cuenta, sin instalar | Ver menú, filtrar, armar su orden, ver la de sus acompañantes, confirmar, llamar al mesero, ver el estado de su comanda |
| **Mesero** | Personal de piso | `/staff/<restaurante>`: elige su nombre y teclea su PIN, en su teléfono o en una tablet compartida (cambiar de persona = un toque y el PIN) | Ver mesas y su estado, ver y atender comandas y llamadas, marcar un platillo agotado y llevar el ciclo de la mesa (cerrar cuentas, validar pagos, mesa limpia, correcciones) según la tabla de permisos de la [Spec 001 §5](../specs/001-ciclo-de-la-mesa/spec.md) |
| **Capitán** | Un mesero con la bandera `capitan` | Igual que el mesero | Todo lo del mesero + ver el resumen del turno, cerrar o abrir la entrada de una mesa, pausar/activar platillos en bloque (tabla de permisos de la Spec 001 §5) |
| **Operador** | Dueño o gerente | `/admin`: cuenta con Google o enlace por correo | Dar de alta el restaurante, importar el menú desde PDF, editar menú y fotos, mesas y QR, personal y PINs, horario y zona horaria; **operar el piso desde su panel** con todas las acciones del personal (es el primer validador; liberar una mesa con cargos sin pagar y regenerar un QR son sólo suyos) |

El capitán **no tiene pantallas propias** (C01–C08 del prototipo): es la misma interfaz del mesero con opciones adicionales visibles. Ver [ADR-013](../mvp/adr/ADR-013-personal-con-pin.md) y su enmienda en [ADR-017](../mvp/adr/ADR-017-el-personal-lleva-el-ciclo.md).

**Carta exige al menos un validador:** el dueño, que es el primer y único mesero si no hay más personal. El personal lleva el ciclo de la mesa; ningún reloj la cierra (ADR-017).

---

## 3. Qué entra en la v1

### 3.1 Operador (restaurante)
- Alta self-service en un asistente: nombre, logo, subir PDF del menú → borrador extraído → revisar y corregir en una tabla → confirmar → cuántas mesas → PDF con los QR → personal con PIN → listo.
- Menú: categorías y platillos (crear, editar, reordenar, desactivar), fotos con guía de captura (miniatura y detalle generadas por el servidor), disponibilidad (agotado hoy).
- Mesas: crear, regenerar código, imprimir QR.
- Personal: nombres, rol mesero/capitán, PIN.
- Pedidos en vivo: la misma vista del personal, dentro del panel, **para ver y actuar** (US-36, AC-36.6).
- Horario por día y zona horaria del restaurante; fuera de horario, escanear enseña el menú con «estamos cerrados» y la llave del personal sigue valiendo (US-38; Spec 004, A15).
- Todo funciona desde el teléfono. El restaurante no necesita computadora; el panel también se usa en tablet y computadora (US-39).

### 3.2 Comensal
- Entrada por `/m/<codigo>`: nombre del restaurante, número de mesa, alias editable.
- Menú por categorías con foto o ilustración, búsqueda sin acentos, filtros por alérgeno y etiqueta (guardados sólo en el teléfono), aviso permanente de alérgenos, "Top 3 del chef".
- Detalle del platillo: foto grande, descripción, qué lleva (si el restaurante lo escribió, US-47), alérgenos, precio.
- Mi orden: cantidad, nota de 140 caracteres, subtotal; confirmar y deshacer.
- Sesión grupal: avatares, "3 de 4 listos", ver (no editar) la orden de otro.
- Estado tras confirmar: *enviada al mesero* → *en preparación* → *servida*.
- Llamar al mesero (una vez cada 3 minutos por mesa, decisión A7).
- Pedir en rondas; cerrar su cuenta, ver su desglose con la propina que eligió (por defecto en sus ajustes, guardada en el teléfono) y avisar «ya pagué»; el personal valida (US-29, US-37).
- «Ya estás en la mesa N» si ya está en otra (US-34). *Desde la [Spec 004](../specs/004-la-llave-de-la-mesa/spec.md) (18 de diciembre de 2026):* escanear enseña el menú y deja armar la orden en el teléfono; a la mesa se une con la llave que enseña el mesero («Dar entrada») o un compañero («Agregar a alguien»); la mesa ve «Entró <alias>» con «No lo conozco» (US-42). Ya no hay solicitudes (T-4.26 retiró lo que quedaba de ellas): la entrada cerrada, las 2 h en rojo, el tope por red y el horario piden la llave, y fuera de horario la llave vale (tarjetas A14 y A15).
- Los cambios de la mesa llegan solos, sin recargar (US-40, ADR-018).
- Funciona sin instalar nada, en teléfono y tablet, con pantallas de error (mesa inválida, sin conexión) en el lenguaje de la marca.

### 3.3 Personal
- Lista de mesas con estado (libre · armando · lista · atendida · cuenta cerrada · pagada), entrada cerrada, estatus de actividad (verde, amarillo, rojo) y tiempo desde la comanda.
- Detalle de mesa: comanda por comensal, botones *atender* y *servida*.
- Llamadas con alerta sonora y visual.
- Marcar un platillo agotado desde una búsqueda rápida (vuelve a disponible desde ahí mismo).
- Ciclo de la mesa: cerrar cuentas, validar pagos (con consumo, propina declarada y total a cobrar), mesa limpia, reabrir antes de «pagada»; correcciones (quitar a un comensal, cancelar lo que la cocina no empezó, pasar una cuenta, cuenta flotante); cerrar la entrada y «Dar entrada» con la llave (US-29, US-31, US-33, US-42).
- Teléfono y tablet compartida (US-39).
- Indicador "sin conexión" y reintento automático.
- Capitán: resumen del turno (mesas atendidas, comandas, tiempo medio de atención).

### 3.4 Plataforma
- Dominio propio con HTTPS, página "Acerca de Carta" y aviso de privacidad desde el primer despliegue (lección de Alerta Roja MX: la confianza se construye el día uno).
- Analítica mínima para M1–M4 y G1, sin IP ni huella de IP (ADR-022).
- Respaldos cada hora, probados, monitoreo de disponibilidad y errores.

---

## 4. Qué NO entra en la v1 (y cuándo)

| Fuera | Por qué | Cuándo |
|---|---|---|
| Realidad aumentada y modelos 3D | Semanas de producción por restaurante y el AR en iPhone no permite nuestra interfaz. La foto responde el 80 % de "¿cómo se ve?". | v2: 3D desde fotos generado **localmente en el dispositivo** del operador (ADR-011) |
| Ilustración generada por IA cuando no hay foto | Primero hay que ver cuántos platillos quedan sin foto. La v1 usa ilustraciones de respaldo por categoría (sin costo). | v1.1 detrás de una bandera; primero en servidor, después experimento local |
| Pagos o comisión; **propinas: se permite calcular y registrar la propina declarada (US-37); nunca cobro, custodia ni reparto** | PCI, contrato con procesador, facturación; la propina como dinero es un dato laboral y fintech (Spec 001, US-37) | v2 (pagos) |
| Cuenta del comensal, perfil alimentario en servidor, historial | Capa 1 del modelo de adopción; los filtros viven en el teléfono | v2 |
| Carta+ ($29) | Monetizar al comensal antes de probar el valor | v3 |
| Analytics del restaurante (P09, P12, P14) | Reporte semanal hecho con SQL durante el piloto | v2 |
| Perfil portable del mesero, reputación, invitaciones por QR al personal (P19, P20) | El PIN cubre la v1 | v3 |
| Pantallas propias del capitán (C01–C08) | Misma interfaz del mesero con opciones extra | — |
| Asignación de mesas por mesero | Todos ven todas las mesas; en un local de 40 mesas no es un problema | v2 |
| Carta en PDF embebida (P03b) | El PDF se usa para importar, no para mostrar | — |
| Multi-idioma, multi-sucursal | Piloto en CDMX | v2 |
| Dispositivos autorizados como en P16 (por persona, bloquear y reactivar) | Entra simplificado en la v1: aparatos del restaurante que autoriza el dueño, con PIN para quién es quién (Spec 003, ADR-019, decisión de Calvin del 13 de diciembre de 2026) | v2 lo demás |

---

## 5. El prototipo de Claude Design, pantalla por pantalla

| Pantalla | Rol | v1 |
|---|---|---|
| P17a Escaneo de QR | Comensal | No: la cámara del teléfono abre el enlace |
| P18a Bienvenida | Comensal | Simplificada: una tarjeta dentro de la entrada |
| P18b Preferencias | Comensal | Simplificada: filtros en el menú, guardados en el teléfono |
| P18c Carta+ | Comensal | No (v3) |
| P01 AR landing | Comensal | **Rediseñada:** inicio = "Top 3 del chef" + categorías, sin cámara |
| P02 Detalle | Comensal | Sí, con foto grande en lugar de visor 3D |
| P03 Menú | Comensal | Sí |
| P03b PDF | Comensal | No |
| P04 Sesión grupal | Comensal | Sí |
| P04b Seguimiento | Comensal | Simplificada a tres estados |
| P05 / P05b Checkout y pago | Comensal | **Simplificado:** cuenta, desglose y propina declarada (US-29, US-37); sin pago en la app (v2) |
| P22 Perfil | Comensal | No (v2) |
| P19a / P19b Alta de mesero | Personal | Sustituidas por PIN |
| P06 Mis mesas | Personal | Sí, simplificada |
| P07 Detalle de mesa | Personal | Sí, simplificada |
| P20 Perfil portable | Personal | No (v3) |
| C01–C08 Capitán | Personal | Opciones extra dentro de P06/P07 |
| P21 Alta del restaurante | Operador | **Sí, rediseñada alrededor del PDF** |
| P10 Mi menú | Operador | Sí |
| P11 Pedidos | Operador | Sí: reutiliza la vista del personal |
| P13 Configuración | Operador | Simplificada: nombre, logo, mesas |
| P15 Miembros del equipo | Operador | Simplificada: nombre, rol, PIN |
| P09, P12, P14, P16 | Operador | No (v2) |

**Lo que se conserva entero** es el lenguaje visual. Los componentes del prototipo (`prototipo/js/shared.jsx`, `prototipo/carta-assets/colors_and_type.css`) están en React y se trasladan a la PWA.

---

## 6. Historias de usuario de la v1

Se conservan del PRD, con sus criterios EARS: **US-01 a US-06** (entrada, sesión, alias, menú, filtros, búsqueda), **US-09** (ver, sin editar, lo que va a pedir otro comensal), **US-10 a US-14** (orden, confirmar, comanda, vista del personal, llamada), **US-15 a US-17** (operador, menú, fotos), **US-21** (mesas y QR), **US-24** (analítica, con los eventos de §7).

Se retiran: US-07, US-08 (3D/AR), US-18, US-19, US-20 (pipeline 3D), US-22, US-23 (cuenta del comensal). El criterio AC-05.4 (filtros preseleccionados desde el perfil) depende de la cuenta y no aplica en v1.

Se agregan:

#### US-25 — Importar el menú desde un PDF
> Como operador, quiero subir el PDF de mi carta y que Carta la convierta en mi menú digital, para no capturar platillo por platillo.

- **AC-25.1** — CUANDO el operador suba un PDF o una imagen de hasta 20 MB, EL sistema DEBERÁ crear una importación en estado `pendiente` y responder en ≤ 1 s.
- **AC-25.2** — EL sistema DEBERÁ producir un borrador con categorías, platillos, descripciones y precios, y alérgenos y etiquetas sugeridos, en ≤ 3 min para un menú de hasta 20 páginas.
- **AC-25.3** — EL sistema DEBERÁ mostrar el borrador en una tabla editable y **no crear ningún platillo hasta que el operador confirme**.
- **AC-25.4** — SI la extracción falla, ENTONCES EL sistema DEBERÁ explicar la causa y permitir reintentar o capturar a mano.
- **AC-25.5** — EL sistema DEBERÁ marcar con un aviso los precios que no pudo leer con confianza, para que el operador los revise.

#### US-26 — Entrar como personal con PIN
> Como mesero, quiero entrar con mi nombre y un PIN desde mi teléfono, sin crear una cuenta.

- **AC-26.1** — EL sistema DEBERÁ mostrar en `/staff/<restaurante>` la lista de personal activo y pedir un PIN de 4 a 6 dígitos. *Enmienda del 13 de diciembre de 2026 (Spec 003, ADR-019):* sólo en un aparato que el dueño autorizó (AC-41.3).
- **AC-26.2** — EL sistema DEBERÁ limitar los intentos a 5 por minuto por restaurante y dirección, y nunca revelar si el nombre o el PIN fue el incorrecto.
- **AC-26.3** — EL sistema DEBERÁ emitir una sesión de 12 h limitada al restaurante del personal; un operador puede revocarla desactivando a la persona.
- **AC-26.4** — DONDE la persona tenga rol `capitan`, EL sistema DEBERÁ mostrar las opciones adicionales; a un mesero no se le muestran ni se le permiten por API.

#### US-27 — Marcar un platillo agotado desde el piso
> Como mesero, cuando se acaba un platillo a las 21:00, quiero marcarlo agotado en segundos para que nadie lo pida.

- **AC-27.1** — CUANDO el personal marque un platillo como no disponible, EL sistema DEBERÁ reflejarlo en el menú del comensal en ≤ 60 s y bloquear su adición a la orden (AC-04.4).
- **AC-27.2** — EL sistema DEBERÁ registrar quién lo marcó y cuándo, y permitir reactivarlo desde el mismo lugar.

#### US-28 — Ver el estado de las mesas
> Como mesero, quiero ver de un vistazo qué mesas están armando, cuáles ya están listas y hace cuánto.

- **AC-28.1** — EL sistema DEBERÁ listar las mesas del restaurante con estado `libre`, `armando`, `lista` (comanda abierta), `atendida`, `cuenta cerrada` o `pagada`, si tienen la entrada cerrada, sus solicitudes pendientes y su estatus de actividad, y el tiempo desde la última comanda abierta (Spec 001: AC-29.x, AC-30.6, AC-33.8). *Enmienda del 19 de diciembre de 2026 (T-4.26; Spec 004, tarjeta A14):* ya no hay solicitudes pendientes que listar (AC-33.8 ELIMINADO). *Enmienda del 22 de diciembre de 2026 (decisión C3 de Calvin):* los nombres que lee el personal son los de AC-30.10.
- **AC-28.2** — CUANDO el personal marque «mesa limpia» sobre una mesa pagada, o alguien con permiso la libere (AC-29.9, AC-29.12), EL sistema DEBERÁ cerrar su sesión; los comensales que sigan conectados verán "la mesa se cerró" y podrán volver a escanear.
- **AC-28.3** — MIENTRAS la vista esté abierta, EL sistema DEBERÁ reflejar cada cambio en ≤ 5 s sin intervención del usuario (por aviso, ADR-018; en el modo degradado, preguntando cada 5 s) y no mantener la línea ni preguntar cuando la pantalla no esté visible.

#### US-29 a US-39 — Ciclo de la mesa y del comensal (Spec 001)

El texto EARS vigente, con sus escenarios, está en [`docs/specs/001-ciclo-de-la-mesa/spec.md` §6](../specs/001-ciclo-de-la-mesa/spec.md) (aprobada por Calvin el 13 de noviembre de 2026; ADR-017). Aquí sólo se listan los criterios **de la v1**, uno por uno, para que la trazabilidad los cuente (`verificar_trazabilidad.py` expande rangos sólo en los briefs de 04, no en este documento ni en el PRD); los de la v1.1 (US-32, US-31b, US-36b, US-38b, en la sección 8 de la spec) no son vigentes. Si este índice y la spec no coinciden, manda la spec.

| Historia | Criterios de la v1 | De qué trata |
|---|---|---|
| US-29 — Ciclo de la mesa y candado | AC-29.1, AC-29.2, AC-29.3, AC-29.4, AC-29.5, AC-29.6, AC-29.7, AC-29.8, AC-29.9, AC-29.10, AC-29.11, AC-29.12, AC-29.13, AC-29.14, AC-29.15, AC-29.16, AC-29.17, AC-29.18, AC-29.19 | Abrir cuando se une la primera persona (Spec 004), rondas, cuenta cerrada por comensal y de la mesa, candado, desglose, «ya pagué», validar pagos (con el total que vio el personal), el nombre de quien cerró o validó (el del dueño nunca sale: «el encargado»), mesa limpia, reabrir antes de «pagada», liberar con cargos sólo con permiso. **AC-29.13 a AC-29.15 ELIMINADOS** por la Spec 004 (T-4.22): escanear una mesa pagada ya no avisa ni espera |
| US-30 — Pase y estatus | AC-30.1, AC-30.2, AC-30.3, AC-30.4, AC-30.5, AC-30.6, AC-30.7, AC-30.8, AC-30.9, AC-30.10, AC-30.11, AC-30.12, AC-30.13, AC-30.14, AC-30.15, AC-30.16 | Sin vigencia fija de la mesa, ningún reloj cierra, pase que caduca tras 24 h sin usarse, estatus verde/amarillo/rojo, recordatorio de 30 min, aviso a los 80 min con «Todo bien» o «Cerrar la cuenta», cerrar primero a los 120, tiempos y sonidos en los ajustes del dueño (T-4.55 y T-4.56), el nombre de cada fase, sus relojes y el conteo de listos, sólo para el personal |
| US-31 — El personal corrige la mesa | AC-31.1, AC-31.2, AC-31.3, AC-31.5, AC-31.7, AC-31.8, AC-31.9, AC-31.10, AC-31.13, AC-31.14, AC-31.15, AC-31.16, AC-31.17 | Quitar a un comensal, cerrar su cuenta por él, cancelar lo que la cocina no empezó, pasar una cuenta, cuenta flotante, quedarse con la cuenta que alguien dejó en la mesa («Yo pago la de Ana», T-4.52 y T-4.53), alias repetidos, otro restaurante → 404 |
| US-33 — La entrada de la mesa | AC-33.1, AC-33.2, AC-33.3, AC-33.4, AC-33.5, AC-33.6, AC-33.7, AC-33.8, AC-33.9, AC-33.10, AC-33.11 | Cerrar y abrir la entrada (cerrada, sólo la llave del personal mete a alguien), regenerar sin cerrar, mesa llena, tope por red de la variante cómoda. **AC-33.2, AC-33.4 y AC-33.5 ELIMINADOS** por la Spec 004 (T-4.22) y **AC-33.3, AC-33.8, AC-33.10 y AC-33.11** (las solicitudes de entrada) por T-4.26: con la entrada cerrada se pide la llave |
| US-34 — Una mesa a la vez | AC-34.1, AC-34.2, AC-34.3, AC-34.4, AC-34.5, AC-34.6, AC-34.7 | «Ya estás en la mesa N de <restaurante>», también entre restaurantes; salir de la mesa sin cargos; cambiarse de mesa en un solo paso (T-4.45); una pantalla que se quedó en la mesa de antes no hace nada en la de ahora (T-4.146) |
| US-35 — Tiempos de la mesa | AC-35.1, AC-35.2, AC-35.3, AC-35.4, AC-35.5 | Marcas de tiempo sin sobrescribir y sin datos personales |
| US-36 — Permisos del personal | AC-36.3, AC-36.4, AC-36.6, AC-36.7, AC-36.8 | Tabla fija en un solo punto del servidor, salvo un interruptor del dueño: que el capitán pueda liberar con consumo sin cobrar (T-4.46); el dueño opera desde su panel |
| US-37 — Propina | AC-37.1, AC-37.2, AC-37.3, AC-37.4, AC-37.5, AC-37.6, AC-37.7, AC-37.8, AC-37.9, AC-37.10, AC-37.11 | Propina por defecto en el teléfono, declarada al cerrar la cuenta, total a cobrar, anotada a quien valida |
| US-38 — Horario | AC-38.1, AC-38.2, AC-38.3, AC-38.4, AC-38.5, AC-38.6, AC-38.7 | Horario y zona horaria; fuera de horario escanear enseña el menú y la llave vale (Spec 004). **AC-38.3 ELIMINADO** por la Spec 004 (T-4.22); el ajuste «fuera de horario» de AC-38.2 y AC-38.7 lo retiró T-4.26 |
| US-39 — Pantallas | AC-39.1, AC-39.2, AC-39.3, AC-39.4 | Teléfono y tablet; computadora para el dueño; cambiar de persona en una tablet |

#### US-42 — La llave de la mesa (Spec 004)

El texto EARS vigente, con sus escenarios, está en [`docs/specs/004-la-llave-de-la-mesa/spec.md` §4](../specs/004-la-llave-de-la-mesa/spec.md) (decisiones A11 a A15 de Calvin del 18 de diciembre de 2026 y A16 del 19; ADR-021). Criterios de la v1: AC-42.1, AC-42.2, AC-42.3, AC-42.4, AC-42.5, AC-42.6, AC-42.7, AC-42.8, AC-42.9, AC-42.10, AC-42.11, AC-42.12, AC-42.13, AC-42.14, AC-42.15, AC-42.16, AC-42.17, AC-42.18, AC-42.19, AC-42.20, AC-42.21, AC-42.22, AC-42.23, AC-42.24, AC-42.25, AC-42.26, AC-42.27. El QR enseña el menú; a la mesa se entra con una llave (QR y seis cifras) que enseña el personal o un compañero; nada que llegue de fuera llega a una persona; variante cómoda como ajuste; fuera de horario vale la llave; la mesa se ve a sí misma y el personal ve lo que necesita para decidir. Enmienda AC-29.1, AC-29.5, AC-29.13 a AC-29.15, AC-30.5, AC-30.9, AC-31.1, US-33, AC-34.1, AC-38.2, AC-38.3, AC-38.7 y AC-38.8 de la Spec 001.

#### US-43 — El panel en su propia dirección (Spec 005)

El texto EARS vigente, con sus escenarios, está en [`docs/specs/005-panel-en-su-subdominio/spec.md` §4](../specs/005-panel-en-su-subdominio/spec.md) (aprobada por Calvin el 23 de diciembre de 2026: A18, A19, A20 y B23; ADR-023). Criterios de la v1: AC-43.1, AC-43.2, AC-43.3, AC-43.4, AC-43.5, AC-43.6, AC-43.7, AC-43.8, AC-43.9, AC-43.10, AC-43.11, AC-43.12, AC-43.13, AC-43.14, AC-43.15, AC-43.16, AC-43.17, AC-43.18, AC-43.19, AC-43.20. El panel del dueño se muda a `panel.carta.cooking`; la carta y la app del personal se quedan en `carta.cooking`; ningún texto se vuelve código (Trusted Types) y las cabeceras se comprueban tras cada despliegue. Lo construyen T-4.39 a T-4.43, antes de `v0.3.0`.

#### US-44 — Dar de baja un restaurante (Spec 006, etapa 1)

El texto EARS vigente, con sus escenarios, está en [`docs/specs/006-baja-de-un-restaurante/spec.md` §4](../specs/006-baja-de-un-restaurante/spec.md) (etapa 1 aprobada por Calvin el 23 de diciembre de 2026: E3; ADR-024). Criterios de la v1: AC-44.1, AC-44.2, AC-44.3, AC-44.4, AC-44.5, AC-44.6, AC-44.7, AC-44.8, AC-44.9, AC-44.10, AC-44.11, AC-44.12, AC-44.23. El dueño apaga su restaurante desde Ajustes, lo puede volver a abrir y descarga su carta; no se borra nada. Los demás criterios de la spec son de la etapa 2, que espera al abogado y no está aprobada. Lo construyen T-4.47 y T-4.48, antes del piloto.

#### US-45 — Avisos al dueño fuera del panel (Spec 007)

El texto EARS vigente, con sus escenarios, está en [`docs/specs/007-avisos-al-dueno/spec.md` §3](../specs/007-avisos-al-dueno/spec.md) (aprobada por Calvin el 23 de diciembre de 2026: B25; ADR-025). Criterios de la v1: AC-45.1, AC-45.2, AC-45.3, AC-45.4, AC-45.5, AC-45.6, AC-45.7, AC-45.8, AC-45.9, AC-45.10, AC-45.11, AC-45.12, AC-45.13, AC-45.14, AC-45.15, AC-45.16, AC-45.17, AC-45.18, AC-45.19, AC-45.20, AC-45.21, AC-45.22, AC-45.23, AC-45.24, AC-45.25, AC-45.26, AC-45.27, AC-45.28, AC-45.29, AC-45.30, AC-45.31, AC-45.32, AC-45.33, AC-45.34, AC-45.35, AC-45.36, AC-45.37, AC-45.38, AC-45.39, AC-45.40, AC-45.41, AC-45.42, AC-45.43. Cuando una comanda pasa de 10 minutos sin atender, les suena a los aparatos del personal en turno; a los 25, al teléfono del dueño, o a los 10 si nadie del personal puede recibirlo (B31). El correo queda construido y apagado. En un Android, activar los avisos enseña además el ajuste de batería que los hace llegar a tiempo (B50). Lo construyen T-4.58 a T-4.61, T-4.70, T-4.71 y T-4.126, antes del piloto.

#### US-46 — Usuarios simulados (Spec 008)

El texto EARS vigente, con sus escenarios, está en [`docs/specs/008-usuarios-simulados/spec.md`](../specs/008-usuarios-simulados/spec.md) (aprobada por Calvin el 24 de diciembre de 2026: B30). Criterios de la v1: AC-46.1, AC-46.2, AC-46.3, AC-46.4, AC-46.5, AC-46.6, AC-46.7, AC-46.8, AC-46.9, AC-46.10. Una noche entera con dieciséis navegadores a la vez y cinco visitantes sin guion, contra una copia local de Carta; no añade nada a la aplicación. Lo construyen T-4.67 y T-4.68, antes del piloto.

#### US-47 — Los ingredientes del platillo (Spec 009)

El texto EARS vigente, con sus escenarios, está en [`docs/specs/009-ingredientes-del-platillo/spec.md`](../specs/009-ingredientes-del-platillo/spec.md) (aprobada por Calvin el 25 de diciembre de 2026: E1, con B33 a B40). Criterios de la v1: AC-47.1, AC-47.2, AC-47.3, AC-47.5, AC-47.6, AC-47.7, AC-47.8, AC-47.9, AC-47.10, AC-47.11, AC-47.12, AC-47.13, AC-47.14, AC-47.15, AC-47.16, AC-47.17, AC-47.18, AC-47.19, AC-47.20, AC-47.21, AC-47.22, AC-47.23, AC-47.24, AC-47.25, AC-47.26, AC-47.27. Lo que el platillo dice y lo que tiene marcado como alérgeno coinciden: «queso» marca Lácteos y el dueño lo confirma. Después, un renglón opcional, «¿Qué lleva?», que al subir el PDF trae sugerencias del modelo y donde sólo entra lo que el dueño toca o escribe. El mesero ve lo mismo donde hoy marca «Agotado». Los filtros siguen usando sólo lo marcado y no salen del teléfono. Lo construyen T-4.81 a T-4.85 y T-4.91, antes del piloto.

#### US-48 — Los datos de quien come (Spec 010)

El texto EARS vigente, con sus escenarios, está en [`docs/specs/010-los-datos-de-quien-come/spec.md`](../specs/010-los-datos-de-quien-come/spec.md) (aprobada por Calvin el 26 de diciembre de 2026: B48; AC-48.3 cambió con su respuesta a B55, y después se añadieron AC-48.13 y AC-48.14). Criterios de la v1: AC-48.1, AC-48.2, AC-48.3, AC-48.4, AC-48.5, AC-48.6, AC-48.7, AC-48.8, AC-48.9, AC-48.10, AC-48.11, AC-48.12, AC-48.13, AC-48.14. Quitar los datos de una persona que lo pide sin tocar la cuenta, corregir su apodo, vaciar las notas para la cocina a los 30 días, poder decir que no al conteo de uso, y el domicilio y el teléfono del restaurante al pie del menú. Lo construyen T-4.108 a T-4.110, después de la v0.3.0 y antes del primer restaurante real.

#### US-49 — Los textos legales en su sitio (Spec 011)

El texto EARS vigente, con sus escenarios, está en [`docs/specs/011-los-textos-legales-en-su-sitio/spec.md`](../specs/011-los-textos-legales-en-su-sitio/spec.md) (aprobada por Calvin el 27 de diciembre de 2026: B51 a B54; ADR-027). Criterios de la v1: AC-49.1, AC-49.2, AC-49.3, AC-49.4, AC-49.5, AC-49.6, AC-49.7, AC-49.8, AC-49.9, AC-49.10, AC-49.11, AC-49.12, AC-49.13, AC-49.14, AC-49.15, AC-49.16, AC-49.17, AC-49.18, AC-49.19, AC-49.20, AC-49.21, AC-49.22, AC-49.23, AC-49.24, AC-49.25, AC-49.26, AC-49.27, AC-49.28, AC-49.29, AC-49.30, AC-49.31, AC-49.32. Las páginas de privacidad, términos, «Acerca de» y reclamos de una foto; los avisos cortos al unirse, en la pantalla del PIN y al entrar al panel; la aceptación del dueño, guardada 10 años; y las versiones de cada texto. Todo detrás de un interruptor apagado: hasta que Calvin lo encienda, Carta se ve como hoy. Lo construyen T-4.112 a T-4.119, después de la v0.3.0 y antes del primer restaurante real; publicar es T-4.5.

#### US-50 — Pedir como en el prototipo (Spec 012)

El texto EARS vigente, con sus escenarios, está en [`docs/specs/012-pedir-como-en-el-prototipo/spec.md`](../specs/012-pedir-como-en-el-prototipo/spec.md) (aprobada por Calvin el 30 de diciembre de 2026: B65 a B71). Criterios de la v1: AC-50.1, AC-50.2, AC-50.3, AC-50.4, AC-50.5, AC-50.6, AC-50.7, AC-50.8, AC-50.9, AC-50.10, AC-50.11, AC-50.12, AC-50.13, AC-50.14, AC-50.15, AC-50.16, AC-50.17, AC-50.18, AC-50.19, AC-50.20, AC-50.21, AC-50.22, AC-50.23, AC-50.24, AC-50.25, AC-50.26, AC-50.27, AC-50.28, AC-50.29, AC-50.30, AC-50.31, AC-50.32, AC-50.33, AC-50.34. Un «+» en cada platillo del menú, «Mi mesa» y la cuenta como páginas, la campana con «¿Qué necesitas?», tres pasos hasta «Comida entregada» y, en la app del mesero, todos los pedidos juntos. Sin servidor nuevo. Lo construyen T-4.147 a T-4.155, después de la v0.3.0 y antes del primer restaurante real.

#### US-40 — Los cambios llegan solos (ADR-018)
> Como comensal y como mesero, quiero ver al instante lo que cambia en la mesa sin recargar, y que la app no gaste batería ni datos preguntando cuando nada cambia.

Criterios derivados del [ADR-018](../mvp/adr/ADR-018-entrega-por-eventos.md) (aceptado por Calvin el 13 de noviembre de 2026). Las cifras sin fuente medida son **criterios a verificar** en la tarea que los construye (T-3.20, T-3.21, T-3.4) o en staging (T-4.4).

- **AC-40.1** — CUANDO se confirme una escritura que cambia lo que ve una mesa o el personal de un restaurante, EL sistema DEBERÁ avisar a todas las líneas abiertas de esa mesa o de ese restaurante, también las atendidas por otro worker, sin que el aviso lleve datos del negocio.
- **AC-40.2** — CUANDO un teléfono abra la línea, EL sistema DEBERÁ mandarle primero la versión vigente de su estado, y con cada aviso la versión nueva; el teléfono sólo DEBERÁ pedir el estado si esa versión no es la suya, y al pedirlo DEBERÁ decir cuál espera. SI quien contesta no la tiene y su copia empezó a leerse hace 0.25 s o más, ENTONCES DEBERÁ leer la base antes de responder; y SI aun así la respuesta no trae la versión esperada, el teléfono DEBERÁ repetir la lectura una vez. El personal y el dueño leen las mesas y las comandas, y sólo DEBERÁN darse por leídas cuando las dos son de la misma versión. *(Redacción de T-4.87.)*
- **AC-40.3** — MIENTRAS la línea esté abierta, EL sistema DEBERÁ mandar un latido sólo tras 25 s sin ningún otro mensaje; cualquier mensaje reinicia la cuenta.
- **AC-40.4** — EL sistema DEBERÁ cerrar cada línea entre 8 y 12 min después de abrirla indicando al teléfono que vuelva, y el teléfono DEBERÁ reconectar solo; tras un corte masivo (error de red o 5xx de una línea sana, con la página visible), después de una espera al azar dentro de la ventana que el servidor le dio al abrir la línea; antes de recrear una línea cerrada DEBERÁ leer su estado y no recrearla si la mesa está cerrada o el pase no vale.
- **AC-40.5** — SI la línea no conecta en 3 intentos, el navegador la deja cerrada o la ruta responde distinto de 200, ENTONCES el teléfono DEBERÁ seguir funcionando preguntando según la fase de la mesa (comensal: 3 s armando y con la cuenta cerrada, 12 s esperando la comanda, 45 s después de servida, nada con su cuenta pagada salvo al volver a primer plano o si su última lectura falló, hasta que una conteste) o cada 5 s (personal), y volver a la línea en cuanto conecte; si la línea se había quedado callada (AC-40.13), en cuanto diga algo más que el saludo. *(Las dos precisiones, «o si su última lectura falló…» y «si la línea se había quedado callada…», las aprobó Calvin el 26 de diciembre de 2026: registro B44, T-4.89.)*
- **AC-40.6** — MIENTRAS la página esté oculta o el teléfono bloqueado, el teléfono NO DEBERÁ mantener la línea abierta ni preguntar; CUANDO vuelva a primer plano o a la red, DEBERÁ ponerse al día con el último estado en ≤ 3 s.
- **AC-40.7** — MIENTRAS la línea esté viva, el teléfono NO DEBERÁ pedir su estado más de una vez cada 60 s si no recibió un aviso, no reconectó y no volvió a primer plano.
- **AC-40.8** — CUANDO un worker recupere la escucha de la base tras perderla, EL sistema DEBERÁ repartir los avisos a sus líneas en ≈ 30 s en lugar de mandarlos de golpe, y `/ready` DEBERÁ responder 503 mientras la escucha lleve caída más de 15 s [supuesto: el plazo lo ajusta T-3.20].
- **AC-40.9** — EL sistema DEBERÁ entregar la hora de la última acción de cada mesa y calcular en el teléfono los minutos, el estatus por color y el recordatorio; ningún reloj del servidor DEBERÁ mandar avisos por tiempo.
- **AC-40.11** — CUANDO quien escucha una línea deje de tener acceso (retirado, mesa limpia, pase sin efecto, persona dada de baja o con PIN reasignado, restaurante inactivo), EL sistema DEBERÁ cerrar su línea con un aviso de fin en el siguiente aviso o latido, y NO DEBERÁ mandarle ningún mensaje más.
- **AC-40.12** — EL sistema DEBERÁ limitar las líneas abiertas por miembro, por IP, por restaurante y por worker, responder 429 con `Retry-After` al pasar el tope y, con un mismo miembro, cerrar la línea más antigua al abrir una nueva sobre el tope (topes de supuesto en el ADR-018, punto 3).
- **AC-40.13** — SI con la página visible la línea pasa más de 40 s sin ningún mensaje, ENTONCES el teléfono DEBERÁ darla por caída, leer su estado y abrir otra; si no lo consigue, DEBERÁ seguir preguntando como dice AC-40.5 [supuesto: los 40 s son los 25 s del latido más 15 de margen]. *(Aprobado por Calvin el 25 de diciembre de 2026, registro B42; T-4.89.)*
- **AC-40.10** — En staging y a través de Cloudflare, EL sistema DEBERÁ hacer visible un cambio en p95 ≤ 1 s con 1 evento por minuto por mesa, mantener una línea 12 min sin error 524 y dejar todo reconectado en ≤ 30 s tras un despliegue con 2,000 líneas abiertas (verificaciones 1 a 4 del ADR-018).

#### US-41 — Aparatos autorizados del personal (Spec 003)

El texto EARS vigente, con sus escenarios, está en [`docs/specs/003-aparatos-del-personal/spec.md` §4](../specs/003-aparatos-del-personal/spec.md) (aprobada por Calvin el 13 de diciembre de 2026; ADR-019). Criterios de la v1: AC-41.1, AC-41.2, AC-41.3, AC-41.4, AC-41.5, AC-41.6, AC-41.7, AC-41.8, AC-41.9, AC-41.10, AC-41.11, AC-41.12, AC-41.13, AC-41.14, AC-41.15, AC-41.16, AC-41.17. La entrada del personal sólo se abre en aparatos que el dueño autorizó desde su panel con un código; el PIN sigue diciendo quién actúa; vence tras 3 días sin usarse; un aparato, un restaurante.

---

## 7. Eventos de analítica de la v1

El teléfono manda `menu_view`, `dish_view`, `search` y `filter`. Desde T-4.28 ([ADR-022](../mvp/adr/ADR-022-analitica-por-visita.md), aceptado por Calvin el 19 de diciembre de 2026) el servidor no guarda una fila por evento, sino dos cosas:

- **Una fila por visita** (miembro de la mesa y día del restaurante): cuántas veces abrió el menú, abrió un platillo, buscó y filtró, y la familia de su navegador.
- **Un conteo por platillo y día:** cuántas veces se abrió cada platillo.

Nada de IP ni de su huella. Unirse a la mesa, pedir, confirmar, llamar al mesero, atender, servir y agotar no se registran como eventos: salen de la operación (`miembro_sesion`, `item_orden`, `comanda`, `llamada_mesero`, `marca_ciclo`). Sin `model_view` ni `ar_open`. Hasta T-4.28 sigue `evento_analitica`, con `scan` y los cuatro tipos del teléfono.

---

## 8. Supuestos que el piloto valida

| # | Supuesto | Cómo se valida |
|---|---|---|
| S1 | El comensal escanea sin que el mesero lo pida | Mesas con y sin mención del mesero |
| S2 | La señal del local carga el menú en < 3 s | Medición en sitio antes de firmar |
| S3 | El restaurante acepta que la comanda llegue al teléfono del mesero | Acuerdo de piloto |
| S4 | El operador puede revisar el borrador del PDF en < 15 min | Cronometrar el alta de los primeros 3 restaurantes |
| S5 | Las fotos tomadas con el teléfono por el restaurante son suficientemente buenas | Revisar las fotos de los primeros 3 restaurantes |
| S6 | El personal no percibe Carta como carga extra | Entrevista antes y a las 2 semanas |
