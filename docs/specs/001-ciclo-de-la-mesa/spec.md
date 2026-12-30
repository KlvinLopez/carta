# Spec 001 — Ciclo de vida de la mesa y del comensal

**Fecha:** 2026-11-12 · **Versión:** 5 (final) · **Estado:** aprobada (Calvin, 13 de noviembre de 2026; la fusiona la sesión maestra por indicación suya) · **Pedida por:** Calvin · **Historias:** US-29 a US-39 (nuevas) · **Insumo:** `docs/plan/04_Fases_y_Tareas.md` §7 y §11, los comentarios de Calvin a las versiones 1 y 2, los prototipos (`prototipo/js/{checkout-v2,mesero,capitan,admin-ops,admin-onboarding}.jsx`, `stitch/p05-checkout-pago.html`) y `docs/research/2026-09-23-checkout-y-ley-fintech.md`

> **Enmendada el 18 de diciembre de 2026 por la [Spec 004](../004-la-llave-de-la-mesa/spec.md) (la llave de la mesa, ADR-021):** el QR enseña el menú y a la mesa se entra con una llave que da alguien de la sala. Cada criterio que cambia lo dice en su texto; la Spec 004 manda donde las dos difieran.

> Aprobada. Separa **Decidido por Calvin** (criterios firmes), **Propuesta** (completa el diseño; Calvin puede cambiarla) y **Abierto** (`[ACLARAR-n]`, con escenario y recomendación). No toca código, plan, PRD ni otros documentos: la sección 11 dice qué cambiaría en cada uno. Lo que se difiere a la v1.1 **no se borró**: está en la sección 8 con sus criterios, porque es su especificación.

---

## 0. Resumen

**Qué se resuelve.** Hoy la mesa se cierra sola a las 3 h sin actividad y el pase del comensal dura 6 h. Una comida real dura más, tiene gente que llega tarde, teléfonos apagados y un cobro al final. Esta spec pone **al personal a cargo del ciclo de la mesa**: el comensal marca («cerré mi cuenta», «ya pagué»), el personal valida. **Ningún reloj cierra ni cambia nada**; los relojes sólo marcan un estatus. Carta exige **al menos un validador**: el dueño, que es el primer y único mesero si no hay más. El cobro ocurre **fuera de la app**.

**El ciclo de la mesa**

```mermaid
stateDiagram-v2
    [*] --> Libre
    Libre --> Abierta: primer escaneo
    Abierta --> CuentaCerrada: todas las cuentas cerradas
    CuentaCerrada --> Abierta: el personal reabre
    CuentaCerrada --> Pagada: todos los pagos validados
    Pagada --> Libre: mesa limpia
    Abierta --> Libre: liberar sin cargos
    Abierta --> Libre: liberar con cargos, solo con permiso
    CuentaCerrada --> Libre: liberar con cargos, solo con permiso
```

- **Abierta:** los comensales entran, piden por rondas y ven lo de los demás.
- **Cuenta cerrada** (el *checkout*): ya no se agrega nada y **ningún comensal nuevo entra** hasta que la mesa quede limpia (el candado).
- **Pagada:** el personal verificó que cada cuenta quedó pagada por completo.
- **Limpia:** el personal libera la mesa; sólo entonces entra el siguiente grupo y se libera también la sesión de cada comensal. Tras «pagada» ya no se reabre.

**La cuenta de cada comensal**

```mermaid
stateDiagram-v2
    [*] --> Pidiendo
    Pidiendo --> CuentaCerrada: la cierra el comensal o el personal
    CuentaCerrada --> Pidiendo: el personal reabre
    CuentaCerrada --> Pagada: el personal valida el pago
    Pidiendo --> Flotante: el personal marca que perdio su lugar
    Flotante --> Retirado: el personal pasa la cuenta
    Pidiendo --> Retirado: el personal lo quita, sin cargos
    Pagada --> [*]
```

Mientras haya una cuenta sin cerrar, sin pagar o flotante, la mesa no se puede limpiar; la única salida es la liberación forzada con permiso.

**Decidido por Calvin**
1. El personal lleva el ciclo; sin cierre por inactividad ni tope de horas de la mesa. Los relojes sólo marcan estatus (verde, amarillo, rojo) y recordatorio.
2. Estados: abierta → cuenta cerrada → pagada → mesa limpia, con candado. El comensal marca, el personal valida; «ya pagué» es informativo.
3. Pago **por comensal**, con desglose. Sin tarjetas ni datos de transferencia.
4. Permisos como de administrador: el dueño puede todo; el capitán y el mesero, lo que el dueño les permita (valores de §5).
5. «Cargo validado» = lo que la cocina ya procesó. El personal cancela lo que la cocina aún no empieza.
6. La mesa se abre con el primer escaneo. Pase de 24 h sin usarse; la sesión y la cuenta no caducan. Tope de 12 comensales.
7. **Candado de dos partes entre restaurantes:** quien está en una mesa abierta no entra a otra (de ningún restaurante) hasta que el ciclo se cierre en orden; entonces se liberan a la vez su sesión y la mesa del restaurante.
8. **La propina entra en la v1 como dato declarado:** el comensal elige en **sus ajustes** un porcentaje de propina por defecto (guardado en su teléfono) que se suma a su total, y **puede cambiarlo hasta el último momento** en el checkout (10 %, 15 %, 20 %, sin propina u otra, como en el prototipo); al cerrar su cuenta se envía al servidor **sólo como dato** (no como dinero recibido) para llevar registro de cuánta propina genera cada mesero. **El personal ve el consumo, la propina declarada y el total a cobrar** de cada cuenta: el total es el consumo más la propina, nunca menos que el consumo.
9. Sin mesas asignadas a meseros; permisos por defecto de §5; tras 2 h en rojo, escanear exige aprobación.
10. **Recortes a la v1.1, con condición:** que cubrir después esos huecos **no obligue a rehacer** infraestructura ni desarrollo (sección 7).
11. **Horario del restaurante:** dentro del horario, entrada normal; fuera, el escaneo deja una solicitud o se rechaza, según un ajuste del dueño. Por defecto, pedir aprobación; el horario y las 2 h en rojo conviven.
12. **Pantallas:** comensal y personal, teléfono y tablet (hay tablets del restaurante que comparten meseros y capitanes); el dueño, además, computadora. Hay tres paneles (comensal, personal y dueño); el capitán usa las pantallas del mesero con opciones extra y nuevas integraciones.
13. **El prototipo navegable es la referencia de flujo** (sección 13): ante una duda de producto se mira primero el prototipo; si no aparece, se le pregunta a Calvin citando la pantalla.

**Qué entra en la v1 y qué espera a la v1.1** (confirma de un vistazo)

| Tema | v1 | v1.1 (preparado, no construido) |
|---|---|---|
| Ciclo de la mesa y candado; cuenta y pago por comensal; desglose | ✔ | |
| Propina por defecto, calculada en el teléfono | ✔ | |
| Estatus de actividad, recordatorio, 2 h en rojo → aprobación | ✔ | |
| Entrada cerrada y solicitudes; tope de comensales | ✔ | |
| Una mesa a la vez, también entre restaurantes | ✔ | |
| Tiempos de la mesa y de cada fase | ✔ | |
| Horario del restaurante: configurarlo; fuera de horario, solicitud o rechazo | ✔ | «Rechazar todas por esta noche», excepciones por fecha |
| Permisos por rol: tabla fija, comprobada en el servidor | ✔ | Editables por el dueño y delegables al capitán |
| Personal: quitar a un comensal, cerrar su cuenta por él, cancelar antes de la cocina, pasar su cuenta, cuenta flotante | ✔ | Agregar y quitar ítems y cantidades; persona sin teléfono |
| Traspasos entre comensales: pedir por otro, «pásale esto», invitar, «yo invito» | Sólo quedarse con la cuenta que alguien dejó en la mesa (AC-31.14; tarjeta B20, 23 de diciembre) | ✔ |
| Invitar a medida (porcentaje o monto) y dividir a una persona entre varios | | ✔ |
| El dueño opera desde su panel con las mismas acciones del personal | ✔ | |
| Propina declarada: se guarda al cerrar la cuenta y el personal la ve en el total a cobrar y se anota a quien valida | ✔ | Reporte de propinas por mesero |
| Teléfono y tablet para comensal y personal; el panel del dueño, también computadora | ✔ | |

**Preguntas abiertas: ninguna.**

**Lecturas aprobadas por Calvin al fusionar** (no son palabras suyas; son el diseño que la spec propuso para completar sus decisiones, y las aprobó con la spec):
1. **«Lo que hay que cobrar»** es el consumo más la propina declarada (con propina ≥ 0, nunca por debajo del consumo); mientras la cuenta no esté cerrada, el personal ve sólo el consumo (US-37).
2. **La propina se anota al personal que valida el pago**, o al dueño si valida desde su panel; el comensal puede cambiarla hasta que se valide (US-37). *Calvin ya confirmó esta lectura.*
3. **«Cargo validado»** = ítem que la cocina ya procesó; antes de eso el personal puede cancelarlo (§6).
4. **La tabla fija de permisos** de §5, en particular que sólo el capitán y el dueño cierran o abren la entrada de una mesa.
5. **Las costuras** de §7, en especial el **reparto del cargo** como tabla desde la v1.
6. **Invitar y pedir por otro son un solo mecanismo** de traspaso (v1.1, US-32).
7. **Cómo conviven el horario y las 2 h en rojo**: las tres razones (entrada cerrada, rojo, fuera de horario) producen la misma solicitud, y si coinciden se muestra una sola (US-38).
8. **Cambiar de persona en una tablet compartida** es un toque más el PIN y cada acción se anota a quien la hizo (US-39).
9. **Lo que sale a la v1.1** (sección 8) y que ningún reporte de propinas entra en la v1.
10. **Nombres de los estados frente al prototipo** (`mesero.jsx`: `activa`, `alerta`, `pagada` que se muestra «Pagando», `libre`): la spec llama «cuenta cerrada» a lo que el prototipo llama «Cerrar cuenta» y deja «pagada» para después de «Confirmar pago»; el estatus verde, amarillo y rojo por inactividad se **suma** a la `alerta` del prototipo (llamada o demora), no la sustituye.
11. **Sin cobro parcial en la app:** el prototipo muestra un avance de cobro (`paidPct`, «pagos desde el teléfono de cada comensal», `mesero.jsx` ~596); la v1 no cobra, así que validar es un sí o no por cuenta.

**Tamaño de la Fase 3.** De 7 a **17 tareas** (10 nuevas, 2 de ellas pequeñas; la propina declarada y las pantallas se reparten en tareas que ya existían, sin añadir ninguna). Después, la v1.1 son unas 6 tareas más, todas **añadidas** sobre las costuras de la v1 (sección 7), sin rehacer.

---

## 1. Problema

En La Ceiba, un viernes a las 21:00, la mesa 7 tiene seis personas: dos llegan tarde, a las 23:00 siguen de sobremesa sin pedir nada y, al final, tres se levantan sin cerrar nada porque se les apagó el teléfono. Con las reglas de hoy, la mesa se cierra sola en plena sobremesa, el pase de Ana expira antes de que pague, y si alguien filtra la foto del QR, un desconocido ocupa un lugar o abre la mesa a las 3 a.m. Carta es para restaurantes con **al menos un validador**; ese validador debe llevar el ciclo, no los relojes.

## 2. Resultado esperado

- Una mesa vive mientras el personal no la limpie; ningún reloj la corta.
- Cada comensal ve su cuenta (total estimado, no comprobante) con su propina, y la cierra al terminar; el personal ve en qué paso va cada mesa y cuánto lleva sin actividad.
- El siguiente grupo nunca cae en la mesa del anterior; fuera de horario nadie entra sin que el dueño decida.
- Un QR filtrado se contiene con un toque, sin reimprimir.
- Quedan guardadas las horas de cada paso. Señal: M3 de `01_Alcance_v1.md` (mesas atendidas sin que el restaurante tenga que pedirle ayuda a Calvin) y, en T-4.7, mesas cerradas por el personal sin ayuda.

## 3. Glosario llano y ajustes por restaurante

La v1 **no tiene planes ni cobros de Carta**. Los topes que podrían variar por plan son **ajustes por restaurante** con un valor del piloto; los cambia Calvin, no el operador (salvo el horario y, desde el 23 de diciembre de 2026, los tiempos y los sonidos de una mesa sin movimiento, que son del dueño: AC-30.15). Los planes sólo fijarán estos valores.

| Ajuste o término | Qué es, con un ejemplo | Piloto |
|---|---|---|
| **Pase** | Lo que guarda el teléfono para saber quién eres en la mesa. Si pasa 24 h sin abrir la app, deja de valer; la mesa y la cuenta no cambian | 24 h sin usarse |
| **Solicitud** | Cuando la entrada está cerrada (o fuera de horario), escanear no mete a nadie: deja un aviso «Luis quiere entrar a la mesa 7» que el personal aprueba o rechaza | — |
| **Cerrar la entrada** | Interruptor por mesa. Cerrada: quien escanea queda en espera y el personal decide. Los que ya están siguen pidiendo | — |
| **Solicitudes pendientes** | Cuántos «quiero entrar» puede haber a la vez en una mesa; la sexta ve «mesa ocupada» y no deja otro aviso. Además, un tope por restaurante fuera de horario | 5 por mesa, 20 por restaurante |
| **Vigencia de una solicitud** | Una solicitud sin respuesta desaparece sola de la lista a los 10 min; la persona puede escanear de nuevo | 10 min |
| **Máximo de comensales** | Personas por mesa; el diseño llega a 12 (6 en gratuitos cuando existan planes) | 12 |
| **Estatus de actividad** | Color de la mesa según los minutos sin acciones de comensales ni de personal: verde menos de 20, amarillo de 20 a 40, rojo más de 40. El dueño los cambia (AC-30.15) | 20 y 40 min |
| **Revisar** | Minutos sin acciones desde los que el personal tiene un aviso a la vista: «Todo bien» o «Cerrar la cuenta» (AC-30.14) | 80 min |
| **Cerrar primero** | Minutos sin acciones desde los que, al dar la entrada, se ofrece antes cerrar la cuenta (AC-30.9, AC-42.18). Sustituye a la «aprobación tras rojo» | 120 min |
| **Sonido por zona** | Amarillo, rojo, revisar y cerrar primero suenan o no, según el dueño; el verde nunca (AC-30.13) | sólo revisar |
| **Recordatorio** | Aviso al personal tras unos 30 min sin acciones; se marca «todo bien con la mesa» y el conteo reinicia | 30 min |
| **Horario** | Días y horas en que el QR admite comensales, en la zona horaria del restaurante | sin configurar = como hoy |
| **Fuera de horario** | Qué pasa al escanear fuera del horario: «pedir aprobación» (llega una solicitud) o «rechazar siempre» | pedir aprobación |
| **Propina por defecto** | Porcentaje o monto que el comensal fija una vez; vive en su teléfono y se suma a su total. Al cerrar su cuenta se envía como «propina declarada»: un dato, no dinero | ninguna hasta que la fije |
| **Lo que hay que cobrar** | El consumo de la cuenta más la propina declarada; nunca menos que el consumo. Es lo que ve el personal. Cuando existan descuentos o cupones serán lo único que lo baje | — |

## 4. Recorridos

**Comida normal con dos rondas y checkout**

