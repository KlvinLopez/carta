# Entrada segura por QR: modelo de amenazas, opciones y diseños (A9, A10)

**Fecha:** 18 de diciembre de 2026 · **Quién:** sesión hija de investigación, a pedido de Calvin («busquemos algún ángulo nuevo, inclusive rehacer la dinámica […] la mejor solución posible para hacerlo lo más seguro») · **Estado:** propuesta. No cambia ningún documento vigente: lo que choca con uno va aparte, en §7 · **Tarjetas por decidir:** [`2026-12-18-entrada-segura-por-qr.tarjetas.json`](2026-12-18-entrada-segura-por-qr.tarjetas.json) (A11, A12, A13) · **Se compara siempre contra:** A9 (decidido el 18 de diciembre) y A10 (abierta), en `docs/plan/decisiones/registro.json`.

Cómo leer las cifras: **[código]** = sale del repositorio, con ruta y línea; **[fuente]** = fuente externa con enlace y fecha en §10; **[cálculo]** = aritmética sobre cifras con origen, con la cuenta a la vista; **[supuesto]** = juicio, y está en la lista de datos por conseguir (§8).

---

## Resumen (una página)

**La recomendación.** Que la foto del QR deje de ser una llave. El QR impreso enseña el menú, a cualquiera, al instante. Para **entrar a la mesa** hace falta una llave que sólo existe dentro del restaurante: el mesero, al pasar a saludar, toca «Dar entrada» y enseña su pantalla (un QR y seis cifras, por tres minutos); después, cualquiera que ya esté en la mesa mete al que llega tarde desde su propio teléfono, sin mesero. Es tu ejemplo («el QR sólo muestra el menú y el mesero te asigna a la mesa»), con una diferencia: el mesero da la entrada **una vez por mesa**, no por persona.

**Por qué ésta y no lo decidido en A9.**

1. **Es la única en la que el ataque no llega a nadie.** Con la foto, alguien desde su casa ve el menú y nada más: no abre mesas, no entra, no detiene la ronda, no pide, no llama al mesero, no ve quién está sentado. No hay solicitudes que rechazar ni puertas que se cierren, así que tampoco hay nada que el atacante pueda usar para dejar fuera a un comensal de verdad.
2. **A9 se rompe por cinco lados** cuando se le ataca en serio (§4.3 y §5): el primer golpe siempre entra, y entra cada día; quien se adelanta a una mesa vacía es el «anfitrión» y puede sacar a los comensales reales y aprobar las entradas; los rechazos correctos cierran la puerta también a tu amiga que llega tarde con datos móviles; se aprueba por un nombre que escribe quien pide; y el captcha lo pasa cualquier persona y, para un programa, cuesta de 1.20 a 2 dólares por cada mil intentos.
3. **Quien ataca decide cuándo se enciende el «modo protegido».** Por eso ese modo tiene que ser cómodo un sábado entero de todas formas. Y si lo es, vivir siempre en él quita el primer golpe y las mesas fantasma.
4. **Nunca más reimprimir un QR por una foto**, que es lo que menos querías. Y de paso se arregla algo de todos los días: quien sólo quería ver el menú ya no cuenta como comensal ni detiene la primera ronda.
5. **Es lo que hace la industria cuando se paga al final:** en Japón el personal emite un QR nuevo al sentar a cada grupo; otros hacen que el mesero active la mesa o acepte el primer pedido (§2). Los que no hacen nada cobran antes, y cobrar está fuera de la v1. No depende de ningún proveedor ni guarda nada del comensal.

**Lo que cuesta, sin adornos.** Hoy un grupo puede sentarse y mandar su orden antes de que el mesero pase; con esto, la primera ronda espera a que pase una vez (mientras tanto la gente ya va armando su orden en su teléfono). Al mesero le cuesta unos 20 segundos por mesa. Ese tiempo es un supuesto, no una medida: **por eso la propuesta es construirlo y medirlo en el piloto alternando días** con la versión cómoda (se entra con escanear mientras la mesa es nueva; la llave sólo para el que llega tarde o en una mesa que el personal marcó). Si pedir por teléfono cae más de lo aceptable, la versión cómoda queda de valor por omisión, con sus huecos dichos (§4.2). El mecanismo es el mismo en las dos: no se construye dos veces.

**Lo que sobra si eliges esto:** el captcha, el Wi-Fi como pase (alguien en la banqueta con la clave del letrero entraba a todas las mesas), las solicitudes a distancia, la puerta que se cierra, y marcar al atacante (A10: no se puede de forma confiable, y ya no hace falta).

**Lo que no cierra ningún diseño**, tampoco éste: alguien que está dentro del local y alcanza a ver la pantalla del mesero; un comensal de la mesa que le reenvía su pantalla a un amigo; y quien fue de la mesa, se fue sin cerrar su cuenta y pide desde su casa. Los tres tienen que estar o haber estado ahí, y para ellos van seis arreglos baratos que valen con cualquier diseño (§4.4): avisar a la mesa «Entró Comensal 5», que sacar a alguien lo confirmen dos de la mesa o el mesero, «No había nadie» al liberar, y que una comanda rara pida «Confirma en la mesa» antes de ir a cocina.

**Qué tienes que decidir** (tarjetas A11, A12 y A13): si la llave sustituye a lo decidido en A9 y cuándo se pide; qué piezas de A9 y A10 se dejan de construir; y cuáles de los seis arreglos de fondo entran.

**Cómo se hizo.** El modelo de amenazas sale del código (§1). Lo que hacen otros productos y los datos técnicos, de fuentes con enlace y fecha (§2 y §10). Los diseños los atacaron dos revisores independientes que no conocían mi conclusión, uno como atacante y otro como gerente en un sábado lleno; la primera versión de la llave se rompió por seis sitios y lo que aquí se recomienda es lo que quedó después (§5).

---

## 1. Modelo de amenazas, desde el código

### 1.1 Qué pasa hoy al escanear (hechos)

| Hecho | Dónde está |
|---|---|
| Escanear **es** entrar: la pantalla llama a `entrar` al montarse, sin ningún toque de la persona | `frontend/src/comensal/entrada/useEntrada.ts:174-177` |
| En una mesa libre y en horario, ese escaneo **abre la mesa** (crea `sesion_grupal`) y crea al primer miembro, «Comensal 1», con `rol = "host"` | `app/services/entrada.py:299-319` y `:361-376`; `app/services/sesion.py:355-373`; AC-29.1 |
| «host» es sólo una etiqueta: hoy no da ningún poder sobre los demás | no existe código que lo use (búsqueda de `anfitri`, `host`, `sacar` en `app/` y `frontend/`) |
| En una mesa abierta, quien escanea entra directo como «Comensal N»; nadie escribe un nombre | `app/services/entrada.py:947-951`; `sesion.py:367-371` |
| Los demás **no reciben aviso** de que alguien entró: sólo cambian los avatares y «N de M listos» | no existe (búsqueda de toast, «entró», «se unió» en `frontend/src/comensal/`) |
| Todo miembro ve el alias de los demás y **la orden completa de cada uno, con sus notas**, antes de enviarse | `app/services/sesion.py:566-600` |
| Tope: 12 comensales por mesa (ajuste), 36 filas por sesión contando retirados | `sesion.py:101`; `entrada.py:140` y `:322-339` |
| Tope por red: 6 personas nuevas por red y mesa cada 600 s, **por worker**; con los 2 workers de la imagen, hasta 12 | `app/core/config.py:189-190`; `app/services/tope_entradas.py:16-24`; `Dockerfile:105` |
| Límite de tasa de `entrar`: 600 por minuto por IP y worker; el borde pone 300 peticiones por 10 s por IP | `app/api/publico/limites.py:7`, `:11` y `:64` |
| **Ronda 1:** la comanda sale cuando **todos** los miembros que siguen pidiendo confirmaron (o tocaron «No voy a pedir»). Un miembro que no hace nada la detiene, **sin plazo** | `app/services/orden.py:852-858`; AC-12.1, AC-11.5 |
| **Rondas siguientes:** sólo cuentan quienes tienen platillos; **un solo miembro que confirma genera él solo una comanda** | `app/services/orden.py:855-856`; AC-29.2 |
| Cuánto cabe en una orden: hasta 99 por platillo y **sin tope de platillos distintos**; nota de 140 caracteres | `app/schemas/orden.py:17-18` y `:29`; no existe un máximo de ítems |
| La comanda llega **sólo al teléfono del personal** (o al panel del dueño). No hay pantalla de cocina ni impresión | no existe en `app/` ni en `frontend/` |
| «Llamar al mesero»: una por minuto por mesa (A7 la sube a 3 min) | `app/services/llamadas.py:41` |
| Solicitudes de entrada (entrada cerrada, 2 h en rojo, fuera de horario, tope por red): 5 pendientes por mesa, 20 por restaurante, 10 min de vida, con un alias que escribe quien pide | `app/services/entrada.py:258-267` y `:954-1014`; AC-33.4 |
| Ningún reloj cierra una mesa: una mesa abierta por un fantasma sigue abierta hasta que el personal la libera; se pone roja a los 40 min y a los 160 min quien escanea deja solicitud | AC-30.2; `app/services/entrada.py:384-395`; `app/db/models.py:1050-1061` |
| El personal puede: quitar a un miembro sin cargos, cancelar platillos antes de «Atender», mandar la ronda sin esperar, cerrar la entrada (capitán o dueño), liberar la mesa. **No existe** un motivo «No había nadie» | `app/services/correcciones.py:180` y `:285`; `app/services/orden.py:994`; `entrada.py:1328`; `app/services/ciclo.py:815`; Spec 001 §5 |
| No existen modo protegido, captcha ni comparación de Wi-Fi | búsqueda de `protegid`, `turnstile`, `wifi` en `app/` y `frontend/` (sólo comentarios) |

