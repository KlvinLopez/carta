# Textos de personas y Trusted Types: qué se revisó y qué lo vigila (T-4.42)

**Fecha:** 24 de diciembre de 2026 · **Sobre:** la rama de T-4.42, con la mudanza del panel (T-4.39 a T-4.41) · **Criterios:** AC-43.15, AC-43.16 y AC-43.17 ([Spec 005](../../specs/005-panel-en-su-subdominio/spec.md), [ADR-023 §8](../../mvp/adr/ADR-023-panel-en-su-subdominio.md)).

**La pregunta.** ¿Puede alguien escribir código en un nombre, una nota o un PDF, y que corra en el teléfono de otra persona? **No se encontró ningún sitio donde pase.** Desde esta tarea, además, el navegador se niega si algún día aparece uno.

---

## 1. Qué lo impide

| Capa | Qué hace | Dónde |
|---|---|---|
| React | Escribe todo texto como texto. Ningún módulo usa `innerHTML`, `dangerouslySetInnerHTML`, `eval` ni parecidos | `frontend/src/texto-como-codigo.test.ts` falla si aparece uno, y dice el archivo y la línea |
| Trusted Types | El navegador rechaza convertir un texto en código, en las dos direcciones | `app/core/cabeceras.py`; variable `TRUSTED_TYPES`, que vale `exigir` si nadie la pone |
| `script-src` | Aunque un marcado entrara a la página, su código no corre: no se admite nada en línea | `app/core/cabeceras.py`, de antes |
| El servidor | Quita caracteres de control y de formato, y recorta | `app/schemas/comun.py`; lo de un PDF pasa por la misma limpieza |

**Cada dirección lleva lo suyo:**
- **La carta:** `require-trusted-types-for 'script'; trusted-types carta`. La única política permitida es `carta`, y sólo acepta la cadena `/sw.js`, para registrar el *service worker* (`frontend/src/pwa/registro.ts`).
- **El panel:** sólo `require-trusted-types-for 'script'`, sin lista de nombres. Las políticas del acceso las crea Google y puede cambiarles el nombre sin avisar: con una lista, ese día ningún dueño entraría.

**Un navegador que no conoce Trusted Types** ignora esas directivas y sigue como antes, con las otras tres capas.

**La guarda del código ve las formas directas, no todas.** No sigue lo que pasa por una variable:
- `nodo[clave] = texto`;
- otro nombre para `Function`;
- `createElement` con la etiqueta en una variable;
- un `href` con la dirección en una variable (los dos que hay se revisaron a mano, §3).

Para eso quedan, en el navegador, Trusted Types y `script-src`.

## 2. Por dónde entra cada texto y qué pantallas lo enseñan

`node frontend/scripts/verificar-textos.mjs --tabla` escribe esta tabla. El guion guarda en cada campo un texto con una imagen y un `<script>` que encienden un marcador si corren, abre las pantallas en Chromium y en WebKit y comprueba tres cosas: que el texto se lee tal cual y a la vista, que el marcador sigue apagado y que la política no avisó de nada.