```mermaid
sequenceDiagram
    actor Ana
    actor Beto
    participant Carta as Carta
    actor Marisol as Marisol, mesera
    Ana->>Carta: escanea el QR de la mesa 7
    Carta-->>Ana: mesa abierta
    Beto->>Carta: escanea y entra
    Ana->>Carta: confirma entradas
    Beto->>Carta: confirma entradas
    Carta->>Marisol: comanda 1
    Marisol->>Carta: atiende la comanda
    Ana->>Carta: confirma postres, ronda 2
    Beto->>Carta: confirma postres, ronda 2
    Carta->>Marisol: comanda 2
    Ana->>Carta: cierra mi cuenta
    Beto->>Carta: cierra mi cuenta
    Carta-->>Marisol: cuenta cerrada, entrada candada
    Beto->>Carta: ya pague, aviso informativo
    Marisol->>Carta: valida el pago de Ana y de Beto
    Carta-->>Marisol: mesa pagada
    Marisol->>Carta: mesa limpia
    Carta-->>Marisol: mesa libre para el siguiente grupo
```

**Teléfono apagado** (v1: el personal cierra la cuenta y cancela lo que la cocina no empezó)

```mermaid
sequenceDiagram
    actor Carla
    participant Carta as Carta
    actor Marisol as Marisol, mesera
    Note over Carla: se le apaga el telefono
    Carla->>Carta: pidio una ensalada que la cocina aun no empieza
    Marisol->>Carta: cancela la ensalada
    Marisol->>Carta: cierra la cuenta de Carla
    Note over Carta: queda registrado que lo hizo Marisol
    Marisol->>Carta: valida el pago de Carla
    Carla->>Carta: enciende el telefono y vuelve
    Carta-->>Carla: Marisol cancelo una ensalada y cerro tu cuenta
```

**QR filtrado**

```mermaid
sequenceDiagram
    actor Grupo as Grupo de la mesa 7
    actor Intruso as Desconocido con la foto del QR
    participant Carta as Carta
    actor Ernesto as Ernesto, capitan
    Intruso->>Carta: escanea y entra a la mesa 7
    Ernesto->>Carta: cierra la entrada de la mesa 7
    Note over Carta: el grupo sigue pidiendo con normalidad
    Intruso->>Carta: otro desconocido escanea
    Carta-->>Ernesto: solicitud de Luis, mesa 7
    Ernesto->>Carta: rechaza la solicitud
    Ernesto->>Carta: quita al primer intruso, sin cargos
    Note over Carta: ultimo recurso, el dueno regenera el codigo y reimprime
```

**Fuera de horario**

```mermaid
sequenceDiagram
    actor Luis
    participant Carta as Carta
    actor Lupe as Doña Lupe, dueña
    Note over Carta: La Ceiba cierra a las 23:00
    Luis->>Carta: escanea la mesa 3 a las 02:10
    Carta-->>Luis: estamos cerrados, el menu sigue visible
    Carta-->>Lupe: solicitud de Luis, mesa 3, sin sonido
    Lupe->>Carta: rechaza la solicitud
    Carta-->>Lupe: rechazar tambien las siguientes esta noche, solo v1.1
```

**Estatus de actividad de la mesa (no cierra nada)**

```mermaid
stateDiagram-v2
    [*] --> Verde
    Verde --> Amarillo: 20 min sin acciones
    Amarillo --> Rojo: 40 min sin acciones
    Rojo --> Revisar: 80 min sin acciones, suena
    Revisar --> CerrarPrimero: 120 min sin acciones
    Verde --> Verde: una accion del comensal o del personal
    Amarillo --> Verde: una accion del comensal o del personal
    Rojo --> Verde: una accion del comensal o del personal
    Revisar --> Verde: todo bien, o cualquier accion
    CerrarPrimero --> Verde: todo bien, o cualquier accion
    Amarillo --> Amarillo: recordatorio a los 30 min
```

Desde los 120 minutos, quien vaya a dar la entrada ve primero «Cerrar la cuenta» (AC-30.9, AC-42.18). Escanear nunca deja solicitudes (Spec 004).

## 5. Quién puede qué

El dueño puede todo. El capitán y el mesero, lo que indica esta tabla, **fija en la v1 salvo una celda** (el capitán y «Liberar una mesa con cargos sin pagar»: AC-36.8, decisión C10 de Calvin) y comprobada en un solo punto del servidor contra una tabla de valores por rol; en la v1.1 el dueño podrá editarla y delegar en el capitán el cambiar los permisos de los meseros (sección 8). «Opciones extra» del capitán dentro de las mismas pantallas: no hay pantallas propias del capitán.

```mermaid
flowchart TD
    D[Dueño: todo, desde el panel] -->|otorga permisos, v1.1| C[Capitán: lo que el dueño permita]
    D -->|otorga permisos, v1.1| M[Mesero: lo que el dueño permita]
    D -.->|v1.1: puede delegar el cambio de permisos de meseros| C
```

| Permiso | Mesero | Capitán | Dueño |
|---|---|---|---|
| Cerrar la cuenta de un comensal por él (el comensal, la suya) | sí | sí | sí |
| Cerrar la cuenta de toda la mesa (atajo opcional) | sí | sí | sí |
| Validar pagos y la mesa pagada (la propina declarada se anota a quien valida) | sí | sí | sí |
| Mesa limpia | sí | sí | sí |
| Reabrir antes de «pagada» | sí | sí | sí |
| Cancelar pedidos o ítems que la cocina no ha empezado | sí | sí | sí |
| Pasar una cuenta a otra persona | sí | sí | sí |
| Quitar a un comensal sin cargos | sí | sí | sí |
| Aprobar o rechazar solicitudes de entrada | sí | sí | sí |
| Cerrar o abrir la entrada de una mesa | no | sí | sí |
| Liberar una mesa con cargos sin pagar | no | no; sí, si el dueño lo enciende en su panel (AC-36.8) | sí |
| Regenerar el código del QR (T-1.5) | no | no | sí, en el panel |
| Marcar un platillo agotado (ya existe) | sí | sí | sí |
| Ver el resumen del turno (opción del capitán, ADR-013 punto 3; propuesta de T-3.13, **aceptada por Calvin el 7 de diciembre de 2026**) | no | sí | sí |
| *(v1.1)* Agregar y quitar ítems y cantidades; persona sin teléfono | sí | sí | sí |
| *(v1.1)* Cambiar los permisos de los meseros | no | no (delegable) | sí |

**Propuesta de T-3.13, aceptada por Calvin el 7 de diciembre de 2026:** «perdió su lugar» (cuenta flotante, AC-31.8) usa el permiso de «Quitar a un comensal sin cargos»; no cambia el comportamiento (los tres roles tienen «sí»). «Avisar ya pagué» es sólo del comensal; el personal valida aunque no haya aviso. **El precio nunca se edita** (regla dura 4): descuentos y cortesías no están en la v1. Los valores de arriba son los aceptados por Calvin; el restaurante recién creado funciona sin configurar nada.

**Quién es «el dueño» (decisión de Calvin del 7 de diciembre de 2026):** la persona que dio de alta el restaurante, la máxima autoridad; en el sistema, el operador `propietario`. En la v1 sólo él tiene los poderes de la columna «Dueño» (entre ellos, liberar una mesa con cargos sin pagar). Los roles `gerente` y `carta_ops` existen en la base, pero ningún flujo de la v1 los crea y no tienen esos poderes. Cada restaurante organiza a su gente a su modo (un gerente o un capitán que lidera a los meseros); los roles nuevos y qué atributos heredan los decidirá el propietario, con la edición de permisos de la v1.1.

## 6. Historias y criterios de la v1

Definiciones:
- **Cuenta** de un comensal: lo que pidió y confirmó, con precio congelado al confirmar. Es un **total estimado**, no comprobante ni factura.
- **Cargo validado:** ítem que la cocina ya procesó (de una comanda que el personal atendió). Antes de eso el personal puede cancelarlo (queda cancelado con quién y cuándo; nada se pierde, regla dura 8).
- **Personal:** mesero, capitán o dueño, sujeto a sus permisos.
- **Cuenta flotante:** la de alguien que perdió su lugar; sigue contando hasta que el personal la pasa.

### US-29 — Ciclo de la mesa y candado

> Como mesero, quiero llevar la mesa desde que se abre hasta que queda limpia y que el siguiente grupo no caiga en el anterior, para no depender de relojes ni de recordar quién pagó.

- **AC-29.1** — CUANDO se escanea el QR de una mesa libre, EL sistema DEBERÁ abrirla y guardar la hora del primer escaneo. *Enmienda del 18 de diciembre de 2026 (decisiones A11 a A13 de Calvin; [Spec 004](../004-la-llave-de-la-mesa/spec.md), ADR-021):* la mesa la abre **la primera persona que se une** (con la llave, o con «Unirme» en la ventana de la variante cómoda), y se guarda esa hora; escanear sólo enseña el menú (AC-42.1, AC-42.7).
- **AC-29.2** — MIENTRAS la mesa esté abierta, EL sistema DEBERÁ permitir a cada comensal pedir en rondas sucesivas, y cada confirmación del grupo DEBERÁ generar su propia comanda.
- **AC-29.3** — CUANDO un comensal cierre su cuenta, EL sistema DEBERÁ impedirle agregar o confirmar más ítems; SI tiene ítems sin confirmar, ENTONCES DEBERÁ pedirle confirmarlos o descartarlos antes.
- **AC-29.4** — CUANDO todos los comensales activos hayan cerrado su cuenta (ellos o el personal por ellos), EL sistema DEBERÁ pasar la mesa a «cuenta cerrada» y guardar la hora; el personal DEBERÁ poder cerrar de una vez todas las cuentas como atajo.
- **AC-29.5** — MIENTRAS la mesa esté en «cuenta cerrada» o posterior, EL sistema DEBERÁ rechazar a quien no es miembro con un mensaje que le pida hablar con el mesero, sin solicitud y sin ocupar lugar; los miembros conservan su acceso para ver su cuenta. *Enmienda del 13 de diciembre de 2026 (decisión de Calvin):* con la mesa «pagada», el mensaje y el aviso al personal son los de AC-29.13. *Enmienda del 18 de diciembre de 2026 (decisiones A11 a A13 de Calvin; [Spec 004](../004-la-llave-de-la-mesa/spec.md), ADR-021):* el rechazo sale a quien intenta **unirse** con una llave; a quien sólo escanea se le enseña la misma pantalla que en cualquier otra mesa (AC-42.3).
- **AC-29.6** — MIENTRAS la cuenta de un comensal esté cerrada, EL sistema DEBERÁ mostrarle el desglose: ítems, subtotal, propina (US-37) y total.
- **AC-29.7** — CUANDO un comensal avise «ya pagué», EL sistema DEBERÁ mostrárselo al personal como aviso, sin considerar pagada la cuenta hasta que el personal la valide (que podrá validar sin aviso).
- **AC-29.8** — CUANDO el personal valide el pago de una cuenta (efectivo o transferencia, hechos fuera de la app), EL sistema DEBERÁ marcarla «pagada» con hora y quién la validó; cuando todas lo estén, la mesa DEBERÁ pasar a «pagada».
- **AC-29.9** — CUANDO el personal marque «mesa limpia» sobre una mesa pagada, EL sistema DEBERÁ terminar la sesión y liberar a la vez la sesión de cada comensal y la mesa del restaurante, guardar hora y autor y dejar la mesa libre para un grupo que no verá nada del anterior.
- **AC-29.10** — SI hay comandas no terminales (abierta o atendida) o cuentas sin pagar o flotantes, ENTONCES EL sistema DEBERÁ impedir «mesa limpia» (regla dura 8).
- **AC-29.11** — CUANDO el personal reabra una cuenta o la mesa antes de «pagada», EL sistema DEBERÁ volver a «abierta», levantar el candado y conservar el historial; después de «pagada» NO DEBERÁ permitir reabrir.
- **AC-29.12** — CUANDO alguien con permiso libere una mesa con cargos sin pagar, EL sistema DEBERÁ cerrar la sesión y registrarla «liberada sin pago verificado»; una mesa sin cargos DEBERÁ poder liberarla cualquier mesero.
- **AC-29.13** — MIENTRAS la mesa esté «pagada» y nadie haya marcado «mesa limpia», CUANDO alguien que no es miembro escanee su QR, EL sistema DEBERÁ avisar al personal que alguien quiere sentarse en esa mesa y decirle a esa persona que ya le avisaron a su mesero y que entrará en cuanto la mesa esté lista, sin abrir una sesión nueva, sin solicitud y sin ocupar lugar. *Enmienda del 13 de diciembre de 2026 (decisión de Calvin):* antes veía el mensaje de AC-29.5 y el personal no se enteraba de que la mesa seguía sin marcarse limpia.
- **AC-29.14** — CUANDO el personal marque «mesa limpia» con alguien esperando por AC-29.13, EL sistema DEBERÁ dejarlo entrar sin volver a escanear, con las reglas de un escaneo normal (horario, US-38; máximo de comensales, AC-33.7): el primero en entrar abre la mesa (AC-29.1). Con la pantalla oculta, entra al volver a verla. *Enmienda del 13 de diciembre de 2026 (decisión de Calvin).*
- **AC-29.15** — EL sistema DEBERÁ mantener un solo aviso de AC-29.13 por mesa mientras nadie lo atienda, aunque escaneen varias personas o la misma varias veces; el aviso DEBERÁ desaparecer al marcarse la mesa limpia, y la espera de cada teléfono DEBERÁ terminar a los 10 minutos sin «mesa limpia» con un mensaje que le pida hablar con el mesero (el mismo plazo de una solicitud, AC-33.4). *Enmienda del 13 de diciembre de 2026 (decisión de Calvin).*
- **AC-29.13 a AC-29.15** — *Enmienda del 18 de diciembre de 2026 (decisiones A11 a A13 de Calvin; [Spec 004](../004-la-llave-de-la-mesa/spec.md), ADR-021; tarjeta A14):* escanear una mesa pagada ya no avisa a nadie ni deja a nadie esperando: el mesero se entera al ir a dar la entrada, cuando se le ofrece primero «Mesa limpia» (AC-42.18), y estos tres criterios los retiró T-4.26 (19 de diciembre de 2026).
- **AC-29.16** — CUANDO el personal valide el pago de una cuenta y el total que vio en su pantalla no coincida con el total vigente, EL sistema NO DEBERÁ validarla y DEBERÁ enseñarle el total nuevo antes de que vuelva a confirmar. *Añadido el 22 de diciembre de 2026 (decisión B5 de Calvin, 17 de diciembre).*
- **AC-29.17** — CUANDO el dueño o un gerente cierre o valide la cuenta de un comensal, o cancele uno de sus platillos, desde su panel, EL sistema DEBERÁ decirle al comensal que lo hizo «el encargado», nunca el nombre de su cuenta; si lo hizo alguien del personal, su nombre como hoy. *Añadido el 22 de diciembre de 2026 (decisión B3 de Calvin, 17 de diciembre).*
- **AC-29.18** — CUANDO el dueño abra el inicio de su panel, EL sistema DEBERÁ enseñarle las mesas que se liberaron con consumo sin cobrar en los últimos 30 días: cuál, día y hora, quién la liberó y cuánto quedó sin cobrar; también las que liberó él. SI no hubo ninguna, NO DEBERÁ enseñar nada. Sólo lo ve el dueño. *Añadido el 23 de diciembre de 2026 (decisión C11 de Calvin).*
- **AC-29.19** — CUANDO el personal cierre la cuenta de un comensal, sola o con toda la mesa, EL sistema DEBERÁ llevar su teléfono a la pantalla de su cuenta, en el momento o la próxima vez que abra la app, y decirle que ya no se puede pedir; NO DEBERÁ volver a abrirla sola si él la cierra, ni abrirla si su pago ya está validado. *Añadido el 23 de diciembre de 2026 (decisiones A4 y A21 de Calvin); lo del pago validado lo precisa la revisión de T-4.57: ya no hay nada que hacer en esa pantalla.*