### 1.2 Qué ve el personal antes de que algo llegue a la cocina

1. En la lista de mesas: «Mesa 7 · **Comanda lista**» con «N de M listos», y un sonido de dos tonos que se resalta 10 s (`frontend/src/personal/estado.ts:14`, `Mesas.tsx:117`, `usePiso.ts:44`).
2. Al abrir la mesa: la tarjeta «Comanda N · Nueva», con los platillos **agrupados por alias** («Comensal 5: 3 × arrachera — sin cebolla») y el total estimado. La tarjeta **no dice cuántas personas hay en la mesa**: el dato viaja (`ComandaOp.num_comensales`, `app/schemas/personal_op.py:197`) pero la pantalla no lo pinta (`frontend/src/personal/DetalleMesa.tsx:674-725`).
3. Toca **«Atender»** y lleva o dicta el pedido a la cocina. Antes de ese toque puede cancelar platillos (AC-31.5); después ya no.

**Lo que esto significa:** el mesero ya es una compuerta humana entre el teléfono y la cocina, y eso es lo que hoy impide que se cocine para una mesa **vacía** (si mira la mesa antes de tocar «Atender»). No impide lo otro: una comanda falsa **de una mesa que sí tiene gente** se ve igual que una verdadera, y con Carta el mesero ya no pasa por la mesa a tomar la orden. La Spec 001 §10 lo acepta por escrito: «Una comanda falsa puede llegar a cocina antes de verse».

### 1.3 Atacantes

| | Quién | Con qué cuenta |
|---|---|---|
| **T1** | El bromista con una foto | Un teléfono, la foto del QR de una mesa, ventana privada y modo avión; insiste días |
| **T2** | El que automatiza | Guiones, proxies residenciales y móviles, servicios que resuelven captchas |
| **T3** | El excomensal que vuelve | Estuvo ahí (quizá hoy): conoce el flujo, los nombres del personal y de su grupo, tiene la foto |
| **T4** | El competidor | Fotografió **todas** las mesas en una visita; varias personas y guiones; quiere arruinar un sábado |
| **T5** | El que está dentro | Otra mesa, la barra, o el vecino al alcance del Wi-Fi, con la foto de una mesa que no es la suya |

(Un comensal de la mesa que le pasa el enlace a un amigo no es un atacante: es de la mesa y responde por lo que pida.)

### 1.4 Qué puede hacer cada uno hoy, y cuánto daña

El daño se mide en tres monedas: **dinero** (comida preparada para nadie: se pierden los insumos y el tiempo de cocina), **tiempo** (del mesero y de los comensales reales) y **confianza** (privacidad de la mesa; el dueño que apaga Carta). No hay en el repositorio un precio medio de platillo ni un costo de insumos (`docs/research/2026-09-19-huecos-abiertos.md` §3.1 documenta que no existe un ticket promedio oficial): el daño en pesos queda como dato por conseguir (§8, D8).

| # | Qué hace con la foto (paso a paso) | Quién puede | Daño | Qué lo frena hoy |
|---|---|---|---|---|
| a | **Entra a una mesa ocupada.** Abre el enlace; ya es «Comensal 5». Ve los alias y lo que pide cada quien, en vivo | T1–T5 | **Confianza:** alguien de fuera mira la mesa (quién está, qué come, las notas) | Nada: nadie recibe aviso |
| b | **Detiene la ronda 1.** Entra y no hace nada: la mesa se queda en «4 de 5 listos» sin plazo | T1–T5 | **Tiempo:** la mesa espera hasta que alguien llama al mesero y éste manda la ronda o quita al fantasma | Lo destraba el personal (`orden.py:994`, `correcciones.py:180`) |
| c | **Pide comida para nadie, mezclada en la ronda 1.** Entra antes de que la mesa confirme, agrega platillos, confirma. La comanda sale con todo junto | T1–T5 | **Dinero:** lo que pidió se cocina si nadie lo nota; después, una cuenta que nadie paga y que impide cerrar la mesa en orden (AC-29.10) | Que la mesa lo vea en «N de M» o que el mesero lea los alias |
| d | **Pide comida para nadie, él solo, después de la ronda 1.** Toca «No voy a pedir» (o entra después), espera, agrega y confirma: si nadie más tiene platillos sin confirmar, **sale una comanda sólo suya**, cuantas veces quiera, con hasta 99 de cada platillo | T1–T5 | **Dinero, el caso más caro:** la mesa tiene gente, la comanda se ve normal y el mesero la pasa a cocina | Sólo que el mesero dude del alias |
| e | **Abre una mesa vacía** (en horario). Queda «abierta, 0 de 1 listos»; si además confirma platillos, sale una comanda de una mesa vacía | T1–T5 | **Tiempo:** el mesero mira la mesa y la libera (dinero sólo si toca «Atender» sin mirar). El grupo real que llegue después **cae en la sesión del fantasma** (casos a–d) | El vistazo del mesero; el horario de madrugada |
| f | **Abre todas las mesas a la vez** | T4, T2 | **Tiempo:** el piso miente (20 mesas «abiertas»); liberar una por una. A los 160 min sin acciones, los grupos reales dejan solicitud en vez de entrar | Liberar; regenerar los QR (reimprimir) |
| g | **Llama al mesero** cada minuto desde cada mesa en la que esté | T1–T5 | **Tiempo:** un viaje del mesero por llamada | El enfriamiento por mesa (60 s; 3 min con A7) |
| h | **Llena la mesa:** 6 entradas por red cada 10 min (12 con 2 workers), más con modo avión, hasta los 12 lugares | T1 con paciencia, T2 | **Tiempo y servicio:** los que llegan leen «mesa llena»; la ronda 1 detenida por 11 fantasmas | El tope por red los manda a solicitud; quitar uno por uno |
| i | **Llena los topes de solicitudes** de una mesa con la entrada cerrada (5) o del restaurante (20, con 4 mesas): escribe 5 nombres cada 10 min | T1, T2, T4 | **Servicio:** el comensal real lee «mesa ocupada, habla con tu mesero»; el personal ve hasta 20 tarjetas falsas | La caducidad de 10 min y el límite de tasa |
| j | **Se hace pasar por alguien** en una solicitud («Carla», «Mamá») para que la aprueben | T3 sobre todo | Entra con la bendición del personal | Nada: se aprueba por el nombre |

### 1.5 Lo que enseña el modelo

1. **El daño en dinero pasa por un solo punto: la comanda de una mesa con gente** (casos c y d). Lo demás cuesta tiempo. Por eso el objetivo no es «que nadie de fuera vea el menú», sino **que nadie de fuera pueda ser miembro de una mesa viva**.
2. **Quien abre la mesa manda.** Si el primero que escanea es de fiar, el resto se puede colgar de él; si el primero es el atacante que se adelantó (caso e), cualquier poder que se le dé al «anfitrión» (sacar gente, aprobar entradas: A9) queda en manos del atacante.
3. **Todo canal que llegue a una persona desde fuera se puede saturar** (solicitudes, llamadas, avisos), y **todo bloqueo automático se puede usar para dejar fuera a un inocente**. El repositorio ya aprendió esto con el PIN del personal: el bloqueo progresivo dejaba «a cualquiera, desde su casa, dejar sin entrar a una mesera a mitad del servicio» (`docs/mvp/adr/ADR-019-aparatos-del-personal.md`, Contexto), y la respuesta fue que el teclado dejara de verse desde fuera, no un bloqueo mejor.
4. **Ver no hace daño; ser miembro sí.** El menú ya es público por `slug` (`GET /p/menu/{slug}`, sin cookie). Hoy escanear convierte en miembro a quien sólo quería mirar, y ese miembro detiene la ronda 1 aunque sea honesto (por eso existen «No voy a pedir» y «mandar la ronda»).

---

## 2. Qué hacen los productos reales (consultado el 18 de diciembre de 2026)

El problema tiene nombre en la industria: en Japón, «いたずら注文» (pedido de broma); un proveedor español lo dice así: «¿Cómo vamos a evitar que algún graciosillo se lleve un QR y pida desde su casa?» (Qamarero, 8 de julio de 2025 [F1]). Y tiene casos: en Pekín, en febrero de 2022, una mesa recibió pedidos por más de 3 millones de yuanes y el restaurante tuvo que desactivarla [F2]; en Kunming, en noviembre de 2023, más de 600,000 yuanes, y el local cambió el número de mesa [F3]. Las fuentes completas están en §10; **†** marca una cita tomada del fragmento del buscador porque la página no se dejó leer.