| Texto | Entra por | Lo enseñan |
|---|---|---|
| restaurante | `POST /api/v1/admin/restaurantes` · `nombre`<br>`PATCH /api/v1/admin/restaurantes/{rid}` · `nombre` | la carta, al escanear; la bienvenida; las mesas; tus restaurantes; el menú; los ajustes; la hoja de la baja; el enlace de un correo; ¿usar este teléfono? |
| direccion | `POST /api/v1/admin/restaurantes` · `direccion`<br>`PATCH /api/v1/admin/restaurantes/{rid}` · `direccion` | los ajustes |
| telefono | `POST /api/v1/admin/restaurantes` · `telefono`<br>`PATCH /api/v1/admin/restaurantes/{rid}` · `telefono` | los ajustes |
| correo | `POST /api/v1/admin/restaurantes` · `email`<br>`PATCH /api/v1/admin/restaurantes/{rid}` · `email` | los ajustes |
| logo | `PATCH /api/v1/admin/restaurantes/{rid}` · `logo_url` | los ajustes |
| otroRestaurante | igual que otro de esta tabla, de otra persona u otro restaurante | tus restaurantes; ¿usar este teléfono?; un restaurante dado de baja |
| persona | `PATCH /api/v1/admin/personal/{personal_id}` · `nombre`<br>`POST /api/v1/admin/restaurantes/{rid}/personal` · `nombre` | ¿quién eres?; el PIN; las mesas; la comanda atendida; la cuenta que cerró el personal, en el teléfono; agotado; el personal y sus aparatos; editar a una persona; los pedidos: una mesa; las mesas liberadas sin cobrar |
| aparato | `POST /api/v1/admin/restaurantes/{rid}/aparatos` · `nombre`<br>`PATCH /api/v1/admin/restaurantes/{rid}/aparatos/{aparato_id}` · `nombre` | el personal y sus aparatos; renombrar un aparato |
| categoria | `PATCH /api/v1/admin/categorias/{categoria_id}` · `nombre`<br>`POST /api/v1/admin/restaurantes/{rid}/categorias` · `nombre` | la carta, al escanear; agotado; el menú |
| platillo | `PATCH /api/v1/admin/platillos/{platillo_id}` · `nombre`<br>`POST /api/v1/admin/restaurantes/{rid}/platillos` · `nombre` | la carta, al escanear; el platillo; mi orden; la orden de otra persona; una mesa con su comanda; la comanda atendida; la cuenta que cerró el personal, en el teléfono; la cuenta de otra persona que quedó en la mesa; agotado; el menú; editar un platillo; los pedidos: una mesa |
| descripcion | `PATCH /api/v1/admin/platillos/{platillo_id}` · `descripcion`<br>`POST /api/v1/admin/restaurantes/{rid}/platillos` · `descripcion` | la carta, al escanear; el platillo; editar un platillo |
| alergeno | `PATCH /api/v1/admin/platillos/{platillo_id}` · `alergenos[]`<br>`POST /api/v1/admin/restaurantes/{rid}/platillos` · `alergenos[]` | los filtros; el platillo; editar un platillo |
| etiqueta | `PATCH /api/v1/admin/platillos/{platillo_id}` · `etiquetas[]`<br>`POST /api/v1/admin/restaurantes/{rid}/platillos` · `etiquetas[]` | los filtros; el platillo; editar un platillo |
| alias | `PATCH /api/v1/p/miembro` · `alias` | la bienvenida; cambiar mi nombre; una mesa con su comanda; la comanda atendida; las correcciones; validar un pago; los pedidos: una mesa |
| aliasDeOtro | igual que otro de esta tabla, de otra persona u otro restaurante | «Entró…»; la orden de otra persona; una mesa con su comanda; la comanda atendida; la cuenta de otra persona que quedó en la mesa; los pedidos: una mesa |
| nota | `POST /api/v1/p/orden/items` · `notas`<br>`PATCH /api/v1/p/orden/items/{item_id}` · `notas` | mi orden; una mesa con su comanda; la comanda atendida; la cuenta que cerró el personal, en el teléfono; los pedidos: una mesa |
| notaArmada | `POST /api/v1/p/sesion/entrar` · `orden[].notas` | mi orden; una mesa con su comanda; la comanda atendida; los pedidos: una mesa |
| notaDeOtro | igual que otro de esta tabla, de otra persona u otro restaurante | la orden de otra persona; una mesa con su comanda; la comanda atendida; los pedidos: una mesa |
| aviso | `POST /api/v1/admin/restaurantes/{rid}/importaciones/{importacion_id}/confirmar` · `avisos[]` | la carta leída de un PDF |
| categoriaDelPdf | `POST /api/v1/admin/restaurantes/{rid}/importaciones/{importacion_id}/confirmar` · `categorias[].nombre` | la carta, al escanear; el menú; la carta leída de un PDF |
| platilloDelPdf | `POST /api/v1/admin/restaurantes/{rid}/importaciones/{importacion_id}/confirmar` · `categorias[].platillos[].nombre` | la carta, al escanear; el menú; la carta leída de un PDF |
| descripcionDelPdf | `POST /api/v1/admin/restaurantes/{rid}/importaciones/{importacion_id}/confirmar` · `categorias[].platillos[].descripcion` | la carta, al escanear; la carta leída de un PDF |
| alergenoDelPdf | `POST /api/v1/admin/restaurantes/{rid}/importaciones/{importacion_id}/confirmar` · `categorias[].platillos[].alergenos_sugeridos[]` | los filtros |
| etiquetaDelPdf | `POST /api/v1/admin/restaurantes/{rid}/importaciones/{importacion_id}/confirmar` · `categorias[].platillos[].etiquetas_sugeridas[]` | los filtros |
| varianteDelPdf | `POST /api/v1/admin/restaurantes/{rid}/importaciones/{importacion_id}/confirmar` · `categorias[].platillos[].variantes[].nombre` | la carta, al escanear; la carta leída de un PDF |