**Escenarios**
- **AC-29.1** · Dado La Ceiba, mesa 7 libre · Cuando Ana escanea a las 20:58 · Entonces el personal ve la mesa 7 «abierta» con un comensal.
- **AC-29.2** · Dado entradas a las 21:05 y postres a las 22:30 · Entonces llegan dos comandas de la mesa 7.
- **AC-29.3** · Dado Carla con un flan sin confirmar · Cuando toca «cerrar mi cuenta» · Entonces debe confirmar o descartar el flan; después ve su total y no agrega nada.
- **AC-29.4** · Dado que Ana y Beto cierran y Marisol cierra la de Carla (teléfono apagado) · Entonces la mesa pasa a «cuenta cerrada».
- **AC-29.5** · Dado la mesa 7 en «cuenta cerrada» · Cuando Dani escanea · Entonces ve «esta mesa está cerrando su cuenta, habla con tu mesero» y no queda solicitud.
- **AC-29.6** · Dado Beto con $480 · Cuando cierra su cuenta · Entonces ve sus ítems, la propina que tiene fijada y el total.
- **AC-29.7** · Dado Beto con $480 por pagar · Cuando toca «ya pagué» · Entonces Marisol ve el aviso, pero la cuenta sigue «por pagar».
- **AC-29.8** · Dado Beto que pagó en efectivo · Cuando Marisol valida · Entonces su cuenta queda «pagada» con «validó Marisol»; al validar a la última, la mesa pasa a «pagada».
- **AC-29.9** · Dado la mesa 7 pagada y recogida · Cuando Marisol toca «mesa limpia» · Entonces Ana y Beto quedan libres para otra mesa y el grupo de las 23:40 ve un menú vacío.
- **AC-29.10** · Dado una comanda de café sin servir · Cuando Marisol intenta «mesa limpia» · Entonces el sistema se lo impide y le dice cuál falta.
- **AC-29.11** · Dado la mesa en «cuenta cerrada» y Carla que pide otro café · Cuando Marisol reabre su cuenta · Entonces la mesa vuelve a «abierta»; con la mesa «pagada», el botón no existe.
- **AC-29.12** · Dado Beto que se fue sin pagar $480 · Cuando Doña Lupe libera la mesa · Entonces queda «liberada sin pago verificado»; si Ernesto (capitán) lo intenta, se le niega, salvo que Doña Lupe lo haya permitido (AC-36.8).
- **AC-29.13** · Dado la mesa 7 pagada a las 23:30 y Marisol que olvidó marcarla limpia · Cuando Dani escanea · Entonces Marisol ve «Mesa 7: alguien quiere sentarse. Márcala limpia» y Dani ve «Ya le avisamos a tu mesero; en cuanto la mesa esté lista, entras»; no hay sesión nueva ni solicitud.
- **AC-29.14** · Dado Dani esperando · Cuando Marisol marca la mesa 7 limpia · Entonces el teléfono de Dani entra solo a una mesa sin nada del grupo anterior, con Dani como su primer comensal.
- **AC-29.15** · Dado Dani y Eva que escanean tres veces entre las dos · Entonces Marisol ve un solo aviso de la mesa 7; si a los 10 min nadie la marcó limpia, sus teléfonos dicen «habla con tu mesero».
- **AC-29.16** · Dado Beto con $480 y propina de $48 en la pantalla de Marisol ($528) · Cuando Beto sube su propina a $72 y, antes de que la pantalla se entere, Marisol toca «Sí, cobré $528» · Entonces la cuenta sigue «por pagar» y Marisol ve que ahora son $552.
- **AC-29.17** · Dado que Doña Lupe valida el pago de Beto desde su panel, con el nombre completo de su cuenta de Google · Entonces el teléfono de Beto dice «El encargado validó tu pago»; si lo valida Marisol, dice «Marisol validó tu pago».
- **AC-29.18** · Dado que Ernesto, capitán con el permiso de AC-36.8, liberó el sábado a las 22:10 la mesa 5 con $480 sin cobrar · Cuando Doña Lupe abre su panel el domingo · Entonces lee «Mesa 5 · sábado, 22:10 · Ernesto · $480.00»; un gerente con acceso al mismo restaurante no lo ve.
- **AC-29.19** · Dado a Beto mirando los postres y a Ana con su teléfono bloqueado · Cuando Marisol cierra la cuenta de la mesa 4 · Entonces a Beto se le abre su cuenta con «Marisol cerró tu cuenta», y a Ana, cuando desbloquea su teléfono.

### US-30 — El pase del comensal y el estatus de la mesa

> Como comensal, quiero que mi lugar siga siendo mío aunque mi teléfono se bloquee y la comida dure horas; como mesero, quiero ver qué mesas llevan rato sin que nadie haga nada, para ir a verificar.

- **AC-30.1** — MIENTRAS la mesa de un comensal siga abierta, EL sistema DEBERÁ conservar su identidad y su cuenta sin una vigencia fija en horas; la sesión de la mesa NO DEBERÁ caducar.
- **AC-30.2** — EL sistema NO DEBERÁ cerrar una mesa ni cambiar su contenido por falta de actividad: sólo el personal lo hace.
- **AC-30.3** — CUANDO el teléfono de un comensal esté bloqueado o la app cerrada, EL sistema NO DEBERÁ tratarlo como salida.
- **AC-30.4** — CUANDO la mesa quede limpia, EL sistema DEBERÁ dejar sin efecto los pases de esa sesión.
- **AC-30.5** — SI un pase pasa 24 h sin usarse mientras la mesa sigue abierta, ENTONCES EL sistema DEBERÁ hacerlo caducar (no la mesa ni la cuenta); quien vuelve entra como persona nueva y su cuenta anterior queda flotante si tiene consumo (platillos ya enviados a la cocina); si no tiene, sale de la mesa. *Enmienda del 7 de diciembre de 2026 (decisión de Calvin):* una cuenta vacía flotante obligaba al personal a pasar una cuenta de $0 para poder limpiar la mesa. La cuenta anterior sólo se suelta cuando la persona **entra directo**; si su entrada termina en solicitud (AC-30.9, entrada cerrada, fuera de horario), no se toca y el personal decide (decisión de Calvin del 7 de diciembre). *Enmienda del 18 de diciembre de 2026 (decisiones A11 a A13 de Calvin; [Spec 004](../004-la-llave-de-la-mesa/spec.md), ADR-021):* «entra directo» es **unirse** (con la llave, o con «Unirme» en la ventana de la variante cómoda); ver el menú no suelta nada.
- **AC-30.6** — MIENTRAS una mesa esté abierta, EL sistema DEBERÁ mostrar al personal su estatus por minutos sin acciones de comensales ni de personal: verde (menos de 20), amarillo (20 a 40) y rojo (más de 40), con umbrales configurables por restaurante. *Enmienda del 23 de diciembre de 2026 (decisiones A4 y A21 de Calvin):* los tiempos son cuatro, contados siempre desde la última acción: amarillo (20), rojo (40), revisar (80) y cerrar primero (120). El dueño los cambia en sus ajustes (AC-30.15).
- **AC-30.7** — CUANDO una mesa lleve unos 30 min sin acciones, EL sistema DEBERÁ mostrar un recordatorio al personal; CUANDO el personal lo marque «todo bien con la mesa», EL sistema DEBERÁ contarlo como una acción y reiniciar el conteo. *Enmienda del 22 de diciembre de 2026 (decisión C9 de Calvin, 18 de diciembre):* el recordatorio y su botón viven en el detalle de la mesa; la tarjeta de la lista sólo dice los minutos sin acciones, sin preguntar «¿todo bien?».
- **AC-30.8** — EL sistema NO DEBERÁ hacer nada con los relojes más que mostrar el estatus y el recordatorio y lo que dice AC-30.9. *Enmienda del 23 de diciembre de 2026 (decisiones A4 y A21 de Calvin):* y los avisos de AC-30.13 y AC-30.14. Ningún reloj cierra una mesa ni toca una cuenta.
- **AC-30.9** — SI una mesa lleva 2 horas en rojo (ajuste por restaurante), ENTONCES EL sistema DEBERÁ exigir solicitud (AC-33.2) a quien escanee y no sea miembro; NO DEBERÁ cerrar la mesa ni tocar sus cuentas. *Enmienda del 18 de diciembre de 2026 (decisiones A11 a A13 de Calvin; [Spec 004](../004-la-llave-de-la-mesa/spec.md), ADR-021):* una mesa 2 h en rojo pide la llave (en la variante cómoda ya está fuera de su ventana) y, cuando el personal va a dar la entrada, se le ofrece primero «Liberar» (AC-42.18). Por la tarjeta A14 ya no se crea solicitud; lo que quedaba lo retiró T-4.26. *Enmienda del 23 de diciembre de 2026 (decisiones A4 y A21 de Calvin):* el plazo son 120 minutos desde la última acción (antes, 160: 40 más 2 h), y lo primero que se ofrece es «Cerrar la cuenta»; con una cuenta que quedó en la mesa (AC-31.8), ir a esa cuenta, porque hasta resolverla no se puede cerrar; y «Liberar» sólo si nadie ha consumido nada.
- **AC-30.10** — MIENTRAS una mesa tenga gente, EL sistema DEBERÁ decirle al personal en qué fase va con uno solo de estos nombres: «Ocupada» (nadie pide todavía), «Ordenando» (alguien tiene platillos sin confirmar o ya está listo en una ronda que no ha salido), «Comanda lista», «En cocina», «Atendida», «Pagando» (todas las cuentas cerradas) o «Por limpiar» (todos los pagos validados); sin gente, «Libre». Son sólo los nombres que se leen: el ciclo de la mesa no cambia. *Añadido el 22 de diciembre de 2026 (decisión C3 de Calvin, 17 y 18 de diciembre).*
- **AC-30.11** — MIENTRAS una mesa esté en cocina, de sobremesa, pagando o por limpiar, EL sistema DEBERÁ mostrarle al personal los minutos que lleva así, contados desde que salió la ronda, desde que se sirvió la última comanda, desde que quedaron cerradas todas las cuentas y desde que se validó el último pago; SI vuelven a pedir, ENTONCES la sobremesa DEBERÁ empezar de cero al servirse lo nuevo. Los comensales NO DEBERÁN ver estos relojes, y ningún reloj cambia nada (AC-30.8). *Añadido el 22 de diciembre de 2026 (decisión B1 de Calvin, 17 y 18 de diciembre).*
- **AC-30.12** — MIENTRAS la mesa esté ordenando, EL sistema DEBERÁ mostrarle al personal cuántos comensales van listos («3 de 4 listos»); en las demás fases NO DEBERÁ mostrar ese conteo ni otro de cuentas o pagos. *Añadido el 22 de diciembre de 2026 (decisión B1 de Calvin, 17 y 18 de diciembre).*
- **AC-30.13** — CUANDO una mesa con gente llegue a los minutos de una zona (amarillo, rojo, revisar o cerrar primero) y esa zona tenga el sonido encendido, EL sistema DEBERÁ sonar una sola vez en cada aparato del personal que tenga la app abierta; una acción en la mesa reinicia la cuenta. El verde nunca suena, y de fábrica sólo suena revisar. *Añadido el 23 de diciembre de 2026 (decisiones A4 y A21 de Calvin).*
- **AC-30.14** — MIENTRAS una mesa con gente lleve los minutos de revisar o más sin acciones, EL sistema DEBERÁ tener a la vista del personal un aviso con los minutos que lleva y dos salidas, «Todo bien» y «Cerrar la cuenta», y nunca «Liberar»; con la cuenta ya cerrada DEBERÁ llevar a validar el pago, y con la mesa pagada, a marcarla limpia. SI nadie ha consumido nada, ENTONCES DEBERÁ ofrecer sólo «Todo bien»; SI hay una cuenta que quedó en la mesa (AC-31.8), ENTONCES DEBERÁ llevar a esa cuenta en lugar de ofrecer «Cerrar la cuenta». *Añadido el 23 de diciembre de 2026 (decisiones A4 y A21 de Calvin).*
- **AC-30.15** — CUANDO el dueño cambie en sus ajustes los minutos o el sonido de las zonas, EL sistema DEBERÁ aceptar los minutos sólo si van de menor a mayor (amarillo, rojo, revisar, cerrar primero) y DEBERÁ aplicarlos en los aparatos del personal sin que nadie recargue. *Añadido el 23 de diciembre de 2026 (decisiones A4 y A21 de Calvin).*
- **AC-30.16** — CUANDO el personal toque «Cerrar la cuenta» en una mesa, EL sistema DEBERÁ preguntarle si está seguro y decirle que la mesa ya no podrá pedir más, y NO DEBERÁ cerrar nada hasta que confirme. *Añadido el 23 de diciembre de 2026 (decisiones A4 y A21 de Calvin).*

**Escenarios**
- **AC-30.1** · Dado Ana que entró a las 21:00 · Cuando vuelve a las 00:45 · Entonces es la misma Ana con su cuenta intacta.
- **AC-30.2** · Dado la mesa 7 sin pedidos desde las 22:30 · Cuando son las 02:00 · Entonces sigue abierta, en rojo, con todo en su lugar.
- **AC-30.3** · Dado el teléfono de Beto bloqueado desde las 22:00 · Cuando Marisol abre la mesa 7 · Entonces Beto sigue en la lista con su cuenta.
- **AC-30.4** · Dado la mesa 7 limpia a las 23:50 · Cuando Ana abre su QR con su teléfono viejo · Entonces entra como comensal nuevo en una sesión nueva.
- **AC-30.5** · Dado un pase sin usar 25 h en una mesa que sigue abierta · Cuando su dueño escanea · Entonces entra como «Comensal 3» y el personal ve la cuenta anterior flotante.
- **AC-30.6** · Dado la última acción a las 21:00 · Cuando son las 21:25 · Entonces la mesa 7 aparece en amarillo; a las 21:45, en rojo.
- **AC-30.7** · Dado 30 min sin acciones · Cuando Marisol toca «todo bien» · Entonces vuelve a verde y el recordatorio reaparece 30 min después si nadie hace nada.
- **AC-30.8** · Dado la mesa 7 en rojo toda la noche · Entonces sigue igual de abierta; ningún reloj la cierra.
- **AC-30.9** · Dado que el mesero olvidó limpiar la mesa 7 a las 23:50 · Cuando a las 14:00 dos clientes escanean · Entonces no entran a la sesión de ayer: dejan una solicitud para Marisol.
- **AC-30.10** · Dado la mesa 7 con cuatro comensales y la cena servida · Cuando los cuatro cierran su cuenta · Entonces Marisol lee «Pagando»; al validar el último pago, «Por limpiar»; al marcarla limpia, «Libre».
- **AC-30.11** · Dado la cena servida a las 21:40 · Cuando son las 22:05 · Entonces Marisol lee «Sobremesa · 25 min»; si piden postre y se sirve a las 22:30, a las 22:35 lee «Sobremesa · 5 min».
- **AC-30.12** · Dado cuatro comensales y tres listos · Entonces Marisol lee «Ordenando · 3 de 4 listos»; con la ronda en cocina ya no hay conteo.
- **AC-30.13** · Dado la mesa 4 con la última acción a las 21:00 y los sonidos de fábrica · Entonces a las 21:20 y a las 21:40 cambia de color sin sonar; a las 22:20 suena una vez en el teléfono de Marisol y otra en la tablet; si a las 22:25 alguien pide un café, a las 23:45 vuelve a sonar.
- **AC-30.14** · Dado la mesa 4 a las 22:20 con $640 por cobrar · Cuando Marisol la abre · Entonces lee «80 min sin moverse» con «Todo bien» y «Cerrar la cuenta»; toca «Todo bien» y el aviso se quita en todos los aparatos.
- **AC-30.15** · Dado que Doña Lupe pone revisar en 60 y enciende el sonido del rojo · Entonces la mesa 4 suena a los 40 y a los 60; si intenta poner revisar en 30 con el rojo en 40, sus ajustes le dicen que revisar va después del rojo y no guardan nada.
- **AC-30.16** · Dado la mesa 4 con tres comensales · Cuando Marisol toca «Cerrar la cuenta» · Entonces lee «¿Seguro? La mesa 4 ya no podrá pedir más»; si toca «Ahora no», todo sigue igual.