| Dónde ponen el ancla | Quién lo hace | Qué dice la fuente |
|---|---|---|
| **Pagar o preautorizar la tarjeta antes de cocina** | GoTab, me&u, Square, Toast (opcional) | GoTab: «we will "pre-authorize" your card for the value of the items in your first order» [F4]. me&u †: «we place a pre-authorisation for that amount» [F5] |
| **El personal emite un QR nuevo en cada visita** (impreso al sentar) y la dirección muere al cobrar | USEN, Tap&Order, Ubiregi, Airレジ, Smaregi (Japón); Eats365 (Hong Kong) | USEN: emitir un QR por cliente; al cobrar la mesa, la URL del pedido se invalida [F6]. Eats365: «Unlike Static QR Codes, which can be copied and used remotely, Dynamic QR Codes change regularly» [F7] |
| **El personal activa la mesa** antes de que el QR fijo acepte pedidos | Bank of America POS; Smaregi con QR fijo (registro de llegada en la app del mesero) | «A table must be in Held status before it can accept orders through QR code ordering» [F8] |
| **Un PIN de la mesa** junto al QR fijo | Smaregi † (lo fija el primer comensal); まかせてタッチ (en desarrollo) | «PINコード入力などによる認証で、いたずら注文を抑止» (autenticar con un PIN para frenar los pedidos de broma) [F9] |
| **El personal acepta el primer pedido** (o todos) | Qamarero, Lightspeed, Meituan con pago al final | Qamarero: «la primera comanda tiene que ser aceptada por el personal de sala» [F1]. Lightspeed: «the order is pending and needs to be confirmed by the restaurant» [F10]. Meituan †: pagar al final exige fijar un tope de importe para aceptar solo [F11] |
| **El QR fijo sólo vale para el primer pedido**; después, el del ticket | QR Order (Japón) | [F12] |
| **Ubicación** (radio de 100 a 500 m, con permiso) | funfo, Menuthere, mini-programas chinos | Menuthere admite hasta 150 m de margen sobre el radio [F13] |
| **Un QR que rota en una pantalla** de la mesa | SOLUM (etiqueta de tinta electrónica) | «Prevent phishing with periodically rotating dynamic QR codes» [F14] |
| **Nada documentado** | Toast (cuenta sin tarjeta), sunday (modo híbrido), Menu Tiger | Toast: «A credit card is not required to place an order» [F15] |

**Lo que sale de aquí:**

1. **Quien cobra al final se ancla en el acto de sentar**: una persona del local emite la llave o activa la mesa. Ninguno de los que encontré lo resuelve con captcha ni reconociendo al atacante.
2. **El QR fijo se vende como ahorro de trabajo, con el aviso del riesgo al lado.** Airレジ †: si el QR impreso se filtra, puede haber pedidos desde fuera del local; el remedio es renovarlo y reimprimir [F16]. Es exactamente la fricción que Calvin no quiere.
3. **Pagar antes quita la pérdida, no la molestia.** En Wetherspoon (Reino Unido) se paga antes, y aun así la gente pide a mesas ajenas desde lejos; el control acabó siendo humano [F17]. Para Carta, donde pagar está fuera de la v1 («Qué NO construir»), el ancla tiene que ser **la presencia**, atestiguada por alguien que está en la sala.
4. **La ubicación es disuasión, no prueba**: radios de cientos de metros, permiso obligatorio. Calvin ya la descartó.
5. **Cuánto pasa de verdad:** el único proveedor que lo cuantifica en público, Qamarero, dice que ocurre muy poco [F1]; los casos de China muestran que cuando ocurre puede ser enorme. No hay una frecuencia medida: es un riesgo de cola, raro y caro, y así hay que tratarlo (la defensa no debe costarle a cada mesa más de lo que el ataque le cuesta a una).
6. **No encontré a nadie que use lo que aquí se propone como pieza central** (una llave de minutos que alguien de la sala enseña en su pantalla: el mesero al sentar al grupo y, después, cualquiera de la mesa; sin impresora). Lo más cercano son el QR por visita de los japoneses, que sí necesita impresora, y el PIN de Smaregi. Es una idea sin validar en campo: por eso el piloto la mide (§8).

---

## 3. Las piezas, una por una

Cada pieza se evalúa sola; los diseños de §4 son combinaciones. «Frena» y «no frena» se refieren a los atacantes de §1.3 y a los casos a–j de §1.4.

### 3.1 Qué frena cada una y qué pasa cuando falla

| Pieza | Frena | No frena | Cuando falla… |
|---|---|---|---|
| **Hoy:** entrada directa, tope por red, cerrar la entrada a mano | El error honesto; a quien insiste desde una sola red | Todo §1.4, la primera vez y las siguientes | …deja pasar |
| **A9 (decidido):** modo protegido, Wi-Fi, captcha, solicitud al anfitrión, puerta que se cierra más cada vez | A T1 **después** del primer golpe; guiones sin presupuesto | El primer golpe de cada día; al que se adelantó y es «anfitrión» (§1.5, punto 2); el nombre suplantado (caso j); T5 por el Wi-Fi; T2 paga el captcha | …pide ayuda. Pero la puerta que se cierra deja fuera también al comensal real con datos móviles |
| **A10:** marca firmada en el navegador y castigo por red | A quien no sabe abrir una ventana privada | Ventana privada (la cookie no se conserva [F18]); modo avión; con IPv4 móvil, la dirección es de muchos [F19] | …deja pasar al atacante o castiga a un inocente |
| **Wi-Fi del local** (se compara la dirección pública) | A todo el que está lejos | T5 (dentro o al alcance, con la clave del letrero). Y falla hacia el otro lado con el relevo privado de iCloud en Safari [F20], con datos móviles y cuando cambia la dirección del local (Telmex Negocio: «IP Dinámica» [F21]) | …tiene que haber otra vía: nunca puede ser la única |
| **Captcha** (Turnstile; en iPhone, Private Access Tokens) | Guiones ingenuos | A las personas (T1, T3, T5). A T2: resolver 1,000 cuesta de 1.20 a 2 dólares [F22]. El token de Apple prueba «un aparato real», no «está en el restaurante» [F23]; en Android no hay equivalente en producción [F24] | …o bloquea al honesto o deja pasar |
| **Ventana de tiempo** (entrada libre N minutos tras abrir) | Al que prueba a ciegas, casi siempre | Al guion que pregunta cada minuto; al que acierta la hora pico; al que se adelantó | …deja pasar dentro de la ventana |
| **El mesero abre la mesa** (sin llave): el QR sólo da el menú hasta que abre | Mesas fantasma (casos e, f); nada de una mesa sin abrir llega al personal | Entrar con la foto a una mesa **ya abierta**, toda su vida (casos a–d, g, h) | …pide ayuda: sin mesero no se pide por teléfono |
| **Llave de mesa, tecleada:** un código corto que alguien de la sala **enseña en su pantalla** unos minutos (el mesero al sentar; después, quien ya entró) | A T1–T4: no están en la sala. Adivinar 6 cifras con 5 intentos: 5 de 1,000,000 = 0.0005 % por vez **[cálculo]**. A T3 en cuanto su mesa se limpia | A T5 si alcanza a ver esa pantalla; al cómplice que lo manda por mensaje. Un guion puede gastar los 5 intentos y **apagar el código** (queda el QR en pantalla; §5, ataque 2) | …pide ayuda a alguien que está a un metro (un compañero de mesa o el mesero) |
| **Llave de mesa, escaneada:** QR en esa misma pantalla (enlace firmado de minutos) | Lo mismo; no se puede adivinar ni apagar | La captura de pantalla que un cómplice manda a tiempo | …pide ayuda |
| **Solicitud con nombre** que aprueba el anfitrión o el mesero | Entrar sin permiso | Saturar el canal (casos i); suplantar el nombre (j); si el anfitrión es el atacante, él aprueba | …pide ayuda, por un canal que se llena desde fuera |
| **El mesero acepta la primera comanda** (de la mesa o de cada miembro) | Comida para una mesa vacía; con suerte, platillos de más | Entrar, mirar, detener la ronda, llamar, llenar la mesa; la comanda falsa de una mesa con gente se ve igual | …depende de que el mesero mire |
| **Ver no es entrar** (el escaneo no crea un miembro; lo crea «Unirme») | Por sí sola, a nadie; quita a los «fantasmas honestos» que sólo miraban | Al que toca «Unirme» | — |
| **Código del día** en un pizarrón | A quien no pasó hoy por el local | T3 el mismo día, T5, la foto del pizarrón | …pide ayuda |
| **NFC con dirección de un solo uso** (NTAG 424 DNA) | Todo lo remoto: cada toque firma una dirección distinta que verifica el servidor propio [F25] | Toques «guardados» sin usar, hasta que alguien toca después; teléfonos sin NFC | …necesita la llave como respaldo |
| **QR que rota** (pantalla de tinta electrónica) o **QR por visita** impreso | Todo lo remoto; es la respuesta de la industria [F6][F7][F14] | — | …necesita impresora o pantalla en cada mesa |
| **Ubicación** | Al remoto perezoso | Al guion que la falsea; al que está a 150 m | Calvin la descartó |
| **Pagar o preautorizar** | La pérdida en dinero | La molestia [F17] | Fuera de la v1 |
| **Regenerar el QR** | Esa foto, para siempre | La siguiente foto | Reimprimir: lo que se quiere evitar |

### 3.2 Qué cuesta cada una