**Los campos salen del contrato, no de memoria.** El guion recorre los cuerpos de entrada de `openapi.json`. Un campo de texto nuevo sin clasificar lo pone en rojo, y también uno que ninguna pantalla enseñó. Los que no son texto libre (códigos, cifras de la llave, precios, la zona horaria) se comprueban al revés: el servidor rechaza el marcado.

**El personal no escribe ningún texto:** el contrato no le da dónde. Su nombre lo escribe el dueño.

**Fuera de las pantallas:**

| Sale por | Qué lo protege |
|---|---|
| Correo de Carta con botón | `html.escape` en cada párrafo y en el enlace (`app/services/correo_comprobado.py`), con sus pruebas en `tests/unit/test_correo_comprobado.py` |
| Correos de alerta (comandas sin atender) y de la baja | Van sólo como texto plano, sin HTML. El nombre del restaurante sale citado y sin nada que un programa de correo vuelva enlace (`nombre_citado` en `app/services/alertas.py`; la baja, `app/services/aviso_de_baja.py`) |
| La carta en CSV | `carta_csv.celda` evita que Excel tome un texto por fórmula |
| PDF de los QR | Dibuja el texto letra por letra; no interpreta marcado (`app/services/qr_pdf.py`) |

## 3. Las direcciones que alguien escribe

| Dirección | Quién la pone | Qué se admite |
|---|---|---|
| Logo | El dueño | Sólo `https` al guardar (`_url_https` en `app/schemas/restaurante.py`) y otra vez al pintar (`logoSeguro` en `Bienvenida.tsx`). `img-src` sólo carga las del propio sitio y las de nuestro almacén: con otra, la bienvenida enseña la inicial |
| Fotos | El servidor, al subirlas | `urlDeFotoSegura`, en la carta y en el panel |
| Enlaces que se tocan | El servidor | Los dos `href` con una dirección variable (`PasoListo.tsx` y `CopiarEnlace.tsx`) usan la que da la API. Nadie la escribe |

## 4. Si Google cambia o falla

`node frontend/scripts/verificar-google.mjs`, con un iPhone emulado y Google simulado: no sale a internet.

- **Google renombra su política:** el panel abre igual y se entra con la ventana de Google.
- **El segundo archivo de Google no llega:** quien ya tenía la sesión abierta entra sin esperarlo. Medido tres veces con `--medir`: antes de esta tarea el panel tardaba 30.6 s, 30.6 s y 30.6 s; ahora, 0.2 s, 0.2 s y 0.2 s.
- **Google falla o no contesta y no hay sesión:** el botón «Entrar con Google» espera 15 s como mucho (`TOPE_CARGA_MS`). Después se puede tocar, y la pantalla dice que también se entra con un enlace en el correo, que sirve desde el principio.
- **La sesión guardada no se pudo leer** (token vencido y mala red): la pantalla lo dice y los dos botones se pueden tocar.

**Qué cambió.** El acceso de Firebase cargaba el código de Google antes de decir si había sesión. Ahora primero lee la sesión y prepara Google después, sin que nadie lo espere (`frontend/src/admin/acceso/resolver.ts`). Sólo el botón «Entrar con Google» espera a que esté listo: si la ventana se pidiera tarde, el navegador la bloquearía. Siguen iguales la ventana de Google, el regreso por redirección, el enlace del correo y «entrar otra vez».