### US-31 — El personal corrige la mesa (v1)

> Como mesero, quiero quitar a un desconocido, cerrar la cuenta de quien se quedó sin teléfono, cancelar lo que la cocina aún no empieza y pasar una cuenta a la persona correcta, para que el cobro cuadre sin perder el historial.

- **AC-31.1** — CUANDO el personal quite a un comensal sin ítems confirmados, EL sistema DEBERÁ retirarlo de la mesa (pierde el acceso), descartar sus ítems sin confirmar, conservar el registro de que estuvo (regla dura 9) y recalcular el progreso «n de m listos» sin él. *Enmienda del 18 de diciembre de 2026 (decisiones A11 a A13 de Calvin; [Spec 004](../004-la-llave-de-la-mesa/spec.md), ADR-021):* también lo retiran **dos comensales** de la mesa («No lo conozco» y la confirmación de otro, AC-42.16 y AC-42.17), con las mismas reglas; uno solo, nunca. El anfitrión no tiene poderes de más (sustituye lo que A5 y A9 decían del anfitrión).
- **AC-31.2** — SI un comensal tiene ítems confirmados que la cocina ya procesó (cargos validados), ENTONCES EL sistema NO DEBERÁ permitir quitarlo y DEBERÁ ofrecer pasar su cuenta o marcar que perdió su lugar; si aún no los procesa la cocina, DEBERÁ ofrecer cancelarlos primero (AC-31.5). *Enmienda del 22 de diciembre de 2026 (decisión B6 de Calvin):* en la pantalla se llama «Dejar su cuenta en la mesa», y la cuenta que queda, «cuenta en la mesa»; sólo cambia el nombre.
- **AC-31.3** — CUANDO el personal cierre la cuenta de un comensal por él, EL sistema DEBERÁ registrar que lo hizo el personal, quién y cuándo, y mostrárselo al comensal cuando vuelva.
- **AC-31.5** — CUANDO el personal cancele un pedido o un ítem cuya comanda la cocina aún no ha empezado, EL sistema DEBERÁ conservarlo como «cancelado por el personal» con quién y cuándo (no desaparece); después de que la cocina empezó, NO DEBERÁ permitir cancelarlo.
- **AC-31.7** — CUANDO el personal pase la cuenta de un comensal a otro, EL sistema DEBERÁ mover todos sus cargos al destino sin pedirle aceptación, avisar al destino, retirar al origen y registrar quién, cuándo, de quién y a quién.
- **AC-31.8** — CUANDO el personal marque a un comensal como «perdió su lugar», EL sistema DEBERÁ dejar su cuenta flotante y NO DEBERÁ permitir «cuenta cerrada» ni «mesa limpia» mientras haya cuentas flotantes. *Enmienda del 22 de diciembre de 2026 (decisión B6 de Calvin):* en la pantalla se llama «Dejar su cuenta en la mesa», y la cuenta que queda, «cuenta en la mesa»; sólo cambia el nombre. *Enmienda del 23 de diciembre de 2026 (tarjeta B20 de Calvin):* tampoco deja que un comensal cierre la suya, y cualquiera de la mesa puede quedarse con la cuenta (AC-31.13 a AC-31.17).
- **AC-31.9** — SI dos comensales tienen el mismo alias, ENTONCES EL sistema DEBERÁ distinguirlos con su color y un número.
- **AC-31.10** — EL sistema DEBERÁ rechazar con 404 toda corrección sobre una mesa de otro restaurante (regla dura 6), y exigir en el servidor el permiso correspondiente (§5).
- **AC-31.13** — MIENTRAS haya una cuenta en la mesa (AC-31.8 y AC-30.5), EL sistema NO DEBERÁ dejar que un comensal cierre la suya, y DEBERÁ decirle a toda la mesa de quién es, cuánto suma y las dos salidas: que alguien la pague o hablar con el mesero. Las cuentas que ya estaban cerradas siguen cerradas. *Precisión del 23 de diciembre de 2026 (T-4.52):* una cuenta en $0 no queda en la mesa: sale sola y no detiene a nadie, también si llega a $0 porque el personal canceló lo último que debía.
- **AC-31.14** — CUANDO un comensal de la mesa cuyo pago no se ha validado confirme «Yo pago la de Ana» después de ver sus platillos y su total, EL sistema DEBERÁ pasar todos esos cargos a su cuenta sin cambiar precios ni lo que ve la cocina, retirar la cuenta que quedó y registrar quién y cuándo. SI el total cambió mientras lo veía, ENTONCES NO DEBERÁ pasar nada y DEBERÁ enseñarle el nuevo (como AC-29.16).
- **AC-31.15** — SI dos comensales la toman a la vez, ENTONCES EL sistema DEBERÁ dársela sólo al primero y decirle al otro quién la paga, sin sumarle nada.
- **AC-31.16** — CUANDO quien la tome ya haya cerrado su cuenta, EL sistema DEBERÁ dejarla cerrada con el total nuevo. La propina de la cuenta que quedó no se hereda: quien la toma conserva la que declaró y la puede cambiar hasta que el personal valide su pago (AC-37.8).
- **AC-31.17** — MIENTRAS haya una cuenta en la mesa, EL sistema DEBERÁ conservar las salidas del personal: pasarla a alguien (AC-31.7), cerrar la cuenta de un comensal por él (AC-31.3) y, con permiso, liberar la mesa con cargos (AC-29.12).
- **AC-31.13 a AC-31.17** — *Añadidos el 23 de diciembre de 2026 (decisión B15 de Calvin, 18 de diciembre, con las reglas que aprobó en la tarjeta B20).* Adelantan a la v1 un solo caso de «yo invito» (US-32): quedarse completa con la cuenta de quien ya no está, sin oferta ni aceptación. Invitar a alguien presente, «pásale esto» y los montos a medida siguen en la v1.1.

**Escenarios**
- **AC-31.1** · Dado «Comensal 5», que nadie reconoce, sin ítems, con la mesa en «2 de 3 listos» · Cuando Marisol lo quita · Entonces la mesa muestra «2 de 2», él ve «te quitaron de la mesa» y queda su registro.
- **AC-31.2** · Dado un «Comensal 5» con una hamburguesa que la cocina aún no empieza · Cuando Marisol intenta quitarlo · Entonces se le ofrece cancelarla y luego quitarlo; si la cocina ya la hizo, se le ofrece pasar la cuenta.
- **AC-31.3** · Dado el teléfono de Carla apagado · Cuando Marisol cierra su cuenta · Entonces Carla, al volver, ve «Marisol cerró tu cuenta».
- **AC-31.5** · Dado una ensalada en una comanda sin empezar · Cuando Marisol la cancela · Entonces la cuenta baja y el historial conserva «cancelada por Marisol»; con la comanda ya atendida, el botón no existe.
- **AC-31.7** · Dado Beto que cambió de teléfono y quedó como «Comensal 6» con su cuenta vieja en «Comensal 2» · Cuando Marisol pasa la cuenta de 2 a 6 · Entonces los cargos están en «Comensal 6», «Comensal 2» queda retirado y «Comensal 6» recibe el aviso.
- **AC-31.8** · Dado Dani que se fue dejando una cerveza servida · Cuando Marisol lo marca «perdió su lugar» · Entonces la mesa no puede cerrarse hasta pasar su cuenta.
- **AC-31.9** · Dado dos «Ana» · Cuando el personal abre la mesa · Entonces los ve como «Ana ●1» y «Ana ●2».
- **AC-31.10** · Dado Marisol de La Ceiba · Cuando corrige una mesa de otro restaurante · Entonces recibe 404.
- **AC-31.13** · Dado Ana, que se fue con $130 servidos y Marisol dejó su cuenta en la mesa · Cuando Beto toca «Cerrar mi cuenta» · Entonces ve «La cuenta de Ana quedó en la mesa: $130. Alguien tiene que pagarla para que cierren las demás», con «Yo pago la de Ana» y «Llamar al mesero».
- **AC-31.14** · Dado Beto con $480 · Cuando ve las dos cervezas de Ana y confirma «Yo pago la de Ana ($130)» · Entonces su cuenta es de $610, Ana queda retirada y todos ya pueden cerrar.
- **AC-31.15** · Dado Beto y Carla que confirman en el mismo segundo · Entonces la cuenta queda en la de Beto y Carla ve «Beto ya paga la de Ana».
- **AC-31.16** · Dado que todos habían cerrado y Carla, con $200 y $20 de propina, toma la de Ana · Entonces su cuenta sigue cerrada: consumo $330, propina $20, total $350; puede cambiar la propina antes de que Marisol valide.
- **AC-31.17** · Dado que nadie toma la cuenta de Ana y Beto tiene prisa · Cuando Beto le paga a Marisol · Entonces Marisol cierra y valida la de Beto, y la de Ana sigue en la mesa.

### US-33 — La entrada de la mesa

> Como capitán o dueño, quiero cortar con un toque que la mesa se llene de desconocidos sin cambiar el QR impreso, para que un QR filtrado no se convierta en un problema de servicio.

Un QR impreso no puede guardar un secreto que rote: quien tiene la foto sigue entrando. Lo que sí corta el ataque sin reimprimir es cerrar la entrada y que cada ingreso lo apruebe el personal. Regenerar el código (T-1.5, ya existe) es el último recurso, sólo del dueño. Tres razones hacen que un escaneo deje solicitud en lugar de entrar: la entrada cerrada, las 2 h en rojo (AC-30.9) y el horario (US-38); el mecanismo es el mismo.

*Enmienda del 18 de diciembre de 2026 (decisiones A11 a A13 de Calvin; [Spec 004](../004-la-llave-de-la-mesa/spec.md), ADR-021):* el escaneo ya no mete a nadie: a la mesa se entra con una llave (US-42). **Cerrar la entrada** (AC-33.1) se queda con otro sentido: con la entrada cerrada, sólo la llave del personal mete a alguien («Agregar a alguien» y la ventana de la variante cómoda dejan de valer). **Las solicitudes** (AC-33.2 a AC-33.5, AC-33.8, AC-33.10 y AC-33.11) y el tope por red de AC-33.9 pasan a pedir la llave por la tarjeta A14 y las retiró T-4.26 (AC-33.3, AC-33.8, AC-33.10 y AC-33.11, ELIMINADOS en el PRD), y el tope por red sólo cuenta en los días de la variante cómoda (A1). AC-33.6 (regenerar sin cerrar la sesión) y AC-33.7 (mesa llena, al unirse) no cambian.

- **AC-33.1** — CUANDO alguien con permiso cierre la entrada de una mesa abierta, EL sistema DEBERÁ dejar de admitir personas nuevas; los miembros siguen entrando y pidiendo.
- **AC-33.2** — MIENTRAS la entrada esté cerrada, EL sistema DEBERÁ convertir el escaneo de un no miembro en una solicitud con su alias, que NO ocupa lugar.
- **AC-33.3** — CUANDO el personal apruebe una solicitud, EL sistema DEBERÁ convertir a esa persona en miembro; si la rechaza, DEBERÁ mostrarle un mensaje neutro.
- **AC-33.4** — EL sistema DEBERÁ limitar las solicitudes pendientes por mesa (5), caducar cada una a los 10 minutos sin respuesta y contar los intentos con el mismo límite de tasa del comensal; superado el tope, DEBERÁ responder «mesa ocupada, habla con tu mesero» sin crear más.
- **AC-33.5** — CUANDO se reabra la entrada, EL sistema DEBERÁ volver a admitir personas con un escaneo.
- **AC-33.6** — CUANDO se regenere el código, EL sistema DEBERÁ conservar la sesión abierta y el estado de la entrada (decisión vigente de T-2.1); el código anterior deja de abrir al instante (AC-21.3).
- **AC-33.7** — CUANDO una mesa llegue al máximo de comensales (12), EL sistema DEBERÁ responder «mesa llena», sin solicitud.
- **AC-33.8** — EL sistema DEBERÁ mostrar al personal cuántas solicitudes tiene cada mesa y quién las pidió.
- **AC-33.9** — CUANDO desde una misma red (el mismo cubo de IP) entren a una misma mesa más personas nuevas de las que admite el tope [supuesto: 6 en 10 min, se fija con el piloto], EL sistema DEBERÁ pasar a solicitud (AC-33.2) a las siguientes, con el motivo «muchas entradas desde la misma red»; reanudar, entrar por una solicitud aprobada y abrir la mesa no cuentan. *Enmienda del 16 de diciembre de 2026 (decisión de Calvin; T-4.13).*
- **AC-33.10** — CUANDO el personal vea una solicitud de entrada, EL sistema DEBERÁ decirle su motivo; y si la mesa está en rojo, DEBERÁ ofrecerle primero cerrar la sesión anterior («Mesa limpia» si está pagada, «Liberar» si no) y dejar «Aprobar» como acción secundaria. *Enmienda del 16 de diciembre de 2026 (decisión de Calvin; T-4.14).* *Aclaración de la maestra del 17 de diciembre de 2026, a confirmar por Calvin (revisión de T-4.14): «en rojo» es una solicitud con motivo «rojo» (la regla de las 2 h, AC-30.9) en una mesa que sigue en rojo. Con otro motivo, aunque el piso marque rojo, «Aprobar» es la acción principal: quien pide suele ser del grupo que cerró la entrada, y ofrecer primero «Liberar» empujaría a echar a una mesa viva.*
- **AC-33.11** — CUANDO el personal cierre la sesión de una mesa («Liberar» o «Mesa limpia») con solicitudes pendientes para esa sesión, EL sistema DEBERÁ darlas por terminadas en la misma transacción y decirle a cada persona que la mesa quedó libre, con un toque para entrar a una sesión nueva; el personal deja de verlas. *Enmienda del 17 de diciembre de 2026 (decisión de Calvin; T-4.18):* la propuso la maestra tras la revisión de T-4.14, porque al seguir AC-33.10 el mesero recibía 409 al aprobar y quien pidió esperaba 10 min para leer «Nadie la atendió a tiempo». Las solicitudes de otra sesión no cambian, y entrar sigue las reglas de un escaneo normal (horario, tope de AC-33.9, una mesa a la vez).