| Pieza | Comensal | Mesero | Datos personales (regla dura 10) | Proveedor (ADR-012) | Menú en 3 s (AC-01.1) | Alcance y choques |
|---|---|---|---|---|---|---|
| Hoy | Nada | Nada hasta el ataque; después quitar, liberar, aprobar; el dueño reimprime | Ninguno | Ninguno | Igual | — |
| A9 | En modo protegido y sin Wi-Fi: nombre, captcha y esperar a que lo aprueben; con la puerta cerrada, esperar o pedir la clave del Wi-Fi | Un toque por solicitud, verdadera o falsa | La IP sólo en memoria; la marca vive en el teléfono | **Cloudflare Turnstile**: un proveedor nuevo en el camino de entrada | Igual (sólo en modo protegido) | Spec y ADR; seis mecanismos |
| A10 | Nada, salvo el inocente castigado | Nada | La IP en memoria | Ninguno | Igual | — |
| Wi-Fi | Conectarse (pedir la clave) | Nada; el dueño registra la red y la mantiene | Se guarda la red **del restaurante**; la del comensal sólo se compara en memoria | Ninguno | Igual | Spec y ADR |
| Captcha | Casi siempre invisible | Nada | Lo que Cloudflare vea del navegador | **Cloudflare** | Igual si no va en el camino del menú | ADR |
| Ventana | Nada dentro; otra vía fuera | Nada | Ninguno | Ninguno | Igual | Spec |
| El mesero abre | Esperar al mesero para pedir (el menú se ve ya) | Un toque por sentada | Ninguno | Ninguno | Igual | **Choca** con AC-29.1 y ADR-017 punto 1 (§7) |
| Llave de mesa, tecleada | 6 cifras una vez (≈ 6 s; 15 s un adulto mayor **[supuesto]**) | Enseñar su pantalla una vez por mesa (≈ 3 toques y 20 s **[supuesto]**), o nada si alguien de la mesa ya entró | Ninguno | Ninguno | Igual: el menú va primero y la llave sólo al unirse | **Choca** con la alternativa descartada del ADR-017 (§7) |
| Llave de mesa, escaneada | Apuntar la cámara a otra pantalla (≈ 12 s **[supuesto]**) | El mismo gesto | Ninguno | Ninguno | Igual | Spec |
| Solicitud con nombre | Nombre y espera | Un toque por persona; en una mesa de 8, siete | El alias (ya existe) | Ninguno | Igual | Ya existe (AC-33) |
| Aceptar la primera comanda | Nada | Ya lo hace («Atender»); por miembro serían N toques y un viaje | Ninguno | Ninguno | Igual | Spec |
| Ver no es entrar | Un toque («Unirme») o ninguno si es al agregar el primer platillo | Nada | Menos filas | Ninguno | Igual o mejor | Spec (AC-29.1, AC-12.1) |
| Código del día | 4 dígitos | El dueño lo escribe cada día | Ninguno | Ninguno | Igual | Spec |
| NFC | Acercar el teléfono | Nada; el dueño compra y pega etiquetas | Ninguno | Etiqueta de NXP, verificada en servidor propio | Igual | Hardware: de 0.72 a 0.92 euros por etiqueta [F26], más programarlas. Fuera de la v1 |
| QR que rota / por visita | Nada | Entregar el ticket, o nada con pantalla | Ninguno | Pantalla (≈ 100 dólares por mesa, cifra de prensa [F27]) o impresora | Igual | Hardware. Fuera de la v1 |

### 3.3 Lo que la matriz deja claro

- **Sólo tres piezas valen contra quien está lejos sin abrir un canal que él pueda saturar:** la llave tecleada, la llave escaneada (las dos salen de una pantalla que está en la sala) y el hardware de mesa. Las tres prueban lo mismo: *alguien en la sala te dio algo que sólo existe ahí*. El Wi-Fi prueba «está en el edificio o cerca», que es menos; el captcha y la marca no prueban presencia.
- **El hardware es la versión sin fricción y queda para después.** NFC o un QR que rota le quitarían el código al comensal; no caben en la v1 y no hacen falta para cerrar el problema.
- **«El mesero abre la mesa», sin llave, no basta:** impide las mesas fantasma, pero una mesa abierta sigue aceptando la foto toda su vida. Y **la llave, sin que alguien de fiar abra la mesa, tampoco:** el que se adelanta la abre y la llave nace en su teléfono. Hacen falta las dos cosas juntas: **una persona del local da la primera llave; la mesa da las siguientes.**

---

## 4. Los diseños

Tres diseños completos, de más a menos seguro. Los dos primeros comparten el mismo mecanismo (la llave de mesa) y sólo cambian **cuándo** se pide; el tercero es A9 tal como está decidido, para comparar.

### 4.1 Diseño 1 — «El mesero da la entrada» (recomendado)

**La regla, en una frase:** a una mesa sólo se entra por un gesto de alguien que ya está en la sala. El QR impreso enseña el menú y nada más.

**Piezas**

1. **QR impreso, fijo y sin valor para quien lo fotografía.** Identifica la mesa y abre el menú. Por sí solo no crea nada en el servidor: ni mesa abierta, ni miembro, ni aviso. Como ya no es una llave, **nunca hace falta regenerarlo por una foto**.
2. **Ver no es entrar.** Quien escanea ve el menú y puede ir **armando su orden en su teléfono** (se guarda sólo ahí). No es miembro, no aparece en «N de M listos» y no detiene a nadie.
3. **«Dar entrada» (el mesero).** En su app toca la mesa y «Dar entrada». Su pantalla enseña, durante 3 min **[supuesto]**, un **QR** y un **código de 6 cifras**, y cuenta «Entraron 3 de 4». Admite tantas personas como lugares tiene la mesa (`mesa.capacidad`, 4 por omisión, `app/db/models.py:476`; se ajusta con − y +). La mesa **se abre cuando entra la primera persona**, no al tocar el botón: si nadie entra, no queda nada que limpiar.
4. **«Agregar a alguien» (cualquier miembro).** El que llega tarde no necesita al mesero: un compañero toca «Agregar a alguien» y su pantalla enseña un QR y un código de 6 cifras, para **una** persona, por 2 min **[supuesto]**. Durante los 3 min del gesto del mesero, quien ya entró ve también ese mismo código, para pasarlo a su mesa.
5. **Entrar.** El comensal toca «Unirme a la mesa» (o «Enviar mi orden», que lo pide) y teclea las 6 cifras, o apunta la cámara del teléfono al QR de la otra pantalla. Lo que traía armado sube con él. El QR de un miembro mete a **su** mesa, se haya escaneado el acrílico que se haya escaneado (mesas juntadas o cambiadas).
6. **Códigos equivocados.** 5 intentos por gesto **[supuesto]**; al agotarse, ese gesto sigue valiendo **sólo por QR**. Nada se bloquea y nadie recibe una alerta. La pantalla de quien no es miembro es **siempre la misma** (no dice si la mesa está abierta ni si hay un gesto en curso), y la respuesta a un código equivocado también.
7. **Nada de fuera llega a una persona.** No hay solicitudes a distancia, ni avisos «alguien quiere entrar», ni captcha, ni puerta que se cierre. Quien no tiene llave sólo puede ver el menú.
8. **Anfitrión.** Es la primera persona que entra con el gesto **del mesero** (la que tenía la pantalla delante), no «el primero que escaneó».
9. **A la mesa se le avisa:** «Entró Comensal 5», con «No lo conozco» (§4.4).

**Paso a paso**

| Quién | Qué hace | Pasos de más frente a hoy |
|---|---|---|
| **Comensal (el primero de la mesa)** | Escanea, ve el menú, va eligiendo. Cuando el mesero enseña su pantalla, teclea 6 cifras o apunta la cámara. Su orden sube; confirma | Uno: la llave. Y **esperar la primera pasada del mesero** para poder enviar (mientras, elige) |
| **Los demás de la mesa** | Lo mismo, con la pantalla del mesero o la de quien ya entró | Uno |
| **El que llega tarde** | Un compañero toca «Agregar a alguien» y le enseña su pantalla | Uno para él, un toque para el compañero; **sin mesero** |
| **El que sólo quiere ver el menú** | Escanea y lee | Ninguno. Y deja de detener la ronda 1, que hoy detiene |
| **Mesero** | Al pasar a saludar: mesa → «Dar entrada» → enseña la pantalla | ≈ 3 toques y 20 s por sentada **[supuesto]**. A cambio, no toma la orden a mano, y no recibe solicitudes ni mesas fantasma |
| **Dueño** | Nada. En Ajustes puede cambiar a «Cómodo» (Diseño 2). Cambia el texto del acrílico | No vuelve a reimprimir por una foto |
| **Atacante con la foto** | Ve el menú. Teclea cifras: «Ese código no es». Nadie se entera | — |

Texto del acrílico **[propuesta del ataque operativo]**: «1. Escanea y ve la carta. 2. Para pedir desde tu teléfono, tu mesero te da la entrada a tu mesa. 3. ¿Prefieres pedirle de palabra? Con gusto.»

**Qué le queda al atacante**