**De qué depende:** de dos nombres internos del SDK de Firebase. `resolver.test.ts` corre contra el SDK real y falla si una versión nueva los cambia.

## 5. Los avisos al equipo

Cuando la política detiene algo, a Sentry llega un aviso con tres datos: **la regla, si bloqueó o sólo informó, y el archivo con su línea** (`frontend/src/observabilidad/politica.ts`).

- **El archivo** sólo se nombra si es de los nuestros (`/assets/…`, `/panel-assets/…`, `/sw.js`). Cualquier otro sale como «otro», porque el navegador puede poner ahí la dirección de la página, que en la mesa lleva su código.
- **Nunca viajan** el texto detenido, la dirección de la página, la dirección bloqueada ni de dónde venía la persona.
- **Cuántos:** uno por regla y dos por carga de la página como mucho (`MAX_AVISOS`) [supuesto]. Comparten con los errores el tope de 5 eventos por carga (`MAX_EVENTOS_POR_CARGA`, de T-4.2), así que siempre quedan tres para los errores. Dato por conseguir: cuántas reglas distintas avisan en una misma carga, en Sentry, con el piloto. Sin `VITE_SENTRY_DSN` no se guarda nada.
- **Sólo cuenta lo que despacha el navegador** (`isTrusted`): un evento armado por un script de la página no llega a Sentry.
- **Las extensiones del navegador no cuentan, si el navegador las nombra.** Se reconocen por el esquema del archivo (`chrome-extension:` y parecidos). Si no lo da, el aviso sale con el archivo «otro» y puede ser de una extensión.
- **Las imágenes no avisan** (`img-src`): un logo en otra página mandaría uno por cada comensal.

## 6. Lo que esto no cubre

- **Un iPhone de verdad.** El guion de textos corre también en el WebKit de Playwright, y ahí la política se aplica igual en las dos direcciones. No es iOS ni Safari. Un Safari que no la conozca la ignora (§1).
- **La entrada con Google en WebKit.** `verificar-google.mjs` sólo corre en Chromium: usa opciones suyas para simular a Google y para bloquear ventanas.
- **El Google de verdad.** En los guiones es una simulación. La prueba real es la de los teléfonos de Calvin en staging.
- **Lo que pase antes de que cargue la aplicación** no se avisa, aunque sí se bloquea.
- **Bajar a `informar` no llega a la copia sin conexión de la carta.** El teléfono la guardó con la política de ese día y sólo la cambia un despliegue que cambie `index.html`. La usa sin red, con la red lenta (más de 3 s) o si el servidor falla.

## 7. Cómo se comprueba y cómo se da marcha atrás

| Comando | Qué dice |
|---|---|
| `node frontend/scripts/verificar-textos.mjs` | §2, con dos controles: con una nota pintada como marcado, la política avisa; sin política, el código corre |
| `node frontend/scripts/verificar-google.mjs` | §4, sólo en Chromium |
| `node frontend/scripts/verificar-panel.mjs` | Que un script de la carta no puede traer código de Google: Trusted Types detiene un camino y `script-src` el otro |
| `python3 scripts/comprobar_cabeceras.py …` | Que lo publicado exige la política en las dos direcciones; si no, el despliegue lo dice en rojo |
| `node frontend/scripts/verificar-todo.mjs` | Los nueve guiones, como la CI (`MOTOR=webkit` para el motor de Safari) |
| `npm --prefix frontend test -- src/texto-como-codigo.test.ts src/observabilidad src/pwa src/admin/acceso` | La guarda del código, los avisos, el worker y el acceso |
| `uv run pytest tests/unit/test_cabeceras.py tests/integration/test_cabeceras.py` | Las cabeceras de cada dirección en los tres modos |

**Marcha atrás:** `TRUSTED_TYPES=informar` en el servicio **api** y volver a desplegar, sin tocar código. Deja de bloquear y sigue avisando ([guía de Railway](../../../deploy/railway/README.md), paso C.4).