**Escenarios**
- **AC-33.1** · Dado la mesa 7 completa y un QR filtrado en un grupo · Cuando Ernesto (capitán) cierra la entrada · Entonces los seis siguen pidiendo normal.
- **AC-33.2** · Dado la entrada cerrada · Cuando un desconocido escanea y escribe «Luis» · Entonces Marisol ve «Mesa 7: solicitud de Luis»; la mesa sigue con seis.
- **AC-33.3** · Dado la solicitud de Luis · Cuando Marisol la aprueba · Entonces es el séptimo miembro; si la rechaza, ve «no pudimos agregarte».
- **AC-33.4** · Dado 5 pendientes · Cuando un sexto escanea · Entonces ve «mesa ocupada»; a los 10 min las no atendidas desaparecen.
- **AC-33.5** · Dado pasado el ataque · Cuando Ernesto reabre la entrada · Entonces escanear vuelve a admitir directo.
- **AC-33.6** · Dado la entrada cerrada y el QR filtrado · Cuando Doña Lupe regenera el código · Entonces los seis siguen, la entrada sigue cerrada y el QR viejo ya no abre nada.
- **AC-33.7** · Dado la mesa 7 con 12 miembros · Cuando un decimotercero escanea · Entonces ve «mesa llena».
- **AC-33.8** · Dado dos mesas con solicitudes · Cuando Marisol abre su lista · Entonces ve «Mesa 7 · 2 solicitudes».
- **AC-33.9** · Dado seis personas que entraron a la mesa 7 por el wifi del restaurante en los últimos 10 min · Cuando una séptima escanea por el mismo wifi · Entonces deja una solicitud para Marisol en vez de entrar directo; otra persona con datos móviles entra directo.
- **AC-33.10** · Dado la mesa 7 en rojo con la sesión de ayer y una solicitud de Luis · Cuando Marisol abre la mesa · Entonces la tarjeta dice «Luis quiere entrar · la mesa lleva más de 2 horas sin movimiento» y le ofrece primero «Liberar»; «Aprobar» queda como segunda opción.
- **AC-33.11** · Dado la mesa 7 en rojo con la sesión de ayer y una solicitud de Luis · Cuando Marisol toca «Liberar» · Entonces la tarjeta de Luis desaparece y su teléfono dice «La mesa ya está libre» con «Entrar», que lo lleva a una sesión nueva sin esperar a nadie.

### US-34 — Una mesa a la vez, también entre restaurantes

> Como restaurante, quiero que quien está en una mesa abierta no pueda entrar a otra hasta que el ciclo se cierre en orden, para que nadie reparta cargos entre dos mesas y yo no reciba clientes en una mesa que no he validado.

**Decidido por Calvin:** es un candado de **dos partes**. Si el restaurante no valida el pago, tampoco puede usar esa mesa para clientes nuevos y tiene que terminar el ciclo; cuando el ciclo se cierra con todo en orden, se libera a la vez la sesión del comensal y la mesa del restaurante. Vale también entre restaurantes distintos.

- **AC-34.1** — CUANDO un teléfono cuyo comensal está en una mesa abierta (de cualquier restaurante) escanea el QR de **otra** mesa, EL sistema NO DEBERÁ agregarlo ni moverlo, y DEBERÁ decirle «ya estás en la mesa N de <restaurante>» con una salida de regreso a ella. *Enmienda del 16 de diciembre de 2026 (decisión de Calvin; T-4.16):* la salida es siempre «Seguir en la mesa N», sin depender del historial del navegador; además, si nada le impide salir de la mesa N (los mismos cargos que niegan «salir»), DEBERÁ ofrecerle «Cambiarme a esta mesa», que lo saca de la mesa N y lo hace entrar a la nueva con las reglas de un escaneo normal; y si algo se lo impide, «Llamar a mi mesero», que avisa al personal de la mesa N. *Enmienda del 18 de diciembre de 2026 (decisión A5 de Calvin; sustituye la aclaración de la maestra del 17 de diciembre):* «Seguir en la mesa N» siempre funciona y no usa el código: el teléfono vuelve a su mesa con su pase, aunque el dueño haya regenerado el QR, y el servidor ya no manda el código de la mesa en esta respuesta. Escanear otra mesa no cambia nada; sólo «Cambiarme a esta mesa» la mueve. *Enmienda del 18 de diciembre de 2026 (decisiones A11 a A13 de Calvin; [Spec 004](../004-la-llave-de-la-mesa/spec.md), ADR-021):* con la llave, este aviso sale cuando el comensal intenta **unirse** a otra mesa, no al escanearla: escanear otra mesa sólo enseña su menú.
- **AC-34.2** — MIENTRAS su cuenta no esté pagada, EL sistema DEBERÁ mantener esa restricción.
- **AC-34.3** — CUANDO el pago de su cuenta quede validado, la mesa quede limpia, el personal lo quite o se libere la mesa, EL sistema DEBERÁ dejarlo escanear otra mesa.
- **AC-34.4** — DONDE el comensal no tenga cargos validados sin pagar **ni platillos vigentes en una comanda que el personal aún no sirve**, EL sistema DEBERÁ ofrecerle «salir de la mesa» para soltar su lugar y retirarlo de ella; SI los tiene, ENTONCES DEBERÁ mostrarle el nombre del restaurante y que hable con ellos. *Enmienda del 6 de diciembre de 2026 (decisión de Calvin):* antes sólo los cargos validados lo impedían, y un platillo enviado a cocina sin atender quedaba sin nadie que respondiera por él.
- **AC-34.5** — EL sistema NO DEBERÁ presentar la restricción como control de seguridad: sólo conoce la cookie, y quien la borra o usa otro navegador entra como persona nueva (§9).
- **AC-34.6** — *Añadido el 23 de diciembre de 2026 (decisión A6 de Calvin; enmienda el «lo saca de la mesa N y lo hace entrar a la nueva» de AC-34.1):* CUANDO el comensal toca «Cambiarme a esta mesa», EL sistema DEBERÁ comprobar primero que la mesa nueva lo acepta y sólo entonces sacarlo de la anterior, las dos cosas a la vez; SI la mesa nueva no lo acepta (está llena, tiene la cuenta cerrada, o la llave no vale) o algo le impide salir de la anterior, ENTONCES DEBERÁ dejarlo en la anterior, con lo que tenía pedido y confirmado, y decirle por qué.
- **AC-34.7** — *Añadido el 30 de diciembre de 2026 (tarjeta B64 de Calvin: «Sí, así, después de la v0.3.0»; T-4.146):* CUANDO el comensal toque algo que cambie su orden, su cuenta o su lugar, o llame al mesero, desde una pantalla que todavía enseña una mesa en la que ese teléfono ya no está, EL sistema NO DEBERÁ hacerlo en la mesa en la que está ahora, y DEBERÁ decirle que no se hizo y enseñarle su mesa de ahora.

**Escenarios**
- **AC-34.1** · Dado Ana en la mesa 7 de La Ceiba · Cuando escanea la mesa 8, o una mesa de otro restaurante · Entonces ve «ya estás en la mesa 7 de La Ceiba» y «Seguir en la mesa 7»; si no debe nada en la 7, también «Cambiarme a esta mesa»; si ya pidió platillos que van a la cuenta, «Llamar a mi mesero» (enmienda del 16 de diciembre).
- **AC-34.2** · Dado Ana con la cuenta cerrada sin pagar · Cuando escanea la mesa 8 · Entonces sigue viendo el aviso.
- **AC-34.3** · Dado el pago de Ana validado · Cuando escanea la mesa 8 · Entonces entra normal.
- **AC-34.4** · Dado Ana sin pedidos aún en la mesa 7 · Cuando toca «salir de la mesa» · Entonces queda libre y retirada; con una hamburguesa servida sin pagar, ve «habla con La Ceiba»; con unos tacos en una ronda enviada que el personal todavía no atiende, tampoco sale y ve «habla con La Ceiba».
- **AC-34.5** · Dado Beto que abre una pestaña privada y escanea la mesa 8 · Entonces entra como persona nueva; el control real es que sus cargos no cuentan sin validación.
- **AC-34.6** · Dado Ana en la mesa 3 con dos tacos confirmados y sin enviar, y la mesa 8 llena · Cuando escribe la llave de la 8 y toca «Cambiarme a esta mesa» · Entonces lee que la mesa 8 está llena, sigue en la 3 y sus tacos siguen confirmados; con lugar en la 8, sale de la 3 y entra a la 8 en el mismo toque, sin escribir la llave otra vez.
- **AC-34.7** · Dado Ana, que tenía abierta la mesa 3 de La Ceiba en una pestaña y ya se cambió a la mesa 5 desde otra · Cuando vuelve a la primera, que aún no se entera, y toca «Confirmar mi orden» · Entonces no se confirma nada en la mesa 5, y ve su mesa 5 con «Ahora estás en la mesa 5 de La Ceiba. Lo que acabas de tocar no se hizo.»

**Riesgo aceptado** (Calvin lo conoce): La Ceiba cierra a las 23:00 con la mesa 7 abierta y Ana queda bloqueada en otro restaurante hasta que alguien la limpie o la libere.

### US-35 — Cuánto tarda una mesa y cada paso

> Como dueño, quiero que el sistema guarde cuándo ocurrió cada paso de la mesa, para saber cuánto tarda una comida y cuánto se tarda en dejar la mesa lista.

- **AC-35.1** — EL sistema DEBERÁ guardar, sin sobrescribir, la hora y el autor (comensal, personal o sistema) de: primer escaneo, cada comanda, cuenta cerrada de cada comensal y de la mesa, pago validado de cada comensal y de la mesa, y mesa limpia.
- **AC-35.2** — CUANDO se corrija un paso (reabrir la cuenta), EL sistema DEBERÁ conservar las horas anteriores y registrar las nuevas.
- **AC-35.3** — EL sistema DEBERÁ poder calcular: tiempo total (primer escaneo a limpia), consumo (primer escaneo a cuenta cerrada), cobro (cuenta cerrada a pagada) y preparación (pagada a limpia); la medida «checkout a limpia» sale sumando cobro y preparación.
- **AC-35.4** — CUANDO una mesa se libere sin pago verificado, EL sistema DEBERÁ marcarla para que no distorsione promedios.
- **AC-35.5** — EL sistema NO DEBERÁ guardar datos personales del comensal en esas marcas (regla dura 10).

**Escenarios**
- **AC-35.1** · Dado la mesa 7 de las 20:58 a las 23:50 · Entonces el historial muestra apertura 20:58, cuenta cerrada 23:10, pagada 23:35 y limpia 23:50, con autor.
- **AC-35.2** · Dado que Marisol reabrió a las 23:12 · Entonces el cierre de las 23:10 queda en la historia y el definitivo es el de las 23:20.
- **AC-35.3** · Dado ese historial · Entonces total 2 h 52 min, consumo 2 h 12, cobro 25 min, preparación 15 min.
- **AC-35.4** · Dado una liberación forzada · Entonces no entra en promedios.
- **AC-35.5** · Dado cualquier marca · Cuando se inspecciona · Entonces no hay alias, nombre, IP ni cookie.

### US-36 — Permisos del personal (v1: tabla fija)

> Como dueño, quiero que cada rol haga lo que le corresponde sin que yo configure nada, para atender desde el primer día.

- **AC-36.3** — EL sistema DEBERÁ comprobar el permiso en cada acción, en un solo punto del servidor y contra una tabla de valores por rol; una acción sin permiso responde 404 como cualquier ruta del rol (ADR-013).
- **AC-36.4** — CUANDO un restaurante se crea, EL sistema DEBERÁ dejar los permisos con los valores de §5 para que funcione sin configurar nada.
- **AC-36.6** — MIENTRAS el restaurante no tenga más personal que el dueño, EL sistema DEBERÁ permitirle hacer todo lo del personal desde el panel.
- **AC-36.7** — EL sistema NO DEBERÁ permitir editar los valores en la v1, salvo el de AC-36.8. *Enmienda del 23 de diciembre de 2026 (decisión C10 de Calvin).*
- **AC-36.8** — *Añadido el 23 de diciembre de 2026 (decisión C10 de Calvin):* DONDE el dueño encienda en su panel «El capitán puede liberar mesas con consumo sin cobrar», EL sistema DEBERÁ dejar que los capitanes de ese restaurante liberen una mesa con cargos sin pagar (AC-29.12), con quién la liberó registrado; apagado, que es como nace, NO DEBERÁ dejarlos. El cambio DEBERÁ valer desde la siguiente acción, sin volver a pedir el PIN; a un mesero nunca le da el permiso, y sólo el dueño lo cambia.

**Escenarios**
- **AC-36.3** · Dado Marisol sin permiso de liberar con cargos · Cuando llama a esa ruta · Entonces recibe 404.
- **AC-36.4** · Dado un restaurante recién creado · Cuando Marisol entra · Entonces puede marcar limpia la mesa 7.
- **AC-36.6** · Dado un restaurante con sólo la dueña · Cuando Doña Lupe abre `/admin/pedidos` · Entonces atiende, valida pagos y limpia mesas ella sola.
- **AC-36.7** · Dado cualquier petición para cambiar otro permiso, o el de un mesero · Entonces no existe esa ruta o se rechaza, y nada cambia.
- **AC-36.8** · Dado Beto que se fue sin pagar $480 y Doña Lupe fuera del local · Cuando ella enciende el interruptor desde su panel · Entonces Ernesto (capitán), sin volver a escribir su PIN, libera la mesa y queda «liberada sin pago verificado» a su nombre; Marisol (mesera) sigue sin poder. Cuando Doña Lupe lo apaga, a Ernesto se le niega la siguiente.

**Decidido por Calvin ([ACLARAR-6]): el dueño opera desde su propio panel** («todos tienen su propio panel»). Escenario: Doña Lupe atiende sola y está en el salón con el teléfono: abre `/admin/pedidos`, donde T-3.7 pasa de «ver» a «ver y actuar», sin PIN ni rol de dueño en el personal.

### US-37 — Propina por defecto y propina declarada

> Como comensal, quiero fijar una propina por defecto que siempre se sume a mi total y que el mesero vea cuánto me va a cobrar, para que los dos entendamos lo mismo; como restaurante, quiero saber cuánta propina genera cada mesero.

La propina **no es dinero que Carta reciba**: es un cálculo en el teléfono y, al cerrar la cuenta, un **dato declarado** que modifica el total que ve el personal. Carta no la cobra, no la custodia y no la reparte. Las opciones son las del prototipo (`checkout-v2.jsx`): 10 %, 15 %, 20 %, sin propina y otra, con monto a medida.

- **AC-37.1** — EL sistema DEBERÁ permitir al comensal elegir en **sus ajustes** un porcentaje de propina por defecto, que se guarda en su teléfono (como los filtros de alérgenos); MIENTRAS no lo haya elegido, NO DEBERÁ haber ninguna propina preseleccionada.
- **AC-37.2** — CUANDO el comensal llegue al checkout, EL sistema DEBERÁ arrancar con su propina por defecto y sumarla al total que ve de su cuenta y de su desglose, de forma visible y quitable; y DEBERÁ dejarle cambiarla (10 %, 15 %, 20 %, «sin propina» u «otra» con un monto o porcentaje a medida) hasta el último momento, es decir, hasta que el personal valide su pago.
- **AC-37.3** — CUANDO el comensal cambie la propina, EL sistema DEBERÁ ajustar el desglose en el acto.
- **AC-37.4** — EL sistema DEBERÁ calcular la propina sobre el consumo, nunca sobre otra propina.
- **AC-37.5** — CUANDO el comensal cierre su cuenta, EL sistema DEBERÁ enviar al servidor la propina que eligió como «propina declarada» de esa cuenta, sin nada personal del comensal (regla dura 10) y sin tratarla como un cobro.
- **AC-37.6** — EL sistema DEBERÁ mostrar al personal, de cada cuenta, el consumo, la propina declarada (cero mientras no se haya declarado) y el **total a cobrar**, que es el consumo más la propina declarada; la propina NUNCA DEBERÁ ser negativa, de modo que el total a cobrar no es menor que el consumo.
- **AC-37.7** — CUANDO el personal valide el pago de una cuenta, EL sistema DEBERÁ anotar la propina declarada a quien validó (la persona del personal, o el dueño si valida desde su panel).
- **AC-37.8** — MIENTRAS el personal no haya validado el pago, EL sistema DEBERÁ permitir al comensal cambiar su propina declarada, y el personal DEBERÁ ver el total actualizado; una vez validado, NO DEBERÁ permitir cambiarla.
- **AC-37.9** — EL sistema NO DEBERÁ cobrar, custodiar ni repartir la propina, ni producir su reporte (los informes del restaurante siguen fuera de la v1; aquí sólo se guarda el dato, como las marcas de tiempo de US-35).
- **AC-37.10** — CUANDO el comensal cierre su cuenta, EL sistema DEBERÁ mostrarle consumo, propina y total en una vista para enseñar al mesero. *Enmienda del 29 de diciembre de 2026 (decisión B59 de Calvin):* y, MIENTRAS no se haya validado el pago ni el comensal haya avisado que pagó, DEBERÁ decirle a la vista que se la enseñe a su mesero para pagar.
- **AC-37.11** — En la v1 no existen descuentos ni cupones; cuando existan, serán lo único que pueda bajar el total a cobrar por debajo del consumo más la propina.