| Atacante | Lo máximo que logra | Qué le cuesta |
|---|---|---|
| T1 (bromista) | Ver el menú | — |
| T2 (guion) | Gastar los 5 intentos de cada gesto para que esa mesa entre por QR en vez de teclear. Acertar: 0.0005 % por gesto **[cálculo]** | Mantener un guion sobre cada mesa todo el día, sin ver ningún efecto |
| T3 (excomensal) | Si **sigue siendo miembro** de una mesa que no se ha limpiado, pedir desde casa (§5, ataque 5): es su cuenta | Nada; lo frena «Confirma en la mesa» (§4.4) y limpiar la mesa |
| T4 (competidor) | Lo de T2, en todas las mesas | Lo mismo, por veinte |
| T5 (el que está dentro) | Entrar si alcanza a ver la pantalla del mesero en esos 3 min: ocupa un lugar y a la mesa le sale «Entró Comensal 5» | Estar ahí, a la vista |
| Cómplice en la mesa | Meter a alguien de fuera reenviando su pantalla: uno por gesto | Es de la mesa: responde por lo que se pida |

**Cuando algo falla, falla a la vista y hacia pedir ayuda:** si el mesero no pasa, la mesa sabe que no ha enviado nada y lo llama o le pide de palabra, como en un restaurante sin Carta. Si su teléfono muere, da la entrada cualquier otro aparato autorizado o el dueño desde su panel. Lo que **no** cambia con un ataque en curso es la operación: el ataque operativo estimó, para un sábado de 45 sentadas con alguien insistiendo sobre 3 mesas, unos 15 toques y 2 minutos de más para el mesero en toda la tarde **[supuesto]**, y ninguna molestia para las mesas reales.

**El costo real de este diseño**, sin adornos: hoy un grupo puede sentarse y enviar su orden **antes** de que el mesero pase; con el Diseño 1, la primera ronda espera a que pase una vez (el ataque operativo supuso 4 minutos de mediana y 10 en hora pico **[supuesto]**). Armar la orden mientras tanto quita casi toda esa espera si el mesero llega antes de que la mesa termine de elegir. Si no llega, la gente le pedirá de palabra y Carta se queda en «carta digital» para esa mesa. Eso es lo que hay que medir antes de dejarlo fijo (§8).

### 4.2 Diseño 2 — «Cómodo, con la llave de respaldo»

**La regla:** se entra con sólo escanear, como hoy, mientras la mesa es nueva; la llave aparece después y cuando alguien del local levanta la mano.

1. El primer escaneo abre la mesa y los siguientes entran directo (**cero pasos de más**), hasta que el personal **atiende la primera comanda** de esa mesa o pasan 20 min **[supuesto]**. Desde ahí la mesa se cierra sola: quien llega entra con «Agregar a alguien» de un compañero (Diseño 1, pieza 4). A los miembros se les avisa: «Quien llegue ahora entra desde tu pantalla».
2. **Ver no es entrar** también aquí: se es miembro al tocar «Unirme» o al enviar la primera orden, no al escanear.
3. Una mesa pasa al Diseño 1 **completo** (también para abrirla) sólo por una señal **de una persona del local**: el mesero libera con «No había nadie», confirma un «No lo conozco», o lo enciende con un toque (una mesa o todo el restaurante). **Se queda así** hasta que el dueño la regrese: una foto filtrada no deja de estarlo al cierre del día.
4. Los códigos equivocados y el tope por red **no** encienden nada: son señales que el atacante produce cuando quiere (§5, ataque 7).
5. Quien abrió la mesa escaneando **no** es anfitrión con poderes: pudo ser el que se adelantó.

**Lo que este diseño no cierra, y hay que aceptarlo por escrito si se elige:**

- **El que se adelanta.** Con la foto, abre la mesa vacía en hora pico; el grupo real que se sienta en los siguientes 20 min entra a esa sesión sin notarlo; él toca «No voy a pedir» y más tarde pide solo (casos c y d de §1.4). Se le puede ver («Entró…», «5 teléfonos en la mesa»), no impedir.
- **El que entra en la ventana** de una mesa real recién abierta.
- **El atacante decide cuándo el restaurante opera con llave:** basta con abrir mesas vacías para que el mesero las libere con «No había nadie». Es decir, **el local tiene que poder trabajar un sábado entero en el Diseño 1 de todos modos**.

### 4.3 Diseño 3 — A9 como está decidido

Modo protegido tras la primera señal; en modo protegido, Wi-Fi o captcha con solicitud al anfitrión, de una en una; cada rechazo cierra la puerta por más tiempo; se apaga al cierre del día.

Los dos ataques independientes lo rompieron por cinco sitios (detalle en §5):

1. **El primer golpe es gratis, cada día.** Nada está encendido cuando llega; al día siguiente, otra vez.
2. **El anfitrión puede ser el atacante.** Abre la mesa vacía, saca a un comensal real (eso enciende el modo protegido), manda solicitudes propias desde una ventana privada y las rechaza: la puerta queda cerrada por horas y las solicitudes de la familia le llegan a él.
3. **Los rechazos correctos son un candado.** Sin ser anfitrión: cuatro solicitudes falsas bien rechazadas cierran la puerta una hora, y la amiga que llega con datos móviles lee «Espera unos minutos o conéctate al Wi-Fi».
4. **Se aprueba por un nombre que escribe quien pide** (suplantar a «Beto, ya llegué»; y es texto libre de internet en el teléfono de un comensal).
5. **El captcha no estorba a nadie que importe:** una persona lo pasa; un guion paga de 1.20 a 2 dólares por cada mil [F22].

Si se arreglan esos cinco puntos (que el anfitrión no decida solo, comprobar un número que se ve en el teléfono de quien pide en vez de un nombre, quitar la puerta que se cierra, protección que no se apaga sola, y que el Wi-Fi no sea un pase), lo que queda **es el Diseño 2**: la comprobación del número convierte la solicitud a distancia en un gesto dentro de la sala, y el captcha se queda sin trabajo.

### 4.4 Seis arreglos de fondo (valen con cualquiera de los tres)

| # | Arreglo | Qué cierra |
|---|---|---|
| 1 | **Ver no es entrar** | El «fantasma honesto»: quien sólo miraba el menú y detenía la ronda 1 (hoy pasa sin ningún atacante) |
| 2 | **«Entró Comensal 5»** a toda la mesa, con «No lo conozco» | Entrar sin que nadie lo note (casos a, c, d) |
| 3 | **Sacar a alguien lo confirman dos de la mesa, o el mesero**; un comensal solo, no. «No lo conozco» de uno solo avisa al mesero | La captura del anfitrión, en los tres diseños |
| 4 | **«No había nadie»** como motivo al liberar, y la mesa queda marcada hasta que el dueño la regrese | Repetir el ataque al día siguiente |
| 5 | **«Confirma en la mesa»** en la tarjeta de una comanda fuera de lo normal: de una sola persona después de la primera ronda y por encima de un tope **[supuesto; se fija con el piloto]**; y un tope de platillos por orden (hoy caben 99 de cada uno, sin tope de renglones) | El caso más caro (d) y al miembro que ya se fue. Es el control que usa Meituan cuando se paga al final [F11] |
| 6 | **La tarjeta de la comanda dice cuántos teléfonos hay en la mesa** (el dato ya viaja: `num_comensales`) | Que 5 teléfonos en una mesa de 4 pasen sin verse |

### 4.5 Los tres, lado a lado

| | Diseño 1: el mesero da la entrada | Diseño 2: cómodo con respaldo | Diseño 3: A9 |
|---|---|---|---|
| La foto, sola, sirve para… | ver el menú | **entrar**, mientras la mesa es nueva y nadie la marcó | **entrar**, hasta la primera señal de cada día |
| Primer golpe | No hay | Posible (el que se adelanta) | Posible, cada día |
| ¿Algo de fuera llega a una persona? | No | No | Sí: solicitudes al anfitrión y al mesero |
| ¿Hay un bloqueo que el atacante pueda usar contra un comensal real? | No | No | Sí: la puerta que se cierra |
| Comensal, sin ataque | Un paso (la llave) y esperar la primera pasada del mesero | Ninguno; uno para el que llega tarde | Ninguno |
| Mesero, sin ataque | ≈ 20 s por sentada **[supuesto]** | Nada | Nada |
| Con ataque en curso | Igual que sin ataque | Pasa a ser el Diseño 1 en las mesas tocadas | Solicitudes falsas, puertas cerradas, mesero sin jugada buena |
| Proveedor nuevo (ADR-012) | Ninguno | Ninguno | Cloudflare Turnstile |
| Datos personales (regla dura 10) | Ninguno | Ninguno | Marca en el navegador; IP en memoria |
| Reimprimir el QR | Nunca por una foto | Nunca por una foto | Último recurso |
| Qué documento cambia | AC-29.1, ADR-017, US-33 (§7) | US-33, alternativa del ADR-017 (§7) | Spec 001 (AC-33) y ADR nuevo |

**Recomendación.** Construir la llave de mesa (sirve a los Diseños 1 y 2) y los seis arreglos de fondo; **no** construir el captcha, las solicitudes a distancia, la puerta que se cierra ni la marca del atacante. Dejar al restaurante en el **Diseño 1**, y que el piloto lo confirme alternando días con el Diseño 2 (§8): si pedir por teléfono cae más de lo aceptable, el valor por omisión pasa a ser el Diseño 2, con sus huecos dichos. La razón de fondo es la tercera viñeta de §4.2: como el atacante puede forzar el modo con llave cuando quiera, ese modo tiene que ser cómodo de todos modos; y si lo es, vivir siempre en él quita el primer golpe, las mesas fantasma y la reimpresión.

---

## 5. Los ataques que probé contra mis propios diseños

Escribí una primera versión de la llave de mesa (un **código fijo de 4 dígitos por sentada**, que el mesero decía en voz alta y que se veía toda la comida en los teléfonos de la mesa; el Wi-Fi del local como atajo; una marca silenciosa «alguien quiere pedir» en el piso; y la política «automática» con señales que encendían la protección) y se la di, junto con A9, a dos subagentes que no conocían mi conclusión: uno debía romper los diseños con los atacantes de §1.3; el otro, con un sábado de quincena lleno, un solo mesero y mesas de 8, sin atacante y con él. Sus cifras de tiempo son supuestos suyos y así se marcan. Lo que rompieron y lo que cambió:

### 5.1 Seguridad

| # | Ataque (resumido) | Resultado | Qué cambió en el diseño |
|---|---|---|---|
| 1 | **El Wi-Fi como llave maestra.** Alguien en la banqueta, con la clave del letrero y las fotos, abre las mesas vacías y entra a las ocupadas «por Wi-Fi». Si la red del local comparte dirección con otros abonados, lo mismo desde casa | Funciona contra la primera versión y contra A9 | **El Wi-Fi sale del diseño.** Una dirección pública prueba, cuando mucho, «está cerca». Queda un dato por conseguir (§8, D5) para decidir si algún día sirve sólo para abrir una mesa vacía sin mesero |
| 2 | **Quemar el código.** Un guion manda 5 códigos falsos por mesa cada minuto; en cuanto el mesero dicta «4821», el presupuesto ya está agotado. Además, la pantalla de una mesa sin abrir era distinta: delataba la ocupación y la hora de apertura | Funciona: el código fijo quedaba inútil en todo el local | El código ya **no es fijo**: vive los 3 min de un gesto. El **QR en pantalla es la base** y no se puede apagar. La pantalla de quien no es miembro es siempre la misma. El código pasa de 4 a 6 cifras porque se **lee de una pantalla**, no se grita |
| 3 | **Capturar al anfitrión.** El que está dentro oye el código, entra primero, es anfitrión y saca a los reales; cada expulsión cambiaba el código, que ya sólo veía él | Funciona | Anfitrión es quien entra con el gesto del mesero; **sacar lo confirman dos de la mesa o el mesero** (§4.4, 3). Ya no hay un código que cambie |
| 4 | **Reenviar el QR en pantalla.** Un cómplice (o el de la mesa de al lado, fotografiando la pantalla que el mesero extiende) lo manda por mensaje y entran varios | Funciona si el enlace vale para muchos | **Cupo por gesto**: los lugares de la mesa en el del mesero, uno en el de un miembro; el mesero ve «Entraron 3 de 4» y la mesa «Entró Comensal 5» |
| 5 | **El miembro que ya se fue.** Comió, se fue sin cerrar su cuenta y la mesa sigue; pide desde su casa con su alias | Funciona en **todos** los diseños, también hoy: es un miembro legítimo | No hay arreglo técnico sin ubicación. Queda «Confirma en la mesa» (§4.4, 5) y que la mesa se limpie. **Riesgo que se queda** |
| 6 | **La marca envenenada.** A las 19:00 deja la marca «alguien quiere pedir»; a las 20:00 llega la mesa real y no aparece nada nuevo | Funciona | La marca **se quita**: nada de fuera llega al personal |
| 7 | **La política automática, por dos lados a la vez.** (a) Un guion abre cada mesa 5 s después de «mesa limpia»: el fantasma es el primero de casi toda sentada. (b) Un código falso por mesa, o 7 entradas desde una red, y las 20 mesas quedan «protegidas» en plena hora pico. Si las señales automáticas no cuentan, (a) no tiene freno; si cuentan, (b) es una palanca | **No se cierran las dos a la vez** | El Diseño 2 sólo se protege por señales **de una persona** y dice sus huecos (§4.2). Y de aquí sale la razón de la recomendación: quien ataca decide cuándo se enciende la protección, así que la protección tiene que ser vivible siempre |
| 8 | **Fuerza bruta.** Con 4 dígitos y 5 intentos: 0.05 % por sentada; atacando 120 sentadas de una mesa en un mes, 5.8 %; con las 20 mesas, 69.9 % de entrar al menos una vez **[cálculo del ataque, con el supuesto de 4 sentadas por mesa y día]** | Débil como muro | 6 cifras: 0.0005 % por gesto. Con 3 gestos por sentada **[supuesto]** y el mismo mes: 1 − (1 − 0.000005)^360 = 0.18 % por mesa **[cálculo]** |
| 9 | **Contra A9:** el primer golpe a las 20 mesas antes de cualquier disparador; el anfitrión fantasma que sella la mesa con sus propios rechazos; los rechazos honestos como candado; el alias suplantado; el sábado en que el mesero no tiene jugada (si ignora las solicitudes nadie entra, si rechaza cierra puertas, si apaga la protección vuelve el ataque) | Funcionan los cinco | §4.3 |

### 5.2 Un sábado lleno, sin atacante

| # | Dónde se atoró | Qué cambió |
|---|---|---|
| 10 | **El mesero no llega** (4 min de mediana, 10 en pico **[supuesto]**): la familia espera y acaba pidiendo de palabra; «la app queda de menú» | Armar la orden en el teléfono antes de entrar (§4.1, pieza 2). Es el costo real del Diseño 1 y lo primero que mide el piloto |
| 11 | **«Pide el código»**: el abuelo teclea la clave del Wi-Fi del letrero; con música, «cuarenta y ocho, veintiuno» se oye «treinta y uno»; 5 errores honestos mataban el código | El mesero **enseña**, no dicta: cifras grandes y el QR en la misma pantalla. Seis casillas numéricas. Al primer error: «Pide que te enseñen la pantalla y apunta tu cámara» |
| 12 | **Mesas que se cambian o se juntan**: la mitad escaneó el acrílico de la 4 y tecleaba el código de la 3 | El QR de un miembro mete a **su** mesa, sea cual sea el acrílico escaneado |
| 13 | **El teléfono del mesero sin batería 20 min**: no se abre ninguna mesa nueva | Da la entrada cualquier aparato autorizado o el panel del dueño. Las comandas ya dependen hoy de ese teléfono: es un punto único que el diseño no crea |
| 14 | **Quitar a alguien cambiaba el código** y la tía en camino traía el viejo por mensaje | Ya no hay código fijo |
| 15 | **El que llegó 25 min antes** es anfitrión, tiene el código y está en el baño cuando llega su familia | Cualquier miembro agrega, y el mesero puede volver a dar la entrada |
| 16 | En la política automática: **«¿por qué a mí sí me pide código?»** (cinco entraron escaneando y a los tres últimos les pide llave); mesas «protegidas» por falsos positivos que el mesero no sabía cuáles eran; el que sólo mira y es miembro | Aviso a los miembros al cerrarse la mesa; sólo protegen las señales de una persona, con etiqueta visible en el piso; «ver no es entrar» |

**Veredicto del ataque operativo, en sus palabras:** el diseño con llave siempre «falla a la vista y no empeora con ataque, pero la app depende de la primera visita del único mesero»; el automático «es cómodo, pero sus señales lo vuelven [el otro] a escondidas»; A9 «es gratis sin ataque y el peor con él».

**Lo que sigue abierto después de los dos ataques:** el que está dentro y ve la pantalla del mesero; el cómplice de la mesa; el miembro que se fue; y la dependencia de la primera pasada del mesero. Los tres primeros necesitan estar o haber estado en la sala y dejan rastro a la vista de la mesa; el cuarto se mide.

---

## 6. Qué cambiaría (a grandes rasgos)

**Documentos (los escribe la maestra con `/especificar`; aquí sólo el mapa):**

- **Spec 001.** AC-29.1 (quién abre la mesa); US-33 entera (la entrada cerrada y las solicitudes pasan a ser la llave; con el Diseño 1 dejan de hacer falta AC-33.2 a AC-33.5 y AC-33.8 a AC-33.11); AC-30.9 (2 h en rojo → solicitud) y AC-33.9 (tope por red), que con el Diseño 1 no tienen a quién aplicarse; AC-29.13 a AC-29.15 (la espera de la mesa por limpiar: el mesero se entera al ir a dar la entrada); AC-38.2 y AC-38.3 (fuera de horario → solicitud); AC-31.1 y lo decidido en A5 y A9 sobre el anfitrión; §9 y §10 («lo que protege y lo que no»). Con el Diseño 2 todo eso se queda y se le suma la llave.
- **ADR nuevo** (sería el 021) que enmienda el ADR-017: punto 1 («la mesa se abre con el primer escaneo») y la alternativa descartada «código corto por sesión».
- **PRD:** AC-12.1 y AC-11.5 no cambian de regla, pero «miembro» pasa a ser quien se unió, no quien escaneó.
- **Registro de decisiones:** A9 y A10 (las tarjetas A11 a A13 de este trabajo).

**Contrato:**