**Escenarios**
- **AC-37.1** · Dado Beto que elige 12 % en sus ajustes · Cuando llega al checkout en otra mesa mañana · Entonces arranca en 12 %; un comensal que nunca eligió arranca sin propina.
- **AC-37.2** · Dado un consumo de $480 y 15 % por defecto · Entonces en el checkout ve «consumo $480 · propina $72 · total $552»; si cambia a «sin propina» antes de que Marisol valide, el total es $480.
- **AC-37.3** · Dado el 15 % · Cuando escribe $100 · Entonces el total pasa a $580.
- **AC-37.4** · Dado un consumo de $480 y 10 % · Entonces la propina es $48, no un porcentaje de $528.
- **AC-37.5** · Dado que Beto cierra su cuenta con $72 · Entonces el servidor guarda «propina declarada $72» de esa cuenta, sin alias ni identificadores.
- **AC-37.6** · Dado que Marisol abre la cuenta de Beto · Entonces ve «consumo $480 · propina $72 · cobrar $552»; con «sin propina», «cobrar $480», nunca menos.
- **AC-37.7** · Dado que Marisol valida el pago de Beto · Entonces la propina de $72 queda anotada a Marisol; si valida Doña Lupe desde su panel, a Doña Lupe.
- **AC-37.8** · Dado que Beto cambia a $100 tras cerrar y antes de que valide Marisol · Entonces Marisol ve «cobrar $580»; después de validar, Beto no puede cambiarla.
- **AC-37.9** · Dado cualquier petición · Entonces no existe ruta que cobre, reparta ni reporte propinas.
- **AC-37.10** · Dado Beto con la cuenta cerrada · Entonces lee «Enséñale esta pantalla a tu mesero para pagar.» y ve consumo $480, propina $72 y total $552 para mostrarle a Marisol.
- **AC-37.11** · Dado un restaurante en la v1 · Entonces no hay forma de capturar un descuento; el total a cobrar nunca baja del consumo.

**Lecturas de la spec (propuesta):** (1) la propina se anota a quien **valida** el pago (Calvin lo confirmó); si valida el dueño, queda a su nombre, límite aceptado porque la v1 no asigna mesas. (2) El dato lleva consumo, propina, quién validó y cuándo, nada más. (3) Mientras el comensal no cierra su cuenta no hay propina declarada y el personal ve sólo el consumo.

**Revisión legal.** La nota de ley fintech (§2.4) concluye que Carta «sugiere, calcula y muestra; nunca la cobra, nunca la guarda, nunca la reparte», y prohíbe la propina «obligatoria o precargada sin poder quitarla». Guardar un **monto declarado** no cambia lo esencial (no hay saldo ajeno ni movimiento de dinero, que es lo que pesa en el artículo 22 de la Ley Fintech), pero sí cambia «nunca la guarda» a «guarda sólo el dato». Un registro de propinas por trabajador es además un **dato laboral del restaurante** (LFT art. 346 y 350): queda anotado para la revisión legal de T-4.5.

**Decidido por Calvin ([ACLARAR-9]):** «me gustaría que el comensal pueda en sus configuraciones elegir un porcentaje de propina por default; sin embargo, siempre se puede modificar hasta el último momento en el checkout». Mientras no lo haya elegido, no hay propina preseleccionada (lo que además evita la propina «precargada» que la nota legal desaconseja).

### US-38 — Horario del restaurante

> Como dueño, quiero decir qué días y a qué horas abre mi restaurante, para que fuera de horario nadie ocupe mis mesas sin que yo lo decida.

**Hoy:** la tabla `restaurante` tiene una columna `horarios` (JSON, por defecto vacío) que la v1 declaró «sin uso» (`app/schemas/restaurante.py`); el panel de ajustes (`frontend/src/admin/ajustes/`) no la edita; **no existe zona horaria del restaurante**. El prototipo (`admin-onboarding.jsx`) trae el editor: por día, un interruptor abierto/cerrado y hora de abrir y cerrar.

- **AC-38.1** — DONDE el restaurante haya configurado su horario (días y horas) y su zona horaria, EL sistema DEBERÁ admitir la entrada normal dentro de ese horario.
- **AC-38.2** — SI alguien escanea fuera del horario, ENTONCES EL sistema DEBERÁ, según el ajuste del restaurante, crear una solicitud (AC-33.2) o rechazar directamente con un mensaje de que está cerrado; en ambos casos el menú público sigue visible para consulta. *Enmienda del 18 de diciembre de 2026 (decisiones A11 a A13 de Calvin; [Spec 004](../004-la-llave-de-la-mesa/spec.md), ADR-021):* fuera de horario escanear nunca mete a nadie, en ninguna variante. Por las tarjetas A14 y A15, la llave del personal sí vale (quien la da está en la sala; AC-42.26), ya no hay solicitud y el ajuste «fuera de horario» salió del panel y de la API con T-4.26.
- **AC-38.3** — CUANDO llegue una solicitud fuera de horario, EL sistema DEBERÁ mostrarla al dueño y al personal con permiso, sin alerta sonora, con el tope de 5 por mesa y de 20 por restaurante y la caducidad de 10 min de AC-33.4. *Enmienda del 18 de diciembre de 2026 (decisiones A11 a A13 de Calvin; [Spec 004](../004-la-llave-de-la-mesa/spec.md), ADR-021):* eliminado (tarjetas A14 y A15); lo que quedaba lo retiró T-4.26.
- **AC-38.4** — MIENTRAS el restaurante no tenga horario configurado, EL sistema DEBERÁ comportarse como hoy (admitir siempre).
- **AC-38.5** — EL sistema DEBERÁ interpretar el horario en la zona horaria del restaurante y tratar un cierre anterior a la apertura como cierre en la madrugada del día siguiente.
- **AC-38.6** — CUANDO termine el horario, EL sistema NO DEBERÁ cerrar ni afectar una mesa ya abierta ni a sus miembros; sólo aplica a no miembros que escaneen.
- **AC-38.7** — CUANDO el dueño cambie el horario o el ajuste «fuera de horario», EL sistema DEBERÁ aplicarlo en el siguiente escaneo. *Enmienda del 18 de diciembre de 2026 (tarjeta A15; [Spec 004](../004-la-llave-de-la-mesa/spec.md), ADR-021):* el ajuste «fuera de horario» salió del panel y de la API con T-4.26; el criterio queda para el horario.

**Escenarios**
- **AC-38.1** · Dado La Ceiba abierta de 13:00 a 23:00 · Cuando Ana escanea a las 20:58 · Entonces entra normal.
- **AC-38.2** · Dado «pedir aprobación» · Cuando Luis escanea la mesa 3 a las 02:10 · Entonces ve «estamos cerrados» y el menú, y Doña Lupe recibe su solicitud. Con «rechazar siempre», sólo ve el mensaje.
- **AC-38.3** · Dado 20 solicitudes pendientes en el restaurante · Cuando llega otra · Entonces ve «mesa ocupada» y no se crea; ninguna suena.
- **AC-38.4** · Dado un restaurante sin horario · Cuando alguien escanea a las 03:00 · Entonces entra como hoy.
- **AC-38.5** · Dado un horario de 18:00 a 02:00 en Ciudad de México · Cuando son las 01:30 · Entonces es horario de apertura.
- **AC-38.6** · Dado la mesa 7 abierta y las 23:05 · Entonces Ana y Beto siguen pidiendo.
- **AC-38.7** · Dado que Doña Lupe cambia a «rechazar siempre» a las 22:00 · Cuando alguien escanea fuera de horario a las 23:30 · Entonces no hay solicitud.

**Relación con las 2 h en rojo (Calvin la aceptó al decidir [ACLARAR-8]: conviven):** **se suman**, no se sustituyen. El horario decide si un no miembro puede *abrir o entrar* mientras el restaurante está cerrado; las 2 h en rojo protegen una mesa olvidada *dentro* del horario (la comida de hoy que cae en la sesión de ayer). Las tres razones (entrada cerrada, rojo, fuera de horario) producen la misma solicitud, y si coinciden se muestra una sola.

**Decidido por Calvin ([ACLARAR-8]):** el valor por defecto de «fuera de horario» es **pedir aprobación**, con «rechazar siempre» como ajuste. Escenario: Doña Lupe configura su horario y no toca el ajuste; Luis escanea a las 02:10 y le llega su solicitud. **Qué parte es núcleo:** configurar horario y zona, solicitud o rechazo, topes; **v1.1:** «rechazar todas por esta noche» y excepciones por fecha (sección 8). **Costo:** unas 1.5 tareas (la evaluación va en T-3.10 y la API y el editor del panel en T-3.19).

### US-39 — Pantallas: teléfono, tablet y computadora

> Como restaurante, quiero que mi personal use Carta en el teléfono o en las tablets del restaurante que se comparten, y yo en la computadora, para operar con lo que ya tengo.

- **AC-39.1** — EL sistema DEBERÁ ser utilizable en teléfono y en tablet, sin scroll horizontal y con áreas táctiles de al menos 44 px, en las pantallas del comensal y del personal.
- **AC-39.2** — EL sistema DEBERÁ ser utilizable además en computadora en el panel del dueño.
- **AC-39.3** — EL capitán DEBERÁ usar las mismas pantallas del personal, con las opciones extra que sus permisos permiten (ADR-013); no hay pantallas propias del capitán.
- **AC-39.4** — SI una tablet la comparten varios del personal, ENTONCES cambiar de persona DEBERÁ ser un toque más el PIN, y cada acción (en particular validar un pago y anotar su propina) DEBERÁ registrarse a quien la hizo.

**Escenarios**
- **AC-39.1** · Dado la lista de mesas · Cuando se abre en 375×667 y en 820×1180 · Entonces no hay scroll horizontal y los botones miden ≥ 44 px.
- **AC-39.2** · Dado el panel del dueño · Cuando se abre en 1440×900 · Entonces se ve completo, en dos columnas donde cabe.
- **AC-39.3** · Dado Ernesto (capitán) y Marisol (mesera) · Cuando entran · Entonces ven la misma lista de mesas; Ernesto tiene además «cerrar la entrada».
- **AC-39.4** · Dado la tablet de la barra con Marisol · Cuando Ernesto toca «cambiar de persona» y teclea su PIN · Entonces el siguiente pago que valide queda a nombre de Ernesto.

**Riesgo aceptado:** si Marisol olvida cambiar de persona, la propina se anota a quien tiene la sesión abierta.

## 7. Costuras: qué se deja preparado para que la v1.1 no rehaga nada

Condición de Calvin: cubrir después los huecos recortados **no debe obligar a rehacer** infraestructura ni desarrollo. Una costura cuenta si la v1.1 sólo **añade**: sin migración destructiva, sin cambiar un contrato publicado de forma incompatible, sin reescribir pantallas. Estas costuras se construyen en la v1 (la mayoría, en T-3.0 y T-3.1/3.2) y suman unas 0.3 tareas.

| Recorte | Qué queda construido en la v1 | Qué añade la v1.1 | Por qué es añadir |
|---|---|---|---|
| **Traspasos** (pedir por otro, «pásale esto», invitar, «yo invito») | Cada cargo lleva **quién lo pidió**; quién responde por él vive en una tabla de **reparto del cargo** (una fila por cargo y persona, con su parte) que en la v1 siempre tiene **una fila al 100 %**. La cuenta de un comensal **siempre** se calcula sobre ese reparto, en centavos enteros. «Pasar la cuenta» del personal (AC-31.7) y la cuenta flotante ya mueven el reparto y escriben el registro de movimientos (quién propuso, quién aceptó, cuándo) | La oferta (propone una persona, acepta otra), el bloqueo de cargos ofrecidos y la marca «para otra persona»; endpoints y pantallas | Es el mismo mecanismo que usa el personal, con una fila más de oferta y columnas opcionales. El contrato de la cuenta ya lista cada partida con «pidió» y «responde» (en v1 son la misma persona) |
| **Invitar a medida** (porcentaje, monto, dividir entre varios) | El reparto del cargo ya admite **varias filas con partes** y la regla de redondeo en centavos (el resto, a la última fila) | Aceptar filas con parte menor a 100 % y la pantalla de «a medida» | Si el responsable fuera una sola columna del cargo, esto **sí obligaría a rehacer** la cuenta y las pantallas. Por eso el reparto se construye ya como tabla. Un monto a medida se guarda como parte, nunca como deuda entre personas (nota de ley fintech, regla 2) |
| **Permisos editables y delegación** | Tabla de permisos por restaurante y rol, **sembrada** al crear el restaurante y con migración para los existentes; **un solo punto** del servidor (`puede(persona, permiso)`) que toda acción consulta; incluye el permiso «cambiar permisos de meseros» (en no) | El endpoint de guardar, el registro de cambios y la pantalla del panel; que el capitán pase por ese punto | La v1 ya lee la tabla; guardar valores nuevos no cambia el servidor ni los clientes |
| **El personal edita la orden** (agregar, quitar, cantidades) | El ítem tiene **estado «cancelado por el personal»** con autor y hora, y un origen («comensal» o «personal»); los ítems **nunca se modifican**: una corrección es cancelar y agregar | El endpoint de agregar por el comensal, el selector del menú en la app del personal y «sumar o restar» (= cancelar + agregar) | Es combinar dos operaciones que la v1 ya tiene. INV-3 (ítems inmutables) se ajusta una sola vez, en T-3.0 |
| **Persona sin teléfono** | Un miembro puede existir **sin pase**: ya ocurre con el flotante y con el pase caducado; el pase es un token firmado que no se guarda por miembro. El personal ya cierra cuentas por otros (AC-31.3) | El alta con alias y las acciones del personal sobre ella; la cuenta ya cuenta en el máximo de comensales | Un alta más sobre un miembro que ya puede existir sin teléfono |
| **Horario: «rechazar esta noche» y excepciones** | La estructura del horario guarda una **lista de tramos por día** (la v1 edita uno) y una versión; la solicitud ya tiene motivo | Una marca «rechazar hasta» en el restaurante, tramos extra y fechas especiales | Campos opcionales nuevos; la evaluación del horario ya existe |
| **Reporte de propinas por mesero** | La propina declarada ya se guarda con quién validó y cuándo (AC-37.5, 37.7) | La consulta y la pantalla de reporte | Lee datos que la v1 ya tiene; sin migración |

**Qué sí obligaría a rehacer y cómo se evita:** sólo el responsable único del cargo (fila de arriba). Por eso **no se recorta** el modelo del reparto; sólo se recortan sus usos. Ningún otro recorte lo exige.

## 8. v1.1 (preparado, no construido)

Criterios ya escritos: son la especificación de la v1.1. Sus IDs no cambian respecto de la versión 2.

### US-32 — Traspasos: pedir por otro, pasarle la orden e invitar

> Como comensal, quiero pedir por alguien que aún no llega y pasarle lo que pedí, o invitar a un acompañante (o a toda la mesa), para que cada quien pague lo que acordamos.

«Pedir por otro y pasarle la orden» e «invitar» son el mismo mecanismo: cambiar quién responde por cada cargo. Dos formas de empezar: **«pásale esto»** (yo doy mis cargos) e **«invito»** (yo tomo los tuyos); lo propone una persona y lo acepta la otra. «Yo invito» a toda la mesa son varias invitaciones a la vez, y cada persona acepta la suya. No mueve dinero ni cambia lo que ve la cocina.

```mermaid
sequenceDiagram
    actor Ana
    actor Beto
    actor Carla
    participant Carta as Carta
    actor Marisol as Marisol, mesera
    Ana->>Carta: pide 2 cervezas para Beto
    Note over Carta: el cargo es de Ana
    Beto->>Carta: llega y escanea
    Ana->>Carta: pasale estas 2 cervezas
    Carta-->>Beto: Ana te pasa 2 cervezas, aceptar o rechazar
    Beto->>Carta: acepta
    Note over Carta: el cargo pasa a Beto, la cocina no se entera
    Beto->>Carta: yo invito, quiero cubrir lo de Carla
    Carta-->>Carla: Beto cubre lo tuyo, aceptar o rechazar
    Carla->>Carta: acepta
    Note over Carta: lo de Carla pasa a la cuenta de Beto
    Marisol->>Carta: valida el pago de Beto, que incluye lo de Carla
```

- **AC-32.1** — CUANDO un comensal marque un ítem como «para otra persona» (un alias presente o un nombre libre de hasta 24 caracteres), EL sistema DEBERÁ dejar el cargo en su cuenta y mostrar la marca a la mesa. El nombre libre se trata **igual que un alias** (misma limpieza y lista de bloqueo, visible sólo en la mesa) y NO DEBERÁ pedirse ni guardarse nada más de esa persona (regla dura 10).
- **AC-32.2** — CUANDO un comensal ofrezca pasar ítems confirmados («pásale esto») o invite a otro (todo lo suyo o ítems elegidos), EL sistema DEBERÁ mostrarle al otro quién propone, qué y cuánto, y NO DEBERÁ mover nada hasta que acepte.
- **AC-32.3** — CUANDO el otro acepte, EL sistema DEBERÁ mover la atribución de esos cargos con el precio ya congelado, sin alterar lo que ve la cocina, y registrar quién propuso, quién aceptó y cuándo; NO DEBERÁ guardar ningún monto «que alguien le debe a otro».
- **AC-32.4** — CUANDO un comensal toque «yo invito» para la mesa, EL sistema DEBERÁ enviar una invitación a cada comensal activo; los que no acepten conservan lo suyo.
- **AC-32.5** — SI el destinatario rechaza, o cierra su cuenta sin responder, ENTONCES EL sistema DEBERÁ dejar los cargos como estaban.
- **AC-32.6** — EL sistema NO DEBERÁ permitir proponer a quien ya cerró su cuenta ni aceptar con la cuenta cerrada, y DEBERÁ bloquear los cargos ya ofrecidos hasta que se acepten, se rechacen o la cuenta se cierre, para que no se cobren dos veces.
- **AC-32.7** — EL sistema NO DEBERÁ permitir a nadie imponer cargos a otro ni quedarse con los de otro sin su aceptación, y DEBERÁ limitar las ofertas pendientes por comensal (3). *Enmienda del 23 de diciembre de 2026 (tarjeta B20 de Calvin):* la excepción es la cuenta de quien ya no está en la mesa (AC-31.14).
- **AC-32.8** — CUANDO se invite «a medida» (porcentaje o monto) o una persona sea cubierta por varios, EL sistema DEBERÁ repartir el cargo en partes, con el resto en la última, en centavos.

**Escenarios:** (32.1) Ana pide dos cervezas «para Beto» y la mesa ve «2 cervezas, para Beto» · (32.2) Ana le pasa a Beto las cervezas ($130) y él ve Aceptar/Rechazar con su cuenta aún en $0 · (32.3) Beto acepta: su cuenta es $130, la de Ana baja $130 y la comanda no cambia · (32.4) Ana toca «yo invito»; Beto acepta y Carla no · (32.5) Beto cierra su cuenta sin responder y las cervezas quedan con Ana · (32.6) Carla con su cuenta cerrada no puede elegirse · (32.7) Dani no puede reclamar las cervezas de Ana; una cuarta oferta se rechaza · (32.8) Ana cubre el 50 % de lo de Beto ($100 de $200) y cada uno queda con $100.

### US-31b — El personal edita la orden y da de alta a una persona sin teléfono

- **AC-31.4** — EL sistema DEBERÁ calcular siempre el precio de un ítem agregado por el personal desde la base y congelarlo al confirmar (regla dura 4); el personal NO DEBERÁ poder cambiar precios.
- **AC-31.6** — CUANDO el personal dé de alta a una persona sin teléfono con un alias, EL sistema DEBERÁ crearla como miembro cuyas acciones realiza el personal (agregar, cerrar, validar su pago) y contarla en el máximo de comensales.
- **AC-31.11** — CUANDO el personal agregue o quite ítems de la cuenta de un comensal, EL sistema DEBERÁ registrarlo como «hecho por el personal» con quién y cuándo y mostrárselo al comensal cuando vuelva.
- **AC-31.12** — CUANDO el personal sume o reste cantidades de un pedido cuya comanda la cocina aún no empezó, EL sistema DEBERÁ conservar el original y la corrección (cancelar y agregar); después de que la cocina empezó, NO DEBERÁ permitir quitar, sólo agregar ítems nuevos en una comanda nueva.

**Escenarios:** (31.4) un café de $45 en la base se agrega a $45 y no hay campo de precio · (31.6) Marisol da de alta a «Doña Mary» y le agrega un caldo; es la cuarta comensal · (31.11) Carla ve «Marisol agregó un café» al volver · (31.12) Marisol baja 2 tacos a 1 antes de que la cocina empiece: «2, corregido a 1 por Marisol».

### US-36b — Permisos editables y delegación

- **AC-36.1** — EL sistema DEBERÁ permitir al dueño otorgar o retirar cada permiso de §5 a todo el rol de capitán y a todo el rol de mesero.
- **AC-36.2** — DONDE el dueño delegue el cambio de permisos de meseros en el capitán, EL sistema DEBERÁ permitir al capitán cambiar los permisos de los meseros, y a nadie más.
- **AC-36.5** — CUANDO cambie un permiso, EL sistema DEBERÁ aplicarlo en la siguiente acción de la persona, sin reiniciar su sesión de 12 h, y registrar quién lo cambió y cuándo.

**Escenarios:** (36.1) Doña Lupe retira a los meseros «cancelar pedidos» y Marisol ya no puede · (36.2) Doña Lupe delega en Ernesto y él da a los meseros «cerrar la entrada» · (36.5) Marisol con sesión abierta pierde un permiso y el siguiente toque ya no lo permite.

### US-38b — Horario: lo que espera

- **AC-38.8** — CUANDO el dueño rechace una solicitud fuera de horario y elija «rechazar todas por esta noche», EL sistema DEBERÁ rechazar sin avisar las siguientes hasta la próxima apertura. *Enmienda del 18 de diciembre de 2026 (tarjetas A14 y A15; [Spec 004](../004-la-llave-de-la-mesa/spec.md)):* ya no hay solicitudes fuera de horario; este criterio no se construye.
- **AC-38.9** — DONDE el dueño marque una fecha especial (festivo, evento), EL sistema DEBERÁ aplicar ese horario ese día; y varios tramos en un mismo día (comida y cena).

**Escenarios:** (38.8) Luis y otros dos escanean tras el rechazo de Doña Lupe y ninguno llega a su lista · (38.9) el 24 de diciembre La Ceiba abre sólo de 13:00 a 18:00.

## 9. Lo que protege y lo que no

El servidor conoce al comensal **sólo por su cookie**; no hay cuenta, nombre ni teléfono.
- **Protege contra el error honesto:** escanear otra mesa por equivocación (US-34), pedir dos veces (idempotencia), pasar la cuenta al alias equivocado (el personal lo valida).
- **Protege parcialmente contra el malintencionado:** un QR filtrado se contiene con la entrada cerrada, las solicitudes, el tope y el horario (US-33, US-38); un desconocido se quita (US-31).
- **No protege, y no lo promete:** quien borra cookies o usa otro teléfono es una persona nueva. Lo hace inofensivo que **nada cuenta sin la validación del personal**: un cargo ajeno lo ve el mesero, y el pago sólo vale cuando lo verifica.
- **Depende del personal y de sus permisos:** un mesero o dueño malintencionado puede dañar su restaurante; se mitiga con el registro de quién hizo qué y con que el dueño es quien tiene todos los permisos.

## 10. Abuso y seguridad

| Escenario | Qué lo cubre | Riesgo que se acepta |
|---|---|---|
| QR filtrado | Entrada cerrada + solicitudes (AC-33.1–33.4); regenerar como último recurso (AC-33.6) | Entre la filtración y el toque del personal entran los primeros; se quitan (AC-31.1) |
| Llenar la mesa hasta el tope | Tope por restaurante (AC-33.7); quitar (AC-31.1) | Los lugares ocupados hasta que el personal actúe |
| Llenar la cola de solicitudes | Tope de 5 por mesa y 20 por restaurante, caducidad de 10 min, límite de tasa (AC-33.4, 38.3) | Un cliente legítimo espera a que el personal responda |
| Solicitudes fuera de horario como molestia al dueño | Sin sonido, tope de 20, «rechazar siempre» (AC-38.2, 38.3); «rechazar esta noche» en la v1.1 | El dueño ve hasta 20 avisos por noche si deja «pedir aprobación» |
| Abrir una mesa con la foto del QR de madrugada | Horario (AC-38.2); sin horario, estatus y recordatorio (AC-30.6, 30.7) | Un restaurante sin horario configurado se comporta como hoy |
| Mesa olvidada | Estatus, recordatorio y aviso a los 80 min (AC-30.14); a los 120, cerrar primero (AC-30.9) | Con la app del personal cerrada el aviso no suena |
| Provocar o apagar desde fuera el aviso de una mesa sin movimiento (AC-30.13) | Escanear no es una acción (Spec 004): sólo cuentan las de quien ya está en la mesa y las del personal | Alguien sentado que toca algo cada hora evita el aviso |
| Un aviso que suena tanto que nadie lo oye (AC-30.13) | Una vez por zona y por mesa; de fábrica, sólo el de 80 min | El dueño puede encender los cuatro |
| Miembro silencioso que frena la comanda | El personal lo quita (AC-31.1) | El grupo espera al mesero |
| Pedidos falsos de un desconocido | El personal los cancela si la cocina no empezó (AC-31.5) | Una comanda falsa puede llegar a cocina antes de verse |
| Hacerse pasar por otro comensal | Identidad = cookie; el personal valida el pago | Alias repetidos: se distinguen (AC-31.9) |
| Quitar a alguien con cargos | Prohibido con cargos validados (AC-31.2) | — |
| Mesero que cancela ítems indebidamente | Sólo antes de la cocina; queda lo original y quién cancela (AC-31.5) | Un mesero puede cancelar lo que aún no se cocina |
| Permisos mal configurados | Valores fijos y razonables en la v1 (AC-36.4, 36.7); el único que se cambia nace apagado, sólo lo mueve el dueño y cada liberación queda con su autor (AC-36.8) | En la v1.1 el dueño podrá dar de más o de menos (queda registrado) |
| Mesero malintencionado o descuidado | Registro de autor y hora (AC-31.3, 31.7, 35.1); mismo restaurante (AC-31.10) | Puede perjudicar a su restaurante; el dueño audita |
| Comensal que se va sin cerrar | El personal cierra su cuenta (AC-29.4) o la marca flotante (AC-31.8); liberación forzada con permiso (AC-29.12) | El cobro de lo no pagado es del restaurante, fuera de la app |
| Comensal bloqueado en otro restaurante porque su mesa no se cerró | «Salir de la mesa» si no tiene cargos validados sin pagar (AC-34.4) | **Aceptado:** el restaurante cierra por la noche con la mesa abierta y el comensal queda bloqueado hasta que la limpien o liberen |
| Evadir «una mesa a la vez» con otra cookie | Ninguno, a propósito (AC-34.5) | Aceptado |
| Pase robado | Caducidad sin uso (AC-30.5); la mesa limpia lo deja sin efecto (AC-30.4) | Mientras dura la mesa, quien tenga la cookie es esa persona |
| Propina declarada falsa o inflada | Es un dato declarado, no un cobro; el personal ve consumo, propina y total, y cobra lo que corresponde (AC-37.6) | El registro por mesero puede no coincidir con lo que de verdad se dejó |
| Propina anotada al mesero equivocado | Se anota a quien valida; cambiar de persona en la tablet (AC-39.4) | Si valida el dueño o el mesero de otro, queda a su nombre |
| Datos personales en la propina | El dato no lleva nada del comensal (AC-37.5) | — |
| Traspasos no deseados o invitaciones que se cobran dos veces (v1.1) | Aceptación, bloqueo de cargos ofrecidos y 3 ofertas pendientes (AC-32.2, 32.6, 32.7) | Spam de hasta 3 ofertas |
| Quedarse con la cuenta de otro por error o por broma (AC-31.14) | Se confirma con los platillos y el total a la vista; sólo suma deuda a quien toca, nunca se la quita a alguien presente; queda registrado | Deshacerlo pide al personal pasar la cuenta completa de quien se equivocó |
| Detener el cierre de toda la mesa con una cuenta que queda (AC-31.13) | Sólo la deja el personal, o el pase de alguien que llevaba 24 h sin usarse (AC-30.5): nadie de fuera puede provocarlo; el personal siempre puede cerrar y cobrar (AC-31.17) | La mesa espera a que alguien la tome o llegue el mesero |
| Texto ofensivo o datos personales en «para otra persona» (v1.1) | Mismo tratamiento que un alias (AC-32.1) | El que ya tiene el alias |
| Corrección sobre una mesa de otro restaurante | 404 (AC-31.10) | — |

## 11. Qué cambia en los documentos vigentes (sin editarlos)