- `POST /p/sesion/entrar`: acepta la llave (las 6 cifras o el enlace del QR); respuestas nuevas «hace falta la llave» y «ese código no es». Regla vigente: un código de error nuevo de `entrar` entra en `claseDeError` en el mismo PR.
- Comensal: una ruta para que un miembro abra su gesto de «Agregar a alguien»; el aviso «entró alguien» en el estado de la mesa (dentro del ETag de cada miembro).
- Personal: «Dar entrada» sobre una mesa (con cupo) y su gemela en el panel del dueño (`/admin/…/pedidos`); el motivo «No había nadie» al liberar; el conteo de teléfonos en la tarjeta de la comanda; confirmar un «No lo conozco».
- Dueño: el ajuste del restaurante (Diseño 1 o 2) y regresar una mesa marcada.

**Archivos, por carril:**

- Servidor: `app/services/entrada.py` y `sesion.py` (unirse con llave; ver no es entrar), un servicio nuevo para el gesto y su llave (firma con la `SECRET_KEY`, como los pases de `app/core/seguridad.py`), `app/services/ciclo.py` y `correcciones.py` (dar entrada, «No había nadie», sacar con dos confirmaciones), `app/schemas/{sesion,ciclo,personal_op}.py`, `app/api/publico/`, `app/api/operacion/mesa.py`, `app/api/admin/pedidos.py`, una migración de expansión (el gesto vigente y sus intentos, la marca de la mesa, el ajuste del restaurante) con el skill `/migracion`, y las listas cerradas que ya vigilan las pruebas (`CLASIFICACION` de permisos, `test_aislamiento.py`, `test_contrato_ciclo.py`).
- Teléfono del comensal: `frontend/src/comensal/entrada/` (la pantalla de unirse, `errores.ts`), `orden/` (armar antes de entrar; «Agregar a alguien»; el aviso de entrada). El QR se dibuja con `qrcode-generator`, que el proyecto ya usa por `import()` en `frontend/src/personal/CodigoQr.tsx`: en el área del comensal también tiene que ir por `import()`, por el presupuesto de 250 KB. No hace falta abrir la cámara dentro de la página (la política `camera=()` del comensal se queda): se escanea con la cámara del teléfono.
- App del personal: `frontend/src/personal/` («Dar entrada» en `DetalleMesa`, textos, `clasificarFallo`).
- Panel: `frontend/src/admin/ajustes/`; el texto del PDF de QR (`app/services/qr_pdf.py`).

**Tamaño [supuesto, por comparación]:** parecido a la Spec 003 de aparatos autorizados (tres tareas: T-3.27 a T-3.29) más el lado del comensal: entre cuatro y seis tareas. Lo ya construido para solicitudes, tope por red y la espera de la mesa por limpiar se queda (lo usa el Diseño 2).

---

## 7. Lo que choca con un documento vigente (propuestas aparte)

Nada de esto se da por hecho: cada punto pide cambiar el documento antes de construir.

| Qué choca | Con qué | Costo de cambiarlo |
|---|---|---|
| **La mesa ya no se abre con el primer escaneo** (Diseño 1) | Spec 001, AC-29.1; ADR-017, punto 1, aceptado por Calvin el 13 de noviembre | Enmienda de la spec y ADR nuevo. Se pierde «sentarse y enviar la orden antes de que pase el mesero» |
| **Un código corto por sentada** (Diseños 1 y 2) | ADR-017, alternativas consideradas: «QR que rota o código corto por sesión: lo impreso no puede rotar; el código corto añade fricción a cada mesa» | La primera razón no aplica (la llave vive en pantallas, no en papel). La segunda sí en el Diseño 1: es exactamente lo que mide el piloto. En el Diseño 2 la fricción sólo la paga el que llega tarde o la mesa marcada |
| **Sin captcha, sin Wi-Fi como pase, sin solicitudes al anfitrión, sin puerta que se cierra** | A9, decidido por Calvin el 18 de diciembre | Es su decisión la que se le pide revisar (tarjetas A11 y A12). No hay trabajo perdido: A9 está sin construir |
| **El anfitrión solo no saca a nadie; lo confirman dos o el mesero** | A5 y A9 («el anfitrión saca a alguien») | Tarjeta A13. Un toque más de otra persona de la mesa |
| **«Agregar a alguien» con un QR en el teléfono de un comensal** | La maestra lo descartó por «invitaciones por QR» de «Qué NO construir» | En los documentos esa frase es de **invitar meseros**: `docs/plan/01_Alcance_v1.md:91` («Perfil portable del mesero, reputación, invitaciones por QR (P19, P20)»), `docs/mvp/01_PRD.md:75` y Spec 001 §13 («Invitar mesero con QR que expira en 24 h: choca con "invitaciones por QR"»). Si Calvin lee la frase más amplia, esta pieza pide cambiar esa línea de `CLAUDE.md` |
| **Armar la orden en el teléfono antes de ser miembro** | Ninguna regla; es alcance nuevo del comensal | Trabajo de frontend; nada va al servidor (regla dura 10 intacta) |
| **NFC o un QR que rota en la mesa** | No están en «Qué NO construir», pero son hardware y la v1 no tiene ninguno | Fuera de la v1: a la visión (B14), si acaso |

---

## 8. Datos por conseguir y qué medir en el piloto

**Antes de fijar el Diseño 1 como valor por omisión** (dos semanas, alternando días con el Diseño 2; los umbrales de alarma son **[supuesto]** del ataque operativo y se confirman con Calvin):

| # | Qué | Cómo se consigue | Alarma si… |
|---|---|---|---|
| D1 | Minutos del primer escaneo de una mesa sin entrada a «Dar entrada» | Dos marcas de tiempo por mesa (conteos, nada del comensal) | mediana > 3 o p90 > 8 |
| D2 | Parte de las sentadas que mandan al menos una comanda por teléfono, días con Diseño 1 frente a días con Diseño 2 | `marca_ciclo` y `comanda`, por día | cae más de 15 puntos |
| D3 | De sentarse a la primera comanda atendida | `marca_ciclo` | + 3 min |
| D4 | Gestos de entrada cuyo código se agota sin ataque (dedazos); y por qué vía se entra (tecleado o QR) | Contador por gesto | > 3 % |
| D5 | Cuántas entradas llegan desde la red del local, **sólo el conteo**; y si esa red comparte su dirección pública con otros abonados (se ve en el módem: la dirección «WAN» distinta de la pública) | Contador en memoria por día; una visita al módem | Decide si el Wi-Fi vale algo como «abrir sin mesero» |
| D6 | Toques y segundos del mesero por sentada | Observación en el piso, 20 sentadas | > 30 s |
| D7 | Cuántas veces por semana el personal usa «mandar la ronda» o quita a alguien que no pidió | `marca_ciclo` | Mide al «fantasma honesto» de hoy |
| D8 | Precio medio de un platillo y costo de sus insumos en el restaurante piloto | Se le pregunta al dueño; la carta ya está en la base | Pone en pesos el caso d de §1.4 y fija el tope de «Confirma en la mesa» |
| D9 | Los supuestos del diseño: 3 min del gesto del mesero, 2 min del de un miembro, 5 intentos, 20 min de la ventana del Diseño 2 | Los datos D1, D3 y D4 | — |
| D10 | Parte de los teléfonos del piloto con NFC | Encuesta de 30 comensales | Sólo si algún día se evalúa NFC |

**Lo que no pude verificar y por eso no se afirma:** cuánta gente tiene activo el relevo privado de iCloud (sólo hay una medición de 2022 en Estados Unidos, de 1 a 2 % del tráfico de aparatos Apple [F28]); si Izzi, Totalplay y Megacable comparten direcciones entre abonados (no hay declaración oficial); qué parte de los teléfonos en México tiene NFC (no hay fuente primaria); con qué frecuencia real ocurre el ataque (un solo proveedor dice «muy poco» [F1]).

---

## 9. A10: ¿se puede reconocer y marcar a quien ataca?

**La conclusión de la maestra se sostiene, con fuentes:** sin cuenta, no hay forma confiable.

- La **marca en el navegador** no sobrevive a una ventana privada (sesión efímera) ni a «borrar historial» [F18].
- La **dirección** con datos móviles es de muchos a la vez y cambia: en redes móviles compartir IPv4 es «la norma», y la asociación entre un teléfono y su dirección dura en mediana cerca de un día [F19]; con modo avión se fuerza antes. En México, IPv6 (lo único que sería «de un teléfono») llega a 50 % de Telcel, 18 % de AT&T y 0.4 % de Movistar [F29]: el castigo por red castigaría sobre todo a inocentes.
- La **huella** del navegador: Safari 26 la estorba en toda la navegación [F30], y es un dato personal (regla dura 10).
- Lo único que atestigua algo, el token de Apple, dice «aparato real», no «quién» ni «dónde» [F23].

**Lo nuevo:** con la llave de mesa la pregunta deja de importar. No hay nada que el atacante pueda mandar a una persona, así que no hay nada que castigar ni a quién reconocer. Recomendación para A10: **no construir** la marca ni el castigo por red; dejar la app nativa y el número verificado en la visión (B14), como ya propuso la maestra. Si Calvin se queda con A9, la marca y el castigo siguen siendo capas débiles y el castigo por red necesita antes el dato D5.

---

## 10. Fuentes externas (consultadas el 18 de diciembre de 2026)

**†** = la cita sale del fragmento del buscador; la página no se dejó leer. «s/f» = sin fecha de publicación.