| Dónde | Dice hoy | Propuesto | ADR |
|---|---|---|---|
| PRD AC-01.2 | Token con vigencia de 6 h | Pase sin vigencia fija de la mesa; caduca tras 24 h sin usarse (AC-30.1, 30.5) | Enmienda a ADR-003 |
| PRD AC-01.4 | Restaurar la orden con token vigente | Igual, mientras la mesa siga abierta y el pase no haya caducado | — |
| PRD AC-02.4 | Cerrar la sesión tras 3 h sin actividad | **Se elimina.** Sólo el personal cierra la mesa; entran el estatus, el recordatorio y la aprobación tras 2 h en rojo (AC-30.2, 30.6–30.9) | ADR-017 |
| PRD AC-02.5 | Máximo 12 miembros | Máximo = ajuste por restaurante, piloto 12 (AC-33.7) | ADR-017 |
| PRD AC-02.1, 02.2 | Mesa activa agrega miembro; libre crea sesión | Con candado, entrada cerrada, rojo 2 h o fuera de horario la persona queda en solicitud o se rechaza (AC-29.5, 33.2, 38.2) | ADR-017 |
| PRD AC-12.1, 12.4 | Todos los activos confirmados crean la comanda; el tardío pide aparte | «Activos» excluye retirados y flotantes; rondas sucesivas (AC-29.2) | — |
| PRD AC-21.3 | Revocar y regenerar el código | Sin cambio; no cierra la sesión (T-2.1); último recurso del dueño | — |
| `01_Alcance_v1.md` §3.1 (operador) | Sin horario | El operador configura horario y zona horaria; «fuera de horario» (US-38) | — |
| `01_Alcance_v1.md` AC-28.1 | Estados `libre`, `armando`, `lista`, `atendida` | Añade `cuenta cerrada`, `pagada`, entrada cerrada, solicitudes y estatus de actividad | — |
| `01_Alcance_v1.md` AC-28.2 | «Liberar mesa» cierra la sesión | «Mesa limpia» sobre una mesa pagada; liberar con cargos sin pagar sólo con permiso (AC-29.9, 29.12) | — |
| `01_Alcance_v1.md` §2 y ADR-013 | Mesero libera «una mesa», capitán «cualquier» | **Permisos por rol** con tabla fija en la v1 (editable y delegable en la v1.1); el dueño es el primer validador y opera desde el panel | Enmienda a ADR-013 |
| `01_Alcance_v1.md` §4 y `CLAUDE.md` «Qué NO construir» | «Pagos, propinas o comisión» | «Pagos o comisión; **propinas: se permite calcular y registrar la propina declarada; nunca cobro, custodia ni reparto**». Es lo que Calvin aprobó para la v1 (US-37) | ADR-017 |
| `01_Alcance_v1.md` §3.2 y §3.3 | Sin pantallas por dispositivo | Teléfono y tablet para comensal y personal; teléfono, tablet y computadora para el dueño (US-39) | — |
| `03_Datos_v1.md` — cuenta | — | Propina declarada de la cuenta, quién validó y cuándo (US-37) | ADR-017 |
| `CLAUDE.md` y 01 | «Carta es para restaurantes con meseros» | «Al menos un validador: el dueño» | — |
| `03_Datos_v1.md` — restaurante | `horarios` JSON sin uso; sin zona horaria | `horarios` con lista de tramos por día y versión; columna de zona horaria; ajuste «fuera de horario» | ADR-017 |
| `03_Datos_v1.md` — sesión | Estados `activa` · `lista_para_enviar` · `cerrada` · `cancelada` | Añade cuenta cerrada y pagada como estados **vivos** (INV-1 y su índice parcial los cubren); sin cierre automático | ADR-017 |
| `03_Datos_v1.md` — miembro | Estado `activo` | Retirado, flotante, cuenta cerrada, pagada | ADR-017 |
| `03_Datos_v1.md` — tablas | — | Solicitudes de entrada, marcas de tiempo, ajustes, permisos por rol y reparto del cargo con registro de movimientos (§7) | ADR-017 |
| INV-3 (ítems inmutables tras confirmar) | Un ítem confirmado no cambia | Sigue; se añade el estado «cancelado por el personal» antes de la cocina; una corrección es cancelar y agregar. El reparto del cargo cambia sin tocar lo que ve la cocina | ADR-017 |
| INV-11 | Nadie se une ni pide en sesión cerrada | Se extiende: nadie se une con el candado; nadie agrega con la cuenta cerrada | — |
| `sesion.cerrar_inactivas` / `CierreInactivas`, `INVITADO_VIGENCIA_HORAS` | 3 h y 6 h | Se sustituyen según §12 | — |

**ADR-017 (propuesto):** «El personal lleva el ciclo de la mesa; la sesión no se cierra sola». Registra ciclo, candado, cuentas por comensal, ausencia de cierre por reloj, permisos por rol, reparto del cargo, estado cancelado, horario con zona horaria y ajustes por restaurante. Enmienda ADR-003 (pase) y ADR-013 (permisos y dueño).

## 12. Cómo entra al plan (propuesta)

**Qué pasa con cada tarea de la Fase 3.**

| Tarea | Cambia |
|---|---|
| T-3.1 Servicio de orden | El cargo lleva quién lo pidió y su reparto (una fila al 100 %); cuenta calculada en centavos sobre el reparto; excluye retirados |
| T-3.2 Confirmación y comanda | Rondas (AC-29.2); «activos» sin retirados ni flotantes; comprueba que `uq_orden_viva_por_miembro` permite otra ronda tras una comanda |
| T-3.3 Llamada y cierre | Sólo la llamada al mesero; el cierre pasa a T-3.8 |
| T-3.4 PIN y operación | PIN y operación de piso; usa el punto único de permisos (T-3.13); cambiar de persona con PIN en una tablet compartida (AC-39.4) |
| T-3.5 Mi orden | UI de la orden sin cambios; ciclo, desglose y propina pasan a T-3.15 |
| T-3.6 App del personal | Lista, detalle, comandas y llamadas; el ciclo y las correcciones pasan a T-3.16 |
| T-3.7 Pedidos en vivo | Pasa de «ver» a «ver y actuar»: el dueño opera desde su panel, en teléfono, tablet y computadora (AC-39.2) |

**Tareas nuevas** (IDs provisionales; formato del brief):

- 🔴 **T-3.0 — Modelo, contrato, costuras y ADR-017.** Carril A · Depende de T-2.1 · US-29 a US-38. Migración (estados vivos nuevos, estados del miembro, solicitudes, propina declarada de la cuenta, marcas de tiempo, ajustes, permisos por rol sembrados, reparto del cargo y registro de movimientos, estado «cancelado por el personal», zona horaria y tramos de horario), las costuras de la sección 7, esquemas publicados, ADR-017 y enmiendas. Verificar: `uv run pytest tests/integration/test_migracion_ciclo.py tests/unit/test_contrato_ciclo.py -q` y `uv run python scripts/verificar_trazabilidad.py --tarea T-3.0 --estricto`. Ver `/migracion`.
- **T-3.8 — Servicio del ciclo de la mesa.** Carril F · Depende de T-3.2 y T-3.0 · AC-29.x, AC-35.x y el guardado de la propina declarada al cerrar y su anotación al validar (AC-37.5–37.8). Verificar: `uv run pytest tests/integration/test_ciclo_mesa.py -q`.
- **T-3.10 — Entrada de la mesa.** Carril D · Depende de T-3.0 · AC-33.x, AC-34.x, AC-38.1–38.6 (evaluación del horario y solicitudes). Verificar: `uv run pytest tests/integration/test_entrada_mesa.py -q`.
- **T-3.11 — Correcciones del personal.** Carril G · Depende de T-3.4 y T-3.8 · AC-31.x (v1). Verificar: `uv run pytest tests/integration/test_correcciones_mesa.py -q`.
- **T-3.12 — Pase, estatus y recordatorio.** Carril D · Depende de T-3.8 · AC-30.x. Verificar: `uv run pytest tests/integration/test_pase_estatus.py -q`.
- **T-3.13 — Permisos por rol (punto único).** Carril G · pequeña · Depende de T-3.0 y T-3.4 · AC-36.x (v1). Verificar: `uv run pytest tests/integration/test_permisos_personal.py -q`.
- **T-3.15 — UI del comensal: cuenta, desglose, propina, solicitud y «ya estás en la mesa».** Carril H · Depende de T-3.5 y el contrato · AC-29.6, US-37, AC-34.x, AC-39.1 (teléfono y tablet, con capturas en 375×667 y 820×1180). Verificar: `npm --prefix frontend test -- cuenta propina solicitud`.
- **T-3.16 — UI del personal: ciclo, entrada, estatus y correcciones.** Carril H · Depende de T-3.6 y el contrato · muestra el consumo, la propina declarada y el total a cobrar (AC-37.6); teléfono y tablet y «cambiar de persona» (AC-39.1, 39.3, 39.4). Verificar: `npm --prefix frontend test -- ciclo correcciones`.
- **T-3.19 — Horario y zona horaria: API y editor en el panel.** Carril A/C · Depende de T-3.0 · AC-38.1, 38.4, 38.5, 38.7. Verificar: `uv run pytest tests/integration/test_horario.py -q` y `npm --prefix frontend test -- admin-horario`.
- **T-3.18 — Retiro del cierre por inactividad.** Carril D/I · pequeña · Depende de T-3.12, T-3.16 y una corrida real en staging. Verificar: `uv run pytest tests/integration/test_sin_cierre_inactividad.py -q`.

**Orden.** T-3.0 primero. Después, en paralelo: F (T-3.1 → T-3.2 → T-3.8), D (T-3.10 y T-3.12), G (T-3.4 → T-3.13 → T-3.11), A/C (T-3.19) y H sobre el contrato con datos simulados. T-3.18 es lo último.

**Cuándo se sustituyen el cierre de 3 h y el pase de 6 h, para que nunca falten los dos.** En todo momento debe existir **al menos uno** de estos amparos: (A) el cierre de 3 h por inactividad, o (B) el personal puede limpiar mesas desde su teléfono, ve el estatus y el recordatorio, y el pase caduca por falta de uso. Por eso:
1. T-3.12 cambia el pase de 6 h por el de 24 h sin usarse **mientras el cierre de 3 h sigue vivo** (amparo A).
2. T-3.16 entrega al personal el flujo completo en su teléfono (amparo B, falta correrlo en staging).
3. **T-3.18 quita el cierre de 3 h sólo después** de que el personal limpia una mesa real de punta a punta en staging. Hasta entonces una sobremesa larga sin pedidos puede cerrarse sola; no hay restaurante real todavía.

**Cumplido el 15 de diciembre de 2026:** Calvin llevó una mesa real de punta a punta en staging (`docs/piloto/ensayo.md`) y T-3.18 entró a `master` ese día. Desde entonces ningún reloj cierra una mesa: vale el amparo B.

**Tamaño.** Fase 3: 7 + 10 = **17 tareas** (T-3.13 y T-3.18 pequeñas); la propina declarada y las pantallas suman trabajo a tareas existentes, no tareas nuevas. **v1.1** (después, sobre las costuras): traspasos con su pantalla (2), permisos editables y delegación con su pantalla (1.5), edición de la orden por el personal y persona sin teléfono (2), invitar a medida (0.5), «rechazar esta noche» y fechas especiales (0.5): unas **6.5**.

## 13. Los prototipos: qué se toma y dónde chocan con «Qué NO construir»

**Regla de trabajo (Calvin):** el **prototipo navegable** (`prototipo/`, hecho en Claude Design, con cuatro grupos de pantallas: comensal, mesero, capitán y admin) es **la versión más refinada y la referencia de flujo**; las maquetas de Stitch (`stitch/`) son la primera versión. Ante cualquier duda de producto se busca primero cómo está el flujo en el prototipo; si no aparece, se le pregunta a Calvin **citando la pantalla** que se revisó. El alcance de la v1 lo siguen fijando el plan y «Qué NO construir»: donde el prototipo va más allá (pagos, calificaciones…), se dice y se pregunta.

**Cotejo de esta spec con el prototipo.** Coincide: el mesero cierra la cuenta, confirma el pago, puede reabrir y marca la mesa limpia (`mesero.jsx`, detalle de mesa, líneas ~335–343 y ~563–568, y la lista «Por cobrar»); el total de la mesa muestra la propina (~532); las opciones de propina (`checkout-v2.jsx`, ~97–122). Difiere y se tomó una decisión: el prototipo muestra la propina al mesero sólo en la mesa `pagada` (Calvin pidió verla antes de validar, AC-37.6); la propina arranca preseleccionada en 15 % (Calvin decidió que sólo hay un valor por defecto si el comensal lo eligió en sus ajustes, AC-37.1); muestra un avance de cobro por teléfono de cada comensal (fuera, lectura 11 de la sección 0); y reutiliza el estado `alerta` para llamadas y demoras (se conserva aparte del estatus de actividad, lectura 10).

| En el prototipo | Qué hace la v1 |
|---|---|
| Checkout con «yo invito», invitar a uno o varios y montos (`checkout-v2.jsx`, `stitch/p05`) | Se toma como traspaso con aceptación; en la v1.1 (US-32), con el reparto del cargo ya preparado |
| Editor de horario por día (`admin-onboarding.jsx`) y «Horario» de los ajustes (`admin-ops.jsx`) | Se toma para US-38; una sola franja por día en la v1 |
| Edición de la orden por el mesero con permisos `addItems`, `removeItems`, `editQty`, `editPrice` y su pantalla en «Mi brigada» | v1.1 los tres primeros como permisos; `editPrice` **no entra** (el precio sale de la base, regla dura 4). La pantalla sería una opción extra de las pantallas compartidas |
| «Mis mesas / Todas» y reasignar mesas del capitán | **Choca** con «asignación de mesas por mesero». Calvin aceptó que no entre en la v1 |
| Pago con tarjeta, SPEI y efectivo; «propinas 100 % directas vía Carta» | **Choca** con «pagos o comisión». La v1 no cobra; la propina es sólo un cálculo en pantalla |
| Calificar platillos y al mesero, satisfacción y ranking | **Choca** con analytics y reputación del mesero: fuera |
| Pantallas propias del capitán C01–C08 (`capitan.jsx`: inicio con indicadores del turno, equipo o «Mi brigada», rendimiento, dispositivos, perfil) | **Choca** con «pantallas propias del capitán». En la v1 el capitán usa las pantallas del personal con opciones extra. **Si Calvin esperaba** el inicio con indicadores del turno o el rendimiento del equipo, no están en la v1 (analytics y reputación) |
| Invitar mesero con QR que expira en 24 h | **Choca** con «invitaciones por QR»: fuera |
| Solicitud de cambio del comensal al mesero (`modRequest`) | No está en el plan; se puede especificar después |

## 14. Fuera de alcance

- **QR de usuario para cuentas registradas:** no hay cuentas en la v1; quien vuelve a escanear aparece como persona nueva y el personal le pasa la cuenta (AC-31.7).
- **Planes y cobros de Carta:** los topes son ajustes por restaurante (§3).
- **Mesas de 32 personas:** el diseño se queda en 12.
- **Reportes de tiempos al restaurante:** US-35 sólo guarda las marcas.
- **Pagos en la app, tarjetas, datos de transferencia, comisión.**
- **Cobrar, guardar o repartir propinas:** nunca (LFT 346).
- **Asignar mesas a meseros y pantallas propias del capitán.** Una versión barata, «tomar mesa» (marca visual), queda para después.
- **Editar precios, descuentos y cortesías.**
- **Reabrir después de «pagada»:** el ciclo nuevo empieza tras la mesa limpia.
- **Juntar o cambiar de mesa a un grupo:** el grupo conserva su sesión original.
- **Notificaciones push al comensal.**
- **Cualquier cierre automático por reloj.**

## 15. Preguntas abiertas

**Ninguna.** [ACLARAR-6] (el dueño opera desde su panel), [ACLARAR-7] (la propina se declara y el personal la ve en el total a cobrar), [ACLARAR-8] (fuera de horario: pedir aprobación; el horario y las 2 h en rojo conviven) y [ACLARAR-9] (la propina por defecto se elige en los ajustes del comensal y se cambia hasta el último momento) quedaron decididas por Calvin, que aprobó la spec el 13 de noviembre de 2026. Las lecturas aprobadas están en la sección 0.