- **[F1]** Qamarero, «Evitar pedidos falsos», 8 de julio de 2025 (blog del proveedor): https://qamarero.com/blog/evitar-pedidos-falsos/
- **[F2]** The Paper, 20 de febrero de 2022 (prensa, caso de Pekín): https://m.thepaper.cn/baijiahao_16775944
- **[F3]** Tencent News, 24 de noviembre de 2023 (prensa, caso de Kunming): https://news.qq.com/rain/a/20231124A093NT00
- **[F4]** GoTab, «Open a tab» (ayuda, s/f): https://success.gotab.io/knowledge/open-a-tab
- **[F5]** me&u, ayuda † : https://help.meandu.com/hc/en-us/articles/6539925773583
- **[F6]** USEN, preguntas frecuentes de Mobile Order (s/f): https://usen.com/service/pos/order-system/faq/mobileorder.html · Tap&Order: https://tap-n-order.com/faq/ · Ubiregi, 22 de abril de 2024: https://support.ubiregi.jp/archives/31331
- **[F7]** Eats365, «Set up Dynamic QR Code» (ayuda): https://eats365pos.helpjuice.com/scan-to-order/set-up-dynamic-qr-code
- **[F8]** Bank of America, Point of Sale Solution, 28 de julio de 2026: https://merchanthelp.bankofamerica.com/Point-of-Sale-Solution-QR-Codes
- **[F9]** Smaregi, ayuda † : https://help.smaregi.jp/hc/ja/articles/51878182859673 · まかせてタッチ, 9 de diciembre de 2025: https://www.justweb.co.jp/jpnews/vol8/
- **[F10]** Lightspeed Order Anywhere (ayuda, s/f): https://resto-support.lightspeedhq.com/hc/articles/4411456554267
- **[F11]** Meituan, ayuda de 美团收银 † : https://h5.dianping.com/app/cs-faas-page/saas-mvp/video-detail.html?id=694
- **[F12]** QR Order, 7 de septiembre de 2020: https://ja.qrorder.com/qa/prank_prevention/
- **[F13]** Menuthere, 8 de diciembre de 2026: https://menuthere.com/docs/dine-in/stop-orders-from-outside-the-restaurant · funfo, ayuda, 31 de marzo de 2026 (help.funfo.jp)
- **[F14]** SOLUM, «QR Order» (s/f): https://www.solum-group.com/esl-n-iot/fnb-solution/qr-order
- **[F15]** Toast, 25 de junio de 2026: https://support.toasttab.com/en/article/Setting-Up-Tabs-Pre-Authorization-for-Toast-Mobile-Order-Pay · sunday, 16 de septiembre de 2026: https://intercom.help/sundayapp-help/en/articles/16889100-what-is-hybrid
- **[F16]** Airレジ オーダー, ayuda † : https://faq.order.airregi.jp/hc/ja/articles/900003768266
- **[F17]** The Guardian (vía Yahoo), 29 de noviembre de 2023: https://uk.style.yahoo.com/wetherspoon-game-why-thousands-people-120039826.html
- **[F18]** WebKit, «Tracking Prevention in WebKit» (s/f): https://webkit.org/tracking-prevention/ · Apple, «Clear the history, cache, and cookies», 14 de septiembre de 2026: https://support.apple.com/en-us/105082
- **[F19]** Padmanabhan y otros, «DynamIPs», CoNEXT 2020: https://www.caida.org/catalog/papers/2020_dynamips/dynamips.pdf
- **[F20]** Apple, «Prepare your network or web server for iCloud Private Relay» (s/f): https://developer.apple.com/support/prepare-your-network-for-icloud-private-relay/ · https://support.apple.com/en-us/102602 (31 de agosto de 2023)
- **[F21]** Telmex, términos de Infinitum Negocio, versión V1-020125: https://downloads.telmex.com/pdf/TerminosyCondiciones_InfinitumPuroNegocio.pdf
- **[F22]** Precio por 1,000 soluciones de Turnstile: 2Captcha, 1.45 USD (https://2captcha.com/pricing); CapSolver, 1.20 (https://www.capsolver.com/products/cloudflare); CapMonster, 1.30 (https://capmonster.cloud/en/); Anti-Captcha, 2 (https://anti-captcha.com/)
- **[F23]** Apple, Private Access Tokens: https://developer.apple.com/news/?id=huqjyh7k · Cloudflare, 8 de junio de 2022: https://blog.cloudflare.com/eliminating-captchas-on-iphones-and-macs-using-new-standard/
- **[F24]** Cloudflare, comunicado del 22 de junio de 2026 (compromiso de desarrollar un protocolo con Chrome, Edge y Firefox, sin fecha): https://www.cloudflare.com/press/press-releases/2026/cloudflare-collaborates-with-leading-browsers-to-develop-a-privacy-first-protocol-for-the-global-internet/
- **[F25]** NXP, nota AN12196, rev. 2.0, 4 de marzo de 2025: https://www.nxp.com/docs/en/application-note/AN12196.pdf
- **[F26]** Shop NFC, etiqueta NTAG 424 DNA de 22 mm: 0.92 EUR (mínimo 10), 0.72 a partir de 500: https://www.shopnfc.com/en/nfc-stickers/487-nfc-stickers-ntag424-dna-d22mm.html
- **[F27]** invidis, 8 de mayo de 2025 (prensa, Viewneo Dinio): https://invidis.com/sixteen-nine/2025/05/08/tabbletop-tent-cards-go-digital-with-viewneos-soon-to-launch-dinio-e-paper-solution/
- **[F28]** Pixalate, 25 de agosto de 2022: https://www.pixalate.com/blog/icloud-private-relay-ad-fraud-study
- **[F29]** APNIC Labs, IPv6 por red en México, ventana de 30 días al 16 de diciembre de 2026: https://stats.labs.apnic.net/ipv6/MX (Telcel AS28403, 50.06 %; AT&T AS28469, 18.29 %; Movistar AS7438, 0.42 %; Telmex AS8151, 69.36 %)
- **[F30]** Apple, 9 de junio de 2025: https://www.apple.com/newsroom/2025/06/apple-elevates-the-iphone-experience-with-ios-26/ · WebKit, 15 de septiembre de 2025: https://webkit.org/blog/17333/webkit-features-in-safari-26-0/

Otras lecturas que no sostienen ninguna cifra de arriba: un artículo académico que propone un QR que se renueva cada 60 s en una pantalla de la mesa (IJRASET, mayo de 2026, DOI 10.22214/ijraset.2026.83036); Cloudflare Turnstile, planes (https://developers.cloudflare.com/turnstile/plans/); lectura de NFC sin app en iPhone XS y posteriores (https://developer.apple.com/documentation/corenfc/adding-support-for-background-tag-reading) y en Android, donde desde Android 17 pide un toque en una notificación (https://developer.android.com/develop/connectivity/nfc/nfc).

---

## 11. Para la sesión maestra: integración y lecciones propuestas

Esta sesión sólo escribe en `docs/research/`; lo que sigue son propuestas para quien integra.

**Integrar**

1. Añadir `tarjetas` y `verificaciones` de [`2026-12-18-entrada-segura-por-qr.tarjetas.json`](2026-12-18-entrada-segura-por-qr.tarjetas.json) a las listas del mismo nombre de `docs/plan/decisiones/registro.json`, subir `edicion` y correr `python3 -I docs/plan/decisiones/generar.py`. Validado aquí con las tres tarjetas añadidas a una copia del registro (43 verificaciones en verde) y el registro revertido antes del commit.
2. A10 sigue abierta en el registro: su respuesta propuesta es la segunda opción de A12 (§9). A9 dice hoy que el modo protegido «se apaga solo al cierre del día (supuesto)»: si Calvin se queda con A9, ese supuesto es el que hace que el ataque se repita a diario (§4.3, punto 1).
3. La fila del día en 04 §11.

**Lecciones propuestas (`/compound`; no se escribieron fuera de `docs/research/`)**

| Lección | Artefacto propuesto | Dónde |
|---|---|---|
| Un control que **bloquea** o **avisa a una persona** por algo que llega de fuera es una palanca para quien ataca. Pasó con el bloqueo del PIN (ADR-019) y volvió a salir en A9 (la puerta que se cierra, las solicitudes al anfitrión, las señales que encienden la protección) y en mi primera versión (el presupuesto de códigos) | Una línea en la lente de abuso de `/especificar`: «por cada bloqueo, tope o aviso, escribe quién puede provocarlo desde fuera y a quién deja fuera» | `.claude/skills/especificar/` |
| Un modo «sólo bajo ataque» lo enciende el atacante cuando quiere: tiene que ser vivible un día lleno, y se revisa con ese día, no sólo con el ataque | La misma lente: «todo modo degradado se recorre con un sábado lleno» | `.claude/skills/especificar/` |
| Atacar un diseño con dos revisores que no conocen la conclusión (uno adversario, uno de operación), a partir de un archivo neutro con hechos y diseños, cambió el diseño por seis sitios en una vuelta | Un paso para las hijas de investigación de diseño | `.claude/skills/orquestar/` |
| «Invitaciones por QR» en «Qué NO construir» se leyó como «un comensal invita a otro»; en los documentos es invitar **meseros** (`01_Alcance_v1.md:91`, P19 y P20) | Precisar la línea: «perfil portable del mesero o invitaciones por QR al personal» | `CLAUDE.md` (lo decide Calvin: §7) |
